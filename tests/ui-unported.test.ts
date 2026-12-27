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
import { SBox } from "../src/ui/shell/SBox.js";
import { Timeline } from "../src/ui/shell/Timeline.js";
import { Toolbar } from "../src/ui/shell/Toolbar.js";
import { useStore } from "../src/ui/store.js";
import { DEVELOPER_WORDING, setUnportedWording, SHOW_UNPORTED, unported } from "../src/ui/unported.js";
import { VISITOR_WORDING } from "../src/ui/unportedVisitor.js";
import { AUTO_COMMANDS, DATUM_COMMANDS } from "../src/ops/construct.js";
import { NavBar } from "../src/ui/viewport/NavBar.js";
import { displayMenuItems } from "../src/ui/viewport/navMenus.js";
import { DEFAULT_VIEW_SETTINGS } from "../src/ui/viewport/viewSettings.js";
import { connected } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** What a visitor must not read: porting words, the ledger and its states, the project's internal names, command ids. */
const INTERNAL = /\bport|ledger|not_started|solidcraft|upstream|NuoCAD|\b[a-z]+\.[a-z_]+(\.[a-z_]+)*\b/;

const UNPORTED_COMMAND = COMMANDS.find((c) => !IMPLEMENTED.has(c.id))!.id;
const UNPORTED_LABEL = COMMANDS.find((c) => c.id === UNPORTED_COMMAND)!.label;

/** The search box's rows once `text` is typed into it. */
function searchRows(el: HTMLElement, text: string): HTMLElement[] {
  const input = el.querySelector<HTMLInputElement>(".sbox input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return [...el.querySelectorAll<HTMLElement>(".sbox .row")];
}
const labelled = (label: string) => (r: HTMLElement) => r.querySelector(".name")?.textContent === label;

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
  // (Erik, 2026-12-21); seam=AppBar, Timeline, Toolbar, NavBar, Browser, Menu, DialogDock, SketchPalette, styles/shell.css;
  // no_claim=visual layout.
  it("marks dev placeholders with .unported, tooltips, and click feedback", async () => {
    expect(SHOW_UNPORTED).toBe(true);
    // The placeholder highlight lives in the shell stylesheet; light theme is `.nuocad-root` without `.dark`.
    const css = fs.readFileSync(path.resolve(import.meta.dirname, "../src/ui/styles/shell.css"), "utf8");
    expect(css).toContain(".menu .row.unported");
    expect(css).toContain(".navbar button.unported");
    expect(css).toContain(".timeline .play.unported");
    expect(css).toContain(".appbar .doctab .close.unported");
    expect(css).toContain(".nuocad-root:not(.dark) .unported");
    // dialogs.css's .btn comes later in the same layer: the Sketch Palette's placeholder buttons need .btn.unported.
    expect(css).toContain(".btn.unported");
    expect(css).toContain(".nuocad-root:not(.dark) .btn.unported");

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

    // A panel with no command NuoCAD has shows its dash, whose tooltip and click say so.
    const dash = el.querySelector(".panel.unported .dash") as HTMLButtonElement | null;
    if (dash) {
      expect(dash.getAttribute("title")).toBe(DEVELOPER_WORDING.control);
      act(() => dash.click());
      expect(useStore.getState().status?.text).toContain(DEVELOPER_WORDING.control);
    }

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

      // CONSTRUCT is ported whole: two planes measured from one, Plane, Axis and Point, and the 20 commands they choose from.
      expect(prodCommands.panelCommands("SOLID", "CONSTRUCT").map((c) => c.id).sort()).toEqual(["construct.plane.offset", "construct.plane.at_angle", ...AUTO_COMMANDS, ...DATUM_COMMANDS].sort());
      // SELECT holds the selection mode and the filters, and no command.
      expect(prodCommands.SOLID_PANELS).toContain("SELECT");
      expect(prodCommands.SKETCH_PANELS).toContain("SELECT");
      for (const [tab, panels] of [["SOLID", prodCommands.SOLID_PANELS], ["SKETCH", prodCommands.SKETCH_PANELS]] as const) {
        for (const p of panels.filter((x) => x !== "SELECT")) {
          const all = prodCommands.panelCommands(tab, p);
          const prom = prodCommands.promoted(tab, p);
          expect(all.length, `${tab}/${p}`).toBeGreaterThan(0);
          expect(prom.length, `${tab}/${p} promoted`).toBeGreaterThan(0);
          expect(all.every((c) => prodCommands.IMPLEMENTED.has(c.id)), `${tab}/${p} all implemented`).toBe(true);
          expect(prom.every((c) => prodCommands.IMPLEMENTED.has(c.id)), `${tab}/${p} promoted implemented`).toBe(true);
        }
      }
      expect(prodCommands.searchCommands("", () => true, []).every((c) => prodCommands.IMPLEMENTED.has(c.id))).toBe(true);
      expect(prodCommands.searchCommands("draft", () => true, []).map((c) => c.id)).not.toContain("solid.draft");

      // Unported keyboard shortcuts are ignored while implemented ones still resolve, and a shortcut two implemented
      // commands share (M: solid.move and sketch.move) runs the one of the mode the view is in.
      const unportedWithKey = prodCommands.COMMANDS.find((c) => c.shortcut && !prodCommands.IMPLEMENTED.has(c.id) && !prodCommands.COMMANDS.some((o) => o.shortcut === c.shortcut && prodCommands.IMPLEMENTED.has(o.id)));
      if (unportedWithKey) expect(prodKeys.commandForKey(unportedWithKey.shortcut!, unportedWithKey.tab === "SKETCH", false)).toBeUndefined();
      expect(prodCommands.IMPLEMENTED.has("solid.press_pull")).toBe(false); // another unported shortcut is needed here once it is ported
      expect(prodKeys.commandForKey("q", false, false)).toBeUndefined();
      expect(prodKeys.commandForKey("m", false, false)?.id).toBe("solid.move");
      expect(prodKeys.commandForKey("m", true, false)?.id).toBe("sketch.move");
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

  // Value: protects=Menu keyboard navigation skips unported items (ArrowDown/ArrowUp never lights them, Enter cannot
  // invoke them) and clicking an unported item keeps the menu open while reporting status; fails_when=Menu's enabled
  // filter drops !it.unported or click calls onClose/run for an unported row; why_new=unported MenuItem field is new
  // (2026-12-21); seam=none; no_claim=pointer styling.
  it("skips unported menu rows during keyboard navigation and keeps the menu open on click", () => {
    const ranFillet = vi.fn();
    const ranChamfer = vi.fn();
    const ranMeasure = vi.fn();
    const onClose = vi.fn();
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    act(() =>
      root.render(
        createElement(Menu, {
          x: 0,
          y: 0,
          onClose,
          items: [
            { label: "Fillet", run: ranFillet },
            { label: "Chamfer", unported: DEVELOPER_WORDING.control, run: ranChamfer },
            { label: "Measure", run: ranMeasure },
          ],
        }),
      ),
    );
    const menu = el.querySelector(".menu") as HTMLElement;
    const key = (k: string) => act(() => void dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

    key("ArrowDown");
    expect(document.getElementById(menu.getAttribute("aria-activedescendant")!)?.textContent).toContain("Fillet");
    key("ArrowDown");
    // Must jump past unported "Chamfer" straight to "Measure".
    expect(document.getElementById(menu.getAttribute("aria-activedescendant")!)?.textContent).toContain("Measure");
    key("ArrowUp");
    expect(document.getElementById(menu.getAttribute("aria-activedescendant")!)?.textContent).toContain("Fillet");

    const chamfer = [...el.querySelectorAll(".menu .row")].find((r) => r.textContent?.includes("Chamfer")) as HTMLElement;
    expect(chamfer.classList.contains("unported")).toBe(true);
    expect(chamfer.getAttribute("aria-disabled")).toBe("true");
    // Hovering an unported row clears lit so Enter cannot activate it.
    act(() => {
      chamfer.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    expect(menu.getAttribute("aria-activedescendant")).toBeNull();
    key("Enter");
    expect(ranChamfer).not.toHaveBeenCalled();
    expect(ranFillet).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Clicking an unported row reports status without closing the menu or calling run.
    act(() => chamfer.click());
    expect(useStore.getState().status?.text).toBe(`Chamfer: ${DEVELOPER_WORDING.control}`);
    expect(ranChamfer).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    act(() => root.unmount());
    el.remove();
  });

  // Value: protects=all unported dialog controls (Combine New Component, Fillet Radius Type & Tangent Chain, Offset
  // Instances, two-sided Extrude Extent Type 2, Sweep Follow Direction) and SketchPalette LineTypeRow (with an active
  // sketch) are shown with feedback in dev and omitted in production, while SweepDialog preserves an existing
  // directional sweep's Follow Direction option in production; fails_when=any dialog or LineTypeRow leaks an unported
  // control in prod or SweepDialog drops a real d.direction; why_new=dev-only placeholder gating across dialogs and
  // SketchPalette (2026-12-21); seam=vi.doMock of SHOW_UNPORTED=false; no_claim=Vite DCE.
  it("gates Combine, Fillet, Offset, two-sided Extrude, Sweep Follow Direction, and open-sketch LineTypeRow by SHOW_UNPORTED", async () => {
    await connected();
    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);

    // Dev mode: Combine, Fillet, Offset, two-sided Extrude, and Sweep (without direction) all show unported controls.
    const renderDlg = (dlg: Parameters<ReturnType<typeof useStore.getState>["openDialog"]>[0]) => {
      act(() => {
        useStore.getState().openDialog(dlg);
        root.render(createElement(DialogDock));
      });
    };

    renderDlg({ kind: "combine", target: null, tools: [], operation: "join", keepTools: false, active: "target" });
    const combineField = el.querySelector(".dialog .unported-field.unported") as HTMLElement;
    expect(combineField.getAttribute("title")).toBe(DEVELOPER_WORDING.combineNewComponent);
    act(() => combineField.click());
    expect(useStore.getState().status?.text).toBe(DEVELOPER_WORDING.combineNewComponent);

    renderDlg({ kind: "fillet", edges: [], radius: "2 mm" });
    const filletFields = [...el.querySelectorAll(".dialog .unported-field.unported")] as HTMLElement[];
    expect(filletFields.map((f) => f.getAttribute("title"))).toEqual([DEVELOPER_WORDING.tangentChains]);
    const filletTypes = [...el.querySelectorAll(".dialog option")] as HTMLOptionElement[];
    expect(filletTypes.filter((o) => !o.disabled).map((o) => o.textContent)).toEqual(["Constant radius", "Full round"]);
    expect(filletTypes.filter((o) => o.disabled).map((o) => o.textContent)).toContain(`Two distance ${DEVELOPER_WORDING.option}`);

    renderDlg({ kind: "offset", curves: [], mode: "one", distance: "2 mm", distance2: "2 mm", flip: false, chain: false });
    expect(el.querySelector(".dialog .unported-field.unported")?.getAttribute("title")).toBe(DEVELOPER_WORDING.stackedOffsets);

    renderDlg({ kind: "extrude", sketch: "s1", profiles: [], direction: "two", reverse: false, extent: "distance", distance: "10 mm", extent2: "distance", distance2: "5 mm", operation: "new" });
    expect([...el.querySelectorAll(".dialog option")].map((o) => o.textContent)).toContain(`To Object ${DEVELOPER_WORDING.option}`);

    renderDlg({ kind: "sweep", sketch: "s1", profiles: [], path: [], orientation: "perpendicular" });
    const devSweepDir = [...el.querySelectorAll(".dialog option")].find((o) => o.getAttribute("value") === "direction") as HTMLOptionElement;
    expect(devSweepDir.disabled).toBe(true);
    expect(devSweepDir.textContent).toBe(`Follow Direction ${DEVELOPER_WORDING.option}`);

    // Capture a real open-sketch snapshot from the runtime for the SHOW_UNPORTED=false SketchPalette check below.
    await act(async () => {
      useStore.getState().openDialog(null);
      await useStore.getState().mutate({ op: "execute", id: "sketch.create", params: { plane: "XY" } }, "open sketch");
    });
    const openSketchSnap = useStore.getState().snapshot!;

    act(() => root.unmount());
    el.remove();

    // Production mode (SHOW_UNPORTED = false).
    vi.resetModules();
    vi.doMock("../src/ui/unported.js", () => ({
      SHOW_UNPORTED: false,
      DEVELOPER_WORDING,
      unported: () => DEVELOPER_WORDING,
      setUnportedWording: () => {},
    }));
    try {
      const [{ DialogDock: ProdDialogDock, SketchPalette: ProdSketchPalette }, { useStore: prodStore }] = await Promise.all([
        import("../src/ui/dialogs/Dialogs.js"),
        import("../src/ui/store.js"),
      ]);
      const prodEl = document.body.appendChild(document.createElement("div"));
      const prodRoot = createRoot(prodEl);
      const renderProdDlg = (dlg: Parameters<ReturnType<typeof prodStore.getState>["openDialog"]>[0]) => {
        act(() => {
          prodStore.getState().openDialog(dlg);
          prodRoot.render(createElement(ProdDialogDock));
        });
      };

      renderProdDlg({ kind: "combine", target: null, tools: [], operation: "join", keepTools: false, active: "target" });
      expect(prodEl.querySelectorAll(".unported, .unported-field")).toHaveLength(0);

      renderProdDlg({ kind: "fillet", edges: [], radius: "2 mm" });
      expect(prodEl.querySelectorAll(".unported, .unported-field")).toHaveLength(0);

      renderProdDlg({ kind: "offset", curves: [], mode: "one", distance: "2 mm", distance2: "2 mm", flip: false, chain: false });
      expect(prodEl.querySelectorAll(".unported, .unported-field")).toHaveLength(0);

      renderProdDlg({ kind: "extrude", sketch: "s1", profiles: [], direction: "two", reverse: false, extent: "distance", distance: "10 mm", extent2: "distance", distance2: "5 mm", operation: "new" });
      expect([...prodEl.querySelectorAll(".dialog option")].map((o) => o.textContent)).not.toContain(`To Object ${DEVELOPER_WORDING.option}`);

      // Sweep without direction omits Follow Direction; Sweep WITH an existing direction preserves it enabled.
      renderProdDlg({ kind: "sweep", sketch: "s1", profiles: [], path: [], orientation: "perpendicular" });
      expect([...prodEl.querySelectorAll(".dialog option")].find((o) => o.getAttribute("value") === "direction")).toBeUndefined();

      renderProdDlg({ kind: "sweep", sketch: "s1", profiles: [], path: [], orientation: "direction", direction: [0, 0, 1] });
      const prodSweepDir = [...prodEl.querySelectorAll(".dialog option")].find((o) => o.getAttribute("value") === "direction") as HTMLOptionElement;
      expect(prodSweepDir).toBeDefined();
      expect(prodSweepDir.disabled).toBe(false);
      expect(prodSweepDir.textContent).toBe("Follow Direction (0, 0, 1)");

      // Open-sketch SketchPalette LineTypeRow in production renders only Normal and Construction.
      act(() => {
        prodStore.getState().openDialog(null);
        prodStore.setState({ snapshot: openSketchSnap });
        prodRoot.render(createElement(ProdSketchPalette));
      });
      const lineBtns = [...prodEl.querySelectorAll(".linetype button")].map((b) => b.getAttribute("aria-label"));
      expect(lineBtns).toEqual(["Normal", "Construction"]);
      expect(prodEl.querySelectorAll(".unported")).toHaveLength(0);

      act(() => prodRoot.unmount());
      prodEl.remove();
    } finally {
      vi.doUnmock("../src/ui/unported.js");
      vi.resetModules();
    }
  });

  // Value: protects=SBox highlights unported commands in dev and omits them in prod; AppBar Help menu includes Keyboard
  // Shortcuts in dev and omits it in prod; Timeline context menu includes Rename/Suppress/Roll History in dev and omits
  // them in prod; Toolbar workspace card and CONSTRUCT's dropdown carries .unported feedback in dev;
  // fails_when=any shell menu or SBox leaks unported placeholders in prod or loses .unported in dev; why_new=dev-only
  // placeholders across SBox, AppBar Help, Timeline context menu, and Toolbar (2026-12-21); seam=vi.doMock of
  // SHOW_UNPORTED=false; no_claim=Vite DCE.
  it("marks SBox, AppBar Help, Timeline context menu, and Toolbar dropdowns in dev and omits unported rows in prod", async () => {
    await connected();
    await useStore.getState().mutate({ op: "execute", id: "sketch.create", params: { plane: "XY" } }, "open sketch");
    await useStore.getState().mutate({ op: "execute", id: "sketch.finish", params: {} }, "finish sketch");
    const rect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("toolbar") ? ({ x: 0, y: 0, left: 0, top: 0, width: 1920, height: 92, right: 1920, bottom: 92 } as DOMRect) : rect.call(this);
    });

    const el = document.body.appendChild(document.createElement("div"));
    const root = createRoot(el);
    act(() => {
      useStore.getState().openSBox({ x: 10, y: 10 });
      root.render(createElement("div", null, createElement(AppBar), createElement(Toolbar), createElement(Timeline), createElement(SBox)));
    });

    // Dev SBox: includes unported rows with .unported and implemented rows without .unported.
    // The unported one is searched for: with nothing typed the box lists 80 commands, those that can run first.
    expect([...el.querySelectorAll(".sbox .row")].some((r) => !r.classList.contains("unported"))).toBe(true);
    expect(searchRows(el, UNPORTED_LABEL).find(labelled(UNPORTED_LABEL))?.classList.contains("unported")).toBe(true);
    act(() => useStore.getState().openSBox(null));

    // Dev Toolbar workspace card: tooltip, .unported caret, and click status.
    const workspace = el.querySelector(".workspace") as HTMLElement;
    expect(workspace.getAttribute("title")).toBe(DEVELOPER_WORDING.workspaces);
    expect(workspace.querySelector(".unported")).not.toBeNull();
    act(() => workspace.click());
    expect(useStore.getState().status?.text).toBe(DEVELOPER_WORDING.workspaces);

    // The toolbar's SELECT menu is the selection mode's; CONSTRUCT's has no unported rows left.
    const selectLabel = [...el.querySelectorAll(".panel .plabel")].find((b) => b.textContent?.includes("SELECT")) as HTMLButtonElement;
    act(() => selectLabel.click());
    expect(el.querySelectorAll(".menu .row.unported")).toHaveLength(0);
    expect([...el.querySelectorAll('.menu .row[aria-checked="true"]')].some((r) => r.textContent?.includes("Faces & edges"))).toBe(true);
    act(() => selectLabel.click());

    const constructLabel = [...el.querySelectorAll(".panel .plabel")].find((b) => b.textContent?.includes("CONSTRUCT")) as HTMLButtonElement;
    act(() => constructLabel.click());
    expect(el.querySelectorAll(".menu .row").length).toBeGreaterThan(20);
    expect(el.querySelectorAll(".menu .row.unported")).toHaveLength(0);
    act(() => constructLabel.click());

    // Dev AppBar Help menu includes Keyboard Shortcuts with .unported.
    const helpBtn = el.querySelector('.appbar button[title="Help"]') as HTMLButtonElement;
    act(() => helpBtn.click());
    const kbRow = [...el.querySelectorAll(".menu .row")].find((r) => r.textContent?.includes("Keyboard Shortcuts")) as HTMLElement;
    expect(kbRow.classList.contains("unported")).toBe(true);
    act(() => helpBtn.click());

    // Dev Timeline feature context menu includes Rename, Suppress Features, Roll History Marker Here with .unported.
    const tlItem = el.querySelector(".tlitem") as HTMLElement;
    act(() => {
      tlItem.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
    });
    const devTlUnported = [...el.querySelectorAll(".menu .row.unported")].map((r) => r.textContent);
    expect(devTlUnported).toEqual(expect.arrayContaining(["Rename", "Suppress Features", "Roll History Marker Here"]));
    const finishedSnap = useStore.getState().snapshot!;

    act(() => root.unmount());
    el.remove();

    // Production mode (SHOW_UNPORTED = false).
    vi.resetModules();
    vi.doMock("../src/ui/unported.js", () => ({
      SHOW_UNPORTED: false,
      DEVELOPER_WORDING,
      unported: () => DEVELOPER_WORDING,
      setUnportedWording: () => {},
    }));
    try {
      const [{ AppBar: ProdAppBar }, { Timeline: ProdTimeline }, { SBox: ProdSBox }, { useStore: prodStore }] = await Promise.all([
        import("../src/ui/shell/AppBar.js"),
        import("../src/ui/shell/Timeline.js"),
        import("../src/ui/shell/SBox.js"),
        import("../src/ui/store.js"),
      ]);
      const prodEl = document.body.appendChild(document.createElement("div"));
      const prodRoot = createRoot(prodEl);
      act(() => {
        prodStore.setState({ snapshot: finishedSnap });
        prodStore.getState().openSBox({ x: 10, y: 10 });
        prodRoot.render(createElement("div", null, createElement(ProdAppBar), createElement(ProdTimeline), createElement(ProdSBox)));
      });

      // Prod SBox has rows, zero .unported.
      expect(prodEl.querySelectorAll(".sbox .row").length).toBeGreaterThan(0);
      expect(prodEl.querySelectorAll(".sbox .row.unported")).toHaveLength(0);
      expect(searchRows(prodEl, UNPORTED_LABEL).some(labelled(UNPORTED_LABEL))).toBe(false);
      act(() => prodStore.getState().openSBox(null));

      // Prod AppBar Help menu omits Keyboard Shortcuts.
      const prodHelpBtn = prodEl.querySelector('.appbar button[title="Help"]') as HTMLButtonElement;
      act(() => prodHelpBtn.click());
      expect([...prodEl.querySelectorAll(".menu .row")].map((r) => r.textContent)).not.toContain("Keyboard Shortcuts");
      expect(prodEl.querySelectorAll(".menu .row.unported")).toHaveLength(0);
      act(() => prodHelpBtn.click());

      // Prod Timeline context menu omits Rename, Suppress Features, Roll History Marker Here.
      const prodTlItem = prodEl.querySelector(".tlitem") as HTMLElement;
      act(() => {
        prodTlItem.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
      });
      const prodTlLabels = [...prodEl.querySelectorAll(".menu .row")].map((r) => r.textContent);
      expect(prodTlLabels).toContain("Edit Sketch");
      expect(prodTlLabels).not.toContain("Rename");
      expect(prodTlLabels).not.toContain("Suppress Features");
      expect(prodTlLabels).not.toContain("Roll History Marker Here");
      expect(prodEl.querySelectorAll(".menu .row.unported")).toHaveLength(0);

      act(() => prodRoot.unmount());
      prodEl.remove();
    } finally {
      vi.doUnmock("../src/ui/unported.js");
      vi.resetModules();
    }
  });
});
