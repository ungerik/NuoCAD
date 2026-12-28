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

  it("meshes a large body to its size, so a sphere of a metre does not block it for minutes, and still names its edges", () => {
    const rt = new CadRuntime(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => {
      const r = mutate(rt, { op: "execute", id, params }, id);
      if (!r.ok) throw new Error(r.error.what);
      return r.snapshot;
    };
    const triangles = (s: Pick<Snapshot, "bodies" | "meshes">, name: string) => s.meshes[s.bodies.find((b) => b.name === name)!.meshId]!.indices.length / 3;
    // As many triangles as a sphere of 100 mm: `2 m` on the way to `2 mm`, and a kilometre, which 0.01 mm gives millions.
    const typed = rt.handle({ kind: "preview", call: { op: "execute", id: "solid.sphere", params: { diameter: "2 m", name: "Ball" } } });
    if (typed.kind !== "preview" || !typed.ok) throw new Error("no preview");
    expect(triangles(typed.preview, "Ball")).toBeLessThan(80_000);
    expect(triangles(run("solid.sphere", { diameter: "1000 m", center: [0, 0, 900_000], name: "Moon" }), "Moon")).toBeLessThan(80_000);
    // The outline an agent compares with a picture is drawn from the same triangles.
    const meshed = vi.spyOn(kernel, "tessellate");
    expect(rt.ops.read("inspect.silhouette", { view: "top", rows: 20 }).ok).toBe(true);
    expect(meshed.mock.calls.map((c) => c[2])).toEqual([expect.closeTo((1_000_000 * Math.sqrt(3)) / 20_000, 0)]);
    meshed.mockRestore();
    // Below 200 mm the mesh is what it was.
    expect(triangles(run("solid.cylinder", { diameter: 100, height: 1, name: "Small" }), "Small")).toBeGreaterThan(400);
    // Edges a chamfer left are found on the coarser mesh, a tenth of a millimetre beside its own ones.
    run("solid.cylinder", { diameter: 2000, height: 100, base: [0, 5000, 0], name: "Disc" });
    const disc = run("solid.chamfer", { edges: [{ step: rt.snapshot().bodies.find((b) => b.name === "Disc")!.step, role: "side|top" }], distance: 0.1 }).bodies.find((b) => b.name === "Disc")!;
    const roles = disc.edges.map((e) => e.ref?.role);
    expect(roles).toContain("bottom|side");
    expect(new Set(roles.filter(Boolean)).size).toBe(roles.filter(Boolean).length);
  });

  it("names a tube's bore and its outside apart, though their centres are the same", () => {
    const walls = (make: (rt: CadRuntime) => void, which = 0) => {
      const rt = new CadRuntime(kernel, solver);
      make(rt);
      const b = rt.snapshot().bodies[which]!;
      return { rt, of: (radius: number) => b.faces.find((f) => f.wall?.radius === radius)!.ref! };
    };
    const run = (rt: CadRuntime, call: OpCall) => {
      const r = mutate(rt, call, "a step");
      if (!r.ok) throw new Error(r.error.what);
    };
    const cut = walls((rt) => {
      run(rt, { op: "execute", id: "solid.cylinder", params: { radius: 10, height: 10 } });
      run(rt, { op: "execute", id: "solid.cylinder", params: { radius: 4, height: 10, operation: "cut" } });
    });
    const drawn = walls((rt) => {
      run(rt, { op: "sketch.create", params: { plane: "XY" } });
      for (const radius of [10, 4]) run(rt, { op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius } } as OpCall);
      run(rt, { op: "sketch.finish", params: {} });
      run(rt, { op: "solid.extrude", params: { distance: 10 } });
    });
    // The second of two tubes one cut made: the step numbers its faces after the first one's.
    const both = walls((rt) => {
      for (const [name, z] of [["One", 0], ["Two", 50]] as const) run(rt, { op: "execute", id: "solid.cylinder", params: { radius: 10, height: 10, base: [0, 0, z], name } });
      run(rt, { op: "execute", id: "solid.cylinder", params: { radius: 4, height: 100, operation: "cut" } });
    }, 1);
    for (const { rt, of } of [cut, drawn, both]) {
      expect(of(4).role).not.toBe(of(10).role);
      run(rt, { op: "execute", id: "solid.thread", params: { face: { step: of(4).step, role: of(4).role } } });
      expect(rt.ops.getState().threads).toMatchObject([{ internal: true }]);
    }
  });

  it("names the edges of a moved body by the move, and those of its image by the mirror", () => {
    const rt = new CadRuntime(kernel, solver);
    plate(rt);
    const run = (id: string, params: Record<string, unknown>) => {
      const r = mutate(rt, { op: "execute", id, params }, id);
      if (!r.ok) throw new Error(r.error.what);
      return r.result.feature;
    };
    const name = rt.snapshot().bodies[0]!.name;
    const move = run("solid.move", { bodies: [name], translate: [1, 0, 0] });
    const image = run("solid.mirror", { bodies: [name], plane: "YZ" });
    for (const [i, step] of [move, image].entries()) {
      const edges = rt.snapshot().bodies[i]!.edges;
      expect(edges.every((e) => e.ref?.step === step)).toBe(true);
      expect(edges.map((e) => e.ref?.role)).toContain(CORNER);
    }
  });

  // Value: protects=after a fillet the untouched edges of the new body still pick the extrude's roles (the rule the
  // replayer uses), and the fillet's own edges pick the fillet's; fails_when=edges of a filleted body are referenced by
  // index on the fillet step or not at all; why_new=fillet after fillet from the viewport;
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
    // The round's four edges are the fillet's own; every other one is the extrude's.
    const own = filleted.edges.filter((e) => e.ref!.step === filleted.step);
    expect(own).toHaveLength(4);
    expect(own.every((e) => e.ref!.role!.includes(`:blend(${CORNER})`))).toBe(true);
    expect(filleted.edges.filter((e) => !own.includes(e)).every((e) => e.ref!.step === extrude)).toBe(true);
  });

  // A chamfer's corners had no reference, so a pick on one gave a command nothing to name it by.
  it("names the corners a chamfer made by its step, and the others by the extrude's", () => {
    const rt = new CadRuntime(kernel, solver);
    const extrude = plate(rt).bodies[0]!.step;
    const r = mutate(rt, { op: "execute", id: "solid.chamfer", params: { edges: [{ step: extrude, role: CORNER }], distance: 2 } }, "break a corner");
    expect(r.ok, r.ok ? "" : r.error.what).toBe(true);
    const { step, vertices } = r.snapshot.bodies[0]!;
    expect(vertices!.map((v) => v.ref!.step).sort()).toEqual([...Array<string>(6).fill(extrude), ...Array<string>(4).fill(step)].sort());
    // Projected onto a sketch, each reference gives the point it was picked at.
    mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    for (const v of vertices!) {
      const p = mutate(rt, { op: "sketch.edit", command: "sketch.project", params: { refs: [{ vertex: { step: v.ref!.step, role: v.ref!.role } }] } } as OpCall, "a corner");
      expect(p.ok, p.ok ? "" : p.error.what).toBe(true);
    }
    const at = (p: readonly number[]) => [Math.round(p[0]! * 100) / 100, Math.round(p[1]! * 100) / 100];
    expect(rt.snapshot().sketches[1]!.points.slice(1).map((p) => at(p.pos))).toEqual(vertices!.map((v) => at(v.point)));
  });

  // The bore of a pipe has its centre where the outer wall has, and the island in a round groove where the ring round it
  // has: a pick on one named the other, and a command given that name worked on the wrong face.
  it("names each of the faces that share a centre as itself", () => {
    const rt = new CadRuntime(kernel, solver);
    const rings = (z: number, radii: readonly number[], extrude: Record<string, unknown>) => {
      mutate(rt, { op: "sketch.create", params: { plane: { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } } as OpCall, "a sketch");
      for (const radius of radii) mutate(rt, { op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius } } as OpCall, "a circle");
      mutate(rt, { op: "sketch.finish", params: {} }, "finish");
      const r = mutate(rt, { op: "solid.extrude", params: extrude } as OpCall, "extrude");
      expect(r.ok, r.ok ? "" : r.error.what).toBe(true);
      return r.snapshot;
    };
    // Bore 6, outer wall 10.
    const pipe = rings(0, [10, 6], { distance: 20, name: "Pipe", profiles: [0] }).bodies[0]!;
    const topology = rt.ops.getState().steps.find((s) => s.stepId === pipe.step)!.topology!;
    expect(pipe.faces.map((f) => f.ref!.role)).toEqual(topology.faces.map((f) => f.role));
    const wall = (radius: number) => pipe.faces.find((f) => f.wall?.radius === radius)!.ref!.role;
    expect(wall(6)).not.toBe(wall(10));
    // A disc with a groove from 25 to 30: the ring outside it, and the island.
    rings(100, [50], { distance: 10, name: "Disc" });
    const grooved = rings(107, [30, 25], { distance: 10, operation: "cut", profiles: [0] }).bodies.find((b) => b.name === "Disc")!;
    const roles = grooved.faces.map((f) => f.ref!.role);
    expect(new Set(roles).size).toBe(roles.length);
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

  // Value: protects=a body's pick references name the LAST extrude/combine that built it (a join on the plate names the
  // plate's edges by the join step), as views() looked them up before the 2026-12-18 one-map rewrite; fails_when=the
  // builtBy map keeps the first builder (refs name the plate's own extrude, which a fillet on the joined body then
  // misreads); why_new=runtime tests cover single-step bodies only; seam=none; no_claim=a combine or emboss as the last
  // builder (same map entry, not exercised here).
  it("names a joined body's edges by the join, the last step that built it", () => {
    const rt = new CadRuntime(kernel, solver);
    const plateStep = plate(rt).bodies[0]!.step;
    mutate(rt, { op: "sketch.create", params: { plane: { face: { step: plateStep, role: "top" } } } }, "on the top");
    mutate(rt, { op: "sketch.edit", command: "sketch.circle.center", params: { center: [20, 15], radius: 5 } }, "a boss");
    mutate(rt, { op: "sketch.finish", params: {} }, "done");
    const joined = mutate(rt, { op: "solid.extrude", params: { distance: 5, operation: "join" } }, "the boss");
    if (!joined.ok) throw new Error(joined.error.what);
    expect(joined.snapshot.bodies).toHaveLength(1);
    const body = joined.snapshot.bodies[0]!;
    expect(body.step).not.toBe(plateStep);
    const named = body.edges.filter((e) => e.ref);
    // The plate's 12 edges stay whole (the boss sits inside its top face), and the boss adds its own.
    expect(named.length).toBeGreaterThanOrEqual(12);
    expect(named.every((e) => e.ref!.step === body.step)).toBe(true);
    // The join names the plate's edges after the plate (upstream F<feature>:<role>), so they are still there to fillet.
    expect(named.some((e) => e.ref!.role!.startsWith(`${plateStep}:`))).toBe(true);
  });

  it.each(["solid.fillet", "solid.chamfer"] as const)("names the edges a %s made by it, and what it left by the extrude", (id) => {
    const rt = new CadRuntime(kernel, solver);
    const extrude = plate(rt).bodies[0]!.step;
    const run = (edges: unknown, size: number) => {
      const r = mutate(rt, { op: "execute", id, params: { edges, ...(id === "solid.fillet" ? { radius: size } : { distance: size }) } }, "blend it");
      if (!r.ok) throw new Error(r.error.what);
      expect(rt.ops.getState().steps.at(-1)!.status).toBe("ok");
      return r.snapshot.bodies[0]!;
    };
    const body = run([{ step: extrude, role: "side:l1|top" }], 2);
    expect(body.edges.every((e) => e.ref)).toBe(true);
    const own = body.edges.filter((e) => e.ref!.step === body.step);
    // The bevel's two long edges and its two ends.
    expect(own).toHaveLength(4);
    expect(own.every((e) => e.ref!.role!.includes(`${body.step}:blend(side:l1|top)`))).toBe(true);
    // One of them picked is one a next blend takes.
    run([own.find((e) => e.ref!.role!.includes("side:l2"))!.ref], 0.2);
  });

  it("names each edge by the step that made it after several blends, however small", () => {
    const rt = new CadRuntime(kernel, solver);
    const extrude = plate(rt).bodies[0]!.step;
    const chamfer = (edges: unknown, distance: number) => {
      const r = mutate(rt, { op: "execute", id: "solid.chamfer", params: { edges, distance } }, "bevel it");
      if (!r.ok) throw new Error(r.error.what);
      expect(rt.ops.getState().steps.at(-1)!.status).toBe("ok");
      return r.snapshot.bodies[0]!;
    };
    // 0.01 mm: both edges of the bevel lie within the display's tolerance of the edge it replaced.
    const first = chamfer([{ step: extrude, role: "side:l1|top" }], 0.01);
    const second = chamfer([{ step: extrude, role: "side:l3|top" }], 2);
    const refs = second.edges.map((e) => `${e.ref!.step} ${e.ref!.role}`);
    expect(new Set(refs).size).toBe(refs.length);
    const by = (step: string) => second.edges.filter((e) => e.ref!.step === step);
    expect([by(first.step).length, by(second.step).length]).toEqual([4, 4]);
    // An edge of each step at once.
    chamfer([by(first.step), by(second.step), by(extrude)].map((edges) => edges.find((e) => e.ref!.role!.includes("side:l2") && !e.ref!.role!.includes("side:l1|side:l2"))!.ref), 0.001);
  });

  it("names an edge that ends at the middle of the one it cut by the chamfer that made it", () => {
    const rt = new CadRuntime(kernel, solver);
    const extrude = plate(rt).bodies[0]!.step;
    // Half of the 40 mm front edge goes: the bevel's top edge ends at that edge's middle.
    const r = mutate(rt, { op: "execute", id: "solid.chamfer", params: { edges: [{ step: extrude, role: "side:l1|side:l4" }], distance: 20 } }, "a wide bevel");
    if (!r.ok) throw new Error(r.error.what);
    const body = r.snapshot.bodies[0]!;
    const refs = body.edges.map((e) => `${e.ref!.step} ${e.ref!.role}`);
    expect(new Set(refs).size).toBe(refs.length);
    expect(body.edges.filter((e) => e.ref!.role!.includes(":blend(")).every((e) => e.ref!.step === body.step)).toBe(true);
  });

  // Value: protects=a cut across two bodies names each body's edges by the cut step, not only the primary body's;
  // fails_when=views() maps only bodyName (the second body keeps its own extrude's refs, or none); why_new=no runtime
  // test changed two bodies in one step; seam=none; no_claim=that each body is read from its own part (StepResult.bodies):
  // the step's own topology is the union of the parts, so reading it for both bodies names the same refs and stays
  // green; which body is primary (asserted for both alike).
  it("names each body a cut changed by the cut, from that body's part", () => {
    const rt = new CadRuntime(kernel, solver);
    const body = (name: string, call: OpCall) => {
      mutate(rt, { op: "sketch.create", params: { plane: "XY" } }, `${name}'s sketch`);
      mutate(rt, call, `${name}'s profile`);
      mutate(rt, { op: "sketch.finish", params: {} }, "done");
    };
    body("A", { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 40] } });
    expect(mutate(rt, { op: "solid.extrude", params: { distance: 20, name: "A" } }, "the box").ok).toBe(true);
    body("B", { op: "sketch.edit", command: "sketch.circle.center", params: { center: [80, 20], radius: 12 } });
    expect(mutate(rt, { op: "solid.extrude", params: { distance: 40, name: "B" } }, "the cylinder apart").ok).toBe(true);
    // A slab under both: z 0..5 over x 20..100, so each body loses its bottom and both stay.
    body("cut", { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [20, -10], p1: [100, 50] } });
    const cut = mutate(rt, { op: "solid.extrude", params: { distance: 5, operation: "cut" } }, "notch both");
    if (!cut.ok) throw new Error(cut.error.what);
    const cutStep = rt.ops.getState().steps.at(-1)!;
    expect(cutStep.bodies?.map((x) => x.name).sort()).toEqual(["A", "B"]);
    for (const name of ["A", "B"]) {
      const b = cut.snapshot.bodies.find((x) => x.name === name)!;
      expect(b.step).toBe(cutStep.stepId);
      const part = new Set(cutStep.bodies!.find((x) => x.name === name)!.topology.edges.map((e) => e.role));
      const named = b.edges.filter((e) => e.ref);
      expect(named.length).toBeGreaterThan(0);
      expect(named.every((e) => e.ref!.step === cutStep.stepId && part.has(e.ref!.role!))).toBe(true);
    }
  });

  // Every face of either body can be picked, the one along the cut too, and what it is called fits the command it goes to.
  it("names the faces and edges of a split's pieces, each by its own step", () => {
    const rt = new CadRuntime(kernel, solver);
    plate(rt);
    const split = mutate(rt, { op: "execute", id: "solid.split_body", params: { body: rt.snapshot().bodies[0]!.name, plane: { origin: [10, 0, 0], normal: [1, 0, 0] } } }, "in two");
    if (!split.ok) throw new Error(split.error.what);
    const pieces = split.snapshot.bodies;
    expect(pieces).toHaveLength(2);
    for (const b of pieces) {
      expect([b.faces.length, b.edges.length]).toEqual([6, 12]);
      expect([...b.faces, ...b.edges].every((x) => x.ref?.step === b.step)).toBe(true);
      const cut = b.edges.find((e) => e.ref!.role!.includes(":cut"))!;
      expect(mutate(rt, { op: "solid.fillet", params: { edges: [{ step: cut.ref!.step, role: cut.ref!.role! }], radius: 1 } }, "round the cut").ok).toBe(true);
    }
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
    expect(r).toEqual({ kind: "read", ok: true, revision: 2, value: { status: "solved", dof: 2, failing: [], redundant: [], solver: "solidcraft", profiles: 1 } });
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

  // Value: protects=a replay is the client's own: the client that began it is shown the prefix, every other client
  // (an agent beside the UI) reads the open design with its true revision, only the owner shows or ends it, another's
  // change is refused with a fix that does not tell it to end the user's replay, and the owner's disconnect ends it;
  // fails_when=the replay is runtime-wide again (an agent measures a 2-step prefix labelled with the open revision);
  // why_new=code review of the MCP library branch (finding 1); seam=CadRuntime.handle with two sessions.
  it("shows a replay only to the client that began it", () => {
    const rt = new CadRuntime(kernel, solver);
    const ui = rt.connect();
    const agent = rt.connect();
    plate(rt);
    const open = rt.ops.getState();
    expect(rt.handle({ kind: "replay.begin" }, ui).kind).toBe("replay.begun");
    expect(rt.handle({ kind: "replay.show", history: "path", upTo: 2 }, ui)).toMatchObject({ ok: true });
    expect(rt.handle({ kind: "read", id: "sketch.inspect", params: {} }, ui)).toMatchObject({ ok: true, value: { open: true } });
    const state = rt.handle({ kind: "state" }, agent);
    expect(state.kind === "state" && state.state).toMatchObject({ revision: open.revision, steps: { length: open.steps.length } });
    const measured = rt.handle({ kind: "read", id: "inspect.measure", params: {} }, agent);
    expect(measured).toMatchObject({ ok: true, revision: open.revision, value: { bodies: [{ measures: { volume_mm3: expect.closeTo(40 * 30 * 10, 6) } }] } });
    expect(rt.handle({ kind: "replay.show", history: "path", upTo: 1 }, agent)).toMatchObject({ ok: false, error: { code: "Disabled" } });
    const refused = rt.handle({ kind: "apply", mutation: { call: { op: "undo" }, intent: "x", expectedRevision: open.revision } }, agent);
    expect(refused).toMatchObject({ kind: "applied", ok: false, revision: open.revision, error: { code: "Disabled", fix: expect.stringMatching(/^wait/) } });
    rt.handle({ kind: "replay.end" }, agent); // not the agent's replay to end
    expect(rt.replaying).toBe(true);
    rt.disconnect(ui);
    expect(rt.replaying).toBe(false);
  });

  // Value: protects=apply answers a mutation's result and revision (landed or refused) without building a snapshot;
  // fails_when=the tools' mutations mesh every new body again; why_new=code review (finding 8); seam=CadRuntime.handle.
  it("applies a mutation without a snapshot", () => {
    const rt = new CadRuntime(kernel, solver);
    const snapshot = vi.spyOn(rt, "snapshot");
    const r = rt.handle({ kind: "apply", mutation: { call: { op: "sketch.create", params: { plane: "XY" } }, intent: "a sketch", expectedRevision: 0 } });
    expect(r).toMatchObject({ kind: "applied", ok: true, revision: 1, result: { revision: 1 } });
    expect(rt.handle({ kind: "apply", mutation: { call: { op: "sketch.cancel", params: {} }, intent: "stale", expectedRevision: 0 } })).toMatchObject({ kind: "applied", ok: false, revision: 1, error: { code: "Conflict" } });
    expect(snapshot).not.toHaveBeenCalled();
  });

  // Value: protects=a refresh snapshot sends only the meshes the client does not hold (the UI's redraw after an agent's
  // change), a plain one sends them all, and a disconnect request stops the pushes; fails_when=every agent mutation
  // resends every mesh to the UI, or a session that said goodbye is still pushed to; why_new=code review (findings 7
  // and 10); seam=CadRuntime.handle with two sessions.
  it("refreshes with only the new meshes, and stops pushing after a disconnect", () => {
    const rt = new CadRuntime(kernel, solver);
    const pushes: unknown[] = [];
    const ui = rt.connect((p) => pushes.push(p));
    const agent = rt.connect();
    rt.handle({ kind: "snapshot" }, ui);
    plate(rt);
    const first = rt.handle({ kind: "snapshot", refresh: true }, ui);
    if (first.kind !== "snapshot") throw new Error(first.kind);
    const plateMesh = first.snapshot.bodies[0]!.meshId;
    expect(Object.keys(first.snapshot.meshes)).toEqual([plateMesh]);
    const apply = (call: OpCall, intent: string): Response => rt.handle({ kind: "apply", mutation: { call, intent, expectedRevision: rt.ops.revision } }, agent);
    apply({ op: "sketch.create", params: { plane: { origin: [100, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "another");
    apply({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "its outline");
    apply({ op: "sketch.finish", params: {} }, "done");
    apply({ op: "solid.extrude", params: { distance: 5, name: "Other" } }, "a second body");
    const refreshed = rt.handle({ kind: "snapshot", refresh: true }, ui);
    if (refreshed.kind !== "snapshot") throw new Error(refreshed.kind);
    expect(refreshed.snapshot.bodies).toHaveLength(2);
    expect(Object.keys(refreshed.snapshot.meshes)).toEqual(refreshed.snapshot.bodies.filter((b) => b.meshId !== plateMesh).map((b) => b.meshId));
    const full = rt.handle({ kind: "snapshot" }, ui);
    expect(full.kind === "snapshot" && Object.keys(full.snapshot.meshes)).toHaveLength(2);
    expect(rt.handle({ kind: "disconnect" }, ui)).toEqual({ kind: "disconnected" });
    const pushed = pushes.length;
    apply({ op: "undo" }, "after the goodbye");
    expect(pushes).toHaveLength(pushed);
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
