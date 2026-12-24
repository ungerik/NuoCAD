// @vitest-environment happy-dom
// The Compare Bodies dialog (src/ui/compareBodies.ts, src/ui/dialogs/CompareBodiesDialog.tsx) over inspect.compare,
// through the app's store over an in-process runtime.

import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { BY_ID, COMMAND_HELP, panelCommands } from "../src/ui/commands.js";
import { compareGroups, compareHeadline, compareOverlay, compareParams, furtherPlaces, newCompareDialog, runCompare, withCompared } from "../src/ui/compareBodies.js";
import { pickBody, pickedBodies, takesBodies } from "../src/ui/dialogs/bodyPicks.js";
import { CompareBodiesDialog } from "../src/ui/dialogs/CompareBodiesDialog.js";
import { useStore, type CompareBodiesState } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A box `height` high, 40 × 30 at the origin. */
async function box(name: string, height: number, p1: [number, number] = [40, 30]): Promise<void> {
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, `${name}'s sketch`);
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1 } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  await mutated({ op: "solid.extrude", params: { distance: height, name } }, name);
}

/** Original, 40 × 30 × 20, and Edited, 30 × 30 × 25: 6000 mm³ only in the first, 4500 only in the second. */
async function two(): Promise<void> {
  await connected();
  await box("Original", 20);
  await box("Edited", 25, [30, 30]);
}

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("compareBodies");
  return d as CompareBodiesState;
};
const ran = async (d: CompareBodiesState) => {
  const r = await runCompare(d);
  if ("error" in r) throw new Error(r.error);
  return r;
};

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

/** The open dialog on the page, following the store. */
function mounted(): HTMLElement {
  const Open = () => {
    const d = useStore((s) => s.dialog);
    return d?.kind === "compareBodies" ? createElement(CompareBodiesDialog, { d }) : null;
  };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Open)));
  return host;
}
const button = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.startsWith(text))!;

describe("Compare Bodies dialog", () => {
  it("sits in SOLID › INSPECT with help that says it aligns nothing", () => {
    expect(BY_ID.get("inspect.compare")).toMatchObject({ label: "Compare Bodies", tab: "SOLID", panel: "INSPECT", icon: "compare" });
    expect(panelCommands("SOLID", "INSPECT").map((c) => c.id)).toContain("inspect.compare");
    expect(COMMAND_HELP["inspect.compare"]).toContain("line them up with Move/Copy first");
  });

  it("opens on the selected bodies, else the design's only two, and takes picks", async () => {
    await connected();
    await box("Original", 20);
    expect(disabledReason("inspect.compare")).toBe("comparing needs two bodies");
    await box("Edited", 25);
    expect(disabledReason("inspect.compare")).toBeNull();
    await start("inspect.compare");
    expect(dialog()).toEqual({ kind: "compareBodies", a: "Original", b: "Edited", active: "a", tolerance: "0.01", region: null });
    useStore.getState().openDialog(null);
    useStore.getState().select({ kind: "face", body: "Edited", index: 0 });
    await start("inspect.compare");
    expect(dialog()).toMatchObject({ a: "Edited", b: "Original" });
    expect(takesBodies(dialog())).toBe(true);
    expect(pickedBodies(dialog())).toEqual([{ kind: "body", body: "Edited" }, { kind: "body", body: "Original" }]);
    // The other input's body is refused; a new one goes in and the next click to the second input.
    pickBody("Original");
    expect(dialog().a).toBe("Edited");
    expect(useStore.getState().status?.text).toContain("pick two different bodies");
    await box("Third", 5);
    pickBody("Third");
    expect(dialog()).toMatchObject({ a: "Third", b: "Original", active: "b" });
    pickBody("Edited");
    expect(dialog()).toMatchObject({ a: "Third", b: "Edited" });
    // Three bodies and none selected: nothing is guessed.
    expect(newCompareDialog([], ["A", "B", "C"])).toMatchObject({ a: null, b: null, active: "a" });
    expect(newCompareDialog(["B"], ["A", "B", "C"])).toMatchObject({ a: "B", b: null, active: "b" });
    expect(withCompared(newCompareDialog(["B"], ["A", "B", "C"]), "B")).toContain("two different bodies");
  });

  it("says that it compares first places only, and refuses a click on a further one", async () => {
    await connected();
    await mutated({ op: "execute", id: "component.create", params: { name: "Bracket" } }, "a part");
    await box("Block", 10);
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: "Bracket", translate: [60, 0, 0] } }, "a second one");
    const bodies = useStore.getState().snapshot!.bodies;
    expect(bodies.map((b) => [b.name, b.placement])).toEqual([["Block", undefined], ["Block", 1]]);
    useStore.getState().openDialog(newCompareDialog([], ["A", "B", "C"]));
    pickBody("Block", 1);
    expect(dialog().a).toBeNull();
    expect(useStore.getState().status?.text).toContain("a further place of Block");
    const host = mounted();
    expect(host.textContent).not.toContain("more than one place");
    act(() => void pickBody("Block"));
    expect(dialog().a).toBe("Block");
    expect(host.textContent).toContain("Block stands in more than one place: the first is compared.");
    expect(furtherPlaces({ ...dialog(), b: "Other" }, [...bodies, { name: "Other" }, { name: "Other", placement: 1 }])).toBe("Block and Other stand in more than one place: the first is compared.");
  });

  it("reads the tolerance, and says what is missing", () => {
    const d = newCompareDialog(["A", "B"], ["A", "B", "C"]);
    expect(compareParams({ ...d, b: null })).toBe("pick the two bodies to compare");
    for (const tolerance of ["0", "-1", "a bit", "11"]) expect(compareParams({ ...d, tolerance }), tolerance).toBe("the tolerance must be a length from 0.001 to 10 mm");
    expect(compareParams({ ...d, tolerance: "0.05 mm" })).toEqual({ a: "A", b: "B", tolerance: 0.05, evidence: true });
  });

  it("lists the numbers and the places, and draws them red and green", async () => {
    await two();
    const { result, revision } = await ran(newCompareDialog(["Original", "Edited"], []));
    expect(compareHeadline(result)).toBe("2 places differ by more than 0.01 mm");
    // Shortened, a tolerance still is one that the places stray further than.
    expect(compareHeadline({ ...result, tolerance_mm: 0.1000006 })).toBe("2 places differ by more than 0.1 mm");
    expect(compareHeadline({ ...result, regions: [] })).toBe("The surfaces agree within 0.01 mm, but one body encloses no volume");
    const groups = compareGroups(result);
    expect(groups.map((g) => [g.label, g.severity])).toEqual([["Edited compared with Original", "normal"], ["Between the surfaces", "normal"], ["Only in Original · Volume", "error"], ["Only in Edited · Volume", "success"]]);
    expect(groups[0]!.rows.map((r) => [r.label, r.value])).toEqual([["Volume", "-1500 mm³ (-6.25 %)"], ["Area", "-400 mm²"], ["Center of mass", expect.stringMatching(/^5\.59 mm away$/)]]);
    expect(groups[2]!.rows).toMatchObject([{ label: "Place 1", value: "6000 mm³", region: 1 }]);
    expect(groups[3]!.rows).toMatchObject([{ label: "Place 2", value: "4500 mm³", region: 2 }]);
    const all = compareOverlay(result, revision, null);
    expect(all.meshes.map((m) => m.tone)).toEqual(["error", "success"]);
    expect(all.gaps).toEqual([]);
    // One place alone, with the twelve edges of its box.
    const one = compareOverlay(result, revision, 2);
    expect(one.meshes.map((m) => m.tone)).toEqual(["success"]);
    expect(one.gaps).toHaveLength(12);
    expect(one.gaps.every((g) => g.ok && Math.hypot(...g.from.map((x, k) => x - g.to[k]!)) > 4.9)).toBe(true);
    // A place without triangles is drawn as its box, and its volume shown as approximate.
    const sampled = { ...result, regions: result.regions.map(({ evidence_mesh: _, ...x }) => ({ ...x, measured_by: "sampled" as const })) };
    expect(compareOverlay(sampled, revision, null)).toMatchObject({ meshes: [], gaps: { length: 24 } });
    expect(compareGroups(sampled)[2]!.rows[0]!.value).toBe("≈ 6000 mm³");
    expect(compareGroups({ ...result, warnings: ["a note"], unlisted_regions: 1 }).slice(-2)).toMatchObject([{ label: "1 more place not listed" }, { label: "Notes", rows: [{ label: "a note" }] }]);
  });

  it("computes, shows a clicked place alone, and drops a result that no longer answers what is asked", async () => {
    await two();
    await start("inspect.compare");
    const host = mounted();
    expect(host.textContent).toContain("Line them up first with Move/Copy.");
    await act(async () => button(host, "Compute").click());
    await vi.waitFor(() => expect(host.textContent).toContain("2 places differ by more than 0.01 mm"));
    expect(useStore.getState().overlay!.meshes).toHaveLength(2);
    act(() => button(host, "Place 2").click());
    expect(button(host, "Place 2").getAttribute("aria-pressed")).toBe("true");
    expect(useStore.getState().overlay).toMatchObject({ meshes: [{ tone: "success" }], gaps: { length: 12 } });
    act(() => button(host, "Place 2").click());
    expect(useStore.getState().overlay!.meshes).toHaveLength(2);
    // Another tolerance asks something else: the old answer and its drawing go.
    act(() => useStore.getState().patchDialog({ tolerance: "6" }));
    expect(host.textContent).not.toContain("places differ");
    expect(useStore.getState().overlay).toBeNull();
    await act(async () => button(host, "Compute").click());
    await vi.waitFor(() => expect(host.textContent).toContain("1 place differs by more than 6 mm"));
    // A change of the design compares again.
    await act(async () => void (await mutated({ op: "undo" } as never, "without the edited part")));
    await vi.waitFor(() => expect(useStore.getState().dialogError ?? "").toContain("Edited"));
    expect(host.textContent).not.toContain("place differs");
    act(() => useStore.getState().openDialog(null));
    expect(useStore.getState().overlay).toBeNull();
  });

  it("does not compare on its own when the design changes after the fields did", async () => {
    await two();
    await start("inspect.compare");
    const host = mounted();
    await act(async () => button(host, "Compute").click());
    await vi.waitFor(() => expect(host.textContent).toContain("2 places differ"));
    act(() => useStore.getState().patchDialog({ b: null, active: "b" }));
    await act(async () => void (await box("Third", 5)));
    expect(useStore.getState().dialogError).toBeNull();
    expect(host.textContent).not.toContain("places differ");
  });

  it("says so when the design changed while the comparison ran", async () => {
    await two();
    await start("inspect.compare");
    const host = mounted();
    // The answer is for the design before a change that came in meanwhile.
    const { read } = useStore.getState();
    useStore.setState({ read: async (...a: Parameters<typeof read>) => {
      const r = await read(...a);
      return r.ok && r.revision !== undefined ? { ...r, revision: r.revision - 1 } : r;
    } } as never);
    try {
      await act(async () => button(host, "Compute").click());
      await vi.waitFor(() => expect(host.textContent).toContain("The design changed during the comparison"));
    } finally {
      useStore.setState({ read });
    }
    expect(host.textContent).not.toContain("places differ");
    expect(useStore.getState().overlay).toBeNull();
    await act(async () => button(host, "Compute").click());
    await vi.waitFor(() => expect(host.textContent).toContain("2 places differ"));
  });

  it("lists identical, open and unmeasured bodies as such, not as numbers", async () => {
    await connected();
    await box("Original", 20);
    await box("Copy", 20);
    const { result } = await ran(newCompareDialog(["Original", "Copy"], []));
    expect(compareHeadline(result)).toBe("Identical within 0.01 mm");
    // A tolerance raised to what the comparison can tell is not rounded down again.
    expect(compareHeadline({ ...result, tolerance_mm: 0.10044 })).toBe("Identical within 0.10044 mm");
    expect(compareHeadline({ ...result, tolerance_mm: 0.1000004 })).toBe("Identical within 0.100001 mm");
    expect(compareGroups(result).map((g) => g.label)).toEqual(["Copy compared with Original", "Between the surfaces"]);
    // Nor is a distance rounded past it.
    for (const [max_mm, shown] of [[0.10046, "0.10046 mm"], [0.10053, "0.1005 mm"], [0.03, "0.03 mm"], [7.12345, "7.123 mm"]] as const) {
      const near = { ...result, tolerance_mm: 0.10049, deviation: { ...result.deviation, max_mm } };
      expect(compareGroups(near)[1]!.rows).toContainEqual(expect.objectContaining({ label: "Largest distance", value: shown }));
    }
    const open = { ...result, b: { ...result.b, volume_mm3: null }, difference: { ...result.difference, volume_mm3: null, volume_percent: null, center_of_mass: null, center_of_mass_distance_mm: null } };
    expect(compareGroups(open)[0]!.rows).toMatchObject([{ label: "Volume", value: "not a solid", help: "Original: 24000 mm³\nCopy: encloses no volume" }, { label: "Area" }]);
    const region = { index: 1, side: "only_in_a", volume_mm3: null, measured_by: "not measured", not_measured: "the reason", center: null, at: [1, 2, 3], max_deviation_mm: 4 };
    expect(compareGroups({ ...result, regions: [region] } as never)[2]!.rows).toMatchObject([{ value: "not measured", help: expect.stringMatching(/^at 1, 2, 3\n[^]*the reason/) }]);
  });

  it("shows only the last comparison's answer, and none once it is closed", async () => {
    await two();
    await start("inspect.compare");
    const host = mounted();
    const { read } = useStore.getState();
    const answers: (() => Promise<void>)[] = [];
    // Each comparison's answer waits until it is let go.
    useStore.setState({ read: (...a: Parameters<typeof read>) => new Promise((resolve) => answers.push(async () => resolve(await read(...a)))) } as never);
    const enter = () => act(async () => void host.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const settle = (k: number) => act(async () => { await answers[k]!(); await new Promise((r) => setTimeout(r)); });
    try {
      await enter();
      act(() => useStore.getState().patchDialog({ tolerance: "6" }));
      await enter();
      expect(answers).toHaveLength(2);
      await settle(1);
      expect(host.textContent).toContain("1 place differs by more than 6 mm");
      await settle(0);
      expect(host.textContent).toContain("1 place differs by more than 6 mm");
      // Closed while one runs: its answer draws nothing.
      await enter();
      act(() => useStore.getState().openDialog(null));
      expect(useStore.getState().overlay).toBeNull();
      await settle(2);
      expect(useStore.getState().overlay).toBeNull();
      expect(useStore.getState().dialogError).toBeNull();
    } finally {
      useStore.setState({ read });
    }
  });

  it("does not show the failure of a comparison whose bodies are no longer the ones asked for", async () => {
    await two();
    await start("inspect.compare");
    const host = mounted();
    const { read } = useStore.getState();
    let fail = () => {};
    useStore.setState({ read: () => new Promise((resolve) => (fail = () => resolve({ ok: false, error: { what: "inspect.compare: the kernel failed" } }))) } as never);
    const compute = async (between: () => void) => {
      act(() => button(host, "Compute").click());
      act(between);
      await act(async () => { fail(); await new Promise((r) => setTimeout(r)); });
    };
    try {
      await compute(() => useStore.getState().patchDialog({ tolerance: "6" }));
      expect(useStore.getState().dialogError).toBeNull();
      expect(button(host, "Compute").disabled).toBe(false);
      await compute(() => {});
      expect(useStore.getState().dialogError).toBe("the kernel failed");
    } finally {
      useStore.setState({ read });
    }
  });

  it("clears and activates the two inputs by their chips", async () => {
    await two();
    await start("inspect.compare");
    const host = mounted();
    const chips = () => [...host.querySelectorAll<HTMLElement>(".chip")];
    act(() => chips()[1]!.click());
    expect(dialog()).toMatchObject({ a: "Original", b: "Edited", active: "b" });
    act(() => chips()[0]!.querySelector<HTMLElement>(".x")!.click());
    expect(dialog()).toMatchObject({ a: null, b: "Edited", active: "a" });
    expect((button(host, "Compute") as HTMLButtonElement).disabled).toBe(true);
    act(() => chips()[1]!.querySelector<HTMLElement>(".x")!.click());
    expect(dialog()).toMatchObject({ a: null, b: null, active: "b" });
  });

  it("has a style for every group severity it and the Interference dialog use", () => {
    // Both dialogs put a group's severity on it as a class; "warning" once had no style, only "warn".
    const css = fs.readFileSync(path.resolve(import.meta.dirname, "../src/ui/styles/dialogs.css"), "utf8");
    for (const severity of ["error", "warning"]) expect(css, severity).toContain(`.dialog .results .group.${severity} .head`);
    expect(css).toContain(".dialog .compare-results .group.success .head");
  });
});
