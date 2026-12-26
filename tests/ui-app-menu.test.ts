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
    act(() => [...el.querySelectorAll<HTMLElement>(".menu .row")].find((r) => r.textContent?.startsWith("Preferences…"))!.click());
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
    // A finger's press is answered by its click, not by the hover that comes with it.
    hover(file(), "touch");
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
});
