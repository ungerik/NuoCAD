// @vitest-environment happy-dom
// The styled tooltips (src/ui/tooltip.ts, src/ui/shell/Tooltips.tsx), against egui 0.36's tooltip as upstream shows it:
// placement below the widget and the fallbacks of RectAlign::find_best_align, the 0.5 s rest and 0.2 s grace times of
// Tooltip::should_show_tooltip, the written help split off as command_help.rs shows it, and the page wiring.

import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { placeTooltip, splitTooltip, TooltipTimer, TOOLTIP_DELAY_MS, TOOLTIP_GRACE_MS } from "../src/ui/tooltip";
import { Tooltips } from "../src/ui/shell/Tooltips";

describe("tooltip placement", () => {
  const button = { x: 100, y: 50, w: 40, h: 30 };

  it("hangs below the widget's left edge, 4 px off it (BOTTOM_START)", () => {
    expect(placeTooltip(button, 200, 40, 1000, 800)).toEqual({ x: 100, y: 84 });
  });

  it("flips to the widget's right edge, then above it, when the window is too small", () => {
    // Too wide to the right: BOTTOM_END keeps the right edges flush.
    expect(placeTooltip({ x: 900, y: 50, w: 40, h: 30 }, 200, 40, 1000, 800)).toEqual({ x: 740, y: 84 });
    // Too low: TOP_START, its bottom 4 px above the widget.
    expect(placeTooltip({ x: 100, y: 760, w: 40, h: 30 }, 200, 40, 1000, 800)).toEqual({ x: 100, y: 716 });
    // Both: TOP_END.
    expect(placeTooltip({ x: 900, y: 760, w: 40, h: 30 }, 200, 40, 1000, 800)).toEqual({ x: 740, y: 716 });
  });

  it("goes beside the widget when neither above nor below has room", () => {
    // A tall widget in a short window: RIGHT_END is the first that fits.
    expect(placeTooltip({ x: 10, y: 10, w: 40, h: 280 }, 100, 60, 400, 300)).toEqual({ x: 54, y: 230 });
  });

  it("stays in the window when nothing fits", () => {
    expect(placeTooltip(button, 2000, 40, 1000, 800)).toEqual({ x: 0, y: 84 });
  });
});

describe("tooltip text", () => {
  it("splits a tool's written help off at the first blank line", () => {
    expect(splitTooltip("Extrude  (E)\n\nPushes a profile.\n\nMore.")).toEqual({ tip: "Extrude  (E)", help: "Pushes a profile.\n\nMore." });
    expect(splitTooltip("Loft\nnot ported")).toEqual({ tip: "Loft\nnot ported", help: null });
  });
});

describe("tooltip timing", () => {
  it("shows once the pointer has rested for the delay, and moving restarts the wait", () => {
    const t = new TooltipTimer<string>();
    expect(t.move("a", 0)).toBe(false);
    expect(t.tick(TOOLTIP_DELAY_MS - 1)).toBe(false);
    expect(t.move("a", 300)).toBe(false); // moved within the widget: the wait starts again
    expect(t.wait(300)).toBe(TOOLTIP_DELAY_MS);
    expect(t.tick(300 + TOOLTIP_DELAY_MS)).toBe(true);
    expect(t.move("a", 900)).toBe(true); // once shown, moving within the widget keeps it
  });

  it("shows another widget's tooltip at once within the grace time", () => {
    const t = new TooltipTimer<string>();
    t.move("a", 0);
    t.tick(TOOLTIP_DELAY_MS);
    expect(t.move(null, 1000)).toBe(false);
    expect(t.move("b", 1000 + TOOLTIP_GRACE_MS - 1)).toBe(true);
    t.move(null, 2000);
    expect(t.move("c", 2000 + TOOLTIP_GRACE_MS)).toBe(false);
  });

  it("closes on a press, then waits for the pointer to rest again", () => {
    const t = new TooltipTimer<string>();
    t.move("a", 0);
    t.tick(TOOLTIP_DELAY_MS);
    t.interrupt(1000);
    expect(t.shown).toBe(false);
    expect(t.tick(1000 + TOOLTIP_DELAY_MS - 1)).toBe(false);
    expect(t.tick(1000 + TOOLTIP_DELAY_MS)).toBe(true);
  });
});

describe("the app's tooltip", () => {
  let host: HTMLDivElement;
  let unmount: () => void;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    host = document.createElement("div");
    host.className = "app";
    host.innerHTML = '<button id="b" title="Extrude  (E)&#10;&#10;Pushes a profile.">x</button><span id="plain">y</span>';
    document.body.append(host);
    const mount = document.createElement("div");
    host.append(mount);
    const root = createRoot(mount);
    await act(async () => root.render(createElement(Tooltips)));
    unmount = () => act(() => root.unmount());
  });

  afterEach(() => {
    unmount();
    host.remove();
    vi.useRealTimers();
  });

  const over = (el: Element) => act(() => void el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" })));

  it("shows the title styled after the delay, in place of the browser's", async () => {
    const b = document.getElementById("b")!;
    over(b);
    expect(b.getAttribute("title")).toBe(""); // no native tooltip on top
    expect(document.querySelector(".tip")).toBeNull();
    await act(async () => void vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    const tip = document.querySelector(".tip")!;
    expect(tip.getAttribute("role")).toBe("tooltip");
    expect(tip.classList.contains("help")).toBe(true);
    expect([...tip.children].map((c) => c.textContent)).toEqual(["Extrude  (E)", "Pushes a profile."]);
    expect(tip.children[1]!.className).toBe("weak");
    expect(b.getAttribute("aria-describedby")).toBe(tip.id);

    // Leaving it puts the title back and closes the tooltip.
    over(document.getElementById("plain")!);
    expect(b.getAttribute("title")).toBe("Extrude  (E)\n\nPushes a profile.");
    expect(b.hasAttribute("aria-describedby")).toBe(false);
    expect(document.querySelector(".tip")).toBeNull();
  });

  it("follows a title the app changes while it shows, and leaves elements outside the app alone", async () => {
    const b = document.getElementById("b")!;
    over(b);
    await act(async () => void vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    b.setAttribute("title", "Extrude\nselect a profile first");
    await act(async () => void vi.advanceTimersByTime(250));
    expect(document.querySelector(".tip")!.textContent).toBe("Extrude\nselect a profile first");

    const outside = document.createElement("button");
    outside.title = "the host's own";
    document.body.append(outside);
    over(outside);
    await act(async () => void vi.advanceTimersByTime(TOOLTIP_DELAY_MS * 2));
    expect(outside.getAttribute("title")).toBe("the host's own");
    expect(document.querySelector(".tip")).toBeNull();
    outside.remove();
  });

  /** A button React renders inside the app, its title a prop: `set` renders it again with another title. */
  function reactButton(title: string | undefined): { el: () => HTMLElement; set: (t: string | undefined) => void; done: () => void } {
    const mount = document.createElement("div");
    host.append(mount);
    const root = createRoot(mount);
    const draw = (t: string | undefined) => act(() => root.render(createElement("button", { id: "r", title: t }, "OK") as ReactElement));
    draw(title);
    return { el: () => document.getElementById("r")!, set: draw, done: () => act(() => root.unmount()) };
  }

  it("ends the tooltip when React takes the title away, and does not put it back", async () => {
    const b = reactButton("applies once the preview of these values is ready");
    over(b.el());
    await act(async () => void vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    expect(document.querySelector(".tip")!.textContent).toBe("applies once the preview of these values is ready");
    b.set(undefined); // the preview arrived
    await act(async () => void vi.advanceTimersByTime(250));
    expect(document.querySelector(".tip")).toBeNull();
    over(document.getElementById("plain")!);
    expect(b.el().hasAttribute("title")).toBe(false);
    expect(b.el().hasAttribute("data-tip")).toBe(false);
    b.done();
  });

  it("follows a title React changes while it shows, and leaves React's title on the element", async () => {
    const b = reactButton("Extrude");
    over(b.el());
    await act(async () => void vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    b.set("Extrude\nselect a profile first");
    await act(async () => void vi.advanceTimersByTime(250));
    expect(document.querySelector(".tip")!.textContent).toBe("Extrude\nselect a profile first");
    over(document.getElementById("plain")!);
    expect(b.el().getAttribute("title")).toBe("Extrude\nselect a profile first");
    b.set("Extrude"); // React's next change still lands
    expect(b.el().getAttribute("title")).toBe("Extrude");
    b.done();
  });

  it("describes its element only while it shows, beside the element's own description", async () => {
    const b = document.getElementById("b")!;
    b.setAttribute("aria-describedby", "own");
    over(b);
    await act(async () => void vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    const tip = document.querySelector(".tip")!;
    expect(b.getAttribute("aria-describedby")).toBe(`own ${tip.id}`);
    act(() => void dispatchEvent(new KeyboardEvent("keydown", { key: "a" }))); // closes it, the pointer still on b
    expect(document.querySelector(".tip")).toBeNull();
    expect(b.getAttribute("aria-describedby")).toBe("own");
    over(document.getElementById("plain")!);
    expect(b.getAttribute("aria-describedby")).toBe("own");
  });
});
