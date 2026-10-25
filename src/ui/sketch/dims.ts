// Inline dimensions while drawing, ported from ui-egui sketch_dims.rs: once a shape's first point is down, value boxes
// (line Length and Angle, rectangle Width and Height, circle Diameter, centre-arc Radius then Sweep) sit next to what
// they measure and follow the cursor. A typed box is locked: its value stops following and decides where the next
// point goes; on the shape's last point the locked values become driving dimensions (sketch.draw.dimensioned). Values
// are numbers in mm and degrees (expressions are not ported yet).

import { MODEL_RANGE_MM } from "../../ops/cadops";
import { MIN_TYPED_LENGTH } from "../../ops/sketchops";
import type { P2 } from "./geom";
import { formatAngle, formatBare, parseAngle, parseLength } from "./snap";

export interface DimBox {
  readonly label: "Length" | "Angle" | "Width" | "Height" | "Diameter" | "Radius" | "Sweep";
  readonly kind: "length" | "angle";
  /** What the box shows: the live value while not locked. */
  readonly text: string;
  /** Typed by the user: the value no longer follows the cursor. */
  readonly locked: boolean;
}

const box = (label: DimBox["label"], kind: DimBox["kind"]): DimBox => ({ label, kind, text: "", locked: false });

/** The boxes a tool shows after `n` points (sketch_dims.rs boxes_for). */
export function boxesFor(cmd: string, n: number): DimBox[] {
  if (cmd === "sketch.line" && n >= 1) return [box("Length", "length"), box("Angle", "angle")];
  if (cmd === "sketch.rectangle.two_point" && n === 1) return [box("Width", "length"), box("Height", "length")];
  if (cmd === "sketch.circle.center" && n === 1) return [box("Diameter", "length")];
  if (cmd === "sketch.arc.center_point" && n === 1) return [box("Radius", "length")];
  if (cmd === "sketch.arc.center_point" && n === 2) return [box("Sweep", "angle")];
  return [];
}

/** A locked box's value: mm, or radians for an angle. */
export function lockedValue(boxes: readonly DimBox[], label: DimBox["label"]): number | null {
  const b = boxes.find((x) => x.label === label && x.locked);
  if (!b) return null;
  const v = b.kind === "angle" ? parseAngle(b.text) : parseLength(b.text);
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
  if (cmd === "sketch.rectangle.two_point" && pts.length === 1) {
    const w = lk("Width"), hh = lk("Height");
    return [a[0] + (w === null ? v[0] : w * sign(v[0])), a[1] + (hh === null ? v[1] : hh * sign(v[1]))];
  }
  if (cmd === "sketch.circle.center" && pts.length === 1) {
    const d = dirOrX(v), dia = lk("Diameter");
    const r = dia === null ? Math.hypot(v[0], v[1]) : dia / 2;
    return [a[0] + d[0] * r, a[1] + d[1] * r];
  }
  if (cmd === "sketch.arc.center_point" && pts.length === 1) {
    const d = dirOrX(v), r = lk("Radius") ?? Math.hypot(v[0], v[1]);
    return [a[0] + d[0] * r, a[1] + d[1] * r];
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
export function placed(cmd: string, pts: readonly P2[], boxes: readonly DimBox[], hover: { pos: P2; ref?: string }): { pos: P2; ref?: string } {
  if (boxes.some((b) => b.locked) || (cmd === "sketch.line" && hover.ref === undefined)) return { pos: effective(cmd, pts, boxes, hover.pos) };
  return hover;
}

/** The value each box shows while it follows the cursor, and where it sits (sketch coordinates), for the next point
 *  at `e`; `px` is the size of a screen pixel in sketch units (sketch_dims.rs live). */
export function live(cmd: string, pts: readonly P2[], e: P2, px: number): { value: number; at: P2 }[] {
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
  if (cmd === "sketch.arc.center_point" && pts.length === 1) return [{ value: Math.hypot(e[0] - a[0], e[1] - a[1]), at: [(a[0] + e[0]) / 2, (a[1] + e[1]) / 2] }];
  if (cmd === "sketch.arc.center_point" && pts.length === 2) {
    const a0 = Math.atan2(a[1] - first[1], a[0] - first[0]);
    const sweep = (((Math.atan2(e[1] - first[1], e[0] - first[0]) - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    // Out along the radius, clear of the cursor: a box on it would take the click meant for a point there (#2201).
    const d = dirOrX([e[0] - first[0], e[1] - first[1]]);
    return [{ value: sweep, at: [e[0] + d[0] * 2.5 * off, e[1] + d[1] * 2.5 * off] }];
  }
  return [];
}

/** Upstream's value box (sketch_dims.rs BOX), in screen pixels; styles.css .valuebox has the same size. */
export const VALUE_BOX = { width: 76, height: 24 } as const;

/** A value box's top-left corner (screen pixels) for the place `at` it stands for. A drawing tool's box goes at
 *  at + (-34, -11) as sketch_dims.rs in_view places it: as it is when it fits in the drawing area, else mirrored through
 *  the pointer (to the cursor's other side, still clear of it, #2201), else pushed inside. The Dimension tool's
 *  type-first box goes `beside` its text at +(18, 10), clear of the pointer so a click still reaches the sketch
 *  (dim_view.rs edit_box), and, where upstream only clamps it, on the pointer's other side first near an edge, so it
 *  never covers the pointer. */
export function valueBoxAt(at: { x: number; y: number }, beside: boolean, area: { width: number; height: number }, pointer?: { x: number; y: number } | null): { left: number; top: number } {
  const { width: w, height: h } = VALUE_BOX;
  const clamp = (x: number, y: number) => ({ left: Math.max(0, Math.min(area.width - w, x)), top: Math.max(0, Math.min(area.height - h, y)) });
  if (beside) {
    const x = at.x + 18 + w > area.width ? at.x - 18 - w : at.x + 18;
    const y = at.y + 10 + h > area.height ? at.y - 10 - h : at.y + 10;
    return clamp(x, y);
  }
  const fits = (x: number, y: number) => x >= 0 && y >= 0 && x + w <= area.width && y + h <= area.height;
  const [x, y] = [at.x - 34, at.y - 11];
  if (fits(x, y)) return { left: x, top: y };
  if (pointer) {
    const mx = 2 * pointer.x - (x + w / 2) - w / 2, my = 2 * pointer.y - (y + h / 2) - h / 2;
    if (fits(mx, my)) return { left: mx, top: my };
  }
  return clamp(x, y);
}

/** A box's live text for a value (mm, or radians for an angle). */
export function formatBox(b: DimBox, v: number): string {
  return b.kind === "angle" ? formatAngle((v * 180) / Math.PI) : formatBare(v);
}

/** The typed values that become the shape's dimensions, by role (sketch_dims.rs dimensions): mm, degrees for angles. */
export function dimensionsOf(boxes: readonly DimBox[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const b of boxes) {
    if (!b.locked) continue;
    const v = b.kind === "angle" ? parseAngle(b.text) : parseLength(b.text);
    if (v !== null) out[b.label.toLowerCase()] = v;
  }
  return out;
}

/** Invalid values stay in their box, so they can be corrected before the point is placed (sketch_dims.rs validate). */
export function validateBoxes(boxes: readonly DimBox[]): string | null {
  for (const b of boxes) {
    if (!b.locked) continue;
    const v = b.kind === "angle" ? parseAngle(b.text) : parseLength(b.text);
    if (v === null) return `${b.label}: type a ${b.kind === "angle" ? "number of degrees such as 30" : "length such as 20 or 20 mm"} (expressions are not ported yet)`;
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
