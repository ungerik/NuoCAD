// The picture of a demo's finished part for the gallery (docs/plans/2026-11-18-construction-replay.md, "Feature demos"):
// drawn when the demo is recorded, without a browser, from the meshes the viewport draws (the runtime's display
// tessellation), seen from the app's home view: shaded faces in the theme's body colour with its dark edges, on a
// transparent background. A small software renderer: orthographic, a depth buffer, three samples a pixel each way.

import type { GeometryKernel } from "../kernel/types.js";
import type { DisplayTessellation } from "../kernel/types.js";
import type { SketchSolver } from "../sketch/solver.js";
import tokens from "../ui/generated/theme-tokens.json";
import { encodePng } from "../project/png.js";
import { CadRuntime } from "./runtime.js";
import { cross, dot, normalize as norm } from "../geom/vec3.js";
import { type Vec3 } from "../geom/types.js";
import type { SectionState } from "../ops/section.js";
import { sceneOfSnapshot } from "../view/scene.js";
import { capColour, hatchAcross, HATCH_LINE, HATCH_SHADE, sectionedScene, type CutBody } from "../view/section.js";

/** The gallery picture's size in pixels (16:10; shown at half that, so it stays sharp on a high-density screen). */
export const THUMB_WIDTH = 640;
export const THUMB_HEIGHT = 400;
/** Samples per pixel along each axis. */
const SS = 3;
/** The app's home view (src/ui/viewport/camera.ts HOME): from the front-right-top corner. */
const HOME = { yaw: -Math.PI / 4, pitch: 0.61548 };

type V3 = Vec3;
const rgb = (hex: string): V3 => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** The design `log` builds, drawn as the gallery shows it: PNG bytes. `assets`: the images its canvases name, opened with
 *  the log as the app opens a project; `section`: the Section Analysis on show, which no log holds. Throws when the log
 *  does not open. */
export function demoThumbnail(kernel: GeometryKernel, solver: SketchSolver, log: string, assets?: Readonly<Record<string, Uint8Array>>, section: SectionState | null = null): Uint8Array {
  const rt = new CadRuntime(kernel, solver);
  const r = rt.handle({ kind: "open", log, ...(assets ? { assets } : {}) });
  if (r.kind !== "opened" || !r.ok) throw new Error(`the log does not open: ${r.kind === "opened" && !r.ok ? r.error.what : r.kind}`);
  const scene = sectionedScene(sceneOfSnapshot(r.snapshot), section);
  const meshes = r.snapshot.bodies.map((b) => scene.meshes.get(b.meshId)).filter((m): m is DisplayTessellation => m !== undefined);
  const cuts = [...(scene.section?.bodies ?? [])].map(([b, { caps, lines }]) => ({ caps, lines, hatch: section!.hatch ? (scene.section!.hatches.get(b) ?? 0) : null }));
  return encodePng(renderMeshes(meshes, THUMB_WIDTH, THUMB_HEIGHT, cuts), THUMB_WIDTH, THUMB_HEIGHT);
}

/** The faces that close one body where a section cuts it, and the lines round them. */
type Cut = Pick<CutBody, "caps" | "lines"> & { readonly hatch: number | null };

/** RGBA pixels of `meshes`, and of the cut faces of `cuts`, from the home view, fitted to the picture with a margin. Nothing to draw: all transparent. */
export function renderMeshes(meshes: readonly DisplayTessellation[], width: number, height: number, cuts: readonly Cut[] = []): Uint8Array {
  const t = tokens.dark;
  const body = rgb(t.body), edge = rgb(t.body_edge);
  const cp = Math.cos(HOME.pitch);
  const back: V3 = [-Math.sin(HOME.yaw) * cp, -Math.cos(HOME.yaw) * cp, Math.sin(HOME.pitch)];
  const right: V3 = [Math.cos(HOME.yaw), -Math.sin(HOME.yaw), 0];
  const up = cross(back, right);
  // A key light from above the viewer's left shoulder, and a weaker fill from the right.
  const key = norm([back[0] * 0.75 + up[0] * 0.55 - right[0] * 0.35, back[1] * 0.75 + up[1] * 0.55 - right[1] * 0.35, back[2] * 0.75 + up[2] * 0.55 - right[2] * 0.35]);
  const fill = norm([back[0] * 0.6 + right[0] * 0.8, back[1] * 0.6 + right[1] * 0.8, back[2] * 0.6 + right[2] * 0.8]);

  // Fit: the extent of every vertex across and up the view.
  let minR = Infinity, maxR = -Infinity, minU = Infinity, maxU = -Infinity, minD = Infinity, maxD = -Infinity;
  for (const m of meshes) {
    for (let i = 0; i < m.positions.length; i += 3) {
      const p: V3 = [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!];
      const r = dot(p, right), u = dot(p, up), d = dot(p, back);
      minR = Math.min(minR, r), maxR = Math.max(maxR, r), minU = Math.min(minU, u), maxU = Math.max(maxU, u), minD = Math.min(minD, d), maxD = Math.max(maxD, d);
    }
  }
  const W = width * SS, H = height * SS;
  const color = new Float32Array(W * H * 3);
  const cover = new Uint8Array(W * H);
  const depth = new Float32Array(W * H).fill(-Infinity);
  if (minR <= maxR) {
    const scale = Math.min((W * 0.86) / Math.max(maxR - minR, 1e-9), (H * 0.86) / Math.max(maxU - minU, 1e-9));
    const cr = (minR + maxR) / 2, cu = (minU + maxU) / 2;
    const toScreen = (p: V3): V3 => [W / 2 + (dot(p, right) - cr) * scale, H / 2 - (dot(p, up) - cu) * scale, dot(p, back)];
    for (const m of meshes) drawTriangles(m, toScreen, W, H, depth, color, cover, (n) => {
      const k = 0.45 + 0.55 * Math.max(0, dot(n, key)) + 0.2 * Math.max(0, dot(n, fill));
      return [Math.min(255, body[0] * k), Math.min(255, body[1] * k), Math.min(255, body[2] * k)];
    });
    // Cut faces as the view draws them: unshaded, their hatch as wide apart as in the view at the size the gallery shows.
    for (const { caps, hatch } of cuts)
      for (const cap of caps) {
        const plain = hatch === null ? body : (capColour(body, hatch) as V3), line = plain.map((v) => v * HATCH_SHADE) as unknown as V3;
        const [ax, ay] = hatch === null ? [0, 0] : hatchAcross(cap, hatch, right, up);
        drawTriangles(cap, toScreen, W, H, depth, color, cover, (_, x, y) => {
          const phase = (x * ax + y * ay) / (2 * SS);
          return hatch !== null && phase - Math.floor(phase) < HATCH_LINE ? line : plain;
        });
      }
    // Edges over the faces they bound, hidden ones not: a pixel of an edge draws where it is no deeper than the face
    // there by a little (the faces' own triangles are not exactly on their edges).
    const bias = Math.max(maxD - minD, maxR - minR, maxU - minU) * 0.004;
    for (const m of [...meshes, ...cuts]) drawLines(m, toScreen, W, H, depth, color, cover, edge, bias, 0.62 * SS);
  }
  return downsample(color, cover, W, H, SS);
}

function drawTriangles(m: Pick<DisplayTessellation, "positions" | "normals" | "indices">, toScreen: (p: V3) => V3, W: number, H: number, depth: Float32Array, color: Float32Array, cover: Uint8Array, shade: (n: V3, x: number, y: number) => V3): void {
  const P = m.positions, N = m.normals, I = m.indices;
  const at = (i: number): V3 => [P[3 * i]!, P[3 * i + 1]!, P[3 * i + 2]!];
  const normal = (i: number): V3 => [N[3 * i]!, N[3 * i + 1]!, N[3 * i + 2]!];
  for (let t = 0; t < I.length; t += 3) {
    const ia = I[t]!, ib = I[t + 1]!, ic = I[t + 2]!;
    const a = toScreen(at(ia)), b = toScreen(at(ib)), c = toScreen(at(ic));
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 1e-12) continue;
    const na = normal(ia), nb = normal(ib), nc = normal(ic);
    const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5, py = y + 0.5;
        const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
        const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
        const k = y * W + x;
        if (z <= depth[k]!) continue;
        depth[k] = z;
        const s = shade(norm([w0 * na[0] + w1 * nb[0] + w2 * nc[0], w0 * na[1] + w1 * nb[1] + w2 * nc[1], w0 * na[2] + w1 * nb[2] + w2 * nc[2]]), px, py);
        color.set(s, 3 * k);
        cover[k] = 1;
      }
    }
  }
}

function drawLines(m: { readonly lines: Float32Array }, toScreen: (p: V3) => V3, W: number, H: number, depth: Float32Array, color: Float32Array, cover: Uint8Array, ink: V3, bias: number, radius: number): void {
  const L = m.lines;
  const r = Math.ceil(radius);
  for (let i = 0; i + 5 < L.length; i += 6) {
    const a = toScreen([L[i]!, L[i + 1]!, L[i + 2]!]), b = toScreen([L[i + 3]!, L[i + 4]!, L[i + 5]!]);
    const steps = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2));
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const x = a[0] + (b[0] - a[0]) * f, y = a[1] + (b[1] - a[1]) * f, z = a[2] + (b[2] - a[2]) * f;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const px = Math.floor(x) + dx, py = Math.floor(y) + dy;
          if (px < 0 || py < 0 || px >= W || py >= H) continue;
          if (Math.hypot(px + 0.5 - x, py + 0.5 - y) > radius) continue;
          const k = py * W + px;
          if (cover[k] && z < depth[k]! - bias) continue;
          color.set(ink, 3 * k);
          cover[k] = 1;
        }
      }
    }
  }
}

/** The samples averaged into pixels: colour over the covered samples, alpha the share covered. */
function downsample(color: Float32Array, cover: Uint8Array, W: number, H: number, ss: number): Uint8Array {
  const w = W / ss, h = H / ss;
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const k = (y * ss + sy) * W + x * ss + sx;
          if (!cover[k]) continue;
          r += color[3 * k]!, g += color[3 * k + 1]!, b += color[3 * k + 2]!, n++;
        }
      }
      const o = 4 * (y * w + x);
      if (n) out.set([Math.round(r / n), Math.round(g / n), Math.round(b / n), Math.round((255 * n) / (ss * ss))], o);
    }
  }
  return out;
}
