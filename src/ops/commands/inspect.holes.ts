// inspect.holes and inspect.hole_stacks (upstream crates/engine/src/cmd/holes.rs and hole_stacks.rs with their schemas at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the round
// holes of the finished bodies with everything a hole table says of them, and the holes that line up through bodies that
// touch. src/ops/holes.ts reads them from the exact faces, so it does not matter what made them.
//
// Where NuoCAD differs: a hole's `allowance` (upstream's print allowance) is never given, as NuoCAD's holes have none; a
// through hole that no counterbore or countersink tells the ends of starts where solid.hole drilled it from, and one that was
// only cut at the end `canonical` picks.

import { applyDir, applyPoint } from "../../geom/placement.js";
import type { Vec3 } from "../../kernel/types.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { exactBody, featureOfStep, makerOfRole, measured, unknownBody, worldOf, type World } from "../entities.js";
import { badParams, fail, ok } from "../errors.js";
import type { ThreadInfo } from "../hole.js";
import { boresOf, holesOf, roundFaces, stacksOf, tidy, tidy3, type Bore, type HoleFound, type Slot } from "../holes.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, flag, integer, number, object, oneOf, optional, point3, string, text, tuple, type Infer } from "../schema.js";
import type { WorldBody } from "../worldBodies.js";
import { between } from "./inspect.clearance.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";

const MESH = "mesh body: not checked";
const OPEN = "surface body: it has no inside for a hole to run through, so it is not checked";
const DEFAULT_LEAN = 0.001;
const LEAN_ROUNDING = 1e-9;

/** The threads (or the marks of the plain holes) of a world body, where it stands. */
function threadsOn(marks: readonly ThreadInfo[], b: WorldBody): ThreadInfo[] {
  return marks.filter((t) => t.maker === b.maker).map((t) => ({ ...t, axis_point: applyPoint(b.world, t.axis_point), axis: applyDir(b.world, t.axis) }));
}

const roundOn = (doc: ReadContext, b: WorldBody) => roundFaces(doc.replayer.ask({ op: "faceForms", body: b.body }), doc.replayer.ask({ op: "edgeShapes", body: b.body }));

/* ------------------------------------------------------ inspect.holes ------------------------------------------------------ */

const thread = object({ designation: string("its size, \"M6\""), hand: oneOf(["right", "left"], "which way it winds"), class: optional(string("its tolerance class")), modeled: flag("its groove is cut into the body; false: cosmetic") }, "from a tapped hole or a thread put on it");
const counterbore = object({ diameter: number("mm"), depth: number("from where the hole starts, mm") });
const countersink = object({ diameter: number("where it is widest, mm"), angle_deg: number("its whole opening angle") });
const stage = object({
  kind: oneOf(["cylinder", "cone"], "what the wall is there"),
  from: number("from where the hole starts, mm"),
  to: number("mm"),
  diameter: number("at `from`, mm"),
  end_diameter: optional(number("a cone's, at `to`")),
  angle_deg: optional(number("a cone's whole opening angle")),
});
const specification = {
  diameter: number("of its narrowest wall, mm"),
  depth: number("from where it starts, a counterbore and a countersink included, a drill's point not, mm"),
  through: flag("open at both ends"),
  thread: optional(thread),
  thread_depth: optional(number("how much of the hole the thread covers, mm")),
  counterbore: optional(counterbore),
  countersink: optional(countersink),
  stages: optional(array(stage, {}, "the whole profile, only where the other fields do not say all of it")),
};
const holesParams = object({
  body: optional(text(MAX_WORLD_NAME, "one body, by name (a further place of a component's body by its world name); default every solid body")),
  within: optional(object({ min: point3("its lowest corner, mm"), max: point3("its highest corner, mm") }, "only the holes that start in this box, its border included")),
  angle_tolerance_deg: optional(number(`a hole that leans further than this from its flat face's normal is off_normal; default ${DEFAULT_LEAN}`)),
});
const holesResult = object({
  holes: array(
    object({
      body: string("the body it is in"),
      center: point3("where it starts, on its axis"),
      axis: point3("into the material, unit long"),
      ...specification,
      clearance: optional(object({ size: string("the bolt's size, \"M5\""), fit: string("close, normal or loose") }, "the bolt a clearance hole was made for")),
      source_feature: optional(object({ id: string("its step id"), name: string("its name in the timeline") }, "the feature that made its wall")),
      normal_deviation_deg: optional(number("between its axis and the normal of the flat face it starts on; absent where that face is curved")),
      off_normal: flag("it leans more than the tolerance"),
    }),
    {},
    "the holes, body by body, by where they start",
  ),
  groups: array(object({ ...specification, quantity: integer("how many"), holes: array(integer(), {}, "which, as indices into `holes`") }), {}, "the holes of one specification and profile together, the rows of a hole table"),
  angle_tolerance_deg: number("the tolerance used"),
  outside_within: optional(integer("with `within`: the holes left out")),
  unchecked: array(object({ body: string(), reason: string() }), {}, "bodies that could not be read"),
});

function holesRead(p: Infer<typeof holesParams>, doc: ReadContext) {
  const ID = "inspect.holes", lean = p.angle_tolerance_deg ?? DEFAULT_LEAN, world = worldOf(doc);
  if (p.body !== undefined) {
    const b = exactBody(ID, world, p.body);
    if ("error" in b) return fail(b.error);
  }
  const place = new Map(doc.folded.steps.map((s, k) => [s.stepId, k])), feature = featureOfStep(doc);
  const unchecked: { body: string; reason: string }[] = [], found: { body: string; hole: HoleFound; madeBy: string | null }[] = [];
  for (const b of p.body === undefined ? world.bodies.values() : [world.bodies.get(p.body)!]) {
    if (isMeshBody(b.body)) { unchecked.push({ body: b.name, reason: MESH }); continue; }
    if (!doc.replayer.measure(b.body).closed) { unchecked.push({ body: b.name, reason: OPEN }); continue; }
    // A copied body's hole is its hole command's, not the copy's.
    const maker = (face: number) => { const [name] = doc.replayer.facesNamed(world.state, b.name, [face]); return name ? makerOfRole(name.role, b.maker, { copied: new Map() }, place) : null; };
    const inside = (points: readonly Vec3[]) => doc.replayer.ask({ op: "where", body: b.body, points: [...points] }).map((x) => x === "in");
    for (const hole of holesOf(roundOn(doc, b), threadsOn(doc.state.threads, b), threadsOn(doc.state.drilled, b), inside)) found.push({ body: b.name, hole, madeBy: maker(hole.wall) });
  }
  const within = ({ hole: { center } }: (typeof found)[number]) => !p.within || center.every((x, k) => x >= p.within!.min[k]! && x <= p.within!.max[k]!);
  const kept = found.filter(within), groups = new Map<string, number[]>();
  kept.forEach((f, k) => void (groups.get(f.hole.key) ?? groups.set(f.hole.key, []).get(f.hole.key)!).push(k));
  const spec = (h: HoleFound) => ({ diameter: h.diameter, depth: h.depth, through: h.through, ...(h.thread ? { thread: h.thread } : {}), ...(h.threadDepth === undefined ? {} : { thread_depth: h.threadDepth }), ...(h.counterbore ? { counterbore: h.counterbore } : {}), ...(h.countersink ? { countersink: h.countersink } : {}), ...(h.stages.length ? { stages: h.stages } : {}) });
  return ok({
    holes: kept.map(({ body, hole: h, madeBy }) => {
      const bolt = h.drilled?.plain?.clearance;
      return { body, center: h.center as Vec3, axis: h.axis as Vec3, ...spec(h), ...(bolt ? { clearance: { size: bolt.size, fit: bolt.fit } } : {}), ...(madeBy === null ? {} : { source_feature: feature(madeBy) }), ...(h.deviation === null ? {} : { normal_deviation_deg: h.deviation }), off_normal: h.deviation !== null && h.deviation > lean + LEAN_ROUNDING };
    }),
    groups: [...groups.values()].map((ks) => ({ ...spec(kept[ks[0]!]!.hole), quantity: ks.length, holes: ks })),
    angle_tolerance_deg: lean,
    ...(p.within ? { outside_within: found.length - kept.length } : {}),
    unchecked,
  });
}

export const inspectHoles = defineCommand({
  id: "inspect.holes",
  effects: "read-only",
  summary: "Every round hole of the finished bodies, whatever made it: where it starts and which way it runs, diameter, depth, through or blind, thread, counterbore, countersink, and whether it is square to its face; grouped for a hole table.",
  params: holesParams,
  result: holesResult,
  supported: ["read from the exact faces after mirrors, patterns and moves", "stages: a stepped hole's whole profile", "a hole broken into by a keyway or an edge, as long as it keeps more than half of its round"],
  rejected: ["slots (inspect.hole_stacks lists them)", "mesh bodies: listed in `unchecked`", "`allowance`: NuoCAD's holes have no print allowance"],
  check: (p) => {
    if (p.angle_tolerance_deg !== undefined && !(p.angle_tolerance_deg >= 0 && p.angle_tolerance_deg <= 180)) return badParams("inspect.holes", "/angle_tolerance_deg", "degrees from 0 to 180", p.angle_tolerance_deg);
    return p.within && p.within.min.some((x, k) => x > p.within!.max[k]!) ? badParams("inspect.holes", "/within", "`min` not above `max` on any axis", p.within) : null;
  },
  read: (p, doc) => measured("inspect.holes", () => holesRead(p, doc)),
});

/* --------------------------------------------------- inspect.hole_stacks --------------------------------------------------- */

const slotShape = optional(object({ length_mm: number("from end to end, its round ends included"), along: point3("the way it is long, unit long") }, "an obround slot, whose width d_mm is; absent: a round hole"));
const stacksParams = object({
  bodies: optional(array(text(MAX_WORLD_NAME), { min: 1, max: 20_000 }, "only these bodies, by name; default every solid body")),
  diameters: optional(array(tuple([number(), number()]), { min: 1, max: 64 }, "only holes (and slots as wide) in one of these ranges [min, max], mm")),
  slots: optional(flag("slots with round ends count too; default true")),
  touching: optional(between(0, 10, "the largest gap between two layers of one stack, mm; default 0.05")),
  axis_tolerance: optional(between(0, 10, "how far two holes' axes may be apart to line up, mm; default 0.1")),
});
const stacksResult = object({
  stacks: array(
    object({
      axis: point3("from the start into the stack, unit long"),
      start: point3("on the axis, where the first layer starts"),
      end: point3("on the axis, where the last one ends"),
      grip_mm: number("the thickness a bolt clamps: from start to end"),
      layers: array(object({ body: string(), d_mm: number("its hole's narrowest diameter there, or its slot's width"), t: tuple([number(), number()], "where its hole runs, from start, mm"), slot: slotShape }), { min: 2 }, "in order from the start"),
    }),
    {},
    "holes that line up through two bodies or more which touch there",
  ),
  lone: array(object({ body: string(), d_mm: number("mm"), at: point3("where it starts, on its axis"), axis: point3("unit long"), depth_mm: number("how far its wall runs"), slot: slotShape }), {}, "holes in no stack"),
  unchecked: array(object({ body: string(), reason: string() }), {}, "bodies that could not be read"),
});

const slotRow = (s: Slot | null) => (s ? { slot: { length_mm: tidy(s.length), along: tidy3(s.along) as Vec3 } } : {});

/** The bodies a call looks at: the named ones, each once, or every one. */
function chosen(world: World, names: readonly string[] | undefined): WorldBody[] | { readonly error: ReturnType<typeof unknownBody> } {
  if (!names) return [...world.bodies.values()];
  const out = new Map<string, WorldBody>();
  for (const [k, n] of names.entries()) {
    const b = world.bodies.get(n);
    if (!b) return { error: unknownBody(world, n, `/bodies/${k}`) };
    out.set(n, b);
  }
  return [...out.values()];
}

export const inspectHoleStacks = defineCommand({
  id: "inspect.hole_stacks",
  effects: "read-only",
  summary: "Holes and slots that line up through two or more touching bodies, each with its layers and the thickness a bolt there would clamp, and the holes that line up with none.",
  params: stacksParams,
  result: stacksResult,
  supported: ["round holes and slots with round ends, placed components where the world shows them", "touching and axis_tolerance up to 10 mm"],
  rejected: ["mesh bodies: listed in `unchecked`"],
  check: (p) => {
    const k = p.diameters?.findIndex(([lo, hi]) => !(lo >= 0 && lo <= hi)) ?? -1;
    return k < 0 ? null : badParams("inspect.hole_stacks", `/diameters/${k}`, "[min, max] in mm, not negative and min not above max", p.diameters![k]);
  },
  read: (p, doc) => measured("inspect.hole_stacks", () => {
    const world = worldOf(doc), bodies = chosen(world, p.bodies);
    if ("error" in bodies) return fail(bodies.error);
    const unchecked: { body: string; reason: string }[] = [], names: string[] = [], bores: Bore[][] = [];
    for (const b of bodies) {
      if (isMeshBody(b.body)) { unchecked.push({ body: b.name, reason: MESH }); continue; }
      if (!doc.replayer.measure(b.body).closed) { unchecked.push({ body: b.name, reason: OPEN }); continue; }
      names.push(b.name);
      bores.push(boresOf(roundOn(doc, b), threadsOn(doc.state.threads, b)));
    }
    const all = stacksOf(bores, { touching: p.touching ?? 0.05, axisTolerance: p.axis_tolerance ?? 0.1, slots: p.slots ?? true, diameters: p.diameters ?? [] });
    if (!all) return fail(badParams("inspect.hole_stacks", "", "fewer holes that nearly line up: name some bodies, a range of diameters, or a smaller axis_tolerance", names.length));
    return ok({
      stacks: all.stacks.map((s) => ({ axis: tidy3(s.axis) as Vec3, start: tidy3(s.start) as Vec3, end: tidy3(s.end) as Vec3, grip_mm: tidy(s.grip), layers: s.layers.map((l) => ({ body: names[l.body]!, d_mm: tidy(l.d), t: [tidy(l.t[0]), tidy(l.t[1])] as [number, number], ...slotRow(l.slot) })) })),
      lone: all.lone.map((l) => ({ body: names[l.body]!, d_mm: tidy(l.d), at: tidy3(l.at) as Vec3, axis: tidy3(l.axis) as Vec3, depth_mm: tidy(l.depth), ...slotRow(l.slot) })),
      unchecked,
    });
  }),
});
