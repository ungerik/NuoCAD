// @vitest-environment happy-dom
// The Insert SVG dialog (src/ui/dialogs/insertSvg.ts and InsertSvgDialog.tsx; upstream ui-egui
// dialogs_insert_drawing.rs at 54dafd856a4c): its state, the params it sends and the checks it makes before OK, then the
// dialog rendered over an in-process runtime: opened from SKETCH › INSERT › Insert SVG with a stand-in file picker,
// filtered, previewed, and applied as one undo step (with no sketch open the insert makes its own), or cancelled; and the
// same dialog for a DXF (SKETCH › INSERT › Insert DXF): no Resolution or Size from row, the DXF filter, insert_dxf.

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { gzipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { start } from "../src/ui/actions";
import { DialogDock } from "../src/ui/dialogs/Dialogs";
import {
  afterMeasure,
  checkInsert,
  decodeSvgBytes,
  dialogName,
  insertCall,
  insertIntent,
  insertParams,
  LIMIT_FIX,
  newInsertDxfDialog,
  newInsertSvgDialog,
  placeCheck,
  planUnplaced,
  scaleForSize,
  sizeText,
  useInsertGhost,
  useInsertSvgSource,
  type InsertSvgState,
  type Measure,
} from "../src/ui/dialogs/insertSvg";
import { setFileIO, type FileIO } from "../src/ui/file";
import { useStore } from "../src/ui/store";
import { eventShapeOk, dialogFields, dialogTitle } from "../src/ui/track";
import { MAX_ENTITIES } from "../src/sketch/model.js";
import { readDxfDrawing } from "../src/sketch/dxfRead";
import { dxf, PLAN_DXF } from "./dxf-fixtures";
import { readSvgDrawing } from "../src/sketch/svg";
import { connected, sketchOnXY } from "./ui-support";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PLAN = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
  <g id="walls"><rect x="5" y="5" width="90" height="40" stroke="black" fill="none"/></g>
  <g id="notes"><line id="red" x1="10" y1="10" x2="60" y2="10" stroke="red"/><text x="20" y="30">Hi</text></g>
</svg>`;

const measureOf = (text: string, bounds: Partial<NonNullable<Measure["bounds"]>> = {}): Measure => ({
  text,
  dpi: 96,
  bounds: { min: [0, 0], max: [100, 50], width: 100, height: 50, edges: 5, ...bounds } as NonNullable<Measure["bounds"]>,
  error: null,
});

describe("the Insert SVG dialog's state", () => {
  it("opens at upstream's defaults, its file kept out of the state a track records", () => {
    const d = newInsertSvgDialog("plan.svg", PLAN);
    expect(d).toMatchObject({ kind: "insertSvg", file: "plan.svg", plane: "XY", align: "center", x: "0", y: "0", dpi: "96", scale: "1", angle: "0", auto: null, sizeFrom: "geometry", tolerance: "", fixed: false });
    expect(JSON.stringify(d)).not.toContain("<svg");
    expect(useInsertSvgSource.getState().source?.text).toBe(PLAN);
    expect(useInsertSvgSource.getState().source?.classified.units.length).toBe(3);
    expect(eventShapeOk({ kind: "dialog", dialog: d, rev: 0, t: 0 })).toBe(true);
    expect(eventShapeOk({ kind: "dialog", dialog: { ...d, align: "left" }, rev: 0, t: 0 } as never)).toBe(false);
    expect(dialogFields(d)).toContainEqual(["File", "plan.svg"]);
  });

  it("decodes a picked file: UTF-8, its byte order mark, UTF-16, gzip and a declared encoding", () => {
    const utf8 = new TextEncoder().encode(PLAN);
    expect(decodeSvgBytes(utf8)).toBe(PLAN);
    expect(decodeSvgBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]))).toBe(PLAN);
    const le = new Uint8Array(2 + PLAN.length * 2);
    le.set([0xff, 0xfe]);
    for (let i = 0; i < PLAN.length; i++) le[2 + 2 * i] = PLAN.charCodeAt(i);
    expect(decodeSvgBytes(le)).toBe(PLAN);
    expect(decodeSvgBytes(gzipSync(utf8))).toBe(PLAN);
    const latin = `<?xml version="1.0" encoding="ISO-8859-1"?><svg xmlns="http://www.w3.org/2000/svg"><text>Maß</text></svg>`;
    const bytes = Uint8Array.from(latin, (ch) => ch.charCodeAt(0));
    expect(decodeSvgBytes(bytes)).toBe(latin);
  });

  it("sends upstream's params, the defaults left out, and says what is wrong", () => {
    const d = { ...newInsertSvgDialog("plan.svg", PLAN), auto: false };
    expect(insertParams(d, PLAN, null)).toEqual({ text: PLAN, at: [0, 0], scale: 1, angle: 0, align: "center", simplify: 0 });
    const all: InsertSvgState = { ...d, x: "10", y: "-5 mm", dpi: "72", scale: "2", angle: "90", align: "origin", simplify: "0.5", sizeFrom: "viewbox", tolerance: "0.01", fixed: true };
    expect(insertParams(all, PLAN, null)).toEqual({ text: PLAN, at: [10, -5], scale: 2, angle: 90, align: "origin", simplify: 0.5, dpi: 72, size_from: "viewbox", tolerance: 0.01, fixed: true });
    expect(insertParams({ ...d, scale: "0" }, PLAN, null)).toMatch(/scale must be above 0/);
    expect(insertParams({ ...d, dpi: "0" }, PLAN, null)).toBe("the resolution must be from 1 to 10000 dpi");
    expect(insertParams({ ...d, x: "far" }, PLAN, null)).toMatch(/position/);
    expect(insertParams({ ...d, simplify: "-1" }, PLAN, null)).toMatch(/Simplify must be/);
    expect(insertParams({ ...d, tolerance: "0" }, PLAN, null)).toMatch(/tolerance/);
    const call = insertCall(insertParams(d, PLAN, null) as never);
    expect(call).toMatchObject({ op: "sketch.edit", command: "sketch.insert_svg", params: { text: PLAN, at: [0, 0] } });
    expect(insertIntent(d)).toBe("Insert SVG plan.svg");
    // With no sketch open, the plane goes with the insert: one call, one step.
    expect(insertCall(insertParams(d, PLAN, null) as never, "XZ")).toMatchObject({ params: { plane: "XZ" } });
    expect(insertCall(insertParams(d, PLAN, null) as never)).not.toHaveProperty("params.plane");
  });

  it("measures before Auto is decided, then turns Auto on only for a drawing that needs simplifying", () => {
    const d = newInsertSvgDialog("plan.svg", PLAN);
    expect(insertParams(d, PLAN, null)).toBe("measuring the drawing…");
    // Measured for another text (the filter changed since): still measuring.
    expect(insertParams(d, PLAN, measureOf("<svg/>"))).toBe("measuring the drawing…");
    expect(afterMeasure(d, measureOf(PLAN, { auto_simplify: 0 }))).toEqual({ auto: false });
    expect(afterMeasure(d, measureOf(PLAN, { auto_simplify: 0.2 }))).toEqual({ auto: true, simplify: "0.2" });
    const auto = { ...d, auto: true };
    expect(insertParams(auto, PLAN, measureOf(PLAN, { auto_simplify: 0.2 }))).toMatchObject({ simplify: 0.2 });
    // Auto on and no distance fits any more: it turns off, as upstream's take_measure does.
    expect(afterMeasure(auto, measureOf(PLAN))).toEqual({ auto: false });
    expect(afterMeasure({ ...d, auto: false }, measureOf(PLAN, { auto_simplify: 3 }))).toBeNull();
  });

  it("sets Scale from a typed Width or Height", () => {
    expect(scaleForSize("200", 100)).toBe("2");
    expect(scaleForSize("25 mm", 50)).toBe("0.5");
    expect(scaleForSize("0", 100)).toBeNull();
    expect(scaleForSize("wide", 100)).toBeNull();
    expect(sizeText(100, 2)).toBe("200");
  });

  it("works the insert out before OK: the plan, or a size refusal with its fix", () => {
    const ok = checkInsert({ text: PLAN, simplify: 0 }, null);
    expect("plan" in ok && ok.plan.curves.length).toBe(5);
    expect("plan" in ok && ok.plan.warnings.join()).toMatch(/text/);
    // More lines than one sketch takes: a polyline of 30 000 short segments.
    const pts = Array.from({ length: 30_001 }, (_, i) => `${i % 2 ? i * 0.01 : i * 0.01},${i % 2 ? 1 : 0}`).join(" ");
    const big = `<svg xmlns="http://www.w3.org/2000/svg"><polyline points="${pts}" stroke="black" fill="none"/></svg>`;
    const refused = checkInsert({ text: big, simplify: 0 }, null);
    expect("error" in refused && refused.limit).toBe(true);
    expect(LIMIT_FIX).toMatch(/Simplify/);
  });

  // Value: protects=the dialog's preview and checks equal what OK inserts while X, Y, Scale and Angle only move a plan made
  // once (upstream preview_placement); fails_when=the moved plan's points, radii, warnings or refusals differ from planning
  // the placed params, or a placement change needs the file read again; why_new=port of upstream's plan-once preview.
  it("plans the drawing once and moves it for X, Y, Scale and Angle: the same points as planning it placed", () => {
    const circles = `<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20"><rect x="0" y="0" width="40" height="20"/><circle cx="10" cy="10" r="3"/><ellipse cx="30" cy="10" rx="5" ry="2"/></svg>`;
    for (const align of ["center", "origin"] as const) {
      const base = { text: circles, simplify: 0, align };
      const unplaced = planUnplaced(base);
      expect("plan" in unplaced).toBe(true);
      for (const place of [{ at: [0, 0] as const, scale: 1, angle: 0 }, { at: [12.5, -7] as const, scale: 2.5, angle: 30 }, { at: [-100, 40] as const, scale: 0.1, angle: -135 }]) {
        const p = { ...base, ...place, at: [place.at[0], place.at[1]] as const, fixed: true };
        const moved = placeCheck(unplaced, p, null), direct = checkInsert(p, null);
        if (!("plan" in moved) || !("plan" in direct)) throw new Error("both plan");
        expect(moved.plan.points.length).toBe(direct.plan.points.length);
        moved.plan.points.forEach((q, i) => {
          expect(q[0]).toBeCloseTo(direct.plan.points[i]![0], 9);
          expect(q[1]).toBeCloseTo(direct.plan.points[i]![1], 9);
        });
        expect(moved.plan.curves.map((c) => ("r" in c ? Number(c.r.toFixed(9)) : c.kind))).toEqual(direct.plan.curves.map((c) => ("r" in c ? Number(c.r.toFixed(9)) : c.kind)));
        expect(moved.plan.fixed).toBe(true);
        expect(moved.plan.warnings).toEqual(direct.plan.warnings);
      }
    }
    // Placed outside the modelling range: refused where it is placed, not when it was planned.
    const far = placeCheck(planUnplaced({ text: circles }), { text: circles, at: [999_990, 0] }, null);
    expect("error" in far && far.error).toMatch(/outside the modelling range/);
    // A file with nothing to insert is refused once, whatever the placement.
    const none = planUnplaced({ text: `<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>` });
    expect("error" in none && placeCheck(none, { text: "", at: [5, 5] }, null)).toEqual(none);
  });
});

describe("the Insert DXF dialog's state", () => {
  // Value: protects=Insert DXF opens the same dialog for a DXF, which sends sketch.insert_dxf with neither dpi nor
  // size_from (upstream #20240: no Resolution row for a DXF), and plans once and moves as Insert SVG does;
  // fails_when=a DXF's dialog sends dpi or size_from viewbox (the core refuses them), the SVG command or intent, or its
  // moved plan differs from planning it placed; why_new=port of upstream's Insert DXF window (dialogs_insert_drawing.rs).
  it("sends sketch.insert_dxf without dpi or size_from, and plans once as Insert SVG does", () => {
    const d = { ...newInsertDxfDialog("plan.dxf", PLAN_DXF), auto: false };
    expect(d).toMatchObject({ kind: "insertSvg", format: "dxf", file: "plan.dxf", plane: "XY" });
    expect(useInsertSvgSource.getState().source?.classified.format).toBe("dxf");
    expect(eventShapeOk({ kind: "dialog", dialog: d, rev: 0, t: 0 })).toBe(true);
    expect(eventShapeOk({ kind: "dialog", dialog: { ...d, format: "dwg" }, rev: 0, t: 0 } as never)).toBe(false);
    expect([dialogName(d), dialogTitle(d), insertIntent(d)]).toEqual(["Insert DXF", "Insert DXF", "Insert DXF plan.dxf"]);
    // A Resolution or Size from left in the state (they have no row) is not sent.
    const p = insertParams({ ...d, dpi: "72", sizeFrom: "viewbox", fixed: true }, PLAN_DXF, null);
    expect(p).toEqual({ text: PLAN_DXF, at: [0, 0], scale: 1, angle: 0, align: "center", simplify: 0, fixed: true });
    expect(insertCall(p as never, "XZ", "dxf")).toMatchObject({ op: "sketch.edit", command: "sketch.insert_dxf", params: { plane: "XZ" } });
    // A bulge and an elliptical arc, moved: the same points as planning it placed.
    const curved = dxf(0, "SECTION", 2, "ENTITIES", 0, "LWPOLYLINE", 8, "0", 90, 2, 70, 1, 10, 0, 20, 0, 42, 1, 10, 20, 20, 0, 42, 0.5,
      0, "ELLIPSE", 8, "0", 10, 40, 20, 0, 11, 8, 21, 0, 40, 0.5, 41, 0, 42, 2, 0, "ENDSEC", 0, "EOF");
    const unplaced = planUnplaced({ text: curved, simplify: 0 }, "dxf");
    const place = { text: curved, simplify: 0, at: [5, -3] as const, scale: 1.5, angle: 20 };
    const moved = placeCheck(unplaced, place, null), direct = checkInsert(place, null, "dxf");
    if (!("plan" in moved) || !("plan" in direct)) throw new Error("both plan");
    expect(moved.plan.points.length).toBe(direct.plan.points.length);
    moved.plan.points.forEach((q, i) => expect([q[0], q[1]]).toEqual([expect.closeTo(direct.plan.points[i]![0], 9), expect.closeTo(direct.plan.points[i]![1], 9)]));
    expect(moved.plan.curves.map((c) => c.kind)).toEqual(direct.plan.curves.map((c) => c.kind));
    // A long SPLINE the sketch has no room for is previewed thinned with the warning the insert gives, scaled or not.
    const long = dxf(0, "SECTION", 2, "ENTITIES", 0, "SPLINE", 70, 8, 71, 3, ...Array.from({ length: MAX_ENTITIES }, (_, i) => [10, i / 10, 20, (i % 7) * 3]).flat(), 0, "ENDSEC", 0, "EOF");
    const preview = placeCheck(planUnplaced({ text: long, simplify: 0 }, "dxf"), { text: long, simplify: 0, scale: 0.5 }, null), sent = checkInsert({ text: long, simplify: 0, scale: 0.5 }, null, "dxf");
    if (!("plan" in preview) || !("plan" in sent)) throw new Error("both plan");
    expect(preview.plan.curves).toHaveLength(1);
    expect(preview.plan.warnings).toEqual(sent.plan.warnings);
    expect(preview.plan.warnings.join()).toContain("was thinned to 500");
    // The SVG reader is not asked to read a DXF.
    expect("error" in planUnplaced({ text: curved })).toBe(true);
  });
});

// ---- rendered -------------------------------------------------------------------------------------------------------

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  setFileIO(null);
  document.body.innerHTML = "";
});

function standInPicker(name: string, text: string): void {
  const io: FileIO = { pick: async () => ({ name, bytes: new TextEncoder().encode(text) }), save: async () => null, confirm: () => true };
  setFileIO(io);
}

function render(): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  const r = createRoot(host);
  root = r;
  act(() => r.render(createElement(DialogDock)));
  return host;
}

/** Lets the runtime answer (its replies come on a later tick) until `ok` holds. */
async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !ok(); i++) await act(() => new Promise((r) => setTimeout(r, 0)));
  if (!ok()) throw new Error(`timed out waiting for ${what}`);
}

const dialog = () => useStore.getState().dialog as InsertSvgState | null;
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;

describe("the Insert SVG dialog", () => {
  it("opens from the picked file, filters it, and with no sketch open sends one insert that makes the sketch", async () => {
    const rt = await connected();
    standInPicker("plan.svg", PLAN);
    await start("sketch.insert_svg");
    await until(() => dialog()?.kind === "insertSvg", "the dialog");
    const el = render();
    await until(() => dialog()?.auto !== null, "the first measure");
    expect(el.querySelector('[role="dialog"]')!.textContent).toContain("INSERT SVG");
    expect(el.textContent).toContain("New sketch on");
    // The rows: Text is off by default, one row per stroke colour and per layer, with their counts.
    const row = (label: string) => [...el.querySelectorAll(".svg-filter .row")].find((r) => r.querySelector(".name")?.textContent === label) as HTMLElement;
    expect(row("Text").querySelector("input")!.checked).toBe(false);
    expect(row("walls").querySelector(".count")!.textContent).toBe("1");
    expect(row("Images").querySelector("input")!.disabled).toBe(true);
    // The red line's colour row off: it is left out of what OK sends, and ghosted in the preview.
    act(() => row("#ff0000").querySelector("input")!.click());
    expect(el.querySelectorAll(".svg-preview g.gone").length).toBe(2); // the red line and the text
    expect(el.querySelector(".svg-preview .caption")!.textContent).toContain("1 of 3 kept");
    await until(() => useInsertGhost.getState().ghost !== null && !button(el, "OK").disabled, "the ghost and OK");
    expect(useInsertGhost.getState().ghost!.polylines.length).toBe(4);
    // X moves the planned ghost (upstream preview_placement): every point 10 mm over, the same pieces.
    const at0 = useInsertGhost.getState().ghost!.polylines.map((l) => l.map((q) => [...q]));
    act(() => useStore.getState().patchDialog({ x: "10" }));
    await until(() => useInsertGhost.getState().ghost?.polylines[0]?.[0]?.[0] !== at0[0]![0]![0], "the ghost to move");
    const at10 = useInsertGhost.getState().ghost!.polylines;
    expect(at10.map((l) => l.length)).toEqual(at0.map((l) => l.length));
    at10.forEach((l, i) => l.forEach((q, j) => expect([q[0] - at0[i]![j]![0]!, q[1] - at0[i]![j]![1]!]).toEqual([expect.closeTo(10, 9), expect.closeTo(0, 9)])));
    act(() => useStore.getState().patchDialog({ x: "0" }));
    const before = rt.ops.getState().revision;
    act(() => button(el, "OK").click());
    await until(() => dialog() === null, "OK");
    const steps = rt.ops.foldedSteps();
    expect(rt.ops.getState().revision).toBe(before + 2);
    expect(steps.map((s) => s.command)).toEqual(["sketch.create", "sketch.insert_svg"]);
    // One call: the sketch it made and the drawing share the insert's intent and its undo.
    expect(steps.map((s) => s.intent)).toEqual(["Insert SVG plan.svg", "Insert SVG plan.svg"]);
    const sent = String(steps[1]!.params["text"]);
    expect(sent).not.toContain('id="red"');
    expect(sent).not.toContain("<text");
    expect(readSvgDrawing(sent).geometry.length).toBe(4);
    expect(useInsertGhost.getState().ghost).toBeNull();
    expect(rt.ops.sketches()[0]!.curves.length).toBe(4);
  });

  it("inserts into the open sketch as one step, a preview click toggling an element", async () => {
    const rt = await sketchOnXY();
    standInPicker("plan.svg", PLAN);
    await start("sketch.insert_svg");
    await until(() => dialog()?.kind === "insertSvg", "the dialog");
    const el = render();
    await until(() => dialog()?.auto !== null, "the first measure");
    expect(el.textContent).not.toContain("New sketch on");
    const kept = el.querySelector(".svg-preview g.kept")!;
    act(() => kept.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(Object.keys(dialog()!.filter.picks)).toHaveLength(1);
    expect(el.querySelector(".svg-preview .caption")!.textContent).toContain("1 picked");
    act(() => button(el, "Reset picks").click());
    expect(dialog()!.filter.picks).toEqual({});
    const fields = (label: string) => el.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement;
    await until(() => !fields("Width").disabled, "the size rows");
    expect(fields("Width").value).toBe("90"); // the rectangle: the text is left out
    const steps = rt.ops.foldedSteps().length;
    await until(() => !button(el, "OK").disabled, "OK");
    act(() => button(el, "OK").click());
    await until(() => dialog() === null, "OK");
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    expect(rt.ops.foldedSteps().at(-1)!.command).toBe("sketch.insert_svg");
  });

  it("leaves the design as it was when cancelled", async () => {
    const rt = await connected();
    standInPicker("plan.svg", PLAN);
    await start("sketch.insert_svg");
    await until(() => dialog()?.kind === "insertSvg", "the dialog");
    const el = render();
    const revision = rt.ops.getState().revision;
    act(() => button(el, "Cancel").click());
    expect(dialog()).toBeNull();
    expect(rt.ops.getState().revision).toBe(revision);
    expect(useInsertSvgSource.getState().source).toBeNull();
  });

  it("does nothing when the picker is cancelled", async () => {
    await connected();
    setFileIO({ pick: async () => null, save: async () => null, confirm: () => true });
    await start("sketch.insert_svg");
    expect(dialog()).toBeNull();
  });
});

describe("the Insert DXF dialog", () => {
  // Value: protects=SKETCH › INSERT › Insert DXF opens the dialog for a picked DXF (a binary one turned into its groups),
  // without Resolution and Size from, with the DXF filter's rows, and OK sends one sketch.insert_dxf of the filtered
  // text that makes its sketch; fails_when=the command is not wired, the dialog asks the SVG reader, a row is missing, or
  // OK sends what the filter left out; why_new=port of upstream's Insert DXF (toolbar, window); seam=the in-process
  // runtime; no_claim=the browser's file picker (a stand-in).
  it("opens from the picked file, filters it by layer and colour, and sends one insert_dxf", async () => {
    const rt = await connected();
    standInPicker("plan.dxf", PLAN_DXF);
    await start("sketch.insert_dxf");
    await until(() => dialog()?.kind === "insertSvg", "the dialog");
    const el = render();
    await until(() => dialog()?.auto !== null, "the first measure");
    expect(el.querySelector('[role="dialog"]')!.textContent).toContain("INSERT DXF");
    expect(el.querySelector('input[aria-label="Resolution"]')).toBeNull();
    expect(el.textContent).not.toContain("Size from");
    const row = (label: string) => [...el.querySelectorAll(".svg-filter .row")].find((r) => r.querySelector(".name")?.textContent === label) as HTMLElement;
    expect(row("Text").querySelector("input")!.checked).toBe(false);
    expect(row("Dimensions, arrowheads and ticks").querySelector(".count")!.textContent).toBe("1");
    expect(row("WALLS").querySelector(".count")!.textContent).toBe("5");
    expect(el.querySelector(".svg-filter")!.textContent).toContain("Colours");
    // The red colour row off: the red line (and the NOTES text and dimension, already off) are left out.
    act(() => row("ACI 1 red").querySelector("input")!.click());
    expect(el.querySelector(".svg-preview .caption")!.textContent).toContain("4 of 9 kept");
    await until(() => useInsertGhost.getState().ghost !== null && !button(el, "OK").disabled, "the ghost and OK");
    act(() => button(el, "OK").click());
    await until(() => dialog() === null, "OK");
    const steps = rt.ops.foldedSteps();
    expect(steps.map((s) => s.command)).toEqual(["sketch.create", "sketch.insert_dxf"]);
    expect(steps.map((s) => s.intent)).toEqual(["Insert DXF plan.dxf", "Insert DXF plan.dxf"]);
    const sent = String(steps[1]!.params["text"]);
    expect(sent).not.toContain("DIMENSION");
    expect(readDxfDrawing(sent).geometry.map((g) => g.kind)).toEqual(["line", "line", "line", "line", "circle", "line", "line"]);
    expect(rt.ops.sketches()[0]!.curves.length).toBe(7);
  });

  it("reads a binary DXF the picker gives", async () => {
    await connected();
    // A binary DXF of one line (R12 one-byte codes).
    const enc = new TextEncoder();
    const bytes: number[] = [...enc.encode("AutoCAD Binary DXF\r\n\x1a\0")];
    const s = (c: number, v: string) => bytes.push(c, ...enc.encode(v), 0);
    const d = (c: number, v: number) => bytes.push(c, ...new Uint8Array(new Float64Array([v]).buffer));
    s(0, "SECTION"); s(2, "ENTITIES"); s(0, "LINE"); s(8, "0"); d(10, 0); d(20, 0); d(11, 30); d(21, 0); s(0, "ENDSEC"); s(0, "EOF");
    setFileIO({ pick: async () => ({ name: "line.dxf", bytes: Uint8Array.from(bytes) }), save: async () => null, confirm: () => true });
    await start("sketch.insert_dxf");
    await until(() => dialog()?.kind === "insertSvg", "the dialog");
    expect(useInsertSvgSource.getState().source?.text).toMatch(/^0\nSECTION\n/);
    expect(useInsertSvgSource.getState().source?.classified.geometry).toEqual([{ kind: "line", a: [0, 0], b: [30, 0], source: 0 }]);
  });
});
