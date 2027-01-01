// How a loft runs from section to section, read off its walls: every wall is a surface with one parameter along the sections
// and one across them, so a line of the second is what the loft makes of one place of the outline (solid.loft.handles).

import type { Frame } from "../../geom/types.js";
import { add, cross, dist3, dot, len3, scale, sub, unit } from "../../geom/vec3.js";
import type { FaceNet, ProfileSegment, Vec3 } from "../../kernel/types.js";
import { exactly, middle } from "../bounds/interval.js";
import { surfaceOver, type SurfaceOver } from "../bounds/surface.js";
import type { LoftOutline } from "../replay.js";

type P2 = readonly [number, number];
const TAU = 2 * Math.PI, SAME = 1e-6;
const off = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const flat = (f: Frame, p: Vec3): P2 => { const d = sub(p, f.origin); return [dot(d, f.xDir), dot(d, f.yDir)]; };
const lifted = (f: Frame, [x, y]: P2): Vec3 => add(add(f.origin, f.xDir, x), f.yDir, y);
const wrapped = (a: number) => ((a % TAU) + TAU) % TAU;

/** A place of a piece of an outline by its share of it, 0 where it starts and 1 where it ends. */
export function placeOn(s: ProfileSegment, t: number): P2 {
  if (s.kind === "line") return [s.from[0] + (s.to[0] - s.from[0]) * t, s.from[1] + (s.to[1] - s.from[1]) * t];
  if (s.kind === "circle") { const a = TAU * t * (s.cw ? -1 : 1); return [s.center[0] + s.r * Math.cos(a), s.center[1] + s.r * Math.sin(a)]; }
  if (s.kind === "arc") {
    const r = off(s.from, s.center), from = Math.atan2(s.from[1] - s.center[1], s.from[0] - s.center[0]), to = Math.atan2(s.to[1] - s.center[1], s.to[0] - s.center[0]), turn = s.ccw ? wrapped(to - from) : -wrapped(from - to), a = from + turn * t;
    return [s.center[0] + r * Math.cos(a), s.center[1] + r * Math.sin(a)];
  }
  const n = s.pieces.length, k = Math.min(n - 1, Math.floor(t * n)), x = t * n - k;
  let row = s.pieces[k]!.map((p, i) => { const w = s.weights?.[k]?.[i] ?? 1; return [p[0] * w, p[1] * w, w] as const; });
  while (row.length > 1) row = row.slice(1).map((b, i) => { const a = row[i]!; return [a[0] + (b[0] - a[0]) * x, a[1] + (b[1] - a[1]) * x, a[2] + (b[2] - a[2]) * x] as const; });
  return [row[0]![0] / row[0]![2], row[0]![1] / row[0]![2]];
}

/** The share of a piece nearest to `q`, and how far off it is. */
function nearestOn(s: ProfileSegment, q: P2): { readonly t: number; readonly off: number } {
  const at = (t: number) => off(placeOn(s, t), q);
  let t = 0;
  for (let k = 1; k <= 64; k++) if (at(k / 64) < at(t)) t = k / 64;
  // Golden section between its neighbours.
  let a = Math.max(0, t - 1 / 64), b = Math.min(1, t + 1 / 64);
  const g = (Math.sqrt(5) - 1) / 2;
  for (let k = 0; k < 60; k++) { const c = b - g * (b - a), d = a + g * (b - a); if (at(c) <= at(d)) b = d; else a = c; }
  const best = [a, (a + b) / 2, b, 0, 1].reduce((x, y) => (at(y) < at(x) ? y : x));
  return { t: best, off: at(best) };
}

/** A place of a section's outline: on which curve, and how far along it. */
export interface OnOutline { readonly curve: string; readonly fraction: number; readonly corner: boolean; readonly loop: number; readonly off: number }

export function onOutline(s: LoftOutline, p: Vec3): OnOutline | null {
  if (!("frame" in s)) return null;
  const q = flat(s.frame, p), rows = s.loops.flatMap((l, loop) => l.map((x) => ({ x, loop, ...nearestOn(x, q) })));
  // At a joint the piece that starts there is named, as the kernel's outline goes round.
  const near = Math.min(...rows.map((r) => r.off)), here = rows.filter((r) => r.off <= near + SAME), { x, t, loop } = here.find((r) => r.t < 0.5) ?? here[0]!;
  const whole = s.loops[loop]!.length === 1 && x.kind === "circle", edge = off(placeOn(x, t), placeOn(x, 0)) <= SAME || off(placeOn(x, t), placeOn(x, 1)) <= SAME;
  return { curve: x.curveId, fraction: whole && 1 - t < 1e-9 ? 0 : t, corner: !whole && edge, loop, off: near };
}

/** Places spread evenly over an outline's pieces. */
const spread = (s: LoftOutline, loop: number): Vec3[] => ("frame" in s ? s.loops[loop]!.flatMap((x) => Array.from({ length: 32 }, (_, k) => lifted(s.frame, placeOn(x, (k + 0.5) / 32))).map((at) => ({ at, w: lengthOf(x) }))).map((x) => x.at) : [s.point]);
const lengthOf = (s: ProfileSegment): number => { let n = 0; for (let k = 0; k < 64; k++) n += off(placeOn(s, k / 64), placeOn(s, (k + 1) / 64)); return n; };

/** The middle of a section's outer outline: of its line, not of its area. */
export function centreOf(s: LoftOutline): Vec3 {
  if (!("frame" in s)) return s.point;
  const n = spread(s, 0), w = s.loops[0]!.flatMap((x) => Array<number>(32).fill(lengthOf(x))), all = w.reduce((a, b) => a + b, 0);
  return n.reduce<Vec3>((c, p, k) => add(c, p, w[k]! / all), [0, 0, 0]);
}

/** One wall of a loft: where it is by the share along the sections and across them, from the first to the last. */
export class Wall {
  private readonly surface: SurfaceOver;
  private readonly back: boolean;
  constructor(readonly net: FaceNet, surface: SurfaceOver, first: Vec3, last: Vec3) {
    this.surface = surface;
    this.back = false;
    const a = this.at(0.5, 0).s, b = this.at(0.5, 1).s;
    this.back = dist3(a, first) + dist3(b, last) > dist3(a, last) + dist3(b, first);
  }
  static of(net: FaceNet, sections: readonly LoftOutline[]): Wall | null {
    const s = surfaceOver(net);
    return s && new Wall(net, s, centreOf(sections[0]!), centreOf(sections.at(-1)!));
  }
  /** The place, the way the line across goes on from there, and the wall's outward normal; `u` and `v` are shares. */
  at(u: number, v: number): { readonly s: Vec3; readonly along: Vec3; readonly normal: Vec3 } {
    const [du, dv] = this.net.domain, k = this.back ? 1 - v : v, x = du[0] + (du[1] - du[0]) * u, y = dv[0] + (dv[1] - dv[0]) * k, p = this.surface.at({ v: exactly(x), d: [exactly(0)] }, { v: exactly(y), d: [exactly(this.back ? -1 : 1)] });
    const of = (pick: (c: 0 | 1 | 2) => number): Vec3 => [pick(0), pick(1), pick(2)];
    return { s: of((c) => middle(p.s[c].v)), along: of((c) => middle(p.s[c].d[0]!)), normal: of((c) => middle(p.n[c].v)) };
  }
  /** Where the line at share `u` passes a section: the crossing of its plane nearest to its outline. */
  passes(u: number, section: LoftOutline, which: number, count: number): { readonly s: Vec3; readonly v: number } | null {
    if (which === 0 || which === count - 1) { const v = which === 0 ? 0 : 1; return { s: this.at(u, v).s, v }; }
    if (!("frame" in section)) return null;
    const f = section.frame, high = (v: number) => dot(sub(this.at(u, v).s, f.origin), f.normal), N = 64 * count, out: { s: Vec3; v: number; off: number }[] = [];
    for (let k = 0, a = high(0); k < N; k++) {
      const b = high((k + 1) / N);
      if ((a <= 0 && b >= 0) || (a >= 0 && b <= 0)) {
        let lo = k / N, hi = (k + 1) / N;
        for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (high(m) * a > 0) lo = m; else hi = m; }
        const v = (lo + hi) / 2, s = this.at(u, v).s;
        out.push({ s, v, off: onOutline(section, s)!.off });
      }
      a = b;
    }
    return out.reduce<(typeof out)[number] | null>((m, x) => (!m || x.off < m.off ? x : m), null);
  }
  /** The share along the sections of the line that comes nearest to a place of a section, and how near. */
  through(at: Vec3, section: LoftOutline, which: number, count: number): { readonly u: number; readonly off: number } {
    const far = (u: number) => { const p = this.passes(u, section, which, count); return p ? dist3(p.s, at) : Infinity; };
    let u = 0;
    const N = which === 0 || which === count - 1 ? 128 : 32;
    for (let k = 1; k <= N; k++) if (far(k / N) < far(u)) u = k / N;
    let a = Math.max(0, u - 1 / N), b = Math.min(1, u + 1 / N);
    const g = (Math.sqrt(5) - 1) / 2;
    for (let k = 0; k < 40; k++) { const c = b - g * (b - a), d = a + g * (b - a); if (far(c) <= far(d)) b = d; else a = c; }
    const best = [(a + b) / 2, 0, 1, u].reduce((x, y) => (far(y) < far(x) ? y : x));
    return { u: best, off: far(best) };
  }
}

/** The sections' normals, each turned the way the loft goes on. */
export function waysOf(sections: readonly LoftOutline[], centres: readonly Vec3[]): (Vec3 | null)[] {
  return sections.map((s, k) => {
    if (!("frame" in s)) return null;
    const on = sub(centres[Math.min(k + 1, centres.length - 1)]!, centres[Math.max(0, k - 1)]!);
    return dot(s.frame.normal, on) < 0 ? scale(s.frame.normal, -1) : s.frame.normal;
  });
}

/** How far a place turns about the loft's way from one section to the next, in degrees, counter-clockwise looking back from
 *  where it goes: by the directions from the sections' middles, the first plane tipped into the second by the shortest way. */
export function turnBetween(p: Vec3, c: Vec3, n: Vec3 | null, q: Vec3, d: Vec3, m: Vec3 | null): number | null {
  if (!n || !m) return null;
  const axis = cross(n, m), sin = len3(axis), cos = dot(n, m), tip = (v: Vec3): Vec3 => {
    if (sin < 1e-12) return v;
    const k = scale(axis, 1 / sin);
    return add(add(scale(v, cos), cross(k, v), sin), k, dot(k, v) * (1 - cos));
  };
  const a = tip(sub(p, c)), b = sub(q, d), x = add(a, m, -dot(a, m)), y = add(b, m, -dot(b, m));
  return len3(x) < SAME || len3(y) < SAME ? null : (Math.atan2(dot(cross(x, y), m), dot(x, y)) * 180) / Math.PI;
}

/** How a line leaves a section: its direction, how far it leans from the section's normal, and that lean outward (+) or in. */
export function leaning(along: Vec3, normal: Vec3, way: Vec3 | null): { readonly direction: Vec3; readonly off_normal_deg: number | null; readonly outward_deg: number | null } | null {
  if (!(len3(along) > 1e-9)) return null;
  const direction = unit(along);
  if (!way) return { direction, off_normal_deg: null, outward_deg: null };
  const out = add(normal, way, -dot(normal, way)), up = dot(direction, way);
  return { direction, off_normal_deg: (Math.atan2(len3(cross(direction, way)), up) * 180) / Math.PI, outward_deg: len3(out) < 1e-9 ? null : (Math.atan2(dot(direction, unit(out)), up) * 180) / Math.PI };
}
