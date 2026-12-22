// Inline dimensions while drawing, ported from ui-egui sketch_dims.rs: once a shape's first point is down, value boxes
// (line and midpoint-line Length and Angle, rectangle Width and Height, circle Diameter, centre-arc Radius then Sweep,
// polygon Radius or side Length and Sides, slot Length then Width, ellipse Major radius then Minor radius: upstream
// 80fb02f0b, #10279) sit next to what they measure and follow the cursor.
// Sides is a count, sent with the shape, not a dimension. A typed box is locked: its value stops following and decides where the next
// point goes; on the shape's last point the locked values become driving dimensions (sketch.draw.dimensioned). Values
// are numbers in mm and degrees (expressions are not ported yet).

import { MODEL_RANGE_MM } from "../../sketch/model";
import { MAX_POLYGON_SIDES, MIN_TYPED_LENGTH } from "../../ops/sketchops";
import type { P2 } from "../../sketch/geom";
import { formatAngle, formatBare, parseAngle, parseLength } from "./snap";
import { unported } from "../unported";

export interface DimBox {
  readonly label: "Length" | "Angle" | "Width" | "Height" | "Diameter" | "Radius" | "Sweep" | "Sides" | "Distance" | "Distance 2" | "Major radius" | "Minor radius";
  /** `count`: a polygon's sides; `param`: a length sent with the shape (a rounded rectangle's radius, a corner tool's
   *  value); neither becomes one of the shape's dimensions (sketch_dims.rs is_dimension). */
  readonly kind: "length" | "angle" | "count" | "param";
  /** What the box shows: the live value while not locked. */
  readonly text: string;
  /** Typed by the user: the value no longer follows the cursor. */
  readonly locked: boolean;
}

const box = (label: DimBox["label"], kind: DimBox["kind"]): DimBox => ({ label, kind, text: "", locked: false });

/** The boxes a tool shows after `n` points (sketch_dims.rs boxes_for). */
export function boxesFor(cmd: string, n: number): DimBox[] {
  if ((cmd === "sketch.line" || cmd === "sketch.line.midpoint") && n >= 1) return [box("Length", "length"), box("Angle", "angle")];
  if ((cmd === "sketch.rectangle.two_point" || cmd === "sketch.rectangle.center") && n === 1) return [box("Width", "length"), box("Height", "length")];
  // Its radius goes with the shape (upstream sends it as the creator's own parameter, not a dimension role).
  if (cmd === "sketch.rectangle.rounded" && n === 1) return [box("Radius", "param")];
  // The two points of a 2-point circle are a diameter's ends (upstream #3278).
  if ((cmd === "sketch.circle.center" || cmd === "sketch.circle.two_point") && n === 1) return [box("Diameter", "length")];
  if ((cmd === "sketch.polygon.inscribed" || cmd === "sketch.polygon.circumscribed") && n === 1) return [box("Radius", "length"), box("Sides", "count")];
  // By side: the side from the first click to the second (upstream #11271).
  if (cmd === "sketch.polygon.edge" && n === 1) return [box("Length", "length"), box("Sides", "count")];
  if (isSlot(cmd) && n === 1) return [box("Length", "length")];
  if (isSlot(cmd) && n === 2) return [box("Width", "length")];
  if (cmd === "sketch.ellipse" && n === 1) return [box("Major radius", "length")];
  if (cmd === "sketch.ellipse" && n === 2) return [box("Minor radius", "length")];
  if (cmd === "sketch.arc.center_point" && n === 1) return [box("Radius", "length")];
  if (cmd === "sketch.arc.center_point" && n === 2) return [box("Sweep", "angle")];
  return [];
}

const isSlot = (cmd: string) => cmd === "sketch.slot.center_to_center" || cmd === "sketch.slot.overall" || cmd === "sketch.slot.center_point";

/** The sides a polygon tool draws: the Sides box's whole number from 3 to 200, else 6 (upstream's default). */
export function polygonSides(boxes: readonly DimBox[]): number {
  const n = lockedValue(boxes, "Sides");
  return n !== null && Number.isInteger(n) && n >= 3 && n <= MAX_POLYGON_SIDES ? n : 6;
}

/** A box's typed value as a number: mm, degrees or a count. */
function boxNumber(b: DimBox): number | null {
  if (b.kind === "count") {
    const t = b.text.trim();
    return /^[+-]?\d+(\.\d+)?$/.test(t) ? Number(t) : null;
  }
  return b.kind === "angle" ? parseAngle(b.text) : parseLength(b.text);
}

/** A locked box's value: mm, radians for an angle, or a count. */
export function lockedValue(boxes: readonly DimBox[], label: DimBox["label"]): number | null {
  const b = boxes.find((x) => x.label === label && x.locked);
  if (!b) return null;
  const v = boxNumber(b);
  return v === null ? null : b.kind === "angle" ? (v * Math.PI) / 180 : v;
}

const sign = (x: number) => (x < 0 ? -1 : 1);
const dirOrX = (v: P2): P2 => {
  const l = Math.hypot(v[0], v[1]);
  return l > 1e-12 ? [v[0] / l, v[1] / l] : [1, 0];
};

/** Angles within 2.5° of horizontal or vertical snap to it (the line is drawn exactly so, and the command infers the
 *  constraint). */
export function snapAxis(ang: number): number {
  const q = Math.PI / 2, k = Math.round(ang / q);
  return Math.abs(ang - k * q) < (2.5 * Math.PI) / 180 ? k * q : ang;
}

/** Is the segment exactly horizontal (true) or vertical (false)? null when neither. */
export function axisAligned(a: P2, b: P2): boolean | null {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
  if (l < 1e-9) return null;
  if (Math.abs(dy) < 1e-9 * l) return true;
  if (Math.abs(dx) < 1e-9 * l) return false;
  return null;
}

/** The next point the tool would place for the cursor at `h`, honouring locked values (sketch_dims.rs effective). */
export function effective(cmd: string, pts: readonly P2[], boxes: readonly DimBox[], h: P2): P2 {
  const a = pts.at(-1);
  if (!a) return h;
  const lk = (l: DimBox["label"]) => lockedValue(boxes, l);
  const v: P2 = [h[0] - a[0], h[1] - a[1]];
  if (cmd === "sketch.line") {
    const len = lk("Length") ?? Math.hypot(v[0], v[1]);
    const ang = lk("Angle") ?? snapAxis(Math.atan2(v[1], v[0]));
    return [a[0] + Math.cos(ang) * len, a[1] + Math.sin(ang) * len];
  }
  if ((cmd === "sketch.slot.center_to_center" || cmd === "sketch.slot.overall") && pts.length === 1) {
    const len = lk("Length") ?? Math.hypot(v[0], v[1]);
    const ang = snapAxis(Math.atan2(v[1], v[0]));
    return [a[0] + Math.cos(ang) * len, a[1] + Math.sin(ang) * len];
  }
  // A midpoint line runs from the end's mirror image through the midpoint, so a typed length is half on each side.
  if (cmd === "sketch.line.midpoint" && pts.length === 1) {
    const half = lk("Length") === null ? Math.hypot(v[0], v[1]) : lk("Length")! / 2;
    const ang = lk("Angle") ?? Math.atan2(v[1], v[0]);
    return [a[0] + Math.cos(ang) * half, a[1] + Math.sin(ang) * half];
  }
  if ((cmd === "sketch.rectangle.two_point" || cmd === "sketch.rectangle.rounded") && pts.length === 1) {
    const w = lk("Width"), hh = lk("Height");
    return [a[0] + (w === null ? v[0] : w * sign(v[0])), a[1] + (hh === null ? v[1] : hh * sign(v[1]))];
  }
  if (cmd === "sketch.rectangle.center" && pts.length === 1) {
    const w = lk("Width"), hh = lk("Height");
    return [a[0] + (w === null ? v[0] : (w / 2) * sign(v[0])), a[1] + (hh === null ? v[1] : (hh / 2) * sign(v[1]))];
  }
  if (cmd === "sketch.circle.center" && pts.length === 1) {
    const d = dirOrX(v), dia = lk("Diameter");
    const r = dia === null ? Math.hypot(v[0], v[1]) : dia / 2;
    return [a[0] + d[0] * r, a[1] + d[1] * r];
  }
  if (cmd === "sketch.circle.two_point" && pts.length === 1) {
    const d = dirOrX(v), r = lk("Diameter") ?? Math.hypot(v[0], v[1]);
    return [a[0] + d[0] * r, a[1] + d[1] * r];
  }
  if (cmd === "sketch.slot.center_point" && pts.length === 1) {
    const d = dirOrX(v), l = lk("Length");
    const r = l === null ? Math.hypot(v[0], v[1]) : l / 2;
    return [a[0] + d[0] * r, a[1] + d[1] * r];
  }
  if ((cmd === "sketch.polygon.inscribed" || cmd === "sketch.polygon.circumscribed") && pts.length === 1) {
    const d = dirOrX(v), r = lk("Radius") ?? Math.hypot(v[0], v[1]);
    return [a[0] + d[0] * r, a[1] + d[1] * r];
  }
  if (cmd === "sketch.polygon.edge" && pts.length === 1) {
    const d = dirOrX(v), r = lk("Length") ?? Math.hypot(v[0], v[1]);
    return [a[0] + d[0] * r, a[1] + d[1] * r];
  }
  // A typed width puts the third click at half the width from the slot's centre line, on the cursor's side.
  if (isSlot(cmd) && pts.length === 2) {
    const w = lk("Width");
    if (w === null) return h;
    const c0 = pts[0]!, d = dirOrX([a[0] - c0[0], a[1] - c0[1]]), n: P2 = [-d[1], d[0]];
    const side = sign(n[0] * (h[0] - c0[0]) + n[1] * (h[1] - c0[1]));
    return [(c0[0] + a[0]) / 2 + n[0] * (w / 2) * side, (c0[1] + a[1]) / 2 + n[1] * (w / 2) * side];
  }
  if (cmd === "sketch.arc.center_point" && pts.length === 1) {
    const d = dirOrX(v), r = lk("Radius") ?? Math.hypot(v[0], v[1]);
    return [a[0] + d[0] * r, a[1] + d[1] * r];
  }
  if (cmd === "sketch.ellipse" && pts.length === 1) {
    const d = dirOrX(v), r = lk("Major radius") ?? Math.hypot(v[0], v[1]);
    return [a[0] + d[0] * r, a[1] + d[1] * r];
  }
  // A typed minor radius puts the third point on the minor axis, on the cursor's side.
  if (cmd === "sketch.ellipse" && pts.length === 2) {
    const r = lk("Minor radius");
    if (r === null) return h;
    const c = pts[0]!, d = dirOrX([a[0] - c[0], a[1] - c[1]]), n: P2 = [-d[1], d[0]];
    const side = sign(n[0] * (h[0] - c[0]) + n[1] * (h[1] - c[1]));
    return [c[0] + n[0] * r * side, c[1] + n[1] * r * side];
  }
  if (cmd === "sketch.arc.center_point" && pts.length === 2) {
    const c = pts[0]!, r = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
    const sweep = lk("Sweep") ?? (((Math.atan2(h[1] - c[1], h[0] - c[0]) - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    return [c[0] + Math.cos(a0 + sweep) * r, c[1] + Math.sin(a0 + sweep) * r];
  }
  return h;
}

/** The point a click places for the hover (the preview draws this one): typed values win over the cursor and drop
 *  its snap; a line's free end snaps to horizontal/vertical (sketch_dims.rs placed). */
export function placed<H extends { pos: P2; ref?: string; inference?: { kind: string } }>(cmd: string, pts: readonly P2[], boxes: readonly DimBox[], hover: H): H | { pos: P2; inference?: H["inference"] } {
  if (boxes.some((b) => b.locked)) return { pos: effective(cmd, pts, boxes, hover.pos) };
  // A line snapped through a circle's centre stays on that radial line: the axis snap would pull a near-horizontal
  // diameter off the centre (sketch_dims.rs placed).
  if (cmd === "sketch.line" && hover.inference?.kind === "center") return hover;
  // A free end keeps the inference it snapped by, which placing it commits when the end stays at its point.
  if (cmd === "sketch.line" && hover.ref === undefined) return { pos: effective(cmd, pts, boxes, hover.pos), ...(hover.inference ? { inference: hover.inference } : {}) };
  return hover;
}

/** How far (radians, signed) the cursor has gone round a centre-point arc's centre `c` since its start `a` was placed,
 *  with the cursor now at `h` and `turn` the turn so far (tools.rs follow_arc_turn, upstream a95f30f18 #6645): each step
 *  is never more than half a turn, and a full turn back to the start wraps. */
export function followArcTurn(c: P2, a: P2, h: P2, turn: number): number {
  if (Math.hypot(h[0] - c[0], h[1] - c[1]) <= 1e-9 || Math.hypot(a[0] - c[0], a[1] - c[1]) <= 1e-9) return turn;
  const at = Math.atan2(a[1] - c[1], a[0] - c[0]) + turn;
  const step = ((((Math.atan2(h[1] - c[1], h[0] - c[0]) - at + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
  return Number.isFinite(step) ? (turn + step) % TAU : turn;
}

/** A centre-point arc's sweep (radians) from its start `a` round centre `c` to `end`: counter-clockwise, unless the
 *  cursor went round clockwise from the start (`turn` below zero; tools.rs center_arc_sweep, #6645). */
export function centerArcSweep(c: P2, a: P2, end: P2, turn: number): number {
  const ccw = (((Math.atan2(end[1] - c[1], end[0] - c[0]) - Math.atan2(a[1] - c[1], a[0] - c[0])) % TAU) + TAU) % TAU;
  return turn < 0 && ccw > 0 ? ccw - TAU : ccw;
}

const TAU = 2 * Math.PI;

/** The value each box shows while it follows the cursor, and where it sits (sketch coordinates), for the next point
 *  at `e`; `px` is the size of a screen pixel in sketch units (sketch_dims.rs live); `arcTurn`: how far the cursor has
 *  gone round a centre-point arc's centre (followArcTurn), whose sweep is signed (#6645). */
export function live(cmd: string, pts: readonly P2[], e: P2, px: number, arcTurn = 0): { value: number; at: P2 }[] {
  const a = pts.at(-1);
  if (!a) return [];
  const first = pts[0] ?? a;
  const off = 20 * px;
  if (cmd === "sketch.line") {
    const v: P2 = [e[0] - a[0], e[1] - a[1]], len = Math.hypot(v[0], v[1]);
    const d = dirOrX(v), n: P2 = [-d[1], d[0]];
    const back = Math.min(len * 0.3, 60 * px);
    return [
      { value: len, at: [(a[0] + e[0]) / 2 + n[0] * off, (a[1] + e[1]) / 2 + n[1] * off] },
      { value: Math.atan2(v[1], v[0]), at: [a[0] + d[0] * back - n[0] * off, a[1] + d[1] * back - n[1] * off] },
    ];
  }
  if ((cmd === "sketch.slot.center_to_center" || cmd === "sketch.slot.overall") && pts.length === 1) {
    const v: P2 = [e[0] - a[0], e[1] - a[1]], d = dirOrX(v);
    return [{ value: Math.hypot(v[0], v[1]), at: [(a[0] + e[0]) / 2 - d[1] * off, (a[1] + e[1]) / 2 + d[0] * off] }];
  }
  if (cmd === "sketch.line.midpoint" && pts.length === 1) {
    const s: P2 = [2 * a[0] - e[0], 2 * a[1] - e[1]];
    const v: P2 = [e[0] - s[0], e[1] - s[1]], len = Math.hypot(v[0], v[1]);
    const d = dirOrX(v), n: P2 = [-d[1], d[0]];
    const back = Math.min(len * 0.3, 60 * px);
    return [
      { value: len, at: [a[0] + n[0] * off, a[1] + n[1] * off] },
      { value: Math.atan2(v[1], v[0]), at: [s[0] + d[0] * back - n[0] * off, s[1] + d[1] * back - n[1] * off] },
    ];
  }
  if (cmd === "sketch.slot.center_point" && pts.length === 1) {
    const d = dirOrX([e[0] - a[0], e[1] - a[1]]);
    return [{ value: 2 * Math.hypot(e[0] - a[0], e[1] - a[1]), at: [(a[0] + e[0]) / 2 - d[1] * off, (a[1] + e[1]) / 2 + d[0] * off] }];
  }
  // Outside the first corner, away from the cursor (a box there would take the click).
  if (cmd === "sketch.rectangle.rounded" && pts.length === 1) return [{ value: roundedRadius(a, e), at: [a[0] - sign(e[0] - a[0]) * 2 * off, a[1] - sign(e[1] - a[1]) * off] }];
  if (cmd === "sketch.rectangle.center" && pts.length === 1) {
    const dx = e[0] - a[0], dy = e[1] - a[1];
    return [
      { value: 2 * Math.abs(dx), at: [a[0], a[1] - dy - sign(dy) * off] },
      { value: 2 * Math.abs(dy), at: [a[0] + dx + sign(dx) * 2 * off, a[1]] },
    ];
  }
  if (cmd === "sketch.circle.two_point" && pts.length === 1) {
    const d = dirOrX([e[0] - a[0], e[1] - a[1]]);
    return [{ value: Math.hypot(e[0] - a[0], e[1] - a[1]), at: [(a[0] + e[0]) / 2 - d[1] * off, (a[1] + e[1]) / 2 + d[0] * off] }];
  }
  if (cmd.startsWith("sketch.polygon.") && pts.length === 1) {
    const v: P2 = [e[0] - a[0], e[1] - a[1]];
    return [
      { value: Math.hypot(v[0], v[1]), at: [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2] },
      { value: 6, at: [a[0] + v[0] * 0.5 - v[1] * 0.3, a[1] + v[1] * 0.5 + v[0] * 0.3] },
    ];
  }
  // Beyond the cursor, away from the centre line, as for the arc (#2201).
  if (isSlot(cmd) && pts.length === 2) {
    const d = dirOrX([a[0] - first[0], a[1] - first[1]]);
    const cross = d[0] * (e[1] - first[1]) - d[1] * (e[0] - first[0]);
    const side = cross < 0 ? -1 : 1;
    return [{ value: 2 * Math.abs(cross), at: [e[0] - d[1] * side * 2.5 * off, e[1] + d[0] * side * 2.5 * off] }];
  }
  if (cmd === "sketch.rectangle.two_point" && pts.length === 1) {
    const sx = sign(e[0] - a[0]), sy = sign(e[1] - a[1]);
    return [
      { value: Math.abs(e[0] - a[0]), at: [(a[0] + e[0]) / 2, a[1] - sy * off] },
      { value: Math.abs(e[1] - a[1]), at: [e[0] + sx * 2 * off, (a[1] + e[1]) / 2] },
    ];
  }
  if (cmd === "sketch.circle.center" && pts.length === 1) {
    const d = dirOrX([e[0] - a[0], e[1] - a[1]]);
    return [{ value: 2 * Math.hypot(e[0] - a[0], e[1] - a[1]), at: [(a[0] + e[0]) / 2 - d[1] * off, (a[1] + e[1]) / 2 + d[0] * off] }];
  }
  if (cmd === "sketch.arc.center_point" && pts.length === 1) {
    // Out along the radius past the cursor, as the Sweep box is: on the radius it took the click meant for the start
    // (upstream 46438b14a, #12208).
    const d = dirOrX([e[0] - a[0], e[1] - a[1]]);
    return [{ value: Math.hypot(e[0] - a[0], e[1] - a[1]), at: [e[0] + d[0] * 2.5 * off, e[1] + d[1] * 2.5 * off] }];
  }
  if (cmd === "sketch.ellipse" && pts.length === 1) {
    const d = dirOrX([e[0] - a[0], e[1] - a[1]]);
    return [{ value: Math.hypot(e[0] - a[0], e[1] - a[1]), at: [(a[0] + e[0]) / 2 - d[1] * off, (a[1] + e[1]) / 2 + d[0] * off] }];
  }
  if (cmd === "sketch.ellipse" && pts.length === 2) {
    // The minor radius of the ellipse through the cursor, as the preview draws it; the box sits beyond the cursor, away
    // from the major axis (#2201).
    const u = dirOrX([a[0] - first[0], a[1] - first[1]]), d: P2 = [e[0] - first[0], e[1] - first[1]];
    const cross = u[0] * d[1] - u[1] * d[0], y = Math.abs(cross);
    const k = 1 - ((d[0] * u[0] + d[1] * u[1]) / Math.max(Math.hypot(a[0] - first[0], a[1] - first[1]), 1e-12)) ** 2;
    const r = k > 1e-12 ? y / Math.sqrt(k) : y;
    const side = sign(cross);
    return [{ value: r, at: [e[0] - u[1] * side * 2.5 * off, e[1] + u[0] * side * 2.5 * off] }];
  }
  if (cmd === "sketch.arc.center_point" && pts.length === 2) {
    // Signed: the arc runs the way the cursor went round (#6645).
    const sweep = centerArcSweep(first, a, e, arcTurn);
    // Out along the radius, clear of the cursor: a box on it would take the click meant for a point there (#2201).
    const d = dirOrX([e[0] - first[0], e[1] - first[1]]);
    return [{ value: sweep, at: [e[0] + d[0] * 2.5 * off, e[1] + d[1] * 2.5 * off] }];
  }
  return [];
}

/** A rounded rectangle's radius until one is typed: a fifth of the shorter side (upstream rounded_radius). */
export function roundedRadius(a: P2, e: P2): number {
  return Math.min(Math.abs(e[0] - a[0]), Math.abs(e[1] - a[1])) / 5;
}

/** Upstream's value box (sketch_dims.rs BOX), in screen pixels; src/ui/styles/viewport.css .valuebox has the same size. */
export const VALUE_BOX = { width: 76, height: 24 } as const;

/** Where a tool's value boxes may go (sketch_dims.rs Room, upstream 97b9e7c98 #18030): the viewport less what floats
 *  over it (the Sketch Palette, a docked dialog, the compass, the nav bar), so a box beside a panel stays in the open
 *  space next to its shape instead of under the panel. `obstacles` are those rectangles in viewport pixels. */
export interface Room {
  readonly width: number;
  readonly height: number;
  readonly obstacles?: readonly { readonly left: number; readonly top: number; readonly width: number; readonly height: number }[];
}

/** Whether a box of `size` at (x, y) lies in the room: inside the viewport and on no obstacle. */
export function roomFits(room: Room, x: number, y: number, size: { width: number; height: number } = VALUE_BOX): boolean {
  if (!(x >= 0 && y >= 0 && x + size.width <= room.width && y + size.height <= room.height)) return false;
  return !(room.obstacles ?? []).some((o) => x < o.left + o.width && x + size.width > o.left && y < o.top + o.height && y + size.height > o.top);
}

/** (x, y) when the box fits the room, else the nearest place of its size that does (beside the obstacle it lands on, or
 *  pushed into the viewport), else pushed into the viewport (sketch_dims.rs Room::clamp). */
export function roomClamp(room: Room, x: number, y: number, size: { width: number; height: number } = VALUE_BOX): { left: number; top: number } {
  const { width: w, height: h } = size;
  const inside = (cx: number, cy: number) => ({ left: Math.max(0, Math.min(room.width - w, cx)), top: Math.max(0, Math.min(room.height - h, cy)) });
  if (roomFits(room, x, y, size)) return { left: x, top: y };
  const tries = [inside(x, y)];
  for (const o of room.obstacles ?? []) tries.push(inside(o.left - w, y), inside(o.left + o.width, y), inside(x, o.top - h), inside(x, o.top + o.height));
  let best: { left: number; top: number; d: number } | null = null;
  for (const t of tries) {
    const d = Math.hypot(t.left - x, t.top - y);
    if (roomFits(room, t.left, t.top, size) && (!best || d < best.d)) best = { ...t, d };
  }
  return best ? { left: best.left, top: best.top } : inside(x, y);
}

/** A value box's top-left corner (screen pixels) for the place `at` it stands for. A drawing tool's box goes at
 *  at + (-34, -11) as sketch_dims.rs in_view places it: as it is when it fits in the room, else mirrored through the
 *  pointer (to the cursor's other side, still clear of it, #2201), else to the nearest place in the room. */
export function valueBoxAt(at: { x: number; y: number }, area: Room, pointer?: { x: number; y: number } | null): { left: number; top: number } {
  const { width: w, height: h } = VALUE_BOX;
  const fits = (x: number, y: number) => roomFits(area, x, y);
  const [x, y] = [at.x - 34, at.y - 11];
  let placed = roomClamp(area, x, y);
  if (fits(x, y)) placed = { left: x, top: y };
  else if (pointer) {
    const mx = 2 * pointer.x - (x + w / 2) - w / 2, my = 2 * pointer.y - (y + h / 2) - h / 2;
    if (fits(mx, my)) placed = { left: mx, top: my };
  }
  return offPointer(placed, pointer ?? null, (p) => fits(p.left, p.top));
}

/** The most a value box spans from its top left (sketch_dims.rs REACH): wider than the box, which grows with its value. */
const BOX_REACH = { width: 110, height: VALUE_BOX.height } as const;
/** The gap between the pointer and a box moved off it (POINTER_GAP). */
const POINTER_GAP = 12;

/** A box whose reach (grown by 2 px) holds the pointer moves beside it, right, left, below or above, the first that
 *  fits, keeping its other coordinate: there it took the click meant for the next point (sketch_dims.rs off_pointer,
 *  upstream 46438b14a, #12208). */
function offPointer(p: { left: number; top: number }, c: { x: number; y: number } | null, fits: (p: { left: number; top: number }) => boolean): { left: number; top: number } {
  if (!c || c.x < p.left - 2 || c.x > p.left + BOX_REACH.width + 2 || c.y < p.top - 2 || c.y > p.top + BOX_REACH.height + 2) return p;
  const tries = [{ left: c.x + POINTER_GAP, top: p.top }, { left: c.x - POINTER_GAP - BOX_REACH.width, top: p.top }, { left: p.left, top: c.y + POINTER_GAP }, { left: p.left, top: c.y - POINTER_GAP - BOX_REACH.height }];
  return tries.find(fits) ?? p;
}

/** The value boxes at `positions` with none covering another: a box that overlaps an earlier one moves 2 px below it, or
 *  above it when below leaves `area`; the first box of an overlap keeps its place, so the one that follows the cursor
 *  does not jump (sketch_dims.rs apart, upstream c6bd384a2, #10543). Upstream checks a moved box only against the boxes
 *  after the one it moved off, so it can land on one it had cleared; when that happens here it takes the nearest place
 *  2 px below or above an earlier box that fits and covers none, and keeps upstream's place when there is no such one. */
export function boxesApart(positions: readonly ({ left: number; top: number } | null)[], area: Room): ({ left: number; top: number } | null)[] {
  type Box = { left: number; top: number };
  const { width: w, height: h } = VALUE_BOX;
  const out = [...positions];
  const fits = (p: Box) => roomFits(area, p.left, p.top);
  const covers = (a: Box | null, b: Box) => a !== null && Math.abs(a.left - b.left) < w && Math.abs(a.top - b.top) < h;
  for (let j = 1; j < out.length; j++) {
    const was = out[j];
    if (!was) continue;
    for (let i = 0; i < j; i++) {
      const a = out[i], b = out[j]!;
      if (!a || !covers(a, b)) continue;
      const below = { left: b.left, top: a.top + h + 2 }, above = { left: b.left, top: a.top - h - 2 };
      out[j] = fits(below) || !fits(above) ? below : above;
    }
    const earlier = out.slice(0, j);
    const clear = (p: Box) => !earlier.some((a) => covers(a, p));
    if (clear(out[j]!)) continue;
    const slots = earlier.flatMap((a) => (a ? [{ left: was.left, top: a.top + h + 2 }, { left: was.left, top: a.top - h - 2 }] : []));
    const free = slots.filter((p) => fits(p) && clear(p)).sort((p, q) => Math.abs(p.top - was.top) - Math.abs(q.top - was.top))[0];
    if (free) out[j] = free;
  }
  return out;
}

/** The Dimension value box (the inline editor, `.dimeditor`): one widget for a new dimension's value and for editing a
 *  placed one (dim_view.rs edit_box). */
export const DIM_EDITOR = { width: 90, height: 22 } as const;
/** The gap a type-first box keeps from the pointer, so a click there reaches the sketch (dim_view.rs EDIT_GAP, #11057). */
export const EDIT_GAP = 30;
/** The room the box leaves at the view's right and bottom edges (EDIT_MARGIN). */
export const EDIT_MARGIN = 6;

/** Where the Dimension value box opens (dim_view.rs edit_anchor): beside the pointer `at` while its text follows the
 *  pointer (`live`), else over the text at `at` - (45, 11). Beside the pointer it keeps EDIT_GAP on at least one axis:
 *  below right, else below left, above right, above left; where no corner fits it keeps the gap below or above and slides
 *  sideways, else keeps it to one side and slides up or down. */
export function dimensionBoxAt(at: { x: number; y: number }, live: boolean, area: { width: number; height: number }, size: { width: number; height: number } = DIM_EDITOR): { left: number; top: number } {
  const { width: w, height: h } = size;
  const clampX = (x: number) => Math.max(0, Math.min(Math.max(0, area.width - w - EDIT_MARGIN), x));
  const clampY = (y: number) => Math.max(0, Math.min(Math.max(0, area.height - h - EDIT_MARGIN), y));
  if (!live) return { left: clampX(at.x - 45), top: clampY(at.y - 11) };
  const fitsX = (x: number) => x >= 0 && x + w <= area.width - EDIT_MARGIN;
  const fitsY = (y: number) => y >= 0 && y + h <= area.height - EDIT_MARGIN;
  const [right, left, below, above] = [at.x + EDIT_GAP, at.x - EDIT_GAP - w, at.y + EDIT_GAP, at.y - EDIT_GAP - h];
  for (const [x, y] of [[right, below], [left, below], [right, above], [left, above]] as const) if (fitsX(x) && fitsY(y)) return { left: x, top: y };
  const y = [below, above].find(fitsY);
  if (y !== undefined) return { left: clampX(right), top: y };
  const x = [right, left].find(fitsX);
  if (x !== undefined) return { left: x, top: clampY(below) };
  return { left: clampX(right), top: clampY(below) };
}

/** A box's live text for a value (mm, or radians for an angle). */
export function formatBox(b: DimBox, v: number): string {
  if (b.kind === "count") return String(Math.round(v));
  return b.kind === "angle" ? formatAngle((v * 180) / Math.PI) : formatBare(v);
}

/** The typed values that become the shape's dimensions, by role (sketch_dims.rs dimensions): mm, degrees for angles; a
 *  label's space is `_` in its role (Major radius: major_radius, upstream 80fb02f0b). */
export function dimensionsOf(boxes: readonly DimBox[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const b of boxes) {
    if (!b.locked || b.kind === "count" || b.kind === "param") continue;
    const v = b.kind === "angle" ? parseAngle(b.text) : parseLength(b.text);
    if (v !== null) out[b.label.toLowerCase().replace(/ /g, "_")] = v;
  }
  return out;
}

/** Invalid values stay in their box, so they can be corrected before the point is placed (sketch_dims.rs validate). */
export function validateBoxes(boxes: readonly DimBox[]): string | null {
  for (const b of boxes) {
    if (!b.locked) continue;
    if (b.kind === "count") {
      const n = boxNumber(b);
      if (n === null || !Number.isInteger(n) || n < 3 || n > MAX_POLYGON_SIDES) return `Sides: type a whole number from 3 to ${MAX_POLYGON_SIDES}`;
      continue;
    }
    const v = b.kind === "angle" ? parseAngle(b.text) : parseLength(b.text);
    if (v === null) return `${b.label}: type a ${b.kind === "angle" ? "number of degrees such as 30" : "length such as 20 or 20 mm"} ${unported().expressions}`;
    if (Math.abs(v) > MODEL_RANGE_MM) return `${b.label} must lie within the model's size limits (±${MODEL_RANGE_MM} mm)`;
    if (b.label === "Angle") continue;
    if (b.label === "Sweep") {
      if (Math.abs(v) > 1e-9 && Math.abs(v) < 360) continue;
      return "Sweep must lie strictly between -360 and 360 degrees, and cannot be zero";
    }
    if (!(v > MIN_TYPED_LENGTH)) return `${b.label} must be positive`;
  }
  return null;
}
