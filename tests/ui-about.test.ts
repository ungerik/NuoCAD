// @vitest-environment happy-dom
// Help › About NuoCAD and the hosted site's legal pages (src/ui/about.ts, docs/deploy.md "Legal pages"): the copyright
// with a link to the licence and the source on GitHub, for every app; Legal Notice and Privacy only where the app's
// own entry sets them (nuocad.com), each in a tab of its own.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeAbout, legalMenuItems, LICENCE_ONLINE, licenceUrl, NUOCAD_COM, setLegalLinks } from "../src/ui/about.js";
import { AboutWindow } from "../src/ui/dialogs/AboutWindow.js";
import { AppBar } from "../src/ui/shell/AppBar.js";
import { connected } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
    menu.click("About NuoCAD");
    const dialog = menu.el.querySelector('[role="dialog"][aria-label="About NuoCAD"]')!;
    expect(dialog.textContent).toContain("© 2026 Erik Unger. Licensed under the Business Source License 1.1.");
    const links = [...dialog.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href"), a.target, a.rel]);
    expect(links).toEqual([
      ["Business Source License 1.1", LICENCE_ONLINE, "_blank", "noopener noreferrer"],
      ["github.com/ungerik/NuoCAD", "https://github.com/ungerik/NuoCAD", "_blank", "noopener noreferrer"],
    ]);
    menu.close();
  });

  // Value: protects=nuocad.com's legal notice (Impressum) is two clicks away from anywhere in the app, its privacy note
  // too, both the pages ungerik/website publishes for nuocad.com, opened in a new tab so the design stays;
  // fails_when=the items or the About window's links go, point elsewhere, or open in the app's tab; why_new=the
  // static release to nuocad.com; seam=AppBar's Help menu and AboutWindow's markup with the store main.tsx sets.
  it("lists the legal notice and the privacy note where the app's entry sets them", async () => {
    await connected();
    setLegalLinks(NUOCAD_COM);
    const opened: unknown[][] = [];
    vi.spyOn(window, "open").mockImplementation((...a: unknown[]) => (opened.push(a), null));
    const menu = withHelpMenu();
    expect(menu.labels.slice(-4)).toEqual(["Source on GitHub", "Legal Notice", "Privacy", "About NuoCAD"]);
    menu.click("Legal Notice");
    menu.close();
    withHelpMenu().click("Privacy");
    expect(opened).toEqual([
      ["https://unger.software/en/legal-notice", "_blank", "noopener"],
      ["https://unger.software/en/privacy#nuocad", "_blank", "noopener"],
    ]);
    const again = withHelpMenu();
    again.click("About NuoCAD");
    const hrefs = [...again.el.querySelectorAll('[role="dialog"] a')].map((a) => a.getAttribute("href"));
    expect(hrefs.slice(-2)).toEqual([NUOCAD_COM.legalNotice, NUOCAD_COM.privacy]);
    again.close();
  });

  it("links the build's own licences.txt where the page carries it", () => {
    const page = document.implementation.createHTMLDocument("app");
    expect(licenceUrl(page)).toBe(LICENCE_ONLINE);
    page.head.insertAdjacentHTML("beforeend", '<link rel="license" href="./licences.txt">');
    expect(licenceUrl(page)).toBe("./licences.txt");
    expect(legalMenuItems(null)).toEqual([]);
  });
});
