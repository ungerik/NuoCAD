// @vitest-environment happy-dom
// A clicked feature's dimensions on the model (src/ui/viewport/featureDims.ts, FeatureDimsOverlay.tsx) in the mounted app:
// what a click shows and hides, a value typed and dragged, a finished sketch's dimension changed. Upstream's cases:
// ui-egui dimension_create_ui_tests.rs (`a_click_on_a_face_shows_the_dimensions_that_made_it` and the ones after it) and
// feature_dims.rs, read at solidcraft 0b976da3.

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HAND_FIELDS } from "../src/ops/exprFields.js";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { mountNuoCAD, type MountedNuoCAD } from "../src/ui/mount.js";
import { prefs, setPref } from "../src/ui/prefs.js";
import { featureList } from "../src/ui/shell/features.js";
import { useStore } from "../src/ui/store.js";
import { camera, HOME } from "../src/ui/viewport/camera.js";
import { FEATURE_VALUES, showFeatureDims, snapped, useFeatureDims } from "../src/ui/viewport/featureDims.js";
import { selectionMenuItems, useSelectMode } from "../src/ui/viewport/selectMode.js";
import { project, syncCamera, view } from "../src/ui/viewport/view.js";
import { kernel, solver } from "./support.js";

function runtime(): Transport {
  let rt: CadRuntime | null = null;
  const t: Transport = {
    onmessage: null,
    onerror: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      rt ??= new CadRuntime(kernel, solver);
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: rt!.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

type At = { x: number; y: number };
let shared: Transport | null = null;
let app: MountedNuoCAD | null = null;
let el: HTMLElement;

const store = () => useStore.getState();
const shown = () => useFeatureDims.getState();
const mutated = async (call: OpCall | object) => {
  const r = await store().mutate(call as OpCall, "test");
  if (!r.ok) throw new Error(r.error.what);
  return r.result;
};
const sketchEdit = (command: string, params: object) => mutated({ op: "sketch.edit", command, params });
/** React draws what the last change of a store left. */
const drawn = () => new Promise<void>((r) => setTimeout(r, 20));

let clock = 1_000_000;
function send(target: Element, type: "down" | "move" | "up" | "cancel", at: At, o: { ctrl?: boolean } = {}): void {
  const e = new PointerEvent(`pointer${type}`, { bubbles: true, pointerId: 1, button: type === "move" ? -1 : 0, buttons: type === "up" ? 0 : 1, clientX: at.x, clientY: at.y, ctrlKey: o.ctrl ?? false });
  Object.defineProperty(e, "timeStamp", { value: (clock += 1000) });
  target.dispatchEvent(e);
}
const click = async (at: At) => (send(el, "down", at), send(el, "up", at), await drawn());
/** A click on something the overlay draws. */
const clickOn = async (selector: string) => {
  const target = document.querySelector(selector)!;
  target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await drawn();
};
const key = async (target: EventTarget, k: string) => (target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })), await drawn());
const values = () => [...document.querySelectorAll("[data-value] .dimtext")].map((x) => x.textContent);
const sketchValues = () => [...document.querySelectorAll("[data-dimension] .dimtext")].map((x) => x.textContent).sort();
const box = () => document.querySelector<HTMLInputElement>(".feature-value input");
async function type(input: HTMLInputElement, text: string): Promise<void> {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await key(input, "Enter");
  await store().settled();
  await drawn();
}

let sketch: string, extrude: string;
const height = () => store().snapshot!.steps.find((s) => s.stepId === extrude)!.params["distance"];
const TOP: At[] = [];
const EMPTY = { x: 20, y: 20 };

beforeAll(() => {
  document.elementFromPoint = () => el;
});

/** A 60 × 40 plate, 10 high, its sketch with a dimension on each side. */
beforeEach(async () => {
  app = mountNuoCAD(document.body.appendChild(document.createElement("div")), { runtime: (shared ??= runtime()), preferences: { storage: null } });
  await app.ready;
  await store().replaceDocument({ kind: "new" });
  el = document.querySelector<HTMLElement>(".viewport")!;
  Object.assign(view, { width: 800, height: 600, pickRadius: 40 });
  useSelectMode.setState({ mode: "faces", off: new Set(), lasso: false });
  await mutated({ op: "sketch.create", params: { plane: "XY" } });
  sketch = store().snapshot!.state.activeSketch!;
  await sketchEdit("sketch.rectangle.two_point", { p0: [0, 0], p1: [60, 40] });
  await sketchEdit("sketch.dimension", { entities: ["l1"], value: 60 });
  await sketchEdit("sketch.dimension", { entities: ["l2"], value: 40 });
  await mutated({ op: "sketch.finish", params: {} });
  await mutated({ op: "solid.extrude", params: { distance: 10, name: "Plate" } });
  extrude = featureList(store().snapshot!).at(-1)!.step;
  camera.set({ ...camera.get(), ...HOME, target: [30, 20, 0], distance: 160, perspective: false });
  syncCamera(camera.get());
  TOP[0] = project([20, 20, 10]);
  store().select(null);
  setPref("dimensions_on_face_click", true);
  await drawn();
});

afterEach(() => {
  if (store().dialog) store().cancelDialog();
  setPref("dimensions_on_face_click", false);
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

describe("Show dimensions on click", () => {
  it("go when a box or a Shift click selects something else", async () => {
    await click(TOP[0]!);
    expect(shown().feature).toBe(extrude);
    useStore.setState({ selection: [...store().selection, { kind: "body", body: "Plate" }] });
    expect(shown()).toMatchObject({ feature: null, sketch: null });
  });

  it("is off by default, and the Selection mode menu's row switches it", async () => {
    const row = () => selectionMenuItems().find((i): i is Extract<typeof i, { label: string }> => typeof i === "object" && "label" in i && i.label === "Show dimensions on click")!;
    expect(row().checked).toBe(true);
    row().run!();
    expect(prefs().dimensions_on_face_click).toBe(false);
    expect(row().checked).toBe(false);
    await click(TOP[0]!);
    expect(store().selection).toMatchObject([{ kind: "face", body: "Plate" }]);
    expect(shown()).toMatchObject({ feature: null, sketch: null });
  });

  it("a click on a face shows the feature's values and its sketch's dimensions, as no step", async () => {
    const revision = store().snapshot!.state.revision;
    await click(TOP[0]!);
    expect(store().selection).toMatchObject([{ kind: "face", body: "Plate" }]);
    expect(shown()).toMatchObject({ feature: extrude, sketch });
    expect(values()).toEqual(["10.00 mm"]);
    expect(sketchValues()).toEqual(["40.00 mm", "60.00 mm"]);
    expect(document.querySelector('[data-value-grip="distance"]')).not.toBeNull();
    expect(store().snapshot!.state.revision).toBe(revision);

    await click(EMPTY);
    expect(shown()).toMatchObject({ feature: null, sketch: null });
    expect(sketchValues()).toEqual([]);

    await click(TOP[0]!);
    await key(document.body, "Escape");
    expect(shown().feature).toBeNull();

    // A command started hides them, and a click then picks for it.
    await click(TOP[0]!);
    store().openDialog({ kind: "fillet", edges: [], radius: "1 mm" });
    expect(shown().feature).toBeNull();
    await click(TOP[0]!);
    expect(shown().feature).toBeNull();
  });

  it("a sketch shows its own dimensions, and a feature picked whole what its face shows", async () => {
    showFeatureDims({ kind: "feature", step: sketch });
    await drawn();
    expect(shown()).toMatchObject({ feature: null, sketch });
    expect(sketchValues()).toHaveLength(2);
    // The extrude hid the sketch: its four lines stand under the dimensions.
    expect(document.querySelectorAll(".sketch-shadow polyline")).toHaveLength(4);
    showFeatureDims(null);
    expect(shown().sketch).toBeNull();
    showFeatureDims({ kind: "feature", step: extrude });
    await drawn();
    expect(shown()).toMatchObject({ feature: extrude, sketch });
    expect(document.querySelector(".sketch-shadow")).toBeNull();
    useSelectMode.setState({ mode: "features" });
    await click(EMPTY);
    await click(TOP[0]!);
    expect(store().selection).toEqual([{ kind: "feature", step: extrude }]);
    expect(shown().feature).toBe(extrude);
  });

  it("a row of the timeline shows them, and a click on a drawn sketch its dimensions", async () => {
    document.querySelectorAll<HTMLElement>(".tlitem")[1]!.click();
    expect(shown()).toMatchObject({ feature: extrude, sketch });
    await mutated({ op: "sketch.create", params: { plane: "XY" } });
    const other = store().snapshot!.state.activeSketch!;
    await sketchEdit("sketch.circle.center", { center: [-40, 20], diameter: 30 });
    await mutated({ op: "sketch.finish", params: {} });
    await click(project([-25, 20, 0])); // on the circle
    expect(shown()).toMatchObject({ feature: null, sketch: other });
    expect(store().selection).toMatchObject([{ kind: "excurve", sketch: other }]);
    await click(EMPTY);
    await click(project([-40, 20, 0])); // in its region
    expect(shown().sketch).toBe(other);
  });

  it("an edge shows the later of its two faces' features, with its values listed", async () => {
    const top = store().snapshot!.bodies[0]!.edges.findIndex((e) => e.ref?.role?.includes("top"));
    await mutated({ op: "solid.fillet", params: { edges: [store().snapshot!.bodies[0]!.edges[top]!.ref!], radius: 3 } });
    const fillet = featureList(store().snapshot!).at(-1)!.step, body = store().snapshot!.bodies[0]!;
    const rim = body.edges.findIndex((e) => e.ref?.role?.includes(fillet));
    showFeatureDims({ kind: "edge", body: "Plate", index: rim });
    await drawn();
    expect(shown()).toMatchObject({ feature: fillet, sketch: null });
    expect(values()).toEqual(["Radius 3.00 mm"]);
  });

  it("in an assembly only the active component's things show", async () => {
    await mutated({ op: "execute", id: "component.create", params: { name: "Lid" } });
    await mutated({ op: "execute", id: "solid.box", params: { length: 5, width: 5, height: 5, center: [0, 0, 50], name: "Knob" } });
    const lid = store().snapshot!.state.activeComponent;
    expect(store().snapshot!.bodies.map((b) => [b.name, b.component === lid])).toEqual([["Plate", false], ["Knob", true]]);
    showFeatureDims({ kind: "face", body: "Plate", index: 0 });
    expect(shown().feature).toBeNull();
    showFeatureDims({ kind: "face", body: "Knob", index: 0 });
    await drawn();
    expect(values()).toEqual(["Length 5.00 mm", "Width 5.00 mm", "Height 5.00 mm"]);
  });
});

describe("a value on the model", () => {
  beforeEach(async () => {
    await click(TOP[0]!);
  });

  it("opens a box on a click: Enter changes the feature in one undo step, Esc leaves it", async () => {
    await clickOn('[data-value-text="distance"]');
    expect(store().dialog).toBeNull();
    expect(box()!.value).toBe("10 mm");
    await key(box()!, "Escape");
    expect(box()).toBeNull();
    expect(height()).toBe(10);
    await clickOn('[data-value-text="distance"]');
    await type(box()!, "8");
    expect(box()).toBeNull();
    expect(height()).toBe(8);
    expect(values()).toEqual(["8.00 mm"]);
    await mutated({ op: "undo" });
    expect(height()).toBe(10);
  });

  it("takes an expression, which shows its value and has no arrowhead to drag", async () => {
    await mutated({ op: "execute", id: "parameters.add", params: { name: "wall", expression: "6 mm" } });
    await clickOn('[data-value-text="distance"]');
    await type(box()!, "wall * 2");
    expect(height()).toBe("wall * 2");
    expect(values()).toEqual(["12.00 mm"]);
    expect(document.querySelector("[data-value-grip]")).toBeNull();
    await clickOn('[data-value-text="distance"]');
    expect(box()!.value).toBe("wall * 2");
    // Refused: the box stays with the text.
    await type(box()!, "nothing * 2");
    expect(box()!.value).toBe("nothing * 2");
    expect(height()).toBe("wall * 2");
  });

  /** Presses the arrowhead and drags it up by `by` pixels. */
  const drag = async (by: number, o: { ctrl?: boolean } = {}) => {
    const grip = document.querySelector('[data-value-grip="distance"]')!, at = { x: Number(grip.getAttribute("cx")), y: Number(grip.getAttribute("cy")) };
    send(grip, "down", at, o);
    for (const k of [0.5, 1]) send(grip, "move", { x: at.x, y: at.y - by * k }, o);
    await drawn();
    return { grip, end: { x: at.x, y: at.y - by } };
  };

  it("is dragged by its arrowhead in whole millimetres, changed once let go", async () => {
    const revision = store().snapshot!.state.revision;
    const { grip, end } = await drag(37);
    const live = shown().drag!.live;
    expect(live).toBeGreaterThan(10);
    expect(live).toBe(Math.round(live));
    expect(values()).toEqual([`${live.toFixed(2)} mm`]);
    expect(store().snapshot!.state.revision).toBe(revision);
    send(grip, "up", end);
    await store().settled();
    await drawn();
    expect(height()).toBe(live);
    expect(shown()).toMatchObject({ feature: extrude, drag: null });
    expect([snapped(12.34, false), snapped(12.34, true)]).toEqual([12, 12.34]);
  });

  it("is dragged free of the step with Ctrl", async () => {
    const { grip, end } = await drag(37, { ctrl: true });
    send(grip, "up", end, { ctrl: true });
    await store().settled();
    expect(height()).toBeGreaterThan(10);
    expect(Number.isInteger(height())).toBe(false);
  });

  it("keeps its value when a command, Esc or a lost pointer ends the drag", async () => {
    let d = await drag(37);
    store().openDialog({ kind: "fillet", edges: [], radius: "1 mm" });
    await drawn();
    send(d.grip, "up", d.end);
    store().cancelDialog();
    await click(EMPTY); // a repeated click on the spot would take what is behind the face
    await click(TOP[0]!);
    d = await drag(37);
    await key(document.body, "Escape");
    send(d.grip, "up", d.end);
    await drawn();
    d = await drag(37);
    send(d.grip, "cancel", d.end);
    await store().settled();
    await drawn();
    expect(shown().drag).toBeNull();
    expect(height()).toBe(10);
  });

  it("changes a dimension of the finished sketch without opening it", async () => {
    const id = document.querySelector("[data-dimension]")!.getAttribute("data-dimension")!;
    await clickOn(`[data-dimension="${id}"] > rect`);
    const input = document.querySelector<HTMLInputElement>(".dimeditor")!;
    expect(input.value).toBe("60 mm");
    await type(input, "70");
    expect(store().snapshot!.state.activeSketch ?? null).toBeNull();
    expect(sketchValues()).toEqual(["40.00 mm", "70.00 mm"]);
    expect(store().snapshot!.state.bodies[0]!.measures.bbox.max[0]).toBeCloseTo(70, 6);
  });

  // Upstream dim_view.rs change_value: every driving dimension has a parameter to change, whatever command made it.
  it("changes a dimension no step holds the value of, in one undo step, and amends that step the next time", async () => {
    await mutated({ op: "sketch.create", params: { plane: "XY" } });
    const other = store().snapshot!.state.activeSketch!;
    await sketchEdit("sketch.rectangle.rounded", { p0: [-60, 0], p1: [-20, 30], radius: 5 });
    await mutated({ op: "sketch.finish", params: {} });
    showFeatureDims({ kind: "sketch", step: other });
    await drawn();
    expect(sketchValues()).toEqual(["R5.00 mm"]);
    const before = store().snapshot!.state.steps.length;
    const change = async (text: string) => {
      await clickOn("[data-dimension] > rect");
      await type(document.querySelector<HTMLInputElement>(".dimeditor")!, text);
    };
    await change("8");
    expect(sketchValues()).toEqual(["R8.00 mm"]);
    expect(store().snapshot!.state.activeSketch ?? null).toBeNull();
    const after = store().snapshot!.state.steps.length;
    await change("6");
    expect([sketchValues(), store().snapshot!.state.steps.length]).toEqual([["R6.00 mm"], after]);
    for (let k = 0; k < 2; k++) await mutated({ op: "undo" });
    await drawn();
    expect(store().snapshot!.state.steps.length).toBe(before);
    expect(store().snapshot!.sketches.at(-1)!.constraints.find((c) => c.kind.kind === "radius")!.kind).toMatchObject({ value: 5 });
  });
});

// Upstream context_menu.rs and actions.rs edit_dimensions (#28162).
describe("Edit Dimensions", () => {
  beforeEach(() => setPref("dimensions_on_face_click", false));
  const rows = () => [...document.querySelectorAll<HTMLElement>(".menu .row")];
  const row = (label: string) => rows().find((r) => r.querySelector(".truncate")?.textContent === label);
  const rightClick = async (target: Element, at: At) => {
    send(target, "down", at);
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: at.x, clientY: at.y }));
    await drawn();
  };

  it("of a timeline row and a sketch shows what a click would, with the preference off", async () => {
    await click(TOP[0]!);
    expect(shown().feature).toBeNull();
    const item = document.querySelectorAll<HTMLElement>(".tlitem")[1]!;
    await rightClick(item, EMPTY);
    row("Edit Dimensions")!.click();
    await drawn();
    expect(shown()).toMatchObject({ feature: extrude, sketch });
    expect(values()).toEqual(["10.00 mm"]);
    // A click on anything takes them away again.
    await click(EMPTY);
    expect(shown().feature).toBeNull();
    await rightClick(document.querySelectorAll<HTMLElement>(".tlitem")[0]!, EMPTY);
    row("Edit Dimensions")!.click();
    await drawn();
    expect(shown()).toMatchObject({ feature: null, sketch });
    expect(sketchValues()).toEqual(["40.00 mm", "60.00 mm"]);
  });

  it("is in a face's menu in the view", async () => {
    const e = (type: string) => {
      const x = new PointerEvent(type, { bubbles: true, pointerId: 1, button: 2, buttons: type === "pointerup" ? 0 : 2, clientX: TOP[0]!.x, clientY: TOP[0]!.y });
      Object.defineProperty(x, "timeStamp", { value: (clock += 1000) });
      el.dispatchEvent(x);
    };
    e("pointerdown");
    e("pointerup");
    await drawn();
    row("Edit Dimensions")!.click();
    await drawn();
    expect(shown()).toMatchObject({ feature: extrude, sketch });
  });
});

it("every plain value a feature's step takes an expression in has a row", () => {
  // Points, a pattern's lists of spacings and an extrusion's To; a hole shows its depth only (feature_dims.rs inputs).
  const left = new Set(["origin", "translate", "corner", "center", "base", "axis", "spacing_list1", "spacing_list2"]);
  for (const [command, fields] of Object.entries(HAND_FIELDS)) {
    if (command.startsWith("sketch.") || command === "solid.hole") continue;
    const rows = new Set((FEATURE_VALUES[command] ?? []).map(([k]) => k));
    expect([command, Object.keys(fields).filter((k) => !left.has(k) && !rows.has(k))]).toEqual([command, []]);
  }
});
