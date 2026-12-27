// The marquee of a box selection on screen (ui-egui selection.rs BoxSel): a rectangle dragged left to right is a window
// and takes what lies fully inside; dragged right to left it is a crossing and takes what it touches. A freehand lasso
// takes what lies inside, whichever way it is drawn. All in the viewport's CSS pixels, no three.js and no DOM.
// Upstream read at solidcraft 0b976da3 (ATTRIBUTION.md).

export interface Px {
  readonly x: number;
  readonly y: number;
}

export interface PxRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface BoxSel {
  /** The rectangle, or the bounds of the lasso. */
  readonly rect: PxRect;
  /** Dragged right to left: it takes what it touches. */
  readonly crossing: boolean;
  /** The lasso's points in drawing order, closed back to the first; empty for a rectangle. */
  readonly lasso: readonly Px[];
}

/** Lasso points closer together than this (px) add nothing to its shape. */
const LASSO_STEP = 2;

/** The rectangle dragged from `a` to `b`. */
export function boxFromDrag(a: Px, b: Px): BoxSel {
  return { rect: { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) }, crossing: b.x < a.x, lasso: [] };
}

/** The lasso through these points; a point that is not finite, or too close to the one before, is left out. */
export function lassoThrough(points: readonly Px[]): BoxSel {
  const lasso: Px[] = [];
  for (const p of points) {
    const last = lasso.at(-1);
    if (Number.isFinite(p.x) && Number.isFinite(p.y) && !(last && Math.hypot(last.x - p.x, last.y - p.y) < LASSO_STEP)) lasso.push(p);
  }
  const rect = lasso.reduce((r, p) => ({ x0: Math.min(r.x0, p.x), y0: Math.min(r.y0, p.y), x1: Math.max(r.x1, p.x), y1: Math.max(r.y1, p.y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  return { rect, crossing: false, lasso };
}

/** Whether the polyline through `pts` counts as selected. */
export function boxTakes(box: BoxSel, pts: readonly Px[]): boolean {
  if (!pts.length) return false;
  if (box.lasso.length) return lassoTakes(box, pts);
  if (!box.crossing) return pts.every((p) => holds(box.rect, p));
  return pts.some((p) => holds(box.rect, p)) || pairs(pts).some(([a, b]) => segmentHitsRect(a, b, box.rect));
}

/** Every point inside the closed lasso and no segment crossing its outline: a concave lasso can hold both ends of a
 *  segment that leaves it in between. Fewer than three points enclose nothing. */
function lassoTakes(box: BoxSel, pts: readonly Px[]): boolean {
  const { lasso } = box;
  if (lasso.length < 3 || !pts.every((p) => holds(box.rect, p) && insidePolygon(p, lasso))) return false;
  return !pairs(pts).some(([a, b]) => lasso.some((r, i) => segmentsCross(a, b, r, lasso[(i + 1) % lasso.length]!)));
}

const pairs = (pts: readonly Px[]): [Px, Px][] => pts.slice(1).map((b, i) => [pts[i]!, b]);

/** Whether `p` is in the rectangle, its border included. */
function holds(r: PxRect, p: Px): boolean {
  return p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
}

/** Whether `p` is inside the closed polygon (even-odd rule). */
export function insidePolygon(p: Px, polygon: readonly Px[]): boolean {
  let inside = false;
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  });
  return inside;
}

/** Whether the segment a–b crosses the rectangle's border or lies inside it. */
export function segmentHitsRect(a: Px, b: Px, r: PxRect): boolean {
  if (holds(r, a) || holds(r, b)) return true;
  const c: Px[] = [{ x: r.x0, y: r.y0 }, { x: r.x1, y: r.y0 }, { x: r.x1, y: r.y1 }, { x: r.x0, y: r.y1 }];
  return c.some((p, i) => segmentsCross(a, b, p, c[(i + 1) % 4]!));
}

function segmentsCross(p: Px, q: Px, r: Px, s: Px): boolean {
  const o = (a: Px, b: Px, c: Px) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  return o(r, s, p) > 0 !== o(r, s, q) > 0 && o(p, q, r) > 0 !== o(p, q, s) > 0;
}
