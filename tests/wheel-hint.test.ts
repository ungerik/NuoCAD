// @vitest-environment happy-dom
// Scroll wheel in the browser (upstream 0efc31d7 #16464, read at b01cd951): the smooth-wheel detector
// (src/ui/viewport/wheelHint.ts, wheel_hint.rs's tests with times in ms), the Always zoom routing (gestures.ts,
// navigation.rs web_always_zoom_makes_small_bare_steps_zoom_and_keeps_shift_panning), the setting as stored
// (prefs.rs browser_scroll_wheel_roundtrips_validates_and_resets), and the notice as a person meets it
// (WheelHintNotice.tsx).

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configurePrefsStorage, DEFAULT_PREFS, parseStored, prefs, resetPage, setPref, storedText, usePrefs } from "../src/ui/prefs.js";
import { PAGES } from "../src/ui/dialogs/prefsPages.js";
import { wheelAction } from "../src/ui/viewport/gestures.js";
import { actOnWheelHint, Detector, feedWheelHint, hint, resetWheelHint, sampleOf, SHOW_MS, wheelHintPending, type Verdict, type WheelSample } from "../src/ui/viewport/wheelHint.js";
import { WheelHintNotice } from "../src/ui/viewport/WheelHintNotice.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A bare vertical pixel step at `time` ms, with the `wheelDeltaY` a trackpad reports (-3 × deltaY). */
function step(time: number, dy: number): WheelSample {
  return { line: false, deltaX: 0, deltaY: dy, wheelDeltaY: -3 * dy, bare: true, time };
}

function run(samples: Iterable<WheelSample>): Verdict[] {
  const d = new Detector();
  return [...samples].map((s) => d.observe(s)).filter((v): v is Verdict => v !== null);
}

const range = (n: number) => [...Array(n).keys()];

beforeEach(() => {
  configurePrefsStorage({ storage: null });
  usePrefs.setState(parseStored(null));
  resetWheelHint();
});

describe("the smooth-wheel detector", () => {
  // Value: protects=upstream #16464's timing rule: four same-size vertical steps 4–40 ms apart look like a wheel, once
  // per scroll; fails_when=three steps are judged, or a steady scroll is asked about twice; why_new=the port of #16464;
  // seam=Detector.observe.
  it("takes four steady vertical steps for a wheel, once", () => {
    for (const dy of [3, -7.5, 20]) expect(run(range(10).map((i) => step(i * 16, dy))), String(dy)).toEqual(["wheel"]);
    expect(run(range(3).map((i) => step(i * 16, 3)))).toEqual([]);
  });

  // Value: protects=the browser's hint: a wheelDeltaY in multiples of 120 that is not -3 × deltaY is a notched wheel,
  // judged at its first step; fails_when=a trackpad's -3 × deltaY counts as a wheel; seam=hint.
  it("lets the browser's wheelDeltaY decide before the timing", () => {
    expect(hint(3, -120)).toBe("wheel");
    expect(hint(3, -9)).toBeNull(); // -3 × deltaY: what a trackpad reports
    expect(hint(40, -120)).toBeNull(); // 120 = -3 × -40 cannot tell
    expect(hint(3, null)).toBeNull();
    expect(run([{ ...step(0, 3), wheelDeltaY: -120 }])).toEqual(["wheel"]);
  });

  // Value: protects=trackpad users are never asked: drifting or unevenly spaced steps, a sideways or modified step are
  // swipes, and after three swipes it stops looking; fails_when=a trackpad swipe or its momentum asks; seam=Detector.
  it("calls trackpad streams swipes and gives up after three", () => {
    const drifting: [number, number][] = [[0, 8], [16, 8], [32, 6], [55, 3], [83, 1]];
    const uneven: [number, number][] = [[0, 8], [16, 8], [45, 8], [70, 4]];
    for (const stream of [drifting, uneven]) expect(run(stream.map(([t, dy]) => step(t, dy)))).toEqual(["swipe"]);
    expect(run([step(0, 3), { ...step(16, 3), deltaX: 0.1 }])).toEqual(["swipe"]);
    expect(run([step(0, 3), { ...step(16, 3), bare: false }])).toEqual(["swipe"]);
    const d = new Detector();
    for (const scroll of range(3)) {
      const base = scroll * 1000;
      expect(d.observe(step(base, 8))).toBeNull();
      expect(d.observe(step(base + 16, 2))).toBe("swipe");
    }
    expect(d.observe(step(5000, 8))).toBeNull();
    expect(d.gaveUp()).toBe(true);
    expect(range(8).every((i) => d.observe(step(6000 + i * 16, 3)) === null)).toBe(true);
  });

  // Value: protects=what already zooms (line mode, 100 px notches) is never asked about, events sharing a timestamp
  // count once, and bad times or zero steps say nothing; fails_when=a notched wheel is offered zoom it has; seam=Detector.
  it("says nothing of notches, line steps, batched events and bad times", () => {
    expect(run([{ ...step(0, 3), line: true }, step(0, 100)])).toEqual([]);
    expect(run(range(8).map((i) => step(Math.floor(i / 2) * 16, 3)))).toEqual(["wheel"]);
    for (const time of [NaN, Infinity]) expect(run([{ ...step(0, 3), time }])).toEqual([]);
    expect(run(range(8).map((i) => step(i * 16, 0)))).toEqual([]);
  });

  // Value: protects=upstream's 4–40 ms window between steps (seconds there, ms here); fails_when=the bound is dropped or
  // left in seconds, so a slow, even trackpad swipe asks; why_new=the other streams fail on drift or jitter, never on the
  // window itself; seam=Detector.
  it("calls evenly spaced steps outside 4–40 ms apart swipes", () => {
    expect(run(range(6).map((i) => step(i * 50, 3)))).toEqual(["swipe"]);
    expect(run(range(6).map((i) => step(i * 2, 3)))).toEqual(["swipe"]);
    expect(run(range(6).map((i) => step(i * 39, 3)))).toEqual(["wheel"]);
  });

  // Value: protects=time running backwards (a clock jump, events out of order) starts a new scroll rather than ending
  // this one as a swipe; fails_when=the backwards check is dropped and the negative gap judges a wheel a swipe; why_new=only
  // forward pauses are tested; seam=Detector.
  it("starts a new scroll when time runs backwards", () => {
    const d = new Detector();
    expect([d.observe(step(1000, 3)), d.observe(step(1016, 3))]).toEqual([null, null]);
    expect(range(6).map((i) => d.observe(step(i * 16, 3))).filter((v) => v !== null)).toEqual(["wheel"]);
  });

  // Value: protects=a short scroll that ends before it is judged uses up one of the three looks, so a trackpad user's
  // flicks never lead to the question; fails_when=endScroll stops counting unjudged scrolls; why_new=only judged swipes
  // are counted in the other tests; seam=Detector.
  it("counts short unjudged scrolls toward giving up", () => {
    const d = new Detector();
    for (const scroll of range(3)) for (const i of range(2)) expect(d.observe(step(scroll * 1000 + i * 16, 3))).toBeNull();
    expect(range(6).map((i) => d.observe(step(5000 + i * 16, 3))).filter((v) => v !== null)).toEqual([]);
    expect(d.gaveUp()).toBe(true);
  });

  // Value: protects=a pause of 100 ms or more ends a scroll and the next is judged afresh; seam=Detector.
  it("judges a new scroll after a pause again", () => {
    expect(run([...range(6).map((i) => step(i * 16, 3)), ...range(6).map((i) => step(1000 + i * 16, 3))])).toEqual(["wheel", "wheel"]);
  });

  // Value: protects=the sample of a DOM event: deltaMode, the legacy wheelDeltaY when the browser has one, the modifiers
  // and the event's time; fails_when=Firefox's missing wheelDeltaY reads as 0 or a held key as bare; seam=sampleOf.
  it("reads a DOM wheel event", () => {
    const e = new WheelEvent("wheel", { deltaY: 4, deltaMode: 0 });
    // happy-dom's WheelEvent takes no modifiers and has no wheelDeltaY: set them as Chrome's event has them.
    Object.defineProperties(e, { wheelDeltaY: { value: -120 }, shiftKey: { value: true } });
    expect(sampleOf(e)).toMatchObject({ line: false, deltaX: 0, deltaY: 4, wheelDeltaY: -120, bare: false });
    expect(sampleOf(new WheelEvent("wheel", { deltaY: 3, deltaMode: 1 }))).toMatchObject({ line: true, wheelDeltaY: null, bare: true });
  });
});

describe("Scroll wheel in the browser", () => {
  const ev = (dy: number, mods: { shift?: boolean; alt?: boolean; ctrl?: boolean } = {}) => ({ deltaMode: 0, deltaX: 0, deltaY: dy, ctrlKey: mods.ctrl ?? false, shiftKey: mods.shift ?? false, metaKey: false, altKey: mods.alt ?? false });

  // Value: protects=upstream #16464's routing: Always zoom makes every bare vertical step a notch (a smooth wheel
  // zooms), Shift still orbits and Alt still pans; Automatic and Always pan keep a small step a swipe; fails_when=Always
  // zoom pans a smooth wheel, or takes Shift's orbit away; seam=wheelAction's mode.
  it("zooms every bare vertical step on Always zoom, and keeps the modifiers' swipes", () => {
    const cases: [Parameters<typeof wheelAction>[2], Parameters<typeof ev>[1], string][] = [
      ["always_zoom", {}, "zoom"],
      ["always_zoom", { shift: true }, "orbit"],
      ["always_zoom", { alt: true }, "pan"],
      ["automatic", {}, "pan"],
      ["always_pan", {}, "pan"],
    ];
    cases.forEach(([mode, mods, action], i) => {
      for (const t of range(4)) expect(wheelAction(ev(3, mods), 10_000 * (i + 1) + t * 16, mode), `${mode} ${JSON.stringify(mods)}`).toBe(action);
    });
    expect(wheelAction({ ...ev(3), deltaX: 2 }, 90_000, "always_zoom")).toBe("pan"); // a sideways step is a swipe
  });

  // Value: protects=on Always zoom only a fresh bare step is a notch: a two-finger pan goes on panning when Alt is let go
  // mid-swipe, and zooms again after the 100 ms pause; Cmd pans; fails_when=Always zoom skips the swipe-under-way check;
  // why_new=the other cases all start at a fresh time; seam=wheelAction.
  it("keeps a swipe under way a swipe on Always zoom", () => {
    expect(wheelAction(ev(3, { alt: true }), 200_000, "always_zoom")).toBe("pan");
    expect(wheelAction(ev(3), 200_016, "always_zoom")).toBe("pan");
    expect(wheelAction(ev(3), 200_600, "always_zoom")).toBe("zoom");
    expect(wheelAction({ ...ev(3), metaKey: true }, 300_000, "always_zoom")).toBe("pan");
  });

  // Value: protects=the stored setting: upstream's key and values, Automatic by default, an unknown value falling back
  // to it, and Restore page defaults on Navigation resetting both fields; fails_when=a stored choice is lost or a newer
  // value breaks the read; seam=FIELDS and the Navigation page.
  it("is stored under upstream's key, and Navigation's defaults reset it", () => {
    expect(DEFAULT_PREFS.browser_scroll_wheel).toBe("automatic");
    expect(DEFAULT_PREFS.browser_wheel_hint_dismissed).toBe(false);
    setPref("browser_scroll_wheel", "always_zoom");
    setPref("browser_wheel_hint_dismissed", true);
    const text = storedText(usePrefs.getState());
    expect(JSON.parse(text).preferences).toMatchObject({ browser_scroll_wheel: "always_zoom", browser_wheel_hint_dismissed: true });
    expect(parseStored(text).prefs.browser_scroll_wheel).toBe("always_zoom");
    for (const bad of ["future", "", 42, null]) expect(parseStored(JSON.stringify({ preferences: { browser_scroll_wheel: bad } })).prefs.browser_scroll_wheel).toBe("automatic");
    resetPage("Navigation");
    expect(prefs()).toMatchObject({ browser_scroll_wheel: "automatic", browser_wheel_hint_dismissed: false });
    const row = PAGES.find((p) => p.id === "Navigation")!.sections.flatMap((s) => s.rows).find((r) => "setting" in r && r.setting === "browser_scroll_wheel");
    expect(row?.kind === "choice" && row.options.map((o) => o.label)).toEqual(["Automatic", "Always zoom", "Always pan"]);
  });
});

describe("the smooth-wheel notice", () => {
  let el: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  const steady = () => range(6).forEach((i) => feedWheelHint(step(i * 16, 3)));
  const notice = () => el.querySelector(".wheel-hint");
  const button = (label: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label || b.getAttribute("aria-label") === label)!;

  beforeEach(() => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    el = document.body.appendChild(document.createElement("div"));
    root = createRoot(el);
    act(() => root.render(createElement(WheelHintNotice)));
  });
  afterEach(() => {
    act(() => root.unmount());
    el.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Value: protects=upstream's the_notice_asks_once_then_zoom_or_dismiss_is_saved: a steady wheel brings the notice with
  // the setting still Automatic; Make the wheel zoom sets Always zoom, and it is not asked again; fails_when=the
  // detector changes the routing by itself, or the notice comes back after the answer; seam=feedWheelHint, the buttons.
  it("asks once, and Make the wheel zoom sets Always zoom", () => {
    expect(notice()).toBeNull();
    act(steady);
    expect(notice()?.textContent).toContain("Using a mouse with a smooth-scroll wheel?");
    expect(prefs().browser_scroll_wheel).toBe("automatic");
    act(() => button("Make the wheel zoom").click());
    expect(notice()).toBeNull();
    expect(prefs()).toMatchObject({ browser_scroll_wheel: "always_zoom", browser_wheel_hint_dismissed: false });
    act(() => range(6).forEach((i) => feedWheelHint(step(5000 + i * 16, 3))));
    expect(wheelHintPending()).toBe(false);
  });

  // Value: protects=Don't ask again and the close both save the dismissal and keep Automatic; fails_when=the close only
  // hides it for this run, or dismissing changes the routing; seam=the buttons.
  it("never asks again after Don't ask again or the close", () => {
    for (const label of ["Don't ask again", "Close"]) {
      setPref("browser_wheel_hint_dismissed", false);
      resetWheelHint();
      act(steady);
      act(() => button(label).click());
      expect(notice(), label).toBeNull();
      expect(prefs(), label).toMatchObject({ browser_scroll_wheel: "automatic", browser_wheel_hint_dismissed: true });
      act(() => range(6).forEach((i) => feedWheelHint(step(5000 + i * 16, 3))));
      expect(wheelHintPending(), label).toBe(false);
    }
  });

  // Value: protects=a notice nobody answers goes after 30 s for this run only, nothing saved, and the pointer on it
  // holds it, the 30 s starting again when the pointer leaves; fails_when=it stays for ever, saves a dismissal, or goes
  // from under the pointer; seam=the notice's timer.
  it("goes by itself after 30 s unless the pointer is on it", () => {
    vi.useFakeTimers();
    act(steady);
    act(() => void vi.advanceTimersByTime(SHOW_MS - 1000));
    expect(notice()).not.toBeNull();
    act(() => void notice()!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    act(() => void vi.advanceTimersByTime(SHOW_MS * 2));
    expect(notice()).not.toBeNull();
    act(() => void notice()!.dispatchEvent(new PointerEvent("pointerout", { bubbles: true })));
    act(() => void vi.advanceTimersByTime(SHOW_MS - 1000));
    expect(notice()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(1000));
    expect(notice()).toBeNull();
    expect(prefs().browser_wheel_hint_dismissed).toBe(false);
    // Time with the window away counts (upstream's due keeps since): a notice whose 30 s ran out meanwhile stays gone.
    act(() => (resetWheelHint(), range(6).forEach((i) => feedWheelHint(step(60_000 + i * 16, 3)))));
    expect(notice()).not.toBeNull();
    act(() => void dispatchEvent(new Event("blur")));
    expect(notice()).toBeNull();
    act(() => void vi.advanceTimersByTime(SHOW_MS));
    act(() => void dispatchEvent(new Event("focus")));
    act(() => void vi.advanceTimersByTime(0));
    expect(notice()).toBeNull();
    expect(wheelHintPending()).toBe(false);
    // Asked again later in the same visit (Restore page defaults after an answer), it counts a fresh 30 s.
    act(() => (resetWheelHint(), range(6).forEach((i) => feedWheelHint(step(90_000 + i * 16, 3)))));
    act(() => void vi.advanceTimersByTime(SHOW_MS - 1000));
    expect(notice()).not.toBeNull();
  });

  // Value: protects=time with the window away counts but does not reset: back before its 30 s ran out, the notice shows
  // for the time it had left; fails_when=focus restarts the 30 s or never draws it again; why_new=only the case where the
  // 30 s ran out while away is tested; seam=the notice's timer.
  it("comes back on refocus with the time it had left", () => {
    vi.useFakeTimers();
    act(steady);
    act(() => void vi.advanceTimersByTime(10_000));
    act(() => void dispatchEvent(new Event("blur")));
    expect(notice()).toBeNull();
    act(() => void vi.advanceTimersByTime(5_000));
    act(() => void dispatchEvent(new Event("focus")));
    expect(notice()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(14_900));
    expect(notice()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(200));
    expect(notice()).toBeNull();
  });

  // Value: protects=a blur with the pointer on the notice counts as the pointer leaving it (hidden, the notice gets no
  // pointerleave), so back with the pointer elsewhere it still goes 30 s after the blur, nothing saved;
  // fails_when=the hover hold outlives the blur and the notice stays for good; why_new=found by the pre-landing review,
  // the hover test never loses the focus; seam=the notice's timer.
  it("lets a blur end the hover hold", () => {
    vi.useFakeTimers();
    act(steady);
    act(() => void notice()!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    act(() => void vi.advanceTimersByTime(SHOW_MS * 2));
    act(() => void dispatchEvent(new Event("blur")));
    act(() => void vi.advanceTimersByTime(10_000));
    act(() => void dispatchEvent(new Event("focus")));
    expect(notice()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(SHOW_MS - 10_000 - 100));
    expect(notice()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(200));
    expect(notice()).toBeNull();
    expect(prefs().browser_wheel_hint_dismissed).toBe(false);
  });

  // Value: protects=a wheel seen while the window is in the background (a Mac scrolls background windows) brings the
  // notice once the window has the focus, for a full 30 s from then (upstream's due sets since only when focused);
  // fails_when=the count starts unfocused and the notice comes back already gone; why_new=the other tests start focused;
  // seam=the notice's timer.
  it("waits for the focus before it shows and counts", () => {
    vi.useFakeTimers();
    act(() => void dispatchEvent(new Event("blur")));
    act(steady);
    expect(notice()).toBeNull();
    act(() => void vi.advanceTimersByTime(60_000));
    act(() => void dispatchEvent(new Event("focus")));
    expect(notice()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(SHOW_MS - 1000));
    expect(notice()).not.toBeNull();
    act(() => void vi.advanceTimersByTime(1000));
    expect(notice()).toBeNull();
  });

  // Value: protects=a choice made in Preferences while the notice is up takes it away at once (the notice follows the
  // preferences store); fails_when=the subscription goes and the notice stays, offering a choice already made;
  // why_new=the other tests change the setting before the notice is drawn; seam=usePrefs.
  it("goes when the Scroll wheel setting changes under it", () => {
    for (const mode of ["always_pan", "always_zoom"] as const) {
      setPref("browser_scroll_wheel", "automatic");
      resetWheelHint();
      act(steady);
      expect(notice(), mode).not.toBeNull();
      act(() => setPref("browser_scroll_wheel", mode));
      expect(notice(), mode).toBeNull();
    }
  });

  // Value: protects=the notice sits inside the viewport's handlers, and its own presses, double-clicks and scrolls do
  // not reach them (no pick, no sketch double-click, no pan under it); fails_when=its stopPropagation handlers go;
  // why_new=untested; seam=a parent element's React handlers, as the viewport's are.
  it("keeps its own presses, double-clicks and scrolls off the view", () => {
    const reached: string[] = [];
    act(() =>
      root.render(
        createElement("div", { onPointerDown: () => reached.push("pointerdown"), onDoubleClick: () => reached.push("dblclick"), onWheel: () => reached.push("wheel") }, createElement(WheelHintNotice)),
      ),
    );
    act(steady);
    const n = notice()!;
    act(() => {
      n.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      n.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      n.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 3 }));
    });
    expect(reached).toEqual([]);
  });

  // Value: protects=the question is only asked on Automatic: Always pan and Always zoom never show it; seam=askable.
  it("is not asked on Always pan or Always zoom", () => {
    for (const mode of ["always_pan", "always_zoom"] as const) {
      setPref("browser_scroll_wheel", mode);
      resetWheelHint();
      act(steady);
      expect(notice(), mode).toBeNull();
    }
  });
});
