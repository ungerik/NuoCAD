// The Insert DXF dialog's filter set: svgFilter.ts's classes, rows and picks for a DXF. NuoCAD's own: upstream's dialog
// has no filter. Pure: no DOM, no runtime.
//
// classifyDxf reads a file once (dxfRead.ts readDxfDrawing, which names the ENTITIES record behind every piece of
// geometry) and sorts its entities ("units") into the classes the SVG filter has, where they apply:
//   Text        TEXT, MTEXT, ATTRIB and ATTDEF (the insert leaves text out with a warning)
//   Images      IMAGE and WIPEOUT (never geometry, always left out)
//   Hidden      on a layer that is off (a negative colour in the LAYER table) or frozen (flag 1), invisible (60 = 1), or
//               in paper space (67 = 1: the insert never reads it)
//   Fill only   SOLID, TRACE, and a HATCH with a solid fill
//   Hatching    a patterned HATCH, and the SVG filter's hatch runs of lines
//   Arrowheads  DIMENSION, LEADER, MULTILEADER, MLEADER, TOLERANCE and ARC_DIMENSION, and the SVG filter's arrowheads
//               and ticks
//   Tiny        as the SVG filter
// one row per colour (a true colour, 420, as `#rrggbb`; else the ACI number, 62, a BYLAYER one taken from its layer)
// and one per layer the entities use, in the order they first use them. A unit is one ENTITIES record with the records
// that belong to it: a POLYLINE's VERTEX and SEQEND records, an INSERT's ATTRIB and SEQEND records. filteredDxf cuts
// the units left out of the text by their records' spans, so the text sent to sketch.insert_dxf is the file minus
// those entities, and the log records exactly what was inserted.

import { boundsOf } from "./drawing.js";
import { dxfPairs, dxfSection, dxfSectionStart, readDxfDrawing, recordNumber, recordText, type DxfRecord } from "./dxfRead.js";
import { DrawingError, MAX_DRAWING_CHARS, type DrawingGeom } from "./svg.js";
import { geometricClasses, removedElements, type DrawingClassified, type FilterClass, type FilterSettings, type SvgLayer, type SvgUnit, type UnitKind } from "./svgFilter.js";

/** A DXF read and sorted for the filter; `spans[u]` is where unit `u`'s records are in the text. */
export interface DxfClassified extends DrawingClassified {
  readonly format: "dxf";
  readonly spans: readonly (readonly [number, number])[];
}

const TEXTS: ReadonlySet<string> = new Set(["TEXT", "MTEXT", "ATTRIB", "ATTDEF"]);
const IMAGES: ReadonlySet<string> = new Set(["IMAGE", "WIPEOUT"]);
const FILLS: ReadonlySet<string> = new Set(["SOLID", "TRACE"]);
const DIMENSIONS: ReadonlySet<string> = new Set(["DIMENSION", "ARC_DIMENSION", "LEADER", "MULTILEADER", "MLEADER", "TOLERANCE"]);
/** Records that belong to the unit before them. */
const OWNED: ReadonlySet<string> = new Set(["VERTEX", "SEQEND", "ATTRIB"]);

const ACI_NAMES: Readonly<Record<number, string>> = { 1: "red", 2: "yellow", 3: "green", 4: "cyan", 5: "blue", 6: "magenta", 7: "white/black" };
const ACI_FIXED: Readonly<Record<number, string>> = { 1: "#ff0000", 2: "#ffff00", 3: "#00ff00", 4: "#00ffff", 5: "#0000ff", 6: "#ff00ff", 8: "#808080", 9: "#c0c0c0" };
const ACI_GREYS = ["#333333", "#505050", "#696969", "#828282", "#bebebe", "#ffffff"];

/** A swatch for ACI colour `n` (1 to 255): the nine fixed colours and the six greys as AutoCAD has them, the 240 hues
 *  in between from their pattern (24 hues 15° apart, each in five shades, full and half saturation), close to AutoCAD's
 *  but not its exact table. 7, white on a dark sheet and black on a light one, follows the text colour. */
export function aciSwatch(n: number): string | null {
  if (n === 7) return "currentColor";
  if (ACI_FIXED[n]) return ACI_FIXED[n]!;
  if (n >= 250 && n <= 255) return ACI_GREYS[n - 250]!;
  if (!(Number.isInteger(n) && n >= 10 && n <= 249)) return null;
  const h = Math.floor((n - 10) / 10) * 15, d = n % 10;
  const v = [1, 0.65, 0.5, 0.3, 0.15][d >> 1]!, s = d % 2 ? 0.5 : 1;
  const f = (k: number) => {
    const x = (k + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(x, 4 - x, 1));
  };
  return `#${[f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** A record's true colour (code 420, 0x00RRGGBB, kept as text by dxfSection) as `#rrggbb`, or undefined. */
function trueColour(r: DxfRecord): string | undefined {
  const v = recordText(r, 420);
  return v !== undefined && /^[+-]?\d+$/.test(v) ? `#${(Number(v) & 0xffffff).toString(16).padStart(6, "0")}` : undefined;
}

interface LayerInfo {
  readonly colour: string | null;
  readonly hidden: boolean;
}

/** The LAYER table: each layer's colour key (its true colour, else its ACI number) and whether it is off or frozen. */
function layerTable(records: readonly DxfRecord[]): Map<string, LayerInfo> {
  const out = new Map<string, LayerInfo>();
  for (const r of records) {
    if (r.kind !== "LAYER") continue;
    const name = recordText(r, 2);
    if (name === undefined || out.has(name)) continue;
    const aci = recordNumber(r, 62), rgb = trueColour(r), flags = recordNumber(r, 70) ?? 0;
    const colour = rgb ?? (aci !== undefined && aci !== 0 ? `aci:${Math.abs(aci)}` : null);
    out.set(name, { colour, hidden: (aci !== undefined && aci < 0) || (flags & 1) !== 0 });
  }
  return out;
}

/** Reads and sorts a DXF's entities (see the module's head). The text is an ASCII DXF (the dialog turns a binary one's
 *  bytes into it first, dxfTextFromBytes). A file that cannot be read has no geometry and `error` says why; the entities
 *  it could list are still listed. */
export function classifyDxf(text: string): DxfClassified {
  let geometry: readonly DrawingGeom[] = [];
  let error: string | null = null;
  try {
    geometry = readDxfDrawing(text).geometry;
  } catch (e) {
    if (!(e instanceof DrawingError)) throw e;
    // One that passes the reader's work limit only for its long SPLINEs kept whole is read with them thinned, as the
    // insert reads it (drawing.ts readDxfForInsert).
    try {
      geometry = readDxfDrawing(text, true).geometry;
    } catch {
      error = e.message;
    }
  }
  const pairs = text.length <= MAX_DRAWING_CHARS ? dxfPairs(text) : [];
  const section = (name: string): DxfRecord[] => {
    const at = dxfSectionStart(pairs, name);
    if (at < 0) return [];
    try {
      return dxfSection(pairs, at);
    } catch (e) {
      if (!(e instanceof DrawingError)) throw e;
      error ??= e.message;
      return [];
    }
  };
  const records = section("ENTITIES");
  const layerInfo = layerTable(section("TABLES"));

  // The units: each record not owned by the one before it, with the records it owns.
  const unitOf = new Int32Array(records.length).fill(-1);
  const firsts: number[] = [], lasts: number[] = [];
  records.forEach((r, i) => {
    if (OWNED.has(r.kind) && firsts.length) {
      unitOf[i] = firsts.length - 1;
      lasts[lasts.length - 1] = i;
      return;
    }
    unitOf[i] = firsts.length;
    firsts.push(i);
    lasts.push(i);
  });
  const spans = firsts.map((f, u): readonly [number, number] => {
    const next = records[lasts[u]!]!.next;
    return [pairs[records[f]!.first]!.at, next < pairs.length ? pairs[next]!.at : text.length];
  });

  // Each piece to the unit of the record it came from.
  const pieces: number[][] = firsts.map(() => []);
  geometry.forEach((g, k) => {
    const u = unitOf[g.source] ?? -1;
    if (u >= 0) pieces[u]!.push(k);
  });
  const bounds = boundsOf(geometry);
  const diagonal = bounds ? Math.hypot(bounds[1][0] - bounds[0][0], bounds[1][1] - bounds[0][1]) : 0;
  const kinds = firsts.map((f): UnitKind => {
    const k = records[f]!.kind;
    return TEXTS.has(k) ? "text" : IMAGES.has(k) ? "image" : k === "INSERT" ? "use" : "shape";
  });
  const shapes = geometricClasses(geometry, pieces, diagonal, kinds.map((k) => k !== "text" && k !== "image"));

  const layerIndex = new Map<string, number>();
  const layers: SvgLayer[] = [];
  const colourLabels: Record<string, string> = {};
  const swatches: Record<string, string> = {};
  const units: SvgUnit[] = firsts.map((f, u) => {
    const r = records[f]!;
    const kind = kinds[u]!;
    const layerName = recordText(r, 8) || "0";
    let layer = layerIndex.get(layerName);
    if (layer === undefined) {
      layer = layers.length;
      layerIndex.set(layerName, layer);
      layers.push({ el: layer, name: layerName });
    }
    const onLayer = layerInfo.get(layerName);
    const aci = recordNumber(r, 62), rgb = trueColour(r);
    let colour: string | null = null;
    if (kind !== "image") {
      colour = rgb ?? (aci !== undefined && aci >= 1 && aci <= 255 ? `aci:${aci}` : aci === 0 ? "aci:7" : (onLayer?.colour ?? "aci:7"));
      if (colour.startsWith("aci:") && colourLabels[colour] === undefined) {
        const n = Number(colour.slice(4));
        colourLabels[colour] = ACI_NAMES[n] ? `ACI ${n} ${ACI_NAMES[n]}` : `ACI ${n}`;
        const sw = aciSwatch(n);
        if (sw) swatches[colour] = sw;
      }
    }
    const classes: Exclude<FilterClass, "tiny">[] = [];
    if (kind === "text") classes.push("text");
    if (kind === "image") classes.push("images");
    if ((recordNumber(r, 67) ?? 0) !== 0 || recordNumber(r, 60) === 1 || onLayer?.hidden) classes.push("hidden");
    const solidHatch = r.kind === "HATCH" && recordNumber(r, 70) === 1;
    if (FILLS.has(r.kind) || solidHatch) classes.push("fill");
    if ((r.kind === "HATCH" && !solidHatch) || shapes[u]!.hatching) classes.push("hatching");
    if (DIMENSIONS.has(r.kind) || shapes[u]!.arrows) classes.push("arrows");
    return { el: f, kind, classes, colour, layer, size: shapes[u]!.size, pieces: pieces[u]! };
  });
  const elements = records.map((r) => ({ name: r.kind }));
  return { format: "dxf", text, elements, geometry, units, bounds, diagonal, layers, error, colourLabels, swatches, spans };
}

/** The text sent to sketch.insert_dxf: the file without the entities left out, each cut with the records it owns. */
export function filteredDxf(c: DxfClassified, f: FilterSettings): string {
  const removed = new Set(removedElements(c, f));
  if (!removed.size) return c.text;
  let out = "", at = 0;
  c.units.forEach((u, i) => {
    if (!removed.has(u.el)) return;
    const [from, to] = c.spans[i]!;
    out += c.text.slice(at, from);
    at = to;
  });
  return out + c.text.slice(at);
}

