// Where the Line and Polygon tools' value boxes go on screen (ui-egui sketch_dims.rs line_input_positions, upstream
// 7c4156c0d #12180, and polygon_input_positions, ec526d2b3 #10035): clear of the shape they measure and of each other,
// in the room the viewport leaves (dims.ts Room).
//
// Line: the Length box beside the segment's middle on one side, the Angle box beside a point min(0.3 × length, 60 px)
// from the start on the other, each its half-extent across the line plus an 8 px gap out; where that is taken, the other
// side, then before the start or past the end, then beside the box already placed, then the view's corners. A box may
// not cover the line (tested on the segment's own normal) nor the other box. Upstream's last-resort repair search for a
// clamped box that lands exactly on the line is not ported: such a box falls back to its preferred place.
// Polygon: the boxes stacked in one column with 8 px between them, above the polygon's screen bounds (centred), else
// below, left or right of them, the first that does not touch the bounds grown by 4 px.
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { roomClamp, roomFits, VALUE_BOX, type Room } from "./dims";

type S = { readonly x: number; readonly y: number };
type Box = { readonly left: number; readonly top: number };

/** The gap between a box and what it measures, and between two boxes (theme space_8). */
export const BOX_GAP = 8;

const W = VALUE_BOX.width, H = VALUE_BOX.height;

function overlaps(a: Box, b: Box, grow: number): boolean {
  return a.left < b.left + W + grow && a.left + W > b.left - grow && a.top < b.top + H + grow && a.top + H > b.top - grow;
}

/** Top-left corners of the Length and Angle boxes of a line from `start` to `end` (screen px). */
export function lineBoxPositions(start: S, end: S, room: Room, gap = BOX_GAP): Box[] {
  const dx = end.x - start.x, dy = end.y - start.y, len = Math.hypot(dx, dy);
  const d = len > 0 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 };
  const n = { x: -d.y, y: d.x };
  /** Half a box's extent along a unit axis. */
  const reach = (axis: S) => 0.5 * (W * Math.abs(axis.x) + H * Math.abs(axis.y));
  const lo = { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y) }, hi = { x: Math.max(start.x, end.x), y: Math.max(start.y, end.y) };
  /** The box keeps clear of the segment: off its bounds, or past its line by more than its own reach. */
  const clear = (b: Box) => {
    const l = b.left - gap / 2, t = b.top - gap / 2, r = b.left + W + gap / 2, bt = b.top + H + gap / 2;
    if (r < lo.x || l > hi.x || bt < lo.y || t > hi.y) return true;
    const c = { x: (l + r) / 2, y: (t + bt) / 2 };
    const across = Math.abs((c.x - start.x) * n.x + (c.y - start.y) * n.y);
    return across > 0.5 * ((r - l) * Math.abs(n.x) + (bt - t) * Math.abs(n.y));
  };
  const inside = (c: S): Box => roomClamp(room, c.x - W / 2, c.y - H / 2);
  const anchor = (i: number): S => (i === 0 ? { x: start.x + dx / 2, y: start.y + dy / 2 } : { x: start.x + d.x * Math.min(len * 0.3, 60), y: start.y + d.y * Math.min(len * 0.3, 60) });
  const out: Box[] = [];
  for (let i = 0; i < 2; i++) {
    const preferred = i === 0 ? -1 : 1;
    const off = (side: number): S => ({ x: n.x * side * (reach(n) + gap), y: n.y * side * (reach(n) + gap) });
    const cands: S[] = [];
    for (const side of [preferred, -preferred]) cands.push({ x: anchor(i).x + off(side).x, y: anchor(i).y + off(side).y });
    const prev = out.at(-1);
    for (const side of [preferred, -preferred]) {
      const o = off(side), along = reach(d) + gap;
      cands.push({ x: start.x - d.x * along + o.x, y: start.y - d.y * along + o.y }, { x: end.x + d.x * along + o.x, y: end.y + d.y * along + o.y });
      if (prev) {
        const at = (prev.left + W / 2 - start.x) * d.x + (prev.top + H / 2 - start.y) * d.y, sep = 2 * reach(d) + gap;
        for (const s of [-sep, sep]) cands.push({ x: start.x + d.x * (at + s) + o.x, y: start.y + d.y * (at + s) + o.y });
      }
    }
    cands.push({ x: W / 2, y: H / 2 }, { x: room.width - W / 2, y: H / 2 }, { x: W / 2, y: room.height - H / 2 }, { x: room.width - W / 2, y: room.height - H / 2 });
    const pick = cands.map(inside).find((b) => roomFits(room, b.left, b.top) && clear(b) && out.every((p) => !overlaps(b, p, gap / 2)));
    out.push(pick ?? inside({ x: anchor(i).x + off(preferred).x, y: anchor(i).y + off(preferred).y }));
  }
  return out;
}

/** Top-left corners of `count` boxes stacked beside a polygon whose screen bounds are `lo`..`hi`. */
export function polygonBoxPositions(lo: S, hi: S, count: number, room: Room, gap = BOX_GAP): Box[] {
  const w = W, h = count * H + gap * Math.max(0, count - 1);
  const cx = (lo.x + hi.x) / 2, cy = (lo.y + hi.y) / 2;
  const cands = [{ x: cx - w / 2, y: lo.y - gap - h }, { x: cx - w / 2, y: hi.y + gap }, { x: lo.x - gap - w, y: cy - h / 2 }, { x: hi.x + gap, y: cy - h / 2 }];
  const touches = (p: { left: number; top: number }) => p.left < hi.x + gap / 2 && p.left + w > lo.x - gap / 2 && p.top < hi.y + gap / 2 && p.top + h > lo.y - gap / 2;
  const placed = cands.map((c) => roomClamp(room, c.x, c.y, { width: w, height: h })).find((p) => !touches(p)) ?? roomClamp(room, cands[0]!.x, cands[0]!.y, { width: w, height: h });
  return Array.from({ length: count }, (_, i) => ({ left: placed.left, top: placed.top + i * (H + gap) }));
}
