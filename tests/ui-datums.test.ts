// @vitest-environment happy-dom
// Construction planes, axes and points in the app (ui-egui dialogs.rs Kind::Construct, dialogs_auto.rs and viewport.rs at
// 0b976da3), through the store over an in-process runtime: one dialog for all of them and the calls it sends, what a pick
// becomes, the Type row of Plane, Axis and Point, and how the made geometry is shown, picked, hidden, renamed and edited.
// Offset Plane and Plane at Angle are in ui-construction-planes.test.ts.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Vec3 } from "../src/kernel/types.js";
import { AUTO_COMMANDS, DATUM_COMMANDS, isDatumCommand, slotsOf, type DatumCommand } from "../src/ops/construct.js";
import { dialogOf } from "../src/runtime/demo-track.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { disabledReason, lastCommand, start } from "../src/ui/actions.js";
import { selectionNow } from "../src/ui/agent/selection.js";
import { COMMAND_HELP, COMMANDS, IMPLEMENTED } from "../src/ui/commands.js";
import { datumCall, datumInputs, datumTitle, newDatum, withMethod, type DatumDialogState } from "../src/ui/dialogs/datums.js";
import { DialogDock } from "../src/ui/dialogs/Dialogs.js";
import { dialogTakes, planeDialogPatch, planePreselection, shapeOf } from "../src/ui/dialogs/planePicks.js";
import { isPlaneDialog, type OffsetPlaneState } from "../src/ui/dialogs/planes.js";
import icons from "../src/ui/generated/command-icons.json" with { type: "json" };
import { datumMenuItems, deleteDatum, renameDatum, selectedDatums } from "../src/ui/planeActions.js";
import { Browser, editFeature } from "../src/ui/shell/Browser.js";
import { commandIcon, featureFolder, featureList } from "../src/ui/shell/features.js";
import { useStore, type Dialog, type Sel } from "../src/ui/store.js";
import { dialogFields, dialogTitle, parseTrack, serializeTrack } from "../src/ui/track.js";
import { camera, DEFAULT_CAMERA, originSize } from "../src/ui/viewport/camera.js";
import { pickAt } from "../src/ui/viewport/pick.js";
import { planeDialogClick } from "../src/ui/viewport/planePick.js";
import { syncCamera, toScreen, view } from "../src/ui/viewport/view.js";
import { axisSpan } from "../src/view/datums.js";
import { renderScene } from "../src/view/render.js";
import { sceneBounds, sceneOfSnapshot } from "../src/view/scene.js";
import { expectClose } from "./support.js";
import { modelRefIn } from "../src/ui/sketch/modelRef.js";
import { connected, mutated } from "./ui-support.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});
function render(what: Parameters<typeof createElement>[0]): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(what)));
  return host;
}

const state = () => useStore.getState();
const snap = () => state().snapshot!;
const datum = (): DatumDialogState => {
  const d = state().dialog;
  expect(d?.kind).toBe("datum");
  return d as DatumDialogState;
};
/** What the open dialog does with `sel` clicked in the view or a list. */
const click = (sel: Sel) => {
  const d = state().dialog;
  if (!isPlaneDialog(d)) throw new Error("no construction dialog is open");
  const patch = planeDialogPatch(d, sel);
  if (patch && !("refused" in patch)) state().patchDialog(patch);
  return patch;
};
const sent = (c: OpCall | string) => {
  if (typeof c === "string") throw new Error(c);
  return c as Extract<OpCall, { op: "execute" }>;
};
/** The dialog's OK: its call, run; the step it made or changed. */
const ok = async () => (await mutated(sent(datumCall(datum())), "ok")).feature;
const execute = async (id: string, params: Record<string, unknown>) => (await mutated({ op: "execute", id, params }, id)).feature;

/** A 40 × 30 × 20 block with a round pin of radius 5 and height 30 standing at (20, 15), and where to click on them. */
async function model() {
  const rt = await connected();
  const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")).feature;
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a rectangle");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const block = (await mutated({ op: "solid.extrude", params: { sketch, distance: 20, name: "Block" } }, "a block")).feature;
  const pin = await execute("solid.cylinder", { base: [20, 15, 20], diameter: 10, height: 10, name: "Pin" });
  const body = (name: string) => snap().bodies.find((b) => b.name === name)!;
  const face = (role: string): Sel => ({ kind: "face", body: "Block", index: body("Block").faces.findIndex((f) => f.ref?.role === role) });
  const vertex = (at: Vec3): Sel => ({ kind: "vertex", body: "Block", index: body("Block").vertices!.findIndex((v) => v.point.every((x, i) => Math.abs(x - at[i]!) < 1e-6)) });
  const edge = (role: string): Sel => ({ kind: "edge", body: "Block", index: body("Block").edges.findIndex((e) => e.ref?.role === role) });
  const wall: Sel = { kind: "face", body: "Pin", index: body("Pin").faces.findIndex((f) => f.wall) };
  const rim: Sel = { kind: "edge", body: "Pin", index: state().meshes.get(body("Pin").meshId)!.edges.findIndex((e) => e.count > 2) };
  return { rt, sketch, block, pin, body, face, vertex, edge, wall, rim };
}

describe("the CONSTRUCT panel", () => {
  it("starts every command, each with its icon, its help and a dialog of its own title", async () => {
    await connected();
    for (const id of [...AUTO_COMMANDS, ...DATUM_COMMANDS]) {
      expect(IMPLEMENTED.has(id), id).toBe(true);
      expect(COMMANDS.find((c) => c.id === id), id).toMatchObject({ tab: "SOLID", panel: "CONSTRUCT" });
      expect(COMMAND_HELP[id], id).toMatch(/^Creates a construction/);
      expect(disabledReason(id), id).toBeNull();
      await start(id);
      expect(lastCommand()).toBe(id);
      expect(datum(), id).toMatchObject({ command: id, active: datumInputs(id)[0]!.key });
      expect(typeof datumCall(datum()), id).toBe("string");
      if (isDatumCommand(id)) expect(commandIcon(id), id).toBe(icons.icons[id as keyof typeof icons.icons]);
    }
    expect(datumTitle("construct.plane.square_to_line")).toBe("PLANE THROUGH POINT, SQUARE TO LINE");
  });
});

describe("a construction dialog", () => {
  it("fills its inputs in turn from clicks, says what is missing, and sends references", async () => {
    const { block, face, vertex } = await model();
    await start("construct.axis.normal_to_face");
    expect(datumCall(datum())).toBe("pick face or plane: a face or a plane");
    click(face("top"));
    expect(datum()).toMatchObject({ active: "point", picks: { face: [{ ref: { face: { step: block, role: "top" } } }] } });
    expect(datumCall(datum())).toBe("pick point: a point");
    // A flat face is no point.
    expect(click(face("top"))).toBeNull();
    click(vertex([40, 30, 20]));
    const call = sent(datumCall(datum()));
    expect(call).toMatchObject({ op: "execute", id: "construct.axis.normal_to_face", params: { face: { face: { step: block, role: "top" } }, point: { vertex: { step: block } } } });
    expect(Object.keys(call.params!)).toEqual(["face", "point"]);
    const a = await ok();
    expect(snap().axes!.find((x) => x.id === a)).toMatchObject({ name: "Axis1", origin: [40, 30, 20], dir: [0, 0, 1] });
  });

  it("takes origin planes, axes and the origin, sketches and other construction geometry, by step id", async () => {
    const { sketch } = await model();
    const p = await execute("construct.plane.offset", { base: "XY", offset: 10, name: "Deck" });
    await start("construct.point.three_planes");
    click({ kind: "cplane", step: p });
    click({ kind: "plane", name: "XZ" });
    click({ kind: "sketch", step: sketch });
    expect(sent(datumCall(datum())).params).toEqual({ a: { plane: p }, b: { plane: "XZ" }, c: { sketch } });
    expect(datum().picks["a"]![0]!.label).toBe("Deck");
    await start("construct.axis.two_points");
    click({ kind: "origin" });
    const q = await execute("construct.point.vertex", { point: { point: [0, 0, 7] } });
    click({ kind: "cpoint", step: q });
    expect(sent(datumCall(datum())).params).toEqual({ a: { point: [0, 0, 0] }, b: { construct_point: q } });
    const a = await ok();
    await start("construct.plane.axis_point");
    // Its timeline item stands for the axis.
    click({ kind: "feature", step: a });
    expect(datum().picks["axis"]).toEqual([{ ref: { axis: a }, label: "Axis1" }]);
    expect(click({ kind: "axis", name: "X" })).toBeNull();
  });

  it("puts what is selected where it fits, whatever the order", async () => {
    const { edge, vertex } = await model();
    state().select(vertex([40, 30, 20]));
    state().select(edge("side:l1|top"), "toggle");
    await start("construct.plane.square_to_line");
    expect(Object.keys(datum().picks).sort()).toEqual(["line", "point"]);
    const p = await ok();
    const f = snap().planes!.find((x) => x.id === p)!.frame;
    expectClose(f.normal.map(Math.abs) as unknown as Vec3, [1, 0, 0]);
    expect(f.origin[0]).toBeCloseTo(40, 9);
  });

  it("averages as many points as are clicked, a second click taking one out", async () => {
    const { vertex } = await model();
    await start("construct.point.average");
    click(vertex([0, 0, 0]));
    expect(datumCall(datum())).toBe("pick two or more points");
    for (const at of [[40, 0, 0], [40, 30, 0], [0, 30, 20]] as const) click(vertex(at));
    click(vertex([0, 30, 20]));
    expect(datum().picks["points"]).toHaveLength(3);
    const q = await ok();
    expectClose(snap().points!.find((x) => x.id === q)!.at, [80 / 3, 10, 0]);
  });

  it("lights and takes round edges for a point and round faces for a line, straight and flat ones not", async () => {
    const { body, edge, face, wall, rim } = await model();
    const takes = (s: Sel) => s.kind !== "face" && s.kind !== "edge" ? null : dialogTakes(state().dialog as DatumDialogState, body(s.body), s.kind, s.index);
    await start("construct.point.vertex");
    expect([takes(rim), takes(edge("side:l1|top")), takes(face("top"))]).toEqual([true, false, false]);
    expect(click(edge("side:l1|top"))).toBeNull();
    click(rim);
    const q = await ok();
    expectClose((snap().points!.find((x) => x.id === q)!.at.slice(0, 2)), [20, 15]);
    await start("construct.axis.edge");
    expect([takes(wall), takes(face("top")), takes(edge("side:l1|top"))]).toEqual([true, false, true]);
    await start("construct.plane.tangent");
    expect([takes(wall), takes(face("top"))]).toEqual([true, false]);
    expect(click({ kind: "plane", name: "XY" })).toBeNull();
  });

  it("touches a round face where it was clicked, or by a reference and an angle", async () => {
    const { pin, wall } = await model();
    await start("construct.plane.tangent");
    const on = { ...(state().dialog as DatumDialogState) };
    state().patchDialog(planeDialogPatch(on, wall, { point: [25, 15, 26] }) as Partial<Dialog>);
    expect(datum().picks["face"]).toMatchObject([{ at: [25, 15, 26] }]);
    expect(sent(datumCall(datum())).params).toMatchObject({ face: { face: { step: pin } }, at: [25, 15, 26] });
    const f = () => snap().planes!.at(-1)!.frame;
    const p = await ok();
    expect(f().origin[0]).toBeCloseTo(25, 6);
    // Opened again with a reference: the angle shows and is sent.
    await editFeature(p);
    expect(datum()).toMatchObject({ editing: p, picks: { face: [{ at: [25, 15, 26] }] } });
    state().patchDialog({ active: "reference" } as never);
    click({ kind: "plane", name: "XZ" });
    state().patchDialog({ angle: "90" } as never);
    expect(datumCall(datum())).toMatchObject({ op: "amend", stepId: p, params: { reference: { plane: "XZ" }, angle: 90, at: [25, 15, 26], point: null, reverse: null } });
    await ok();
    expect(Math.abs(f().normal[0])).toBeCloseTo(1, 9);
  });

  it("sends a position along a path as a number or an expression, and only what differs from the default otherwise", async () => {
    const { block, edge } = await model();
    await start("construct.plane.along_path");
    click(edge("side:l1|top"));
    expect(sent(datumCall(datum())).params).toEqual({ path: { edge: { step: block, role: "side:l1|top" } }, t: 0.5 });
    state().patchDialog({ t: "" } as never);
    expect(datumCall(datum())).toMatch(/^Position must be a number from 0 to 1/);
    state().patchDialog({ t: "1 / 4", chain: true, along: true, reverse: true } as never);
    expect(sent(datumCall(datum())).params).toMatchObject({ t: "1 / 4", chain: true, orientation: "along", reverse: true });
    state().patchDialog({ t: "0.25", chain: false, along: false, reverse: false } as never);
    const p = await ok();
    expect(snap().planes!.find((x) => x.id === p)!.frame.origin[0]).toBeCloseTo(10, 9);
  });
});

describe("Plane, Axis and Point", () => {
  it("touches a round face where it was clicked, also once the Type row names Tangent Plane", async () => {
    const { pin, wall } = await model();
    await start("construct.plane");
    state().patchDialog(planeDialogPatch(datum(), wall, { point: [25, 15, 26] }) as Partial<Dialog>);
    expect(sent(datumCall(datum())).params).toEqual({ refs: [{ face: { step: pin, role: expect.any(String) }, at: [25, 15, 26] }] });
    expect(sent(datumCall(withMethod(datum(), "construct.plane", "construct.plane.tangent") as DatumDialogState)).params).toMatchObject({ at: [25, 15, 26] });
    const p = await ok();
    expect(snap().steps.at(-1)!.command).toBe("construct.plane.tangent");
    expect(snap().planes!.find((x) => x.id === p)!.frame.origin[0]).toBeCloseTo(25, 6);
  });

  it("finds the method from the picks, names it, and shows its values", async () => {
    const { edge, rim } = await model();
    await act(() => start("construct.plane"));
    const host = render(DialogDock);
    const text = () => host.textContent ?? "";
    expect(text()).toContain("Pick what to build from");
    const settled = async (method: string | undefined) => {
      for (let i = 0; i < 100 && datum().method !== method; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
      expect(datum().method).toBe(method);
    };
    act(() => void click({ kind: "plane", name: "XY" }));
    await settled("construct.plane.offset");
    expect(text()).toContain("Offset Plane. Chosen from your picks");
    act(() => state().patchDialog({ distance: "12" } as never));
    expect(sent(datumCall(datum()))).toEqual({ op: "execute", id: "construct.plane", params: { refs: [{ plane: "XY" }], with: { offset: 12 } } });
    act(() => void click({ kind: "plane", name: "XZ" }));
    await settled("construct.plane.midplane");
    // Both taken out and a straight edge alone: a plane at an angle about it, as upstream starts it.
    const none = () => act(() => state().patchDialog({ picks: {} } as never));
    none();
    act(() => void click(edge("side:l1|top")));
    await settled("construct.plane.at_angle");
    expect(host.querySelector<HTMLInputElement>('[aria-label="Angle"]')!.value).toBe("45 deg");
    none();
    act(() => void click(rim));
    await settled("construct.plane.along_path");
    expect(host.querySelector<HTMLInputElement>('[aria-label="Position"]')!.value).toBe("0.5");
    const r = await mutated(sent(datumCall(datum())), "a plane");
    expect(r.method).toBe("construct.plane.along_path");
    expect(snap().steps.at(-1)!.command).toBe("construct.plane.along_path");
  });

  it("goes over to a method chosen in the Type row with its picks, and back", async () => {
    const { edge, vertex } = await model();
    await act(() => start("construct.plane"));
    act(() => void click(vertex([40, 30, 20])));
    act(() => void click(edge("side:l1|top")));
    const host = render(DialogDock);
    const type = () => host.querySelector<HTMLSelectElement>('select[aria-label="Type"]')!;
    const choose = (id: string) => act(() => ((type().value = id), void type().dispatchEvent(new Event("change", { bubbles: true }))));
    expect(type().value).toBe("");
    choose("construct.plane.square_to_line");
    expect(datum()).toMatchObject({ command: "construct.plane.square_to_line", tool: "construct.plane" });
    expect(Object.keys(datum().picks).sort()).toEqual(["line", "point"]);
    choose("construct.plane.at_angle");
    expect(state().dialog).toMatchObject({ kind: "anglePlane", base: null, axis: { ref: { edge: { role: "side:l1|top" } } }, tool: "construct.plane" });
    expect(type().value).toBe("construct.plane.at_angle");
    choose("");
    expect(datum()).toMatchObject({ command: "construct.plane", picks: { refs: [{ ref: { edge: { role: "side:l1|top" } } }] } });
  });

  it("holds an axis or a plane by its bare name in the two measured planes", () => {
    const d = withMethod({ kind: "datum", command: "construct.plane", active: "refs", tool: "construct.plane", picks: { refs: [{ ref: { axis: "Z" }, label: "Z axis" }, { ref: { plane: "XZ" }, label: "XZ plane" }] } }, "construct.plane", "construct.plane.at_angle", shapeOf);
    expect(d).toMatchObject({ kind: "anglePlane", base: { ref: "XZ" }, axis: { ref: "Z" } });
    expect(withMethod(d, "construct.plane", null, shapeOf)).toMatchObject({ kind: "datum", picks: { refs: [{ ref: { plane: "XZ" } }, { ref: { axis: "Z" } }] } });
  });
});

describe("the two measured planes", () => {
  it("take a construction axis and point", async () => {
    await model();
    const a = await execute("construct.axis.two_points", { a: { point: [0, 0, 5] }, b: { point: [0, 10, 5] } });
    const q = await execute("construct.point.vertex", { point: { point: [1, 2, 9] } });
    await start("construct.plane.at_angle");
    click({ kind: "plane", name: "XY" });
    click({ kind: "caxis", step: a });
    expect(state().dialog).toMatchObject({ axis: { ref: a, label: "Axis1" } });
    await start("construct.plane.offset");
    click({ kind: "plane", name: "XY" });
    state().patchDialog({ active: "through" });
    click({ kind: "cpoint", step: q });
    expect(state().dialog).toMatchObject({ through: { ref: { construct_point: q }, label: "Point1" } });
    click({ kind: "origin" });
    expect(state().dialog).toMatchObject({ through: { ref: { point: [0, 0, 0] }, label: "origin" } });
  });
});

describe("a construction axis and point in the view and the lists", () => {
  const looking = (target: Vec3, more: Partial<typeof DEFAULT_CAMERA> = {}) => {
    camera.set({ ...DEFAULT_CAMERA, target, distance: 300, ...more });
    view.bounds = sceneBounds(state());
    syncCamera(camera.get());
  };
  const under = (at: Vec3, accept: Sel["kind"][], axesXray = false) => {
    const s = snap(), size = originSize(camera.get()), p = toScreen(at)!;
    return (
      pickAt(p.x, p.y, {
        bodies: s.bodies, meshes: state().meshes, hidden: new Set(), planeSize: 0, accept: new Set(accept), planesXray: false, axesXray,
        axes: (s.axes ?? []).map((a) => ({ id: a.id, ends: axisSpan(a, size, view.bounds) })), points: s.points ?? [],
      })?.sel ?? null
    );
  };

  it("is picked on its line, a body in front hiding it but for a dialog that waits for one, and a point through bodies", async () => {
    await model();
    // Along x through the middle of the block, and out of it on both sides.
    const a = await execute("construct.axis.two_points", { a: { point: [0, 15, 10] }, b: { point: [10, 15, 10] } });
    const q = await execute("construct.point.vertex", { point: { point: [20, 15, 10] } });
    looking([20, 15, 10]);
    const kinds: Sel["kind"][] = ["face", "caxis"];
    expect(under([46, 15, 10], kinds)).toEqual({ kind: "caxis", step: a });
    expect(under([30, 15, 10], kinds)).toMatchObject({ kind: "face" });
    expect(under([30, 15, 10], kinds, true)).toEqual({ kind: "caxis", step: a });
    expect(under([20, 15, 10], ["face", "caxis", "cpoint"])).toEqual({ kind: "cpoint", step: q });
  });

  it("is picked close up in perspective, where one end of it is behind the eye", async () => {
    await model();
    const a = await execute("construct.axis.two_points", { a: { point: [0, 15, 40] }, b: { point: [10, 15, 40] } });
    looking([20, 15, 40], { perspective: true, yaw: 1.4, pitch: 0.05, distance: 15 });
    const [near, far] = axisSpan(snap().axes![0]!, originSize(camera.get()), view.bounds);
    expect([toScreen(near), toScreen(far)].filter((x) => x === null)).toHaveLength(1);
    expect(under([20, 15, 40], ["face", "caxis"])).toEqual({ kind: "caxis", step: a });
  });

  it("goes into an open dialog by a click in the view, and a sketch's line and circle do", async () => {
    const { rt } = await model();
    void rt;
    const a = await execute("construct.axis.two_points", { a: { point: [0, 0, 60] }, b: { point: [10, 0, 60] } });
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "YZ" } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[60, 40], [80, 40]] } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [70, 60], radius: 8 } }, "a circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    looking([0, 70, 50]);
    const at = (p: Vec3) => toScreen(p)!;
    await start("construct.plane.two_edges");
    planeDialogClick(at([5, 0, 60]).x, at([5, 0, 60]).y, () => ({ sel: { kind: "caxis", step: a }, point: { toArray: () => [5, 0, 60] } }) as never);
    const line = at([0, 65, 40]);
    planeDialogClick(line.x, line.y, () => null);
    expect(datum().picks).toMatchObject({ a: [{ ref: { axis: a } }], b: [{ ref: { sketch, curve: "l1" } }] });
    expect(datum().picks["b"]![0]!.label).toMatch(/^line l1 of /);
    await start("construct.point.center");
    // A line has no centre.
    planeDialogClick(line.x, line.y, () => null);
    expect(datum().picks).toEqual({});
    const rim = at([0, 78, 60]);
    planeDialogClick(rim.x, rim.y, () => null);
    const q = await ok();
    expectClose(snap().points!.find((x) => x.id === q)!.at, [0, 70, 60]);
  });

  it("has a row with an eye under Construction, an own name in the timeline, and is renamed, hidden, found and deleted", async () => {
    await model();
    const a = await execute("construct.axis.edge", { edge: { axis: "X" }, name: "Spindle" });
    const q = await execute("construct.point.vertex", { point: { point: [1, 2, 3] } });
    expect(featureList(snap()).slice(-2)).toMatchObject([{ name: "Spindle", icon: "axis_edge" }, { name: "Point1", icon: "point_vertex" }]);
    expect(featureFolder(snap()).map((f) => f.step)).not.toContain(a);
    const host = render(Browser);
    const row = (name: string) => [...host.querySelectorAll<HTMLElement>(".brow")].find((x) => x.querySelector(".label")?.textContent === name)!;
    act(() => row("Spindle").click());
    expect(state().selection).toEqual([{ kind: "caxis", step: a }]);
    expect(selectionNow()).toMatchObject({ items: [{ kind: "axis", name: "Spindle", step: a, ref: { step: a, role: "axis" }, visible: true }] });
    act(() => row("Point1").click());
    expect(state().selection).toEqual([{ kind: "cpoint", step: q }]);
    expect(selectedDatums()).toEqual([{ id: q, name: "Point1", kind: "point" }]);
    expect(datumMenuItems(a).flatMap((x) => (x === "sep" ? [] : [(x as { label: string }).label]))).toEqual(["Edit Feature", "Rename", "Show/Hide", "Delete"]);
    await act(() => renameDatum(a, "Shaft"));
    expect(row("Shaft")).toBeTruthy();
    act(() => state().togglePlane(q));
    expect(selectionNow()).toMatchObject({ items: [{ kind: "point", visible: false }] });
    await act(() => deleteDatum(q));
    expect(snap().points ?? []).toEqual([]);
    // The selection goes with what it named.
    expect(state().selection).toEqual([]);
  });

  it("opens its dialog again as it was made, for every command", async () => {
    const { edge, face, vertex, wall, rim } = await model();
    const ref = (s: Sel) => {
      const found = modelRefIn(s, snap());
      if (!found || "refused" in found) throw new Error(`no reference for ${JSON.stringify(s)}`);
      return found.ref;
    };
    const [front, left, corner, far] = [ref(edge("side:l1|top")), { axis: "Z" }, ref(vertex([0, 0, 0])), ref(vertex([40, 30, 20]))];
    const top = ref(face("top")), round = ref(wall);
    const calls: Record<DatumCommand, Record<string, unknown>> = {
      "construct.axis.through_cylinder": { face: round, reverse: true },
      "construct.axis.normal_to_face": { face: top, point: corner },
      "construct.axis.two_planes": { a: { plane: "XY" }, b: { plane: "XZ" } },
      "construct.axis.two_points": { a: corner, b: far },
      "construct.axis.edge": { edge: front },
      "construct.point.vertex": { point: far },
      "construct.point.two_edges": { a: front, b: left },
      "construct.point.three_planes": { a: { plane: "XY" }, b: { plane: "XZ" }, c: { plane: "YZ" } },
      "construct.point.center": { of: ref(rim) },
      "construct.point.edge_plane": { edge: ref(rim), plane: { plane: { origin: [20, 0, 0], normal: [1, 0, 0] } }, other_side: true },
      "construct.point.along_path": { path: front, t: 0.25 },
      "construct.point.average": { points: [corner, far] },
      "construct.plane.midplane": { a: top, b: { plane: "XY" } },
      "construct.plane.two_edges": { a: { axis: "X" }, b: front },
      "construct.plane.axis_point": { axis: front, point: corner },
      "construct.plane.three_points": { a: corner, b: far, c: ref(vertex([40, 0, 0])) },
      "construct.plane.tangent": { face: round, reference: { plane: "XZ" }, angle: 30 },
      "construct.plane.along_path": { path: ref(rim), t: 0.75, orientation: "along", reverse: true },
      "construct.plane.perpendicular": { plane: top, line: front },
      "construct.plane.square_to_line": { line: front, point: corner },
    };
    for (const id of DATUM_COMMANDS) {
      const step = await execute(id, calls[id]);
      await editFeature(step);
      expect(datum(), id).toMatchObject({ command: id, editing: step });
      const call = datumCall(datum()) as Extract<OpCall, { op: "amend" }>;
      expect(call, id).toMatchObject({ op: "amend", stepId: step });
      // What the step holds goes back, and nothing else.
      const params = Object.fromEntries(Object.entries(call.params).filter(([, v]) => v !== null));
      expect(params, id).toEqual({ ...calls[id], ...(id.endsWith("along_path") ? { t: calls[id]["t"] } : {}) });
      expect(slotsOf(id).every((s) => s.optional || datum().picks[s.key]!.length > 0), id).toBe(true);
      expect(dialogFields(state().dialog!).length, id).toBeGreaterThan(0);
      // A recorded card reads back, and a demo makes the same card from the call.
      expect(dialogTitle(state().dialog!), id).toBe(COMMANDS.find((c) => c.id === id)!.label);
      expect(dialogOf({ op: "execute", id, params: calls[id] }, snap()), id).toMatchObject({ kind: "datum", command: id });
      state().openDialog(null);
    }
  }, 60_000);

  it("is drawn in a picture made without a browser", async () => {
    await model();
    // The meshes the app holds: a snapshot carries the new ones alone.
    const scene = () => ({ ...sceneOfSnapshot(snap()), meshes: state().meshes });
    const png = (hiddenPlanes: ReadonlySet<string>) => Buffer.from(renderScene({ ...scene(), hiddenPlanes }, { ...DEFAULT_CAMERA, target: [20, 15, 10], distance: 200 }, 200, 150).img.data);
    const before = png(new Set());
    const a = await execute("construct.axis.edge", { edge: { axis: "Z" } });
    const with1 = png(new Set());
    expect(with1.equals(before)).toBe(false);
    expect(png(new Set([a])).equals(before)).toBe(true);
    await execute("construct.point.vertex", { point: { point: [0, 0, 50] } });
    expect(png(new Set()).equals(with1)).toBe(false);
  });
});

describe("a recorded construction dialog", () => {
  it("reads back with the place its face was clicked, and one that cannot be drawn is skipped", () => {
    const pick = { ref: { face: { step: "E1", role: "side" } }, label: "Pin · side", at: [5, 0, 5] };
    const dialog = { kind: "datum", command: "construct.plane.tangent", picks: { face: [pick] }, active: "face", reverse: true };
    const ev = (d: object) => ({ rev: 1, t: 0, kind: "dialog", dialog: d });
    const good = [ev(dialog), ev({ ...dialog, picks: {} }), ev({ kind: "offsetPlane", base: pick, through: null, distance: "2 mm", active: "base" })];
    const bad = [5, [5, 0], [5, 0, "x"], null].map((at) => ev({ ...dialog, picks: { face: [{ ...pick, at }] } }));
    const text = serializeTrack({ kind: "track", schema: 1, id: "s", started: "2026-12-27T10:00:00.000Z", log: { first: "op-a", from: 0, to: 1 } }, [...good, ...bad, ev({ ...dialog, active: "line" })] as never);
    const r = parseTrack(text, { first: "op-a", revision: 1 });
    expect(r.ok && r.events).toEqual(good);
  });
});

describe("what is selected when a construction dialog opens", () => {
  it("gives Offset Plane a point to go through only where one is selected", async () => {
    const { face, vertex, wall, rim } = await model();
    const opened = (...selection: Sel[]) => planePreselection("offsetPlane", selection) as OffsetPlaneState;
    // The pin's wall is no point, and the centre of a rim of the face would put the plane on the face itself.
    for (const other of [wall, rim]) expect(opened(face("top"), other)).toMatchObject({ through: null, distance: opened(face("top")).distance });
    expect(opened(face("top"), vertex([40, 30, 20])).through?.ref).toHaveProperty("vertex");
  });

  // Trying every way around picks that fit nowhere took 2^n steps.
  it("goes into a list at once, whatever else is selected", () => {
    const points = Array.from({ length: 200 }, (_, i) => ({ ref: { construct_point: `p${i}` }, label: `Point${i}` }));
    const planes = Array.from({ length: 3 }, (_, i) => ({ ref: { plane: `s${i}` }, label: `Plane${i}` }));
    const d = newDatum("construct.point.average", [...points.slice(0, 100), ...planes, ...points.slice(100)]);
    expect(d.picks["points"]).toEqual(points);
    const flat = Array.from({ length: 2000 }, (_, i) => ({ ref: { face: { step: "B", role: `f${i}` } }, label: `Face${i}` }));
    expect(newDatum("construct.plane.tangent", flat, () => "flat").picks).toEqual({ face: [flat[0]], reference: [flat[1]] });
    // As many as there is room for, the first picked first, and each where the others still fit.
    expect(newDatum("construct.plane.perpendicular", [{ ref: { axis: "A" }, label: "A" }, ...planes]).picks).toEqual({ line: [{ ref: { axis: "A" }, label: "A" }], plane: [planes[0]] });
  });
});
