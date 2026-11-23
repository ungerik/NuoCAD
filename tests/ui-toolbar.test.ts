// @vitest-environment happy-dom
// The toolbar in a window too narrow for every button (src/ui/shell/toolbarFit.ts, ported from ui-egui toolbar.rs fit
// at solidcraft e9b1a077, #2108): the steps fit takes, upstream's fill_width_tests invariants over NuoCAD's SOLID and
// SKETCH panels at the window widths upstream checks, and the toolbar as rendered: collapsed panels and the » menu.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { promoted, SKETCH_PANELS, SOLID_PANELS } from "../src/ui/commands";
import { toolbarPlans, Toolbar } from "../src/ui/shell/Toolbar";
import { COLLAPSED_WIDTH, fit, LABELLED_STRIDE, MORE_ROOM, PANEL_GAP, PANELS_LEFT, PANELS_RIGHT_MARGIN, planLabels, planWidth, STRIDE, used } from "../src/ui/shell/toolbarFit";

describe("fit", () => {
  const panels = [
    { buttons: 4, labelled: false },
    { buttons: 4, labelled: false },
    { buttons: 2, labelled: false },
  ];

  it("keeps every button when they fit", () => {
    const plans = fit(panels, 1000);
    expect(plans.map((p) => [p.fit, p.shown, p.stride])).toEqual([["buttons", 4, 40], ["buttons", 4, 40], ["buttons", 2, 40]]);
    expect(used(plans)).toBe(168 + 2 + 168 + 2 + 88 + 2);
  });

  it("narrows labelled buttons first, their labels going below a 50 px stride", () => {
    const labelled = [{ buttons: 8, labelled: true }, { buttons: 2, labelled: false }];
    expect(fit(labelled, 1000)[0]!.stride).toBe(LABELLED_STRIDE);
    const narrowed = fit(labelled, 8 * 60 + 8 + 2 + 90);
    expect(narrowed[0]!.stride).toBe(60);
    expect(planLabels(narrowed[0]!)).toBe(true);
    const icons = fit(labelled, 8 * 45 + 8 + 2 + 90);
    expect(icons[0]!.stride).toBe(45);
    expect(planLabels(icons[0]!)).toBe(false);
  });

  it("then hands buttons to the drop-downs one at a time, the rightmost of the fullest panels first, down to collapsed", () => {
    // One button's width short: the second of the two four-button panels gives one up.
    expect(fit(panels, 428 - 1).map((p) => p.shown)).toEqual([4, 3, 2]);
    expect(fit(panels, 428 - 41).map((p) => p.shown)).toEqual([3, 3, 2]);
    const tight = fit(panels, 3 * (COLLAPSED_WIDTH + PANEL_GAP));
    expect(tight.map((p) => p.fit)).toEqual(["collapsed", "collapsed", "collapsed"]);
    expect(tight.map(planWidth)).toEqual([72, 72, 72]);
  });

  it("finally moves the last panels into the » menu, which takes its own room", () => {
    const plans = fit(panels, 2 * (COLLAPSED_WIDTH + PANEL_GAP) + MORE_ROOM);
    expect(plans.map((p) => p.fit)).toEqual(["collapsed", "collapsed", "more"]);
    expect(fit(panels, 10).map((p) => p.fit)).toEqual(["more", "more", "more"]);
    expect(fit(panels, Number.NaN).map((p) => p.fit)).toEqual(["more", "more", "more"]);
  });
});

describe("the toolbar fills its width from wide to narrow windows (upstream #2108)", () => {
  for (const [tab, panels] of [["SOLID", SOLID_PANELS], ["SKETCH", SKETCH_PANELS]] as const) {
    for (const w of [1920, 1600, 1440, 1366, 1280, 1100, 900, 700]) {
      it(`${tab} at ${w}`, () => {
        const plans = toolbarPlans(tab, panels, w);
        const room = w - PANELS_LEFT - PANELS_RIGHT_MARGIN;
        const more = plans.filter((p) => p.fit === "more").length;
        // Every panel is on the toolbar or in the » menu, and the toolbar's panels show an icon each.
        expect(plans).toHaveLength(panels.length);
        plans.forEach((p, i) => {
          if (p.fit === "buttons" && promoted(tab, panels[i]!).length) expect(p.shown).toBeGreaterThanOrEqual(1);
        });
        const gap = room - used(plans) - (more ? MORE_ROOM : 0);
        expect(gap).toBeGreaterThanOrEqual(0);
        const trimmed = plans.filter((p, i) => p.fit === "collapsed" || (p.fit === "buttons" && p.shown < promoted(tab, panels[i]!).length)).length;
        if (trimmed + more > 0) expect(gap).toBeLessThan(more ? COLLAPSED_WIDTH + PANEL_GAP : STRIDE);
        if (w >= 900) expect(more).toBe(0);
        if (w >= 1600) expect(trimmed + more).toBe(0);
      });
    }
  }
});

describe("the toolbar as drawn", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = host = null;
    vi.restoreAllMocks();
  });

  /** The toolbar rendered `width` px wide, in an app `app` px wide (wider by default). */
  function draw(width: number, app = width + 100): HTMLElement {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      // The toolbar as wide as asked; the element holding it (the app) wider, as a grid column can make it.
      if (this.classList.contains("toolbar")) return { x: 0, y: 0, left: 0, top: 0, width, height: 92, right: width, bottom: 92 } as DOMRect;
      return this.contains(document.querySelector(".toolbar")) && this !== document.body ? ({ width: app } as DOMRect) : rect.call(this);
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root!.render(createElement(Toolbar)));
    return host;
  }
  const labels = (el: HTMLElement) => [...el.querySelectorAll(".panel")].map((p) => `${p.querySelector(".plabel span")!.textContent}${p.classList.contains("collapsed") ? " (collapsed)" : ""}`);

  it("shows every panel's buttons in a wide window", () => {
    const el = draw(1920);
    expect(labels(el)).toEqual([...SOLID_PANELS]);
    expect(el.querySelector(".tbmore")).toBeNull();
    expect((el.querySelector(".panel") as HTMLElement).style.width).toBe("168px");
  });

  it("fits the app's width when the toolbar's grid column is wider than the window", () => {
    const el = draw(651, 500);
    const wide = toolbarPlans("SOLID", SOLID_PANELS, 651).filter((p) => p.fit !== "more").length;
    const narrow = toolbarPlans("SOLID", SOLID_PANELS, 500).filter((p) => p.fit !== "more").length;
    expect(narrow).toBeLessThan(wide);
    expect(el.querySelectorAll(".panel")).toHaveLength(narrow);
  });

  it("collapses panels to a button that opens their drop-down, and lists the rest under »", () => {
    const el = draw(560);
    const shown = labels(el);
    expect(shown.some((l) => l.endsWith("(collapsed)"))).toBe(true);
    const folded = el.querySelector(".panel.collapsed .tbbtn.fold") as HTMLButtonElement;
    expect(folded.getAttribute("title")).toMatch(/^[A-Z ]+ \(\d+\)$/);
    act(() => folded.click());
    expect(document.querySelectorAll(".menu .row").length).toBeGreaterThan(1);
    act(() => void dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));

    const more = el.querySelector(".tbmore") as HTMLButtonElement;
    expect(more.getAttribute("aria-label")).toBe("More toolbar panels");
    act(() => more.click());
    const headings = [...document.querySelectorAll(".menu .heading")].map((h) => h.textContent);
    const missing = SOLID_PANELS.filter((p) => !shown.some((l) => l.startsWith(p)));
    expect(missing.length).toBeGreaterThan(0);
    for (const p of missing) expect(headings).toContain(p);
  });

  /** A press as the browser sends it: pointerdown (the menu closes on a press outside), then the click, a separate
   *  event that sees what the pointerdown left. */
  const press = (b: HTMLElement) => {
    act(() => void b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    act(() => b.click());
  };

  it("closes a collapsed panel's drop-down from either of its two buttons", () => {
    const el = draw(560);
    const panel = el.querySelector(".panel.collapsed")!;
    const fold = panel.querySelector(".tbbtn.fold") as HTMLButtonElement;
    const label = panel.querySelector(".plabel") as HTMLButtonElement;
    press(fold);
    expect(document.querySelector(".menu")).not.toBeNull();
    press(label); // not closed by the press and opened again by the click
    expect(document.querySelector(".menu")).toBeNull();
    press(label);
    expect(document.querySelector(".menu")).not.toBeNull();
    press(fold);
    expect(document.querySelector(".menu")).toBeNull();
  });

  it("says which buttons open a menu before any has been opened, and whether it is open", () => {
    const el = draw(560);
    const openers = [...el.querySelectorAll(".plabel, .tbbtn.fold, .tbmore")] as HTMLButtonElement[];
    expect(openers.length).toBeGreaterThan(SOLID_PANELS.length / 2);
    for (const b of openers) {
      expect(b.getAttribute("aria-haspopup"), b.textContent!).toBe("menu");
      expect(b.getAttribute("aria-expanded"), b.textContent!).toBe("false");
    }
    const label = el.querySelector(".plabel") as HTMLButtonElement;
    press(label);
    expect(label.getAttribute("aria-expanded")).toBe("true");
    press(label);
    expect(label.getAttribute("aria-expanded")).toBe("false");
    // The promoted command buttons run their command: they open nothing.
    expect(el.querySelector(".tbbtn:not(.fold)")!.hasAttribute("aria-haspopup")).toBe(false);
  });
});
