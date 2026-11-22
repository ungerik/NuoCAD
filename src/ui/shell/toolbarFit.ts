// How the toolbar's panels share a window too narrow for every button (ui-egui toolbar.rs fit, shrink, Plan, Fit at
// solidcraft e9b1a077, #2108): labelled buttons narrow and lose their labels, then panels hand their last buttons to
// their drop-down one at a time down to one button (collapsed: one button that opens the drop-down), and finally the
// last panels go into a "»" menu. Every step frees at most one button's width, so the toolbar never leaves more than a
// button of blank space while something is hidden, and the result depends only on the room (it never flickers).
// Upstream read at solidcraft e9b1a077 (ATTRIBUTION.md).

/** How a panel is drawn (toolbar.rs Fit). */
export type Fit = "buttons" | "collapsed" | "more";

/** One panel as `fit` sees it: how many buttons it has, and whether they carry a label (Sketch > Create). */
export interface PanelSize {
  readonly buttons: number;
  readonly labelled: boolean;
}

/** Where `fit` put a panel: how many of its first buttons it draws, and at which stride. */
export interface Plan {
  fit: Fit;
  shown: number;
  stride: number;
}

/** An icon button's stride (its 38 px and a 2 px gap). */
export const STRIDE = 40;
/** A labelled button's stride with its whole label. */
export const LABELLED_STRIDE = 68;
/** Below this stride a labelled button drops its label and shows its icon only. */
export const LABEL_MIN_STRIDE = 50;
/** The narrowest a panel gets beside its 8 px of margins, so its label stays readable. */
const PANEL_MIN = 64;
/** A collapsed panel's width: one button's panel. */
export const COLLAPSED_WIDTH = PANEL_MIN + 8;
/** The gap after each panel (its separator). */
export const PANEL_GAP = 2;
/** The "»" button's room at the end of the panels, kept only while some panel is in it. */
export const MORE_ROOM = 40;
/** Where the panels start on the toolbar, and the margin they keep from its right end (toolbar.rs: px, right - 4). */
export const PANELS_LEFT = 112;
export const PANELS_RIGHT_MARGIN = 4;

/** The panel's width on the toolbar (0 in the "»" menu). */
export function planWidth(p: Plan): number {
  if (p.fit === "more") return 0;
  if (p.fit === "collapsed") return COLLAPSED_WIDTH;
  return Math.max(Math.max(p.shown, 1) * p.stride, PANEL_MIN) + 8;
}

/** Whether labelled buttons show their label (shortened below LABELLED_STRIDE). */
export function planLabels(p: Plan): boolean {
  return p.stride >= LABEL_MIN_STRIDE;
}

/** The room the plans take (each panel and its separator). */
export function used(plans: readonly Plan[]): number {
  return plans.filter((p) => p.fit !== "more").reduce((sum, p) => sum + planWidth(p) + PANEL_GAP, 0);
}

/** Fits `panels` into `room` px, giving up as little as it takes, one small step at a time. */
export function fit(panels: readonly PanelSize[], room: number): Plan[] {
  const r = Number.isFinite(room) ? room : 0;
  const all = shrink(panels, r);
  if (all) return all;
  // The last panels into the "»" menu (which takes its own room), as few as it takes.
  for (let kept = panels.length - 1; kept >= 0; kept--) {
    const plans = shrink(panels.slice(0, kept), r - MORE_ROOM);
    if (plans) return [...plans, ...panels.slice(kept).map((): Plan => ({ fit: "more", shown: 0, stride: STRIDE }))];
  }
  return panels.map(() => ({ fit: "more", shown: 0, stride: STRIDE }));
}

/** Every panel on the toolbar, or null when even one button each does not fit. */
function shrink(panels: readonly PanelSize[], room: number): Plan[] | null {
  const plans: Plan[] = panels.map((p) => ({ fit: "buttons", shown: p.buttons, stride: p.labelled ? LABELLED_STRIDE : STRIDE }));
  if (used(plans) <= room) return plans;
  // 1. Labelled buttons narrow together, to the widest whole-pixel stride that fits (icons only at worst).
  for (let stride = LABELLED_STRIDE - 1; stride >= STRIDE; stride--) {
    plans.forEach((p, i) => {
      if (panels[i]!.labelled) p.stride = stride;
    });
    if (used(plans) <= room) return plans;
  }
  // 2. One button at a time into the drop-downs: from the panel showing the most (the rightmost of equals), down to one
  //    button each.
  while (used(plans) > room) {
    let pick = -1;
    plans.forEach((p, i) => {
      if (p.fit === "buttons" && p.shown > 1 && (pick < 0 || p.shown >= plans[pick]!.shown)) pick = i;
    });
    if (pick < 0) return null;
    const p = plans[pick]!;
    p.shown -= 1;
    if (p.shown === 1) p.fit = "collapsed";
  }
  return plans;
}
