// A sketch as DXF text (upstream crates/engine/src/cmd/sketch_import.rs export_dxf and crates/io's writers at 578451de).
// By default every drawn (non-construction) curve as an R12 LINE, ARC or CIRCLE on layer 0, in millimetres. `units`
// scales the geometry and names the unit ($INSUNITS); `layer` names the one layer; `layers: "roles"` puts outer
// outlines on OUTLINE and holes on CUT. `join` writes the closed loops of every other nesting level's profiles (upstream
// drawn_profiles, 834ee53b8f), each as one LWPOLYLINE with arc bulges (AutoCAD 2000, as LWPOLYLINE needs), and beside
// them as lines, arcs and circles the curves no profile uses and the ends of the others that run on past an outline
// (pastOutlines.ts).
// NuoCAD's core writes no files: the text is returned and the app saves it.

import type { Profile, ProfileLoop, Vec2 } from "../kernel/types.js";
import { arcAngles, dist, pointById, type SketchModel } from "./model.js";
import { pastOutlines, type PastPiece } from "./pastOutlines.js";
import { findProfiles } from "./profiles.js";
import { freePolyline } from "./profiles-freeform.js";
import { ellipseCurve } from "./ellipse.js";
import { splineCurve } from "./spline.js";

export type DxfUnits = "design" | "in" | "inch" | "mm" | "cm" | "m" | "ft";
export const DXF_UNITS: readonly DxfUnits[] = ["design", "mm", "in", "inch", "cm", "m", "ft"];

export interface DxfOptions {
  /** Default mm. "design": the unit the design is shown in (document.units), which the caller puts in its place. */
  readonly units?: DxfUnits;
  /** The profile layer's name (default "0"). */
  readonly layer?: string;
  readonly layers?: "single" | "roles";
  readonly join?: boolean;
}

/** Layer roles or joined loops asked of a sketch whose profiles cannot be found (findProfiles' error). */
export class DxfProfileError extends Error {}

/** A length a DXF file cannot hold (not finite, or past MAX_LENGTH in the asked units). A RangeError, as the
 *  sketch's other range refusals are. */
export class DxfRangeError extends RangeError {}

export interface DxfExport {
  readonly dxf: string;
  /** How many entities the file holds. */
  readonly entities: number;
}

/** The DXF unit code ($INSUNITS) and the factor from millimetres (upstream export_dxf). */
function unitsOf(u: DxfUnits | undefined): [number, number] {
  switch (u) {
    case "in":
    case "inch": return [1, 1 / 25.4];
    case "ft": return [2, 1 / 304.8];
    case "cm": return [5, 0.1];
    case "m": return [6, 0.001];
    default: return [4, 1];
  }
}

type Shape =
  | { readonly kind: "line"; readonly a: Vec2; readonly b: Vec2 }
  | { readonly kind: "circle"; readonly c: Vec2; readonly r: number }
  /** Counter-clockwise from `a0` to `a1`, degrees. */
  | { readonly kind: "arc"; readonly c: Vec2; readonly r: number; readonly a0: number; readonly a1: number }
  | { readonly kind: "lwpolyline"; readonly verts: readonly (readonly [Vec2, number])[]; readonly closed: boolean }
  /** Counter-clockwise from the parameter `t0` to `t1`, radians from the end of its larger half axis `major`. */
  | { readonly kind: "ellipse"; readonly c: Vec2; readonly major: Vec2; readonly ratio: number; readonly t0: number; readonly t1: number }
  | { readonly kind: "spline"; readonly degree: number; readonly ctrl: readonly Vec2[]; readonly knots: readonly number[]; readonly weights?: readonly number[]; readonly closed: boolean };

/** What drawingDxf draws. */
export type DxfShape = Shape;

interface Entity {
  readonly layer: string;
  readonly shape: Shape;
}

const deg = (rad: number) => (rad * 180) / Math.PI;
const scaled = (p: Vec2, k: number): Vec2 => [p[0] * k, p[1] * k];
const sortedKey = (ids: readonly string[]) => [...ids].sort().join("\u0000");

/** The drawn curves as entities on the layer `layerOf` gives, scaled by `k`: an arc counter-clockwise from its start to
 *  its end (degrees from its start's and end's directions about its centre). */
function curveEntities(m: SketchModel, k: number, layerOf: (id: string) => string | null): Entity[] {
  const out: Entity[] = [];
  for (const c of m.curves) {
    if (c.construction) continue;
    const layer = layerOf(c.id);
    if (layer === null) continue;
    if (c.type === "line") out.push({ layer, shape: { kind: "line", a: scaled(pointById(m, c.start).pos, k), b: scaled(pointById(m, c.end).pos, k) } });
    else if (c.type === "circle") out.push({ layer, shape: { kind: "circle", c: scaled(pointById(m, c.center).pos, k), r: c.r * k } });
    else if (c.type === "spline" || c.type === "ellipse") {
      // NuoCAD's: R12 has no SPLINE or ELLIPSE entity, so a free-form curve is written as LINEs along its polyline.
      const poly = c.type === "spline" ? splineCurve(m, c) : ellipseCurve(m, c);
      for (let i = 1; i < poly.length; i++) out.push({ layer, shape: { kind: "line", a: scaled(poly[i - 1]!, k), b: scaled(poly[i]!, k) } });
    } else {
      const ctr = pointById(m, c.center).pos, [a0, a1] = arcAngles(m, c);
      out.push({ layer, shape: { kind: "arc", c: scaled(ctr, k), r: dist(ctr, pointById(m, c.start).pos) * k, a0: deg(a0), a1: deg(a1) } });
    }
  }
  return out;
}

/** A curve's end that runs on past the outlines (pastOutlines), as LINE and ARC. */
function pieceEntities(p: PastPiece, k: number, layer: string): Entity[] {
  if (p.kind === "line") return [{ layer, shape: { kind: "line", a: scaled(p.a, k), b: scaled(p.b, k) } }];
  if (p.kind === "arc") return [{ layer, shape: { kind: "arc", c: scaled(p.c, k), r: p.r * k, a0: deg(p.a0), a1: deg(p.a1) } }];
  return p.pts.slice(1).map((b, i) => ({ layer, shape: { kind: "line", a: scaled(p.pts[i]!, k), b: scaled(b, k) } }));
}

/** A closed loop as one LWPOLYLINE: each arc as its bulge (the tangent of a quarter of its sweep), an arc past a half
 *  turn in two, a circle as two half turns (upstream loop_lwpolyline_scaled). */
function loopPolyline(loop: ProfileLoop, k: number): Shape {
  const verts: [Vec2, number][] = [];
  for (const s of loop.segments) {
    if (s.kind === "line") verts.push([scaled(s.from, k), 0]);
    else if (s.kind === "bezier") {
      // NuoCAD's: a free-form piece as straight vertices along its polyline (an LWPOLYLINE bulges only into arcs).
      const poly = freePolyline({ pieces: s.pieces, ...(s.weights ? { weights: s.weights } : {}), closed: false }, 0, s.pieces.length);
      poly[0] = s.from;
      for (const q of poly.slice(0, -1)) verts.push([scaled(q, k), 0]);
    } else if (s.kind === "circle") {
      verts.push([scaled([s.center[0] + s.r, s.center[1]], k), 1], [scaled([s.center[0] - s.r, s.center[1]], k), 1]);
    } else {
      const r = dist(s.from, s.center);
      const t0 = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]), t1 = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]);
      let sweep = t1 - t0;
      if (s.ccw) while (sweep <= 0) sweep += 2 * Math.PI;
      else while (sweep >= 0) sweep -= 2 * Math.PI;
      if (Math.abs(sweep) > Math.PI + 1e-9) {
        const half = sweep / 2, b = Math.tan(half / 4);
        verts.push([scaled(s.from, k), b], [scaled([s.center[0] + r * Math.cos(t0 + half), s.center[1] + r * Math.sin(t0 + half)], k), b]);
      } else verts.push([scaled(s.from, k), Math.tan(sweep / 4)]);
    }
  }
  return { kind: "lwpolyline", verts, closed: true };
}

/** A loop's enclosed area, its arcs' and circles' exactly (upstream signed_area().abs()). */
function loopArea(l: ProfileLoop): number {
  let a = 0;
  for (const s of l.segments) {
    if (s.kind === "circle") return Math.PI * s.r * s.r;
    if (s.kind === "bezier") {
      const poly = freePolyline({ pieces: s.pieces, ...(s.weights ? { weights: s.weights } : {}), closed: false }, 0, s.pieces.length);
      poly[0] = s.from;
      poly[poly.length - 1] = s.to;
      for (let i = 1; i < poly.length; i++) a += (poly[i - 1]![0] * poly[i]![1] - poly[i]![0] * poly[i - 1]![1]) / 2;
      continue;
    }
    a += (s.from[0] * s.to[1] - s.to[0] * s.from[1]) / 2;
    if (s.kind === "arc") {
      // The circular segment between the chord and the arc, on the side the arc turns to.
      const r = dist(s.from, s.center);
      let sweep = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]) - Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]);
      if (s.ccw) while (sweep <= 0) sweep += 2 * Math.PI;
      else while (sweep >= 0) sweep -= 2 * Math.PI;
      a += Math.sign(sweep) * ((r * r) / 2) * (Math.abs(sweep) - Math.sin(Math.abs(sweep)));
    }
  }
  return Math.abs(a);
}

/** Which profiles the joined DXF draws, and whether each sits inside a hole (upstream drawn_profiles, 834ee53b8f). A
 *  profile that fills another's hole is that hole's inside, and the hole already draws its edge; one that fills a hole
 *  within that is a part again, with holes of its own. So every other level is drawn, which writes each edge of nested
 *  outlines once and leaves none out. A hole is matched by its curves and its area: the curves alone do not tell, as two
 *  crossing circles in a rectangle name the hole round both, the lens and each crescent alike. */
export function drawnProfiles(profiles: readonly Profile[]): { profile: Profile; inHole: boolean }[] {
  const ids = (l: ProfileLoop) => l.segments.map((s) => s.curveId);
  const holes = new Map<string, [number, number][]>();
  profiles.forEach((p, i) => {
    for (const h of p.holes) {
      const key = sortedKey(ids(h));
      holes.set(key, [...(holes.get(key) ?? []), [loopArea(h), i]]);
    }
  });
  const parents = profiles.map((p) => {
    const area = loopArea(p.outer);
    return holes.get(sortedKey(ids(p.outer)))?.find(([a]) => Math.abs(a - area) <= 1e-6 * Math.max(area, 1))?.[1] ?? null;
  });
  const out: { profile: Profile; inHole: boolean }[] = [];
  profiles.forEach((profile, i) => {
    // Bounded by the number of profiles, so that no parent chain can loop.
    let depth = 0;
    for (let at = parents[i]; at !== null && at !== undefined && depth < profiles.length; at = parents[at]) depth++;
    if (depth % 2 === 0) out.push({ profile, inHole: depth > 0 });
  });
  return out;
}

/** The sketch `m` as DXF text (upstream export_dxf). */
export function sketchDxf(m: SketchModel, opts: DxfOptions = {}): DxfExport {
  const [insunits, k] = unitsOf(opts.units);
  const base = opts.layer?.trim() || "0";
  const roles = opts.layers === "roles";
  const found = roles || opts.join ? findProfiles(m) : { profiles: [] };
  // Roles and joined loops come from the profiles: without them the file would quietly drop what was asked for.
  if (found.error) throw new DxfProfileError(found.error);
  const profiles = found.profiles;
  const ids = (l: ProfileLoop) => l.segments.map((s) => s.curveId);
  // A profile whose outline is another's hole is that hole's fill (a disc inside a ring): not an outline of the part
  // (the curves alone, as upstream's export without `join` still decides).
  const holeKeys = new Set(profiles.flatMap((p) => p.holes.map((h) => sortedKey(ids(h)))));
  if (!opts.join) {
    const cut = new Set<string>(), outline = new Set<string>();
    if (roles) {
      for (const p of profiles) {
        for (const h of p.holes) for (const id of ids(h)) cut.add(id);
        if (!holeKeys.has(sortedKey(ids(p.outer)))) for (const id of ids(p.outer)) outline.add(id);
      }
    }
    const entities = curveEntities(m, k, (id) => (cut.has(id) ? "CUT" : outline.has(id) ? "OUTLINE" : base));
    return { dxf: writeR12(entities, insunits), entities: entities.length };
  }
  const outlineIds = new Set<string>(), cutIds = new Set<string>();
  for (const p of profiles) {
    for (const id of ids(p.outer)) outlineIds.add(id);
    for (const h of p.holes) for (const id of ids(h)) cutIds.add(id);
  }
  const entities: Entity[] = [];
  // Every other nesting level, each drawn profile's outline and its holes (upstream drawn_profiles, 834ee53b8f): a part
  // standing in a hole is cut out, as the same curve is without `join`.
  const drawn = drawnProfiles(profiles);
  for (const { profile: p, inHole } of drawn) {
    entities.push({ layer: roles ? (inHole ? "CUT" : "OUTLINE") : base, shape: loopPolyline(p.outer, k) });
    for (const h of p.holes) entities.push({ layer: roles ? "CUT" : base, shape: loopPolyline(h, k) });
  }
  // A curve some piece of which bounds a profile is in the loops as those pieces only: the rest of it, a line running on
  // past a corner, is written beside them.
  for (const piece of pastOutlines(m, drawn.map((d) => d.profile), new Set([...outlineIds, ...cutIds]))) entities.push(...pieceEntities(piece, k, base));
  // The curves no profile uses at all, as LINE, ARC and CIRCLE.
  entities.push(...curveEntities(m, k, (id) => (outlineIds.has(id) || cutIds.has(id) ? null : base)));
  const names = new Set<string>(roles ? ["OUTLINE", "CUT"] : []);
  for (const e of entities) names.add(e.layer);
  const layers = [...names].sort().map((name) => ({ name, color: name === "CUT" ? 4 : 7 }));
  return { dxf: writeR2000(layers, entities, insunits), entities: entities.length };
}

/** A drawing of `shapes` on layer 0 in millimetres, as an AutoCAD 2000 file, which has ellipses and splines; and the box it
 *  fills. */
export function drawingDxf(shapes: readonly DxfShape[]): DxfExport & { readonly extent: readonly [Vec2, Vec2] } {
  const entities = shapes.map((shape) => ({ layer: "0", shape }));
  return { dxf: writeR2000([{ name: "0", color: 7 }], entities, 4), entities: entities.length, extent: extents(entities) };
}

/** R12 ASCII DXF, every entity on its layer (upstream write_dxf_entities): coordinates to nine decimals. */
function writeR12(entities: readonly Entity[], insunits: number): string {
  const out: string[] = [];
  const w = (c: number, v: string | number) => out.push(`${c}\n${v}\n`);
  const f = (x: number) => x.toFixed(9);
  w(0, "SECTION"), w(2, "HEADER"), w(9, "$INSUNITS"), w(70, insunits), w(0, "ENDSEC");
  w(0, "SECTION"), w(2, "ENTITIES");
  for (const { layer, shape: s } of entities) {
    const lyr = layer.trim() || "0";
    if (s.kind === "line") w(0, "LINE"), w(8, lyr), w(10, f(s.a[0])), w(20, f(s.a[1])), w(11, f(s.b[0])), w(21, f(s.b[1]));
    else if (s.kind === "circle") w(0, "CIRCLE"), w(8, lyr), w(10, f(s.c[0])), w(20, f(s.c[1])), w(40, f(s.r));
    else if (s.kind === "arc") w(0, "ARC"), w(8, lyr), w(10, f(s.c[0])), w(20, f(s.c[1])), w(40, f(s.r)), w(50, f(wrap180(s.a0))), w(51, f(wrap180(s.a1)));
  }
  w(0, "ENDSEC"), w(0, "EOF");
  return out.join("");
}

/** An angle in degrees in (-180, 180], as upstream's R12 writer gives an arc's (from atan2). */
const wrap180 = (a: number) => {
  const r = ((a % 360) + 360) % 360;
  return r > 180 ? r - 360 : r;
};

/** Lengths beyond this (in the file's unit) are refused, as upstream's writer refuses them. */
const MAX_LENGTH = 9_000_000;

/** A length on the 1e-9 grid of the file's unit (upstream length_decimal): at least one decimal, no trailing zeros. */
function len(v: number): string {
  if (!Number.isFinite(v) || Math.abs(v) > MAX_LENGTH) throw new DxfRangeError(`a coordinate of ${v} is beyond what a DXF file holds (±${MAX_LENGTH})`);
  const ticks = Math.round(Math.abs(v) * 1e9);
  if (ticks === 0) return "0.0";
  const whole = Math.floor(ticks / 1e9), frac = String(ticks - whole * 1e9).padStart(9, "0").replace(/0+$/, "");
  return `${v < 0 ? "-" : ""}${whole}.${frac || "0"}`;
}

/** A dimensionless number (an angle, a bulge): up to twelve decimals, at least one. */
function num(v: number): string {
  let t = v.toFixed(12).replace(/0+$/, "");
  if (t.endsWith(".")) t += "0";
  return t === "-0.0" ? "0.0" : t;
}

/** An AutoCAD 2000 drawing (upstream write_drawing_views): the classes, the nine symbol tables, the two blocks, the
 *  entities and the objects a strict reader expects, with handles from 0x20 and the header's seed after the last. */
function writeR2000(layerList: readonly { name: string; color: number }[], entities: readonly Entity[], insunits: number): string {
  let next = 0x20;
  const body: string[] = [];
  const handle = () => (next++).toString(16).toUpperCase();
  const code = (c: number, v: string | number) => body.push(`${String(c).padStart(3)}\n${v}\n`);
  const point = (c: number, p: Vec2) => (code(c, len(p[0])), code(c + 10, len(p[1])), code(c + 20, "0.0"));
  const point2 = (c: number, p: Vec2) => (code(c, len(p[0])), code(c + 10, len(p[1])));
  const table = (name: string, n: number) => {
    const h = handle();
    code(0, "TABLE"), code(2, name), code(5, h), code(330, 0), code(100, "AcDbSymbolTable"), code(70, n);
    return h;
  };
  const record = (kind: string, sub: string, t: string) => (code(0, kind), code(5, handle()), code(330, t), code(100, "AcDbSymbolTableRecord"), code(100, sub));
  const owned = (owner: string) => (code(102, "{ACAD_REACTORS"), code(330, owner), code(102, "}"), code(330, owner));

  const [lo, hi] = extents(entities);
  const model = handle(), paper = handle(), root = handle();
  const layouts = handle(), modelLayout = handle(), paperLayout = handle();
  const plotStyles = handle(), normal = handle();

  code(0, "SECTION"), code(2, "CLASSES");
  for (const [rec, cls] of [["ACDBDICTIONARYWDFLT", "AcDbDictionaryWithDefault"], ["ACDBPLACEHOLDER", "AcDbPlaceHolder"], ["LAYOUT", "AcDbLayout"]]) {
    code(0, "CLASS"), code(1, rec!), code(2, cls!), code(3, "ObjectDBX Classes"), code(90, 0), code(280, 0), code(281, 0);
  }
  code(0, "ENDSEC");

  code(0, "SECTION"), code(2, "TABLES");
  let t = table("VPORT", 1);
  record("VPORT", "AcDbViewportTableRecord", t);
  code(2, "*Active"), code(70, 0), point2(10, [0, 0]), point2(11, [1, 1]), point2(12, [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2]), point2(13, [0, 0]), point2(14, [10, 10]), point2(15, [10, 10]);
  code(16, num(0)), code(26, num(0)), code(36, num(1)), point(17, [0, 0]);
  const aspect = 1.5, height = Math.max(Math.max(hi[1] - lo[1], (hi[0] - lo[0]) / aspect) * 1.1, 1);
  code(40, len(Number.isFinite(height) ? height : 1)), code(41, num(aspect)), code(42, num(50)), code(43, num(0)), code(44, num(0)), code(50, num(0)), code(51, num(0));
  for (const [c, v] of [[71, 0], [72, 1000], [73, 1], [74, 3], [75, 0], [76, 0], [77, 0], [78, 0]]) code(c!, v!);
  code(0, "ENDTAB");
  const linetypes: [string, string, number[]][] = [["ByBlock", "", []], ["ByLayer", "", []], ["Continuous", "Solid line", []], ["DASHED", "Dashed __ __ __ __ __ __ __ __ __ __", [12.7, -6.35]]];
  t = table("LTYPE", linetypes.length);
  for (const [name, description, pattern] of linetypes) {
    record("LTYPE", "AcDbLinetypeTableRecord", t);
    code(2, name), code(70, 0), code(3, description), code(72, 65), code(73, pattern.length), code(40, len(pattern.reduce((s, d) => s + Math.abs(d), 0)));
    for (const d of pattern) code(49, len(d)), code(74, 0);
  }
  code(0, "ENDTAB");
  // Layer 0 is always there.
  const allLayers = [{ name: "0", color: 7 }, ...layerList.filter((l) => l.name !== "0")];
  t = table("LAYER", allLayers.length);
  for (const l of allLayers) {
    record("LAYER", "AcDbLayerTableRecord", t);
    code(2, l.name), code(70, 0), code(62, l.color), code(6, "Continuous"), code(370, -3), code(390, normal);
  }
  code(0, "ENDTAB");
  t = table("STYLE", 1);
  record("STYLE", "AcDbTextStyleTableRecord", t);
  code(2, "Standard"), code(70, 0), code(40, len(0)), code(41, num(1)), code(50, num(0)), code(71, 0), code(42, len(2.5)), code(3, "txt"), code(4, "");
  code(0, "ENDTAB");
  for (const name of ["VIEW", "UCS"]) table(name, 0), code(0, "ENDTAB");
  t = table("APPID", 1);
  record("APPID", "AcDbRegAppTableRecord", t);
  code(2, "ACAD"), code(70, 0), code(0, "ENDTAB");
  t = table("DIMSTYLE", 1);
  code(100, "AcDbDimStyleTable");
  code(0, "DIMSTYLE"), code(105, handle()), code(330, t), code(100, "AcDbSymbolTableRecord"), code(100, "AcDbDimStyleTableRecord"), code(2, "Standard"), code(70, 0);
  code(0, "ENDTAB");
  t = table("BLOCK_RECORD", 2);
  for (const [h, name, layout] of [[model, "*Model_Space", modelLayout], [paper, "*Paper_Space", paperLayout]] as const) {
    code(0, "BLOCK_RECORD"), code(5, h), code(330, t), code(100, "AcDbSymbolTableRecord"), code(100, "AcDbBlockTableRecord"), code(2, name), code(340, layout);
  }
  code(0, "ENDTAB"), code(0, "ENDSEC");

  code(0, "SECTION"), code(2, "BLOCKS");
  for (const [owner, name, onPaper] of [[model, "*Model_Space", false], [paper, "*Paper_Space", true]] as const) {
    for (const [kind, sub] of [["BLOCK", "AcDbBlockBegin"], ["ENDBLK", "AcDbBlockEnd"]] as const) {
      code(0, kind), code(5, handle()), code(330, owner), code(100, "AcDbEntity");
      if (onPaper) code(67, 1);
      code(8, "0"), code(100, sub);
      if (kind === "BLOCK") code(2, name), code(70, 0), point(10, [0, 0]), code(3, name), code(1, "");
    }
  }
  code(0, "ENDSEC");

  code(0, "SECTION"), code(2, "ENTITIES");
  for (const { layer, shape: s } of entities) {
    const kind = s.kind === "lwpolyline" ? "LWPOLYLINE" : s.kind.toUpperCase();
    code(0, kind), code(5, handle()), code(330, model), code(100, "AcDbEntity"), code(8, layer.trim() || "0");
    if (s.kind === "lwpolyline") {
      code(100, "AcDbPolyline"), code(90, s.verts.length), code(70, 128 + (s.closed ? 1 : 0));
      for (const [p, b] of s.verts) {
        point2(10, p);
        if (Math.abs(b) > 1e-12) code(42, num(b));
      }
    } else if (s.kind === "line") code(100, "AcDbLine"), point(10, s.a), point(11, s.b);
    else if (s.kind === "circle") code(100, "AcDbCircle"), point(10, s.c), code(40, len(s.r));
    else if (s.kind === "ellipse") code(100, "AcDbEllipse"), point(10, s.c), point(11, s.major), code(40, num(s.ratio)), code(41, num(s.t0)), code(42, num(s.t1));
    else if (s.kind === "spline") {
      // 1: closed; 4: its poles have weights; 8: flat.
      code(100, "AcDbSpline"), code(70, 8 + (s.weights ? 4 : 0) + (s.closed ? 1 : 0)), code(71, s.degree), code(72, s.knots.length), code(73, s.ctrl.length), code(74, 0), code(42, num(1e-9)), code(43, num(1e-9));
      for (const k of s.knots) code(40, num(k));
      for (const w of s.weights ?? []) code(41, num(w));
      for (const p of s.ctrl) point(10, p);
    } else code(100, "AcDbCircle"), point(10, s.c), code(40, len(s.r)), code(100, "AcDbArc"), code(50, num(((s.a0 % 360) + 360) % 360)), code(51, num(((s.a1 % 360) + 360) % 360));
  }
  code(0, "ENDSEC");

  code(0, "SECTION"), code(2, "OBJECTS");
  const groups = handle();
  code(0, "DICTIONARY"), code(5, root), code(330, 0), code(100, "AcDbDictionary"), code(281, 1);
  for (const [name, h] of [["ACAD_GROUP", groups], ["ACAD_LAYOUT", layouts], ["ACAD_PLOTSTYLENAME", plotStyles]] as const) code(3, name), code(350, h);
  code(0, "DICTIONARY"), code(5, groups), owned(root), code(100, "AcDbDictionary"), code(281, 1);
  code(0, "DICTIONARY"), code(5, layouts), owned(root), code(100, "AcDbDictionary"), code(281, 1);
  for (const [name, h] of [["Layout1", paperLayout], ["Model", modelLayout]] as const) code(3, name), code(350, h);
  code(0, "ACDBDICTIONARYWDFLT"), code(5, plotStyles), owned(root), code(100, "AcDbDictionary"), code(281, 1), code(3, "Normal"), code(350, normal), code(100, "AcDbDictionaryWithDefault"), code(340, normal);
  code(0, "ACDBPLACEHOLDER"), code(5, normal), owned(plotStyles);
  // The two layouts: no plotter, ISO A3 landscape in millimetres at 1:1; the model layout holds the drawing's extents.
  for (const l of [{ h: modelLayout, name: "Model", tab: 0, block: model, onPaper: false }, { h: paperLayout, name: "Layout1", tab: 1, block: paper, onPaper: true }]) {
    const sheet: Vec2 = [420, 297];
    code(0, "LAYOUT"), code(5, l.h), owned(layouts), code(100, "AcDbPlotSettings"), code(1, ""), code(2, "none_device"), code(4, ""), code(6, "");
    for (const c of [40, 41, 42, 43]) code(c, len(0));
    code(44, len(sheet[0])), code(45, len(sheet[1]));
    for (const c of [46, 47, 48, 49, 140, 141]) code(c, len(0));
    code(142, num(1)), code(143, num(1)), code(70, 16 + 32 + 128 + 512 + (l.onPaper ? 0 : 1024)), code(72, 1), code(73, 0), code(74, 5), code(7, ""), code(75, 16);
    code(100, "AcDbLayout"), code(1, l.name), code(70, 1), code(71, l.tab), point2(10, [0, 0]), point2(11, sheet), point(12, [0, 0]);
    const [elo, ehi] = l.onPaper ? [[0, 0] as Vec2, [0, 0] as Vec2] : [lo, hi];
    point(14, elo), point(15, ehi), code(146, len(0)), point(13, [0, 0]), point(16, [1, 0]), point(17, [0, 1]), code(76, 0), code(330, l.block);
  }
  code(0, "ENDSEC"), code(0, "EOF");

  const head: string[] = [];
  const hcode = (c: number, v: string | number) => head.push(`${String(c).padStart(3)}\n${v}\n`);
  hcode(0, "SECTION"), hcode(2, "HEADER");
  hcode(9, "$ACADVER"), hcode(1, "AC1015");
  hcode(9, "$DWGCODEPAGE"), hcode(3, "ANSI_1252");
  hcode(9, "$HANDSEED"), hcode(5, next.toString(16).toUpperCase());
  hcode(9, "$INSUNITS"), hcode(70, insunits);
  hcode(9, "$MEASUREMENT"), hcode(70, insunits === 1 || insunits === 2 ? 0 : 1);
  hcode(9, "$EXTMIN"), hcode(10, len(lo[0])), hcode(20, len(lo[1])), hcode(30, "0.0");
  hcode(9, "$EXTMAX"), hcode(10, len(hi[0])), hcode(20, len(hi[1])), hcode(30, "0.0");
  hcode(0, "ENDSEC");
  return head.join("") + body.join("");
}

/** The drawing's extents: the entities' points, an arc's, circle's or ellipse's box, a spline's poles, a bulged side's
 *  middle. */
function extents(entities: readonly Entity[]): [Vec2, Vec2] {
  const pts: Vec2[] = [];
  for (const { shape: s } of entities) {
    if (s.kind === "line") pts.push(s.a, s.b);
    else if (s.kind === "circle" || s.kind === "arc") pts.push([s.c[0] - s.r, s.c[1] - s.r], [s.c[0] + s.r, s.c[1] + s.r]);
    else if (s.kind === "ellipse") {
      const w = Math.hypot(s.major[0], s.major[1] * s.ratio), h = Math.hypot(s.major[1], s.major[0] * s.ratio);
      pts.push([s.c[0] - w, s.c[1] - h], [s.c[0] + w, s.c[1] + h]);
    } else if (s.kind === "spline") pts.push(...s.ctrl);
    else {
      s.verts.forEach(([p, b], i) => {
        pts.push(p);
        const q = s.verts[(i + 1) % s.verts.length]![0];
        if (b !== 0) {
          // The arc's middle lies off the chord's middle by the sagitta, bulge × half the chord.
          const mid: Vec2 = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], d: Vec2 = [q[0] - p[0], q[1] - p[1]];
          pts.push([mid[0] + (d[1] * b) / 2, mid[1] - (d[0] * b) / 2]);
        }
      });
    }
  }
  if (!pts.length) return [[0, 0], [0, 0]];
  const lo: [number, number] = [Infinity, Infinity], hi: [number, number] = [-Infinity, -Infinity];
  for (const p of pts) (lo[0] = Math.min(lo[0], p[0])), (lo[1] = Math.min(lo[1], p[1])), (hi[0] = Math.max(hi[0], p[0])), (hi[1] = Math.max(hi[1], p[1]));
  return [lo, hi];
}
