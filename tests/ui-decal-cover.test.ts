// The part of a face a decal is drawn on (src/ui/decalCover.ts, after ui-egui ref_images.rs `cover` at 0d753a90): the
// face's display triangles under the picture, clipped to it. Upstream's cases (#25562): a hole cut after a decal shows
// through it, a decal reaching past its face is drawn on the face alone, a decal on a hidden body is not drawn.

import { describe, expect, it } from "vitest";
import type { DisplayTessellation, Vec3 } from "../src/kernel/types.js";
import type { OpCall, Snapshot } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { coverFaces, decalCover, type Cover } from "../src/ui/decalCover.js";
import { kernel, solver } from "./support.js";

/** A PNG's header as upstream's tests write it (sketch_canvas.rs png). */
function png(w: number, h: number): Uint8Array {
  const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const v of [w, h]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  b.push(8, 6, 0, 0, 0, 0, 0, 0, 0);
  return new Uint8Array(b);
}

/** A runtime driven as the app drives it, keeping every mesh it was sent. */
function design() {
  const rt = new CadRuntime(kernel, solver);
  const meshes = new Map<string, DisplayTessellation>();
  let snap: Snapshot | null = null;
  const run = (call: OpCall) => {
    const r = rt.handle({ kind: "mutate", mutation: { call, intent: "test", expectedRevision: snap?.state.revision ?? 0 } });
    if (r.kind !== "mutated" || !r.ok) throw new Error(JSON.stringify(r).slice(0, 400));
    snap = r.snapshot;
    for (const [id, m] of Object.entries(r.snapshot.meshes)) meshes.set(id, m);
    return r;
  };
  const added = rt.handle({ kind: "asset.add", bytes: png(40, 20) });
  const asset = added.kind === "asset.added" && added.ok ? added.asset.asset : "";
  const sketch = (edits: { command: string; params: Record<string, unknown> }[]) => {
    run({ op: "sketch.create", params: { plane: "XY" } });
    for (const e of edits) run({ op: "sketch.edit", command: e.command, params: e.params } as OpCall);
    run({ op: "sketch.finish", params: {} });
  };
  return { run, meshes, asset, sketch, snap: () => snap! };
}

/** The area a cover's triangles take, and whether every texture coordinate is in the picture. */
function area(c: Cover): number {
  let a = 0;
  for (let k = 0; k < c.positions.length; k += 9) {
    const p = (j: number): Vec3 => [c.positions[k + 3 * j]!, c.positions[k + 3 * j + 1]!, c.positions[k + 3 * j + 2]!];
    const [o, b, d] = [p(0), p(1), p(2)];
    const u: Vec3 = [b[0] - o[0], b[1] - o[1], b[2] - o[2]], v: Vec3 = [d[0] - o[0], d[1] - o[1], d[2] - o[2]];
    a += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  return a;
}
const inPicture = (c: Cover) => c.uvs.every((x) => x >= -1e-9 && x <= 1 + 1e-9);

describe("a decal's cover (upstream ref_images.rs cover, #25562)", () => {
  // Value: protects=a decal is drawn on its face alone, a hole cut after it showing through and the part past the face's
  // edge left out, and a hidden body's decal not drawn; fails_when=the whole picture is drawn, the face is looked up by
  // a ref the body no longer carries with no fallback, or the clipping drops or doubles area; why_new=canvas.decal comes
  // into scope (owner, 2026-12-14); seam=CadRuntime snapshots as the app gets them; no_claim=pixels on screen.
  it("is the face under the picture: whole on the face, past its edge cut off, a hole cut later left out, none when hidden", () => {
    const d = design();
    d.sketch([{ command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }]);
    d.run({ op: "solid.extrude", params: { distance: 10, name: "Plate" } });
    // 20 × 10 inside the 40 × 30 top, and 60 × 30 reaching 10 mm past both ends.
    d.run({ op: "execute", id: "canvas.decal", params: { path: d.asset, face: [20, 15, 10], width: 20, name: "Inside" } });
    d.run({ op: "execute", id: "canvas.decal", params: { path: d.asset, face: [20, 15, 10], width: 60, name: "Wide" } });
    const cover = (name: string, hidden: ReadonlySet<string> = new Set()) => {
      const v = d.snap().state.canvases.find((c) => c.name === name)!;
      expect(v.face).toBeTruthy();
      return decalCover(v.corners, coverFaces(v.face!, v.plane, d.snap().bodies, d.meshes, hidden));
    };
    expect(area(cover("Inside"))).toBeCloseTo(200, 6);
    expect(area(cover("Wide"))).toBeCloseTo(40 * 30, 6);
    expect(inPicture(cover("Wide"))).toBe(true);
    expect(cover("Inside", new Set(["Plate"])).positions).toEqual([]);

    // A hole through the middle after the decals: the face's name moves to the cut's step, the flat faces in the
    // picture's plane stand in for it, and the hole shows through.
    d.sketch([{ command: "sketch.circle.center", params: { center: [20, 15], radius: 3 } }]);
    d.run({ op: "solid.extrude", params: { distance: 10, operation: "cut" } });
    const holed = area(cover("Inside"));
    expect(holed).toBeLessThan(200 - 0.95 * Math.PI * 9);
    expect(holed).toBeGreaterThan(200 - 1.05 * Math.PI * 9);
    expect(inPicture(cover("Inside"))).toBe(true);
  });

  it("a canvas lifted off its face is no decal: the view names no face", () => {
    const d = design();
    d.sketch([{ command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }]);
    d.run({ op: "solid.extrude", params: { distance: 10 } });
    d.run({ op: "execute", id: "canvas.insert", params: { path: d.asset, plane: { face: [20, 15, 10] }, offset: 2, name: "Lifted" } });
    d.run({ op: "execute", id: "canvas.insert", params: { path: d.asset, plane: { face: [20, 15, 10] }, name: "On" } });
    const [lifted, on] = d.snap().state.canvases;
    expect(lifted!.face).toBeUndefined();
    expect(on!.face).toMatchObject({ role: "top" });
  });
});
