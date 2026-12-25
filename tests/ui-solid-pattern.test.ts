// The Rectangular Pattern and Circular Pattern dialogs of bodies (upstream ui-egui dialogs.rs Kind::PatternRect and
// Kind::PatternCirc, dialogs_dense.rs pattern_direction_group, at solidcraft 0b976da3bc2406ccde5b057f049805e1a13a8ab6),
// through the app's store over an in-process runtime.

import { describe, expect, it } from "vitest";
import type { OpCall } from "../src/runtime/protocol.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { COMMAND_HELP, IMPLEMENTED, SOLID_PANELS, panelCommands } from "../src/ui/commands.js";
import { pickBody, pickedBodies, takesBodies } from "../src/ui/dialogs/bodyPicks.js";
import { asType, linePick, newSolidPattern, originAxisPick, picksLine, sketchLinePick, skipText, solidPatternCall, solidPatternFromParams, withRow, type SolidPatternState } from "../src/ui/dialogs/solidPattern.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore, type Sel } from "../src/ui/store.js";
import { connected, mutated } from "./ui-support.js";

const store = () => useStore.getState();
const dialog = () => {
  expect(store().dialog?.kind).toBe("solidPattern");
  return store().dialog as SolidPatternState;
};
const patch = (p: object) => store().patchDialog(p as never);
const call = () => solidPatternCall(dialog()) as Extract<OpCall, { op: "execute" }>;
const bodies = () => store().snapshot!.state.bodies.map((b) => b.name);
const corner = (name: string) => store().snapshot!.state.bodies.find((b) => b.name === name)!.measures.bbox.min.map((x) => Math.round(x * 1e6) / 1e6 + 0);

async function boxes(...at: readonly (readonly [string, number])[]): Promise<void> {
  await connected();
  for (const [name, x] of at) await mutated({ op: "execute", id: "solid.box", params: { length: 10, width: 10, height: 5, corner: [x, 0, 0], name } }, name);
}
const edge = (role: string): Sel => ({ kind: "edge", body: "A", index: store().snapshot!.bodies.find((b) => b.name === "A")!.edges.findIndex((e) => e.ref?.role === role) });
const pickLine = (sel: Sel) => {
  const p = linePick(dialog(), sel, store().snapshot!, store().meshes);
  if (p && !("refused" in p)) patch(p);
  return p;
};

describe("the Rectangular Pattern dialog of bodies", () => {
  it("is on the ribbon, needs a body, and starts with the selected ones", async () => {
    const shown = SOLID_PANELS.flatMap((p) => panelCommands("SOLID", p).map((c) => c.id));
    for (const id of ["solid.pattern.rectangular", "solid.pattern.circular"]) {
      expect(IMPLEMENTED.has(id)).toBe(true);
      expect(shown).toContain(id);
      expect(COMMAND_HELP[id]).toBeTruthy();
    }
    await connected();
    expect(disabledReason("solid.pattern.rectangular")).toBe("there is no body to pattern");
    await boxes(["A", 0], ["B", 0]);
    await start("solid.pattern.rectangular");
    expect(dialog()).toMatchObject({ bodies: [], active: "objects" });
    expect(solidPatternCall(dialog())).toBe("select the bodies to pattern");
    expect(takesBodies(dialog())).toBe(true);
    pickBody("A");
    pickBody("B");
    pickBody("B");
    expect(pickedBodies(dialog())).toEqual([{ kind: "body", body: "A" }]);
    expect(solidPatternCall(dialog())).toMatch(/^select a direction/);
  });

  it("takes an edge's direction, lands the copies, and Edit Feature amends them", async () => {
    await boxes(["A", 0]);
    await start("solid.pattern.rectangular"); // the only body by itself
    expect(dialog()).toMatchObject({ bodies: ["A"], active: "dir1" });
    expect(picksLine(dialog())).toBe(true);
    expect(linePick(dialog(), { kind: "face", body: "A", index: 0 }, store().snapshot!, store().meshes)).toBeNull();
    pickLine(edge("+x|+z"));
    // The edge runs along Y, either way round.
    expect(dialog().dir1!.value).toEqual([0, expect.closeTo(dialog().dir1!.label.startsWith("−") ? -1 : 1, 12), 0]);
    patch(originAxisPick(dialog(), "X"));
    expect(call()).toEqual({ op: "execute", id: "solid.pattern.rectangular", params: { bodies: ["A"], dir1: [1, 0, 0], count1: 3, spacing1: 20 } });
    const r = await mutated(call(), "a row");
    expect(bodies()).toEqual(["A", "A (2)", "A (3)"]);
    expect(corner("A (3)")).toEqual([40, 0, 0]);
    expect(featureList(store().snapshot!).at(-1)).toMatchObject({ name: "Pattern1", icon: "pattern_rect" });

    // A grid with one copy left out; what the pattern no longer has is taken out of it.
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ editing: r.feature, dir1: { label: "X axis" }, dir2: null, skip: "" });
    patch({ dir2: { value: [0, 1, 0], label: "Y axis" }, skip: "3.2 2", ...withRow({ ...dialog(), ...withRow(dialog(), 0, { distance: "count_extent", extent: "60" }) }, 1, { count: "2", spacing: "15 mm" }) });
    await mutated(solidPatternCall(dialog()) as OpCall, "a grid");
    expect(bodies()).toHaveLength(4);
    expect(store().snapshot!.steps.at(-1)!.params).toEqual({ bodies: ["A"], dir1: [1, 0, 0], count1: 3, distance1: "count_extent", extent1: 60, dir2: [0, 1, 0], count2: 2, spacing2: 15, skip: [[[0, 1, 0]], [[0, 2, 1]]] });
    await editFeature(r.feature);
    expect(dialog().skip).toBe("2, 3.2");
    expect(dialog().rows[0]).toMatchObject({ distance: "count_extent", extent: "60 mm" });
  });

  it("sends each distance type's own values, expressions as typed", () => {
    const d: SolidPatternState = { ...newSolidPattern("solid.pattern.rectangular", ["A"]), dir1: { value: [1, 0, 0], label: "X axis" } };
    const of = (row: Parameters<typeof withRow>[2]) => {
      const c = solidPatternCall({ ...d, ...withRow(d, 0, row) });
      if (typeof c === "string") return c;
      const { bodies: _b, dir1: _d, ...rest } = (c as Extract<OpCall, { op: "execute" }>).params as Record<string, unknown>;
      return rest;
    };
    expect(of({ count: "n + 1", spacing: "pitch" })).toEqual({ count1: "n + 1", spacing1: "pitch" });
    expect(of({ distance: "count_total" })).toEqual({ distance1: "count_total", count1: 3, extent1: 100 });
    expect(of({ distance: "spacing_extent", spacing: "15", extent: "80", atEnd: true })).toEqual({ distance1: "spacing_extent", spacing1: 15, extent1: 80, copy_at_end1: true });
    expect(of({ distance: "count_list", list: "10 mm; 20 mm; gap" })).toEqual({ distance1: "count_list", count1: 3, spacing_list1: [10, 20, "gap"] });
    expect(of({ centered: true, flip: true })).toEqual({ count1: 3, spacing1: 20, alignment: "center", reversed: true });
    expect(of({ spacing: " " })).toMatch(/^Pitch must be a length/);
    expect(of({ distance: "count_list", list: ";" })).toMatch(/^Spacing List needs/);
  });

  it("names the copies to leave out, and why a text names none", () => {
    const d: SolidPatternState = { ...newSolidPattern("solid.pattern.circular", ["A"]), axis: { value: "Z", label: "Z axis" } };
    expect(solidPatternCall({ ...d, skip: "1" })).toMatch(/instance 1 is the original/);
    expect(solidPatternCall({ ...d, skip: "two" })).toMatch(/`two` is no copy/);
    expect(solidPatternCall({ ...d, skip: "2; 5" })).toMatchObject({ params: { skip: [[[0, 1, 0]], [[0, 4, 0]]] } });
    expect(skipText([3, [[0, 2, 1]]])).toBe("3, 3.2");
  });
});

describe("the Circular Pattern dialog of bodies", () => {
  it("turns about an axis of the origin, an edge or a sketch line, and shows what the step has", async () => {
    await boxes(["A", 30]);
    await start("solid.pattern.circular");
    expect(dialog()).toMatchObject({ bodies: ["A"], active: "axis" });
    expect(solidPatternCall(dialog())).toMatch(/^select an axis/);
    pickLine({ kind: "axis", name: "Z" });
    expect(call()).toEqual({ op: "execute", id: "solid.pattern.circular", params: { bodies: ["A"], axis: "Z", count: 6, angle: 360 } });
    patch(withRow(dialog(), 0, { count: "2" }));
    const r = await mutated(call(), "a ring");
    expect(corner("A (2)")).toEqual([-40, -10, 0]);
    await editFeature(r.feature);
    // The upright edge at (30, 0), followed by its step and role.
    patch({ active: "axis" });
    pickLine(edge("-x|-y"));
    expect(dialog().axis!.value).toMatchObject({ edge: { role: "-x|-y" } });
    await mutated(solidPatternCall(dialog()) as OpCall, "about its edge");
    expect(corner("A (2)")).toEqual([20, -10, 0]);
    await editFeature(r.feature);
    expect(dialog().axis).toMatchObject({ label: "-x|-y" });
    const line = sketchLinePick({ ...dialog(), active: "axis" }, { sketch: "s", curve: "l1", label: "line l1 of Sketch1" }, [0, 0, 0], [0, 0, 5]);
    expect(line).toEqual({ axis: { value: { sketch: "s", curve: "l1" }, label: "line l1 of Sketch1" } });
  });

  it("keeps the bodies when the type changes, and reads left alignment as flipped", () => {
    const d = asType({ ...newSolidPattern("solid.pattern.rectangular", ["A"]), join: true }, "solid.pattern.circular");
    expect(d).toMatchObject({ command: "solid.pattern.circular", bodies: ["A"], join: true, active: "axis", rows: [{ count: "6" }, {}] });
    const read = solidPatternFromParams("solid.pattern.circular", null, { bodies: ["A"], axis: { origin: [0, 0, 0], dir: [0, 0, 1] }, count: "n", angle: 90, alignment: "left" }, ["A"]);
    expect(read).toMatchObject({ axis: { label: "Axis by its point and direction" }, angle: "90 deg", rows: [{ count: "n", flip: true, centered: false }, {}] });
  });
});
