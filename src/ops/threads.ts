// Thread catalogue for tapped holes (solid.hole): ISO metric coarse & fine (ISO 261/262, ISO 724, ISO 965-1, ISO 2306),
// Unified coarse & fine (ASME B1.1, Federal Handbook H28), and parallel pipe threads G (ISO 228-1) & Rp (ISO 7-1, ISO 2306).
// Standard engineering dimensions and tap-drill rules; behaviour follows solidcraft crates/doc/src/thread_forms.rs and
// crates/engine/src/cmd/threads.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e.

const INCH = 25.4;
const MAX_TEXT = 80;

export type ThreadSeriesKey = "iso_metric_coarse" | "iso_metric_fine" | "unc" | "unf" | "bspp_g" | "bspt_r";

export interface ThreadSeriesInfo {
  readonly key: ThreadSeriesKey;
  readonly name: string;
  readonly family: "iso_metric" | "unified" | "pipe";
}

export const THREAD_SERIES: readonly ThreadSeriesInfo[] = [
  { key: "iso_metric_coarse", name: "ISO metric coarse (M)", family: "iso_metric" },
  { key: "iso_metric_fine", name: "ISO metric fine (M)", family: "iso_metric" },
  { key: "unc", name: "UNC", family: "unified" },
  { key: "unf", name: "UNF", family: "unified" },
  { key: "bspp_g", name: "BSPP (G)", family: "pipe" },
  { key: "bspt_r", name: "BSPT (R, Rp, Rc)", family: "pipe" },
];

export interface ParsedThread {
  readonly series: ThreadSeriesKey;
  readonly designation: string;
  readonly majorDiameter: number;
  readonly pitch: number;
  readonly minorInternal: number;
  readonly tapDrill: number;
  readonly includedAngle: number;
  readonly family: "iso_metric" | "unified" | "pipe";
}

/** ISO 261/262 coarse metric threads and ISO 2306 Table 1 tap drills (mm): [major, pitch, tapDrill]. */
const ISO_METRIC_COARSE: readonly (readonly [number, number, number])[] = [
  [1, 0.25, 0.75],
  [1.1, 0.25, 0.85],
  [1.2, 0.25, 0.95],
  [1.4, 0.3, 1.1],
  [1.6, 0.35, 1.25],
  [1.8, 0.35, 1.45],
  [2, 0.4, 1.6],
  [2.2, 0.45, 1.75],
  [2.5, 0.45, 2.05],
  [3, 0.5, 2.5],
  [3.5, 0.6, 2.9],
  [4, 0.7, 3.3],
  [4.5, 0.75, 3.7],
  [5, 0.8, 4.2],
  [6, 1.0, 5.0],
  [7, 1.0, 6.0],
  [8, 1.25, 6.8],
  [9, 1.25, 7.8],
  [10, 1.5, 8.5],
  [11, 1.5, 9.5],
  [12, 1.75, 10.2],
  [14, 2.0, 12.0],
  [16, 2.0, 14.0],
  [18, 2.5, 15.5],
  [20, 2.5, 17.5],
  [22, 2.5, 19.5],
  [24, 3.0, 21.0],
  [27, 3.0, 24.0],
  [30, 3.5, 26.5],
  [33, 3.5, 29.5],
  [36, 4.0, 32.0],
  [39, 4.0, 35.0],
  [42, 4.5, 37.5],
  [45, 4.5, 40.5],
  [48, 5.0, 43.0],
  [52, 5.0, 47.0],
  [56, 5.5, 50.5],
  [60, 5.5, 54.5],
  [64, 6.0, 58.0],
  [68, 6.0, 62.0],
];

/** Common ISO 261 fine metric threads and ISO 2306 Table 2 tap drills (mm): [major, pitch, tapDrill]. */
const ISO_METRIC_FINE: readonly (readonly [number, number, number])[] = [
  [3, 0.35, 2.65],
  [4, 0.5, 3.5],
  [5, 0.5, 4.5],
  [6, 0.75, 5.2],
  [6, 0.5, 5.5],
  [7, 0.75, 6.2],
  [8, 1.0, 7.0],
  [8, 0.75, 7.2],
  [10, 1.25, 8.8],
  [10, 1.0, 9.0],
  [10, 0.75, 9.2],
  [12, 1.5, 10.5],
  [12, 1.25, 10.8],
  [12, 1.0, 11.0],
  [14, 1.5, 12.5],
  [14, 1.25, 12.8],
  [14, 1.0, 13.0],
  [16, 1.5, 14.5],
  [16, 1.0, 15.0],
  [18, 2.0, 16.0],
  [18, 1.5, 16.5],
  [18, 1.0, 17.0],
  [20, 2.0, 18.0],
  [20, 1.5, 18.5],
  [20, 1.0, 19.0],
  [22, 2.0, 20.0],
  [22, 1.5, 20.5],
  [24, 2.0, 22.0],
  [24, 1.5, 22.5],
  [27, 2.0, 25.0],
  [27, 1.5, 25.5],
  [28, 2.0, 26.0],
  [28, 1.5, 26.5],
  [30, 2.0, 28.0],
  [30, 1.5, 28.5],
  [33, 2.0, 31.0],
  [36, 3.0, 33.0],
  [36, 2.0, 34.0],
  [42, 3.0, 39.0],
  [48, 3.0, 45.0],
];

/** ISO 965-1 Table 5: internal minor diameter tolerance TD1 for grade 6 (mm) by standard pitch (mm). */
const ISO_TD1_GRADE6: ReadonlyMap<number, number> = new Map([
  [0.2, 0.038], [0.25, 0.056], [0.3, 0.075], [0.35, 0.100], [0.4, 0.112], [0.45, 0.125],
  [0.5, 0.140], [0.6, 0.160], [0.7, 0.180], [0.75, 0.190], [0.8, 0.200], [1.0, 0.236],
  [1.25, 0.265], [1.5, 0.300], [1.75, 0.335], [2.0, 0.375], [2.5, 0.450], [3.0, 0.500],
  [3.5, 0.560], [4.0, 0.600], [4.5, 0.670], [5.0, 0.710], [5.5, 0.750], [6.0, 0.800],
]);

/** ISO 965-1 grade multipliers on TD1 relative to grade 6. */
const ISO_TD1_FACTOR: Readonly<Record<number, number>> = { 4: 0.63, 5: 0.8, 6: 1.0, 7: 1.25, 8: 1.6 };

/** ASME B1.1 UNC sizes: [designation, majorIn, tpi, tapDrillIn (Federal Handbook H28)]. */
const UNIFIED_UNC: readonly (readonly [string, number, number, number])[] = [
  ["#1-64 UNC", 0.073, 64, 0.0595],
  ["#2-56 UNC", 0.086, 56, 0.0700],
  ["#3-48 UNC", 0.099, 48, 0.0785],
  ["#4-40 UNC", 0.112, 40, 0.0890],
  ["#5-40 UNC", 0.125, 40, 0.1015],
  ["#6-32 UNC", 0.138, 32, 0.1065],
  ["#8-32 UNC", 0.164, 32, 0.1360],
  ["#10-24 UNC", 0.190, 24, 0.1495],
  ["#12-24 UNC", 0.216, 24, 0.1770],
  ["1/4-20 UNC", 0.250, 20, 0.2010],
  ["5/16-18 UNC", 0.3125, 18, 0.2570],
  ["3/8-16 UNC", 0.375, 16, 0.3125],
  ["7/16-14 UNC", 0.4375, 14, 0.3680],
  ["1/2-13 UNC", 0.500, 13, 0.421875],
  ["9/16-12 UNC", 0.5625, 12, 0.484375],
  ["5/8-11 UNC", 0.625, 11, 0.53125],
  ["3/4-10 UNC", 0.750, 10, 0.65625],
  ["7/8-9 UNC", 0.875, 9, 0.765625],
  ["1-8 UNC", 1.000, 8, 0.8750],
];

/** ASME B1.1 UNF sizes: [designation, majorIn, tpi, tapDrillIn (Federal Handbook H28)]. */
const UNIFIED_UNF: readonly (readonly [string, number, number, number])[] = [
  ["#0-80 UNF", 0.060, 80, 0.046875],
  ["#1-72 UNF", 0.073, 72, 0.0595],
  ["#2-64 UNF", 0.086, 64, 0.0700],
  ["#3-56 UNF", 0.099, 56, 0.0820],
  ["#4-48 UNF", 0.112, 48, 0.0935],
  ["#5-44 UNF", 0.125, 44, 0.1040],
  ["#6-40 UNF", 0.138, 40, 0.1130],
  ["#8-36 UNF", 0.164, 36, 0.1360],
  ["#10-32 UNF", 0.190, 32, 0.1590],
  ["#12-28 UNF", 0.216, 28, 0.1820],
  ["1/4-28 UNF", 0.250, 28, 0.2130],
  ["5/16-24 UNF", 0.3125, 24, 0.2720],
  ["3/8-24 UNF", 0.375, 24, 0.3320],
  ["7/16-20 UNF", 0.4375, 20, 0.390625],
  ["1/2-20 UNF", 0.500, 20, 0.453125],
  ["9/16-18 UNF", 0.5625, 18, 0.515625],
  ["5/8-18 UNF", 0.625, 18, 0.578125],
  ["3/4-16 UNF", 0.750, 16, 0.6875],
  ["7/8-14 UNF", 0.875, 14, 0.8125],
  ["1-12 UNF", 1.000, 12, 0.921875],
];

/** Parallel pipe threads G (ISO 228-1) & Rp (ISO 7-1), with ISO 2306 Tables 5 & 6 tap drills (mm): [nominal, tpi, major, minor, gDrill, rpDrill]. */
const PIPE_PARALLEL: readonly (readonly [string, number, number, number, number, number])[] = [
  ["1/8", 28, 9.728, 8.566, 8.8, 8.6],
  ["1/4", 19, 13.157, 11.445, 11.8, 11.5],
  ["3/8", 19, 16.662, 14.950, 15.25, 15.0],
  ["1/2", 14, 20.955, 18.631, 19.0, 18.5],
  ["3/4", 14, 26.441, 24.117, 24.5, 24.0],
  ["1", 11, 33.249, 30.291, 30.75, 30.25],
];

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
const round3 = (x: number) => Math.round(x * 1e3) / 1e3;
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** Basic internal minor diameter D1 = d - (5*sqrt(3)/8) * P (ISO 724 / ASME B1.1). */
function vBasicMinor(major: number, pitch: number): number {
  return major - (5 * Math.sqrt(3) / 8) * pitch;
}

/** ISO metric thread sizes for the Hole dialog's Tapped dropdown (M1.6 to M30). */
export function tappedSizes(series: ThreadSeriesKey = "iso_metric_coarse"): string[] {
  switch (series) {
    case "iso_metric_coarse": return ISO_METRIC_COARSE.map(([d]) => `M${d}`);
    case "iso_metric_fine": return ISO_METRIC_FINE.map(([d, p]) => `M${d}x${p}`);
    case "unc": return UNIFIED_UNC.map(([name]) => name);
    case "unf": return UNIFIED_UNF.map(([name]) => name);
    case "bspp_g": return PIPE_PARALLEL.map(([n]) => `G ${n}`);
    case "bspt_r": return PIPE_PARALLEL.map(([n]) => `Rp ${n}`);
  }
}

/** Match a thread series by its key (`iso_metric_coarse`, `unc`) or catalogue name (`UNC`, `ISO metric coarse (M)`). */
export function seriesNamed(text: string): ThreadSeriesInfo | null {
  const t = text.trim().toLowerCase();
  if (!t || t.length > MAX_TEXT) return null;
  return THREAD_SERIES.find((s) => s.key === t || s.name.toLowerCase() === t) ?? null;
}

export function unknownSeriesMessage(text: string): string {
  const keys = THREAD_SERIES.map((s) => s.key).join(", ");
  return `unknown thread series \`${text.trim().slice(0, 40)}\`: a series key (${keys}) or the catalogue's name for one (such as \`UNC\` or \`ISO metric coarse (M)\`)`;
}

/** Parse a tapped hole's thread designation (size alone; class belongs in `thread_class`). */
export function parseTappedThread(raw: string): { ok: true; thread: ParsedThread } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: false, error: "a thread needs a designation" };
  if (text.length > MAX_TEXT) return { ok: false, error: `unknown thread \`${text.slice(0, 40)}…\`: a designation is at most ${MAX_TEXT} characters` };

  // Refuse a class written onto the designation (e.g. M8-6H or 1/4-20 UNC-2B).
  const metricClassTail = /^([Mm]\s*\d+(?:\.\d+)?(?:\s*[xX×]\s*\d+(?:\.\d+)?)?)\s*[-–]\s*([0-9][A-Za-z](?:[0-9][A-Za-z])?)$/.exec(text);
  if (metricClassTail) {
    const base = parseTappedThread(metricClassTail[1]!);
    if (base.ok) return { ok: false, error: `unknown tapped thread \`${text}\`: a tapped hole's \`thread\` is its size alone, such as \`${base.thread.designation}\`; give the class as \`thread_class\` (${metricClassTail[2]})` };
  }
  const unifiedClassTail = /^(.+?\s+(?:UNC|UNF))\s*[-–]\s*([123][AB])$/i.exec(text);
  if (unifiedClassTail) {
    const base = parseTappedThread(unifiedClassTail[1]!);
    if (base.ok) return { ok: false, error: `unknown tapped thread \`${text}\`: a tapped hole's \`thread\` is its size alone, such as \`${base.thread.designation}\`; give the class as \`thread_class\` (${unifiedClassTail[2]!.toUpperCase()})` };
  }

  // ISO metric: M<d> or M<d>x<p>
  const metric = /^[Mm]\s*(\d+(?:\.\d+)?)(?:\s*[xX×]\s*(\d+(?:\.\d+)?))?$/.exec(text);
  if (metric) {
    const d = Number(metric[1]);
    if (!(Number.isFinite(d) && d > 0 && d <= 10_000)) return { ok: false, error: `unknown thread \`${text}\`` };
    if (metric[2] === undefined) {
      const row = ISO_METRIC_COARSE.find(([m]) => close(m, d));
      if (row) {
        const [major, pitch, tapDrill] = row;
        return { ok: true, thread: { series: "iso_metric_coarse", designation: `M${major}`, majorDiameter: major, pitch, minorInternal: vBasicMinor(major, pitch), tapDrill, includedAngle: 60, family: "iso_metric" } };
      }
      const fineHints = ISO_METRIC_FINE.filter(([m]) => close(m, d)).slice(0, 2).map(([m, p]) => `M${m}x${p}`);
      if (fineHints.length) return { ok: false, error: `M${d} has no coarse ISO pitch: give one, e.g. ${fineHints.join(" or ")}` };
      return { ok: false, error: `unknown thread \`${text}\`` };
    }
    const p = Number(metric[2]);
    if (!(Number.isFinite(p) && p > 0 && p < d)) return { ok: false, error: `invalid pitch in \`${text}\`: pitch must be positive and smaller than diameter` };
    const minor = vBasicMinor(d, p);
    if (!(minor > 0)) return { ok: false, error: `invalid thread \`${text}\`: pitch is too coarse for the diameter` };
    const coarse = ISO_METRIC_COARSE.find(([m, cp]) => close(m, d) && close(cp, p));
    if (coarse) {
      return { ok: true, thread: { series: "iso_metric_coarse", designation: `M${coarse[0]}`, majorDiameter: coarse[0], pitch: coarse[1], minorInternal: minor, tapDrill: coarse[2], includedAngle: 60, family: "iso_metric" } };
    }
    const fine = ISO_METRIC_FINE.find(([m, fp]) => close(m, d) && close(fp, p));
    const tapDrill = fine ? fine[2] : round3(d - p);
    if (!(tapDrill >= 1e-3)) return { ok: false, error: `tap drill for \`${text}\` is smaller than 0.001 mm` };
    return { ok: true, thread: { series: "iso_metric_fine", designation: `M${d}x${p}`, majorDiameter: d, pitch: p, minorInternal: minor, tapDrill, includedAngle: 60, family: "iso_metric" } };
  }

  // Unified UNC / UNF (normalize spaces and case; accept "1/4-20 UNC", "#10-32 UNF", or bare "1/4-20" / "10-32")
  const norm = text.replace(/\s+/g, " ").toUpperCase();
  const uni = /^(.+?)-(\d+)(?:\s+(UNC|UNF))?$/.exec(norm);
  if (uni) {
    const [, rawSize, tpiStr, sym] = uni;
    const sizeClean = rawSize!.replace(/\s+/g, "");
    const sizeKey = /^\d+$/.test(sizeClean) && Number(sizeClean) <= 12 && Number(sizeClean) !== 1 ? `#${sizeClean}` : sizeClean;
    const tpi = Number(tpiStr);
    const makeUnified = (series: "unc" | "unf", row: readonly [string, number, number, number]) => {
      const [designation, majorIn, rowTpi, drillIn] = row;
      const majorDiameter = round6(majorIn * INCH);
      const pitch = INCH / rowTpi;
      const tapDrill = round6(drillIn * INCH);
      return { ok: true as const, thread: { series, designation, majorDiameter, pitch, minorInternal: vBasicMinor(majorDiameter, pitch), tapDrill, includedAngle: 60, family: "unified" as const } };
    };
    if (sym) {
      const key = `${sizeKey}-${tpi} ${sym}`;
      const table = sym === "UNC" ? UNIFIED_UNC : UNIFIED_UNF;
      const row = table.find(([name]) => name.toUpperCase() === key);
      if (row) return makeUnified(sym === "UNC" ? "unc" : "unf", row);
      const other = (sym === "UNC" ? UNIFIED_UNF : UNIFIED_UNC).find(([name]) => name.toUpperCase().startsWith(`${sizeKey}-${tpi} `));
      if (other) return { ok: false, error: `\`${text}\` is not in ${sym}; did you mean \`${other[0]}\`?` };
      return { ok: false, error: `unknown thread \`${text}\`` };
    }
    const uncRow = UNIFIED_UNC.find(([name]) => name.toUpperCase() === `${sizeKey}-${tpi} UNC`);
    if (uncRow) return makeUnified("unc", uncRow);
    const unfRow = UNIFIED_UNF.find(([name]) => name.toUpperCase() === `${sizeKey}-${tpi} UNF`);
    if (unfRow) return makeUnified("unf", unfRow);
  }

  // Parallel pipe threads: G / BSPP and Rp (refuse external R)
  const pipe = /^(BSPP|G|Rp|R)\s*([0-9]+(?:\/[0-9]+)?)$/i.exec(text);
  if (pipe) {
    const [, prefixRaw, nom] = pipe;
    const prefix = prefixRaw!.toLowerCase();
    const row = PIPE_PARALLEL.find(([n]) => n === nom);
    if (!row) return { ok: false, error: `unknown thread \`${text}\`` };
    const [nominal, tpi, major, minor, gDrill, rpDrill] = row;
    if (prefix === "r") {
      return { ok: false, error: `\`R ${nominal}\` is an external thread, not a hole's; a hole takes \`Rp ${nominal}\` (parallel) or \`G ${nominal}\`` };
    }
    const isG = prefix === "g" || prefix === "bspp";
    return {
      ok: true,
      thread: {
        series: isG ? "bspp_g" : "bspt_r",
        designation: `${isG ? "G" : "Rp"} ${nominal}`,
        majorDiameter: major,
        pitch: INCH / tpi,
        minorInternal: minor,
        tapDrill: isG ? gDrill : rpDrill,
        includedAngle: 55,
        family: "pipe",
      },
    };
  }

  return { ok: false, error: `unknown thread \`${text}\`` };
}

/** Verify `thread` belongs to the requested `series`. */
export function checkThreadSeries(thread: ParsedThread, asked: ThreadSeriesInfo, raw: string): string | null {
  if (thread.series === asked.key) return null;
  const actual = THREAD_SERIES.find((s) => s.key === thread.series)!.name;
  return `\`${raw.trim()}\` is a ${actual} thread, not ${asked.name}`;
}

/** Validate an internal tolerance class for a tapped hole (ISO 965-1 for metric, ASME B1.1 for Unified, none for pipe). */
export function checkTappedClass(thread: ParsedThread, cls: string): string | null {
  if (cls.length > MAX_TEXT) return `invalid tolerance class`;
  if (thread.family === "pipe") {
    return `a ${thread.designation} tapped hole has no tolerance class`;
  }
  if (thread.family === "iso_metric") {
    const m = /^([4-8])([GH])(?:([4-8])([GH]))?$/.exec(cls);
    if (m) {
      const [, g1, p1, g2, p2] = m;
      if (g2 === undefined || (p1 === p2 && g1 !== g2)) return null;
    }
    const externalHint = /^[3-9][efgh](?:[468][efgh])?$/.test(cls)
      ? `; ISO 965-1 class ${cls} is for an external thread; this hole needs G or H, such as 6H or 5H6H (uppercase for a hole, lowercase for a shaft)`
      : "";
    return `an ISO metric tapped hole's class is 4H to 8H or 4G to 8G (ISO 965-1), not \`${cls}\`${externalHint}`;
  }
  // Unified: 1B (only from 1/4 in and up), 2B, 3B
  const offered = thread.majorDiameter >= 0.25 * INCH - 1e-6 ? ["1B", "2B", "3B"] : ["2B", "3B"];
  if (offered.includes(cls)) return null;
  const written = offered.length === 3 ? "1B, 2B or 3B" : "2B or 3B";
  const externalHint = /^[123]A$/.test(cls)
    ? `; Unified class ${cls} is for an external thread; this hole needs ${written} (ASME B1.1)`
    : "";
  return `a Unified tapped hole's class is ${written} (ASME B1.1), not \`${cls}\`${externalHint}`;
}

/** Default internal tolerance class for a tapped thread in the Hole dialog. */
export function defaultTappedClass(thread: ParsedThread): string | undefined {
  if (thread.family === "iso_metric") return "6H";
  if (thread.family === "unified") return "2B";
  return undefined;
}

/** Valid internal minor-diameter drill range [min, max] (mm) for a tapped hole. */
export function tapDrillRange(thread: ParsedThread, cls?: string): readonly [number, number] {
  if (cls && thread.family === "iso_metric") {
    const m = /^([4-8])([GH])(?:([4-8])([GH]))?$/.exec(cls);
    if (m) {
      const grade = Number(m[3] ?? m[1]);
      const pos = m[2]!;
      const ei = pos === "G" ? (15 + 11 * thread.pitch) / 1000 : 0;
      const td1_6 = ISO_TD1_GRADE6.get(thread.pitch)
        ?? (thread.pitch <= 0.8 ? (433 * thread.pitch - 190 * thread.pitch ** 1.22) / 1000 : (230 * thread.pitch ** 0.7) / 1000);
      const td1 = round3(td1_6 * ISO_TD1_FACTOR[grade]!);
      const lo = round3(thread.minorInternal + ei);
      return [lo, round3(lo + td1)];
    }
  }
  if (cls && thread.family === "unified") {
    // ASME B1.1 §5.8.2 minor diameter limits (classes 1B/2B/3B): rounded to 0.001 in (0.0001 in for class 3B < 1/4 in).
    const dIn = thread.majorDiameter / INCH;
    const pIn = thread.pitch / INCH;
    const minorIn = thread.minorInternal / INCH;
    const td1In = dIn < 0.25
      ? Math.max(0.05 * Math.cbrt(pIn * pIn) + 0.03 * pIn / dIn - 0.002, 0.25 * pIn - 0.4 * pIn * pIn)
      : (cls === "3B" ? Math.max(0.05 * Math.cbrt(pIn * pIn) + 0.03 * pIn / dIn - 0.002, 0.23 * pIn - 1.5 * pIn * pIn) : Math.max(0.25 * pIn - 0.4 * pIn * pIn, 0.15 * pIn));
    const roundIn = (x: number, places: number) => Math.round(x * 10 ** places) / 10 ** places;
    const loIn = roundIn(minorIn, 3);
    const hiIn = roundIn(minorIn + td1In, cls === "3B" && dIn < 0.25 ? 4 : 3);
    return [round6(loIn * INCH), round6(Math.max(thread.tapDrill, hiIn * INCH))];
  }
  const lo = Math.min(thread.minorInternal, thread.tapDrill);
  const hi = Math.max(thread.minorInternal, thread.tapDrill);
  return [lo, hi];
}

/** Check whether a custom drill diameter (mm) is valid for a tapped hole. */
export function checkTapDrill(thread: ParsedThread, diameter: number, cls?: string): string | null {
  const [lo, hi] = tapDrillRange(thread, cls);
  const show = (x: number) => String(Number(x.toFixed(4)));
  if (!(Number.isFinite(diameter) && diameter >= lo - 1e-9)) {
    const inClass = cls ? ` in class ${cls}` : "";
    return `a ${thread.designation} tapped hole${inClass} takes a drill from ${show(lo)} to ${show(hi)} mm (the standard drill ${show(thread.tapDrill)} mm): ${show(diameter)} mm is smaller than the thread's minor diameter: the tap cannot cut it`;
  }
  if (diameter > hi + 1e-9) {
    const inClass = cls ? ` in class ${cls}` : "";
    const limit = cls ? `class ${cls}'s largest minor diameter` : Math.abs(hi - thread.tapDrill) <= 1e-9 ? "the standard drill" : "the thread's minor diameter";
    return `a ${thread.designation} tapped hole${inClass} takes a drill from ${show(lo)} to ${show(hi)} mm (the standard drill ${show(thread.tapDrill)} mm): ${show(diameter)} mm is larger than ${limit}: too little of the thread would engage`;
  }
  return null;
}

/** Full spelling of a tapped hole's thread designation (`M8-6H`, `M6-LH`, `1/4-20 UNC-2B-LH`). */
export function spellThread(designation: string, cls: string | undefined, hand: "right" | "left"): string {
  return `${designation}${cls ? `-${cls}` : ""}${hand === "left" ? "-LH" : ""}`;
}
