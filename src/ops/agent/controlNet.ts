// The spline net of a face from the kernel's exact Bezier patches of it (inspect.control_net): the knots and control points
// of the B-spline surface the patches are pieces of, over the range the face takes up.

import type { FaceNet, Vec3 } from "../../kernel/types.js";

type H = readonly number[];
export interface Net { readonly degree: readonly [number, number]; readonly knots: readonly [readonly number[], readonly number[]]; readonly points: readonly (readonly Vec3[])[]; readonly weights: readonly (readonly number[])[] | null }

const lerp = (a: H, b: H, t: number): H => a.map((x, i) => x + (b[i]! - x) * t);

/** The polar form of a Bezier row at as many places as its degree. */
function polar(row: readonly H[], at: readonly number[]): H {
  let p = row;
  for (const t of at) p = p.slice(1).map((b, i) => lerp(p[i]!, b, t));
  return p[0]!;
}

/** Rows of Bezier pieces that follow each other, all of one degree, as one spline: `cuts` are the parameters between them. */
function joined(pieces: readonly (readonly (readonly H[])[])[], cuts: readonly number[]): { readonly knots: readonly number[]; readonly rows: readonly (readonly H[])[] } {
  const p = pieces[0]![0]!.length - 1, size = Math.max(1e-9, ...pieces.flat(2).flat().map(Math.abs));
  const multiple: number[] = [];
  for (let k = 1; k < pieces.length; k++) {
    // How smoothly the two go on into each other: what the left one's polar form gives beyond its end is the right one's point.
    const a = pieces[k - 1]!, b = pieces[k]!, s = (cuts[k + 1]! - cuts[k]!) / (cuts[k]! - cuts[k - 1]!);
    let smooth = 0;
    while (smooth < p && a.every((row, r) => {
      const at = polar(row, Array.from({ length: p }, (_, i) => (i <= smooth ? 1 + s : 1)));
      return at.every((x, i) => Math.abs(x - b[r]![smooth + 1]![i]!) <= 1e-7 * size * (1 + s) ** (smooth + 1));
    })) smooth++;
    multiple.push(Math.max(0, p - smooth));
  }
  const knots = [...Array(p + 1).fill(cuts[0]!), ...multiple.flatMap((m, k) => Array(m).fill(cuts[k + 1]!)), ...Array(p + 1).fill(cuts.at(-1)!)] as number[];
  const rows = pieces[0]!.map((_, r) => Array.from({ length: knots.length - p - 1 }, (_, i) => {
    // Any piece under the point's span will do: the widest, which extrapolates least.
    let best = 0, wide = -1;
    for (let k = 0; k + 1 < cuts.length; k++) if (cuts[k]! >= knots[i]! && cuts[k + 1]! <= knots[i + p + 1]! && cuts[k + 1]! - cuts[k]! > wide) (best = k), (wide = cuts[k + 1]! - cuts[k]!);
    const lo = cuts[best]!, span = cuts[best + 1]! - lo;
    return polar(pieces[best]![r]!, knots.slice(i + 1, i + p + 1).map((t) => (t - lo) / span));
  }));
  return { knots, rows };
}

/** Null where the face is no spline, or its patches do not fill a whole grid of one degree. */
export function controlNet(net: FaceNet): Net | null {
  const all = net.patches;
  if (!all.length) return null;
  const [du, dv] = all[0]!.degree, sorted = (k: "u" | "v") => [...new Set(all.map((p) => p[k][0]))].sort((a, b) => a - b), us = sorted("u"), vs = sorted("v");
  if (all.length !== us.length * vs.length || all.some((p) => p.degree[0] !== du || p.degree[1] !== dv)) return null;
  const at = new Map(all.map((p) => [`${p.u[0]} ${p.v[0]}`, p])), rational = all.some((p) => p.weights.length > 0);
  const end = (k: "u" | "v") => Math.max(...all.map((p) => p[k][1]));
  // Of each patch the rows along v, its points weighed.
  const weighed = (u: number, v: number, i: number): H[] | null => {
    const p = at.get(`${u} ${v}`);
    return p ? Array.from({ length: dv + 1 }, (_, j) => { const k = i * (dv + 1) + j, w = p.weights[k] ?? 1; return [...p.points[k]!.map((x) => x * w), w]; }) : null;
  };
  // Along v first, a row of each patch's points at a time, then along u.
  const along = us.map((u) => { const strips = vs.map((v) => Array.from({ length: du + 1 }, (_, i) => weighed(u, v, i))); return strips.some((s) => s.includes(null)) ? null : joined(strips as H[][][], [...vs, end("v")]); });
  if (along.includes(null)) return null;
  const lines = along as { knots: readonly number[]; rows: readonly (readonly H[])[] }[];
  // The knots along v must be the same in every strip of u to be one net: where one strip is smoother, its knots are fewer.
  if (lines.some((l) => l.knots.length !== lines[0]!.knots.length)) return null;
  const count = lines[0]!.rows[0]!.length;
  const across = joined(lines.map((l) => Array.from({ length: count }, (_, j) => l.rows.map((row) => row[j]!))), [...us, end("u")]);
  const grid = Array.from({ length: across.rows[0]!.length }, (_, i) => across.rows.map((row) => row[i]!));
  return {
    degree: [du, dv],
    knots: [across.knots, lines[0]!.knots],
    points: grid.map((row) => row.map((h) => h.slice(0, 3).map((x) => x / h[3]!) as unknown as Vec3)),
    weights: rational ? grid.map((row) => row.map((h) => h[3]!)) : null,
  };
}
