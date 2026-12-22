// @vitest-environment happy-dom
// Help › About NuoCAD and the hosted site's legal pages (src/ui/about.ts, docs/deploy.md "Legal pages"): the copyright
// with a link to the licence and the source on GitHub, for every app; Legal Notice and Privacy only where the app's
// own entry sets them (nuocad.com), each in a tab of its own.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeAbout, legalMenuItems, LICENCE_ONLINE, licenceUrl, NUOCAD_COM, openAbout, setLegalLinks } from "../src/ui/about.js";
import { AboutWindow } from "../src/ui/dialogs/AboutWindow.js";
import { AppBar } from "../src/ui/shell/AppBar.js";
import { version } from "../src/version.js";
import { connected } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The Help menu's last item names the version. */
const ABOUT = `About NuoCAD v${version}`;

/** The app bar with the About window beside it, as App renders them, and the Help menu opened. */
function withHelpMenu() {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  act(() => root.render(createElement("div", null, createElement(AppBar), createElement(AboutWindow))));
  act(() => el.querySelector<HTMLButtonElement>('button[title="Help"]')!.click());
  const rows = () => [...el.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  return {
    el,
    labels: rows().map((r) => r.textContent ?? ""),
    click: (label: string) => act(() => rows().find((r) => r.textContent === label)!.click()),
    close: () => {
      act(() => root.unmount());
      el.remove();
    },
  };
}

describe("Help › About NuoCAD", () => {
  afterEach(() => {
    act(() => closeAbout());
    setLegalLinks(null);
    vi.restoreAllMocks();
  });

  // Value: protects=every NuoCAD, embedded or hosted, names Erik Unger as the copyright holder with a link to the
  // licence and to the source, and an embedding app shows no legal pages of nuocad.com's operator; fails_when=About
  // goes back to a status line, a link goes, or the legal pages show without the entry setting them;
  // why_new=the static release to nuocad.com; seam=AppBar's Help menu and AboutWindow's markup.
  it("shows the copyright, the licence and the source, and no legal pages unless the entry sets them", async () => {
    await connected();
    const menu = withHelpMenu();
    expect(menu.labels).toContain("Source on GitHub");
    expect(menu.labels).not.toContain("Legal Notice");
    menu.click(ABOUT);
    const dialog = menu.el.querySelector('[role="dialog"][aria-label="About NuoCAD"]')!;
    expect(dialog.textContent).toContain("© Erik Unger. Licensed under the Business Source License 1.1.");
    const links = [...dialog.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), a.target, a.rel]);
    expect(links).toEqual([
      ["Business Source License 1.1", LICENCE_ONLINE, "_blank", "noopener noreferrer"],
      ["github.com/ungerik/NuoCAD", "https://github.com/ungerik/NuoCAD", "_blank", "noopener noreferrer"],
    ]);
    menu.close();
  });

  // Value: protects=nuocad.com's legal notice (Impressum) is two clicks away from anywhere in the app, its privacy
  // policy too, both nuocad.com's own pages from site/, opened in a new tab so the design stays;
  // fails_when=the items or the About window's links go, point elsewhere, or open in the app's tab; why_new=the
  // static release to nuocad.com; seam=AppBar's Help menu and AboutWindow's markup with the store main.tsx sets.
  it("lists the legal notice and the privacy policy where the app's entry sets them", async () => {
    await connected();
    setLegalLinks(NUOCAD_COM);
    const opened: unknown[][] = [];
    vi.spyOn(window, "open").mockImplementation((...a: unknown[]) => (opened.push(a), null));
    const menu = withHelpMenu();
    expect(menu.labels.slice(-4)).toEqual(["Source on GitHub", "Legal Notice", "Privacy", ABOUT]);
    menu.click("Legal Notice");
    menu.close();
    const second = withHelpMenu();
    second.click("Privacy");
    second.close();
    expect(opened).toEqual([
      ["/legal-notice/", "_blank", "noopener"],
      ["/privacy/", "_blank", "noopener"],
    ]);
    const again = withHelpMenu();
    again.click(ABOUT);
    const hrefs = [...again.el.querySelectorAll('[role="dialog"] a')].map((a) => a.getAttribute("href"));
    expect(hrefs.slice(-2)).toEqual([NUOCAD_COM.legalNotice, NUOCAD_COM.privacy]);
    again.close();
  });

  // Value: protects=About is modal: the app beside it is inert and gets no keys while it is open, Esc or a press on the
  // backdrop closes it, and the app is usable again afterwards; fails_when=inert is left on the app after closing, the
  // capture listener goes or stays, or a press inside the window closes it; why_new=the earlier cases only open it;
  // seam=none; no_claim=where the focus goes back to, or the window's look.
  it("is modal while open, closes on Esc or the backdrop, and gives the app back", async () => {
    await connected();
    const menu = withHelpMenu();
    const bar = menu.el.firstElementChild!.firstElementChild!;
    const keys: string[] = [];
    const appKey = (e: KeyboardEvent) => keys.push(e.key);
    document.addEventListener("keydown", appKey);
    const press = (key: string) => act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    const pointer = (el: Element) => act(() => void el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
    try {
      menu.click(ABOUT);
      const dialog = () => menu.el.querySelector('[role="dialog"][aria-label="About NuoCAD"]');
      expect(dialog()).not.toBeNull();
      expect(bar.hasAttribute("inert")).toBe(true);
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
      press("s");
      expect(keys).toEqual([]); // the app's keys do not run behind the window
      pointer(dialog()!.querySelector(".about-body")!);
      expect(dialog()).not.toBeNull(); // a press inside the window keeps it
      press("Escape");
      expect(dialog()).toBeNull();
      expect(bar.hasAttribute("inert")).toBe(false);
      press("s");
      expect(keys).toEqual(["s"]); // the app has its keys again

      act(() => menu.el.querySelector<HTMLButtonElement>('button[title="Help"]')!.click());
      menu.click(ABOUT);
      pointer(menu.el.querySelector(".prefs-backdrop")!);
      expect(dialog()).toBeNull();
      expect(bar.hasAttribute("inert")).toBe(false);
    } finally {
      document.removeEventListener("keydown", appKey);
      menu.close();
    }
  });

  // Value: protects=closing About gives the focus back to what had it before, so a keyboard user carries on there;
  // fails_when=the cleanup stops refocusing and the focus falls to the page body; why_new=the modal case checks the
  // focus on opening only; seam=none; no_claim=the scroll position.
  it("gives the focus back to what had it before it opened", () => {
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    try {
      act(() => root.render(createElement("div", null, createElement("button", { id: "before" }, "x"), createElement(AboutWindow))));
      const before = el.querySelector<HTMLButtonElement>("#before")!;
      before.focus();
      act(() => openAbout());
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Close");
      act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(el.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(before);
    } finally {
      act(() => root.unmount());
      el.remove();
    }
  });

  it("links the build's own licences.txt where the page carries it", () => {
    const page = document.implementation.createHTMLDocument("app");
    expect(licenceUrl(page)).toBe(LICENCE_ONLINE);
    page.head.insertAdjacentHTML("beforeend", '<link rel="license" href="./licences.txt">');
    expect(licenceUrl(page)).toBe("./licences.txt");
    expect(legalMenuItems(null)).toEqual([]);
  });
});
