// inspect.curvature_map, inspect.draft and inspect.accessibility (upstream crates/engine/src/cmd/surface_analysis.rs with
// their schemas at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): how tightly faces bend, how they lean against a mould's pull, and what of them a straight tool gets to.
//
// Upstream colours the faces in its view. Here each is a read that answers in numbers:
// - Every face is named by its reference, and what fails on it is told place by place: how many places, where they lie and the
//   worst of them.
// - A face whose surface the kernel gives exactly is bounded over its whole extent (src/ops/bounds), so "holds" is said of
//   every point of it. Of any other the places looked at are told, and the verdict says that no more is known.

import { add, cross, dot, len3, scale, sub, unit } from "../../geom/vec3.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import type { FaceNet, Vec3 } from "../../kernel/types.js";
import { firstHits, type FirstHit } from "../agent/rays.js";
import { patches, skinsAsked, spanOf, type SkinOf } from "../agent/skin.js";
import { directionOf, type Direction } from "../agent/views.js";
import { TARGET_WORDS, targetSchema } from "../agent/looked.js";
import { range, tightest } from "../bounds/claims.js";
import { jDot, jSquared, vFixed } from "../bounds/interval.js";
import { faceRefsOf, measured, plain, surfaceWord, SURFACE_WORDS, worldOf, type World } from "../entities.js";
import { badParams, fail, ok, unresolvedReference, type ErrorBase } from "../errors.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { array, flag, integer, nullable, number, object, oneOf, optional, point3, string, text, union } from "../schema.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";
import { ref } from "./model.js";

/** The most places one call looks at, over all faces; with a tool, which asks much more of each, fewer. */
const MAX_PLACES = 20_000, MAX_TOOL_PLACES = 3_000;
const DEFAULT_SAMPLES = 10;
/** Boxes of parameters that are bounded, for one face and for one call. */
const FACE_WORK = 20_000, CALL_WORK = 80_000;
/** And a side of a face that nothing is asked of, which is told for its own sake. */
const ASIDE_WORK = 3_000;
/** Regions told of one face, at most. */
const MAX_REGIONS = 16;
const DEG = 180 / Math.PI;

const bodyName = (what: string) => text(MAX_WORLD_NAME, what);
const which = {
  bodies: optional(array(bodyName("a body"), { min: 1, max: 1000 }, "only these bodies, by name; default every exact body of the design")),
  faces: optional(array(union([ref, object({ body: bodyName("the body it is on"), index: integer("its place in the body's order") })], "a reference {step, role} as model.faces gives it, or {body, index}", "a face"), { min: 1, max: 2000 }, "only these faces; with `bodies`, the one body they are on")),
  samples: optional(integer(`how many places across each face, each way, 2 to 64; default ${DEFAULT_SAMPLES}. Fewer are taken where the faces are too many; the answer says how many`)),
};
const direction = (what: string) => union([point3("a vector in the world"), targetSchema], `a vector [x, y, z] or ${TARGET_WORDS}`, what);
const faceHead = { body: string("its body"), index: integer("its place in the body's order of faces"), face: nullable(ref, "its reference; null: no name leads to it alone"), surface: oneOf(SURFACE_WORDS) };
const span = object({ min: point3(), max: point3() }, "the box round its places, mm");
const leftOut = array(object({ body: string(), why: string() }), {}, "bodies that were not looked at, as they have no exact faces");
const VERDICTS = ["holds", "fails", "unproven"] as const;
const verdictWords = "holds: every point of the face is within the limit, by bounds over its whole extent; fails: a place is not, and is told; unproven: no place looked at fails, but nothing is known between them";
const METHODS = ["bounds", "samples"] as const;
const methodWords = "bounds: over the whole extent of the face; samples: at the places only";

function samplesWrong(id: string, samples: number | undefined): ErrorBase | null {
  return samples === undefined || (samples >= 2 && samples <= 64) ? null : badParams(id, "/samples", "2 to 64", samples);
}

interface Sampled { readonly at: Vec3; readonly normal: Vec3; readonly bends: readonly [number, number] }

/** How many places across each face one call can afford. */
const acrossFor = (skins: readonly SkinOf[], asked: number | undefined, most: number): number => Math.max(2, Math.min(asked ?? DEFAULT_SAMPLES, Math.floor(Math.sqrt(most / Math.max(1, skins.reduce((n, s) => n + s.faces.length, 0))))));
const indicesOf = (s: SkinOf) => s.faces.map((f) => f.index);
const sampled = (doc: ReadContext, s: SkinOf, across: number): readonly (readonly Sampled[])[] => doc.replayer.ask({ op: "sampleFaces", body: s.body.body, faces: indicesOf(s), across }) as readonly (readonly Sampled[])[];
const netsOf = (doc: ReadContext, s: SkinOf): readonly FaceNet[] => doc.replayer.ask({ op: "faceNets", body: s.body.body, faces: indicesOf(s) });
const headOf = (s: SkinOf, k: number) => ({ body: s.name, index: s.faces[k]!.index, face: s.faces[k]!.ref, surface: surfaceWord(s.faces[k]!.form.kind) });

/** A way one looks or pulls along; what runs both ways has to be given as a vector. */
function oneWay(doc: ReadContext, world: World, id: string, d: Direction, pointer: string): { readonly way: Vec3 } | { readonly error: ErrorBase } {
  const at = directionOf(doc, world, id, d, pointer);
  if ("error" in at) return at;
  if (at.from && !at.from.sided && at.from.kind !== "axis") return { error: { ...badParams(id, pointer, `a direction with a side to it: ${at.from.label} runs both ways. Give one of the two as a vector`, d), context: { either: [at.way, scale(at.way, -1)] } } };
  return { way: unit(at.way) };
}

const verdictOver = (faces: readonly { readonly verdict: (typeof VERDICTS)[number] }[]) => ({ holds: faces.filter((f) => f.verdict === "holds").length, fails: faces.filter((f) => f.verdict === "fails").length, unproven: faces.filter((f) => f.verdict === "unproven").length });
const total = object({ holds: integer(), fails: integer(), unproven: integer() }, "faces by verdict");
/** True only where every face is known to hold and none was left out. */
const passes = (n: { holds: number; fails: number; unproven: number }, left: number): boolean | null => (n.fails ? false : n.unproven || left || !n.holds ? null : true);
const passWords = "true: every point of every face asked holds, by bounds; false: a place fails; null: not known for all of them";

/* -------------------------------------------------- inspect.curvature_map -------------------------------------------------- */

/** Nearer than this to the radius asked (share of it) is the radius. */
const SAME_RADIUS = 1e-6;
/** How near the two bounds of a radius are brought together (share). */
const RADIUS_SHARE = 0.05;
const FLAT = 1e-9;
const SIDES = ["hollow", "bulging"] as const;
type BendSide = (typeof SIDES)[number];
const bendShape = nullable(object({ radius_mm: number("the tightest radius found, mm"), at: nullable(point3(), "where; null: it is known from the surface's own sizes alone"), no_less_than_mm: nullable(number(), "no point of the face bends with a smaller radius; null: nothing bounds it, it is the tightest place found") }), "null: it does not bend to this side, or no place looked at does (`method` samples)");

export const inspectCurvatureMap = defineCommand({
  id: "inspect.curvature_map",
  effects: "read-only",
  summary: "How tightly faces bend, hollow and bulging apart: the tightest radius of each face with a bound on it and, with a radius wanted, the faces and the regions that bend tighter than that. For finding what a ball cutter, a sheet or an offset can't follow.",
  params: object({
    ...which,
    min_radius: optional(number("the tightest radius that is allowed, mm, above 0; without it only the radii are told")),
    side: optional(oneOf(["any", ...SIDES], "the bends `min_radius` is about, as seen from outside: hollow (an inner fillet, what a cutter must fit into), bulging (an outer one), or any, the default")),
  }),
  result: object({
    samples: integer("places across each face, each way"),
    passes: optional(nullable(flag(), `with min_radius: ${passWords}`)),
    total: optional(total),
    tightest: object({ hollow: nullable(object({ ...faceHead, radius_mm: number(), at: nullable(point3()) })), bulging: nullable(object({ ...faceHead, radius_mm: number(), at: nullable(point3()) })) }, "the tightest radius found over all faces, and on which"),
    faces: array(
      object({
        ...faceHead,
        hollow: bendShape,
        bulging: bendShape,
        method: oneOf(METHODS, methodWords),
        places: integer("places looked at"),
        verdict: optional(oneOf(VERDICTS, `with min_radius. ${verdictWords}`)),
        regions: optional(array(object({ side: oneOf(SIDES), places: integer("places in it that bend too tightly; 0: between the places, found by the bounds"), worst_radius_mm: number(), at: point3("where that is"), span }), {}, `with min_radius: where it bends tighter, the largest first, ${MAX_REGIONS} at most`)),
        regions_cut: optional(integer("regions not told")),
        note: optional(string("what is not known of it")),
      }),
      {},
      "one entry a face, in the bodies' order",
    ),
    left_out: leftOut,
    sampling: string("what the measure can miss"),
  }),
  supported: ["flat, round and spline faces: bounds over the whole face", "other faces (of revolution, offset from a spline): the tightest place the kernel's search finds", "open surface bodies, whose outside is the side their normals look to"],
  rejected: ["a mesh body", "upstream's colours in the view and the range they run over"],
  check: (p) => samplesWrong("inspect.curvature_map", p.samples) ?? (p.min_radius !== undefined && !(p.min_radius > 0 && p.min_radius <= 1e6) ? badParams("inspect.curvature_map", "/min_radius", "mm above 0, at most 1e6", p.min_radius) : p.side !== undefined && p.min_radius === undefined ? badParams("inspect.curvature_map", "/side", "only with min_radius: both sides are told anyway", p.side) : null),
  read: (p, doc) => measured("inspect.curvature_map", () => {
    const asked = skinsAsked(doc, worldOf(doc), "inspect.curvature_map", p);
    if ("error" in asked) return fail(asked.error);
    const across = acrossFor(asked.skins, p.samples, MAX_PLACES), limit = p.min_radius, counted = limit === undefined ? [] : p.side === undefined || p.side === "any" ? SIDES : [p.side];
    let work = CALL_WORK;
    const faces = asked.skins.flatMap((skin) => {
      const places = sampled(doc, skin, across), nets = netsOf(doc, skin);
      return skin.faces.map((row, k) => {
        const all = places[k]!, net = nets[k]!, notes: string[] = [];
        const bend = (s: Sampled, side: BendSide) => (side === "hollow" ? Math.max(...s.bends) : -Math.min(...s.bends));
        const found = (side: BendSide) => all.reduce<{ radius: number; at: Vec3 } | null>((a, s) => { const b = bend(s, side); return b > FLAT && (!a || 1 / b < a.radius) ? { radius: 1 / b, at: s.at } : a; }, null);
        const bounded = Object.fromEntries(SIDES.map((side) => {
          const b = work > 0 ? tightest(net, side, RADIUS_SHARE, Math.min(counted.includes(side) ? FACE_WORK : ASIDE_WORK, work), counted.includes(side) ? limit! * (1 - SAME_RADIUS) : undefined) : null;
          work -= b?.work ?? 0;
          return [side, b && (b.radius === null || b.radius[0] > 0) ? b : null];
        })) as Record<BendSide, ReturnType<typeof tightest>>;
        const by = bounded.hollow && bounded.bulging ? ("bounds" as const) : ("samples" as const);
        const best = Object.fromEntries(SIDES.map((side) => {
          const s = found(side), b = by === "bounds" ? bounded[side] : null;
          if (b && b.radius === null) return [side, null];
          const top = b && Number.isFinite(b.radius![1]) && (!s || b.radius![1] < s.radius) ? { radius: b.radius![1], at: b.at } : s;
          return [side, top && { radius: top.radius, at: top.at as Vec3 | null, floor: b ? Math.min(b.radius![0], top.radius) : null }];
        })) as Record<BendSide, { radius: number; at: Vec3 | null; floor: number | null } | null>;
        if (by === "samples") {
          // The kernel's own search closes in on the tightest place, but does not say to which side it bends: the places round it do.
          const t = doc.replayer.ask({ op: "tightest", body: skin.body.body, faces: [row.index], edges: [] }).faces[0], known = Math.min(...SIDES.map((s) => best[s]?.radius ?? Infinity));
          if (t && t.radius < known * (1 - SAME_RADIUS)) {
            const near = [...all].sort((a, b) => len3(sub(a.at, t.at)) - len3(sub(b.at, t.at))).slice(0, 4), sides = new Set(near.map((s) => (bend(s, "hollow") >= bend(s, "bulging") ? "hollow" : "bulging")));
            if (sides.size === 1) best[[...sides][0] as BendSide] = { radius: t.radius, at: t.at, floor: null };
            else notes.push(`it bends with a radius of ${t.radius.toFixed(4)} mm at ${JSON.stringify(t.at)}, to which side is not known`);
          }
          if (!all.length) notes.push("no place on it could be looked at");
        }
        const regions = counted.flatMap((side) => {
          const bad = all.filter((s) => bend(s, side) > FLAT && 1 / bend(s, side) < limit! * (1 - SAME_RADIUS)), groups = patches(all, bad).map((g) => {
            const worst = g.reduce((a, b) => (bend(b, side) > bend(a, side) ? b : a));
            return { side, places: g.length, worst_radius_mm: 1 / bend(worst, side), at: worst.at, span: spanOf(g) };
          });
          const b = best[side];
          return !groups.length && b?.at && b.radius < limit! * (1 - SAME_RADIUS) ? [{ side, places: 0, worst_radius_mm: b.radius, at: b.at, span: { min: b.at, max: b.at } }] : groups;
        }).sort((a, b) => b.places - a.places);
        const sure = by === "bounds" && counted.every((side) => best[side] === null || best[side]!.floor! >= limit! * (1 - SAME_RADIUS));
        const tooTight = regions.length > 0 || counted.some((side) => best[side] !== null && best[side]!.radius < limit! * (1 - SAME_RADIUS)), unclear = notes.length > 0;
        const shown = (side: BendSide) => best[side] && { radius_mm: best[side]!.radius, at: best[side]!.at && plain(best[side]!.at!), no_less_than_mm: best[side]!.floor };
        return {
          ...headOf(skin, k),
          hollow: shown("hollow"),
          bulging: shown("bulging"),
          method: by,
          places: all.length,
          ...(limit === undefined ? {} : { verdict: tooTight ? ("fails" as const) : sure && !unclear ? ("holds" as const) : ("unproven" as const), regions: regions.slice(0, MAX_REGIONS), ...(regions.length > MAX_REGIONS ? { regions_cut: regions.length - MAX_REGIONS } : {}) }),
          ...(notes.length ? { note: notes.join("; ") } : {}),
        };
      });
    });
    const least = (side: BendSide) => {
      const f = faces.reduce<(typeof faces)[number] | null>((a, b) => (b[side] && (!a || b[side]!.radius_mm < a[side]!.radius_mm) ? b : a), null);
      return f && { body: f.body, index: f.index, face: f.face, surface: f.surface, radius_mm: f[side]!.radius_mm, at: f[side]!.at };
    };
    const sum = limit === undefined ? null : verdictOver(faces as { verdict: (typeof VERDICTS)[number] }[]);
    return ok({
      samples: across,
      ...(sum ? { passes: passes(sum, asked.left.length), total: sum } : {}),
      tightest: { hollow: least("hollow"), bulging: least("bulging") },
      faces,
      left_out: [...asked.left],
      sampling: `regions are found at up to ${across} × ${across} places across each face, so a smaller one between them is told only where the bounds find it; radii with \`no_less_than_mm\` hold for the whole face`,
    });
  }),
});

/* ------------------------------------------------------ inspect.draft ------------------------------------------------------ */

const DEFAULT_DRAFT = 1;
/** Nearer than this to the angle asked (degrees) is the angle. */
const SAME_ANGLE = 1e-6;
/** How near the bounds of the normal's part along the pull are brought together: first, and where that leaves it open. */
const ROUNDS = [1e-3, 1e-5] as const;
const LEANS = ["along", "against", "steep", "mixed"] as const;
const draftEnd = (what: string, bound: string) => nullable(object({ deg: number(), at: nullable(point3()), bound_deg: nullable(number(), `${bound}; null: nothing bounds it between the places`) }), `${what}; null: no place could be looked at`);
/** The angle of a sine, in degrees; what rounding alone keeps from upright or square is that. */
const angle = (s: number): number => (Math.abs(s) < 1e-14 ? 0 : Math.abs(s) > 1 - 1e-14 ? 90 * Math.sign(s) : Math.asin(s) * DEG);

export const inspectDraft = defineCommand({
  id: "inspect.draft",
  effects: "read-only",
  summary: "How every face leans against a mould's or die's pull: its least and greatest draft angle with bounds, which half it comes out of, and the faces and regions steeper than the draft wanted.",
  params: object({
    ...which,
    pull: optional(direction("the way the part or the mould half is pulled off, pointing away from the part; default [0, 0, 1]")),
    min_draft: optional(number(`the draft wanted, degrees, 0 to 89; default ${DEFAULT_DRAFT}`)),
    release: optional(oneOf(["either", "along", "against"], "either: each place may come out with the pull or against it, as in a mould of two halves, so that only its angle counts; along: every face must lean with the pull, as in an open die; against: every face must lean the other way. Default either")),
  }),
  result: object({
    pull: point3("the way pulled, of length 1"),
    min_draft_deg: number(),
    release: string(),
    samples: integer("places across each face, each way"),
    passes: nullable(flag(), passWords),
    total,
    worst: nullable(object({ ...faceHead, deg: number("its draft as `release` counts it: below the draft wanted it fails"), at: nullable(point3()) }), "the place with the least draft; null: no place could be looked at"),
    faces: array(
      object({
        ...faceHead,
        least: draftEnd("the smallest draft angle on it: 90 where the face looks along the pull, 0 where it runs along it, negative where it looks back", "no point of the face has less"),
        most: draftEnd("the largest", "no point of the face has more"),
        leans: nullable(oneOf(LEANS, "along: comes out with the pull with at least the draft wanted everywhere that was looked at; against: with the other half; steep: too little draft everywhere; mixed: differs over the face"), "null: no place could be looked at"),
        method: oneOf(METHODS, methodWords),
        places: integer("places looked at"),
        verdict: oneOf(VERDICTS, verdictWords),
        regions: array(object({ why: oneOf(["steep", "undercut"], "steep: less draft than wanted; undercut: it looks the other way from the side it has to come out of"), places: integer("places in it; 0: between the places, found by the bounds"), worst_deg: number("the draft where it is least"), at: point3("where that is"), span }), {}, `where it fails, the largest first, ${MAX_REGIONS} at most`),
        regions_cut: optional(integer("regions not told")),
        crosses_parting: optional(flag("with release either: parts of it lean each way, so a parting line has to cross it")),
      }),
      {},
      "one entry a face, in the bodies' order",
    ),
    left_out: leftOut,
    sampling: string("what the measure can miss"),
  }),
  supported: ["flat, round and spline faces: bounds over the whole face", "other faces: at places spread over them, which proves no pass", "a pull by vector, flat face, plane, axis or sketch"],
  rejected: ["a mesh body", "undercuts hidden behind other faces, which lean the right way and still can't come out: inspect.accessibility finds those", "an edge as the pull: it runs both ways", "upstream's colours in the view"],
  check: (p) => samplesWrong("inspect.draft", p.samples) ?? (p.min_draft !== undefined && !(p.min_draft >= 0 && p.min_draft <= 89) ? badParams("inspect.draft", "/min_draft", "degrees from 0 to 89", p.min_draft) : null),
  read: (p, doc) => measured("inspect.draft", () => {
    const ID = "inspect.draft", world = worldOf(doc), asked = skinsAsked(doc, world, ID, p);
    if ("error" in asked) return fail(asked.error);
    const pulled = oneWay(doc, world, ID, (p.pull ?? [0, 0, 1]) as Direction, "/pull");
    if ("error" in pulled) return fail(pulled.error);
    const pull = pulled.way, wanted = p.min_draft ?? DEFAULT_DRAFT, release = p.release ?? "either", across = acrossFor(asked.skins, p.samples, MAX_PLACES), enough = wanted - SAME_ANGLE;
    let work = CALL_WORK;
    const faces = asked.skins.flatMap((skin) => {
      const places = sampled(doc, skin, across), nets = netsOf(doc, skin);
      return skin.faces.map((_, k) => {
        const all = places[k]!.map((s) => ({ at: s.at, deg: angle(dot(s.normal, pull)) }));
        type Ends = NonNullable<ReturnType<typeof range>>;
        const fits = (b: Ends) => (release !== "against" && angle(b.min[0]) >= enough) || (release !== "along" && angle(b.max[1]) <= -enough);
        const fails = (b: Ends) => (release === "against" || angle(b.min[1]) < enough) && (release === "along" || angle(b.max[0]) > -enough);
        let b: Ends | null = null;
        for (const within of ROUNDS) {
          if (work <= 0 || (b && (fits(b) || fails(b)))) break;
          const next = range(nets[k]!, within, Math.min(FACE_WORK, work), (x) => jDot(x.n, vFixed(pull, 2)));
          if (!next) break;
          b = next;
          work -= next.work;
        }
        if (b && !(Number.isFinite(b.min[0]) && Number.isFinite(b.max[1]))) b = null;
        const end = (sign: 1 | -1) => {
          const s = all.reduce<{ at: Vec3 | null; deg: number } | null>((a, x) => (!a || sign * x.deg < sign * a.deg ? x : a), null);
          const own = b && (sign === 1 ? { deg: angle(b.min[1]), at: b.least_at } : { deg: angle(b.max[0]), at: b.most_at }), top = own && own.at && (!s || sign * own.deg < sign * s.deg) ? own : s;
          return top && { deg: top.deg, at: top.at && plain(top.at), bound_deg: b ? (sign === 1 ? Math.min(top.deg, angle(b.min[0])) : Math.max(top.deg, angle(b.max[1]))) : null };
        };
        const least = end(1), most = end(-1);
        // Either way: each place comes out to the side it looks to, so what counts is how far it is from standing upright.
        const draft = (deg: number) => (release === "either" ? Math.abs(deg) : release === "along" ? deg : -deg), bad = all.filter((x) => draft(x.deg) < enough);
        const region = (g: readonly { at: Vec3; deg: number }[], n: number) => { const w = g.reduce((a, x) => (draft(x.deg) < draft(a.deg) ? x : a)); return { why: draft(w.deg) < -SAME_ANGLE ? ("undercut" as const) : ("steep" as const), places: n, worst_deg: draft(w.deg) + 0, at: w.at, span: spanOf(g) }; };
        // Of a face that leans both ways the least draft is at neither end, but 0 where it turns over: the places tell where.
        const turns = release === "either" && least !== null && most !== null && least.deg < 0 && most.deg > 0, flattest = all.reduce<{ at: Vec3; deg: number } | null>((a, x) => (!a || draft(x.deg) < draft(a.deg) ? x : a), null);
        // Where it turns over no place looked at may be near: the bounds find one.
        const over = turns && b && work > 0 && draft(flattest!.deg) >= enough ? range(nets[k]!, Math.max(1e-8, Math.sin(wanted / DEG) ** 2 / 4), Math.min(FACE_WORK, work), (x) => jSquared(jDot(x.n, vFixed(pull, 2)))) : null;
        work -= over?.work ?? 0;
        const turn = over?.least_at ? { at: over.least_at, deg: angle(Math.sqrt(Math.max(0, over.min[1]))) } : null;
        const low = turns ? (turn && turn.deg < draft(flattest!.deg) ? turn : flattest) : release === "along" || (release === "either" && least && least.deg >= 0) ? least : most, witness = low && low.at && draft(low.deg) < enough ? { at: low.at, deg: low.deg } : null;
        const regions = bad.length ? patches(all, bad).map((g) => region(g, g.length)) : witness ? [region([witness], 0)] : [];
        const bottom = least?.bound_deg ?? null, top = most?.bound_deg ?? null, missed = low !== null && draft(low.deg) < enough;
        const floor = bottom === null || top === null ? null : release === "along" ? bottom : release === "against" ? -top : Math.max(0, bottom, -top);
        const leans = !least || !most ? null : least.deg >= enough ? ("along" as const) : most.deg <= -enough ? ("against" as const) : least.deg > -enough && most.deg < enough ? ("steep" as const) : ("mixed" as const);
        return {
          ...headOf(skin, k),
          least,
          most,
          leans,
          method: b ? ("bounds" as const) : ("samples" as const),
          places: all.length,
          verdict: missed ? ("fails" as const) : floor !== null && floor >= enough ? ("holds" as const) : ("unproven" as const),
          regions: regions.slice(0, MAX_REGIONS),
          ...(regions.length > MAX_REGIONS ? { regions_cut: regions.length - MAX_REGIONS } : {}),
          ...(release === "either" && least && most && least.deg < -SAME_ANGLE && most.deg > SAME_ANGLE ? { crosses_parting: true } : {}),
          draft: low && { deg: draft(low.deg) + 0, at: low.at },
        };
      });
    });
    const worst = faces.reduce<(typeof faces)[number] | null>((a, f) => (f.draft && (!a || f.draft.deg < a.draft!.deg) ? f : a), null), sum = verdictOver(faces);
    return ok({
      pull: plain(pull),
      min_draft_deg: wanted,
      release,
      samples: across,
      passes: passes(sum, asked.left.length),
      total: sum,
      worst: worst && { body: worst.body, index: worst.index, face: worst.face, surface: worst.surface, deg: worst.draft!.deg, at: worst.draft!.at },
      faces: faces.map(({ draft: _, ...f }) => f),
      left_out: [...asked.left],
      sampling: `regions are found at up to ${across} × ${across} places across each face; angles with \`bound_deg\` hold for the whole face`,
    });
  }),
});

/* -------------------------------------------------- inspect.accessibility -------------------------------------------------- */

/** How far off the skin a line of sight starts (mm): off the face it is about, and no wider than any gap worth cutting. */
const LIFT = 1e-3;
/** A wall that runs along the way the tool comes from is reached: its normal stands this near square to it. */
const BESIDE = 1e-6;
/** Lines round the tool's shaft, and round half its radius. */
const RING = 16, INNER = 8;
const STATES = ["reachable", "no_room", "blocked", "facing_away"] as const;
type State = (typeof STATES)[number];
const stateWords = "no_room: in sight, but the tool does not fit there; blocked: something stands between it and where the tool comes from; facing_away: it looks away from every direction given";
const counts = { reachable: integer(), no_room: integer(), blocked: integer(), facing_away: integer() };

export const inspectAccessibility = defineCommand({
  id: "inspect.accessibility",
  effects: "read-only",
  summary: "What of each face can be reached in a straight line from given directions, by sight or by a tool of a diameter: the regions that can't, why, and which faces stand in the way. For choosing setups, and for undercuts of a mould or a print.",
  params: object({
    ...which,
    from: optional(array(direction("from the part toward where the tool comes from"), { min: 1, max: 16 }, "the directions to reach it from, each from the part toward the tool; a place counts as reached when one of them reaches it; default [[0, 0, 1]], from above")),
    tool: optional(object({ diameter: number("mm, above 0"), tip: optional(oneOf(["ball", "flat"], "ball: a ball-end cutter or a probe; flat: an end mill, which touches with its rim or its flat end. Default ball")) }, "a straight round tool; without it a line of sight is enough")),
    obstacles: optional(union([oneOf(["design", "own_body"]), array(bodyName("a body"), { min: 1, max: 1000 })], "design, own_body or body names", "what can stand in the way: every body of the design (the default), only the body the face is on, or these bodies and the one it is on")),
  }),
  result: object({
    from: array(object({ direction: point3("of length 1"), places: integer("places it reaches"), whole_faces: integer("faces it reaches all over") }), {}, "what each direction reaches, in the order given"),
    samples: integer("places across each face, each way"),
    total: object({ places: integer(), ...counts }, "places over all faces"),
    faces: array(
      object({
        ...faceHead,
        status: nullable(oneOf(["reachable", "partly", "unreachable"], "at the places looked at"), "null: no place on it could be looked at"),
        places: integer("places looked at"),
        ...counts,
        by_direction: array(integer(), {}, "places each direction reaches"),
        regions: array(
          object({
            why: oneOf(["no_room", "blocked", "facing_away"], stateWords),
            places: integer("places in it"),
            at: point3("one of them"),
            span,
            blockers: array(object({ body: string(), face: nullable(ref, "null: a mesh has no faces with names, or no name leads to it"), index: nullable(integer("its place in the body's order of faces; null: of a mesh")), places: integer("places it is the first thing in the way of") }), {}, "what is in the way, by how many places; each place counts the first thing met from the first direction it looks to"),
          }),
          {},
          `what is not reached, the largest first, ${MAX_REGIONS} at most`,
        ),
        regions_cut: optional(integer("regions not told")),
      }),
      {},
      "one entry a face, in the bodies' order",
    ),
    incomplete: array(string(), {}, "what was not checked, and why"),
    left_out: leftOut,
    assumptions: array(string(), {}, "what is taken for granted of the tool and the way it comes"),
  }),
  supported: ["lines of sight against the exact faces of solids and surfaces and the triangles of meshes", "walls along the direction count as reached where nothing stands over them", "a ball tip by its exact distance from every solid, and its shaft by lines round it"],
  rejected: ["a proof: the places are samples, and so are the lines round a shaft", "the tool's holder, its length, how it gets in and cutting forces: the answer's assumptions say so", "an edge as a direction: it runs both ways", "upstream's colours in the view"],
  check: (p) => samplesWrong("inspect.accessibility", p.samples) ?? (p.tool && !(p.tool.diameter > 0 && p.tool.diameter <= 1e5) ? badParams("inspect.accessibility", "/tool/diameter", "mm above 0, at most 100000", p.tool.diameter) : null),
  read: (p, doc) => measured("inspect.accessibility", () => {
    const ID = "inspect.accessibility", world = worldOf(doc), asked = skinsAsked(doc, world, ID, p);
    if ("error" in asked) return fail(asked.error);
    const ways: Vec3[] = [], radius = p.tool && p.tool.diameter / 2, tip = p.tool?.tip ?? "ball", incomplete: string[] = [];
    for (const [k, d] of (p.from ?? [[0, 0, 1]]).entries()) {
      const way = oneWay(doc, world, ID, d as Direction, `/from/${k}`);
      if ("error" in way) return fail(way.error);
      ways.push(way.way);
    }
    const only = Array.isArray(p.obstacles) ? p.obstacles : null;
    for (const [k, n] of (only ?? []).entries()) if (!world.bodies.has(n)) return fail({ ...unresolvedReference(n, n, [...world.bodies.keys()], "bodies"), context: { pointer: `/obstacles/${k}`, ref: n, candidates: [...world.bodies.keys()] } });
    const across = acrossFor(asked.skins, p.samples, (radius ? MAX_TOOL_PLACES : MAX_PLACES) / ways.length), rp = doc.replayer;
    const solid = new Map([...world.bodies].map(([n, b]) => [n, !isMeshBody(b.body) && rp.measure(b.body).closed] as const)), unclear = new Set<string>();
    const reached = ways.map(() => ({ places: 0, whole_faces: 0 })), sum = { places: 0, reachable: 0, no_room: 0, blocked: 0, facing_away: 0 };
    interface Spot { readonly at: Vec3; readonly normal: Vec3; readonly face: number; state: State; by: { body: string; face: number } | null; readonly from: boolean[] }

    const faces = asked.skins.flatMap((skin) => {
      const names = p.obstacles === "own_body" ? [skin.name] : only ? [...new Set([skin.name, ...only])] : [...world.bodies.keys()], around = names.map((n) => world.bodies.get(n)!);
      const spots: Spot[] = sampled(doc, skin, across).flatMap((list, face) => list.map((s) => ({ at: s.at, normal: s.normal, face, state: "facing_away" as State, by: null, from: ways.map(() => false) })));
      /** The first thing each line meets, over all that can be in the way. */
      const met = (rays: readonly { from: Vec3; way: Vec3 }[]) => firstHits(rp, around, rays);
      // A line starts a little off the skin, so as not to meet the face itself. What lies closer than that is looked for from
      // there back to the skin: it covers the place whichever way one comes.
      const covered = new Map<Spot, { body: string; face: number }>(), under = met(spots.map((s) => ({ from: add(s.at, s.normal, LIFT), way: scale(s.normal, -1) })));
      spots.forEach((s, k) => {
        const hit = under[k];
        if (!hit || hit.distance >= LIFT * (1 - 1e-3) || (hit.body === skin.name && hit.face === skin.faces[s.face]!.index)) return;
        covered.set(s, { body: hit.body, face: hit.face });
      });
      ways.forEach((way, w) => {
        const facing = spots.filter((s) => {
          if (dot(s.normal, way) < -BESIDE) return false;
          const by = covered.get(s);
          if (by) (s.state = "blocked"), (s.by = by);
          return !by;
        });
        const sight = met(facing.map((s) => ({ from: add(s.at, s.normal, LIFT), way })));
        const seen = facing.filter((s, k) => {
          const hit = sight[k];
          if (hit && s.state === "facing_away") { s.state = "blocked"; s.by = { body: hit.body, face: hit.face }; }
          return !hit;
        });
        const clear = radius ? roomFor(seen, way) : seen.map(() => null);
        seen.forEach((s, k) => {
          const by = clear[k]!;
          if (!by) { s.state = "reachable"; s.by = null; s.from[w] = true; } else if (s.state === "facing_away" || s.state === "blocked") { s.state = "no_room"; s.by = by; }
        });
      });

      /** What the tool runs into where it touches each place, or null where it fits. */
      function roomFor(at: readonly Spot[], way: Vec3): ({ body: string; face: number } | null)[] {
        const r = radius!, [e1, e2] = squareTo(way), round = (c: Vec3, size: number, turn: number): Vec3 => add(add(c, e1, size * Math.cos(turn)), e2, size * Math.sin(turn));
        /** Where the middle of the tip can stand when it touches there: of a ball its middle, of a flat end that of the flat. */
        const stands = at.map((s): Vec3[] => {
          if (tip === "ball") return [add(s.at, s.normal, r + LIFT)];
          const aside = add(s.normal, way, -dot(s.normal, way)), up = add(s.at, way, LIFT);
          return len3(aside) > 1e-6 ? [add(up, unit(aside), r + LIFT)] : [up, ...Array.from({ length: INNER }, (_, k) => round(up, r * 0.999, (2 * Math.PI * k) / INNER))];
        });
        const first: ({ body: string; face: number } | null)[] = at.map(() => null), open = new Set(at.keys());
        for (let n = 0; open.size; n++) {
          const now = [...open].filter((k) => stands[k]![n]);
          if (!now.length) break;
          const hits: (FirstHit | { body: string; face: number } | null)[] = now.map(() => null);
          if (tip === "ball") for (const b of around) {
            if (!solid.get(b.name)) { unclear.add(b.name); continue; }
            rp.signedDistances(b.body, now.map((k) => stands[k]![n]!)).forEach((d, i) => { if (!hits[i] && d.distance < r - LIFT) hits[i] = { body: b.name, face: d.face }; });
          }
          const left = now.map((_, i) => i).filter((i) => !hits[i]), rings = [...Array.from({ length: RING }, (_, k) => [r, k / RING] as const), ...Array.from({ length: INNER }, (_, k) => [r / 2, k / INNER] as const), [0, 0] as const];
          const lines = met(left.flatMap((i) => rings.map(([size, turn]) => ({ from: round(stands[now[i]!]![n]!, size, 2 * Math.PI * turn), way }))));
          left.forEach((i, m) => { hits[i] = lines.slice(m * rings.length, (m + 1) * rings.length).find((h) => h) ?? null; });
          now.forEach((k, i) => { if (!hits[i]) { open.delete(k); first[k] = null; } else first[k] ??= { body: hits[i]!.body, face: hits[i]!.face }; });
        }
        return first;
      }

      return skin.faces.map((_, k) => {
        const all = spots.filter((s) => s.face === k), count = (x: State) => all.filter((s) => s.state === x).length, n = { reachable: count("reachable"), no_room: count("no_room"), blocked: count("blocked"), facing_away: count("facing_away") };
        sum.places += all.length;
        for (const x of STATES) sum[x] += n[x];
        const by = ways.map((_, w) => all.filter((s) => s.from[w]).length);
        by.forEach((c, w) => { reached[w]!.places += c; if (all.length && c === all.length) reached[w]!.whole_faces++; });
        const regions = (["no_room", "blocked", "facing_away"] as const).flatMap((why) => patches(all, all.filter((s) => s.state === why)).map((g) => {
          const blockers = new Map<string, { body: string; face: number; places: number }>();
          for (const s of g) if (s.by) { const key = `${s.by.body} ${isMeshBody(world.bodies.get(s.by.body)!.body) ? "" : s.by.face}`, was = blockers.get(key); blockers.set(key, { ...s.by, places: (was?.places ?? 0) + 1 }); }
          return { why, places: g.length, at: g[0]!.at, span: spanOf(g), blockers: [...blockers.values()].sort((a, b) => b.places - a.places).map((b) => (isMeshBody(world.bodies.get(b.body)!.body) ? { body: b.body, face: null, index: null, places: b.places } : { body: b.body, face: faceRefsOf(rp, world, b.body, [b.face])[0]!, index: b.face, places: b.places })) };
        })).sort((a, b) => b.places - a.places);
        return {
          ...headOf(skin, k),
          status: !all.length ? null : n.reachable === all.length ? ("reachable" as const) : n.reachable ? ("partly" as const) : ("unreachable" as const),
          places: all.length,
          ...n,
          by_direction: by,
          regions: regions.slice(0, MAX_REGIONS),
          ...(regions.length > MAX_REGIONS ? { regions_cut: regions.length - MAX_REGIONS } : {}),
        };
      });
    });
    for (const n of unclear) incomplete.push(`the ball tip was not measured against ${n}, which is no exact solid: only the lines round its shaft were`);
    for (const f of faces) if (!f.places) incomplete.push(`no place on face ${f.index} of ${f.body} could be looked at`);
    return ok({
      from: ways.map((w, k) => ({ direction: plain(w), ...reached[k]! })),
      samples: across,
      total: sum,
      faces,
      incomplete,
      left_out: [...asked.left],
      assumptions: [
        `looked at up to ${across} × ${across} places across each face: what lies between them is not known`,
        `each direction reaches in a straight line from far outside; a line starts ${LIFT} mm off the skin, so a narrower gap is closed`,
        ...(radius ? [`the tool is a straight round bar of ${2 * radius} mm all the way up, with a ${tip} tip; its holder, its length and its way in from the side are not looked at`, `its shaft is ${RING + INNER + 1} lines: something thinner than the gaps between them (up to ${(2 * radius * Math.sin(Math.PI / RING)).toFixed(3)} mm at the rim) can be missed`] : ["a line of sight has no width: give `tool` for what a cutter or probe gets to"]),
        p.obstacles === "own_body" ? "only the body each face is on stands in the way" : only ? "only the bodies named and the one each face is on stand in the way" : "every body of the design stands in the way, where it is now; clamps and the machine are not in the design",
      ],
    });
  }),
});

/** Two unit vectors square to a unit vector and to each other. */
function squareTo(way: Vec3): readonly [Vec3, Vec3] {
  const e1 = unit(cross(way, Math.abs(way[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [e1, cross(way, e1)];
}
