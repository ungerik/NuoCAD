// @vitest-environment happy-dom
// Canvases in the app (docs/plans/2026-12-13-plan-scans.md, P4; upstream ui-egui browser.rs, browser_canvas.rs and
// sketch_tools.rs at 54dafd856a4c): the pure parts first (previews by the core's own transitions, rays onto a canvas,
// drags, snaps, the dialogs' params, the texture and asset books), then the dialogs and the viewport's picks over an
// in-process runtime: Insert Canvas from a stand-in file picker (a PNG, and an SVG drawn by a stand-in rasteriser),
// Edit, Calibrate and Straighten, Canvas to Sketch and Trace Region (P5), a drag on the canvas's plane, the refusals of a locked canvas, the browser's rows and
// context menu, and the steps that need no dialog.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Vec3 } from "../src/kernel/types";
import type { CanvasView } from "../src/ops/canvas";
import { start } from "../src/ui/actions";
import { canvasAssets, canvasById, canvasMenuItems, deleteCanvases, editCanvas, frameCanvas, pickCanvasPoints, renameCanvas, setCanvasesLocked, setCanvasVisible, traceCanvas, traceRegion, useCanvasRename } from "../src/ui/canvasActions";
import { useTracePreview } from "../src/ui/canvasTracePreview";
import { shapes } from "./image-fixtures";
import { AssetCache, canvasHit, draggedCenter, imageUv, LOCKED_TIP, placementRefusal, pointsOnPlane, previewStep, roundTo, snapNear, stateOf, TextureBook, useCanvasGhost, type Ray3 } from "../src/ui/canvases";
import {
  calibrateParams,
  editCanvasCalls,
  editCanvasIntent,
  insertCanvasIntent,
  insertCanvasParams,
  newCalibrateDialog,
  newEditCanvasDialog,
  newInsertCanvasDialog,
  newStraightenDialog,
  parseOpacity,
  pointsHint,
  straightenParams,
  svgRasterizer,
  takePoint,
  takeTracePoint,
  traceHint,
  traceParams,
  useInsertCanvasSource,
  type CalibrateCanvasState,
  type EditCanvasState,
  type InsertCanvasState,
  type StraightenCanvasState,
  type TraceCanvasState,
} from "../src/ui/dialogs/canvas";
import { DialogDock } from "../src/ui/dialogs/Dialogs";
import { setFileIO } from "../src/ui/file";
import { Browser } from "../src/ui/shell/Browser";
import { useStore } from "../src/ui/store";
import { dialogFields, eventShapeOk } from "../src/ui/track";
import { canvasDragCancel, canvasDragMove, canvasDragPress, canvasDragRelease, canvasPointsClick } from "../src/ui/viewport/canvasPick";
import { toScreen } from "../src/ui/viewport/view";
import { connected, mutated, sketchOnXY } from "./ui-support";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A PNG's header as upstream's tests write it (sketch_canvas.rs png): the signature, IHDR and its size. */
function png(w: number, h: number, salt = 0): Uint8Array {
  const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const v of [w, h]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  b.push(8, 6, 0, 0, 0, 0, 0, 0, salt & 255);
  return new Uint8Array(b);
}

const near = (a: readonly number[], b: readonly number[], tol = 1e-6) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]!) < tol);
const store = () => useStore.getState();
const canvases = () => store().snapshot?.state.canvases ?? [];
const lastStep = () => store().snapshot!.steps.at(-1)!;

/** A canvas of a 200 × 100 px image, 100 mm wide (so 50 high), on XY at the origin, inserted as an agent would. */
async function placed(params: Record<string, unknown> = {}): Promise<CanvasView> {
  const added = await store().addAsset(png(200, 100, Math.floor(Math.random() * 255)));
  if (!added.ok) throw new Error(added.error.what);
  const r = await mutated({ op: "execute", id: "canvas.insert", params: { path: added.value.asset, plane: "XY", width: 100, opacity: 0.5, ...params } }, "a canvas");
  return canvasById(r.canvas!)!;
}

/** A straight-down ray onto XY at (x, y). */
const down = (x: number, y: number): Ray3 => ({ origin: [x, y, 100], direction: [0, 0, -1] });

/** The viewport pixel of a world point. */
const px = (w: Vec3) => toScreen(w)!;

describe("canvas previews, hits and drags", () => {
  it("previews a step with the core's own transition and says a locked canvas's refusal", async () => {
    await connected();
    const v = await placed();
    expect(stateOf(v)).toMatchObject({ width: 100, angle: 0, center: [0, 0], pixels: [200, 100] });
    const moved = previewStep(v, "canvas.edit", { center: [10, 0] });
    expect("corners" in moved && near(moved.corners[0], [-40, -25, 0])).toBe(true);
    const turned = previewStep({ ...v, angle: 90 }, "canvas.edit", { width: 50 });
    expect("corners" in turned && near(turned.corners[0], [12.5, -25, 0])).toBe(true);
    expect(previewStep({ ...v, locked: true }, "canvas.edit", { center: [10, 0] })).toEqual({ error: expect.stringContaining("is locked") });
    expect(placementRefusal({ locked: true, anchor: null })).toBe(LOCKED_TIP);
    expect(placementRefusal({ locked: false, anchor: null })).toBeNull();
  });

  it("finds where a ray meets an image, within the pick margin", async () => {
    await connected();
    const v = await placed();
    const hit = canvasHit(v, down(10, 5))!;
    expect(near(hit.local, [10, 5])).toBe(true);
    expect(near(hit.uv, [0.6, 0.6])).toBe(true);
    expect(hit.t).toBeCloseTo(100);
    expect(canvasHit(v, down(52, 0))).toBeNull();
    expect(canvasHit(v, down(52, 0), 0.05)).not.toBeNull(); // 5% of 100 mm past the right edge
    expect(canvasHit(v, { origin: [0, 0, 100], direction: [0, 0, 1] })).toBeNull(); // behind the eye
    expect(near(imageUv(v.corners, v.frame, [-50, -25, 0])!, [0, 0])).toBe(true);
  });

  it("moves the centre as far as the pointer went, rounded to what a pixel is worth", () => {
    expect(draggedCenter([5, 5], [10, 0], [30, -5])).toEqual([25, 0]);
    expect(roundTo(12.300000017, 0.01)).toBe(12.3);
    expect(roundTo(0.0004, 1e-6)).toBe(0); // never finer than a micrometre
  });

  it("snaps to the sketch point nearest the pointer, on the canvas's plane only", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    const sketches = store().snapshot!.sketches;
    const xy = (await placed()).plane;
    const onXy = pointsOnPlane(sketches, xy, (w) => ({ x: w[0], y: w[1] }));
    expect(onXy.map((c) => c.world)).toEqual(expect.arrayContaining([[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]]));
    expect(snapNear(onXy, 19, 9.5)?.world).toEqual([20, 10, 0]);
    expect(snapNear(onXy, 30, 30)).toBeNull();
    const lifted = { ...xy, origin: [0, 0, 5] as Vec3 };
    expect(pointsOnPlane(sketches, lifted, () => null)).toEqual([]);
  });
});

describe("the canvas dialogs' params", () => {
  it("inserts on the open sketch's plane by default, sending only what differs from the core's defaults", () => {
    const d = newInsertCanvasDialog("plan.png", false, true);
    expect(d).toMatchObject({ kind: "insertCanvas", plane: "sketch", width: "100", opacity: "0.5", frame: false });
    expect(newInsertCanvasDialog("plan.png", false, false).plane).toBe("XY");
    const xy = { ...d, plane: "XY" as const };
    expect(insertCanvasParams(xy, null, false)).toEqual({ plane: "XY", center: [0, 0], width: 100, opacity: 0.5 });
    expect(insertCanvasParams({ ...xy, angle: "30", flip: true, name: " Plan ", frame: true, opacity: "25%" }, null, true)).toEqual({ plane: "XY", center: [0, 0], width: 100, angle: 30, opacity: 0.25, flip: true, name: "Plan", frame: "auto" });
    expect(insertCanvasParams({ ...xy, frame: true }, null, false)).toMatchObject({ frame: true });
    expect(insertCanvasParams(d, null, false)).toBe("no sketch is open: pick XY, XZ or YZ");
    const sketchFrame = { origin: [0, 0, 5] as Vec3, xDir: [1, 0, 0] as Vec3, yDir: [0, 1, 0] as Vec3, normal: [0, 0, 1] as Vec3 };
    expect(insertCanvasParams(d, sketchFrame, true)).toMatchObject({ plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } });
    expect(insertCanvasParams({ ...xy, width: "0" }, null, false)).toMatch(/width/);
    expect(insertCanvasParams({ ...xy, opacity: "2" }, null, false)).toMatch(/opacity/);
    expect(parseOpacity("50 %")).toBe(0.5);
    expect(insertCanvasIntent(xy, 100)).toBe("Insert Canvas plan.png on the XY plane, 100 mm wide");
  });

  it("edits only the keys that changed, and frames when Follow is ticked on a free canvas", async () => {
    await connected();
    const v = await placed();
    const d = newEditCanvasDialog(v);
    expect(editCanvasCalls(d, v)).toEqual({ edit: null, frame: false });
    expect(editCanvasCalls({ ...d, width: "60", name: "Plan", flip: true }, v)).toEqual({ edit: { canvas: v.id, name: "Plan", width: 60, flip: true }, frame: false });
    // Locked ticked: the placement keys wait (their fields are greyed), the lock is sent.
    expect(editCanvasCalls({ ...d, locked: true, x: "9" }, v)).toEqual({ edit: { canvas: v.id, locked: true }, frame: false });
    expect(editCanvasCalls({ ...d, follow: true }, v)).toEqual({ edit: null, frame: true });
    expect(editCanvasCalls({ ...d, follow: true, locked: true }, v)).toMatch(/locked/);
    expect(editCanvasCalls({ ...d, follow: false }, { ...v, anchor: { sketch: "s", points: ["a", "b", "c", "d"] } } as unknown as CanvasView)).toMatchObject({ edit: { anchor: null } });
    expect(editCanvasCalls({ ...d, name: " " }, v)).toBe("the name must not be blank");
    expect(editCanvasIntent("Canvas1", { canvas: v.id, locked: true, width: 60 }, true)).toBe("Edit Canvas Canvas1: lock, set width, frame it in a sketch");
  });

  it("takes picks for A and B in turn, and sends calibrate's distance and straighten's direction", async () => {
    await connected();
    const v = await placed();
    const c = newCalibrateDialog(v);
    expect(c).toMatchObject({ a: ["-50", "0"], b: ["50", "0"], next: "a", distance: "100" });
    expect(pointsHint(c)).toBe("Click the image for Point A, or type its coordinates.");
    const one = { ...c, ...takePoint(c, [-40, 10]) } as CalibrateCanvasState;
    const two = { ...one, ...takePoint(one, [40, 10]) } as CalibrateCanvasState;
    expect(two).toMatchObject({ a: ["-40", "10"], b: ["40", "10"], next: "a", picked: 2 });
    expect(pointsHint(two)).toMatch(/^Type the true distance/);
    expect(calibrateParams({ ...two, distance: "160" })).toEqual({ canvas: v.id, a: [-40, 10], b: [40, 10], distance: 160 });
    expect(calibrateParams({ ...two, b: two.a })).toBe("Point A and Point B must differ");
    expect(calibrateParams({ ...two, distance: "0" })).toMatch(/distance/);
    const s = newStraightenDialog(v);
    expect(straightenParams(s)).toEqual({ canvas: v.id, a: [-50, 0], b: [50, 0], angle: 0 });
    expect(straightenParams({ ...s, direction: "vertical" })).toMatchObject({ angle: 90 });
    expect(straightenParams({ ...s, direction: "angle", angle: "30" })).toMatchObject({ angle: 30 });
    expect(straightenParams({ ...s, direction: "angle", angle: "400" })).toMatch(/-360 to 360/);
    expect(pointsHint({ ...s, next: "b", picked: 1 })).toBe("Click the other end of the edge, or type its coordinates.");
  });

  it("keeps the dialogs' state in the shape a track records", async () => {
    await connected();
    const v = await placed();
    const ok = (dialog: unknown) => eventShapeOk({ kind: "dialog", dialog, rev: 0, t: 0 } as never);
    for (const d of [newInsertCanvasDialog("plan.svg", true, false), newEditCanvasDialog(v), newCalibrateDialog(v), newStraightenDialog(v)]) expect(ok(d)).toBe(true);
    expect(ok({ ...newInsertCanvasDialog("plan.png", false, false), plane: "XW" })).toBe(false);
    expect(ok({ ...newStraightenDialog(v), direction: "diagonal" })).toBe(false);
    expect(ok({ ...newCalibrateDialog(v), a: [1, 2] })).toBe(false);
    expect(dialogFields(newInsertCanvasDialog("plan.png", false, false))).toContainEqual(["File", "plan.png"]);
  });
});

describe("textures and image bytes", () => {
  it("loads a texture once per key, frees it when no longer drawn, and frees one that arrives too late", async () => {
    const loads: string[] = [], freed: string[] = [];
    const pending = new Map<string, (t: string | null) => void>();
    let redraws = 0;
    const book = new TextureBook<string>(
      (key) => {
        loads.push(key);
        return new Promise((r) => pending.set(key, r));
      },
      (t) => freed.push(t),
      () => redraws++,
    );
    book.want(["a", "b"]);
    book.want(["a", "b"]);
    expect(loads).toEqual(["a", "b"]);
    expect(book.get("a")).toEqual({ state: "loading" });
    pending.get("a")!("tex-a");
    await Promise.resolve();
    expect(book.get("a")).toEqual({ state: "ready", texture: "tex-a" });
    expect(redraws).toBe(1);
    book.want(["b"]); // a goes: its texture is freed
    expect(freed).toEqual(["tex-a"]);
    book.want([]); // b goes while loading: freed when it arrives
    pending.get("b")!("tex-b");
    await Promise.resolve();
    expect(freed).toEqual(["tex-a", "tex-b"]);
    expect(book.keys()).toEqual([]);
    // A missing image stays missing until asked again.
    book.want(["gone"]);
    pending.get("gone")!(null);
    await Promise.resolve();
    expect(book.get("gone")).toEqual({ state: "missing" });
    book.retryMissing();
    book.want(["gone"]);
    expect(loads.filter((k) => k === "gone").length).toBe(2);
    book.clear();
    expect(book.keys()).toEqual([]);
  });

  it("fetches an asset's bytes once, and remembers a missing one until told to forget", async () => {
    let calls = 0;
    const cache = new AssetCache(async (name) => {
      calls++;
      return name === "here" ? new Uint8Array([1]) : null;
    });
    await Promise.all([cache.bytes("here"), cache.bytes("here")]);
    expect(await cache.bytes("here")).toEqual(new Uint8Array([1]));
    expect(cache.fetches).toBe(1);
    expect(await cache.bytes("gone")).toBeNull();
    expect(await cache.bytes("gone")).toBeNull();
    expect(cache.isMissing("gone")).toBe(true);
    expect(calls).toBe(2);
    cache.forgetMissing();
    await cache.bytes("gone");
    expect(calls).toBe(3);
  });

  it("asks the runtime for a canvas's image", async () => {
    await connected();
    const v = await placed();
    const before = canvasAssets.fetches;
    const bytes = await canvasAssets.bytes(v.asset);
    expect([...bytes!.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    await canvasAssets.bytes(v.asset);
    expect(canvasAssets.fetches).toBe(before + 1);
  });
});

// ---- rendered -------------------------------------------------------------------------------------------------------

let root: Root | null = null;
let host: HTMLElement | null = null;
const realRasterizer = svgRasterizer.draw;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  setFileIO(null);
  svgRasterizer.draw = realRasterizer;
  canvasDragCancel();
  useCanvasRename.setState({ id: null });
  document.body.innerHTML = "";
});

function standInPicker(name: string, bytes: Uint8Array): void {
  setFileIO({ pick: async () => ({ name, bytes }), save: async () => null, confirm: () => true });
}

function render(what: () => ReturnType<typeof createElement> = () => createElement(DialogDock)): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() => r.render(what()));
  return host;
}

/** Lets the runtime answer (its replies come on a later tick) until `ok` holds. */
async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 0)));
  if (!ok()) throw new Error(`timed out waiting for ${what}`);
}

const dialog = <T,>() => store().dialog as T | null;
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const said = () => store().messages.map((m) => m.text).join("\n");

describe("Insert Canvas", () => {
  it("places a picked PNG on XY with no sketch open: its asset, then canvas.insert, then the canvas selected", async () => {
    await connected();
    standInPicker("plan.png", png(400, 200));
    await start("canvas.insert");
    await until(() => dialog<InsertCanvasState>()?.kind === "insertCanvas", "the dialog");
    const el = render();
    expect(el.textContent).toContain("INSERT CANVAS");
    expect(el.querySelector('input[aria-label="Resolution"]')).toBeNull(); // a PNG is drawn as it is
    expect(button(el, "Sketch").disabled).toBe(true);
    await until(() => useCanvasGhost.getState().ghost !== null, "the ghost");
    expect(el.textContent).toContain("400 × 200 px · 100 × 50 mm");
    act(() => store().patchDialog({ width: "80", name: "Plan" }));
    await until(() => near(useCanvasGhost.getState().ghost!.corners[0], [-40, -20, 0]), "the ghost at 80 mm");
    act(() => button(el, "OK").click());
    await until(() => dialog() === null, "OK");
    const step = lastStep();
    expect(step.command).toBe("canvas.insert");
    expect(step.intent).toBe("Insert Canvas plan.png on the XY plane, 80 mm wide");
    expect(step.params).toMatchObject({ plane: "XY", width: 80, name: "Plan", path: expect.stringMatching(/^assets\/[0-9a-f]{64}\.png$/) });
    expect(canvases().map((c) => c.name)).toEqual(["Plan"]);
    expect(store().selection).toEqual([{ kind: "canvas", id: canvases()[0]!.id }]);
    expect(useCanvasGhost.getState().ghost).toBeNull();
    expect(useInsertCanvasSource.getState().bytes).toBeNull();
  });

  it("draws an SVG at the typed resolution and frames it in the open sketch", async () => {
    await sketchOnXY();
    const sides: number[] = [];
    svgRasterizer.draw = async (_bytes, opts) => {
      sides.push(opts?.side ?? 0);
      return { ok: true, png: png(opts!.side!, opts!.side! / 2), pixels: [opts!.side!, opts!.side! / 2] };
    };
    standInPicker("plan.svg", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>'));
    await start("canvas.insert");
    await until(() => dialog<InsertCanvasState>()?.kind === "insertCanvas", "the dialog");
    expect(dialog<InsertCanvasState>()).toMatchObject({ svg: true, plane: "sketch" });
    const el = render();
    await until(() => useInsertCanvasSource.getState().image?.state === "ready", "the drawn SVG");
    expect(sides).toEqual([1024]);
    act(() => store().patchDialog({ resolution: "512", frame: true }));
    await until(() => sides.length === 2, "the redraw");
    expect(sides[1]).toBe(512);
    await until(() => !button(el, "OK").disabled, "OK");
    act(() => button(el, "OK").click());
    await until(() => dialog() === null, "OK");
    const step = store().snapshot!.steps.find((s) => s.command === "canvas.insert")!;
    expect(step.params).toMatchObject({ plane: { origin: [0, 0, 0] } });
    // `frame: "auto"` on the sketch's plane: the rectangle is drawn in the open sketch and the image follows it.
    expect(canvases()[0]!.anchor).not.toBeNull();
    expect(canvases()[0]!.pixels).toEqual([512, 256]);
  });

  it("refuses a file that is no image, and leaves the design as it was when cancelled", async () => {
    const rt = await connected();
    standInPicker("notes.txt", new TextEncoder().encode("hello"));
    await start("canvas.insert");
    expect(dialog()).toBeNull();
    expect(said()).toContain("Insert Canvas: notes.txt");
    standInPicker("plan.png", png(40, 20));
    await start("canvas.insert");
    await until(() => dialog() !== null, "the dialog");
    const el = render();
    const revision = rt.ops.getState().revision;
    act(() => button(el, "Cancel").click());
    expect(dialog()).toBeNull();
    expect(rt.ops.getState().revision).toBe(revision);
    expect(useInsertCanvasSource.getState().bytes).toBeNull();
  });
});

describe("Edit, Calibrate and Straighten", () => {
  it("edits a canvas from its dialog as one step, and refuses to open on a locked one", async () => {
    await connected();
    const v = await placed();
    editCanvas(v.id);
    expect(dialog<EditCanvasState>()).toMatchObject({ kind: "editCanvas", canvas: v.id, width: "100" });
    const el = render();
    act(() => store().patchDialog({ width: "60", opacity: "1" }));
    await until(() => near(useCanvasGhost.getState().ghost?.corners[0] ?? [], [-30, -15, 0]), "the preview");
    act(() => button(el, "OK").click());
    await until(() => dialog() === null, "OK");
    expect(lastStep()).toMatchObject({ command: "canvas.edit", params: { canvas: v.id, width: 60, opacity: 1 } });
    await setCanvasesLocked([v.id], true);
    editCanvas(v.id);
    expect(dialog()).toBeNull();
    expect(said()).toContain(`Edit Canvas: ${LOCKED_TIP}`);
  });

  it("calibrates from two clicks on the image and a typed distance", async () => {
    await connected();
    const v = await placed();
    pickCanvasPoints("canvas.calibrate", v.id);
    const el = render();
    expect(el.textContent).toContain("Click the image for Point A");
    expect(canvasPointsClick(px([-40, 0, 0]).x, px([-40, 0, 0]).y)).toBe(true);
    expect(canvasPointsClick(px([10, 0, 0]).x, px([10, 0, 0]).y)).toBe(true);
    const d = dialog<CalibrateCanvasState>()!;
    expect(near(d.a.map(Number), [-40, 0], 1e-3) && near(d.b.map(Number), [10, 0], 1e-3)).toBe(true);
    act(() => store().patchDialog({ a: ["-40", "0"], b: ["10", "0"], distance: "100" }));
    await until(() => !button(el, "Calibrate").disabled, "Calibrate");
    act(() => button(el, "Calibrate").click());
    await until(() => dialog() === null, "Calibrate");
    expect(lastStep()).toMatchObject({ command: "canvas.calibrate", params: { canvas: v.id, a: [-40, 0], b: [10, 0], distance: 100 }, intent: `calibrate ${v.name}: A to B is 100 mm` });
    expect(canvasById(v.id)!.width).toBeCloseTo(200);
  });

  it("says where to click when a click misses the image, and straightens to vertical", async () => {
    await connected();
    const v = await placed();
    pickCanvasPoints("canvas.straighten", v.id);
    const el = render();
    const far = px([0, 200, 0]);
    canvasPointsClick(far.x, far.y);
    expect(said()).toContain(`Click on ${v.name}'s image`);
    expect(dialog<StraightenCanvasState>()!.picked).toBe(0);
    act(() => store().patchDialog({ a: ["0", "-20"], b: ["5", "20"], direction: "vertical" }));
    await until(() => !button(el, "Straighten").disabled, "Straighten");
    act(() => button(el, "Straighten").click());
    await until(() => dialog() === null, "Straighten");
    expect(lastStep()).toMatchObject({ command: "canvas.straighten", params: { a: [0, -20], b: [5, 20], angle: 90 }, intent: `straighten ${v.name}: A to B vertical` });
    expect(canvasById(v.id)!.angle).not.toBe(0);
  });

  it("refuses the point tools on a canvas that follows a sketch", async () => {
    await sketchOnXY();
    const v = await placed({ frame: "auto" });
    expect(v.anchor).not.toBeNull();
    pickCanvasPoints("canvas.calibrate", v.id);
    expect(dialog()).toBeNull();
    expect(said()).toContain("Calibrate: The canvas follows points of a sketch");
    expect(canvasMenuItems(v).find((i) => i !== "sep" && "label" in i && i.label === "Straighten")).toMatchObject({ disabled: expect.stringContaining("follows points") });
  });
});

describe("dragging a canvas", () => {
  it("drags a selected canvas on its plane: a ghost while it moves, canvas.edit center on release", async () => {
    await connected();
    const v = await placed();
    const from = px([0, 0, 0]), to = px([10, 5, 0]);
    expect(canvasDragPress(from.x, from.y)).toBe(false); // not selected yet: a click selects it
    store().select({ kind: "canvas", id: v.id });
    expect(canvasDragPress(from.x, from.y)).toBe(true);
    canvasDragMove(to.x, to.y);
    expect(near(useCanvasGhost.getState().ghost!.corners[0], [-40, -20, 0], 0.05)).toBe(true);
    await act(() => canvasDragRelease());
    const step = lastStep();
    expect(step.command).toBe("canvas.edit");
    expect(near(step.params["center"] as number[], [10, 5], 0.05)).toBe(true);
    expect(step.intent).toMatch(new RegExp(`^move ${v.name} to \\(`));
    expect(useCanvasGhost.getState().ghost).toBeNull();
  });

  it("leaves a locked canvas where it is and says why, and Esc drops a drag", async () => {
    await connected();
    const v = await placed();
    store().select({ kind: "canvas", id: v.id });
    const from = px([0, 0, 0]), to = px([10, 5, 0]);
    canvasDragPress(from.x, from.y);
    canvasDragMove(to.x, to.y);
    expect(canvasDragCancel()).toBe(true);
    expect(useCanvasGhost.getState().ghost).toBeNull();
    await setCanvasesLocked([v.id], true);
    const steps = store().snapshot!.steps.length;
    canvasDragPress(from.x, from.y);
    canvasDragMove(to.x, to.y);
    canvasDragMove(to.x + 3, to.y);
    await canvasDragRelease();
    expect(store().snapshot!.steps.length).toBe(steps);
    expect(said().split(LOCKED_TIP).length).toBe(2); // said once
  });
});

describe("the steps with no dialog, and the browser's canvas rows", () => {
  it("shows, hides, locks, renames, frames and deletes, a locked canvas kept", async () => {
    await connected();
    const a = await placed(), b = await placed();
    await setCanvasVisible(a.id, false);
    expect(lastStep()).toMatchObject({ command: "canvas.edit", params: { canvas: a.id, visible: false }, intent: `hide ${a.name}` });
    await renameCanvas(a.id, " Plan ");
    expect(canvasById(a.id)!.name).toBe("Plan");
    await renameCanvas(a.id, "  ");
    expect(canvasById(a.id)!.name).toBe("Plan");
    await setCanvasesLocked([a.id, b.id], true);
    expect(canvases().every((c) => c.locked)).toBe(true);
    await mutated({ op: "undo" }, "undo"); // one step for both
    expect(canvases().some((c) => c.locked)).toBe(false);
    await mutated({ op: "redo" }, "redo");
    await setCanvasesLocked([b.id], false);
    await frameCanvas(b.id);
    expect(canvasById(b.id)!.anchor).not.toBeNull();
    await deleteCanvases([a.id, b.id]);
    expect(canvases().map((c) => c.id)).toEqual([a.id]);
    await deleteCanvases([a.id]);
    expect(said()).toContain(`Delete: ${LOCKED_TIP}`);
  });

  it("lists canvases in a folder with an eye, a lock badge, a context menu in upstream's order, and rename in place", async () => {
    await connected();
    const v = await placed();
    const el = render(() => createElement(Browser));
    const row = () => [...el.querySelectorAll(".brow")].find((r) => r.textContent?.includes(canvasById(v.id)!.name)) as HTMLElement;
    expect(el.textContent).toContain("Canvases");
    expect(row()).toBeTruthy();
    act(() => (row().querySelector(".eye") as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
    await until(() => canvasById(v.id)!.visible === false, "hidden");
    expect(row().classList.contains("dim")).toBe(true);
    await act(() => setCanvasesLocked([v.id], true));
    expect(row().querySelector('[aria-label="locked"]')).not.toBeNull();
    act(() => row().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 })));
    const rows = [...document.querySelectorAll(".menu .row")] as HTMLElement[];
    const label = (r: HTMLElement) => r.textContent!.replace(/(Del|F2|V)$/, "").trim();
    expect(rows.map(label)).toEqual(["Edit Canvas", "Calibrate", "Straighten", "Frame Sketch", "Canvas to Sketch", "Trace Region...", "Vectorize with Unlimited-SVG...", "Delete", "Rename", "Unlock", "Show"]);
    // Locked: everything that moves or removes it is greyed; tracing or vectorizing it is not (upstream's
    // canvas_items; NuoCAD adds Vectorize, P6).
    expect(rows.filter((r) => r.classList.contains("disabled")).map(label)).toEqual(["Edit Canvas", "Calibrate", "Straighten", "Frame Sketch", "Delete"]);
    expect(store().selection).toEqual([{ kind: "canvas", id: v.id }]);
    act(() => rows.find((r) => label(r) === "Rename")!.click());
    expect(document.querySelector(".menu")).toBeNull();
    const field = el.querySelector('input[aria-label="Canvas name"]') as HTMLInputElement;
    expect(field.value).toBe(v.name);
    field.value = "Ground floor";
    act(() => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await until(() => canvasById(v.id)!.name === "Ground floor", "the rename");
    expect(el.querySelector('input[aria-label="Canvas name"]')).toBeNull();
  });
});

describe("Canvas to Sketch and Trace Region (P5)", () => {
  /** upstream's shapes() picture as a canvas: 100 mm wide, centred at [10, 5] (half a millimetre a pixel). */
  async function drawing(): Promise<CanvasView> {
    const added = await store().addAsset(shapes());
    if (!added.ok) throw new Error(added.error.what);
    const r = await mutated({ op: "execute", id: "canvas.insert", params: { path: added.value.asset, plane: "XY", width: 100, center: [10, 5], name: "Shapes" } }, "a drawing");
    return canvasById(r.canvas!)!;
  }
  const at = (x: number, y: number): Vec3 => [10 + x * 0.5 - 50, 5 + 25 - y * 0.5, 0];

  // Value: protects=the dialog's picks and params are what canvas.to_sketch takes; fails_when=Ctrl+click replaces, a
  // plain click adds, or the 64-point cap is not kept; why_new=the dialog is NuoCAD's; seam=dialogs/canvas.ts;
  // no_claim=the tracer (canvas-trace.test.ts).
  it("picks one shape with a click and more with Ctrl+click, at most 64, and sends them with the tolerance", () => {
    const d0: TraceCanvasState = { kind: "traceCanvas", canvas: "c", points: [], tolerance: "20" };
    expect(traceParams(d0)).toContain("click the shape");
    expect(traceHint(d0)).toContain("Click the shape");
    const one = { ...d0, ...takeTracePoint(d0, [1, 2], true)! };
    expect(one.points).toEqual([[1, 2]]);
    const two = { ...one, ...takeTracePoint(one, [3, 4], true)! };
    expect(two.points).toEqual([[1, 2], [3, 4]]);
    expect({ ...two, ...takeTracePoint(two, [5, 6], false)! }.points).toEqual([[5, 6]]);
    expect(traceParams(two)).toEqual({ canvas: "c", at: [[1, 2], [3, 4]], tolerance: 20 });
    expect(traceParams({ ...two, tolerance: "101" })).toContain("0 to 100");
    expect(traceHint(two)).toContain("2 shapes picked");
    const full = { ...d0, points: Array.from({ length: 64 }, (_, i) => [i, 0] as const) };
    expect(takeTracePoint(full, [0, 1], true)).toBeNull();
    // The shape a track records, and what a replay lists for it.
    const ok = (dialog: unknown) => eventShapeOk({ kind: "dialog", dialog, rev: 0, t: 0 } as never);
    expect(ok(two)).toBe(true);
    expect(ok({ ...two, points: [[1, "2"]] })).toBe(false);
    expect(dialogFields(two)).toEqual([["Shapes", "(1, 2) (3, 4)"], ["Tolerance", "20"]]);
  });

  it("traces the whole canvas from its menu as one step, and refuses while a sketch is open", async () => {
    await connected();
    const v = await drawing();
    const item = canvasMenuItems(v).flatMap((i) => (typeof i === "object" && "label" in i && i.label === "Canvas to Sketch" ? [i] : []))[0];
    expect(item).toBeTruthy();
    expect(item!.disabled).toBeFalsy();
    await act(() => traceCanvas(v.id));
    expect(lastStep()).toMatchObject({ command: "sketch.finish" });
    expect(store().snapshot!.steps.some((x) => x.command === "canvas.to_sketch")).toBe(true);
    expect(store().snapshot!.sketches).toHaveLength(1);
    await act(() => store().mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch"));
    await act(() => traceCanvas(v.id));
    expect(said()).toContain("Canvas to Sketch: finish the sketch being edited first");
  });

  it("traces the shapes clicked: the preview shows their outlines, Trace lands them", async () => {
    await connected();
    const v = await drawing();
    traceRegion(v.id);
    const el = render();
    expect(el.textContent).toContain("Click the shape to trace");
    // A click off the image is refused with where to click; the disc, then Ctrl+click the square.
    const off = px([200, 200, 0]);
    expect(canvasPointsClick(off.x, off.y)).toBe(true);
    expect(said()).toContain("Click on Shapes's image");
    const disc = px(at(75, 50)), square = px(at(150, 50));
    act(() => void canvasPointsClick(disc.x, disc.y));
    act(() => void canvasPointsClick(square.x, square.y, true));
    expect(dialog<TraceCanvasState>()!.points).toHaveLength(2);
    await until(() => useTracePreview.getState().preview.state === "ready", "the preview");
    expect(useTracePreview.getState().preview).toMatchObject({ state: "ready", outlines: 2, holes: 0 });
    expect(el.textContent).toContain("2 outlines");
    await until(() => !button(el, "Trace").disabled, "Trace");
    act(() => button(el, "Trace").click());
    await until(() => dialog() === null, "Trace");
    const step = store().snapshot!.steps.find((x) => x.command === "canvas.to_sketch")!;
    expect(step.params).toMatchObject({ canvas: v.id, tolerance: 20 });
    expect((step.params["at"] as number[][]).length).toBe(2);
    expect(useTracePreview.getState().preview.state).toBe("none");
  });

  it("previews the core's refusal: a tolerance that takes the whole picture", async () => {
    await connected();
    const v = await drawing();
    traceRegion(v.id);
    const el = render();
    const disc = px(at(75, 50));
    act(() => void canvasPointsClick(disc.x, disc.y));
    act(() => store().patchDialog({ tolerance: "100" } as Partial<TraceCanvasState>));
    await until(() => useTracePreview.getState().preview.state === "error", "the refusal");
    expect(el.textContent).toContain("whole picture");
    expect(button(el, "Trace").disabled).toBe(true);
  });
});
