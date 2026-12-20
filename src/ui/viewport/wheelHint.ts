// The one-time question for a smooth-scrolling mouse wheel (ui-egui wheel_hint.rs, upstream 0efc31d7 #16464, read at
// b01cd951).
//
// Browsers expose no device identity, and a smooth wheel sends the small, evenly spaced vertical steps a two-finger
// swipe does, so the viewport pans where the user expects a zoom (gestures.ts). The default stays two-finger pan (what
// most browser users, on trackpads, want). When the first scrolls in the viewport look like a perfectly steady vertical
// wheel, a small notice (WheelHintNotice.tsx) asks once whether to make the wheel zoom (Preferences › Navigation › Scroll
// wheel in the browser, Always zoom), or never to ask again. Nothing here changes how the view moves until the user
// says so.
//
// The browser's own hints decide first (`hint`): a wheel that reports the legacy `wheelDeltaY` in multiples of 120 that
// are not `-3 × deltaY` is a notched wheel. A line-mode wheel and steps of at least 40 px already zoom, so they are
// never asked about. What is left is the step-timing check (`steady`).
//
// Upstream reads every wheel event on the window and keeps those over the viewport; NuoCAD feeds the viewport's own
// wheel handler, which a dialog over the view does not reach (Dialogs.tsx stops the event). Times are milliseconds here,
// seconds upstream.

import { create } from "zustand";
import { prefs, setPref } from "../prefs";

/** One wheel event as the viewport saw it. */
export interface WheelSample {
  /** `deltaMode` is lines or pages: a notched wheel, which zooms already. */
  readonly line: boolean;
  readonly deltaX: number;
  readonly deltaY: number;
  /** The legacy `wheelDeltaY`, when the browser has it (Chrome and Safari; Firefox does not). */
  readonly wheelDeltaY: number | null;
  /** No Ctrl, Shift, Alt or Meta held. */
  readonly bare: boolean;
  /** The event's own time (ms), not the frame's. */
  readonly time: number;
}

/** What the first scrolls look like: a steady vertical wheel, or anything else (a swipe, momentum, too irregular). */
export type Verdict = "wheel" | "swipe";

/** A step this large (px) zooms already; the same limit as gestures.ts's WHEEL_STEP_MIN. */
const NOTCH = 40;
/** Steps that make up the timing check. */
const STEPS = 4;
/** A gap this long (ms) between two events ends a scroll. */
const IDLE_MS = 100;
/** Scrolls looked at before giving up: a trackpad user is never asked. */
const MAX_SCROLLS = 3;
/** How long the notice stays when nobody points at it (ui-kit notices.rs OFFER_SECONDS). */
export const SHOW_MS = 30_000;

/** The sample of a DOM wheel event (wheel_samples.rs). Firefox reports a line-mode wheel in pixels to a page that reads
 *  a delta before `deltaMode`; React's synthetic event has read them by the time the viewport's handler runs, so there a
 *  Firefox wheel arrives in pixels, as it does in gestures.ts. */
export function sampleOf(e: WheelEvent): WheelSample {
  const line = e.deltaMode !== 0;
  const legacy = (e as WheelEvent & { wheelDeltaY?: unknown }).wheelDeltaY;
  return {
    line,
    deltaX: e.deltaX,
    deltaY: e.deltaY,
    wheelDeltaY: typeof legacy === "number" && Number.isFinite(legacy) ? legacy : null,
    bare: !(e.ctrlKey || e.shiftKey || e.altKey || e.metaKey),
    time: e.timeStamp,
  };
}

/** What the browser's hints say about a small pixel step, before any timing: a trackpad reports `wheelDeltaY` as
 *  `-3 × deltaY`; a notched wheel reports whole multiples of 120 that differ. */
export function hint(deltaY: number, wheelDeltaY: number | null): Verdict | null {
  if (wheelDeltaY === null) return null;
  const notched = wheelDeltaY !== 0 && wheelDeltaY % 120 === 0 && Math.abs(wheelDeltaY - -3 * deltaY) > 1e-6;
  return notched ? "wheel" : null;
}

/** The timing check over a scroll's first steps: same direction and within 10% of the first step's size, spaced 4 to
 *  40 ms apart within 20% of the first gap. */
function steady(steps: readonly (readonly [number, number])[]): boolean {
  const first = steps[0];
  if (!first) return false;
  const [t0, dy0] = first;
  let gap0: number | null = null;
  let last = t0;
  for (const [time, dy] of steps.slice(1)) {
    const gap = time - last;
    last = time;
    const ok = gap >= 4 && gap <= 40 && (gap0 === null || Math.abs(gap - gap0) <= gap0 * 0.2);
    gap0 ??= gap;
    if (!ok || Math.abs(dy - dy0) > Math.abs(dy0) * 0.1) return false;
  }
  return true;
}

/** Reads wheel samples and says once per scroll what it looks like, until it has seen MAX_SCROLLS swipes. */
export class Detector {
  private steps: [number, number][] = [];
  private last: number | null = null;
  /** This scroll has been judged; the rest of it (momentum) is ignored. */
  private judged = false;
  private swipes = 0;

  /** Whether it has seen enough swipes to stop looking. */
  gaveUp(): boolean {
    return this.swipes >= MAX_SCROLLS;
  }

  private endScroll(): void {
    if (this.steps.length && !this.judged) this.swipes++;
    this.steps = [];
    this.last = null;
    this.judged = false;
  }

  private swipe(): Verdict {
    this.judged = true;
    this.swipes++;
    return "swipe";
  }

  /** Notes one event; a verdict once per scroll, when it is judged. */
  observe(s: WheelSample): Verdict | null {
    if (!Number.isFinite(s.time) || this.gaveUp()) return null;
    if (this.last !== null && (s.time < this.last || s.time - this.last >= IDLE_MS)) {
      this.endScroll();
      if (this.gaveUp()) return null;
    }
    // Line-mode wheels, large steps, modifiers and sideways drift zoom or pan by their own rules: they say nothing about
    // a smooth wheel, and a scroll that has any is not steady.
    const small = !s.line && Number.isFinite(s.deltaY) && s.deltaY !== 0 && Math.abs(s.deltaY) < NOTCH;
    if (!small || !s.bare || s.deltaX !== 0) {
      if (!this.judged && this.steps.length) {
        this.last = s.time;
        return this.swipe();
      }
      this.last = this.judged ? s.time : null;
      return null;
    }
    this.last = s.time;
    if (this.judged) return null;
    const hinted = hint(s.deltaY, s.wheelDeltaY);
    if (hinted) {
      this.judged = true;
      return hinted;
    }
    // Events the browser delivers with one timestamp are one timing sample.
    if (this.steps.at(-1)?.[0] === s.time) return null;
    this.steps.push([s.time, s.deltaY]);
    if (!steady(this.steps)) return this.swipe();
    if (this.steps.length >= STEPS) {
      this.judged = true;
      return "wheel";
    }
    return null;
  }
}

/** The notice's state: a steady wheel was seen (`wanted`), and it timed out this run (`hidden`; nothing is saved, so it
 *  can come back on the next visit). */
export const useWheelHint = create<{ readonly wanted: boolean; readonly hidden: boolean }>()(() => ({ wanted: false, hidden: false }));

let detector = new Detector();

/** Whether the question may still be asked: Automatic is chosen and it was not dismissed. */
function askable(): boolean {
  const p = prefs();
  return p.browser_scroll_wheel === "automatic" && !p.browser_wheel_hint_dismissed;
}

/** Feeds one wheel event over the viewport (Viewport.tsx onWheel). */
export function feedWheelHint(sample: WheelSample): void {
  if (!askable() || useWheelHint.getState().wanted) return;
  if (detector.observe(sample) === "wheel") useWheelHint.setState({ wanted: true });
}

/** Whether the notice is up or waiting to be drawn. */
export function wheelHintPending(s: { readonly wanted: boolean; readonly hidden: boolean } = useWheelHint.getState()): boolean {
  return s.wanted && !s.hidden && askable();
}

/** What the notice's buttons do: Zoom sets the wheel to Always zoom; Dismiss (the second button and the close) never
 *  asks again. Both are saved with the preferences. */
export type WheelHintAction = "zoom" | "dismiss";

/** The user took `action`. */
export function actOnWheelHint(action: WheelHintAction): void {
  if (!wheelHintPending()) return;
  if (action === "zoom") setPref("browser_scroll_wheel", "always_zoom");
  else setPref("browser_wheel_hint_dismissed", true);
  resetWheelHint();
}

/** The notice went by itself (SHOW_MS with no pointer on it): gone for this run only. */
export function hideWheelHint(): void {
  useWheelHint.setState({ hidden: true });
}

/** Starts over, as a new page would (after an answer, and for tests). */
export function resetWheelHint(): void {
  detector = new Detector();
  useWheelHint.setState({ wanted: false, hidden: false });
}
