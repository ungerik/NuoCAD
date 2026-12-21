// @vitest-environment happy-dom
// Stage T2 tests: Base UI primitives (Button, Input, NumberField with tabular-nums, Checkbox, Switch, Dialog, Tabs).

import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SideDock, useSideDock } from "../src/ui/shell/SideDock.js";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  Input,
  Kbd,
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
  Switch,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
} from "../src/ui/components/ui/index.js";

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

  it("applies tabular-nums on numeric Input and NumberFieldInput and steps values", () => {
    const onValueChange = vi.fn();
    const el = render(
      createElement(
        "div",
        null,
        createElement(Input, { numeric: true, "aria-label": "Offset", defaultValue: "12.50" }),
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
    const numInput = el.querySelector<HTMLInputElement>('[data-slot="number-field-input"]');
    expect(numInput?.className).toContain("tabular-nums");
    const inc = el.querySelector<HTMLButtonElement>('[data-slot="number-field-increment"]');
    act(() => inc?.click());
    expect(onValueChange).toHaveBeenCalledWith(12.5, expect.anything());
  });

  it("toggles Checkbox and Switch state", () => {
    const onCheck = vi.fn();
    const onSwitch = vi.fn();
    const el = render(
      createElement(
        "div",
        null,
        createElement(Checkbox, { "aria-label": "Symmetric", onCheckedChange: onCheck }),
        createElement(Switch, { "aria-label": "Grid", onCheckedChange: onSwitch }),
      ),
    );
    const cb = el.querySelector<HTMLElement>('[data-slot="checkbox"]');
    const sw = el.querySelector<HTMLElement>('[data-slot="switch"]');
    act(() => cb?.click());
    act(() => sw?.click());
    expect(onCheck).toHaveBeenCalledWith(true, expect.anything());
    expect(onSwitch).toHaveBeenCalledWith(true, expect.anything());
  });

  it("opens Dialog popup and switches Tabs panels", () => {
    const el = render(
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
    );
    expect(document.body.textContent).toContain("Hole Parameters");
    expect(el.textContent).toContain("Panel A");
    const tabB = el.querySelectorAll<HTMLElement>('[data-slot="tabs-tab"]')[1];
    act(() => tabB?.click());
    expect(el.textContent).toContain("Panel B");
  });

  it("keeps SideDock hidden until opened, clamps width, and closes cleanly", () => {
    useSideDock.setState({ open: false, content: null, width: 360, title: "Assistant" });
    const el = render(createElement(SideDock));
    expect(el.querySelector('[data-slot="side-dock"]')).toBeNull();

    act(() => useSideDock.getState().setPanel({ title: "Agent Chat", content: createElement("div", null, "Hello CAD") }));
    const dock = el.querySelector<HTMLElement>('[data-slot="side-dock"]');
    expect(dock).not.toBeNull();
    expect(dock?.textContent).toContain("Hello CAD");

    act(() => useSideDock.getState().setWidth(9999));
    expect(useSideDock.getState().width).toBe(560);
    act(() => useSideDock.getState().setWidth(50));
    expect(useSideDock.getState().width).toBe(260);

    act(() => el.querySelector<HTMLButtonElement>('button[aria-label="Close Agent Chat"]')?.click());
    expect(el.querySelector('[data-slot="side-dock"]')).toBeNull();
    useSideDock.setState({ open: false, content: null, width: 360, title: "Assistant" });
  });
});
