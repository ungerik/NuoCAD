// The Rectangular Pattern and Circular Pattern dialogs of bodies, features and faces (upstream ui-egui dialogs.rs Kind::PatternRect and
// Kind::PatternCirc, dialogs_dense.rs pattern_direction_group, at solidcraft 0b976da3bc2406ccde5b057f049805e1a13a8ab6),
// through the app's store over an in-process runtime.

import { describe, expect, it } from "vitest";
import type { OpCall } from "../src/runtime/protocol.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { COMMAND_HELP, IMPLEMENTED, SOLID_PANELS, panelCommands } from "../src/ui/commands.js";
import { pickBody, pickedBodies, takesBodies } from "../src/ui/dialogs/bodyPicks.js";
import { asType, linePick, newSolidPattern, originAxisPick, picksLine, sketchLinePick, skipText, solidPatternCall, solidPatternFields, solidPatternFromParams, withObjects, withRow, type SolidPatternState } from "../src/ui/dialogs/solidPattern.js";
import { litFaces, toggledFace } from "../src/ui/dialogs/facePicks.js";
import { featureOfFace, litFeatures, pickFeature, takesFeatures } from "../src/ui/dialogs/featurePicks.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore, type Sel } from "../src/ui/store.js";
import { eventShapeOk } from "../src/ui/track.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { planeDialogClick, planeDialogHover } from "../src/ui/viewport/planePick.js";
import { syncCamera, toScreen } from "../src/ui/viewport/view.js";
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

  // Value: protects=a click on a sketch's line in the view goes into the axis as that line and into a direction as the way
  // it runs, a round edge is refused for a direction, and the pointer lights the line only while one of them is active;
  // fails_when=the click goes to the body behind, or the dialog takes a line for its objects; why_new=sketchLinePick was
  // called by hand, never through a click; seam=none; no_claim=what the renderer finds under the pointer (given here).
  it("takes a sketch's line clicked in the view as the axis or a direction", async () => {
    await boxes(["A", 30]);
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [0, 20]] } }, "a line");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const curve = store().snapshot!.sketches[0]!.curves.find((c) => c.type === "line")!.id;
    camera.set({ ...DEFAULT_CAMERA, target: [0, 10, 0], distance: 200 });
    syncCamera(camera.get());
    const on = toScreen([0, 10, 0])!, off = toScreen([-30, 40, 0])!;
    await start("solid.pattern.circular");
    patch({ active: "objects" });
    expect([planeDialogHover(on.x, on.y), planeDialogClick(on.x, on.y, () => null)]).toEqual([false, false]);
    patch({ active: "axis" });
    expect([planeDialogHover(on.x, on.y), planeDialogHover(off.x, off.y)]).toEqual([true, false]);
    expect(planeDialogClick(on.x, on.y, () => null)).toBe(true);
    expect(dialog().axis!.value).toEqual({ sketch, curve });
    await mutated(solidPatternCall({ ...dialog(), ...withRow(dialog(), 0, { count: "2" }) }) as OpCall, "about the line");
    // Half a turn about Y takes x 30 to 40 and z 0 to 5 to the other side.
    expect(corner("A (2)")).toEqual([-40, 0, -5]);

    await mutated({ op: "execute", id: "solid.cylinder", params: { radius: 3, height: 5, base: [60, 0, 0], name: "Pin" } }, "a round body");
    const rim = store().snapshot!.bodies.find((b) => b.name === "Pin")!.edges.findIndex((e) => /top|\+z/.test(e.ref?.role ?? ""));
    store().openDialog({ ...newSolidPattern("solid.pattern.rectangular", ["A"]), active: "dir1" });
    expect(planeDialogClick(on.x, on.y, () => null)).toBe(true);
    expect(dialog().dir1).toEqual({ value: [0, 1, 0], label: "Y axis" });
    expect(planeDialogClick(off.x, off.y, () => ({ sel: { kind: "edge", body: "Pin", index: rim } }) as never)).toBe(true);
    expect(store().status?.text).toContain("Direction: pick a straight edge, a sketch line or an axis of the origin");
    expect(dialog().dir1!.label).toBe("Y axis");
  });

  it("keeps the bodies when the type changes, and reads left alignment as flipped", () => {
    const d = asType({ ...newSolidPattern("solid.pattern.rectangular", ["A"]), join: true }, "solid.pattern.circular");
    expect(d).toMatchObject({ command: "solid.pattern.circular", bodies: ["A"], join: true, active: "axis", rows: [{ count: "6" }, {}] });
    const read = solidPatternFromParams("solid.pattern.circular", null, { bodies: ["A"], axis: { origin: [0, 0, 0], dir: [0, 0, 1] }, count: "n", angle: 90, alignment: "left" }, ["A"]);
    expect(read).toMatchObject({ axis: { label: "Axis by its point and direction" }, angle: "90 deg", rows: [{ count: "n", flip: true, centered: false }, {}] });
  });

  it("reads a direction 2 without its spacing as the one row it is", () => {
    const row = { bodies: ["A"], dir1: [1, 0, 0], count1: 2, spacing1: 20, dir2: [0, 1, 0], count2: 3 };
    for (const [p, count] of [[row, 1], [{ ...row, distance2: "count_total" }, 1], [{ ...row, spacing2: 20 }, 3]] as const) {
      expect(solidPatternCall(solidPatternFromParams("solid.pattern.rectangular", "s", p, ["A"]))).toMatchObject({ op: "amend", params: { count2: count } });
    }
  });
});

describe("the pattern dialogs of picked faces", () => {
  const snap = () => store().snapshot!;
  const plate = () => snap().bodies.find((b) => b.name === "Plate")!;
  const volume = () => snap().state.bodies.find((b) => b.name === "Plate")!.measures.volume_mm3;
  /** The face whose middle is at (x, y, z), as the view names it now. */
  const faceAt = (x: number, y: number, z: number): number => plate().faces.findIndex((f) => {
    const own = snap().state.steps.find((s) => s.stepId === f.ref!.step)!.topology!.faces.find((t) => t.role === f.ref!.role)!;
    return Math.hypot(own.center[0] - x, own.center[1] - y, own.center[2] - z) < 1e-6;
  });
  const click = (x: number, y: number, z: number): string | null => {
    const faces = toggledFace("pattern", dialog(), snap(), plate(), faceAt(x, y, z));
    if (typeof faces === "string") return faces;
    patch({ faces });
    return null;
  };
  /** Upstream's plate with a pocket 4 deep: x 30 to 50, y -5 to 5. */
  async function pocket(): Promise<string> {
    await connected();
    await mutated({ op: "execute", id: "solid.box", params: { length: 120, width: 120, height: 10, corner: [-60, -60, 0], name: "Plate" } }, "plate");
    return (await mutated({ op: "execute", id: "solid.box", params: { length: 20, width: 10, height: 4, corner: [30, -5, 6], operation: "cut" } }, "pocket")).feature;
  }

  it("copies the pocket of the faces clicked, and Edit Feature picks others and keeps the rest", async () => {
    const cut = await pocket();
    await start("solid.pattern.rectangular");
    patch(withObjects(dialog(), "faces"));
    expect(dialog()).toMatchObject({ objects: "faces", faces: [], bodies: ["Plate"], active: "objects" });
    expect(solidPatternCall(dialog())).toBe("select the faces of a pocket, hole or boss");
    // A click goes to a face now, not to its body.
    expect(takesBodies(dialog())).toBe(false);
    expect(pickBody("Plate")).toBe(false);
    expect(click(40, 0, 6)).toBeNull();
    expect(click(30, 0, 8)).toBeNull();
    expect(click(30, 0, 8)).toBeNull(); // and out again
    patch({ ...originAxisPick({ ...dialog(), active: "dir1" }, "X"), ...withRow(dialog(), 0, { spacing: "30", flip: true }), join: true, skip: "2" });
    // Join and the copies to leave out are of bodies.
    expect(call()).toEqual({ op: "execute", id: "solid.pattern.rectangular", params: { faces: [{ step: cut, role: expect.any(String) }], dir1: [1, 0, 0], count1: 3, spacing1: 30, reversed: true } });
    const r = await mutated(call(), "pockets");
    expect(volume()).toBeCloseTo(144000 - 3 * 800, 3);

    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ editing: r.feature, objects: "faces", faces: [{ body: "Plate" }], rows: [{ count: "3", spacing: "30 mm", flip: true }, {}] });
    // The view names every face by the pattern now: the one picked is lit, a copy's is the pattern's own.
    expect(litFaces(dialog(), snap(), snap().bodies)).toEqual([{ kind: "face", body: "Plate", index: faceAt(40, 0, 6) }]);
    expect(click(10, 0, 6)).toBe("Pattern: this face was made by the pattern being edited");
    for (const [x, y] of [[30, 0], [50, 0], [40, -5], [40, 5]] as const) expect(click(x, y, 8)).toBeNull();
    patch(withRow(dialog(), 0, { count: "2" }));
    await mutated(solidPatternCall(dialog()) as OpCall, "two");
    expect(volume()).toBeCloseTo(144000 - 2 * 800, 3);
    expect(snap().state.steps.at(-1)!.warning).toBeUndefined();
    expect(snap().steps.at(-1)!.params["faces"]).toHaveLength(5);
  });

  it("opens with the faces selected kept for Faces, and turns them about an axis", async () => {
    await pocket();
    store().select({ kind: "face", body: "Plate", index: faceAt(40, 0, 6) });
    await start("solid.pattern.circular");
    expect(dialog()).toMatchObject({ objects: "bodies", bodies: ["Plate"], faces: [{ body: "Plate" }] });
    patch(asType(withObjects(dialog(), "faces"), "solid.pattern.rectangular"));
    expect(dialog()).toMatchObject({ objects: "faces", active: "dir1", faces: [{ body: "Plate" }] });
    patch(asType(dialog(), "solid.pattern.circular"));
    patch(originAxisPick(dialog(), "Z"));
    await mutated(call(), "a ring");
    expect(volume()).toBeCloseTo(144000 - 6 * 800, 3);
    expect(solidPatternFields(dialog())).toEqual(expect.arrayContaining([["Object Type", "Faces"]]));
    expect(eventShapeOk({ rev: 1, t: 0, kind: "dialog", dialog: dialog() } as never)).toBe(true);
  });
});

describe("the pattern dialogs of features", () => {
  const snap = () => store().snapshot!;
  const volume = (name = "Plate") => snap().state.bodies.find((b) => b.name === name)!.measures.volume_mm3!;
  const land = async (id: string, params: Record<string, unknown>) => (await mutated({ op: "execute", id, params }, id)).feature;
  /** The feature a click on the face at `x`, `y`, `z` stands for (the middle of its box, as the topology has it). */
  const clicked = (x: number, y: number, z: number): string | null => {
    const body = snap().bodies.find((b) => b.name === "Plate")!, step = snap().state.steps.find((s) => s.stepId === body.step)!;
    const face = step.topology!.faces.find((f) => Math.hypot(f.center[0] - x, f.center[1] - y, f.center[2] - z) < 1e-6)!;
    return featureOfFace(body, face.index, snap());
  };
  async function plate() {
    await connected();
    const base = await land("solid.box", { length: 120, width: 60, height: 10, corner: [-60, -30, 0], name: "Plate" });
    const hole = await land("solid.cylinder", { radius: 3, height: 10, base: [-40, 0, 0], operation: "cut" });
    const boss = await land("solid.box", { length: 6, width: 6, height: 5, corner: [-43, 12, 10], operation: "join" });
    return { base, hole, boss };
  }

  it("turns to features where one is clicked in the history, and repeats them", async () => {
    const { base, hole, boss } = await plate();
    await start("solid.pattern.rectangular");
    patch({ active: "objects" });
    expect(dialog()).toMatchObject({ objects: "bodies", bodies: ["Plate"], features: [] });
    expect(takesFeatures(dialog())).toBe(false);
    expect(pickFeature(hole, false)).toBe(true);
    // Clicked again in the list it stays; with Ctrl it goes.
    pickFeature(hole, false);
    pickFeature(boss, false);
    expect(dialog()).toMatchObject({ objects: "features", features: [{ step: hole, label: "Cylinder1" }, { step: boss, label: "Box2" }] });
    pickFeature(boss, true);
    expect(dialog().features).toHaveLength(1);
    pickFeature(boss, false);
    expect(takesFeatures(dialog())).toBe(true);
    expect(takesBodies(dialog())).toBe(false);
    // A face stands for the feature that made it: the side of the plate for the plate.
    expect([clicked(-40, 15, 15), clicked(-40, 0, 5), clicked(0, -30, 5)]).toEqual([boss, hole, base]);
    expect(litFeatures(dialog(), snap(), snap().bodies)).toHaveLength(6);
    patch({ ...originAxisPick({ ...dialog(), active: "dir1" }, "X"), ...withRow(dialog(), 0, { spacing: "30" }), skip: "2" });
    expect(call()).toEqual({ op: "execute", id: "solid.pattern.rectangular", params: { features: [hole, boss], dir1: [1, 0, 0], count1: 3, spacing1: 30, skip: [[[0, 1, 0]]] } });
    expect(solidPatternFields(dialog()).slice(1, 3)).toEqual([["Object Type", "Features"], ["Features", "Cylinder1, Box2"]]);
    expect(eventShapeOk({ rev: 1, t: 0, kind: "dialog", dialog: dialog() } as never)).toBe(true);
    const r = await mutated(call(), "a row");
    expect(volume()).toBeCloseTo(72000 + 2 * (180 - 90 * Math.PI), 2);

    // Edit Feature has them by name; the pattern itself and what comes after it are no features of it.
    const later = await land("solid.cylinder", { radius: 1, height: 10, base: [50, -20, 0], operation: "cut" });
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ editing: r.feature, objects: "features", features: [{ step: hole, label: "Cylinder1" }, { step: boss, label: "Box2" }], skip: "2" });
    expect(clicked(20, 15, 15)).toBe(r.feature);
    for (const [step, why] of [[r.feature, "that is the pattern being edited"], [later, "`Cylinder2` comes after the pattern being edited"]] as const) {
      expect(pickFeature(step, true)).toBe(true);
      expect(store().status?.text).toContain(why);
    }
    pickFeature(boss, true);
    patch({ skip: "" });
    await mutated(solidPatternCall(dialog()) as OpCall, "holes only");
    expect(volume()).toBeCloseTo(72000 + 180 - 3 * 90 * Math.PI - 10 * Math.PI, 2);
  });

  it("starts with the feature selected, and says why a sketch is none", async () => {
    const { hole } = await plate();
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "sketch")).feature;
    await mutated({ op: "sketch.finish", params: { sketch } } as never, "finish");
    store().select({ kind: "feature", step: hole });
    await start("solid.pattern.circular");
    expect(dialog()).toMatchObject({ objects: "features", features: [{ step: hole }], active: "axis" });
    expect(pickFeature(sketch, false)).toBe(false); // the axis takes the click
    patch({ active: "objects" });
    expect(pickFeature(sketch, false)).toBe(true);
    expect(store().status?.text).toContain("a sketch is neither");
    expect(dialog().features).toHaveLength(1);
    patch({ ...originAxisPick({ ...dialog(), active: "axis" }, "Z"), ...withRow(dialog(), 0, { count: "2" }) });
    await mutated(call(), "a ring");
    expect(volume()).toBeCloseTo(72000 + 180 - 2 * 90 * Math.PI, 2);
    // Each type keeps its picks, and a pattern of bodies edited stays one of bodies.
    expect(withObjects(dialog(), "bodies")).toMatchObject({ bodies: ["Plate"], features: [{ step: hole }], active: "objects" });
    patch({ ...withObjects(dialog(), "bodies"), editing: "x" });
    expect(pickFeature(hole, false)).toBe(false);
  });
});

describe("a construction axis as a Circular Pattern's axis", () => {
  it("is picked in the view or by its row or timeline item, lands by its step and shows its name again", async () => {
    await boxes(["A", 40]);
    const made = await mutated({ op: "execute", id: "construct.axis.two_points", params: { a: { point: [30, 0, 0] }, b: { point: [30, 0, 10] }, name: "Hub" } }, "axis");
    for (const kind of ["caxis", "feature"] as const) {
      store().openDialog({ ...newSolidPattern("solid.pattern.circular", ["A"]), active: "axis" });
      pickLine({ kind, step: made.feature });
      expect(dialog().axis).toEqual({ value: { axis: made.feature }, label: "Hub" });
    }
    const r = await mutated(call(), "around the hub");
    expect(bodies()).toHaveLength(6);
    await editFeature(r.feature);
    expect(solidPatternFields(dialog())).toContainEqual(["Axis", "Hub"]);
    expect(solidPatternCall(dialog())).toMatchObject({ op: "amend", params: { axis: { axis: made.feature } } });
    // A call that names it by its name shows that name.
    expect(solidPatternFromParams("solid.pattern.circular", null, { bodies: ["A"], axis: "Hub", count: 6 }, ["A"], {}, [], store().snapshot!.axes).axis!.label).toBe("Hub");
  });
});
