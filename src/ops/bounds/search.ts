// The largest value a function takes over boxes of its parameters, between two bounds: branch and bound. The box whose upper
// bound is highest is halved until every box lies under the limit, a place above it is found, or the work runs out.

import { common, exactly, minus, plus, root, squared, times, type Iv, type Jet, type Jet3 } from "./interval.js";

export type Box = readonly Iv[];

/** What is known of a function on one box. */
export interface Known {
  /** No value in the box is above it. */
  readonly upper: number;
  /** Its value in the middle of the box is at least this. */
  readonly lower: number;
  /** The direction to halve the box in, where that is known: the one along which the value may change most. */
  readonly halve?: number | undefined;
}

export interface Bounded {
  /** Over every box: no value above. */
  readonly upper: number;
  /** A value at least this large is taken at `at`; -Infinity where no place was looked at. */
  readonly lower: number;
  readonly at: readonly number[] | null;
  /** Boxes that stay over the limit, without a place in them that is known to be above it. */
  readonly open: readonly Box[];
  /** The share of the whole range, by parameters, that lies under the limit for certain. */
  readonly share: number;
  readonly boxes: number;
}

const middleOf = (box: Box): number[] => box.map(([a, b]) => (a + b) / 2);
const halved = (box: Box, k: number): [Box, Box] => { const m = (box[k]![0] + box[k]![1]) / 2; return [box.map((x, i) => (i === k ? [x[0], m] : x)), box.map((x, i) => (i === k ? [m, x[1]] : x))]; };
const sizeOf = (box: Box): number => box.reduce((p, [a, b]) => p * (b - a), 1);

/** A value of a function over a box by its derivatives: that in the middle, and no more away than they let it go. Only of a
 *  function that is smooth over the box. */
export function centred(box: Box, over: Jet, middle: Iv): Iv {
  const c = middleOf(box);
  return common(over.v, over.d.reduce<Iv>((sum, d, k) => plus(sum, times(d, minus(box[k]!, exactly(c[k]!)))), middle));
}

/** The direction in which the values may change most over a box; none where one of them has no bound. */
export function steepest(box: Box, over: readonly Jet[]): number | undefined {
  const reach = box.map(([a, b], k) => over.reduce((n, j) => n + (j.d.length ? Math.max(Math.abs(j.d[k]![0]), Math.abs(j.d[k]![1])) : Infinity), 0) * (b - a));
  return reach.every(Number.isFinite) ? reach.reduce((w, x, k) => (x > reach[w]! ? k : w), 0) : undefined;
}

/** How long a vector is over a box at most, and at least. */
export function lengthBounds(box: Box, over: Jet3, middle: Jet3 | null): Iv {
  const each = [0, 1, 2].map((k) => squared(middle ? centred(box, over[k]!, middle[k]!.v) : over[k]!.v)) as [Iv, Iv, Iv];
  return root(plus(plus(each[0], each[1]), each[2]));
}

/**
 * Bounds the largest value over `boxes`. `know`: what is known of a box; `where`: whether a box belongs to the range at
 * all ("out": it is passed over; "edge": a part of it does, and only the middle's own `inside` says if that does).
 * With `within` instead of a limit it goes on until the two bounds are that near each other, or
 * within `share` of the lower one, or, as long as no place above `under` is known, until nothing lies above that.
 * `unit`: how the parameters' lengths compare, so that the longer side is halved where nothing better is known.
 */
export function largest(boxes: readonly Box[], limit: number | { readonly within: number; readonly share?: number; readonly under?: number | undefined }, work: number, know: (box: Box) => Known, where: (box: Box) => "in" | "out" | "middle" | "edge" = () => "in", unit: readonly number[] = [1, 1]): Bounded {
  type Item = { box: Box; upper: number; halve: number | undefined };
  // A heap by the upper bound, highest first.
  const heap: Item[] = [];
  const push = (x: Item) => { heap.push(x); for (let i = heap.length - 1; i > 0; ) { const p = (i - 1) >> 1; if (heap[p]!.upper >= heap[i]!.upper) break; [heap[p], heap[i]] = [heap[i]!, heap[p]!]; i = p; } };
  const pop = (): Item => {
    const top = heap[0]!, last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ; ) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l]!.upper > heap[m]!.upper) m = l; if (r < heap.length && heap[r]!.upper > heap[m]!.upper) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i]!, heap[m]!]; i = m; }
    }
    return top;
  };
  let lower = -Infinity, at: number[] | null = null, count = 0, whole = 0, out = 0;
  const look = (box: Box) => {
    const w = where(box);
    if (w === "out") { out += sizeOf(box); return; }
    count++;
    const k = know(box);
    if (w !== "edge" && k.lower > lower) { lower = k.lower; at = middleOf(box); }
    push({ box, upper: Number.isNaN(k.upper) ? Infinity : k.upper, halve: k.halve });
  };
  for (const b of boxes) { whole += sizeOf(b); look(b); }
  const enough = () => (typeof limit === "number" ? limit : limit.under !== undefined && lower <= limit.under ? limit.under : lower === -Infinity ? lower : lower + Math.max(limit.within, (limit.share ?? 0) * Math.abs(lower)));
  while (heap.length && count < work && heap[0]!.upper > enough() && !(typeof limit === "number" && lower > limit)) {
    const { box, halve } = pop(), k = halve ?? box.reduce((w, x, i) => ((x[1] - x[0]) * (unit[i] ?? 1) > (box[w]![1] - box[w]![0]) * (unit[w] ?? 1) ? i : w), 0);
    for (const half of halved(box, k)) look(half);
  }
  const open = heap.filter((x) => x.upper > enough()).map((x) => x.box), left = open.reduce((n, b) => n + sizeOf(b), 0), range = whole - out;
  return { upper: heap.length ? heap[0]!.upper : -Infinity, lower, at, open, share: range > 0 ? Math.max(0, Math.min(1, 1 - left / range)) : 1, boxes: count };
}
