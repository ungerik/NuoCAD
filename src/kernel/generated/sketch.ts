// Written by `cargo run -p xtask -- types` from the crate kernel/api. Do not edit.
// SPDX-License-Identifier: MIT OR Apache-2.0
/* eslint-disable */

import type { Failure } from "./api.js";

/**
 * Ids of points and curves with no freedom left.
 */
export type Determined = { points: ReadonlyArray<string>, curves: ReadonlyArray<string>, };

export type FreePoint = { point: string, x: boolean, y: boolean, };

export type GrabbedLine = { line: string, 
/**
 * The spot in the line's own frame: along it from its start, then across it to its left, each as a share of the line's
 * length.
 */
spot: readonly [number, number], };

/**
 * A sketch as a solve reads it. Every id is the caller's, and points, curves and constraints each have ids of their own.
 */
export type Sketch = { points: ReadonlyArray<SketchPoint>, curves: ReadonlyArray<SketchCurve>, 
/**
 * Those that hold the sketch. A dimension that only measures is left out.
 */
constraints: ReadonlyArray<SketchConstraint>, 
/**
 * Curves that keep a distance from others.
 */
offsets?: ReadonlyArray<SketchOffset>, 
/**
 * Curves that keep their shape among each other and move as one.
 */
groups?: ReadonlyArray<SketchGroup>, };

/**
 * By `op`, the type of the answer's value. For TypeScript, whose client picks the type by the request, and for the schema.
 */
export type SketchAnswers = { solveSketch: SolvedSketch, sketchDetermined: Determined, sketchFreedoms: SketchFreedoms, solveWires: SolvedWires, crashSketch: boolean, };

export type SketchAxis = "horizontal" | "vertical";

/**
 * What the sketch solver's file was built from.
 */
export type SketchBuildInfo = { 
/**
 * The file's name, a hash of everything it is built from (`scripts/kernel/sketch-file.sh --id`), and which build it is.
 */
id: string, 
/**
 * The commit of upstream's solver, and the names of the patches to it.
 */
solver: string, kernel: string, rust: string, flags: string, };

export type SketchConstraint = { id: string, kind: SketchConstraintKind, };

/**
 * What a constraint holds. `curve`, and `a` and `b` where they are no points, name curves. Angles are radians.
 */
export type SketchConstraintKind = { "kind": "horizontal", curve: string, } | { "kind": "vertical", curve: string, } | { "kind": "horizontal_points", a: string, b: string, } | { "kind": "vertical_points", a: string, b: string, } | { "kind": "coincident", a: string, b: string, } | { "kind": "point_on_curve", point: string, curve: string, } | { "kind": "point_along", point: string, curve: string, at: number, } | { "kind": "midpoint", point: string, curve: string, } | { "kind": "parallel", a: string, b: string, } | { "kind": "perpendicular", a: string, b: string, } | { "kind": "collinear", a: string, b: string, } | { "kind": "tangent", a: string, b: string, } | { "kind": "equal", a: string, b: string, } | { "kind": "concentric", a: string, b: string, } | { "kind": "smooth", a: string, b: string, } | { "kind": "symmetric", a: string, b: string, curve: string, } | { "kind": "fix", point: string, at: readonly [number, number], } | { "kind": "distance", a: string, b: string, value: number, } | { "kind": "distance_x", a: string, b: string, value: number, } | { "kind": "distance_y", a: string, b: string, value: number, } | { "kind": "point_line_distance", point: string, curve: string, value: number, } | { "kind": "length", curve: string, value: number, } | { "kind": "line_angle", curve: string, value: number, } | { "kind": "radius", curve: string, value: number, } | { "kind": "diameter", curve: string, value: number, } | { "kind": "line_circle_distance", a: string, b: string, value: number, inside?: boolean, far?: boolean, } | { "kind": "point_circle_distance", point: string, curve: string, value: number, inside?: boolean, far?: boolean, axis?: SketchAxis, } | { "kind": "circle_distance", a: string, b: string, value: number, circles?: TwoCircles, axis?: SketchAxis, } | { "kind": "arc_length", curve: string, value: number, } | { "kind": "angle", a: string, b: string, value: number, flip?: boolean, } | { "kind": "pattern_point", p: string, q: string, center: string | null, angle: number, offset: readonly [number, number], directions: ReadonlyArray<readonly [string, readonly [number, number]] | null>, } | { "kind": "pattern_radius", a: string, b: string, } | { "kind": "radius_gap", a: string, b: string, value: number, };

/**
 * A curve on points of the sketch.
 */
export type SketchCurve = { id: string, 
/**
 * Projected from elsewhere: a circle or an ellipse keeps its radius.
 */
linked?: boolean, } & ({ "type": "line", start: string, end: string, } | { "type": "circle", center: string, r: number, } | { "type": "arc", center: string, start: string, end: string, } | { "type": "ellipse", center: string, major: string, r: number, } | { "type": "spline", points: ReadonlyArray<string>, control: boolean, degree: number, periodic: boolean, weights?: ReadonlyArray<number>, handles?: ReadonlyArray<string>, });

/**
 * Points and radii that go toward a place, as near as the constraints let them. A place that cannot be reached is no
 * conflict.
 */
export type SketchDrag = { points: ReadonlyArray<readonly [string, readonly [number, number]]>, radii: ReadonlyArray<readonly [string, number]>, 
/**
 * Where the points are the two ends of a line that was grabbed at one spot: when both cannot be met, the spot goes as
 * near to its place as the line lets it, and the line may turn.
 */
grabbed?: GrabbedLine, };

export type SketchFreedoms = { 
/**
 * The points that can move, and along which axes. One that can only move aslant is free along both.
 */
points: ReadonlyArray<FreePoint>, 
/**
 * The circles and ellipses whose radius can change.
 */
radii: ReadonlyArray<string>, };

/**
 * Curves that keep their places in the frame of a line, the axis: its start is the frame's origin, and its direction and its
 * length are the frame's first direction and unit. What holds the curves among each other has no part in a solve, and the
 * request leaves it out.
 */
export type SketchGroup = { 
/**
 * The axis, a line of the sketch.
 */
axis: string, 
/**
 * The axis keeps this length; without one the group may grow and shrink with it.
 */
length?: number, 
/**
 * The points of its curves, each with its place in the frame.
 */
points: ReadonlyArray<readonly [string, readonly [number, number]]>, 
/**
 * The radii of its circles and ellipses, as shares of the axis's length.
 */
radii: ReadonlyArray<readonly [string, number]>, };

/**
 * A chain of curves with its copy at a distance. A solve keeps the copies where they are, unless a constraint ties one to
 * its source; whoever asks moves them after their sources.
 */
export type SketchOffset = { sources: ReadonlyArray<SketchOffsetSource>, 
/**
 * The copy of each source, in their order; null for one that is not in the sketch now.
 */
copies: ReadonlyArray<string | null>, 
/**
 * To the left of the chain as it is walked, negative to its right.
 */
distance: number, closed: boolean, 
/**
 * The copy of a closed outline with rounded corners, whose arcs may come and go.
 */
rounded?: boolean, };

export type SketchOffsetSource = { curve: string, 
/**
 * The chain walks it from its start to its end.
 */
forward: boolean, };

export type SketchPoint = { id: string, pos: readonly [number, number], 
/**
 * It stays where it is: the origin, and the points of geometry projected from elsewhere.
 */
fixed: boolean, };

/**
 * A failed request as a file. A request about a sketch holds everything its answer depends on, so the file is always
 * complete: the same build fails the same way on it.
 */
export type SketchReproduction = { 
/**
 * What the file is: `nuocad-sketch-reproduction`.
 */
format: string, version: number, build: SketchBuildInfo, request: SketchRequest, failure: Failure, };

/**
 * One request about a sketch, told by its `op`.
 */
export type SketchRequest = { "op": "solveSketch" } & SolveSketch | { "op": "sketchDetermined", sketch: Sketch, } | { "op": "sketchFreedoms", sketch: Sketch, 
/**
 * What is known to be determined, and is not looked at.
 */
determined?: Determined, } | { "op": "solveWires" } & SolveWires | { "op": "crashSketch" };

/**
 * A 3D curve by the points it was drawn through: one is a point, two are a line, more a curve through them.
 */
export type SketchWire = { id: string, fit: ReadonlyArray<readonly [number, number, number]>, 
/**
 * The three points are an arc's start, a point on it and its end.
 */
arc?: boolean, 
/**
 * The points are the control points of a clamped uniform B-spline of this degree.
 */
control?: number, };

/**
 * The sketch to solve, and what holds for this solve only.
 */
export type SolveSketch = { sketch: Sketch, 
/**
 * Points that stay where they are.
 */
hold?: ReadonlyArray<string>, 
/**
 * Circles, arcs and ellipses that keep their radius.
 */
holdRadii?: ReadonlyArray<string>, 
/**
 * What is dragged, and where to.
 */
toward?: SketchDrag, 
/**
 * The state this sketch was last solved in, where the sketch does not stand in it: the solve starts there and goes
 * from its values to the sketch's. Not read by a solve that holds or drags something.
 */
solved?: SolvedState, };

/**
 * The 3D curves of a sketch and what holds them. The curves on the sketch's plane have no part in it.
 */
export type SolveWires = { wires: ReadonlyArray<SketchWire>, constraints: ReadonlyArray<WireConstraint>, 
/**
 * Points that are to go somewhere. They keep their places to each other, and a move that what holds them does not let
 * them make is refused.
 */
moves?: ReadonlyArray<WireMove>, };

/**
 * A sketch whose constraints hold. A sketch that cannot be solved is a [`Failure`] of the kind `notBuilt`, whose alerts
 * name the constraints at fault: `conflict` those that cannot hold together, `turnedOver` those that hold only with a part
 * of the sketch turned over.
 */
export type SolvedSketch = { 
/**
 * Where each point is, in the sketch's order.
 */
points: ReadonlyArray<readonly [number, number]>, 
/**
 * The radius of each curve, in the sketch's order; null for one without a radius of its own.
 */
radii: ReadonlyArray<number | null>, 
/**
 * The degrees of freedom left.
 */
dof: number, 
/**
 * The constraints that hold and take no freedom away.
 */
redundant: ReadonlyArray<string>, };

/**
 * Where a sketch stood when it was last solved, and for which values. What it leaves out is taken as the sketch has it.
 */
export type SolvedState = { points: { readonly [key in string]: readonly [number, number] }, 
/**
 * Of circles and ellipses.
 */
radii: { readonly [key in string]: number }, 
/**
 * The values of the dimensions, by constraint. One that is left out is measured where the sketch stood.
 */
values: { readonly [key in string]: number }, };

/**
 * 3D curves as what holds them leaves them. Where something does not hold, its points stay where they were.
 */
export type SolvedWires = { 
/**
 * The points of each curve, in the order of the request.
 */
fits: ReadonlyArray<ReadonlyArray<readonly [number, number, number]>>, 
/**
 * The degrees of freedom left: three for a point, less what is held.
 */
dof: number, 
/**
 * The constraints that do not hold.
 */
failing: ReadonlyArray<string>, 
/**
 * Why not, where no constraint is at fault: too many curves hang together.
 */
reason?: string, };

export type SpaceAxis = "x" | "y" | "z";

/**
 * Which edges of two circles a distance lies between, when they do not lie apart: they cross, one lies in the other, or it
 * goes to the far edge of both, of `a` or of `b`.
 */
export type TwoCircles = "crossing" | "nested" | "overall" | "far_a" | "far_b";

export type WireConstraint = { id: string, kind: WireConstraintKind, };

export type WireConstraintKind = { "type": "coincident", a: WirePoint, b: WirePoint, } | { "type": "along_axis", line: string, axis: SpaceAxis, } | { "type": "on_plane", point: WirePoint, origin: readonly [number, number, number], normal: readonly [number, number, number], };

export type WireMove = { point: WirePoint, to: readonly [number, number, number], };

/**
 * One of the points a 3D curve was drawn through.
 */
export type WirePoint = { wire: string, index: number, };
