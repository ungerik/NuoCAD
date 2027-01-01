// solid.loft.handles (upstream crates/engine/src/cmd/loft_handles.rs with its schema at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): which place
// of each section a loft joins to which place of the next, how it twists, and how it leaves its ends.
//
// Upstream's gives the dots and arrows its window draws to be dragged. This is a read for deciding what to change:
// - It is asked of a loft that is there, by its step id, or of sections that are not lofted yet, and is read off the walls the
//   kernel makes of them, not off a guess at how it will pair them.
// - NuoCAD's loft takes no connectors and no end angles or strengths (solid.loft rejects them by name), so there are none to
//   read: the pairing and the end directions are what follows from the sections, and the answer says what changes them.

import { applyDir, applyPoint, IDENTITY_MAT } from "../../geom/placement.js";
import { dist3 } from "../../geom/vec3.js";
import type { Vec3 } from "../../kernel/types.js";
import { MAX_ID_CHARS, ROOT_COMPONENT } from "../../log/document.js";
import { centreOf, leaning, onOutline, placeOn, turnBetween, Wall, waysOf } from "../agent/loftlines.js";
import { measured, plain } from "../entities.js";
import { badParams, fail, ok } from "../errors.js";
import { componentWorld } from "../occurrences.js";
import { defineCommand } from "../registry.js";
import type { LoftOutline } from "../replay.js";
import { anyObject, array, flag, integer, nullable, number, object, oneOf, optional, point3, string, text } from "../schema.js";
import { loftParamsError, loftSections } from "../sweeploft.js";

const ID = "solid.loft.handles";
const MAX_LINES = 400;
/** A place asked for has to lie this near the loft's outline (mm). */
const NEAR = 1e-3;

const way = object({
  direction: point3("of length 1, the way the loft goes"),
  off_normal_deg: nullable(number(), "the angle to the section's normal: 0 square to the section; null: the loft closes at a point there"),
  outward_deg: nullable(number(), "the same lean seen across the wall: above 0 the loft widens there, below 0 it narrows; null as above"),
});

export const solidLoftHandles = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "How a loft joins its sections: lines that say which place of one section goes to which of the next, how far they twist, and the direction the walls leave each end in. Of a loft that is there or of sections not lofted yet.",
  params: object({
    feature: optional(text(MAX_ID_CHARS, "the loft, solid or surface, by step id or name")),
    sections: optional(array(anyObject("{sketch, profiles?} or, first or last, {sketch, point}"), { min: 2, max: 50 }, "instead: the sections as solid.loft takes them, to see how they would be joined before lofting")),
    between: optional(integer("lines to give across each wall beside those at its two edges, evenly along it, 0 to 16; default 1")),
    through: optional(array(object({ section: integer("its place in the loft, from 0"), curve: text(MAX_ID_CHARS, "a curve of that section's sketch"), fraction: number("how far along that curve, 0 to 1") }), { min: 1, max: 32 }, "also the lines through these places")),
  }),
  result: object({
    feature: nullable(string(), "the loft's step id; null for sections given"),
    ruled: flag("straight from section to section, as a loft of two is; false: one smooth run through all"),
    sections: array(
      object({
        sketch: string("its sketch, by step id"),
        closes_at_a_point: flag(),
        center: point3("the middle of its outer outline (of the line, not of the area), in the design's space"),
        normal: nullable(point3(), "square to it, the way the loft goes; null: a point"),
        curves: array(object({ curve: string("in the sketch"), loop: integer("0 the outer outline, then the holes"), from: point3("where it starts as the outline goes round"), to: point3() }), {}, "the outline's pieces in order"),
      }),
    ),
    walls: array(object({ role: string("its name on the loft: side:<curve of the first section it starts on>"), loop: integer("0 the outer outline, then the holes") }), {}, "the loft's walls, in the kernel's order"),
    lines: array(
      object({
        kind: oneOf(["edge", "between", "asked"], "edge: where two walls meet, or a round wall closes; between: inside a wall; asked: through a place of `through`"),
        wall: integer("its place in `walls`"),
        points: array(
          object({
            at: point3("in the design's space"),
            curve: nullable(string(), "the sketch curve it lies on; null: the loft closes at a point"),
            fraction: nullable(number(), "how far along that curve, 0 to 1, as the outline goes round"),
            corner: flag("whether two curves of the section meet there"),
          }),
          {},
          "one a section, in order",
        ),
        turn_deg: array(nullable(number()), {}, "how far it turns about the loft's way from each section to the next, counter-clockwise looking back from where the loft goes; null to or from a point"),
        leaves: nullable(way, "how it leaves the first section; null: it stands still there"),
        arrives: nullable(way, "how it comes into the last one"),
      }),
      {},
      `the lines, ${MAX_LINES} at most`,
    ),
    twist: array(nullable(object({ least_deg: number(), most_deg: number(), mean_deg: number() })), {}, "the turn of the outer outline's lines from each section to the next; mean 0 with a spread is a change of shape, a mean off 0 a twist of the loft"),
    ends: object({ condition: oneOf(["free"], "nothing holds the walls' direction at the ends: NuoCAD's loft takes no end angle or strength"), first: nullable(object({ least_deg: number(), most_deg: number() }), "the range of outward_deg of the lines there"), last: nullable(object({ least_deg: number(), most_deg: number() })) }),
    walls_cross: flag("flat walls pass through each other between sections: solid.loft refuses such a loft"),
    notes: array(string(), {}, "what the pairing follows from and what would change it"),
  }),
  supported: ["solid.loft and surface.loft, of two sections or more, with holes, closing at a point", "sections that are not lofted yet", "the exact walls of the loft by itself, before it joined or cut a body and before later features"],
  rejected: ["moving a handle: change the sections' sketches or the loft's params (amend)", "connectors, end angles and strengths, which solid.loft does not take yet"],
  check: (p) => {
    if ((p.feature === undefined) === (p.sections === undefined)) return badParams(ID, "/feature", "either a loft (`feature`) or `sections`", p.feature);
    if (p.between !== undefined && !(p.between >= 0 && p.between <= 16)) return badParams(ID, "/between", "0 to 16", p.between);
    if (p.sections) { const bad = loftParamsError("solid.loft", { sections: p.sections }); if (bad) return badParams(ID, bad[0], bad[1], bad[2]); }
    const k = p.through?.findIndex((t) => !(t.fraction >= 0 && t.fraction <= 1) || t.section < 0) ?? -1;
    return k < 0 ? null : badParams(ID, `/through/${k}`, "a section from 0 and a fraction from 0 to 1", p.through![k]);
  },
  read: (p, doc) => measured(ID, () => {
    const lofts = doc.folded.steps.filter((s) => s.command === "solid.loft" || s.command === "surface.loft");
    const step = p.feature === undefined ? null : lofts.find((s) => s.stepId === p.feature) ?? lofts.find((s) => s.params["name"] === p.feature);
    if (step === undefined) return fail(badParams(ID, "/feature", `the step id of a loft, or its body's name${lofts.length ? ` (the design has ${lofts.map((s) => s.stepId).join(", ")})` : " (the design has none)"}`, p.feature));
    const params = step ? step.params : { sections: p.sections }, command = (step?.command ?? "solid.loft") as "solid.loft" | "surface.loft", given = loftSections(params) ?? [];
    for (const [k, s] of given.entries()) {
      const sketch = doc.state.sketches.get(s.sketch);
      if (!sketch?.finished) return fail(badParams(ID, step ? "/feature" : `/sections/${k}/sketch`, "the step id of a finished sketch", s.sketch));
      if (sketch.component !== doc.state.sketches.get(given[0]!.sketch)!.component) return fail(badParams(ID, `/sections/${k}/sketch`, "a sketch of the component the first section's is in", s.sketch));
    }
    const alone = doc.replayer.loftAlone(doc.state, command, params, step?.decided?.["section_profiles"]), { sections } = alone, last = sections.length - 1;
    const component = doc.state.sketches.get(given[0]!.sketch)!.component, place = component === ROOT_COMPONENT ? IDENTITY_MAT : componentWorld(doc.state.occurrences, component), at = (q: Vec3) => plain(applyPoint(place, q)), dir = (q: Vec3) => plain(applyDir(place, q));
    const centres = sections.map(centreOf), ways = waysOf(sections, centres), nets = doc.replayer.ask({ op: "faceNets", body: alone.body, faces: "all" });
    const walls = alone.topology.faces.flatMap((f, k) => {
      if (f.role === "start" || f.role === "end") return [];
      const wall = Wall.of(nets[k]!, sections);
      return wall ? [{ role: f.role, wall, loop: onOutline(sections[0]!, wall.at(0.5, 0).s)?.loop ?? onOutline(sections[last]!, wall.at(0.5, 1).s)!.loop }] : [];
    });
    const unread = alone.topology.faces.filter((f) => f.role !== "start" && f.role !== "end").length - walls.length;

    const line = (kind: "edge" | "between" | "asked", w: number, u: number) => {
      const { wall } = walls[w]!, points = sections.map((s, k) => wall.passes(u, s, k, sections.length)?.s ?? null);
      if (points.some((x) => x === null)) return null;
      const on = points as Vec3[], from = wall.at(u, 0), to = wall.at(u, 1), lean = (x: typeof from, k: number) => { const l = leaning(x.along, x.normal, ways[k]!); return l && { ...l, direction: dir(l.direction) }; };
      return {
        kind,
        wall: w,
        points: on.map((q, k) => { const o = onOutline(sections[k]!, q); return { at: at(q), curve: o?.curve ?? null, fraction: o?.fraction ?? null, corner: o?.corner ?? false }; }),
        turn_deg: on.slice(1).map((q, k) => turnBetween(on[k]!, centres[k]!, ways[k]!, q, centres[k + 1]!, ways[k + 1]!)),
        leaves: lean(from, 0),
        arrives: lean(to, last),
      };
    };
    type Line = NonNullable<ReturnType<typeof line>>;
    const lines: Line[] = [], between = p.between ?? 1, notes: string[] = [];
    let cut = 0;
    const put = (x: Line | null) => {
      if (!x) return void unpaired++;
      // An edge is an edge of both its walls.
      if (x.kind === "edge" && lines.some((y) => y.kind === "edge" && y.points.every((q, k) => dist3(q.at, x.points[k]!.at) < 1e-6))) return;
      if (lines.length < MAX_LINES) lines.push(x);
      else cut++;
    };
    let unpaired = 0;
    for (const [k, t] of (p.through ?? []).entries()) {
      const s = sections[t.section], piece = s && "frame" in s ? s.loops.flat().find((x) => x.curveId === t.curve) : undefined;
      if (!s || !piece) return fail(badParams(ID, `/through/${k}`, s ? `a curve of that section's outline${"frame" in s ? ` (${s.loops.flat().map((x) => x.curveId).join(", ")})` : ": it is a point"}` : `a section from 0 to ${last}`, t));
      const f = (s as Extract<LoftOutline, { frame: unknown }>).frame, [x, y] = placeOn(piece, t.fraction), target: Vec3 = [0, 1, 2].map((c) => f.origin[c]! + f.xDir[c]! * x + f.yDir[c]! * y) as unknown as Vec3;
      const best = walls.map(({ wall }, w) => ({ w, ...wall.through(target, s, t.section, sections.length) })).reduce((a, b) => (b.off < a.off ? b : a));
      if (best.off > NEAR) notes.push(`no line of the loft passes the place asked for in section ${t.section} (${t.curve} at ${t.fraction}): the nearest passes ${best.off.toFixed(4)} mm from it`);
      put(line("asked", best.w, best.u));
    }
    walls.forEach((_, w) => { put(line("edge", w, 0)); put(line("edge", w, 1)); for (let k = 1; k <= between; k++) put(line("between", w, k / (between + 1))); });
    const outer = lines.filter((l) => walls[l.wall]!.loop === 0);
    const range = (xs: readonly (number | null | undefined)[]) => { const v = xs.filter((x): x is number => typeof x === "number"); return v.length ? { least_deg: Math.min(...v), most_deg: Math.max(...v), mean_deg: v.reduce((a, b) => a + b, 0) / v.length } : null; };
    const ends = (key: "leaves" | "arrives") => { const r = range(outer.map((l) => l[key]?.outward_deg)); return r && { least_deg: r.least_deg, most_deg: r.most_deg }; };
    if (unread) notes.push(`${unread} walls have no exact form to read the lines from`);
    if (unpaired) notes.push(`${unpaired} lines are left out: they pass no place in the plane of a section between`);
    if (cut) notes.push(`${cut} lines are left out: one call gives ${MAX_LINES}`);
    const counts = sections.flatMap((s) => ("frame" in s ? [s.loops[0]!.length] : []));
    if (new Set(counts).size > 1) notes.push(`the sections have different numbers of curves (${counts.join(", ")}): the kernel splits the ones with fewer, and a line whose point is no corner on one section is where it did. Give the sections as many curves as each other, corner by corner, to decide the pairing`);
    notes.push("the pairing follows from where each section's outline starts and its curves' order and lengths; a section's sketch turned or redrawn changes it, and a section between two bends the walls' way");
    return ok({
      feature: step?.stepId ?? null,
      ruled: sections.length === 2,
      sections: sections.map((s, k) => ({
        sketch: s.sketch,
        closes_at_a_point: !("frame" in s),
        center: at(centres[k]!),
        normal: ways[k] ? dir(ways[k]!) : null,
        curves: "frame" in s ? s.loops.flatMap((l, loop) => l.map((x) => { const on = (t: number) => { const [u, v] = placeOn(x, t); return at([0, 1, 2].map((c) => s.frame.origin[c]! + s.frame.xDir[c]! * u + s.frame.yDir[c]! * v) as unknown as Vec3); }; return { curve: x.curveId, loop, from: on(0), to: on(1) }; })) : [],
      })),
      walls: walls.map(({ role, loop }) => ({ role, loop })),
      lines,
      twist: sections.slice(1).map((_, k) => range(outer.map((l) => l.turn_deg[k]))),
      ends: { condition: "free" as const, first: ends("leaves"), last: ends("arrives") },
      walls_cross: alone.crosses,
      notes,
    });
  }),
});
