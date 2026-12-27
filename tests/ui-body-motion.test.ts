// The Move/Copy and Mirror dialogs of bodies (upstream ui-egui dialogs_move.rs and dialogs.rs Kind::Mirror at solidcraft
// b01cd9515700fedc2f2bc2051b472dc93859d65e), through the app's store over an in-process runtime: the dialogs open from
// their commands, body, edge and face picks fill their inputs, and OK lands solid.move and solid.mirror.

import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { keptAxisName, mirrorBodiesCall, mirrorBodiesFromParams, moveBodiesCall, moveBodiesFromParams, newMirrorBodies, newMoveBodies } from "../src/ui/dialogs/bodyMotion.js";
import { pickBody, pickedBodies, takesBodies } from "../src/ui/dialogs/bodyPicks.js";
import { COMMAND_HELP, IMPLEMENTED, SOLID_PANELS, panelCommands } from "../src/ui/commands.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import { mirrorPlanePick } from "../src/ui/viewport/planePick.js";
import { pickMotionRef } from "../src/ui/viewport/Viewport.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated, standInKeys } from "./ui-support.js";

/** Boxes of 20 × 20 × 10 at the given x, as the UI's calls build them; their steps. */
async function boxes(...at: readonly (readonly [string, number])[]): Promise<string[]> {
  await connected();
  const steps: string[] = [];
  for (const [name, x] of at) {
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, `${name}'s sketch`);
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [x, 0], p1: [x + 20, 20] } }, `${name}'s outline`);
    await mutated({ op: "sketch.finish", params: {} }, "done");
    steps.push((await mutated({ op: "solid.extrude", params: { distance: 10, name } }, name)).feature);
  }
  return steps;
}

const dialog = <K extends Dialog["kind"]>(kind: K) => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe(kind);
  return d as Extract<Dialog, { kind: K }>;
};
const bodies = () => useStore.getState().snapshot!.state.bodies;
const box = (name: string) => bodies().find((b) => b.name === name)!.measures.bbox;
const near = (got: readonly number[], want: readonly number[]) => want.forEach((v, i) => expect(got[i]).toBeCloseTo(v, 6));

describe("the Move/Copy dialog of bodies", () => {
  it("is on the ribbon under M, which in a sketch stays the sketch's Move/Copy", async () => {
    await standInKeys(); // the window keys.ts reads its size from
    const { commandForKey } = await import("../src/ui/keys.js");
    const shown = SOLID_PANELS.flatMap((p) => panelCommands("SOLID", p).map((c) => c.id));
    for (const id of ["solid.move", "solid.mirror"]) {
      expect(IMPLEMENTED.has(id)).toBe(true);
      expect(shown).toContain(id);
    }
    expect(commandForKey("m", false)?.id).toBe("solid.move");
    expect(commandForKey("m", true)?.id).toBe("sketch.move");
    expect(COMMAND_HELP["solid.mirror"]).not.toContain("features");
  });

  it("needs a body, starts with the selected ones and lands a move of the clicked ones", async () => {
    await connected();
    expect(disabledReason("solid.move")).toBe("there is no body to move");
    expect(disabledReason("solid.mirror")).toBe("there is no body to mirror");
    await boxes(["A", 0], ["B", 30]);
    expect(disabledReason("solid.move")).toBeNull();
    await start("solid.move");
    expect(dialog("moveBodies").bodies).toEqual([]); // two bodies and none selected: nothing is guessed
    expect(moveBodiesCall(dialog("moveBodies"))).toBe("select the bodies to move");
    useStore.getState().openDialog(null);
    useStore.getState().select({ kind: "body", body: "A" });
    await start("solid.move");
    expect(dialog("moveBodies")).toMatchObject({ bodies: ["A"], copy: false, active: "bodies" });
    expect(takesBodies(dialog("moveBodies"))).toBe(true);
    pickBody("B");
    pickBody("A");
    pickBody("A");
    expect(pickedBodies(dialog("moveBodies"))).toEqual([{ kind: "body", body: "B" }, { kind: "body", body: "A" }]);
    expect(moveBodiesCall(dialog("moveBodies"))).toBe("type a distance or an angle");
    useStore.getState().patchDialog({ z: "5", x: "gap * 2" }); // text is an expression, the core's to evaluate
    expect(moveBodiesCall(dialog("moveBodies"))).toMatchObject({ params: { translate: ["gap * 2", 0, 5] } });
    useStore.getState().patchDialog({ x: "" });
    const call = moveBodiesCall(dialog("moveBodies"));
    expect(call).toEqual({ op: "execute", id: "solid.move", params: { bodies: ["B", "A"], translate: [0, 0, 5] } });
    await mutated(call as OpCall, "move both up");
    near(box("A").min, [0, 0, 5]);
    near(box("B").min, [30, 0, 5]);
    expect(featureList(useStore.getState().snapshot!).at(-1)).toMatchObject({ name: "Move1", icon: "move" });
  });

  it("turns about a clicked edge, and Edit Feature shows and amends the step", async () => {
    await boxes(["A", 0]);
    await start("solid.move"); // the only body is taken by itself
    expect(dialog("moveBodies").bodies).toEqual(["A"]);
    useStore.getState().patchDialog({ angle: "90", active: "about" });
    expect(takesBodies(dialog("moveBodies"))).toBe(false);
    // The upright edge at (20, 0): the turn about it leaves the edge where it is.
    const edges = useStore.getState().snapshot!.bodies[0]!.edges;
    pickMotionRef(dialog("moveBodies"), { kind: "edge", body: "A", index: edges.findIndex((e) => e.ref?.role === "side:l1|side:l2") });
    expect(dialog("moveBodies").about?.ref).toMatchObject({ edge: { role: "side:l1|side:l2" } });
    const r = await mutated(moveBodiesCall(dialog("moveBodies")) as OpCall, "turn it");
    near(box("A").min, [0, -20, 0]);
    near(box("A").max, [20, 0, 10]);
    await editFeature(r.feature);
    expect(dialog("moveBodies")).toMatchObject({ bodies: ["A"], angle: "90 deg", axis: "Z", copy: false, editing: r.feature, about: { ref: { edge: { role: "side:l1|side:l2" } } } });
    // The turn taken out again, a distance put in: the amend removes the keys the move no longer has.
    useStore.getState().patchDialog({ angle: "0", x: "3" });
    const amend = moveBodiesCall(dialog("moveBodies"));
    expect(amend).toMatchObject({ op: "amend", stepId: r.feature, params: { translate: [3, 0, 0], axis: null, angle: null, about: null } });
    await mutated(amend as OpCall, "slide it instead");
    near(box("A").min, [3, 0, 0]);
  });

  it("makes copies, each edited as the one body it copies", async () => {
    await boxes(["A", 0], ["B", 30]);
    useStore.getState().openDialog({ ...newMoveBodies(["A"]), y: "40", copy: true });
    const r = await mutated(moveBodiesCall(dialog("moveBodies")) as OpCall, "a copy");
    expect(bodies().map((b) => b.name)).toEqual(["A", "B", "A (2)"]);
    await editFeature(r.feature);
    expect(dialog("moveBodies").copy).toBe(true);
    pickBody("B");
    expect(dialog("moveBodies").bodies).toEqual(["B"]); // replaced, not added
    await mutated(moveBodiesCall(dialog("moveBodies")) as OpCall, "copy B instead");
    near(box("A (2)").min, [30, 40, 0]);
  });

  it("keeps what the fields cannot show, and says when it has no dialog", () => {
    const p = { bodies: ["A"], axis: [1, 1, 0], angle: 30, origin: [1, 2, 3] };
    const d = moveBodiesFromParams("s", p, ["A"]);
    expect(d).toMatchObject({ axis: "kept", keptAxis: [1, 1, 0], origin: [1, 2, 3] });
    expect(moveBodiesCall(d as Exclude<typeof d, string>)).toMatchObject({ params: { axis: [1, 1, 0], angle: 30, origin: [1, 2, 3], about: null, translate: null } });
    // An edge named by its number (an agent may) stays named by it.
    const byIndex = moveBodiesFromParams("s", { bodies: ["A"], axis: [0, 0, 1], angle: 30, about: { edge: { step: "x", index: 4 } } }, ["A"]);
    expect(byIndex).toMatchObject({ about: { ref: { edge: { step: "x", index: 4 } }, label: "Edge 4" } });
    expect(moveBodiesFromParams("s", { bodies: ["A"], matrix: [] }, ["A"])).toMatch(/given as a matrix/);
  });

  it("leaves a turn that names no axis as it is, about its component's Z", async () => {
    await connected();
    // A component turned 90° about X: its Z axis is the design's −Y.
    await mutated({ op: "execute", id: "component.create", params: { name: "Turned", transform: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0] } }, "a turned part");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "an outline");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 20, name: "A" } }, "a box");
    const m = await mutated({ op: "execute", id: "solid.move", params: { bodies: ["A"], angle: 90 } }, "an agent's turn");
    const before = box("A");
    await editFeature(m.feature);
    expect(dialog("moveBodies")).toMatchObject({ axis: "kept" });
    expect(keptAxisName(dialog("moveBodies").keptAxis)).toBe("Component Z");
    await mutated(moveBodiesCall(dialog("moveBodies")) as OpCall, "OK, nothing changed");
    near(box("A").min, before.min);
    near(box("A").max, before.max);
    // An axis chosen in the dialog is the design's.
    useStore.getState().openDialog({ ...dialog("moveBodies"), axis: "Z" });
    expect(moveBodiesCall(dialog("moveBodies"))).toMatchObject({ params: { axis: [0, 0, 1] } });
  });

  it("takes a new axis line picked on the body the edited move changed", async () => {
    const [a] = await boxes(["A", 0]);
    const m = await mutated({ op: "execute", id: "solid.move", params: { bodies: ["A"], axis: [0, 0, 1], angle: 180 } }, "turn it");
    await editFeature(m.feature);
    const edges = useStore.getState().snapshot!.bodies[0]!.edges;
    const upright = edges.findIndex((e) => e.ref?.role === "side:l1|side:l2");
    expect(edges[upright]!.ref!.step).toBe(m.feature); // the pick names the move itself
    pickMotionRef(dialog("moveBodies"), { kind: "edge", body: "A", index: upright });
    await mutated(moveBodiesCall(dialog("moveBodies")) as OpCall, "about its own edge");
    expect(useStore.getState().snapshot!.steps.at(-1)!.params["about"]).toEqual({ edge: { step: a, role: "side:l1|side:l2" } });
    near(box("A").min, [20, -20, 0]);
  });

  it("says so when a picked face has no name to be found by again", async () => {
    await boxes(["A", 0]);
    const s = useStore.getState().snapshot!;
    const nameless = s.bodies.map((b) => ({ ...b, faces: b.faces.map(({ ref: _ref, ...f }) => f) }));
    useStore.setState({ snapshot: { ...s, bodies: nameless } as never });
    useStore.getState().openDialog(newMirrorBodies(["A"]));
    pickMotionRef(dialog("mirrorBodies"), { kind: "face", body: "A", index: 0 });
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringMatching(/^Mirror: this face has no stable reference/) });
    expect(dialog("mirrorBodies").plane).toBeNull();
  });

  it("opens from a sketch by finishing it first", async () => {
    await boxes(["A", 0]);
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch left open");
    await start("solid.mirror");
    expect(useStore.getState().snapshot!.state.activeSketch).toBeNull();
    expect(dialog("mirrorBodies").bodies).toEqual(["A"]);
  });
});

describe("the Mirror dialog of bodies", () => {
  it("mirrors in a clicked face and joins, and edits the plane", async () => {
    const [a] = await boxes(["A", 0]);
    await start("solid.mirror");
    expect(dialog("mirrorBodies")).toMatchObject({ bodies: ["A"], plane: null, combine: false, active: "plane" });
    expect(mirrorBodiesCall(dialog("mirrorBodies"))).toMatch(/^select the mirror plane/);
    const faces = useStore.getState().snapshot!.bodies[0]!.faces;
    pickMotionRef(dialog("mirrorBodies"), { kind: "face", body: "A", index: faces.findIndex((f) => f.ref?.role === "side:l2") });
    useStore.getState().patchDialog({ combine: true });
    const call = mirrorBodiesCall(dialog("mirrorBodies"));
    expect(call).toEqual({ op: "execute", id: "solid.mirror", params: { bodies: ["A"], plane: { face: { step: a, role: "side:l2" } }, combine: true } });
    const r = await mutated(call as OpCall, "the other half");
    near(box("A").min, [0, 0, 0]);
    near(box("A").max, [40, 20, 10]);
    await editFeature(r.feature);
    expect(dialog("mirrorBodies")).toMatchObject({ bodies: ["A"], combine: true, editing: r.feature, plane: { value: { face: { role: "side:l2" } } } });
    useStore.getState().patchDialog({ plane: { value: "XZ", label: "XZ" } });
    await mutated(mirrorBodiesCall(dialog("mirrorBodies")) as OpCall, "in XZ instead");
    near(box("A").min, [0, -20, 0]);
    near(box("A").max, [20, 20, 10]);
  });

  it("makes new bodies, and keeps a plane given by its point and normal", async () => {
    await boxes(["A", 10], ["B", 40]);
    useStore.getState().openDialog({ ...newMirrorBodies(["A", "B"]), plane: { value: "YZ", label: "YZ" } });
    await mutated(mirrorBodiesCall(dialog("mirrorBodies")) as OpCall, "both");
    expect(bodies().map((b) => b.name)).toEqual(["A", "B", "A (2)", "B (2)"]);
    near(box("B (2)").min, [-60, 0, 0]);
    const plane = { origin: [0, 0, 5], normal: [0, 0, 1] };
    const d = mirrorBodiesFromParams("s", { bodies: ["A"], plane }, ["A"]);
    expect(d.plane).toEqual({ value: plane, label: "Plane by its point and normal" });
    expect(mirrorBodiesCall(d)).toEqual({ op: "amend", stepId: "s", params: { bodies: ["A"], plane } });
  });
});

describe("a construction plane as Mirror's plane", () => {
  it("is picked in the view, the browser or the timeline, lands by its step and shows its name again", async () => {
    await boxes(["A", 10]);
    const made = await mutated({ op: "execute", id: "construct.plane.offset", params: { base: "YZ", offset: 5, name: "Middle" } }, "plane");
    for (const kind of ["cplane", "feature"] as const) {
      useStore.getState().openDialog({ ...newMirrorBodies(["A"]), active: "bodies" });
      expect(mirrorPlanePick({ kind, step: made.feature })).toBe(false);
      useStore.getState().openDialog(newMirrorBodies(["A"]));
      expect(mirrorPlanePick({ kind, step: made.feature })).toBe(true);
      expect(dialog("mirrorBodies").plane).toEqual({ value: made.feature, label: "Middle" });
    }
    const r = await mutated(mirrorBodiesCall(dialog("mirrorBodies")) as OpCall, "about the middle");
    near(box("A (2)").min, [-20, 0, 0]);
    await editFeature(r.feature);
    expect(dialog("mirrorBodies").plane).toEqual({ value: made.feature, label: "Middle" });
    expect(mirrorPlanePick({ kind: "plane", name: "XZ" })).toBe(true);
    expect(dialog("mirrorBodies").plane).toEqual({ value: "XZ", label: "XZ" });
  });
});
