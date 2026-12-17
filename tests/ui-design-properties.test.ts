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
import { changesNote, DesignPropertiesDialog, EXPORTS_NOTE, GROUP_ENDS } from "../src/ui/dialogs/DesignPropertiesDialog.js";
import { eventShapeOk, propertiesFields, type TrackEvent } from "../src/ui/track.js";
import { overlayCards } from "../src/ui/viewport/ReplayOverlay.js";
import { useStore } from "../src/ui/store.js";
import { endRunningCommand } from "../src/ui/shell/Toolbar.js";
import { outLabel } from "../src/ui/shell/ReplayBar.js";
import { WINDOW_CLASS } from "../src/ui/shell/focus.js";
import { stateAt } from "../src/ui/track.js";
import { connected, mutated, standInKeys } from "./ui-support.js";

const at = (name: string): number => DESIGN_KEYS.findIndex((k) => k.name === name);
const dialog = (): DesignPropertiesState => useStore.getState().properties!;
const revision = (): number => useStore.getState().snapshot!.state.revision;
const metadata = (): Record<string, unknown> => useStore.getState().snapshot!.state.metadata ?? {};

/** Types `text` into the open window's field `name`, as the input's onChange does. */
function type(name: string, text: string): void {
  useStore.getState().patchProperties(withField(dialog(), at(name), text));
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
    expect(propertiesFields(dialog())).toEqual([["Project", "Bracket"], ["Author", "(removed)"], ["Material", "PETG"]]);
    const before = revision();
    await applyDesignProperties(dialog());
    expect(useStore.getState().properties).toBeNull();
    expect(useStore.getState().propertiesApplied).toBe(true); // the track marks this close as OK's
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
    useStore.getState().openProperties(null);
    expect(useStore.getState().propertiesApplied).toBe(false);
    expect(revision()).toBe(before);
    expect(metadata()).toEqual({});
    await start("document.metadata");
    expect(propertyChanges(dialog())).toEqual({});
    await applyDesignProperties(dialog());
    expect(useStore.getState().properties).toBeNull();
    expect(revision()).toBe(before);
  });

  // Value: protects=a value the design refuses (a control character) is shown with its reason in the error row, the
  // dialog stays open with the fields as typed, and the reason clears when a field changes; fails_when=the dialog closes on
  // a refusal, loses the typing, clamps or strips the value, or keeps a stale reason; why_new=the brief's "a refusal stays
  // shown while the fields are unchanged"; seam=applyDesignProperties, patchProperties; no_claim=none beyond protects.
  it("keeps a refusal in the error row until a field changes", async () => {
    await connected();
    const before = revision();
    await start("document.metadata");
    type("description", "line one\u0007bell");
    await applyDesignProperties(dialog());
    expect(useStore.getState().properties).not.toBeNull();
    expect(useStore.getState().propertiesError).toMatch(/^`description` /);
    expect(useStore.getState().propertiesError).toContain("control character");
    expect(dialog().fields[at("description")]).toBe("line one\u0007bell");
    expect(revision()).toBe(before);
    type("description", "line one\nline two");
    expect(useStore.getState().propertiesError).toBeNull();
    await applyDesignProperties(dialog());
    expect(useStore.getState().properties).toBeNull();
    expect(metadata()).toEqual({ description: "line one\nline two" });
  });

  // Value: protects=the window shows one row per property in upstream's order, the exports note, other tools' data read
  // only with short previews, a rule between the groups, a mark on each changed row and the count of changes beside OK;
  // fails_when=a row is missing, another tool's data is editable or shown whole, or a changed row is not marked;
  // why_new=upstream's layout plus the 2026-12-17 review's grouping and change feedback; seam=DesignPropertiesDialog,
  // otherTools, preview, changesNote; no_claim=CSS.
  it("shows every property, the exports note, other tools' data in short, the groups and the changes", () => {
    const long = "x".repeat(200);
    expect([...preview(long)].length).toBe(PREVIEW_CHARS + 1);
    expect(preview({ sku: 7 })).toBe('{"sku":7}');
    expect(otherTools({ author: "Jane", "com.acme.shop": { sku: 7 } })).toEqual([["com.acme.shop", '{"sku":7}']]);
    const d = newDesignPropertiesDialog({ project: "Bracket", "com.acme.shop": { sku: 7 } });
    const html = renderToStaticMarkup(createElement(DesignPropertiesDialog, { d }));
    for (const row of ["DESIGN PROPERTIES", ...DESIGN_KEYS.map((k) => k.label), EXPORTS_NOTE, "Bracket", "design-finishes", changesNote(0)]) expect(html).toContain(row);
    expect(html.match(/<hr /g)).toHaveLength(GROUP_ENDS.size);
    expect(html).not.toContain(" changed\"");
    const edited = renderToStaticMarkup(createElement(DesignPropertiesDialog, { d: { ...d, ...withField(d, at("author"), "Jane") } }));
    expect(edited.match(/class="lbl[^"]* changed"/g)).toHaveLength(1);
    expect(edited).toContain(changesNote(1));
    expect(changesNote(1)).toBe("1 changed");
  });

  // Value: protects=the window is its own, beside the command dialog (upstream's): starting a command that opens a dialog
  // keeps the window and what was typed in it, and OK still applies it; fails_when=the window shares the command dialog's
  // slot again, so another command drops the typing (the 2026-12-17 review's finding); why_new=no test starts a command
  // with the window open; seam=actions start, store openProperties; no_claim=Esc and Enter (keys from inside it only).
  it("keeps its typing while another command opens its dialog", async () => {
    await connected();
    await start("document.metadata");
    type("project", "Bracket");
    await start("sketch.create");
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    expect(dialog().fields[at("project")]).toBe("Bracket");
    await applyDesignProperties(dialog());
    expect(useStore.getState().properties).toBeNull();
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    expect(metadata()).toEqual({ project: "Bracket" });
  });

  // Value: protects=a replay shows the Design Properties card for the step its OK made (the window closing as that step
  // lands), with the changed fields only, and reads the window's track events back, a long licence included;
  // fails_when=the shape check drops the events (it did: a missing case) or the card names another dialog; why_new=the
  // window records its own event kind; seam=track.ts eventShapeOk, ReplayOverlay overlayCards; no_claim=the recorder's
  // timing.
  it("shows its card in a replay of the step its OK made", () => {
    const d = newDesignPropertiesDialog({ author: "Jane" });
    const typed = { ...d, ...withField(d, at("project"), "Bracket") };
    const track: TrackEvent[] = [
      { kind: "dialog", dialog: null, rev: 0, t: 0 },
      { kind: "properties", properties: typed, rev: 0, t: 1 },
      { kind: "properties", properties: null, applied: true, rev: 1, t: 2 },
    ];
    expect(track.every(eventShapeOk)).toBe(true);
    expect(overlayCards(track, 1).card).toEqual({ title: "Design Properties", fields: [["Project", "Bracket"]] });
    // A Cancel at the revision another dialog's step landed: that dialog's card, not the window's.
    const cancelled: TrackEvent[] = [{ kind: "dialog", dialog: { kind: "createSketch" }, rev: 0, t: 0 }, track[1]!, { kind: "properties", properties: null, rev: 1, t: 2 }];
    expect(overlayCards(cancelled, 1).card?.title).toBe("Create Sketch");
    expect(eventShapeOk({ kind: "properties", properties: null, applied: "yes", rev: 0, t: 0 } as never)).toBe(false);
    // The replay bar's "then:" names the window when no dialog is out, the dialog when one is.
    expect(outLabel(stateAt(track.slice(1, 2), 0))).toBe("the Design Properties window");
    expect(outLabel(stateAt(cancelled.slice(0, 2), 0))).toBe("the Create Sketch dialog");
    const ok = (p: unknown) => eventShapeOk({ kind: "properties", properties: p, rev: 0, t: 0 } as never);
    expect(ok({ ...d, ...withField(d, at("license"), "x".repeat(20_000)) })).toBe(true);
    expect(ok({ ...d, fields: d.fields.slice(1) })).toBe(false);
    expect(ok({ ...d, kind: "extrude" })).toBe(false);
  });

  // Value: protects=OK closes only its own opening: when the window was opened again while the change was in flight, the
  // change still lands but the new opening stays; fails_when=the propertiesGen check goes and a late reply closes (or
  // writes a refusal into) the window opened since; why_new=no test opens the window mid-flight; seam=
  // applyDesignProperties, openProperties' propertiesGen; no_claim=none beyond protects.
  it("leaves a window opened again mid-flight alone", async () => {
    await connected();
    await start("document.metadata");
    type("project", "Bracket");
    const pending = applyDesignProperties(dialog());
    useStore.getState().openProperties(newDesignPropertiesDialog());
    const gen = useStore.getState().propertiesGen;
    await pending;
    expect(useStore.getState().properties).not.toBeNull();
    expect(useStore.getState().propertiesGen).toBe(gen);
    expect(useStore.getState().propertiesError).toBeNull();
    expect(metadata()).toEqual({ project: "Bracket" });
  });

  // Value: protects=a key pressed in the window is the window's: Esc there leaves the command dialog open and Delete
  // leaves the selected feature, while the same keys pressed elsewhere still reach the app; the window's toolbar button
  // closes it, but not while its change is in flight; fails_when=keys.ts handles keys from the window (it did: Esc also
  // closed the command dialog, Delete retracted the selection) or the button closes a window whose OK is landing;
  // why_new=the window is no dialog to keys.ts; seam=keys.ts with stand-in events, Toolbar endRunningCommand;
  // no_claim=Frame's own Esc and Enter (React, not mounted here).
  it("keeps the keys pressed in it, and its button waits for a change in flight", async () => {
    await connected();
    const key = await standInKeys();
    const set = await mutated({ op: "execute", id: "document.metadata.set", params: { key: "author", value: "Jane" } }, "an author");
    await start("sketch.create");
    await start("document.metadata");
    useStore.getState().select({ kind: "feature", step: set.feature });
    const before = revision();
    key("Escape", { inside: WINDOW_CLASS });
    key("Delete", { inside: WINDOW_CLASS });
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    expect(revision()).toBe(before);
    key("Escape");
    expect(useStore.getState().dialog).toBeNull();
    expect(useStore.getState().properties).not.toBeNull();
    useStore.setState({ busy: true });
    expect(endRunningCommand("document.metadata", "button")).toBe(true);
    expect(useStore.getState().properties).not.toBeNull();
    useStore.setState({ busy: false });
    expect(endRunningCommand("document.metadata", "button")).toBe(true);
    expect(useStore.getState().properties).toBeNull();
    expect(metadata()).toEqual({ author: "Jane" });
  });
});
