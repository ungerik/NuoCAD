// @vitest-environment happy-dom
// What the app says about features not ported yet (src/ui/unported.ts): the developer wording by default (the dev
// server, `bun run build:distribution`, an embedding app), nuocad.com's visitor wording (src/ui/unportedVisitor.ts)
// once its entry sets it (main.tsx under VITE_LEGAL_LINKS). That only nuocad.com's build bundles the visitor wording is
// checked on the builds themselves: scripts/test.sh (a plain build has none) and scripts/tests/run.sh (the release).

import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disabledReason } from "../src/ui/actions.js";
import { COMMAND_HELP, COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { offsetCall } from "../src/ui/dialogs/calls.js";
import { DialogDock, SketchPalette } from "../src/ui/dialogs/Dialogs.js";
import { patternCall } from "../src/ui/dialogs/pattern.js";
import { AppBar } from "../src/ui/shell/AppBar.js";
import { Browser } from "../src/ui/shell/Browser.js";
import { Menu } from "../src/ui/shell/Menu.js";
import { Timeline } from "../src/ui/shell/Timeline.js";
import { Toolbar } from "../src/ui/shell/Toolbar.js";
import { useStore } from "../src/ui/store.js";
import { DEVELOPER_WORDING, setUnportedWording, SHOW_UNPORTED, unported } from "../src/ui/unported.js";
import { VISITOR_WORDING } from "../src/ui/unportedVisitor.js";
import { NavBar } from "../src/ui/viewport/NavBar.js";
import { displayMenuItems } from "../src/ui/viewport/navMenus.js";
import { DEFAULT_VIEW_SETTINGS } from "../src/ui/viewport/viewSettings.js";
import { connected } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What a visitor must not read: porting words, the ledger and its states, the project's internal names, command ids. */
const INTERNAL = /\bport|ledger|not_started|solidcraft|upstream|NuoCAD|\b[a-z]+\.[a-z_]+(\.[a-z_]+)*\b/;

const UNPORTED_COMMAND = COMMANDS.find((c) => !IMPLEMENTED.has(c.id))!.id;

/** Every tooltip of the app bar and the timeline, rendered as the app renders them. */
function titles(): string[] {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  act(() => root.render(createElement("div", null, createElement(AppBar), createElement(Timeline))));
  const found = [...el.querySelectorAll("[title]")].map((e) => e.getAttribute("title") ?? "");
  act(() => root.unmount());
  el.remove();
  return found;
}

describe("the wording for features not ported yet", () => {
  afterEach(() => {
    setUnportedWording(DEVELOPER_WORDING);
    vi.restoreAllMocks();
  });

  // Value: protects=the visitor wording says every message the developer wording says, with no internal name, ledger
  // state or command id, and briefly; fails_when=a key is added to one table only, or a visitor text names an
  // internal; why_new=the visitor wording is new (Erik, 2026-12-20); seam=none; no_claim=that the words read well.
  it("has a plain visitor text for every developer message, naming nothing internal", () => {
    expect(Object.keys(VISITOR_WORDING).sort()).toEqual(Object.keys(DEVELOPER_WORDING).sort());
    for (const [key, text] of Object.entries(VISITOR_WORDING)) {
      expect(text, key).not.toMatch(INTERNAL);
      expect(text.length, key).toBeGreaterThan(0);
      expect(text.length, key).toBeLessThanOrEqual(60);
    }
    // The pattern does catch what the developer wording says.
    expect(DEVELOPER_WORDING.rollHistory).toMatch(INTERNAL);
    expect(DEVELOPER_WORDING.command).toMatch(INTERNAL);
  });

  // Value: protects=the dev server, build:distribution and an embedding app keep today's wording, word for word;
  // fails_when=the default changes or a site reads the visitor table; why_new=the wording moved into one table;
  // seam=none; no_claim=none.
  it("keeps the developer wording by default", async () => {
    expect(unported()).toBe(DEVELOPER_WORDING);
    expect(disabledReason(UNPORTED_COMMAND)).toBe("not ported to NuoCAD yet (ledger: not_started)");
    expect(COMMAND_HELP["solid.emboss"]).toMatch(/on flat faces \(round faces are not ported to NuoCAD yet\)\.$/);
    await connected();
    const tips = titles();
    expect(tips).toContain("The start page is not ported to NuoCAD yet");
    expect(tips).toContain("Closing a design is not ported to NuoCAD yet");
    expect(tips.some((t) => t.endsWith("\nrolling the history marker is not ported to NuoCAD yet (timeline.roll_to)"))).toBe(true);
  });

  // Value: protects=nuocad.com's visitors read the visitor wording on the app bar, the timeline, the ribbon's disabled
  // commands and help, the View menu and refused dialog values, and no tooltip there names an internal;
  // fails_when=a site captures its text at module load (so main.tsx's setting comes too late) or keeps a literal;
  // why_new=the visitor wording is new (Erik, 2026-12-20); seam=setUnportedWording, as main.tsx calls it;
  // no_claim=every control of the app (the tables test covers each message once).
  it("shows the visitor wording everywhere once the entry sets it", async () => {
    setUnportedWording(VISITOR_WORDING);
    expect(disabledReason(UNPORTED_COMMAND)).toBe("not available yet");
    expect(COMMAND_HELP["solid.emboss"]).toMatch(/on flat faces \(round faces are not supported yet\)\.$/);
    const view = displayMenuItems(DEFAULT_VIEW_SETTINGS, false).flatMap((r) => (typeof r === "object" && "label" in r && (r.unported ?? r.disabled) ? [r.unported ?? r.disabled!] : []));
    expect(view).toContain("not available yet");
    expect(view.join("\n")).not.toMatch(INTERNAL);
    const offset = { kind: "offset", curves: ["l1"], mode: "one", distance: "d1", distance2: "-3", flip: true, chain: false } as const;
    expect(offsetCall(offset)).toBe("Distance must be a length such as 2 or 2 mm (formulas are not supported yet)");
    const pattern = { command: "sketch.pattern.circular", entities: ["c1"], center: [0, 0], count: "n" } as unknown as Parameters<typeof patternCall>[0];
    expect(patternCall(pattern)).toBe("Quantity must be a whole number (formulas are not supported yet)");

    await connected();
    const tips = titles();
    expect(tips).toContain("Coming later: a start page");
    expect(tips).toContain("Coming later: closing a design");
    expect(tips).toContain("History marker\nComing later: rolling back the history");
    for (const tip of tips) expect(tip.split("\n").at(-1), tip).not.toMatch(/\bport|ledger|not_started|timeline\./);
  });

  // Value: protects=every unported placeholder shown in local dev is visually marked (.unported, styled with matching
  // specificity in both dark and light themes), carries a hoverable tooltip (not swallowed by native disabled on the
  // clickable element), and reports its status when clicked instead of being dead text/buttons; fails_when=a placeholder
  // loses .unported, uses native disabled without a wrapper, or ignores clicks; why_new=dev-only placeholders strategy
  // (Erik, 2026-12-21); seam=AppBar, Timeline, Toolbar, NavBar, Browser, Menu, DialogDock, SketchPalette, styles.css;
  // no_claim=visual layout.
  it("marks dev placeholders with .unported, tooltips, and click feedback", async () => {
    expect(SHOW_UNPORTED).toBe(true);
    const css = fs.readFileSync(path.resolve(import.meta.dirname, "../src/ui/styles.css"), "utf8");
    expect(css).toContain(".menu .row.unported");
    expect(css).toContain(".navbar button.unported");
    expect(css).toContain(".timeline .play.unported");
    expect(css).toContain(".appbar .doctab .close.unported");
    expect(css).toContain('[data-theme="light"] .unported');

    await connected();
    const rect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("toolbar") ? ({ x: 0, y: 0, left: 0, top: 0, width: 1920, height: 92, right: 1920, bottom: 92 } as DOMRect) : rect.call(this);
    });
    const ran = vi.fn();
    useStore.getState().openDialog({ kind: "extrude", sketch: "s1", profiles: [], direction: "one", reverse: false, extent: "distance", distance: "10 mm", operation: "new" });
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    act(() =>
      root.render(
        createElement(
          "div",
          null,
          createElement(AppBar),
          createElement(Toolbar),
          createElement(Browser),
          createElement(Timeline),
          createElement(NavBar, { mode: null, setMode: () => {} }),
          createElement(DialogDock),
          createElement(Menu, {
            x: 0,
            y: 0,
            onClose: () => {},
            items: [{ label: "Chamfer", unported: DEVELOPER_WORDING.control, run: ran }],
          }),
        ),
      ),
    );

    const home = el.querySelector(".doctab.home") as HTMLButtonElement;
    expect(home.classList.contains("unported")).toBe(true);
    expect(home.disabled).toBe(false);
    expect(home.getAttribute("aria-disabled")).toBe("true");
    expect(home.getAttribute("title")).toBe(DEVELOPER_WORDING.startPage);
    act(() => home.click());
    expect(useStore.getState().status?.text).toBe(DEVELOPER_WORDING.startPage);

    const closeBtn = el.querySelector(".doctab .close") as HTMLButtonElement;
    expect(closeBtn.classList.contains("unported")).toBe(true);
    act(() => closeBtn.click());
    expect(useStore.getState().status?.text).toBe(DEVELOPER_WORDING.closeDesign);

    const playBtns = [...el.querySelectorAll(".timeline .play")] as HTMLButtonElement[];
    expect(playBtns).toHaveLength(4);
    for (const b of playBtns) {
      expect(b.classList.contains("unported")).toBe(true);
      expect(b.disabled).toBe(false);
      expect(b.getAttribute("title")).toContain(DEVELOPER_WORDING.rollHistory);
    }
    act(() => playBtns[0]!.click());
    expect(useStore.getState().status?.text).toContain(DEVELOPER_WORDING.rollHistory);

    const marker = el.querySelector(".tlmarker") as HTMLElement;
    expect(marker.classList.contains("unported")).toBe(true);
    act(() => marker.click());
    expect(useStore.getState().status?.text).toContain(DEVELOPER_WORDING.rollHistory);

    const spin = el.querySelector('.navbar button[aria-label="Continuous orbit"]') as HTMLButtonElement;
    expect(spin.classList.contains("unported")).toBe(true);
    expect(spin.style.opacity).toBe("");
    act(() => spin.click());
    expect(useStore.getState().status?.text).toContain(DEVELOPER_WORDING.control);

    // Unported SELECT panel dash button shows tooltip and reports on click.
    const dash = el.querySelector(".panel.unported .dash") as HTMLButtonElement;
    expect(dash.getAttribute("title")).toBe(DEVELOPER_WORDING.selectionFilter);
    act(() => dash.click());
    expect(useStore.getState().status?.text).toContain(DEVELOPER_WORDING.selectionFilter);

    // Unported Menu row reports status on click and never invokes `run`.
    const menuRow = el.querySelector(".menu .row.unported") as HTMLElement;
    expect(menuRow.getAttribute("title")).toBe(DEVELOPER_WORDING.control);
    act(() => menuRow.click());
    expect(ran).not.toHaveBeenCalled();
    expect(useStore.getState().status?.text).toBe(`Chamfer: ${DEVELOPER_WORDING.control}`);

    // Unported Dialog field wrapper (.unported-field) has tooltip and click feedback despite disabled <select>.
    const startField = el.querySelector(".dialog .unported-field.unported") as HTMLElement;
    expect(startField.getAttribute("title")).toBe(DEVELOPER_WORDING.startOffsets);
    act(() => startField.click());
    expect(useStore.getState().status?.text).toBe(DEVELOPER_WORDING.startOffsets);

    // Browser Document Settings › Units: mm is marked .unported and reports on click in dev.
    const settingsArrow = [...el.querySelectorAll(".brow")].find((r) => r.textContent?.includes("Document Settings"))!.querySelector(".arrow") as HTMLElement;
    act(() => settingsArrow.click());
    const unitsRow = [...el.querySelectorAll(".brow")].find((r) => r.textContent?.includes("Units: mm")) as HTMLElement;
    expect(unitsRow.classList.contains("unported")).toBe(true);
    expect(unitsRow.getAttribute("title")).toBe(DEVELOPER_WORDING.otherUnits);
    act(() => unitsRow.click());
    expect(useStore.getState().status?.text).toBe(DEVELOPER_WORDING.otherUnits);

    // SketchPalette LineTypeRow marks Centerline and Infinite without native disabled and reports on click.
    await act(async () => {
      useStore.getState().openDialog(null);
      await useStore.getState().mutate({ op: "execute", id: "sketch.create", params: { plane: "XY" } }, "open sketch");
      root.render(createElement(SketchPalette));
    });
    const centerline = el.querySelector('.linetype button[aria-label="Centerline"]') as HTMLButtonElement;
    expect(centerline.classList.contains("unported")).toBe(true);
    expect(centerline.disabled).toBe(false);
    expect(centerline.getAttribute("title")).toContain(DEVELOPER_WORDING.control);
    act(() => centerline.click());
    expect(useStore.getState().status?.text).toBe(`Centerline: ${DEVELOPER_WORDING.control}`);

    act(() => root.unmount());
    el.remove();
  });

  // Value: protects=when SHOW_UNPORTED is false (production builds), unported commands, empty panels, shortcuts, menu
  // placeholders, dialog fields, sketch line types, and chrome placeholders are omitted completely; fails_when=a
  // placeholder leaks into production mode; why_new=compile-out strategy (Erik, 2026-12-21); seam=vi.doMock of
  // SHOW_UNPORTED=false across all UI modules; no_claim=Vite dead-code elimination itself (checked on the real bundle in
  // scripts/test.sh and scripts/tests/run.sh).
  it("omits all unported commands, panels, shortcuts, menus, dialogs and chrome placeholders when SHOW_UNPORTED is false", async () => {
    vi.resetModules();
    vi.doMock("../src/ui/unported.js", () => ({
      SHOW_UNPORTED: false,
      DEVELOPER_WORDING,
      unported: () => DEVELOPER_WORDING,
      setUnportedWording: () => {},
    }));
    try {
      const [
        prodCommands,
        prodKeys,
        prodNavMenus,
        { AppBar: ProdAppBar },
        { Browser: ProdBrowser },
        { Timeline: ProdTimeline },
        { Toolbar: ProdToolbar },
        { NavBar: ProdNavBar },
        { DialogDock: ProdDialogDock, SketchPalette: ProdSketchPalette },
        { useStore: prodStore },
      ] = await Promise.all([
        import("../src/ui/commands.js"),
        import("../src/ui/keys.js"),
        import("../src/ui/viewport/navMenus.js"),
        import("../src/ui/shell/AppBar.js"),
        import("../src/ui/shell/Browser.js"),
        import("../src/ui/shell/Timeline.js"),
        import("../src/ui/shell/Toolbar.js"),
        import("../src/ui/viewport/NavBar.js"),
        import("../src/ui/dialogs/Dialogs.js"),
        import("../src/ui/store.js"),
      ]);

      expect(prodCommands.SOLID_PANELS).not.toContain("CONSTRUCT");
      expect(prodCommands.SOLID_PANELS).not.toContain("SELECT");
      expect(prodCommands.SKETCH_PANELS).not.toContain("SELECT");
      for (const [tab, panels] of [["SOLID", prodCommands.SOLID_PANELS], ["SKETCH", prodCommands.SKETCH_PANELS]] as const) {
        for (const p of panels) {
          const all = prodCommands.panelCommands(tab, p);
          const prom = prodCommands.promoted(tab, p);
          expect(all.length, `${tab}/${p}`).toBeGreaterThan(0);
          expect(prom.length, `${tab}/${p} promoted`).toBeGreaterThan(0);
          expect(all.every((c) => prodCommands.IMPLEMENTED.has(c.id)), `${tab}/${p} all implemented`).toBe(true);
          expect(prom.every((c) => prodCommands.IMPLEMENTED.has(c.id)), `${tab}/${p} promoted implemented`).toBe(true);
        }
      }
      expect(prodCommands.searchCommands("", () => true, []).every((c) => prodCommands.IMPLEMENTED.has(c.id))).toBe(true);
      expect(prodCommands.searchCommands("shell", () => true, []).map((c) => c.id)).not.toContain("solid.shell");

      // Unported keyboard shortcuts are ignored while implemented ones still resolve.
      const unportedWithKey = prodCommands.COMMANDS.find((c) => c.shortcut && !prodCommands.IMPLEMENTED.has(c.id) && !prodCommands.COMMANDS.some((o) => o.shortcut === c.shortcut && prodCommands.IMPLEMENTED.has(o.id)));
      if (unportedWithKey) expect(prodKeys.commandForKey(unportedWithKey.shortcut!, unportedWithKey.tab === "SKETCH", false)).toBeUndefined();
      expect(prodKeys.commandForKey("e", false, false)?.id).toBe("solid.extrude");

      // Style & Display menus omit unported rows and orphan Graphics / Assistant headings.
      const styleItems = prodNavMenus.styleMenuItems(DEFAULT_VIEW_SETTINGS, () => {});
      expect(styleItems).not.toContain("sep");
      expect(styleItems.filter((i) => typeof i === "object" && "label" in i).map((i) => i.label)).toEqual([
        "Shaded with edges",
        "Shaded",
        "Wireframe",
        "Shaded with hidden edges",
      ]);
      const dispItems = prodNavMenus.displayMenuItems(DEFAULT_VIEW_SETTINGS, false, () => {});
      expect(dispItems.filter((i) => typeof i === "object" && "label" in i).map((i) => i.label)).toEqual([
        "Grid",
        "Orthographic",
        "Perspective",
        "Perspective while orbiting, ortho on faces",
      ]);
      expect(dispItems.filter((i) => typeof i === "object" && "heading" in i).map((i) => i.heading)).toEqual(["Show", "Projection"]);

      prodStore.getState().openDialog({ kind: "extrude", sketch: "s1", profiles: [], direction: "one", reverse: false, extent: "distance", distance: "10 mm", operation: "new" });
      const el = document.body.appendChild(document.createElement("div"));
      const root = createRoot(el);
      act(() =>
        root.render(
          createElement(
            "div",
            null,
            createElement(ProdAppBar),
            createElement(ProdToolbar),
            createElement(ProdBrowser),
            createElement(ProdTimeline),
            createElement(ProdNavBar, { mode: null, setMode: () => {} }),
            createElement(ProdDialogDock),
            createElement(ProdSketchPalette),
          ),
        ),
      );
      expect(el.querySelector(".doctab.home")).toBeNull();
      expect(el.querySelector(".doctab .close")).toBeNull();
      expect(el.querySelector(".timeline .play")).toBeNull();
      expect(el.querySelector(".tlmarker")).toBeNull();
      expect(el.querySelector('.navbar button[aria-label="Continuous orbit"]')).toBeNull();
      expect(el.querySelector('.navbar button[aria-label="Display: grid, projection"]')).not.toBeNull();
      expect(el.querySelector(".workspace .name")?.textContent).toBe("DESIGN");
      expect(el.querySelector(".dialog .unported-field")).toBeNull();
      expect([...el.querySelectorAll(".dialog option")].map((o) => o.textContent)).not.toContain(`To Next ${DEVELOPER_WORDING.option}`);
      const settingsArrow = [...el.querySelectorAll(".brow")].find((r) => r.textContent?.includes("Document Settings"))!.querySelector(".arrow") as HTMLElement;
      act(() => settingsArrow.click());
      const unitsRow = [...el.querySelectorAll(".brow")].find((r) => r.textContent?.includes("Units: mm")) as HTMLElement;
      expect(unitsRow.classList.contains("unported")).toBe(false);
      expect(unitsRow.getAttribute("title")).toBe("Design units: millimetres");
      expect(el.querySelectorAll(".unported")).toHaveLength(0);
      act(() => root.unmount());
      el.remove();
    } finally {
      vi.doUnmock("../src/ui/unported.js");
      vi.resetModules();
    }
  });
});
