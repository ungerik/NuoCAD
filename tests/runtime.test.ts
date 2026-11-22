// The UI runtime (src/runtime/runtime.ts) driven through its protocol as the browser worker drives it: mutations with
// intent and expected revision, snapshots that send each mesh once, pick references that name extrude roles, and
// previews that never commit.

import { describe, expect, it, vi } from "vitest";
import { DETERMINED_PROBES } from "../src/ops/replay.js";
import type { Mutation, OpCall, Request, Response, Snapshot } from "../src/runtime/protocol.js";
import { CadRuntime, onPolyline } from "../src/runtime/runtime.js";
import { kernel, solver, kernelReads } from "./support.js";

const CORNER = "side:l1|side:l2";

function mutate(rt: CadRuntime, call: OpCall, intent: string, expectedRevision?: number): Extract<Response, { kind: "mutated" }> {
  const mutation: Mutation = { call, intent, expectedRevision: expectedRevision ?? rt.ops.getState().revision };
  const r = rt.handle({ kind: "mutate", mutation });
  if (r.kind !== "mutated") throw new Error(`unexpected ${r.kind}`);
  return r;
}

function plate(rt: CadRuntime): Snapshot {
  mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  mutate(rt, { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  mutate(rt, { op: "sketch.finish", params: {} }, "done");
  const r = mutate(rt, { op: "solid.extrude", params: { distance: 10 } }, "thickness");
  if (!r.ok) throw new Error(r.error.what);
  return r.snapshot;
}

describe("CadRuntime", () => {
  // Value: protects=each body arrives with its mesh exactly once and with pick references that name the extrude's
  // roles, so a click on an edge becomes a fillet reference; fails_when=meshes are resent on every snapshot, or a
  // picked edge cannot be mapped to its role; why_new=first UI runtime; seam=the protocol; no_claim=worker transport.
  it("sends meshes once and maps picks to extrude roles", () => {
    const rt = new CadRuntime(kernel, solver);
    const first = rt.handle({ kind: "snapshot" });
    expect(first.kind === "snapshot" && first.snapshot.bodies).toEqual([]);
    const s = plate(rt);
    expect(s.bodies).toHaveLength(1);
    const body = s.bodies[0]!;
    expect(Object.keys(s.meshes)).toEqual([body.meshId]);
    expect(body.faces.map((f) => f.ref?.role)).toEqual(expect.arrayContaining(["top", "bottom", "side:l1"]));
    expect(body.edges).toHaveLength(12);
    expect(body.edges.every((e) => e.ref?.step === body.step)).toBe(true);
    expect(body.edges.map((e) => e.ref?.role)).toContain(CORNER);
    // The next snapshot has the same body and does not send its mesh again.
    const again = rt.snapshot();
    expect(again.bodies[0]!.meshId).toBe(body.meshId);
    expect(again.meshes).toEqual({});
  });

  // Value: protects=after a fillet the untouched edges of the new body still pick the extrude's roles (the rule the
  // replayer uses), and the fillet's own edges pick nothing; fails_when=edges of a filleted body are referenced by
  // index on the fillet step (refused by the ops) or not at all; why_new=fillet after fillet from the viewport;
  // seam=the protocol; no_claim=references to fillet faces.
  it("keeps extrude roles on a filleted body", () => {
    const rt = new CadRuntime(kernel, solver);
    const s = plate(rt);
    const extrude = s.bodies[0]!.step;
    const r = mutate(rt, { op: "solid.fillet", params: { edges: [{ step: extrude, role: CORNER }], radius: 2 } }, "round a corner");
    expect(r.ok).toBe(true);
    const filleted = r.snapshot.bodies[0]!;
    expect(filleted.step).not.toBe(extrude);
    const roles = filleted.edges.map((e) => e.ref?.role).filter(Boolean);
    expect(roles).toContain("side:l3|side:l4");
    expect(roles).not.toContain(CORNER); // rounded away
    expect(filleted.edges.some((e) => e.ref === null)).toBe(true); // the fillet's own edges
    expect(filleted.edges.filter((e) => e.ref).every((e) => e.ref!.step === extrude)).toBe(true);
  });

  // Value: protects=a preview draws the draft with new meshes but commits nothing and leaves the client's held set
  // alone; a stale write is a Conflict that still returns the current snapshot; fails_when=preview meshes are counted
  // as held (the next snapshot would omit a mesh the client dropped) or a refusal loses the snapshot; why_new=live
  // preview and concurrent writers through the UI; seam=the protocol; no_claim=preview latency.
  it("previews without committing and refuses stale writes", () => {
    const rt = new CadRuntime(kernel, solver);
    const s = plate(rt);
    const p = rt.handle({ kind: "preview", call: { op: "amend", stepId: s.bodies[0]!.step, params: { distance: 25 } } });
    if (p.kind !== "preview" || !p.ok) throw new Error("preview refused");
    expect(p.preview.bodies[0]!.meshId).not.toBe(s.bodies[0]!.meshId);
    expect(Object.keys(p.preview.meshes)).toEqual([p.preview.bodies[0]!.meshId]);
    expect(rt.ops.getState().revision).toBe(s.state.revision);
    expect(rt.snapshot().meshes).toEqual({});

    const stale = mutate(rt, { op: "solid.extrude", params: { distance: 5 } }, "a second body", s.state.revision - 1);
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe("Conflict");
    expect(stale.snapshot.state.revision).toBe(s.state.revision);

    const refused = rt.handle({ kind: "preview", call: { op: "solid.extrude", params: { distance: 0 } } });
    expect(refused.kind === "preview" && !refused.ok && refused.error.code).toBe("BadParams");
  });

  // Value: protects=handle() never throws: a malformed op comes back as a BadParams mutation with the snapshot, an
  // unknown request kind and a snapshot that throws come back as `failed` (the client's promise resolves), and a body
  // the kernel cannot mesh is listed with an empty mesh; fails_when=an unknown op returns undefined and `r.ok` throws
  // in the worker, or a snapshot error escapes the guard and the UI waits forever; why_new=pre-landing review;
  // seam=the protocol and a GeometryKernel whose tessellate throws; no_claim=the worker's own postMessage guard.
  it("answers malformed requests and runtime defects with values", () => {
    const rt = new CadRuntime(kernel, solver);
    const bogus = mutate(rt, { op: "bogus" } as unknown as OpCall, "an op the runtime does not carry");
    expect(bogus.ok).toBe(false);
    if (!bogus.ok) expect(bogus.error.code).toBe("BadParams");
    expect(rt.handle({ kind: "bogus" } as unknown as Request)).toMatchObject({ kind: "failed", error: { code: "BadParams" } });
    const broken = new CadRuntime(kernel, solver);
    broken.ops.foldedSteps = () => {
      throw new Error("snapshot defect");
    };
    expect(broken.handle({ kind: "snapshot" })).toMatchObject({ kind: "failed", error: { code: "Internal" } });
    const meshless = new CadRuntime({ ...kernelReads(kernel), extrude: kernel.extrude.bind(kernel), fillet: kernel.fillet.bind(kernel), measure: kernel.measure.bind(kernel), topology: kernel.topology.bind(kernel), tessellate: () => { throw new Error("no mesh"); } }, solver);
    const s = plate(meshless);
    expect(s.bodies).toHaveLength(1);
    expect(s.meshes[s.bodies[0]!.meshId]!.positions).toHaveLength(0);
  });

  // Value: protects=a snapshot that fails to build after the mutation landed leaves the runtime holding no mesh the
  // client never got: the next snapshot sends the body's mesh; fails_when=views() commits the held set before the
  // snapshot is built, or handle()'s catch keeps it (the body stays invisible); why_new=pre-landing review pass 3
  // (testing); seam=an instance method replaced; no_claim=the worker's own postMessage guard.
  it("sends a body's mesh again after a snapshot that failed to build", () => {
    const rt = new CadRuntime(kernel, solver);
    mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate(rt, { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
    mutate(rt, { op: "sketch.finish", params: {} }, "done");
    const sketches = rt.ops.sketches.bind(rt.ops);
    let boom = true;
    rt.ops.sketches = () => {
      if (boom) {
        boom = false;
        throw new Error("tracer defect");
      }
      return sketches();
    };
    const failed = rt.handle({ kind: "mutate", mutation: { call: { op: "solid.extrude", params: { distance: 10 } }, intent: "thickness", expectedRevision: rt.ops.getState().revision } });
    expect(failed.kind).toBe("failed");
    const next = mutate(rt, { op: "sketch.create", params: { plane: "XZ" } }, "another sketch");
    expect(Object.keys(next.snapshot.meshes)).toContain(next.snapshot.bodies[0]!.meshId);
  });

  // Value: protects=each guard of the held set on its own: a snapshot that throws before its views leaves the held set as
  // it was, and an answer that fails after the views committed it forgets it, so in both cases the next snapshot sends
  // the body's mesh; a snapshot request (a fresh client) sends every mesh; fails_when=views() commits before the rest of
  // the snapshot is built, handle()'s catch keeps the held set, or a snapshot request keeps it (each alone; the case
  // above only caught both together); why_new=2026-10-25 testing review (second pass); seam=instance methods replaced;
  // no_claim=the worker's postMessage.
  it("guards the held set at each step on its own", () => {
    const outline = (rt: CadRuntime) => {
      mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, "a sketch");
      mutate(rt, { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
      mutate(rt, { op: "sketch.finish", params: {} }, "done");
    };
    const before = new CadRuntime(kernel, solver);
    outline(before);
    const sketches = before.ops.sketches.bind(before.ops);
    let boom = true;
    before.ops.sketches = () => {
      if (boom) {
        boom = false;
        throw new Error("tracer defect");
      }
      return sketches();
    };
    expect(before.ops.solid.extrude({ distance: 10 }, { intent: "thickness", expected_revision: before.ops.getState().revision, operationId: "x1" }).ok).toBe(true);
    expect(() => before.snapshot()).toThrow("tracer defect");
    const next = before.snapshot();
    expect(Object.keys(next.meshes)).toContain(next.bodies[0]!.meshId);
    const after = new CadRuntime(kernel, solver);
    outline(after);
    const snapshot = after.snapshot.bind(after);
    let late = true;
    after.snapshot = () => {
      const s = snapshot();
      if (late) {
        late = false;
        throw new Error("after the views");
      }
      return s;
    };
    expect(after.handle({ kind: "mutate", mutation: { call: { op: "solid.extrude", params: { distance: 10 } }, intent: "thickness", expectedRevision: after.ops.getState().revision } }).kind).toBe("failed");
    const again = mutate(after, { op: "sketch.create", params: { plane: "XZ" } }, "another sketch");
    expect(Object.keys(again.snapshot.meshes)).toContain(again.snapshot.bodies[0]!.meshId);
    const fresh = after.handle({ kind: "snapshot" });
    if (fresh.kind !== "snapshot") throw new Error(fresh.kind);
    expect(Object.keys(fresh.snapshot.meshes)).toEqual(fresh.snapshot.bodies.map((b) => b.meshId));
  });

  // Value: protects=an unchanged body keeps its pick references across snapshots instead of matching its mesh edges to
  // the extrude's again (tens of ms per snapshot on a filleted body with many edges), and a renamed body gets them anew;
  // fails_when=views() rebuilds them for every snapshot and preview, a rename keeps the old body name in the labels, or a
  // preview stores references its commit then reuses (Edit Extrude through the dialog gave the top edges the vertical
  // edges' roles); why_new=2026-10-25 performance reviews (29 ms of a 47 ms click on a filleted 100-hole plate; the
  // preview row: the third pass); seam=the protocol; no_claim=the matching itself (the pick tests).
  it("reuses an unchanged body's pick references across snapshots", () => {
    const rt = new CadRuntime(kernel, solver);
    const s = plate(rt);
    const fillet = mutate(rt, { op: "solid.fillet", params: { edges: [{ step: s.bodies[0]!.step, role: CORNER }], radius: 2 } }, "round a corner");
    if (!fillet.ok) throw new Error(fillet.error.what);
    const a = rt.snapshot().bodies[0]!, b = rt.snapshot().bodies[0]!;
    expect([b.edges === a.edges, b.faces === a.faces]).toEqual([true, true]);
    const renamed = mutate(rt, { op: "amend", stepId: s.bodies[0]!.step, params: { name: "Plate" } }, "a name");
    expect(renamed.snapshot.bodies[0]!.faces[0]!.label).toMatch(/^Plate · /);
    // Edit Extrude previews the amend first and its commit reuses the preview's Body: the commit's references are the
    // ones a direct commit gives, not the preview's (matched against the extrude as it was).
    const roles = (snap: Snapshot) => snap.bodies[0]!.edges.map((e) => e.ref?.role ?? null);
    const amend = { distance: 10, extent: "symmetric" };
    const direct = new CadRuntime(kernel, solver);
    const d = mutate(direct, { op: "amend", stepId: plate(direct).bodies[0]!.step, params: amend }, "symmetric").snapshot;
    const ui = new CadRuntime(kernel, solver);
    const step = plate(ui).bodies[0]!.step;
    expect(ui.handle({ kind: "preview", call: { op: "amend", stepId: step, params: amend } })).toMatchObject({ kind: "preview", ok: true });
    const u = mutate(ui, { op: "amend", stepId: step, params: amend }, "symmetric").snapshot;
    expect([roles(u), roles(ui.snapshot())]).toEqual([roles(d), roles(d)]);
  });

  // Value: protects=what the open sketch determines (one solve per point) is computed for committed snapshots only,
  // and not past DETERMINED_PROBES probes, so a big sketch or a tool's dry run never stalls the worker; fails_when=a
  // 600-point sketch probes every point on each snapshot (the worker ran out of memory) or every preview pays for it;
  // why_new=pre-landing review; seam=the protocol; no_claim=the probe's own cost per point.
  it("bounds what the open sketch determines", () => {
    const rt = new CadRuntime(kernel, solver);
    mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const small = mutate(rt, { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    expect(small.snapshot.sketches[0]!.determined).toBeDefined();
    const p = rt.handle({ kind: "preview", call: { op: "sketch.edit", command: "sketch.point", params: { point: [5, 5] } } });
    if (p.kind !== "preview" || !p.ok) throw new Error("preview refused");
    expect(p.preview.sketches[0]!.determined).toBeUndefined();
    const zigzag = Array.from({ length: DETERMINED_PROBES }, (_, i) => [20 + i, i % 2] as [number, number]);
    const big = mutate(rt, { op: "sketch.edit", command: "sketch.line", params: { points: zigzag } }, "a long zigzag");
    expect(big.ok).toBe(true);
    expect(big.snapshot.sketches[0]!.points.length).toBeGreaterThan(DETERMINED_PROBES);
    expect(big.snapshot.sketches[0]!.determined).toBeUndefined();
  });

  // Value: protects=the point-on-polyline test the edge mapping rests on; fails_when=float32 mesh precision or the
  // segment clamp is mishandled; why_new=helper used by edge mapping; seam=none; no_claim=none.
  it("tests points against segment pairs", () => {
    const lines = new Float32Array([0, 0, 0, 10, 0, 0, 10, 0, 0, 10, 10, 0]);
    expect(onPolyline([5, 0, 0], lines, 0, 4, 1e-4)).toBe(true);
    expect(onPolyline([10, 5, 0], lines, 0, 4, 1e-4)).toBe(true);
    expect(onPolyline([5, 5, 0], lines, 0, 4, 1e-4)).toBe(false);
    expect(onPolyline([10, 5, 0], lines, 0, 2, 1e-4)).toBe(false);
  });
});

describe("the runtime's read request", () => {
  // Value: protects=the runtime answers {kind: "read"} with what ops.read answers, values and refusals alike (criterion
  // 7); fails_when=the request is routed to another document or loses the refusal's code; why_new=the read request is
  // new; seam=CadRuntime.handle; no_claim=the worker transport.
  it("answers a read as ops.read does", () => {
    const rt = new CadRuntime(kernel, solver);
    mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate(rt, { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
    const r = rt.handle({ kind: "read", id: "sketch.solve", params: {} });
    expect(r).toEqual({ kind: "read", ok: true, value: { status: "solved", dof: 2, failing: [], redundant: [], solver: "planegcs", profiles: 1 } });
    const v = rt.ops.read("sketch.solve", {});
    expect(v.ok && v.value).toEqual(r.kind === "read" && r.ok ? r.value : null);
    expect(rt.handle({ kind: "read", id: "sketch.lin", params: {} })).toMatchObject({ kind: "read", ok: false, error: { code: "UnknownCommand" } });
  });

  // Value: protects=during a replay a read answers for the prefix shown, as snapshot and measure do; fails_when=the read
  // answers the open document while the user watches an earlier prefix; why_new=the read request is new;
  // seam=CadRuntime.handle; no_claim=none.
  it("answers for the prefix a replay shows", () => {
    const rt = new CadRuntime(kernel, solver);
    plate(rt);
    expect(rt.handle({ kind: "read", id: "sketch.solve", params: {} })).toMatchObject({ ok: false, error: { code: "Disabled" } }); // finished: no open sketch
    expect(rt.handle({ kind: "replay.begin" }).kind).toBe("replay.begun");
    expect(rt.handle({ kind: "replay.show", history: "path", upTo: 2 })).toMatchObject({ ok: true });
    expect(rt.handle({ kind: "read", id: "sketch.inspect", params: {} })).toMatchObject({ kind: "read", ok: true, value: { open: true, finished: false, dof: 2 } });
  });

  // Value: protects=a read that throws answers {kind: "read", ok: false} with an Internal error, as a mutation and a
  // preview do, not the worker's last-resort {kind: "failed"}; fails_when=the read request runs outside the runtime's
  // guard; why_new=/ship review (native adversarial reader); seam=PilotCadOps.read, stubbed to throw; no_claim=what would throw.
  it("answers a read that throws as a read refused", () => {
    const rt = new CadRuntime(kernel, solver);
    const read = vi.spyOn(rt.ops, "read").mockImplementation(() => {
      throw new Error("boom");
    });
    expect(rt.handle({ kind: "read", id: "sketch.solve", params: {} })).toMatchObject({ kind: "read", ok: false, error: { code: "Internal" } });
    read.mockRestore();
  });
});
