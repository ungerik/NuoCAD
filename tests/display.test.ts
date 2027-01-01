// The reads a UI runtime uses (src/ops/cadops.ts displayBodies, sketches, preview) and the kernel's display mesh
// (the kernel's tessellate): what the viewport draws and picks must be the design the log describes.

import { describe, expect, it } from "vitest";
import { DesignOps } from "../src/ops/cadops.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

const CORNER = "side:l1|side:l2";

describe("tessellate", () => {
  // Value: protects=every face and edge of a body gets its own triangle and segment range in the body's face and
  // edge order, with the topology's centre and midpoint, so a pick maps to a role; fails_when=the
  // ranges are dropped or name another face; why_new=the viewport is the first consumer of meshes;
  // seam=the kernel itself; no_claim=the visual quality of the tessellation.
  it("gives each face and edge a range in topology order", () => {
    const ops = new DesignOps(kernel, solver);
    box(ops, { distance: 20 });
    must(ops.solid.fillet({ edges: { all: ops.getState().steps.at(-1)!.stepId }, radius: 2 }, meta(ops, "round it")));
    for (const b of ops.displayBodies()) {
      const mesh = kernel.take({ op: "tessellate", body: b.body, purpose: "display", tolerance: 0.01 });
      const topo = kernel.take({ op: "topology", body: b.body });
      expect(mesh.faces).toHaveLength(topo.faces.length);
      expect(mesh.edges).toHaveLength(topo.edges.length);
      mesh.faces.forEach((f, k) => {
        expect(f.count).toBeGreaterThan(0);
        expect(f.count % 3).toBe(0);
        expectClose(f.center, topo.faces[k]!.center, 1e-9);
      });
      mesh.edges.forEach((e, k) => {
        expect(e.count % 2).toBe(0);
        expect(e.count).toBeGreaterThan(0);
        expectClose(e.midpoint, topo.edges[k]!.midpoint, 1e-9);
      });
      expect(mesh.indices.length).toBe(mesh.faces.reduce((n, f) => n + f.count, 0));
      expect(mesh.positions.length).toBe(mesh.normals.length);
      expect(mesh.purpose).toBe("display");
    }
  });
});

describe("display reads", () => {
  // Value: protects=the UI sees each sketch with its frame, solved points and curves, open or finished, and each body
  // with the roles of the step that built it; fails_when=sketches are not exposed or the copy aliases replay state;
  // why_new=first UI reads; seam=none; no_claim=sketch kinds beyond the pilot's rectangle.
  it("lists sketches and bodies with their roles", () => {
    const ops = new DesignOps(kernel, solver);
    must(ops.sketch.create({ plane: "XZ" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [40, 30] }, meta(ops, "the outline")));
    let [open] = ops.sketches();
    expect(open).toMatchObject({ closed: false, finished: false, frame: { normal: [0, 1, 0] } });
    expect(open!.curves).toHaveLength(4);
    expect(open!.points.map((p) => p.pos)).toContainEqual([40, 30]);
    (open!.points[0]!.pos as unknown as number[])[0] = 999; // a copy: editing it changes nothing
    expect(ops.sketches()[0]!.points[0]!.pos[0]).not.toBe(999);
    must(ops.sketch.finish({}, meta(ops, "done")));
    [open] = ops.sketches();
    expect(open).toMatchObject({ closed: true, finished: true });
    const e = must(ops.solid.extrude({ distance: 10, name: "Plate" }, meta(ops, "thickness")));
    const [body] = ops.displayBodies();
    expect(body).toMatchObject({ name: "Plate", step: e.feature });
    expect(body!.topology!.edges.map((x) => x.role)).toContain(CORNER);
  });
});

describe("preview", () => {
  // Value: protects=a live preview checks params like the call, builds the draft, and leaves the log, revision,
  // undo/redo and committed operationIds untouched; fails_when=the draft is appended, replaces the state, or is
  // remembered as committed; why_new=guide §11 live preview is new with the UI; seam=none; no_claim=preview speed.
  it("builds a draft without an entry", () => {
    const ops = new DesignOps(kernel, solver);
    const { extrude } = box(ops, { distance: 20 });
    must(ops.undo(meta(ops, "back")));
    must(ops.redo(meta(ops, "forward")));
    must(ops.undo(meta(ops, "back again")));
    const before = ops.getState();
    const entries = ops.entries().length;

    // A new op previewed: an extrude of the finished sketch, 5 mm.
    const p = must(ops.preview((m) => ops.solid.extrude({ distance: 5 }, m)));
    expect(p.result.created_bodies).toHaveLength(1);
    const drafted = p.bodies.find((b) => b.name === p.result.created_bodies[0]);
    expectClose(kernel.take({ op: "measure", body: drafted!.body }).bbox.max, [40, 30, 5]);
    expect(ops.entries()).toHaveLength(entries);
    expect(ops.getState().revision).toBe(before.revision);
    expect(ops.getState().bodies).toEqual(before.bodies);
    expect(ops.getOperation(p.result.operationId).status).toBe("unknown");
    must(ops.redo(meta(ops, "redo still works")));

    // An amend previewed: the extrude at 7 mm, symmetric.
    const a = must(ops.preview((m) => ops.amend(extrude.feature, { distance: 7, extent: "symmetric" }, m)));
    expectClose(kernel.take({ op: "measure", body: a.bodies[0]!.body }).bbox.min, [0, 0, -3.5]);
    expectClose(ops.getState().bodies[0]!.measures.bbox.max, [40, 30, 20]);

    // A refused draft is the same refusal as the call.
    refused(ops.preview((m) => ops.solid.extrude({ distance: -1 }, m)), "BadParams");
  });
});
