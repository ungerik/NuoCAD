// A parameter change a sketch cannot take is refused and the values stay as they were (upstream #28499, #33947: Session::
// settle_value_edit_as, crates/engine/src/lib.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6, MIT OR Apache-2.0, taken
// under MIT; see NOTICE and ATTRIBUTION.md; owner, 2026-12-25). Until then NuoCAD landed the change, left the dimension
// that no longer fits out of the sketch and warned, and drew a length that turned negative at its magnitude.
//
// Only a sketch whose own values the change moved refuses it. One that breaks because geometry it follows moved lands with
// its step failed, as upstream, and so does a solid step whose value no longer builds. A design saved with a sketch that
// is broken already opens and stays editable: a step that failed before the change does not refuse it, where upstream
// refuses every value until the sketch solves again.

import type { FoldedStep } from "../log/document.js";
import { arcLength } from "../sketch/edgeDimension.js";
import { dist, isAngle, isDimension, lineEnds, radiusOf, type SketchConstraint, type SketchModel } from "../sketch/model.js";
import { fixedInTheWay } from "../sketch/refusal.js";
import type { Solve } from "../sketch/solver.js";
import { withoutFormulaMarker } from "./expr.js";
import type { ReplayState } from "./replay.js";
import { editsSketch } from "./sketchops.js";

/** A step of a sketch whose value a parameter change moved: what it came to before and comes to now (null: it does not
 *  evaluate). */
export interface MovedValue {
  readonly step: FoldedStep;
  readonly was: unknown;
  readonly is: unknown;
}

/** What the refusal adds to the sketch's reason (upstream's words). */
export const VALUES_KEPT = "the values were not changed";

/** Longer than this before and shorter than SHRUNK after, a curve was shrunk to a point (upstream shrank_to_point). */
const SIZED = 1e-3;
const SHRUNK = 1e-5;
/** A point moved further than this many times the sketch's size and its longest dimension was thrown away (upstream FLUNG). */
const FLUNG = 1000;
/** The most constraints a refusal tries one by one to name those in the way (upstream CONFLICT_PROBE_MAX). */
const MOST_PROBED = 64;

/** Why the first sketch that cannot take the values `moved` refuses them, or null when every sketch takes its own.
 *  `steps`: the path's steps as recorded, after the change; `solver` runs on copies. */
export function sketchRefuses(before: ReplayState, after: ReplayState, steps: readonly FoldedStep[], moved: readonly MovedValue[], nameOf: (sketch: string) => string, solver: Solve): string | null {
  const bySketch = new Map<string, MovedValue[]>();
  for (const m of moved) {
    const id = m.step.params["sketch"];
    if (typeof id === "string") bySketch.set(id, [...(bySketch.get(id) ?? []), m]);
  }
  if (!bySketch.size) return null;
  const solve: Solve = (m) => {
    try {
      return solver(m);
    } catch {
      return { status: "failed", dof: -1, redundant: [], conflicting: [], solver: "error" };
    }
  };
  const built = new Set(before.steps.flatMap((s) => (s.status === "ok" ? [s.stepId] : [])));
  const results = new Map(after.steps.map((s) => [s.stepId, s]));
  const broke = (id: string): string | null => {
    for (const step of steps) {
      const r = results.get(step.stepId);
      if (step.params["sketch"] !== id || !editsSketch(step.command) || r?.status !== "failed" || !built.has(step.stepId)) continue;
      return conflict(before.sketches.get(id)!.model, bySketch.get(id)!, solve) ?? r.error ?? "one of its steps fails";
    }
    return null;
  };
  for (const [id, was] of before.sketches) {
    const mine = bySketch.get(id), now = after.sketches.get(id);
    if (!mine || !now) continue;
    const why =
      negative(was.model, mine.filter((m) => built.has(m.step.stepId))) ??
      broke(id) ??
      (was.report.status === "ok" && now.report.status !== "ok" ? (now.report.reason ?? conflict(was.model, mine, solve) ?? "its constraints would conflict") : null) ??
      collapse(was.model, now.model);
    if (why) return `sketch \`${nameOf(id)}\`: ${why}; ${VALUES_KEPT}`;
  }
  return null;
}

/** The dimension a sketch.dimension or sketch.toggle_driven step sets. */
function dimensionOf(step: FoldedStep): unknown {
  return step.command === "sketch.toggle_driven" ? step.params["constraint"] : (step.decided?.["sketch"] as { primary?: unknown } | undefined)?.primary;
}

/** Whether an expression is a whole one negated: `-w` or `-(w + 5)`, not `-w + 50`. A distance turned over keeps its
 *  expression so (cadops.ts withTexts), and what it negates is the size. */
function negates(text: string): boolean {
  const t = withoutFormulaMarker(text).trim();
  if (!t.startsWith("-")) return false;
  const inner = t.slice(1).trim();
  let depth = 0, wrapped = inner.startsWith("(");
  for (const [i, c] of [...inner].entries()) {
    if (c === "(") depth++;
    else if (c === ")") {
      if (--depth === 0 && i < inner.length - 1) wrapped = false;
    } else if (depth === 0 && "+-^<>=!&|?:".includes(c)) return false;
  }
  return !(wrapped && negates(inner.slice(1, -1)));
}

/** A length, distance or radius that turned negative. One turned over says with its sign which side it is on: its size is
 *  what its expression negates, so it may pass through zero and open again. One that was negative already (typed so, or in
 *  a design saved with it) refuses nothing. */
function negative(m: SketchModel, moved: readonly MovedValue[]): string | null {
  for (const { step, was, is } of moved) {
    const text = step.params["value"], sign = typeof text === "string" && negates(text) ? -1 : 1;
    if (typeof is !== "number" || !(sign * is < 0) || (typeof was === "number" && sign * was < 0)) continue;
    const c = m.constraints.find((k) => k.id === dimensionOf(step));
    if (c && isDimension(c.kind) && !isAngle(c.kind) && !c.driven) return `invalid value: dimension value ${sign * is}`;
  }
  return null;
}

/** Why the sketch `m`, which solves, does not once its dimensions take the values `moved`: a curve they shrink to a point,
 *  or the constraints that conflict, found as upstream's conflict_probe finds them: each one whose removal still leaves the
 *  sketch unsolved is dropped, so what is left is a set the new values conflict with. None is named when the sketch does not
 *  solve now or has too many to try. Null when it solves with the values all at once: an edit in between is what fails. */
function conflict(m: SketchModel, moved: readonly MovedValue[], solve: Solve): string | null {
  const changed = new Set<unknown>(moved.map((v) => dimensionOf(v.step)));
  const asked = moved.reduce(withValue, structuredClone(m));
  const why = (ids?: ReadonlySet<string>): string | null => {
    const t = structuredClone(asked);
    if (ids) t.constraints = t.constraints.filter((c) => ids.has(c.id));
    return solve(t).status === "ok" ? collapse(m, t) : "";
  };
  const whole = why();
  if (whole === null) return null;
  const kept = new Set(asked.constraints.map((c) => c.id));
  if (whole) return whole;
  if (kept.size > MOST_PROBED || solve(structuredClone(m)).status !== "ok") return "its constraints would conflict";
  for (const c of asked.constraints) {
    if (changed.has(c.id)) continue;
    kept.delete(c.id);
    if (why(kept) === null) kept.add(c.id);
  }
  const ids = [...kept];
  return `its constraints would conflict (${ids.join(", ")})${fixedInTheWay(m, ids)}`;
}

/** `m` with the dimension a step sets at the step's new value, an angle on the side it is on. */
function withValue(m: SketchModel, { step, was, is }: MovedValue): SketchModel {
  const c = m.constraints.find((k) => k.id === dimensionOf(step));
  if (!c || !isDimension(c.kind) || c.driven || typeof is !== "number") return m;
  const turned = typeof was === "number" && was * c.kind.value < 0 ? -1 : 1;
  const value = isAngle(c.kind) ? (turned * is * Math.PI) / 180 : Math.abs(is);
  return { ...m, constraints: m.constraints.map((k) => (k === c ? ({ ...c, kind: { ...c.kind, value } } as SketchConstraint) : k)) };
}

/** Whether the change shrank a line, circle or arc to a point, or threw points far away, though the sketch solves (upstream
 *  collapse_reason). An arc is judged by its radius and by its length. */
function collapse(before: SketchModel, after: SketchModel): string | null {
  const sizes = (m: SketchModel, id: string): readonly number[] => {
    const c = m.curves.find((x) => x.id === id);
    return c?.type === "line" ? [dist(...lineEnds(m, c))] : c?.type === "circle" ? [radiusOf(m, c)] : c?.type === "arc" ? [radiusOf(m, c), arcLength(m, c)] : [];
  };
  const shrunk = before.curves.find((c) => {
    const now = sizes(after, c.id);
    return sizes(before, c.id).some((was, i) => was > SIZED && now[i] !== undefined && now[i] < SHRUNK);
  });
  if (shrunk) return `that would shrink ${shrunk.id} to a point: its constraints can only be met without it`;
  const xs = before.points.map((p) => p.pos[0]), ys = before.points.map((p) => p.pos[1]);
  const size = xs.length ? Math.hypot(spread(xs), spread(ys)) : 0;
  const longest = after.constraints.reduce((most, c) => (isDimension(c.kind) && !c.driven && !isAngle(c.kind) ? Math.max(most, Math.abs(c.kind.value)) : most), 0);
  const reach = FLUNG * Math.max(size + longest, 1);
  const was = new Map(before.points.map((p) => [p.id, p.pos]));
  const thrown = after.points.some((p) => was.has(p.id) && !(dist(p.pos, was.get(p.id)!) <= reach));
  return thrown ? "that would throw points of the sketch far away: its constraints have no solution near the sketch as it is" : null;
}

function spread(v: readonly number[]): number {
  let lo = Infinity, hi = -Infinity;
  for (const x of v) (lo = Math.min(lo, x)), (hi = Math.max(hi, x));
  return hi - lo;
}
