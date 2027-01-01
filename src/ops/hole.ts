// Adapted from solidcraft crates/engine/src/cmd/features.rs (clearance_table, head_recess, hole_with, sketch_hole_points)
// and crates/engine/src/cmd/parts.rs (SHCS, BHCS, CSK, head_standard, cap_screw_head, countersunk_head) at
// b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Pure domain logic for solid.hole (no kernel calls): ISO 273 clearance table (with 48d0772cae's sizes),
// ISO 4762 / ISO 7380-1 / ISO 10642 screw head tables, hole parameter resolution and validation, revolved tool
// half-section geometry, sketch hole-site selection, and the recorded cosmetic ThreadInfo shape.

import type { Frame, ProfileLoop, ProfileSegment, Vec2, Vec3 } from "../kernel/types.js";
import { MIN_LENGTH_MM } from "../kernel/types.js";
import { cross, normalize } from "../geom/vec3.js";
import { referenceLinks } from "../sketch/link.js";
import { MODEL_RANGE_MM, type SketchModel } from "../sketch/model.js";
import {
  checkTapDrill,
  checkTappedClass,
  checkThreadSeries,
  parseTappedThread,
  seriesNamed,
  spellThread,
  unknownSeriesMessage,
  type ParsedThread,
  type ThreadSeriesKey,
} from "./threads.js";

/** Minimum drill tip and countersink included angle (degrees; upstream MIN_TIP_ANGLE_DEG / MIN_ANGLE_DEG). */
export const MIN_HOLE_ANGLE_DEG = 0.115;

/** Default room left each side of a screw head and below it (mm; upstream HEAD_GAP_MM). */
export const HEAD_GAP_MM = 0.5;

/** Default drill tip angle for `type: "drilled"` (degrees). */
export const DEFAULT_TIP_ANGLE_DEG = 118;

/** Default countersink included angle (degrees). */
export const DEFAULT_CS_ANGLE_DEG = 90;

export type ClearanceFit = "close" | "normal" | "loose";
export type HoleType = "simple" | "drilled" | "counterbore" | "countersink";
export type ScrewHeadStandard = "ISO 4762" | "ISO 7380-1" | "ISO 10642";

/** ISO 273 clearance hole diameters (mm) for metric bolts M1.6 to M64: [nominal, close, normal, loose]. */
const ISO_273_TABLE: readonly (readonly [number, number, number, number])[] = [
  [1.6, 1.7, 1.8, 2.0],
  [2.0, 2.2, 2.4, 2.6],
  [2.5, 2.7, 2.9, 3.1],
  [3.0, 3.2, 3.4, 3.6],
  [3.5, 3.7, 3.9, 4.2],
  [4.0, 4.3, 4.5, 4.8],
  [4.5, 4.8, 5.0, 5.3],
  [5.0, 5.3, 5.5, 5.8],
  [6.0, 6.4, 6.6, 7.0],
  [8.0, 8.4, 9.0, 10.0],
  [10.0, 10.5, 11.0, 12.0],
  [12.0, 13.0, 13.5, 14.5],
  [14.0, 15.0, 15.5, 16.5],
  [16.0, 17.0, 17.5, 18.5],
  [18.0, 19.0, 20.0, 21.0],
  [20.0, 21.0, 22.0, 24.0],
  [22.0, 23.0, 24.0, 26.0],
  [24.0, 25.0, 26.0, 28.0],
  [27.0, 28.0, 30.0, 32.0],
  [30.0, 31.0, 33.0, 35.0],
  [33.0, 34.0, 36.0, 38.0],
  [36.0, 37.0, 39.0, 42.0],
  [39.0, 40.0, 42.0, 45.0],
  [42.0, 43.0, 45.0, 48.0],
  [45.0, 46.0, 48.0, 52.0],
  [48.0, 50.0, 52.0, 56.0],
  [52.0, 54.0, 56.0, 62.0],
  [56.0, 58.0, 62.0, 66.0],
  [60.0, 62.0, 66.0, 70.0],
  [64.0, 66.0, 70.0, 74.0],
];

/** ISO 4762 socket head cap screw: [size, head diameter dk, head height k]. */
const SHCS_HEADS: readonly (readonly [string, number, number])[] = [
  ["M2", 3.8, 2.0],
  ["M2.5", 4.5, 2.5],
  ["M3", 5.5, 3.0],
  ["M4", 7.0, 4.0],
  ["M5", 8.5, 5.0],
  ["M6", 10.0, 6.0],
  ["M8", 13.0, 8.0],
  ["M10", 16.0, 10.0],
  ["M12", 18.0, 12.0],
  ["M14", 21.0, 14.0],
  ["M16", 24.0, 16.0],
  ["M20", 30.0, 20.0],
  ["M24", 36.0, 24.0],
  ["M30", 45.0, 30.0],
];

/** ISO 7380-1 button head cap screw (with common M2, M2.5 sizes): [size, head diameter dk, head height k]. */
const BHCS_HEADS: readonly (readonly [string, number, number])[] = [
  ["M2", 3.5, 1.3],
  ["M2.5", 4.5, 1.5],
  ["M3", 5.7, 1.65],
  ["M4", 7.6, 2.2],
  ["M5", 9.5, 2.75],
  ["M6", 10.5, 3.3],
  ["M8", 14.0, 4.4],
  ["M10", 17.5, 5.5],
  ["M12", 21.0, 6.6],
  ["M16", 28.0, 8.8],
];

/** ISO 10642 countersunk socket screw (90° cone): [size, theoretical head diameter dk]. */
const CSK_HEADS: readonly (readonly [string, number])[] = [
  ["M2", 4.7],
  ["M2.5", 5.88],
  ["M3", 6.72],
  ["M4", 8.96],
  ["M5", 11.2],
  ["M6", 13.44],
  ["M8", 17.92],
  ["M10", 22.4],
  ["M12", 26.88],
  ["M14", 30.8],
  ["M16", 33.6],
  ["M20", 40.32],
];

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** All metric bolt sizes ISO 273 lists (`M1.6` to `M64`), for the Hole dialog dropdown. */
export function clearanceSizes(): string[] {
  return ISO_273_TABLE.map(([d]) => `M${d}`);
}

/** Normalize a metric bolt size string (`M4`, `m4`, `4`, `M4x0.7`) to its nominal number, or null. */
function parseMetricNominal(size: string): number | null {
  const s = size.trim().replace(/^[Mm]/, "");
  const head = s.split(/[xX×]/)[0]?.trim();
  if (!head || !/^\d+(?:\.\d+)?$/.test(head)) return null;
  const d = Number(head);
  return Number.isFinite(d) && d > 0 ? d : null;
}

/** Canonical metric size key (`M4`, `M2.5`), or trimmed input if not numeric. */
function metricSizeKey(size: string): string {
  const d = parseMetricNominal(size);
  return d !== null ? `M${d}` : size.trim();
}

/** Normalize an ISO 273 fit word (`close|normal|loose|fine|medium|coarse`, any case), or null. */
export function normalizeFit(fit: string): ClearanceFit | null {
  switch (fit.trim().toLowerCase()) {
    case "close":
    case "fine":
      return "close";
    case "normal":
    case "medium":
      return "normal";
    case "loose":
    case "coarse":
      return "loose";
    default:
      return null;
  }
}

/** ISO 273 clearance hole diameter (mm) for a metric bolt size and fit, or null outside the table. */
export function clearanceDiameter(size: string, fit = "normal"): number | null {
  const d = parseMetricNominal(size);
  if (d === null) return null;
  const row = ISO_273_TABLE.find(([n]) => Math.abs(n - d) < 1e-9);
  if (!row) return null;
  const f = normalizeFit(fit);
  if (!f) return null;
  return f === "close" ? row[1] : f === "normal" ? row[2] : row[3];
}

/** Canonical ISO 273 size name (`M4`) for any valid clearance size, or null. */
export function clearanceSizeName(size: string): string | null {
  const d = parseMetricNominal(size);
  if (d === null) return null;
  const row = ISO_273_TABLE.find(([n]) => Math.abs(n - d) < 1e-9);
  return row ? `M${row[0]}` : null;
}

/** Canonical screw head standard (`ISO 4762`, `ISO 7380-1`, `ISO 10642`) from standard or family name, or null. */
export function headStandard(head: string): ScrewHeadStandard | null {
  const h = head.trim().toLowerCase();
  if (h === "iso 4762" || h === "socket_head_cap_screw") return "ISO 4762";
  if (h === "iso 7380-1" || h === "button_head_cap_screw") return "ISO 7380-1";
  if (h === "iso 10642" || h === "countersunk_socket_screw") return "ISO 10642";
  return null;
}

/** Head dimensions for a cap screw (ISO 4762 or ISO 7380-1) or countersunk screw (ISO 10642). */
export function screwHeadDimensions(
  head: string,
  size: string,
): { ok: true; kind: "counterbore"; standard: "ISO 4762" | "ISO 7380-1"; dk: number; k: number }
  | { ok: true; kind: "countersink"; standard: "ISO 10642"; dk: number }
  | { ok: false; error: string } {
  const std = headStandard(head);
  if (!std) {
    return { ok: false, error: `no head standard \`${head.trim().slice(0, 40)}\`: ISO 4762 (socket head), ISO 7380-1 (button head) or ISO 10642 (countersunk head)` };
  }
  const key = metricSizeKey(size);
  if (std === "ISO 10642") {
    const row = CSK_HEADS.find(([s]) => s.toLowerCase() === key.toLowerCase());
    if (!row) return { ok: false, error: `no ISO 10642 head for \`${key}\`: M2 to M20` };
    return { ok: true, kind: "countersink", standard: std, dk: row[1] };
  }
  const table = std === "ISO 4762" ? SHCS_HEADS : BHCS_HEADS;
  const row = table.find(([s]) => s.toLowerCase() === key.toLowerCase());
  if (!row) {
    return { ok: false, error: `no ${std} head for \`${key}\`: ${table[0]![0]} to ${table[table.length - 1]![0]}` };
  }
  return { ok: true, kind: "counterbore", standard: std, dk: row[1], k: row[2] };
}

/** Default counterbore (diameter, depth) in mm for a cap screw head with `gap` (default 0.5 mm), or null. */
export function headCounterbore(standard: string, size: string, gap = HEAD_GAP_MM): readonly [number, number] | null {
  const r = screwHeadDimensions(standard, size);
  if (!r.ok || r.kind !== "counterbore") return null;
  return [round6(r.dk + 2 * gap), round6(r.k + gap)];
}

/** Default 90° countersink diameter in mm for a countersunk head with `gap` (default 0.5 mm), or null. */
export function headCountersink(standard: string, size: string, gap = HEAD_GAP_MM): number | null {
  const r = screwHeadDimensions(standard, size);
  if (!r.ok || r.kind !== "countersink") return null;
  return round6(r.dk + 2 * gap);
}

/** A thread recorded on a body (a tapped `solid.hole`, a `solid.thread`), carried in `State.threads`. */
export interface ThreadInfo {
  readonly step: string;
  readonly body: string;
  readonly maker: string;
  readonly designation: string;
  readonly size: string;
  readonly series: ThreadSeriesKey;
  readonly major_diameter: number;
  readonly pitch: number;
  /** Of the round wall the thread runs on (mm): a hole's drill, a shaft's own diameter. */
  readonly drill_diameter: number;
  /** In a hole; false: on a shaft. */
  readonly internal: boolean;
  readonly axis_point: Vec3;
  readonly axis: Vec3;
  /** Threaded portion along `axis` from `axis_point` (mm). */
  readonly start: number;
  readonly end: number;
  readonly class?: string;
  readonly hand: "right" | "left";
  /** Threads side by side; absent: one. */
  readonly starts?: number;
  /** Its groove is cut into the body; absent: cosmetic, the wall is left smooth. */
  readonly modeled?: true;
  /** No thread at all: a plain hole, kept for where it was drilled from (`axis`, into the material) and for which bolt.
   *  Replay carries it with its body as it carries a thread, and lists it apart (ReplayState.drilled). */
  readonly plain?: { readonly clearance?: ClearanceRecord };
}

/** Recorded clearance metadata on a clearance hole (for Edit Hole and part libraries). */
export interface ClearanceRecord {
  readonly size: string;
  readonly fit: ClearanceFit;
  readonly head?: ScrewHeadStandard;
}

/** Resolved geometric shape of a hole, ready to build its cutting tool. */
export type ResolvedHoleForm =
  | { readonly kind: "simple" }
  | { readonly kind: "drilled"; readonly tipAngle: number }
  | { readonly kind: "counterbore"; readonly cbDiameter: number; readonly cbDepth: number; readonly tipAngle?: number }
  | { readonly kind: "countersink"; readonly csDiameter: number; readonly csAngle: number; readonly headClearance: number; readonly tipAngle?: number };

export interface ResolvedHoleSizing {
  readonly diameter: number;
  readonly form: ResolvedHoleForm;
  readonly clearance?: ClearanceRecord;
  readonly thread?: {
    readonly parsed: ParsedThread;
    readonly spelled: string;
    readonly hand: "right" | "left";
    readonly threadClass?: string;
    readonly threadDepth?: number;
    /** The groove is cut into the bore, which is drilled at the thread's minor diameter. */
    readonly modeled?: true;
  };
}

/**
 * Resolve diameter, hole form (simple/drilled/counterbore/countersink), clearance/head recess, and tapped thread from
 * validated `solid.hole` params. Returns `{ pointer, expected, value }` on any domain mismatch (bad clearance size,
 * bad screw head, cb_diameter <= diameter, out-of-range tip/cs angle, bad thread or drill range).
 */
export function resolveHoleSizing(
  p: Readonly<Record<string, unknown>>,
): { ok: true; value: ResolvedHoleSizing } | { ok: false; pointer: string; expected: string; value: unknown } {
  const err = (pointer: string, expected: string, value: unknown) => ({ ok: false as const, pointer, expected, value });
  const hasDepth = p["depth"] !== undefined || p["to"] !== undefined;
  const optPosNum = (k: string): number | undefined | { bad: true } => {
    const v = p[k];
    if (v === undefined) return undefined;
    return typeof v === "number" && Number.isFinite(v) && v >= MIN_LENGTH_MM && v <= 1_000_000 ? v : { bad: true };
  };
  const optNonNegNum = (k: string): number | undefined | { bad: true } => {
    const v = p[k];
    if (v === undefined) return undefined;
    return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1_000_000 ? v : { bad: true };
  };
  const optStr = (k: string): string | undefined | { bad: true } => {
    const v = p[k];
    if (v === undefined) return undefined;
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : { bad: true };
  };

  // Validate primitive types and basic ranges for every sizing key up front so wrong types never silently coerce.
  for (const k of ["thread", "series", "thread_class", "clearance", "fit", "head"] as const) {
    if (p[k] !== undefined && (typeof p[k] !== "string" || !(p[k] as string).trim())) {
      return err(`/${k}`, `a non-empty string`, p[k]);
    }
  }
  if (p["hand"] !== undefined && p["hand"] !== "right" && p["hand"] !== "left") {
    return err("/hand", "right or left", p["hand"]);
  }
  if (p["modeled"] !== undefined && typeof p["modeled"] !== "boolean") {
    return err("/modeled", "true or false", p["modeled"]);
  }
  if (p["type"] !== undefined && p["type"] !== "simple" && p["type"] !== "drilled" && p["type"] !== "counterbore" && p["type"] !== "countersink") {
    return err("/type", "simple, drilled, counterbore or countersink", p["type"]);
  }
  for (const k of ["diameter", "cb_diameter", "cb_depth", "cs_diameter", "thread_depth"] as const) {
    const v = optPosNum(k);
    if (typeof v === "object") return err(`/${k}`, `a positive length in mm (${MIN_LENGTH_MM} to 1000000)`, p[k]);
  }
  for (const k of ["head_gap", "head_clearance"] as const) {
    const v = optNonNegNum(k);
    if (typeof v === "object") return err(`/${k}`, "a non-negative length in mm", p[k]);
  }
  if (p["tip_angle"] !== undefined && !(typeof p["tip_angle"] === "number" && Number.isFinite(p["tip_angle"]))) {
    return err("/tip_angle", `an angle in degrees (> ${MIN_HOLE_ANGLE_DEG} to 180)`, p["tip_angle"]);
  }
  if (p["cs_angle"] !== undefined && !(typeof p["cs_angle"] === "number" && Number.isFinite(p["cs_angle"]))) {
    return err("/cs_angle", `an angle in degrees (> ${MIN_HOLE_ANGLE_DEG} and < 180)`, p["cs_angle"]);
  }

  // 1. Tapped thread (if given)
  const rawThread = (optStr("thread") as string | undefined) ?? "";
  let parsedThread: ParsedThread | null = null;
  let threadClass: string | undefined;
  const hand: "right" | "left" = p["hand"] === "left" ? "left" : "right";
  const threadDepth = typeof p["thread_depth"] === "number" ? p["thread_depth"] : undefined;

  if (p["series"] !== undefined && !rawThread) {
    return err("/series", "`series` needs `thread` (the tapped hole's size)", p["series"]);
  }
  if (p["hand"] !== undefined && !rawThread) {
    return err("/hand", "`hand` needs `thread` (a tapped hole)", p["hand"]);
  }
  if (p["thread_class"] !== undefined && !rawThread) {
    return err("/thread_class", "`thread_class` needs `thread` (a tapped hole)", p["thread_class"]);
  }
  if (threadDepth !== undefined && !rawThread) {
    return err("/thread_depth", "`thread_depth` requires `thread` (a tapped hole)", p["thread_depth"]);
  }
  const modeled = p["modeled"] === true;
  if (modeled && !rawThread) return err("/modeled", "`modeled` needs `thread` (a tapped hole)", true);
  if (modeled && p["thread_class"] !== undefined) {
    return err("/thread_class", "absent with modeled: true: a modelled thread is cut at the thread's basic size (sizing it to the middle of a class is not ported yet); a cosmetic one keeps its class", p["thread_class"]);
  }

  if (rawThread) {
    const parsed = parseTappedThread(rawThread);
    if (!parsed.ok) return err("/thread", parsed.error, p["thread"]);
    parsedThread = parsed.thread;
    if (typeof p["series"] === "string" && p["series"].trim()) {
      const asked = seriesNamed(p["series"]);
      if (!asked) return err("/series", unknownSeriesMessage(p["series"]), p["series"]);
      const mismatch = checkThreadSeries(parsedThread, asked, rawThread);
      if (mismatch) return err("/series", mismatch, p["series"]);
    }
    if (typeof p["thread_class"] === "string" && p["thread_class"].trim()) {
      const cls = p["thread_class"].trim();
      const clsErr = checkTappedClass(parsedThread, cls);
      if (clsErr) return err("/thread_class", clsErr, p["thread_class"]);
      threadClass = cls;
    }
  }

  // 2. Clearance & screw head (if given)
  const rawClearance = typeof p["clearance"] === "string" ? p["clearance"].trim() : "";
  const rawFit = typeof p["fit"] === "string" ? p["fit"].trim() : "";
  let clearanceDia: number | null = null;
  let clearanceRec: ClearanceRecord | undefined;
  if (rawFit && !rawClearance) {
    return err("/fit", "`fit` needs `clearance` (a metric bolt size, M1.6 to M64)", p["fit"]);
  }
  if (rawClearance) {
    const fit = rawFit ? normalizeFit(rawFit) : "normal";
    if (!fit) return err("/fit", "`fit` must be close, normal or loose", p["fit"]);
    const d = clearanceDiameter(rawClearance, fit);
    if (d === null) return err("/clearance", `no clearance hole for \`${rawClearance}\` (${fit} fit): M1.6 to M64`, p["clearance"]);
    clearanceDia = d;
    if (!parsedThread) {
      clearanceRec = { size: clearanceSizeName(rawClearance)!, fit };
    }
  }

  // Screw head recess
  const rawHead = typeof p["head"] === "string" ? p["head"].trim() : "";
  let headRecess: { kind: "counterbore"; standard: "ISO 4762" | "ISO 7380-1"; cbDiameter: number; cbDepth: number }
    | { kind: "countersink"; standard: "ISO 10642"; csDiameter: number }
    | null = null;
  if (p["head_gap"] !== undefined && !rawHead) {
    return err("/head_gap", "`head_gap` needs `head` (ISO 4762, ISO 7380-1 or ISO 10642)", p["head_gap"]);
  }
  if (rawHead) {
    if (!rawClearance) return err("/head", "`head` needs `clearance`, the screw size the head belongs to (e.g. \"M4\")", p["head"]);
    const dim = screwHeadDimensions(rawHead, rawClearance);
    if (!dim.ok) return err("/head", dim.error, p["head"]);
    const gap = typeof p["head_gap"] === "number" ? p["head_gap"] : HEAD_GAP_MM;
    if (!(gap >= 0 && gap <= dim.dk)) {
      return err("/head_gap", `\`head_gap\` must be 0 to ${dim.dk} mm (the head's diameter), not ${gap}`, gap);
    }
    headRecess = dim.kind === "counterbore"
      ? { kind: "counterbore", standard: dim.standard, cbDiameter: round6(dim.dk + 2 * gap), cbDepth: round6(dim.k + gap) }
      : { kind: "countersink", standard: dim.standard, csDiameter: round6(dim.dk + 2 * gap) };
    if (clearanceRec) clearanceRec = { ...clearanceRec, head: dim.standard };
  }

  // 3. Bore diameter
  const explicitDia = typeof p["diameter"] === "number" ? p["diameter"] : undefined;
  let diameter: number;
  if (explicitDia !== undefined) diameter = explicitDia;
  else if (clearanceDia !== null) diameter = clearanceDia;
  else if (parsedThread) diameter = parsedThread.tapDrill;
  else return err("/", "needs `diameter`, `thread` (a tapped hole) or `clearance` (a bolt size)", p);

  if (!(Number.isFinite(diameter) && diameter >= MIN_LENGTH_MM && diameter <= MODEL_RANGE_MM)) {
    return err(
      explicitDia !== undefined ? "/diameter" : parsedThread ? "/thread" : "/clearance",
      `hole diameter must be ${MIN_LENGTH_MM} to ${MODEL_RANGE_MM} mm, not ${diameter}`,
      diameter,
    );
  }

  // If a tapped hole was given an explicit diameter (or clearance), verify the drill is within the thread's range.
  if (parsedThread && (explicitDia !== undefined || clearanceDia !== null)) {
    const drillErr = checkTapDrill(parsedThread, diameter, threadClass);
    if (drillErr) return err(explicitDia !== undefined ? "/diameter" : "/clearance", drillErr, diameter);
  }
  // A modelled thread sets its hole to the thread's minor diameter, whatever drill was asked (upstream sized_face).
  if (parsedThread && modeled) diameter = parsedThread.minorInternal;

  // 4. Tip angle
  const tipAngle = typeof p["tip_angle"] === "number" ? p["tip_angle"] : undefined;
  if (tipAngle !== undefined && !(tipAngle > MIN_HOLE_ANGLE_DEG && tipAngle <= 180)) {
    return err("/tip_angle", `the drill tip angle must be more than ${MIN_HOLE_ANGLE_DEG}° and at most 180°, not ${round6(tipAngle)}°`, tipAngle);
  }

  // 5. Hole type & recess dimensions
  const rawType = typeof p["type"] === "string" ? p["type"] : undefined;
  if (headRecess && rawType !== undefined && rawType !== headRecess.kind) {
    return err(
      "/type",
      `this \`head\` needs \`type: ${headRecess.kind}\` (the default with it): a cap screw's head sits in a counterbore, a countersunk head (ISO 10642) in a countersink`,
      rawType,
    );
  }
  const holeType: HoleType = (rawType as HoleType | undefined) ?? (headRecess ? headRecess.kind : "simple");

  if (p["head_clearance"] !== undefined && holeType !== "countersink") {
    return err("/head_clearance", "head_clearance needs type: countersink", p["head_clearance"]);
  }
  if ((p["cb_diameter"] !== undefined || p["cb_depth"] !== undefined) && holeType !== "counterbore") {
    return err(p["cb_diameter"] !== undefined ? "/cb_diameter" : "/cb_depth", "cb_diameter and cb_depth need type: counterbore", p["cb_diameter"] ?? p["cb_depth"]);
  }
  if ((p["cs_diameter"] !== undefined || p["cs_angle"] !== undefined) && holeType !== "countersink") {
    return err(p["cs_diameter"] !== undefined ? "/cs_diameter" : "/cs_angle", "cs_diameter and cs_angle need type: countersink", p["cs_diameter"] ?? p["cs_angle"]);
  }

  const depth = typeof p["depth"] === "number" ? p["depth"] : undefined;
  let form: ResolvedHoleForm;
  switch (holeType) {
    case "simple":
      form = tipAngle !== undefined && hasDepth ? { kind: "drilled", tipAngle } : { kind: "simple" };
      break;
    case "drilled":
      form = { kind: "drilled", tipAngle: tipAngle ?? DEFAULT_TIP_ANGLE_DEG };
      break;
    case "counterbore": {
      const cbDiameter = typeof p["cb_diameter"] === "number" ? p["cb_diameter"] : headRecess?.kind === "counterbore" ? headRecess.cbDiameter : undefined;
      const cbDepth = typeof p["cb_depth"] === "number" ? p["cb_depth"] : headRecess?.kind === "counterbore" ? headRecess.cbDepth : undefined;
      if (cbDiameter === undefined) return err("/cb_diameter", "counterbore needs `cb_diameter` (or `head` with `clearance`)", p["cb_diameter"]);
      if (cbDepth === undefined) return err("/cb_depth", "counterbore needs `cb_depth` (or `head` with `clearance`)", p["cb_depth"]);
      if (!(cbDiameter > diameter)) {
        return err("/cb_diameter", `the counterbore must be wider than the hole: its ${round6(cbDiameter)} mm diameter is not wider than the hole's ${round6(diameter)} mm`, cbDiameter);
      }
      // A through hole's counterbore as deep as the part leaves a hole of its own width (upstream #33664).
      if (depth !== undefined && !(cbDepth < depth)) return err("/cb_depth", counterboreTooDeep(cbDepth, depth), cbDepth);
      form = { kind: "counterbore", cbDiameter, cbDepth, ...(tipAngle !== undefined ? { tipAngle } : {}) };
      break;
    }
    case "countersink": {
      const csDiameter = typeof p["cs_diameter"] === "number" ? p["cs_diameter"] : headRecess?.kind === "countersink" ? headRecess.csDiameter : undefined;
      if (csDiameter === undefined) return err("/cs_diameter", "countersink needs `cs_diameter` (or `head: \"ISO 10642\"` with `clearance`)", p["cs_diameter"]);
      const csAngle = typeof p["cs_angle"] === "number" ? p["cs_angle"] : DEFAULT_CS_ANGLE_DEG;
      if (!(csAngle > MIN_HOLE_ANGLE_DEG && csAngle < 180)) {
        return err("/cs_angle", `the countersink angle must be more than ${MIN_HOLE_ANGLE_DEG}° and less than 180°, not ${round6(csAngle)}°`, csAngle);
      }
      // Upstream countersink_cuts (#33664): one as wide as the hole, to rounding, cuts nothing beside it.
      if (!(csDiameter >= diameter * (1 - HOLE_ROUNDING))) {
        return err("/cs_diameter", `the countersink must be at least as wide as the hole: its ${round6(csDiameter)} mm diameter is narrower than the hole's ${round6(diameter)} mm`, csDiameter);
      }
      const headClearance = typeof p["head_clearance"] === "number" ? p["head_clearance"] : 0;
      if (headClearance > 0 && depth !== undefined && !(headClearance < depth)) {
        return err("/head_clearance", "the countersink head clearance must be shallower than the hole", headClearance);
      }
      form = csDiameter > diameter * (1 + HOLE_ROUNDING)
        ? { kind: "countersink", csDiameter, csAngle, headClearance, ...(tipAngle !== undefined ? { tipAngle } : {}) }
        : tipAngle !== undefined && hasDepth ? { kind: "drilled", tipAngle } : { kind: "simple" };
      break;
    }
  }

  return {
    ok: true,
    value: {
      diameter,
      form,
      ...(clearanceRec ? { clearance: clearanceRec } : {}),
      ...(parsedThread
        ? {
            thread: {
              parsed: parsedThread,
              spelled: spellThread(parsedThread.designation, threadClass, hand),
              hand,
              ...(threadClass ? { threadClass } : {}),
              ...(threadDepth !== undefined ? { threadDepth } : {}),
              ...(modeled ? { modeled: true as const } : {}),
            },
          }
        : {}),
    },
  };
}

/** How far two lengths of a hole may differ, relative to their size, and still be the same length (upstream). */
const HOLE_ROUNDING = 1e-9;

/** The refusal of a counterbore that reaches the end of a hole `depth` mm deep (upstream #34992). */
export function counterboreTooDeep(cbDepth: number, depth: number): string {
  return `the counterbore must be shallower than the hole's ${round6(depth)} mm depth: its ${round6(cbDepth)} mm depth reaches the end of it`;
}

/**
 * Depth of the entry recess along the hole axis (where the useful cylindrical bore wall starts):
 * 0 for simple/drilled, `cbDepth` for counterbore, `headClearance + (csDiameter - diameter) / (2 * tan(csAngle / 2))`
 * for countersink.
 */
export function holeRecessDepth(diameter: number, form: ResolvedHoleForm): number {
  switch (form.kind) {
    case "simple":
    case "drilled":
      return 0;
    case "counterbore":
      return form.cbDepth;
    case "countersink":
      return form.headClearance + (form.csDiameter - diameter) / (2 * Math.tan((form.csAngle * Math.PI) / 360));
  }
}

/**
 * Build a revolve frame at `spot` with its `yDir` pointing out of the entry face (`-dir`) and `xDir` perpendicular
 * to the axis. Revolving the half-section in `(r, y)` about `(0, 0) -> (0, 1)` by 360° creates the cutting solid.
 */
export function holeRevolveFrame(spot: Vec3, dir: Vec3): Frame {
  const up: Vec3 = [-dir[0], -dir[1], -dir[2]];
  const ref: Vec3 = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const xDir = normalize(cross(ref, up));
  const normal = normalize(cross(xDir, up));
  return { origin: spot, xDir, yDir: up, normal };
}

/**
 * Build the closed half-section `ProfileLoop` in `(r, y)` coordinates (`r >= 0`, `y = 0` at the entry face,
 * `y = +top` above the face, `y = -depth` at the shoulder/bottom) for `the kernel's revolve`.
 *
 * Face roles produced by `revolve` (after stripping `side:`):
 * - `bore`: cylindrical hole wall
 * - `floor`: flat bottom (blind simple/flat-bottomed holes)
 * - `tip`: conical drill point (blind holes with `tipAngle < 180`)
 * - `cbore` / `cbore:floor`: counterbore cylinder wall and annular floor
 * - `csink` / `csink:wall`: countersink cone and optional cylindrical head-clearance wall
 * - `top`: cap above the entry face (cut away on flat entries)
 */
export function holeToolSection(
  diameter: number,
  depth: number,
  top: number,
  form: ResolvedHoleForm,
  isBlind: boolean,
): ProfileLoop {
  const r = diameter / 2;
  const bottom = -depth;
  const tipAngle = form.kind === "simple" ? undefined : form.tipAngle;
  const hasTip = isBlind && tipAngle !== undefined && tipAngle > MIN_HOLE_ANGLE_DEG && tipAngle < 180 - 1e-6;
  const tipH = hasTip ? r / Math.tan((tipAngle! * Math.PI) / 360) : 0;

  const segs: ProfileSegment[] = [];
  const line = (from: Vec2, to: Vec2, curveId: string) => {
    if (Math.hypot(to[0] - from[0], to[1] - from[1]) >= MIN_LENGTH_MM * 0.1) {
      segs.push({ kind: "line", from, to, curveId });
    }
  };

  // Start at the lowest point on the axis.
  const start: Vec2 = [0, bottom - tipH];
  let cur: Vec2 = start;

  if (form.kind === "countersink") {
    const rc = form.csDiameter / 2;
    const halfRad = (form.csAngle * Math.PI) / 360;
    const hc = form.headClearance;
    const zRim = -hc;
    const coneH = (rc - r) / Math.tan(halfRad);
    const zConeEnd = zRim - coneH;

    if (zConeEnd > bottom + 1e-9) {
      // Cone meets cylindrical bore above the hole bottom (the normal case).
      line(cur, [r, bottom], hasTip ? "tip" : "floor");
      cur = [r, bottom];
      line(cur, [r, zConeEnd], "bore");
      cur = [r, zConeEnd];
      line(cur, [rc, zRim], "csink");
      cur = [rc, zRim];
    } else {
      // Cone is at least as deep as the hole: truncated at `bottom` (upstream #10697).
      const rEnd = Math.max(0, rc - Math.max(0, depth - hc) * Math.tan(halfRad));
      if (rEnd <= r + 1e-9) {
        line(cur, [r, bottom], hasTip ? "tip" : "floor");
        cur = [r, bottom];
        line(cur, [rc, zRim], "csink");
        cur = [rc, zRim];
      } else if (hasTip) {
        line(cur, [r, bottom], "tip");
        line([r, bottom], [rEnd, bottom], "floor");
        line([rEnd, bottom], [rc, zRim], "csink");
        cur = [rc, zRim];
      } else {
        line(cur, [rEnd, bottom], "floor");
        line([rEnd, bottom], [rc, zRim], "csink");
        cur = [rc, zRim];
      }
    }
    if (top > zRim + 1e-9) {
      // Cylindrical head-clearance pocket below 0, or straight run-on above 0 so the cone does not flare above the face (#5041).
      line(cur, [rc, top], hc > 0 ? "csink:wall" : "top");
      cur = [rc, top];
    }
    line(cur, [0, top], "top");
    line([0, top], start, "axis");
    return { segments: segs };
  }

  // Simple, drilled, or counterbore
  line(cur, [r, bottom], hasTip ? "tip" : "floor");
  cur = [r, bottom];

  if (form.kind === "counterbore") {
    const rc = form.cbDiameter / 2;
    const zCb = -form.cbDepth;
    line(cur, [r, zCb], "bore");
    line([r, zCb], [rc, zCb], "cbore:floor");
    line([rc, zCb], [rc, top], "cbore");
    cur = [rc, top];
  } else {
    line(cur, [r, top], "bore");
    cur = [r, top];
  }
  line(cur, [0, top], "top");
  line([0, top], start, "axis");
  return { segments: segs };
}

/**
 * Upstream `sketch_hole_points` (features.rs:8307): standalone points and circle/ellipse centres of a sketch,
 * excluding line/arc endpoints, arc centres without a circle/ellipse, spline control/fit points, ellipse major ends,
 * construction rectangle centres, circular pattern centres (unless an authored regular circle/ellipse sits there),
 * and the sketch origin.
 */
export function sketchHolePoints(model: SketchModel): string[] {
  const excluded = new Set<string>(["origin"]);
  const closedCentres = new Set<string>();
  const regularClosedCentres = new Set<string>();

  for (const c of model.curves) {
    if (c.type === "circle" || c.type === "ellipse") {
      closedCentres.add(c.center);
      if (!c.construction && !c.link) regularClosedCentres.add(c.center);
    }
  }
  for (const c of model.curves) {
    switch (c.type) {
      case "line":
        excluded.add(c.start);
        excluded.add(c.end);
        break;
      case "arc":
        excluded.add(c.start);
        excluded.add(c.end);
        if (!closedCentres.has(c.center)) excluded.add(c.center);
        break;
      case "ellipse":
        excluded.add(c.major);
        break;
      case "spline":
        for (const pt of c.points) excluded.add(pt);
        break;
      case "circle":
        break;
    }
  }
  // Construction rectangle diagonal midpoints are reference geometry, not hole sites.
  const lines = model.curves.filter((c): c is Extract<SketchModel["curves"][number], { type: "line" }> => c.type === "line");
  const linesAt = (pt: string) => lines.filter((l) => l.start === pt || l.end === pt);
  const isConstructionRectDiag = (lineId: string): boolean => {
    const diag = lines.find((l) => l.id === lineId);
    if (!diag) return false;
    const { start: a, end: b } = diag;
    const far = (v: string) => linesAt(v).filter((l) => l.id !== diag.id).map((l) => (l.start === v ? l.end : l.start)).sort();
    const fa = far(a), fb = far(b);
    if (fa.length !== 2 || fa[0] !== fb[0] || fa[1] !== fb[1] || fa.includes(a) || fa.includes(b)) return false;
    return [a, b, fa[0]!, fa[1]!].every((v) => linesAt(v).every((l) => l.construction));
  };
  for (const con of model.constraints) {
    if (con.kind.kind === "midpoint" && isConstructionRectDiag(con.kind.curve)) excluded.add(con.kind.point);
    if (con.kind.kind === "pattern_point" && con.kind.center && !regularClosedCentres.has(con.kind.center)) excluded.add(con.kind.center);
  }
  for (const pat of model.patterns ?? []) {
    if (pat.kind.type === "circular" && !regularClosedCentres.has(pat.kind.center)) excluded.add(pat.kind.center);
  }

  const sites = model.points.filter((pt) => !excluded.has(pt.id));
  // NuoCAD's own: the bores in what is there to draw against (SketchLink.reference: the outline of the sketch's face, a rim
  // a dimension names) are holes already. They are no sites while there are others, so one bored later is not drilled by a
  // hole that names no points; a circle drawn on a bore's centre makes it one.
  const reference = referenceLinks(model);
  const drawnCentres = new Set(model.curves.flatMap((c) => ((c.type === "circle" || c.type === "ellipse") && c.link === undefined ? [c.center] : [])));
  const own = sites.filter((pt) => pt.link === undefined || !reference.has(pt.link) || drawnCentres.has(pt.id));
  return (own.length ? own : sites).map((pt) => pt.id);
}

/** Point role segment for a sketch-point hole (upstream `hole_point_role`: `point:<id>`). */
export function holePointRole(id: string): string {
  return `point:${id}`;
}
