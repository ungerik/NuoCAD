// Which edge a fillet's or chamfer's pick meant. A step numbers the edges of one name (`top|side:l1`, `top|side:l1#2`) by
// where they lie, so a second slot across an edge gives the piece that was picked another number, or its number another
// piece. A step records how each picked edge lay (EdgePlace) when it lands, and finds it by that when it is built again.
// Upstream finds a pick by the point it was made at and the faces its name lists (crates/doc/src/name_lookup.rs
// locate_edge, resuffixed_edge at ca999a7d); a NuoCAD name lists none, so the record does.

import type { Vec3 } from "../kernel/types.js";
import type { EntityRef } from "../log/document.js";
import { applyDir, applyPoint, type Mat34 } from "../geom/placement.js";

/** The `decided` key a fillet's or chamfer's step records its edges' places under, one per pick, null where none is known.
 *  A log without it, written by hand or saved before 0.21.0, takes the edge that has the name now. */
export const EDGE_PLACES = "edge_places";

/** The `decided` key of an amend that named the edges as they were called then: a conflict answered before it asked about
 *  edges the step named otherwise, so its answer holds no more (document.ts foldPath). */
export const EDGES_NOW = "edges_now";

/** How a picked edge lay in the body as its step built it. */
export interface EdgePlace {
  /** The name it had: a reference that a rebind or a copy gave another name is not this edge. */
  readonly role: string;
  /** Its midpoint. */
  readonly at: Vec3;
  /** How many edges of the step shared its name, itself included. */
  readonly of: number;
  /** The names of the faces at its ends that not all the others have, and of those that only others have. */
  readonly by?: readonly string[];
  readonly not?: readonly string[];
  /** Where another one ends at the same faces: the mean direction from it to the others, and the directions the surfaces of
   *  its two faces run in (FaceAmong.axes), without which a body turned over would look the same. */
  readonly way?: readonly number[];
  readonly axes?: readonly (readonly number[])[];
}

/** One of the edges that share a name, as the body has them now. */
export interface EdgeMate {
  readonly mid: Vec3;
  /** The names of the faces at its ends, without numbers. */
  readonly ends: ReadonlySet<string>;
  readonly axes: () => readonly (readonly number[])[];
}

/** An edge's name without the numbers of the edge and of its faces. */
export const edgeKey = (role: string) => role.replace(/#\d+/gu, "");

/** How many face names are recorded: enough to tell an edge from the others, however many pieces it is in. */
const ENDS_KEPT = 24;
/** How much better than any other the edge meant has to lie among the others as it did. */
const CLEARLY = 0.5;
/** The cosine of how far a face may be turned for the directions between edges to be told by: 25 degrees. */
const UNTURNED = 0.9;

const round = (x: number, digits: number) => Number(x.toFixed(digits)) || 0;

/** The mean of the unit vectors from edge `at` to each of the others: of edges in a row, each has its own. */
function wayOf(mates: readonly EdgeMate[], at: number): number[] {
  const me = mates[at]!.mid, sum = [0, 0, 0];
  mates.forEach(({ mid }, k) => {
    const long = Math.hypot(mid[0] - me[0], mid[1] - me[1], mid[2] - me[2]);
    if (k !== at && long > 1e-6) mid.forEach((c, i) => (sum[i]! += (c - me[i]!) / long));
  });
  return sum.map((x) => round(x / Math.max(1, mates.length - 1), 5));
}

const sameNames = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/** What a step records of edge `at` of the edges that share its name. */
export function edgePlace(role: string, mates: readonly EdgeMate[], at: number): EdgePlace {
  const me = mates[at]!, others = mates.filter((_, k) => k !== at);
  // To 1e-7 mm: the kernel finds an edge within 1e-6 mm of a point.
  const place = { role, at: me.mid.map((c) => round(c, 7)) as unknown as Vec3, of: mates.length };
  if (!others.length) return place;
  const by = [...me.ends].filter((x) => others.some((m) => !m.ends.has(x))), not = [...new Set(others.flatMap((m) => [...m.ends]))].filter((x) => !me.ends.has(x));
  const alike = others.some((m) => sameNames(m.ends, me.ends));
  return { ...place, by: by.sort().slice(0, ENDS_KEPT), not: not.sort().slice(0, ENDS_KEPT), ...(alike ? { way: wayOf(mates, at), axes: me.axes().map((a) => a.map((c) => round(c, 5))) } : {}) };
}

/** Which of the edges that share the picked one's name now is the one picked; null when that can't be told. `on` says whether
 *  an edge runs through the point the picked one had its middle at. */
export function edgeMeant(place: EdgePlace, mates: readonly EdgeMate[], on: (at: number) => boolean): number | null {
  const by = place.by ?? [], not = place.not ?? [];
  const all = mates.map((_, k) => k), shares = (k: number) => by.some((x) => mates[k]!.ends.has(x)), beside = (k: number) => not.some((x) => mates[k]!.ends.has(x));
  // The only one left may be another than the one picked: that one can be cut away whole, and another grow to its middle.
  // So a middle piece whose slots are all gone is asked for too.
  if (mates.length === 1) return place.of === 1 || shares(0) || !beside(0) ? 0 : null;
  // Ending at every face it ended at and at none only others did; else at one of them, or, a piece later cuts left in the
  // middle, at none of either.
  const whole = by.length ? all.filter((k) => by.every((x) => mates[k]!.ends.has(x)) && !beside(k)) : [];
  const may = whole.length ? whole : all.filter((k) => shares(k) || !beside(k));
  if (may.length === 1 && shares(may[0]!)) return may[0]!;
  const there = may.filter(on), point = there.length === 1 ? there[0]! : null;
  const lying = place.way && place.of === mates.length ? lyingAs(place, mates, may) : null;
  // The point on one and the way it lay on another: a row of pieces moved on by one looks like that.
  return point !== null && lying !== null && point !== lying ? null : (point ?? lying);
}

/** Which of the edges `may` lies among the others as the picked one did, where one clearly does and its faces are not turned. */
function lyingAs({ way, axes }: EdgePlace, mates: readonly EdgeMate[], may: readonly number[]): number | null {
  const off = mates.map((_, k) => Math.hypot(...wayOf(mates, k).map((c, i) => c - way![i]!))), best = off.indexOf(Math.min(...off));
  if (!may.includes(best) || !off.every((x, k) => k === best || off[best]! < CLEARLY * x)) return null;
  const now = mates[best]!.axes();
  const turned = !axes || now.length !== axes.length || now.some((a, i) => (Math.hypot(...a) || Math.hypot(...axes[i]!)) && a.reduce((sum, c, d) => sum + c * axes[i]![d]!, 0) <= UNTURNED);
  return turned ? null : best;
}

const names = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => typeof x === "string"));
const numbers = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

function isEdgePlace(v: unknown): v is EdgePlace {
  if (v === null || typeof v !== "object") return false;
  const { role, at, of, by, not, way, axes } = v as Partial<Record<keyof EdgePlace, unknown>>;
  return typeof role === "string" && numbers(at) && Number.isInteger(of) && names(by) && names(not) && (way === undefined || numbers(way)) && (axes === undefined || (Array.isArray(axes) && axes.every(numbers)));
}

/** The place recorded for the edge `ref` names; undefined where there is none, one written by hand in another shape too. */
export const placeFor = (ref: EntityRef, recorded: unknown): EdgePlace | undefined => (isEdgePlace(recorded) && recorded.role === ref.role ? recorded : undefined);

/** The places a step recorded for its `count` picks. */
export function recordedPlaces(decided: Readonly<Record<string, unknown>> | undefined, count: number): readonly unknown[] {
  const v = decided?.[EDGE_PLACES];
  return Array.isArray(v) && v.length === count ? v : [];
}

/** Recorded places of a step whose body is brought into a component placed by `m`. */
export function movedPlaces(recorded: unknown, m: Mat34): unknown {
  if (!Array.isArray(recorded)) return recorded;
  return recorded.map((p: unknown) => {
    if (!isEdgePlace(p)) return p;
    const turned = (v: readonly number[]) => applyDir(m, v as unknown as Vec3).map((c) => round(c, 5));
    return { ...p, at: applyPoint(m, p.at).map((c) => round(c, 7)), ...(p.way ? { way: turned(p.way) } : {}), ...(p.axes ? { axes: p.axes.map(turned) } : {}) };
  });
}
