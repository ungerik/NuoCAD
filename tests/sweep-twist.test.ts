// The twist of solid.sweep (upstream SweepParams.twist, crates/engine/src/cmd/features.rs sweep_options at
// b01cd9515700fedc2f2bc2051b472dc93859d65e), called through PilotCadOps as an agent would. Oracle values are upstream's
// tests' (crates/engine/tests/unit/cmd/sweep_options_tests.rs, crates/kernel-solidcore/src/sweep_path.rs and
// smlib_sweeps.rs), or follow from them: a twist about the path leaves the volume at area × length.

import { describe, expect, it } from "vitest";
import { booleanDoubts, type Triangles } from "../src/kernel/booleanCheck.js";
import { twistCrosses, twistMotion } from "../src/kernel/twist.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import type { Result } from "../src/ops/errors.js";
import type { Vec3 } from "../src/geom/types.js";
import type { Body, RoledBody, SpacePiece, Topology } from "../src/kernel/types.js";
import type { ReplayState } from "../src/ops/replay.js";
import { expectClose, kernel, meta, must, solver } from "./support.js";

const fresh = () => new PilotCadOps(kernel, solver);
const measured = (ops: PilotCadOps, body: string) => must(ops.inspect.measure({ body })).bodies[0]!.measures;
const volume = (ops: PilotCadOps, body: string) => measured(ops, body).volume_mm3!;
const state = (ops: PilotCadOps) => (ops as unknown as { state: ReplayState }).state;
const built = (ops: PilotCadOps, body: string): Body => state(ops).bodies.get(body)!.body;
const topology = (ops: PilotCadOps, body: string): Topology => state(ops).steps.find((s) => s.stepId === state(ops).bodies.get(body)!.step)!.topology!;
/** The surface kinds of a body's faces: plane, cylinder, or OCCT's name of another. */
const kinds = (ops: PilotCadOps, body: string) => kernel.faceSurfaces(built(ops, body)).map((f) => (f.kind === "other" ? f.type : f.kind));
const roles = (ops: PilotCadOps, body: string) => topology(ops, body).faces.map((f) => f.role).sort();
const near = (actual: number, wanted: number, within = 1e-6) => expect(Math.abs(actual - wanted) / wanted).toBeLessThan(within);
/** The XZ plane with its y up world Z. */
const XZ_UP = { origin: [0, 0, 0], x_dir: [1, 0, 0], y_dir: [0, 0, 1] };

/** A refusal whose error says `what`, the design left as it was. */
function no<T>(ops: PilotCadOps, run: () => Result<T>, what: string): void {
  const before = ops.getState().revision, r = run();
  expect(r.ok, what).toBe(false);
  if (!r.ok) {
    expect(JSON.stringify(r.error)).toContain(what);
    expect(r.error.sideEffects).toBe("none");
  }
  expect(ops.getState().revision).toBe(before);
}

type Drawn = Result<{ created?: { curves?: string[] } }>;
/** A finished sketch `name` on `plane` of what `draw` draws; answers the ids of its curves. */
function sketch(ops: PilotCadOps, name: string, plane: unknown, ...draw: (() => unknown)[]): string[] {
  must(ops.sketch.create({ plane, name } as never, meta(ops, `the sketch ${name}`)));
  const ids = draw.flatMap((d) => must(d() as Drawn).created?.curves ?? []);
  must(ops.sketch.finish({}, meta(ops, "done")));
  return ids;
}
const square = (ops: PilotCadOps, h: number, x = 0) => () => ops.sketch.line({ points: [[x - h, -h], [x + h, -h], [x + h, h], [x - h, h]], closed: true }, meta(ops, "a square"));
const circle = (ops: PilotCadOps, radius: number, x = 0) => () => ops.sketch.circleCenter({ center: [x, 0], radius }, meta(ops, "a circle"));
const line = (ops: PilotCadOps, points: [number, number][]) => () => ops.sketch.line({ points }, meta(ops, "a line"));

/** Upstream's setup: the square Q (side 10) on XY and the path P, 40 up the Z axis; `twisted` sweeps Q along P. */
function setup(ops = fresh()) {
  const curves = sketch(ops, "Q", "XY", square(ops, 5));
  const [up] = sketch(ops, "P", XZ_UP, line(ops, [[0, 0], [0, 40]])) as [string];
  const sweep = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Q", path_sketch: "P", path: [up], ...params } as never, meta(ops, "a sweep"));
  return { ops, curves, up, sweep };
}

/** The points of a body's outline at height z, corner after corner (its walls cut by a level plane, each a curve). */
function outlineAt(ops: PilotCadOps, body: string, z: number): Vec3[] {
  return kernel.section(built(ops, body), { origin: [0, 0, z], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] })
    .flatMap((c) => (c.kind === "line" || c.kind === "arc" ? [c.a, c.b] : c.kind === "other" ? [...c.points] : []));
}
/** How far a point lies turned about Z from `from`, in degrees. */
const turned = (p: Vec3, from: readonly [number, number]) => (Math.atan2(p[1] * from[0] - p[0] * from[1], p[0] * from[0] + p[1] * from[1]) * 180) / Math.PI;

describe("solid.sweep with a twist", () => {
  it("up a straight path: area × length, the faces and names of the plain sweep, and √50 of reach at 45 deg (sweep_options_tests.rs)", () => {
    const { ops, curves, sweep } = setup();
    must(sweep({ name: "Plain" }));
    const r = must(sweep({ twist: "90 deg", name: "Twist" }));
    near(volume(ops, "Twist"), 4000);
    expect(roles(ops, "Twist")).toEqual(["end", ...curves.map((c) => `side:${c}`), "start"].sort());
    expect(roles(ops, "Twist")).toEqual(roles(ops, "Plain"));
    const top = () => Math.max(...topology(ops, "Twist").vertices!.filter((v) => v.point[2] > 20).map((v) => v.point[0]));
    expect(top()).toBeCloseTo(5, 6);
    must(ops.amend(r.feature!, { twist: "45 deg" }, meta(ops, "an eighth of a turn")));
    expect(top()).toBeCloseTo(Math.sqrt(50), 6);
    near(volume(ops, "Twist"), 4000);
  });

  it("turns counter-clockwise seen from above going up, half of it at half the height, and the other way for a negative twist (sweep_path.rs)", () => {
    const { ops, sweep } = setup();
    for (const twist of [30, -30]) {
      const name = `T${twist > 0 ? "up" : "down"}`;
      must(sweep({ twist, name }));
      for (const [z, share] of [[40 - 1e-6, 1], [20, 0.5], [10, 0.25]] as const) {
        // The corner that starts at (5, 5): the point at a corner's radius nearest to where it should be.
        const corners = outlineAt(ops, name, z).filter((p) => Math.abs(Math.hypot(p[0], p[1]) - Math.sqrt(50)) < 1e-4);
        expect(corners.length).toBeGreaterThanOrEqual(4);
        expect(Math.min(...corners.map((p) => Math.abs(turned(p, [5, 5]) - twist * share)))).toBeLessThan(1e-3);
      }
    }
    // Down the axis the hand is about the way the path runs: seen from above the end has turned the other way.
    const [down] = sketch(ops, "Down", XZ_UP, line(ops, [[0, 0], [0, -40]])) as [string];
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Down", path: [down], twist: 30, name: "Tdown2" }, meta(ops, "a sweep down")));
    near(volume(ops, "Tdown2"), 4000);
    const end = topology(ops, "Tdown2").vertices!.map((v) => v.point).filter((p) => p[2] < -39);
    expect(end).toHaveLength(4);
    expect(Math.min(...end.map((p) => Math.abs(turned(p, [5, 5]) + 30)))).toBeLessThan(1e-6);
  });

  it("keeps the volume to four turns either way, off the path's axis, with holes and several profiles, and leaves a bore about the axis a cylinder", () => {
    const { ops, up } = setup();
    for (const twist of [1440, -1440]) {
      must(ops.solid.sweep({ sketch: "Q", path_sketch: "P", path: [up], twist, name: `Four${twist}` }, meta(ops, "four turns")));
      near(volume(ops, `Four${twist}`), 4000);
    }
    sketch(ops, "Off", "XY", circle(ops, 5, 3));
    must(ops.solid.sweep({ sketch: "Off", path_sketch: "P", path: [up], twist: 720, name: "Screw" }, meta(ops, "a round section off the axis")));
    near(volume(ops, "Screw"), 1000 * Math.PI);
    sketch(ops, "Bored", "XY", square(ops, 5), circle(ops, 1.5));
    must(ops.solid.sweep({ sketch: "Bored", path_sketch: "P", path: [up], twist: 200, name: "Bored" }, meta(ops, "a bored bar")));
    near(volume(ops, "Bored"), 40 * (100 - 2.25 * Math.PI));
    expect(kinds(ops, "Bored").filter((k) => k === "cylinder")).toHaveLength(1);
    // Holes that turn with the outline: a square one, and a round one beside the axis.
    sketch(ops, "Tube", "XY", square(ops, 5), square(ops, 3));
    must(ops.solid.sweep({ sketch: "Tube", path_sketch: "P", path: [up], twist: 90, name: "Tube" }, meta(ops, "a square tube")));
    near(volume(ops, "Tube"), 40 * (100 - 36));
    sketch(ops, "Beside", "XY", square(ops, 5), circle(ops, 1, 3));
    must(ops.solid.sweep({ sketch: "Beside", path_sketch: "P", path: [up], twist: 360, name: "Beside" }, meta(ops, "a bore that winds")));
    near(volume(ops, "Beside"), 40 * (100 - Math.PI));
    // Two strands of a rope: each profile turns about the path, not about itself.
    sketch(ops, "Strands", "XY", circle(ops, 1, 3), circle(ops, 1, -3));
    must(ops.solid.sweep({ sketch: "Strands", path_sketch: "P", path: [up], twist: 360, name: "Rope" }, meta(ops, "two strands")));
    near(volume(ops, "Rope"), 80 * Math.PI);
    const box = topology(ops, "Rope").faces.filter((f) => f.role.startsWith("end")).map((f) => Math.hypot(f.center[0], f.center[1]));
    expect(box.map((r) => Math.round(r * 1e6) / 1e6)).toEqual([3, 3]);
  });

  it("refuses what is no angle within four turns, with the design unchanged, fresh and by an amend (sweep_options_tests.rs hostile values)", () => {
    const { ops, sweep } = setup();
    const r = must(sweep({ twist: 90, name: "Twist" }));
    for (const twist of ["NaN", 1e300, "1e9 deg", "1441 deg", -1441, "nope", [1, 2], NaN, true, "3 mm"]) {
      no(ops, () => sweep({ twist }), "twist");
      no(ops, () => ops.amend(r.feature!, { twist } as never, meta(ops, "a bad twist")), "twist");
    }
    near(volume(ops, "Twist"), 4000);
  });

  it("takes an expression of a parameter and follows it; an amend with null takes the twist off", () => {
    const { ops, sweep } = setup();
    must(ops.execute("parameters.add", { name: "turn", expression: "30 deg" }, meta(ops, "a parameter")));
    const r = must(sweep({ twist: "turn * 2", name: "Twist" }));
    const reach = () => Math.max(...topology(ops, "Twist").vertices!.filter((v) => v.point[2] > 20).map((v) => v.point[0]));
    expect(reach()).toBeCloseTo(5 * Math.cos(Math.PI / 3) + 5 * Math.sin(Math.PI / 3), 6);
    must(ops.execute("parameters.change", { name: "turn", expression: "22.5 deg" }, meta(ops, "less")));
    expect(reach()).toBeCloseTo(Math.sqrt(50), 6);
    must(ops.amend(r.feature!, { twist: null } as never, meta(ops, "no twist")));
    expect(ops.foldedSteps().find((s) => s.stepId === r.feature)!.params).not.toHaveProperty("twist");
    expect(reach()).toBeCloseTo(5, 9);
    expect(new Set(kinds(ops, "Twist"))).toEqual(new Set(["plane"]));
    // Taking the twist off is tried first too: here the plain bar no longer reaches the pin its corner cut out of.
    const [id] = sketch(ops, "Pin", "XY", circle(ops, 0.5, 6));
    expect(id).toBeDefined();
    must(ops.solid.extrude({ distance: 40, operation: "new", name: "Pin" } as never, meta(ops, "a pin beside the bar")));
    const cut = must(sweep({ twist: 90, operation: "intersect", targets: ["Pin"] }));
    const left = volume(ops, "Pin");
    no(ops, () => ops.amend(cut.feature!, { twist: null } as never, meta(ops, "no twist")), "");
    expect(volume(ops, "Pin")).toBe(left);
  });

  it("keeps the steps on its faces when a twist is put on, changed and taken off", () => {
    const { ops, sweep } = setup();
    const r = must(sweep({ name: "Bar" }));
    sketch(ops, "OnEnd", { face: { step: r.feature!, role: "end" } }, circle(ops, 2));
    must(ops.solid.extrude({ distance: 6, operation: "join", targets: ["Bar"] } as never, meta(ops, "a pin on the end")));
    const names = roles(ops, "Bar");
    for (const twist of [90, 400, -45, null]) {
      must(ops.amend(r.feature!, { twist } as never, meta(ops, "another twist")));
      expect(ops.getState().conflicts).toHaveLength(0);
      expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
      near(volume(ops, "Bar"), 4000 + 24 * Math.PI);
      expect(roles(ops, "Bar")).toEqual(names);
    }
  });

  it("round a circle the last section must land on the first: 180 closes a square, 45 is refused (smlib_sweeps.rs)", () => {
    const ops = fresh();
    sketch(ops, "S", XZ_UP, square(ops, 4, 30));
    const [ring] = sketch(ops, "R", "XY", circle(ops, 30)) as [string];
    const sweep = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "S", path_sketch: "R", path: [ring], ...params } as never, meta(ops, "a ring"));
    for (const twist of [90, 180, 360, -180]) {
      must(sweep({ twist, name: `Ring${twist}` }));
      near(volume(ops, `Ring${twist}`), 64 * 2 * Math.PI * 30);
      expect(topology(ops, `Ring${twist}`).faces).toHaveLength(4);
    }
    for (const twist of [45, 60]) no(ops, () => sweep({ twist }), "return to its starting profile");
  });

  it("along a line, a tangent arc and a line: area × length, the walls named as without the twist, in every orientation", () => {
    const ops = fresh();
    sketch(ops, "S", "XY", square(ops, 3));
    // Up 20, a quarter turn of radius 20 towards +x, and on 20.
    const path = sketch(ops, "J", XZ_UP, line(ops, [[0, 0], [0, 20]]), () => ops.sketch.arcCenterPoint({ center: [20, 20], start: [20, 40], end: [0, 20] } as never, meta(ops, "a bend")), line(ops, [[20, 40], [40, 40]]));
    const sweep = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "S", path_sketch: "J", path, ...params } as never, meta(ops, "a bent bar"));
    must(sweep({ name: "Plain" }));
    for (const [name, orientation] of [["Across", undefined], ["Held", [0, 1, 0]]] as const) {
      must(sweep({ name, twist: 270, ...(orientation ? { orientation } : {}) }));
      near(volume(ops, name), 36 * (40 + 10 * Math.PI));
      expect(roles(ops, name)).toEqual(roles(ops, "Plain"));
    }
    // A twist too small to see: every wall has the name of the plain sweep's wall at the same place.
    must(sweep({ name: "Barely", twist: 1 }));
    const centers = (name: string) => new Map(topology(ops, name).faces.map((f) => [f.role, f.center]));
    const plain = centers("Plain");
    for (const [role, c] of centers("Barely")) expect(Math.hypot(...([0, 1, 2] as const).map((k) => c[k] - plain.get(role)![k])), role).toBeLessThan(0.1);
    no(ops, () => sweep({ twist: 90, orientation: [0, 0, 1] }), "runs along the orientation direction");
  });

  it("a profile drawn part-way up is carried back untwisted to the path's start (smlib_sweeps.rs at_path_start)", () => {
    const { ops, up } = setup();
    sketch(ops, "Mid", { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, square(ops, 5));
    must(ops.solid.sweep({ sketch: "Mid", path_sketch: "P", path: [up], twist: 45, name: "Mid" }, meta(ops, "from part-way")));
    near(volume(ops, "Mid"), 4000);
    const ends = topology(ops, "Mid").vertices!.map((v) => v.point);
    expect(Math.max(...ends.filter((p) => p[2] < 1).map((p) => p[0]))).toBeCloseTo(5, 6);
    expect(Math.max(...ends.filter((p) => p[2] > 39).map((p) => p[0]))).toBeCloseTo(Math.sqrt(50), 6);
  });

  it("refuses a corner in the path unless the profile is carried parallel, and a sweep that runs into itself", () => {
    const { ops, up } = setup();
    const elbow = sketch(ops, "Elbow", XZ_UP, line(ops, [[0, 0], [0, 40], [30, 40]]));
    const along = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Q", path_sketch: "Elbow", path: elbow, ...params } as never, meta(ops, "round a corner"));
    no(ops, () => along({ twist: 90 }), "a twist along a path with corners is not ported yet");
    // An amend that leaves the twist alone is tried first too, or it would take the body away.
    const bar = must(ops.solid.sweep({ sketch: "Q", path_sketch: "P", path: [up], twist: 90, name: "Bar" }, meta(ops, "a twisted bar")));
    no(ops, () => ops.amend(bar.feature!, { path_sketch: "Elbow", path: elbow } as never, meta(ops, "round the corner")), "a twist along a path with corners is not ported yet");
    near(volume(ops, "Bar"), 4000);
    must(along({ name: "Plain" }));
    // Carried parallel no wall is mitred: along two leaning lines the section turns on from the one to the other.
    const lean = sketch(ops, "Lean", XZ_UP, line(ops, [[0, 0], [5, 20], [0, 40]]));
    must(ops.solid.sweep({ sketch: "Q", path_sketch: "Lean", path: lean, orientation: "parallel", twist: 30, name: "Lean" }, meta(ops, "a leaning bar")));
    expect(topology(ops, "Lean").faces).toHaveLength(10);
    // A round profile about the path too, though a twist changes nothing of it: only a twisted sweep looks for a crossing.
    sketch(ops, "Round", "XY", circle(ops, 5));
    const round = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Round", path_sketch: "Elbow", path: elbow, ...params } as never, meta(ops, "a round elbow"));
    no(ops, () => round({ twist: 90 }), "a twist along a path with corners is not ported yet");
    must(round({ name: "Round" }));
    near(volume(ops, "Round"), 25 * Math.PI * 70);
    const [bend] = sketch(ops, "Tight", XZ_UP, () => ops.sketch.arcCenterPoint({ center: [6, 0], start: [6, 6], end: [0, 0] } as never, meta(ops, "a tight bend"))) as [string];
    no(ops, () => ops.solid.sweep({ sketch: "Q", path_sketch: "Tight", path: [bend], twist: 90 }, meta(ops, "too tight")), "crosses itself");
  });

  it("joins, cuts and intersects: the parts add up", () => {
    const { ops, sweep } = setup();
    const target = (name: string) => {
      sketch(ops, `Rod ${name}`, "XY", circle(ops, 6));
      must(ops.solid.extrude({ distance: 40, operation: "new", name } as never, meta(ops, "a rod")));
    };
    for (const operation of ["cut", "intersect", "join"] as const) {
      target(operation);
      must(sweep({ twist: 360, operation, targets: [operation] }));
    }
    const rod = 36 * 40 * Math.PI, common = volume(ops, "intersect");
    // The square within the circle at every height: what a circle of 6 keeps of a square of 10.
    const a = Math.acos(5 / 6), kept = 36 * Math.PI - 4 * 36 * (a - Math.sin(a) * Math.cos(a));
    near(common, 40 * kept, 1e-5);
    near(volume(ops, "cut"), rod - common, 1e-5);
    near(volume(ops, "join"), rod + 4000 - common, 1e-5);
  });

  it("two twists in opposite hands: refused where the kernel loses their overlap, right with one a little larger", () => {
    const { ops, up, sweep } = setup();
    must(sweep({ twist: 90, name: "Right" }));
    no(ops, () => sweep({ twist: -90, operation: "intersect", targets: ["Right"] }), "one of the bodies a little larger");
    sketch(ops, "Larger", "XY", square(ops, 5.01));
    must(ops.solid.sweep({ sketch: "Larger", path_sketch: "P", path: [up], twist: -90, operation: "intersect", targets: ["Right"] }, meta(ops, "a knurl")));
    // Two equal squares turned φ apart share 200 / (1 + sin φ + cos φ), over the half turn between them 400 ln 2 / π on average.
    near(volume(ops, "Right"), (40 * 400 * Math.LN2) / Math.PI, 3e-3);
    // Bars fifty times as long as thick: the check goes by their thickness, or it would not see that nothing is left.
    const [long] = sketch(ops, "Long", XZ_UP, line(ops, [[0, 0], [0, 2000]])) as [string];
    const bar = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Q", path_sketch: "Long", path: [long], ...params } as never, meta(ops, "a long bar"));
    must(bar({ twist: 90, name: "LongBar" }));
    no(ops, () => bar({ twist: -90, operation: "intersect", targets: ["LongBar"] }), "one of the bodies a little larger");
    // Twenty thousand times as long: a second look with coarser triangles would leave out all of a bar this thin.
    const [wire] = sketch(ops, "Wire", XZ_UP, line(ops, [[0, 0], [0, 4000]])) as [string];
    sketch(ops, "Thin", "XY", square(ops, 0.1));
    const thin = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Thin", path_sketch: "Wire", path: [wire], ...params } as never, meta(ops, "a thin bar"));
    must(thin({ twist: 90, name: "ThinBar" }));
    no(ops, () => thin({ twist: -90, operation: "cut", targets: ["ThinBar"] }), "one of the bodies a little larger");
    // Half as thick no triangles show anything of it, and points in the bars are asked instead.
    sketch(ops, "Thinner", "XY", square(ops, 0.05));
    const thinner = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Thinner", path_sketch: "Wire", path: [wire], ...params } as never, meta(ops, "a thinner bar"));
    must(thinner({ twist: 90, name: "Thinner" }));
    for (const operation of ["cut", "intersect"]) no(ops, () => thinner({ twist: -90, operation, targets: ["Thinner"] }), "one of the bodies a little larger");
  });

  it("tells what the kernel lost of a wire a metre long from wires that do not meet", () => {
    const ops = fresh();
    const [up] = sketch(ops, "Metre", XZ_UP, line(ops, [[0, 0], [0, 1000]])) as [string];
    const wire = (profile: string, params: Record<string, unknown>) => ops.solid.sweep({ sketch: profile, path_sketch: "Metre", path: [up], ...params } as never, meta(ops, "a wire"));
    // Of a third of a turn each way the kernel answers nothing for the cut, and the first wire alone for the join.
    sketch(ops, "Square", "XY", square(ops, 0.1));
    must(wire("Square", { twist: 120, name: "Wire" }));
    for (const operation of ["cut", "join"]) no(ops, () => wire("Square", { twist: -120, operation, targets: ["Wire"] }), "one of the bodies a little larger");
    // Two strands 1 mm apart, and a rod on a plate: the join is all of both.
    sketch(ops, "Two", "XY", circle(ops, 0.5, -1), circle(ops, 0.5, 1));
    must(wire("Two", { twist: 90, name: "Strands" }));
    near(volume(ops, "Strands"), 500 * Math.PI);
    sketch(ops, "Ground", "XY", square(ops, 100));
    must(ops.solid.extrude({ distance: 5, direction: "negative", name: "Plate" } as never, meta(ops, "a plate")));
    sketch(ops, "One", "XY", circle(ops, 0.5, 1));
    must(wire("One", { twist: 720, operation: "join", targets: ["Plate"] }));
    near(volume(ops, "Plate"), 200_000 + 250 * Math.PI);
  }, 60_000);

  it("refuses the same bar twisted hard the other way, which the kernel may not come back from, but not one after the other", () => {
    const { ops, up, sweep } = setup();
    must(sweep({ twist: 224, name: "Right" }));
    for (const operation of ["intersect", "cut", "join"]) no(ops, () => sweep({ twist: -112, operation, targets: ["Right"] }), "make one of the two about 1% larger or smaller");
    // Seen from its other end a bar keeps its hand.
    const [down] = sketch(ops, "Down", XZ_UP, line(ops, [[0, 40], [0, 0]])) as [string];
    sketch(ops, "Top", { origin: [0, 0, 40], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, square(ops, 5));
    no(ops, () => ops.solid.sweep({ sketch: "Top", path_sketch: "Down", path: [down], twist: -112, operation: "cut", targets: ["Right"] }, meta(ops, "from the top")), "make one of the two about 1% larger or smaller");
    sketch(ops, "Larger", "XY", square(ops, 5.05));
    must(ops.solid.sweep({ sketch: "Larger", path_sketch: "P", path: [up], twist: -112, operation: "intersect", targets: ["Right"] }, meta(ops, "a knurl")));
    // A bar that turns back half-way: two bars, end to end.
    must(sweep({ twist: 400, name: "Lower" }));
    const [on] = sketch(ops, "On", XZ_UP, line(ops, [[0, 40], [0, 80]])) as [string];
    must(ops.solid.sweep({ sketch: "Top", path_sketch: "On", path: [on], twist: -400, operation: "join", targets: ["Lower"] }, meta(ops, "turned back")));
    near(volume(ops, "Lower"), 8000);
  }, 60_000);

  it("adds up how far two such bars turn along a path of several pieces, and by outline where one has a hole", () => {
    const { ops, up, sweep } = setup();
    const two = sketch(ops, "Two", XZ_UP, line(ops, [[0, 0], [0, 20], [0, 40]]));
    for (const [name, path] of [["Whole", { path_sketch: "P", path: [up] }], ["Halves", { path_sketch: "Two", path: two }]] as const) must(sweep({ ...path, twist: 224, name }));
    // 168 degrees a piece, 336 in all.
    for (const target of ["Whole", "Halves"]) no(ops, () => sweep({ path_sketch: "Two", path: two, twist: -112, operation: "intersect", targets: [target] }), "make one of the two about 1% larger or smaller");
    // Eight corners, each at a reach of its own, and in one of the two a square hole that turns with it.
    const eight = () => ops.sketch.line({ points: Array.from({ length: 8 }, (_, i) => [0.6 + 6 * Math.cos((i * Math.PI) / 4), 0.22 + 6 * Math.sin((i * Math.PI) / 4)]), closed: true } as never, meta(ops, "an octagon"));
    sketch(ops, "Eight", "XY", eight);
    sketch(ops, "Tube", "XY", eight, square(ops, 1));
    must(sweep({ sketch: "Tube", twist: 1000, name: "Tube" }));
    no(ops, () => sweep({ sketch: "Eight", twist: -500, operation: "intersect", targets: ["Tube"] }), "make one of the two about 1% larger or smaller");
  }, 60_000);

  it("goes by what is left of two such bars: apart they join, bored or as a socket they are refused as well", () => {
    const { ops, sweep } = setup();
    // Two halves of opposite bars, one on the other.
    const slab = (name: string, z: number, targets: string) => {
      sketch(ops, name, { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, square(ops, 20));
      must(ops.solid.extrude({ distance: 20, operation: "cut", targets: [targets] } as never, meta(ops, "half of it")));
    };
    must(sweep({ twist: 180, name: "Low" }));
    slab("Above", 20, "Low");
    must(sweep({ twist: -180, name: "High" }));
    slab("Below", 0, "High");
    must(ops.solid.combine({ target: "Low", tools: ["High"], operation: "join" } as never, meta(ops, "one bar")));
    near(volume(ops, "Low"), 4000);
    // Bored along its axis, and cut out of a rod: the walls that cross are the same.
    must(sweep({ twist: 224, name: "Bored" }));
    sketch(ops, "Bore", "XY", circle(ops, 1));
    must(ops.solid.extrude({ distance: 40, operation: "cut", targets: ["Bored"] } as never, meta(ops, "a bore")));
    no(ops, () => sweep({ twist: -112, operation: "intersect", targets: ["Bored"] }), "make one of the two about 1% larger or smaller");
    sketch(ops, "Rod", "XY", circle(ops, 12));
    must(ops.solid.extrude({ distance: 40, operation: "new", name: "Socket" } as never, meta(ops, "a rod")));
    must(sweep({ twist: 224, operation: "cut", targets: ["Socket"] }));
    no(ops, () => sweep({ twist: -112, operation: "cut", targets: ["Socket"] }), "make one of the two about 1% larger or smaller");
  }, 60_000);

  it("refuses two such bars also when a round part takes up most of their profile, and when both are tools of a third", () => {
    const { ops, up, sweep } = setup();
    const drop = [line(ops, [[2, -4], [7, 0], [2, 4]]), () => ops.sketch.arcCenterPoint({ center: [-0.0385, 0], start: [2, 4], end: [2, -4] } as never, meta(ops, "254 deg of arc"))];
    sketch(ops, "Drop", "XY", ...drop);
    const teardrop = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Drop", path_sketch: "P", path: [up], ...params } as never, meta(ops, "a teardrop"));
    must(teardrop({ twist: 224, name: "Drop" }));
    no(ops, () => teardrop({ twist: -112, operation: "intersect", targets: ["Drop"] }), "make one of the two about 1% larger or smaller");
    for (const [name, twist] of [["Right", 224], ["Left", -112]] as const) must(sweep({ twist, name }));
    must(sweep({ name: "Plain" }));
    must(ops.solid.combine({ target: "Plain", tools: ["Right", "Left"], operation: "join" } as never, meta(ops, "all three")));
    expect(ops.getState().steps.at(-1)).toMatchObject({ status: "failed", error: expect.stringContaining("make one of the two about 1% larger or smaller") });
  }, 60_000);

  it("does not go by the size of a chip far from the twisted tool, which would take a minute", () => {
    const { ops, sweep } = setup();
    sketch(ops, "Base", "XY", square(ops, 30));
    must(ops.solid.extrude({ distance: 40, name: "Block" } as never, meta(ops, "a block")));
    sketch(ops, "Dot", "XY", square(ops, 0.025, 40));
    must(ops.solid.extrude({ distance: 0.05, operation: "join", targets: ["Block"] } as never, meta(ops, "a chip beside it")));
    must(sweep({ twist: 180, operation: "cut", targets: ["Block"] }));
    near(volume(ops, "Block"), 3600 * 40 - 4000 + 0.05 ** 3, 1e-9);
  }, 20_000);

  it("finds what is lost between two long bars twisted by nearly the same angle, thin as it is", () => {
    const ops = fresh();
    const [long] = sketch(ops, "Long", XZ_UP, line(ops, [[0, 0], [0, 1700]])) as [string];
    sketch(ops, "Flat", "XY", () => ops.sketch.line({ points: [[-5.25, -1.05], [5.25, -1.05], [5.25, 1.05], [-5.25, 1.05]], closed: true }, meta(ops, "a flat bar")));
    const bar = (twist: number, params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Flat", path_sketch: "Long", path: [long], twist, ...params } as never, meta(ops, "a bar"));
    must(bar(10, { name: "Bar" }));
    // 0.55% of the bar lies outside the other, in slivers up to 0.05 mm thick; the kernel cuts off a thirtieth of them.
    for (const operation of ["cut", "join", "intersect"]) no(ops, () => bar(9.5, { operation, targets: ["Bar"] }), "the kernel lost part of a body");
  }, 60_000);

  it("joins a wire to its other half where that has a tiny loose piece", () => {
    const frame = (z: number) => ({ origin: [0, 0, z], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }) as const;
    const prism = (half: number, x: number, z: number, long: number, twist: number): RoledBody => {
      const corners = [[x - half, -half], [x + half, -half], [x + half, half], [x - half, half]] as [number, number][];
      const made = kernel.sweepPath({ frame: frame(z), outer: { segments: corners.map((from, i) => ({ kind: "line" as const, from, to: corners[(i + 1) % 4]!, curveId: `c${i}` })) }, holes: [] }, { pieces: [{ kind: "line", from: [x, 0, z], to: [x, 0, z + long], curveId: "p" }] }, "perpendicular", twist);
      return { body: made.body, faceRoles: made.topology.faces.map((f) => f.role) };
    };
    const more = kernel.boolean("join", prism(0.05, 0, 400_000, 1, 0), [prism(0.001, 10, 400_000, 0.002, 0)]);
    const whole = kernel.boolean("join", prism(0.05, 0, 0, 400_000, 90), [{ body: more.body!, faceRoles: more.topology!.faces.map((f) => f.role) }]);
    near(kernel.measure(whole.body!).volume_mm3!, 4000.01);
  }, 60_000);

  it("does not take a fault in a wall's triangles for a loss", () => {
    // OCCT's mesh of what this cut leaves is 0.7% off the solid at each of the three tolerances tried; the solid is right.
    const { ops, up } = setup();
    const one: [number, number][] = [[5.057062526878352, -2.2119082246936594], [2.3721943826259255, 4.896776368946086]], other: [number, number][] = [[2.4744893100973746, -2.68288493056838], [3.4034564600241293, 1.7539177806416253]];
    const turn = (p: [number, number][], deg: number) => p.map(([x, y]): [number, number] => { const a = (deg * Math.PI) / 180; return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]; });
    for (const [name, half] of [["One", one], ["Other", other]] as const) sketch(ops, name, "XY", () => ops.sketch.line({ points: [...half, ...turn(half, 180)], closed: true }, meta(ops, "a rectangle")));
    const twisted = (of: string, twist: number, params: Record<string, unknown>) => ops.solid.sweep({ sketch: of, path_sketch: "P", path: [up], twist, ...params } as never, meta(ops, `${of} twisted`));
    for (const name of ["Cut", "Shared"]) must(twisted("One", -99.67993779558685, { name }));
    const whole = volume(ops, "Cut");
    must(twisted("Other", -220.7145304282729, { operation: "cut", targets: ["Cut"] }));
    must(twisted("Other", -220.7145304282729, { operation: "intersect", targets: ["Shared"] }));
    near(volume(ops, "Cut") + volume(ops, "Shared"), whole);
  }, 60_000);

  it("does not let a loose chip of the target loosen what it lets pass of the bars beside it", () => {
    for (const chip of [0.05, 1]) {
      const { ops, sweep } = setup();
      sketch(ops, "Ring", "XY", square(ops, 50), square(ops, 40));
      must(ops.solid.extrude({ distance: 40, name: "Frame" } as never, meta(ops, "a frame round the bar")));
      sketch(ops, "Dot", { origin: [30, 30, 0], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, square(ops, chip / 2));
      must(ops.solid.extrude({ distance: chip, operation: "join", targets: ["Frame"] } as never, meta(ops, "a chip in its opening")));
      must(sweep({ twist: 0.2, operation: "join", targets: ["Frame"] }));
      // The corners the second bar adds are 7 mm³, and the kernel adds none.
      no(ops, () => sweep({ twist: -0.2, operation: "join", targets: ["Frame"] }), "the kernel lost part of a body");
    }
  }, 60_000);

  it("sees two small tools vanish that cross each other beside the target", () => {
    const { ops } = setup();
    sketch(ops, "Base", "XY", square(ops, 250));
    must(ops.solid.extrude({ distance: 20, name: "Plate" } as never, meta(ops, "a plate")));
    sketch(ops, "Knob", "XY", square(ops, 10, 250));
    must(ops.solid.extrude({ distance: 40, operation: "new", name: "Knob" } as never, meta(ops, "a knob on its edge")));
    sketch(ops, "Small", "XY", square(ops, 0.5, 400));
    const [far] = sketch(ops, "Far", XZ_UP, line(ops, [[400, 0], [400, 40]])) as [string];
    for (const [name, twist] of [["Right", 90], ["Left", -90]] as const) must(ops.solid.sweep({ sketch: "Small", path_sketch: "Far", path: [far], twist, name }, meta(ops, "a small bar")));
    must(ops.solid.combine({ target: "Plate", tools: ["Knob", "Right", "Left"], operation: "join" } as never, meta(ops, "all of them")));
    expect(ops.getState().steps.at(-1)).toMatchObject({ status: "failed", error: expect.stringContaining("the kernel lost part of a body") });
  }, 60_000);

  it("refuses opposite hands along a straight Bézier curve before the boolean, however unevenly its points lie", () => {
    // The kernel runs for minutes on such a pair, or for ever. Uneven points turn the bar unevenly along the curve's parameter.
    const corners: [number, number][] = [[-5, -5], [5, -5], [5, 5], [-5, 5]], outer = { segments: corners.map((from, i) => ({ kind: "line" as const, from, to: corners[(i + 1) % 4]!, curveId: `c${i}` })) };
    const bar = (twist: number) => {
      const made = kernel.sweepPath({ frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, outer, holes: [] }, { pieces: [{ kind: "bezier", points: [[0, 0, 0], [0, 0, 5], [0, 0, 18], [0, 0, 40]], curveId: "b" }] }, "perpendicular", twist);
      return { body: made.body, faceRoles: made.topology.faces.map((f) => f.role) };
    };
    expect(() => kernel.boolean("intersect", bar(224), [bar(-112)])).toThrow(/opposite hands/);
  });

  it("joins a coil wound flush on a rod, which share a round wall", () => {
    // The triangles of the wall they share leave a gap of micrometres between the two, which is no loss.
    const ops = fresh();
    sketch(ops, "Rod", "XY", circle(ops, 30));
    must(ops.solid.extrude({ distance: 2.4, name: "Core" } as never, meta(ops, "a rod")));
    const before = volume(ops, "Core");
    must(ops.solid.coil({ base: [0, 0, 0.3], diameter: 60, section: "square", section_size: 0.3, section_position: "outside", revolutions: 2, pitch: 0.9, operation: "join", targets: ["Core"] } as never, meta(ops, "wire round it")));
    near(volume(ops, "Core") - before, 34.0988, 1e-4);
  });

  it("joins two shafts end to end that are threaded in opposite hands", () => {
    const ops = fresh();
    const half = (z: number, hand: string, name: string) => {
      sketch(ops, `Round${name}`, { origin: [0, 0, z], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, circle(ops, 5));
      const r = must(ops.solid.extrude({ distance: 15, operation: "new", name } as never, meta(ops, "a shaft")));
      must(ops.solid.thread({ face: { step: r.feature!, role: r.faces!.map((f) => f.role).find((x) => /side:/.test(x))! }, designation: "M10", modeled: true, hand } as never, meta(ops, "a thread")));
    };
    half(0, "right", "A");
    half(15, "left", "B");
    const whole = volume(ops, "A") + volume(ops, "B");
    must(ops.solid.combine({ target: "A", tools: ["B"], operation: "join" } as never, meta(ops, "a stud")));
    near(volume(ops, "A"), whole, 1e-5);
  }, 60_000);

  it("looks at a small solid of a body as closely as at a large one beside it", () => {
    const { ops, sweep } = setup();
    for (const [name, twist, x] of [["Right", 90, 400], ["Left", -90, -270]] as const) {
      must(sweep({ twist, name }));
      sketch(ops, `Plate${name}`, "XY", square(ops, 250, x));
      must(ops.solid.extrude({ distance: 40, operation: "join", targets: [name] } as never, meta(ops, "a plate beside it")));
    }
    // The plates lie apart. The bars share all but their corners, and the kernel finds nothing.
    must(ops.solid.combine({ target: "Right", tools: ["Left"], operation: "intersect" } as never, meta(ops, "what they share")));
    expect(ops.getState().steps.at(-1)).toMatchObject({ status: "failed" });
  }, 60_000);

  it("keeps the names of walls along two straight pieces of path however far it is twisted", () => {
    const ops = fresh();
    sketch(ops, "Bored", "XY", square(ops, 5), circle(ops, 1));
    const path = sketch(ops, "P", XZ_UP, line(ops, [[0, 0], [0, 20]]), line(ops, [[0, 20], [0, 40]]));
    const made = must(ops.solid.sweep({ sketch: "Bored", path_sketch: "P", path, twist: 90, name: "Bar" } as never, meta(ops, "a bored bar")));
    const heights = () => Object.fromEntries(topology(ops, "Bar").faces.map((f) => [f.role, Math.round(f.center[2])]));
    const first = heights();
    for (const twist of [360, 540, -200, 1000]) {
      must(ops.amend(made.feature, { twist }, meta(ops, "further")));
      expect(heights()).toEqual(first);
    }
  }, 60_000);

  it("joins the strands of a cable in seconds: the points it checks them by are shared out among them", () => {
    const ops = fresh(), at = (i: number): [number, number] => [2.2 * Math.cos((i * Math.PI) / 6), 2.2 * Math.sin((i * Math.PI) / 6)];
    sketch(ops, "Ring", "XY", ...Array.from({ length: 12 }, (_, i) => () => ops.sketch.circleCenter({ center: at(i), radius: 0.5 }, meta(ops, "a strand"))));
    const [up] = sketch(ops, "P", XZ_UP, line(ops, [[0, 0], [0, 100]])) as [string];
    must(ops.solid.sweep({ sketch: "Ring", path_sketch: "P", path: [up], twist: 360, name: "Cable" }, meta(ops, "a cable")));
    near(volume(ops, "Cable"), 12 * 25 * Math.PI);
  }, 60_000);

  it("refuses a boolean that loses the sliver between two nearly equal bars, and lets a tool take a whole bar", () => {
    const { ops, up, sweep } = setup();
    // The kernel answers an empty intersection for a bar and the same bar twisted by 0.2 deg, and all of it for the cut.
    must(sweep({ name: "Plain" }));
    for (const operation of ["intersect", "cut"]) no(ops, () => sweep({ twist: 0.2, operation, targets: ["Plain"] }), "one of the bodies a little larger");
    // Joined, two bars 0.2 deg apart are 0.09% more than one; the kernel answers one of them.
    must(sweep({ twist: 0.1, name: "Turned" }));
    no(ops, () => sweep({ twist: -0.1, operation: "join", targets: ["Turned"] }), "one of the bodies a little larger");
    // A small bar: the 0.17% that is lost is nowhere thicker than 0.0035 mm.
    sketch(ops, "Small", "XY", square(ops, 0.5));
    const [short] = sketch(ops, "Short", XZ_UP, line(ops, [[0, 0], [0, 4]])) as [string];
    const small = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Small", path_sketch: "Short", path: [short], ...params } as never, meta(ops, "a small bar"));
    must(small({ twist: 0.2, name: "SmallBar" }));
    no(ops, () => small({ twist: -0.2, operation: "join", targets: ["SmallBar"] }), "one of the bodies a little larger");
    // A strip 0.05 mm thick: 1.3% more than one of them, nowhere thicker than 0.0027 mm.
    sketch(ops, "Strip", "XY", () => ops.sketch.line({ points: [[-0.5, -0.025], [0.5, -0.025], [0.5, 0.025], [-0.5, 0.025]], closed: true }, meta(ops, "a strip")));
    const strip = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Strip", path_sketch: "Short", path: [short], ...params } as never, meta(ops, "a strip"));
    must(strip({ name: "FlatStrip" }));
    no(ops, () => strip({ twist: 0.3, operation: "join", targets: ["FlatStrip"] }), "one of the bodies a little larger");
    // A strip 0.005 mm thick: the kernel loses 2% of it, all of it nearer the walls than its point search can tell.
    sketch(ops, "Foil", "XY", () => ops.sketch.line({ points: [[-0.5, -0.0025], [0.5, -0.0025], [0.5, 0.0025], [-0.5, 0.0025]], closed: true }, meta(ops, "a foil")));
    const foil = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Foil", path_sketch: "Short", path: [short], ...params } as never, meta(ops, "a foil"));
    must(foil({ name: "FlatFoil" }));
    no(ops, () => foil({ twist: 0.05, operation: "join", targets: ["FlatFoil"] }), "one of the bodies is too thin");
    // Nothing is left of a bar inside a larger one, 0.01 mm under its walls.
    must(sweep({ twist: 90, name: "Inner" }));
    sketch(ops, "Outer", "XY", square(ops, 5.01));
    must(ops.solid.sweep({ sketch: "Outer", path_sketch: "P", path: [up], twist: 90, operation: "cut", targets: ["Inner"] }, meta(ops, "cut all of it away")));
    expect(state(ops).bodies.has("Inner")).toBe(false);
  });

  it("keeps the names of two profiles' far ends when half a turn makes them change places", () => {
    const ops = fresh();
    sketch(ops, "Two", "XY", circle(ops, 1, -5), circle(ops, 2, 5));
    const [up] = sketch(ops, "P", XZ_UP, line(ops, [[0, 0], [0, 40]])) as [string];
    const two = must(ops.solid.sweep({ sketch: "Two", path_sketch: "P", path: [up], name: "Strands" } as never, meta(ops, "two rods")));
    /** Which wall each end belongs to. */
    const ends = () => topology(ops, "Strands").edges.map((e) => e.role).filter((r) => /\b(start|end)\b/.test(r)).sort();
    const plain = ends(), [left] = topology(ops, "Strands").faces.filter((f) => f.role === "end");
    expect(plain).toHaveLength(4);
    must(ops.amend(two.feature, { twist: 180 }, meta(ops, "round each other")));
    expect(ends()).toEqual(plain);
    const [now] = topology(ops, "Strands").faces.filter((f) => f.role === "end");
    expectClose(now!.center[0], -left!.center[0], 1e-6);
  });

  it("keeps the one end two touching profiles share, whichever was found first", () => {
    const ops = fresh();
    // Split at x = -1; the profiles run from the right one to the left one.
    sketch(ops, "Split", "XY", line(ops, [[6, -4], [-6, -4], [-6, 4], [6, 4], [6, -4]]), line(ops, [[-1, -4], [-1, 4]]));
    const [up] = sketch(ops, "P", XZ_UP, line(ops, [[0, 0], [0, 40]])) as [string];
    const bar = must(ops.solid.sweep({ sketch: "Split", path_sketch: "P", path: [up], name: "Bar" } as never, meta(ops, "a split bar")));
    const plain = roles(ops, "Bar").filter((r) => !r.startsWith("side:"));
    expect(plain).toEqual(["end", "start"]);
    must(ops.amend(bar.feature, { twist: 30 }, meta(ops, "twisted")));
    expect(roles(ops, "Bar").filter((r) => !r.startsWith("side:"))).toEqual(plain);
    // The flat walls the two share are two each with a twist, and stay with their profiles however far it goes.
    const edges = () => topology(ops, "Bar").edges.map((e) => e.role).sort(), walls = edges();
    expect(roles(ops, "Bar").filter((r) => r.includes("#2"))).toHaveLength(2);
    for (const twist of [90, 180, 270]) {
      must(ops.amend(bar.feature, { twist }, meta(ops, "further")));
      expect(edges(), `${twist} deg`).toEqual(walls);
    }
  });

  it("keeps the walls two profiles have on one curve apart, however far they turn", () => {
    const ops = fresh();
    // Two bars standing on one line.
    sketch(ops, "Two", "XY", line(ops, [[-10, 0], [10, 0]]), line(ops, [[-10, 0], [-10, 4], [-5, 4], [-5, 0]]), line(ops, [[5, 0], [5, 4], [10, 4], [10, 0]]));
    const [up] = sketch(ops, "P", XZ_UP, line(ops, [[0, 0], [0, 40]])) as [string];
    const two = must(ops.solid.sweep({ sketch: "Two", path_sketch: "P", path: [up], name: "Bars" } as never, meta(ops, "two bars")));
    /** The edges between two walls, or a wall and an end: who borders whom. */
    const edges = () => topology(ops, "Bars").edges.map((e) => e.role).sort();
    const plain = edges();
    expect(plain.some((r) => r.includes("#2"))).toBe(true);
    for (const twist of [90, 270, 360]) {
      must(ops.amend(two.feature, { twist }, meta(ops, "round each other")));
      expect(edges(), `${twist} deg`).toEqual(plain);
    }
  });

  it("does not take a spline for the circle it only touches", () => {
    const ops = fresh();
    // Through 64 points, in turn 10 and 14 from the middle.
    const points = Array.from({ length: 64 }, (_, i): [number, number] => { const a = (i * Math.PI) / 32, r = i % 2 ? 14 : 10; return [r * Math.cos(a), r * Math.sin(a)]; });
    sketch(ops, "Wavy", "XY", () => ops.sketch.splineFitPoint({ points, periodic: true }, meta(ops, "a wavy round")));
    must(ops.solid.extrude({ distance: 5, operation: "new", name: "Wavy" } as never, meta(ops, "a wavy disc")));
    const rim = topology(ops, "Wavy").edges.filter((e) => /\bend\b|\btop\b/.test(e.role));
    expect(rim.length).toBeGreaterThan(0);
    for (const e of rim) expect(kernel.edgeCurve(built(ops, "Wavy"), e.midpoint)!.kind).toBe("other");
  });

  it("has straight and round edges at its ends, which a sketch can project, with a twist as without", () => {
    const { ops, sweep, up } = setup();
    const bar = must(sweep({ name: "Bar" }));
    sketch(ops, "Seen", { origin: [0, 0, 60], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, () => ops.sketch.project({ refs: [{ face: { step: bar.feature, role: "end" } }] }, meta(ops, "the bar's end")));
    must(ops.solid.extrude({ distance: 5, operation: "new", name: "Over" } as never, meta(ops, "over it")));
    must(ops.amend(bar.feature, { twist: 30 }, meta(ops, "twisted")));
    near(volume(ops, "Over"), 500);
    expect(outlineAt(ops, "Over", 62).map((p) => Math.round(((Math.atan2(p[1], p[0]) * 180) / Math.PI + 360) % 90))).toEqual(Array(8).fill(75));
    // A half round profile: its end has a line and an arc.
    const half = () => ops.sketch.arcCenterPoint({ center: [30, 0], start: [33, 0], end: [27, 0] } as never, meta(ops, "a half round"));
    sketch(ops, "Half", "XY", half, line(ops, [[27, 0], [33, 0]]));
    const d = must(ops.solid.sweep({ sketch: "Half", path_sketch: "P", path: [up], twist: 40, name: "Half" }, meta(ops, "half a rod")));
    const curves = topology(ops, "Half").edges.filter((e) => e.role.startsWith("end|")).map((e) => kernel.edgeCurve(built(ops, "Half"), e.midpoint)!);
    expect(curves.map((c) => c.kind).sort()).toEqual(["arc", "line"]);
    for (const c of curves) if (c.kind === "arc") {
      expectClose(Math.hypot(c.a[0] - c.center[0], c.a[1] - c.center[1]), 3, 1e-6);
      expectClose(Math.hypot(c.mid[0] - c.a[0], c.mid[1] - c.a[1]), 3 * Math.SQRT2, 1e-6);
      expectClose(Math.hypot(c.center[0], c.center[1]), 30, 1e-6);
    }
    expect(d.feature).toBeTruthy();
  });

  it("refuses more walls than the kernel's booleans get through", () => {
    const { ops, up } = setup();
    const points = Array.from({ length: 120 }, (_, i): [number, number] => { const a = (i * Math.PI) / 60, r = i % 2 ? 8 : 10; return [r * Math.cos(a), r * Math.sin(a)]; });
    sketch(ops, "Star", "XY", () => ops.sketch.line({ points, closed: true }, meta(ops, "a star")));
    const sweep = (params: Record<string, unknown>) => ops.solid.sweep({ sketch: "Star", path_sketch: "P", path: [up], ...params } as never, meta(ops, "a gear"));
    must(sweep({ twist: 90, name: "Gear" }));
    no(ops, () => sweep({ twist: 1440, operation: "cut", targets: ["Gear"] }), "120 walls over 4 turns");
  });

  it("counts a spline's walls by its pieces, not as one curve", () => {
    const { ops, up } = setup();
    const points = Array.from({ length: 240 }, (_, i): [number, number] => { const a = (i * Math.PI) / 120; return [(5 + (i % 2)) * Math.cos(a), (5 + (i % 2)) * Math.sin(a)]; });
    sketch(ops, "Wavy", "XY", () => ops.sketch.splineFitPoint({ points, periodic: true }, meta(ops, "a wavy round")));
    no(ops, () => ops.solid.sweep({ sketch: "Wavy", path_sketch: "P", path: [up], twist: 1440 }, meta(ops, "a wavy bar")), "240 walls over 4 turns");
  });
});

describe("twistMotion's paths in the kernel", () => {
  const frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;
  const corners: [number, number][] = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  const outer = { segments: corners.map((from, i) => ({ kind: "line" as const, from, to: corners[(i + 1) % 4]!, curveId: `c${i}` })) };

  it("refuses a path that runs back by 0.004 mm between two of the places it is looked at", () => {
    const points: Vec3[] = [[0, 0, 0], [0, 0, 265.769140625], [0.0666666667, 0, 15.91328125], [0.2, 0, 250.432421875]];
    expect(() => kernel.sweepPath({ frame, outer, holes: [] }, { pieces: [{ kind: "bezier", points, curveId: "b" }] }, "parallel", 0.1)).toThrow(/crosses itself/);
  });

  it("refuses a path with a small loop between two far ends", () => {
    // It comes back to its own point at 0.5625 ± 0.035 of its parameter.
    const points: Vec3[] = [[0, 0, 0], [-1620, 0, 50561], [-1800, 0, 11122], [-540, 0, 41683]];
    const ends = corners.map(([x, y]): [number, number] => [x / 4, y / 4]), small = { segments: ends.map((from, i) => ({ kind: "line" as const, from, to: ends[(i + 1) % 4]!, curveId: `c${i}` })) };
    expect(() => kernel.sweepPath({ frame, outer: small, holes: [] }, { pieces: [{ kind: "bezier", points, curveId: "b" }] }, "perpendicular", 15)).toThrow(/crosses itself/);
  });

  it("does not take a profile of many small waves for a wider one", () => {
    // 240 points in turn 5 and 6 from the middle, carried round bends hardly wider than that.
    const points = Array.from({ length: 480 }, (_, i): [number, number] => { const a = (i * Math.PI) / 240, r = 5.5 + 0.5 * Math.cos((i * Math.PI) / 2); return [r * Math.cos(a), r * Math.sin(a)]; });
    const wavy = { segments: points.filter((_, i) => i % 2 === 0).map((from, i) => { const mid = points[2 * i + 1]!, to = points[(2 * i + 2) % 480]!; return { kind: "bezier" as const, pieces: [[from, [2 * mid[0] - (from[0] + to[0]) / 2, 2 * mid[1] - (from[1] + to[1]) / 2], to]] as [number, number][][], from, to, curveId: `w${i}` }; }) };
    const bend = (radius: number): SpacePiece[] => [{ kind: "arc", center: [radius, 0, 0], x: [-1, 0, 0], y: [0, 0, 1], radius, start: 0, end: 90, curveId: "bend" }];
    const crosses = (radius: number) => { const m = twistMotion(bend(radius), "perpendicular", 10, 6); return typeof m === "string" ? m : twistCrosses(m, frame, wavy); };
    expect(crosses(6.3)).toBeNull();
    expect(crosses(5.9)).toMatch(/crosses itself/);
  });

  it("sees that a large disc turns back through itself close to where the path starts", () => {
    // The two ends meet along the rim, in the 0.09 mm between the circle and the chords of an outline of 256 points.
    const k = Math.SQRT1_2, disc = { segments: [{ kind: "circle" as const, center: [0, 1199.37] as [number, number], r: 1200, curveId: "c" }] };
    const leaning = { origin: [0, 0, 0], xDir: [k, 0, k], yDir: [0, 1, 0], normal: [-k, 0, k] } as const;
    const pieces: SpacePiece[] = [{ kind: "line", from: [0, 0, 0], to: [0, 0, 0.001], curveId: "p" }];
    expect(() => kernel.sweepPath({ frame: leaning, outer: disc, holes: [] }, { pieces }, "perpendicular", 0.095)).toThrow(/crosses itself/);
  });

  it("gives each wall its name by where the plain sweep's lies, also where a tube's bend goes on in a short straight end", () => {
    const x: Vec3 = [1, 0, 0], y: Vec3 = [0, 0, 1], center: Vec3 = [-20, 0, 0], a = (240 * Math.PI) / 180;
    const end: Vec3 = [-20 + 20 * Math.cos(a), 0, 20 * Math.sin(a)], on: Vec3 = [end[0] - Math.sin(a), 0, end[2] + Math.cos(a)];
    const pieces: SpacePiece[] = [{ kind: "arc", center, x, y, radius: 20, start: 0, end: 240, curveId: "bend" }, { kind: "line", from: end, to: on, curveId: "short" }];
    const round = { segments: [{ kind: "circle" as const, center: [1, 0] as [number, number], r: 17, curveId: "c" }] };
    const [plain, twisted] = [0, 0.01].map((twist) => kernel.sweepPath({ frame, outer: round, holes: [] }, { pieces }, "perpendicular", twist).topology.faces);
    expect(plain!.map((f) => f.role).sort()).toEqual(["end", "side:c", "side:c#2", "start"]);
    for (const f of plain!) {
      const same = twisted!.find((g) => g.role === f.role)!;
      expect(Math.hypot(...f.center.map((v, k) => v - same.center[k]!)), f.role).toBeLessThan(0.1);
    }
  });

  it("leaves the names of a bored bar's walls where they are when only a flat side in the bends' plane is split", () => {
    // Up, round to X, on, and round to Y: the plain sweep has one face over the first three pieces on two of the sides.
    const pieces: SpacePiece[] = [
      { kind: "arc", center: [20, 0, 0], radius: 20, x: [-1, 0, 0], y: [0, 0, 1], start: 0, end: 90, curveId: "a" },
      { kind: "line", from: [20, 0, 20], to: [40, 0, 20], curveId: "b" },
      { kind: "arc", center: [40, 20, 20], radius: 20, x: [0, -1, 0], y: [1, 0, 0], start: 0, end: 90, curveId: "c" }];
    const bored = { frame, outer, holes: [{ segments: [{ kind: "circle" as const, center: [0, 0] as const, r: 1, curveId: "h" }] }] };
    const [plain, twisted] = [0, 0.01].map((twist) => kernel.sweepPath(bored, { pieces }, "perpendicular", twist).topology.faces) as [Topology["faces"], Topology["faces"]];
    expect(twisted.length).toBeGreaterThan(plain.length);
    const far = (f: { center: Vec3 }, g: { center: Vec3 }) => Math.hypot(...f.center.map((x, i) => x - g.center[i]!));
    for (const f of plain) {
      const same = twisted.find((g) => far(f, g) < 0.05);
      if (same) expect(same.role).toBe(f.role);
    }
  });

  it("a square along a Bézier curve in space, twisted a quarter turn: 16 × its length (smlib_sweeps.rs)", () => {
    const points: Vec3[] = [[0, 0, 0], [0, 0, 20], [20, 10, 30], [30, 30, 30]];
    const at = (t: number): Vec3 => [0, 1, 2].map((k) => (1 - t) ** 3 * points[0]![k]! + 3 * t * (1 - t) ** 2 * points[1]![k]! + 3 * t * t * (1 - t) * points[2]![k]! + t ** 3 * points[3]![k]!) as unknown as Vec3;
    let length = 0;
    for (let i = 0; i < 20000; i++) { const a = at(i / 20000), b = at((i + 1) / 20000); length += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); }
    const pieces: SpacePiece[] = [{ kind: "bezier", points, curveId: "b" }];
    for (const twist of [90, -720]) {
      const made = kernel.sweepPath({ frame, outer, holes: [] }, { pieces }, "perpendicular", twist);
      near(kernel.measure(made.body).volume_mm3!, 16 * length, 1e-6);
      expect(made.topology.faces.map((f) => f.role).sort()).toEqual(["end", "side:c0", "side:c1", "side:c2", "side:c3", "start"]);
    }
  });

  /** A quarter bend of radius `r` towards +x. */
  const bend = (r: number): SpacePiece[] => [{ kind: "arc", center: [r, 0, 0], x: [-1, 0, 0], y: [0, 0, 1], radius: r, start: 0, end: 90, curveId: "p" }];

  it("sees sharp corners that reach past the bend's centre on a profile that also has a large round side", () => {
    const arch = { segments: [
      { kind: "line" as const, from: [0, -8] as const, to: [12, -8] as const, curveId: "a" },
      { kind: "line" as const, from: [12, -8] as const, to: [12, 8] as const, curveId: "b" },
      { kind: "line" as const, from: [12, 8] as const, to: [0, 8] as const, curveId: "c" },
      { kind: "arc" as const, from: [0, 8] as const, mid: [-8, 0] as const, to: [0, -8] as const, center: [0, 0] as const, ccw: true, curveId: "d" },
    ] };
    expect(() => kernel.sweepPath({ frame, outer: arch, holes: [] }, { pieces: bend(10.5) }, "perpendicular", 10)).toThrow(/crosses itself/);
    expect(kernel.sweepPath({ frame, outer: arch, holes: [] }, { pieces: bend(30) }, "perpendicular", 10).topology.faces).toHaveLength(6);
  });

  it("refuses two stretches of the sweep that run into each other, and builds a near miss", () => {
    // Up, three quarters round, and back across the start of the bend, or not quite as far.
    const loop = (x: number): SpacePiece[] => [
      { kind: "line", from: [0, 0, 0], to: [0, 0, 60], curveId: "p1" },
      { kind: "arc", center: [15, 0, 60], x: [-1, 0, 0], y: [0, 0, 1], radius: 15, start: 0, end: 270, curveId: "p2" },
      { kind: "line", from: [15, 0, 45], to: [x, 0, 45], curveId: "p3" },
    ];
    expect(() => kernel.sweepPath({ frame, outer, holes: [] }, { pieces: loop(-20) }, "perpendicular", 90)).toThrow(/two stretches/);
    // A round profile about the path too, which the twist does not change.
    const rod = { segments: [{ kind: "circle" as const, center: [0, 0] as const, r: 2, curveId: "c" }] };
    expect(() => kernel.sweepPath({ frame, outer: rod, holes: [] }, { pieces: loop(-20) }, "perpendicular", 90)).toThrow(/two stretches/);
    near(kernel.measure(kernel.sweepPath({ frame, outer, holes: [] }, { pieces: loop(5) }, "perpendicular", 90).body).volume_mm3!, 16 * (70 + 22.5 * Math.PI));
  });

  it("sees a crossing on a path of a hundred pieces", () => {
    // Up, three quarters round, on, and up again across the start; the last straight in 90 parts.
    const last = Array.from({ length: 90 }, (_, i): SpacePiece => ({ kind: "line", from: [-20, 0, 75 + 2 * i], to: [-20, 0, 77 + 2 * i], curveId: `u${i}` }));
    const pieces: SpacePiece[] = [
      { kind: "line", from: [0, 0, 0], to: [0, 0, 60], curveId: "p1" },
      { kind: "arc", center: [15, 0, 60], x: [-1, 0, 0], y: [0, 0, 1], radius: 15, start: 0, end: 270, curveId: "p2" },
      { kind: "line", from: [15, 0, 45], to: [10, 0, 45], curveId: "p3" },
      { kind: "arc", center: [10, 0, 75], x: [0, 0, -1], y: [-1, 0, 0], radius: 30, start: 0, end: 90, curveId: "p4" },
      ...last,
    ];
    expect(() => kernel.sweepPath({ frame, outer, holes: [] }, { pieces }, "perpendicular", 90)).toThrow(/two stretches/);
  });

  it("finds a path of six hundred pieces clear, for a round profile beside it", () => {
    const pieces = Array.from({ length: 600 }, (_, i): SpacePiece => ({ kind: "line", from: [0, 0, i], to: [0, 0, i + 1], curveId: `u${i}` }));
    const motion = twistMotion(pieces, "perpendicular", 90, 4);
    if (typeof motion === "string") throw new Error(motion);
    expect(twistCrosses(motion, frame, { segments: [{ kind: "circle", center: [3, 0], r: 1, curveId: "c" }] })).toBeNull();
  });

  it("tells close strands of a round profile apart, in a flat spiral with 0.05 mm between them", () => {
    // Half circles, each 1.025 wider than the one before. The profile reaches 1 to its one side.
    const pieces: SpacePiece[] = [];
    let r = 3, cx = 3;
    for (let i = 0; i < 6; i++) {
      const s = i % 2 ? 0 : 180, end = cx + (i % 2 ? -r : r);
      pieces.push({ kind: "arc", center: [cx, 0, 0], x: [1, 0, 0], y: [0, 1, 0], radius: r, start: s, end: s + 180, curveId: `s${i}` });
      r += 1.025, cx = end + (i % 2 ? r : -r);
    }
    const across = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] } as const, round = { segments: [{ kind: "circle" as const, center: [0.2, 0] as const, r: 0.8, curveId: "c" }] };
    const motion = twistMotion(pieces, "perpendicular", 360, 1);
    if (typeof motion === "string") throw new Error(motion);
    expect(twistCrosses(motion, across, round)).toBeNull();
    expect(twistCrosses(motion, across, { segments: [{ ...round.segments[0]!, r: 1.1 }] })).toMatch(/two stretches/);
  });

  it("gives each path piece a wall where the plain sweep of a bored bar has one flat side over both", () => {
    const pieces: SpacePiece[] = [...bend(20), { kind: "line", from: [20, 0, 20], to: [40, 0, 20], curveId: "q" }];
    const bore = { segments: [{ kind: "circle" as const, center: [0, 0] as const, r: 1, curveId: "h" }] };
    const names = (twist: number) => kernel.sweepPath({ frame, outer, holes: [bore] }, { pieces }, "perpendicular", twist).topology.faces.map((f) => f.role).filter((r) => r.startsWith("side:c")).sort();
    expect(names(0)).toEqual(["side:c0", "side:c1", "side:c1#2", "side:c2", "side:c3", "side:c3#2"]);
    expect(names(180)).toEqual([0, 1, 2, 3].flatMap((i) => [`side:c${i}`, `side:c${i}#2`]));
  });

  it("carries a profile drawn at the far end of a bend back to the path's start untwisted (smlib_sweeps.rs at_path_start)", () => {
    // The square across the end of a quarter bend of radius 20, where the path runs towards +x.
    const far = { origin: [20, 0, 20], xDir: [0, 0, -1], yDir: [0, 1, 0], normal: [1, 0, 0] } as const;
    const made = kernel.sweepPath({ frame: far, outer, holes: [] }, { pieces: bend(20) }, "perpendicular", 45);
    near(kernel.measure(made.body).volume_mm3!, 160 * Math.PI);
    const at = made.topology.vertices!.map((v) => v.point), has = (p: Vec3) => expect(Math.min(...at.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]))), p.join(", ")).toBeLessThan(1e-5);
    for (const [x, y] of corners) has([x, y, 0]);
    has([20, 0, 20 - Math.sqrt(8)]);
  });

  it("turns a profile carried parallel about the path's direction, not about its own normal", () => {
    const made = kernel.sweepPath({ frame, outer, holes: [] }, { pieces: [{ kind: "line", from: [0, 0, 0], to: [10, 0, 20], curveId: "p" }] }, "parallel", 90);
    // The corner (2, 2, 0) turned a quarter about (1, 0, 2)/√5, by Rodrigues' formula, and carried to the path's end.
    const k = [1 / Math.sqrt(5), 0, 2 / Math.sqrt(5)] as const, along = 2 * k[0];
    const wanted: Vec3 = [10 - 2 * k[2] + k[0] * along, 2 * k[2], 20 + 2 * k[0] + k[2] * along];
    expect(Math.min(...made.topology.vertices!.map(({ point: q }) => Math.hypot(q[0] - wanted[0], q[1] - wanted[1], q[2] - wanted[2])))).toBeLessThan(1e-5);
  });

  it("follows a weighted Bézier curve as the arc it is", () => {
    const pieces: SpacePiece[] = [{ kind: "bezier", points: [[0, 0, 0], [0, 0, 20], [20, 0, 20]], weights: [1, Math.SQRT1_2, 1], curveId: "p" }];
    const [curve, arc] = [pieces, bend(20)].map((p) => kernel.sweepPath({ frame, outer, holes: [] }, { pieces: p }, "perpendicular", 90)) as [ReturnType<typeof kernel.sweepPath>, ReturnType<typeof kernel.sweepPath>];
    near(kernel.measure(curve.body).volume_mm3!, 160 * Math.PI);
    const wanted = arc.topology.vertices!.map((v) => v.point);
    for (const { point: q } of curve.topology.vertices!) expect(Math.min(...wanted.map((p) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])))).toBeLessThan(1e-5);
  });

  it("ends at the whole angle where a heavy weight takes the curve through most of its length at once", () => {
    // A straight line, by weights that run through it in a hundredth of its parameter.
    const piece: SpacePiece = { kind: "bezier", points: [[0, 0, 0], [0, 0, 20], [0, 0, 40]], weights: [1, 200, 1], curveId: "p" };
    const made = kernel.sweepPath({ frame, outer, holes: [] }, { pieces: [piece] }, "perpendicular", 90);
    for (const { point: q } of made.topology.vertices!) for (const x of [q[0], q[1]]) expect(Math.abs(Math.abs(x) - 2)).toBeLessThan(1e-6);
  });

  it("moves with a small curve far from the origin, and measures it as quickly", () => {
    const at = (z: number) => twistMotion([{ kind: "bezier", points: [[0, 0, z], [0, 0, z + 0.1], [0.2, 0, z + 0.1]], weights: [1, Math.SQRT1_2, 1], curveId: "p" }], "perpendicular", 90, 0.01);
    const [here, there] = [at(0), at(900_000)];
    if (typeof here === "string" || typeof there === "string") throw new Error("no motion");
    expect(there.pieces[0]!.spans).toBe(here.pieces[0]!.spans);
    there.pieces[0]!.states.forEach((s, i) => s.e.forEach((e, k) => e[0].forEach((x, j) => expect(Math.abs(x - here.pieces[0]!.states[i]!.e[k]![0][j]!)).toBeLessThan(1e-8))));
  }, 5_000);

  it("keeps a bore about the path round and square to it where the profile follows a direction the path partly runs along", () => {
    const pieces: SpacePiece[] = [{ kind: "bezier", points: [[0, 0, 0], [0, 0, 20], [20, 10, 30], [30, 30, 30]], curveId: "b" }];
    const bore = { segments: [{ kind: "circle" as const, center: [0, 0] as const, r: 1, curveId: "h" }] };
    const volume = (holes: (typeof bore)[], orientation: "perpendicular" | { direction: Vec3 }) => kernel.measure(kernel.sweepPath({ frame, outer, holes }, { pieces }, orientation, 90).body).volume_mm3!;
    near(volume([bore], { direction: [0, 1, 0] }), volume([], "perpendicular") * (1 - Math.PI / 16), 1e-5);
    // A round outline about the path too, whether or not a hole beside the middle shows the twist.
    const ring = (x: number, r: number) => ({ segments: [{ kind: "circle" as const, center: [x, 0] as const, r, curveId: `o${x}` }] }), rod = ring(0, 2);
    const round = (holes: (typeof rod)[]) => kernel.measure(kernel.sweepPath({ frame, outer: rod, holes }, { pieces }, { direction: [0, 1, 0] }, 90).body).volume_mm3!;
    near(round([]), (volume([], "perpendicular") * Math.PI) / 4, 1e-5);
    // The hole beside the middle runs a little further or shorter than the path.
    near(round([ring(1, 0.3)]), (volume([], "perpendicular") * Math.PI * (4 - 0.09)) / 16, 1e-3);
  });
});

describe("booleanDoubts", () => {
  const box = (x: number, w: number): Triangles => {
    const points = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [x + (i & 1 ? w : 0), i & 2 ? 10 : 0, i & 4 ? 10 : 0]);
    const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    return { points, corners: quads.flatMap(([a, b, c, d]) => [a!, b!, c!, a!, c!, d!]) };
  };
  const none: Triangles = { points: [], corners: [] };
  /** The worst share of the bodies in doubt; 1 where no line met them. */
  const worst = (...of: Parameters<typeof booleanDoubts>) => Math.max(...booleanDoubts(...of).map((l) => (l.within > 0 ? l.doubts.reduce((sum, d) => sum + d.length, 0) / l.within : 1)));

  it("is nothing for the right result, and the share that is missing or too much for a wrong one", () => {
    const a = box(0, 10), b = box(6, 10);
    expect(worst("common", [a], [b], box(6, 4), 0.1)).toBe(0);
    expect(worst("cut", [a], [b], box(0, 6), 0.1)).toBe(0);
    expect(worst("fuse", [a], [b], box(0, 16), 0.1)).toBe(0);
    // What the smaller side has in the other, here four tenths, by the lines that meet it.
    expect(worst("common", [a], [b], none, 0.1)).toBeCloseTo(0.4, 1);
    expect(worst("common", [a], [b], box(6, 2), 0.1)).toBeCloseTo(0.2, 1);
    expect(worst("cut", [a], [b], a, 0.1)).toBeCloseTo(0.4, 1);
    expect(worst("fuse", [a], [b], a, 0.1)).toBeCloseTo(0.6, 1);
  });

  it("sees a small tool in a large body that no line over them both meets", () => {
    const cube = (at: number, w: number, d: number): Triangles => {
      const { points, corners } = box(0, 10);
      return { points: Array.from(points, (x, i) => (i % 3 === 2 ? (x / 10) * d : at + (x / 10) * w)), corners };
    };
    const plate = cube(0, 1000, 10), pin = cube(300, 2, 10);
    expect(worst("cut", [plate], [pin], plate, 0.01)).toBeCloseTo(1, 1);
    expect(worst("common", [plate], [pin], none, 0.01)).toBeCloseTo(1, 1);
    expect(worst("common", [plate], [pin], pin, 0.01)).toBe(0);
    // Over a long bar lying across the lines, too, and with nothing to go by a result is not taken for right.
    const bar = cube(0, 1, 2000);
    expect(worst("cut", [bar], [bar], bar, 0.01)).toBeCloseTo(1, 1);
    expect(worst("common", [none], [none], none, 0.01)).toBe(1);
  });

  it("says where to ask: the middle of each stretch lies in what is wrong", () => {
    const [look] = booleanDoubts("common", [box(0, 10)], [box(6, 10)], none, 0.1);
    expect(look!.doubts.length).toBeGreaterThan(50);
    for (const { at: [x, y, z] } of look!.doubts) expect([x > 6 && x < 10, y > 0 && y < 10, z > 0 && z < 10]).toEqual([true, true, true]);
  });

  it("leaves out a stretch too short to ask about", () => {
    expect(worst("common", [box(0, 10)], [box(6, 10)], box(6.01, 3.99), 0.1)).toBe(0);
  });
});
