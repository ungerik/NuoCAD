// inspect.compare (upstream crates/engine/src/cmd/compare.rs and crates/engine/src/schema/compare.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e; behaviour re-implemented from reading, see ATTRIBUTION.md): two bodies
// compared where they stand. Both measured, how far each surface strays from the other, and each place where only one of
// them has material, with its volume. Its parameters, refusals and result fields are upstream's; the work is in
// ../compareBodies.ts, whose header says where the measuring differs.
//
// Where NuoCAD differs:
// - `max_points` is 400,000 unless given and at most 2 million (upstream: 8 and 50 million, on many threads).
// - `color` is refused by name: a read changes nothing in the design (TODOS.md).
// - With neither `a` nor `b` the design's only two bodies are compared. The selection is the app's, not the design's: the
//   Compare Bodies dialog names the bodies it compares.
// - A body that names none is UnresolvedReference listing the bodies (upstream: "no body `n`"). A further place of a
//   component's body is named as the world shows it, "Block (Bracket:2)".
// - `faces_a_named` and `faces_b_named` name a region's faces by step and role, as every NuoCAD command takes them, and
//   `evidence` brings a region's own triangles for a view to draw.
// - `only_in_a` and `only_in_b` count every region of their side, and have a volume only when each of them is listed and
//   measured (upstream adds up the listed ones: 0 mm³ for a side whose regions were all left out).
// - `a` and `b` are what NuoCAD's inspect.measure gives: without upstream's `vertices`, `face_types`, `kernel`,
//   `measured_by` and `notes`. There is no `colored_faces` (it goes with `color`) and no `param_warnings` (a mode of
//   upstream's commands that is not ported).

import { KernelFailure, type Measures, type Vec3 } from "../../kernel/types.js";
import type { Box, MeshDeviation, Side } from "../../mesh/compare.js";
import type { ComparedRegion } from "../compareBodies.js";
import { MAX_COMPONENT_DEPTH, MAX_COMPONENT_NAME } from "../components.js";
import { badParams, fail, kernelFailed, ok, unresolvedReference } from "../errors.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, string, text, tuple, type Infer, type Schema } from "../schema.js";
import { worldBodies, worldState } from "../worldBodies.js";

const ID = "inspect.compare";
export const DEFAULT_TOLERANCE = 0.01;
const DEFAULT_SPACING = 0.5;
const DEFAULT_POINTS = 400_000;
const DEFAULT_REGIONS = 50;
/** Faces named for a region, of each body: those with the most of its surface. `faces_a` and `faces_b` list them all. */
const NAMED_FACES = 8;
/** A world name's length at most: a further place's has the names of the occurrences it stands in after the body's own,
 *  each of them its component's name, whose characters can take two places each, and a number. */
export const MAX_WORLD_NAME = 1_000 + MAX_COMPONENT_DEPTH * (2 * MAX_COMPONENT_NAME + 20);

/** A number from `min` to `max`. */
function between(min: number, max: number, description: string): Schema<number> {
  const base = number(description);
  const expected = `a number from ${min} to ${max}`;
  return { ...base, check: (v, at) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? null : { pointer: at, expected, got: v }), json: () => ({ ...base.json(), minimum: min, maximum: max }) };
}

/** Upstream's `color`: taken when it asks for nothing, refused with the reason when it asks for colours. */
const noColor: Schema<false> = {
  kind: "flag",
  optional: false,
  description: "not ported: only false is taken",
  check: (v, at) => (v === false ? null : { pointer: at, expected: "absent or false: colouring the faces that differ is not ported yet (this command changes nothing in the design); give the faces in `faces_a_named` and `faces_b_named` a colour with appearance.assign", got: v }),
  json: () => ({ type: "boolean", enum: [false], "x-kind": "flag", description: "not ported: only false is taken" }),
};

const params = object({
  a: optional(nullable(text(MAX_WORLD_NAME, "the first body, by name (the original); give both `a` and `b`, or neither for the design's only two bodies"))),
  b: optional(nullable(text(MAX_WORLD_NAME, "the second body, by name (the changed one): `difference` is b less a"))),
  tolerance: optional(nullable(between(0.001, 10, `mm (default ${DEFAULT_TOLERANCE}): surfaces closer than this agree`))),
  spacing: optional(nullable(between(0.01, 1000, `mm (default ${DEFAULT_SPACING}): the largest piece of a face sampled as one point; a narrower difference can go unseen, so give less to look closer; coarser for a body that would need more than \`max_points\``))),
  max_points: optional(nullable(between(1e4, 2e6, `samples per body, about (default ${DEFAULT_POINTS})`))),
  max_regions: optional(nullable(between(1, 1000, `regions listed and measured, largest first (default ${DEFAULT_REGIONS}); more are counted in \`unlisted_regions\``))),
  color: optional(nullable(noColor)),
  measure_regions: optional(nullable(flag("false: the regions and deviations without the regions' volumes, faster (default true)"))),
  evidence: optional(nullable(flag("NuoCAD's: each region measured on the cut carries `evidence_mesh`, its material's triangles, for a view to draw"))),
});

/** A point of the result, or how far one is from another: worked out from the bodies, so it may lie past the range of a
 *  point that is given (point3). */
const place = (description?: string) => tuple([number(), number(), number()], description) as Schema<Vec3>;
const box = object({ min: place(), max: place() });
const measured = (which: string) =>
  object({ name: string(), closed: flag(), volume_mm3: nullable(number()), area_mm2: number(), center_of_mass: nullable(place()), bbox: box, faces: integer(), edges: integer() }, `${which}'s measures, as inspect.measure gives them`);
const deviation = (description: string) =>
  object({ max_mm: number(), mean_mm: number(), at: place("where the largest is"), area_beyond_mm2: number("the surface further away than the tolerance"), area_mm2: number("the surface sampled"), points: integer("samples") }, description);
const named = (of: string) => array(object({ step: string(), role: string() }), {}, `up to ${NAMED_FACES} of ${of}'s faces here by {step, role}, the one with the most of the region first; a face whose name would lead to another one is left out`);
const region = object({
  index: integer("from 1, largest first"),
  side: oneOf(["only_in_a", "only_in_b"]),
  material_of: string("the body that has the material"),
  volume_mm3: nullable(number("null when it is not measured")),
  measured_by: oneOf(["boolean", "sampled", "not measured"], "boolean: exact, on the cut of the two bodies; sampled: approximate, from their meshes, usually within 1 %"),
  not_measured: nullable(string("why there is no volume")),
  area_mm2: number("its surface on both bodies"),
  area_a_mm2: number(),
  area_b_mm2: number(),
  max_deviation_mm: number("how far apart the surfaces are here, at most: within the tolerance where one body is hollow just under the other's surface"),
  at: place("where that is"),
  center: nullable(place("its centre of volume")),
  bbox: box,
  faces_a: array(integer(), {}, "the faces of a it lies on, by index in the body's face order"),
  faces_b: array(integer(), {}, "the faces of b it lies on"),
  faces_a_named: named("a"),
  faces_b_named: named("b"),
  resolution: object({ along: oneOf(["X", "Y", "Z"]), line_spacing_mm: tuple([number(), number()]), lines: integer("0 when no volume was sampled"), skipped_lines: integer("lines left out: they crossed a gap in a surface") }, "the lines the sampled volume was taken along"),
  evidence_mesh: optional(object({ positions: array(number(), {}, "xyz per vertex, mm"), indices: array(integer(), {}, "three vertex indices per triangle") }, "with `evidence`, on a region measured on the cut")),
});
const sideTotal = (which: string) => object({ regions: integer("how many, the unlisted ones included"), volume_mm3: nullable(number("null when one of them is not listed or not measured")) }, `the regions with material only in ${which}, together`);

const result = object({
  a: measured("a"),
  b: measured("b"),
  difference: object(
    {
      volume_mm3: nullable(number()),
      volume_percent: nullable(number("of a's volume")),
      area_mm2: number(),
      center_of_mass: nullable(place()),
      center_of_mass_distance_mm: nullable(number()),
      bbox_min: place(),
      bbox_max: place(),
    },
    "b less a; null where a body encloses no volume",
  ),
  tolerance_mm: number("the tolerance used: larger than asked for when the bodies are too large or detailed for it, which `warnings` then says"),
  deviation: object({ a_to_b: deviation("from a's surface to b's"), b_to_a: deviation("from b's surface to a's"), max_mm: number("the larger of the two") }, "how far each surface is from the other"),
  identical: flag("no sampled place differs by more than the tolerance, and both bodies enclose a volume or neither does; a difference narrower than `sampling.spacing_mm` can go unseen where nothing near it shows that it is there"),
  verdict: string("the comparison in a sentence"),
  regions: array(region, {}, "the places where only one body has material, largest first; places of one side whose boxes overlap are one region"),
  only_in_a: sideTotal("a"),
  only_in_b: sideTotal("b"),
  unlisted_regions: integer("regions beyond `max_regions`, not measured"),
  warnings: array(string(), {}, "what makes the comparison less certain: a volume that is sampled and why, a tolerance raised, surfaces too near the tolerance to tell, an open body"),
  sampling: object({ spacing_mm: number("the sample spacing used"), chord_mm: number("about how closely the meshes follow the surfaces"), triangles_a: integer(), triangles_b: integer() }),
});

export type CompareParams = Infer<typeof params>;
export type CompareResult = Infer<typeof result>;

const less = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];

/** b less a. */
function difference(a: Measures, b: Measures): CompareResult["difference"] {
  const volume = a.volume_mm3 === null || b.volume_mm3 === null ? null : b.volume_mm3 - a.volume_mm3;
  const center = a.center_of_mass && b.center_of_mass ? less(b.center_of_mass, a.center_of_mass) : null;
  return {
    volume_mm3: volume,
    volume_percent: volume === null || !a.volume_mm3 ? null : (100 * volume) / a.volume_mm3,
    area_mm2: b.area_mm2 - a.area_mm2,
    center_of_mass: center,
    center_of_mass_distance_mm: center && Math.hypot(...center),
    bbox_min: less(b.bbox.min, a.bbox.min),
    bbox_max: less(b.bbox.max, a.bbox.max),
  };
}

/** The two bodies' world names, or the refusal. */
function pair(p: CompareParams, all: readonly string[]) {
  const [a, b] = [p.a ?? null, p.b ?? null];
  if (a === null && b === null) {
    if (all.length === 2) return ok([all[0]!, all[1]!] as const);
    return fail(badParams(ID, "/a", `two bodies, \`a\` and \`b\`, by name: only a design of two bodies may leave them out, and this one has ${all.length} (${all.join(", ") || "none"})`, null));
  }
  for (const [k, v] of [["a", a], ["b", b]] as const) if (v === null) return fail(badParams(ID, `/${k}`, "a body's name: give both `a` and `b`, or neither", null));
  for (const [k, v] of [["a", a!], ["b", b!]] as const) if (!all.includes(v)) return fail({ ...unresolvedReference(v, v, all, "bodies"), context: { pointer: `/${k}`, ref: v, candidates: all } });
  if (a === b) return fail(badParams(ID, "/b", "another body than `a`", b));
  return ok([a!, b!] as const);
}

/** inspect.compare over a document. */
export function compare(p: CompareParams, doc: ReadContext) {
  // The kernel is asked to place, measure, mesh and cut the bodies, and to name their faces.
  let bodies = "the bodies";
  try {
    // Every body where the world shows it: a component placed twice brings its bodies twice.
    const world = worldBodies(doc.state, doc.replayer);
    const names = pair(p, [...world.keys()]);
    if (!names.ok) return names;
    const [na, nb] = names.value;
    bodies = `\`${na}\` and \`${nb}\``;
    return ok(compared(p, doc, world, na, nb));
  } catch (e) {
    if (!(e instanceof KernelFailure)) throw e;
    return fail(kernelFailed(ID, `${bodies} could not be compared: ${e.detail}`, "compare other bodies, or change the one the kernel cannot measure or mesh", e.message));
  }
}

/** A distance that is within `most`, to four decimals, or to as many as it takes not to read as more than that. */
function within4(x: number, most: number): string {
  for (let digits = 4; digits < 12; digits++) if (Number(x.toFixed(digits)) <= most) return x.toFixed(digits);
  return String(most);
}

/** A volume to three decimals, or three digits when it is small; `least`: rounded down, for one that others add to. */
function mm3(x: number, least: boolean): string {
  const digits = x > 0 && x < 0.01 ? Math.min(20, 2 - Math.floor(Math.log10(x))) : 3, unit = 10 ** digits;
  // What rounding took from a round number is given back.
  return (least ? Math.floor(x * unit + Math.min(1e-3, x * unit * 1e-9)) / unit : x).toFixed(digits);
}

/** The result for the bodies `na` and `nb` of `world`. */
function compared(p: CompareParams, doc: ReadContext, world: ReturnType<typeof worldBodies>, na: string, nb: string): CompareResult {
  const [a, b] = [world.get(na)!.body, world.get(nb)!.body];
  const [ma, mb] = [doc.replayer.measure(a), doc.replayer.measure(b)];
  const c = doc.replayer.compareBodies(a, b, {
    tolerance: p.tolerance ?? DEFAULT_TOLERANCE,
    spacing: p.spacing ?? DEFAULT_SPACING,
    maxPoints: Math.floor(p.max_points ?? DEFAULT_POINTS),
    maxRegions: Math.floor(p.max_regions ?? DEFAULT_REGIONS),
    measure: p.measure_regions ?? true,
    evidence: p.evidence ?? false,
  });
  const ws = worldState(doc.state, doc.replayer, world);
  const facesNamed = (name: string, faces: readonly number[]) => doc.replayer.facesNamed(ws, name, faces.slice(0, NAMED_FACES));
  const regions = c.regions.map((r: ComparedRegion, k): CompareResult["regions"][number] => ({
    index: k + 1,
    side: r.side,
    material_of: r.side === "only_in_a" ? na : nb,
    volume_mm3: r.volume,
    measured_by: r.measuredBy,
    not_measured: r.notMeasured,
    area_mm2: r.areaA + r.areaB,
    area_a_mm2: r.areaA,
    area_b_mm2: r.areaB,
    max_deviation_mm: r.maxDeviation,
    at: r.at,
    center: r.center,
    bbox: r.bbox as Box,
    faces_a: [...r.facesA],
    faces_b: [...r.facesB],
    faces_a_named: facesNamed(na, r.facesA),
    faces_b_named: facesNamed(nb, r.facesB),
    resolution: { along: (["X", "Y", "Z"] as const)[r.lines.axis]!, line_spacing_mm: [r.lines.spacing, r.lines.spacing], lines: r.lines.count, skipped_lines: r.lines.skipped },
    ...(r.evidence ? { evidence_mesh: r.evidence } : {}),
  }));
  const total = (side: Side) => {
    const own = regions.filter((r) => r.side === side);
    const listed = own.some((r) => r.volume_mm3 === null) ? null : own.reduce((v, r) => v + r.volume_mm3!, 0);
    const sampled = own.some((r) => r.measured_by === "sampled"), left = c.unlisted[side];
    const said = listed === null || (left && !own.length) ? "volume not measured" : `${left ? "over " : ""}${mm3(listed, left > 0)} mm³${sampled ? " (sampled)" : ""}`;
    return { regions: own.length + left, volume_mm3: left ? null : listed, said };
  };
  const [onlyA, onlyB] = [total("only_in_a"), total("only_in_b")];
  const warnings = c.warnings.map((w) => w.replace(/\{([ab])\}/g, (_, k: string) => `\`${k === "a" ? na : nb}\``));
  const worst = Math.max(c.aToB.max, c.bToA.max);
  const count = onlyA.regions + onlyB.regions, unlisted = count - regions.length;
  const identical = count === 0 && ma.closed === mb.closed;
  // As it was asked for; one that was raised is rounded up where the bodies agree within it, and down where they differ by
  // more, so that both stay true.
  const digit = 10 ** (Math.ceil(Math.log10(c.tolerance)) - 3), round = count === 0 ? Math.ceil : Math.floor;
  const within = c.tolerance === (p.tolerance ?? DEFAULT_TOLERANCE) ? c.tolerance : Number((round(c.tolerance / digit) * digit).toPrecision(3));
  const verdict = identical
    ? `identical within ${within} mm (largest deviation ${within4(worst, within)} mm)`
    : count === 0
    ? `not identical: the surfaces agree within ${within} mm, but \`${ma.closed ? nb : na}\` encloses no volume`
    : `${count} ${count === 1 ? "region differs" : "regions differ"} by more than ${within} mm: ${onlyA.regions} with material only in \`${na}\` (${onlyA.said}), ${onlyB.regions} only in \`${nb}\` (${onlyB.said})${unlisted ? `; ${unlisted} of them not listed` : ""}`;
  const said = (d: MeshDeviation) => ({ max_mm: d.max, mean_mm: d.mean, at: d.at, area_beyond_mm2: d.beyondArea, area_mm2: d.area, points: d.points });
  return {
    // Copies: the replayer keeps its measures for the next command that asks.
    a: { name: na, ...structuredClone(ma) },
    b: { name: nb, ...structuredClone(mb) },
    difference: difference(ma, mb),
    tolerance_mm: c.tolerance,
    deviation: { a_to_b: said(c.aToB), b_to_a: said(c.bToA), max_mm: worst },
    identical,
    verdict: warnings.length ? `${verdict} (${warnings.length} warning${warnings.length === 1 ? "" : "s"})` : verdict,
    regions,
    only_in_a: { regions: onlyA.regions, volume_mm3: onlyA.volume_mm3 },
    only_in_b: { regions: onlyB.regions, volume_mm3: onlyB.volume_mm3 },
    unlisted_regions: unlisted,
    warnings,
    sampling: { spacing_mm: c.spacing, chord_mm: c.chord, triangles_a: c.triangles[0], triangles_b: c.triangles[1] },
  };
}

export const inspectCompare = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "Compares two bodies where they stand: the difference in volume, area and centre of mass, how far their surfaces are apart, and each place where only one of them has material; it aligns nothing, so move one onto the other with solid.move first.",
  params,
  result,
  supported: [
    "a, b (bodies by name; a further place of a component's body by its world name, \"Block (Bracket:2)\"; neither: the design's only two)",
    "tolerance, spacing (mm), max_points, max_regions, measure_regions",
    "faces_a_named, faces_b_named on each region (NuoCAD's): its faces by {step, role}",
    "evidence (NuoCAD's): the triangles of each region measured on the cut, for a view to draw",
  ],
  rejected: ["color (colouring the faces that differ; appearance.assign colours them)", "the app's selection when a and b are left out (the Compare Bodies dialog names the bodies)"],
  read: (p, doc) => compare(p, doc),
});
