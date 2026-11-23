// Styled tooltips, as upstream's egui 0.36 shows them (egui containers/tooltip.rs, popup.rs; style.rs defaults; the
// shell NuoCAD ported, solidcraft e9b1a077, keeps them): a popup frame below the hovered widget, after the pointer has
// rested on it for 0.5 s, at once when another tooltip closed less than 0.2 s ago. Its text is the element's `title`, so
// every control keeps writing a plain title (and a page without this script keeps the browser's tooltip). A title whose
// second part follows a blank line is a tool's written help (command_help.rs tooltip, upstream #2758): the help shows
// in the weak colour, 300 px wide at most; other tooltips wrap at 500 px (tooltip_width).
// This file is the logic apart from the DOM; shell/Tooltips.tsx wires it to the page.

/** How long the pointer rests before the first tooltip shows (style.rs interaction.tooltip_delay). */
export const TOOLTIP_DELAY_MS = 500;
/** After a tooltip closed, one opens at once for this long (interaction.tooltip_grace_time). */
export const TOOLTIP_GRACE_MS = 200;
/** The gap between the widget and its tooltip (Tooltip::for_widget). */
export const TOOLTIP_GAP = 4;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A popup alignment (emath RectAlign): the point of the widget the popup hangs from, and the popup's own point placed
 *  there, as fractions of width and height (0 left/top, 1 right/bottom). */
interface Align {
  readonly parent: readonly [number, number];
  readonly child: readonly [number, number];
}

const A = (px: number, py: number, cx: number, cy: number): Align => ({ parent: [px, py], child: [cx, cy] });
/** BOTTOM_START first, then its symmetries (flip x, flip y, both), then MENU_ALIGNS (popup.rs get_best_align). */
const ALIGNS: readonly Align[] = [
  A(0, 1, 0, 0), // BOTTOM_START
  A(1, 1, 1, 0), // BOTTOM_END
  A(0, 0, 0, 1), // TOP_START
  A(1, 0, 1, 1), // TOP_END
  A(1, 1, 0, 1), // RIGHT_END
  A(1, 0, 0, 0), // RIGHT_START
  A(0, 1, 1, 1), // LEFT_END
  A(0, 0, 1, 0), // LEFT_START
  A(0.5, 0, 0.5, 1), // TOP
  A(1, 0.5, 0, 0.5), // RIGHT
  A(0.5, 1, 0.5, 0), // BOTTOM
  A(0, 0.5, 1, 0.5), // LEFT
];

const sign = (f: number) => (f === 0 ? -1 : f === 1 ? 1 : 0);

/** The popup's rect for one alignment (RectAlign::align_rect): the gap pushes it off the widget, and the edges of a
 *  corner alignment stay flush with the widget's. */
function alignRect(a: Align, anchor: Rect, w: number, h: number, gap: number): Rect {
  let gx = -sign(a.child[0]), gy = -sign(a.child[1]);
  if (a.parent[1] !== 0.5 && a.child[1] !== a.parent[1] && a.parent[0] === a.child[0]) gx = 0; // TOP_/BOTTOM_ START/END
  if (a.parent[0] !== 0.5 && a.child[0] !== a.parent[0] && a.parent[1] === a.child[1]) gy = 0; // LEFT_/RIGHT_ START/END
  const ax = anchor.x + a.parent[0] * anchor.w + gx * gap;
  const ay = anchor.y + a.parent[1] * anchor.h + gy * gap;
  return { x: ax - a.child[0] * w, y: ay - a.child[1] * h, w, h };
}

/** Where a `w` × `h` tooltip of the widget `anchor` goes in a `viewW` × `viewH` window: the first alignment it fits in
 *  (RectAlign::find_best_align), else the first, kept inside the window as an egui area is. */
export function placeTooltip(anchor: Rect, w: number, h: number, viewW: number, viewH: number, gap = TOOLTIP_GAP): { x: number; y: number } {
  for (const a of ALIGNS) {
    const r = alignRect(a, anchor, w, h, gap);
    if (r.x >= 0 && r.y >= 0 && r.x + w <= viewW && r.y + h <= viewH) return { x: r.x, y: r.y };
  }
  const r = alignRect(ALIGNS[0]!, anchor, w, h, gap);
  return { x: Math.max(0, Math.min(r.x, viewW - w)), y: Math.max(0, Math.min(r.y, viewH - h)) };
}

/** A tooltip's text cut into its tip and its written help (the part after the first blank line), if any. */
export function splitTooltip(text: string): { tip: string; help: string | null } {
  const at = text.indexOf("\n\n");
  return at < 0 ? { tip: text, help: null } : { tip: text.slice(0, at), help: text.slice(at + 2) };
}

/** When the tooltip of the widget under the pointer shows (Tooltip::should_show_tooltip): `now` in ms. The pointer must
 *  rest; once a tooltip shows, moving within its widget keeps it, and another widget's shows at once within the grace
 *  time of the last one closing. */
export class TooltipTimer<T> {
  /** The widget under the pointer that has a tooltip, and whether its tooltip shows. */
  hovered: T | null = null;
  shown = false;
  private restSince = 0;
  private closedAt = Number.NEGATIVE_INFINITY;

  /** The pointer moved to (or within) `target`; returns whether its tooltip shows now. */
  move(target: T | null, now: number): boolean {
    if (target !== this.hovered) {
      this.close(now);
      this.hovered = target;
      if (target !== null && now - this.closedAt < TOOLTIP_GRACE_MS) this.shown = true;
    }
    if (!this.shown) this.restSince = now;
    return this.shown;
  }

  /** Time passed with the pointer still; returns whether the tooltip shows now. */
  tick(now: number): boolean {
    if (this.hovered !== null && !this.shown && now - this.restSince >= TOOLTIP_DELAY_MS) this.shown = true;
    return this.shown;
  }

  /** How long until `tick` can show the tooltip (null when nothing waits). */
  wait(now: number): number | null {
    return this.hovered !== null && !this.shown ? Math.max(0, TOOLTIP_DELAY_MS - (now - this.restSince)) : null;
  }

  /** A press, a key, the wheel or the pointer leaving: the tooltip closes, and waits for the pointer to rest again. */
  interrupt(now: number): void {
    this.close(now);
    this.restSince = now;
  }

  private close(now: number): void {
    if (this.shown) this.closedAt = now;
    this.shown = false;
  }
}
