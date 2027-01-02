// The reads that help an agent choose a sketch edit. sketch.constrainer stands for solidcraft's smart_constrain
// (crates/engine/src/cmd/sketch_constraints.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md), which adds the constraint it guesses.

import type { Vec2 } from "../../kernel/types.js";
import { fail, ok, sketchRefused } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, anyObject, array, integer, length, number, object, oneOf, optional, point2, sketchRef, string, text } from "../schema.js";
import { constraintError } from "../../sketch/constraint-error.js";
import { pickedEntities, pickedSize, plausible } from "../../sketch/constrainer.js";
import { farthest } from "../../sketch/tries.js";
import { measureSection, sketchPiece } from "../../sketch/sectionDraw.js";
import { chosenContours } from "../../sketch/sectionFit.js";
import { collapsed, inTheWay, sketchDecision, type SketchEditCommand } from "../sketchops.js";

const ids = (description: string) => array(text(), {}, description);

const EFFECTS = ["adds", "redundant", "conflict", "refused"] as const;

export const sketchConstrainer = defineCommand({
  id: "sketch.constrainer",
  effects: "read-only",
  summary: "Every constraint a line or two entities of a sketch could take, each tried on a copy, ranked, and ready to send.",
  params: object({
    entities: array(text(undefined, "a curve or a point, by id"), { min: 1, max: 2 }, "one line, or two curves or points, in the order the constraint is to take them: the first stays, the second moves"),
    sketch: optional(sketchRef()),
  }),
  result: object({
    dof: integer("the sketch's degrees of freedom as it is"),
    options: array(
      object({
        call: object({ id: string("the command"), params: anyObject("its params") }, "what `execute` takes to add it"),
        type: string("the constraint, as sketch.inspect names it"),
        effect: oneOf(EFFECTS, "adds: it holds and takes freedom; redundant: it holds already, by other constraints; conflict: the sketch has no solution with it; refused: the command does not take these entities as they are"),
        residual: optional(length("how far the drawing is from it, in mm; a direction counts as the way the end of the shorter curve is off")),
        angle: optional(angle("how far the directions are from it, in degrees")),
        relative: optional(number("the residual as a part of the smaller entity's size: 0 is exact, and above about 0.2 it is hardly what was drawn")),
        removes: integer("the degrees of freedom it would take"),
        moved: length("the farthest anything would move, in mm"),
        mover: optional(string("what that is")),
        conflicting: optional(ids("the constraints in the way")),
        reason: optional(string("why it conflicts or is refused")),
      }),
      {},
      "first those that take freedom, then the redundant, then those in conflict, then the refused; each group with the nearest first",
    ),
  }),
  supported: ["level, upright, parallel, square, collinear, equal, tangent, concentric, smooth (curvature), on a curve, at a middle, in line and coincident", "each is tried as the command itself runs it"],
  rejected: ["dimensions: sketch.dimension measures what it is given", "symmetry, which needs a third entity", "one entity that is no line"],
  read: ({ entities, sketch }, { state, replayer }) => {
    const id = "sketch.constrainer", sk = state.sketches.get(sketch!)!;
    let picked;
    try {
      picked = pickedEntities(sk.model, entities);
    } catch (e) {
      if (e instanceof RangeError) return fail(sketchRefused(id, e.message));
      throw e;
    }
    const found = plausible(sk.model, picked);
    if (!found.length) return fail(sketchRefused(id, `\`${entities[0]}\` alone takes no constraint but a fix: name a line, or two entities`));
    const now = structuredClone(sk.model), before = replayer.solveSketch(now);
    if (before.status !== "ok") return fail(sketchRefused(id, `the sketch does not solve as it is (${before.conflicting.join(", ") || before.reason || "its constraints conflict"}): no constraint can be judged`));
    const size = pickedSize(now, picked);
    const options = found.map(({ command, params, angle: off }) => {
      const call = { id: command, params: { ...params } }, shared = { call, ...(off !== undefined ? { angle: off } : {}) };
      let tried;
      try {
        tried = replayer.trySketchEdit(now, command as SketchEditCommand, params);
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        return { ...shared, type: command.slice(command.lastIndexOf(".") + 1), effect: "refused" as const, removes: 0, moved: 0, reason: e.message };
      }
      const { drawn, model, report, edit } = tried, added = drawn.constraints.find((c) => c.id === edit.constraint);
      const residual = added ? constraintError(drawn, added) : 0;
      const row = { ...shared, type: added?.kind.kind ?? command, ...(Number.isFinite(residual) ? { residual, ...(size > 0 ? { relative: residual / size } : {}) } : {}) };
      const shrinks = report.status === "ok" && collapsed(now, model);
      if (report.status !== "ok" || shrinks) return { ...row, effect: "conflict" as const, removes: 0, moved: 0, conflicting: inTheWay(drawn, now, report, (m, o) => replayer.solveSketch(m, o)), reason: shrinks ? "it holds only by shrinking a curve to nothing" : (report.reason ?? "the sketch has no solution with it") };
      const removes = Math.max(0, before.dof - report.dof);
      return { ...row, effect: removes ? ("adds" as const) : ("redundant" as const), removes, ...farthest(now, model) };
    });
    const rank = (o: (typeof options)[number]) => EFFECTS.indexOf(o.effect);
    options.sort((a, b) => rank(a) - rank(b) || ("residual" in a ? (a.residual ?? Infinity) : Infinity) - ("residual" in b ? (b.residual ?? Infinity) : Infinity));
    return ok({ dof: before.dof, options });
  },
});

export const sketchSectionDeviation = defineCommand({
  id: "sketch.section_deviation",
  own: true,
  effects: "read-only",
  summary: "How far the curves that sketch.fit_curves_to_section drew are now from where the sketch's plane cuts the body, as both are now.",
  params: object({ sketch: optional(sketchRef()), step: optional(text(undefined, "one fit, by its step id (default: every fit of the sketch)")) }),
  result: object({
    fits: array(object({
      step: string("the sketch.fit_curves_to_section step; an amend of it fits again"),
      body: string("the body it was fitted to, as it was called then"),
      tolerance: length("the tolerance it was given, in mm"),
      deviation_then: length("how far off it was when it was fitted, in mm"),
      status: oneOf(["within", "off", "missed", "lost"], "within: the curves keep to the section within the tolerance; off: they do not, as the body, the sketch's plane or a curve changed; missed: the plane no longer cuts the body, or the contours meant; lost: the body is gone, or none of the curves is left"),
      deviation_mm: optional(length("how far the section and the curves are apart now, at most, as the fit itself measures it")),
      at: optional(point2("where that is in the sketch, in mm")),
      facets_mm: optional(length("of a mesh: the same with its flat facets")),
      curves: ids("its curves that are still there, with those the sketch had of the section already"),
      gone: ids("its curves that are not, as an edit cut or deleted them: what replaced them is not measured"),
      reason: optional(string("why there is nothing to measure")),
    }), {}, "the fits of the sketch, in order"),
  }),
  supported: ["the body is read as it is before the sketch, where the fit read it: what is made later does not count", "curves moved, constrained or dimensioned since are measured where they are now"],
  rejected: ["curves drawn by hand or by another command"],
  read: ({ sketch, step: only }, { state, folded, replayer }) => {
    const id = "sketch.section_deviation", m = state.sketches.get(sketch!)!.model;
    const steps = folded.steps.filter((s) => s.command === "sketch.fit_curves_to_section" && s.params["sketch"] === sketch && !folded.retracted.has(s.stepId) && (only === undefined || s.stepId === only));
    if (only !== undefined && !steps.length) return fail(sketchRefused(id, `\`${only}\` is no sketch.fit_curves_to_section step of this sketch`));
    const fits = steps.flatMap((s): { step: string; body: string; tolerance: number; deviation_then: number; status: "within" | "off" | "missed" | "lost"; deviation_mm?: number; at?: Vec2; facets_mm?: number; curves: string[]; gone: string[]; reason?: string }[] => {
      const d = sketchDecision(s), was = d?.section;
      if (!d || !was) return [];
      const made = [...d.curves.map((c) => c.id), ...(was.twins ?? [])], held = m.curves.filter((c) => made.includes(c.id)), curves = held.map((c) => c.id);
      const row = { step: s.stepId, body: was.body, tolerance: was.tolerance, deviation_then: was.deviation, curves, gone: made.filter((c) => !curves.includes(c)) };
      const nothing = (status: "lost" | "missed", reason: string) => [{ ...row, status, reason }];
      const source = state.sectioned.get(s.stepId);
      if (!source || "error" in source) return nothing("lost", source?.error ?? "its step did not run");
      if (!held.length) return nothing("lost", "none of its curves is left");
      const near = Array.isArray(s.params["near"]) ? (s.params["near"] as Vec2[]) : undefined;
      const { taken } = chosenContours(replayer.sectionContours(source), was.tolerance / 8, 2 * was.tolerance, near);
      if (!taken.length) return nothing("missed", `the sketch's plane does not cut ${source.name} now`);
      const now = measureSection(taken, held.map((c) => sketchPiece(m, c)), was.tolerance), at: Vec2 = [now.at[0], now.at[1]];
      return [{ ...row, status: now.mm <= was.tolerance ? "within" : "off", deviation_mm: now.mm, at, ...(now.facets ? { facets_mm: now.facets.mm } : {}) }];
    });
    return ok({ fits });
  },
});
