// INSERT SVG's and INSERT DXF's state and the calls they make, ported from ui-egui dialogs_insert_drawing.rs (Place,
// rows, commands) at 54dafd856a4ca349dfce7ece7446447405a3a761 (and its DXF half at 0d753a90), with NuoCAD's filter set
// (src/sketch/svgFilter.ts, src/sketch/dxfFilter.ts) and the plane of a new sketch. One dialog serves both, as upstream's
// Place does: `format` says which file it holds, and a DXF has no Resolution or Size from row. The fields are upstream's: File, Place by (the drawing's middle or the file's origin), X and Y, Resolution
// (dpi), Width and Height (natural size × Scale, typing one sets Scale), Scale, Angle and Simplify with Auto (the
// smallest distance at which the drawing fits, from sketch.drawing_bounds' `fit`). NuoCAD adds the command's other
// placement params: Size from, Tolerance and Fixed. The dialog never changes the design until OK, which sends the file's
// text minus what the filter leaves out, so the log holds exactly what was inserted.
//
// Pure apart from the ghost store: InsertSvgDialog.tsx draws it, tests/ui-insert-svg.test.ts tests it.

import { gunzipSync } from "fflate";
import { create } from "zustand";
import type { Frame, Vec2 } from "../../kernel/types";
import type { EntityRef } from "../../log/document";
import type { PlaneView, SketchView } from "../../ops/cadops";
import type { DrawingBounds } from "../../ops/commands/sketch.drawing_bounds";
import { NAMED_FRAMES } from "../../ops/sketchplane";
import type { OpCall } from "../../runtime/protocol";
import { conicCubic, drawingRefusal, MAX_DPI, MAX_SIMPLIFY_MM, MIN_DPI, outsideRange, placement, planDrawingInsert, planForSketch, planThinned, withThinnedNote, type DrawingFormat, type PlannedCurve, type SvgInsertParams, type SvgInsertPlan } from "../../sketch/drawing";
import { splinePolyline } from "../../sketch/curves";
import { emptySketch, MODEL_RANGE_MM, radiusInRange } from "../../sketch/model";
import { DrawingError, SVG_DEFAULT_DPI, type DrawingGeom } from "../../sketch/svg";
import { classifyDxf, filteredDxf, type DxfClassified } from "../../sketch/dxfFilter";
import { classifySvg, DEFAULT_FILTER, filteredSvg, type FilterSettings, type SvgClassified } from "../../sketch/svgFilter";
import { asModel } from "../../sketch/geom";
import { formatBare, parseAngle, parseLength } from "../sketch/snap";
import { useStore } from "../store";
import { reloadOnHotUpdate } from "../hot";

/** Largest scale the window takes (upstream MAX_SCALE). */
export const MAX_SCALE = 1e5;

/** The plane a new sketch is made on when none is open: an origin plane, a construction plane (its step id) or a flat
 *  face, as Create Sketch takes them, or an explicit plane (a canvas's, for a drawing Unlimited-SVG made of it:
 *  src/ui/vectorize.ts). */
export type InsertPlane = string | { readonly face: EntityRef } | ExplicitPlane;

/** Where the plane named `plane` is drawn: an origin plane, else the construction plane of `planes` with that step id. */
export const namedPlaneFrame = (plane: string, planes: readonly PlaneView[] | undefined): Frame | null =>
  Object.hasOwn(NAMED_FRAMES, plane) ? NAMED_FRAMES[plane]! : (planes?.find((p) => p.id === plane)?.frame ?? null);

/** A plane by its origin and axes, as sketch.create takes it. */
export interface ExplicitPlane {
  readonly origin: readonly number[];
  readonly x_dir: readonly number[];
  readonly y_dir: readonly number[];
}

export const isExplicitPlane = (p: InsertPlane | null): p is ExplicitPlane => typeof p === "object" && p !== null && "origin" in p;

/** An explicit plane's frame (its normal x × y). */
export function explicitFrame(p: ExplicitPlane): Frame {
  const [x, y] = [p.x_dir, p.y_dir].map((v) => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0] as const) as [readonly [number, number, number], readonly [number, number, number]];
  const n = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]] as const;
  return { origin: [p.origin[0] ?? 0, p.origin[1] ?? 0, p.origin[2] ?? 0], xDir: x, yDir: y, normal: n };
}

export interface InsertSvgState {
  readonly kind: "insertSvg";
  /** The file's format: Insert SVG's or Insert DXF's dialog (missing in a track recorded before DXF: an SVG). */
  readonly format?: DrawingFormat;
  /** The file's name, for the File row and the intent. Its text is in useInsertSvgSource, not here: a session track
   *  records every state of the dialog, and a drawing can be megabytes. */
  readonly file: string;
  /** With no sketch open: where the new sketch goes. */
  readonly plane: InsertPlane | null;
  readonly planeLabel: string | null;
  /** Place by: the drawing's middle ("center") or the file's own origin ("origin"), as `align`. */
  readonly align: "center" | "origin";
  /** The fields as typed. */
  readonly x: string;
  readonly y: string;
  readonly dpi: string;
  readonly scale: string;
  readonly angle: string;
  readonly simplify: string;
  /** Simplify is Auto (upstream Place::auto): the engine's fit distance. Null until the drawing is first measured, which
   *  turns it on when the drawing needs simplifying to fit (upstream open_with_bounds). */
  readonly auto: boolean | null;
  readonly sizeFrom: "geometry" | "viewbox";
  /** The join tolerance (mm) as typed; empty: the command's default. */
  readonly tolerance: string;
  readonly fixed: boolean;
  readonly filter: FilterSettings;
}

/** The file the dialog inserts: its name, its text and what the filter knows of it (classifySvg or classifyDxf, read
 *  once). */
export interface InsertSvgSource {
  readonly file: string;
  readonly text: string;
  readonly classified: SvgClassified | DxfClassified;
}

/** The dialog's format. */
export const formatOfDialog = (d: Pick<InsertSvgState, "format">): DrawingFormat => d.format ?? "svg";

/** The text OK sends: the file without what the filter leaves out. */
export const filteredText = (c: SvgClassified | DxfClassified, f: FilterSettings): string => (c.format === "dxf" ? filteredDxf(c, f) : filteredSvg(c, f));

export const useInsertSvgSource = create<{ source: InsertSvgSource | null }>(() => ({ source: null }));

// The file goes when the dialog closes (another file's dialog opening in its place has set its own source already).
useStore.subscribe((s, prev) => {
  if (prev.dialog?.kind === "insertSvg" && s.dialog?.kind !== "insertSvg") useInsertSvgSource.setState({ source: null });
});

/** The dialog for a picked file (upstream open_with_bounds): at the origin, scale 1, angle 0, placed by its middle, at
 *  96 dpi, Simplify waiting for the first measure; a new sketch goes on XY unless another plane is picked. Sets the
 *  source the dialog reads. */
export function newInsertSvgDialog(file: string, text: string): InsertSvgState {
  useInsertSvgSource.setState({ source: { file, text, classified: classifySvg(text) } });
  return { ...openingInsert(file), format: "svg" };
}

/** Insert DXF's dialog for a picked file (an ASCII DXF's text: a binary one's bytes go through dxfTextFromBytes first),
 *  as Insert SVG's opens. */
export function newInsertDxfDialog(file: string, text: string): InsertSvgState {
  useInsertSvgSource.setState({ source: { file, text, classified: classifyDxf(text) } });
  return { ...openingInsert(file), format: "dxf" };
}

/** The fields the dialog opens with for a file. */
export function openingInsert(file: string): InsertSvgState {
  return {
    kind: "insertSvg",
    file,
    plane: "XY",
    planeLabel: "XY plane",
    align: "center",
    x: "0",
    y: "0",
    dpi: String(SVG_DEFAULT_DPI),
    scale: "1",
    angle: "0",
    simplify: "0",
    auto: null,
    sizeFrom: "geometry",
    tolerance: "",
    fixed: false,
    filter: DEFAULT_FILTER,
  };
}

/** A picked file's text: gzip (an .svgz) unpacked, a UTF-8 or UTF-16 byte order mark followed, else the encoding the XML
 *  declaration names, else UTF-8. */
export function decodeSvgBytes(bytes: Uint8Array): string {
  let b = bytes;
  if (b.length > 2 && b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder("utf-8").decode(b.subarray(3));
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  const head = new TextDecoder("latin1").decode(b.subarray(0, 200));
  const named = /^<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/.exec(head)?.[1];
  if (named) {
    try {
      return new TextDecoder(named).decode(b);
    } catch {
      // An encoding the browser does not know: read as UTF-8.
    }
  }
  return new TextDecoder("utf-8").decode(b);
}

/** What sketch.drawing_bounds answered for a text at a dpi: the box, the sheet, the edge count and Auto's distance. */
export interface Measure {
  readonly text: string;
  readonly dpi: number;
  readonly bounds: DrawingBounds | null;
  readonly error: string | null;
}

/** The Resolution field, or null when it is not 1 to 10000 dpi; a DXF, which has no Resolution row, reads at 96 (and
 *  sends none). */
export function dpiOf(d: InsertSvgState): number | null {
  if (formatOfDialog(d) === "dxf") return SVG_DEFAULT_DPI;
  const v = Number(d.dpi.trim());
  return d.dpi.trim() && Number.isFinite(v) && v >= MIN_DPI && v <= MAX_DPI ? v : null;
}

/** The Scale field, or null when it is not above 0 and at most MAX_SCALE. */
export function scaleOf(d: InsertSvgState): number | null {
  const v = Number(d.scale.trim());
  return d.scale.trim() && Number.isFinite(v) && v > 1e-9 && v <= MAX_SCALE ? v : null;
}

/** Whether `m` answers for this text and dpi. */
export function measured(m: Measure | null, text: string, dpi: number | null): m is Measure {
  return m !== null && dpi !== null && m.dpi === dpi && m.text === text;
}

/** The drawing's own width and height at its dpi: its box, or its sheet with Size from Sheet; null until measured. */
export function naturalSize(d: InsertSvgState, m: Measure | null): readonly [number, number] | null {
  const b = m?.bounds;
  if (!b) return null;
  const box = d.sizeFrom === "viewbox" && formatOfDialog(d) === "svg" ? b.sheet : b;
  return box && box.width > 1e-9 && box.height > 1e-9 ? [box.width, box.height] : null;
}

/** The Scale text a typed Width or Height (mm) of a drawing `natural` mm across sets; null for a size that is not one. */
export function scaleForSize(text: string, natural: number): string | null {
  const mm = parseLength(text);
  if (mm === null || !(mm > 0) || !(natural > 0)) return null;
  return String(Number(Math.min(MAX_SCALE, Math.max(1e-4, mm / natural)).toPrecision(9)));
}

/** The size a Width or Height field shows: the natural size at the scale. */
export function sizeText(natural: number, scale: number | null): string {
  return scale === null ? "" : formatBare(natural * scale);
}

/** What the first measure of a drawing, or a later one with Auto on, does to the fields (upstream open_with_bounds and
 *  take_measure): Auto turns on when the drawing needs simplifying to fit, and off when no distance fits it. */
export function afterMeasure(d: InsertSvgState, m: Measure): Partial<InsertSvgState> | null {
  const fit = m.bounds?.auto_simplify;
  if (d.auto === null) return fit !== undefined && fit > 0 ? { auto: true, simplify: String(fit) } : { auto: false };
  if (d.auto && fit === undefined) return { auto: false };
  return null;
}

/** The Simplify distance the call sends: Auto's (once measured), else the field's. A string says what is missing. */
export function simplifyOf(d: InsertSvgState, m: Measure | null, text: string): number | string {
  if (d.auto !== false) {
    if (!measured(m, text, dpiOf(d))) return "measuring the drawing…";
    return m.bounds?.auto_simplify ?? 0;
  }
  const v = parseLength(d.simplify);
  return v !== null && v >= 0 && v <= MAX_SIMPLIFY_MM ? v : `Simplify must be from 0 to ${MAX_SIMPLIFY_MM} mm`;
}

/** sketch.insert_svg's or sketch.insert_dxf's params for the fields and `text` (the filtered file), or what is wrong
 *  (upstream commands): `at`, `scale`, `angle`, `align` and `simplify` always, `dpi` when it is not 96 (an SVG's only),
 *  and NuoCAD's `size_from` (an SVG's only), `tolerance` and `fixed` when they are not the command's defaults. */
export function insertParams(d: InsertSvgState, text: string, m: Measure | null): SvgInsertParams | string {
  const x = parseLength(d.x), y = parseLength(d.y);
  if (x === null || y === null || Math.abs(x) > MODEL_RANGE_MM || Math.abs(y) > MODEL_RANGE_MM) return "the position must be a number of mm";
  const scale = scaleOf(d);
  if (scale === null) return `the scale must be above 0 and at most ${MAX_SCALE}`;
  const angle = parseAngle(d.angle);
  if (angle === null || Math.abs(angle) > MODEL_RANGE_MM) return "the angle must be a number of degrees";
  const dpi = dpiOf(d);
  if (dpi === null) return `the resolution must be from ${MIN_DPI} to ${MAX_DPI} dpi`;
  let tolerance: number | null = null;
  if (d.tolerance.trim()) {
    tolerance = parseLength(d.tolerance);
    if (tolerance === null || !(tolerance > 0) || tolerance > 10) return "the tolerance must be above 0 and at most 10 mm";
  }
  const simplify = simplifyOf(d, m, text);
  if (typeof simplify === "string") return simplify;
  return {
    text,
    at: [x, y],
    scale,
    angle,
    align: d.align,
    simplify,
    ...(dpi !== SVG_DEFAULT_DPI ? { dpi } : {}),
    ...(d.sizeFrom === "viewbox" && formatOfDialog(d) === "svg" ? { size_from: "viewbox" as const } : {}),
    ...(tolerance !== null ? { tolerance } : {}),
    ...(d.fixed ? { fixed: true } : {}),
  };
}

/** The call OK sends: into the open sketch, or with `plane` (no sketch open) into a new sketch the insert makes there,
 *  in the same undo step (upstream's `plane`). */
export function insertCall(p: SvgInsertParams, plane: InsertPlane | null = null, format: DrawingFormat = "svg"): OpCall {
  return { op: "sketch.edit", command: format === "dxf" ? "sketch.insert_dxf" : "sketch.insert_svg", params: { ...p, at: p.at ? [p.at[0], p.at[1]] : undefined, ...(plane ? { plane } : {}) } as never };
}

/** The intent the insert is logged with. */
export const insertIntent = (d: Pick<InsertSvgState, "file" | "format">) => `Insert ${formatOfDialog(d).toUpperCase()} ${d.file}`;

/** The dialog's title and the name its messages go by. */
export const dialogName = (d: Pick<InsertSvgState, "format">) => `Insert ${formatOfDialog(d).toUpperCase()}`;

/** A dry run of the sketch a face plane would give, for the ghost's frame (the dialog asks the runtime where it is). */
export function createCall(plane: InsertPlane): OpCall {
  return { op: "sketch.create", params: { plane } };
}

/** What the insert would do, worked out here before anything is sent: the plan with its warnings (planDrawingInsert), or
 *  why it is refused, including the sketch's and the solver's size limits against the open sketch or an empty new one
 *  (drawingRefusal). `limit`: a size refusal, which simplifying, filtering or splitting fixes. An unplaced plan
 *  (planUnplaced) of a DXF with long SPLINEs carries `thinned`, the plan with them thinned, for a sketch that does not
 *  take them whole. */
export type InsertCheck = { readonly plan: SvgInsertPlan; readonly thinned?: () => SvgInsertPlan | null } | { readonly error: string; readonly limit: boolean };

export function checkInsert(p: SvgInsertParams, sketch: SketchView | null, format: DrawingFormat = "svg"): InsertCheck {
  const m = sketch ? asModel(sketch) : emptySketch();
  let plan: SvgInsertPlan;
  try {
    plan = planForSketch(m, p, format);
  } catch (e) {
    if (!(e instanceof DrawingError)) throw e;
    return { error: e.message, limit: /takes at most|more than the/.test(e.message) };
  }
  const why = drawingRefusal(m, plan);
  return why ? { error: why, limit: true } : { plan };
}

/** The placement-free part of an insert's params: what the dialog plans once (planUnplaced) and keys that plan on. X, Y,
 *  Scale and Angle are left out, and so is Fixed, which planning does not read. */
export function unplacedParams(p: SvgInsertParams): SvgInsertParams {
  return { text: p.text, at: [0, 0], scale: 1, angle: 0, align: p.align ?? null, simplify: p.simplify ?? null, dpi: p.dpi ?? null, size_from: p.size_from ?? null, tolerance: p.tolerance ?? null };
}

/** The drawing planned once for the file as filtered and the fields that change what is inserted (Resolution, Size
 *  from, Place by, Simplify, Tolerance), at the origin, scale 1 and angle 0 (upstream preview_placement): placeCheck then
 *  moves it for X, Y, Scale and Angle instead of reading and planning the file again on every keystroke. The modelling
 *  range is checked where the plan is placed. */
export function planUnplaced(p: SvgInsertParams, format: DrawingFormat = "svg"): InsertCheck {
  const params = unplacedParams(p);
  let thin: SvgInsertPlan | null | undefined;
  const thinned = () => (thin === undefined ? (thin = planThinned(params, format, false)) : thin);
  try {
    const plan = planDrawingInsert(params, format, false);
    return plan.longSplines ? { plan, thinned } : { plan };
  } catch (e) {
    if (!(e instanceof DrawingError)) throw e;
    const plan = thinned();
    if (plan) return { plan: withThinnedNote(plan, e.message) };
    return { error: e.message, limit: /takes at most|more than the/.test(e.message) };
  }
}

/** The unplaced plan put where `p` says (upstream placed: the similarity of Scale, Angle and X, Y about the plan's
 *  origin, which is the drawing's middle with Place by Middle), and checked as checkInsert checks it: a placed point
 *  outside the modelling range, and the open sketch's (or an empty new one's) and the solver's limits. Ends are joined
 *  at the tolerance in the drawing's own mm (the plan's, at scale 1), where the insert joins them in the sketch's: at
 *  another scale OK may join a gap the preview keeps or the other way round, and the core decides then. A circle or an
 *  ellipse whose scaled radius leaves the sketch's range is dropped, as the insert drops it. */
export function placeCheck(unplaced: InsertCheck, p: SvgInsertParams, sketch: SketchView | null): InsertCheck {
  if ("error" in unplaced) return unplaced;
  const kGiven = p.scale ?? 1;
  const k = kGiven > 1e-9 && kGiven < 1e6 ? kGiven : 1;
  const f = placement([0, 0], k, ((p.angle ?? 0) * Math.PI) / 180, p.at ?? [0, 0]);
  const points: Vec2[] = [];
  for (const q of unplaced.plan.points) {
    const r = f(q);
    if (!(Math.abs(r[0]) <= MODEL_RANGE_MM && Math.abs(r[1]) <= MODEL_RANGE_MM)) return { error: outsideRange(r), limit: false };
    points.push(r);
  }
  const curves: PlannedCurve[] = [];
  for (const c of unplaced.plan.curves) {
    if (c.kind === "circle" || c.kind === "ellipse") {
      if (radiusInRange(c.r * k)) curves.push({ ...c, r: c.r * k });
    } else curves.push(c);
  }
  const plan: SvgInsertPlan = { ...unplaced.plan, points, curves, fixed: p.fixed === true };
  const why = drawingRefusal(sketch ? asModel(sketch) : emptySketch(), plan);
  if (why === null) return { plan };
  const thin = unplaced.thinned?.();
  const fallback = thin ? placeCheck({ plan: withThinnedNote(thin, why) }, p, sketch) : null;
  return fallback && "plan" in fallback ? fallback : { error: why, limit: true };
}

/** The fix said under a size refusal (the plan's "the size-limit refusals with their fix"). */
export const LIMIT_FIX = "Raise Simplify (or turn Auto on), switch off more of the drawing in the filter below, or split the drawing across sketches.";

// ---------------------------------------------------------------------------------------------------------------------
// Drawing it: the dialog's preview (the file as read, mm, y up) and the ghost on the sketch plane (the plan placed).

const TAU = 2 * Math.PI;

function arcPoints(c: Vec2, a: Vec2, b: Vec2): Vec2[] {
  const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  while (a1 <= a0) a1 += TAU;
  const n = Math.max(4, Math.ceil(((a1 - a0) / TAU) * 48));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = a0 + ((a1 - a0) * i) / n;
    return [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)] as const;
  });
}

function ellipsePoints(c: Vec2, major: Vec2, minor: number): Vec2[] {
  const ux = major[0] - c[0], uy = major[1] - c[1], ra = Math.hypot(ux, uy);
  const u: Vec2 = ra > 0 ? [ux / ra, uy / ra] : [1, 0], v: Vec2 = [-u[1], u[0]];
  return Array.from({ length: 49 }, (_, i) => {
    const t = (TAU * i) / 48;
    return [c[0] + u[0] * ra * Math.cos(t) + v[0] * minor * Math.sin(t), c[1] + u[1] * ra * Math.cos(t) + v[1] * minor * Math.sin(t)] as const;
  });
}

/** A control polygon as cubic Bézier pieces (every three points one piece), sampled; else the polygon itself. */
function bezierPoints(pts: readonly Vec2[]): Vec2[] {
  if (pts.length < 4 || (pts.length - 1) % 3 !== 0) return [...pts];
  const out: Vec2[] = [pts[0]!];
  for (let k = 0; k + 3 < pts.length; k += 3) {
    const [p0, p1, p2, p3] = [pts[k]!, pts[k + 1]!, pts[k + 2]!, pts[k + 3]!];
    for (let i = 1; i <= 16; i++) {
      const t = i / 16, s = 1 - t;
      const w = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t] as const;
      out.push([w[0] * p0[0] + w[1] * p1[0] + w[2] * p2[0] + w[3] * p3[0], w[0] * p0[1] + w[1] * p1[1] + w[2] * p2[1] + w[3] * p3[1]]);
    }
  }
  return out;
}

/** A piece of the drawing as a polyline (mm, y up); a text as a stroke along its baseline, as long as it is roughly. */
export function geomPolyline(g: DrawingGeom): Vec2[] {
  switch (g.kind) {
    case "line": return [g.a, g.b];
    case "circle": return arcPoints(g.c, [g.c[0] + g.r, g.c[1]], [g.c[0] + g.r, g.c[1] - 1e-12 * Math.max(1, g.r)]);
    case "arc": return arcPoints(g.c, g.a, g.b);
    case "ellipse": return ellipsePoints(g.c, g.major, g.minor);
    case "spline": return splinePolyline(g.pts, g.control, g.degree, false);
    case "conic": return bezierPoints(conicCubic(g.a, g.apex, g.b, g.rho));
    case "point": return [g.p, g.p];
    case "text": {
      const len = 0.6 * g.height * Math.max(1, g.text.length);
      return [g.at, [g.at[0] + len * Math.cos(g.angle), g.at[1] + len * Math.sin(g.angle)]];
    }
  }
}

/** A planned curve (sketch coordinates, placed) as a polyline. */
export function plannedPolyline(plan: Pick<SvgInsertPlan, "points">, c: PlannedCurve): Vec2[] {
  const p = (i: number) => plan.points[i]!;
  switch (c.kind) {
    case "line": return [p(c.a), p(c.b)];
    case "circle": return arcPoints(p(c.c), [p(c.c)[0] + c.r, p(c.c)[1]], [p(c.c)[0] + c.r, p(c.c)[1] - 1e-12 * Math.max(1, c.r)]);
    case "arc": return arcPoints(p(c.c), p(c.a), p(c.b));
    case "ellipse": return ellipsePoints(p(c.c), p(c.m), c.r);
    case "spline": return splinePolyline(c.pts.map(p), c.control, c.degree, false);
  }
}

/** An SVG path's data for polylines (mm, rounded to a micrometre). */
export function pathData(polys: readonly (readonly Vec2[])[]): string {
  const f = (v: number) => String(Math.round(v * 1000) / 1000);
  return polys.map((poly) => poly.map((q, i) => `${i ? "L" : "M"}${f(q[0])} ${f(q[1])}`).join("")).join("");
}

/** The placed drawing the viewport draws as a ghost on the sketch plane while the dialog is open (InsertSvgGhost.tsx):
 *  its frame and its polylines in sketch coordinates; null when there is nothing to draw. */
export interface InsertGhost {
  readonly frame: Frame;
  readonly polylines: readonly (readonly Vec2[])[];
}

export const useInsertGhost = create<{ ghost: InsertGhost | null }>(() => ({ ghost: null }));

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
