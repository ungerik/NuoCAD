// The agent canvas without a browser (docs/plans/2026-12-18-agent-views.md, V4): a software renderer of the display
// meshes from any orbit camera, parallel or in perspective, grown from the demo thumbnails' (src/runtime/thumbnail.ts):
// the viewport's background, shaded faces in the body colour with their dark edges, the sketches the viewport draws as
// lines, and an id pass for the labels, counted as the tab's agent canvas counts them. No grid and no origin axes.
// Projection and depth come from screenFor, so a pixel here is the pixel view.pick picks and the tab draws.

import tokens from "../ui/generated/theme-tokens.json";
import { axes, fovOf, type OrbitCamera } from "../ui/viewport/camera.js";
import { toWorld } from "../geom/frame.js";
import { curvePolyline } from "../ui/sketch/geom.js";
import type { DisplayTessellation, Vec3 } from "../kernel/types.js";
import { entityPixels, labelledSketches, type EntityPixels, type IdKind } from "./labels.js";
import { screenFor, type Screen } from "./project.js";
import type { Rgba } from "./font.js";
import { sceneBounds, type ViewScene } from "./scene.js";

/** Samples per pixel along each axis in the picture (the id pass takes one). */
const SS = 2;

type RGB = readonly [number, number, number];
const rgb = (hex: string): RGB => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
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
 *  a line on a pixel border marks the pixels both sides), with the segment's depth at the nearest point. */
function segment(r: Raster, a: P, b: P, radius: number, f: (k: number, depth: number) => void): void {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - radius)), x1 = Math.min(r.W - 1, Math.ceil(Math.max(a[0], b[0]) + radius));
  const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - radius)), y1 = Math.min(r.H - 1, Math.ceil(Math.max(a[1], b[1]) + radius));
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
      if (Math.hypot(a[0] + dx * t - px, a[1] + dy * t - py) > radius) continue;
      f(y * r.W + x, r.perspective ? 1 / ((1 - t) / a[2] + t / b[2]) : a[2] + (b[2] - a[2]) * t);
    }
}

const vertex = (m: DisplayTessellation, i: number): Vec3 => [m.positions[3 * i]!, m.positions[3 * i + 1]!, m.positions[3 * i + 2]!];
const lineEnd = (m: DisplayTessellation, i: number): Vec3 => [m.lines[3 * i]!, m.lines[3 * i + 1]!, m.lines[3 * i + 2]!];

/** The bodies drawn, with their meshes. */
function shown(s: ViewScene): { name: string; mesh: DisplayTessellation }[] {
  return (s.snapshot?.bodies ?? []).flatMap((b) => {
    const mesh = s.meshes.get(b.meshId);
    return mesh && !s.hiddenBodies.has(b.name) ? [{ name: b.name, mesh }] : [];
  });
}

export interface SoftwarePicture {
  readonly img: Rgba;
  /** Each entity's visible pixels when an id pass was asked for. */
  readonly pixels: EntityPixels[] | null;
}

/** The scene drawn from `c` at `width` × `height`, and, when `ids` asks, each body's, face's or edge's visible pixels. */
export function renderScene(s: ViewScene, c: OrbitCamera, width: number, height: number, ids: IdKind | null = null): SoftwarePicture {
  const t = tokens.dark;
  const screen = screenFor(c, width, height);
  const perspective = fovOf(c) > 0;
  const r = raster(screen, SS, perspective);
  const color = new Float32Array(r.W * r.H * 3);
  const bg = rgb(t.viewport_top);
  for (let k = 0; k < r.W * r.H; k++) color.set(bg, 3 * k);
  const depth = new Float32Array(r.W * r.H).fill(Infinity);
  const body = rgb(t.body), edge = rgb(t.body_edge);
  const { right, up, back } = axes(c);
  // A key light from above the viewer's left shoulder and a weaker fill from the right, as the thumbnails have them.
  const key = norm([back[0] * 0.75 + up[0] * 0.55 - right[0] * 0.35, back[1] * 0.75 + up[1] * 0.55 - right[1] * 0.35, back[2] * 0.75 + up[2] * 0.55 - right[2] * 0.35]);
  const fill = norm([back[0] * 0.6 + right[0] * 0.8, back[1] * 0.6 + right[1] * 0.8, back[2] * 0.6 + right[2] * 0.8]);
  const bodies = shown(s);
  const b = sceneBounds(s);
  // Edges and sketch lines draw where they are no deeper than the face there by a little (the faces' triangles are not
  // exactly on their edges).
  const bias = b ? Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * 0.004 : 0.1;

  for (const { mesh: m } of bodies) {
    const I = m.indices, N = m.normals;
    const normal = (i: number): Vec3 => [N[3 * i]!, N[3 * i + 1]!, N[3 * i + 2]!];
    for (let k = 0; k + 2 < I.length; k += 3) {
      const ia = I[k]!, ib = I[k + 1]!, ic = I[k + 2]!;
      const a = r.at(vertex(m, ia)), bb = r.at(vertex(m, ib)), cc = r.at(vertex(m, ic));
      if (!a || !bb || !cc) continue;
      const na = normal(ia), nb = normal(ib), nc = normal(ic);
      triangle(r, a, bb, cc, (px, d, w0, w1, w2) => {
        if (d >= depth[px]!) return;
        depth[px] = d;
        let n = norm([w0 * na[0] + w1 * nb[0] + w2 * nc[0], w0 * na[1] + w1 * nb[1] + w2 * nc[1], w0 * na[2] + w1 * nb[2] + w2 * nc[2]]);
        // The side facing the eye is the one lit (a face seen from behind, inside a cut).
        if (dot(n, back) < 0 && !perspective) n = [-n[0], -n[1], -n[2]];
        const lk = 0.45 + 0.55 * Math.max(0, dot(n, key)) + 0.2 * Math.max(0, dot(n, fill));
        color.set([Math.min(255, body[0] * lk), Math.min(255, body[1] * lk), Math.min(255, body[2] * lk)], 3 * px);
      });
    }
  }
  const ink = (a: P | null, bb: P | null, colour: RGB, radius: number) => {
    if (!a || !bb) return;
    segment(r, a, bb, radius, (px, d) => {
      if (d > depth[px]! + bias) return;
      color.set(colour, 3 * px);
    });
  };
  for (const { mesh: m } of bodies) for (let i = 0; i + 1 < m.lines.length / 3; i += 2) ink(r.at(lineEnd(m, i)), r.at(lineEnd(m, i + 1)), edge, 0.62 * SS);
  const open = s.snapshot?.state.activeSketch ?? null;
  for (const k of labelledSketches(s)) {
    const colour = rgb(k.stepId === open ? t.sketch : t.sketch_fixed);
    for (const cv of k.curves) {
      const pts = curvePolyline(k, cv).map((p) => r.at(toWorld(k.frame, p)));
      for (let i = 0; i + 1 < pts.length; i++) ink(pts[i]!, pts[i + 1]!, colour, 0.7 * SS);
    }
  }

  const img: Rgba = { data: new Uint8Array(width * height * 4), width, height };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let cr = 0, cg = 0, cb = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const k = (y * SS + sy) * r.W + x * SS + sx;
          (cr += color[3 * k]!), (cg += color[3 * k + 1]!), (cb += color[3 * k + 2]!);
        }
      img.data.set([Math.round(cr / (SS * SS)), Math.round(cg / (SS * SS)), Math.round(cb / (SS * SS)), 255], 4 * (y * width + x));
    }
  return { img, pixels: ids ? idPass(s, screen, perspective, ids, bias) : null };
}

/** Each entity's visible pixels: entity k drawn as id k at one sample a pixel. Faces of the edges' pass only hide: an
 *  edge in front shows, one behind a face does not. */
function idPass(s: ViewScene, screen: Screen, perspective: boolean, kind: IdKind, bias: number): EntityPixels[] {
  const r = raster(screen, 1, perspective);
  const id = new Int32Array(r.W * r.H);
  const depth = new Float32Array(r.W * r.H).fill(Infinity);
  const keys: { body: string; index?: number }[] = [];
  const bodies = shown(s);
  const faces = (m: DisplayTessellation, idOf: (tri: number) => number) => {
    const I = m.indices;
    for (let k = 0; k + 2 < I.length; k += 3) {
      const a = r.at(vertex(m, I[k]!)), b = r.at(vertex(m, I[k + 1]!)), c = r.at(vertex(m, I[k + 2]!));
      if (!a || !b || !c) continue;
      const v = idOf(k);
      triangle(r, a, b, c, (px, d) => {
        if (d >= depth[px]!) return;
        depth[px] = d;
        id[px] = v;
      });
    }
  };
  for (const { name, mesh } of bodies) {
    if (kind === "bodies") {
      keys.push({ body: name });
      const v = keys.length;
      faces(mesh, () => v);
    } else if (kind === "faces") {
      const first = keys.length;
      mesh.faces.forEach((_, index) => keys.push({ body: name, index }));
      // A triangle's face: the face whose index range holds it.
      faces(mesh, (k) => {
        const f = mesh.faces.findIndex((x) => k >= x.start && k < x.start + x.count);
        return f < 0 ? 0 : first + f + 1;
      });
    } else faces(mesh, () => 0);
  }
  if (kind === "edges")
    for (const { name, mesh } of bodies)
      mesh.edges.forEach((e, index) => {
        keys.push({ body: name, index });
        const v = keys.length;
        for (let i = e.start; i + 1 < e.start + e.count; i += 2) {
          const a = r.at(lineEnd(mesh, i)), b = r.at(lineEnd(mesh, i + 1));
          if (!a || !b) continue;
          segment(r, a, b, 0.5, (px, d) => {
            if (d > depth[px]! + bias) return;
            id[px] = v;
          });
        }
      });
  return entityPixels((x, y) => id[y * r.W + x]!, r.W, r.H, keys);
}
