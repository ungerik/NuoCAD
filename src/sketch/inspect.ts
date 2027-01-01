// What `sketch.inspect` and `sketch.solve` answer (upstream crates/engine/src/cmd/inspect.rs sketch_json, the
// SketchInspected and SolveResult schemas): the solver's status and degrees of freedom, which constraints conflict or
// add nothing, and, per curve and point, whether the constraints determine it. Built from a sketch as the replay holds
// it; the shape follows upstream's keys where NuoCAD has the thing, and leaves out what it has not (3D wires, parameters
// and expressions). Links are NuoCAD's (model.ts SketchLink: id, kind, source, ref), not upstream's saved Link with its
// face and edge names. Angles are degrees, as every command takes and reports them.

import type { Frame, Vec2, Vec3 } from "../kernel/types.js";
import { annotationRow } from "./annotation.js";
import { constraintName, curveById, curvePoints, isAngle, isDimension, type SketchConstraint, type SketchLink, type LineKind, type SketchModel, type SketchSpline } from "./model.js";
import { outputPoints } from "./offset.js";
import { loopPolyline, type Profile } from "./profiles.js";
import type { Determination, SolveReport } from "./solver.js";
import { conicRho, inactiveConstraints } from "./spline.js";
import { fitTangents, type FitTangent } from "./splineHandles.js";
import { toWorld } from "../geom/frame.js";

/** A curve as the report lists it: its id, its kind and points (ids and positions), and how it is held. */
export type InspectedCurve = {
  readonly id: string;
  readonly construction: boolean;
  /** A line that is a centerline, or that runs on past both its points without end. */
  readonly line_type?: LineKind;
  /** Locked (upstream curve_locked): linked, or every point of it fixed (a curve is fixed through its points). An
   *  offset's copy is not: it follows its sources. */
  readonly fixed: boolean;
  /** Everything that defines it is determined by the constraints. */
  readonly fully_constrained: boolean;
  /** For linked reference geometry (a projection, intersection or include): the link that owns it; absent otherwise. */
  readonly link?: string;
} & (
  | { readonly type: "line"; readonly start: string; readonly end: string; readonly start_at: Vec2; readonly end_at: Vec2 }
  | { readonly type: "circle"; readonly center: string; readonly center_at: Vec2; readonly radius: number }
  | { readonly type: "arc"; readonly center: string; readonly start: string; readonly end: string; readonly center_at: Vec2; readonly start_at: Vec2; readonly end_at: Vec2; readonly radius: number }
  /** `major` the end of the axis as drawn, `radius` the radius across it (upstream's minor radius). */
  | { readonly type: "ellipse"; readonly center: string; readonly major: string; readonly center_at: Vec2; readonly major_at: Vec2; readonly radius: number }
  /** Fit points, or control points when `control`; a periodic spline's last point is its first. */
  | { readonly type: "spline"; readonly points: readonly string[]; readonly points_at: readonly Vec2[]; readonly control: boolean; readonly degree: number; readonly periodic: boolean; readonly weights?: readonly number[]; readonly rho?: number;
      /** How a fit spline goes through each of its fit points (splineHandles.ts). */
      readonly tangents?: readonly FitTangent[] }
);

export interface InspectedPoint {
  readonly id: string;
  /** Its position in the sketch's plane (mm). */
  readonly at: Vec2;
  /** Where that is in the design (mm). */
  readonly world: Vec3;
  /** Locked (upstream locked_points): fixed, linked, or held by a Fix. An offset copy's corner is not: NuoCAD holds it
   *  while the sketch solves (offset.ts), where upstream's corners are free points the refresh moves. */
  readonly fixed: boolean;
  /** For a linked point: the link that owns it; null otherwise. */
  readonly link: string | null;
  readonly fully_constrained: boolean;
}

/** A constraint: its id, its kind in short (upstream's `name`, such as `Horizontal`), and the kind's own fields. A
 *  dimension's `value` is mm, or degrees for an angle; `driven` marks a reference dimension. */
export type InspectedConstraint = { readonly id: string; readonly name: string; readonly driven: boolean } & Record<string, unknown>;

export interface InspectedProfile {
  readonly index: number;
  readonly area_mm2: number;
  /** Its centroid in the sketch's plane. */
  readonly centroid_sketch: Vec2;
  /** The curves of its outer loop, each once, in loop order. */
  readonly curves: readonly string[];
  /** The curves of each hole's loop. */
  readonly holes: readonly (readonly string[])[];
}

export interface SketchSolved {
  /** "solved", or "failed" when the constraints conflict or the solver did not converge. */
  readonly status: "solved" | "failed";
  /** The degrees of freedom left (0: fully constrained); null when the solve failed. */
  readonly dof: number | null;
  /** Constraint ids the solver names as conflicting (upstream `failing`), or that its solution misses (`reason`). */
  readonly failing: readonly string[];
  /** Why the last solve failed, where that is no conflict (SolveReport.reason; NuoCAD's own). */
  readonly reason?: string;
  /** Constraint ids that hold but add nothing: the sketch is determined without them (upstream redundancy). */
  readonly redundant: readonly string[];
  /** Constraint ids that hold nothing as the sketch stands: a Smooth whose curves no longer share an end (spline.ts
   *  isApart; NuoCAD's own: upstream lists it as if it held). */
  readonly inactive: readonly string[];
  /** The solver that produced the positions (oracle values that depend on it are tagged with this name). */
  readonly solver: string;
  /** How many profiles the sketch has. */
  readonly profiles: number;
}

export interface SketchInspected {
  /** The sketch's sketch.create step id. */
  readonly id: string;
  readonly name: string;
  /** Its plane in the design: origin, x and y directions, normal. */
  readonly plane: Frame;
  readonly status: "solved" | "failed";
  readonly dof: number | null;
  readonly fully_constrained: boolean;
  readonly failing: readonly string[];
  readonly reason?: string;
  readonly redundant: readonly string[];
  readonly inactive: readonly string[];
  readonly solver: string;
  /** Whether `fully_constrained` of each curve and point was measured. Measuring holds each point in turn and solves
   *  again, so a sketch past the probe budget reports "skipped": then only fixed points (and every entity when dof is 0)
   *  read fully_constrained, and the curves' flags are false. */
  readonly determination: "measured" | "skipped";
  readonly curves: readonly InspectedCurve[];
  readonly points: readonly InspectedPoint[];
  readonly constraints: readonly InspectedConstraint[];
  readonly profiles: readonly InspectedProfile[];
  /** Links to geometry outside the sketch (projections, intersections, includes), as saved. */
  readonly links: readonly SketchLink[];
  /** The groups of curves that keep their shape (sketch.group.make), when it has any. */
  readonly groups?: readonly InspectedGroup[];
  /** Whether the sketch is open for editing (not finished). */
  readonly open: boolean;
}

export interface InspectedGroup {
  readonly id: string;
  readonly name?: string;
  readonly curves: readonly string[];
  readonly axis: string;
  /** The axis's start. */
  readonly origin: string;
  readonly scale: "fixed" | "free";
  /** The constraints it holds, which are not solved while it exists. */
  readonly held: readonly string[];
}

/** A sketch as the replay holds it, with what the report needs beside the model. */
export interface InspectInput {
  readonly id: string;
  readonly name: string;
  readonly frame: Frame;
  readonly model: SketchModel;
  readonly report: SolveReport;
  readonly profiles: readonly Profile[];
  /** Null when not measured (past the probe budget, or the solver cannot say). */
  readonly determined: Determination | null;
  readonly open: boolean;
}

const DEG = 180 / Math.PI;

function status(r: SolveReport): "solved" | "failed" {
  return r.status === "ok" ? "solved" : "failed";
}

/** sketch.solve's reply: the last solve of the sketch. */
export function solvedReport(report: SolveReport, profiles: number, m: SketchModel): SketchSolved {
  return {
    status: status(report),
    dof: report.status === "ok" && report.dof >= 0 ? report.dof : null,
    failing: [...report.conflicting],
    ...(report.reason === undefined ? {} : { reason: report.reason }),
    redundant: [...report.redundant],
    inactive: inactiveConstraints(m),
    solver: report.solver,
    profiles,
  };
}

/** sketch.inspect's reply. */
export function inspectSketch(s: InspectInput): SketchInspected {
  const m = s.model;
  const solved = solvedReport(s.report, s.profiles.length, m);
  const whole = solved.dof === 0;
  const pos = new Map(m.points.map((p) => [p.id, p.pos] as const));
  const at = (id: string): Vec2 => {
    const p = pos.get(id)!;
    return [p[0], p[1]];
  };
  // An offset copy's points carry the fixed flag that holds them while the sketch solves: no lock of the user's.
  const held = outputPoints(m);
  const fixedPoints = new Set(m.points.filter((p) => (p.fixed && !held.has(p.id)) || p.link !== undefined).map((p) => p.id));
  for (const c of m.constraints) if (c.kind.kind === "fix" && !c.driven) fixedPoints.add(c.kind.point);
  // A fixed point is determined whether or not the rest was measured.
  const pointDetermined = (id: string) => whole || fixedPoints.has(id) || (s.determined?.points.has(id) ?? false);
  const curves = m.curves.map((c): InspectedCurve => {
    const own = curvePoints(c);
    const held = {
      id: c.id,
      construction: c.construction,
      // A circle's or an ellipse's radius is free whatever holds its points; a linked one's is held with them.
      fixed: c.link !== undefined || (own.every((p) => fixedPoints.has(p)) && c.type !== "circle" && c.type !== "ellipse"),
      fully_constrained: whole || (s.determined?.curves.has(c.id) ?? false),
      ...(c.link !== undefined ? { link: c.link } : {}),
    };
    switch (c.type) {
      case "line":
        return { ...held, ...(c.lineType ? { line_type: c.lineType } : {}), type: "line", start: c.start, end: c.end, start_at: at(c.start), end_at: at(c.end) };
      case "circle":
        return { ...held, type: "circle", center: c.center, center_at: at(c.center), radius: c.r };
      case "arc": {
        // A clockwise-drawn arc is stored reversed: its own start is the stored end (model.ts SketchArc).
        const [start, end] = c.reversed ? [c.end, c.start] : [c.start, c.end];
        const ctr = at(c.center), st = at(c.start);
        return { ...held, type: "arc", center: c.center, start, end, center_at: ctr, start_at: at(start), end_at: at(end), radius: Math.hypot(st[0] - ctr[0], st[1] - ctr[1]) };
      }
      case "ellipse":
        return { ...held, type: "ellipse", center: c.center, major: c.major, center_at: at(c.center), major_at: at(c.major), radius: c.r };
      case "spline": {
        const rho = conicRho(c);
        return { ...held, type: "spline", points: [...c.points], points_at: c.points.map(at), control: c.control, degree: c.degree, periodic: c.periodic, ...(c.weights ? { weights: [...c.weights] } : {}), ...(rho === null ? {} : { rho }), ...(c.control ? {} : { tangents: tangentsOf(m, c) }) };
      }
    }
  });
  const points = m.points.map((p): InspectedPoint => ({
    id: p.id,
    at: [p.pos[0], p.pos[1]],
    world: toWorld(s.frame, p.pos),
    fixed: fixedPoints.has(p.id),
    link: p.link ?? null,
    fully_constrained: pointDetermined(p.id),
  }));
  return {
    id: s.id,
    name: s.name,
    plane: structuredClone(s.frame),
    status: solved.status,
    dof: solved.dof,
    fully_constrained: whole,
    failing: solved.failing,
    ...(solved.reason === undefined ? {} : { reason: solved.reason }),
    redundant: solved.redundant,
    inactive: solved.inactive,
    solver: solved.solver,
    determination: s.determined || whole ? "measured" : "skipped",
    curves,
    points,
    constraints: m.constraints.map(inspectedConstraint),
    profiles: s.profiles.map((p, index) => ({
      index,
      area_mm2: p.area,
      centroid_sketch: regionCentroid(p),
      curves: distinct(p.outer.segments.map((x) => x.curveId)),
      holes: p.holes.map((h) => distinct(h.segments.map((x) => x.curveId))),
    })),
    links: structuredClone([...(m.links ?? [])]),
    ...(m.groups?.length ? { groups: m.groups.map((g) => ({ id: g.id, ...(g.name ? { name: g.name } : {}), curves: [...g.curves], axis: g.axis, origin: curvePoints(curveById(m, g.axis))[0]!, scale: g.scale, held: [...g.held] })) } : {}),
    open: s.open,
  };
}

export function inspectedConstraint(c: SketchConstraint): InspectedConstraint {
  const { kind, ...fields } = c.kind as { kind: string } & Record<string, unknown>;
  const out: Record<string, unknown> = { id: c.id, name: constraintName(c.kind), type: kind, driven: c.driven };
  // A deep copy: a row goes out on reads, change reports and refusals, and must share no array with the sketch model.
  for (const [k, v] of Object.entries(fields)) out[k] = Array.isArray(v) ? structuredClone(v) : v;
  if (isDimension(c.kind) && isAngle(c.kind)) out["value"] = c.kind.value * DEG;
  if (isDimension(c.kind)) Object.assign(out, annotationRow(c, isAngle(c.kind)));
  if (c.scaled !== undefined) out["scaled_by"] = c.scaled;
  if (c.textAt) out["text_at"] = [c.textAt[0], c.textAt[1]];
  return out as InspectedConstraint;
}

/** The area centroid of a region: its outer loop's polygon less its holes'. */
function regionCentroid(p: Profile): Vec2 {
  let a = 0, x = 0, y = 0;
  const add = (poly: readonly Vec2[], sign: number) => {
    let pa = 0, px = 0, py = 0;
    for (let i = 0; i < poly.length; i++) {
      const [x0, y0] = poly[i]!, [x1, y1] = poly[(i + 1) % poly.length]!;
      const cr = x0 * y1 - x1 * y0;
      pa += cr;
      px += (x0 + x1) * cr;
      py += (y0 + y1) * cr;
    }
    // Orientation-free: each loop counts by its own absolute area.
    const s = Math.sign(pa) || 1;
    a += (sign * s * pa) / 2;
    x += (sign * s * px) / 6;
    y += (sign * s * py) / 6;
  };
  add(loopPolyline(p.outer), 1);
  for (const h of p.holes) add(loopPolyline(h), -1);
  return Math.abs(a) > 1e-12 ? [x / a, y / a] : [0, 0];
}

function distinct(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** A fit spline's tangents; none for one whose points an edit left without a curve. */
function tangentsOf(m: SketchModel, s: SketchSpline): FitTangent[] {
  try {
    return fitTangents(m, s);
  } catch {
    return [];
  }
}
