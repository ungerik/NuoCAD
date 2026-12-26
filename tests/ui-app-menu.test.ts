// @vitest-environment happy-dom
// The NuoCAD menu at the left of the app bar (src/ui/shell/AppBar.tsx): the application's menu, ordered as macOS orders
// one, and the menu bar it forms with File.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopApi } from "../src/electron/api.js";
import { setLegalLinks, NUOCAD_COM } from "../src/ui/about.js";
import { usePrefsWindow } from "../src/ui/dialogs/prefsPages.js";
import { AppBar } from "../src/ui/shell/AppBar.js";
import { useUpdates } from "../src/ui/updates.js";
import { version } from "../src/version.js";
import { connected } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let el: HTMLElement;

beforeEach(async () => {
  await connected();
  el = document.body.appendChild(document.createElement("div"));
  root = createRoot(el);
  act(() => root!.render(createElement(AppBar)));
});
afterEach(() => {
  act(() => root?.unmount());
  el.remove();
  setLegalLinks(null);
  usePrefsWindow.setState({ open: false });
  useUpdates.setState({ state: null });
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "userActivation");
});

const app = () => el.querySelector<HTMLButtonElement>("button.appmenu")!;
const file = () => el.querySelector<HTMLButtonElement>("button.file")!;
/** Clicks a button as a browser does, which gives it the focus. */
const click = (b: HTMLElement) => act(() => (b.focus(), b.click()));
/** The open menu's rows and headings from top to bottom, `-` for a separator. */
const rows = () => [...(el.querySelector(".menu")?.children ?? [])].map((r) => (r.classList.contains("sep") ? "-" : (r.querySelector(".truncate") ?? r).textContent));
const key = (k: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
/** The pointer comes over a button (React tells pointerenter from pointerover). */
const hover = (b: Element, pointerType = "mouse") => act(() => void b.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType })));
/** The mouse button goes down on or comes up from an element, as a browser says it: the pointer's event, then the mouse's,
 *  whose default moves the focus. The pointer is far from the titles unless `init` says where. */
const mouse = (type: "down" | "up", b: Element, init: PointerEventInit = {}) =>
  act(() => {
    b.dispatchEvent(new PointerEvent(`pointer${type}`, { bubbles: true, cancelable: true, pointerType: "mouse", button: 0, clientX: 300, clientY: 300, ...init }));
    if (b.dispatchEvent(new MouseEvent(`mouse${type}`, { bubbles: true, cancelable: true, button: 0 })) && type === "down") b.closest("button")?.focus();
  });
/** The click that ends a press and release on one element. */
const clicked = (b: Element) => act(() => void b.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
const row = (label: string) => [...el.querySelectorAll<HTMLElement>(".menu .row")].find((r) => r.textContent?.startsWith(label))!;
const expanded = () => [app(), file()].map((b) => b.getAttribute("aria-expanded"));

describe("the NuoCAD menu", () => {
  it("holds About, Preferences and the help, and in a browser neither updates nor Quit", () => {
    act(() => setLegalLinks(NUOCAD_COM));
    expect(app().textContent).toBe("NuoCAD");
    expect(app().getAttribute("aria-haspopup")).toBe("menu");
    click(app());
    const shown = rows();
    expect(shown.slice(0, 5)).toEqual([`About NuoCAD v${version}`, "-", "Preferences…", "-", "Help"]);
    expect(shown).toContain("MCP Tutorial");
    expect(shown.slice(-3)).toEqual(["Source on GitHub", "Legal Notice", "Privacy"]);
    expect(shown).not.toContain("Check for Updates");
    // A second click closes it.
    click(app());
    expect(el.querySelector(".menu")).toBeNull();
  });

  it("opens Preferences, which File no longer lists", () => {
    click(file());
    expect(rows()).toContain("New Design");
    expect(rows()).not.toContain("Preferences…");
    expect(rows().at(-1)).toBe("Design Properties…");
    click(file());
    click(app());
    act(() => row("Preferences…").click());
    expect(usePrefsWindow.getState().open).toBe(true);
    expect(el.querySelector(".menu")).toBeNull();
  });

  it("checks for updates below About and quits at its end in the desktop app", () => {
    const quit = vi.fn();
    vi.stubGlobal("nuocadDesktop", { edition: "desktop", platform: "darwin", quit } as unknown as DesktopApi);
    act(() => useUpdates.setState({ state: { mode: "install", auto: true, phase: "none" } }));
    click(app());
    expect(rows().slice(0, 3)).toEqual([`About NuoCAD v${version}`, "Check for Updates", "-"]);
    expect(rows().slice(-2)).toEqual(["-", "Quit NuoCAD"]);
    act(() => el.querySelector<HTMLElement>(".menu .row:last-child")!.click());
    expect(quit).toHaveBeenCalledOnce();
  });
});

describe("NuoCAD and File as a menu bar", () => {
  it("switch by the pointer only while one of them is open", () => {
    hover(file());
    expect(el.querySelector(".menu")).toBeNull();
    click(app());
    // A finger's or a pen's press is answered by its click, not by the hover that comes with it.
    hover(file(), "touch");
    hover(file(), "pen");
    expect(expanded()).toEqual(["true", "false"]);
    hover(file());
    expect(expanded()).toEqual(["false", "true"]);
    expect(rows()[0]).toBe("New Design");
    hover(app());
    expect(expanded()).toEqual(["true", "false"]);

    // Help stands apart: the pointer passing over File leaves its menu open.
    click(app());
    click(el.querySelector<HTMLButtonElement>('button[title="Help"]')!);
    hover(file());
    expect(expanded()).toEqual(["false", "false"]);
    expect(rows()).toContain("MCP Tutorial");
  });

  it("switch by Left and Right, with no row lit, and give the focus back to the last one's button", () => {
    click(app());
    key("ArrowDown");
    expect(el.querySelector(".menu .lit")!.textContent).toContain("About NuoCAD");
    key("ArrowRight");
    expect(rows()[0]).toBe("New Design");
    expect(el.querySelector(".menu .lit")).toBeNull();
    expect(document.activeElement).toBe(el.querySelector(".menu"));
    key("ArrowRight");
    expect(expanded()).toEqual(["true", "false"]);
    key("ArrowLeft");
    expect(expanded()).toEqual(["false", "true"]);
    key("Escape");
    expect(el.querySelector(".menu")).toBeNull();
    expect(document.activeElement).toBe(file());
  });

  it("open on the mouse's press, stay open on a release over the title, and close on the next press", () => {
    mouse("down", app());
    expect(expanded()).toEqual(["true", "false"]);
    expect(document.activeElement).toBe(el.querySelector(".menu"));
    mouse("up", app());
    clicked(app());
    expect(expanded()).toEqual(["true", "false"]);
    // The press closes it, so a release that slips off the title, which makes no click, leaves nothing open.
    mouse("down", app());
    expect(el.querySelector(".menu")).toBeNull();
    mouse("up", app());
    clicked(app());
    expect(el.querySelector(".menu")).toBeNull();
    // The keyboard's click toggles it, also after a press that ended elsewhere.
    mouse("down", app());
    mouse("up", document.body);
    expect(el.querySelector(".menu")).toBeNull();
    click(app());
    expect(expanded()).toEqual(["true", "false"]);
  });

  it("open for a finger or the other mouse button by no press", () => {
    mouse("down", app(), { pointerType: "touch" });
    expect(el.querySelector(".menu")).toBeNull();
    mouse("down", app(), { button: 2 });
    expect(el.querySelector(".menu")).toBeNull();
  });

  it("pick the row a press is dragged to, over the other title too, and only once", () => {
    mouse("down", file());
    hover(app());
    expect(expanded()).toEqual(["true", "false"]);
    let opened = 0;
    const stop = usePrefsWindow.subscribe((s, before) => void (s.open && !before.open && opened++));
    const preferences = row("Preferences…");
    mouse("up", preferences);
    clicked(preferences.closest(".appbar") ?? el); // where the browser puts the click of a press and release apart
    stop();
    expect([opened, usePrefsWindow.getState().open]).toEqual([1, true]);
    expect(el.querySelector(".menu")).toBeNull();

    // A press that starts on a row is the click's: its release alone picks nothing.
    act(() => usePrefsWindow.setState({ open: false }));
    click(app());
    mouse("down", row("Preferences…"));
    mouse("up", row("Preferences…"));
    expect(usePrefsWindow.getState().open).toBe(false);
    clicked(row("Preferences…"));
    expect(usePrefsWindow.getState().open).toBe(true);
  });

  it("pick by a drag from the other title also after a press on the menu that picked nothing", () => {
    click(app());
    mouse("down", el.querySelector(".menu .heading")!);
    mouse("up", el.querySelector(".menu .heading")!);
    expect(expanded()).toEqual(["true", "false"]);
    mouse("down", file());
    hover(app());
    mouse("up", row("Preferences…"));
    expect(usePrefsWindow.getState().open).toBe(true);
  });

  it("pick nothing by a plain click where the menu covers its title, as in a short window", () => {
    vi.spyOn(app(), "getBoundingClientRect").mockReturnValue(new DOMRect(10, 5, 80, 24));
    mouse("down", app(), { clientX: 20, clientY: 15 });
    mouse("up", row("Preferences…"), { clientX: 20, clientY: 15 });
    expect(usePrefsWindow.getState().open).toBe(false);
    expect(expanded()).toEqual(["true", "false"]);
    // Nor where it slips just off the title, between it and the menu or onto the first row's edge.
    mouse("down", app(), { clientX: 20, clientY: 28 });
    expect(el.querySelector(".menu")).toBeNull();
    mouse("down", app(), { clientX: 20, clientY: 28 });
    mouse("up", el, { clientX: 20, clientY: 30 });
    mouse("up", row("About"), { clientX: 20, clientY: 36 });
    expect(expanded()).toEqual(["true", "false"]);
  });

  it("keep the menu open when the press was held too long for the browser to open a file picker or a tab", () => {
    Object.defineProperty(navigator, "userActivation", { value: { isActive: false }, configurable: true });
    mouse("down", app());
    mouse("up", row("Preferences…"));
    expect(usePrefsWindow.getState().open).toBe(false);
    expect(expanded()).toEqual(["true", "false"]);
    clicked(row("Preferences…"));
    expect(usePrefsWindow.getState().open).toBe(true);
  });

  it("leave a field its spaces, and take a held key for one press", () => {
    click(app());
    const field = el.appendChild(document.createElement("input"));
    const press = (at: Element, k: string, repeat = false) => {
      const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, repeat });
      act(() => void at.dispatchEvent(e));
      return e.defaultPrevented;
    };
    expect(press(field, " ")).toBe(false);
    const menu = el.querySelector(".menu")!;
    press(menu, "ArrowDown");
    press(menu, "ArrowDown");
    expect(press(menu, "Enter", true)).toBe(true);
    expect(usePrefsWindow.getState().open).toBe(false);
    press(menu, "Enter");
    expect(usePrefsWindow.getState().open).toBe(true);
    // The repeats that follow on the title do not click it.
    expect([press(app(), "Enter", true), press(app(), "Enter"), press(app(), "Tab", true)]).toEqual([true, false, false]);
  });

  it("give the focus back to the button a finger tapped", () => {
    mouse("down", app(), { pointerType: "touch" });
    mouse("up", app(), { pointerType: "touch" });
    clicked(app());
    expect(expanded()).toEqual(["true", "false"]);
    key("Escape");
    expect(document.activeElement).toBe(app());
  });

  it("pick the row the arrow keys lit by Space, which presses no button behind", () => {
    click(app());
    key("ArrowDown");
    key("ArrowDown");
    expect(el.querySelector(".menu .lit")!.textContent).toContain("Preferences…");
    const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
    act(() => void document.activeElement!.dispatchEvent(space));
    expect(space.defaultPrevented).toBe(true);
    expect(usePrefsWindow.getState().open).toBe(true);
  });
});
