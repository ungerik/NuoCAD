// @vitest-environment happy-dom
// The selection tools under a pointer, in the mounted app (src/ui/viewport/Viewport.tsx): where a left drag draws a box
// and where it still orbits, moves sketch geometry or draws nothing; Select Other by holding the button and from the
// right-click menu; a repeated click taking the next thing; and the same input sent by an agent (src/ui/agent/input.ts).
// Upstream's cases: ui-egui viewport.rs and select_other_tests.rs, read at solidcraft 0b976da3.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { start } from "../src/ui/actions.js";
import { newSaveMeshDialog } from "../src/ui/meshExport.js";
import { mountNuoCAD, type MountedNuoCAD } from "../src/ui/mount.js";
import { tabUiEndpoint } from "../src/ui/agent/input.js";
import { tabViewEndpoint } from "../src/ui/agent/view.js";
import { prefs, resetPage, setPref } from "../src/ui/prefs.js";
import { activeSketch, projector } from "../src/ui/sketch/tools.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { useStore, type Sel } from "../src/ui/store.js";
import { useBox } from "../src/ui/viewport/boxSelect.js";
import { camera, HOME } from "../src/ui/viewport/camera.js";
import { useSelectMode } from "../src/ui/viewport/selectMode.js";
import { closeSelectOther, HOLD_MS, openSelectOther, rowsAt, useSelectOther } from "../src/ui/viewport/selectOther.js";
import { take } from "../src/ui/viewport/take.js";
import { project, syncCamera, view } from "../src/ui/viewport/view.js";
import { turned } from "../src/view/cameras.js";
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
// The app mounts again only on the runtime it was first mounted on; each test starts a new design in it.
let shared: Transport | null = null;
let app: MountedNuoCAD | null = null;
let el: HTMLElement;

const store = () => useStore.getState();
const mutated = async (call: OpCall) => {
  const r = await store().mutate(call, "test");
  if (!r.ok) throw new Error(r.error.what);
  return r.result;
};
const box = (name: string, center: readonly number[], size: number) => mutated({ op: "execute", id: "solid.box", params: { length: size, width: size, height: size, center, name } } as never);

let clock = 1_000_000;
/** A pointer event of the left button (or `button`) at a pixel of the view, one second after the last unless `after` says. */
function send(type: "down" | "move" | "up", at: At, o: { button?: number; shift?: boolean; after?: number } = {}): void {
  const button = o.button ?? 0;
  const e = new PointerEvent(`pointer${type}`, { bubbles: true, pointerId: 1, button: type === "move" ? -1 : button, buttons: type === "up" ? 0 : 1 << button, clientX: at.x, clientY: at.y, shiftKey: o.shift ?? false });
  Object.defineProperty(e, "timeStamp", { value: (clock += o.after ?? 1000) });
  el.dispatchEvent(e);
}
const click = (at: At, o: { button?: number; shift?: boolean; after?: number } = {}) => (send("move", at, { after: 0 }), send("down", at, o), send("up", at, { ...o, after: 0 }));
const press = (from: At, to: At, o: { button?: number; shift?: boolean } = {}) => (send("down", from, o), send("move", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, o), send("move", to, o));

beforeAll(() => {
  document.elementFromPoint = () => el;
});

beforeEach(async () => {
  const host = document.body.appendChild(document.createElement("div"));
  app = mountNuoCAD(host, { runtime: (shared ??= runtime()), preferences: { storage: null } });
  await app.ready;
  await store().replaceDocument({ kind: "new" });
  el = document.querySelector<HTMLElement>(".viewport")!;
  view.width = 800;
  view.height = 600;
  view.pickRadius = 30;
  useSelectMode.setState({ mode: "faces", off: new Set(), lasso: false });
  setPref("select_other_hidden", true);
  store().select(null);
});

afterEach(() => {
  vi.useRealTimers();
  closeSelectOther();
  if (store().dialog) store().cancelDialog();
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

const look = (over: Partial<ReturnType<typeof camera.get>> = {}) => {
  camera.set({ ...camera.get(), ...HOME, target: [0, 0, 0], distance: 120, perspective: false, ...over });
  syncCamera(camera.get());
};
const labels = () => useSelectOther.getState().list?.rows.map((r) => r.label) ?? null;
const kinds = () => store().selection.map((x) => x.kind);

describe("a left drag on the model", () => {
  beforeEach(async () => {
    await box("Cube", [0, 0, 0], 10);
    look();
  });
  const [out, past]: [At, At] = [{ x: 60, y: 60 }, { x: 740, y: 540 }];

  it("from empty space draws a box, whose release selects", () => {
    press(out, past);
    expect(useBox.getState().box).toMatchObject({ crossing: false, rect: { x0: 60, y0: 60, x1: 740, y1: 540 } });
    expect(store().selection).toEqual([]);
    send("up", past);
    expect(useBox.getState().box).toBeNull();
    expect(store().selection).toEqual([{ kind: "body", body: "Cube" }]);
  });

  // Upstream a_move_that_arrives_with_the_release_still_moves_the_box.
  it("ends the box where the button is released", () => {
    send("down", out);
    send("move", { x: 80, y: 80 });
    send("up", past);
    expect(kinds()).toEqual(["body"]);
  });

  it("draws none with the button of an orbit or a pan, nor under a second pointer's press", () => {
    const yaw = camera.get().yaw;
    press(out, past, { button: 2 });
    expect(useBox.getState().box).toBeNull();
    send("up", past, { button: 2 });
    expect(camera.goal().yaw).not.toBe(yaw);
    expect(store().selection).toEqual([]);
    press(out, past, { button: 1 });
    expect(useBox.getState().box).toBeNull();
    send("up", past, { button: 1 });
  });

  it("a click selects as before, and none on empty space", () => {
    look({ yaw: 0, pitch: 0.001 });
    click(project([0, 0, 5]));
    expect(kinds()).toHaveLength(1);
    click(out);
    expect(store().selection).toEqual([]);
  });

  it("an agent's drag does the same, and its rules reach the user's selection", async () => {
    const ui = tabUiEndpoint({ dev: true });
    const mods = { shift: false, ctrl: false, alt: false, meta: false };
    const a = await ui.input({ id: "ui.drag", from: out, to: past, via: [], button: "left", steps: 3, ...mods });
    expect(a).toMatchObject({ selected: 1 });
    expect(store().selection).toEqual([{ kind: "body", body: "Cube" }]);
    const agent = tabViewEndpoint(), none = async () => { throw new Error("the tab reads for itself"); };
    expect(await agent.select!("select.sharp_edges", {}, none)).toMatchObject({ selected: 12 });
    expect(new Set(kinds())).toEqual(new Set(["edge"]));
    expect(await agent.select!("select.mode", { mode: "bodies" }, none)).toEqual({ mode: "bodies" });
    expect(useSelectMode.getState().mode).toBe("bodies");
    expect(await agent.select!("select.dimensions_on_click", {}, none)).toEqual({ on: true });
    expect(prefs().dimensions_on_face_click).toBe(true);
    expect(await agent.select!("select.dimensions_on_click", { on: false }, none)).toEqual({ on: false });
    await expect(agent.select!("select.dimensions_on_click", { on: "yes" }, none)).rejects.toMatchObject({ pointer: "/params/on" });
  });

  it("a rule fills the open dialog's input, and is refused by one that takes none of it", async () => {
    const agent = tabViewEndpoint(), none = async () => { throw new Error("the tab reads for itself"); };
    store().openDialog({ kind: "fillet", edges: [], radius: "1 mm" });
    expect(await agent.select!("select.sharp_edges", {}, none)).toMatchObject({ selected: 12 });
    expect((store().dialog as unknown as { edges: unknown[] }).edges).toHaveLength(12);
    await expect(agent.select!("select.set", { items: ["Cube"] }, none)).rejects.toThrow("takes none of what this selects");
    expect((store().dialog as unknown as { edges: unknown[] }).edges).toHaveLength(12);
    store().cancelDialog();
  });
});

describe("a left drag in a sketch", () => {
  beforeEach(async () => {
    await mutated({ op: "sketch.create", params: { plane: "XY" } });
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-10, 0], [10, 0]], connect: false } });
    look({ yaw: 0, pitch: Math.PI / 2 - 1e-3 });
  });
  const at = (p: readonly [number, number]) => projector(activeSketch()!)(p)!;

  it("moves a line it starts on, and boxes the line from beside it", async () => {
    press(at([5, 0]), at([5, 6]));
    expect(useBox.getState().box).toBeNull();
    send("up", at([5, 6]));
    await vi.waitFor(() => expect(activeSketch()!.points.some((p) => Math.abs(p.pos[1] - 6) < 0.5)).toBe(true));
    press(at([-14, 12]), at([14, -4]));
    expect(useBox.getState()).toMatchObject({ inSketch: true, box: { crossing: false } });
    send("up", at([14, -4]));
    expect(store().selection.filter((x) => x.kind === "skcurve")).toHaveLength(1);
  });

  it("Select Other names the sketch's own things first", () => {
    const { rows } = rowsAt(at([10, 0]).x, at([10, 0]).y);
    expect(rows.slice(0, 2).map((r) => r.label)).toEqual(["Point (line 1 end)", "Line 1"]);
  });

  it("a click reaches the 3D curve under a 3D point once points are filtered out", async () => {
    await mutated({ op: "sketch.edit", command: "sketch.options", params: { sketch_3d: true } } as never);
    await mutated({ op: "execute", id: "sketch.line3d", params: { points: [[-10, 8, 5], [10, 8, 5]] } } as never);
    await mutated({ op: "execute", id: "sketch.point3d", params: { point: [0, 8, 5] } } as never);
    click(project([0, 8, 5]));
    expect(kinds()).toEqual(["skpoint"]);
    useSelectMode.setState({ off: new Set(["sketch_points"]) });
    click(project([0, 8, 5]));
    expect(kinds()).toEqual(["skcurve"]);
    useSelectMode.setState({ off: new Set(["sketch_points", "sketch_curves"]) });
    click(project([0, 8, 5]));
    expect(kinds()).not.toContain("skcurve");
  });
});

describe("Select Other", () => {
  /** A 10 mm cube with a 20 mm one behind it, seen from the front. */
  beforeEach(async () => {
    await box("Near", [0, -20, 0], 10);
    await box("Far", [0, 20, 0], 20);
    look({ yaw: turned(camera.get(), "front", 4 / 3, null).yaw, pitch: 0 });
  });
  const middle = { x: 400, y: 300 };

  it("lists the bodies nearest first, each with its faces before itself, the far sides and the hidden included", () => {
    const { rows, total } = rowsAt(middle.x, middle.y);
    expect(rows.slice(0, 6).map((r) => (r.sel?.kind === "face" ? `face ${r.sel.body}` : r.label))).toEqual(["face Near", "face Near", "Body · Near", "face Far", "face Far", "Body · Far"]);
    expect(total).toBe(rows.length);
    useStore.setState({ hiddenBodies: new Set(["Near"]) });
    expect(rowsAt(middle.x, middle.y).rows).toHaveLength(rows.length);
    setPref("select_other_hidden", false);
    expect(rowsAt(middle.x, middle.y).rows.some((r) => r.sel && "body" in r.sel && r.sel.body === "Near")).toBe(false);
    useStore.setState({ hiddenBodies: new Set() });
  });

  it("lists a construction plane switched off while it reaches the hidden", async () => {
    const plane = (await mutated({ op: "execute", id: "construct.plane.offset", params: { base: "XZ", offset: 40, name: "Off" } } as never)).feature!;
    const listed = (through?: boolean) => rowsAt(middle.x, middle.y, through).rows.some((r) => r.label === "Off");
    expect(listed()).toBe(true);
    store().togglePlane(plane);
    expect(store().hiddenPlanes.has(plane)).toBe(true);
    expect(listed()).toBe(true);
    expect(listed(false)).toBe(false);
  });

  // Upstream select_other.rs rank and order: a construction point with the corners before every body, an axis last.
  it("lists construction axes and points, those switched off while it reaches the hidden", async () => {
    const made = async (id: string, params: Record<string, unknown>) => (await mutated({ op: "execute", id, params } as never)).feature!;
    const axis = await made("construct.axis.two_points", { a: { point: [0, -200, 0] }, b: { point: [0, 200, 0] }, name: "Bore" });
    const point = await made("construct.point.vertex", { point: { point: [0, 0, 0] }, name: "Hub" });
    const own = (through?: boolean) => rowsAt(middle.x, middle.y, through).rows.filter((r) => r.label === "Bore" || r.label === "Hub");
    expect(own()).toMatchObject([{ label: "Hub", icon: "point", category: "construction", groups: [] }, { label: "Bore", icon: "axis", category: "construction", groups: [] }]);
    const rows = rowsAt(middle.x, middle.y).rows;
    expect([rows[0]!.label, rows.at(-1)!.label]).toEqual(["Hub", "Bore"]);
    store().togglePlane(axis);
    store().togglePlane(point);
    expect(own()).toHaveLength(2);
    expect(own(false)).toEqual([]);
    // Into a dialog's input, as a click on the point would go.
    store().togglePlane(point);
    await start("construct.axis.two_points");
    openSelectOther(middle.x, middle.y);
    const { rows: offered } = useSelectOther.getState().list!;
    expect(offered.map((r) => r.label)).toContain("Hub");
    expect(offered.map((r) => r.label)).not.toContain("Bore");
    take(offered.find((r) => r.label === "Hub")!.item!, false);
    expect(store().dialog).toMatchObject({ kind: "datum", picks: { a: [{ ref: { construct_point: point }, label: "Hub" }] } });
  });

  // Upstream select_other.rs: spans_components, build_display_rows, shows_filters.
  it("groups its rows by component and offers chips only when they belong to several", async () => {
    const click = (e: Element) => (e as HTMLElement).click();
    const shown = () => [...document.querySelectorAll<HTMLElement>(".menu .row")].map((r) => [r.querySelector(".truncate")!.textContent, r.querySelector(".key")?.textContent ?? null]);
    store().setShowOrigin(false);
    openSelectOther(middle.x, middle.y);
    await vi.waitFor(() => expect(document.querySelectorAll(".menu .row").length).toBeGreaterThan(5));
    expect(document.querySelector(".menu .chips")).toBeNull();
    expect(document.querySelector(".menu .fold")).toBeNull();
    closeSelectOther();
    const part = (await mutated({ op: "execute", id: "component.create", params: { name: "Bracket", activate: true } } as never)).component!;
    await box("Third", [0, 60, 0], 20);
    openSelectOther(middle.x, middle.y);
    await vi.waitFor(() => expect(document.querySelector(".menu .chips")).not.toBeNull());
    expect([...document.querySelectorAll(".menu .chips button")].map((b) => b.textContent)).toEqual(["All 9", "Faces 6", "Bodies 3"]);
    const rows = shown();
    expect(rows.map((r) => r[0]!.replace(/\d+/, "n"))).toEqual(["Near", "Face n", "Face n", "Far", "Face n", "Face n", "Bracket:n", "Third", "Face n", "Face n"]);
    expect([rows[0]![1], rows[6]![1], rows[7]![1]]).toEqual(["2", "3", "2"]);
    const row = (name: string) => [...document.querySelectorAll<HTMLElement>(".menu .row")].find((r) => r.querySelector(".truncate")!.textContent === name)!;
    click(row("Near").querySelector(".fold")!);
    await vi.waitFor(() => expect(shown()).toHaveLength(8));
    expect(useSelectOther.getState().list).not.toBeNull();
    click([...document.querySelectorAll(".menu .chips button")].find((b) => b.textContent === "Bodies 3")!);
    await vi.waitFor(() => expect(shown().map((r) => r[0])).toEqual(["Near", "Far", "Bracket:1", "Third"]));
    const place: Sel = { kind: "occurrence", path: [store().snapshot!.state.occurrences!.find((o) => o.component === part)!.id] };
    row("Bracket:1").dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await vi.waitFor(() => expect(store().hover).toEqual(place));
    click(row("Bracket:1"));
    expect(store().selection).toEqual([place]);
    expect(useSelectOther.getState().list).toBeNull();
  });

  it("opens when the button is held still, lights the row under the pointer and takes the one clicked", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    send("move", middle);
    send("down", middle);
    vi.advanceTimersByTime(HOLD_MS - 50);
    expect(labels()).toBeNull();
    vi.advanceTimersByTime(100);
    const list = labels()!;
    expect(list.length).toBeGreaterThanOrEqual(6);
    vi.useRealTimers();
    send("up", middle); // the press that opened it is no click
    expect(store().selection).toEqual([]);
    await vi.waitFor(() => expect(document.querySelectorAll(".menu .row")).toHaveLength(list.length));
    const rows = [...document.querySelectorAll<HTMLElement>(".menu .row")], body = list.findIndex((l) => l.startsWith("Body"));
    rows[body]!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await vi.waitFor(() => expect(store().hover?.kind).toBe("body"));
    // The list lies over the view, which gets its moves too: they light nothing under it.
    rows[body]!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: middle.x, clientY: middle.y }));
    send("move", { x: middle.x + 3, y: middle.y });
    expect(store().hover?.kind).toBe("body");
    rows[body]!.click();
    expect(kinds()).toEqual(["body"]);
    expect(useSelectOther.getState().list).toBeNull();
    expect(store().hover).toBeNull();
  });

  it("does not open for a press that moves, nor over nothing", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    send("down", middle);
    send("move", { x: middle.x + 20, y: middle.y });
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(labels()).toBeNull();
    send("up", { x: middle.x + 20, y: middle.y });
    send("down", { x: 5, y: 5 });
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(labels()).toBeNull();
    expect(store().status?.text).toBe("Nothing to select here");
    send("up", { x: 5, y: 5 });
  });

  it("is in the right-click menu, and a choice there replaces what the right-click selected", async () => {
    const was: Sel[] = [{ kind: "body", body: "Far" }];
    useStore.setState({ selection: was });
    click(middle, { button: 2 });
    await vi.waitFor(() => expect(document.querySelector(".menu")).not.toBeNull());
    const row = [...document.querySelectorAll<HTMLElement>(".menu .row")].find((r) => r.textContent?.startsWith("Select Other…"))!;
    expect(kinds()).toEqual(["face"]);
    row.click();
    expect(store().selection).toBe(was);
    await vi.waitFor(() => expect(document.querySelector(".menu .heading")?.textContent).toBe("SELECT OTHER"));
    expect(labels()!.length).toBeGreaterThanOrEqual(6);
  });

  it("an agent opens it by a held click", async () => {
    const a = await tabUiEndpoint({ dev: true }).input({ id: "ui.click", at: middle, button: "left", double: false, hold: true, shift: false, ctrl: false, alt: false, meta: false });
    expect(a.selected).toBe(0);
    expect(labels()!.length).toBeGreaterThanOrEqual(6);
  });

  it("an agent's click is no held one, however long a frame takes", async () => {
    const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((f) => setTimeout(() => f(0), HOLD_MS + 100) as unknown as number);
    await tabUiEndpoint({ dev: true }).input({ id: "ui.click", at: middle, button: "left", double: false, hold: false, shift: false, ctrl: false, alt: false, meta: false });
    raf.mockRestore();
    expect(labels()).toBeNull();
    expect(kinds()).toEqual(["face"]);
  });

  it("a click repeated on the same spot takes the next thing that shows; a double click does not", () => {
    setPref("select_other_hidden", false);
    const shown = rowsAt(middle.x, middle.y, false).rows.length;
    expect(shown).toBeGreaterThanOrEqual(2);
    click(middle);
    const first = store().selection;
    expect(first.map((x) => x.kind)).toEqual(["face"]);
    click(middle, { after: 50 });
    expect(store().selection).toEqual(first);
    click(middle);
    expect(store().selection).not.toEqual(first);
    expect(store().status?.text).toContain(`(2 of ${shown})`);
    camera.set({ ...camera.get(), yaw: camera.get().yaw + 0.01 });
    syncCamera(camera.get());
    click(middle);
    expect(store().selection).toEqual(first); // the view turned: the click starts anew
  });
});

describe("the selection mode", () => {
  beforeEach(async () => {
    await box("Cube", [0, 0, 0], 10);
    look({ yaw: 0, pitch: 0.001 });
  });
  const middle = { x: 400, y: 300 };

  it("picks the body or the feature of a face, and lets through what a filter leaves out", () => {
    useSelectMode.setState({ mode: "bodies" });
    click(middle);
    expect(store().selection).toEqual([{ kind: "body", body: "Cube" }]);
    useSelectMode.setState({ mode: "features" });
    click(middle);
    expect(kinds()).toEqual(["feature"]);
    useSelectMode.setState({ mode: "faces", off: new Set(["faces"]) });
    store().setShowOrigin(false);
    click(middle);
    expect(store().selection).toEqual([]);
  });

  it("the open menu ticks Show dimensions on click as it is switched", async () => {
    // The navigation bar's menu, and the toolbar's: its own panel, or » where the window is too narrow for it.
    const named = (at: string, name: RegExp) => [...document.querySelectorAll<HTMLElement>(`${at} button`)].find((b) => name.test(b.getAttribute("aria-label") ?? ""));
    const outside = [...document.querySelectorAll<HTMLElement>("button")].find((b) => !b.closest(".navbar") && /^(Selection mode|More toolbar panels)$/.test(b.getAttribute("aria-label") ?? ""));
    for (const button of [named(".navbar", /^Selection mode/)!, outside!]) {
      setPref("dimensions_on_face_click", false);
      button.click();
      const row = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((r) => r.textContent!.includes("Show dimensions on click"));
      await vi.waitFor(() => expect(row()?.getAttribute("aria-checked")).toBe("false"));
      row()!.click();
      await vi.waitFor(() => expect(row()?.getAttribute("aria-checked")).toBe("true"));
      button.click();
      await vi.waitFor(() => expect(row()).toBeUndefined());
    }
    setPref("dimensions_on_face_click", false);
  });

  it("selection.get lists an open dialog's picks beside what stayed selected", async () => {
    store().select({ kind: "body", body: "Cube" });
    store().openDialog({ kind: "measure", items: [{ kind: "face", body: "Cube", index: 0 }] });
    expect((await tabViewEndpoint().selection()).items.map((x) => x.kind)).toEqual(["body", "face"]);
    store().openDialog(null);
  });

  // Upstream prefs.rs: `pick_mode` is saved, and the Sketch page's defaults take back whole bodies only.
  it("is kept as a preference", async () => {
    await tabViewEndpoint().select!("select.mode", { mode: "bodies" }, async () => { throw new Error("the tab reads for itself"); });
    expect(prefs().pick_mode).toBe("bodies");
    resetPage("Sketch");
    expect(useSelectMode.getState().mode).toBe("faces");
    setPref("pick_mode", "parts");
    resetPage("Sketch");
    expect(useSelectMode.getState().mode).toBe("parts");
    setPref("pick_mode", "faces");
  });

  it("is set from the navigation bar's menu", async () => {
    document.querySelector<HTMLElement>('.navbar button[aria-label^="Selection mode"]')!.click();
    await vi.waitFor(() => expect(document.querySelector(".menu")).not.toBeNull());
    const row = (label: string) => [...document.querySelectorAll<HTMLElement>(".menu .row")].find((r) => r.textContent?.includes(label))!;
    row("Bodies").click();
    expect(useSelectMode.getState().mode).toBe("bodies");
    await vi.waitFor(() => expect(row("Bodies").getAttribute("aria-checked")).toBe("true"));
    row("Vertices").click();
    expect(useSelectMode.getState().off).toEqual(new Set(["vertices"]));
  });
});

/** The rows of the menu a right-click at `at` opens. */
async function rightClick(at: At): Promise<{ rows: string[]; row: (label: string) => HTMLElement }> {
  click(at, { button: 2 });
  await vi.waitFor(() => expect(document.querySelector(".menu")).not.toBeNull());
  const all = [...document.querySelectorAll<HTMLElement>(".menu .row")], text = (r: HTMLElement) => r.querySelector(".truncate")?.textContent ?? "";
  return { rows: all.map(text), row: (label) => all.find((r) => text(r) === label)! };
}
const deletePressed = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }));

// Upstream viewport.rs pick_hits, delete.rs and context_menu.rs: ExternalSketchCurve, ExternalSketchPoint and Profile.
describe("the parts of a finished sketch", () => {
  let sketch: string;
  /** Seen from above: a rectangle from (-30, -20) to (30, 20) at z 0 with a circle in it, and a 10 mm cube over its right
   *  side. */
  beforeEach(async () => {
    await mutated({ op: "sketch.create", params: { plane: "XY" } });
    sketch = store().snapshot!.state.activeSketch!;
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [-30, -20], p1: [30, 20] } });
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [-10, 0], diameter: 10 } });
    await mutated({ op: "sketch.finish", params: {} });
    await box("Lid", [30, 0, 20], 10);
    store().setShowOrigin(false);
    look({ yaw: 0, pitch: Math.PI / 2 - 1e-3 });
    store().select(null);
  });
  const at = (x: number, y: number, z = 0): At => project([x, y, z]);
  const sel = () => store().selection;
  const curves = () => store().snapshot!.sketches[0]!.curves;
  const region = (inside: number) => store().snapshot!.sketches[0]!.profiles.findIndex((p) => Math.round(p.area) === inside);
  const [ring, disc] = [Math.round(2400 - 25 * Math.PI), Math.round(25 * Math.PI)];

  it("a click selects a curve, a point or a region, the smallest region under it", () => {
    const circle = curves().find((c) => c.type === "circle")!.id;
    click(at(-10, 5));
    expect(sel()).toEqual([{ kind: "excurve", sketch, id: circle }]);
    click(at(-10, 1.5));
    expect(sel()).toEqual([{ kind: "region", sketch, index: region(disc) }]);
    click(at(10, 10), { shift: true });
    expect(sel()).toEqual([{ kind: "region", sketch, index: region(disc) }, { kind: "region", sketch, index: region(ring) }]);
    click(at(-30, 20));
    expect(sel()).toMatchObject([{ kind: "expoint", sketch }]);
  });

  it("hovering lights what a click takes; a body in front, the filters and an open sketch leave it out", async () => {
    send("move", at(10, 10));
    expect(store().hover).toEqual({ kind: "region", sketch, index: region(ring) });
    send("move", at(30, 0)); // the rectangle's right side runs under the cube
    expect(store().hover?.kind).toBe("face");
    useSelectMode.setState({ off: new Set(["sketch_curves"]) });
    send("move", at(-10, 5));
    expect(store().hover?.kind).toBe("region");
    useSelectMode.setState({ off: new Set(["sketch"]) });
    send("move", at(-10, 5));
    expect(store().hover).toBeNull();
    useSelectMode.setState({ off: new Set() });
    await mutated({ op: "sketch.create", params: { plane: "XY" } });
    send("move", at(10, 10));
    expect(store().hover).toBeNull();
    send("move", at(-10, 5));
    expect(store().hover?.kind).toBe("excurve");
  });

  // Upstream viewport.rs pick_hits: the nearest of the points, curves, edges, axes, then regions and faces.
  it("a construction point or axis over a region is picked before it, and an axis after a curve", async () => {
    const made = async (id: string, params: Record<string, unknown>) => (await mutated({ op: "execute", id, params } as never)).feature!;
    const point = await made("construct.point.vertex", { point: { point: [10, 10, 0] } });
    const axis = await made("construct.axis.two_points", { a: { point: [-50, -10, 0] }, b: { point: [0, -10, 0] } });
    const corner = curves().length && store().snapshot!.sketches[0]!.points.find((p) => p.pos[0] === -30 && p.pos[1] === 20)!.id;
    const beside = await made("construct.point.vertex", { point: { point: [-29, 20, 0] } });
    store().select(null);
    send("move", at(10, 10));
    expect(store().hover).toEqual({ kind: "cpoint", step: point });
    click(at(10, 10));
    expect(sel()).toEqual([{ kind: "cpoint", step: point }]);
    click(at(0, -10));
    expect(sel()).toEqual([{ kind: "caxis", step: axis }]);
    click(at(-30, -10));
    expect(sel()).toMatchObject([{ kind: "excurve", sketch }]);
    click(at(-30, 20));
    expect(sel()).toEqual([{ kind: "expoint", sketch, id: corner }]);
    click(at(-29, 20));
    expect(sel()).toEqual([{ kind: "cpoint", step: beside }]);
    // Whole-object modes pick them too, Sketch geometry none.
    useSelectMode.setState({ mode: "bodies" });
    click(at(0, -10));
    expect(sel()).toEqual([{ kind: "caxis", step: axis }]);
    useSelectMode.setState({ mode: "sketch" });
    click(at(10, 10));
    expect(kinds()).toEqual(["region"]);
  });

  it("a box takes the regions it reaches, unless a body hides all of what it reaches", () => {
    const drag = (a: At, b: At) => (press(a, b), send("up", b));
    drag(at(-40, 30), at(24, -30));
    expect(sel()).toEqual([{ kind: "region", sketch, index: region(disc) }]);
    drag(at(0, 30), at(-2, 10));
    expect(sel()).toEqual([{ kind: "region", sketch, index: region(ring) }]);
    // Inside the cube's outline, a crossing box takes the cube alone: the region's side is under it.
    useStore.setState({ selection: [] });
    drag(at(40, 3), at(28, -3));
    expect(sel()).toEqual([{ kind: "body", body: "Lid" }]);
  });

  it("the right-click menu starts Extrude with the region, and edits its sketch", async () => {
    const { rows, row } = await rightClick(at(-10, 1.5));
    expect(sel()).toEqual([{ kind: "region", sketch, index: region(disc) }]);
    expect(rows).toEqual(expect.arrayContaining(["Extrude", "Edit Sketch", "Edit Dimensions", "Select Other…", "Clear Selection"]));
    row("Extrude").click();
    await vi.waitFor(() => expect(store().dialog?.kind).toBe("extrude"));
    expect((store().dialog as unknown as { profiles: unknown[] }).profiles).toEqual([store().snapshot!.sketches[0]!.profiles[region(disc)]!.pick]);
  });

  it("Delete says where a region or a curve is deleted", () => {
    const steps = store().snapshot!.state.steps.length;
    click(at(-10, 1.5));
    deletePressed();
    expect(store().status?.text).toContain("A profile goes with its sketch");
    click(at(-10, 5));
    deletePressed();
    expect(store().status?.text).toContain("Edit the source sketch");
    expect(store().snapshot!.state.steps.length).toBe(steps);
  });

  it("Select Other lists them, and a chosen one is selected", async () => {
    openSelectOther(at(-10, 5).x, at(-10, 5).y);
    const rows = useSelectOther.getState().list!.rows;
    expect(rows[0]!.sel).toMatchObject({ kind: "excurve", sketch });
    expect(rows.filter((r) => r.sel.kind === "region").length).toBeGreaterThanOrEqual(1);
  });

  it("are listed for a sketch its feature hides too, while the list reaches the hidden", async () => {
    await mutated({ op: "solid.extrude", params: { distance: 5 } });
    const p = at(-10, 5), curve = (through: boolean) => rowsAt(p.x, p.y, through).rows.some((r) => r.sel?.kind === "excurve");
    expect([curve(true), curve(false)]).toEqual([true, false]);
  });

  it("a box however narrow takes the region it crosses, but not where only its hidden side is inside", () => {
    const drag = (a: At, b: At) => (press(a, b), send("up", b));
    // A sliver across the rectangle's top side, clear of the cube.
    const top = at(5, 20);
    drag({ x: top.x + 4, y: top.y + 8 }, { x: top.x, y: top.y - 8 });
    expect(sel()).toEqual([{ kind: "region", sketch, index: region(ring) }]);
  });

  it("an open sketch's own things are not taken for those of the next one opened", async () => {
    await mutated({ op: "sketch.open", params: { sketch } } as never).catch(() => null);
    const open = store().snapshot!.state.activeSketch;
    if (!open) await mutated({ op: "sketch.create", params: { plane: "XY" } });
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[50, 0], [60, 0]], connect: false } });
    store().select({ kind: "skcurve", id: activeSketch()!.curves.at(-1)!.id });
    expect(kinds()).toEqual(["skcurve"]);
    await mutated({ op: "sketch.finish", params: {} });
    expect(sel()).toEqual([]);
  });

  it("the filter of planes, axes and points leaves construction geometry out of a click", async () => {
    const point = (await mutated({ op: "execute", id: "construct.point.vertex", params: { point: { point: [10, 10, 0] } } } as never)).feature!;
    store().select(null);
    click(at(10, 10));
    expect(sel()).toEqual([{ kind: "cpoint", step: point }]);
    useSelectMode.setState({ off: new Set(["datums"]) });
    click(at(10, 10));
    expect(sel()).toEqual([{ kind: "region", sketch, index: region(ring) }]);
  });

  it("stays selected while its sketch does, and goes with it", async () => {
    click(at(-10, 1.5));
    const was = sel();
    await box("Other", [0, 80, 0], 5);
    expect(sel()).toEqual(was);
    await mutated({ op: "retract", stepId: sketch } as never);
    expect(sel()).toEqual([]);
  });
});

// Upstream selection_mode.rs and delete.rs: Sel::Occurrence, one placement of a component.
describe("one placement of a component", () => {
  let part: string;
  /** A component with a 10 mm cube, placed at x 0 and again at x 40, seen from above. */
  beforeEach(async () => {
    part = (await mutated({ op: "execute", id: "component.create", params: { name: "Bracket", activate: true } } as never)).component!;
    await box("Cube", [0, 0, 0], 10);
    await mutated({ op: "execute", id: "component.activate", params: { component: "root" } } as never);
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: "Bracket", translate: [40, 0, 0] } } as never);
    store().setShowOrigin(false);
    look({ yaw: 0, pitch: Math.PI / 2 - 1e-3 });
    store().select(null);
  });
  const places = () => store().snapshot!.state.occurrences!.filter((o) => o.component === part);
  const first = () => project([1, 1, 5]), second = () => project([41, 1, 5]);

  it("a face clicked in it starts Section Analysis there", async () => {
    for (const [at, x] of [[second(), 40], [first(), 0]] as const) {
      click(at);
      expect(kinds()).toEqual(["face"]);
      await start("inspect.section");
      const { base } = store().dialog as unknown as { base: { origin: number[] } };
      expect(Math.abs(base.origin[0]! - x)).toBeLessThanOrEqual(5);
      store().cancelDialog();
      store().select(null);
    }
  });

  it("clicking on until the first face comes again keeps the place in front", async () => {
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: "Bracket", translate: [0, 0, 30] } } as never);
    store().select(null);
    click(first());
    const [front] = store().selection;
    let clicks = 0;
    do click(first());
    while (JSON.stringify(store().selection) !== JSON.stringify([front]) && ++clicks < 20);
    expect(clicks).toBeGreaterThan(0);
    expect(clicks).toBeLessThan(20);
    await start("inspect.section");
    expect((store().dialog as unknown as { base: { origin: number[] } }).base.origin[2]).toBeCloseTo(35, 6);
  });

  it("is what a click picks in the Parts and Components modes", () => {
    for (const mode of ["parts", "components"] as const) {
      useSelectMode.setState({ mode });
      send("move", second());
      expect(store().hover).toEqual({ kind: "occurrence", path: [places()[1]!.id] });
      click(first());
      expect(store().selection).toEqual([{ kind: "occurrence", path: [places()[0]!.id] }]);
      click(second(), { shift: true });
      expect(store().selection).toHaveLength(2);
    }
  });

  it("its menu removes that placement, and Delete too; the one its component was made in stays", async () => {
    useSelectMode.setState({ mode: "parts" });
    const { rows } = await rightClick(second());
    expect(rows).toEqual(expect.arrayContaining(["Properties", "Move…", "Remove Placement"]));
    click(first());
    deletePressed();
    expect(store().status?.text).toContain("is where its component was made");
    expect(places()).toHaveLength(2);
    click(second());
    deletePressed();
    await vi.waitFor(() => expect(places()).toHaveLength(1));
    expect(store().selection).toEqual([]);
    expect(store().snapshot!.bodies.map((b) => b.name)).toEqual(["Cube"]);
  });

  it("Delete takes all that are selected, and names the one that stays", async () => {
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: "Bracket", translate: [80, 0, 0] } } as never);
    useStore.setState({ selection: places().map((o) => ({ kind: "occurrence", path: [o.id] })) });
    expect(store().selection).toHaveLength(3);
    deletePressed();
    await vi.waitFor(() => expect(places()).toHaveLength(1));
    await vi.waitFor(() => expect(store().status?.text).toContain("is where its component was made"));
  });

  it("says that a placement in a component placed twice went from both", async () => {
    const outer = (await mutated({ op: "execute", id: "component.create", params: { name: "Frame", activate: false } } as never)).component!;
    const inner = (await mutated({ op: "execute", id: "occurrence.copy", params: { component: "Bracket", parent: "Frame", translate: [0, 40, 0] } } as never)).feature!;
    await mutated({ op: "execute", id: "occurrence.copy", params: { component: "Frame", translate: [0, 0, 50] } } as never);
    const frames = store().snapshot!.state.occurrences!.filter((o) => o.component === outer);
    expect(frames).toHaveLength(2);
    store().select({ kind: "occurrence", path: [frames[0]!.id, inner] });
    deletePressed();
    await vi.waitFor(() => expect(store().status?.text).toContain("is gone from all 2 places of Frame"));
  });

  it("Mirror, a pattern, Move with a body beside it and Delete Component refuse it, with what to do instead", async () => {
    const steps = store().snapshot!.state.steps.length, place: Sel = { kind: "occurrence", path: [places()[1]!.id] };
    for (const [id, text] of [["solid.mirror", "right-click menu"], ["solid.pattern.rectangular", "Copy Instance"], ["component.delete", "stands in 2 places"]] as const) {
      store().select(place);
      await start(id);
      expect(store().dialog).toBeNull();
      expect(store().status?.text).toContain(text);
    }
    useStore.setState({ selection: [place, { kind: "body", body: "Cube" }] });
    await start("solid.move");
    expect(store().dialog).toBeNull();
    expect(store().status?.text).toContain("one placed component alone");
    expect(store().snapshot!.state.steps).toHaveLength(steps);
  });

  it("exports its bodies", () => {
    store().select({ kind: "occurrence", path: [places()[1]!.id] });
    expect(newSaveMeshDialog()).toMatchObject({ bodies: "selected" });
  });

  it("Select Other reaches its body where it stands, once", () => {
    const p = second(), rows = rowsAt(p.x, p.y).rows.filter((r) => r.sel?.kind === "body");
    expect(rows).toHaveLength(1);
  });

  it("starts Move with it, not with its bodies", async () => {
    store().select({ kind: "occurrence", path: [places()[1]!.id] });
    await start("solid.move");
    expect(store().dialog).toMatchObject({ kind: "moveOccurrence", occurrence: places()[1]!.id });
  });
});

// What a box, a rule and an agent put into an open dialog, and read back from it (src/ui/viewport/dialogPicks.ts, take.ts).
describe("the open dialog's picks", () => {
  const agent = tabViewEndpoint(), none = async () => { throw new Error("the tab reads for itself"); };
  const rule = (id: string, params: Record<string, unknown> = {}) => agent.select!(id as never, params, none);
  const dialog = <T>() => store().dialog as unknown as T;
  const body = (name: string): Sel => ({ kind: "body", body: name });
  beforeEach(async () => {
    await box("Left", [-20, 0, 0], 10);
    await box("Right", [20, 0, 0], 10);
    look();
  });

  it("a rule adds to what is held, though the preview numbers the edges anew", async () => {
    store().openDialog({ kind: "fillet", edges: [], radius: "1 mm" });
    expect(await rule("select.set", { items: [{ type: "edge", body: "Left", index: 0 }] })).toMatchObject({ selected: 1 });
    const first = dialog<{ edges: unknown[] }>().edges[0];
    expect(await rule("select.set", { items: [{ type: "edge", body: "Right", index: 3 }], add: true })).toMatchObject({ selected: 2 });
    expect(dialog<{ edges: unknown[] }>().edges).toHaveLength(2);
    expect(dialog<{ edges: unknown[] }>().edges[0]).toEqual(first);
    // Adding what it holds takes nothing out.
    expect(await rule("select.set", { items: [{ type: "edge", body: "Right", index: 3 }], add: true })).toMatchObject({ selected: 2 });
    expect(dialog<{ edges: unknown[] }>().edges).toHaveLength(2);
  });

  it("a rule that adds nothing leaves what the design shows no more, as the edge a fillet being edited rounds", async () => {
    const edge = store().snapshot!.bodies.find((b) => b.name === "Left")!.edges![0]!.ref;
    const step = (await mutated({ op: "execute", id: "solid.fillet", params: { edges: [edge], radius: 1 } } as never)).feature!;
    await editFeature(step);
    expect(dialog<{ edges: unknown[] }>().edges).toHaveLength(1);
    await rule("select.sharp_edges", { convexity: "concave", add: true });
    await rule("select.set", { items: [], add: true });
    expect(dialog<{ edges: unknown[] }>().edges).toHaveLength(1);
    await rule("select.set", { items: [] });
    expect(dialog<{ edges: unknown[] }>().edges).toEqual([]);
  });

  it("an agent reads what the dialog holds", async () => {
    store().openDialog({ kind: "fillet", edges: [], radius: "1 mm" });
    await rule("select.set", { items: [{ type: "edge", body: "Left", index: 0 }] });
    expect(store().selection).toEqual([]);
    expect((await agent.selection()).items).toMatchObject([{ kind: "edge", body: "Left", index: 0 }]);
  });

  it("two bodies go into Compare Bodies, one each, and into Center of Mass and Interference together", async () => {
    await start("inspect.compare");
    expect(store().dialog?.kind).toBe("compareBodies");
    expect(await rule("select.set", { items: ["Left", "Right"] })).toMatchObject({ selected: 2 });
    expect(dialog<{ a: unknown; b: unknown }>()).toMatchObject({ a: expect.anything(), b: expect.anything() });
    store().cancelDialog();
    await start("inspect.center_of_mass");
    expect(store().dialog?.kind).toBe("centerOfMass");
    expect(await rule("select.set", { items: ["Left", "Right"] })).toMatchObject({ selected: 2 });
    expect((await agent.selection()).items).toHaveLength(2);
  });

  it("a set of bodies takes the whole steps picked before out of a target list", async () => {
    store().select(body("Left"));
    await start("solid.move");
    const d = dialog<{ kind: string; active: string; features: unknown[] }>();
    expect(d).toMatchObject({ kind: "moveBodies", active: "bodies" });
    store().patchDialog({ features: ["s9"] } as never);
    expect(await rule("select.set", { items: ["Right"] })).toMatchObject({ selected: 1 });
    expect(dialog<{ features: unknown[] }>().features).toEqual([]);
    expect((await agent.selection()).items).toMatchObject([{ kind: "body", body: "Right" }]);
  });

  it("a region of another sketch is no profile of the one Extrude works on", async () => {
    const made: string[] = [];
    for (const x of [0, 60]) {
      await mutated({ op: "sketch.create", params: { plane: "XY" } });
      made.push(store().snapshot!.state.activeSketch!);
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [x, 30], p1: [x + 10, 40] } });
      await mutated({ op: "sketch.finish", params: {} });
    }
    store().select({ kind: "region", sketch: made[1]!, index: 0 });
    await start("solid.extrude");
    const profiles = dialog<{ profiles: unknown[] }>().profiles;
    expect(profiles).toHaveLength(1);
    await expect(rule("select.set", { items: [{ type: "profile", sketch: made[0], index: 0 }] })).rejects.toThrow("takes none of what this selects");
    expect(dialog<{ profiles: unknown[] }>().profiles).toEqual(profiles);
    expect((await agent.selection()).items).toMatchObject([{ kind: "profile", sketch: made[1], index: 0 }]);
  });
});

describe("a selected corner", () => {
  it("is marked with a dot where it stands", async () => {
    await box("Cube", [0, 0, 0], 10);
    look();
    useStore.setState({ selection: [0, 1].map((index) => ({ kind: "vertex", body: "Cube", index })) });
    await vi.waitFor(() => expect(document.querySelectorAll(".cornermarks circle")).toHaveLength(2));
    const corners = store().snapshot!.bodies[0]!.vertices!.slice(0, 2).map((v) => project(v.point));
    const dots = [...document.querySelectorAll(".cornermarks circle")].map((c) => ({ x: Number(c.getAttribute("cx")), y: Number(c.getAttribute("cy")) }));
    dots.forEach((dot, i) => expect(Math.hypot(dot.x - corners[i]!.x, dot.y - corners[i]!.y)).toBeLessThan(0.01));
  });
});

describe("a press that is not a click", () => {
  beforeEach(async () => {
    await box("Cube", [0, 0, 0], 10);
    look();
  });
  const middle = { x: 400, y: 300 };

  it("held over nothing, it leaves the selection as it was", () => {
    store().select({ kind: "body", body: "Cube" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    send("down", { x: 5, y: 5 });
    vi.advanceTimersByTime(HOLD_MS * 2);
    send("up", { x: 5, y: 5 });
    expect(kinds()).toEqual(["body"]);
  });

  it("opens no list while a dialog's own press places something", () => {
    store().openDialog({ kind: "insertCanvas" } as never);
    openSelectOther(middle.x, middle.y);
    expect(labels()).toBeNull();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    send("down", middle);
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(labels()).toBeNull();
    vi.useRealTimers();
    store().cancelDialog();
  });
});

// Section Analysis (src/view/section.ts) hides what it cuts away and closes the cut with a flat face. Upstream viewport.rs
// pick_hits: `kept`, `cap` and `visible`.
describe("a model that is cut open", () => {
  /** Seen from above: a 40 mm cube, a 10 mm one inside it at z -10, and a lid over its middle that the cut at z 0 takes
   *  away whole. */
  beforeEach(async () => {
    await box("Case", [0, 0, 0], 40);
    await box("Lid", [0, 0, 30], 10);
    await box("Side", [40, 0, 0], 10);
    store().setShowOrigin(false);
    look({ yaw: 0, pitch: Math.PI / 2 - 1e-3 });
    store().select(null);
  });
  const cut = () => mutated({ op: "execute", id: "inspect.section", params: { plane: "XY", at: 0 } } as never);
  const middle = () => project([0, 0, 0]);
  const names = (through?: boolean) => rowsAt(middle().x, middle().y, through).rows.map((r) => (r.sel?.kind === "face" || r.sel?.kind === "body" ? `${r.sel.kind} ${r.sel.body}` : r.label));

  it("lists nothing the cut takes away, and the body for its cut face", async () => {
    expect(names()).toEqual(["face Lid", "face Lid", "body Lid", "face Case", "face Case", "body Case"]);
    await cut();
    expect(names()).toEqual(["body Case"]);
    expect(names(false)).toEqual(["body Case"]);
    const corner = project([20, 20, 20]), kinds = (at: At) => rowsAt(at.x, at.y).rows.map((r) => r.sel?.kind);
    // The cube's upper corner is cut away; the lower one is listed there, as the view looks straight down.
    expect(rowsAt(corner.x, corner.y).rows.filter((r) => r.sel?.kind === "vertex")).toHaveLength(1);
    expect(kinds(project([5, 5, 35]))).not.toContain("vertex");
  });

  it("a click and a hover take the body whose cut face is under the pointer, by the mode", async () => {
    await cut();
    send("move", middle());
    expect(store().hover).toEqual({ kind: "body", body: "Case" });
    click(middle());
    expect(store().selection).toEqual([{ kind: "body", body: "Case" }]);
    useSelectMode.setState({ mode: "features" });
    click(middle());
    expect(kinds()).toEqual(["feature"]);
    useSelectMode.setState({ mode: "faces", off: new Set(["faces"]) });
    store().select(null);
    click(middle());
    expect(store().selection).toEqual([]);
  });

  it("a box takes no body that is cut away, and one by the outline of its cut", async () => {
    const drag = (a: At, b: At) => (press(a, b), send("up", b));
    const [a, b] = [project([-10, 10, 30]), project([10, -10, 30])];
    drag(a, b);
    expect(store().selection).toEqual([{ kind: "body", body: "Lid" }]);
    await cut();
    drag(a, b);
    expect(store().selection).toEqual([]);
    // The cut's outline lies where the cube's sides were.
    drag(project([25, 3, 0]), project([15, -3, 0]));
    expect(store().selection).toEqual([{ kind: "body", body: "Case" }]);
  });

  it("a finished sketch's curve on the side cut away is no pick, nor one behind the cut face", async () => {
    for (const [offset, y] of [[30, 12], [-10, -12]] as const) {
      const plane = (await mutated({ op: "execute", id: "construct.plane.offset", params: { base: "XY", offset, name: `At ${offset}` } } as never)).feature!;
      await mutated({ op: "sketch.create", params: { plane } });
      await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-15, y], [-5, y]], connect: false } });
      await mutated({ op: "sketch.finish", params: {} });
      store().togglePlane(plane);
    }
    store().select(null);
    const above = project([-10, 12, 30]), below = project([-10, -12, -10]);
    click(above);
    expect(kinds()).toEqual(["excurve"]);
    await cut();
    for (const at of [above, below]) {
      click(at);
      expect(store().selection).toEqual([{ kind: "body", body: "Case" }]);
    }
  });

  it("the menu of a cut face offers Select Other… above the section's items, and a held press opens the list", async () => {
    await cut();
    const { rows, row } = await rightClick(middle());
    expect(rows).toEqual(["Select Other…", "Edit Section View", "Turn Off Section View"]);
    expect(store().selection).toEqual([]);
    row("Select Other…").click();
    await vi.waitFor(() => expect(labels()).toEqual(["Body · Case"]));
    closeSelectOther();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    send("down", middle());
    vi.advanceTimersByTime(HOLD_MS + 50);
    expect(labels()).toEqual(["Body · Case"]);
    vi.useRealTimers();
    send("up", middle());
    expect(store().selection).toEqual([]);
  });

  it("an agent's pick through everything finds what the cut leaves", async () => {
    const agent = tabViewEndpoint(), ray = { origin: [1, 1, 100] as const, dir: [0, 0, -1] as const };
    const under = async () => (await agent.pick({ rays: [ray], through: true } as never)).under![0]!.map((x) => `${x.kind} ${(x as { body?: string }).body}`);
    expect(await under()).toEqual(["face Lid", "face Lid", "body Lid", "face Case", "face Case", "body Case"]);
    await cut();
    expect(await under()).toEqual(["body Case"]);
  });
});
