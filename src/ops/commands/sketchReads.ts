// The reads of one sketch beside sketch.inspect: what a curve is joined to, which ends are not joined, and what its
// linked geometry reads. Ported from solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, taken
// under MIT; see NOTICE and ATTRIBUTION.md): crates/engine/src/cmd/sketch.rs (chain), sketch_ends.rs and sketch_links.rs
// (references).

import { badParams, fail, ok } from "../errors.js";
import { defineCommand } from "../registry.js";
import { integer, array, flag, object, oneOf, optional, point2, sketchRef, string, text, union } from "../schema.js";
import { looseEnds } from "../../sketch/ends.js";
import { pointById } from "../../sketch/model.js";
import { curveChain } from "../../sketch/rejoin.js";
import { linkRows } from "../sketchLinks.js";

const ids = (description: string) => array(text(), {}, description);

export const sketchChain = defineCommand({
  id: "sketch.chain",
  effects: "read-only",
  summary: "The curves joined to a sketch curve end to end, as a double click on it picks them in the app.",
  params: object({ curve: text(undefined, "the curve, by id"), sketch: optional(sketchRef()) }),
  result: object({ curves: ids("the curve itself first, then the others in the order they were drawn") }),
  supported: ["shared ends and ends a Coincident ties", "at a branch every curve that meets there", "an ellipse with its axis lines"],
  rejected: ["ends that only lie on one another: sketch.loose_ends lists those"],
  read: ({ curve, sketch }, { state }) => {
    const m = state.sketches.get(sketch!)!.model;
    if (!m.curves.some((c) => c.id === curve)) return fail(badParams("sketch.chain", "/curve", "a curve of the sketch, by id", curve));
    return ok({ curves: curveChain(m, curve) });
  },
});

const end = { point: string("the point at the end"), curve: string("the curve that ends there"), at: point2("where that is, in mm") };

export const sketchLooseEnds = defineCommand({
  id: "sketch.loose_ends",
  effects: "read-only",
  summary: "The ends of a sketch's drawn curves that can keep a profile from closing: those that touch nothing, and those that touch without being tied.",
  params: object({ sketch: optional(sketchRef()) }),
  result: object({
    open: array(object(end), {}, "ends that touch no other drawn curve: no profile runs through them"),
    untied: array(object({ ...end, touches: union([object({ point: string("another curve's end") }), object({ curve: string("a curve, between its ends") })], "{point} or {curve}", "what it lies on") }), {}, "ends that lie on another curve with nothing to hold them there: the profile closes now, and may open when a dimension changes"),
  }),
  supported: ["lines, arcs and open splines"],
  rejected: ["construction curves and linked geometry, whose ends are not the sketch's to join"],
  read: ({ sketch }, { state }) => {
    const m = state.sketches.get(sketch!)!.model, found = looseEnds(m);
    const linked = new Set(m.curves.filter((c) => c.link !== undefined).map((c) => c.id));
    const at = (point: string) => pointById(m, point).pos;
    return ok({
      open: found.open.filter((e) => !linked.has(e.curve)).map((e) => ({ point: e.point, curve: e.curve, at: at(e.point) })),
      untied: found.untied.filter((e) => !linked.has(e.curve)).map((e) => ({ point: e.point, curve: e.curve, at: at(e.point), touches: { ...e.touches } })),
    });
  },
});

export const sketchReferences = defineCommand({
  id: "sketch.references",
  effects: "read-only",
  summary: "Every linked reference of a sketch: what it reads, which curves and points it made, and whether it follows, is frozen or is lost.",
  params: object({ sketch: optional(text(undefined, "the sketch, by step id or name (default: the one being edited, else every sketch with links)")) }),
  result: object({
    references: array(
      object({
        sketch: string("the sketch, by step id"),
        sketch_name: string("its name, or its step id when it has none"),
        link: string("the link, by id"),
        kind: oneOf(["project", "include", "intersect", "text"], "how its geometry was made; text: written by sketch.text"),
        source: string("what it reads, in words"),
        step: string("the step that made it"),
        status: oneOf(["current", "frozen", "lost"], "current: it follows its source with every change; frozen: it stays as it was; lost: its source is gone and the step that made it does not build"),
        frozen_by: optional(ids("for a frozen one: the steps that froze it; retract them to let it follow again, or amend its own step to frozen: false")),
        curves: ids("its curves"),
        points: ids("its points"),
        wires: ids("its 3D curves (sketch.helix, sketch.intersection_curve, sketch.project_to_surface)"),
        construction: flag("whether all its curves are construction curves"),
        crossing: optional(object({ number: integer("counted along the curve from 1"), of: integer("how many there were when it was chosen") }, "of sketch.constraint.pierce: which crossing of the curve with the sketch's plane holds the point")),
        reason: optional(string("why it is lost, or that a frozen one's source is gone")),
      }),
    ),
  }),
  supported: ["links of sketch.project, sketch.intersect, sketch.include_3d and of constraints and dimensions on model geometry", "the linked 3D curves of sketch.helix, sketch.intersection_curve and sketch.project_to_surface"],
  rejected: ["stale and pending links, hidden links and left-out edges: a design builds every sketch anew and has none"],
  read: ({ sketch }, doc) => {
    const rows = linkRows("sketch.references", sketch, doc);
    return rows.ok ? ok({ references: rows.value.map(({ ref: _ref, ...row }) => (void _ref, row)) }) : rows;
  },
});
