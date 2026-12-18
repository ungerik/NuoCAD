// @vitest-environment happy-dom
// The Interference dialog (ui-egui dialogs_assembly.rs Asm::Interference at b01cd9515700, src/ui/interference.ts), the
// Requirements folder in the browser and the not-met count beside the status line (NuoCAD's own,
// docs/plans/2026-12-16-clearance-requirements.md R6), through the app's store over an in-process runtime.

import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { MAX_INTENT_CHARS } from "../src/log/document.js";
import { setFileIO } from "../src/ui/file.js";
import { chosenPair, focusRequirement, interferenceCsv, interferenceGroups, interferenceParams, listedPairs, makeRequirement, markPair, newInterferenceDialog, parseMm, removeRequirement, requirementParams, runInterference } from "../src/ui/interference.js";
import { useStore, type InterferenceState } from "../src/ui/store.js";
import { InterferenceDialog } from "../src/ui/dialogs/InterferenceDialog.js";
import { Browser } from "../src/ui/shell/Browser.js";
import { CommandLine } from "../src/ui/shell/CommandLine.js";
import { connected, mutated } from "./ui-support.js";

/** A block (40 × 30 × 20) and a plate beside it that overlaps it by 5 × 30 × 20 and a pin 2 mm past the plate. */
async function three(): Promise<void> {
  await connected();
  const box = async (p0: [number, number], p1: [number, number], name: string) => {
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, `${name}'s sketch`);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0, p1 } }, "the outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 20, name } }, name);
  };
  await box([0, 0], [40, 30], "Block");
  await box([35, 0], [50, 30], "Plate");
  await box([52, 0], [60, 30], "Pin");
}

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("interference");
  return d as InterferenceState;
};

const ran = async (d: InterferenceState) => {
  const r = await runInterference(d);
  if ("error" in r) throw new Error(r.error);
  return r.result;
};

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => setFileIO(null));

/** The text a component shows over the store as it is now (a server render would read the store's first state). */
function shown(c: FunctionComponent): string {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(createElement(c)));
  const text = host.textContent ?? "";
  act(() => root.unmount());
  host.remove();
  return text;
}

describe("Interference dialog", () => {
  // Value: protects=SOLID › INSPECT › Interference opens upstream's dialog on the selected bodies (all when none), is off
  // with fewer than two bodies, and the Clearance field is read as upstream reads it (a length of 0 or more); a body
  // clicked goes into Bodies and out again; fails_when=the button stays "not ported", the selection is ignored, or a
  // negative clearance is sent; why_new=R6; seam=actions start/disabledReason, interferenceParams, pickBody;
  // no_claim=the toolbar's layout (ui-toolbar tests).
  it("opens on the selected bodies, takes body picks, and reads the clearance", async () => {
    await connected();
    expect(disabledReason("inspect.interference")).toBe("interference needs two bodies");
    await three();
    expect(disabledReason("inspect.interference")).toBeNull();
    await start("inspect.interference");
    expect(dialog()).toEqual({ kind: "interference", bodies: [], clearance: "0", pair: null, reason: "", minimum: "", prose: "" });
    useStore.getState().openDialog(null);
    useStore.getState().select({ kind: "face", body: "Pin", index: 0 });
    await start("inspect.interference");
    expect(dialog().bodies).toEqual(["Pin"]);
    const { pickBody } = await import("../src/ui/dialogs/bodyPicks.js");
    pickBody("Block");
    expect(dialog().bodies).toEqual(["Pin", "Block"]);
    pickBody("Pin");
    expect(dialog().bodies).toEqual(["Block"]);
    expect(parseMm("0.5 mm")).toBe(0.5);
    expect(parseMm("half")).toBeNull();
    expect(interferenceParams({ ...dialog(), clearance: "-1" })).toBe("the clearance must be a length of 0 or more");
    expect(interferenceParams({ ...dialog(), clearance: "3" })).toEqual({ clearance: 3, nearest: 1, evidence: true, bodies: ["Block"] });
    const html = renderToStaticMarkup(createElement(InterferenceDialog, { d: newInterferenceDialog([]) }));
    for (const row of ["INTERFERENCE", "All bodies", "Clearance", "Compute"]) expect(html).toContain(row);
  });

  // Value: protects=Compute lists upstream's groups (too close, nearest, interferes) with values in mm, the shared volume
  // goes into the view's overlay at the revision it was worked out for, and Copy CSV has upstream's columns;
  // fails_when=a group is missing, the overlay has no mesh, or the CSV drops a pair; why_new=R6; seam=runInterference,
  // interferenceGroups, interferenceCsv; no_claim=the drawing itself (WebGL).
  it("lists the pairs, puts the shared volume in the view and copies them as CSV", async () => {
    await three();
    const r = await ran({ ...newInterferenceDialog([]), clearance: "3" });
    const groups = interferenceGroups(r);
    expect(groups.map((g) => g.key)).toEqual(["near", "nearest", "overlaps"]);
    expect(groups[0]!.rows).toEqual([{ label: "Plate · Pin", value: "2 mm", help: "2 mm" }]);
    expect(groups[2]!.rows).toEqual([{ label: "Block · Plate", value: "3000 mm³", help: "3000 mm³" }]);
    const overlay = useStore.getState().overlay!;
    expect(overlay.revision).toBe(useStore.getState().snapshot!.state.revision);
    expect(overlay.meshes).toHaveLength(1);
    expect(overlay.gaps).toHaveLength(1);
    const csv = interferenceCsv(r)!.split("\n");
    expect(csv[0]).toBe("result,body_a,body_b,volume_mm3,distance_mm,x_mm,y_mm,z_mm,reason");
    expect(csv[1]).toMatch(/^interferes,Block,Plate,3000(\.\d+)?,,/);
    expect(csv[2]).toMatch(/^too close,Plate,Pin,,2(\.\d+)?,/);
    // A dialog closing takes the overlay away.
    useStore.getState().openDialog(null);
    expect(useStore.getState().overlay).toBeNull();
  });

  // Value: protects=upstream's Mark intended / Unmark (#32248): the chosen clash saved with why moves to Intended, and is
  // unmarked by its saved sides; fails_when=the pair stays a clash, or Unmark names the wrong sides; why_new=R6;
  // seam=listedPairs, markPair over assembly.intended_contact.add/remove; no_claim=the wording of the status line beyond
  // the pair.
  it("marks a pair intended with why, and unmarks it", async () => {
    await three();
    const d = { ...newInterferenceDialog([]), clearance: "3" };
    let pairs = listedPairs(await ran(d));
    expect(pairs.map((p) => [p.label, p.intended])).toEqual([["Block · Plate", null], ["Plate · Pin", null]]);
    expect(await markPair(d, chosenPair(d, pairs)!)).toEqual({ text: "say why the pair is meant to meet", error: true });
    expect(await markPair({ ...d, reason: " a press fit " }, chosenPair(d, pairs)!)).toEqual({ text: "Saved as intended: Block · Plate", error: false });
    const r = await ran(d);
    expect(r.overlaps).toEqual([]);
    expect(interferenceGroups(r).at(-1)).toMatchObject({ key: "intended", rows: [{ label: "Block · Plate", value: "a press fit" }] });
    pairs = listedPairs(r);
    const meant = chosenPair({ ...d, pair: "Block · Plate" }, pairs)!;
    expect(meant.intended).toEqual({ reason: "a press fit", saved: { a: "Block", b: "Plate" } });
    expect(await markPair(d, meant)).toEqual({ text: "Unmarked: Block · Plate", error: false });
    expect((await ran(d)).overlaps).toHaveLength(1);
  });

  // Value: protects=NuoCAD's Make requirement: the chosen pair becomes requirement.clearance with the minimum typed (the
  // clearance when none), checked at once; the browser lists it with its status and the command line counts it while it
  // is not met; a click shows its gap in the view and lights its bodies; removing one not met asks why, and a cancel
  // removes nothing; fails_when=the requirement is not made, its failure shows only as a passing toast, or it goes
  // without a reason; why_new=R6 and the plan's Q2; seam=makeRequirement, focusRequirement, removeRequirement, a FileIO
  // stand-in; no_claim=the browser's layout.
  it("makes a requirement of a pair, lists and counts it, shows it, and removes it with why", async () => {
    await three();
    const d = { ...newInterferenceDialog([]), clearance: "3", pair: "Plate · Pin" };
    const pair = chosenPair(d, listedPairs(await ran(d)))!;
    expect(requirementParams(d, pair)).toBe("say what the requirement is for");
    expect(requirementParams({ ...d, prose: "x", minimum: "-2" }, pair)).toBe("the minimum gap must be a length of 0 or more");
    expect(requirementParams({ ...d, prose: " the pin clears the plate " }, pair)).toEqual({ prose: "the pin clears the plate", a: "Plate", b: "Pin", min_mm: 3 });
    expect(await makeRequirement({ ...d, prose: "the pin clears the plate" }, pair)).toEqual({ text: "Requirement made: the pin clears the plate (not met)", error: true });
    const rows = useStore.getState().snapshot!.state.requirement_rows!;
    expect(rows).toMatchObject([{ prose: "the pin clears the plate", status: "fail", a: "Plate", b: "Pin" }]);
    const browser = shown(Browser);
    expect(browser).toContain("Requirements (1 not met)");
    expect(browser).toContain("the pin clears the plate");
    expect(shown(CommandLine)).toContain("1 requirement not met");

    await focusRequirement(rows[0]!.step);
    expect(useStore.getState().selection).toEqual([{ kind: "body", body: "Plate" }, { kind: "body", body: "Pin" }]);
    expect(useStore.getState().overlay).toMatchObject({ meshes: [], gaps: [{ ok: false }] });

    const asked: string[] = [];
    let answer: string | null = null;
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => true, ask: (text) => (asked.push(text), answer) });
    await removeRequirement(rows[0]!);
    expect(asked[0]).toMatch(/^"the pin clears the plate" is not met\. Removing it weakens the design's limits: say why\.$/);
    expect(useStore.getState().snapshot!.state.requirement_rows).toHaveLength(1);
    answer = "the pin moves to the other side";
    await removeRequirement(rows[0]!);
    expect(useStore.getState().snapshot!.state.requirement_rows ?? []).toEqual([]);
    expect(shown(CommandLine)).not.toContain("not met");

    // Value (extended): protects=a prose longer than an entry's intent may be (MAX_INTENT_CHARS) still makes and removes a
    // requirement: the intent is cut, the prose kept whole; fails_when=the change is refused at /intent; why_new=review of
    // R6; seam=intentOf; no_claim=where the cut falls.
    const long = `the pin clears the plate ${"because the lid flexes ".repeat(60)}`.trim();
    expect(long.length).toBeGreaterThan(MAX_INTENT_CHARS);
    expect((await makeRequirement({ ...d, prose: long }, pair)).text).toMatch(/^Requirement made: the pin clears the plate because/);
    const row = useStore.getState().snapshot!.state.requirement_rows![0]!;
    expect(row.prose).toBe(long);
    answer = "the plate goes";
    await removeRequirement(row);
    expect(useStore.getState().snapshot!.state.requirement_rows ?? []).toEqual([]);
  });
});

describe("Interference dialog, after review", () => {
  // Value: protects=a pair is acted on only from a result for the fields as they are: after Clearance or Bodies change,
  // Mark intended and Make requirement are off and the dialog says to compute again; computing turns them on;
  // fails_when=the buttons act on a pair from a result for other fields; why_new=outside review of the branch (C14);
  // seam=InterferenceDialog's current; no_claim=a change of the design (it computes again by itself).
  it("turns the pair's actions off when the fields change, until it computes again", async () => {
    await three();
    await start("inspect.interference");
    useStore.getState().patchDialog({ clearance: "3", prose: "the pin clears the plate", reason: "a press fit" });
    const Mounted = () => createElement(InterferenceDialog, { d: useStore((x) => x.dialog) as InterferenceState });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(Mounted)));
    const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);
    const computed = async () => {
      await act(async () => (button("Compute") ?? button("Compute again"))!.click());
      for (let k = 0; k < 100 && !button("Make requirement"); k++) await act(() => new Promise((r) => setTimeout(r, 10)));
    };
    try {
      await computed();
      expect(button("Make requirement")!.disabled).toBe(false);
      expect(button("Mark intended")!.disabled).toBe(false);
      act(() => useStore.getState().patchDialog({ clearance: "5" }));
      expect(button("Make requirement")!.disabled).toBe(true);
      expect(button("Mark intended")!.disabled).toBe(true);
      expect(host.textContent).toContain("Compute again to act on a pair");
      await computed();
      expect(button("Make requirement")!.disabled).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
