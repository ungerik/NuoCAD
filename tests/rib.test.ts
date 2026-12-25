// solid.rib (upstream crates/engine/src/cmd/features_more.rs rib_like and crates/doc/src/eval_more.rs rib_tool at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6): thin walls along curves of a sketch, filled out to the part, called through
// PilotCadOps as an agent would. Oracle values are those of upstream's own tests (features_more_tests.rs).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { OpResult } from "../src/ops/cadops.js";
import type { RibParams } from "../src/ops/rib.js";
import { expectClose, kernel, meta, must, refused, reopened, solver } from "./support.js";

type P2 = [number, number];
type P3 = [number, number, number];
interface Plane { origin: P3; x_dir: P3; y_dir: P3 }

const design = () => new PilotCadOps(kernel, solver);
const rib = (ops: PilotCadOps, params: Omit<RibParams, "curves"> & { curves?: string[] }) => ops.solid.rib({ curves: ["l1"], ...params }, meta(ops, "a rib"));
const block = (ops: PilotCadOps, length: number, width: number, height: number, corner: P3 = [0, 0, 0], name = "Base") => must(ops.solid.box({ length, width, height, corner, name }, meta(ops, "a block")));
const bodies = (ops: PilotCadOps) => must(ops.inspect.measure({})).bodies;
const volume = (ops: PilotCadOps) => bodies(ops).reduce((v, b) => v + b.measures.volume_mm3!, 0);
const faces = (r: OpResult) => r.faces!.map((f) => f.role);

/** A finished sketch on `plane` of what `draw` draws, its id. */
function sketch(ops: PilotCadOps, plane: Plane, draw: () => void, name?: string): string {
  const s = must(ops.sketch.create({ plane, ...(name ? { name } : {}) }, meta(ops, "a plane")));
  draw();
  must(ops.sketch.finish({}, meta(ops, "done")));
  return s.feature;
}
const line = (ops: PilotCadOps, a: P2, b: P2, id?: string) => must(ops.sketch.line({ points: [a, b], ...(id ? { ids: [id] } : {}) }, meta(ops, "a line")));
const xz = (y: number, z = 0): Plane => ({ origin: [0, y, z], x_dir: [1, 0, 0], y_dir: [0, 0, 1] });
const xy = (z: number, y = 0): Plane => ({ origin: [0, y, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] });

/** Upstream's L bracket (7500 mm³): a plate 40 × 20 × 5 and a wall 5 × 20 × 40 on it, with a line from the wall to the
 *  plate on the plane halfway across. */
function bracket(a: P2 = [5, 25], b: P2 = [25, 5]): PilotCadOps {
  const ops = design();
  block(ops, 40, 20, 5);
  must(ops.solid.box({ length: 5, width: 20, height: 40, corner: [0, 0, 0], operation: "join" }, meta(ops, "a wall")));
  sketch(ops, xz(10), () => line(ops, a, b));
  return ops;
}

describe("solid.rib in the sketch's plane", () => {
  it("fills the corner of a bracket out to its faces, and joins it", () => {
    const ops = bracket();
    expect(volume(ops)).toBeCloseTo(7500, 6);
    const r = must(rib(ops, { thickness: 4 }));
    // The corner under the line is 200 mm², 4 thick.
    expect(volume(ops)).toBeCloseTo(8300, 6);
    expect(bodies(ops)).toHaveLength(1);
    expect(r.warnings).toEqual([]);
    const step = r.feature;
    expect(faces(r).filter((f) => f.includes(step)).map((f) => f.split(`${step}:`)[1]).sort()).toEqual(["bottom", "side:l1", "top"]);
  });

  it("is as thick as asked, by an expression too, and stops at a depth", () => {
    const thin = bracket();
    must(rib(thin, { thickness: "1 + 1" }));
    expect(volume(thin)).toBeCloseTo(7900, 6);
    const short = bracket();
    must(rib(short, { thickness: 4, depth: 2 }));
    expect(volume(short)).toBeGreaterThan(7600);
    expect(volume(short)).toBeLessThan(8300);
  });

  it("refuses curves that face no body, and leaves nothing behind", () => {
    const ops = bracket([5, 125], [25, 125]);
    const steps = ops.entries().length;
    const e = refused(rib(ops, { thickness: 4, flip: true }), "BadParams");
    expect(e.what).toContain("the rib curves do not face a body (give a depth)");
    expect(ops.entries()).toHaveLength(steps);
  });
});

describe("solid.rib along the sketch's normal", () => {
  /** A block 20 × 20 × 10 with a line 16 long on a plane 10 in front of it. */
  const facing = (): PilotCadOps => {
    const ops = design();
    block(ops, 20, 20, 10);
    sketch(ops, xz(-10), () => line(ops, [2, 5], [18, 5]));
    return ops;
  };

  it("runs the line's wall to the body, or as deep as asked", () => {
    const ops = facing();
    const r = must(rib(ops, { thickness: 2, direction: "normal" }));
    // 16 long, 2 thick, 10 to the block.
    expect(volume(ops)).toBeCloseTo(4320, 6);
    expect(bodies(ops)).toHaveLength(1);
    expect(faces(r).filter((f) => f.includes(r.feature)).map((f) => f.split(`${r.feature}:`)[1]).sort()).toEqual(["side:end edge", "side:l1:left", "side:l1:right", "side:start edge", "top"]);
    const deep = facing();
    const apart = must(rib(deep, { thickness: 2, direction: "normal", depth: 4 }));
    expect(volume(deep)).toBeCloseTo(4128, 6);
    expect(apart.warnings?.join(" ")).toContain("the joined piece doesn't touch `Base`, so `Base` is now in 2 separate pieces");
    expect(apart.warnings?.join(" ")).not.toContain("New Body");
  });
});
