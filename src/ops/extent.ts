// Where an extrude runs along its sketch's normal: the distance, Through All, To Object, Two Sides and the taper, as one
// span (from `low` to `high` mm along the normal, the profile at 0) with a taper per side.
//
// Adapted from solidcraft crates/doc/src/eval.rs (feature_tools_with_constructor's Extrude arm, extent_sides,
// second_side, through_all_side_reaches, through_all_distance) at 0d753a903ace19a2d8c0ddee6f98d845df70b223 (MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the rules, not the Rust. NuoCAD has no start offset and no
// From Object, so every extrude starts on its sketch's plane; `extent: "symmetric"` is upstream's `direction: symmetric`
// (its total_distance convention); a To Object reaches a level (a face parallel to the sketch, a vertex, a point), never a
// slanted or curved face.

import type { Extent, Vec3 } from "../kernel/types.js";
import type { EntityRef } from "../log/document.js";
import { parseFaceRef } from "./sketchplane.js";

/** What `to` names: a point in the world (upstream's `[x, y, z]`), or a face or a corner of a step's body by its role. The
 *  call takes `[x, y, z]`, `{face: {step, role|index}}` or `{vertex: {step, role|index}}`; the step records the point
 *  resolved to the face or corner there, or `{point}` when it is on none (cadops toDecision). */
export type ToObject = { readonly point: Vec3 } | { readonly face: EntityRef } | { readonly vertex: EntityRef };

/** The point, face or corner a `to` value (as sent, or as recorded) names; null for anything else. */
export function parseToObject(v: unknown): ToObject | null {
  const point = (x: unknown): Vec3 | null => (Array.isArray(x) && x.length === 3 && x.every((c) => typeof c === "number" && Number.isFinite(c)) ? [x[0], x[1], x[2]] : null);
  const at = point(v);
  if (at) return { point: at };
  if (v === null || typeof v !== "object" || Array.isArray(v) || Object.keys(v).length !== 1) return null;
  const o = v as Record<string, unknown>;
  if ("point" in o) {
    const p = point(o["point"]);
    return p ? { point: p } : null;
  }
  const ref = parseFaceRef(o["face"] ?? o["vertex"]);
  if (!ref) return null;
  return "face" in o ? { face: ref } : { vertex: ref };
}

/** Upstream's refusal of a To face its level cannot stand for (eval.rs, the second side's words for the first side). */
export const TO_NOT_PARALLEL = "not supported yet: To Object on a curved face or a face not parallel to the sketch; pick a face parallel to the sketch, a vertex or a point, or use a Distance";

/** What a span needs from the model: the To object's level along the normal from the sketch's plane (absent without
 *  `to`), and the boxes of the bodies Through All runs through. */
export interface SpanInputs {
  readonly toLevel?: number;
  readonly bodies: readonly { readonly min: Vec3; readonly max: Vec3 }[];
}

/** Upstream's refusal of a taper on a second side that runs Through All. */
export const TAPER_THROUGH_ALL2 = "not supported yet: a taper with the second side Through All or To Object; give the second side a Distance, or leave out the taper";

/** Whether an extrude's params ask for Through All (upstream's `through_all: true`, or `extent: "through_all"`). */
export function throughAll(p: Readonly<Record<string, unknown>>): boolean {
  return p["through_all"] === true || p["extent"] === "through_all";
}

/** Whether an extrude's params ask for Two Sides: a second side by distance or through all. */
export function twoSided(p: Readonly<Record<string, unknown>>): boolean {
  return p["distance2"] !== undefined || p["through_all2"] === true;
}

/** Whether an extrude's span reads the model: Through All (the bodies) or To Object (the object). */
export function readsModel(p: Readonly<Record<string, unknown>>): boolean {
  return throughAll(p) || p["through_all2"] === true || p["to"] !== undefined;
}

/** How far the boxes' corners reach each way from the plane through `origin` square to `n`: below it, then above it,
 *  both at least 0 (upstream through_all_side_reaches over exact bounds). */
export function throughAllReaches(bodies: SpanInputs["bodies"], origin: Vec3, n: Vec3): { neg: number; pos: number } {
  let neg = 0, pos = 0;
  for (const b of bodies) {
    for (let i = 0; i < 8; i++) {
      const p: Vec3 = [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]];
      const h = (p[0] - origin[0]) * n[0] + (p[1] - origin[1]) * n[1] + (p[2] - origin[2]) * n[2];
      if (h < 0) neg = Math.max(neg, -h);
      else pos = Math.max(pos, h);
    }
  }
  return { neg, pos };
}

/** Upstream through_all_distance: a distance past every body on either side, with a margin. */
export function throughAllDistance(r: { neg: number; pos: number }): number {
  return Math.max(r.neg, r.pos) * 1.02 + 1;
}

/** Upstream second_side: where Distance 2 goes, 1 along the normal or −1 against it. After an entered first distance the
 *  sides are the ones Direction gives; after a first side reached from the model (To Object, Through All) the second
 *  goes the other way from where the first went. */
export function secondSide(first: number, negative: boolean, followsFirst: boolean): number {
  return (followsFirst ? first < 0 : negative) ? 1 : -1;
}

/**
 * The span an extrude's params give on the model `input` describes: `low` and `high` along the sketch's normal from its
 * plane, and with a taper the degrees each side leans (below the plane, above it). An error is upstream's refusal.
 * `operation` decides Through All's reach: a join stops at the bodies' far corner, anything else runs past it.
 */
export function extrudeSpan(p: Readonly<Record<string, unknown>>, operation: string, origin: Vec3, n: Vec3, input: SpanInputs): { span: Extract<Extent, { type: "span" }> } | { error: string } {
  const all = throughAll(p);
  const symmetric = p["extent"] === "symmetric";
  const negative = p["direction"] === "negative";
  const hasTo = p["to"] !== undefined;
  const all2 = p["through_all2"] === true;
  const d2 = typeof p["distance2"] === "number" ? p["distance2"] : undefined;
  const two = d2 !== undefined || all2;
  const num = (k: string): number => (typeof p[k] === "number" && Number.isFinite(p[k]) ? (p[k] as number) : 0);
  // Every NuoCAD extrude starts on its sketch's plane (no start offset, no From Object).
  const start = 0;
  const reaches = () => throughAllReaches(input.bodies, origin, n);
  let d: number;
  if (hasTo) {
    if (input.toLevel === undefined || !Number.isFinite(input.toLevel)) return { error: "the To object has no level along the extrusion" };
    const h = input.toLevel, off = num("to_offset");
    // Past the object by the offset, in the direction travelled.
    const to = h + (h >= start ? off : -off);
    if (Math.abs(to - start) < 1e-9) return { error: "the To object is where the extrude starts" };
    d = to - start;
  } else if (all) {
    if (!input.bodies.length) return { error: "through all needs a body to cut" };
    const r = reaches();
    if (operation === "join") {
      // A join stops on the exact corner height: a margin would leave material past the model.
      const pure = symmetric && !two;
      const magnitude = pure ? Math.max(r.neg, r.pos) : negative ? r.neg : r.pos;
      // Pointing away from the model (sketched on its far face): nothing lies that way, so the margined reach.
      d = !pure && !(magnitude > 0) ? throughAllDistance(r) : magnitude;
    } else d = throughAllDistance(r);
  } else d = num("distance");
  // Two Sides: a second side through all ends past the bodies, measured as the first side is.
  const secondReach = all2 ? (input.bodies.length ? throughAllDistance(reaches()) : null) : undefined;
  if (secondReach === null) return { error: "through all needs a body to cut" };
  // Upstream extent_sides: the second side's reach and the first's, signed along the normal from the start. To Object
  // runs one way, to the object.
  const direction = hasTo ? "positive" : symmetric ? "symmetric" : negative ? "negative" : "positive";
  let a: number, b: number;
  if (two) {
    const first = direction === "negative" ? -d : d;
    if (secondReach !== undefined) [a, b] = [first < 0 ? secondReach : -secondReach, first];
    else [a, b] = [d2! * secondSide(first, direction === "negative", hasTo || all), first];
  } else if (direction === "positive") [a, b] = [0, d];
  else if (direction === "negative") [a, b] = [-d, 0];
  // Through All is a reach per side, not an entered total.
  else [a, b] = [all ? -d : -d / 2, all ? d : d / 2];
  const taper = num("taper");
  const taper2 = typeof p["taper2"] === "number" && Number.isFinite(p["taper2"]) ? p["taper2"] : taper;
  if (all2 && (taper !== 0 || taper2 !== 0)) return { error: TAPER_THROUGH_ALL2 };
  // Both ways from the start: a second side, or symmetric (To Object makes an extrude one-sided).
  const twoWays = two || (!hasTo && symmetric);
  if (twoWays && (taper !== 0 || taper2 !== 0)) {
    if (a === 0 && b === 0) return { error: "extrude distance is zero" };
    if (a * b > 0) return { error: "not supported yet: a taper on two sides whose ends lie on one side of the start" };
    // The first side (`b`) leans by `taper`, the second (`a`) by `taper2`.
    const [below, above] = b > 0 || (b === 0 && a < 0) ? [taper2, taper] : [taper, taper2];
    return { span: { type: "span", low: Math.min(a, b), high: Math.max(a, b), taper: [below, above], ...(b < 0 ? { firstBelow: true as const } : {}) } };
  }
  if (taper !== 0) {
    let sign = !hasTo && negative ? -1 : 1;
    let len = d;
    if (d < 0) [len, sign] = [-d, -sign];
    return { span: sign > 0 ? { type: "span", low: start, high: start + len, taper: [0, taper] } : { type: "span", low: start - len, high: start, taper: [taper, 0] } };
  }
  let [lo, hi] = a <= b ? [a, b] : [b, a];
  // A symmetric join Through All stops at the exact corner on each side.
  if (operation === "join" && all && symmetric && !two && !hasTo) {
    const r = reaches();
    [lo, hi] = [-r.neg, r.pos];
  }
  return { span: { type: "span", low: lo, high: hi } };
}
