// document.certify_geometry (the id of upstream's crates/engine/src/cmd/browser.rs at
// ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): whether
// blends, patches and offsets are what their features say, everywhere and not at samples only.
//
// Upstream's is a switch: with it on, the design is rebuilt by its own kernel's proving builders, and a shape that can't be
// proved fails to build. NuoCAD's kernel builds one way, so the proof is a check of the shape that was built, and a read:
// - What each feature promises is taken from the design: a fillet's radius and that it runs smoothly into the faces it rounds,
//   that a patch closes onto its edges, that an offset, a shell's inside and a thickened sheet lie where they should. A call
//   can name claims of its own instead.
// - Each claim is judged by itself (src/ops/bounds): proven or disproven by bounds over its whole extent, sampled where the
//   kernel gives no exact form to bound, or indeterminate where the work ran out. Samples never prove one, and there is no
//   verdict over the design beyond the claims listed.

import { add, cross, dist3, dot, len3, scale, sub, unit } from "../../geom/vec3.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { piecePoint } from "../../kernel/spacePath.js";
import type { FaceNet, Vec3 } from "../../kernel/types.js";
import type { FoldedStep } from "../../log/document.js";
import { offset, rolled, seam, unknown, type Verdict as Bounds } from "../bounds/claims.js";
import { surfaceOver } from "../bounds/surface.js";
import { evaluateStep, exprFields, takesTexts } from "../exprFields.js";
import { parameterValues } from "../replay.js";
import { exactBody, edgeRows, faceRows, featureOfStep, findEntity, measured, plain, worldOf, type EdgeRow, type FaceRow, type Named, type World } from "../entities.js";
import { badParams, fail, ok, type ErrorBase } from "../errors.js";
import { samePath } from "../occurrences.js";
import { defineCommand, type ReadContext } from "../registry.js";
import { makerStep, roleParts } from "../roles.js";
import { array, flag, integer, literal, nullable, number, object, oneOf, optional, point3, string, text, union } from "../schema.js";
import type { WorldBody } from "../worldBodies.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";
import { ref } from "./model.js";

const ID = "document.certify_geometry";
/** What a claim may be off by where the call does not say: wider than what OCCT itself builds blends to (its fillets follow a
 *  ball to a few µm), and far below what a part is made to. */
const LENGTH = 0.01, ANGLE = 0.5;
/** Boxes one claim is bounded with, and one call. */
const WORK = 20_000, CALL_WORK = 600_000;
const MAX_CLAIMS = 2_000;
/** Places across a face and along an edge, where there is nothing to bound. */
const ACROSS = 24, ALONG = 129;
const DEG = 180 / Math.PI;
/** Steps that may change the size of what is there: a radius or distance may be meant to differ after them. */
const RESIZE: ReadonlySet<string> = new Set(["solid.scale", "solid.offset_face", "solid.push_pull", "surface.fair", "surface.match"]);
const FILLETS: ReadonlySet<string> = new Set(["solid.fillet", "surface.fillet"]);
const FILLS: ReadonlySet<string> = new Set(["surface.patch", "surface.blend"]);

const bodyName = (what: string) => text(MAX_WORLD_NAME, what);
const named = (kind: "face" | "edge", what: string) => union([ref, object({ body: bodyName("the body it is on"), index: integer("its place in the body's order") })], `a reference {step, role} as model.${kind}s gives it, or {body, index}`, what);
const KINDS = ["blend_radius", "seam_gap", "seam_tangency", "offset"] as const;
const OUTCOMES = ["proven", "disproven", "sampled", "indeterminate"] as const;
const asked = union(
  [
    object({ kind: literal("blend", "a face is what a ball of this radius leaves that rolls along"), face: named("face", "the round face"), radius: number("mm, above 0") }),
    object({ kind: literal("seam", "two faces close onto each other along an edge, and run smoothly on"), edge: named("edge", "the edge, between two faces of one body, or an open edge of a sheet"), with: optional(named("edge", "the edge of another body it lies on")), tangent: optional(flag("false: only that they close; default true")) }),
    object({ kind: literal("offset", "every point of a face lies this far from another face"), face: named("face", "the face that was offset"), from: named("face", "the face it lies off"), distance: number("mm along the outward normal of `from`; negative: into the material"), past_edges: optional(flag("true: where `from` ends, the surface it lies on goes on, as round the outer side of a wall; default false: a place of the face found past the edges of `from` disproves it")) }),
  ],
  "{kind: blend, face, radius}, {kind: seam, edge, with?, tangent?} or {kind: offset, face, from, distance, past_edges?}",
  "a claim",
);

/** `facing`: of an offset a call asks for, how many places of the face were looked at, and how many lie past the other's edges. */
type Verdict = Bounds & { readonly facing?: { readonly looked: number; readonly past_edges: number } };
type Kind = (typeof KINDS)[number];
interface On { readonly body: string; readonly index: number }
/** One thing to be judged. `verdict` is asked for only when its turn comes. */
interface Claim {
  readonly kind: Kind;
  readonly feature: string | null;
  readonly faces: readonly On[];
  readonly edge: On | null;
  readonly nominal: number;
  readonly judge: (limit: number, work: number) => Verdict;
}
interface Missing { readonly feature: string | null; readonly what: string; readonly why: string }

/** Everything the judging reads of one body, once. */
class Skin {
  readonly faces: readonly FaceRow[];
  readonly edges: readonly EdgeRow[];
  readonly nets: readonly FaceNet[];
  constructor(readonly doc: ReadContext, world: World, readonly name: string) {
    this.b = world.bodies.get(name)!;
    this.faces = faceRows(doc, world, name);
    this.edges = edgeRows(doc, world, name);
    this.nets = doc.replayer.ask({ op: "faceNets", body: this.b.body, faces: "all" });
  }
  readonly b: WorldBody;
  /** An edge as face `face` has it, or null where that has no exact form. */
  side(face: number, edge: number) {
    const net = this.nets[face]!, surface = surfaceOver(net), pieces = net.borders.find((x) => x.edge === edge)?.pieces;
    return surface && pieces?.length ? { surface, pieces } : null;
  }
}

/* -------------------------------------------------------- judging -------------------------------------------------------- */

const atSamples = (worst: { off: number; at: Vec3 | null }, places: number, limit: number, why: string): Verdict => ({ outcome: worst.off > limit ? "disproven" : "sampled", method: "samples", lower: worst.off, upper: null, at: worst.at, share: 0, open: [], work: places, why });
const worstOf = (all: readonly { off: number; at: Vec3 }[]) => all.reduce<{ off: number; at: Vec3 | null }>((a, x) => (x.off > a.off ? x : a), { off: 0, at: null });
/** Where nothing could be bounded at all, what the samples say. */
const orSampled = (v: Verdict | null, sample: () => Verdict): Verdict => (v && !(v.outcome === "indeterminate" && v.work === 0) ? v : sample());

function radiusOf(s: Skin, face: number, r: number): Claim["judge"] {
  return (limit, work) => orSampled(rolled(s.nets[face]!, r, limit, work), () => {
    const places = s.doc.replayer.ask({ op: "sampleFaces", body: s.b.body, faces: [face], across: ACROSS })[0]!;
    if (!places.length) return unknown("the kernel could look at no place on the face");
    const off = (bends: readonly [number, number]) => Math.min(...bends.map((b) => (Math.abs(b) < 1e-9 ? r : Math.abs(1 / Math.abs(b) - r))));
    return atSamples(worstOf(places.map((p) => ({ off: off(p.bends), at: p.at }))), places.length, limit, "the surface has no exact form to bound: the radius it bends with was read at places");
  });
}

/** The two judgements of an edge between two faces of one body. */
function seamIn(s: Skin, edge: EdgeRow, a: number, b: number): { readonly gap: Claim["judge"]; readonly angle: Claim["judge"] } {
  const judge = (key: "gap" | "angle"): Claim["judge"] => (limit, work) => {
    const x = s.side(a, edge.index), y = s.side(b, edge.index), v = x && y ? seam(x, y, { gap: limit, angle: limit }, work, { only: key })[key] : null;
    return orSampled(v, () => {
      const t = s.doc.replayer.ask({ op: "seams", body: s.b.body, edges: [edge.shape.mid], samples: ALONG })[0], all = t?.stations.flatMap((q) => (q[key] === null ? [] : [{ off: q[key], at: q.at as Vec3 }])) ?? [];
      return all.length ? atSamples(worstOf(all), all.length, limit, "a face or the edge has no exact form to bound: measured at places along the edge") : unknown("the kernel could not measure along the edge");
    });
  };
  return { gap: judge("gap"), angle: judge("angle") };
}

/** Those of an open edge that lies on an edge of another body. */
function seamAcross(s: Skin, edge: EdgeRow, a: number, t: Skin, other: EdgeRow, b: number): { readonly gap: Claim["judge"]; readonly angle: Claim["judge"] } {
  const rp = s.doc.replayer;
  const near = (face: number, of: Skin, at: Vec3) => rp.ask({ op: "faceNearest", body: of.b.body, face, at });
  const places = () => (rp.ask({ op: "edgePieces", body: s.b.body, at: edge.shape.mid }) ?? []).flatMap((p) => Array.from({ length: p.kind === "line" ? 9 : 33 }, (_, k, n = p.kind === "line" ? 8 : 32): Vec3 => (p.kind === "line" ? add(p.from, sub(p.to, p.from), k / n) : piecePoint(p, k / n))));
  const judge = (key: "gap" | "angle"): Claim["judge"] => (limit, work) => {
    const x = s.side(a, edge.index), y = t.side(b, other.index);
    // Which way the two run, and which way the two faces look: a sheet may be turned over against the body it lies on.
    const one = near(a, s, edge.shape.mid)?.normal, two = near(b, t, edge.shape.mid)?.normal, same = one && two && dot(one, two) < 0 ? -1 : 1;
    const tries = x && y ? [false, true].map((back) => seam(x, y, { gap: limit, angle: limit }, work, { back, same, only: key })[key]) : [];
    const v = tries.find((q) => q.outcome === "proven") ?? null;
    if (v) return v;
    // The same share of two edges need not be the same place, so that alone disproves nothing: the nearest places do.
    const all = places().flatMap((p) => {
      const q = near(b, t, p), m = near(a, s, p);
      if (!q || !m) return [];
      return [{ off: key === "gap" ? dist3(q.at, p) : Math.atan2(len3(cross(m.normal, q.normal)), Math.abs(dot(m.normal, q.normal))) * DEG, at: p }];
    });
    return all.length ? atSamples(worstOf(all), all.length, limit, "the two edges have no exact form in common parameters: measured at places along the edge, each against the nearest place of the other face") : unknown("the kernel could not measure along the edge");
  };
  return { gap: judge("gap"), angle: judge("angle") };
}

/** How far past a side a corner may come out by rounding alone, in mm, and what one works out of coordinates is off by, as a part of
 *  the largest of them. */
const ROUNDING = 1e-9, DIGITS = 4e-15;
/** How much farther the place that the kernel gives as the nearest may be than the nearest one, in mm. */
const NEAREST = 2e-7;

/** Whether a flat face lies over another one for sure, seen square to that one: that one is a polygon bulging outward all round, and
 *  no corner or arc of the first reaches past a side of it but for rounding. The most that a place of it may lie past the other by
 *  then, which has to be no more than `left`; null where it can't be told. */
function overBy(s: Skin, face: number, t: Skin, from: number, left: number): number | null {
  const a = s.faces[face]!.form, b = t.faces[from]!.form;
  if (a.kind !== "plane" || b.kind !== "plane" || b.loops !== 1) return null;
  const edgesOf = (x: Skin, k: number) => x.edges.filter((e) => e.shape.faces.includes(k)).map((e) => e.shape), mine = edgesOf(s, face), sides = edgesOf(t, from);
  if (sides.length < 3 || sides.some((e) => e.kind !== "line") || mine.some((e) => e.kind !== "line" && !(e.kind === "circle" && e.axis && e.radius != null))) return null;
  // Past two sides of a sharp corner at once, a place is farther from the face than from either side.
  const ways = sides.flatMap((e) => [{ at: e.start, way: unit(sub(e.end, e.start)) }, { at: e.end, way: unit(sub(e.start, e.end)) }]);
  const sharpest = Math.min(...ways.flatMap((x, i) => ways.slice(i + 1).filter((y) => dist3(x.at, y.at) < ROUNDING).map((y) => Math.sqrt(Math.max(0, 1 - dot(x.way, y.way)) / 2))));
  const corners = sides.flatMap((e) => [e.start, e.end]), middle = scale(corners.reduce((p, q) => add(p, q)), 1 / corners.length);
  const size = Math.max(...[...corners, ...mine.flatMap((m) => (m.kind === "line" ? [m.start, m.end] : [add(m.axis!.origin, [m.radius!, m.radius!, m.radius!])]))].flatMap((p) => p.map(Math.abs)));
  let past = 0, hollow = false;
  for (const e of sides) {
    const across = unit(cross(b.normal, sub(e.end, e.start))), inward = dot(across, sub(middle, e.start)) < 0 ? scale(across, -1) : across, far = (p: Vec3) => dot(inward, sub(p, e.start));
    hollow ||= corners.some((p) => far(p) < -ROUNDING);
    for (const m of mine) past = Math.max(past, -(m.kind === "line" ? Math.min(far(m.start), far(m.end)) : far(m.axis!.origin) - m.radius!));
  }
  const most = (past + DIGITS * size) / sharpest;
  return !hollow && past <= ROUNDING && most <= left ? most : null;
}

/** `over`: whether the face has to lie over the other one itself too, and not past its edges, over the surface it goes on as. */
function offsetOf(s: Skin, face: number, t: Skin, from: number, distance: number, over: boolean): Claim["judge"] {
  const rp = s.doc.replayer;
  const flat = t.faces[from]!.form.kind === "plane";
  let bent: number | undefined;
  /** How sharply the other face bends, at most (1/mm): at places over it, and where a round edge ends it, as near a cone's tip. */
  const bend = (): number => (bent ??= flat ? 0 : Math.max(0, ...t.edges.flatMap((e) => (e.shape.faces.includes(from) && e.shape.radius ? [1 / e.shape.radius] : [])), ...rp.ask({ op: "sampleFaces", body: t.b.body, faces: [from], across: 12 })[0]!.flatMap((x) => x.bends.map(Math.abs))));
  /** Places of the face, each against the nearest one of the other face. Straight out of that one the way there is along its
   *  normal; to a place past its edges it is not. The kernel may give a place beside the nearest one that is hardly farther, so
   *  that the way there leans: how far it leads aside says something only beyond that. */
  const places = (limit: number) => [
    ...rp.ask({ op: "sampleFaces", body: s.b.body, faces: [face], across: 12 })[0]!,
    // And along its edges: what reaches past the other face does so there first.
    ...s.edges.filter((e) => e.shape.faces.includes(face)).flatMap((e) => (rp.ask({ op: "edgePieces", body: s.b.body, at: e.shape.mid }) ?? []).flatMap((p) => Array.from({ length: 9 }, (_, k) => ({ at: piecePoint(p, k / 8) })))),
  ].flatMap((p) => {
    const nearest = (at: Vec3) => rp.ask({ op: "faceNearest", body: t.b.body, face: from, at }), first = nearest(p.at);
    // The place moved back by `distance`, straight to a flat face, is off that one by what the place itself is off by.
    const back = flat && first ? add(p.at, first.normal, -distance) : p.at, q = flat ? first && nearest(back) : first;
    if (!q) return [];
    const way = sub(back, q.at), long = len3(way);
    // At the tip of a cone no way is the one out: each place around it is as far off as it is from the tip.
    if (len3(q.normal) < 0.5) return [{ off: Math.abs(long - Math.abs(distance)), at: p.at as Vec3, past: false, leans: NEAREST }];
    const aside = len3(cross(way, q.normal)), out = Math.abs(dot(way, q.normal) - (flat ? 0 : distance));
    // The farther away and the rounder the other face, the farther beside the nearest place one may lie that is hardly farther.
    const leans = NEAREST + Math.sqrt(2 * long * NEAREST * (1 + long * bend())), beside = Math.max(0, aside - leans);
    // Where the face may go past the edges, how far aside it lies is no error, and a place that may lie past them is left out.
    return [{ off: !over ? out : flat ? long : Math.sqrt(out * out + beside * beside), at: p.at as Vec3, past: aside > limit + (over ? leans : NEAREST), leans }];
  });
  return (limit, work) => {
    let all: ReturnType<typeof places> | null = null;
    const v = orSampled(offset(s.nets[face]!, t.nets[from]!, distance, limit, work), () => {
      all = places(limit);
      const here = all.filter((x) => !x.past);
      return here.length ? atSamples(worstOf(here), here.length, limit, "the two surfaces have no exact form in common parameters: the distance to the nearest place was measured at places") : unknown(all.length ? "no place looked at lies over the other face, and the two surfaces have no exact form in common parameters" : "the kernel could not measure the distance");
    });
    if (!over) return v;
    all ??= places(limit);
    const past = all.filter((x) => x.past), facing = { looked: all.length, past_edges: past.length };
    if (v.outcome === "disproven") return { ...v, facing };
    const by = v.outcome === "proven" && v.upper !== null ? overBy(s, face, t, from, limit - v.upper) : null;
    if (!past.length) return v.outcome !== "proven" ? { ...v, facing } : by !== null ? { ...v, upper: v.upper! + by, facing } : { ...atSamples(worstOf([{ off: v.lower, at: v.at ?? all[0]?.at ?? [0, 0, 0] }, ...all.map((x) => ({ off: x.off - NEAREST, at: x.at }))]), all.length, limit, ""), facing, why: `its distance from the surface \`from\` lies on is proven; that it lies over \`from\` itself was looked at in ${all.length} places${flat ? "" : `, each to ${Number(Math.max(...all.map((x) => x.leans)).toPrecision(2))} mm sideways`}. \`past_edges: true\` claims the distance alone` };
    const worst = worstOf(past);
    return { ...v, facing, outcome: "disproven", method: "samples", lower: Math.max(v.lower, worst.off - NEAREST), upper: null, at: worst.at, share: 0, open: [], why: `${past.length} of ${all.length} places looked at lie past the edges of \`from\`, not over it. To hold the face to the surface \`from\` lies on, also past its edges, give \`past_edges: true\`` };
  };
}

/* ------------------------------------------------- what the features promise ------------------------------------------------- */

/** A role as the step `maker` gave it: without what later steps put in front of it and round it. */
function ownRole(role: string, maker: string): string {
  const at = role.indexOf(`${maker}:`);
  let own = at < 0 ? role : role.slice(at + maker.length + 1), depth = 0;
  for (let k = 0; k < own.length; k++) {
    if (own[k] === "(") depth++;
    else if (own[k] === ")" && --depth < 0) { own = own.slice(0, k); break; }
  }
  return own.replace(/#\d+$/, "");
}
const inside = (own: string, word: string): string | null => (own.startsWith(`${word}(`) && own.endsWith(")") ? own.slice(word.length + 1, -1) : null);
/** Whether a face goes by a name, or by it with more in front. */
const goesBy = (row: FaceRow, role: string): boolean => row.ref !== null && (row.ref.role === role || row.ref.role.endsWith(`:${role}`));

const unread = (what: string, v: unknown): string => `its ${what} (${JSON.stringify(v) ?? "none"}) comes to no number here`;

/** What the features that made the faces of a body promise of them. */
function promised(s: Skin, skinOf: (name: string) => Skin, world: World, steps: ReadonlyMap<string, FoldedStep>, only: ReadonlySet<string> | null, missing: Missing[]): Claim[] {
  const out: Claim[] = [], body = s.name, on = (index: number): On => ({ body, index }), seams = new Set<string>();
  const facesOf = (e: EdgeRow) => [...new Set(e.shape.faces)];
  /** Both judgements of an edge, once: the later caller may add that it has to be smooth. */
  const close = (feature: string, e: EdgeRow, smooth: boolean) => {
    const [a, b] = facesOf(e) as [number, number], judge = seamIn(s, e, a, b), faces = [on(a), on(b)], edge = on(e.index);
    if (!seams.has(`gap ${e.index}`)) { seams.add(`gap ${e.index}`); out.push({ kind: "seam_gap", feature, faces, edge, nominal: 0, judge: judge.gap }); }
    if (smooth && !seams.has(`angle ${e.index}`)) { seams.add(`angle ${e.index}`); out.push({ kind: "seam_tangency", feature, faces, edge, nominal: 0, judge: judge.angle }); }
  };
  // A shell that grows outward and a thickened sheet move the faces that are there: what was promised of their size before
  // is no longer meant.
  const order = new Map([...steps.keys()].map((id, k) => [id, k])), built = steps.get(makerStep(s.b.maker));
  const movers = [...new Set(s.faces.flatMap((f) => (f.madeBy && inside(ownRole(f.ref!.role, makerStep(f.madeBy)), "inner") !== null ? [makerStep(f.madeBy)] : [])))].map((id) => steps.get(id)).filter((x) => x?.command === "solid.shell" && x.params["direction"] !== undefined && x.params["direction"] !== "inside");
  if (built?.command === "surface.thicken") movers.push(built);
  const moved = (maker: string) => movers.find((m) => order.get(m!.stepId)! > order.get(maker)!);
  for (const row of s.faces) {
    if (!row.ref || !row.madeBy) continue;
    const maker = makerStep(row.madeBy), step = steps.get(maker);
    if (!step || (only && !only.has(maker))) continue;
    const own = ownRole(row.ref.role, maker), p = step.params, what = `face ${row.index} of ${body} (${own})`, around = s.edges.filter((e) => e.shape.faces.includes(row.index) && facesOf(e).length === 2);
    const skip = (why: string) => void missing.push({ feature: maker, what, why });
    const blend = inside(own, "blend"), inner = inside(own, "inner");
    if (FILLETS.has(step.command) && blend !== null) {
      const rounded = roleParts(blend), radius = p["radius"];
      const mover = moved(maker);
      if (mover) skip(`${mover.command} moved it afterwards, so its radius is meant to be another one; its seams are checked`);
      else if (p["type"] === "full_round") skip("a full round has no radius of its own to hold it to; its seams are checked");
      else if (typeof radius === "number") out.push({ kind: "blend_radius", feature: maker, faces: [on(row.index)], edge: null, nominal: radius, judge: radiusOf(s, row.index, radius) });
      else skip(unread("radius", radius));
      let met = 0;
      for (const e of around) {
        const next = s.faces[facesOf(e).find((f) => f !== row.index)!]!, fellow = next.madeBy !== null && makerStep(next.madeBy) === maker ? inside(ownRole(next.ref!.role, maker), "blend") : null;
        const rounds = fellow === null && rounded.some((r) => goesBy(next, r));
        if (rounds) met++;
        // Where two rounds of one fillet meet, only the ball in a corner has to run smoothly into them.
        close(maker, e, rounds || (fellow !== null && (rounded.length > 2 || roleParts(fellow).length > 2)));
      }
      if (!met && rounded.length <= 2) skip("none of the faces it rounds lies beside it under its name any more: that it runs smoothly into them is not checked");
    } else if (step.command === "solid.shell" && inner !== null) {
      if (typeof p["thickness"] !== "number") { skip(unread("thickness", p["thickness"])); continue; }
      const from = s.faces.filter((f) => goesBy(f, inner));
      if (from.length !== 1) { skip(from.length ? "several faces go by the name of its outer side" : "its outer side is gone or goes by another name"); continue; }
      out.push({ kind: "offset", feature: maker, faces: [on(row.index), on(from[0]!.index)], edge: null, nominal: -(p["thickness"] as number), judge: offsetOf(s, row.index, s, from[0]!.index, -(p["thickness"] as number), false) });
    } else if (step.command === "surface.thicken" && own.startsWith("opposite:")) {
      if (typeof p["thickness"] !== "number") { skip(unread("thickness", p["thickness"])); continue; }
      const from = s.faces.filter((f) => goesBy(f, own.slice("opposite:".length)) && !f.ref!.role.includes("opposite:"));
      if (from.length !== 1) { skip("its other side is gone or goes by another name"); continue; }
      // Both sides look out of the material, so each lies the thickness behind the other.
      const t = -Math.abs(p["thickness"] as number);
      out.push({ kind: "offset", feature: maker, faces: [on(row.index), on(from[0]!.index)], edge: null, nominal: t, judge: offsetOf(s, row.index, s, from[0]!.index, t, false) });
    } else if (step.command === "surface.offset") {
      if (typeof p["distance"] !== "number") { skip(unread("distance", p["distance"])); continue; }
      const mover = moved(maker);
      if (mover) { skip(`${mover.command} moved it afterwards: what that promises is checked`); continue; }
      const refs = (Array.isArray(p["faces"]) ? p["faces"] : []) as Named[], sources = new Set<string>();
      for (const f of refs) { const at = findEntity(s.doc, world, ID, "face", f, "/faces"); if (!("error" in at)) sources.add(at.body); }
      const from = [...world.bodies.values()].filter((b) => [...sources].some((n) => world.bodies.get(n)!.maker === b.maker) && samePath(b.path, s.b.path)).flatMap((b) => { const t = skinOf(b.name); return t.faces.filter((f) => goesBy(f, own)).map((f) => ({ t, face: f.index })); });
      if (from.length !== 1) { skip(from.length ? "several faces go by the name of the one it was offset from" : "the face it was offset from is gone, goes by another name or stands in another place"); continue; }
      const { t, face } = from[0]!, d = p["distance"] as number;
      out.push({ kind: "offset", feature: maker, faces: [on(row.index), { body: t.name, index: face }], edge: null, nominal: d, judge: offsetOf(s, row.index, t, face, d, false) });
    } else if (FILLS.has(step.command)) {
      const smooth = smoothOf(step);
      if (smooth === null) skip("how smoothly it meets each edge was given edge by edge: that it closes is checked, a claim of its own can name the smooth ones");
      for (const e of around) close(maker, e, smooth === true);
      const open = s.edges.filter((e) => e.shape.faces.includes(row.index) && e.shape.faces.length === 1), edges = [p["edges"], p["from"], p["to"]].flatMap((x) => (Array.isArray(x) ? (x as Named[]) : []));
      const onto = edges.flatMap((r) => { const at = findEntity(s.doc, world, ID, "edge", r, "/edges"); return "error" in at ? [] : [at]; }).filter((at) => samePath(world.bodies.get(at.body)!.path, s.b.path) && at.body !== body);
      for (const e of open) {
        // The edge it was made on, or, where a later step took that body in, the one that lies there now.
        const where = onto.length ? onto : [...world.bodies.values()].filter((b) => b.name !== body && !isMeshBody(b.body) && samePath(b.path, s.b.path)).flatMap((b) => skinOf(b.name).edges.filter((x) => Math.abs(x.shape.length - e.shape.length) < 0.1 && dist3(x.shape.mid, e.shape.mid) < 0.1).map((x) => ({ body: b.name, index: x.index })));
        const on2 = where.map((at) => ({ t: skinOf(at.body), index: at.index })).map(({ t, index }) => ({ t, edge: t.edges.find((x) => x.index === index)! })).filter((x) => x.edge && touches(s.doc, e, x.t, x.edge));
        if (!on2.length) { if (edges.length) skip(`its edge ${e.index} lies on none of the edges it was made on, as they are now`); continue; }
        const { t, edge } = on2[0]!, sides = [...new Set(edge.shape.faces)];
        // Of an edge between two faces the patch runs on from the one it is nearer to in direction.
        const turn = (f: number) => { const a = s.doc.replayer.ask({ op: "faceNearest", body: s.b.body, face: row.index, at: e.shape.mid })?.normal, b = s.doc.replayer.ask({ op: "faceNearest", body: t.b.body, face: f, at: e.shape.mid })?.normal; return a && b ? -Math.abs(dot(a, b)) : 0; };
        const beside = sides.sort((a, b) => turn(a) - turn(b))[0]!, judge = seamAcross(s, e, row.index, t, edge, beside), faces = [on(row.index), { body: t.name, index: beside }];
        out.push({ kind: "seam_gap", feature: maker, faces, edge: on(e.index), nominal: 0, judge: judge.gap });
        if (smooth) out.push({ kind: "seam_tangency", feature: maker, faces, edge: on(e.index), nominal: 0, judge: judge.angle });
      }
    } else if (step.command === "solid.offset_face") skip("moving a face by solid.offset_face keeps nothing to measure it from: where it was is gone");
  }
  return out;
}

/** Whether a patch was to run smoothly on from every edge, from none, or (null) from some. A blend does unless told. */
function smoothOf(step: FoldedStep): boolean | null {
  const c = step.params["continuity"], set = (x: unknown): string[] => (typeof x === "string" ? [x] : Array.isArray(x) ? x.flatMap((e) => (typeof e === "string" ? [e] : ["g0", "g1"])) : x && typeof x === "object" ? ["g0", "g1"] : [step.command === "surface.blend" ? "g1" : "g0"]);
  const words = new Set(set(c));
  return words.size === 1 ? !words.has("g0") : null;
}

/** Whether an edge lies on another one, by three places of it. */
function touches(doc: ReadContext, e: EdgeRow, t: Skin, other: EdgeRow): boolean {
  const near = (p: Vec3) => Math.min(...[...new Set(other.shape.faces)].map((face) => { const q = doc.replayer.ask({ op: "faceNearest", body: t.b.body, face, at: p }); return q ? dist3(q.at, p) : Infinity; })), reach = Math.max(0.1, e.shape.length * 0.01);
  return Math.abs(e.shape.length - other.shape.length) <= reach && [e.shape.start, e.shape.mid, e.shape.end].every((p) => near(p) <= reach) && (e.shape.closed || Math.min(dist3(e.shape.start, other.shape.start), dist3(e.shape.start, other.shape.end)) <= reach);
}

/* ------------------------------------------------------- the command ------------------------------------------------------- */

const faceOf = object({ body: string("its body"), index: integer("its place in the body's order of faces"), face: nullable(ref, "its reference; null: no name leads to it alone") });
const tally = object({ proven: integer(), disproven: integer(), sampled: integer(), indeterminate: integer() });

export const documentCertifyGeometry = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "Checks that fillets, patches, shells and offsets are what their features say over their whole extent: radius, closed and smooth seams, distance. Each claim comes back proven, disproven, only sampled or undecided, with its bounds, the place and the method.",
  params: object({
    bodies: optional(array(bodyName("a body"), { min: 1, max: 1000 }, "only what is on these bodies, by name; default every exact body")),
    features: optional(array(text(64, "a step id"), { min: 1, max: 1000 }, "only what these features promise, by step id")),
    claims: optional(array(asked, { min: 1, max: 200 }, "check these instead of what the features promise")),
    tolerance_mm: optional(number(`how far a radius, a gap or a distance may be off, mm, above 0; default ${LENGTH}`)),
    tolerance_deg: optional(number(`how far the faces of a smooth seam may turn against each other, degrees, above 0; default ${ANGLE}`)),
    work: optional(integer(`how many boxes of parameters to bound one claim with, 100 to 200000, before it stays undecided; default ${WORK}`)),
    show: optional(oneOf(["all", "open"], "open: list only the claims that are not proven; default all")),
  }),
  result: object({
    total: tally,
    all_proven: nullable(flag(), "true: every claim is proven and nothing of `not_covered` is left; false: one is disproven; null: some are only sampled, undecided or not covered, or there is no claim"),
    by_feature: array(object({ feature: string("its step id"), name: string("in the timeline"), command: string(), ...Object.fromEntries(OUTCOMES.map((o) => [o, integer()])) as Record<(typeof OUTCOMES)[number], ReturnType<typeof integer>> }), {}, "the claims by feature"),
    tolerance_mm: number(),
    tolerance_deg: number(),
    claims: array(
      object({
        feature: nullable(string(), "the step that promises it; null: a claim of the call"),
        kind: oneOf(KINDS, "blend_radius: every line across the blend is an arc of that radius, and lies on a ball of it; seam_gap: the two faces close; seam_tangency: they run smoothly on; offset: every point lies that far from the surface the other face lies on, which goes on past that face's edges; for an offset the call asks for, `facing` says whether it lies over the face itself"),
        faces: array(faceOf, {}, "the faces it is about; of an offset the offset one first"),
        edge: optional(object({ body: string(), index: integer("its place in the body's order of edges"), edge: nullable(ref) }, "the seam")),
        nominal: number("what it should be: mm, or degrees for seam_tangency"),
        tolerance: number("what it may be off by, in the same unit"),
        unit: oneOf(["mm", "deg"]),
        outcome: oneOf(OUTCOMES, "proven: no point is off by more than the tolerance; disproven: a place is, and is told; sampled: no place looked at is, and nothing is known between them; indeterminate: the work ran out before either was shown"),
        method: oneOf(["closed_form", "bounds", "samples"], "closed_form: by comparing the formulas of two surfaces; bounds: interval bounds of the exact surfaces over the whole seam or face; samples: at places"),
        facing: optional(object({ looked: integer("places of the face looked at"), past_edges: integer("those not over the other face, but past its edges") }, "of an offset the call asks for. None past the edges is proof only between flat faces where the other one is a polygon without notches; else the claim is no more than \"sampled\"")),
        off_at_least: number("how far off it is at the worst place found"),
        off_at_most: nullable(number(), "no point is further off; null: nothing bounds it"),
        at: nullable(point3(), "the worst place found; null: none was looked at, or it is off alike everywhere"),
        certain_share: number("the share of the seam or face, by its parameters, over which it is shown to hold"),
        open: array(object({ at: point3(), within_mm: number() }), {}, "indeterminate: round where it is not shown, a few places at most"),
        work: integer("boxes bounded, or places looked at"),
        why: optional(string("why it could not be bounded")),
        note: optional(string("what may have changed it on purpose")),
      }),
      {},
      "one entry a claim",
    ),
    not_shown: integer("claims left out by show"),
    not_covered: array(object({ feature: nullable(string()), what: string(), why: string() }), {}, "what features promise that was not checked, and why"),
    covers: string("what the answer speaks of, and what it does not"),
  }),
  supported: [
    "solid.fillet and surface.fillet: the radius and the seams with the faces they round and with corner balls",
    "surface.patch and surface.blend: closed, and smooth where they were to be, sewn in or as sheets of their own",
    "surface.offset, solid.shell and surface.thicken: the distance from the face they come from",
    "flat and round surfaces, splines and their offsets by bounds; surfaces of revolution and other forms by samples, and told as such",
  ],
  rejected: [
    "upstream's `on`, a switch that builds the design by proving builders: NuoCAD's kernel builds one way, so the check is a read of what was built",
    "a verdict over the whole design: whatever is not listed as a claim is not spoken of",
    "mesh bodies, chamfers, draft and solid.offset_face",
  ],
  check: (p) => {
    for (const key of ["tolerance_mm", "tolerance_deg"] as const) if (p[key] !== undefined && !(p[key]! > 0 && p[key]! <= 90)) return badParams(ID, `/${key}`, "above 0, at most 90", p[key]);
    if (p.work !== undefined && !(p.work >= 100 && p.work <= 200_000)) return badParams(ID, "/work", "100 to 200000", p.work);
    if (p.claims && (p.bodies || p.features)) return badParams(ID, p.bodies ? "/bodies" : "/features", "without `claims`, which name what they are about themselves", p.bodies ?? p.features);
    const wrong = p.claims?.findIndex((c) => (c.kind === "blend" && !(c.radius > 0 && c.radius <= 1e6)) || (c.kind === "offset" && !(Math.abs(c.distance) <= 1e6))) ?? -1;
    return wrong < 0 ? null : badParams(ID, `/claims/${wrong}`, "a radius above 0, a distance, at most 1e6 mm", p.claims![wrong]);
  },
  read: (p, doc) => measured(ID, () => {
    const world = worldOf(doc), missing: Missing[] = [], skins = new Map<string, Skin>(), skinOf = (name: string) => skins.get(name) ?? skins.set(name, new Skin(doc, world, name)).get(name)!;
    let values: ReturnType<typeof parameterValues> | null = null;
    /** A step with the sizes typed as text or by parameters as the numbers they come to now. */
    const inNumbers = (s: FoldedStep): FoldedStep => {
      if (!takesTexts(s.command) || !exprFields(s.command, s.params).length) return s;
      values ??= parameterValues(doc.state);
      const { values: known, errors } = values, r = evaluateStep(s.command, s.params, (n) => known.get(n) ?? { error: errors.get(n) ?? `unknown parameter \`${n}\`` });
      return r.ok ? { ...s, params: r.params } : s;
    };
    const steps = new Map(doc.folded.steps.map((s) => [s.stepId, inNumbers(s)])), feature = featureOfStep(doc);
    for (const [k, f] of (p.features ?? []).entries()) if (!steps.has(f)) return fail(badParams(ID, `/features/${k}`, "the step id of a feature (timeline.list gives them)", f));
    const claims: Claim[] = [];
    if (p.claims) {
      for (const [k, c] of p.claims.entries()) {
        const made = claimed(doc, world, skinOf, c, `/claims/${k}`);
        if ("error" in made) return fail(made.error);
        claims.push(...made.claims);
      }
    } else {
      const names = p.bodies ?? [...world.bodies.keys()], own = new Set<unknown>();
      for (const [k, name] of names.entries()) {
        if (p.bodies) { const b = exactBody(ID, world, name, `/bodies/${k}`); if ("error" in b) return fail(b.error); }
        const b = world.bodies.get(name)!;
        if (isMeshBody(b.body)) { missing.push({ feature: null, what: `body ${name}`, why: "a mesh body has no exact faces" }); continue; }
        // A further place of a body is the same shape moved: what holds of one holds of all.
        if (!p.bodies && own.has(b.own)) continue;
        own.add(b.own);
        claims.push(...promised(skinOf(name), skinOf, world, steps, p.features ? new Set(p.features) : null, missing));
      }
    }
    if (claims.length > MAX_CLAIMS) { missing.push({ feature: null, what: `${claims.length - MAX_CLAIMS} claims`, why: `one call checks ${MAX_CLAIMS}: name fewer bodies or features` }); claims.length = MAX_CLAIMS; }

    const order = new Map(doc.folded.steps.map((s, k) => [s.stepId, k])), resized = doc.folded.steps.filter((s) => RESIZE.has(s.command));
    const length = p.tolerance_mm ?? LENGTH, turn = p.tolerance_deg ?? ANGLE, each = p.work ?? WORK, total = { proven: 0, disproven: 0, sampled: 0, indeterminate: 0 }, by = new Map<string, typeof total>();
    let left = CALL_WORK;
    const rows = claims.map((c) => {
      const limit = c.kind === "seam_tangency" ? turn : length, v = c.judge(limit, Math.max(1, Math.min(each, left)));
      if (v.method === "bounds") left -= v.work;
      total[v.outcome]++;
      if (c.feature) (by.get(c.feature) ?? by.set(c.feature, { proven: 0, disproven: 0, sampled: 0, indeterminate: 0 }).get(c.feature)!)[v.outcome]++;
      const later = v.outcome === "disproven" && c.feature ? resized.find((s) => order.get(s.stepId)! > order.get(c.feature!)!) : undefined;
      const edge = c.edge && skinOf(c.edge.body).edges.find((e) => e.index === c.edge!.index)!;
      return {
        feature: c.feature,
        kind: c.kind,
        faces: c.faces.map((f) => ({ body: f.body, index: f.index, face: skinOf(f.body).faces[f.index]!.ref })),
        ...(edge ? { edge: { body: c.edge!.body, index: edge.index, edge: edge.ref } } : {}),
        nominal: c.nominal,
        tolerance: limit,
        unit: c.kind === "seam_tangency" ? ("deg" as const) : ("mm" as const),
        outcome: v.outcome,
        method: v.method,
        ...(v.facing ? { facing: v.facing } : {}),
        off_at_least: v.lower,
        off_at_most: v.upper,
        at: v.at && plain(v.at),
        certain_share: v.share,
        open: v.open.map((o) => ({ at: plain(o.at), within_mm: o.within_mm })),
        work: v.work,
        ...(v.why ? { why: v.why } : left <= 0 && v.outcome === "indeterminate" ? { why: `the call's work of ${CALL_WORK} boxes is used up: name fewer bodies or features` } : {}),
        ...(later ? { note: `${feature(later.stepId).name} (${later.command}) came after it and may have changed it on purpose` } : {}),
      };
    });
    const shown = p.show === "open" ? rows.filter((r) => r.outcome !== "proven") : rows;
    return ok({
      total,
      all_proven: total.disproven ? false : rows.length && total.proven === rows.length && !missing.length ? true : null,
      by_feature: [...by].map(([id, n]) => ({ feature: id, name: feature(id).name, command: steps.get(id)!.command, ...n })),
      tolerance_mm: length,
      tolerance_deg: turn,
      claims: shown,
      not_shown: rows.length - shown.length,
      not_covered: missing,
      covers: p.claims ? "the claims given, and nothing else of the design" : "the claims listed: what fillets, patches, blends between sheets, shells, thickened and offset sheets promise. Nothing is said of any other feature, of whether the design is what was wanted, or of a claim that is not proven",
    });
  }),
});

type Asked = { readonly kind: "blend"; readonly face: Named; readonly radius: number } | { readonly kind: "seam"; readonly edge: Named; readonly with?: Named | undefined; readonly tangent?: boolean | undefined } | { readonly kind: "offset"; readonly face: Named; readonly from: Named; readonly distance: number; readonly past_edges?: boolean | undefined };

/** A claim of the call. */
function claimed(doc: ReadContext, world: World, skinOf: (name: string) => Skin, c: Asked, pointer: string): { readonly claims: readonly Claim[] } | { readonly error: ErrorBase } {
  const find = (kind: "face" | "edge", n: Named, key: string) => {
    const at = findEntity(doc, world, ID, kind, n, `${pointer}/${key}`);
    if ("error" in at) return at;
    const b = exactBody(ID, world, at.body, `${pointer}/${key}`);
    return "error" in b ? b : at;
  };
  const base = { feature: null, edge: null };
  if (c.kind === "blend") {
    const f = find("face", c.face, "face");
    return "error" in f ? f : { claims: [{ ...base, kind: "blend_radius", faces: [f], nominal: c.radius, judge: radiusOf(skinOf(f.body), f.index, c.radius) }] };
  }
  if (c.kind === "offset") {
    const f = find("face", c.face, "face"), g = "error" in f ? f : find("face", c.from, "from");
    if ("error" in f) return f;
    return "error" in g ? g : { claims: [{ ...base, kind: "offset", faces: [f, g], nominal: c.distance, judge: offsetOf(skinOf(f.body), f.index, skinOf(g.body), g.index, c.distance, c.past_edges !== true) }] };
  }
  const e = find("edge", c.edge, "edge");
  if ("error" in e) return e;
  const s = skinOf(e.body), edge = s.edges.find((x) => x.index === e.index)!, sides = [...new Set(edge.shape.faces)];
  let judge: ReturnType<typeof seamIn>, faces: On[];
  if (c.with) {
    const w = find("edge", c.with, "with");
    if ("error" in w) return w;
    if (sides.length !== 1) return { error: badParams(ID, `${pointer}/edge`, "an open edge of a sheet, with `with`", c.edge) };
    const t = skinOf(w.body), other = t.edges.find((x) => x.index === w.index)!, near = (of: Skin, face: number) => doc.replayer.ask({ op: "faceNearest", body: of.b.body, face, at: edge.shape.mid })?.normal, mine = near(s, sides[0]!);
    const beside = [...new Set(other.shape.faces)].map((f) => { const n = near(t, f); return { f, turn: mine && n ? -Math.abs(dot(mine, n)) : 0 }; }).sort((a, b) => a.turn - b.turn)[0]!.f;
    judge = seamAcross(s, edge, sides[0]!, t, other, beside);
    faces = [{ body: e.body, index: sides[0]! }, { body: w.body, index: beside }];
  } else {
    if (sides.length !== 2) return { error: badParams(ID, `${pointer}/edge`, "an edge between two faces; an open edge needs `with`, the edge of another body it lies on", c.edge) };
    judge = seamIn(s, edge, sides[0]!, sides[1]!);
    faces = sides.map((index) => ({ body: e.body, index }));
  }
  const on = { body: e.body, index: e.index };
  return { claims: [{ ...base, kind: "seam_gap", faces, edge: on, nominal: 0, judge: judge.gap }, ...(c.tangent === false ? [] : [{ ...base, kind: "seam_tangency" as const, faces, edge: on, nominal: 0, judge: judge.angle }])] };
}
