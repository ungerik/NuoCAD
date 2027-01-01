// The boolean at the Kernel seam (boolean, meets): join, cut and intersect through OCCT's
// BRepAlgoAPI_Fuse, _Cut and _Common, the faces of the result named after the operand faces they came from (upstream's
// lineage naming: a face keeps its name through a combine, crates/doc/src/lineage.rs at 54dafd85), and the typed
// failures. The ops-level behaviour (solid.combine, extrude join/cut/intersect) is in tests/booleans.test.ts.

import { describe, expect, it } from "vitest";
import { type Body, type Frame, type Profile, type RoledBody, type SpacePiece, type Topology, type Vec2 } from "../src/kernel/types.js";
import { expectClose, kernelFailure, kernel } from "./support.js";

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const rect = (x0: number, y0: number, w: number, h: number): Profile[] => {
  const c: Vec2[] = [[x0, y0], [x0 + w, y0], [x0 + w, y0 + h], [x0, y0 + h]];
  return [{ outer: { segments: c.map((from, i) => ({ kind: "line" as const, from, to: c[(i + 1) % 4]!, curveId: `l${i + 1}` })) }, holes: [], area: w * h }];
};
const circle = (cx: number, cy: number, r: number): Profile[] => [{ outer: { segments: [{ kind: "circle", center: [cx, cy], r, curveId: "c1" }] }, holes: [], area: Math.PI * r * r }];
const up = (distance: number) => ({ type: "distance", distance, direction: "positive" }) as const;
/** An extrude's body with its faces named `<prefix>:<role>`, as a boolean's operand. */
const named = (prefix: string, made: { body: Body; topology: Topology }): RoledBody => ({ body: made.body, faceRoles: made.topology.faces.map((f) => `${prefix}:${f.role}`) });

/** A wall 1 mm thick along `from`–`to` in a tray, from half a millimetre in its floor (z = 3) up to z = 15. */
const wall = (id: string, [ax, ay]: Vec2, [bx, by]: Vec2): RoledBody => {
  const along = Math.hypot(bx - ax, by - ay), x = ((by - ay) / along) * 0.5, y = ((ax - bx) / along) * 0.5;
  const c: Vec2[] = [[ax + x, ay + y], [bx + x, by + y], [bx - x, by - y], [ax - x, ay - y]];
  const outline: Profile[] = [{ outer: { segments: c.map((from, i) => ({ kind: "line" as const, from, to: c[(i + 1) % 4]!, curveId: `l${i + 1}` })) }, holes: [], area: along }];
  return named(id, kernel.take({ op: "extrude", profiles: outline, frame: { ...XY, origin: [0, 0, 2.5] }, extent: up(12.5) }));
};

describe("the kernel boolean", () => {
  // The numbers are those of upstream's solid.web for this grid ("a waffle of 4 by 5" in tests/fixtures/web-grids.json).
  it("joins a grid of walls that cross at one height in one call, every edge named by its two faces", () => {
    const tray = kernel.take({ op: "boolean", operation: "cut", target: named("T", kernel.take({ op: "extrude", profiles: rect(0, 0, 60, 40), frame: XY, extent: up(20) })), tools: [named("I", kernel.take({ op: "extrude", profiles: rect(3, 3, 54, 34), frame: { ...XY, origin: [0, 0, 3] }, extent: up(20) }))] });
    const walls = [
      ...[1, 2, 3, 4].map((i) => wall(`x${i}`, [3, 6.8 * i + 3], [57, 6.8 * i + 3])),
      ...[1, 2, 3, 4, 5].map((i) => wall(`y${i}`, [9 * i + 3, 3], [9 * i + 3, 37])),
    ];
    const r = kernel.take({ op: "boolean", operation: "join", target: { body: tray.body!, faceRoles: tray.topology.faces.map((f) => f.role) }, tools: walls });
    const m = kernel.take({ op: "measure", body: r.body! });
    expectClose(m.volume_mm3, 21180, 1e-9);
    expectClose(m.area_mm2, 19880, 1e-9);
    expect([m.faces, r.pieces]).toEqual([139, 1]);
    const { edges, vertices } = r.topology;
    expect(edges).toHaveLength(m.edges);
    expect(edges.filter((e) => /^(edge|open):/.test(e.role))).toEqual([]);
    expect(new Set([...edges, ...vertices!].map((x) => x.role)).size).toBe(edges.length + vertices!.length);
  });

  // Value: protects=a join measures as upstream's oracle case 13-combine-join (box 40x40x20 + cylinder r12 h40 at (40,20):
  // analytic volume, area, centre of mass, bbox, 9 faces), so flush faces are merged as upstream's flush join merges them;
  // fails_when=SimplifyResult is dropped (the coplanar bottoms stay two faces: 10) or the fuse is wrong; why_new=the
  // seam had no boolean; seam=the kernel's boolean; no_claim=the ops path (tests/booleans.test.ts runs the recipe).
  it("joins as upstream's oracle case 13 measures, flush faces merged", () => {
    const box = kernel.take({ op: "extrude", profiles: rect(0, 0, 40, 40), frame: XY, extent: up(20) });
    const cyl = kernel.take({ op: "extrude", profiles: circle(40, 20, 12), frame: XY, extent: up(40) });
    const r = kernel.take({ op: "boolean", operation: "join", target: named("A", box), tools: [named("B", cyl)] });
    const m = kernel.take({ op: "measure", body: r.body! });
    expectClose(m.volume_mm3, 45571.68026350791, 1e-9);
    expectClose(m.area_mm2, 8634.336052701581, 1e-9);
    expectClose([...m.center_of_mass!], [26.46176756194705, 20, 13.970793611305016], 1e-9);
    expect(m.bbox).toEqual({ min: [0, 0, 0], max: [52, 40, 40] });
    expect(m.faces).toBe(9);
    expect(r.pieces).toBe(1);
  });

  // Value: protects=every face of the result carries the role of the operand face it came from: the merged bottom takes
  // the target's, a wall the tool splits in two is numbered `#2` in position order, the tool's wall and cap keep theirs;
  // edges are named by their two faces, and two edges between the same faces (a circle cut at its seam) get `#2`;
  // fails_when=the history mapping drops a face (a `face:<k>` role), or duplicate roles go unnumbered (a reference would
  // name two edges); why_new=new seam; seam=the kernel's boolean; no_claim=upstream's `#[faces around]` piece names.
  it("names each face after the operand face it came from", () => {
    const box = kernel.take({ op: "extrude", profiles: rect(0, 0, 40, 40), frame: XY, extent: up(20) });
    const cyl = kernel.take({ op: "extrude", profiles: circle(40, 20, 12), frame: XY, extent: up(40) });
    const r = kernel.take({ op: "boolean", operation: "join", target: named("A", box), tools: [named("B", cyl)] });
    expect(r.topology.faces.map((f) => f.role).sort()).toEqual(["A:bottom", "A:side:l1", "A:side:l2", "A:side:l2#2", "A:side:l3", "A:side:l4", "A:top", "B:side:c1", "B:top"]);
    const edges = r.topology.edges.map((e) => e.role);
    expect(new Set(edges).size).toBe(edges.length);
    expect(edges).toContain("A:top|B:side:c1");
    expect(edges.filter((e) => e.startsWith("A:bottom|B:side:c1"))).toEqual(["A:bottom|B:side:c1", "A:bottom|B:side:c1#2"]);
    // The `#2` piece is the one further along x, then y, then z: the wall at x = 40 below y = 8 comes first.
    const l2 = r.topology.faces.filter((f) => f.role.startsWith("A:side:l2")).sort((a, b) => a.role.localeCompare(b.role));
    expect(l2[0]!.center[1]).toBeLessThan(l2[1]!.center[1]);
  });

  // Value: protects=cut and intersect measure analytically (box less / inside a cylinder quarter-overlap), the tool's
  // wall named by its own role in the cut; a cut that takes everything and an intersection of bodies apart answer no body,
  // not an empty one; fails_when=the operations are swapped, or an empty result is returned as a body of no faces;
  // why_new=new seam; seam=the kernel's boolean; no_claim=what the ops make of an empty result (booleans.test.ts).
  it("cuts and intersects, and answers no body when nothing is left", () => {
    const box = kernel.take({ op: "extrude", profiles: rect(0, 0, 40, 40), frame: XY, extent: up(20) });
    const cyl = kernel.take({ op: "extrude", profiles: circle(40, 20, 12), frame: XY, extent: up(40) });
    const half = (Math.PI * 144 * 20) / 2; // the half of the cylinder inside the box, over the box's height
    const cut = kernel.take({ op: "boolean", operation: "cut", target: named("A", box), tools: [{ body: cyl.body, faceRoles: cyl.topology.faces.map((f) => f.role) }] });
    expectClose(kernel.take({ op: "measure", body: cut.body! }).volume_mm3, 40 * 40 * 20 - half, 1e-9);
    expect(cut.topology.faces.map((f) => f.role)).toContain("side:c1");
    const common = kernel.take({ op: "boolean", operation: "intersect", target: named("A", box), tools: [named("B", cyl)] });
    expectClose(kernel.take({ op: "measure", body: common.body! }).volume_mm3, half, 1e-9);
    const inside = kernel.take({ op: "extrude", profiles: rect(-10, -10, 60, 60), frame: XY, extent: up(30) });
    const gone = kernel.take({ op: "boolean", operation: "cut", target: named("A", box), tools: [named("B", inside)] });
    expect(gone).toMatchObject({ body: null, pieces: 0, topology: { faces: [], edges: [] } });
    const far = kernel.take({ op: "extrude", profiles: rect(100, 0, 5, 5), frame: XY, extent: up(5) });
    expect(kernel.take({ op: "boolean", operation: "intersect", target: named("A", box), tools: [named("F", far)] }).body).toBeNull();
  });

  // Value: protects=a join of bodies that do not meet is one body of two solids (upstream keeps pieces that touch nothing
  // in one body), and an intersect's several tools act as one body (upstream intersection_tool_union); fails_when=the
  // pieces count is lost or the tools are intersected with each other first; why_new=new seam; seam=the kernel's boolean;
  // no_claim=upstream's `touching: separate`, which NuoCAD does not port.
  it("counts the pieces of a join apart, and intersects with the tools' union", () => {
    const box = kernel.take({ op: "extrude", profiles: rect(0, 0, 40, 40), frame: XY, extent: up(20) });
    const far = kernel.take({ op: "extrude", profiles: rect(100, 0, 5, 5), frame: XY, extent: up(5) });
    const apart = kernel.take({ op: "boolean", operation: "join", target: named("A", box), tools: [named("F", far)] });
    expect(apart.pieces).toBe(2);
    expectClose(kernel.take({ op: "measure", body: apart.body! }).volume_mm3, 32000 + 125, 1e-9);
    const left = kernel.take({ op: "extrude", profiles: rect(-10, 0, 20, 40), frame: XY, extent: up(20) });
    const right = kernel.take({ op: "extrude", profiles: rect(30, 0, 20, 40), frame: XY, extent: up(20) });
    const both = kernel.take({ op: "boolean", operation: "intersect", target: named("A", box), tools: [named("L", left), named("R", right)] });
    expectClose(kernel.take({ op: "measure", body: both.body! }).volume_mm3, 2 * 10 * 40 * 20, 1e-9);
    expect(both.pieces).toBe(2);
  });

  // Value: protects=meets is true for bodies that overlap, touch, or lie one inside the other, false for bodies apart;
  // fails_when=a body inside another reads as apart (BRepExtrema's inner solution), so a join would leave it a piece;
  // why_new=new seam; seam=the kernel's meets; no_claim=none.
  it("meets bodies that overlap, touch or nest", () => {
    const box = kernel.take({ op: "extrude", profiles: rect(0, 0, 40, 40), frame: XY, extent: up(20) });
    expect(kernel.take({ op: "meets", a: box.body, b: kernel.take({ op: "extrude", profiles: circle(40, 20, 12), frame: XY, extent: up(40) }).body })).toBe(true);
    expect(kernel.take({ op: "meets", a: box.body, b: kernel.take({ op: "extrude", profiles: rect(40, 0, 10, 10), frame: XY, extent: up(5) }).body })).toBe(true);
    expect(kernel.take({ op: "meets", a: box.body, b: kernel.take({ op: "extrude", profiles: rect(10, 10, 5, 5), frame: { ...XY, origin: [0, 0, 5] }, extent: up(5) }).body })).toBe(true);
    // Inside a body an earlier join left, too, which OCCT hands back as a compound.
    const joined = kernel.take({ op: "boolean", operation: "join", target: named("A", box), tools: [named("B", kernel.take({ op: "extrude", profiles: circle(40, 20, 12), frame: XY, extent: up(40) }))] });
    expect(kernel.take({ op: "meets", a: joined.body!, b: kernel.take({ op: "extrude", profiles: rect(10, 10, 5, 5), frame: { ...XY, origin: [0, 0, 5] }, extent: up(5) }).body })).toBe(true);
    expect(kernel.take({ op: "meets", a: box.body, b: kernel.take({ op: "extrude", profiles: rect(100, 0, 5, 5), frame: XY, extent: up(5) }).body })).toBe(false);
  });

  // Value: protects=a boolean without tools, or with an unknown operation, is a typed KernelFailure naming the problem,
  // never an OCCT throw; fails_when=a guard is dropped; why_new=new seam; seam=the kernel's boolean; no_claim=the ops
  // refusals that come first (booleans.test.ts).
  it("refuses a boolean it cannot run with a KernelFailure", () => {
    const box = kernel.take({ op: "extrude", profiles: rect(0, 0, 40, 40), frame: XY, extent: up(20) });
    expect(kernelFailure(() => kernel.take({ op: "boolean", operation: "join", target: named("A", box), tools: [] })).detail).toContain("no tool body");
    expect(kernelFailure(() => kernel.take({ op: "boolean", operation: "xor" as never, target: named("A", box), tools: [named("B", box)] })).detail).toContain("join, cut or intersect");
  });

  // Value: protects=splitting an unnumbered face in a second boolean while a `#2` sibling already exists keeps every face,
  // edge and vertex role unique instead of colliding on `#2`; fails_when=namedTopology numbers duplicates from `#2` without
  // skipping roles already held; why_new=pre-landing review; seam=the kernel's boolean, namedTopology; no_claim=none.
  it("keeps face and edge roles unique when splitting a face whose #2 sibling already exists", () => {
    const box = kernel.take({ op: "extrude", profiles: rect(0, 0, 40, 40), frame: XY, extent: up(20) });
    const n1 = kernel.take({ op: "extrude", profiles: rect(35, 15, 10, 10), frame: XY, extent: up(20) });
    const cut1 = kernel.take({ op: "boolean", operation: "cut", target: named("A", box), tools: [named("N1", n1)] });
    const n2 = kernel.take({ op: "extrude", profiles: rect(35, 5, 10, 5), frame: XY, extent: up(20) });
    const cut2 = kernel.take({ op: "boolean", operation: "cut", target: { body: cut1.body!, faceRoles: cut1.topology.faces.map((f) => f.role) }, tools: [named("N2", n2)] });
    const faceRoles = cut2.topology.faces.map((f) => f.role);
    const edgeRoles = cut2.topology.edges.map((e) => e.role);
    expect(new Set(faceRoles).size).toBe(faceRoles.length);
    expect(new Set(edgeRoles).size).toBe(edgeRoles.length);
    expect(faceRoles.filter((r) => r.startsWith("A:side:l2")).sort()).toEqual(["A:side:l2", "A:side:l2#2", "A:side:l2#3"]);
  });

  // Two tubes that pass through themselves, each of which OCCT calls valid: it cuts them without an error, and merging the
  // faces of what is left read past an array (60 mm round a bend of 15 mm).
  it("refuses a result that is no solid before it merges the faces, and lives on", () => {
    const pieces: SpacePiece[] = [{ kind: "line", from: [0, 0, 0], to: [0, 0, 40], curveId: "a" }, { kind: "arc", center: [15, 0, 40], x: [-1, 0, 0], y: [0, 0, 1], radius: 15, start: 0, end: 180, curveId: "b" }, { kind: "line", from: [30, 0, 40], to: [30, 0, 0], curveId: "c" }];
    const tube = (r: number) => kernel.take({ op: "sweepPath", section: { frame: XY, outer: circle(0, 0, r)[0]!.outer, holes: [] }, path: { pieces }, orientation: "perpendicular" });
    for (const [outer, bore] of [[30, 28.5], [20, 18.5]] as const) expect(kernelFailure(() => kernel.take({ op: "boolean", operation: "cut", target: named("A", tube(outer)), tools: [named("B", tube(bore))] })).detail).toBe("the result is not a valid solid (the kernel could not resolve where the bodies meet)");
    const r = kernel.take({ op: "boolean", operation: "cut", target: named("A", tube(10)), tools: [named("B", tube(8.5))] });
    expectClose(kernel.take({ op: "measure", body: r.body! }).volume_mm3! / (Math.PI * (100 - 8.5 ** 2) * (80 + 15 * Math.PI)), 1, 1e-6);
  });
});
