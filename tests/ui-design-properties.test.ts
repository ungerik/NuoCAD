// File › Design Properties… (src/ui/designProperties.ts, src/ui/dialogs/DesignPropertiesDialog.tsx), through the app's
// store over an in-process runtime, as upstream's dialog behaves: it opens on the design's properties, OK applies every
// changed field as one document.metadata.set (one step, one undo), Cancel changes nothing, and a refusal stays in the
// error row, with the dialog open, until a field changes.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DESIGN_KEYS } from "../src/ops/metadata.js";
import { start } from "../src/ui/actions.js";
import { applyDesignProperties, newDesignPropertiesDialog, otherTools, preview, PREVIEW_CHARS, propertyChanges, staleFields, withField, type DesignPropertiesState } from "../src/ui/designProperties.js";
import { changesNote, DesignPropertiesDialog, EXPORTS_NOTE, GROUP_ENDS } from "../src/ui/dialogs/DesignPropertiesDialog.js";
import { appliedFields, eventShapeOk, type TrackEvent } from "../src/ui/track.js";
import { overlayCards } from "../src/ui/viewport/ReplayOverlay.js";
import { useStore } from "../src/ui/store.js";
import { endRunningCommand } from "../src/ui/shell/Toolbar.js";
import { outLabel } from "../src/ui/shell/ReplayBar.js";
import { WINDOW_CLASS } from "../src/ui/shell/focus.js";
import { stateAt } from "../src/ui/track.js";
import { useTool } from "../src/ui/sketch/tools.js";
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
    expect(appliedFields(propertyChanges(dialog()))).toEqual([["Project", "Bracket"], ["Author", "(removed)"], ["Material", "PETG"]]);
    const before = revision();
    await applyDesignProperties(dialog());
    expect(useStore.getState().properties).toBeNull();
    expect(useStore.getState().propertiesApplied).toEqual({ project: "Bracket", author: "", material: "PETG" }); // the track's close shows what OK applied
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
    expect(useStore.getState().propertiesApplied).toBeNull();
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
  // lands) with what it applied, a licence cut to its first line, and reads the window's track events back; a Cancel's
  // close shows the card of the dialog whose step landed there; fails_when=the shape check drops the events (it did: a
  // missing case), the card names another dialog, or a licence fills the viewport; why_new=the window records its own
  // event kind; seam=track.ts eventShapeOk, ReplayOverlay overlayCards, ReplayBar outLabel; no_claim=the recorder's timing.
  it("shows its card in a replay of the step its OK made", () => {
    const licence = `MIT License\n\nCopyright (c) 2026 ${"x".repeat(100)}`;
    const track: TrackEvent[] = [
      { kind: "dialog", dialog: null, rev: 0, t: 0 },
      { kind: "properties", open: true, rev: 0, t: 1 },
      { kind: "properties", open: false, applied: { project: "Bracket", author: "", license: licence }, rev: 1, t: 2 },
    ];
    expect(track.every(eventShapeOk)).toBe(true);
    expect(overlayCards(track, 1).card).toEqual({ title: "Design Properties", fields: [["Project", "Bracket"], ["Author", "(removed)"], ["License", "MIT License…"]] });
    expect(appliedFields({ description: "y".repeat(100) })[0]![1]).toBe(`${"y".repeat(80)}…`);
    // A Cancel at the revision another dialog's step landed: that dialog's card, not the window's.
    const cancelled: TrackEvent[] = [{ kind: "dialog", dialog: { kind: "createSketch" }, rev: 0, t: 0 }, track[1]!, { kind: "properties", open: false, rev: 1, t: 2 }];
    expect(overlayCards(cancelled, 1).card?.title).toBe("Create Sketch");
    const ok = (e: Record<string, unknown>) => eventShapeOk({ kind: "properties", rev: 0, t: 0, ...e } as never);
    expect(ok({ open: false, applied: { license: "x".repeat(20_000) } })).toBe(true);
    expect(ok({ open: false, applied: true })).toBe(false);
    expect(ok({ open: true, applied: { project: "a" } })).toBe(false);
    expect(ok({ open: false, applied: { "com.acme.shop": "a" } })).toBe(false);
    expect(ok({ properties: null })).toBe(false);
    // The replay bar's "then:" names the window when no dialog or tool is out, the dialog when one is, and the tool a step
    // was drawn with while the window stood open beside it (code review: the window named every such step).
    expect(outLabel(stateAt(track.slice(1, 2), 0))).toBe("the Design Properties window");
    expect(outLabel(stateAt(cancelled.slice(0, 2), 0))).toBe("the Create Sketch dialog");
    const drawing: TrackEvent[] = [track[1]!, { kind: "tool", tool: "sketch.line", rev: 0, t: 2 }];
    expect(outLabel(stateAt(drawing, 0))).toBe(outLabel(stateAt(drawing.slice(1), 0)));
    expect(outLabel(stateAt(drawing, 0))).not.toBe("the Design Properties window");
  });

  // Value: protects=the session track (saved and shared with the design) records only that the window opened and closed,
  // and what an OK applied: no keystroke, no draft a Cancel dropped, and nothing for an OK whose values the design already
  // held; fails_when=the recorder writes the window's fields on each keystroke (it did: all nine fields twice per key,
  // a licence's whole text each time) or a cancelled draft; why_new=adversarial review; seam=TrackRecorder over the
  // store; no_claim=the recorder's other kinds.
  it("records no keystrokes or drafts in the session track", async () => {
    await connected();
    const { TrackRecorder } = await import("../src/ui/track.js");
    const rec = new TrackRecorder(() => 0);
    rec.start();
    const props = () => (rec as unknown as { events: TrackEvent[] }).events.filter((e) => e.kind === "properties");
    await start("document.metadata");
    type("description", "secret draft");
    type("description", "secret draft, longer");
    useStore.getState().openProperties(null);
    await start("document.metadata");
    type("project", "Bracket");
    await applyDesignProperties(dialog());
    await start("document.metadata");
    type("project", "Bracket");
    type("project", "Bracket ");
    type("project", "Bracket");
    expect(propertyChanges(dialog())).toEqual({});
    await applyDesignProperties(dialog());
    expect(props().map(({ rev: _r, t: _t, ...e }) => e)).toEqual([
      { kind: "properties", open: true },
      { kind: "properties", open: false },
      { kind: "properties", open: true },
      { kind: "properties", open: false, applied: { project: "Bracket" } },
      { kind: "properties", open: true },
      { kind: "properties", open: false },
    ]);
    expect(JSON.stringify(props())).not.toContain("secret");
  });

  // Value: protects=OK refuses a changed field whose property changed in the design while the window was open (an undo,
  // another client) instead of overwriting the newer text, and an OK whose values the design already holds closes without
  // marking a step; fails_when=OK sends the window's text over the newer one, or a no-op close is recorded as applied (the
  // replay then shows the window's card on another step); why_new=adversarial review; seam=applyDesignProperties,
  // staleFields; no_claim=a document replaced by another client with the same properties.
  it("refuses to overwrite a property changed since it opened", async () => {
    await connected();
    await start("document.metadata");
    type("author", "Jane");
    await mutated({ op: "execute", id: "document.metadata.set", params: { key: "author", value: "Joe" } }, "another client");
    expect(staleFields(dialog(), metadata())).toEqual(["Author"]);
    const before = revision();
    await applyDesignProperties(dialog());
    expect(useStore.getState().propertiesError).toMatch(/^Author changed in the design since this window opened/);
    expect(revision()).toBe(before);
    expect(metadata()).toEqual({ author: "Joe" });
    // Opened again on the new text; an edit queued ahead of OK sets the same value, so OK's own call lands no step: the
    // window closes without marking a step applied.
    useStore.getState().openProperties(null);
    await start("document.metadata");
    type("project", "Bracket");
    const ahead = mutated({ op: "execute", id: "document.metadata.set", params: { key: "project", value: "Bracket" } }, "the same value");
    await applyDesignProperties(dialog());
    await ahead;
    expect(useStore.getState().properties).toBeNull();
    expect(useStore.getState().propertiesApplied).toBeNull();
    expect(metadata()).toEqual({ author: "Joe", project: "Bracket" });

    // A field typed to the text the design now holds overwrites nothing: not stale (code review: OK was refused, and
    // the refusal's Cancel lost every other field typed).
    await start("document.metadata");
    type("author", "Ann");
    await mutated({ op: "execute", id: "document.metadata.set", params: { key: "author", value: "Ann" } }, "another client, the same text");
    expect(staleFields(dialog(), metadata())).toEqual([]);
    useStore.getState().openProperties(null);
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
    useStore.getState().openProperties(null);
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

  // Value: protects=the window sits beside the app's work: undo pressed in it still undoes (only Esc, Enter, Delete,
  // Backspace and Space are the window's), choosing Design Properties again keeps what was typed, opening it keeps a
  // tool's pending point, and a property holding line breaks is edited on several lines; fails_when=keys.ts drops every
  // key from the window (it did), a second menu choice opens it fresh, the command start drops the tool's pending point
  // (it did), or a single-line input flattens a multi-line value; why_new=adversarial review; seam=keys.ts stand-in
  // events, actions start, useTool, the window's markup; no_claim=the fields' read-only while OK is in flight (a static
  // render reads the store's first state, never busy), the browser's own focus.
  it("leaves undo, typing and a pending point alone, and keeps line breaks", async () => {
    await connected();
    const key = await standInKeys();
    await mutated({ op: "execute", id: "document.metadata.set", params: { key: "author", value: "Jane\nDoe" } }, "a two-line author");
    await start("document.metadata");
    type("project", "Bracket");
    await start("document.metadata");
    expect(dialog().fields[at("project")]).toBe("Bracket");
    useStore.getState().openProperties(null);
    useTool.setState({ pts: [[1, 2]] as never });
    await start("document.metadata");
    expect(useTool.getState().pts).toHaveLength(1);
    const html = renderToStaticMarkup(createElement(DesignPropertiesDialog, { d: dialog() }));
    expect(html).toMatch(/<textarea[^>]*aria-label="Author"/);
    expect(html).toMatch(/<input[^>]*aria-label="Project"/);
    key("z", { ctrl: true, inside: WINDOW_CLASS });
    await useStore.getState().settled();
    expect(metadata()).toEqual({}); // the two-line author undone from inside the window
  });
});
