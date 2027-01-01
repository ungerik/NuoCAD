// The little linear algebra that the joint solver needs: rows of a system made square to each other one by one, the one that
// says most first. That gives the rank, the least solution and what the rows leave free, also where some of them repeat
// others, as the joints of every flat linkage do.

export type Row = Float64Array;

export const dotRow = (a: Row, b: Row): number => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!; return s; };
const addRow = (a: Row, b: Row, by: number): void => { for (let i = 0; i < a.length; i++) a[i]! += b[i]! * by; };

/** Rows as far as they say something new. */
export interface Basis {
  /** Of length 1 and square to each other: what the rows hold. */
  readonly q: readonly Row[];
  /** The rows taken, by their place among those given. */
  readonly from: readonly number[];
  /** Each of these in terms of `q`: lower triangular. */
  readonly in: readonly Float64Array[];
}

/** What is left of a row, of 1, below which it repeats others. */
const SAME = 1e-7;

export function basisOf(rows: readonly Row[]): Basis {
  const left = rows.map((r) => Float64Array.from(r)), size = rows.map((r) => Math.sqrt(dotRow(r, r))), q: Row[] = [], from: number[] = [], open = new Set(rows.keys()), parts = rows.map(() => [] as number[]);
  for (const k of [...open]) if (!(size[k]! > 0)) open.delete(k);
  while (open.size && q.length < (rows[0]?.length ?? 0)) {
    let best = -1, most = 0;
    for (const k of open) { const n = Math.sqrt(dotRow(left[k]!, left[k]!)) / size[k]!; if (n > most) (most = n), (best = k); }
    if (most <= SAME) break;
    open.delete(best);
    const v = left[best]!;
    // Once more against all: the first pass leaves rounding along them.
    q.forEach((w, j) => { const c = dotRow(v, w); addRow(v, w, -c); parts[best]![j]! += c; });
    const n = Math.sqrt(dotRow(v, v));
    for (let i = 0; i < v.length; i++) v[i]! /= n;
    parts[best]!.push(n);
    q.push(v);
    from.push(best);
    for (const k of open) { const c = dotRow(left[k]!, v); addRow(left[k]!, v, -c); parts[k]!.push(c); }
  }
  return { q, from, in: from.map((k) => Float64Array.from(parts[k]!)) };
}

/** The shortest step that brings each row's value to `want` (of all rows given): of rows that repeat others, as near as those
 *  let it. */
export function least(b: Basis, want: ArrayLike<number>, length: number): Row {
  const y: number[] = [], out = new Float64Array(length);
  b.from.forEach((k, i) => { let s = want[k]!; for (let j = 0; j < i; j++) s -= b.in[i]![j]! * y[j]!; y.push(s / b.in[i]![i]!); addRow(out, b.q[i]!, y[i]!); });
  return out;
}

/** Takes out of a row what the basis holds. */
export function freeOf(b: Basis, row: Row): Row {
  const v = Float64Array.from(row);
  for (let pass = 0; pass < 2; pass++) for (const q of b.q) addRow(v, q, -dotRow(v, q));
  return v;
}

/** By how much each row of the basis pushes, so that together they hold against `g`. */
export function holding(b: Basis, g: Row): number[] {
  const c = b.q.map((q) => dotRow(g, q)), out = c.map(() => 0);
  for (let i = c.length - 1; i >= 0; i--) { let s = c[i]!; for (let k = i + 1; k < c.length; k++) s -= b.in[k]![i]! * out[k]!; out[i] = s / b.in[i]![i]!; }
  return out;
}

/** Solves a small symmetric positive system. */
export function symmetric(a: readonly Row[], b: readonly number[]): number[] {
  const n = b.length, l = a.map((r) => Float64Array.from(r)), y = [...b];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = l[i]![j]!;
      for (let k = 0; k < j; k++) s -= l[i]![k]! * l[j]![k]!;
      l[i]![j] = i === j ? Math.sqrt(Math.max(s, Number.MIN_VALUE)) : s / l[j]![j]!;
    }
    for (let k = 0; k < i; k++) y[i]! -= l[i]![k]! * y[k]!;
    y[i]! /= l[i]![i]!;
  }
  for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k < n; k++) y[i]! -= l[k]![i]! * y[k]!; y[i]! /= l[i]![i]!; }
  return y;
}
