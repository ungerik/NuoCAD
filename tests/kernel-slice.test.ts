// The methods of the kernel gate's slice that no other test reaches without leaving the slice (tests/kernel-gate/,
// docs/kernel-gate-km0-measuring.md): faceStays, asked of the kernel and through a command as an agent would.

import { describe, expect, it } from "vitest";
import type { GapResult } from "../src/ops/commands/inspect.gap.js";
import { DesignOps } from "../src/ops/cadops.js";
import { type Frame, type RoledBody, type Topology, type Vec3 } from "../src/kernel/types.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

const at = (origin: Vec3): Frame => ({ origin, xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
const block = (origin: Vec3, size: Vec3) => kernel.take({ op: "primitive", solid: { kind: "box", size }, frame: at(origin) });
const roled = (x: { body: RoledBody["body"]; topology: Topology }): RoledBody => ({ body: x.body, faceRoles: x.topology.faces.map((f) => f.role) });
/** The faces of `t` level at `z` that face up, by index. */
const level = (t: Topology, z: number) => t.faces.filter((f) => f.normal[2] > 0.99 && Math.abs(f.center[2] - z) < 1e-6).map((f) => f.index);

describe("a face that stays through the steps between", () => {
  // A plate's top, its left half cut off, and a boss as high put back there: both faces lie on the old top, and only the
  // right half was there on the body between.
  it("is the part that was on every body between, not material put back in its place", () => {
    const plate = block([0, 0, 0], [40, 20, 10]);
    const [top] = level(plate.topology, 10);
    const cut = kernel.take({ op: "boolean", operation: "cut", target: roled(plate), tools: [roled(block([0, 0, 9], [20, 20, 1]))] });
    const joined = kernel.take({ op: "boolean", operation: "join", target: { body: cut.body!, faceRoles: cut.topology.faces.map((f) => f.role) }, tools: [roled(block([5, 8, 9], [3, 3, 1]))] });
    const between = [{ body: cut.body!, faces: level(cut.topology, 10) }];
    expect(between[0]!.faces).toHaveLength(1);
    const now = level(joined.topology, 10);
    expect(now).toHaveLength(2);
    const [boss, half] = [...now].sort((a, b) => joined.topology.faces[a]!.center[0] - joined.topology.faces[b]!.center[0]) as [number, number];
    expectClose(joined.topology.faces[half]!.center, [30, 10, 10]);
    expect(kernel.take({ op: "facesShare", a: joined.body!, face: boss, b: plate.body, other: top! })).toBe("same");
    expect(kernel.take({ op: "faceStays", a: joined.body!, face: half, b: plate.body, other: top!, between })).toBe(true);
    expect(kernel.take({ op: "faceStays", a: joined.body!, face: boss, b: plate.body, other: top!, between })).toBe(false);
    // With no body between, a part in common is enough.
    expect(kernel.take({ op: "faceStays", a: joined.body!, face: boss, b: plate.body, other: top!, between: [] })).toBe(true);
    expect(() => kernel.take({ op: "faceStays", a: joined.body!, face: 99, b: plate.body, other: top!, between: [] })).toThrow(expect.objectContaining({ name: "Error", operation: "faceStays", detail: "no such face", inputSummary: "face 99 of one body on faces of 1 others" }));
    expect(() => kernel.take({ op: "faceStays", a: joined.body!, face: half, b: plate.body, other: 99, between: [] })).toThrow("faceStays: no such face");
  });

  it("is lost to a gap measured from it once only such material is left", () => {
    const ops = new DesignOps(kernel, solver);
    const run = (id: string, params: Record<string, unknown>) => must(ops.execute(id, params, meta(ops, id)));
    const step = run("solid.box", { length: 40, width: 20, height: 10, corner: [0, 0, 0], name: "Plate" }).feature;
    run("solid.box", { length: 1, width: 1, height: 1, corner: [100, 0, 30], name: "Probe" });
    run("solid.box", { length: 20, width: 20, height: 1, corner: [0, 0, 9], operation: "cut", targets: ["Plate"] });
    run("solid.box", { length: 3, width: 3, height: 1, corner: [5, 8, 9], operation: "join", targets: ["Plate"] });
    run("solid.box", { length: 20, width: 20, height: 1, corner: [20, 0, 9], operation: "cut", targets: ["Plate"] });
    const r = must(ops.read("inspect.gap", { a: "Plate", b: "Probe", a_faces: [{ step, role: "+z" }] })) as GapResult;
    expect(r.gap_mm).toBeNull();
    expect(r.lost?.error).toContain("no longer on Plate");
  });
});
