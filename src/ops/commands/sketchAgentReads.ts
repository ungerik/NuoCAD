// The reads that help an agent choose a sketch edit. sketch.constrainer stands for solidcraft's smart_constrain
// (crates/engine/src/cmd/sketch_constraints.rs at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under
// MIT; see NOTICE and ATTRIBUTION.md), which adds the constraint it guesses.

import { fail, ok, sketchRefused } from "../errors.js";
import { defineCommand } from "../registry.js";
import { angle, anyObject, array, integer, length, number, object, oneOf, optional, sketchRef, string, text } from "../schema.js";
import { constraintError } from "../../sketch/constraint-error.js";
import { pickedEntities, pickedSize, plausible } from "../../sketch/constrainer.js";
import { farthest } from "../../sketch/tries.js";
import { collapsed, inTheWay, type SketchEditCommand } from "../sketchops.js";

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
