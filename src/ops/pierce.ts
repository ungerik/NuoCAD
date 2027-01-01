// What sketch.constraint.pierce reads from the design: a curve of an earlier sketch, planar or 3D, or an edge of a body, and
// where it goes through this sketch's plane. Ported from solidcraft's crates/engine/src/cmd/sketch_pierce.rs and
// pierced_curve in crates/doc/src/project.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md).
//
// Where NuoCAD differs: solidcraft holds the point on the first crossing of each solve. Here the caller says which crossing
// is meant where there are several, the step keeps what it is known again by, and a replay that can't tell it from the
// others fails the step rather than take another (sketch/throughPlane.ts).

import type { EdgeCurve, Frame, Vec2, Vec3 } from "../kernel/types.js";
import { add, dist3, scale } from "../geom/vec3.js";
import { toWorld } from "../geom/frame.js";
import { ellipseQuarters } from "../sketch/ellipse.js";
import type { LinkGeom } from "../sketch/link.js";
import { pointById, type SketchCurve, type SketchModel } from "../sketch/model.js";
import { cosSin } from "../sketch/pattern.js";
import { splineCourse } from "../sketch/spline.js";
import { chosenThrough, roundPieces, sameThrough, straight, throughPlane, type Course, type CoursePiece, type Through, type ThroughRecord } from "../sketch/throughPlane.js";
import { wireById, type SketchWire } from "../sketch/wire.js";
import { controlBeziers, fitBeziers, type WireExact } from "../sketch/wireGeom.js";
import { describeRef, edgeStanding, LinkConflict, NotPorted, sketchSource, type LinkRef, type LinkWorld } from "./projectedGeometry.js";

/** What a pierce step reads: the crossing it holds its point on, all there are, and what the chosen one is known again by. */
export interface PierceRead {
  readonly geom: LinkGeom[];
  readonly all: readonly Through[];
  readonly record: ThroughRecord;
}

function planarCourse(m: SketchModel, c: SketchCurve, f: Frame): Course {
  const at = (id: string): Vec3 => toWorld(f, pointById(m, id).pos);
  const inSpace = (pieces: readonly (readonly Vec2[])[], weights?: readonly (readonly number[])[]): CoursePiece[] => pieces.map((p, i) => ({ points: p.map((q) => toWorld(f, q)), ...(weights ? { weights: weights[i]! } : {}) }));
  switch (c.type) {
    case "line": return { pieces: [straight(at(c.start), at(c.end))], closed: false, through: [c.start, c.end] };
    case "circle": return { pieces: roundPieces(at(c.center), f.normal, add(at(c.center), scale(f.xDir, c.r))), closed: true, through: [] };
    case "arc": return { pieces: roundPieces(at(c.center), f.normal, at(c.start), at(c.end)), closed: false, through: [c.start, c.end] };
    case "ellipse": { const q = ellipseQuarters(m, c); return { pieces: inSpace(q.pieces, q.weights), closed: true, through: [] }; }
    case "spline": { const { pieces, weights } = splineCourse(m, c); return { pieces: inSpace(pieces, weights), closed: c.periodic, through: c.periodic ? c.points.slice(0, -1) : [...c.points] }; }
  }
}

function exactPieces(e: WireExact): CoursePiece[] {
  if (e.type === "bezier") return [{ points: e.points, ...(e.weights ? { weights: e.weights } : {}) }];
  const at = (deg: number): Vec3 => { const [c, s] = cosSin((deg * Math.PI) / 180); return add(e.origin, add(scale(e.x, e.radius * c), scale(e.y, e.radius * s))); };
  const [a, b] = e.interval, n: Vec3 = [e.x[1] * e.y[2] - e.x[2] * e.y[1], e.x[2] * e.y[0] - e.x[0] * e.y[2], e.x[0] * e.y[1] - e.x[1] * e.y[0]];
  return roundPieces(e.origin, n, at(a), b - a >= 360 - 1e-9 ? undefined : at(b));
}

function wireCourse(w: SketchWire): Course {
  const { fit } = w;
  const pieces: CoursePiece[] | null = w.exact ? w.exact.flatMap(exactPieces)
    : w.arc ? roundPieces(w.arc.center, w.arc.normal, w.arc.start, w.arc.end)
    : w.control ? controlBeziers(fit, w.control.degree).map((points) => ({ points }))
    : fit.length === 2 ? [straight(fit[0]!, fit[1]!)]
    : (fitBeziers(fit)?.map((points) => ({ points })) ?? null);
  if (!pieces?.length) throw new RangeError(`\`${w.id}\` is ${fit.length === 1 && !w.exact ? "a 3D point, not a curve" : "no curve that can be worked out"}`);
  const first = pieces[0]!.points[0]!, last = pieces[pieces.length - 1]!.points.at(-1)!;
  return { pieces, closed: dist3(first, last) <= 1e-9, through: [] };
}

function edgeCourse(c: EdgeCurve, what: string): Course {
  switch (c.kind) {
    case "line": return { pieces: [straight(c.a, c.b)], closed: false, through: [] };
    case "arc": return { pieces: roundPieces(c.center, c.normal, c.a, c.b), closed: false, through: [] };
    case "circle": {
      // Where a whole circle starts says nothing: the axis square to its normal that is the least along it.
      const n = c.normal, k = Math.abs(n[0]) <= Math.abs(n[1]) && Math.abs(n[0]) <= Math.abs(n[2]) ? 0 : Math.abs(n[1]) <= Math.abs(n[2]) ? 1 : 2;
      const e: Vec3 = [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0], x = add(e, scale(n, -n[k]!));
      const l = Math.sqrt(x[0] * x[0] + x[1] * x[1] + x[2] * x[2]);
      return { pieces: roundPieces(c.center, n, add(c.center, scale(x, c.r / l))), closed: true, through: [] };
    }
    case "other": throw new NotPorted(`the ${what} is a ${c.type.toLowerCase().replace(/_/g, " ")}, whose crossings are not worked out exactly yet: name a line, an arc or a circle, or the sketch curve it was made from`);
  }
}

/** The curve a reference names, in the coordinates of its own component; throws as readLink does. */
function courseOf(w: LinkWorld, r: LinkRef): Course {
  const what = describeRef(r);
  if (r.kind === "edge") return edgeCourse(edgeStanding(w, r.ref), what);
  if (r.kind !== "sketch" || r.curve === undefined) throw new RangeError(`${what} is no curve: name {sketch, curve} or {edge: {step, role}}`);
  const src = sketchSource(w, r), c = src.model.curves.find((x) => x.id === r.curve);
  if (c) return planarCourse(src.model, c, src.frame);
  const wire = wireById(src.model, r.curve);
  if (!wire) throw new LinkConflict({ step: src.stepId, role: r.curve }, src.model.curves.map((x) => x.id), `sketch curve ${r.curve} does not exist in sketch ${src.stepId}`);
  return wireCourse(wire);
}

/** The crossing a pierce step holds its point on: the one it chose, once it has landed, else the one its params name. */
export function readPierce(w: LinkWorld, r: LinkRef, p: Record<string, unknown>, was: ThroughRecord | undefined): PierceRead {
  const course = courseOf(w, r), all = throughPlane(course, w.frame);
  const near = Array.isArray(p["near"]) ? (p["near"] as unknown as Vec2) : undefined;
  const index = was ? sameThrough(was, course, all) : chosenThrough(all, typeof p["crossing"] === "number" ? p["crossing"] : undefined, near);
  return { geom: [{ kind: "point", p: all[index]!.at }], all, record: { index, all, through: course.through } };
}
