// Sketch-point snapping, ported from ui-egui viewport.rs:2281-2308 and sketch_tools.rs:316-417 (the parts the ported
// tools use): an existing point within 8 px, then — unless Ctrl/Cmd or Alt suppresses snapping — a line midpoint
// within 7 px (Shift: midpoints only, capture × 1.5), then the grid at minor/10.

export type P2 = readonly [number, number];

export interface SnapInput {
  /** Cursor on the sketch plane, sketch coordinates. */
  readonly cursor: P2;
  /** mm per screen pixel. */
  readonly px: number;
  readonly points: readonly { readonly id: string; readonly pos: P2 }[];
  readonly lines: readonly { readonly id: string; readonly a: P2; readonly b: P2 }[];
  /** Grid minor step (mm). */
  readonly minor: number;
  readonly snapOn: boolean;
  /** Ctrl/Cmd or Alt held: no snapping at all (prefs.rs:509 default CTRL_ALT). */
  readonly suppress: boolean;
  /** Shift held: midpoints only (tool_modifiers.rs:346-363). */
  readonly midpointsOnly: boolean;
}

export interface Snapped {
  readonly pos: P2;
  /** The snapped feature's label as the glyph shows it ("Pt", "Mid"), or null for grid and free points. */
  readonly label: string | null;
  readonly pointId?: string;
}

const POINT_PX = 8;
const MID_PX = 7;

export function snapPoint(s: SnapInput): Snapped {
  const d = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  if (!s.midpointsOnly) {
    let best: { id: string; pos: P2; dist: number } | null = null;
    for (const p of s.points) {
      const dist = d(p.pos, s.cursor);
      if (dist <= POINT_PX * s.px && (!best || dist < best.dist)) best = { id: p.id, pos: p.pos, dist };
    }
    if (best) return { pos: best.pos, label: "Pt", pointId: best.id };
  }
  if (s.suppress) return { pos: s.cursor, label: null };
  const midTol = MID_PX * s.px * (s.midpointsOnly ? 1.5 : 1);
  for (const l of s.lines) {
    const mid: P2 = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2];
    if (d(mid, s.cursor) <= midTol) return { pos: mid, label: "Mid" };
  }
  if (!s.snapOn) return { pos: s.cursor, label: null };
  // Divide by the inverse step: 33 / 10 is exactly 3.3, while 33 × 0.1 is not, and snapped values land in the log.
  const inv = 10 / s.minor;
  return { pos: [Math.round(s.cursor[0] * inv) / inv, Math.round(s.cursor[1] * inv) / inv], label: null };
}

/** A length typed into a value box or dialog field: a number with an optional "mm". Expressions are not ported yet. */
export function parseLength(text: string): number | null {
  const m = /^\s*([-+]?(?:\d+[.,]?\d*|[.,]\d+)(?:e[-+]?\d+)?)\s*(mm)?\s*$/i.exec(text);
  if (!m) return null;
  const v = Number(m[1]!.replace(",", "."));
  return Number.isFinite(v) ? v : null;
}

/** Lengths written by the UI: up to 3 decimals, trailing zeros trimmed, " mm" (canvas.rs:364-368 format_len). */
export function formatLength(v: number): string {
  return `${Number(v.toFixed(3))} mm`;
}
