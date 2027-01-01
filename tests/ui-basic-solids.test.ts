// The Box, Cylinder, Sphere and Torus dialogs (upstream ui-egui dialogs.rs Kind::Primitive and box_corner at b01cd951),
// through the app's store over an in-process runtime: the commands sit in SOLID › CREATE, a picked face or corner places
// the solid and it stays there as its size changes, a bad field says why, and Edit Feature opens the step it made.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Vec3 } from "../src/kernel/types.js";
import type { PrimitiveCommand } from "../src/ops/primitives.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import { disabledReason, lastCommand, start } from "../src/ui/actions.js";
import { COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { pickBody, takesBodies } from "../src/ui/dialogs/bodyPicks.js";
import { PrimitiveDialog } from "../src/ui/dialogs/PrimitiveDialogs.js";
import { faceMiddle, facePlane, flatNormal, newPrimitiveDialog, placedOn, primitiveDialogFromParams, placeTexts, primitiveCall, sizedBy, type PrimitiveDialogState } from "../src/ui/dialogs/primitiveCalls.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { okState } from "../src/ui/dialogs/Dialogs.js";
import { featureList } from "../src/ui/shell/features.js";
import { designNow, previewKey, useStore } from "../src/ui/store.js";
import { endRunningCommand } from "../src/ui/shell/Toolbar.js";
import { dialogFields, dialogTitle, eventShapeOk } from "../src/ui/track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("primitive");
  return d as PrimitiveDialogState;
};
const snapshot = () => useStore.getState().snapshot!;
const body = (name: string) => snapshot().state.bodies.find((b) => b.name === name)!.measures;
const patch = (p: Partial<PrimitiveDialogState>) => useStore.getState().patchDialog(p);
const make = (id: string, params: Record<string, unknown>) => mutated({ op: "execute", id, params }, id);
const apply = async () => {
  const call = primitiveCall(dialog());
  if (typeof call === "string") throw new Error(call);
  return mutated(call, "apply");
};
const sent = () => primitiveCall(dialog()) as unknown;
const recorded = () => eventShapeOk({ kind: "dialog", rev: 1, t: 0, dialog: JSON.parse(JSON.stringify(useStore.getState().dialog)) } as never);
/** The face of a body whose outward normal is `n` where it is flat, as the view would pick it. */
const faceTowards = (name: string, n: Vec3, placement?: number) => {
  const view = snapshot().bodies.find((b) => b.name === name && b.placement === placement)!, mesh = useStore.getState().meshes.get(view.meshId)!;
  const index = view.faces.findIndex((_, i) => flatNormal(mesh, i)?.every((x, k) => Math.abs(x - n[k]!) < 1e-6));
  expect(index).toBeGreaterThanOrEqual(0);
  return { view, mesh, index };
};
const clickFace = (name: string, n: Vec3, at: Vec3, placement?: number) => {
  const { view, mesh, index } = faceTowards(name, n, placement);
  patch(placedOn(dialog(), snapshot(), view, at, facePlane(view, mesh, index), view.faces[index]!.label));
};
const near = (got: readonly number[], want: readonly number[]) => got.forEach((x, i) => expect(x).toBeCloseTo(want[i]!, 6));

describe("the basic solids' dialogs", () => {
  it.each<[PrimitiveCommand, string, object, number]>([
    ["solid.box", "Box", { length: 20, width: 20, height: 20 }, 8000],
    ["solid.cylinder", "Cylinder", { diameter: 20, height: 20 }, Math.PI * 100 * 20],
    ["solid.cone", "Cone", { diameter: 20, top_diameter: 0, height: 20 }, (Math.PI * 100 * 20) / 3],
    ["solid.wedge", "Wedge", { length: 20, width: 20, height: 20, top_x_min: 0, top_x_max: 20, top_z_min: 0, top_z_max: 0 }, 4000],
    ["solid.sphere", "Sphere", { diameter: 20 }, (4 / 3) * Math.PI * 1000],
    ["solid.torus", "Torus", { major: 20, minor: 5 }, 2 * Math.PI ** 2 * 20 * 25],
  ])("%s opens from CREATE on upstream's sizes, and Edit Feature opens the step it makes", async (id, title, sizes, volume) => {
    await connected();
    expect(IMPLEMENTED.has(id)).toBe(true);
    expect(COMMANDS.find((c) => c.id === id)).toMatchObject({ tab: "SOLID", panel: "CREATE", icon: id.slice(6) });
    expect(disabledReason(id)).toBeNull();
    await start(id);
    expect(lastCommand()).toBe(id);
    expect(primitiveCall(dialog())).toEqual({ op: "execute", id, params: sizes });
    expect(dialogTitle(dialog())).toBe(title);
    expect(recorded()).toBe(true);
    expect(renderToStaticMarkup(createElement(PrimitiveDialog, { d: dialog() }))).toContain(title.toUpperCase());
    const step = (await apply()).feature;
    expect(body("Body1").volume_mm3! / volume).toBeCloseTo(1, 9);
    expect(featureList(snapshot()).at(-1)).toMatchObject({ icon: id.slice(6) });

    await editFeature(step);
    expect(dialog()).toMatchObject({ command: id, editing: step, at: ["0 mm", "0 mm", "0 mm"] });
    expect(renderToStaticMarkup(createElement(PrimitiveDialog, { d: dialog() }))).toContain(`EDIT ${title.toUpperCase()}`);
    patch({ at: ["1 cm", "", "-5"] });
    await apply();
    const b = body("Body1").bbox!;
    const half = id === "solid.box" || id === "solid.wedge" ? 0 : id === "solid.torus" ? 25 : 10;
    near(b.min, [10 - half, -half, -5 - (id === "solid.sphere" ? 10 : id === "solid.torus" ? 5 : 0)]);
  });

  it("stands a box on a picked face, wherever the face points and whatever size it is given", async () => {
    await connected();
    await make("solid.box", { length: 40, width: 40, height: 10, center: [0, 0, 5], name: "Base" });
    await start("solid.box");
    const cases: [Vec3, Vec3, Vec3, Vec3][] = [
      [[0, 0, 1], [5, 6, 10], [0, 3, 10], [10, 9, 14]],
      [[0, 0, -1], [5, 6, 0], [0, 3, -4], [10, 9, 0]],
      [[1, 0, 0], [20, 6, 5], [20, 3, 3], [30, 9, 7]],
      [[-1, 0, 0], [-20, 6, 5], [-30, 3, 3], [-20, 9, 7]],
      [[0, -1, 0], [5, -20, 5], [0, -26, 3], [10, -20, 7]],
    ];
    for (const centred of [false, true]) for (const [n, at, min, max] of cases) {
      clickFace("Base", n, at);
      patch({ centred, sizes: { length: "10", width: "6", height: "4" } });
      expect(recorded()).toBe(true);
      const { params } = sent() as { params: Record<string, Vec3> };
      const place = params[centred ? "center" : "corner"] ?? [0, 0, 0];
      near(place, centred ? min.map((x, i) => (x + max[i]!) / 2) : min);
    }
    // A size that is an expression places the box by the parameter, and follows it.
    await make("parameters.change", { name: "h", expression: "4 mm" });
    clickFace("Base", [0, 0, -1], [0, 0, 0]);
    patch({ centred: false, sizes: { length: "h * 2", width: "6", height: "h" } });
    expect(placeTexts(dialog())).toEqual(["0 mm - (h * 2) / 2", "-3 mm", "0 mm - (h)"]);
    patch({ centred: true });
    expect(placeTexts(dialog())).toEqual(["0 mm", "0 mm", "0 mm - (h) / 2"]);
    patch({ centred: false });
    await apply();
    near(body("Body1").bbox!.min, [-4, -3, -4]);
    // Standing on +Z about its centre, the box lies half its height further up; a size that defines a parameter places it
    // by the parameter's name.
    clickFace("Base", [0, 0, 1], [0, 0, 10]);
    patch({ centred: true, sizes: { length: "l = 20", width: "6", height: "h" } });
    expect(placeTexts(dialog())).toEqual(["0 mm", "0 mm", "10 mm + (h) / 2"]);
    patch({ centred: false });
    expect(placeTexts(dialog())).toEqual(["0 mm - (l) / 2", "-3 mm", "10 mm"]);
    // A box Paste New brought in turned does not lie along the axes: the point fills its corner.
    const view = snapshot().bodies[0]!, step = snapshot().steps[0]!;
    expect(placedOn({ editing: step.stepId }, { ...snapshot(), steps: [{ ...step, turned: true }] }, view, [0, 0, 10], { origin: [0, 0, 10], normal: [0, 0, 1] }, "top").on).toMatchObject({ point: [0, 0, 10], normal: null });
    // Typed over, the place is what the fields show.
    patch({ on: null, at: ["1", "2", "3"] });
    expect((sent() as { params: object }).params).toMatchObject({ corner: [1, 2, 3] });
  });

  it("touches a face at a height single precision can't hold, square to an axis or not, so that a join fuses", async () => {
    await connected();
    await make("parameters.change", { name: "w", expression: "10 mm" });
    for (const [i, h] of [100.3, 300.7, 100.1, 100 / 3].entries()) {
      const name = `Base${i}`;
      await make("solid.box", { length: 40, width: 40, height: h, name });
      const { mesh, index } = faceTowards(name, [0, 0, 1]);
      for (const [id, faces] of [["solid.box", 5], ["solid.cylinder", 2]] as const) {
        const before = body(name).faces;
        await start(id);
        // Where the mesh's own corner says the face is, as a click finds it.
        const z = mesh.positions[3 * mesh.indices[mesh.faces[index]!.start]! + 2]!;
        clickFace(name, [0, 0, 1], [id === "solid.box" ? 8 : 28, 20, z]);
        // A formula's `=` is taken where the size becomes part of the place.
        patch({ operation: "join", targets: [name], sizes: id === "solid.box" ? { length: "=w", width: "10", height: "10" } : { diameter: "10", height: "10" } });
        await apply();
        expect(body(name).faces - before).toBe(faces);
      }
    }
    // A cylinder on each slanted face of a turned block: its axis is the plane's normal, not the mesh's.
    for (let k = 0; k < 6; k++) {
      const name = `Slanted${k}`;
      await make("solid.box", { length: 40, width: 40, height: 20, name });
      await make("solid.move", { bodies: [name], axis: [1, 2, 0.5], angle: 33.3, translate: [71.3, 3.7, 100.3] });
      const view = snapshot().bodies.find((b) => b.name === name)!, mesh = useStore.getState().meshes.get(view.meshId)!;
      await start("solid.cylinder");
      patch(placedOn(dialog(), snapshot(), view, faceMiddle(mesh, k)!, facePlane(view, mesh, k), "face"));
      patch({ operation: "join", targets: [name], sizes: { diameter: "8", height: "10" } });
      // A wider pin than this one no longer fuses when it leans by a mesh normal's error (6e-8).
      const { axis } = (sent() as { params: { axis: Vec3 } }).params, { normal } = view.faces[k]!.flat!;
      axis.forEach((x, i) => expect(Math.abs(x - normal[i]!)).toBeLessThan(1e-11));
      await apply();
      expect(body(name).faces).toBe(8);
    }
  });

  it("keeps the normal of a face turned by less than a millionth of a degree, where a wide cylinder along X stands off it", async () => {
    await connected();
    await make("solid.box", { length: 40, width: 40, height: 20, name: "Turned" });
    await make("solid.move", { bodies: ["Turned"], axis: [0, 0, 1], angle: 5e-7 });
    const view = snapshot().bodies[0]!, mesh = useStore.getState().meshes.get(view.meshId)!, k = view.faces.findIndex((f) => f.flat!.normal[0] > 0.5);
    expect(view.faces[k]!.flat!.normal[0]).toBe(1);
    await start("solid.cylinder");
    patch(placedOn(dialog(), snapshot(), view, faceMiddle(mesh, k)!, facePlane(view, mesh, k), "face"));
    patch({ sizes: { diameter: "200", height: "10" } });
    const { axis } = (sent() as { params: { axis: Vec3 } }).params;
    expect(axis[0]).toBe(1);
    expect(axis[1]).toBeCloseTo((5e-7 * Math.PI) / 180, 11);
  });

  it("opens on the flat face selected: a pin stands on it along its normal, a ball is centred on it", async () => {
    await connected();
    await make("solid.box", { length: 40, width: 30, height: 10, name: "Base" });
    const side = faceTowards("Base", [0, -1, 0]).index;
    useStore.setState({ selection: [{ kind: "face", body: "Base", index: side }] });
    await start("solid.cylinder");
    expect((sent() as { params: object }).params).toEqual({ diameter: 20, height: 20, base: [20, 0, 5], axis: [0, -1, 0] });
    expect(renderToStaticMarkup(createElement(PrimitiveDialog, { d: dialog() }))).toContain("0, -1, 0");
    patch({ operation: "join" });
    await apply();
    expect(snapshot().state.bodies).toHaveLength(1);
    near(body("Base").bbox!.min, [0, -20, -5]);
    useStore.setState({ dialog: null, selection: [{ kind: "face", body: "Base", index: faceTowards("Base", [0, 1, 0]).index }] });
    await start("solid.sphere");
    expect((sent() as { params: object }).params).toEqual({ diameter: 20, center: [20, 30, 5] });
  });

  // The middle read from the mesh was off by single precision (1e-6 mm), and a lean under 1e-9 was taken off the axis: the
  // kernel refused the one join, and left the wide one in two pieces.
  it("joins a cylinder of the same width on the round top selected, also one that leans by less than a mesh shows", async () => {
    await connected();
    for (const [name, sizes, params] of [
      ["Far", { diameter: "80", height: "10" }, { radius: 40, height: 10, base: [1023, 500, 0] }],
      ["Wide", { diameter: "1000", height: "10" }, { radius: 1000, height: 500, axis: [8e-10, 0, 1] }],
    ] as const) {
      await make("solid.cylinder", { ...params, name });
      const before = body(name).volume_mm3!;
      useStore.setState({ dialog: null, selection: [{ kind: "face", body: name, index: faceTowards(name, [0, 0, 1]).index }] });
      await start("solid.cylinder");
      patch({ operation: "join", targets: [name], sizes });
      const { base, axis } = (sent() as { params: { base: Vec3; axis?: Vec3 } }).params;
      if (name === "Far") expect(base).toEqual([1023, 500, 10]);
      else expect(axis![0]).toBeCloseTo(8e-10, 15);
      expect((await apply()).warnings).toEqual([]);
      const r = Number(sizes.diameter) / 2;
      expect(body(name).volume_mm3! / (before + Math.PI * r * r * 10)).toBeCloseTo(1, 8);
      expect(body(name).faces).toBe(name === "Far" ? 3 : 5);
    }
  });

  it("places on a ring's face at a point of the face, and leaves a curved one's normal out", async () => {
    await connected();
    await make("solid.cylinder", { diameter: 40, height: 5, name: "Ring" });
    await make("solid.cylinder", { diameter: 30, height: 5, operation: "cut", targets: ["Ring"] });
    const { mesh, index, view } = faceTowards("Ring", [0, 0, 1]);
    const at = faceMiddle(mesh, index)!;
    expect(Math.hypot(at[0], at[1])).toBeGreaterThan(14.9);
    expect(at[2]).toBeCloseTo(5, 9);
    const wall = view.faces.findIndex((f) => f.wall);
    expect(flatNormal(mesh, wall)).toBeNull();
    useStore.setState({ selection: [{ kind: "face", body: "Ring", index: wall }] });
    await start("solid.box");
    expect(dialog().on ?? null).toBeNull();
    // Nor does a strip of a wall so narrow that its mesh is flat.
    await make("solid.cylinder", { radius: 1000, height: 5, base: [0, 3000, 0], name: "Strip" });
    await make("solid.box", { length: 100, width: 1, height: 5, corner: [-1050, 2999.5, 0], operation: "intersect", targets: ["Strip"] });
    const strip = snapshot().bodies.find((b) => b.name === "Strip")!, drawn = useStore.getState().meshes.get(strip.meshId)!;
    const narrow = strip.faces.findIndex((f) => f.wall);
    expect(flatNormal(drawn, narrow)).not.toBeNull();
    expect(facePlane(strip, drawn, narrow)).toBeNull();
    useStore.setState({ dialog: null, selection: [{ kind: "face", body: "Strip", index: narrow }] });
    await start("solid.box");
    expect(dialog().on ?? null).toBeNull();
    // A corner or a curved face clicked fills the place without turning or standing the solid.
    patch(placedOn(dialog(), snapshot(), view, [20, 0, 2], null, "wall"));
    expect((sent() as { params: object }).params).toMatchObject({ corner: [20, 0, 2] });
  });

  it("reads a face of a part that stands elsewhere in the frame of the component worked in, and where a cut finds it", async () => {
    await connected();
    const part = (await make("component.create", { name: "Part" })).component!;
    await make("solid.box", { length: 20, width: 20, height: 10, name: "Block" });
    // Turned so that its top looks along the world's x, 100 mm up; its second place is 50 mm further along y.
    const occ = snapshot().state.occurrences!.find((o) => o.component === part)!.id;
    await make("occurrence.move", { occurrence: occ, move_grounded: true, to_matrix: [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 100] });
    await make("occurrence.copy", { component: part, translate: [0, 50, 0] });
    await start("solid.cylinder");
    for (const [placement, y] of [[undefined, 10], [1, 60]] as const) {
      clickFace("Block", [1, 0, 0], [10, y, 90], placement);
      const { params } = sent() as { params: { base: Vec3 } };
      near(params.base, [10, 10, 10]);
      expect(params).not.toHaveProperty("axis"); // the part's own Z
    }
    // A face selected before the command does not say in which place: the point is left to a click.
    useStore.setState({ dialog: null, selection: [{ kind: "face", body: "Block", index: 0 }] });
    await start("solid.cylinder");
    expect(dialog()).toMatchObject({ pickPoint: true, at: ["0 mm", "0 mm", "0 mm"] });
    expect(dialog().on ?? null).toBeNull();
    // From the design: made there it stands where it was clicked; a cut goes to the part's first place.
    await make("component.activate", { component: "root" });
    await start("solid.cylinder");
    clickFace("Block", [1, 0, 0], [10, 60, 90], 1);
    near((sent() as { params: { base: Vec3 } }).params.base, [10, 60, 90]);
    expect((sent() as { params: { axis: unknown } }).params.axis).toBe("X");
    patch({ operation: "cut", targets: ["Block"] });
    near((sent() as { params: { base: Vec3 } }).params.base, [10, 10, 90]);
    expect(recorded()).toBe(true);
    // Renamed while the dialog is open, the part's body is still the one picked.
    const block = snapshot().steps.find((s) => s.params["name"] === "Block")!.stepId;
    await mutated({ op: "amend", stepId: block, params: { name: "Plate" } }, "rename");
    expect(dialog()).toMatchObject({ targets: ["Plate"], on: { body: "Plate" } });
    near((sent() as { params: { base: Vec3 } }).params.base, [10, 10, 90]);
    await mutated({ op: "amend", stepId: block, params: { name: "Block" } }, "and back");
    // The second place upright, 200 mm up: picked on its top, the cut goes along the axis the first place has.
    const second = snapshot().state.occurrences!.filter((o) => o.component === part)[1]!.id;
    await make("occurrence.move", { occurrence: second, to_matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 200] });
    clickFace("Block", [0, 0, 1], [10, 10, 210], 1);
    patch({ operation: "new", targets: [] });
    expect((sent() as { params: object }).params).not.toHaveProperty("axis");
    patch({ operation: "cut", targets: ["Block"] });
    near((sent() as { params: { base: Vec3 } }).params.base, [10, 10, 90]);
    expect((sent() as { params: { axis: unknown } }).params.axis).toBe("X");
  });

  it("keeps the target it shows while an agent renames it and gives its name to another body", async () => {
    await connected();
    const a = (await make("solid.box", { length: 10, width: 10, height: 10, name: "A" })).feature;
    const b = (await make("solid.box", { length: 10, width: 10, height: 10, corner: [30, 0, 0], name: "B" })).feature;
    const cut = (await make("solid.cylinder", { diameter: 2, height: 60, base: [-5, 5, 5], axis: "X", operation: "cut", targets: ["A"] })).feature;
    await editFeature(cut);
    expect(dialog().targets).toEqual(["A"]);
    // The dialog is open while both renames arrive.
    await mutated({ op: "amend", stepId: a, params: { name: "C" } }, "A is C");
    expect(dialog().targets).toEqual(["C"]);
    await mutated({ op: "amend", stepId: b, params: { name: "A" } }, "B is A");
    expect(dialog().targets).toEqual(["C"]);
    patch({ sizes: { ...dialog().sizes, diameter: "4" } });
    await apply();
    near([body("C").volume_mm3!, body("A").volume_mm3!], [1000 - Math.PI * 4 * 10, 1000]);
  });

  it("shows the face picked under its body's name of today", async () => {
    await connected();
    const a = (await make("solid.box", { length: 10, width: 10, height: 10, name: "A" })).feature;
    await start("solid.cylinder");
    clickFace("A", [0, 0, 1], [5, 5, 10]);
    const face = dialog().on!.label.slice("A".length);
    expect(face).toMatch(/^ · face \d+$/);
    await mutated({ op: "amend", stepId: a, params: { name: "Plate" } }, "A is Plate");
    expect(dialog().on).toMatchObject({ body: "Plate", label: `Plate${face}` });
  });

  it("does not take another body for a target that goes while the dialog is open", async () => {
    await connected();
    const cube = async (name: string, x: number) => (await make("solid.box", { length: 10, width: 10, height: 10, corner: [x, 0, 0], name })).feature;
    const rename = (step: string, name: string) => mutated({ op: "amend", stepId: step, params: { name } }, `${name}`);
    const a = await cube("A", 0), b = await cube("B", 30), d = await cube("D", 60);
    await cube("E", 65);
    await cube("G", 120);
    const f = await cube("F", 90);
    const cut = (await make("solid.cylinder", { diameter: 2, height: 200, base: [-5, 5, 5], axis: "X", operation: "cut", targets: ["A"] })).feature;
    await editFeature(cut);
    patch({ targets: ["A", "D", "F"] }); // one the step recorded, two picked now
    await mutated({ op: "retract", stepId: a }, "A goes");
    // F's step cuts another body and makes none; D is used up by a step after it, and still goes by its name.
    await mutated({ op: "amend", stepId: f, params: { operation: "cut", targets: ["G"] } }, "F cuts G");
    const joined = (await make("solid.combine", { target: "E", tools: ["D"], operation: "join" })).feature;
    await rename(d, "X");
    expect(dialog().targets).toEqual(["A", "X", "F"]);
    // Their names go to other bodies, one after the other, also the name a missing body is shown under.
    await rename(b, "A");
    expect(dialog().targets).toEqual(["A (missing)", "X", "F"]);
    await rename(b, "F");
    expect(dialog().targets![2]).toBe("F (missing)");
    await rename(b, "F (missing)");
    expect(dialog().targets![2]).toBe("F (missing) (missing)");
    await rename(b, "F");
    await expect(apply()).rejects.toThrow();
    near([body("F").volume_mm3!], [1000]);
    // Back again, each is named as the design names it.
    await mutated({ op: "retract", stepId: joined }, "D is back");
    await mutated({ op: "amend", stepId: f, params: { operation: null, targets: null, name: "F2" } }, "F is back");
    expect(dialog().targets!.slice(1)).toEqual(["X", "F2"]);
  });

  it("keeps the bodies picked while an agent gives the step another target under the same name", async () => {
    await connected();
    const cube = async (name: string, x: number) => (await make("solid.box", { length: 10, width: 10, height: 10, corner: [x, 0, 0], name })).feature;
    const a = await cube("A", 0), b = await cube("B", 30);
    const cut = (await make("solid.cylinder", { diameter: 2, height: 60, base: [-5, 5, 5], axis: "X", operation: "cut", targets: ["A"] })).feature;
    await mutated({ op: "amend", stepId: a, params: { name: "C" } }, "A is C");
    await mutated({ op: "amend", stepId: b, params: { name: "A" } }, "B is A");
    await editFeature(cut);
    expect(dialog().targets).toEqual(["C"]);
    patch({ targets: ["C", "A"] });
    // The step's text says "A" before and after: the body it means is another one.
    await mutated({ op: "amend", stepId: cut, params: { targets: ["A"] }, current_names: true }, "the agent cuts the other");
    expect(dialog().targets).toEqual(["C", "A"]);
    await apply();
    near([body("C").volume_mm3!, body("A").volume_mm3!], [1000 - Math.PI * 10, 1000 - Math.PI * 10]);
  });

  it("keeps a body picked that a later step uses up, though another used-up body takes its name", async () => {
    await connected();
    const cube = async (name: string, x: number) => (await make("solid.box", { length: 10, width: 10, height: 10, corner: [x, 0, 0], name })).feature;
    const rename = (step: string, name: string) => mutated({ op: "amend", stepId: step, params: { name } }, name);
    await cube("A", 0);
    const b = await cube("B", 5), d = await cube("D", 10);
    const cut = (await make("solid.cylinder", { diameter: 2, height: 60, base: [-5, 5, 5], axis: "X", operation: "cut", targets: ["A"] })).feature;
    await editFeature(cut);
    patch({ targets: ["B"] });
    const joined = (await make("solid.combine", { target: "A", tools: ["B", "D"], operation: "join" })).feature;
    await rename(b, "X");
    expect(dialog().targets).toEqual(["X"]);
    await rename(d, "B");
    expect(dialog().targets).toEqual(["X"]);
    await apply();
    await mutated({ op: "retract", stepId: joined }, "apart again");
    near(["A", "X", "B"].map((n) => body(n).volume_mm3!), [1000, 1000 - Math.PI * 10, 1000]);
  });

  // The same call lands in the active component. Activating one leaves the revision, so OK would commit another cut than
  // the one shown.
  it("asks for a new preview when another component or placement is made active under an open dialog", async () => {
    await connected();
    await make("solid.box", { length: 20, width: 20, height: 20, name: "RootBox" });
    const part = (await make("component.create", { name: "Part" })).component!;
    await make("solid.box", { length: 20, width: 20, height: 20, name: "PartBox" });
    await make("occurrence.copy", { component: part, translate: [0, 50, 0] });
    await start("solid.sphere");
    patch({ operation: "cut", targets: [] });
    const call = primitiveCall(dialog()) as OpCall;
    const ok = () => {
      const s = useStore.getState();
      return okState(previewKey(call, designNow(s.snapshot!.state)), s.previewFor, s.preview !== null, s.previewError);
    };
    const previewed = async () => {
      useStore.getState().requestPreview(call);
      for (let i = 0; i < 100 && !ok().current; i++) await new Promise((done) => setTimeout(done, 5));
      expect(ok()).toEqual({ enabled: true, current: true });
    };
    const revision = snapshot().state.revision;
    await previewed();
    const second = snapshot().state.occurrences!.filter((o) => o.component === part)[1]!.id;
    for (const params of [{ component: "root" }, { component: part }, { component: part, occurrence: second }]) {
      await make("component.activate", params);
      expect(ok().current).toBe(false);
      await previewed();
    }
    expect(snapshot().state.revision).toBe(revision);
  });

  it("edits the size of a solid moved to another component", async () => {
    await connected();
    const part = (await make("component.create", { name: "Part" })).component!;
    await make("component.activate", { component: "root" });
    const box = (await make("solid.box", { length: 10, width: 10, height: 10, name: "Block", operation: "new" })).feature;
    await make("component.move_features", { features: [box], component: part });
    await editFeature(box);
    patch({ sizes: { ...dialog().sizes, length: "20" } });
    await apply();
    expect(body("Block").volume_mm3).toBeCloseTo(2000, 6);
  });

  it("keeps a box on the face when its height defines a parameter that changes later", async () => {
    await connected();
    await make("solid.box", { length: 40, width: 40, height: 10, center: [0, 0, 5], name: "Base" });
    await start("solid.box");
    clickFace("Base", [0, 0, -1], [0, 0, 0]);
    patch({ operation: "join", targets: ["Base"], sizes: { length: "10", width: "10", height: "h = 20" } });
    expect((sent() as { params: { corner: unknown } }).params.corner).toEqual([-5, -5, "0 mm - (h)"]);
    // The preview shows what OK makes, though it defines no parameter.
    const shown = await useStore.getState().dryRun(primitiveCall(dialog()) as OpCall);
    if (shown?.kind !== "preview" || !shown.ok) throw new Error(JSON.stringify(shown));
    expect(shown.preview.result.evaluation.status).toBe("ok");
    const mesh = Object.values(shown.preview.meshes)[0]!;
    expect(Math.min(...mesh.positions.filter((_, i) => i % 3 === 2))).toBeCloseTo(-20, 5);
    expect((await apply()).defined).toEqual(["h"]);
    near(body("Base").bbox!.min, [-20, -20, -20]);
    await make("parameters.change", { name: "h", expression: "10 mm" });
    expect(snapshot().state.bodies).toHaveLength(1);
    near(body("Base").bbox!.min, [-20, -20, -10]);
    expect(body("Base").volume_mm3!).toBeCloseTo(16000 + 1000, 6);
  });

  it("cuts the body picked in an edit, though the one it cut had that name", async () => {
    await connected();
    const a = (await make("solid.box", { length: 10, width: 10, height: 10, name: "A" })).feature;
    const b = (await make("solid.box", { length: 10, width: 10, height: 10, corner: [30, 0, 0], name: "B" })).feature;
    const cut = (await make("solid.cylinder", { diameter: 2, height: 60, base: [-5, 5, 5], axis: "X", operation: "cut", targets: ["A"] })).feature;
    await mutated({ op: "amend", stepId: a, params: { name: "C" } }, "A is C");
    await mutated({ op: "amend", stepId: b, params: { name: "A" } }, "B is A");
    await editFeature(cut);
    expect(dialog().targets).toEqual(["C"]);
    patch({ targets: ["A"] });
    await apply();
    expect(body("C").volume_mm3!).toBeCloseTo(1000, 6);
    expect(body("A").volume_mm3!).toBeCloseTo(1000 - 10 * Math.PI, 6);
  });

  it("cuts with the bodies clicked while Target Bodies is active, and an edit back to New Body lets them go", async () => {
    await connected();
    const base = (await make("solid.box", { length: 40, width: 40, height: 10, center: [0, 0, 5], name: "Base" })).feature;
    await start("solid.sphere");
    patch({ operation: "cut", pickPoint: false, pickTargets: true });
    expect(takesBodies(dialog())).toBe(true);
    expect(pickBody("Base")).toBe(true);
    patch({ sizes: { diameter: "8" }, at: ["0", "0", "10"] });
    expect(dialogFields(dialog())).toEqual([["Diameter", "8"], ["Center", "0, 0, 10"], ["Operation", "Cut"], ["Targets", "Base"]]);
    const step = (await apply()).feature;
    expect(body("Base").volume_mm3!).toBeCloseTo(16000 - (2 / 3) * Math.PI * 64, 6);
    await mutated({ op: "amend", stepId: base!, params: { name: "Plate" } }, "a better name");
    await editFeature(step);
    expect(dialog()).toMatchObject({ operation: "cut", targets: ["Plate"], sizes: { diameter: "8 mm" } });
    patch({ operation: "new" });
    await apply();
    expect(body("Plate").volume_mm3!).toBeCloseTo(16000, 6);
    expect(snapshot().state.bodies).toHaveLength(2);
  });

  it("keeps a step's radius, its direction and its expressions, and says which field is wrong", async () => {
    await connected();
    await make("parameters.change", { name: "r", expression: "4 mm" });
    const step = (await make("solid.cylinder", { radius: "r", height: 12, axis: [1, 1, 0], base: { x: "r * 2", y: 0, z: 1 } })).feature;
    await editFeature(step);
    expect(dialog()).toMatchObject({ sizes: { radius: "r", height: "12 mm" }, at: ["r * 2", "0 mm", "1 mm"], axis: [1, 1, 0] });
    expect(Object.keys(dialog().sizes).sort()).toEqual(["height", "radius"]);
    expect((sent() as { params: object }).params).toMatchObject({ radius: "r", height: 12, axis: [1, 1, 0], base: ["r * 2", 0, 1] });
    // A face picked and let go again leaves the step where it stood.
    clickFace("Body1", [Math.SQRT1_2, Math.SQRT1_2, 0], [16, 8, 1]);
    expect((sent() as { params: { base: unknown } }).params.base).not.toEqual(["r * 2", 0, 1]);
    patch({ on: null });
    expect((sent() as { params: object }).params).toMatchObject({ axis: [1, 1, 0], base: ["r * 2", 0, 1] });
    patch({ sizes: { ...dialog().sizes, height: "20" } });
    await apply();
    expect(body("Body1").volume_mm3! / (Math.PI * 16 * 20)).toBeCloseTo(1, 9);

    // The Size row turns a radius into the diameter and back, a number or an expression.
    expect(sizedBy({ radius: "r", height: "20" }, "diameter")).toEqual({ diameter: "(r) * 2", height: "20" });
    expect(sizedBy(sizedBy({ radius: "r" }, "diameter")!, "radius")).toEqual({ radius: "r" });
    expect(sizedBy({ diameter: "25" }, "radius")).toEqual({ radius: "12.5 mm" });
    expect(sizedBy({ diameter: "1 in" }, "radius")).toEqual({ radius: "(1 in) / 2" });
    expect(sizedBy({ radius: "4" }, "radius")).toEqual({ radius: "4" });
    expect(sizedBy({ diameter: "" }, "radius")).toEqual({ radius: "" });
    // Parentheses that are no pair are the expression's own; a formula's `=` stands only at a start; a definition stays.
    expect(sizedBy({ diameter: "(a) + (b) * 2" }, "radius")).toEqual({ radius: "((a) + (b) * 2) / 2" });
    expect(sizedBy({ radius: "(a) + (b) / 2" }, "diameter")).toEqual({ diameter: "((a) + (b) / 2) * 2" });
    expect(sizedBy({ diameter: "=a / 2" }, "radius")).toEqual({ radius: "(a / 2) / 2" });
    expect(sizedBy({ diameter: "d = 20" }, "radius")).toBeNull();
    await editFeature(step);
    expect(renderToStaticMarkup(createElement(PrimitiveDialog, { d: dialog() }))).toContain('aria-label="Size"');
    patch({ sizes: sizedBy(dialog().sizes, "diameter")! });
    await apply();
    expect(snapshot().steps.find((s) => s.stepId === step)!.params).toMatchObject({ diameter: "(r) * 2" });
    expect(snapshot().steps.find((s) => s.stepId === step)!.params).not.toHaveProperty("radius");
    expect(body("Body1").volume_mm3! / (Math.PI * 16 * 20)).toBeCloseTo(1, 9);

    expect(primitiveCall(newPrimitiveDialog("solid.box", { sizes: { length: "20", width: "", height: "20" } }))).toMatch(/^Width must be a positive length/);
    expect(primitiveCall(newPrimitiveDialog("solid.sphere", { sizes: { diameter: "-3" } }))).toMatch(/^Diameter must be/);
    expect(primitiveCall(newPrimitiveDialog("solid.torus", { sizes: { major: "5", minor: "5" } }))).toMatch(/^Minor Radius must be less/);
    expect(primitiveCall(newPrimitiveDialog("solid.box", { operation: "cut", targets: ["B"], centred: true }))).toMatchObject({ params: { center: [0, 0, 0], operation: "cut", targets: ["B"] } });
  });

  it("keeps a box's centre and every form of an axis through an edit that changes nothing", async () => {
    await connected();
    for (const [id, params, kept] of [
      ["solid.box", { length: 10, width: 6, height: 4, center: [1, 2, 3] }, { center: [1, 2, 3] }],
      ["solid.cylinder", { diameter: 4, height: 9, axis: " x " }, { axis: "X" }],
      ["solid.cylinder", { diameter: 4, height: 9, axis: { x: 0, y: 1, z: 1 } }, { axis: [0, 1, 1] }],
    ] as const) {
      const step = (await make(id, params)).feature!, made = () => snapshot().state.bodies.at(-1)!.measures.bbox;
      const was = made();
      await editFeature(step);
      expect((sent() as { params: object }).params).toMatchObject(kept);
      await apply();
      near([...made().min, ...made().max], [...was.min, ...was.max]);
    }
  });

  it("gives the edges picked in the view the names a fillet takes", async () => {
    await connected();
    await make("solid.box", { length: 10, width: 6, height: 4 });
    const pin = (await make("solid.cylinder", { diameter: 4, height: 9, base: [30, 0, 0] })).feature;
    const [box, cylinder] = snapshot().bodies;
    expect(box!.edges).toHaveLength(12);
    for (const e of box!.edges) expect(e.ref).toMatchObject({ step: box!.step, role: expect.stringMatching(/^[+-][xyz]\|[+-][xyz]$/) });
    expect(cylinder!.edges.map((e) => e.ref)).toContainEqual(expect.objectContaining({ step: pin, role: "side|top" }));
  });

  it("closes by its own button only, and finishes an open sketch before it starts", async () => {
    await connected();
    await start("solid.cylinder");
    expect(endRunningCommand("solid.box", "button")).toBe(false);
    expect(dialog().command).toBe("solid.cylinder");
    expect(endRunningCommand("solid.cylinder", "button")).toBe(true);
    expect(useStore.getState().dialog).toBeNull();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    expect(snapshot().state.activeSketch).toBeTruthy();
    await start("solid.sphere");
    expect(snapshot().state.activeSketch ?? null).toBeNull();
    expect(dialog().command).toBe("solid.sphere");
  });

  it("takes no malformed dialog from a recorded session", () => {
    const whole = { ...newPrimitiveDialog("solid.cylinder"), on: { body: "B", label: "top", point: [0, 0, 0], normal: null, carry: Array(12).fill(0) } };
    const ok = (over: object) => eventShapeOk({ kind: "dialog", rev: 1, t: 0, dialog: { ...whole, ...over } } as never);
    expect(ok({})).toBe(true);
    // As long as an expression may be: a session with one plays back.
    const long = "1 + ".repeat(1023) + "1";
    expect(ok({ sizes: { diameter: long }, at: [long, "0", "0"] })).toBe(true);
    for (const wrong of [{ command: "solid.pyramid" }, { at: ["0", "0"] }, { axis: "W" }, { sizes: { diameter: 3 } }, { sizes: { diameter: "1".repeat(4097) } }, { on: { ...whole.on, carry: Array(11).fill(0) } }, { on: { ...whole.on, point: [0, 0] } }, { axis: ["1".repeat(4097), "0", "0"] }, { on: { ...whole.on, body: "B".repeat(301) } }, { on: { ...whole.on, label: "B".repeat(301) } }]) expect(ok(wrong)).toBe(false);
  });

  it("sends a cone that ends in a point, one upside down, and none without a circle", () => {
    const call = (sizes: Record<string, string>) => primitiveCall(newPrimitiveDialog("solid.cone", { sizes: { diameter: "20 mm", top_diameter: "0 mm", height: "20 mm", ...sizes } }));
    expect(call({})).toEqual({ op: "execute", id: "solid.cone", params: { diameter: 20, top_diameter: 0, height: 20 } });
    expect(call({ diameter: "0", top_diameter: "6", height: "-4" })).toMatchObject({ params: { diameter: 0, top_diameter: 6, height: -4 } });
    expect(call({ diameter: "0" })).toBe("Diameter and Top Diameter must not both be 0");
    expect(call({ height: "0" })).toBe("Height must not be 0");
    expect(call({ top_diameter: "-1" })).toMatch(/^Top Diameter must be 0 or/);
    // A step sized by its radii keeps them.
    expect(primitiveDialogFromParams("solid.cone", "s1", { radius: 3, top_radius: 1, height: 5 }).sizes).toEqual({ radius: "3 mm", top_radius: "1 mm", height: "5 mm" });
  });

  it("shows a demo's step with its values", () => {
    const card = dialogOf({ op: "execute", id: "solid.torus", params: { major: 12, minor: "m", center: [1, 2, 3] } })!;
    expect(dialogTitle(card)).toBe("Torus");
    expect(dialogFields(card)).toEqual([["Major Radius", "12 mm"], ["Minor Radius", "m"], ["Center", "1 mm, 2 mm, 3 mm"]]);
  });
});
