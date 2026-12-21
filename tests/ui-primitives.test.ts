// @vitest-environment happy-dom
// Stage T2–T5 tests: Base UI primitives, portal scoping into .nuocad-root, SideDock cleanup,
// ThemeGallery keyboard & ARIA semantics inside PreferencesWindow, and AppBar reactive theme menu.

import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  Checkbox,
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxInputGroup,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  Dialog,
  DialogBody,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  Kbd,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  PortalContainerProvider,
  Separator,
  Sheet,
  SheetBody,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  Switch,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  ToastDescription,
  ToastProvider,
  ToastRoot,
  ToastTitle,
  ToastViewport,
} from "../src/ui/components/ui/index.js";
import { PreferencesWindow } from "../src/ui/dialogs/Preferences.js";
import { openPreferences, pressPrefsButton } from "../src/ui/dialogs/prefsPages.js";
import { configurePrefsStorage, usePrefs } from "../src/ui/prefs.js";
import { AppBar } from "../src/ui/shell/AppBar.js";
import { SideDock, useSideDock } from "../src/ui/shell/SideDock.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

function render(node: ReactElement): HTMLDivElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("Base UI primitives (Stage T2)", () => {
  it("renders Button variants with data-slot and handles click", () => {
    const onClick = vi.fn();
    const el = render(createElement(Button, { variant: "outline", size: "xs", onClick }, "Extrude"));
    const btn = el.querySelector<HTMLButtonElement>('[data-slot="button"]');
    expect(btn?.textContent).toBe("Extrude");
    act(() => btn?.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("applies tabular-nums on numeric Input, InputGroupInput, and NumberFieldInput and steps values", () => {
    const onValueChange = vi.fn();
    const el = render(
      createElement(
        "div",
        null,
        createElement(Input, { numeric: true, "aria-label": "Offset", defaultValue: "12.50" }),
        createElement(
          InputGroup,
          null,
          createElement(InputGroupInput, { numeric: true, "aria-label": "Depth", defaultValue: "25" }),
          createElement(InputGroupAddon, null, "mm"),
        ),
        createElement(
          NumberField,
          { defaultValue: 10, step: 2.5, onValueChange },
          createElement(
            NumberFieldGroup,
            null,
            createElement(NumberFieldDecrement),
            createElement(NumberFieldInput, { "aria-label": "Distance" }),
            createElement(NumberFieldIncrement),
          ),
        ),
      ),
    );
    const input = el.querySelector<HTMLInputElement>('input[aria-label="Offset"]');
    expect(input?.className).toContain("tabular-nums");
    const grpInput = el.querySelector<HTMLInputElement>('input[aria-label="Depth"]');
    expect(grpInput?.className).toContain("tabular-nums");
    expect(el.querySelector('[data-slot="input-group-addon"]')?.textContent).toBe("mm");
    const numInput = el.querySelector<HTMLInputElement>('[data-slot="number-field-input"]');
    expect(numInput?.className).toContain("tabular-nums");
    const inc = el.querySelector<HTMLButtonElement>('[data-slot="number-field-increment"]');
    act(() => inc?.click());
    expect(onValueChange).toHaveBeenCalledWith(12.5, expect.anything());
  });

  it("toggles Checkbox, Switch, and renders Base UI Separator", () => {
    const onCheck = vi.fn();
    const onSwitch = vi.fn();
    const el = render(
      createElement(
        "div",
        null,
        createElement(Checkbox, { "aria-label": "Symmetric", onCheckedChange: onCheck }),
        createElement(Switch, { "aria-label": "Grid", onCheckedChange: onSwitch }),
        createElement(Separator, { orientation: "vertical" }),
      ),
    );
    const cb = el.querySelector<HTMLElement>('[data-slot="checkbox"]');
    const sw = el.querySelector<HTMLElement>('[data-slot="switch"]');
    act(() => cb?.click());
    act(() => sw?.click());
    expect(onCheck).toHaveBeenCalledWith(true, expect.anything());
    expect(onSwitch).toHaveBeenCalledWith(true, expect.anything());
    expect(el.querySelector('[role="separator"]')?.getAttribute("aria-orientation")).toBe("vertical");
  });

  it("scopes portaled Dialog, AlertDialog, Sheet, Combobox, and Toast inside PortalContainerProvider (.nuocad-root)", () => {
    const portalHost = document.createElement("div");
    portalHost.className = "nuocad-root";
    document.body.appendChild(portalHost);
    try {
      const el = render(
        createElement(
          PortalContainerProvider,
          { value: portalHost },
          createElement(
            "div",
            null,
            createElement(
              Dialog,
              { open: true },
              createElement(
                DialogPopup,
                null,
                createElement(DialogHeader, null, createElement(DialogTitle, null, "Hole Parameters")),
                createElement(
                  DialogBody,
                  null,
                  createElement(Badge, { variant: "warning" }, "M6"),
                  createElement(Kbd, null, "Esc"),
                ),
              ),
            ),
            createElement(
              AlertDialog,
              { open: true },
              createElement(
                AlertDialogPopup,
                null,
                createElement(
                  AlertDialogHeader,
                  null,
                  createElement(AlertDialogTitle, null, "Delete feature?"),
                  createElement(AlertDialogDescription, null, "Downstream fillets may fail."),
                ),
                createElement(AlertDialogFooter, null, createElement(AlertDialogClose, null, "Cancel")),
              ),
            ),
            createElement(
              Sheet,
              { open: true },
              createElement(
                SheetPopup,
                { side: "right" },
                createElement(SheetHeader, null, createElement(SheetTitle, null, "Inspector")),
                createElement(SheetBody, null, "Properties"),
              ),
            ),
            createElement(
              Combobox,
              { open: true, items: ["XY", "XZ", "YZ"] },
              createElement(ComboboxInputGroup, null, createElement(ComboboxInput, { "aria-label": "Plane" })),
              createElement(
                ComboboxPopup,
                null,
                createElement(ComboboxEmpty, null, "No planes"),
                createElement(ComboboxList, {
                  children: (item: string) => createElement(ComboboxItem, { key: item, value: item }, item),
                }),
              ),
            ),
            createElement(
              ToastProvider,
              null,
              createElement(
                ToastViewport,
                null,
                createElement(
                  ToastRoot,
                  { toast: { id: "t1", title: "Saved", description: "plate.nuocad" } },
                  createElement(ToastTitle, null, "Saved"),
                  createElement(ToastDescription, null, "plate.nuocad"),
                ),
              ),
            ),
            createElement(
              Tabs,
              { defaultValue: "a" },
              createElement(
                TabsList,
                null,
                createElement(TabsTab, { value: "a" }, "Solid"),
                createElement(TabsTab, { value: "b" }, "Sketch"),
              ),
              createElement(TabsPanel, { value: "a" }, "Panel A"),
              createElement(TabsPanel, { value: "b" }, "Panel B"),
            ),
          ),
        ),
      );
      expect(portalHost.textContent).toContain("Hole Parameters");
      expect(portalHost.textContent).toContain("Delete feature?");
      expect(portalHost.textContent).toContain("Inspector");
      expect(portalHost.textContent).toContain("Saved");
      expect(portalHost.querySelector('[data-slot="combobox-popup"]')).not.toBeNull();
      expect(el.textContent).toContain("Panel A");
      const tabB = el.querySelectorAll<HTMLElement>('[data-slot="tabs-tab"]')[1];
      act(() => tabB?.click());
      expect(el.textContent).toContain("Panel B");
    } finally {
      portalHost.remove();
    }
  });
});

describe("SideDock, ThemeGallery, and AppBar interactions", () => {
  it("keeps SideDock hidden until opened, clamps width, and cleans up resize listeners on pointercancel and unmount", () => {
    useSideDock.setState({ open: false, content: null, width: 360, title: "Assistant" });
    const el = render(createElement(SideDock));
    expect(el.querySelector('[data-slot="side-dock"]')).toBeNull();

    act(() => useSideDock.getState().setPanel({ title: "Agent Chat", content: createElement("div", null, "Hello CAD") }));
    const dock = el.querySelector<HTMLElement>('[data-slot="side-dock"]');
    expect(dock).not.toBeNull();
    expect(dock?.textContent).toContain("Hello CAD");

    // Drag start then pointercancel stops listening for subsequent pointermoves.
    const handle = el.querySelector<HTMLElement>('[role="separator"]')!;
    act(() => handle.dispatchEvent(new PointerEvent("pointerdown", { clientX: 500, bubbles: true })));
    act(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 460 })));
    expect(useSideDock.getState().width).toBe(400);
    act(() => window.dispatchEvent(new PointerEvent("pointercancel")));
    act(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 300 })));
    expect(useSideDock.getState().width).toBe(400);

    // Unmounting mid-drag also removes window listeners.
    act(() => handle.dispatchEvent(new PointerEvent("pointerdown", { clientX: 500, bubbles: true })));
    act(() => useSideDock.getState().setOpen(false));
    act(() => window.dispatchEvent(new PointerEvent("pointermove", { clientX: 350 })));
    expect(useSideDock.getState().width).toBe(400);

    act(() => useSideDock.getState().setWidth(9999));
    expect(useSideDock.getState().width).toBe(560);
    act(() => useSideDock.getState().setWidth(50));
    expect(useSideDock.getState().width).toBe(260);
    act(() => useSideDock.setState({ open: false, content: null, width: 360, title: "Assistant" }));
  });

  it("lets ThemeGallery cards work inside PreferencesWindow with proper ARIA radiogroup, sibling buttons, and Space/Enter", () => {
    const stopPrefs = configurePrefsStorage({ storage: null });
    try {
      const el = render(createElement(PreferencesWindow));
      act(() => openPreferences("Appearance"));
      const group = el.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Color palette"]');
      expect(group).not.toBeNull();
      const radios = group!.querySelectorAll<HTMLButtonElement>('button[role="radio"]');
      expect(radios.length).toBeGreaterThanOrEqual(6);
      // No nested buttons inside role="radio".
      for (const r of radios) expect(r.querySelector("button")).toBeNull();

      // Focusing a radio button and pressing Space must not be stolen by Preferences search input.
      const oceanRadio = [...radios].find((r) => r.getAttribute("aria-label") === "Color theme: Ocean")!;
      oceanRadio.focus();
      const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
      act(() => oceanRadio.dispatchEvent(space));
      expect(space.defaultPrevented).toBe(false);
      act(() => oceanRadio.click());
      expect(usePrefs.getState().prefs.theme_id).toBe("ocean");
      act(() => pressPrefsButton("ok"));
    } finally {
      stopPrefs();
    }
  });

  it("updates AppBar quick theme menu checkmarks reactively while stay-open menu remains open", () => {
    const stopPrefs = configurePrefsStorage({ storage: null });
    try {
      const el = render(createElement(AppBar));
      const themeBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Switch UI theme"]')!;
      act(() => themeBtn.click());
      const findItem = (label: string) =>
        [...el.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((item) => item.textContent?.includes(label));

      const lightItem = findItem("Light")!;
      expect(lightItem.getAttribute("aria-checked")).toBe("false");
      act(() => lightItem.click());
      // Menu stays open and checkmark updates reactively.
      expect(findItem("Light")?.getAttribute("aria-checked")).toBe("true");
      expect(findItem("Dark")?.getAttribute("aria-checked")).toBe("false");

      const emberItem = findItem("Ember")!;
      act(() => emberItem.click());
      expect(findItem("Ember")?.getAttribute("aria-checked")).toBe("true");
    } finally {
      stopPrefs();
    }
  });
});
