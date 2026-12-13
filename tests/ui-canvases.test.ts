// @vitest-environment happy-dom
// Canvases in the app (docs/plans/2026-12-13-plan-scans.md, P4; upstream ui-egui browser.rs, browser_canvas.rs and
// sketch_tools.rs at 54dafd856a4c): the pure parts first (previews by the core's own transitions, rays onto a canvas,
// drags, snaps, where a click places an image, the dialogs' params, the texture and asset books), then the dialogs and
// the viewport's picks over an in-process runtime: Insert Canvas from a stand-in file picker placed by a click on a
// plane, a body face or the sketch's plane (a PNG, and an SVG drawn by a stand-in rasteriser), the live Edit card and
// its one step on closing, Calibrate and Straighten, Canvas to Sketch and Trace Region (P5), a drag on the canvas's
// plane, the refusals of a locked canvas, Delete through selection.delete, the browser's rows and context menu, and the
// steps that need no dialog.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { Vec3 } from "../src/kernel/types";
import type { CanvasView } from "../src/ops/canvas";
import { start } from "../src/ui/actions";
import { canvasAssets, canvasById, canvasMenuItems, deleteCanvases, editCanvas, frameCanvas, pickCanvasPoints, placeCanvas, renameCanvas, setCanvasesLocked, setCanvasVisible, traceCanvas, traceRegion, useCanvasRename } from "../src/ui/canvasActions";
import { useTracePreview } from "../src/ui/canvasTracePreview";
import { shapes } from "./image-fixtures";
import { AssetCache, canvasHit, draggedCenter, imageUv, LOCKED_TIP, placementRefusal, pointsOnPlane, previewStep, roundTo, snapNear, stateOf, TextureBook, useCanvasGhost, type Ray3 } from "../src/ui/canvases";
import {
  calibrateParams,
  editCanvasCalls,
  editCanvasIntent,
  insertCanvasIntent,
  insertCanvasParams,
  placeOnFace,
  placeOnPlane,
  placeOnSketch,
  placementGhost,
  useCanvasPlacement,
  type PlacementTarget,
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
import { prefs, setPref } from "../src/ui/prefs";
import { useStore } from "../src/ui/store";
import { flatFaceNormal } from "../src/ui/viewport/pick";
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
  it("places where the click is: an origin plane not seen edge-on, a flat face by its role, or the open sketch's plane", () => {
    // Upstream's defaults: 100 mm wide, half opaque, centred on the point clicked; frame only when asked.
    const xy = placeOnPlane("XY", [10, 5, 0], [0, 0, -1]);
    expect(xy).toMatchObject({ plane: "XY", at: [10, 5, 0], label: "the XY plane" });
    expect(insertCanvasParams(xy as Extract<PlacementTarget, { plane: unknown }>, false, false)).toEqual({ plane: "XY", at: [10, 5, 0] });
    expect(insertCanvasParams(xy as Extract<PlacementTarget, { plane: unknown }>, true, false)).toMatchObject({ frame: true });
    expect(insertCanvasParams(xy as Extract<PlacementTarget, { plane: unknown }>, true, true)).toMatchObject({ frame: "auto" });
    // Seen edge-on (|n·ray| ≤ 0.2 |ray|, #4717): no image goes on it out of sight.
    expect(placeOnPlane("XY", [10, 5, 0], [1, 0, -0.1])).toEqual({ refused: expect.stringContaining("edge-on") });
    const ghost = placementGhost(xy, { state: "ready", bytes: new Uint8Array(), format: "png", pixels: [200, 100], key: "local:x", side: null })!;
    expect(ghost).toMatchObject({ image: "local:x", opacity: 0.5 });
    expect(near(ghost.corners[0], [-40, -20, 0]) && near(ghost.corners[2], [60, 30, 0])).toBe(true);
    // A face: its step and role, as Create Sketch sends them; refused without a role or when curved.
    const top = placeOnFace({ step: "e1", role: "top" }, "Body1 · face 1 (top)", [0, 0, 1], [20, 15, 10]);
    expect(top).toMatchObject({ plane: { face: { step: "e1", role: "top" } }, at: [20, 15, 10] });
    expect(placementGhost(top, { state: "ready", bytes: new Uint8Array(), format: "png", pixels: [200, 100], key: "k", side: null })!.corners.every((c) => Math.abs(c[2] - 10) < 1e-9)).toBe(true);
    expect(placeOnFace(null, "", [0, 0, 1], [0, 0, 0])).toEqual({ refused: expect.stringContaining("no stable reference") });
    expect(placeOnFace({ step: "e1", role: "side:a1" }, "", null, [0, 0, 0])).toEqual({ refused: expect.stringContaining("curved") });
    const sketchFrame = { origin: [0, 0, 5] as Vec3, xDir: [1, 0, 0] as Vec3, yDir: [0, 1, 0] as Vec3, normal: [0, 0, 1] as Vec3 };
    expect(placeOnSketch(sketchFrame, [1, 2, 5])).toMatchObject({ plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] }, label: "the sketch's plane" });
    expect(insertCanvasIntent("plan.png", "the XY plane")).toBe("Insert Canvas plan.png on the XY plane");
    expect(parseOpacity("50 %")).toBe(0.5);
  });

  it("reads a face's normal from the drawn mesh only when the face is flat", () => {
    // Two triangles of one face: their vertex normals agree (flat), or bend (a curved face: no canvas goes on it).
    const mesh = (bend: number) => ({
      purpose: "display" as const,
      positions: new Float32Array(12),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, bend, 1, 0, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      faces: [{ start: 0, count: 6, center: [0, 0, 0] as Vec3 }],
      lines: new Float32Array(),
      edges: [],
    });
    expect(flatFaceNormal(mesh(0), 0)).toEqual([0, 0, 1]);
    expect(flatFaceNormal(mesh(0.3), 0)).toBeNull();
    expect(flatFaceNormal(mesh(0), 1)).toBeNull(); // no such face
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
    expect(ok({ ...newInsertCanvasDialog("plan.png", false, false), frame: "yes" })).toBe(false);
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
  it("places a picked PNG with one click: its asset, then canvas.insert {path, plane, at}, the canvas selected, the Edit card open", async () => {
    await connected();
    standInPicker("plan.png", png(400, 200));
    await start("canvas.insert");
    await until(() => dialog<InsertCanvasState>()?.kind === "insertCanvas", "the card");
    const el = render();
    expect(el.textContent).toContain("INSERT CANVAS");
    expect(el.textContent).toContain("Click a plane or face to place the canvas");
    expect(el.querySelector('input[aria-label="Resolution"]')).toBeNull(); // a PNG is drawn as it is
    expect(button(el, "OK")).toBeUndefined(); // the click places it
    await until(() => useInsertCanvasSource.getState().image?.state === "ready", "the image");
    expect(el.textContent).toContain("400 × 200 px · 100 × 50 mm");
    // The pointer over XY: the image is drawn where the click would place it.
    const target = placeOnPlane("XY", [10, 5, 0], [0, 0, -1]);
    act(() => useCanvasPlacement.setState({ target }));
    await until(() => near(useCanvasGhost.getState().ghost?.corners[0] ?? [], [-40, -20, 0]), "the image under the pointer");
    expect(el.textContent).toContain("Click to place it on the XY plane");
    await act(() => placeCanvas(target));
    await until(() => dialog<EditCanvasState>()?.kind === "editCanvas", "the Edit card");
    const step = lastStep();
    expect(step.command).toBe("canvas.insert");
    expect(step.intent).toBe("Insert Canvas plan.png on the XY plane");
    expect(step.params).toEqual({ plane: "XY", at: [10, 5, 0], name: "Canvas1", path: expect.stringMatching(/^assets\/[0-9a-f]{64}\.png$/) });
    const c = canvases()[0]!;
    expect(c).toMatchObject({ name: "Canvas1", center: [10, 5], width: 100, opacity: 0.5 });
    expect(store().selection).toEqual([{ kind: "canvas", id: c.id }]);
    expect(dialog<EditCanvasState>()).toMatchObject({ canvas: c.id });
    expect(useInsertCanvasSource.getState().bytes).toBeNull();
    expect(useCanvasPlacement.getState().target).toBeNull();
  });

  it("places on a body's top face by its role, and the canvas follows the face when the body changes", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "a rectangle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const block = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "Block")).feature;
    const body = store().snapshot!.bodies.find((b) => b.name === "Block")!;
    const top = body.faces.findIndex((f) => f.ref?.role === "top");
    // The face's normal from the mesh the viewport draws: flat, facing up.
    const mesh = store().meshes.get(body.meshId)!;
    expect(flatFaceNormal(mesh, top)).toEqual([0, 0, 1]);
    standInPicker("plan.png", png(200, 100));
    await start("canvas.insert");
    await until(() => useInsertCanvasSource.getState().image === null && dialog() !== null, "the card");
    render();
    await until(() => useInsertCanvasSource.getState().image?.state === "ready", "the image");
    await act(() => placeCanvas(placeOnFace({ step: block, role: "top" }, "Block · face (top)", [0, 0, 1], [20, 15, 10])));
    await until(() => canvases().length === 1, "the canvas");
    expect(lastStep().params).toMatchObject({ plane: { face: { step: block, role: "top" } }, at: [20, 15, 10] });
    expect(canvases()[0]!.corners.map((k) => k[2])).toEqual([10, 10, 10, 10]);
    act(() => store().openDialog(null));
    await mutated({ op: "amend", stepId: block, params: { distance: 14 } }, "taller");
    expect(canvases()[0]!.corners.map((k) => k[2])).toEqual([14, 14, 14, 14]);
  });

  it("frames an SVG drawn at the typed resolution in the open sketch, keeping the choice for the next image", async () => {
    await sketchOnXY();
    setPref("frame_images_in_sketch", false);
    const sides: number[] = [];
    svgRasterizer.draw = async (_bytes, opts) => {
      sides.push(opts?.side ?? 0);
      return { ok: true, png: png(opts!.side!, opts!.side! / 2), pixels: [opts!.side!, opts!.side! / 2] };
    };
    standInPicker("plan.svg", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"/>'));
    await start("canvas.insert");
    await until(() => dialog<InsertCanvasState>()?.kind === "insertCanvas", "the card");
    expect(dialog<InsertCanvasState>()).toMatchObject({ svg: true, frame: false });
    const el = render();
    await until(() => useInsertCanvasSource.getState().image?.state === "ready", "the drawn SVG");
    expect(sides).toEqual([1024]);
    act(() => store().patchDialog({ resolution: "512" }));
    act(() => (el.querySelector('input[aria-label="Frame in sketch"]') as HTMLInputElement).click());
    expect(prefs().frame_images_in_sketch).toBe(true);
    await until(() => sides.length === 2 && useInsertCanvasSource.getState().image?.state === "ready", "the redraw");
    expect(sides[1]).toBe(512);
    const sk = store().snapshot!.sketches[0]!;
    // Empty space while sketching: the sketch's plane.
    await act(() => placeCanvas(placeOnSketch(sk.frame, [0, 0, 0])));
    await until(() => dialog() === null && canvases().length === 1, "the placement");
    const step = store().snapshot!.steps.find((s) => s.command === "canvas.insert")!;
    expect(step.params).toMatchObject({ plane: { origin: [0, 0, 0] } });
    // `frame: "auto"` on the sketch's plane: the rectangle is drawn in the open sketch and the image follows it, so no
    // Edit card opens (upstream).
    expect(canvases()[0]!.anchor).not.toBeNull();
    expect(canvases()[0]!.pixels).toEqual([512, 256]);
    standInPicker("plan.png", png(40, 20));
    await start("canvas.insert");
    await until(() => dialog() !== null, "the next card");
    expect(dialog<InsertCanvasState>()!.frame).toBe(true);
    act(() => store().openDialog(null));
    setPref("frame_images_in_sketch", false);
  });

  it("refuses a file that is no image, says why a click cannot place it, and leaves the design as it was when cancelled", async () => {
    const rt = await connected();
    standInPicker("notes.txt", new TextEncoder().encode("hello"));
    await start("canvas.insert");
    expect(dialog()).toBeNull();
    expect(said()).toContain("Insert Canvas: notes.txt");
    standInPicker("plan.png", png(40, 20));
    await start("canvas.insert");
    await until(() => dialog() !== null, "the card");
    const el = render();
    const revision = rt.ops.getState().revision;
    await act(() => placeCanvas(placeOnPlane("XY", [0, 0, 0], [1, 0, 0])));
    expect(said()).toContain("Insert Canvas: the XY plane is seen edge-on");
    expect(dialog()).not.toBeNull();
    act(() => button(el, "Cancel").click());
    expect(dialog()).toBeNull();
    expect(rt.ops.getState().revision).toBe(revision);
    expect(useInsertCanvasSource.getState().bytes).toBeNull();
  });
});

describe("Edit, Calibrate and Straighten", () => {
  it("shows each change of the Edit card at once and lands them as one step when it closes; refuses a locked canvas", async () => {
    const rt = await connected();
    const v = await placed();
    editCanvas(v.id);
    expect(dialog<EditCanvasState>()).toMatchObject({ kind: "editCanvas", canvas: v.id, width: "100" });
    const el = render();
    expect(button(el, "OK")).toBeUndefined();
    const revision = rt.ops.getState().revision;
    act(() => store().patchDialog({ width: "60" }));
    await until(() => near(useCanvasGhost.getState().ghost?.corners[0] ?? [], [-30, -15, 0]), "the live preview");
    const slider = el.querySelector('input[aria-label="Opacity slider"]') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "1");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(dialog<EditCanvasState>()!.opacity).toBe("1");
    act(() => store().patchDialog({ angle: "15" }));
    expect(rt.ops.getState().revision).toBe(revision); // nothing landed while the card is open
    act(() => button(el, "Close").click());
    await until(() => rt.ops.getState().revision === revision + 1, "the card's one step");
    expect(lastStep()).toMatchObject({ command: "canvas.edit", params: { canvas: v.id, width: 60, opacity: 1, angle: 15 }, intent: `Edit Canvas ${v.name}: set width, set angle, set opacity` });
    // One undo takes the whole opening back.
    await mutated({ op: "undo" }, "undo");
    expect(canvasById(v.id)).toMatchObject({ width: 100, opacity: 0.5, angle: 0 });
    // Closing with no change lands nothing; Esc closes the same way.
    editCanvas(v.id);
    const now = rt.ops.getState().revision;
    act(() => store().openDialog(null));
    await until(() => !store().busy, "idle");
    expect(rt.ops.getState().revision).toBe(now);
    await setCanvasesLocked([v.id], true);
    editCanvas(v.id);
    expect(dialog()).toBeNull();
    expect(said()).toContain(`Edit Canvas: ${LOCKED_TIP}`);
  });

  it("drops the card's changes on Undo instead of undoing a step, and lands them when another dialog opens", async () => {
    const rt = await connected();
    const v = await placed();
    editCanvas(v.id);
    render();
    act(() => store().patchDialog({ width: "70" }));
    const revision = rt.ops.getState().revision;
    await act(() => start("edit.undo"));
    expect(rt.ops.getState().revision).toBe(revision);
    expect(dialog<EditCanvasState>()).toMatchObject({ width: "100" });
    expect(said()).toContain(`Edit Canvas ${v.name}: changes dropped`);
    act(() => store().patchDialog({ x: "12" }));
    act(() => pickCanvasPoints("canvas.calibrate", v.id));
    await until(() => rt.ops.getState().revision === revision + 1, "the card's step");
    expect(lastStep()).toMatchObject({ command: "canvas.edit", params: { canvas: v.id, center: [12, 0] } });
    expect(dialog()).toMatchObject({ kind: "calibrateCanvas" });
  });

  it("frames the canvas at once when Follow is ticked, with the changes so far, and shows Edit Sketch while it follows", async () => {
    await connected();
    const v = await placed();
    editCanvas(v.id);
    const el = render();
    act(() => store().patchDialog({ width: "80" }));
    act(() => (el.querySelector('input[aria-label="Follow a frame"]') as HTMLInputElement).click());
    await until(() => canvasById(v.id)!.anchor !== null, "the frame");
    const step = lastStep();
    expect(step.intent).toBe(`Edit Canvas ${v.name}: set width, frame it in a sketch`);
    expect(canvasById(v.id)!.width).toBeCloseTo(80);
    expect(dialog<EditCanvasState>()).toMatchObject({ follow: true, width: "80" });
    await until(() => button(el, "Edit Sketch") !== undefined, "Edit Sketch");
    expect(el.querySelector('input[aria-label="Center X"]')).toBeNull();
    // One undo takes the frame and the width back together.
    act(() => store().openDialog(null));
    await mutated({ op: "undo" }, "undo");
    expect(canvasById(v.id)).toMatchObject({ width: 100, anchor: null });
  });

  it("moves the card's Center fields when its canvas is dragged in the view, landing with the card", async () => {
    const rt = await connected();
    const v = await placed();
    editCanvas(v.id);
    render();
    const from = px([0, 0, 0]), to = px([10, 5, 0]);
    expect(canvasDragPress(from.x, from.y)).toBe(true); // the card's canvas, selected or not
    canvasDragMove(to.x, to.y);
    expect(near(useCanvasGhost.getState().ghost!.corners[0], [-40, -20, 0], 0.05)).toBe(true);
    const revision = rt.ops.getState().revision;
    await act(() => canvasDragRelease());
    expect(rt.ops.getState().revision).toBe(revision);
    const d = dialog<EditCanvasState>()!;
    expect(near([Number(d.x), Number(d.y)], [10, 5], 0.05)).toBe(true);
    act(() => store().openDialog(null));
    await until(() => rt.ops.getState().revision === revision + 1, "the card's step");
    expect(near(canvasById(v.id)!.center, [Number(d.x), Number(d.y)])).toBe(true);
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
    // Delete sends selection.delete with both, as upstream's delete.rs: the locked one stays, and the status says why.
    await deleteCanvases([a.id, b.id]);
    expect(canvases().map((c) => c.id)).toEqual([a.id]);
    expect(lastStep()).toMatchObject({ command: "canvas.delete", params: { canvas: b.id } });
    expect(said()).toContain(`deleted ${b.name}; Plan is locked; unlock it first`);
    await deleteCanvases([a.id]);
    expect(said()).toContain("Plan is locked; unlock it first");
    expect(canvases().map((c) => c.id)).toEqual([a.id]);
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
