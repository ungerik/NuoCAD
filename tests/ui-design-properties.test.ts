// File › Design Properties… (src/ui/designProperties.ts, src/ui/dialogs/DesignPropertiesDialog.tsx), through the app's
// store over an in-process runtime, as upstream's dialog behaves: it opens on the design's properties, OK applies every
// changed field as one document.metadata.set (one step, one undo), Cancel changes nothing, and a refusal stays in the
// error row, with the dialog open, until a field changes.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DESIGN_KEYS } from "../src/ops/metadata.js";
import { start } from "../src/ui/actions.js";
import { applyDesignProperties, newDesignPropertiesDialog, otherTools, preview, PREVIEW_CHARS, propertyChanges, withField, type DesignPropertiesState } from "../src/ui/designProperties.js";
import { DesignPropertiesDialog, EXPORTS_NOTE } from "../src/ui/dialogs/DesignPropertiesDialog.js";
import { dialogFields } from "../src/ui/track.js";
import { useStore } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

const at = (name: string): number => DESIGN_KEYS.findIndex((k) => k.name === name);
const dialog = (): DesignPropertiesState => useStore.getState().dialog as DesignPropertiesState;
const revision = (): number => useStore.getState().snapshot!.state.revision;
const metadata = (): Record<string, unknown> => useStore.getState().snapshot!.state.metadata ?? {};

/** Types `text` into the open dialog's field `name`, as the input's onChange does. */
function type(name: string, text: string): void {
  useStore.getState().patchDialog(withField(dialog(), at(name), text));
}

describe("Design Properties", () => {
  // Value: protects=File › Design Properties… opens on the design's own properties (blank where none is set) and OK
  // lands every changed field as one document.metadata.set, which one undo takes back whole; fails_when=the dialog opens
  // blank on a design with properties, OK makes one step per field, or an unchanged field is sent; why_new=the brief's
  // "OK applies every changed field through one document.metadata.set"; seam=actions start, applyDesignProperties;
  // no_claim=the browser's key handling.
  it("opens on the design's properties and applies the changed fields as one step", async () => {
    await connected();
    await mutated({ op: "execute", id: "document.metadata.set", params: { values: { author: "Jane Doe", "com.acme.shop": { sku: 7 } } } }, "set up");
    await start("document.metadata");
    expect(dialog().kind).toBe("designProperties");
    expect(dialog().opened[at("author")]).toBe("Jane Doe");
    expect(dialog().fields[at("project")]).toBe("");
    type("project", "Bracket");
    type("author", "");
    type("material", "PETG");
    expect(propertyChanges(dialog())).toEqual({ project: "Bracket", author: "", material: "PETG" });
    expect(dialogFields(dialog())).toEqual([["Project", "Bracket"], ["Author", "(removed)"], ["Material", "PETG"]]);
    const before = revision();
    await applyDesignProperties(dialog());
    expect(useStore.getState().dialog).toBeNull();
    expect(revision()).toBe(before + 1);
    expect(metadata()).toEqual({ "com.acme.shop": { sku: 7 }, material: "PETG", project: "Bracket" });
    await mutated({ op: "undo" }, "undo");
    expect(metadata()).toEqual({ author: "Jane Doe", "com.acme.shop": { sku: 7 } });
  });

  // Value: protects=Cancel, and an OK with nothing changed, leave the design as it was (no step, no revision);
  // fails_when=closing the dialog lands an empty step; why_new=upstream's Cancel; seam=applyDesignProperties, openDialog;
  // no_claim=none beyond protects.
  it("changes nothing on Cancel, or on OK with no field changed", async () => {
    await connected();
    const before = revision();
    await start("document.metadata");
    type("author", "Jane Doe");
    useStore.getState().openDialog(null);
    expect(revision()).toBe(before);
    expect(metadata()).toEqual({});
    await start("document.metadata");
    expect(propertyChanges(dialog())).toEqual({});
    await applyDesignProperties(dialog());
    expect(useStore.getState().dialog).toBeNull();
    expect(revision()).toBe(before);
  });

  // Value: protects=a value the design refuses (a control character) is shown with its reason in the error row, the
  // dialog stays open with the fields as typed, and the reason clears when a field changes; fails_when=the dialog closes on
  // a refusal, loses the typing, clamps or strips the value, or keeps a stale reason; why_new=the brief's "a refusal stays
  // shown while the fields are unchanged"; seam=applyDesignProperties, patchDialog; no_claim=none beyond protects.
  it("keeps a refusal in the error row until a field changes", async () => {
    await connected();
    const before = revision();
    await start("document.metadata");
    type("description", "line one\u0007bell");
    await applyDesignProperties(dialog());
    expect(useStore.getState().dialog?.kind).toBe("designProperties");
    expect(useStore.getState().dialogError).toMatch(/^`description` /);
    expect(useStore.getState().dialogError).toContain("control character");
    expect(dialog().fields[at("description")]).toBe("line one\u0007bell");
    expect(revision()).toBe(before);
    type("description", "line one\nline two");
    expect(useStore.getState().dialogError).toBeNull();
    await applyDesignProperties(dialog());
    expect(useStore.getState().dialog).toBeNull();
    expect(metadata()).toEqual({ description: "line one\nline two" });
  });

  // Value: protects=the dialog shows one row per property in upstream's order, the exports note, and other tools' data
  // read only with short previews; fails_when=a row is missing, another tool's data is editable or shown whole;
  // why_new=upstream's dialog layout; seam=DesignPropertiesDialog, otherTools, preview; no_claim=CSS.
  it("shows every property, the exports note, and other tools' data in short", () => {
    const long = "x".repeat(200);
    expect([...preview(long)].length).toBe(PREVIEW_CHARS + 1);
    expect(preview({ sku: 7 })).toBe('{"sku":7}');
    expect(otherTools({ author: "Jane", "com.acme.shop": { sku: 7 } })).toEqual([["com.acme.shop", '{"sku":7}']]);
    const d = newDesignPropertiesDialog({ project: "Bracket", "com.acme.shop": { sku: 7 } });
    const html = renderToStaticMarkup(createElement(DesignPropertiesDialog, { d }));
    for (const row of ["DESIGN PROPERTIES", ...DESIGN_KEYS.map((k) => k.label), EXPORTS_NOTE, "Bracket", "design-finishes"]) expect(html).toContain(row);
  });
});
