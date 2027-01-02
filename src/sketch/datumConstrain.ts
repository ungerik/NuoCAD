// sketch.auto_constrain_from_datum: a sketch constrained and placed from one named point, with an answer for every constraint
// that went in (the freedom it takes, what moved) and every one that could not (what it conflicts with). Follows
// solidcraft's auto_constrain_datum in crates/engine/src/cmd/sketch_constraints.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md), which runs
// the inference of Auto Constrain from another point. Here each point is placed from the datum before a line is given its
// length, so that the numbers a drawing is made to are the ones that hold it.

import { candidates, datumOf, MAX_AUTO_TRIALS, solvable, type Phase } from "./autoConstrain.js";
import { constraintError } from "./constraint-error.js";
import { addConstraint, constraintRefs, curvePoints, isDimension, resolvePoint, type ConstraintKind, type SketchModel } from "./model.js";
import { adopt, farthest, tryChange, type Judge } from "./tries.js";

/** What may go in: ties of points that lie together, level and upright lines, smooth joints, the sizes of circles and arcs,
 *  each point's distances from the datum, and the lengths of lines that are still free then. */
export const INCLUDES = ["coincident", "direction", "tangent", "sizes", "positions", "lengths"] as const;
export type Include = (typeof INCLUDES)[number];
const PHASE: Readonly<Record<Include, Phase>> = { coincident: "coincident", direction: "direction", tangent: "tangent", sizes: "round", positions: "positions", lengths: "lengths" };

export interface DatumOptions {
  readonly datum: string;
  readonly include?: readonly Include[];
  /** The curves and points it is for; absent: all. */
  readonly entities?: readonly string[];
  /** How near points lie together, in mm, and how far off level a line may be, in radians. */
  readonly tolerance: number;
  readonly angle: number;
}

export interface DatumAdded {
  readonly constraint: string;
  readonly type: ConstraintKind["kind"];
  readonly entities: readonly string[];
  readonly value?: number;
  /** How far the drawing was from it, in mm, how many degrees of freedom it took, and the farthest anything moved. */
  readonly off: number;
  readonly removes: number;
  readonly moved: number;
  readonly mover?: string;
}

export interface DatumConflict {
  readonly type: ConstraintKind["kind"];
  readonly entities: readonly string[];
  readonly off: number;
  readonly conflicting: readonly string[];
  readonly reason: string;
}

export interface DatumResult {
  readonly datum: string;
  readonly added: readonly DatumAdded[];
  readonly conflicts: readonly DatumConflict[];
  /** How many candidates other constraints keep already. */
  readonly redundant: number;
  readonly dof_before: number;
  readonly dof: number;
  /** Whether nothing is left free, or what the sketch keeps free, or that the most tries were made. */
  readonly stopped: "determined" | "exhausted" | "limit";
  readonly moved: number;
  readonly mover?: string;
}

/** Of the conflicts answered, how many name every constraint in the way, which takes a solve for each constraint there is. */
const NAMED_CONFLICTS = 20;

export function constrainFromDatum(m: SketchModel, options: DatumOptions, judge: Judge): DatumResult {
  const datum = datumOf(m, options.datum), include = new Set(options.include ?? INCLUDES);
  const before = solvable(m, judge.solve), start = structuredClone(m);
  const only = options.entities && new Set(options.entities.flatMap((id) => {
    const point = resolvePoint(m, id);
    if (point !== null) return [point];
    const c = m.curves.find((x) => x.id === id);
    if (!c) throw new RangeError(`entities: no curve or point \`${id}\` in this sketch`);
    return [id, ...curvePoints(c)];
  }));
  const added: DatumAdded[] = [], conflicts: DatumConflict[] = [];
  let dof = before, redundant = 0, trials = 0;
  const attempt = (k: ConstraintKind) => {
    if (dof === 0 || trials >= MAX_AUTO_TRIALS) return;
    trials++;
    // No distance between two points is a place of its own: they are in line.
    const kind: ConstraintKind = (k.kind === "distance_x" || k.kind === "distance_y") && k.value < 1e-9 ? { kind: k.kind === "distance_x" ? "vertical_points" : "horizontal_points", a: k.a, b: k.b } : k;
    const { points, curves } = constraintRefs(kind), entities = [...curves, ...points];
    let constraint = "", off = 0, t;
    try {
      t = tryChange(m, dof, judge, (copy) => {
        const c = addConstraint(copy, kind);
        constraint = c.id;
        off = constraintError(copy, c);
      }, judge.solve, conflicts.length < NAMED_CONFLICTS);
    } catch (e) {
      // One the sketch cannot take at all, as a Coincident of two ends of one line.
      if (!(e instanceof RangeError)) throw e;
      return;
    }
    if (t.effect === "redundant") redundant++;
    else if (t.effect === "conflict") conflicts.push({ type: kind.kind, entities, off, conflicting: t.conflicting!, reason: t.reason! });
    else {
      adopt(m, t.model!);
      dof = t.dof!;
      added.push({ constraint, type: kind.kind, entities, ...(isDimension(kind) ? { value: kind.value } : {}), off, removes: t.removes, moved: t.moved, ...(t.mover !== undefined ? { mover: t.mover } : {}) });
    }
  };
  for (const name of INCLUDES) if (include.has(name)) candidates(m, PHASE[name], { tol: options.tolerance, atol: options.angle, datum, ...(only ? { only } : {}) }, attempt);
  return { datum, added, conflicts, redundant, dof_before: before, dof, stopped: dof === 0 ? "determined" : trials >= MAX_AUTO_TRIALS ? "limit" : "exhausted", ...farthest(start, m) };
}
