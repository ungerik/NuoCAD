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
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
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
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  PortalContainerProvider,
  RadioGroup,
  RadioItem,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Separator,
  Sheet,
  SheetBody,
  SheetHeader,
  SheetPopup,
  SheetTitle,
  Skeleton,
  Spinner,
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
  Tooltip,
  TooltipPopup,
  TooltipProvider,
  TooltipTrigger,
} from "../src/ui/components/ui/index.js";
import { PreferencesWindow } from "../src/ui/dialogs/Preferences.js";
import { openPreferences, pressPrefsButton } from "../src/ui/dialogs/prefsPages.js";
import { installKeys } from "../src/ui/keys.js";
import { cn } from "../src/ui/lib/cn.js";
import { configurePrefsStorage, setPrefs, usePrefs, type PrefsStorage } from "../src/ui/prefs.js";
import { AppBar } from "../src/ui/shell/AppBar.js";
import { SideDock, useSideDock } from "../src/ui/shell/SideDock.js";
import { useStore } from "../src/ui/store.js";
import { createVividThemeColors } from "../src/ui/theme/colors.js";
import { DEFAULT_THEME_ID } from "../src/ui/theme/palettes.js";
import { configureThemes, findTheme, installCustomTheme, resolveActiveTheme } from "../src/ui/theme/registry.js";

/** Imports `theme` as a JSON file through ThemeGallery's file input in `el`. */
async function importFile(el: HTMLElement, theme: unknown): Promise<void> {
  const fileInput = el.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File([JSON.stringify(theme)], "theme.json", { type: "application/json" });
  Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
  await act(async () => {
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
}

function freshPrefsStorage(): PrefsStorage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
  };
}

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
  useSideDock.setState({ open: false, content: null, width: 360, title: "Assistant" });
});

describe("Base UI primitives (Stage T2)", () => {
  it("renders Button variants with data-slot, preserves unstyled class hooks, and merges custom text-2xs..5xs sizes in cn()", () => {
    const onClick = vi.fn();
    const el = render(
      createElement(
        "div",
        null,
        createElement(Button, { variant: "outline", size: "xs", onClick }, "Extrude"),
        createElement(Button, { variant: "unstyled", size: "unstyled", className: "tbbtn active" }, "Line"),
        createElement(Input, { unstyled: true, numeric: true, className: "pcode", "aria-label": "Code" }),
      ),
    );
    const buttons = el.querySelectorAll<HTMLButtonElement>('[data-slot="button"]');
    expect(buttons[0]?.textContent).toBe("Extrude");
    act(() => buttons[0]?.click());
    expect(onClick).toHaveBeenCalledTimes(1);
    // Unstyled Button and Input must not inject conflicting @layer utilities sizing/background classes.
    expect(buttons[1]?.className).toBe("tbbtn active");
    const unstyledInput = el.querySelector<HTMLInputElement>('input[aria-label="Code"]');
    expect(unstyledInput?.className).toBe("cad-num tabular-nums pcode");
    expect(cn("text-2xs text-muted-foreground")).toBe("text-2xs text-muted-foreground");
    expect(cn("text-3xs text-foreground")).toBe("text-3xs text-foreground");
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

  it("renders RadioGroup, Popover, Menu, Select, Tooltip, Collapsible, ScrollArea, Skeleton, and Spinner", () => {
    const portalHost = document.createElement("div");
    portalHost.className = "nuocad-root";
    document.body.appendChild(portalHost);
    const onRadio = vi.fn();
    try {
      const el = render(
        createElement(
          PortalContainerProvider,
          { value: portalHost },
          createElement(
            TooltipProvider,
            null,
            createElement(
              RadioGroup,
              { defaultValue: "mm", onValueChange: onRadio },
              createElement(RadioItem, { value: "mm", "aria-label": "Millimeters" }),
              createElement(RadioItem, { value: "in", "aria-label": "Inches" }),
            ),
            createElement(
              Popover,
              { open: true },
              createElement(PopoverTrigger, null, "Options"),
              createElement(PopoverPopup, null, "Popover body"),
            ),
            createElement(
              Menu,
              { open: true },
              createElement(MenuTrigger, null, "Actions"),
              createElement(
                MenuPopup,
                null,
                createElement(MenuItem, null, "Rename"),
                createElement(MenuSeparator),
                createElement(MenuItem, null, "Delete"),
              ),
            ),
            createElement(
              Select,
              { open: true, defaultValue: "solid" },
              createElement(SelectTrigger, null, createElement(SelectValue)),
              createElement(
                SelectPopup,
                null,
                createElement(SelectItem, { value: "solid" }, "Solid"),
                createElement(SelectItem, { value: "surface" }, "Surface"),
              ),
            ),
            createElement(
              Tooltip,
              { open: true },
              createElement(TooltipTrigger, null, "Hover"),
              createElement(TooltipPopup, null, "Extrude (E)"),
            ),
            createElement(
              Collapsible,
              { defaultOpen: false },
              createElement(CollapsibleTrigger, null, "More"),
              createElement(CollapsiblePanel, null, "Extra fields"),
            ),
            createElement(ScrollArea, { className: "h-12" }, "Scrollable content"),
            createElement(Skeleton, { className: "h-3 w-12" }),
            createElement(Spinner, { "aria-label": "Loading" }),
          ),
        ),
      );
      const inRadio = el.querySelector<HTMLElement>('[aria-label="Inches"]');
      act(() => inRadio?.click());
      expect(onRadio).toHaveBeenCalledWith("in", expect.anything());
      expect(portalHost.textContent).toContain("Popover body");
      expect(portalHost.textContent).toContain("Rename");
      expect(portalHost.textContent).toContain("Surface");
      expect(portalHost.textContent).toContain("Extrude (E)");
      expect(el.querySelector('[data-slot="scroll-area"]')).not.toBeNull();
      expect(el.querySelector('[data-slot="skeleton"]')).not.toBeNull();
      expect(el.querySelector('[data-slot="spinner"]')).not.toBeNull();
      const trigger = el.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]');
      act(() => trigger?.click());
      expect(el.textContent).toContain("Extra fields");
    } finally {
      portalHost.remove();
    }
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
  });

  it("lets ThemeGallery cards work inside PreferencesWindow with proper ARIA radiogroup, sibling buttons, and Space/Enter", () => {
    const stopPrefs = configurePrefsStorage({ storage: freshPrefsStorage() });
    try {
      const el = render(createElement(PreferencesWindow));
      act(() => openPreferences("Appearance"));
      const group = el.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Color palette"]');
      expect(group).not.toBeNull();
      const radios = group!.querySelectorAll<HTMLButtonElement>('button[role="radio"]');
      expect(radios.length).toBeGreaterThanOrEqual(6);
      // No nested buttons inside role="radio".
      for (const r of radios) expect(r.querySelector("button")).toBeNull();
      // A card's hidden actions (Export, Delete) take no clicks until shown, so a tap can't press an invisible Delete;
      // screens without hover show them always. Found in review (Codex).
      const exports = group!.querySelectorAll<HTMLButtonElement>('button[aria-label^="Export "]');
      expect(exports.length).toBe(radios.length);
      for (const exportButton of exports) {
        const actions = exportButton.parentElement!;
        expect(actions.className).toContain("pointer-events-none");
        expect(actions.className).toContain("group-hover:pointer-events-auto");
        expect(actions.className).toContain("[@media(hover:none)]:pointer-events-auto");
      }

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
    const stopPrefs = configurePrefsStorage({ storage: freshPrefsStorage() });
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

  it("imports, exports, and deletes custom themes in ThemeGallery and surfaces invalid/oversized/unreadable file errors", async () => {
    const stopPrefs = configurePrefsStorage({ storage: freshPrefsStorage() });
    const stopThemes = configureThemes({ storage: freshPrefsStorage() });
    const createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:nuocad-test");
    const revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      const el = render(createElement(PreferencesWindow));
      act(() => openPreferences("Appearance"));

      const fileInput = el.querySelector<HTMLInputElement>('input[type="file"]')!;
      expect(fileInput).not.toBeNull();

      // Oversized file (> 1 MB) is rejected before reading.
      const hugeFile = { name: "huge.json", size: 2 * 1024 * 1024, text: vi.fn() } as unknown as File;
      Object.defineProperty(fileInput, "files", { value: [hugeFile], configurable: true });
      await act(async () => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        await Promise.resolve();
      });
      expect(el.querySelector('[role="alert"]')?.textContent).toContain("too large");
      expect(hugeFile.text).not.toHaveBeenCalled();

      // Unreadable file catches rejection into role="alert".
      const failingFile = { name: "err.json", size: 10, text: vi.fn().mockRejectedValue(new Error("I/O")) } as unknown as File;
      Object.defineProperty(fileInput, "files", { value: [failingFile], configurable: true });
      await act(async () => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        await Promise.resolve();
      });
      expect(el.querySelector('[role="alert"]')?.textContent).toContain("Could not read");

      // Invalid JSON surfaces an error alert without modifying registry.
      const badFile = new File(["{ not valid json"], "broken.json", { type: "application/json" });
      Object.defineProperty(fileInput, "files", { value: [badFile], configurable: true });
      await act(async () => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        await Promise.resolve();
      });
      expect(el.querySelector('[role="alert"]')?.textContent).toBeTruthy();

      // Valid T3 Code v1 theme JSON installs and selects the theme.
      const validJson = JSON.stringify({
        version: 1,
        id: "cobalt-studio",
        name: "Cobalt Studio",
        appearance: "dark",
        colors: { canvas: "#0d1526", accent: "#38bdf8" },
      });
      const goodFile = new File([validJson], "cobalt-studio.json", { type: "application/json" });
      Object.defineProperty(fileInput, "files", { value: [goodFile], configurable: true });
      await act(async () => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
        await Promise.resolve();
      });
      expect(el.querySelector('[role="alert"]')).toBeNull();
      expect(findTheme("cobalt-studio")?.label).toBe("Cobalt Studio");
      expect(usePrefs.getState().prefs.theme_id).toBe("cobalt-studio");

      // Export triggers a blob download and revokes the URL asynchronously so browsers finish reading the blob.
      vi.useFakeTimers();
      try {
        const exportBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Export Cobalt Studio theme"]')!;
        act(() => exportBtn.click());
        expect(createUrl).toHaveBeenCalledTimes(1);
        expect(anchorClick).toHaveBeenCalledTimes(1);
        expect(revokeUrl).not.toHaveBeenCalled();
        vi.advanceTimersByTime(10_000);
        expect(revokeUrl).toHaveBeenCalledWith("blob:nuocad-test");
      } finally {
        vi.useRealTimers();
      }

      // Commit the imported theme into the Preferences snapshot via Apply, then delete it and verify Cancel restores it.
      act(() => setPrefs({ theme_id_light: "cobalt-studio", theme_id_dark: "cobalt-studio" }));
      act(() => pressPrefsButton("apply"));
      const deleteBtn = el.querySelector<HTMLButtonElement>('button[aria-label="Delete Cobalt Studio theme"]')!;
      act(() => deleteBtn.click());
      expect(findTheme("cobalt-studio")).toBeNull();
      expect(usePrefs.getState().prefs.theme_id).toBe(DEFAULT_THEME_ID);
      expect(usePrefs.getState().prefs.theme_id_light).toBeNull();
      expect(usePrefs.getState().prefs.theme_id_dark).toBeNull();

      // Cancel restores the deleted custom theme and its active preference instead of leaving a dangling selection.
      act(() => pressPrefsButton("cancel"));
      expect(findTheme("cobalt-studio")?.label).toBe("Cobalt Studio");
      expect(usePrefs.getState().prefs.theme_id).toBe("cobalt-studio");
      expect(usePrefs.getState().prefs.theme_id_light).toBe("cobalt-studio");
      expect(usePrefs.getState().prefs.theme_id_dark).toBe("cobalt-studio");
    } finally {
      createUrl.mockRestore();
      revokeUrl.mockRestore();
      anchorClick.mockRestore();
      stopThemes();
      stopPrefs();
    }
  });

  it("enables System light/dark palette selects only in system appearance mode and persists theme_id_light/dark", () => {
    const stopPrefs = configurePrefsStorage({ storage: freshPrefsStorage() });
    try {
      const el = render(createElement(PreferencesWindow));
      act(() => openPreferences("Appearance"));

      const lightSel = () => el.querySelector<HTMLSelectElement>('select[aria-label="System light palette"]')!;
      const darkSel = () => el.querySelector<HTMLSelectElement>('select[aria-label="System dark palette"]')!;

      // Default mode is dark -> system palette slots are disabled.
      expect(lightSel().disabled).toBe(true);
      expect(darkSel().disabled).toBe(true);

      // Switch Appearance to System -> slots become enabled and update prefs.
      const systemBtn = [...el.querySelectorAll<HTMLButtonElement>('[aria-label="Theme"] [role="radio"]')].find((b) =>
        b.textContent?.includes("System"),
      )!;
      act(() => systemBtn.click());
      expect(lightSel().disabled).toBe(false);
      expect(darkSel().disabled).toBe(false);

      act(() => {
        lightSel().value = "grove";
        lightSel().dispatchEvent(new Event("change", { bubbles: true }));
        darkSel().value = "ocean";
        darkSel().dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(usePrefs.getState().prefs.theme_id_light).toBe("grove");
      expect(usePrefs.getState().prefs.theme_id_dark).toBe("ocean");

      // Opposing single-mode override in a system slot stays visible in the <select> so the user can see and clear it.
      const stopThemes = configureThemes({ storage: null });
      try {
        const darkOnly = installCustomTheme({
          id: "night-only",
          label: "Night Only",
          appearance: "dark",
          colors: createVividThemeColors("dark", "#0b0e14", "#38bdf8"),
        })!;
        act(() => setPrefs({ theme_id_light: darkOnly.id }));
        expect(lightSel().value).toBe("night-only");
        expect([...lightSel().options].some((o) => o.value === "night-only")).toBe(true);
        act(() => {
          lightSel().value = "";
          lightSel().dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(usePrefs.getState().prefs.theme_id_light).toBeNull();
      } finally {
        stopThemes();
      }
      act(() => pressPrefsButton("ok"));
    } finally {
      stopPrefs();
    }
  });

  it("aborts in-flight ThemeGallery file imports after unmount/session end so memory-only imports never write to browser storage", async () => {
    const browserBacking = freshPrefsStorage();
    const stopPrefs = configurePrefsStorage({ storage: null });
    const stopThemes = configureThemes({ storage: null });
    let resolveFile!: (value: string) => void;
    const deferredText = new Promise<string>((r) => {
      resolveFile = r;
    });
    try {
      const el = render(createElement(PreferencesWindow));
      act(() => openPreferences("Appearance"));
      const fileInput = el.querySelector<HTMLInputElement>('input[type="file"]')!;
      const deferredFile = new File(["{}"], "deferred.json", { type: "application/json" });
      Object.defineProperty(deferredFile, "text", { value: () => deferredText });
      Object.defineProperty(fileInput, "files", { value: [deferredFile], configurable: true });
      act(() => {
        fileInput.dispatchEvent(new Event("change", { bubbles: true }));
      });
      // End the memory-only session and switch to persistent storage BEFORE the file read resolves.
      act(() => pressPrefsButton("cancel"));
      stopThemes();
      stopPrefs();
      const stopPersistent = configureThemes({ storage: browserBacking });
      try {
        await act(async () => {
          resolveFile(
            JSON.stringify({
              version: 1,
              id: "late-import",
              name: "Late Import",
              appearance: "dark",
              colors: { canvas: "#111827", accent: "#38bdf8" },
            }),
          );
          await Promise.resolve();
          await Promise.resolve();
        });
        expect(browserBacking.getItem("nuocad.themes")).toBeNull();
        expect(findTheme("late-import")).toBeNull();
      } finally {
        stopPersistent();
      }
    } finally {
      // Safe idempotent cleanup if an assertion threw early.
      stopThemes();
      stopPrefs();
    }
  });

  it("ignores global CAD shortcuts when typing inside a contenteditable element in SideDock", () => {
    const uninstall = installKeys();
    const prevSBox = useStore.getState().sbox;
    useStore.getState().openSBox(null);
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    const child = document.createElement("span");
    editor.appendChild(child);
    document.body.appendChild(editor);
    try {
      // Pressing 's' inside a contenteditable host (or its child node) must not open Command Search (SBox).
      child.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
      expect(useStore.getState().sbox).toBeNull();
    } finally {
      editor.remove();
      useStore.getState().openSBox(prevSBox);
      uninstall();
    }
  });
});

// Review findings on the theme UI (2026-12-21): Light and Dark always take effect, a theme import or delete the
// registry refused says why in the gallery, and a file's ignored CSS is mentioned.
describe("the theme UI after the 2026-12-21 review", () => {
  // Value: protects=Light or Dark under a palette without that variant also changes the palette (to the System slot
  // of that appearance when it has the variant, else to the default), from the app bar's menu and from Preferences ›
  // Appearance › Theme alike, so the UI turns light when Light shows checked; fails_when=the choosers only set
  // prefs.theme and resolveActiveTheme keeps the dark-only variant; why_new=selectTheme's reverse was untested;
  // seam=none.
  it("switches to a palette that has the chosen appearance when Light or Dark is picked under a single-mode theme", () => {
    const stopPrefs = configurePrefsStorage({ storage: freshPrefsStorage() });
    const stopThemes = configureThemes({ storage: freshPrefsStorage() });
    try {
      const darkOnly = installCustomTheme({ id: "night-only", label: "Night Only", appearance: "dark", colors: createVividThemeColors("dark", "#0b0e14", "#38bdf8") })!;
      act(() => setPrefs({ theme: "dark", theme_id: darkOnly.id, theme_id_light: null }));
      const el = render(createElement("div", null, createElement(AppBar), createElement(PreferencesWindow)));
      const menuItem = (label: string) => [...el.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((item) => item.textContent?.includes(label));
      act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Switch UI theme"]')!.click());
      act(() => menuItem("Light")!.click());
      expect(usePrefs.getState().prefs.theme).toBe("light");
      expect(usePrefs.getState().prefs.theme_id).toBe(DEFAULT_THEME_ID);
      expect(resolveActiveTheme(usePrefs.getState().prefs.theme_id, "light").appearance).toBe("light");

      // With a System light palette set (and having a light variant), Light takes that one; from Preferences too.
      act(() => setPrefs({ theme: "dark", theme_id: darkOnly.id, theme_id_light: "grove" }));
      act(() => openPreferences("Appearance"));
      const themeRow = el.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Theme"]')!;
      act(() => [...themeRow.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Light")!.click());
      expect(usePrefs.getState().prefs.theme).toBe("light");
      expect(usePrefs.getState().prefs.theme_id).toBe("grove");

      // A slot without the variant is no use: the default palette then.
      act(() => setPrefs({ theme: "dark", theme_id: darkOnly.id, theme_id_light: darkOnly.id }));
      act(() => [...themeRow.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Light")!.click());
      expect(usePrefs.getState().prefs.theme_id).toBe(DEFAULT_THEME_ID);
      // Dark under the dark-only palette changes only the appearance.
      act(() => setPrefs({ theme: "light", theme_id: darkOnly.id }));
      act(() => [...themeRow.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Dark")!.click());
      expect(usePrefs.getState().prefs.theme_id).toBe(darkOnly.id);
      act(() => pressPrefsButton("ok"));
    } finally {
      stopThemes();
      stopPrefs();
    }
  });

  // Value: protects=an import that could not be saved (storage full) is refused and ThemeGallery's alert says why, so
  // it does not look kept; fails_when=the registry swallows setItem errors, keeps the theme in memory only, or
  // ThemeGallery does not read storageError; why_new=the gallery tests use storage that always writes; seam=none.
  it("shows in ThemeGallery that an imported theme could not be saved", async () => {
    const stopPrefs = configurePrefsStorage({ storage: freshPrefsStorage() });
    const full: PrefsStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    const stopThemes = configureThemes({ storage: full });
    try {
      const el = render(createElement(PreferencesWindow));
      act(() => openPreferences("Appearance"));
      await importFile(el, { version: 1, name: "Too Big", appearance: "dark", colors: { canvas: "#101010" } });
      await vi.waitFor(() => expect(el.querySelector('[role="alert"]')?.textContent).toContain("could not be saved"));
      expect(findTheme("too-big")).toBeNull();
      expect(usePrefs.getState().prefs.theme_id).not.toBe("too-big");
      act(() => pressPrefsButton("ok"));
    } finally {
      stopThemes();
      stopPrefs();
    }
  });

  // Value: protects=a theme file's CSS is ignored with a note in the gallery (its colours import), and the gallery's
  // Delete of a theme another tab changed is refused with the reason, keeping the palette selected; fails_when=the
  // gallery gives no sign the CSS was dropped, or resets the palette preference after a refused delete; why_new=owner
  // decision A and review round 2 (Codex, Delete); seam=none.
  it("notes a file's ignored CSS and refuses to delete a theme another tab changed", async () => {
    const stopPrefs = configurePrefsStorage({ storage: freshPrefsStorage() });
    const themes = freshPrefsStorage();
    const stopThemes = configureThemes({ storage: themes });
    try {
      const el = render(createElement(PreferencesWindow));
      act(() => openPreferences("Appearance"));
      await importFile(el, { version: 1, name: "Styled", appearance: "dark", colors: { canvas: "#101010" }, css: ".nuocad-root { display: none; }" });
      await vi.waitFor(() => expect(el.querySelector('[role="status"]')?.textContent).toContain("custom CSS was not imported"));
      expect(findTheme("styled")?.css).toBeUndefined();
      expect(usePrefs.getState().prefs.theme_id).toBe("styled");

      // Another tab edits the theme; this tab's Delete is refused, the gallery shows that version and says why.
      const stored = JSON.parse(themes.getItem("nuocad.themes")!) as { name: string }[];
      themes.setItem("nuocad.themes", JSON.stringify([{ ...stored[0]!, name: "Styled, edited" }]));
      act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Delete Styled theme"]')!.click());
      expect(el.querySelector('[role="alert"]')?.textContent).toContain("changed in another tab");
      expect(findTheme("styled")?.label).toBe("Styled, edited");
      expect(usePrefs.getState().prefs.theme_id).toBe("styled");
      act(() => pressPrefsButton("ok"));
    } finally {
      stopThemes();
      stopPrefs();
    }
  });
});
