// Arithmetic with intervals, and with intervals that carry derivatives. An operation returns an interval that holds every
// value the exact operation can take for values in its operands: each bound is moved outward by more than the rounding of
// one operation, which JavaScript always rounds to the nearest double.

/** From the lower to the upper bound. */
export type Iv = readonly [number, number];

/** More than half a unit in the last place, and more than the smallest number that is left of it near 0. */
const ROUND = 2 ** -52, LEAST = 1e-300;
/** Math.sin and Math.cos are not rounded as the four operations are: they are good to about one unit in the last place. */
const TURN = 4 * ROUND;

const wide = (lo: number, hi: number): Iv => [lo - Math.abs(lo) * ROUND - LEAST, hi + Math.abs(hi) * ROUND + LEAST];

export const EVERYTHING: Iv = [-Infinity, Infinity];
export const exactly = (x: number): Iv => [x, x];
export const plus = (a: Iv, b: Iv): Iv => wide(a[0] + b[0], a[1] + b[1]);
export const minus = (a: Iv, b: Iv): Iv => wide(a[0] - b[1], a[1] - b[0]);
export const negated = (a: Iv): Iv => [-a[1], -a[0]];
export const hull = (a: Iv, b: Iv): Iv => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];
/** What two intervals that both hold a value have in common. */
export const common = (a: Iv, b: Iv): Iv => { const lo = Math.max(a[0], b[0]), hi = Math.min(a[1], b[1]); return lo <= hi ? [lo, hi] : a; };
/** The largest and the smallest size of a value in it. */
export const most = (a: Iv): number => Math.max(Math.abs(a[0]), Math.abs(a[1]));
export const least = (a: Iv): number => (a[0] > 0 ? a[0] : a[1] < 0 ? -a[1] : 0);
export const middle = (a: Iv): number => (a[0] + a[1]) / 2;

/** 0 × ∞ is 0 here: the 0 is exact, and the other a number that is not known. */
const product = (x: number, y: number): number => (x === 0 || y === 0 ? 0 : x * y);

export function times(a: Iv, b: Iv): Iv {
  const p = product(a[0], b[0]), q = product(a[0], b[1]), r = product(a[1], b[0]), s = product(a[1], b[1]);
  return wide(Math.min(p, q, r, s), Math.max(p, q, r, s));
}

export function squared(a: Iv): Iv {
  const lo = least(a), hi = most(a);
  return [Math.max(0, lo * lo * (1 - 2 * ROUND)), hi * hi * (1 + 2 * ROUND) + LEAST];
}

/** Everything where the divisor may be 0. */
export function over(a: Iv, b: Iv): Iv {
  if (b[0] <= 0 && b[1] >= 0) return EVERYTHING;
  const p = a[0] / b[0], q = a[0] / b[1], r = a[1] / b[0], s = a[1] / b[1];
  return wide(Math.min(p, q, r, s), Math.max(p, q, r, s));
}

/** Of what is not below 0: a lower bound under 0 is rounding, or a wide interval's. */
export const root = (a: Iv): Iv => { const [lo, hi] = wide(Math.sqrt(Math.max(0, a[0])), Math.sqrt(Math.max(0, a[1]))); return [Math.max(0, lo), hi]; };

const PI_2 = Math.PI / 2;
/** cos over an interval: its ends, and 1 or -1 where it passes the top or the bottom. */
export function cosine(a: Iv): Iv {
  if (!(a[1] - a[0] < 2 * Math.PI)) return [-1, 1];
  const x = Math.cos(a[0]), y = Math.cos(a[1]), slack = TURN * (2 + most(a));
  // Every multiple of π in it, or so near to an end that rounding may hide it, is an extreme.
  const from = Math.ceil((a[0] - slack) / Math.PI), to = Math.floor((a[1] + slack) / Math.PI);
  let lo = Math.min(x, y) - slack, hi = Math.max(x, y) + slack;
  for (let k = from; k <= to; k++) if (k % 2 === 0) hi = 1; else lo = -1;
  return [Math.max(-1, lo), Math.min(1, hi)];
}
export const sine = (a: Iv): Iv => cosine(minus(a, [PI_2 - ROUND, PI_2 + ROUND]));

/* ------------------------------------------------- with derivatives ------------------------------------------------- */

/** A function's values over a box of its parameters, and those of its derivative by each of them. */
export interface Jet {
  readonly v: Iv;
  readonly d: readonly Iv[];
}
export type Jet3 = readonly [Jet, Jet, Jet];

export const fixed = (v: Iv, parameters: number): Jet => ({ v, d: Array.from({ length: parameters }, () => exactly(0)) });
export const jPlus = (a: Jet, b: Jet): Jet => ({ v: plus(a.v, b.v), d: a.d.map((x, k) => plus(x, b.d[k]!)) });
export const jMinus = (a: Jet, b: Jet): Jet => ({ v: minus(a.v, b.v), d: a.d.map((x, k) => minus(x, b.d[k]!)) });
export const jTimes = (a: Jet, b: Jet): Jet => ({ v: times(a.v, b.v), d: a.d.map((x, k) => plus(times(x, b.v), times(a.v, b.d[k]!))) });
export const jScaled = (a: Jet, by: number): Jet => ({ v: times(a.v, [by, by]), d: a.d.map((x) => times(x, [by, by])) });
export const jSquared = (a: Jet): Jet => ({ v: squared(a.v), d: a.d.map((x) => times([2, 2], times(a.v, x))) });
export const jOver = (a: Jet, b: Jet): Jet => { const v = over(a.v, b.v); return { v, d: a.d.map((x, k) => over(minus(x, times(v, b.d[k]!)), b.v)) }; };
export const jRoot = (a: Jet): Jet => { const v = root(a.v); return { v, d: a.d.map((x) => over(x, times([2, 2], v))) }; };
export const jCosine = (a: Jet): Jet => { const s = negated(sine(a.v)); return { v: cosine(a.v), d: a.d.map((x) => times(s, x)) }; };
export const jSine = (a: Jet): Jet => { const c = cosine(a.v); return { v: sine(a.v), d: a.d.map((x) => times(c, x)) }; };

const each = (f: (k: 0 | 1 | 2) => Jet): Jet3 => [f(0), f(1), f(2)];
export const vPlus = (a: Jet3, b: Jet3): Jet3 => each((k) => jPlus(a[k], b[k]));
export const vMinus = (a: Jet3, b: Jet3): Jet3 => each((k) => jMinus(a[k], b[k]));
export const vTimes = (a: Jet3, by: Jet): Jet3 => each((k) => jTimes(a[k], by));
export const vScaled = (a: Jet3, by: number): Jet3 => each((k) => jScaled(a[k], by));
export const vOver = (a: Jet3, by: Jet): Jet3 => each((k) => jOver(a[k], by));
export const jDot = (a: Jet3, b: Jet3): Jet => jPlus(jPlus(jTimes(a[0], b[0]), jTimes(a[1], b[1])), jTimes(a[2], b[2]));
/** |a|², which stays above 0 where a product of two intervals would not. */
export const jNorm2 = (a: Jet3): Jet => jPlus(jPlus(jSquared(a[0]), jSquared(a[1])), jSquared(a[2]));
export const jCross = (a: Jet3, b: Jet3): Jet3 => [
  jMinus(jTimes(a[1], b[2]), jTimes(a[2], b[1])),
  jMinus(jTimes(a[2], b[0]), jTimes(a[0], b[2])),
  jMinus(jTimes(a[0], b[1]), jTimes(a[1], b[0])),
];
export const jUnit = (a: Jet3): Jet3 => vOver(a, jRoot(jNorm2(a)));
export const vFixed = (p: readonly [number, number, number], parameters: number): Jet3 => each((k) => fixed(exactly(p[k]), parameters));
