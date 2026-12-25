// @vitest-environment happy-dom
// Accessibility of the app shell (TODOS "Accessibility of the app shell"): the roles, names and states the menus, the
// dialog frame and the S box give assistive technology, and where the keyboard focus goes when they open and close.
// Rendered under happy-dom with the app's store (no runtime: nothing here needs one).

import { act, createElement, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { dialogKeyAction, Frame } from "../src/ui/dialogs/Dialogs";
import { SketchReportWindow } from "../src/ui/dialogs/SketchReport";
import { focusToRestore } from "../src/ui/shell/focus";
import { Menu, type MenuItem } from "../src/ui/shell/Menu";
import { SBox } from "../src/ui/shell/SBox";
import { restoreTitle, takeTitle } from "../src/ui/shell/Tooltips";
import { useStore } from "../src/ui/store";

let root: Root | null = null;
let host: HTMLElement | null = null;

function render(el: ReactElement): HTMLElement {
  host = document.createElement("div");
  host.className = "app";
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() => r.render(el));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  document.body.innerHTML = "";
});

const key = (k: string) => act(() => void dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

describe("menus", () => {
  const items: MenuItem[] = [
    { heading: "Selection filter" },
    { label: "Faces", checked: true, run: () => {} },
    "sep",
    { label: "Extrude", key: "E", run: () => {} },
    { label: "Loft", disabled: "not ported yet" },
  ];

  it("are a menu of items, checked and disabled ones said so", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    const el = render(createElement(Menu, { x: 10, y: 10, items, anchors: [opener], onClose: () => {} }));
    const menu = el.querySelector(".menu")!;
    expect(menu.getAttribute("role")).toBe("menu");
    const rows = [...menu.querySelectorAll(".row")];
    expect(rows.map((r) => r.getAttribute("role"))).toEqual(["menuitemcheckbox", "menuitem", "menuitem"]);
    expect(rows[0]!.getAttribute("aria-checked")).toBe("true");
    expect(rows[2]!.getAttribute("aria-disabled")).toBe("true");
    expect(menu.querySelector(".sep")!.getAttribute("role")).toBe("separator");
    expect(menu.querySelector(".heading")!.getAttribute("role")).toBe("presentation");
  });

  it("take the focus, light rows as the active descendant, and give the focus back when Tab closes them", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    let open = true;
    const el = render(createElement(Menu, { x: 10, y: 10, items, anchors: [opener], onClose: () => void (open = false) }));
    const menu = el.querySelector(".menu")!;
    expect(document.activeElement).toBe(menu);
    key("ArrowDown");
    const lit = menu.getAttribute("aria-activedescendant")!;
    expect(document.getElementById(lit)!.textContent).toContain("Faces");
    key("ArrowDown");
    expect(document.getElementById(menu.getAttribute("aria-activedescendant")!)!.textContent).toContain("Extrude");
    key("Tab");
    expect(open).toBe(false);
    act(() => root!.unmount());
    root = null;
    expect(document.activeElement).toBe(opener);
  });

  // Upstream #35471 (menu.rs enter_without_keyboard_cursor_consumes_key_without_picking_a_row).
  it("run a row on Enter only when the arrow keys chose it, and swallow Enter otherwise", () => {
    const ran: string[] = [];
    let open = true, behind = 0;
    const outside = (e: KeyboardEvent) => void (e.key === "Enter" && behind++);
    addEventListener("keydown", outside);
    const rows: MenuItem[] = [{ label: "Trim", run: () => void ran.push("Trim") }, { label: "Extend", run: () => void ran.push("Extend") }];
    const el = render(createElement(Menu, { x: 10, y: 10, items: rows, anchors: [], onClose: () => void (open = false) }));
    const enter = () => act(() => void el.querySelector(".menu")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    enter();
    // happy-dom's React listens for pointerover to tell a pointerenter.
    act(() => void el.querySelectorAll(".menu .row")[1]!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    expect(el.querySelector(".menu .row.lit")!.textContent).toBe("Extend");
    enter();
    expect([ran, open, behind]).toEqual([[], true, 0]);
    key("ArrowUp");
    enter();
    expect([ran, open, behind]).toEqual([["Trim"], false, 0]);
    removeEventListener("keydown", outside);
  });

  it("hand the focus to a dialog a row opens, so Esc and Enter reach it", () => {
    // A panel's drop-down as the toolbar has it: its label (focused by the click that opened it, as a browser does)
    // opens the menu, and the Extrude row closes the menu and opens the dialog in one go.
    function Panel() {
      const [open, setOpen] = useState<"menu" | "dialog" | null>("menu");
      return createElement(
        "div",
        null,
        createElement("button", { id: "label" }, "CREATE"),
        open === "menu" && createElement(Menu, { x: 10, y: 10, items: [{ label: "Extrude", run: () => setOpen("dialog") }], anchors: [document.getElementById("label")], onClose: () => setOpen(null) }),
        open === "dialog" && createElement(Frame, { title: "EXTRUDE", ok: { enabled: true, run: () => {} }, children: createElement("input") }),
      );
    }
    const el = render(createElement(Panel));
    const label = el.querySelector("#label") as HTMLButtonElement;
    label.focus();
    act(() => (el.querySelector(".menu .row") as HTMLElement).click());
    const dialog = el.querySelector(".dialog")!;
    expect(document.activeElement).toBe(dialog);
    expect(dialogKeyAction("Escape", document.activeElement, dialog, false)).toBe("cancel");
    expect(dialogKeyAction("Enter", document.activeElement, dialog, false)).toBe("apply");
  });
});

describe("focus given back", () => {
  it("only while the focus is still the popup's", () => {
    const before = document.createElement("button");
    const popup = document.createElement("div");
    const inside = document.createElement("input");
    const elsewhere = document.createElement("input");
    popup.append(inside);
    document.body.append(before, popup, elsewhere);
    expect(focusToRestore(before, inside, popup)).toBe(before);
    expect(focusToRestore(before, document.body, popup)).toBe(before);
    expect(focusToRestore(before, elsewhere, popup)).toBeNull(); // the user moved on
    expect(focusToRestore(document.body, inside, popup)).toBeNull();
    before.remove();
    expect(focusToRestore(before, inside, popup)).toBeNull();
  });
});

describe("the dialog frame", () => {
  it("is a dialog named by its title, with a named fold button", () => {
    const el = render(createElement(Frame, { title: "EXTRUDE", ok: { enabled: true, run: () => {} }, children: createElement("input") }));
    const d = el.querySelector(".dialog")!;
    expect(d.getAttribute("role")).toBe("dialog");
    expect(document.getElementById(d.getAttribute("aria-labelledby")!)!.textContent).toBe("EXTRUDE");
    const fold = d.querySelector(".fold")!;
    expect(fold.getAttribute("aria-label")).toBe("Collapse");
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(d.querySelector(".chev")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("takes the focus when nothing has it, and Enter and Esc still reach it", () => {
    let applied = 0;
    const el = render(createElement(Frame, { title: "FILLET", ok: { enabled: true, run: () => void applied++ }, children: null }));
    const d = el.querySelector(".dialog")!;
    expect(document.activeElement).toBe(d);
    expect(dialogKeyAction("Enter", d, d, false)).toBe("apply");
    expect(dialogKeyAction("Escape", d, d, false)).toBe("cancel");
    act(() => void d.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(applied).toBe(1);
  });

  it("takes the focus from the toolbar button that started its command, and gives it back", () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus(); // a browser focuses a clicked button
    const el = render(createElement(Frame, { title: "EXTRUDE", children: null }));
    expect(document.activeElement).toBe(el.querySelector(".dialog"));
    act(() => root!.unmount());
    root = null;
    expect(document.activeElement).toBe(button);
  });

  it("leaves the focus where it is when a field has it (a value box on the canvas)", () => {
    const box = document.createElement("input");
    document.body.append(box);
    box.focus();
    render(createElement(Frame, { title: "EXTRUDE", children: null }));
    expect(document.activeElement).toBe(box);
  });

  it("gives the focus back when it closes", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const el = render(createElement(Frame, { title: "EXTRUDE", children: createElement("input", { id: "distance" }) }));
    (el.querySelector("#distance") as HTMLInputElement).focus();
    act(() => root!.unmount());
    root = null;
    expect(document.activeElement).toBe(opener);
  });
});

// Upstream #33315 (navigation.rs an_open_window_keeps_the_view_keys_until_a_click_in_the_view).
describe("the arrow keys", () => {
  it("stay in a window with the focus, and turn the view once it has none", async () => {
    const { installKeys } = await import("../src/ui/keys");
    const { usePrefsWindow } = await import("../src/ui/dialogs/prefsPages");
    const { camera, DEFAULT_CAMERA } = await import("../src/ui/viewport/camera");
    const uninstall = installKeys();
    const turns = () => {
      camera.set(DEFAULT_CAMERA);
      const at = document.activeElement ?? document.body;
      at.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      at.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowLeft", bubbles: true }));
      return camera.goal().yaw !== DEFAULT_CAMERA.yaw;
    };
    try {
      const el = render(createElement(Frame, { title: "DESIGN PROPERTIES", window: { cancel: () => {}, error: null }, children: null }));
      expect(document.activeElement).toBe(el.querySelector(".dialog")); // opened, nothing in it focused
      expect(turns()).toBe(false);
      (document.activeElement as HTMLElement).blur(); // a click in the view
      expect(turns()).toBe(true);
      (el.querySelector(".dialog") as HTMLElement).focus(); // a press on the window
      expect(turns()).toBe(false);
      act(() => root!.unmount());
      expect(turns()).toBe(true);

      // The command dialog leaves the view its keys until something in it has the focus.
      const cmd = render(createElement(Frame, { title: "EXTRUDE", children: null }));
      expect(document.activeElement).toBe(cmd.querySelector(".dialog"));
      expect(turns()).toBe(true);
      (cmd.querySelector(".fold") as HTMLElement).focus();
      expect(turns()).toBe(false);
      act(() => root!.unmount());

      // A modal window keeps them with nothing focused.
      (document.activeElement as HTMLElement | null)?.blur();
      usePrefsWindow.setState({ open: true });
      expect(turns()).toBe(false);
      usePrefsWindow.setState({ open: false });

      // The Sketch Report takes the keyboard as it opens, and gives it back as it closes.
      render(createElement(SketchReportWindow));
      act(() => useStore.setState({ sketchReport: "s1" }));
      expect(turns()).toBe(false);
      act(() => useStore.setState({ sketchReport: null }));
      expect(turns()).toBe(true);
    } finally {
      usePrefsWindow.setState({ open: false });
      uninstall();
    }
  });
});

describe("the S box", () => {
  it("is a combobox over a listbox whose lit option is its active descendant", () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    const el = render(createElement(SBox));
    act(() => useStore.getState().openSBox({ x: 20, y: 20 }));
    const input = el.querySelector(".sbox input")!;
    expect(el.querySelector(".sbox")!.getAttribute("role")).toBe("dialog");
    expect(input.getAttribute("role")).toBe("combobox");
    expect(document.activeElement).toBe(input);
    const list = document.getElementById(input.getAttribute("aria-controls")!)!;
    expect(list.getAttribute("role")).toBe("listbox");
    const options = list.querySelectorAll('[role="option"]');
    expect(options.length).toBeGreaterThan(1);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]!.id);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    act(() => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1]!.id);
    act(() => useStore.getState().openSBox(null));
    expect(document.activeElement).toBe(opener);
  });
});

describe("tooltips and names", () => {
  it("an icon button keeps its title as its name while its tooltip shows; a labelled control keeps its label", () => {
    const icon = document.createElement("button");
    icon.title = "Undo (Ctrl+Z)";
    const labelled = document.createElement("div");
    labelled.textContent = "Loft";
    labelled.title = "not ported yet";
    takeTitle(icon);
    takeTitle(labelled);
    expect(icon.getAttribute("aria-label")).toBe("Undo (Ctrl+Z)");
    expect(labelled.hasAttribute("aria-label")).toBe(false);
    restoreTitle(icon);
    expect(icon.hasAttribute("aria-label")).toBe(false);
    expect(icon.title).toBe("Undo (Ctrl+Z)");
  });
});
