// The UI runtime (src/runtime/runtime.ts) driven through its protocol as the browser worker drives it: mutations with
// intent and expected revision, snapshots that send each mesh once, pick references that name extrude roles, and
// previews that never commit.

import { describe, expect, it } from "vitest";
import type { Mutation, OpCall, Response, Snapshot } from "../src/runtime/protocol.js";
import { CadRuntime, onPolyline } from "../src/runtime/runtime.js";
import { kernel, solver } from "./support.js";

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
