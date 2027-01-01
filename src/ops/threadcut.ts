// The geometry of a screw thread on a round face (solid.thread, and solid.hole with `modeled: true`): the size that fits
// the face, the groove's section, how the thread's ends meet the part and the tools that cut it. Pure but for the kernel
// calls it is handed; the op layer finds the face and keeps the roles.
//
// Adapted from solidcraft crates/doc/src/eval_thread.rs (thread_on_in, FaceEnds, start_side, thread_grooves,
// trim_at_shoulders, pieces_span, wall_cut_through, sized_face) and crates/engine/src/cmd/features.rs (thread) at
// b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md). The
// profiles are the standards' basic ones: ISO 68-1 (60°) and ISO 228-1 (55°).

import { add, cross, dot, normalize, scale, sub } from "../geom/vec3.js";
import type { Kernel } from "../kernel/kernel.js";
import type { Body, FaceSurface, Frame, ProfileLoop, RoledBody, Vec2, Vec3 } from "../kernel/types.js";
import { KernelFailure, MIN_LENGTH_MM } from "../kernel/types.js";
import { MODEL_RANGE_MM } from "../sketch/model.js";
import { MAX_CUT_TURNS } from "./coil.js";
import { checkTappedClass, checkThreadSeries, parseTappedThread, seriesNamed, spellThread, tappedSizes, unknownSeriesMessage, type ParsedThread, type ThreadSeriesKey } from "./threads.js";

/** solid.thread's params (upstream ThreadParams, crates/engine/src/schema/features.rs at b01cd951), without what is not
 *  ported yet (THREAD_REFUSED_KEYS). */
export interface ThreadParams {
  face: { step: string; role?: string; index?: number };
  designation?: string;
  series?: string;
  class?: string;
  hand?: "right" | "left";
  starts?: number;
  extent?: "full" | "length";
  length?: number | string;
  offset?: number | string;
  from?: readonly [number, number, number] | { x: number; y: number; z: number };
  modeled?: boolean;
  to_bottom?: boolean;
  /** A modelled groove starts on the wall's own frame and so turns with the part (startsOnFace); false: on the world axes. */
  start_on_face?: boolean;
}

/** The keys solid.thread takes. */
export const THREAD_KEYS = ["face", "designation", "series", "class", "hand", "starts", "extent", "length", "offset", "from", "modeled", "to_bottom", "start_on_face"] as const;

/** Upstream's keys solid.thread does not take, and what to do instead. */
export const THREAD_REFUSED_KEYS: Readonly<Record<string, string>> = {
  faces: "absent: one face a thread; call solid.thread once for each face",
  single_face_selection: "absent: a thread takes one face, given as face",
  up_to: "absent: a thread up to a face or a plane is not ported yet; give length",
  ease_out: "absent: a runout is not ported yet; the groove stops square where the thread ends",
  ease_in: "absent: a thread's start runs off its free end",
  tip: "absent: a chamfered tip is not ported yet; chamfer the edge at the part's end with solid.chamfer before the thread",
  chamfer_angle: "absent: a chamfered tip is not ported yet",
  chamfer_depth: "absent: a chamfered tip is not ported yet",
  steep_flank: "absent: buttress threads are not ported yet (the series are ISO metric, UNC, UNF, G and Rp)",
  clearance: "absent: a printed thread's clearance is not ported yet",
  form: "absent: give series instead",
  old_auto_size: "absent: a key for designs of older solidcraft versions",
  face_as_drawn: "absent: a key for designs of older solidcraft versions",
  continuous_flanks: "absent: a key for designs of older solidcraft versions",
  cone_tip: "absent: a key for designs of older solidcraft versions",
  body: "absent: face names the body",
  name: "absent: a thread changes a body and does not name one",
  body_name: "absent: a thread changes a body and does not name one",
};

/** Most starts of a thread (upstream). */
export const MAX_THREAD_STARTS = 8;

/** Most turns of all the grooves one step cuts (a hole of several points), each thread's times its starts: their boolean
 *  can't be interrupted. */
export const MAX_THREAD_TURNS = 2 * MAX_CUT_TURNS;

const show = (x: number) => String(+x.toFixed(3));
const vec = (v: unknown): Vec3 | null => {
  const xyz = Array.isArray(v) ? v : v !== null && typeof v === "object" && Object.keys(v).length === 3 ? ["x", "y", "z"].map((k) => (v as Record<string, unknown>)[k]) : [];
  return xyz.length === 3 && xyz.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= MODEL_RANGE_MM) ? (xyz as unknown as Vec3) : null;
};
export const threadPoint = vec;

/** A designation read for a shaft or a hole: its size, with the class (`M8-6g`, `1/4-20 UNC-2A`) and the hand (`M8-LH`)
 *  it may write after it. */
export function readThread(raw: string): { thread: ParsedThread; class?: string; left: boolean } | { error: string } {
  let text = raw.trim();
  const left = /\s*-\s*LH$/i.test(text);
  text = text.replace(/\s*-\s*LH$/i, "");
  const tail = /^([Mm].*?)\s*[-–]\s*([3-9][A-Ha-h](?:[3-9][A-Ha-h])?)$/.exec(text) ?? /^(.*?(?:UNC|UNF))\s*[-–]\s*([123][ABab])$/i.exec(text);
  const taper = /^R\s*(\d.*)$/.exec(text);
  if (taper) return { error: `\`${text}\` is a taper thread, which is not ported yet; \`G ${taper[1]}\` is the parallel one` };
  const parsed = parseTappedThread(tail ? tail[1]! : text);
  if (!parsed.ok) return { error: parsed.error };
  return { thread: parsed.thread, ...(tail ? { class: parsed.thread.family === "unified" ? tail[2]!.toUpperCase() : tail[2]! } : {}), left };
}

/** Why a thread has no such tolerance class on a shaft (ISO 965-1, ASME B1.1), or null. */
function externalClassError(t: ParsedThread, cls: string): string | null {
  if (t.family === "pipe") return `a ${t.designation} thread on a shaft has no tolerance class`;
  if (t.family === "iso_metric") {
    const m = /^([3-9])([efgh])(?:([468])([efgh]))?$/.exec(cls);
    if (m && (m[4] === undefined || (m[4] === m[2] && m[3] !== m[1]))) return null;
    const hole = /^[4-8][GH]/.test(cls) ? `; ISO 965-1 class ${cls} is for a hole` : "";
    return `an ISO metric shaft's class is a grade 3 to 9 with e, f, g or h, such as 6g or 5g6g (ISO 965-1), not \`${cls}\`${hole}`;
  }
  const offered = t.majorDiameter >= 0.25 * 25.4 - 1e-6 ? ["1A", "2A", "3A"] : ["2A", "3A"];
  return offered.includes(cls) ? null : `a Unified shaft's class is ${offered.join(", ").replace(/, ([^,]*)$/, " or $1")} (ASME B1.1), not \`${cls}\`${/^[123]B$/.test(cls) ? `; ${cls} is for a hole` : ""}`;
}

/** Why a thread has no such number of starts, or null. */
const startsError = (t: ParsedThread, starts: number) => (t.family === "pipe" && starts > 1 ? `1: a pipe thread has one start (\`${t.designation}\`)` : null);

/** Why a thread is not cut on this side of a wall, or null. */
const sideError = (t: ParsedThread, internal: boolean) => (!internal && t.series === "bspt_r" ? `\`${t.designation}\` is a hole's thread; a shaft takes \`${t.designation.replace("Rp", "G")}\` (parallel)` : null);

/** What is wrong with a thread's params, by the checks that need no face: [pointer, expected, got]. */
export function threadParamsError(p: Readonly<Record<string, unknown>>): [string, string, unknown] | null {
  for (const k of ["designation", "series", "class"]) if (p[k] !== undefined && !(typeof p[k] === "string" && (p[k] as string).trim().length > 0 && (p[k] as string).length <= 80)) return [`/${k}`, "a text", p[k]];
  for (const k of ["modeled", "to_bottom", "start_on_face"]) if (p[k] !== undefined && typeof p[k] !== "boolean") return [`/${k}`, "true or false", p[k]];
  if (p["hand"] !== undefined && p["hand"] !== "right" && p["hand"] !== "left") return ["/hand", p["hand"] === "both" ? "right or left (a groove each way is not ported yet)" : "right or left", p["hand"]];
  const starts = p["starts"] ?? 1;
  if (!(typeof starts === "number" && Number.isInteger(starts) && starts >= 1 && starts <= MAX_THREAD_STARTS)) return ["/starts", `a whole number from 1 to ${MAX_THREAD_STARTS}`, starts];
  if (p["extent"] !== undefined && p["extent"] !== "full" && p["extent"] !== "length") return ["/extent", p["extent"] === "up_to" ? "full or length (a thread up to a face or a plane is not ported yet)" : "full or length", p["extent"]];
  if (p["extent"] === "full" && p["length"] !== undefined) return ["/length", "absent with extent full, which runs the whole face", p["length"]];
  if (p["extent"] === "length" && p["length"] === undefined) return ["/length", "a length: extent length needs it", undefined];
  if (p["length"] !== undefined && !(typeof p["length"] === "number" && p["length"] >= MIN_LENGTH_MM && p["length"] <= MODEL_RANGE_MM)) return ["/length", "a positive length in mm, or an expression", p["length"]];
  if (p["offset"] !== undefined && !(typeof p["offset"] === "number" && p["offset"] >= 0 && p["offset"] <= MODEL_RANGE_MM)) return ["/offset", "a length in mm of 0 or more, or an expression", p["offset"]];
  if (p["from"] !== undefined && !vec(p["from"])) return ["/from", "a point [x, y, z] in mm near the end the thread starts at", p["from"]];
  if (p["to_bottom"] === true && p["modeled"] !== true) return ["/to_bottom", "absent for a cosmetic thread: only a modelled one (`modeled: true`) is cut to the bottom", true];
  const asked = typeof p["series"] === "string" ? seriesNamed(p["series"]) : null;
  if (p["series"] !== undefined && !asked) return ["/series", unknownSeriesMessage(String(p["series"])), p["series"]];
  if (typeof p["designation"] !== "string") return p["class"] !== undefined ? ["/class", "absent without designation (the size it is a class of)", p["class"]] : null;
  const read = readThread(p["designation"]);
  if ("error" in read) return ["/designation", read.error, p["designation"]];
  const other = asked ? checkThreadSeries(read.thread, asked, p["designation"]) : null;
  if (other) return ["/series", other, p["series"]];
  if (p["class"] !== undefined && read.class !== undefined && read.class !== p["class"]) return ["/class", `\`${p["designation"].trim()}\` writes class ${read.class}`, p["class"]];
  if (p["hand"] === "right" && read.left) return ["/hand", `left: \`${p["designation"].trim()}\` is a left-hand thread`, "right"];
  if ((p["class"] ?? read.class) !== undefined && p["modeled"] === true) return [p["class"] !== undefined ? "/class" : "/designation", "no class on a modelled thread: it is cut at the thread's basic size (sizing it to the middle of a class is not ported yet); a cosmetic thread keeps its class", p["class"] ?? p["designation"]];
  const single = startsError(read.thread, starts as number);
  return single ? ["/starts", single, starts] : null;
}

/** The size of `series` a wall of `diameter` takes: a shaft the size of nearest major diameter; a hole the size it is drawn
 *  at the major diameter of, else the one of nearest tap drill (upstream threads::fit). Null outside every size. */
export function fitThread(series: ThreadSeriesKey, diameter: number, internal: boolean): ParsedThread | null {
  const sizes = tappedSizes(series).flatMap((s) => { const r = parseTappedThread(s); return r.ok && !sideError(r.thread, internal) ? [r.thread] : []; });
  if (!sizes.length || diameter < Math.min(...sizes.map((t) => t.minorInternal)) - 1e-6 || diameter > Math.max(...sizes.map((t) => t.majorDiameter + t.pitch))) return null;
  const nominal = internal ? sizes.find((t) => Math.abs(t.majorDiameter - diameter) <= 1e-6) : undefined;
  const off = (t: ParsedThread) => Math.abs((internal ? t.tapDrill : t.majorDiameter) - diameter);
  return nominal ?? sizes.reduce((a, b) => (off(b) < off(a) ? b : a));
}

/** The thread a wall gets from the params (which passed threadParamsError), or why it takes none. */
export function threadOnWall(p: Readonly<Record<string, unknown>>, internal: boolean, diameter: number): { thread: ParsedThread; spelled: string; class?: string; hand: "right" | "left" } | { error: string } {
  const place = internal ? "hole" : "shaft";
  const read = typeof p["designation"] === "string" ? readThread(p["designation"]) : null;
  if (read && "error" in read) return read;
  const series = read?.thread.series ?? (typeof p["series"] === "string" ? seriesNamed(p["series"])!.key : "iso_metric_coarse");
  const fit = fitThread(series, diameter, internal);
  const thread = read?.thread ?? fit;
  if (!thread) return { error: `no ${series === "iso_metric_coarse" ? "ISO metric coarse" : String(p["series"])} thread fits a ${show(diameter)} mm ${place}` };
  const side = sideError(thread, internal);
  if (side) return { error: side };
  // A size found by the series alone; threadParamsError has seen to one named.
  const single = startsError(thread, typeof p["starts"] === "number" ? p["starts"] : 1);
  if (single) return { error: `/starts: must be ${single}` };
  const [least, most] = internal ? [thread.minorInternal, thread.majorDiameter] : [thread.majorDiameter, thread.majorDiameter];
  // Within a pitch of the thread's own diameters, or the size the series has for this wall (upstream threads::fits).
  if (!(diameter >= least - thread.pitch && diameter <= most + thread.pitch) && fit?.designation !== thread.designation) {
    return { error: `an ${thread.designation} thread does not fit a ${show(diameter)} mm ${place}${fit ? `; this ${place} takes ${fit.designation}` : ""}` };
  }
  const cls = (p["class"] as string | undefined) ?? read?.class;
  const wrong = cls === undefined ? null : internal ? checkTappedClass(thread, cls) : externalClassError(thread, cls);
  if (wrong) return { error: wrong };
  const hand = p["hand"] === "left" || read?.left ? "left" : "right";
  return { thread, spelled: spellThread(thread.designation, cls, hand), ...(cls !== undefined ? { class: cls } : {}), hand };
}

/** A thread's groove in a half-plane through the axis: from `rootR` (half as wide as `rootHalf` there) to `crestR`,
 *  widening by `slope` a side and mm; `reach` is how far the tool goes on past the crest, into the air. */
export interface ThreadGroove {
  readonly internal: boolean;
  readonly pitch: number;
  readonly rootR: number;
  readonly crestR: number;
  readonly rootHalf: number;
  readonly slope: number;
  readonly reach: number;
}

export function threadGroove(t: ParsedThread, internal: boolean): ThreadGroove {
  const P = t.pitch, major = t.majorDiameter / 2, minor = t.minorInternal / 2;
  const slope = Math.tan((t.includedAngle * Math.PI) / 360);
  // ISO 68-1: a shaft's groove is P/4 flat at its root and leaves crests P/8 wide, a hole's P/8 and P/4. ISO 228-1's
  // rounded tops and roots as flats of P/6, which leave the pitch diameter and the diameters its own.
  const [root, crest] = t.includedAngle === 60 ? (internal ? [P / 8, P / 4] : [P / 4, P / 8]) : [P / 6, P / 6];
  return { internal, pitch: P, rootR: internal ? major : minor, crestR: internal ? minor : major, rootHalf: root / 2, slope, reach: Math.min((internal ? 0.1 : 0.05) * P, crest / (4 * slope)) };
}

const halfAt = (g: ThreadGroove, r: number) => g.rootHalf + Math.abs(r - g.rootR) * g.slope;

/** The groove's section, [radius, height] with its middle at height 0. */
function grooveSection(g: ThreadGroove): { loop: ProfileLoop; half: number; open: number } {
  const open = g.internal ? g.crestR - g.reach : g.crestR + g.reach, w = halfAt(g, open), w0 = g.rootHalf;
  const pts: [Vec2, string][] = g.internal
    ? [[[open, -w], "lower"], [[g.rootR, -w0], "root"], [[g.rootR, w0], "upper"], [[open, w], "open"]]
    : [[[g.rootR, -w0], "lower"], [[open, -w], "open"], [[open, w], "upper"], [[g.rootR, w0], "root"]];
  return { loop: { segments: pts.map(([from, curveId], i) => ({ kind: "line" as const, from, to: pts[(i + 1) % pts.length]![0], curveId })) }, half: w, open };
}

/** What the groove takes from a wall at the crest radius for each pitch of thread, mm³ (Pappus). */
function grooveVolume(g: ThreadGroove): number {
  const n = 200, h = (g.crestR - g.rootR) / n;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const r = g.rootR + (i + 0.5) * h;
    sum += 4 * Math.PI * r * halfAt(g, r) * Math.abs(h);
  }
  return sum;
}

/** A round wall a thread runs on: every face of the body on one cylinder that belongs to the same bore or shaft. `start`
 *  and `end` are along `axis` from `origin`; `whole` says that nothing opens in it (a slot, a cross hole). */
export interface ThreadWall {
  readonly origin: Vec3;
  readonly axis: Vec3;
  readonly radius: number;
  readonly internal: boolean;
  readonly start: number;
  readonly end: number;
  readonly whole: boolean;
  /** Where a groove starts round the axis, square to it; absent: at the axis crossed with a world axis (wallFrame). */
  readonly across?: Vec3;
}

/** A ring about a wall's axis. */
interface Ring {
  readonly r0: number;
  readonly r1: number;
  readonly z0: number;
  readonly z1: number;
}

function wallFrame(w: Pick<ThreadWall, "origin" | "axis">): Frame {
  const xDir = normalize(cross(w.axis, Math.abs(w.axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return { origin: w.origin, xDir, yDir: w.axis, normal: cross(xDir, w.axis) };
}

function ringBody(k: Kernel, w: Pick<ThreadWall, "origin" | "axis">, r: Ring): { body: Body; roles: string[] } {
  const pts: [Vec2, string][] = [[[r.r0, r.z0], "low"], [[r.r1, r.z0], "outside"], [[r.r1, r.z1], "high"], [[r.r0, r.z1], "inside"]];
  const made = k.take({ op: "revolve", section: { segments: pts.map(([from, curveId], i) => ({ kind: "line" as const, from, to: pts[(i + 1) % 4]![0], curveId })) }, frame: wallFrame(w), axis: { origin: [0, 0], direction: [0, 1] }, angle: 360 });
  const roles: string[] = [];
  for (const f of made.topology.faces) roles[f.index] = f.role.replace(/^side:/, "");
  return { body: made.body, roles };
}

/** The step and the curve (a Cylinder's has none) an outer wall's role names as its maker, or null for another role: a
 *  Cylinder's `side`, an extrude's `side:<curve>`, with the bodies and tools before it once a boolean has worked on it. */
export function sideOf(role: string, bodyMaker: string): { step: string; curve?: string } | null {
  const m = /^(?:(.+):)?side(?::([^:|()#]+))?(?:#\d+)*$/.exec(role);
  return m ? { step: m[1]?.split(":").at(-1) ?? bodyMaker, ...(m[2] !== undefined ? { curve: m[2] } : {}) } : null;
}

/** Where a groove that turns with the part starts round the wall's axis: on the y axis of the frame the wall was built on,
 *  which a move of the body carries (upstream CylinderStart, #29831). */
export const startOnFace = (s: FaceSurface): Vec3 | undefined => (s.kind === "cylinder" ? normalize(cross(s.axis, s.xDir)) : undefined);

/** Whether `s` lies on the cylinder of `radius` about the axis through `origin` along `axis`; its extent there. */
function spanOn(s: FaceSurface, origin: Vec3, axis: Vec3, radius: number, tol: number): readonly [number, number] | null {
  if (s.kind !== "cylinder" || Math.abs(s.radius - radius) > tol) return null;
  const align = dot(s.axis, axis);
  if (Math.abs(align) < 1 - 1e-9) return null;
  const d = sub(s.origin, origin), base = dot(d, axis);
  if (Math.hypot(...add(d, axis, -base)) > tol) return null;
  const [a, b] = [base + Math.sign(align) * s.along[0], base + Math.sign(align) * s.along[1]];
  return [Math.min(a, b), Math.max(a, b)];
}

/** The wall `surfaces[picked]` belongs to, or null when that face is no cylinder. Its pieces (a cross hole or a relief
 *  groove cuts a bore apart) count as one wall where nothing stands between them (upstream pieces_span). */
export function threadWall(k: Kernel, body: Body, surfaces: readonly FaceSurface[], picked: number): ThreadWall | null {
  const s = surfaces[picked];
  if (s?.kind !== "cylinder") return null;
  const { origin, axis, radius } = s, internal = !s.convex;
  const pieces = surfaces.flatMap((f) => { const at = f.kind === "cylinder" && f.convex === s.convex ? spanOn(f, origin, axis, radius, 1e-5) : null; return at ? [at] : []; }).sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [a, b] of pieces) {
    const last = merged.at(-1);
    if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const clear = (z0: number, z1: number): boolean => {
    const e = Math.min(1e-4, (z1 - z0) / 4), er = Math.min(Math.max(radius * 1e-3, 1e-4), radius / 4);
    const at = { origin, axis };
    if (internal) return !k.take({ op: "meets", a: body, b: ringBody(k, at, { r0: 0, r1: radius - er, z0: z0 + e, z1: z1 - e }).body });
    if (k.take({ op: "meets", a: body, b: ringBody(k, at, { r0: radius + er, r1: radius + Math.max(radius / 4, 0.5), z0: z0 + e, z1: z1 - e }).body })) return false;
    // Two shafts facing each other over a gap are two: one piece of the body must fill the core from end to end.
    const core = ringBody(k, at, { r0: 0, r1: radius - er, z0: z0 + e, z1: z1 - e });
    const kept = k.take({ op: "boolean", operation: "intersect", target: { body, faceRoles: [] }, tools: [{ body: core.body, faceRoles: core.roles }] });
    if (!kept.body || kept.pieces !== 1) return false;
    const zs = k.take({ op: "topology", body: kept.body }).faces.map((f) => dot(sub(f.center, origin), axis));
    return Math.min(...zs) < z0 + 2 * e && Math.max(...zs) > z1 - 2 * e;
  };
  let i = merged.findIndex(([a, b]) => a <= s.along[0] + 1e-6 && b >= s.along[1] - 1e-6), j = i;
  while (i > 0 && clear(merged[i - 1]![1], merged[i]![0])) i--;
  while (j + 1 < merged.length && clear(merged[j]![1], merged[j + 1]![0])) j++;
  return { origin, axis, radius, internal, start: merged[i]![0], end: merged[j]![1], whole: i === j && pieces.length === 1 && s.fullTurn && s.rectangular && !s.holes.length };
}

/** How an end of the thread meets the part: it runs off the wall into the air (`free`), stops clear of what stands there
 *  (`closed`), is cut down to the plane of the wall's end (`shoulder`) or stops square inside the wall. */
export type ThreadEnd = "free" | "closed" | "shoulder" | "inside";

export interface ThreadPlan {
  readonly start: number;
  readonly end: number;
  readonly ends: readonly [ThreadEnd, ThreadEnd];
}

export interface ThreadAsk {
  readonly modeled: boolean;
  readonly toBottom: boolean;
  readonly length?: number | undefined;
  readonly offset?: number | undefined;
  /** Where along the axis the point lies that says which end the thread starts at. */
  readonly from?: number | undefined;
  /** Where along the axis the thread runs, in place of `length`, `offset` and `from`; past an end of the wall it stops there. */
  readonly span?: readonly [number, number] | undefined;
}

/** Where the thread runs on the wall and how its ends meet the part (upstream thread_on_in). A RangeError refuses. */
export function planThread(k: Kernel, body: Body, w: ThreadWall, g: ThreadGroove, ask: ThreadAsk): ThreadPlan {
  const P = g.pitch, e = P * 1e-3, lo = w.start, hi = w.end;
  // The radii a tool past an end sweeps: beyond the wall into the air, and the groove's own.
  const beyond: readonly [number, number] = w.internal ? [Math.max(0, Math.min(w.radius, g.crestR) - g.reach), w.radius] : [w.radius, Math.max(w.radius, g.crestR) + g.reach];
  const band: readonly [number, number] = [Math.min(w.radius, g.rootR, g.crestR), Math.max(w.radius, g.rootR, g.crestR)];
  const material = ([r0, r1]: readonly [number, number], z0: number, z1: number) => r1 - r0 > 3 * e && k.take({ op: "meets", a: body, b: ringBody(k, w, { r0: r0 > 0 ? r0 + e : 0, r1: r1 - e, z0, z1 }).body });
  const past = (side: 0 | 1, a: number, b: number): [number, number] => (side === 0 ? [lo - b, lo - a] : [hi + a, hi + b]);
  const known: (boolean | undefined)[] = [undefined, undefined];
  const free = (side: 0 | 1) => (known[side] ??= !material(beyond, ...past(side, e, 1.5 * P)) && !material(band, ...past(side, P, 1.5 * P)));
  const offset = ask.offset ?? 0;
  if (offset > 0 && offset >= hi - lo - e) throw new RangeError(`the thread's offset (${show(offset)} mm) is as long as the face (${show(hi - lo)} mm) or longer: it leaves nothing to thread`);
  const side = (): 0 | 1 => {
    if (ask.from !== undefined) {
      const near = Math.abs(ask.from - lo) - Math.abs(hi - ask.from);
      if (Math.abs(near) <= 1e-9 * (hi - lo)) throw new RangeError("`from` is as near one end of the face as the other");
      return near < 0 ? 0 : 1;
    }
    if (free(0) !== free(1)) return free(0) ? 0 : 1;
    throw new RangeError(`${free(0) ? "both ends of the face are free" : "material goes on past both ends of the face"}: say which end the thread starts from (\`from\`, a point near that end)`);
  };
  let a = lo, b = hi;
  if (ask.span) {
    if (ask.span[0] > lo + e) a = ask.span[0];
    if (ask.span[1] < hi - e) b = ask.span[1];
  } else if (offset > 0 || (ask.length !== undefined && ask.length < hi - lo - e)) {
    const s = side(), l = ask.length ?? Infinity;
    if (s === 0) [a, b] = [lo + offset, lo + offset + l >= hi - e ? hi : lo + offset + l];
    else [a, b] = [hi - offset - l <= lo + e ? lo : hi - offset - l, hi - offset];
  }
  const kind = (s: 0 | 1): ThreadEnd => {
    const inside = s === 0 ? a - lo : hi - b;
    if (!ask.modeled || !(inside < P / 2)) return "inside";
    if (free(s)) return inside < e ? "free" : "inside";
    const run: [number, number] = s === 0 ? [lo + e, lo + P] : [hi - P, hi - e];
    return inside < e && (!w.internal || ask.toBottom) && !material(beyond, ...run) ? "shoulder" : "closed";
  };
  return { start: a, end: b, ends: [kind(0), kind(1)] };
}

/** Why the groove would cut through the wall it runs in, by the radius of the round face behind it; or null. */
export function wallCutThrough(surfaces: readonly FaceSurface[], w: ThreadWall, g: ThreadGroove, plan: ThreadPlan, designation: string): string | null {
  for (const s of surfaces) {
    if (s.kind !== "cylinder" || s.convex !== w.internal) continue;
    if (!(w.internal ? w.radius < s.radius && s.radius < g.rootR + 1e-6 : g.rootR - 1e-6 < s.radius && s.radius < w.radius)) continue;
    const at = spanOn(s, w.origin, w.axis, s.radius, 1e-5);
    if (!at || Math.min(at[1], plan.end) - Math.max(at[0], plan.start) <= 1e-4) continue;
    return w.internal
      ? `the groove of a modelled ${designation} thread reaches out to ${show(2 * g.rootR)} mm across, past this body's outside of ${show(2 * s.radius)} mm, so it would cut through the wall: make the body more than ${show(2 * g.rootR)} mm across here`
      : `the groove of a modelled ${designation} thread reaches in to ${show(2 * g.rootR)} mm across, inside this body's ${show(2 * s.radius)} mm bore, so it would cut through the wall: make the bore less than ${show(2 * g.rootR)} mm across here`;
  }
  return null;
}

/** Within this of the thread's size a wall is left as it is (upstream AT_SIZE). */
const AT_SIZE_MM = 1e-6;

/** The target with the wall set to the groove's crest radius: a shaft turned down or a hole bored out by a ring, or filled
 *  in by one. The new wall keeps the old one's role `wallRole`; `own` names the ring's other faces. */
export function sizedWall(k: Kernel, target: RoledBody, w: ThreadWall, g: ThreadGroove, plan: ThreadPlan, wallRole: string, own: (role: string) => string, designation: string): RoledBody {
  if (Math.abs(w.radius - g.crestR) <= AT_SIZE_MM) return target;
  const P = g.pitch, fills = w.internal ? g.crestR < w.radius : g.crestR > w.radius;
  const place = w.internal ? "hole" : "shaft", which = w.internal ? "minor" : "major";
  if (fills && !w.whole) {
    throw new RangeError(`a modelled thread sets its face to the thread's size first, and this ${show(2 * w.radius)} mm ${place} can't be filled to ${show(2 * g.crestR)} mm, the ${designation} thread's ${which} diameter: its wall is open (a slot, a cross hole or a slanted end); make the ${place} ${show(2 * g.crestR)} mm where it is made, or make the thread cosmetic`);
  }
  // A filling ring overlaps the material behind the wall; a cutting one goes on past a free end, over a chamfer there.
  const over = 0.1 * P, past = (s: 0 | 1) => (!fills && plan.ends[s] === "free" ? P : 0);
  const [r0, r1] = w.internal ? (fills ? [g.crestR, w.radius + over] : [Math.max(0, w.radius - over), g.crestR]) : fills ? [w.radius - over, g.crestR] : [g.crestR, w.radius + over];
  const ring = ringBody(k, w, { r0, r1, z0: w.start - past(0), z1: w.end + past(1) });
  const wall = w.internal === fills ? "inside" : "outside";
  // A ring that fills a hole or turns a shaft down leaves its inner wall on the part, the others their outer one.
  const made = k.take({ op: "boolean", operation: fills ? "join" : "cut", target, tools: [{ body: ring.body, faceRoles: ring.roles.map((r) => (r === wall ? wallRole : own(`sized:${r}`))) }] });
  // By volume, not by the number of solids: a body may stand in several pieces before the thread. The ring moves no more
  // than what lies between the two radii, and one that fills a whole wall no less.
  const between = Math.PI * Math.abs(g.crestR ** 2 - w.radius ** 2), before = k.take({ op: "measure", body: target.body }).volume_mm3 ?? 0;
  const moved = made.body ? ((k.take({ op: "measure", body: made.body }).volume_mm3 ?? 0) - before) * (fills ? 1 : -1) : 0;
  const most = between * (w.end - w.start + past(0) + past(1)), off = 1e-3 * most + 1e-6 * before;
  if (!made.body || moved <= 0 || moved > most + off || (fills && moved < most - off)) throw new RangeError(`the kernel could not set this ${show(2 * w.radius)} mm ${place} to ${show(2 * g.crestR)} mm, the ${designation} thread's ${which} diameter; make it that size where it is made, or make the thread cosmetic`);
  const faceRoles: string[] = [];
  for (const f of made.topology.faces) faceRoles[f.index] = f.role;
  return { body: made.body, faceRoles };
}

/** Where along the axis a planned thread's groove starts and ends, and its turns, counted at the pitch: a thread of
 *  several starts has as many turns of groove. The turns times the starts are limited, since the boolean's time goes with
 *  them. A RangeError refuses. */
export function threadRun(w: ThreadWall, g: ThreadGroove, plan: ThreadPlan, starts: number): { from: number; to: number; turns: number } {
  const P = g.pitch, { half } = grooveSection(g);
  const at = (s: 0 | 1): number => {
    const inward = s === 0 ? 1 : -1, wall = s === 0 ? w.start : w.end, own = s === 0 ? plan.start : plan.end;
    switch (plan.ends[s]) {
      case "free": return own - inward * P;
      case "closed": return s === 0 ? Math.max(own, wall + half) : Math.min(own, wall - half);
      case "shoulder": return wall - inward * (half + 0.1 * P);
      case "inside": return own;
    }
  };
  const from = at(0), to = at(1), turns = (to - from) / P;
  if (!(turns > 1e-3)) throw new RangeError(`the thread is too short to model between the shoulders: its groove needs ${show(half)} mm clear of each`);
  const most = MAX_CUT_TURNS / starts;
  if (turns > most) throw new RangeError(`a modelled thread ${starts > 1 ? `of ${starts} starts ` : ""}is limited to ${show(most)} turns (${show(most * P)} mm at this pitch); make it shorter${starts > 1 ? ", with fewer starts," : ""} or use a cosmetic one`);
  return { from, to, turns };
}

/** The tools that cut a planned thread into a wall at the groove's crest radius, and the volume they take from it when
 *  nothing opens in it, with `runOff`, the most it takes past the free ends (a countersink or a chamfer there leaves
 *  material beside the groove's run into the air). `own` names their faces: `root`, `lower` and `upper` (toward the
 *  wall's start and end), a turn after the first `#2` and on, a thread of several starts `start<n>:` before each. A
 *  RangeError refuses. */
export function threadTools(k: Kernel, w: ThreadWall, g: ThreadGroove, plan: ThreadPlan, starts: number, hand: "right" | "left", own: (role: string) => string): { tools: RoledBody[]; volume: number; runOff: number; turns: number } {
  const P = g.pitch, lead = P * starts, { loop, open } = grooveSection(g);
  const { from: s0, to: s1, turns: total } = threadRun(w, g, plan, starts);
  const frame = wallFrame(w), start = w.across ?? frame.xDir, dir = hand === "left" ? scale(w.axis, -1) : w.axis, base = add(w.origin, w.axis, s0);
  const tools: RoledBody[] = [];
  for (let j = 0; j < starts; j++) {
    const a = (2 * Math.PI * j) / starts, x = add(scale(start, Math.cos(a)), cross(w.axis, start), Math.sin(a));
    const made = k.take({ op: "screwSweep", section: loop, frame: { origin: base, xDir: x, yDir: w.axis, normal: cross(x, w.axis) }, axis: { origin: base, direction: dir }, pitch: hand === "left" ? -lead : lead, turns: (s1 - s0) / lead });
    const roles: string[] = [];
    for (const f of made.topology.faces) roles[f.index] = own(`${starts > 1 ? `start${j + 1}:` : ""}${f.role.replace(/^side:/, "")}`);
    let tool: RoledBody = { body: made.body, faceRoles: roles };
    if (plan.ends.includes("shoulder")) {
      // What runs past a shoulder's plane is taken off, so that the cut leaves the shoulder whole.
      const reach = Math.max(open, g.rootR) + P;
      const slab = ringBody(k, w, { r0: 0, r1: reach, z0: plan.ends[0] === "shoulder" ? w.start : s0 - 2 * P, z1: plan.ends[1] === "shoulder" ? w.end : s1 + 2 * P });
      const kept = k.take({ op: "boolean", operation: "intersect", target: tool, tools: [{ body: slab.body, faceRoles: slab.roles.map((r) => own(`shoulder:${r}`)) }] });
      if (!kept.body) throw new KernelFailure("thread", "the groove could not be cut down to the shoulder", `${show(total)} turns`);
      const names: string[] = [];
      for (const f of kept.topology.faces) names[f.index] = f.role;
      tool = { body: kept.body, faceRoles: names };
    }
    tools.push(tool);
  }
  const cutTo = (s: 0 | 1) => (plan.ends[s] === "free" || plan.ends[s] === "shoulder" ? (s === 0 ? w.start : w.end) : s === 0 ? s0 : s1);
  const turn = grooveVolume(g);
  return { tools, volume: (turn * (cutTo(1) - cutTo(0))) / P, runOff: turn * plan.ends.filter((e) => e === "free").length, turns: total };
}

/** Whether a cut took what the grooves should take: no more than their volume and their run off free ends, and, from
 *  walls nothing opens in, no less than all of it but what chamfered ends had taken already. */
export function threadCutPlausible(removed: number, grooves: readonly { readonly volume: number; readonly runOff: number; readonly turns: number; readonly whole: boolean }[]): boolean {
  const most = grooves.reduce((v, g) => v + g.volume + g.runOff, 0);
  const least = grooves.reduce((v, g) => v + (g.whole ? Math.max(0, g.volume * (1 - 2 / Math.max(g.turns, 1e-9))) : 0), 0);
  return removed > 0 && removed <= most * (1 + 1e-3) && removed >= least * (1 - 1e-3);
}
