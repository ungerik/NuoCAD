// The Insert SVG dialog's filter set (plan scans P1, docs/plans/2026-12-13-plan-scans.md "P1: SVG import and its
// filter set"). NuoCAD's own: upstream's dialog has no filter. Pure: no DOM, no runtime. The rows, picks and the
// geometric classes (geometricClasses) serve Insert DXF too: dxfFilter.ts sorts a DXF's entities into the same classes
// (DrawingClassified) and cuts them out of its text.
//
// classifySvg reads a file once (svg.ts readSvgDrawing, which names the element behind every piece of geometry) and
// sorts its drawable elements ("units") into classes: Text, Images, Hidden, Fill only, Hatching, Arrowheads and ticks,
// Tiny, one class per stroke colour and one per top-level layer. An element can be in several classes and is left out
// when any class it is in is off; a pick of the element itself (the dialog's preview) wins over its classes.
// filterSvgText then cuts what is left out of the file's text by the elements' spans, so the text sent to
// sketch.insert_svg is the file minus those elements, and the log records exactly what was inserted.
//
// A unit is a shape (`path`, `line`, `rect`, `circle`, `ellipse`, `polyline`, `polygon`), a `text` (with its `tspan`s
// and `textPath`s), a `use` (with everything it draws through its reference) or an `image`, that is not inside another
// unit. A shape inside a `defs`, `clipPath`, `mask`, `symbol`, `marker` or `pattern` is not drawn by itself: when a `use`
// points at it (or at a group holding it) it is part of that `use`; otherwise it is a unit of the Hidden class.
//
// The heuristics are deliberately simple and deterministic; their thresholds are the named constants below, measured
// against the diagonal of the box round the whole drawing as read. Styles are read from presentation attributes and
// `style` attributes, inherited down the tree as SVG inherits them; a `<style>` sheet's rules (CSS classes and
// selectors) are not read.

import type { Vec2 } from "../kernel/types.js";
import { boundsOf } from "./drawing.js";
import { DrawingError, readSvgDrawing, svgElements, SVG_DEFAULT_DPI, type DrawingGeom, type SvgElement } from "./svg.js";

/** The fixed classes, as the dialog lists them. */
export type FilterClass = "text" | "images" | "hidden" | "fill" | "hatching" | "arrows" | "tiny";

export interface FilterClassInfo {
  readonly key: FilterClass;
  readonly label: string;
  /** Whether the class is kept when the dialog opens. */
  readonly on: boolean;
  /** Images are never geometry: always left out. */
  readonly switchable: boolean;
  readonly help: string;
}

/** The Tiny class's size when the dialog opens: an element whose box's diagonal is under this share of the drawing's. */
export const TINY_DEFAULT_FRACTION = 0.005;
/** Hatching: segments within this angle of each other (degrees) count as parallel. */
export const HATCH_ANGLE_TOL_DEG = 1;
/** Hatching: the fewest parallel, evenly spaced lines (counted across) that make a run. */
export const HATCH_MIN_RUN = 4;
/** Hatching: a hatch line is at most this share of the drawing's diagonal long ("short"). */
export const HATCH_MAX_LENGTH_FRACTION = 0.2;
/** Hatching: the lines of a run lie at most this share of the drawing's diagonal apart. */
export const HATCH_MAX_GAP_FRACTION = 0.05;
/** Hatching: "evenly spaced": each gap of a run is within this share of the run's first gap. */
export const HATCH_GAP_TOL = 0.15;
/** Arrowheads: a closed triangle whose box's diagonal is at most this share of the drawing's. */
export const ARROW_MAX_FRACTION = 0.03;
/** Ticks: a lone line at most this share of the drawing's diagonal long ... */
export const TICK_MAX_FRACTION = 0.03;
/** ... with its middle or an end within this share of the drawing's diagonal of the end of another element's line ... */
export const TICK_TOUCH_FRACTION = 0.002;
/** ... that is at least this many times longer than the tick. */
export const TICK_LONGER_FACTOR = 2;

export const FILTER_CLASSES: readonly FilterClassInfo[] = [
  { key: "text", label: "Text", on: false, switchable: true, help: "<text>, <tspan> and <textPath>: sketch text is not ported, so text never makes curves" },
  { key: "images", label: "Images", on: false, switchable: false, help: "<image>: a picture is never geometry (use a canvas and trace it instead)" },
  { key: "hidden", label: "Hidden", on: false, switchable: true, help: "display:none, visibility:hidden or zero opacity, or inside <defs>, <clipPath> or <mask> with no <use> drawing it" },
  { key: "fill", label: "Fill only", on: true, switchable: true, help: "a filled shape with no stroke (solid fills, poché, hatch blocks)" },
  { key: "hatching", label: "Hatching", on: false, switchable: true, help: `runs of ${HATCH_MIN_RUN} or more short, parallel, evenly spaced lines, and shapes filled with a <pattern> and no stroke` },
  { key: "arrows", label: "Arrowheads and ticks", on: false, switchable: true, help: `closed triangles under ${ARROW_MAX_FRACTION * 100}% of the drawing, and lone short strokes at another line's end (dimension clutter)` },
  { key: "tiny", label: "Tiny", on: false, switchable: true, help: "an element whose box is smaller than the size set (a share of the drawing's diagonal)" },
];

/** The classes as a DXF's filter names them (dxfFilter.ts classifyDxf sorts its entities into the same classes). */
export const DXF_CLASS_TEXT: Readonly<Record<FilterClass, { readonly label: string; readonly help: string }>> = {
  text: { label: "Text", help: "TEXT, MTEXT, ATTRIB and ATTDEF: sketch text is not ported, so text never makes curves" },
  images: { label: "Images", help: "IMAGE and WIPEOUT: a picture is never geometry (use a canvas and trace it instead)" },
  hidden: { label: "Hidden", help: "on a layer that is off or frozen, made invisible, or in paper space (which the insert never reads)" },
  fill: { label: "Fill only", help: "SOLID and TRACE, and a HATCH with a solid fill" },
  hatching: { label: "Hatching", help: `HATCH, and runs of ${HATCH_MIN_RUN} or more short, parallel, evenly spaced lines` },
  arrows: { label: "Dimensions, arrowheads and ticks", help: `DIMENSION, LEADER, MULTILEADER and TOLERANCE; closed triangles under ${ARROW_MAX_FRACTION * 100}% of the drawing, and lone short lines at another line's end` },
  tiny: { label: "Tiny", help: "an entity whose box is smaller than the size set (a share of the drawing's diagonal)" },
};

/** What the dialog has set: the fixed classes (missing: as FILTER_CLASSES opens them), stroke colours and layers (missing:
 *  on), the Tiny size as a share of the drawing's diagonal, and the elements picked in the preview (element index: kept). */
export interface FilterSettings {
  readonly classes: Readonly<Partial<Record<FilterClass, boolean>>>;
  readonly colours: Readonly<Record<string, boolean>>;
  readonly layers: Readonly<Record<number, boolean>>;
  readonly tiny: number;
  readonly picks: Readonly<Record<number, boolean>>;
}

export const DEFAULT_FILTER: FilterSettings = { classes: {}, colours: {}, layers: {}, tiny: TINY_DEFAULT_FRACTION, picks: {} };

export type UnitKind = "shape" | "text" | "use" | "image";

/** A drawable element and what it draws. */
export interface SvgUnit {
  /** Its element (an index into SvgClassified.elements). */
  readonly el: number;
  readonly kind: UnitKind;
  /** The fixed classes it is in, Tiny apart (it depends on the size set). */
  readonly classes: readonly Exclude<FilterClass, "tiny">[];
  /** Its stroke colour (normalised: `#rrggbb`, else the value as written in lower case), null without a stroke. */
  readonly colour: string | null;
  /** The top-level group it is in (an element index), null outside one. */
  readonly layer: number | null;
  /** The diagonal of its box in mm, 0 when it draws nothing. */
  readonly size: number;
  /** The geometry it draws (indices into SvgClassified.geometry). */
  readonly pieces: readonly number[];
}

export interface SvgLayer {
  readonly el: number;
  readonly name: string;
}

/** A drawing read and sorted for the filter: an SVG's (classifySvg) or a DXF's (dxfFilter.ts classifyDxf). The rows,
 *  picks and the preview read only this; cutting the file is the format's own (filteredSvg, filteredDxf). */
export interface DrawingClassified {
  readonly format: "svg" | "dxf";
  readonly text: string;
  /** The file's elements (an SVG's elements, a DXF's ENTITIES records), each with its name (`path`, `LINE`). */
  readonly elements: readonly { readonly name: string }[];
  /** The drawing as read at 96 dpi (mm, y up); empty when it could not be read. */
  readonly geometry: readonly DrawingGeom[];
  readonly units: readonly SvgUnit[];
  /** The box round all its geometry, and its diagonal (0 without geometry). */
  readonly bounds: readonly [Vec2, Vec2] | null;
  readonly diagonal: number;
  readonly layers: readonly SvgLayer[];
  /** Why the file could not be read, when it could not. */
  readonly error: string | null;
  /** A colour key's row label and swatch where the key itself is not one (a DXF's `aci:1`, "1 red"). */
  readonly colourLabels?: Readonly<Record<string, string>>;
  readonly swatches?: Readonly<Record<string, string>>;
}

export interface SvgClassified extends DrawingClassified {
  readonly format: "svg";
  readonly elements: readonly SvgElement[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Styles.

const SHAPES: ReadonlySet<string> = new Set(["path", "line", "rect", "circle", "ellipse", "polyline", "polygon"]);
const TEXTS: ReadonlySet<string> = new Set(["text", "tspan", "textPath"]);
/** Elements whose contents are drawn only through a reference (svg.ts definedOnly). */
const DEFINED_ONLY: ReadonlySet<string> = new Set(["defs", "clipPath", "mask", "symbol", "marker", "pattern"]);

/** A property as the element declares it: its `style` attribute first, then the presentation attribute. */
function declared(attrs: Readonly<Record<string, string>>, prop: string): string | undefined {
  const style = attrs["style"];
  if (style !== undefined) {
    let found: string | undefined;
    for (const decl of style.split(";")) {
      const c = decl.indexOf(":");
      if (c >= 0 && decl.slice(0, c).trim().toLowerCase() === prop) found = decl.slice(c + 1).replace(/!important\s*$/i, "").trim();
    }
    if (found !== undefined) return found;
  }
  const v = attrs[prop];
  return v === undefined ? undefined : v.trim();
}

interface Style {
  readonly fill: string;
  readonly stroke: string;
  readonly color: string;
  readonly visibility: string;
  readonly fillOpacity: string;
  readonly strokeOpacity: string;
  readonly strokeWidth: string;
  /** `display: none` here or on an ancestor. */
  readonly displayNone: boolean;
  /** `opacity: 0` here or on an ancestor. */
  readonly transparent: boolean;
}

const ROOT_STYLE: Style = { fill: "black", stroke: "none", color: "black", visibility: "visible", fillOpacity: "1", strokeOpacity: "1", strokeWidth: "1", displayNone: false, transparent: false };

const zero = (v: string) => {
  const n = parseFloat(v);
  return Number.isFinite(n) && n <= 0;
};

/** An element's style from its parent's: the inherited properties carried down, `inherit` taking the parent's value. */
function styleOf(attrs: Readonly<Record<string, string>>, parent: Style): Style {
  const take = (prop: string, from: string) => {
    const v = declared(attrs, prop);
    return v === undefined || v.toLowerCase() === "inherit" || v === "" ? from : v;
  };
  const display = declared(attrs, "display")?.toLowerCase();
  const opacity = declared(attrs, "opacity");
  return {
    fill: take("fill", parent.fill),
    stroke: take("stroke", parent.stroke),
    color: take("color", parent.color),
    visibility: take("visibility", parent.visibility).toLowerCase(),
    fillOpacity: take("fill-opacity", parent.fillOpacity),
    strokeOpacity: take("stroke-opacity", parent.strokeOpacity),
    strokeWidth: take("stroke-width", parent.strokeWidth),
    displayNone: parent.displayNone || display === "none",
    transparent: parent.transparent || (opacity !== undefined && zero(opacity)),
  };
}

const NAMED: Readonly<Record<string, string>> = {
  black: "#000000", white: "#ffffff", red: "#ff0000", green: "#008000", blue: "#0000ff", yellow: "#ffff00", cyan: "#00ffff", aqua: "#00ffff",
  magenta: "#ff00ff", fuchsia: "#ff00ff", gray: "#808080", grey: "#808080", silver: "#c0c0c0", maroon: "#800000", olive: "#808000",
  lime: "#00ff00", navy: "#000080", purple: "#800080", teal: "#008080", orange: "#ffa500", darkgray: "#a9a9a9", darkgrey: "#a9a9a9",
  lightgray: "#d3d3d3", lightgrey: "#d3d3d3", dimgray: "#696969", dimgrey: "#696969", brown: "#a52a2a",
};

/** A paint as a key: `#rrggbb` for a colour NuoCAD can spell that way, else the value in lower case. */
export function colourKey(paint: string, color = "black"): string {
  let v = paint.trim().toLowerCase();
  if (v === "currentcolor") v = color.trim().toLowerCase();
  if (Object.hasOwn(NAMED, v)) return NAMED[v]!;
  let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])[0-9a-f]?$/.exec(v);
  if (m) return `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`;
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(v);
  if (m) return `#${m[1]}`;
  m = /^rgba?\(\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)\s*[,\s]\s*([\d.]+)(%?)/.exec(v);
  if (m) {
    const ch = (n: string, pc: string) => Math.max(0, Math.min(255, Math.round(pc ? (parseFloat(n) * 255) / 100 : parseFloat(n))));
    return `#${[ch(m[1]!, m[2]!), ch(m[3]!, m[4]!), ch(m[5]!, m[6]!)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  }
  return v;
}

const none = (paint: string) => {
  const v = paint.trim().toLowerCase();
  return v === "none" || v === "transparent" || v === "";
};

/** The id a `url(#id)` paint names, else null. */
const urlId = (paint: string): string | null => /^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/i.exec(paint.trim())?.[1] ?? null;

// ---------------------------------------------------------------------------------------------------------------------
// References.

/** The element each id names: the first to close, as the reader indexes them (svg.ts indexIds). */
function idIndex(elements: readonly SvgElement[]): Map<string, number> {
  const ids = new Map<string, number>();
  elements.forEach((e, i) => {
    const id = e.attrs["id"]?.trim();
    if (!id) return;
    const had = ids.get(id);
    if (had === undefined || elements[had]!.end > e.end) ids.set(id, i);
  });
  return ids;
}

/** The element a `use` points at, or null. */
function useTarget(e: SvgElement, ids: ReadonlyMap<string, number>): number | null {
  if (e.name !== "use") return null;
  const href = (e.attrs["href"] ?? "").trim();
  return href.startsWith("#") ? (ids.get(href.slice(1)) ?? null) : null;
}

/** Each element's children, in document order. */
function childrenOf(elements: readonly SvgElement[]): number[][] {
  const kids: number[][] = elements.map(() => []);
  elements.forEach((e, i) => {
    if (e.parent >= 0) kids[e.parent]!.push(i);
  });
  return kids;
}

/** The first `svg` element: the one the reader takes as the root. */
const rootOf = (elements: readonly SvgElement[]) => elements.findIndex((e) => e.name === "svg");

// ---------------------------------------------------------------------------------------------------------------------
// The classes.

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

interface Seg {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly unit: number;
}

/** The segments that lie in hatch runs: at most HATCH_MAX_LENGTH_FRACTION of `diag` long, grouped by direction (within
 *  HATCH_ANGLE_TOL_DEG), ordered across it, segments on one line together; a run is at least HATCH_MIN_RUN lines in a
 *  row, each gap within HATCH_GAP_TOL of the run's first and at most HATCH_MAX_GAP_FRACTION of `diag`, each line beside
 *  the next (their spans along the direction overlap). Returns indices into `segs`. */
export function hatchSegments(segs: readonly Seg[], diag: number): Set<number> {
  const out = new Set<number>();
  if (!(diag > 0)) return out;
  const tol = (HATCH_ANGLE_TOL_DEG * Math.PI) / 180;
  const maxLen = HATCH_MAX_LENGTH_FRACTION * diag, maxGap = HATCH_MAX_GAP_FRACTION * diag, same = 1e-6 * diag;
  const cand = segs.flatMap((s, i) => {
    const len = dist(s.a, s.b);
    if (!(len > 0 && len <= maxLen)) return [];
    let th = Math.atan2(s.b[1] - s.a[1], s.b[0] - s.a[0]);
    if (th < 0) th += Math.PI;
    if (th >= Math.PI) th -= Math.PI;
    if (th > Math.PI - tol) th -= Math.PI; // near-horizontal either way round
    return [{ i, th }];
  });
  cand.sort((p, q) => p.th - q.th || p.i - q.i);
  let from = 0;
  while (from < cand.length) {
    let to = from + 1;
    while (to < cand.length && cand[to]!.th - cand[to - 1]!.th <= tol) to++;
    const group = cand.slice(from, to);
    from = to;
    if (group.length < HATCH_MIN_RUN) continue;
    const th = group.reduce((t, g) => t + g.th, 0) / group.length;
    const u: Vec2 = [Math.cos(th), Math.sin(th)], n: Vec2 = [-u[1], u[0]];
    const lines = group.map((g) => {
      const s = segs[g.i]!;
      const ta = s.a[0] * u[0] + s.a[1] * u[1], tb = s.b[0] * u[0] + s.b[1] * u[1];
      return { i: g.i, d: ((s.a[0] + s.b[0]) * n[0] + (s.a[1] + s.b[1]) * n[1]) / 2, lo: Math.min(ta, tb), hi: Math.max(ta, tb) };
    });
    lines.sort((p, q) => p.d - q.d || p.lo - q.lo || p.i - q.i);
    // Ranks: the lines on one line across (within `same`) together.
    const ranks: { d: number; members: typeof lines }[] = [];
    for (const l of lines) {
      const last = ranks[ranks.length - 1];
      if (last && l.d - last.d <= same) last.members.push(l);
      else ranks.push({ d: l.d, members: [l] });
    }
    const beside = (p: (typeof ranks)[number], q: (typeof ranks)[number]) => p.members.some((a) => q.members.some((b) => a.lo <= b.hi && b.lo <= a.hi));
    let start = 0;
    while (start < ranks.length) {
      let end = start + 1, gap = -1;
      while (end < ranks.length) {
        const g = ranks[end]!.d - ranks[end - 1]!.d;
        if (g > maxGap || !beside(ranks[end - 1]!, ranks[end]!)) break;
        if (gap < 0) gap = g;
        else if (Math.abs(g - gap) > HATCH_GAP_TOL * gap) break;
        end++;
      }
      if (end - start >= HATCH_MIN_RUN) for (let k = start; k < end; k++) for (const m of ranks[k]!.members) out.add(m.i);
      // A run that broke on its gap may start again at its last line.
      start = end - start >= 2 ? end - 1 : end;
    }
  }
  return out;
}

/** Whether `lines` (three of them) close a triangle: three corners, each the end of two of them. */
function closedTriangle(lines: readonly { a: Vec2; b: Vec2 }[], eps: number): boolean {
  if (lines.length !== 3) return false;
  const corners: { p: Vec2; n: number }[] = [];
  for (const l of lines) {
    for (const p of [l.a, l.b]) {
      const c = corners.find((q) => dist(q.p, p) <= eps);
      if (c) c.n++;
      else corners.push({ p, n: 1 });
    }
  }
  return corners.length === 3 && corners.every((c) => c.n === 2);
}

/** Reads and sorts a file's drawable elements (see the module's head). A file that cannot be read has no geometry and
 *  `error` says why; its elements are still listed. */
export function classifySvg(text: string): SvgClassified {
  const listed = svgElements(text);
  const elements = listed.elements;
  let geometry: readonly DrawingGeom[] = [];
  let error: string | null = listed.error ?? null;
  if (error === null) {
    try {
      geometry = readSvgDrawing(text, SVG_DEFAULT_DPI).geometry;
    } catch (e) {
      if (!(e instanceof DrawingError)) throw e;
      error = e.message;
    }
  }
  const ids = idIndex(elements);
  const kids = childrenOf(elements);
  const root = rootOf(elements);

  // Styles, the defined-only containers, and the elements a `use` draws (its target and everything inside it).
  const styles: Style[] = [];
  const defined: boolean[] = [];
  const referenced = new Uint8Array(elements.length);
  const markReferenced = (t: number) => {
    const stack = [t];
    while (stack.length) {
      const i = stack.pop()!;
      if (referenced[i]) continue;
      referenced[i] = 1;
      stack.push(...kids[i]!);
    }
  };
  elements.forEach((e, i) => {
    const parent = e.parent >= 0 ? styles[e.parent]! : ROOT_STYLE;
    styles.push(styleOf(e.attrs, parent));
    defined.push((e.parent >= 0 && defined[e.parent]!) || DEFINED_ONLY.has(e.name));
    const t = useTarget(e, ids);
    if (t !== null) markReferenced(t);
  });

  // The units: drawable elements not inside another unit, and not content a `use` draws from a defined-only container.
  const unitOf = new Int32Array(elements.length).fill(-1);
  const unitEls: number[] = [];
  elements.forEach((e, i) => {
    if (i === root) return;
    const up = e.parent >= 0 ? unitOf[e.parent]! : -1;
    if (up >= 0) return void (unitOf[i] = up);
    const drawable = SHAPES.has(e.name) || TEXTS.has(e.name) || e.name === "use" || e.name === "image";
    if (!drawable || (defined[i] && referenced[i])) return;
    unitOf[i] = unitEls.length;
    unitEls.push(i);
  });

  // Each piece to the unit that draws it: through the reference it came by, else its own element.
  const pieces: number[][] = unitEls.map(() => []);
  geometry.forEach((g, k) => {
    const u = unitOf[g.via ?? g.source] ?? -1;
    if (u >= 0) pieces[u]!.push(k);
  });

  const bounds = boundsOf(geometry);
  const diagonal = bounds ? dist(bounds[0], bounds[1]) : 0;

  const shapes = geometricClasses(geometry, pieces, diagonal, unitEls.map((el) => {
    const name = elements[el]!.name;
    return name !== "image" && !TEXTS.has(name);
  }));

  // The layers: the groups directly under the root.
  const layerOf = new Int32Array(elements.length).fill(-1);
  const layers: SvgLayer[] = [];
  elements.forEach((e, i) => {
    if (e.parent < 0) return;
    if (e.parent === root && e.name === "g") {
      layerOf[i] = i;
      layers.push({ el: i, name: e.attrs["label"]?.trim() || e.attrs["id"]?.trim() || e.attrs["class"]?.trim() || `Layer ${layers.length + 1}` });
    } else layerOf[i] = layerOf[e.parent]!;
  });

  const units: SvgUnit[] = unitEls.map((el, u) => {
    const e = elements[el]!;
    const kind: UnitKind = e.name === "image" ? "image" : TEXTS.has(e.name) ? "text" : e.name === "use" ? "use" : "shape";
    let st = styles[el]!;
    // A `use` paints its target as the target declares itself, else as the `use` passes down.
    const target = kind === "use" ? useTarget(e, ids) : null;
    if (target !== null) st = styleOf(elements[target]!.attrs, { ...st, displayNone: false, transparent: false });
    const stroked = !none(st.stroke) && !zero(st.strokeOpacity) && !zero(st.strokeWidth);
    const filled = !none(st.fill) && !zero(st.fillOpacity);
    const fillId = filled ? urlId(st.fill) : null;
    const patternFill = fillId !== null && elements[ids.get(fillId) ?? -1]?.name === "pattern";
    const size = shapes[u]!.size;
    const classes: Exclude<FilterClass, "tiny">[] = [];
    if (kind === "text") classes.push("text");
    if (kind === "image") classes.push("images");
    const invisible = styles[el]!.displayNone || styles[el]!.transparent || st.visibility === "hidden" || st.visibility === "collapse";
    if (invisible || (defined[el] && !referenced[el])) classes.push("hidden");
    if (kind !== "image" && filled && !stroked) classes.push("fill");
    if (shapes[u]!.hatching || (patternFill && !stroked)) classes.push("hatching");
    if (shapes[u]!.arrows) classes.push("arrows");
    return {
      el,
      kind,
      classes,
      colour: stroked && kind !== "image" ? colourKey(st.stroke, st.color) : null,
      layer: layerOf[el]! >= 0 ? layerOf[el]! : null,
      size,
      pieces: pieces[u]!,
    };
  });
  return { format: "svg", text, elements, geometry, units, bounds, diagonal, layers, error };
}

/** What a unit's geometry says of it, whatever the format: the diagonal of its box (mm, 0 when it draws nothing), whether
 *  it is hatching (every line of a line-only unit in a hatch run, hatchSegments) and, for a unit that may be one
 *  (`arrowable`: not text, not a picture), whether it is an arrowhead (a closed triangle under ARROW_MAX_FRACTION of the
 *  drawing) or a tick (a lone short line touching the end of a longer one of another unit). `pieces`: each unit's
 *  geometry, indices into `geometry`. */
export function geometricClasses(geometry: readonly DrawingGeom[], pieces: readonly (readonly number[])[], diagonal: number, arrowable: readonly boolean[]): { size: number; hatching: boolean; arrows: boolean }[] {
  // Line segments, for hatching and ticks.
  const segs: Seg[] = [];
  const lineOnly: boolean[] = pieces.map((ks) => ks.length > 0 && ks.every((k) => geometry[k]!.kind === "line"));
  pieces.forEach((ks, u) => {
    for (const k of ks) {
      const g = geometry[k]!;
      if (g.kind === "line") segs.push({ a: g.a, b: g.b, unit: u });
    }
  });
  const lineSegs = segs.filter((s) => lineOnly[s.unit]);
  const hatch = hatchSegments(lineSegs, diagonal);
  const hatchedUnits = new Map<number, { all: number; in: number }>();
  lineSegs.forEach((s, i) => {
    const h = hatchedUnits.get(s.unit) ?? { all: 0, in: 0 };
    h.all++;
    if (hatch.has(i)) h.in++;
    hatchedUnits.set(s.unit, h);
  });

  // Ticks: the ends of every line, on a grid of cells TICK_TOUCH_FRACTION of the diagonal wide.
  const touch = TICK_TOUCH_FRACTION * diagonal;
  const ends = new Map<string, { p: Vec2; unit: number; len: number }[]>();
  const cell = (p: Vec2) => [Math.floor(p[0] / touch), Math.floor(p[1] / touch)] as const;
  if (touch > 0) {
    for (const s of segs) {
      const len = dist(s.a, s.b);
      for (const p of [s.a, s.b]) {
        const [cx, cy] = cell(p);
        const key = `${cx},${cy}`;
        const list = ends.get(key);
        if (list) list.push({ p, unit: s.unit, len });
        else ends.set(key, [{ p, unit: s.unit, len }]);
      }
    }
  }
  const touchesLongerEnd = (q: Vec2, unit: number, len: number): boolean => {
    const [cx, cy] = cell(q);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const e of ends.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (e.unit !== unit && e.len >= TICK_LONGER_FACTOR * len && dist(e.p, q) <= touch) return true;
        }
      }
    }
    return false;
  };

  return pieces.map((ks, u) => {
    const own = ks.map((k) => geometry[k]!);
    const box = boundsOf(own);
    const size = box ? dist(box[0], box[1]) : 0;
    const h = hatchedUnits.get(u);
    let arrows = false;
    if (arrowable[u] && diagonal > 0) {
      const lines = own.flatMap((g) => (g.kind === "line" ? [g] : []));
      const arrow = lines.length === own.length && size <= ARROW_MAX_FRACTION * diagonal && closedTriangle(lines, 1e-6 * diagonal + 1e-12);
      let tick = false;
      if (lines.length === 1 && own.length === 1 && touch > 0) {
        const l = lines[0]!, len = dist(l.a, l.b);
        const mid: Vec2 = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2];
        tick = len > 0 && len <= TICK_MAX_FRACTION * diagonal && [l.a, l.b, mid].some((q) => touchesLongerEnd(q, u, len));
      }
      arrows = arrow || tick;
    }
    return { size, hatching: !!h && h.in === h.all, arrows };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Settings.

const classOn = (f: FilterSettings, k: FilterClass): boolean => {
  const info = FILTER_CLASSES.find((c) => c.key === k)!;
  return info.switchable ? (f.classes[k] ?? info.on) : info.on;
};

/** Whether `u` is in the Tiny class at the size `f` sets. */
export const isTiny = (c: DrawingClassified, u: SvgUnit, f: FilterSettings): boolean => u.size > 0 && u.size < f.tiny * c.diagonal;

/** The class keys a unit is in: its fixed classes, Tiny, `colour:<key>` and `layer:<element>`. */
export function unitClassKeys(c: DrawingClassified, u: SvgUnit, f: FilterSettings): string[] {
  return [...u.classes, ...(isTiny(c, u, f) ? ["tiny"] : []), ...(u.colour !== null ? [`colour:${u.colour}`] : []), ...(u.layer !== null ? [`layer:${u.layer}`] : [])];
}

/** Whether the row `key` (a class, `colour:<key>` or `layer:<element>`) is on. */
export function rowOn(f: FilterSettings, key: string): boolean {
  if (key.startsWith("colour:")) return f.colours[key.slice(7)] ?? true;
  if (key.startsWith("layer:")) return f.layers[Number(key.slice(6))] ?? true;
  return classOn(f, key as FilterClass);
}

/** Whether the classes keep `u` (picks apart): no class it is in is off; an image never. */
export function keptByClasses(c: DrawingClassified, u: SvgUnit, f: FilterSettings): boolean {
  if (u.kind === "image") return false;
  return unitClassKeys(c, u, f).every((k) => rowOn(f, k));
}

/** Whether `u` is kept: its pick, else its classes. An image is never kept. */
export function unitKept(c: DrawingClassified, u: SvgUnit, f: FilterSettings): boolean {
  if (u.kind === "image") return false;
  return f.picks[u.el] ?? keptByClasses(c, u, f);
}

export interface FilterRow {
  /** A FilterClass, `colour:<key>` or `layer:<element>`. */
  readonly key: string;
  readonly label: string;
  readonly group: "class" | "colour" | "layer";
  /** The elements in it. */
  readonly count: number;
  readonly on: boolean;
  readonly switchable: boolean;
  /** A colour row's CSS colour (null for a paint that is not a plain colour). */
  readonly swatch?: string | null;
  readonly help: string;
}

/** The dialog's rows: every fixed class, then one per stroke colour (most used first) and one per layer (in file order),
 *  each with the elements in it. */
export function filterRows(c: DrawingClassified, f: FilterSettings): FilterRow[] {
  const count = new Map<string, number>();
  for (const u of c.units) for (const k of unitClassKeys(c, u, f)) count.set(k, (count.get(k) ?? 0) + 1);
  const dxf = c.format === "dxf";
  const rows: FilterRow[] = FILTER_CLASSES.map((k) => ({ key: k.key, label: dxf ? DXF_CLASS_TEXT[k.key].label : k.label, group: "class", count: count.get(k.key) ?? 0, on: classOn(f, k.key), switchable: k.switchable, help: dxf ? DXF_CLASS_TEXT[k.key].help : k.help }));
  const colours = [...count.keys()].filter((k) => k.startsWith("colour:")).sort((a, b) => count.get(b)! - count.get(a)! || a.localeCompare(b));
  for (const k of colours) {
    const key = k.slice(7);
    const label = c.colourLabels?.[key] ?? key;
    rows.push({ key: k, label, group: "colour", count: count.get(k)!, on: rowOn(f, k), switchable: true, swatch: c.swatches?.[key] ?? (/^#[0-9a-f]{6}$/.test(key) ? key : null), help: dxf ? `entities drawn in colour ${label}` : `elements stroked ${key}` });
  }
  for (const l of c.layers) {
    const k = `layer:${l.el}`;
    rows.push({ key: k, label: l.name, group: "layer", count: count.get(k) ?? 0, on: rowOn(f, k), switchable: true, help: dxf ? `the entities on layer "${l.name}"` : `the elements of the top-level group "${l.name}"` });
  }
  return rows;
}

/** `f` with row `key` switched to `on`. */
export function setRow(f: FilterSettings, key: string, on: boolean): FilterSettings {
  if (key.startsWith("colour:")) return { ...f, colours: { ...f.colours, [key.slice(7)]: on } };
  if (key.startsWith("layer:")) return { ...f, layers: { ...f.layers, [Number(key.slice(6))]: on } };
  const info = FILTER_CLASSES.find((c) => c.key === key);
  return info?.switchable ? { ...f, classes: { ...f.classes, [key]: on } } : f;
}

/** `f` with element `el` picked the other way: kept when it was left out and the other way round. A pick that agrees
 *  with the classes is dropped, so the element follows them again. */
export function togglePick(c: DrawingClassified, f: FilterSettings, el: number): FilterSettings {
  const u = c.units.find((x) => x.el === el);
  if (!u || u.kind === "image") return f;
  const next = !unitKept(c, u, f);
  const picks = { ...f.picks };
  if (next === keptByClasses(c, u, f)) delete picks[el];
  else picks[el] = next;
  return { ...f, picks };
}

/** The elements left out. */
export function removedElements(c: DrawingClassified, f: FilterSettings): number[] {
  return c.units.filter((u) => !unitKept(c, u, f)).map((u) => u.el);
}

/** The text sent to sketch.insert_svg: the file without the elements left out (filterSvgText). */
export function filteredSvg(c: SvgClassified, f: FilterSettings): string {
  return filterSvgText(c.text, c.elements, new Set(removedElements(c, f)));
}

// ---------------------------------------------------------------------------------------------------------------------
// The filter.

const isSpace = (ch: string | undefined) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";

/** Where a start tag at `start` ends (past its `>`): a `>` inside a quoted value does not end it (svg.ts tokenize). */
function tagEnd(text: string, start: number): number {
  let quote = "";
  for (let k = start + 1; k < text.length; k++) {
    const ch = text[k]!;
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ">") return k + 1;
  }
  return text.length;
}

/** The span of the value (inside its quotes) of the first attribute with local name `local` in the start tag at
 *  `start`, read as svg.ts parseAttrs reads them, or null. */
export function attrValueSpan(text: string, start: number, local: string): readonly [number, number] | null {
  const end = tagEnd(text, start);
  let i = start + 1;
  while (i < end && !isSpace(text[i]) && text[i] !== ">" && text[i] !== "/") i++; // the name
  const seen = new Set<string>();
  while (i < end) {
    while (i < end && isSpace(text[i])) i++;
    const k0 = i;
    while (i < end && !isSpace(text[i]) && text[i] !== "=" && text[i] !== ">") i++;
    const key = text.slice(k0, i);
    if (i === k0) {
      i++;
      continue;
    }
    while (i < end && isSpace(text[i])) i++;
    if (text[i] !== "=") continue;
    i++;
    while (i < end && isSpace(text[i])) i++;
    const q = text[i];
    if (q !== '"' && q !== "'") {
      while (i < end && !isSpace(text[i])) i++;
      continue;
    }
    const close = text.indexOf(q, i + 1);
    const v0 = i + 1, v1 = close < 0 || close >= end ? end - 1 : close;
    i = v1 + 1;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (key.slice(key.indexOf(":") + 1) === local) return [v0, v1];
  }
  return null;
}

/** The end tag's start of an element with children, or null for an empty one. */
function endTagStart(text: string, e: SvgElement): number | null {
  if (tagEnd(text, e.start) >= e.end) return null;
  const k = text.lastIndexOf("</", e.end - 1);
  return k > e.start ? k : null;
}

interface Edit {
  readonly from: number;
  readonly to: number;
  readonly with: string;
}

function applyEdits(text: string, edits: Edit[], offset = 0): string {
  edits.sort((a, b) => a.from - b.from || a.to - b.to);
  let out = "", at = offset;
  for (const e of edits) {
    out += text.slice(at, e.from) + e.with;
    at = e.to;
  }
  return out;
}

/**
 * The file's text without the elements of `removed` (indices into `elements`, as svgElements lists them for `text`), each
 * cut out by its span with everything inside it. The result is as well formed as the file: whole elements go, nothing
 * else changes. A `use` that is kept still draws what it drew: when the element it points at was cut out, or lost
 * something inside it, an untouched copy of that element (under a fresh id) goes into a `<defs>` at the end of the root
 * and the `use` points at the copy; references inside the copy are treated the same way. Comments, text and attribute
 * spellings are kept as they were. Namespace prefixes declared between the root and a copied element are not carried
 * along (NuoCAD's reader does not read namespaces).
 */
export function filterSvgText(text: string, elements: readonly SvgElement[], removed: ReadonlySet<number>): string {
  if (!removed.size) return text;
  const n = elements.length;
  const gone = new Uint8Array(n), dirty = new Uint8Array(n);
  elements.forEach((e, i) => {
    gone[i] = removed.has(i) || (e.parent >= 0 && gone[e.parent] === 1) ? 1 : 0;
  });
  for (let i = n - 1; i >= 0; i--) {
    if (gone[i]) dirty[i] = 1;
    const p = elements[i]!.parent;
    if (p >= 0 && dirty[i]) dirty[p] = 1;
  }
  const ids = idIndex(elements);
  const used = new Set(ids.keys());
  const intact = (t: number) => !dirty[t];
  const kids = childrenOf(elements);
  const subtree = (t: number): number[] => {
    const out: number[] = [];
    const stack = [t];
    while (stack.length) {
      const i = stack.pop()!;
      out.push(i);
      for (let k = kids[i]!.length - 1; k >= 0; k--) stack.push(kids[i]![k]!);
    }
    return out;
  };
  const copies = new Map<number, string>();
  const copyTexts: string[] = [];
  let fresh = 0;
  const newId = () => {
    let id: string;
    do id = `nuocad-kept-${++fresh}`;
    while (used.has(id));
    used.add(id);
    return id;
  };
  /** The href edit that points use `u` at a copy of its target, when the target is not intact. */
  const hrefEdit = (u: number): Edit | null => {
    const t = useTarget(elements[u]!, ids);
    if (t === null || intact(t)) return null;
    const span = attrValueSpan(text, elements[u]!.start, "href");
    return span ? { from: span[0], to: span[1], with: `#${copyOf(t)}` } : null;
  };
  const copyOf = (t: number): string => {
    const had = copies.get(t);
    if (had !== undefined) return had;
    const id = newId();
    copies.set(t, id);
    const e = elements[t]!;
    const edits: Edit[] = [];
    const idSpan = attrValueSpan(text, e.start, "id");
    if (idSpan) edits.push({ from: idSpan[0], to: idSpan[1], with: id });
    for (const i of subtree(t)) {
      const ed = hrefEdit(i);
      if (ed) edits.push(ed);
    }
    edits.push({ from: e.end, to: e.end, with: "" });
    copyTexts.push(applyEdits(text, edits, e.start));
    return id;
  };
  const edits: Edit[] = [];
  elements.forEach((e, i) => {
    if (gone[i]) {
      if (e.parent < 0 || !gone[e.parent]) edits.push({ from: e.start, to: e.end, with: "" });
      return;
    }
    const ed = hrefEdit(i);
    if (ed) edits.push(ed);
  });
  if (copyTexts.length) {
    const root = rootOf(elements);
    const at = root >= 0 && !gone[root] ? endTagStart(text, elements[root]!) : null;
    if (at !== null) edits.push({ from: at, to: at, with: `<defs>${copyTexts.join("")}</defs>` });
  }
  edits.push({ from: text.length, to: text.length, with: "" });
  return applyEdits(text, edits);
}
