// The agent canvas without a browser (docs/plans/2026-12-18-agent-views.md, V4): a software renderer of the display
// meshes from any orbit camera, parallel or in perspective, grown from the demo thumbnails' (src/runtime/thumbnail.ts):
// the viewport's background and grid, shaded faces in their looks (else the body colour) with their dark edges, the sketches the viewport
// draws as lines, the origin's axes and plane squares, and an id pass for the labels, counted as the tab's agent canvas
// counts them. Projection and depth come from screenFor, so a pixel here is the pixel view.pick picks and the tab draws.
// Unlike the tab's agent canvas, the grid is laid out for this picture's camera, not the user's.

import { planeQuad, planesInScene, shownPlanes, type Quad } from "./planes.js";
import { axisDashes, axisSpan, pointStar, shownDatums } from "./datums.js";
import { PALETTE } from "./palette.js";
import { axes, eye, fovOf, originSize, type OrbitCamera } from "./orbit.js";
import { toWorld } from "../geom/frame.js";
import { curvePolyline } from "../sketch/geom.js";
import type { DisplayTessellation, Vec3 } from "../kernel/types.js";
import type { BodyLookView } from "../ops/cadops.js";
import { linearOf, linearRgb, shownPaint, srgbByte, type MeshMaterial, type MeshTexture, type TessellationPaint } from "../mesh/paint.js";
import { drawnOpacity, seeThrough } from "../ops/appearance.js";
import { shadePaint } from "./paintShade.js";
import { plainPaint, sampled, type PaintImage, type PaintImages } from "./paintTextures.js";
import { entityPixels, labelledSketches, layeredPixels, type EntityPixels, type IdKind } from "./labels.js";
import { screenFor, type Screen } from "./project.js";
import type { Rgba } from "./font.js";
import { sceneBounds, type ViewScene } from "./scene.js";
import { gridLayout, gridSegments } from "./grid.js";
import { candidatesOf, silhouetteSegments } from "./silhouette.js";
import { PICTURE_STYLES, pictureDraws } from "./pictureStyles.js";
import { type VisualStyle } from "./settings.js";
import { tangentEdges } from "./tangentEdges.js";
import { capColour, hatchAcross, HATCH_LINE, HATCH_SHADE, sectionedScene, type CutBody } from "./section.js";

type RGB = readonly [number, number, number];
const rgb = (hex: string): RGB => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
/** A CSS colour, "#rrggbb" or "rgba(r,g,b,a)", and its opacity. */
function rgba(css: string): { rgb: RGB; a: number } {
  if (css.startsWith("#")) return { rgb: rgb(css), a: 1 };
  const [r, g, b, a] = css.slice(css.indexOf("(") + 1, -1).split(",").map(Number);
  return { rgb: [r!, g!, b!], a: a ?? 1 };
}
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (v: Vec3): Vec3 => {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};

/** A point on the raster: pixel coordinates (scaled by the samples) and depth in mm, or null behind a perspective eye. */
type P = readonly [number, number, number];

interface Raster {
  readonly W: number;
  readonly H: number;
  readonly perspective: boolean;
  readonly at: (p: Vec3) => P | null;
}

function raster(screen: Screen, k: number, perspective: boolean): Raster {
  return {
    W: screen.width * k,
    H: screen.height * k,
    perspective,
    at(p) {
      const q = screen.toPixel(p);
      return q ? [q.x * k, q.y * k, screen.depth(p)] : null;
    },
  };
}

/** Calls `f` for each sample inside triangle a, b, c with its depth and barycentric weights; depth in perspective is
 *  interpolated as its inverse, which is linear on the screen. */
function triangle(r: Raster, a: P, b: P, c: P, f: (k: number, depth: number, w0: number, w1: number, w2: number) => void): void {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-12) return;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(r.W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(r.H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
      const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const depth = r.perspective ? 1 / (w0 / a[2] + w1 / b[2] + w2 / c[2]) : w0 * a[2] + w1 * b[2] + w2 * c[2];
      f(y * r.W + x, depth, w0, w1, w2);
    }
}

/** Calls `f` for each sample whose centre is within `radius` of segment a–b (a centre exactly `radius` away counts, so
 *  a line on a pixel border marks the pixels both sides), with the segment's depth at the nearest point. It walks the
 *  segment's longer axis, testing on each step only the samples the line's band can reach, so a line across the whole
 *  picture (the grid's) costs its length, not its bounding box. */
function segment(r: Raster, a: P, b: P, radius: number, f: (k: number, depth: number) => void): void {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const steep = Math.abs(dy) > Math.abs(dx);
  // u: the axis walked, v: the other; in sample coordinates.
  const au = steep ? a[1] : a[0], av = steep ? a[0] : a[1], du = steep ? dy : dx, dv = steep ? dx : dy;
  const U = steep ? r.H : r.W, V = steep ? r.W : r.H;
  // The band's half width across v: a point within radius of the line is at most this far from it along v.
  const half = l2 > 0 ? (radius * Math.sqrt(l2)) / Math.max(Math.abs(du), 1e-12) : radius;
  const slope = du !== 0 ? dv / du : 0;
  const u0 = Math.max(0, Math.floor(Math.min(au, au + du) - radius)), u1 = Math.min(U - 1, Math.ceil(Math.max(au, au + du) + radius));
  for (let u = u0; u <= u1; u++) {
    const c = du !== 0 ? av + (u + 0.5 - au) * slope : av;
    const v0 = Math.max(0, Math.floor(c - half - 1)), v1 = Math.min(V - 1, Math.ceil(c + half + 1));
    for (let v = v0; v <= v1; v++) {
      const x = steep ? v : u, y = steep ? u : v;
      const px = x + 0.5, py = y + 0.5;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
      if (Math.hypot(a[0] + dx * t - px, a[1] + dy * t - py) > radius) continue;
      f(y * r.W + x, r.perspective ? 1 / ((1 - t) / a[2] + t / b[2]) : a[2] + (b[2] - a[2]) * t);
    }
  }
}

/** Segment p–q cut to the part in front of a perspective eye (depth above `near`), or null when none is. */
function inFront(screen: Screen, p: Vec3, q: Vec3, near: number): [Vec3, Vec3] | null {
  const dp = screen.depth(p), dq = screen.depth(q);
  if (dp <= near && dq <= near) return null;
  if (dp > near && dq > near) return [p, q];
  const t = (near - dp) / (dq - dp);
  const m: Vec3 = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
  return dp > near ? [p, m] : [m, q];
}

const vertex = (m: Pick<DisplayTessellation, "positions">, i: number): Vec3 => [m.positions[3 * i]!, m.positions[3 * i + 1]!, m.positions[3 * i + 2]!];
const lineEnd = (m: DisplayTessellation, i: number): Vec3 => [m.lines[3 * i]!, m.lines[3 * i + 1]!, m.lines[3 * i + 2]!];

const WHOLE: readonly [Vec3, Vec3, Vec3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** A triangle crossing the near plane leaves either a triangle or a quad. Cut in world space before
 *  projecting, interpolating the normals at each new corner. The colour and id passes use the same cut. `shares`: how
 *  much of the whole triangle's three corners each corner drawn is. */
function meshTriangle(r: Raster, screen: Screen, near: number, m: Pick<DisplayTessellation, "positions" | "normals" | "indices">, k: number,
  draw: (a: P, b: P, c: P, na: Vec3, nb: Vec3, nc: Vec3, shares: readonly [Vec3, Vec3, Vec3]) => void): void {
  const ia = m.indices[k]!, ib = m.indices[k + 1]!, ic = m.indices[k + 2]!;
  const normal = (i: number): Vec3 => [m.normals[3 * i]!, m.normals[3 * i + 1]!, m.normals[3 * i + 2]!];
  const p = vertex(m, ia), q = vertex(m, ib), t = vertex(m, ic);
  const a = r.at(p), b = r.at(q), c = r.at(t);
  if (a && b && c && (!r.perspective || Math.min(a[2], b[2], c[2]) > near)) {
    draw(a, b, c, normal(ia), normal(ib), normal(ic), WHOLE);
    return;
  }
  if (!a && !b && !c) return;
  const corners = [
    { p, n: normal(ia), s: WHOLE[0], projected: a, depth: screen.depth(p) },
    { p: q, n: normal(ib), s: WHOLE[1], projected: b, depth: screen.depth(q) },
    { p: t, n: normal(ic), s: WHOLE[2], projected: c, depth: screen.depth(t) },
  ];
  const polygon: { p: P; n: Vec3; s: Vec3 }[] = [];
  let prev = corners[2]!;
  for (const cur of corners) {
    if ((prev.depth > near) !== (cur.depth > near)) {
      const u = (near - prev.depth) / (cur.depth - prev.depth);
      const cut = r.at(mix(prev.p, cur.p, u));
      if (cut) polygon.push({ p: cut, n: mix(prev.n, cur.n, u), s: mix(prev.s, cur.s, u) });
    }
    if (cur.depth > near && cur.projected) polygon.push({ p: cur.projected, n: cur.n, s: cur.s });
    prev = cur;
  }
  for (let i = 2; i < polygon.length; i++) {
    const x = polygon[0]!, y = polygon[i - 1]!, z = polygon[i]!;
    draw(x.p, y.p, z.p, x.n, y.n, z.n, [x.s, y.s, z.s]);
  }
}

/** A body drawn: its mesh, its looks and how much of their opacity a picture leaves it (1: all). */
interface Shown {
  readonly name: string;
  readonly mesh: DisplayTessellation;
  readonly looks?: BodyLookView;
  readonly fade: number;
  /** Its edges alone are drawn. */
  readonly wire?: true;
  /** Where a section cuts it, with its hatch. */
  readonly cut?: CutBody & { readonly hatch: number };
}

function shown(s: ViewScene): Shown[] {
  return (s.snapshot?.bodies ?? []).flatMap((b) => {
    const mesh = s.meshes.get(b.meshId);
    const cut = s.section?.bodies.get(b);
    return mesh && !s.hiddenBodies.has(b.name) ? [{ name: b.name, mesh, ...(b.looks ? { looks: b.looks } : {}), fade: s.picture?.faded.get(b) ?? 1, ...(s.picture?.wire?.has(b) ? { wire: true as const } : {}), ...(cut ? { cut: { ...cut, hatch: s.section!.hatches.get(b) ?? 0 } } : {}) }] : [];
  });
}

/** What a triangle is drawn in: a colour and an opacity, or a material of its file whose images may change both. */
interface TriangleLook {
  readonly rgb: RGB;
  readonly a: number;
  readonly material?: MeshMaterial;
  /** See-through somewhere: drawn after the opaque ones. */
  readonly glass: boolean;
}

/** Each triangle's colour and opacity (looks.ts, as the viewport draws them): its face's look, else its body's, else the
 *  material it came with (paint.ts), else the theme's body colour, times what the picture leaves of it (`fade`). Null:
 *  the body colour, solid. */
function triangleLooks(m: DisplayTessellation, looks: BodyLookView | undefined, base: RGB, fade: number): TriangleLook[] | null {
  const paint = shownPaint(m, looks);
  if (paint) {
    const of = paint.materials.map((x): TriangleLook => ({ rgb: rgb(x.color), a: drawnOpacity(x.opacity) * fade, material: x, glass: seeThrough(x, fade) }));
    const out: TriangleLook[] = new Array(m.indices.length / 3);
    m.faces.forEach((f, k) => out.fill(of[paint.faceMaterial[k]!]!, f.start / 3, (f.start + f.count) / 3));
    return out;
  }
  if (fade === 1 && (!looks || (!looks.body && !looks.faces.length))) return null;
  const own = new Map(looks?.faces ?? []);
  const out: TriangleLook[] = new Array(m.indices.length / 3).fill({ rgb: base, a: fade, glass: fade < 1 });
  m.faces.forEach((f, k) => {
    const l = own.get(k) ?? looks?.body;
    if (!l) return;
    const a = drawnOpacity(l.opacity) * fade, look: TriangleLook = { rgb: rgb(l.color), a, glass: a < 1 };
    for (let t = f.start / 3; t < (f.start + f.count) / 3; t++) out[t] = look;
  });
  return out;
}

/** A material its file gave the mesh with its images, to work out the samples of each of its triangles: lit as the
 *  viewport lights it (paintShade.ts). */
function paintedSurface(m: DisplayTessellation, paint: TessellationPaint, x: MeshMaterial, images: PaintImages | undefined) {
  const { uvs } = paint;
  const image = (t: MeshTexture | undefined) => (t && uvs && paint.asset ? (images?.(paint.asset, t.image) ?? null) : null);
  const colorMap = image(x.colorMap), normalMap = image(x.normalMap), surfaceMap = image(x.surfaceMap), emissiveMap = image(x.emissiveMap), occlusionMap = image(x.occlusionMap);
  const base = linearRgb(x.color), glow = x.emissive && (!x.emissiveMap || emissiveMap) ? linearRgb(x.emissive) : null;
  return (k: number) => paintedTriangle(m, k, paint, x, { base, glow, colorMap, normalMap, surfaceMap, emissiveMap, occlusionMap });
}

interface Surface extends Readonly<Record<"colorMap" | "normalMap" | "surfaceMap" | "emissiveMap" | "occlusionMap", PaintImage | null>> {
  /** The material's own colour and what it gives off, linear. */
  readonly base: readonly [number, number, number];
  readonly glow: readonly [number, number, number] | null;
}

function paintedTriangle(m: DisplayTessellation, k: number, { uvs, colors }: TessellationPaint, x: MeshMaterial, { base, glow, colorMap, normalMap, surfaceMap, emissiveMap, occlusionMap }: Surface) {
  const v = [m.indices[k]!, m.indices[k + 1]!, m.indices[k + 2]!] as const;
  const between = (a: ArrayLike<number>, width: number, j: number, s0: number, s1: number, s2: number) => s0 * a[width * v[0] + j]! + s1 * a[width * v[1] + j]! + s2 * a[width * v[2] + j]!;
  // The directions u and v run in over the triangle, for the bumps.
  let tangent: Vec3 | null = null, bitangent: Vec3 | null = null;
  if (normalMap && uvs) {
    const [p, q, t] = v.map((i) => vertex(m, i)) as [Vec3, Vec3, Vec3];
    const du1 = uvs[2 * v[1]]! - uvs[2 * v[0]]!, dv1 = uvs[2 * v[1] + 1]! - uvs[2 * v[0] + 1]!, du2 = uvs[2 * v[2]]! - uvs[2 * v[0]]!, dv2 = uvs[2 * v[2] + 1]! - uvs[2 * v[0] + 1]!;
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) > 1e-14) {
      const e: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], g: Vec3 = [t[0] - p[0], t[1] - p[1], t[2] - p[2]];
      tangent = norm([0, 1, 2].map((j) => (e[j]! * dv2 - g[j]! * dv1) / det) as unknown as Vec3);
      // glTF counts v downwards, and the image's green is up.
      bitangent = norm([0, 1, 2].map((j) => -(g[j]! * du1 - e[j]! * du2) / det) as unknown as Vec3);
    }
  }
  return {
    /** How many times the images are halved for the size the triangle is drawn at. */
    level(a: P, b: P, c: P, shares: readonly [Vec3, Vec3, Vec3]): number {
      const any = colorMap ?? normalMap ?? surfaceMap;
      if (!any || !uvs) return 0;
      const [p, q, t] = shares.map((s) => [between(uvs, 2, 0, ...s), between(uvs, 2, 1, ...s)] as const) as [readonly [number, number], readonly [number, number], readonly [number, number]];
      const texels = Math.abs((q[0] - p[0]) * (t[1] - p[1]) - (q[1] - p[1]) * (t[0] - p[0])) * any.levels[0]!.width * any.levels[0]!.height;
      const samples = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
      return texels > samples && samples > 0 ? 0.5 * Math.log2(texels / samples) : 0;
    },
    /** The colour (0 to 255) and opacity (0 to 1) at a point, or null where the material has a hole. */
    at(s0: number, s1: number, s2: number, level: number, normal: Vec3, eyeAt: Vec3 | null, back: Vec3, key: Vec3): [number, number, number, number] | null {
      const tu = uvs ? between(uvs, 2, 0, s0, s1, s2) : 0, tv = uvs ? between(uvs, 2, 1, s0, s1, s2) : 0;
      const c: [number, number, number] = [...base];
      let alpha = 1;
      if (colorMap) {
        const t = sampled(colorMap, x.colorMap!, tu, tv, level);
        for (let j = 0; j < 3; j++) c[j]! *= linearOf(t[j]!);
        alpha = t[3] / 255;
      }
      if (x.alphaCutoff !== undefined && alpha * x.opacity < x.alphaCutoff) return null;
      if (colors) for (let j = 0; j < 3; j++) c[j]! *= linearOf(between(colors, 3, j, s0, s1, s2));
      const own = c.map((l) => srgbByte(l) / 255) as [number, number, number];
      const through = x.blend ? alpha : 1;
      if (x.unlit) return [own[0] * 255, own[1] * 255, own[2] * 255, through];
      let n = normal, view = back;
      if (eyeAt) {
        const p = [0, 1, 2].map((j) => between(m.positions, 3, j, s0, s1, s2)) as unknown as Vec3;
        view = norm([eyeAt[0] - p[0], eyeAt[1] - p[1], eyeAt[2] - p[2]]);
      }
      if (dot(n, view) < 0) n = [-n[0], -n[1], -n[2]];
      if (normalMap && tangent && bitangent) {
        const t = sampled(normalMap, x.normalMap!, tu, tv, level), by = x.normalMap!.scale;
        const a = (t[0] / 127.5 - 1) * by, b = (t[1] / 127.5 - 1) * by, d = Math.max(0.05, t[2] / 127.5 - 1);
        n = norm([0, 1, 2].map((j) => n[j]! * d + tangent![j]! * a + bitangent![j]! * b) as unknown as Vec3);
      }
      const s = surfaceMap && sampled(surfaceMap, x.surfaceMap!, tu, tv, level);
      const reach = occlusionMap ? 1 + x.occlusionMap!.strength * (sampled(occlusionMap, x.occlusionMap!, tu, tv, level)[0] / 255 - 1) : 1;
      const lit = shadePaint(own, s ? (x.metallic * s[2]) / 255 : x.metallic, s ? (x.roughness * s[1]) / 255 : x.roughness, reach, n, view, 0.45, key);
      if (glow) {
        const t = emissiveMap && sampled(emissiveMap, x.emissiveMap!, tu, tv, level);
        for (let j = 0; j < 3; j++) lit[j]! += srgbByte(glow[j]! * (t ? linearOf(t[j]!) : 1)) / 255;
      }
      return [Math.min(255, lit[0] * 255), Math.min(255, lit[1] * 255), Math.min(255, lit[2] * 255), through];
    },
  };
}

export interface SoftwarePicture {
  readonly img: Rgba;
  /** Each entity's visible pixels when an id pass was asked for. */
  readonly pixels: EntityPixels[] | null;
}

export interface RenderOptions {
  /** The ground grid, on world XY or the open sketch's plane (the viewport's Grid switch). */
  readonly grid?: boolean;
  /** The origin: its axes, plane squares and point. */
  readonly axes?: boolean;
  readonly visualStyle?: VisualStyle;
  /** A single sample per pixel while navigating. Stationary frames and captures use four. */
  readonly interactive?: boolean;
  /** What is behind everything (default: the viewport's background). */
  readonly background?: RGB;
}

/** The scene with no background: clear pixels around what is drawn, see-through ones where it is. Worked out, as
 *  upstream does (crates/engine/src/capture.rs png_transparent), from the picture over black and the one over white:
 *  what the background shows of itself in a pixel is what the pixel lets through. */
export function renderTransparent(s: ViewScene, c: OrbitCamera, width: number, height: number, o: RenderOptions = {}): Rgba {
  const over = (v: number) => renderScene(s, c, width, height, null, { ...o, background: [v, v, v] }).img.data;
  const black = over(0), white = over(255);
  const data = new Uint8Array(black.length);
  for (let k = 0; k < data.length; k += 4) {
    const through = (white[k]! - black[k]! + white[k + 1]! - black[k + 1]! + white[k + 2]! - black[k + 2]!) / 3;
    const alpha = Math.max(0, Math.min(255, Math.round(255 - through)));
    if (alpha) for (let j = 0; j < 3; j++) data[k + j] = Math.min(255, Math.round((black[k + j]! * 255) / alpha));
    data[k + 3] = alpha;
  }
  return { data, width, height };
}

/** The scene drawn from `c` at `width` × `height`, cut by the design's section on show, and, when `ids` asks, each body's,
 *  face's or edge's visible pixels. */
export function renderScene(whole: ViewScene, c: OrbitCamera, width: number, height: number, ids: IdKind | null = null, o: RenderOptions = {}): SoftwarePicture {
  const s = sectionedScene(whole);
  const t = PALETTE;
  const SS = o.interactive ? 1 : 2;
  const draws = pictureDraws(s.picture?.style ?? PICTURE_STYLES[o.visualStyle ?? 0]);
  const screen = screenFor(c, width, height);
  const perspective = fovOf(c) > 0;
  const r = raster(screen, SS, perspective);
  const color = new Float32Array(r.W * r.H * 3);
  const bg = rgb(t.viewport_top);
  for (let k = 0, behind = o.background ?? bg; k < r.W * r.H; k++) color.set(behind, 3 * k);
  const depth = new Float32Array(r.W * r.H).fill(Infinity);
  const body = rgb(t.body), edge = rgb(t.body_edge);
  const { right, up, back } = axes(c);
  // A key light from above the viewer's left shoulder and a weaker fill from the right, as the thumbnails have them.
  const key = norm([back[0] * 0.75 + up[0] * 0.55 - right[0] * 0.35, back[1] * 0.75 + up[1] * 0.55 - right[1] * 0.35, back[2] * 0.75 + up[2] * 0.55 - right[2] * 0.35]);
  const fill = norm([back[0] * 0.6 + right[0] * 0.8, back[1] * 0.6 + right[1] * 0.8, back[2] * 0.6 + right[2] * 0.8]);
  const bodies = shown(s);
  const b = sceneBounds(s);
  // Edges draw where they are no deeper than the face there by a little (the faces' triangles are not
  // exactly on their edges).
  const bias = b ? Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * 0.004 : 0.1;
  const near = c.distance * 1e-3;
  /** World segment p–q as raster points, cut in front of a perspective eye; null when nothing of it is. */
  const ends = (p: Vec3, q: Vec3): [P, P] | null => {
    const cut: [Vec3, Vec3] | null = perspective ? inFront(screen, p, q, near) : [p, q];
    const a = cut && r.at(cut[0]), bb = cut && r.at(cut[1]);
    return a && bb ? [a, bb] : null;
  };

  // The grid first, under everything and hiding nothing (scene.tsx Grid: opaque, the minor colour 70% over the
  // background, minor lines 0.7 px wide and major 1 px).
  if (o.grid) {
    const frame = s.snapshot?.sketches.find((k) => k.stepId === s.snapshot!.state.activeSketch)?.frame ?? null;
    const lines = gridSegments(gridLayout(c, frame));
    const at = (l: number[], i: number): Vec3 => [l[i]!, l[i + 1]!, l[i + 2]!];
    for (const [l, colour, width] of [[lines.minor, mix(bg, rgb(t.grid), 0.7), 0.7], [lines.major, rgb(t.grid_major), 1]] as const)
      for (let i = 0; i + 5 < l.length; i += 6) {
        const e = ends(at(l, i), at(l, i + 3));
        if (e) segment(r, e[0], e[1], (width / 2) * SS, (px) => color.set(colour, 3 * px));
      }
  }

  // Each face in its look (appearance.*): opaque faces first, then the edges, then the see-through faces blended over
  // both without hiding what is behind (upstream's Glass class, without sorting them back to front), as the viewport
  // draws them: an edge behind a see-through face is dimmed by it.
  const lit = (rgbOf: RGB, lk: number): RGB => [Math.min(255, rgbOf[0] * lk), Math.min(255, rgbOf[1] * lk), Math.min(255, rgbOf[2] * lk)];
  const triangles = draws.faces ? bodies.map(({ mesh, looks, fade }) => triangleLooks(mesh, looks, body, fade)) : [];
  // How near the nearest edge drawn at a sample is: a see-through face at that depth or behind it leaves the edge alone.
  const edgeDepth = triangles.some((tris) => tris?.some((x) => x.glass)) ? new Float32Array(r.W * r.H).fill(Infinity) : null;
  const eyeAt = perspective ? eye(c) : null;
  const drawFaces = (glass: boolean) => bodies.forEach(({ mesh: m, looks, wire }, at) => {
    if (wire) return;
    const I = m.indices, paint = shownPaint(m, looks);
    const tris = triangles[at];
    if (glass && !tris) return;
    const surfaces = new Map<MeshMaterial, ReturnType<typeof paintedSurface>>();
    for (let k = 0; k + 2 < I.length; k += 3) {
      const look = tris?.[k / 3] ?? { rgb: body, a: 1, glass: false };
      if (glass !== look.glass) continue;
      if (look.material && paint) {
        let of = surfaces.get(look.material);
        if (!of) surfaces.set(look.material, (of = paintedSurface(m, paint, look.material, s.textures)));
        const surface = of(k);
        meshTriangle(r, screen, near, m, k, (a, bb, cc, na, nb, nc, shares) => {
          const level = surface.level(a, bb, cc, shares);
          triangle(r, a, bb, cc, (px, d, w0, w1, w2) => {
            if (d >= depth[px]! || (glass && d >= edgeDepth![px]! - bias)) return;
            // On a slanting triangle in perspective the nearer corner has more of the sample than the screen says.
            const s0 = perspective ? (w0 * d) / a[2] : w0, s1 = perspective ? (w1 * d) / bb[2] : w1, s2 = 1 - s0 - s1;
            const share = (j: 0 | 1 | 2) => s0 * shares[0][j] + s1 * shares[1][j] + s2 * shares[2][j];
            const n = norm([w0 * na[0] + w1 * nb[0] + w2 * nc[0], w0 * na[1] + w1 * nb[1] + w2 * nc[1], w0 * na[2] + w1 * nb[2] + w2 * nc[2]]);
            const c = surface.at(share(0), share(1), share(2), level, n, eyeAt, back, key);
            if (!c) return;
            const a4 = glass ? c[3] * look.a : 1;
            if (!glass) depth[px] = d;
            for (let j = 0; j < 3; j++) color[3 * px + j] = color[3 * px + j]! * (1 - a4) + c[j]! * a4;
          });
        });
        continue;
      }
      meshTriangle(r, screen, near, m, k, (a, bb, cc, na, nb, nc) => {
        triangle(r, a, bb, cc, (px, d, w0, w1, w2) => {
          if (d >= depth[px]! || (glass && d >= edgeDepth![px]! - bias)) return;
          if (!glass) depth[px] = d;
          let n = norm([w0 * na[0] + w1 * nb[0] + w2 * nc[0], w0 * na[1] + w1 * nb[1] + w2 * nc[1], w0 * na[2] + w1 * nb[2] + w2 * nc[2]]);
          // The side facing the eye is the one lit (a face seen from behind, inside a cut).
          if (dot(n, back) < 0 && !perspective) n = [-n[0], -n[1], -n[2]];
          const lk = 0.45 + 0.55 * Math.max(0, dot(n, key)) + 0.2 * Math.max(0, dot(n, fill));
          const c = lit(look.rgb, lk);
          if (glass) for (let j = 0; j < 3; j++) color[3 * px + j] = color[3 * px + j]! * (1 - look.a) + c[j]! * look.a;
          else color.set(c, 3 * px);
        });
      });
    }
  });
  if (draws.faces) {
    drawFaces(false);
    // The faces that close a section's cuts are material: solid, unshaded and hatched, on a see-through body too.
    for (const { mesh, looks, cut, wire } of bodies)
      if (!wire) for (const cap of cut?.caps ?? []) {
        const paint = shownPaint(mesh, looks), own: RGB = paint ? rgb(plainPaint(mesh, paint, s.textures).color) : looks?.body ? rgb(looks.body.color) : body;
        const plain = !s.section!.state.hatch, colour = plain ? own : capColour(own, cut!.hatch), line = mix([0, 0, 0], colour, HATCH_SHADE);
        const [ax, ay] = hatchAcross(cap, cut!.hatch, right, up);
        for (let k = 0; k + 2 < cap.indices.length; k += 3)
          meshTriangle(r, screen, near, cap, k, (a, bb, cc) =>
            triangle(r, a, bb, cc, (px, d) => {
              if (d >= depth[px]!) return;
              depth[px] = d;
              const phase = (((px % r.W) + 0.5) * ax + (Math.floor(px / r.W) + 0.5) * ay) / SS;
              color.set(!plain && phase - Math.floor(phase) < HATCH_LINE ? line : colour, 3 * px);
            }));
      }
  }
  // A faded body's edges fade with it, each sample blended once however many of its segments cross there.
  const inked = bodies.some((b) => b.fade < 1) ? new Int32Array(r.W * r.H).fill(-1) : null;
  const ink = (p: Vec3, q: Vec3, colour: RGB, radius: number, k: number, fade: number) => {
    const pair = ends(p, q);
    if (!pair) return;
    segment(r, pair[0], pair[1], radius, (px, d) => {
      if (d > depth[px]! + bias) return;
      if (edgeDepth && d < edgeDepth[px]!) edgeDepth[px] = d;
      if (fade === 1) return color.set(colour, 3 * px);
      if (inked![px] === k) return;
      inked![px] = k;
      for (let j = 0; j < 3; j++) color[3 * px + j] = color[3 * px + j]! * (1 - fade) + colour[j]! * fade;
    });
  };
  // A style without edges still draws the bodies that are edges alone.
  if (draws.edges || bodies.some((b) => b.wire)) {
    const wire = rgb(t.text);
    // Round each cut face, and where two of them meet.
    for (const { cut, wire: alone } of bodies)
      for (let i = 0; cut && (draws.edges || alone) && i + 5 < cut.lines.length; i += 6) {
        const at = (k: number): Vec3 => [cut.lines[k]!, cut.lines[k + 1]!, cut.lines[k + 2]!];
        const pair = ends(at(i), at(i + 3));
        if (pair) segment(r, pair[0], pair[1], 0.8 * SS, (px, d) => {
          if (d > depth[px]! + bias) return;
          if (edgeDepth && d < edgeDepth[px]!) edgeDepth[px] = d;
          color.set(draws.faces ? edge : wire, 3 * px);
        });
      }
    const hidden = mix(body, wire, 0.35);
    // Faint occluded edges first so a crossing visible edge always wins.
    if (draws.hiddenEdges) for (const { mesh, fade } of bodies) {
      if (fade < 1) continue; // Its edges behind show through it as they are.
      for (let i = 0; i + 1 < mesh.lines.length / 3; i += 2) {
        const pair = ends(lineEnd(mesh, i), lineEnd(mesh, i + 1));
        if (pair) segment(r, pair[0], pair[1], 0.5 * SS, (px, d) => {
          if (d > depth[px]! + bias) color.set(hidden, 3 * px);
        });
      }
    }
    // Solid bodies' first, so a faded edge in front blends over them.
    for (const [k, { mesh, fade, wire: alone }] of [...bodies.entries()].sort(([, a], [, b]) => Number(a.fade < 1) - Number(b.fade < 1))) {
      if (!draws.edges && !alone) continue;
      const own = draws.faces && !alone ? edge : wire;
      // Faint ones first, so that a sharp edge drawn over one wins.
      const smooth = draws.tangents === "drawn" || alone ? null : tangentEdges(mesh);
      for (const faint of smooth ? [true, false] : [false]) {
        if (faint && draws.tangents === "left out") continue;
        if (!smooth) for (let i = 0; i + 1 < mesh.lines.length / 3; i += 2) ink(lineEnd(mesh, i), lineEnd(mesh, i + 1), own, 0.62 * SS, k, fade);
        else mesh.edges.forEach((e, n) => {
          if (smooth[n] !== faint) return;
          for (let i = e.start; i + 1 < e.start + e.count; i += 2) ink(lineEnd(mesh, i), lineEnd(mesh, i + 1), faint ? mix(body, own, 0.35) : own, (faint ? 0.4 : 0.62) * SS, k, fade);
        });
      }
      if (!draws.faces || alone) {
        const lines = silhouetteSegments(candidatesOf(mesh), perspective ? { eye: eye(c) } : { towardEye: back });
        const at = (i: number): Vec3 => [lines[i]!, lines[i + 1]!, lines[i + 2]!];
        for (let i = 0; i < lines.length; i += 6) ink(at(i), at(i + 3), wire, 0.65 * SS, k, fade);
      }
    }
  }
  if (edgeDepth) drawFaces(true);
  // The sketches shown are drawn through the bodies, as the viewport draws them (scene.tsx sketchMaterials, #34800).
  const through = (p: Vec3, q: Vec3, colour: RGB, radius: number) => {
    const pair = ends(p, q);
    if (pair) segment(r, pair[0], pair[1], radius, (px) => color.set(colour, 3 * px));
  };
  const open = s.snapshot?.state.activeSketch ?? null;
  for (const k of labelledSketches(s)) {
    const colour = rgb(k.stepId === open ? t.sketch : t.sketch_fixed);
    const trace = (pts: readonly Vec3[]) => {
      for (let i = 0; i + 1 < pts.length; i++) through(pts[i]!, pts[i + 1]!, colour, 0.7 * SS);
    };
    for (const cv of k.curves) trace(curvePolyline(k, cv).map((p) => toWorld(k.frame, p)));
    for (const wire of k.wires ?? []) trace(wire.pts);
  }

  // The construction planes the viewport shows (ConstructionPlanes.tsx).
  const { square, line } = overlay(r, color, depth, ends, bias, SS);
  for (const p of planesInScene(shownPlanes(s.snapshot?.planes, s.hiddenPlanes), originSize(c), s)) square(planeQuad(p), t.construction_plane);
  // Its axes, behind the model where it is in front, and its points, through it (ConstructionLines.tsx).
  const size = originSize(c), geom = rgb(t.construction_geom);
  for (const a of shownDatums(s.snapshot?.axes, s.hiddenPlanes)) for (const [p, q] of axisDashes(axisSpan(a, size, b), size)) line(p, q, geom, 1, 1.6);
  for (const p of shownDatums(s.snapshot?.points, s.hiddenPlanes)) for (const [a, q] of pointStar(p.at, size)) through(a, q, geom, SS);

  for (const m of s.picture?.marks ?? []) {
    const colour = rgb(m.color);
    for (const l of m.lines) for (let i = 0; i + 1 < l.length; i++) through(l[i]!, l[i + 1]!, colour, 0.6 * SS);
    for (const p of m.points) through(p, p, colour, 2.2 * SS);
  }

  if (o.axes) origin(r, c, color, depth, ends, bias, SS);

  const img: Rgba = { data: new Uint8Array(width * height * 4), width, height };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let cr = 0, cg = 0, cb = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const k = (y * SS + sy) * r.W + x * SS + sx;
          (cr += color[3 * k]!), (cg += color[3 * k + 1]!), (cb += color[3 * k + 2]!);
        }
      const offset = 4 * (y * width + x);
      img.data[offset] = Math.round(cr / (SS * SS));
      img.data[offset + 1] = Math.round(cg / (SS * SS));
      img.data[offset + 2] = Math.round(cb / (SS * SS));
      img.data[offset + 3] = 255;
    }
  return { img, pixels: ids ? layeredPixels(bodies, (b) => b.fade < 1 || b.wire === true, (counted, covering, capped) => idPass(counted, covering, capped, screen, perspective, ids, bias, near)) : null };
}

/** Draws see-through lines and plane squares over the picture, behind the model where it is in front. */
function overlay(r: Raster, color: Float32Array, depth: Float32Array, ends: (p: Vec3, q: Vec3) => [P, P] | null, bias: number, SS: number) {
  const over = (px: number, d: number, colour: RGB, a: number) => {
    if (d > depth[px]! + bias) return;
    for (let k = 0; k < 3; k++) color[3 * px + k] = color[3 * px + k]! * (1 - a) + colour[k]! * a;
  };
  const line = (p: Vec3, q: Vec3, colour: RGB, a: number, width: number) => {
    const e = ends(p, q);
    if (e) segment(r, e[0], e[1], (width / 2) * SS, (px, d) => over(px, d, colour, a));
  };
  const edge = rgba(PALETTE.origin_plane_edge);
  /** A plane's square: filled, with the edge every plane has. */
  const square = (corners: Quad, css: string) => {
    const fill = rgba(css);
    const at = corners.map((p) => r.at(p));
    if (at.every((p) => p))
      for (const [i, j, k] of [[0, 1, 2], [0, 2, 3]] as const) triangle(r, at[i]!, at[j]!, at[k]!, (px, d) => over(px, d, fill.rgb, fill.a));
    for (let i = 0; i < 4; i++) line(corners[i]!, corners[(i + 1) % 4]!, edge.rgb, edge.a, 1.2);
  };
  return { line, square };
}

/** The origin as the viewport draws it (scene.tsx Origin), at originSize: each positive half-axis solid to the size
 *  and dashed on to 1.8 times it, the three plane squares filled and edged, all behind the model where it is in front,
 *  and the origin's point on top. */
function origin(r: Raster, c: OrbitCamera, color: Float32Array, depth: Float32Array, ends: (p: Vec3, q: Vec3) => [P, P] | null, bias: number, SS: number): void {
  const size = originSize(c);
  const { line, square } = overlay(r, color, depth, ends, bias, SS);
  const planes: [Vec3, Vec3][] = [[[1, 0, 0], [0, 1, 0]], [[1, 0, 0], [0, 0, 1]], [[0, 1, 0], [0, 0, 1]]];
  for (const [u, v] of planes) {
    const q = (a: number, b: number): Vec3 => [(u[0] * a + v[0] * b) * size, (u[1] * a + v[1] * b) * size, (u[2] * a + v[2] * b) * size];
    square([q(0, 0), q(1, 0), q(1, 1), q(0, 1)], PALETTE.origin_plane);
  }
  const axesOf: [string, Vec3][] = [[PALETTE.axis_x, [1, 0, 0]], [PALETTE.axis_y, [0, 1, 0]], [PALETTE.axis_z, [0, 0, 1]]];
  for (const [css, d] of axesOf) {
    const colour = rgb(css), p = (k: number): Vec3 => [d[0] * k * size, d[1] * k * size, d[2] * k * size];
    line(p(0), p(1), colour, 1, 2);
    // Dashes of 0.08 with gaps of 0.08, from 1 to 1.8.
    for (let k = 1; k < 1.8 - 1e-9; k += 0.16) line(p(k), p(Math.min(k + 0.08, 1.8)), colour, 1, 1.5);
  }
  // The point: a 9 px disc, light with a darker rim, over everything.
  const o = r.at([0, 0, 0]);
  if (!o) return;
  const R = 4.5 * SS;
  for (let y = Math.max(0, Math.floor(o[1] - R)); y <= Math.min(r.H - 1, Math.ceil(o[1] + R)); y++)
    for (let x = Math.max(0, Math.floor(o[0] - R)); x <= Math.min(r.W - 1, Math.ceil(o[0] + R)); x++) {
      const dd = Math.hypot(x + 0.5 - o[0], y + 0.5 - o[1]);
      if (dd <= R) color.set(dd > R - 0.85 * SS ? [110, 110, 110] : [214, 215, 218], 3 * (y * r.W + x));
    }
}

/** Each entity's visible pixels: entity k of the `bodies` drawn as id k at one sample a pixel. Faces of the edges' pass
 *  only hide: an edge in front shows, one behind a face does not. The `covering` bodies only hide too. */
function idPass(bodies: readonly Shown[], covering: readonly Shown[], capped: readonly Shown[], screen: Screen, perspective: boolean, kind: IdKind, bias: number, near: number): EntityPixels[] {
  const r = raster(screen, 1, perspective);
  const id = new Int32Array(r.W * r.H);
  const depth = new Float32Array(r.W * r.H).fill(Infinity);
  const keys: { body: string; index?: number }[] = [];
  const faces = (m: Pick<DisplayTessellation, "positions" | "normals" | "indices">, idOf: (tri: number) => number) => {
    const I = m.indices;
    for (let k = 0; k + 2 < I.length; k += 3) {
      meshTriangle(r, screen, near, m, k, (a, b, c) => {
        const v = idOf(k);
        triangle(r, a, b, c, (px, d) => {
          if (d >= depth[px]!) return;
          depth[px] = d;
          id[px] = v;
        });
      });
    }
  };
  // A cut face is of its body, and no face of it.
  const caps = ({ cut }: Shown, v: number) => cut?.caps.forEach((cap) => faces(cap, () => v));
  for (const b of covering) faces(b.mesh, () => 0), caps(b, 0);
  for (const b of capped) caps(b, 0);
  for (const b of bodies) {
    const { name, mesh } = b;
    if (kind === "bodies") {
      keys.push({ body: name });
      const v = keys.length;
      faces(mesh, () => v);
      caps(b, v);
    } else if (kind === "faces") {
      const first = keys.length;
      mesh.faces.forEach((_, index) => keys.push({ body: name, index }));
      // A triangle's face: the face whose index range holds it.
      faces(mesh, (k) => {
        const f = mesh.faces.findIndex((x) => k >= x.start && k < x.start + x.count);
        return f < 0 ? 0 : first + f + 1;
      });
    } else faces(mesh, () => 0);
    if (kind !== "bodies") caps(b, 0);
  }
  if (kind === "edges")
    for (const { name, mesh } of bodies)
      mesh.edges.forEach((e, index) => {
        keys.push({ body: name, index });
        const v = keys.length;
        for (let i = e.start; i + 1 < e.start + e.count; i += 2) {
          const p = lineEnd(mesh, i), q = lineEnd(mesh, i + 1);
          const cut = perspective ? inFront(screen, p, q, near) : [p, q] as const;
          const a = cut && r.at(cut[0]), b = cut && r.at(cut[1]);
          if (!a || !b) continue;
          segment(r, a, b, 0.5, (px, d) => {
            if (d > depth[px]! + bias) return;
            id[px] = v;
          });
        }
      });
  return entityPixels((x, y) => id[y * r.W + x]!, r.W, r.H, keys);
}
