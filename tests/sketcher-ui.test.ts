// The sketch tools behaving as upstream's do (package 7 of the "Sketch by hand" milestone): what a person sees and
// clicks in the sketcher, driven through the store and the tool state machine as the viewport drives them.

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { alignmentMenuItems, cancelSketch, finishSketch, start } from "../src/ui/actions.js";
import { useStore } from "../src/ui/store.js";
import { dragMove, dragPress, dragRelease } from "../src/ui/sketch/drag.js";
import { applyDimensionEdit, glyphLabelAt, sketchSelAt, startDimensionEdit, switchDimensionEdit, useDimEdit } from "../src/ui/sketch/SketchOverlay.js";
import { activeSketch, clickThroughBox, commitDimension, endTool, enterBoxes, setBox, toolEscape, preselectionCall, projector, setDimensionText, startTool, toolClick, toolMove, toolPress, toSketch, useTool } from "../src/ui/sketch/tools.js";
import { emptySpaceItems } from "../src/ui/viewport/menus.js";
import { endRunningCommand } from "../src/ui/shell/Toolbar.js";
import { EMPTY_TRACKING, track, useTracking } from "../src/ui/sketch/tracking.js";
import { curveChain, profileCurves } from "../src/ui/sketch/chains.js";
import { trackPointer } from "../src/ui/sketch/TrackingOverlay.js";
import { useChoiceMenu } from "../src/ui/shell/ChoiceMenu.js";
import { selectAllItems } from "../src/ui/selectAll.js";
import { idlePoint, POINT_REACH, readoutText } from "../src/ui/sketch/readout.js";
import { boxesApart, DIM_EDITOR, live, roomFits, valueBoxAt } from "../src/ui/sketch/dims.js";
import { draftView } from "../src/ui/sketch/draft.js";
import { pixelSize } from "../src/ui/viewport/view.js";
import { previewState } from "../src/ui/sketch/ToolOverlay.js";
import { lineBoxPositions, polygonBoxPositions } from "../src/ui/sketch/boxPlacement.js";
import { conflictHeld, layoutDimensions, layoutGlyphs } from "../src/ui/sketch/annotate.js";
import type { SketchView } from "../src/ops/cadops.js";
import { lineMaterial, segmentsWith } from "../src/ui/viewport/lines.js";
import { camera } from "../src/ui/viewport/camera.js";
import { wheelAction } from "../src/ui/viewport/gestures.js";
import { missingPick } from "../src/ui/dialogs/Dialogs.js";
import { COMMAND_HELP } from "../src/ui/commands.js";
import { useNavMode } from "../src/ui/viewport/NavBar.js";
import { OUTLINE_BEFORE } from "../src/sketch/link.js";
import { connected, mutated, screenOf, sketchOnXY, standInKeys } from "./ui-support.js";
import { expectClose } from "./support.js";
import { inferenceConstraint, lines, tangent, throughCenter } from "../src/ui/sketch/inference.js";
import { chooseLineType, drawingLineType } from "../src/ui/sketch/lineType.js";
import { gridFree, gridPoint, snapPoint, type P2, type SnapCurve, type SnapInput } from "../src/ui/sketch/snap.js";

/** The params of a call, or undefined for none. */
function paramsOf(call: unknown): unknown {
  return (call as { params?: unknown } | null)?.params;
}

/** The labels of a menu, separators as "-". */
function labels(items: ReturnType<typeof emptySpaceItems>): string[] {
  return items.map((i) => (i === "sep" ? "-" : "label" in i ? i.label : i.heading));
}

describe("the right-click menu over empty space", () => {
  // Value: protects=upstream a8051760 (#3032): empty space leads with Create Sketch, then a separator, offered once, and
  // it starts the toolbar's Create Sketch, which waits for a plane; fails_when=the item is missing, not first, or opens
  // a sketch on a plane nobody picked; why_new=package 7 (small UI ports); seam=the menu's item list.
  it("leads with Create Sketch, which waits for the plane clicked next", async () => {
    await connected();
    const items = emptySpaceItems({ fit: () => {}, home: () => {}, showOrigin: false, setShowOrigin: () => {} });
    const names = labels(items);
    expect(names.slice(0, 3)).toEqual(["Create Sketch", "-", "Fit"]);
    expect(names.filter((l) => l === "Create Sketch")).toHaveLength(1);
    const create = items[0] as { run: () => void };
    create.run();
    await new Promise((r) => setTimeout(r, 0));
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    expect(useStore.getState().snapshot?.state.activeSketch ?? null).toBeNull();
  });
});

describe("a line's midpoint with no tool out", () => {
  // Value: protects=Delete with a line's midpoint selected (what a click near a line's middle selects): alone it says the
  // midpoint belongs to its line rather than doing nothing (upstream delete.rs skips it with that reason); with a curve
  // the curve goes; the palette's Linetype buttons then act on the line, as chooseLineType does; fails_when=Delete is
  // silent or deletes the line, or the midpoint keeps the curve beside it; why_new=/code-review finding;
  // seam=the keydown listener, chooseLineType.
  it("says why Delete leaves a midpoint, and deletes the curve beside it", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [20, 10]], infer: false } }, "another");
    const key = await standInKeys();
    useStore.setState({ selection: [{ kind: "skmid", id: "l1" }] });
    key("Delete");
    await useStore.getState().settled();
    expect(useStore.getState().status?.text).toMatch(/midpoint belongs to its line/);
    expect(activeSketch()!.curves.map((c) => c.id)).toEqual(["l1", "l2"]);
    await chooseLineType(1);
    await useStore.getState().settled();
    expect(activeSketch()!.curves.find((c) => c.id === "l1")!.construction).toBe(true);
    useStore.setState({ selection: [{ kind: "skmid", id: "l1" }, { kind: "skcurve", id: "l2" }] });
    key("Delete");
    await useStore.getState().settled();
    expect(activeSketch()!.curves.map((c) => c.id)).toEqual(["l1"]);
  });

  // Value: protects=upstream 4f4b1fc2 (#5159): within 8 px of a line's middle the hover and a click take the midpoint,
  // ahead of the point a MidPoint holds there; Horizontal/Vertical lines up two selected midpoints; a drag from a free
  // midpoint moves the line, from a held one the point (#10510); fails_when=the line or the held point is selected
  // instead, the preselection sends point ids, or the drag grabs the wrong entity; why_new=package 7 (small UI ports);
  // seam=sketchSelAt, preselectionCall and the drag gesture, as the viewport calls them.
  it("is selected, lined up with another and dragged by", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a slanted line");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 20], [30, 26]], infer: false } }, "another");
    const sk = activeSketch()!;
    const m1 = screenOf([10, 5]);
    expect(sketchSelAt(sk, m1.x + 5, m1.y)).toEqual({ kind: "skmid", id: "l1" });
    // Past 8 px the line itself is under the pointer again.
    const along = screenOf([14, 7]);
    expect(sketchSelAt(sk, along.x, along.y)).toEqual({ kind: "skcurve", id: "l1" });

    // A drag from the middle of a free line moves the line.
    const press = screenOf([10, 5]), moved = screenOf([10, 1]);
    expect(dragPress(press.x, press.y)).toBe(true);
    dragMove(moved.x, moved.y);
    await dragRelease();
    await useStore.getState().settled();
    const drag = rt.ops.foldedSteps().at(-1)!;
    expect([drag.command, (drag.params as { entity: string }).entity]).toEqual(["sketch.drag", "l1"]);

    // Two midpoints selected: Horizontal/Vertical lines them up at once.
    const sel = [{ kind: "skmid" as const, id: "l1" }, { kind: "skmid" as const, id: "l2" }];
    expect(paramsOf(preselectionCall("sketch.constraint.horizontal_vertical", sel))).toEqual({ points: [{ midpoint: "l1" }, { midpoint: "l2" }] });
    expect(paramsOf(preselectionCall("sketch.constraint.horizontal_vertical", [sel[0]!, { kind: "skpoint", id: "l2.start" }]))).toEqual({ points: [{ midpoint: "l1" }, "l2.start"] });
    expect(preselectionCall("sketch.constraint.horizontal_vertical", [sel[0]!, sel[0]!])).toBeNull();
    // Three or more, points and midpoints mixed, line up with the first (upstream #34264); a curve among them does not.
    const three = [...sel, { kind: "skpoint" as const, id: "l1.end" }];
    expect(paramsOf(preselectionCall("sketch.constraint.horizontal_vertical", three))).toEqual({ points: [{ midpoint: "l1" }, { midpoint: "l2" }, "l1.end"] });
    expect(preselectionCall("sketch.constraint.horizontal_vertical", [...sel, { kind: "skcurve", id: "l1" }])).toBeNull();
    useStore.setState({ selection: sel });
    await start("sketch.constraint.horizontal_vertical");
    await useStore.getState().settled();
    const after = activeSketch()!;
    const mid = (id: string) => {
      const l = after.curves.find((c) => c.id === id) as { start: string; end: string };
      const a = after.points.find((p) => p.id === l.start)!.pos, b = after.points.find((p) => p.id === l.end)!.pos;
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    };
    const [a, b] = [mid("l1"), mid("l2")];
    expect(Math.min(Math.abs(a[0]! - b[0]!), Math.abs(a[1]! - b[1]!))).toBeLessThan(1e-6);
    // Lining them up held a point at each middle: a drag from there moves that point (#10510).
    const held = activeSketch()!.constraints.find((c) => c.kind.kind === "midpoint" && c.kind.curve === "l1")!.kind as { point: string };
    const from = screenOf(mid("l1") as [number, number]), to = screenOf([mid("l1")[0]!, mid("l1")[1]! - 4]);
    expect(dragPress(from.x, from.y)).toBe(true);
    dragMove(to.x, to.y);
    await dragRelease();
    await useStore.getState().settled();
    expect((rt.ops.foldedSteps().at(-1)!.params as { entity: string }).entity).toBe(held.point);

  });

  it("drags the point a MidPoint holds at the middle", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a slanted line");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: "mid:l1" } }, "a point at its middle");
    const sk = activeSketch()!;
    const held = sk.points.find((p) => p.id !== "origin" && !p.id.includes("."))!.id;
    const m = screenOf([10, 5]);
    // The midpoint still wins over the point held there.
    expect(sketchSelAt(sk, m.x, m.y)).toEqual({ kind: "skmid", id: "l1" });
    const to = screenOf([10, 1]);
    expect(dragPress(m.x, m.y)).toBe(true);
    dragMove(to.x, to.y);
    await dragRelease();
    await useStore.getState().settled();
    expect((rt.ops.foldedSteps().at(-1)!.params as { entity: string }).entity).toBe(held);
  });
});

describe("the Dimension tool on an existing dimension", () => {
  // Value: protects=upstream 99fd05af (#5451): with the Dimension tool on and nothing picked, one click on a dimension's
  // text opens its value as a double-click does; Enter changes it without placing a new dimension, the tool stays on,
  // and a click on geometry still starts a new one; fails_when=the click picks the line under the text, makes a second
  // dimension, or ends the tool; why_new=package 7 (small UI ports); seam=toolClick and the inline editor.
  it("edits the value with one click and stays on", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20, text_at: [10, 8] } }, "its length");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, -10], [12, -10]], infer: false } }, "another");
    const dim = activeSketch()!.constraints.find((c) => "value" in c.kind)!.id;
    startTool("sketch.dimension");
    const text = screenOf([10, 8]);
    await toolClick(text.x, text.y, false);
    expect(useDimEdit.getState().id).toBe(dim);
    useDimEdit.setState({ text: "25 mm" });
    await applyDimensionEdit();
    await useStore.getState().settled();
    const after = activeSketch()!;
    expect(after.constraints.filter((c) => "value" in c.kind)).toHaveLength(1);
    expect((after.constraints.find((c) => c.id === dim)!.kind as { value: number }).value).toBeCloseTo(25, 9);
    expect(useStore.getState().tool).toBe("sketch.dimension");
    // Geometry still starts a new dimension.
    const line = screenOf([6, -10]);
    await toolClick(line.x, line.y, false);
    expect(useTool.getState().picks).toEqual(["l2"]);
  });
});

describe("Select All and Esc", () => {
  // Value: protects=upstream 8a3d02265 (#18329) and c1e9d2f0 (#4233): Ctrl+A in a sketch selects every curve and every
  // point on no curve (not the origin); outside one, every shown body; Esc ends a nav-bar mode before it clears the
  // selection; fails_when=curve ends or the origin are selected, hidden bodies are, or Esc clears the selection while a
  // nav mode is on; why_new=package 7 (small UI ports); seam=the keydown listener with stand-in events.
  it("selects the sketch's curves and loose points, and Esc ends a nav mode first", async () => {
    await sketchOnXY();
    const key = await standInKeys();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [30, 30] } }, "a loose point");
    key("a", { ctrl: true });
    const sel = useStore.getState().selection;
    expect(sel.filter((x) => x.kind === "skcurve")).toHaveLength(4);
    const loose = activeSketch()!.points.find((p) => p.pos[0] === 30 && p.pos[1] === 30)!.id;
    expect(sel.filter((x) => x.kind === "skpoint")).toEqual([{ kind: "skpoint", id: loose }]);
    useNavMode.setState({ mode: "pan" });
    key("Escape");
    expect(useNavMode.getState().mode).toBeNull();
    expect(useStore.getState().selection).toHaveLength(5);
    key("Escape");
    expect(useStore.getState().selection).toHaveLength(0);

    // Outside the sketch: the shown bodies.
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 5 } }, "a plate");
    const snap = useStore.getState().snapshot!;
    const name = snap.bodies[0]!.name;
    expect(selectAllItems(snap, new Set())).toEqual([{ kind: "body", body: name }]);
    expect(selectAllItems(snap, new Set([name]))).toEqual([]);
  });
});

describe("the cursor's coordinates", () => {
  // Value: protects=upstream tools.rs preview (every tool's ring and readout), 64b506dcc (#9480) and 4f7ca2c6b (#11070):
  // every sketch tool tracks the snapped point under the pointer, constraint and Dimension tools too; with no tool the
  // readout is the nearest point's exact place within 10 px, else the plane under the pointer; it reads "x mm, y mm";
  // fails_when=a pick tool has no hover (no ring or readout), the idle readout ignores a point within reach or takes one
  // past it, or the text drops its unit; why_new=package 7 (the "Upstream behaviour NuoCAD's sketch tools lack" TODO);
  // seam=toolMove and the readout helpers (the overlay itself is React).
  it("follows every tool and the idle pointer", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [10.04, 4.98] } }, "a point");
    const sk = activeSketch()!;
    const pt = screenOf([10.04, 4.98]);
    for (const tool of ["sketch.constraint.coincident", "sketch.dimension", "sketch.trim", "sketch.fillet"]) {
      startTool(tool);
      toolMove(pt.x + 3, pt.y, { ctrl: false, alt: false, shift: false });
      const h = useTool.getState().hover;
      expect(h, tool).not.toBeNull();
      expect(h!.pos[0]).toBeCloseTo(10.04, 9); // snapped onto the point
    }
    expect(readoutText([10.04, -4.5])).toBe("10.04 mm, -4.50 mm");
    // Idle: within reach the point's exact place, past it the plane under the pointer.
    const p = projector(sk);
    for (const d of [7.5, 9.75]) expect(idlePoint(sk, p, pt.x + d, pt.y, toSketch(sk, pt.x + d, pt.y))).toEqual([10.04, 4.98]);
    const past = idlePoint(sk, p, pt.x + POINT_REACH + 0.25, pt.y, toSketch(sk, pt.x + POINT_REACH + 0.25, pt.y))!;
    expect(Math.hypot(past[0] - 10.04, past[1] - 4.98)).toBeGreaterThan(0.01);
    expect(idlePoint(sk, p, pt.x, pt.y, null)).toEqual([10.04, 4.98]);
    expect(idlePoint(sk, p, pt.x + 50, pt.y, null)).toBeNull();
  });
});

describe("the Dimension tool's live dimension", () => {
  // Value: protects=dim_view.rs show and edit_box (the "Upstream behaviour NuoCAD's sketch tools lack" TODO): before
  // Enter the draft is laid out as a placed dimension, with extension lines, arrows and its text where the pointer is,
  // showing the measured value, then the typed one; the value box is the click-to-edit editor's 90 × 22 widget;
  // fails_when=the draft has no lines or arrows, its text stays where it was picked, it shows the old value after
  // typing, or the editor's size drifts from what placement assumes; why_new=package 7; seam=the tool state and
  // draftView, as the overlay draws them.
  it("draws its lines, arrows and text before Enter", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], infer: false } }, "a line");
    startTool("sketch.dimension");
    const on = screenOf([10, 0]);
    await toolClick(on.x, on.y, false);
    for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
    const sk = activeSketch()!;
    const above = screenOf([10, 6]);
    toolMove(above.x, above.y, { ctrl: false, alt: false, shift: false });
    const dim = useTool.getState().dim!;
    const v = draftView(dim, projector(sk), pixelSize(camera.get()))!;
    expect(v.text).toBe("20.00 mm");
    expect(v.lines.length).toBeGreaterThanOrEqual(3); // two extension lines and the dimension line
    expect(v.arrows).toHaveLength(2);
    expect(Math.hypot(v.at.x - above.x, v.at.y - above.y)).toBeLessThan(1); // the text at the pointer
    setDimensionText("25");
    expect(draftView(useTool.getState().dim!, projector(sk), pixelSize(camera.get()))!.text).toBe("25.00 mm");
    await commitDimension();
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().at(-1)!.params).toMatchObject({ entities: ["l1"], value: 25 });
    expect(useTool.getState().dim).toBeNull();
    // One widget: viewport.css gives .dimeditor the size its placement works with.
    const css = /\.dimeditor \{([^}]*)\}/.exec(fs.readFileSync(new URL("../src/ui/styles/viewport.css", import.meta.url), "utf8"))![1]!;
    const px = (prop: string) => Number(new RegExp(`(?:^|[;\\s])${prop}:\\s*(\\d+)px`).exec(css)?.[1]);
    expect({ width: px("width"), height: px("height") }).toEqual(DIM_EDITOR);
  });
});

describe("the tool preview's lines", () => {
  // Value: protects=the P3 TODO "The sketch tool preview rebuilds its line material on every pointer move": the preview
  // reads the pointer and the hovered curve only for Trim and Extend, whose pieces follow them, and its lines share a
  // material per style instead of one each; fails_when=every tool re-renders the preview on each move, or a line
  // object owns a fresh material; why_new=package 7 (P3 TODO); seam=the preview's state selector and segmentsWith (the
  // WebGL frame itself is not in the unit lane).
  it("subscribes to what it draws and shares materials", async () => {
    await sketchOnXY();
    startTool("sketch.constraint.coincident");
    toolMove(100, 100, { ctrl: false, alt: false, shift: false });
    const a = previewState("sketch.constraint.coincident")(useTool.getState());
    expect([a.cursorPx, a.hoverHit]).toEqual([null, null]);
    expect(previewState("sketch.trim")(useTool.getState()).cursorPx).toEqual({ x: 100, y: 100 });
    const m = lineMaterial({ color: "#ff0000", width: 2 });
    const [l1, l2] = [segmentsWith([0, 0, 0, 1, 0, 0], m), segmentsWith([0, 0, 0, 0, 1, 0], m)];
    expect(l1.material).toBe(m);
    expect(l2.material).toBe(m);
  });
});

describe("a running tool's key pressed again", () => {
  // Value: protects=upstream 5f92af26e (#18071): the running tool's shortcut (or its lit toolbar button) pressed again
  // closes it as Esc does, a held key's repeat does nothing, and the next press starts it again; a dialog's command
  // pressed again closes the dialog; fails_when=the key restarts the tool (dropping its points but keeping it on), or a
  // held key flickers it on and off; why_new=package 7 (sketch-tool UI triage); seam=the keydown listener and
  // endRunningCommand.
  it("closes it, and the next press starts it", async () => {
    await sketchOnXY();
    const key = await standInKeys();
    key("l");
    expect(useStore.getState().tool).toBe("sketch.line");
    key("l");
    expect(useStore.getState().tool).toBeNull();
    key("l");
    expect(useStore.getState().tool).toBe("sketch.line");
    expect(endRunningCommand("sketch.circle.center", "key")).toBe(false);
    expect(useStore.getState().tool).toBe("sketch.line");
    expect(endRunningCommand("sketch.line", "key")).toBe(true);
    expect(useStore.getState().tool).toBeNull();
    useStore.getState().openDialog({ kind: "measure", items: [] } as never);
    expect(endRunningCommand("inspect.measure", "key")).toBe(true);
    expect(useStore.getState().dialog).toBeNull();
  });
});

describe("the Line tool's inferences", () => {
  const circle: SnapCurve = { id: "c1", type: "circle", center: [0, 0], r: 10 };
  /** `o` lies on the segment from `prev` to `at`. */
  const through = (prev: P2, at: P2, o: P2) => {
    const d = [at[0] - prev[0], at[1] - prev[1]], l2 = d[0]! ** 2 + d[1]! ** 2;
    const t = ((o[0] - prev[0]) * d[0]! + (o[1] - prev[1]) * d[1]!) / l2;
    return t >= 0 && t <= 1 && Math.hypot(prev[0] + d[0]! * t - o[0], prev[1] + d[1]! * t - o[1]) < 1e-8;
  };

  // Value: protects=upstream 43fa2545 (#4326) through_center, with its own test cases: a near diameter lands on the rim
  // through the centre, a chord that misses it or stops short stays free, the end lands on the centre point, a line past
  // the centre locks onto the radial line, and an arc only takes a rim point on its span; fails_when=a diameter misses
  // the centre, a chord is pulled through it, or an arc claims a point off its span; why_new=package 7 ("With the
  // sketcher's next units" TODO); seam=inference.ts.
  it("snaps a line through a circle's centre", () => {
    const i = throughCenter([circle], [-10, 0], [10, 0.3], 0.5)!;
    expect(i.kind).toBe("center");
    expectClose(i.at, [10, 0], 1e-9);
    expect(through([-10, 0], i.at, [0, 0])).toBe(true);
    expect(i.arg).toBe("on:c1:10,0");
    expect(throughCenter([circle], [-10, 0], [10, 4], 0.5)).toBeNull();
    expect(throughCenter([circle], [-30, 0], [-15, 0.1], 0.5)).toBeNull();
    const c = throughCenter([circle], [20, 0], [0.2, 0.1], 0.5)!;
    expectClose(c.at, [0, 0], 1e-9);
    expect(c.arg).toBe("c1.center");
    expect(throughCenter([circle], [0, 0], [10, 0.2], 0.5)).toBeNull();
    const radial = throughCenter([circle], [-20, 0], [5, 0.2], 0.5)!;
    expectClose(radial.at, [5, 0], 1e-9);
    expect(radial.arg).toBeUndefined();
    const arc: SnapCurve = { id: "a1", type: "arc", center: [0, 0], r: 10, a0: 0, a1: Math.PI / 2 };
    const on = throughCenter([arc], [-20, 0], [10.1, 0.2], 0.5)!;
    expectClose(on.at, [10, 0], 1e-9);
    expect(on.arg?.startsWith("on:a1:")).toBe(true);
    const off = throughCenter([arc], [20, 0], [-10, 0.2], 0.5)!;
    expectClose(off.at, [-10, 0], 1e-9);
    expect(off.arg).toBeUndefined();
  });

  // Value: protects=inference.rs tangent and lines: the two tangent points seen from outside a circle, the curve's own
  // tangent from a point on it, parallel and perpendicular to a slanted line (not to an axis-aligned one, not parallel
  // to the line the point stands on), and a line's extension past its ends; construction curves give none; fails_when=
  // a snap is offered off its geometry or from construction; why_new=package 7; seam=inference.ts.
  it("snaps tangent, parallel, perpendicular and on an extension", () => {
    const t = tangent([circle], [20, 0], [5, 8.7], 0.5)!;
    expect(t.kind).toBe("tangent");
    expect(Math.abs(Math.hypot(t.at[0], t.at[1]) - 10)).toBeLessThan(1e-9);
    expect(Math.abs((t.at[0] - 20) * t.at[0] + t.at[1] * t.at[1])).toBeLessThan(1e-6); // radius ⊥ tangent
    expect(tangent([{ ...circle, construction: true }], [20, 0], [5, 8.7], 0.5)).toBeNull();
    expect(tangent([circle], [10, 0], [10.1, 6], 0.5)?.at).toEqual([10, 6]); // standing on it: its tangent there
    const slant: SnapCurve = { id: "l1", type: "line", a: [0, 0], b: [20, 10] };
    const par = lines([slant], [30, 0], [50, 10.2], 0.5)!;
    expect([par.kind, par.curve]).toEqual(["parallel", "l1"]);
    expectClose(par.at, [50.08, 10.04], 1e-9);
    const perp = lines([slant], [30, 0], [25, 10.1], 0.5)!;
    expect(perp.kind).toBe("perpendicular");
    expect(Math.abs((perp.at[0] - 30) * 20 + perp.at[1] * 10)).toBeLessThan(1e-9);
    expect(lines([{ id: "h", type: "line", a: [0, 0], b: [20, 0] }], [30, 5], [50, 5.2], 0.5)).toBeNull(); // the H snap's
    const ext = lines([slant], [0, 30], [40, 20.2], 0.5)!;
    expect([ext.kind, ext.guide[0]]).toEqual(["extension", [20, 10]]);
    expect(lines([{ ...slant, construction: true }], [0, 30], [40, 20.2], 0.5)).toBeNull();
  });

  // Value: protects=the Line tool with inferences (tools.rs place, inference.rs commit): a line drawn across a circle
  // near its centre ends on the rim and is held through the centre (one coincident), and one drawn perpendicular to a
  // slanted line gets a Perpendicular; fails_when=the snap shows but no constraint is added, or the end is pulled off
  // the radial line by the axis snap; why_new=package 7; seam=toolMove/toolClick as the viewport drives them.
  it("adds the constraint of the inference a line ends on", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 10 } }, "a circle");
    startTool("sketch.line");
    const mods = { ctrl: false, alt: false, shift: false };
    const click = async (p: P2) => {
      const s = screenOf(p);
      toolMove(s.x, s.y, mods);
      await toolClick(s.x, s.y, false);
      await useStore.getState().settled();
    };
    await click([-25, 0.6]);
    const s = screenOf([10, 0.25]);
    toolMove(s.x, s.y, mods);
    expect(useTool.getState().hover?.label).toBe("Ctr");
    await click([10, 0.25]);
    const sk = activeSketch()!;
    const line = sk.curves.find((c) => c.type === "line")!;
    const coincident = sk.constraints.filter((c) => c.kind.kind === "coincident" || c.kind.kind === "point_on_curve");
    expect(coincident.some((c) => JSON.stringify(c.kind).includes(line.id))).toBe(true);
    const [a, b] = [sk.points.find((p) => p.id === (line as { start: string }).start)!.pos, sk.points.find((p) => p.id === (line as { end: string }).end)!.pos];
    expect(Math.abs((b[0] - a[0]) * a[1] - (b[1] - a[1]) * a[0]) / Math.hypot(b[0] - a[0], b[1] - a[1])).toBeLessThan(1e-6); // through (0, 0)
    expect(Math.abs(Math.hypot(b[0], b[1]) - 10)).toBeLessThan(1e-6);
  });

  // Value: protects=refine_snap gives the inferences to the Line tool alone (SnapInput.lineTool): another tool's point
  // near a rim stays "On" the circle and one in empty space stays on the grid, while the Line tool's goes through the
  // centre ("Ctr") or perpendicular ("⊥"); fails_when=the lineTool guard is dropped or inverted, so a Circle or Arc
  // tool's click lands on an inferred place (and a placed Line inference loses its constraint); why_new=the integration
  // tests above drive the Line tool only; seam=none (snapPoint); no_claim=the store's lineTool wiring in sketchPointAt.
  it("are the Line tool's alone", () => {
    const slant: SnapCurve = { id: "l1", type: "line", a: [0, 0], b: [20, 10] };
    const base: SnapInput = { cursor: [10.05, 0.2], prev: [-20, 0], px: 0.1, points: [], curves: [circle, slant], minor: 1, snapOn: true, suppress: false, midpointsOnly: false };
    expect(snapPoint({ ...base, lineTool: true })).toMatchObject({ label: "Ctr", ref: "on:c1:10,0", pos: [10, 0] });
    expect(snapPoint(base)).toMatchObject({ label: "On" });
    expect(snapPoint(base).inference).toBeUndefined();
    const perp = { ...base, cursor: [25, 10.1] as P2, prev: [30, 0] as P2 };
    expect(snapPoint({ ...perp, lineTool: true }).label).toBe("⊥");
    expect(snapPoint(perp)).toEqual({ pos: [25, 10.1], label: null }); // the grid at minor/10
  });

  // Value: protects=inference.rs commit: a line ended on a slanted line's extension gets its end held on that line, and
  // each inference names the constraint core takes (tangent and parallel as two curves, through the centre as the
  // centre on the line, none when the end is the centre point itself); fails_when=the extension holds the line's start
  // (or nothing), or an inference sends the wrong command or operands; why_new=the tests above land only the centre
  // and the perpendicular; seam=toolMove/toolClick and inferenceConstraint; no_claim=the dry run's refusal of an inferred
  // constraint the sketch already implies.
  it("hold a line's end on the extension it snapped to", async () => {
    const i = (kind: "tangent" | "parallel" | "center", curve: string, arg?: string) => ({ kind, curve, at: [0, 0] as P2, dist: 0, guide: [[0, 0], [1, 0]] as [P2, P2], ...(arg ? { arg } : {}) });
    expect(inferenceConstraint(i("tangent", "c1"), "l2")).toEqual({ op: "sketch.edit", command: "sketch.constraint.tangent", params: { a: "c1", b: "l2" } });
    expect(inferenceConstraint(i("parallel", "l1"), "l2")).toEqual({ op: "sketch.edit", command: "sketch.constraint.parallel", params: { a: "l1", b: "l2" } });
    expect(inferenceConstraint(i("center", "c1", "on:c1:10,0"), "l2")).toEqual({ op: "sketch.edit", command: "sketch.constraint.coincident", params: { a: "c1.center", b: "l2" } });
    expect(inferenceConstraint(i("center", "c1", "c1.center"), "l2")).toBeNull();

    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a slanted line");
    startTool("sketch.line");
    const mods = { ctrl: false, alt: false, shift: false };
    for (const q of [[0, 30], [40, 20.1]] as const) {
      const s = screenOf(q);
      toolMove(s.x, s.y, mods);
      if (q[0] === 40) expect(useTool.getState().hover?.label).toBe("Ext");
      await toolClick(s.x, s.y, false);
      await useStore.getState().settled();
    }
    const sk = activeSketch()!;
    const drawn = sk.curves.find((c) => c.id !== "l1") as { id: string; start: string; end: string };
    const end = sk.points.find((p) => p.id === drawn.end)!.pos;
    expect(Math.abs(end[0] - 2 * end[1])).toBeLessThan(1e-6); // on the line through (0, 0) and (20, 10)
    const held = sk.constraints.filter((c) => JSON.stringify(c.kind).includes(`"l1"`) && JSON.stringify(c.kind).includes(drawn.end));
    expect(held).toHaveLength(1);
    expect(JSON.stringify(sk.constraints)).not.toContain(drawn.start);
  });
});

describe("the construction drawing mode", () => {
  // Value: protects=ui-egui sketch_palette.rs (mode, toggle_construction, apply_mode), the "Continue the UI port" (1)
  // item: X with nothing selected switches the drawing mode, curves a tool draws then are construction, X with curves
  // selected switches them instead, the palette's buttons give a selection a type, and another sketch starts Normal;
  // fails_when=X says the mode is not ported, a drawn rectangle stays normal, or the mode leaks into the next sketch;
  // why_new=package 7; seam=the keydown listener, the Rectangle tool and lineType.ts.
  it("draws construction curves until switched back", async () => {
    await sketchOnXY();
    const key = await standInKeys();
    key("x");
    expect(drawingLineType()).toBe(1);
    startTool("sketch.rectangle.two_point");
    for (const p of [[0, 0], [20, 10]] as const) {
      const s = screenOf([p[0] + 5, p[1] + 5]);
      toolMove(s.x, s.y, { ctrl: false, alt: false, shift: false });
      await toolClick(s.x, s.y, false);
      await useStore.getState().settled();
    }
    const sk = activeSketch()!;
    expect(sk.curves).toHaveLength(4);
    expect(sk.curves.every((c) => c.construction)).toBe(true);
    endTool();
    key("x");
    expect(drawingLineType()).toBe(0);
    // With curves selected, X switches them, and Normal gives them back their type.
    useStore.setState({ selection: [{ kind: "skcurve", id: sk.curves[0]!.id }] });
    key("x");
    await useStore.getState().settled();
    expect(activeSketch()!.curves[0]!.construction).toBe(false);
    await chooseLineType(1);
    expect(activeSketch()!.curves[0]!.construction).toBe(true);
    expect(drawingLineType()).toBe(0);
    // Another sketch starts Normal.
    useStore.setState({ selection: [] });
    key("x");
    expect(drawingLineType()).toBe(1);
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "sketch.create", params: { plane: "XZ" } }, "another");
    expect(drawingLineType()).toBe(0);
  });
});

describe("two-curve constraint tools", () => {
  // Value: protects=upstream 6a1fe7468 (#12092): Parallel, Perpendicular, Equal and Collinear take curves only, so a
  // click on a line's end picks the line and the constraint lands; fails_when=the end point is picked and the command
  // refuses it; why_new=package 7 (sketch-tool UI triage); seam=toolClick.
  it("pick the line at its end point", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 3]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 10], [15, 18]], infer: false } }, "another");
    for (const cmd of ["sketch.constraint.parallel", "sketch.constraint.perpendicular", "sketch.constraint.equal", "sketch.constraint.collinear"]) {
      startTool(cmd);
      const end = screenOf([20, 3]);
      await toolClick(end.x, end.y, false);
      expect(useTool.getState().picks, cmd).toEqual(["l1"]);
      endTool();
    }
  });
});

describe("a circle or arc centred on an existing point", () => {
  // Value: protects=upstream 75c870072 and fac811565 (#7299): the centre snapped to an existing point is sent as its
  // place, and the sketch merges the new centre into the point (upstream #20489), so the circle and the arc share it and
  // no Coincident is left; fails_when=the centre is sent elsewhere, or a tie is left beside the shared point; why_new=
  // package 7 (sketch-tool UI triage); seam=the Circle and Centre Point Arc tools.
  it("centres the circle and the arc on the point clicked", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [5, 5] } }, "a point");
    const mods = { ctrl: false, alt: false, shift: false };
    const clicks = async (tool: string, pts: readonly P2[]) => {
      startTool(tool);
      for (const q of pts) {
        const s = screenOf(q);
        toolMove(s.x, s.y, mods);
        await toolClick(s.x, s.y, false);
        await useStore.getState().settled();
      }
      endTool();
    };
    await clicks("sketch.circle.center", [[5, 5], [12, 5]]);
    await clicks("sketch.arc.center_point", [[5, 5], [5, 15], [-5, 5]]);
    const sk = activeSketch()!;
    const point = sk.points.find((p) => p.pos[0] === 5 && p.pos[1] === 5 && !p.id.includes("."))!.id;
    expect(sk.curves.map((c) => (c as { center?: string }).center)).toEqual([point, point]);
    expect(sk.constraints.some((c) => c.kind.kind === "coincident")).toBe(false);
  });
});

describe("Horizontal/Vertical with a point and a line", () => {
  // Value: protects=upstream 070b1414e (#617): a point picked, then a line, lines the point up with the line's middle,
  // horizontally for a line closer to X and vertically for one closer to Y, through the tool and as a preselection in
  // either order; fails_when=the line is made horizontal instead, or the point is left where it was; why_new=package 7
  // (sketch-tool UI triage); seam=toolClick and preselectionCall.
  it("lines the point up with the line's middle", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 4]], infer: false } }, "a flat line");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [30, 15] } }, "a point");
    const point = activeSketch()!.points.find((p) => p.pos[0] === 30)!.id;
    expect(paramsOf(preselectionCall("sketch.constraint.horizontal_vertical", [{ kind: "skcurve", id: "l1" }, { kind: "skpoint", id: point }]))).toEqual({ points: [point, { midpoint: "l1" }], mode: "horizontal" });
    startTool("sketch.constraint.horizontal_vertical");
    const at = screenOf([30, 15]), on = screenOf([5, 1]);
    await toolClick(at.x, at.y, false);
    await toolClick(on.x, on.y, false);
    await useStore.getState().settled();
    const sk = activeSketch()!;
    const l = sk.curves.find((c) => c.id === "l1") as { start: string; end: string };
    const [a, b] = [sk.points.find((p) => p.id === l.start)!.pos, sk.points.find((p) => p.id === l.end)!.pos];
    expect(Math.abs(sk.points.find((p) => p.id === point)!.pos[1] - (a[1] + b[1]) / 2)).toBeLessThan(1e-6);
    expect(useTool.getState().picks).toEqual([]);
    // A line closer to Y lines the point up vertically (the mode is not always horizontal).
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[60, 0], [63, 20]], infer: false } }, "a steep line");
    const steep = activeSketch()!.curves.at(-1)!.id;
    expect(paramsOf(preselectionCall("sketch.constraint.horizontal_vertical", [{ kind: "skpoint", id: point }, { kind: "skcurve", id: steep }]))).toEqual({ points: [point, { midpoint: steep }], mode: "vertical" });
  });
});

describe("Mirror", () => {
  // Value: protects=upstream feeac232f (#11700) and d5e953871 (#10486): with Mirror running, a circle clicked joins what
  // is mirrored (and leaves it on a second click) instead of being sent as the mirror line; a selection holding one
  // construction line mirrors the rest about it at once; fails_when=the circle is refused as a mirror line, or Mirror
  // waits for a line the selection already has; why_new=package 7 (sketch-tool UI triage); seam=toolClick, start.
  it("adds clicked circles to the selection and takes a selected construction line", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, -20], [0, 20]], infer: false } }, "an axis");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [10, 0], radius: 3 } }, "a circle");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 10], [15, 12]], infer: false } }, "a line");
    startTool("sketch.mirror");
    const rim = screenOf([13, 0]);
    await toolClick(rim.x, rim.y, false);
    expect(useStore.getState().selection).toEqual([{ kind: "skcurve", id: "c1" }]);
    await toolClick(rim.x, rim.y, false);
    expect(useStore.getState().selection).toEqual([]);
    await toolClick(rim.x, rim.y, false);
    const axis = screenOf([0, 5]);
    await toolClick(axis.x, axis.y, false);
    await useStore.getState().settled();
    expect(activeSketch()!.curves.filter((c) => c.type === "circle")).toHaveLength(2);
    endTool();
    // One construction line selected with the rest: Mirror runs at once about it.
    await mutated({ op: "sketch.edit", command: "sketch.construction", params: { curves: ["l1"], value: true } }, "the axis as construction");
    useStore.setState({ selection: [{ kind: "skcurve", id: "l2" }, { kind: "skcurve", id: "l1" }] });
    const before = activeSketch()!.curves.length;
    await start("sketch.mirror");
    await useStore.getState().settled();
    expect(activeSketch()!.curves.length).toBe(before + 1);
    expect(useStore.getState().tool).toBeNull();
  });
});

describe("small picking fixes", () => {
  // Value: protects=upstream f937905cf (#4719) and 7139ee9d2 (#11663): with no tool out, a point on the origin is what
  // a click there selects (the origin cannot move); Fix from a selection that holds a dimension fixes the points and
  // curves and leaves the dimension out; fails_when=the origin wins the tie, or Fix falls back to its pick tool;
  // why_new=package 7 (sketch-tool UI triage); seam=sketchSelAt, preselectionCall.
  it("prefers a movable point at the origin, and Fix skips dimensions", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 5]], infer: false } }, "a line from the origin");
    const sk = activeSketch()!;
    const o = screenOf([0, 0]);
    const start = (sk.curves[0] as { start: string }).start;
    expect(start).not.toBe("origin");
    expect(sketchSelAt(sk, o.x, o.y)).toEqual({ kind: "skpoint", id: start });
    const call = preselectionCall("sketch.constraint.fix", [{ kind: "skpoint", id: start }, { kind: "skcons", id: "k9" }, { kind: "skcurve", id: "l1" }]);
    expect(paramsOf(call)).toEqual({ entities: [start, "l1"] });
    expect(preselectionCall("sketch.constraint.fix", [{ kind: "skcons", id: "k9" }])).toBeNull();
  });
});

describe("dimension layout", () => {
  const view = (constraints: SketchView["constraints"]): SketchView => ({
    stepId: "s",
    frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] },
    points: [{ id: "origin", pos: [0, 0], fixed: true }, { id: "p1", pos: [0, 0], fixed: false }, { id: "p2", pos: [0, 10], fixed: false }, { id: "p3", pos: [10, 0], fixed: false }, { id: "p4", pos: [10, 10], fixed: false }],
    curves: [{ id: "l1", type: "line", start: "p1", end: "p2", construction: false }, { id: "l2", type: "line", start: "p1", end: "p3", construction: false }, { id: "l3", type: "line", start: "p3", end: "p4", construction: false }],
    constraints,
    profiles: [],
    report: { status: "ok", dof: 0, redundant: [], conflicting: [], solver: "solidcraft" },
  } as unknown as SketchView);
  const project = (p: readonly [number, number]) => ({ x: p[0] * 10, y: -p[1] * 10 });

  // Value: protects=upstream bc18e7c15 (#12482), f8d2d90a1 (#44), d089302e1 (#11800) and 8b98f6c7e (#1155): an unplaced
  // length's text on a vertical line sits far enough out that its box keeps 8 px clear of the line; a text that would
  // land on another steps a row clear of it; an angle's arc follows its text into the opposite sector; lengths say
  // "mm"; fails_when=a wide value covers its line, two texts overlap, or the arc stays across from its text;
  // why_new=package 7 (sketch-tool UI triage); seam=layoutDimensions.
  it("keeps texts clear of their lines and of each other", () => {
    const [tall] = layoutDimensions(view([{ id: "k1", kind: { kind: "length", curve: "l1", value: 10 }, driven: false }]), project, 0.1);
    expect(tall!.text).toBe("10.00 mm");
    expect(Math.abs(tall!.at.x - 0) - tall!.half.w).toBeGreaterThanOrEqual(8 - 1e-9);
    // Two lengths whose texts are both asked to sit at the same place: the second steps a row away.
    const same = layoutDimensions(view([
      { id: "k1", kind: { kind: "length", curve: "l2", value: 10 }, driven: false, textAt: [5, 3] },
      { id: "k2", kind: { kind: "length", curve: "l3", value: 10 }, driven: false, textAt: [5, 3] },
    ]), project, 0.1);
    const [a, b] = [same[0]!, same[1]!];
    expect(Math.abs(a.at.x - b.at.x) >= a.half.w + b.half.w - 0.5 || Math.abs(a.at.y - b.at.y) >= a.half.h + b.half.h - 0.5).toBe(true);
    // An angle of 90° between l2 (along X) and l1 (along Y) with its text down-left: the arc is drawn there.
    const [ang] = layoutDimensions(view([{ id: "k3", kind: { kind: "angle", a: "l2", b: "l1", value: Math.PI / 2 }, driven: false, textAt: [-4, -4] }]), project, 0.1);
    const mid = ang!.arcs[0]![Math.floor(ang!.arcs[0]!.length / 2)]!;
    expect(mid.x).toBeLessThan(0);
    expect(mid.y).toBeGreaterThan(0); // screen y grows downward
  });

  /** An angle's drawing back in sketch coordinates, on a sketch with a line from each `lines` pair, 0.1 mm to a pixel. */
  const angleDrawing = (lines: readonly (readonly [P2, P2])[], kind: Record<string, unknown>, textAt?: P2) => {
    const sk = {
      ...view([{ id: "k1", kind, driven: false, ...(textAt ? { textAt } : {}) }] as unknown as SketchView["constraints"]),
      points: lines.flatMap(([a, b], i) => [{ id: `l${i + 1}.start`, pos: a, fixed: false }, { id: `l${i + 1}.end`, pos: b, fixed: false }]),
      curves: lines.map((_, i) => ({ id: `l${i + 1}`, type: "line", start: `l${i + 1}.start`, end: `l${i + 1}.end`, construction: false })),
    } as unknown as SketchView;
    const d = layoutDimensions(sk, project, 0.1)[0]!;
    const back = (q: { x: number; y: number }): P2 => [q.x / 10, -q.y / 10];
    return { at: back(d.at), arcs: d.arcs.map((a) => a.map(back)), rays: d.lines.map(([a, b]) => [back(a), back(b)] as const), tips: d.arrows.map((t) => back(t[0])), tails: d.arrows.map((t) => back({ x: (t[1].x + t[2].x) / 2, y: (t[1].y + t[2].y) / 2 })) };
  };
  const degrees = ([x, y]: P2) => ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;

  // Value: protects=a tester's report of 2026-12-22 (an octagon's 135° corners, some arcs outside it) and upstream
  // dims.rs dim_frame: an angle with no text of its own, or with its text just outside both of its sectors, is drawn
  // between its two lines whichever way each was drawn, and its arc reaches round to the text; fails_when=the arc lands
  // in the opposite sector, away from the lines, or stops short of its text; why_new=the sector choice was not ported;
  // seam=layoutDimensions.
  it("draws an angle between its lines whichever way they were drawn", () => {
    // A 135° corner at the origin: one line along +x, one up and to the left.
    const x: readonly [P2, P2] = [[0, 0], [20, 0]], up: readonly [P2, P2] = [[0, 0], [-14, 14]];
    const turned = ([a, b]: readonly [P2, P2]) => [b, a] as const;
    for (const [a, b, flip] of [[x, up, false], [turned(x), turned(up), false], [turned(x), up, true], [x, turned(up), true]] as const) {
      const kind = { kind: "angle", a: "l1", b: "l2", value: (3 * Math.PI) / 4, ...(flip ? { flip } : {}) };
      const d = angleDrawing([a, b], kind);
      expect(d.arcs).toHaveLength(1);
      expect(degrees(d.at)).toBeCloseTo(67.5, 6);
      expect(Math.hypot(...d.at)).toBeCloseTo(4.8, 9);
      expect(d.tips.map(degrees).map((t) => Math.round(t) % 360)).toEqual([0, 135]);
      // The text 10° below the x line, in neither sector: the arc stays, and a second one reaches from it to the text.
      const past: P2 = [4 * Math.cos(Math.PI / 18), -4 * Math.sin(Math.PI / 18)];
      const p = angleDrawing([a, b], kind, past);
      expect(p.arcs).toHaveLength(2);
      expect(degrees(p.arcs[0]![Math.floor(p.arcs[0]!.length / 2)]!)).toBeCloseTo(67.5, 0);
      expect(p.arcs[1]!.map(degrees).every((t) => t > 350 - 1e-6 || t < 1e-6)).toBe(true);
    }
  });

  // Value: protects=upstream dims.rs an_angle_dimension_reaches_the_lines_it_measures (#15610) and dim_layout_sized:
  // lines that do not meet have rays from where they cross out to them, lines that do stop just past the arc; an angle
  // too narrow for its arrows has them outside, pointing in; a line's own negative angle is drawn below the x direction;
  // fails_when=the dimension floats away from its lines, the arrows overlap, or the arc is on the wrong side;
  // why_new=not ported before; seam=layoutDimensions.
  it("ties an angle to its lines by rays, and puts the arrows of a narrow one outside", () => {
    const far = angleDrawing([[[0, 0], [100, 0]], [[0, 10], [100, 20]]], { kind: "angle", a: "l1", b: "l2", value: Math.atan(0.1) });
    for (const [i, end] of ([[0, 0], [0, 10]] as const).entries()) {
      expect(far.rays[i]![1][0]).toBeCloseTo(end[0], 6);
      expect(far.rays[i]![1][1]).toBeCloseTo(end[1], 6);
    }
    // The narrow arc's arrows (0.1 rad at 4.8 mm, under 2.5 arrows of 0.9 mm): the tail of each is outside the sector.
    const sector = (q: P2) => Math.atan2(q[1], q[0] + 100);
    expect(sector(far.tails[0]!)).toBeLessThan(0);
    expect(sector(far.tails[1]!)).toBeGreaterThan(Math.atan(0.1));
    const met = angleDrawing([[[0, 0], [20, 0]], [[0, 0], [0, 20]]], { kind: "angle", a: "l1", b: "l2", value: Math.PI / 2 });
    expect(met.rays.map(([, end]) => Math.hypot(...end))).toEqual([expect.closeTo(5.2, 9), expect.closeTo(5.2, 9)]);
    const below = angleDrawing([[[0, 0], [10, -10]]], { kind: "line_angle", curve: "l1", value: -Math.PI / 4 });
    expect(degrees(below.at)).toBeCloseTo(337.5, 6);
  });
});

describe("conflicting constraints", () => {
  // Value: protects=upstream fe265d74b (#7244): while the sketch's constraints conflict, the points and curves a failing
  // constraint holds (and the curves those points belong to) are drawn in the conflict colour; a sketch that solves has
  // none; fails_when=the conflict shows only on the glyph, not on the geometry; why_new=package 7 (sketch-tool UI
  // triage); seam=conflictHeld, which the scene and the overlay draw from.
  it("names what a failing constraint holds", () => {
    const sk = {
      constraints: [{ id: "k1", kind: { kind: "coincident", a: "p2", b: "p3" }, driven: false }, { id: "k2", kind: { kind: "horizontal", curve: "l9" }, driven: false }],
      curves: [{ id: "l1", type: "line", start: "p1", end: "p2", construction: false }, { id: "l2", type: "line", start: "p3", end: "p4", construction: false }, { id: "l9", type: "line", start: "p5", end: "p6", construction: false }],
      report: { status: "failed", dof: -1, redundant: [], conflicting: ["k1"], solver: "solidcraft" },
    } as unknown as SketchView;
    const held = conflictHeld(sk);
    expect([...held.points].sort()).toEqual(["p2", "p3"]);
    expect([...held.curves].sort()).toEqual(["l1", "l2"]);
    expect(conflictHeld({ ...sk, report: { ...sk.report, status: "ok", conflicting: [] } }).curves.size).toBe(0);
  });
});

describe("a Line chain and Undo", () => {
  // Value: protects=upstream 64a55392d (#10016) and 6b1eb5796 (#11181): Undo during a Line chain takes the last segment
  // away and the chain goes on from the end of the one before; past every segment it goes back to where the chain
  // began; fails_when=Undo ends the chain (the next click starts an unconnected line) or the chain clicks on from a
  // point that is gone; why_new=package 7 (sketch-tool UI triage); seam=start("edit.undo") and the Line tool.
  it("goes back to the end of the segment still there", async () => {
    await sketchOnXY();
    startTool("sketch.line");
    const mods = { ctrl: false, alt: false, shift: false };
    const click = async (p: P2) => {
      const s = screenOf(p);
      toolMove(s.x, s.y, mods);
      await toolClick(s.x, s.y, false);
      await useStore.getState().settled();
    };
    await click([3, 3]);
    await click([23, 7]);
    await click([28, 19]);
    expect(activeSketch()!.curves).toHaveLength(2);
    await start("edit.undo");
    await useStore.getState().settled();
    expect(activeSketch()!.curves).toHaveLength(1);
    expect(useTool.getState().pts.map((p) => p.ref)).toEqual(["l1.end"]);
    await click([12, 22]);
    let sk = activeSketch()!;
    const l1 = sk.curves.find((c) => c.id === "l1") as { end: string };
    const next = sk.curves.find((c) => c.id !== "l1") as { start: string };
    expect(next.start).toBe(l1.end); // joined to the first segment
    await start("edit.undo");
    await start("edit.undo");
    await useStore.getState().settled();
    expect(activeSketch()!.curves).toHaveLength(0);
    expectClose(useTool.getState().pts[0]!.pos, [3, 3], 1e-9); // where the chain began
    await click([9, -6]);
    sk = activeSketch()!;
    const line = sk.curves[0] as { start: string };
    expectClose(sk.points.find((p) => p.id === line.start)!.pos, [3, 3], 1e-9);
  });

  // Value: protects=upstream #10016's Redo half (actions.ts keeps a Line chain for edit.redo as for edit.undo): Redo
  // during a chain brings the segment back and the chain goes on from where it stood, joined to the sketch;
  // fails_when=Redo drops the tool's pending points (the next click starts an unconnected line); why_new=the test above
  // drives Undo only; seam=start("edit.redo") and the Line tool; no_claim=a Redo whose restored segment moves the point
  // the chain stands on.
  it("keeps the chain through Redo", async () => {
    await sketchOnXY();
    startTool("sketch.line");
    const mods = { ctrl: false, alt: false, shift: false };
    const click = async (p: P2) => {
      const s = screenOf(p);
      toolMove(s.x, s.y, mods);
      await toolClick(s.x, s.y, false);
      await useStore.getState().settled();
    };
    await click([3, 3]);
    await click([23, 7]);
    await click([28, 19]);
    await start("edit.undo");
    await useStore.getState().settled();
    expect(useTool.getState().pts.map((p) => p.ref)).toEqual(["l1.end"]);
    await start("edit.redo");
    await useStore.getState().settled();
    expect(activeSketch()!.curves).toHaveLength(2);
    expect(useTool.getState().pts.map((p) => p.ref)).toEqual(["l1.end"]);
    await click([12, 22]);
    const sk = activeSketch()!;
    expect(sk.curves).toHaveLength(3);
    const l1 = sk.curves.find((c) => c.id === "l1") as { end: string };
    expect((sk.curves.at(-1) as { start: string }).start).toBe(l1.end);
  });
});

describe("starting a drawing tool", () => {
  // Value: protects=upstream c1aa8e43d (#17440): a drawing tool starts with nothing selected, so X then switches the
  // drawing mode instead of the curve picked before; Move takes its selection into its dialog; fails_when=Construction
  // after starting the Line tool converts the old selection; why_new=package 7 (sketch-tool UI triage); seam=start.
  it("clears the selection, and Move takes it", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [10, 10], radius: 5 } }, "a circle");
    useStore.setState({ selection: [{ kind: "skcurve", id: "c1" }] });
    await start("sketch.line");
    expect(useStore.getState().selection).toEqual([]);
    await start("sketch.construction");
    expect(drawingLineType()).toBe(1);
    expect(activeSketch()!.curves[0]!.construction).toBe(false);
    await chooseLineType(0);
    endTool();
    useStore.setState({ selection: [{ kind: "skcurve", id: "c1" }] });
    await start("sketch.move");
    // Move opens its dialog with the selection as its Entities (sketch_modify_ui.rs start).
    expect(useStore.getState().dialog).toMatchObject({ kind: "sketchMove", entities: ["c1"] });
  });
});

describe("a tool's click that drifts", () => {
  // Value: protects=upstream #35907 (sketch_moving_click_tests.rs a_click_that_drifts_off_an_existing_point_still_takes_the_point,
  // a_click_that_drifts_on_empty_space_lands_where_it_was_pressed): a click let go within 24 px of its press lands where
  // the button went down, taking the point there; let go further it lands where it is let go; fails_when=the release
  // decides, or a press that moved past the click threshold draws nothing (as NuoCAD's did); why_new=solidcraft port at
  // 0b976da3; seam=toolPress, toolMove, toolClick as the viewport drives them.
  it("lands where the button went down, a drag where it is let go", async () => {
    const mods = { ctrl: true, alt: false, shift: false }; // Ctrl: no grid, so a few pixels are another place
    const click = async (from: { x: number; y: number }, by: number, plain = false) => {
      const m = plain ? { ...mods, ctrl: false } : mods;
      toolMove(from.x, from.y, m);
      toolPress(from.x, from.y);
      toolMove(from.x + by, from.y + by, m);
      await toolClick(from.x + by, from.y + by, by > 2, m);
      await useStore.getState().settled();
      return useTool.getState().pts[0];
    };
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-20, -10], [10, 15]], connect: false, infer: false } }, "a line");
    for (const tool of ["sketch.line", "sketch.circle.center", "sketch.rectangle.two_point", "sketch.arc.three_point"]) {
      const at = async (from: { x: number; y: number }, by: number, plain = false) => {
        startTool(tool);
        const p = await click(from, by, plain);
        endTool();
        return p;
      };
      for (const by of [2, 4, 10, 16]) expect(await at(screenOf([10, 15]), by, true), `${tool}, ${by} px off a point`).toMatchObject({ pos: [10, 15], ref: "l1.end" });
      const empty = screenOf([-12, 12]);
      for (const by of [2, 10]) expectClose([...(await at(empty, by))!.pos], [-12, 12], 1e-6);
      const far = toSketch(activeSketch()!, empty.x + 40, empty.y + 40)!;
      expectClose([...(await at(empty, 40))!.pos], [...far], 1e-6);
    }
    expect(activeSketch()!.curves).toHaveLength(1);
    // A tool that takes geometry takes the curve the press was on.
    startTool("sketch.trim");
    const on = screenOf([-5, 2.5]);
    toolPress(on.x, on.y);
    await toolClick(on.x + 12, on.y - 12, true, mods);
    expect(activeSketch()!.curves).toHaveLength(0);
    endTool();
  });
});

describe("constraint glyphs zoomed out", () => {
  // Value: protects=upstream c0b0369aa (#8980): the glyphs hide when a millimetre of the sketch plane covers less than
  // 2 px on screen, and show again zoomed in; fails_when=15 px glyphs swamp a zoomed-out sketch, or hide at an ordinary
  // zoom; why_new=package 7 (sketch-tool UI triage); seam=layoutGlyphs.
  it("hide below 2 px per mm", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 0]], infer: true } }, "a horizontal line");
    const sk = activeSketch()!;
    const scaled = (k: number) => (p: readonly [number, number]) => ({ x: p[0] * k, y: -p[1] * k });
    expect(layoutGlyphs(sk, scaled(2)).length).toBeGreaterThan(0);
    expect(layoutGlyphs(sk, scaled(1.9))).toEqual([]);
  });
});

describe("Fillet and Chamfer on several corners", () => {
  // Value: protects=upstream 8be56316f (#8998): the corner tools take every corner clicked (a corner clicked again is
  // let go) and cut them alike in one step with `points`; fails_when=a second click replaces the first corner, or each
  // corner needs its own Enter; why_new=package 7 (sketch-tool UI triage); seam=toolClick and enterBoxes.
  it("rounds every corner clicked in one step", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [25, 15] } }, "a rectangle");
    startTool("sketch.fillet");
    for (const c of [[5, 5], [25, 5], [25, 15], [25, 15]] as const) {
      const s = screenOf(c);
      await toolClick(s.x, s.y, false);
    }
    expect(useTool.getState().pts).toHaveLength(2); // the third corner clicked twice is let go
    setBox(0, "2");
    const steps = rt.ops.foldedSteps().length;
    await enterBoxes();
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    expect(rt.ops.foldedSteps().at(-1)!.params).toMatchObject({ radius: 2 });
    expect(activeSketch()!.curves.filter((c) => c.type === "arc")).toHaveLength(2);
  });

  // Value: protects=the merge of the several-corner picks (#8998) with the two-curve pick (#1824): a curve clicked
  // while corner points are picked starts a curve pair, a corner point clicked while a curve is picked starts a corner
  // list, and Enter sends whichever pick is current; fails_when=a curve click is ignored or keeps the corners picked, or
  // Enter sends a corner list instead of the pair; why_new=merge of origin/main into package 7; seam=toolClick and enterBoxes.
  it("switches between corner points and a corner's two curves", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [25, 15] } }, "a rectangle");
    startTool("sketch.fillet");
    const click = async (c: readonly [number, number]) => {
      const s = screenOf(c);
      await toolClick(s.x, s.y, false);
    };
    await click([15, 5]); // a curve first
    await click([25, 5]); // then a corner point: a corner list of one
    expect(useTool.getState().pts.map((q) => q.ref)).toEqual(useTool.getState().picks);
    expect(useTool.getState().pts).toHaveLength(1);
    await click([5, 5]);
    expect(useTool.getState().pts).toHaveLength(2);
    await click([5, 10]); // a curve while corners are picked starts a pair
    expect([useTool.getState().pts, useTool.getState().boxes]).toEqual([[], []]);
    await click([15, 5]);
    const [a, b] = useTool.getState().picks;
    expect([a, b].every((id) => id && activeSketch()!.curves.some((c) => c.id === id))).toBe(true);
    setBox(0, "2");
    const steps = rt.ops.foldedSteps().length;
    await enterBoxes();
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    const params = rt.ops.foldedSteps().at(-1)!.params as Record<string, unknown>;
    expect(params).toMatchObject({ a, b, radius: 2 });
    expect([params["point"], params["points"]]).toEqual([undefined, undefined]);
    expect(activeSketch()!.curves.filter((c) => c.type === "arc")).toHaveLength(1);
  });

  // Value: protects=#8998's let-go and the corner list for a two-value tool: the only corner clicked again leaves
  // nothing to cut (no boxes, Enter writes nothing); two corners take both typed distances in one step, each its own
  // chamfer, the values kept from the first corner's boxes; fails_when=a let-go corner leaves its boxes up and Enter
  // cuts nothing or the wrong corner, a second corner resets the typed values, or `distance2` is dropped for a list;
  // why_new=the tests above drive Fillet's one value only; seam=toolClick, setBox and enterBoxes; no_claim=which
  // distance goes along which side (upstream's order).
  it("lets the last corner go, and chamfers two corners at two distances", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [25, 15] } }, "a rectangle");
    startTool("sketch.chamfer.two_distance");
    const click = async (c: readonly [number, number]) => {
      const s = screenOf(c);
      await toolClick(s.x, s.y, false);
    };
    const steps = rt.ops.foldedSteps().length;
    await click([5, 5]);
    expect(useTool.getState().boxes).toHaveLength(2);
    await click([5, 5]);
    expect([useTool.getState().pts, useTool.getState().picks, useTool.getState().boxes]).toEqual([[], [], []]);
    await enterBoxes();
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().length).toBe(steps);
    await click([5, 5]);
    setBox(0, "2");
    setBox(1, "3");
    await click([25, 15]);
    expect(useTool.getState().boxes.map((b) => b.text)).toEqual(["2", "3"]);
    await enterBoxes();
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    const params = rt.ops.foldedSteps().at(-1)!.params as Record<string, unknown>;
    expect(params).toMatchObject({ distance: 2, distance2: 3 });
    expect((params["points"] as string[]).length).toBe(2);
    expect(activeSketch()!.curves.filter((c) => c.type === "line")).toHaveLength(6);
    expect(useTool.getState().pts).toEqual([]);
  });
});

describe("typing a new dimension's value", () => {
  // Value: protects=upstream 8fb046aaa (#11584): while a value is typed for a new dimension, the sketch is previewed at
  // that value (nothing is written), a value that does not parse previews nothing, and Esc takes the preview down;
  // fails_when=the geometry only moves on Enter, or a dropped dimension leaves its preview up; why_new=package 7
  // (sketch-tool UI triage); seam=setDimensionText and the store's preview.
  it("previews the sketch at the typed value", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [25, 5]], infer: false } }, "a line");
    startTool("sketch.dimension");
    const on = screenOf([15, 5]);
    await toolClick(on.x, on.y, false);
    for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
    const rev = rt.ops.getState().revision;
    setDimensionText("30");
    for (let i = 0; i < 100 && !useStore.getState().preview; i++) await new Promise((r) => setTimeout(r, 2));
    const shown = useStore.getState().preview!.snapshot.sketches.find((k) => k.stepId === activeSketch()!.stepId)!;
    const l = shown.curves.find((c) => c.id === "l1") as { start: string; end: string };
    const [a, b] = [shown.points.find((p) => p.id === l.start)!.pos, shown.points.find((p) => p.id === l.end)!.pos];
    expect(Math.hypot(b[0] - a[0], b[1] - a[1])).toBeCloseTo(30, 6);
    expect(rt.ops.getState().revision).toBe(rev);
    setDimensionText("3x");
    for (let i = 0; i < 100 && useStore.getState().preview; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useStore.getState().preview).toBeNull();
    setDimensionText("28");
    for (let i = 0; i < 100 && !useStore.getState().preview; i++) await new Promise((r) => setTimeout(r, 2));
    toolEscape();
    for (let i = 0; i < 100 && useStore.getState().preview; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useStore.getState().preview).toBeNull();
  });
});

describe("the hovered glyph's label", () => {
  // Value: protects=upstream 9c4970d2b (#10794, glyph_label_rect): the label sits above the glyph and the pointer, where
  // no cursor reaches; at the top of the view left of them; at the top-left corner below them past the cursor's reach;
  // fails_when=the label sits at pointer + (12, 12) under the arrow; why_new=package 7 (sketch-tool UI triage);
  // seam=glyphLabelAt.
  it("stays clear of the cursor", () => {
    const size = { w: 60, h: 20 }, bounds = { w: 800, h: 600 };
    const glyph = (x: number, y: number) => ({ x: x - 7.5, y: y - 7.5, w: 15, h: 15 });
    expect(glyphLabelAt({ x: 400, y: 300 }, glyph(398, 302), size, bounds)).toEqual({ left: 390.5, top: 268.5 });
    expect(glyphLabelAt({ x: 400, y: 10 }, glyph(398, 12), size, bounds)).toEqual({ left: 324.5, top: 2 });
    expect(glyphLabelAt({ x: 20, y: 10 }, glyph(22, 12), size, bounds)).toEqual({ left: 14.5, top: 48 });
  });
});

describe("drawing tools' value boxes", () => {
  // Value: protects=upstream 46438b14a (#12208) and c6bd384a2 (#10543): a box whose reach holds the pointer moves beside
  // it, so the click meant for the next point reaches the sketch; boxes that overlap are set 2 px apart, below the
  // earlier one or above it at the bottom edge; the centre arc's Radius box sits out past the cursor; fails_when=a box
  // sits on the pointer or on another box; why_new=package 7 (sketch-tool UI triage); seam=valueBoxAt, boxesApart, live.
  it("keep off the pointer and off each other", () => {
    const area = { width: 800, height: 600 };
    expect(valueBoxAt({ x: 400, y: 300 }, area, { x: 380, y: 295 })).toEqual({ left: 392, top: 289 });
    expect(valueBoxAt({ x: 400, y: 300 }, area, { x: 600, y: 600 })).toEqual({ left: 366, top: 289 });
    expect(boxesApart([{ left: 100, top: 100 }, { left: 120, top: 110 }, null], area)).toEqual([{ left: 100, top: 100 }, { left: 120, top: 126 }, null]);
    expect(boxesApart([{ left: 100, top: 570 }, { left: 120, top: 576 }], area)).toEqual([{ left: 100, top: 570 }, { left: 120, top: 544 }]);
    // Three crowded boxes: upstream's walk moves the third below the second, onto the first; it takes the nearest free
    // place instead, above the second, and none of the three covers another (/code-review finding).
    const three = boxesApart([{ left: 100, top: 290 }, { left: 100, top: 250 }, { left: 110, top: 262 }], area);
    expect(three).toEqual([{ left: 100, top: 290 }, { left: 100, top: 250 }, { left: 110, top: 224 }]);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(Math.abs(three[i]!.left - three[j]!.left) < 76 && Math.abs(three[i]!.top - three[j]!.top) < 24, `${i} ${j}`).toBe(false);
    const [radius] = live("sketch.arc.center_point", [[0, 0]], [10, 0], 0.1);
    expect(radius!.value).toBeCloseTo(10, 9);
    expectClose(radius!.at, [15, 0], 1e-9); // 2.5 × 20 px past the cursor along the radius
  });
});

describe("a line drawn on a perpendicular inference", () => {
  // Value: protects=the QA finding that only the through-centre snap on a rim added its constraint: a free end snapped
  // "⊥" (no point argument) keeps its inference through placed() and the Perpendicular lands; fails_when=placed() drops
  // the inference of an end with no ref; why_new=package 7 QA; seam=toolMove/toolClick.
  it("adds the Perpendicular", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a slanted line");
    startTool("sketch.line");
    const mods = { ctrl: false, alt: false, shift: false };
    for (const q of [[30, 0], [25.2, 10.2]] as const) {
      const s = screenOf(q);
      toolMove(s.x, s.y, mods);
      if (q[0] === 25.2) expect(useTool.getState().hover?.label).toBe("⊥");
      await toolClick(s.x, s.y, false);
      await useStore.getState().settled();
    }
    expect(activeSketch()!.constraints.some((c) => c.kind.kind === "perpendicular")).toBe(true);
  });
});

describe("the small view and dialog ports", () => {
  // Value: protects=upstream be873036 (#4834) and 04dc68d9 (#3446): a pixel wheel event that moves sideways or less
  // than 40 px is a trackpad swipe (pan; Shift orbits), and so is any event within 100 ms of one; a 100 px notch alone,
  // a wheel in lines, or a pinch (Ctrl) zooms; fails_when=a swipe zooms, or a mouse notch pans; why_new=package 7 (the
  // "if cheap" small ports); seam=wheelAction.
  it("tells a trackpad swipe from a wheel notch", () => {
    const ev = (dx: number, dy: number, mods: { ctrl?: boolean; shift?: boolean; mode?: number } = {}) => ({ deltaMode: mods.mode ?? 0, deltaX: dx, deltaY: dy, ctrlKey: mods.ctrl ?? false, shiftKey: mods.shift ?? false, metaKey: false, altKey: false });
    expect(wheelAction(ev(0, 100), 0)).toBe("zoom"); // a notch
    expect(wheelAction(ev(0, 12), 1000)).toBe("pan"); // a small vertical swipe
    expect(wheelAction(ev(0, 120), 1050)).toBe("pan"); // still the swipe: within 100 ms
    expect(wheelAction(ev(0, 120), 2000)).toBe("zoom"); // the swipe ended
    expect(wheelAction(ev(8, 0, { shift: true }), 3000)).toBe("orbit");
    expect(wheelAction(ev(3, 2, { ctrl: true }), 4000)).toBe("zoom"); // a pinch
    expect(wheelAction(ev(0, 3, { mode: 1 }), 5000)).toBe("zoom"); // lines
  });

  // Value: protects=upstream 8cbde001 (#5058): Ctrl+1…7 turn the view to Front, Back, Left, Right, Top, Bottom,
  // Isometric (camera.rs StandardView::angles), keeping target and distance; fails_when=a digit turns to the wrong view
  // or is taken as a tool key; why_new=package 7; seam=the keydown listener.
  it("turns to the standard views with Ctrl+1…7", async () => {
    await sketchOnXY();
    const key = await standInKeys();
    const views = [[0, 0], [Math.PI, 0], [Math.PI / 2, 0], [-Math.PI / 2, 0], [0, Math.PI / 2 - 1e-4], [0, -(Math.PI / 2 - 1e-4)], [-Math.PI / 4, 0.6154797086703874]];
    for (let i = 0; i < 7; i++) {
      key(String(i + 1), { ctrl: true });
      const g = camera.goal();
      expect([g.yaw, g.pitch], `Ctrl+${i + 1}`).toEqual(views[i]);
      expect(g.distance).toBe(60);
    }
    expect(useStore.getState().tool).toBeNull();
  });

  // Value: protects=upstream eef9a688 (#6101) and f11ad0ce (#4592): a refusal naming what to pick ("select …",
  // "pick …", also after a "<Command>: " prefix) is guidance, not an error; Combine, Loft, Mirror, both patterns and
  // Sweep have written help; fails_when=a missing pick shows as a red error, or the help is lost; why_new=package 7;
  // seam=missingPick, COMMAND_HELP.
  it("shows a missing pick as a hint, and has help for six more tools", () => {
    expect(missingPick("select a plane first")).toBe(true);
    expect(missingPick("Fillet: pick an edge")).toBe(true);
    expect(missingPick("pickle")).toBe(false);
    expect(missingPick("the fillet radius is too large for the edge")).toBe(false);
    for (const id of ["solid.combine", "solid.loft", "solid.mirror", "solid.pattern.circular", "solid.pattern.rectangular", "solid.sweep"]) expect(COMMAND_HELP[id], id).toMatch(/Use it/);
  });
});

describe("value boxes beside a panel", () => {
  // Value: protects=upstream 97b9e7c98 (#18030, sketch_dims.rs Room): a value box that would land under a panel floating
  // over the viewport (the Sketch Palette here) moves to the nearest open place beside it, and one in open space beside
  // the panel stays where it is; fails_when=the box sits under the palette, or open space next to a panel counts as
  // off screen; why_new=package 7; seam=valueBoxAt with a Room.
  it("keep to the open space between the panels", () => {
    const palette = { left: 564, top: 168, width: 236, height: 300 };
    const room = { width: 800, height: 600, obstacles: [palette] };
    // At (600, 250): the box would start at 566, under the palette; it moves left of it.
    const moved = valueBoxAt({ x: 600, y: 250 }, room);
    expect(moved).toEqual({ left: 564 - 76, top: 239 });
    expect(roomFits(room, moved.left, moved.top)).toBe(true);
    // Below the palette, in open space at the right edge: it stays.
    expect(valueBoxAt({ x: 700, y: 520 }, room)).toEqual({ left: 666, top: 509 });
    // Two boxes under the palette: both beside it, and apart.
    const two = boxesApart([valueBoxAt({ x: 620, y: 300 }, room), valueBoxAt({ x: 620, y: 305 }, room)], room);
    expect(two.every((p) => p && roomFits(room, p.left, p.top))).toBe(true);
  });
});

describe("a driven dimension nothing fixes any more", () => {
  // Value: protects=upstream ea9ea7bba (#10018, dim_view.rs freed/make_driving): a driven dimension the sketch no longer
  // determines opens at its measured value, and Enter makes it driving at the typed value in one step
  // (sketch.toggle_driven `value`); one the sketch determines still refuses; toggle_driven refuses a value with driven
  // true, a non-number or a length not above zero; fails_when=the editor refuses every driven dimension, or the value
  // takes two steps; why_new=package 7 (sketch-tool UI triage); seam=startDimensionEdit, applyDimensionEdit.
  it("opens at its measured value and drives at the typed one", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [25, 5]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entities: ["l1.start", "l1.end"] } }, "fix it");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], driven: true } }, "a reference length");
    const dim = activeSketch()!.constraints.find((c) => "value" in c.kind)!.id;
    startDimensionEdit(dim);
    for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useDimEdit.getState().id).toBeNull(); // the fixes still determine it
    const fixes = activeSketch()!.constraints.filter((c) => c.kind.kind === "fix").map((c) => c.id);
    await mutated({ op: "sketch.edit", command: "sketch.delete", params: { entities: [fixes[1]!] } }, "free one end");
    startDimensionEdit(dim);
    for (let i = 0; i < 50 && !useDimEdit.getState().id; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useDimEdit.getState()).toMatchObject({ id: dim, text: "20 mm", freed: true });
    const steps = rt.ops.foldedSteps().length;
    useDimEdit.setState({ text: "30" });
    await applyDimensionEdit();
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    const c = activeSketch()!.constraints.find((x) => x.id === dim)!;
    expect(c.driven).toBe(false);
    expect((c.kind as { value: number }).value).toBeCloseTo(30, 9);
    // The command's own refusals.
    for (const params of [{ constraint: dim, driven: true, value: 3 }, { constraint: dim, driven: false, value: -2 }, { constraint: dim, driven: false, value: "3 +" }]) {
      const r = rt.handle({ kind: "preview", call: { op: "sketch.edit", command: "sketch.toggle_driven", params } } as never) as { ok?: boolean; kind: string };
      expect(r.kind === "preview" ? r.ok : false, JSON.stringify(params)).toBe(false);
    }
  });

  // Value: protects=the freed editor takes a negative value for a sided distance: Enter drives it in one
  // sketch.toggle_driven step that flips the free end to the other side at the magnitude (upstream's parameters.change
  // after make_driving); fails_when=applyDimensionEdit's freed call stops counting as flipping and the editor asks for a
  // length above zero, as before this branch; why_new=the AutoConstrain test below types negative into a driving
  // dimension (dimensionEditCall), not a freed one; seam=none; no_claim=the flip itself (sketch-create.test.ts).
  it("drives a freed reference distance typed negative on the other side", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [25, 5]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entities: ["l1.start"] } }, "fix its start");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1.start", "l1.end"], driven: true } }, "a reference distance");
    const dim = activeSketch()!.constraints.find((c) => c.kind.kind === "distance")!.id;
    startDimensionEdit(dim);
    for (let i = 0; i < 50 && !useDimEdit.getState().id; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useDimEdit.getState()).toMatchObject({ id: dim, freed: true });
    const steps = rt.ops.foldedSteps().length;
    useDimEdit.setState({ text: "-8" });
    await applyDimensionEdit();
    await useStore.getState().settled();
    expect(useStore.getState().status?.error ?? false).toBe(false);
    expect(useDimEdit.getState().id).toBeNull();
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    const end = activeSketch()!.points.find((p) => p.id === "l1.end")!.pos;
    expect(Math.hypot(end[0] + 3, end[1] - 5)).toBeLessThan(1e-6);
    const c = activeSketch()!.constraints.find((x) => x.id === dim)!;
    expect(c).toMatchObject({ driven: false, kind: { kind: "distance", value: expect.closeTo(8, 9) } });
  });
});

describe("double-clicking another dimension while editing", () => {
  // Value: protects=upstream ce5d2733a (#15792): with one dimension's value open, switching to another applies the typed
  // value first and then opens the other; a value that does not apply keeps the editor on the first, nothing switched;
  // fails_when=the typed value is lost on the switch, or a bad value lets it switch; why_new=package 7; seam=
  // switchDimensionEdit.
  it("applies the typed value, then opens the other", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [25, 15] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20 } }, "width");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], value: 10 } }, "height");
    const [w, h] = activeSketch()!.constraints.filter((c) => "value" in c.kind).map((c) => c.id);
    startDimensionEdit(w!);
    useDimEdit.setState({ text: "abc" });
    await switchDimensionEdit(h!);
    expect(useDimEdit.getState().id).toBe(w); // nothing switched
    useDimEdit.setState({ text: "24" });
    await switchDimensionEdit(h!);
    await useStore.getState().settled();
    expect(useDimEdit.getState().id).toBe(h);
    expect((activeSketch()!.constraints.find((c) => c.id === w)!.kind as { value: number }).value).toBeCloseTo(24, 9);
  });
});

describe("the Line and Polygon tools' boxes", () => {
  const room = { width: 800, height: 600 };
  const W = 76, H = 24;
  /** Whether a box covers the segment from a to b (sampled along it). */
  const covers = (box: { left: number; top: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    Array.from({ length: 101 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / 100, y: a.y + ((b.y - a.y) * i) / 100 })).some((p) => p.x >= box.left && p.x <= box.left + W && p.y >= box.top && p.y <= box.top + H);
  const apart = (p: { left: number; top: number }, q: { left: number; top: number }) => Math.abs(p.left - q.left) >= W || Math.abs(p.top - q.top) >= H;

  // Value: protects=upstream 7c4156c0d (#12180, line_input_positions): on a horizontal, vertical, slanted or short line,
  // and near the view's edge, neither the Length nor the Angle box covers the line or the other, Length beside the
  // middle and Angle on the other side; fails_when=a box sits on a vertical line (the fixed 20 px sketch offset did) or
  // on the other box; why_new=package 7 (sketch-tool UI triage); seam=lineBoxPositions.
  it("keep the Line tool's boxes off the line and each other", () => {
    for (const [a, b] of [
      [{ x: 100, y: 300 }, { x: 500, y: 300 }],
      [{ x: 400, y: 100 }, { x: 400, y: 500 }],
      [{ x: 100, y: 500 }, { x: 600, y: 120 }],
      [{ x: 400, y: 300 }, { x: 412, y: 305 }],
      [{ x: 790, y: 20 }, { x: 790, y: 580 }],
    ] as const) {
      const [len, ang] = lineBoxPositions(a, b, room);
      expect(covers(len!, a, b), JSON.stringify([a, b])).toBe(false);
      expect(covers(ang!, a, b), JSON.stringify([a, b])).toBe(false);
      expect(apart(len!, ang!)).toBe(true);
    }
    // Horizontal: Length beside the middle, and the two boxes on opposite sides of the line.
    const [len, ang] = lineBoxPositions({ x: 100, y: 300 }, { x: 500, y: 300 }, room);
    expect(Math.sign(len!.top + H / 2 - 300)).toBe(-Math.sign(ang!.top + H / 2 - 300));
    expect(Math.abs(len!.left + W / 2 - 300)).toBeLessThan(1);
  });

  // Value: protects=upstream ec526d2b3 (#10035, polygon_input_positions): the polygon's boxes stack in one column 8 px
  // apart above its screen bounds, or below them at the top edge, never inside them; fails_when=the boxes sit inside
  // the polygon (dims.ts live put them at the radius's middle); why_new=package 7; seam=polygonBoxPositions.
  it("stack the Polygon tool's boxes beside the polygon", () => {
    const boxes = polygonBoxPositions({ x: 300, y: 200 }, { x: 500, y: 400 }, 2, room);
    expect(boxes).toEqual([{ left: 362, top: 136 }, { left: 362, top: 168 }]);
    const low = polygonBoxPositions({ x: 300, y: 10 }, { x: 500, y: 200 }, 2, room);
    expect(low[0]!.top).toBe(208); // no room above: below
  });
});

describe("a click on a point under a value box", () => {
  // Value: protects=upstream e77c55549 (#10600): a press on the tool's value box that lands on a sketch point is the
  // tool's click there (the Line tool ends its segment on that point), while one away from any point is not; fails_when=
  // the box swallows the click and the tool never sees it; why_new=package 7 (sketch-tool UI triage); seam=
  // clickThroughBox (the box's own pointer handler is React).
  it("goes to the tool", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [20, 10] } }, "a point");
    const pid = activeSketch()!.points.find((p) => p.pos[0] === 20)!.id;
    startTool("sketch.line");
    const s0 = screenOf([0, 10]);
    toolMove(s0.x, s0.y, { ctrl: false, alt: false, shift: false });
    await toolClick(s0.x, s0.y, false);
    const empty = screenOf([10, 25]);
    expect(await clickThroughBox(empty.x, empty.y)).toBe(false);
    const at = screenOf([20, 10]);
    expect(await clickThroughBox(at.x, at.y)).toBe(true);
    await useStore.getState().settled();
    const line = activeSketch()!.curves.find((c) => c.type === "line") as { end: string };
    expect(line.end).toBe(pid);
  });
});

describe("Edit Sketch with no one sketch picked", () => {
  // Value: protects=upstream ab665ee3b (#9705, lib.rs start_sketch_edit): with two finished sketches and nothing
  // selected, Edit Sketch lists them by name instead of opening the last, and a row opens that sketch; one sketch picked
  // (here its timeline feature) opens at once; fails_when=it silently opens the last sketch, or a pick is ignored;
  // why_new=package 7 (sketch-tool UI triage); seam=start("sketch.edit") and the choice menu's store.
  it("asks which sketch", async () => {
    await connected();
    for (const plane of ["XY", "XZ"]) {
      await mutated({ op: "sketch.create", params: { plane } }, "a sketch");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 5] } }, "a rectangle");
      await mutated({ op: "sketch.finish", params: {} }, "done");
    }
    useChoiceMenu.setState(null, true);
    await start("sketch.edit");
    const menu = useChoiceMenu.getState()!;
    const rows = menu.items.filter((i): i is { label: string; run: () => void } => typeof i === "object" && "label" in i);
    expect(rows.map((r) => r.label)).toEqual(["Sketch1", "Sketch2"]);
    rows[0]!.run();
    await useStore.getState().settled();
    for (let i = 0; i < 50 && useStore.getState().snapshot?.state.activeSketch == null; i++) await new Promise((r) => setTimeout(r, 2));
    const first = useStore.getState().snapshot!.sketches[0]!.stepId;
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(first);
    await mutated({ op: "sketch.finish", params: {} }, "done again");
    useChoiceMenu.setState(null, true);
    const second = useStore.getState().snapshot!.sketches[1]!.stepId;
    useStore.setState({ selection: [{ kind: "feature", step: second }] });
    await start("sketch.edit");
    for (let i = 0; i < 50 && useStore.getState().snapshot?.state.activeSketch == null; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useChoiceMenu.getState()).toBeNull();
    expect(useStore.getState().snapshot!.state.activeSketch).toBe(second);
  });

  // Value: protects=lib.rs start_sketch_edit's other branches (#9705): two of three sketches picked, the menu offers
  // only those two; a design with no sketch says so and opens no menu; fails_when=the menu lists every sketch whatever
  // is picked, or opens empty with no sketch; why_new=the test above picks none or one of two, where the picked and
  // the full list coincide; seam=start("sketch.edit") and the choice menu's store; no_claim=the open sketch's own
  // entities picked (one open sketch is that sketch).
  it("offers only the sketches picked, and says when there is none", async () => {
    await connected();
    useChoiceMenu.setState(null, true);
    await start("sketch.edit");
    expect(useChoiceMenu.getState()).toBeNull();
    expect(useStore.getState().status).toMatchObject({ error: true, text: "Edit Sketch: there is no sketch to edit" });
    for (const plane of ["XY", "XZ", "YZ"]) {
      await mutated({ op: "sketch.create", params: { plane } }, "a sketch");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 5] } }, "a rectangle");
      await mutated({ op: "sketch.finish", params: {} }, "done");
    }
    const [k1, , k3] = useStore.getState().snapshot!.sketches.map((k) => k.stepId);
    useStore.setState({ selection: [{ kind: "feature", step: k1! }, { kind: "sketch", step: k3! }] });
    await start("sketch.edit");
    const rows = useChoiceMenu.getState()!.items.filter((i): i is { label: string; run: () => void } => typeof i === "object" && "label" in i);
    expect(rows.map((r) => r.label)).toEqual(["Sketch1", "Sketch3"]);
    expect(useStore.getState().snapshot!.state.activeSketch).toBeNull();
    useChoiceMenu.setState(null, true);
  });
});

describe("the grid a point lands on", () => {
  // Value: protects=upstream cf9706890 (#7114, #9843, view.rs sketch_grid_point/sketch_grid_free) with a 10 mm drawn
  // grid and its 1 mm lattice: a pointer within one fine step of a crossing lands on it; a pointer exactly on a lattice
  // point keeps that value; past a fine step the crossing takes it only when the lattice cannot hold it and it is no
  // more than two steps away; a lined-up point takes a crossing only on a drawn line; fails_when=everything lands on the
  // 1 mm lattice (the crossing the user aims at is missed) or exact values are carried off; why_new=package 7;
  // seam=gridPoint, gridFree.
  it("is a crossing of the drawn grid when the pointer means it", () => {
    expect(gridPoint([19.4, 30.6], 10)).toEqual([20, 30]); // within a fine step of (20, 30)
    expect(gridPoint([19, 30], 10)).toEqual([19, 30]); // exactly on the lattice: kept
    expect(gridPoint([18.6, 31.4], 10)).toEqual([20, 30]); // lattice 0.57 mm off (over a quarter step), crossing 1.98 mm: taken
    expect(gridPoint([18.5, 31.5], 10)).toEqual([19, 32]); // crossing 2.12 mm away, past two fine steps: the lattice
    expect(gridPoint([18.1, 31.9], 10)).toEqual([18, 32]); // lattice 0.14 mm off holds it, crossing 2.69 mm
    expect(gridFree(19.4, 30, 10)).toBe(20); // lined up with a drawn line
    expect(gridFree(19.4, 31, 10)).toBe(19); // lined up off the drawn grid: the lattice
    expect(gridPoint([3.3004, 0.1], 1)).toEqual([3.3, 0.1]); // a 1 mm grid: its 0.1 mm lattice, exact decimals
  });
});

describe("alignment guides", () => {
  // Value: protects=upstream b72165fd3 (#7903), 313d2bdb4 (#8694) and cce337f83 (#9105), inference.rs Tracking: hovering
  // a circle's centre remembers it, and the pointer within 6 px of its horizontal (and over 8 px away) shows one guide
  // from the centre to the pointer's foot; a second reference (a line's midpoint) is kept too, and near where their axes
  // meet both guides end there; a free point counts only while a drawing tool waits; snapping off hides the guides;
  // fails_when=no guide shows, a third reference keeps the oldest, or points wake with no tool; why_new=package 7;
  // seam=track (pure) and trackPointer.
  it("follow the two most recent references", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 20], radius: 4 } }, "a circle");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[30, -10], [40, 0]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [-20, -20] } }, "a point");
    const sk = activeSketch()!, p = projector(sk);
    const at = (q: P2) => p(q)!;
    let t = EMPTY_TRACKING;
    const move = (q: P2, points = false) => {
      const s = at(q);
      const r = track(t, sk, p, s, q, points);
      t = r.tracking;
      return r.guides;
    };
    move([0.2, 20.1]); // wake the centre
    expect(t.anchor).toEqual({ kind: "curve", id: "c1" });
    const g = move([25, 20.05]);
    expect(g).toHaveLength(1);
    expectClose(g[0]![0], [0, 20], 1e-9);
    expectClose(g[0]![1], [25, 20], 1e-9);
    move([35, -5]); // the line's midpoint
    expect([t.anchor, t.previous]).toEqual([{ kind: "curve", id: "l1" }, { kind: "curve", id: "c1" }]);
    const meet = move([35.05, 19.95]); // the line's vertical meets the centre's horizontal at (35, 20)
    expect(meet).toHaveLength(2);
    for (const [, end] of meet) expectClose(end, [35, 20], 1e-9);
    move([-20, -20]); // a free point: not with no drawing tool
    expect(t.anchor).toEqual({ kind: "curve", id: "l1" });
    move([-20, -20], true);
    expect([t.anchor, t.previous]).toEqual([{ kind: "point", id: activeSketch()!.points.find((q) => q.pos[0] === -20)!.id }, { kind: "curve", id: "l1" }]);
    // Through the viewport: snapping off hides them.
    const s = at([25, 20.05]);
    trackPointer(at([0.2, 20.1]).x, at([0.2, 20.1]).y, { ctrl: false, alt: false, shift: false }, false);
    trackPointer(s.x, s.y, { ctrl: false, alt: false, shift: false }, false);
    expect(useTracking.getState().guides.length).toBeGreaterThan(0);
    trackPointer(s.x, s.y, { ctrl: true, alt: false, shift: false }, false);
    expect(useTracking.getState().guides).toEqual([]);
    // Held, it sets nothing more: the guides are not drawn again on every move (/code-review finding).
    let sets = 0;
    const stop = useTracking.subscribe(() => sets++);
    for (let i = 0; i < 3; i++) trackPointer(s.x + i, s.y, { ctrl: true, alt: false, shift: false }, false);
    stop();
    expect(sets).toBe(0);
  });
});

describe("a whole chain or region for Mirror", () => {
  // Value: protects=upstream 6c764dce0 (#8390): a curve's chain is every curve joined to it end to end; a region's
  // curves are its outline and its holes; with Mirror running, a click inside a region adds its curves to what is
  // mirrored and a second click takes them out; fails_when=only the clicked curve is taken, a hole is left out, or an
  // open chain picks up a curve it does not touch; why_new=package 7; seam=curveChain, profileCurves, toolClick.
  it("picks the chain and the region with its hole", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [25, 15] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [15, 10], radius: 2 } }, "a hole");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[40, 0], [40, 20]], infer: false } }, "an axis");
    const sk = activeSketch()!;
    expect(curveChain(sk, "l1").sort()).toEqual(["l1", "l2", "l3", "l4"]);
    expect(curveChain(sk, "l5")).toEqual(["l5"]);
    expect(profileCurves(sk, [7, 7])!.sort()).toEqual(["c1", "l1", "l2", "l3", "l4"]);
    expect(profileCurves(sk, [60, 60])).toBeNull();
    startTool("sketch.mirror");
    const inside = screenOf([7, 7]);
    await toolClick(inside.x, inside.y, false);
    expect(useStore.getState().selection.map((q) => (q as { id: string }).id).sort()).toEqual(["c1", "l1", "l2", "l3", "l4"]);
    await toolClick(inside.x, inside.y, false);
    expect(useStore.getState().selection).toEqual([]);
  });
});

/** Holds every dry run the store sends until `release` (a slow worker), so a test can act while one is out. */
function holdDryRuns(): { waiting: () => number; release: () => Promise<unknown>; restore: () => void } {
  const orig = useStore.getState().dryRun;
  let gates: (() => unknown)[] = [];
  useStore.setState({ dryRun: ((call: never) => new Promise((res) => gates.push(() => {
    const r = orig(call);
    res(r);
    return r;
  }))) as never });
  return {
    waiting: () => gates.length,
    /** Lets the held dry runs go; resolves once they have answered. */
    release: () => {
      const g = gates;
      gates = [];
      return Promise.all(g.map((f) => f()));
    },
    restore: () => useStore.setState({ dryRun: orig }),
  };
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 2));
};

describe("fixes from the package 7 /ship review", () => {
  const mods = { ctrl: false, alt: false, shift: false };

  // Value: protects=the freed editor (#10018) against two review findings: an untouched one left for another dimension
  // stays a reference, Enter without typing drives it at what it measures (no rounded value sent), and once it drives it
  // can be edited again (the amend goes to the toggle step that set its value); fails_when=a switch makes it driving,
  // Enter writes the 3-decimal text, or the second edit says it has no value; why_new=/ship review pass 1 (state
  // machines, red team); seam=startDimensionEdit, switchDimensionEdit, applyDimensionEdit.
  it("keeps an untouched freed dimension a reference, and edits it again once it drives", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [25.00004, 5]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entities: ["l1.start"] } }, "fix one end");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], driven: true } }, "a reference length");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 20], [15, 20]], infer: false } }, "another line");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], value: 10 } }, "its length");
    const [dim, other] = activeSketch()!.constraints.filter((c) => "value" in c.kind).map((c) => c.id);
    startDimensionEdit(dim!);
    await until(() => useDimEdit.getState().id === dim);
    await switchDimensionEdit(other!);
    await useStore.getState().settled();
    expect(activeSketch()!.constraints.find((c) => c.id === dim)!.driven).toBe(true);
    expect(useDimEdit.getState().id).toBe(other);
    useDimEdit.setState({ id: null });
    startDimensionEdit(dim!);
    await until(() => useDimEdit.getState().id === dim);
    await applyDimensionEdit();
    await useStore.getState().settled();
    let c = activeSketch()!.constraints.find((x) => x.id === dim)!;
    expect(c.driven).toBe(false);
    expect((c.kind as { value: number }).value).toBeCloseTo(20.00004, 9); // measured, not the shown "20 mm"
    const steps = rt.ops.foldedSteps().length;
    startDimensionEdit(dim!);
    useDimEdit.setState({ text: "30" });
    await applyDimensionEdit();
    await useStore.getState().settled();
    c = activeSketch()!.constraints.find((x) => x.id === dim)!;
    expect((c.kind as { value: number }).value).toBeCloseTo(30, 9);
    expect(rt.ops.foldedSteps().length).toBe(steps); // an amend of the toggle step
    expect(rt.ops.foldedSteps().at(-1)).toMatchObject({ command: "sketch.toggle_driven", params: { constraint: dim, value: 30 } });
    // A value for a dimension that already drives sets it (a replay whose earlier switch to a reference was retracted
    // keeps the step's intent).
    await mutated({ op: "sketch.edit", command: "sketch.toggle_driven", params: { constraint: other!, driven: false, value: 12 } }, "12 long");
    expect((activeSketch()!.constraints.find((x) => x.id === other)!.kind as { value: number }).value).toBeCloseTo(12, 9);
  });

  // Value: protects=a negative value typed into a dimension whose step holds no value (AutoConstrain's) flips its free side
  // through sketch.toggle_driven, and a later edit (an amend of that toggle step) reads its sign from the side the point is
  // on now, as upstream's parameters.change: negative flips back, positive keeps the side; a negative size is still
  // refused by the editor; fails_when=the editor asks for a length above zero on the toggle_driven path (TODOS "Sketch:
  // what the 2026-11-22 round left"), or the amend of the toggle step is not counted as flipping; why_new=the core flip
  // (sketch-create.test.ts); seam=dimensionEditCall's flips, applyDimensionEdit.
  it("flips an AutoConstrain distance typed negative, and back on a second edit", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [20, 15], radius: 5 } }, "a circle");
    await mutated({ op: "sketch.edit", command: "sketch.auto_constrain", params: {} }, "constrain it");
    const kinds = new Map(activeSketch()!.constraints.map((c) => [c.kind.kind, c.id] as const));
    const centre = () => activeSketch()!.points.find((p) => p.id === "c1.center")!.pos;
    startDimensionEdit(kinds.get("distance_x")!);
    useDimEdit.setState({ text: "-14" });
    await applyDimensionEdit();
    await useStore.getState().settled();
    expect(useDimEdit.getState().id).toBeNull();
    expect(centre()[0]).toBeCloseTo(-14, 6);
    const steps = rt.ops.foldedSteps().length;
    startDimensionEdit(kinds.get("distance_x")!);
    useDimEdit.setState({ text: "-9" });
    await applyDimensionEdit();
    await useStore.getState().settled();
    // An amend of the toggle step: read from the side the centre is on now, so -9 turns it back to the right.
    expect(rt.ops.foldedSteps().length).toBe(steps);
    expect(centre()[0]).toBeCloseTo(9, 6);
    // A positive value keeps the side, from the left as from the right.
    for (const [typed, x] of [["4", 4], ["-6", -6], ["11", -11]] as const) {
      startDimensionEdit(kinds.get("distance_x")!);
      useDimEdit.setState({ text: typed });
      await applyDimensionEdit();
      await useStore.getState().settled();
      expect(centre()[0], typed).toBeCloseTo(x, 6);
    }
    startDimensionEdit(kinds.get("diameter")!);
    useDimEdit.setState({ text: "-6" });
    await applyDimensionEdit();
    expect(useDimEdit.getState().id).toBe(kinds.get("diameter")); // refused in the editor: a size is never negative
    useDimEdit.setState({ id: null });
  });

  // Value: protects=dimensionAmend's toggle lookup against Cancel Sketch: a toggle_driven step of a cancelled Edit Sketch
  // session is retracted and no longer decides where an edit goes; fails_when=the dead toggle (driven true) makes the
  // driving dimension say it has no value to change; why_new=/ship review pass 2 (red team); seam=cancelSketch,
  // startDimensionEdit, applyDimensionEdit.
  it("edits a dimension whose toggle was cancelled with its sketch session", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [25, 5]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20 } }, "its length");
    const sketch = activeSketch()!.stepId;
    const dim = activeSketch()!.constraints.find((c) => "value" in c.kind)!.id;
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await start("sketch.edit"); // the design's one sketch opens again
    await useStore.getState().settled();
    expect(activeSketch()?.stepId).toBe(sketch);
    await mutated({ op: "sketch.edit", command: "sketch.toggle_driven", params: { constraint: dim, driven: true } }, "make it a reference");
    await cancelSketch();
    await useStore.getState().settled();
    await start("sketch.edit");
    await useStore.getState().settled();
    expect(activeSketch()!.constraints.find((c) => c.id === dim)!.driven).toBe(false);
    startDimensionEdit(dim);
    useDimEdit.setState({ text: "26" });
    await applyDimensionEdit();
    await useStore.getState().settled();
    expect(useStore.getState().status?.error ?? false).toBe(false);
    expect((activeSketch()!.constraints.find((c) => c.id === dim)!.kind as { value: number }).value).toBeCloseTo(26, 9);
  });

  // Value: protects=the freed editor's dry run against Esc: an answer that comes back after Esc opens nothing; fails_when=
  // the late answer reopens the editor the user dismissed; why_new=/ship review pass 1 (state machines, outside voice);
  // seam=a held dry run and the Esc key.
  it("opens no freed editor after Esc", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [25, 5]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], driven: true } }, "a reference length");
    const dim = activeSketch()!.constraints.find((c) => "value" in c.kind)!.id;
    const key = await standInKeys();
    const held = holdDryRuns();
    try {
      startDimensionEdit(dim);
      await until(() => held.waiting() > 0);
      key("Escape");
      await held.release();
      // gstack-timing-ok: the dry run has answered; one task turn lets its continuation (the late open) run first.
      await new Promise((r) => setTimeout(r, 0));
      expect(useDimEdit.getState().id).toBeNull();
    } finally {
      held.restore();
    }
  });

  // Value: protects=the Line chain while an inference's dry run is out: a click meanwhile starts at the new end, and an
  // Undo that lands meanwhile leaves the inferred constraint out instead of aiming it at the undone line; fails_when=the
  // chain still starts at the previous point (a duplicate segment) or the constraint lands on a line that is gone;
  // why_new=/ship review pass 1 (red team, adversarial); seam=toolClick with a held dry run, start("edit.undo").
  it("moves the chain on before an inference's dry run, and drops the inference after an Undo", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a slanted line");
    startTool("sketch.line");
    const first = screenOf([30, 0]);
    toolMove(first.x, first.y, mods);
    await toolClick(first.x, first.y, false);
    await useStore.getState().settled();
    const held = holdDryRuns();
    try {
      const s = screenOf([25.2, 10.2]);
      toolMove(s.x, s.y, mods);
      expect(useTool.getState().hover?.label).toBe("⊥");
      const click = toolClick(s.x, s.y, false);
      await until(() => held.waiting() > 0);
      const drawn = activeSketch()!.curves.at(-1)!.id;
      expect(useTool.getState().pts.map((p) => p.ref)).toEqual([`${drawn}.end`]);
      await start("edit.undo");
      await useStore.getState().settled();
      await held.release();
      await click;
      await useStore.getState().settled();
      expect(activeSketch()!.constraints.some((c) => c.kind.kind === "perpendicular")).toBe(false);
      expect(useStore.getState().status?.error ?? false).toBe(false);
    } finally {
      held.restore();
    }
  });

  // Value: protects=Construction mode in the drawing's own step: a rectangle drawn in it is one step whose params say
  // construction, one Undo takes it all away, and X pressed between a shape's clicks keeps its first corner;
  // fails_when=the switch is a second step (Undo leaves normal, extrudable curves) or X drops the pending corner;
  // why_new=/ship review pass 1 (outside voice, adversarial); seam=the Rectangle tool and the X key.
  it("draws construction geometry in one step, and X keeps a shape's corner", async () => {
    const rt = await sketchOnXY();
    const key = await standInKeys();
    startTool("sketch.rectangle.two_point");
    const a = screenOf([5, 5]), b = screenOf([25, 15]);
    toolMove(a.x, a.y, mods);
    await toolClick(a.x, a.y, false);
    key("x");
    expect(drawingLineType()).toBe(1);
    expect(useTool.getState().pts).toHaveLength(1);
    const steps = rt.ops.foldedSteps().length;
    toolMove(b.x, b.y, mods);
    await toolClick(b.x, b.y, false);
    await useStore.getState().settled();
    expect(rt.ops.foldedSteps().length).toBe(steps + 1);
    expect(rt.ops.foldedSteps().at(-1)!.params).toMatchObject({ construction: true });
    expect(activeSketch()!.curves.every((c) => c.construction)).toBe(true);
    await start("edit.undo");
    await useStore.getState().settled();
    expect(activeSketch()!.curves).toHaveLength(0);
    key("x");
  });

  // Value: protects=a typed value's preview after its text crosses into another orientation: the draft and the preview
  // take the kind Enter will place there; fails_when=the preview keeps the old kind while Enter places another;
  // why_new=/ship review pass 1 (outside voice, red team); seam=the Dimension tool, toolMove, commitDimension.
  it("previews a typed dimension as the kind its text position makes", async () => {
    const rt = await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a slanted line");
    startTool("sketch.dimension");
    const on = screenOf([10, 5]);
    await toolClick(on.x, on.y, false);
    await until(() => useTool.getState().dim !== null);
    const kindNow = () => useTool.getState().dim!.draft!.constraint.kind.kind;
    const above = screenOf([10, 30]);
    toolMove(above.x, above.y, mods);
    await until(() => kindNow() === "distance_x");
    setDimensionText("16");
    const right = screenOf([45, 5]);
    toolMove(right.x, right.y, mods);
    await until(() => kindNow() === "distance_y");
    expect(kindNow()).toBe("distance_y");
    await commitDimension();
    await useStore.getState().settled();
    const placed = activeSketch()!.constraints.filter((c) => "value" in c.kind).at(-1)!;
    expect(placed.kind.kind).toBe("distance_y");
    expect((placed.kind as { value: number }).value).toBeCloseTo(16, 9);
    expect(rt.ops.foldedSteps().at(-1)!.command).toBe("sketch.dimension");
  });

  // Value: protects=Mirror's region pick among nested loops: the hole taken is the ring's own inner square, not the
  // innermost one that shares its centre and corner count; fails_when=holes are matched by centroid and vertex count; why_new=/ship review
  // pass 1 (outside voice, adversarial); seam=profileCurves.
  it("takes a ring's own hole among nested squares", async () => {
    await sketchOnXY();
    // Three nested squares about one centre: every loop has 4 corners and the same centroid.
    for (const h of [15, 10, 5]) await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [15 - h, 15 - h], p1: [15 + h, 15 + h] } }, `a square of half-side ${h}`);
    const sk = activeSketch()!;
    const lines = (from: number) => [0, 1, 2, 3].map((k) => `l${from + k}`);
    expect(profileCurves(sk, [2, 15])!.sort()).toEqual([...lines(1), ...lines(5)].sort());
    expect(profileCurves(sk, [7, 15])!.sort()).toEqual([...lines(5), ...lines(9)].sort());
  });

  // Value: protects=picking on a short line with no tool out: its ends stay pickable where they lie within the midpoint's
  // 8 px, the middle still takes the midpoint; fails_when=the midpoint wins over a nearer end; why_new=/ship review
  // pass 1 (adversarial); seam=sketchSelAt.
  it("lets a short line's ends win over its midpoint", async () => {
    await sketchOnXY();
    const px = pixelSize(camera.get());
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [5 + 10 * px, 5]], infer: false } }, "a 10 px line");
    const sk = activeSketch()!;
    const l = sk.curves[0] as { start: string };
    const end = screenOf([5, 5]);
    expect(sketchSelAt(sk, end.x, end.y)).toEqual({ kind: "skpoint", id: l.start });
    const mid = screenOf([5 + 5 * px, 5]);
    expect(sketchSelAt(sk, mid.x, mid.y)).toEqual({ kind: "skmid", id: sk.curves[0]!.id });
  });

  // Value: protects=the Dimension tool's click on another dimension while one's value is typed: the typed value applies
  // first, as a double-click does (#15792); fails_when=the click opens the other editor and drops the typed value;
  // why_new=/ship review pass 1 (red team); seam=toolClick on a dimension's text.
  it("applies the typed value before the Dimension tool opens another", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [25, 15] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20 } }, "width");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], value: 10 } }, "height");
    const [w, h] = activeSketch()!.constraints.filter((c) => "value" in c.kind).map((c) => c.id);
    startTool("sketch.dimension");
    startDimensionEdit(w!);
    useDimEdit.setState({ text: "24" });
    const sk = activeSketch()!;
    const text = layoutDimensions(sk, projector(sk), pixelSize(camera.get())).find((d) => d.id === h)!;
    await toolClick(text.at.x, text.at.y, false);
    await useStore.getState().settled();
    expect(useDimEdit.getState().id).toBe(h);
    expect((activeSketch()!.constraints.find((c) => c.id === w)!.kind as { value: number }).value).toBeCloseTo(24, 9);
  });
});

describe("fixes from the second package 7 /ship review", () => {
  const mods = { ctrl: false, alt: false, shift: false };

  // Value: protects=main's Offset dialog meeting the midpoint pick: with midpoints left out (as the dialog asks), a
  // click at a line's middle is the line; fails_when=the dialog's pick sees a midpoint there and the click does nothing;
  // why_new=second /ship review (red team); seam=sketchSelAt's option; no_claim=the viewport's two call sites passing it.
  it("lets the Offset dialog take a line at its middle", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a line");
    const sk = activeSketch()!;
    const mid = screenOf([10, 5]);
    expect(sketchSelAt(sk, mid.x + 3, mid.y)).toEqual({ kind: "skmid", id: "l1" });
    expect(sketchSelAt(sk, mid.x + 3, mid.y, { midpoints: false })).toEqual({ kind: "skcurve", id: "l1" });
  });

  // Value: protects=X with a line's midpoint selected: it switches that line, not the sketch's drawing mode;
  // fails_when=the midpoint counts as nothing selected and every later curve is drawn as construction; why_new=second
  // /ship review (red team); seam=the X key.
  it("switches the line whose midpoint is selected", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a line");
    const key = await standInKeys();
    useStore.setState({ selection: [{ kind: "skmid", id: "l1" }] });
    key("x");
    await useStore.getState().settled();
    expect(activeSketch()!.curves[0]!.construction).toBe(true);
    expect(drawingLineType()).toBe(0);
  });

  // Value: protects=main's spline preview closing on its first point: the preview state keeps the pointer for the spline
  // tools; fails_when=previewState drops cursorPx for them and the closing preview never shows; why_new=second /ship
  // review (red team); seam=previewState.
  it("keeps the pointer in the spline tools' preview state", () => {
    const st = { ...useTool.getState(), cursorPx: { x: 3, y: 4 } };
    expect(previewState("sketch.spline.fit_point")(st).cursorPx).toEqual({ x: 3, y: 4 });
    expect(previewState("sketch.spline.control_point")(st).cursorPx).toEqual({ x: 3, y: 4 });
    expect(previewState("sketch.line")(st).cursorPx).toBeNull();
  });

  // Value: protects=a value typed in an existing dimension's editor while the Dimension tool is on: a click on a line
  // applies it first; fails_when=the tool's own value box takes the keyboard and the editor closes unapplied; why_new=
  // second /ship review (adversarial); seam=toolClick.
  it("applies the open editor's value before the Dimension tool picks a line", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [25, 15] } }, "a rectangle");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20 } }, "width");
    const w = activeSketch()!.constraints.find((c) => "value" in c.kind)!.id;
    startTool("sketch.dimension");
    startDimensionEdit(w);
    useDimEdit.setState({ text: "24" });
    const side = screenOf([25, 10]);
    await toolClick(side.x, side.y, false);
    await useStore.getState().settled();
    expect(useDimEdit.getState().id).toBeNull();
    expect((activeSketch()!.constraints.find((c) => c.id === w)!.kind as { value: number }).value).toBeCloseTo(24, 9);
  });

  // Value: protects=a reference dimension's editor opened by the Dimension tool and left as it opened: the tool's next
  // click closes it and the dimension stays a reference; fails_when=the click applies the untouched freed editor and
  // makes the reference driving; why_new=second /ship review pass 2 (testing, red team); seam=toolClick.
  it("leaves an untouched reference dimension a reference when the Dimension tool clicks on", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [25, 5]], infer: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], driven: true } }, "a reference length");
    const dim = activeSketch()!.constraints.find((c) => "value" in c.kind)!.id;
    startTool("sketch.dimension");
    startDimensionEdit(dim);
    await until(() => useDimEdit.getState().id === dim);
    expect(useDimEdit.getState()).toMatchObject({ id: dim, freed: true });
    const on = screenOf([7, 5]); // on the line, clear of the dimension's text at its middle
    await toolClick(on.x, on.y, false);
    await useStore.getState().settled();
    expect(useDimEdit.getState().id).toBeNull();
    expect(activeSketch()!.constraints.find((c) => c.id === dim)!.driven).toBe(true);
  });

  // Value: protects=the drawing mode's lifetime: leaving a sketch ends Construction mode, so the same sketch opened again
  // draws Normal; fails_when=the mode is keyed by the sketch only and survives Finish; why_new=second /ship review
  // (adversarial); seam=lineType's store subscription.
  it("starts Normal when the same sketch is opened again", async () => {
    await sketchOnXY();
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [20, 10]], infer: false } }, "a line");
    const key = await standInKeys();
    key("x");
    expect(drawingLineType()).toBe(1);
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await start("sketch.edit");
    await useStore.getState().settled();
    expect(activeSketch()).not.toBeNull();
    expect(drawingLineType()).toBe(0);
  });
});

describe("the sketch context menu's Horizontal and Vertical rows", () => {
  // Upstream context_menu_aligns_multiple_ordinary_and_mixed_points (#34264): the rows show for two or more points and
  // midpoints, a constraint glyph among them changes nothing, each run is one step and the selection stays for the other
  // axis.
  it("line up the selected points in one step each", async () => {
    const rt = await sketchOnXY();
    for (const at of [[10, 10], [35, 25], [70, 50]] as const) await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [...at], connect: false } }, "a point");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[20, 40], [60, 60]], infer: false, connect: false } }, "a line");
    await mutated({ op: "sketch.edit", command: "sketch.constraint.fix", params: { entity: "p1" } }, "the first held");
    const points = ["p1", "p2", "p3"].map((id) => ({ kind: "skpoint" as const, id }));
    const sel = [...points, { kind: "skmid" as const, id: "l1" }, { kind: "skcons" as const, id: activeSketch()!.constraints[0]!.id }];
    expect(labels(alignmentMenuItems(sel))).toEqual(["Horizontal Constraint", "Vertical Constraint", "-"]);
    expect(alignmentMenuItems(points.slice(0, 1))).toEqual([]);
    expect(alignmentMenuItems([...points, { kind: "skcurve", id: "l1" }])).toEqual([]);
    useStore.setState({ selection: sel });
    for (const [i, axis] of [[0, 1], [1, 0]] as const) {
      const steps = rt.ops.foldedSteps().length;
      const row = alignmentMenuItems(useStore.getState().selection)[i] as { run: () => void };
      row.run();
      await useStore.getState().settled();
      expect(rt.ops.foldedSteps()).toHaveLength(steps + 1);
      expect(useStore.getState().selection).toEqual(sel);
      const at = (id: string) => activeSketch()!.points.find((p) => p.id === id)!.pos[axis];
      for (const id of ["p2", "p3"]) expect(at(id)).toBeCloseTo(at("p1"), 6);
      expect((at("l1.start") + at("l1.end")) / 2).toBeCloseTo(at("p1"), 6);
    }
  });
});

describe("Finish Sketch of a sketch opened again", () => {
  // The pocket drawn from the sketch comes before the fillet, so the projected edge is the one before the fillet once the
  // sketch is finished (Replayer staleOutlines): the status line says so, as an agent's reply does.
  it("says in the status line that what the sketch projects changed", async () => {
    const rt = await connected();
    const plate = (await mutated({ op: "execute", id: "solid.box", params: { length: 60, width: 30, height: 10, corner: [0, 0, 0], name: "Plate" } }, "a plate")).feature;
    const sketch = (await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [20, 10], p1: [40, 20] } }, "its outline");
    await finishSketch();
    await mutated({ op: "execute", id: "solid.extrude", params: { sketch, distance: 5, operation: "cut", targets: ["Plate"], profiles: [{ point: [30, 15] }] } }, "a pocket");
    const fillet = (await mutated({ op: "execute", id: "solid.fillet", params: { edges: [{ step: plate, role: "+x|-y" }], radius: 5 } }, "a rounded corner")).feature;
    await mutated({ op: "execute", id: "sketch.edit", params: { sketch } }, "the sketch again");
    await mutated({ op: "sketch.edit", command: "sketch.project", params: { refs: [{ edge: { step: plate, role: "+z|-y" } }] } }, "the front edge");
    expect(await finishSketch()).toBe(true);
    expect(useStore.getState().status).toMatchObject({ error: true, text: expect.stringContaining(`${OUTLINE_BEFORE} step ${fillet} (solid.fillet)`) });
    expect(rt.ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });
});
