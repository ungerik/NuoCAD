// The UI port's logic, apart from React and the DOM: sketch snapping and length entry (ui-egui viewport.rs,
// sketch_dims.rs), the command model and S box scoring (shortcut_box.rs), the command-line parser (palette.rs), the
// orbit camera (render camera.rs), icon recolouring (icon_svg.rs), the dialogs' op calls (dialogs.rs), and the
// timeline's feature list.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import { createSketchOn, defaultProfileSketch, pendingToolAfterSketch, start } from "../src/ui/actions.js";
import { BY_ID, COMMANDS, matchScore, promoted, searchCommands } from "../src/ui/commands.js";
import { extrudeCall, filletCall } from "../src/ui/dialogs/calls.js";
import { parseIconTables, renderIcon, resolveIcon } from "../src/ui/icons/render.js";
import { featureList } from "../src/ui/shell/features.js";
import { parseCommandLine } from "../src/ui/shell/parseLine.js";
import { formatLength, parseLength, snapPoint, type SnapInput } from "../src/ui/sketch/snap.js";
import { axisAligned, boxesFor, dimensionsOf, effective, live, placed, snapAxis, validateBoxes, type DimBox } from "../src/ui/sketch/dims.js";
import { arcThrough, pickSketch, profileAt } from "../src/ui/sketch/geom.js";
import { dimensionText, layoutDimensions, layoutGlyphs } from "../src/ui/sketch/annotate.js";
import { activeSketch, endTool, place, preselectionCall, projector, resetToolPending, startTool, toolClick, useTool } from "../src/ui/sketch/tools.js";
import { dimensionAmend } from "../src/ui/sketch/SketchOverlay.js";
import { dialogKeyTarget } from "../src/ui/dialogs/Dialogs.js";
import { MENU_KEYS, pressClosesMenu } from "../src/ui/shell/Menu.js";
import { mergeMeshes, useStore } from "../src/ui/store.js";
import { syncCamera, view } from "../src/ui/viewport/view.js";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import type { OpResult } from "../src/ops/cadops.js";
import type { SketchView } from "../src/ops/cadops.js";
import { axes, back, camera, cross, dot, gridStep, HOME, interpolate, lookFrom, pan, zoomAt, DEFAULT_CAMERA, halfHeight, sub } from "../src/ui/viewport/camera.js";
import viteConfig from "../vite.config.js";
import { kernel, solver } from "./support.js";

const ICONS = path.resolve(import.meta.dirname, "../src/ui/assets/icons");

describe("sketch snapping", () => {
  const base: SnapInput = { cursor: [10.3, 4.9], px: 0.1, points: [{ id: "p1", pos: [10, 5] }], lines: [{ id: "l1", a: [0, 20], b: [8, 20] }], minor: 1, snapOn: true, suppress: false, midpointsOnly: false };
  // Value: protects=the snap order of ui-egui (a point within 8 + 2 px, then midpoints within 7 px, then the grid at
  // minor/10; Ctrl/Alt suppresses everything but points; Shift takes midpoints only); fails_when=the order or a
  // tolerance changes; why_new=the rectangle tool's snapping is new with the UI; seam=none; no_claim=on-curve and
  // H/V inference (not ported yet).
  it("snaps to points, midpoints and the grid in upstream's order", () => {
    expect(snapPoint(base)).toEqual({ pos: [10, 5], label: "Pt", pointId: "p1" });
    expect(snapPoint({ ...base, cursor: [11, 5] }).label).toBe("Pt"); // 10 px away: 8 px plus the open sketch's 2 px bonus
    expect(snapPoint({ ...base, cursor: [11.1, 5] }).label).toBeNull(); // 11 px away: grid instead
    expect(snapPoint({ ...base, cursor: [11.1, 5] }).pos).toEqual([11.1, 5]);
    expect(snapPoint({ ...base, cursor: [4.3, 19.6] })).toEqual({ pos: [4, 20], label: "Mid" });
    expect(snapPoint({ ...base, cursor: [3.33, 1.27] }).pos).toEqual([3.3, 1.3]); // grid at minor/10
    expect(snapPoint({ ...base, cursor: [3.33, 1.27], suppress: true }).pos).toEqual([3.33, 1.27]);
    expect(snapPoint({ ...base, cursor: [3.33, 1.27], snapOn: false }).pos).toEqual([3.33, 1.27]);
    expect(snapPoint({ ...base, midpointsOnly: true }).label).toBeNull(); // Shift: no points, and no midpoint near
  });

  // Value: protects=what a value box accepts (a number, an optional mm, a decimal comma) and how the UI writes a
  // length back (≤ 3 decimals, trailing zeros trimmed); fails_when=an expression is silently read as a number;
  // why_new=value boxes are new; seam=none; no_claim=expressions (the ExpressionEvaluator is not ported).
  it("parses and formats lengths", () => {
    expect(parseLength("20")).toBe(20);
    expect(parseLength(" 20 mm ")).toBe(20);
    expect(parseLength("2,5")).toBe(2.5);
    expect(parseLength("-3")).toBe(-3);
    expect(parseLength("2*3")).toBeNull();
    expect(parseLength("1 in")).toBeNull();
    expect(formatLength(12.5)).toBe("12.5 mm");
    expect(formatLength(1 / 3)).toBe("0.333 mm");
  });
});

describe("vite.config.ts", () => {
  // Value: protects=vite.config.ts settings the app depends on: the root at src/ui, the CAD runtime as a module worker
  // (OCCT and planegcs are ES modules), and the two WASM packages kept out of dependency pre-bundling, which would
  // move them away from the .wasm URLs the worker passes; fails_when=one of them is dropped (the worker fails to load,
  // or the WASM 404s at startup); why_new=the app build is new; seam=none; no_claim=that the bundle runs (the app-build
  // stage of scripts/test.sh builds it).
  it("keeps the worker and WASM settings the runtime needs", () => {
    const c = viteConfig as { root?: string; worker?: { format?: string }; optimizeDeps?: { exclude?: string[] }; build?: { outDir?: string } };
    expect(c.root).toBe("src/ui");
    expect(c.worker?.format).toBe("es");
    expect(c.optimizeDeps?.exclude).toEqual(expect.arrayContaining(["replicad-opencascadejs", "@salusoft89/planegcs"]));
    expect(c.build?.outDir).toBe("../../dist");
  });
});

describe("sketch tool logic", () => {
  // Value: protects=refine_snap's later stages: a point on a curve within 5.6 px names "on:<curve>:x,y", a line's
  // midpoint "mid:<line>", a point its id, and the cursor aligns with the tool's previous point (H/V, with a guide);
  // fails_when=the order, a tolerance or the id forms change; why_new=the line tool sends these; seam=none.
  it("snaps onto curves and aligns with the previous point", () => {
    const curves = [{ id: "c1", type: "circle" as const, center: [0, 0] as const, r: 10 }, { id: "l1", type: "line" as const, a: [20, -5] as const, b: [20, 5] as const }];
    const base: SnapInput = { cursor: [10.3, 0.2], px: 0.1, points: [], curves, minor: 1, snapOn: true, suppress: false, midpointsOnly: false };
    const on = snapPoint(base);
    expect(on.label).toBe("On");
    expect(on.ref).toMatch(/^on:c1:/);
    expect(snapPoint({ ...base, cursor: [20.2, 0.3] })).toMatchObject({ label: "Mid", ref: "mid:l1" });
    expect(snapPoint({ ...base, cursor: [5, 30.4], prev: [-7, 30] })).toEqual({ pos: [5, 30], label: "H", guide: [[-7, 30], [5, 30]] });
    expect(snapPoint({ ...base, cursor: [-6.6, 40], prev: [-7, 30] })).toMatchObject({ pos: [-7, 40], label: "V" });
    expect(snapPoint({ ...base, points: [{ id: "p4", pos: [10, 0] }] })).toMatchObject({ label: "Pt", ref: "p4" });
  });

  // Value: protects=sketch_dims.rs: the boxes per tool and stage, typed values deciding the next point, the 2.5° axis
  // snap of a line's free end, where the live boxes sit, and what typed values become (roles, mm and degrees);
  // fails_when=a box, a rule or a role name drifts from upstream; why_new=value boxes generalised from the rectangle;
  // seam=none; no_claim=expressions (not ported).
  it("follows sketch_dims.rs for value boxes", () => {
    expect(boxesFor("sketch.line", 1).map((b) => b.label)).toEqual(["Length", "Angle"]);
    expect(boxesFor("sketch.arc.center_point", 2).map((b) => b.label)).toEqual(["Sweep"]);
    expect(boxesFor("sketch.point", 0)).toEqual([]);
    const locked = (label: DimBox["label"], kind: DimBox["kind"], text: string): DimBox => ({ label, kind, text, locked: true });
    const e = effective("sketch.line", [[0, 0]], [locked("Length", "length", "10"), locked("Angle", "angle", "90")], [3, 1]);
    expect(e[0]).toBeCloseTo(0, 9);
    expect(e[1]).toBeCloseTo(10, 9);
    expect(effective("sketch.rectangle.two_point", [[0, 0]], [locked("Width", "length", "30 mm")], [-5, 4])).toEqual([-30, 4]);
    const flat = placed("sketch.line", [[0, 0]], [], { pos: [10, 0.3] }).pos; // within 2.5°: horizontal
    expect(flat[1]).toBe(0);
    expect(flat[0]).toBeCloseTo(Math.hypot(10, 0.3), 12);
    expect(placed("sketch.line", [[0, 0]], [], { pos: [10, 0.3], ref: "p2" })).toEqual({ pos: [10, 0.3], ref: "p2" }); // a snapped point stays
    expect(snapAxis(Math.PI / 2 + 0.01)).toBe(Math.PI / 2);
    expect(axisAligned([0, 0], [0, 5])).toBe(false);
    const lv = live("sketch.circle.center", [[0, 0]], [3, 4], 0.1);
    expect(lv[0]!.value).toBe(10);
    expect(dimensionsOf([locked("Diameter", "length", "12 mm"), { label: "Angle", kind: "angle", text: "5 deg", locked: false }])).toEqual({ diameter: 12 });
    expect(validateBoxes([locked("Width", "length", "-2")])).toContain("positive");
    expect(validateBoxes([locked("Sweep", "angle", "360")])).toContain("Sweep");
  });

  const sketch: SketchView = {
    stepId: "s",
    frame: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] },
    points: [{ id: "origin", pos: [0, 0], fixed: true }, { id: "p1", pos: [10, 0], fixed: false }, { id: "p2", pos: [10, 10], fixed: false }],
    curves: [{ id: "l1", type: "line", start: "p1", end: "p2", construction: false }, { id: "c1", type: "circle", center: "origin", r: 3, construction: false }],
    constraints: [
      { id: "k1", kind: { kind: "vertical", curve: "l1" }, driven: false },
      { id: "k2", kind: { kind: "length", curve: "l1", value: 10 }, driven: false },
      { id: "k3", kind: { kind: "diameter", curve: "c1", value: 6 }, driven: true },
    ],
    closed: false,
    finished: false,
    report: { status: "ok", dof: 2, redundant: [], conflicting: [], solver: "planegcs" },
    profiles: [{ outer: [[-5, -5], [5, -5], [5, 5], [-5, 5]], holes: [[[-1, -1], [1, -1], [1, 1], [-1, 1]]], curves: ["a"], area: 96 }],
  };
  const project = (p: readonly [number, number]) => ({ x: p[0] * 10, y: -p[1] * 10 });

  // Value: protects=viewport.rs pick for sketch entities (points before curves, 8 + 2 px and 6 + 2 px), the profile
  // under a sketch point (a hole is not its profile), and a three-point arc's sense; fails_when=the order or the
  // tolerances change; why_new=the sketch tools pick entities; seam=none.
  it("picks points before curves, profiles without their holes, and arcs through their middle point", () => {
    expect(pickSketch(sketch, project, 101, -5)).toEqual({ kind: "point", id: "p1" });
    expect(pickSketch(sketch, project, 106, -50)).toEqual({ kind: "curve", id: "l1" });
    expect(pickSketch(sketch, project, 120, -50)).toBeNull();
    expect(pickSketch(sketch, project, 30, 0, { points: false })).toEqual({ kind: "curve", id: "c1" });
    expect(profileAt(sketch, [3, 3])).toBe(0);
    expect(profileAt(sketch, [0.5, 0])).toBeNull();
    const arc = arcThrough([10, 0], [-10, 0], [0, -10])!;
    expect(Math.min(...arc.map((p) => p[1]))).toBeCloseTo(-10, 6); // through the lower half
  });

  // Value: protects=dim_view.rs text forms ("12.5", "R…", "Ø…", "30.0°", driven in brackets), a dimension's text at
  // its stored position, and glyphs kept clear of each other and of dimension texts; fails_when=formats or the
  // placement rule drift; why_new=sketch annotations are new; seam=none.
  it("lays out dimensions and glyphs", () => {
    expect(dimensionText({ kind: "radius", curve: "c", value: 2.5 }, false)).toBe("R2.5");
    expect(dimensionText({ kind: "diameter", curve: "c", value: 6 }, true)).toBe("(Ø6)");
    expect(dimensionText({ kind: "angle", a: "l1", b: "l2", value: Math.PI / 6 }, false)).toBe("30.0°");
    const placedAt = { ...sketch, constraints: [{ ...sketch.constraints[1]!, textAt: [14, 5] as const }] };
    const d = layoutDimensions(placedAt, project, 0.1);
    expect(d[0]!.at).toEqual({ x: 140, y: -50 });
    expect(d[0]!.lines.length).toBe(3); // two extension lines and the dimension line
    const glyphs = layoutGlyphs({ ...sketch, constraints: [sketch.constraints[0]!, { id: "k4", kind: { kind: "vertical", curve: "l1" }, driven: false }] }, project);
    expect(glyphs).toHaveLength(2);
    expect(Math.hypot(glyphs[0]!.x - glyphs[1]!.x, glyphs[0]!.y - glyphs[1]!.y)).toBeGreaterThan(15);
  });

  // Value: protects=tools.rs constraint_preselection: a complete selection applies at once in the command's shape;
  // anything incomplete or mixed starts the tool instead; fails_when=a partial selection runs; seam=none.
  it("applies a complete constraint preselection at once", () => {
    expect(preselectionCall("sketch.constraint.horizontal_vertical", [{ kind: "skcurve", id: "l1" }])).toEqual({ op: "sketch.edit", command: "sketch.constraint.horizontal_vertical", params: { line: "l1" } });
    expect(preselectionCall("sketch.constraint.midpoint", [{ kind: "skcurve", id: "l1" }, { kind: "skpoint", id: "p3" }])).toEqual({ op: "sketch.edit", command: "sketch.constraint.midpoint", params: { point: "p3", line: "l1" } });
    expect(preselectionCall("sketch.constraint.coincident", [{ kind: "skpoint", id: "p1" }])).toBeNull();
    expect(preselectionCall("sketch.constraint.parallel", [{ kind: "skcurve", id: "l1" }, { kind: "skcurve", id: "l2" }])).toBeNull();
    expect(preselectionCall("sketch.constraint.fix", [{ kind: "body", id: "B" }])).toBeNull();
  });
});

describe("command model", () => {
  // Value: protects=the S box ranking (prefix 1000−len > word start 800 > substring 600 > letters in order) and the
  // promoted toolbar buttons per panel; fails_when=scores or panel defaults drift from upstream; why_new=toolbar and
  // S box are new; seam=none; no_claim=user customisation of panels (not ported).
  it("scores and promotes as upstream", () => {
    expect(matchScore("Fillet", "fil")).toBe(1000 - 6);
    expect(matchScore("Offset Plane", "pla")).toBe(800);
    expect(matchScore("Midplane", "pla")).toBe(600);
    expect(matchScore("Fillet", "flt")).toBeGreaterThan(0);
    expect(matchScore("Fillet", "xyz")).toBe(0);
    expect(searchCommands("fil", (id) => id === "solid.fillet", [])[0]!.id).toBe("solid.fillet");
    expect(searchCommands("", () => false, ["solid.extrude"])[0]!.id).toBe("solid.extrude");
    expect(promoted("SOLID", "CREATE").map((c) => c.id)).toEqual(["sketch.create", "solid.extrude", "solid.revolve", "solid.sweep"]);
    expect(promoted("SKETCH", "CREATE").map((c) => c.id)).toContain("sketch.rectangle.two_point");
    expect(promoted("SKETCH", "FINISH SKETCH").map((c) => c.id)).toEqual(["sketch.finish"]);
    expect(COMMANDS.length).toBe(167);
  });

  // Value: protects=a command id, an id with JSON, a label with JSON (upstream's own placeholder example, which fails
  // upstream) and a label search all resolve; fails_when=the head split or the label fallback changes; why_new=the
  // command line is new; seam=none; no_claim=command history (upstream keeps none either).
  it("parses command lines", () => {
    expect(parseCommandLine("solid.extrude")).toEqual({ id: "solid.extrude", json: null });
    expect(parseCommandLine('Extrude {"distance": 20}')).toEqual({ id: "solid.extrude", json: '{"distance": 20}' });
    expect(parseCommandLine('solid.extrude{"distance":5}')).toEqual({ id: "solid.extrude", json: '{"distance":5}' });
    expect(parseCommandLine("2-point rect").id).toBe("sketch.rectangle.two_point");
    expect(parseCommandLine("no such thing").id).toBeNull();
  });
});

describe("orbit camera", () => {
  // Value: protects=the camera conventions of render/camera.rs (Z up, home from the front-right-top corner, a right-
  // handed screen basis, zoom about a fixed anchor, 1:1 pan, adaptive grid steps, short-way yaw interpolation);
  // fails_when=a sign or factor changes; why_new=the viewport is new; seam=none; no_claim=perspective (not ported).
  it("keeps upstream's conventions", () => {
    const b = back(HOME);
    expect(b[0]).toBeCloseTo(1 / Math.sqrt(3), 4);
    expect(b[1]).toBeCloseTo(-1 / Math.sqrt(3), 4);
    expect(b[2]).toBeCloseTo(1 / Math.sqrt(3), 4);
    const { right, up } = axes(HOME);
    expect(dot(right, up)).toBeCloseTo(0, 12);
    expect(dot(cross(right, up), b)).toBeCloseTo(1, 12); // right × up = toward the viewer
    expect(up[2]).toBeGreaterThan(0);
    const back2 = lookFrom(b);
    expect(back2.yaw).toBeCloseTo(HOME.yaw, 9);
    expect(back2.pitch).toBeCloseTo(HOME.pitch, 9);

    // The anchor keeps its place on screen: its offset from the target, in half-heights, does not change.
    const anchor = [30, -10, 5] as const;
    const z = zoomAt(DEFAULT_CAMERA, 0.5, anchor);
    const screen = (c: typeof DEFAULT_CAMERA) => {
      const a = axes(c), d = sub(anchor, c.target);
      return [dot(d, a.right) / halfHeight(c), dot(d, a.up) / halfHeight(c)];
    };
    expect(screen(z)[0]).toBeCloseTo(screen(DEFAULT_CAMERA)[0]!, 9);
    expect(screen(z)[1]).toBeCloseTo(screen(DEFAULT_CAMERA)[1]!, 9);
    expect(z.distance).toBe(100);
    const p = pan(DEFAULT_CAMERA, 10, 0, 800);
    expect(Math.hypot(...sub(p.target, DEFAULT_CAMERA.target))).toBeCloseTo((2 * halfHeight(DEFAULT_CAMERA) * 10) / 800, 9);

    expect(gridStep(80)).toEqual({ minor: 5, major: 25 });
    expect(gridStep(13)).toEqual({ minor: 1, major: 5 });
    expect(gridStep(0.25).minor).toBeCloseTo(0.02, 12);
    const mid = interpolate({ ...DEFAULT_CAMERA, yaw: 3 }, { ...DEFAULT_CAMERA, yaw: -3 }, 0.5);
    expect(Math.abs(Math.cos(mid.yaw) - Math.cos(Math.PI))).toBeLessThan(1e-9); // across ±π, not through 0
  });
});

describe("icons", () => {
  const tables = parseIconTables(fs.readFileSync(path.join(ICONS, "aliases.toml"), "utf8"), fs.readFileSync(path.join(ICONS, "palette.toml"), "utf8"));
  // Value: protects=icon roles become theme colours, accents replace the active roles, aliases resolve, and the gap
  // role erases through a mask; and every toolbar command's icon exists in the vendored set; fails_when=a role table
  // or the vendored icons drift from the commands; why_new=icons are vendored with the UI; seam=none; no_claim=pixel
  // equality with upstream's rasteriser.
  it("recolours roles and resolves every command icon", () => {
    expect(resolveIcon("sketch_rect_pattern", tables)).toEqual({ master: "pattern_rect", accent: "sketch" });
    expect(resolveIcon("rect", tables).accent).toBe("sketch");
    expect(resolveIcon("extrude", tables).accent).toBeUndefined();
    const raw = '<svg viewBox="0 0 64 64"><title>T</title><path d="M0 0" fill="#34465b"/><path d="M1 1" fill="#236ead"/><circle r="2" fill="#ffffff"/></svg>';
    const dark = renderIcon(raw, { dark: true, uid: "t" });
    expect(dark).toContain('fill="#d8dfeb"');
    expect(dark).toContain('fill="#2976b8"');
    expect(dark).not.toContain("<title>");
    expect(dark).toMatch(/<mask id="t-gap1"[^>]*>.*fill="#000000".*<\/mask><g mask="url\(#t-gap1\)">/);
    expect(renderIcon(raw, { dark: false, accent: "sketch", uid: "u" })).toContain('fill="#057f45"');
    const files = new Set(fs.readdirSync(path.join(ICONS, "svg")).flatMap((d) => fs.readdirSync(path.join(ICONS, "svg", d)).map((f) => f.replace(/\.svg$/, ""))));
    const missing = COMMANDS.filter((c) => c.icon !== "placeholder" && !files.has(resolveIcon(c.icon, tables).master)).map((c) => c.id);
    expect(missing).toEqual([]);
  });
});

describe("dialog calls", () => {
  const extrude = { kind: "extrude" as const, sketch: "S1", profiles: [["l1", "l2", "l3", "l4"]], distance: "10 mm", direction: "one" as const, reverse: false };
  const profiles = [{ curves: ["l1", "l2", "l3", "l4"] }];
  // Value: protects=the op each dialog state produces (upstream's apply_commands): symmetric and reversed extents, a
  // negative distance flips the side, the picked profiles go as {curves} picks, an edit amends and clears dropped keys
  // with null, unparsable text or no profile is a reason not a call; fails_when=a field maps to the wrong param;
  // why_new=dialogs are new; seam=none; no_claim=preview.
  it("builds extrude and fillet calls", () => {
    expect(extrudeCall(extrude)).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10, profiles } });
    expect(extrudeCall({ ...extrude, direction: "symmetric" })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10, extent: "symmetric", profiles } });
    expect(extrudeCall({ ...extrude, reverse: true })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10, direction: "negative", profiles } });
    expect(extrudeCall({ ...extrude, distance: "-4" })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 4, direction: "negative", profiles } });
    expect(extrudeCall({ ...extrude, distance: "0" })).toBe("extrude distance is zero");
    expect(typeof extrudeCall({ ...extrude, distance: "d1*2" })).toBe("string");
    expect(typeof extrudeCall({ ...extrude, sketch: null, profiles: [] })).toBe("string");
    expect(extrudeCall({ ...extrude, profiles: [] })).toContain("select a profile");
    expect(extrudeCall({ ...extrude, editing: "E1" })).toEqual({ op: "amend", stepId: "E1", params: { distance: 10, extent: null, direction: null, profiles } });
    const edge = { body: "Body1", index: 3, ref: { step: "E1", role: "side:l1|side:l2" }, label: "Body1 · edge 4" };
    expect(filletCall({ kind: "fillet", edges: [], radius: "2" })).toBe("select edges first");
    expect(filletCall({ kind: "fillet", edges: [edge], radius: "2 mm" })).toEqual({ op: "solid.fillet", params: { edges: [edge.ref], radius: 2 } });
    expect(filletCall({ kind: "fillet", edges: [edge], radius: "2", editing: "F1" })).toEqual({ op: "amend", stepId: "F1", params: { edges: [edge.ref], radius: 2 } });
    expect(typeof filletCall({ kind: "fillet", edges: [edge], radius: "0" })).toBe("string");
  });
});

describe("timeline features", () => {
  // Value: protects=the timeline folds a sketch's own steps into one Sketch item (upstream's timeline holds one
  // feature per sketch), numbers items per kind, skips retracted steps, and the extrude dialog's default profile is
  // the last finished sketch no extrude uses; fails_when=sketch ops appear as items or a consumed sketch is offered
  // again; why_new=timeline is new; seam=the runtime protocol; no_claim=rollback (not ported).
  it("lists features and the default profile sketch", () => {
    const rt = new CadRuntime(kernel, solver);
    const run = (call: Parameters<CadRuntime["handle"]>[0]) => rt.handle(call);
    const mutate = (c: object, intent: string) => run({ kind: "mutate", mutation: { call: c as never, intent, expectedRevision: rt.ops.getState().revision } });
    mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    mutate({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "outline");
    mutate({ op: "sketch.finish", params: {} }, "done");
    let snap = rt.snapshot();
    expect(defaultProfileSketch(snap)).toBe(snap.sketches[0]!.stepId);
    mutate({ op: "solid.extrude", params: { distance: 5 } }, "thick");
    snap = rt.snapshot();
    expect(defaultProfileSketch(snap)).toBeNull();
    const f = featureList(snap);
    expect(f.map((x) => [x.name, x.icon])).toEqual([["Sketch1", "sketch"], ["Extrude1", "extrude"]]);
    mutate({ op: "retract", stepId: f[1]!.step }, "drop it");
    expect(featureList(rt.snapshot()).map((x) => x.name)).toEqual(["Sketch1"]);
    expect(BY_ID.get("solid.extrude")?.shortcut).toBe("E");
  });
});

/** The worker transport in-process: each request answered by a CadRuntime on a later tick, as a worker would. */
function inProcess(rt: CadRuntime): Transport {
  const t: Transport = {
    onmessage: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      setTimeout(() => t.onmessage?.({ data: { id, body: rt.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { kind: "ready" } }));
  return t;
}

/** A store connected to a fresh runtime, with no tool, dialog or selection left from an earlier test. */
async function connected(): Promise<CadRuntime> {
  const rt = new CadRuntime(kernel, solver);
  endTool();
  useStore.setState({ dialog: null, selection: [], busy: false });
  await useStore.getState().connect(inProcess(rt));
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, distance: 60 });
  syncCamera(camera.get());
  return rt;
}

async function mutated(call: OpCall, intent: string): Promise<OpResult> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
  return r.result;
}

/** Screen position of a point of the open sketch. */
function screenOf(id: string): { x: number; y: number } {
  const sk = activeSketch()!;
  return projector(sk)(sk.points.find((p) => p.id === id)!.pos)!;
}

describe("app state and sketch tools", () => {
  // Value: protects=mutations go to the runtime one at a time, each reading the revision when it is sent, and busy
  // holds until the last answers; the client keeps exactly the meshes the snapshot references; fails_when=two quick
  // edits both carry the revision before either (the second is a Conflict), busy clears while one is still queued,
  // or meshes of removed bodies pile up; why_new=pre-landing review; seam=an in-process transport over CadRuntime.
  it("queues mutations and keeps the meshes the snapshot uses", async () => {
    const rt = await connected();
    const s = useStore.getState();
    const a = s.mutate({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const b = s.mutate({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    expect(useStore.getState().busy).toBe(true);
    const [ra, rb] = await Promise.all([a, b]);
    expect([ra.ok, rb.ok]).toEqual([true, true]);
    expect(useStore.getState().busy).toBe(false);
    expect(rt.ops.getState().revision).toBe(2);
    const mesh = { positions: new Float32Array(), normals: new Float32Array(), indices: new Uint32Array(), faces: [], lines: new Float32Array(), edges: [] };
    const snap = { ...useStore.getState().snapshot!, bodies: [{ name: "B", step: "x", meshId: "m2", faces: [], edges: [] }, { name: "C", step: "y", meshId: "m3", faces: [], edges: [] }], meshes: { m3: mesh } };
    expect([...mergeMeshes(new Map([["m1", mesh], ["m2", mesh]]), snap).keys()]).toEqual(["m2", "m3"]);
  });

  // Value: protects=a sketch tool ignores clicks while an edit is in flight, and Tangent's click picks curves as its
  // hover does (a corner click names a side, not the corner point); fails_when=a click during an edit builds on the
  // sketch before it, or the click picks the corner point that the hover skipped; why_new=pre-landing review;
  // seam=an in-process transport; no_claim=the hover drawing.
  it("ignores clicks while busy and picks Tangent's curves on click as on hover", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    startTool("sketch.constraint.parallel");
    const corner = screenOf("p2"); // (10, 0): p1 shares the origin
    useStore.setState({ busy: true });
    await toolClick(corner.x, corner.y, false);
    expect(useTool.getState().picks).toEqual([]);
    useStore.setState({ busy: false });
    await toolClick(corner.x, corner.y, false);
    expect(useTool.getState().picks).toEqual(["p2"]); // points first for the other pick tools
    startTool("sketch.constraint.tangent");
    await toolClick(corner.x, corner.y, false);
    expect(useTool.getState().picks).toHaveLength(1);
    expect(activeSketch()!.curves.map((c) => c.id)).toContain(useTool.getState().picks[0]);
  });

  // Value: protects=undo, redo and other commands drop what the tool has pending, and a chained line whose edit was
  // in flight when that happened does not chain from it; Create Sketch cancelled forgets the tool it was opened for;
  // fails_when=the next line starts from an end that undo removed, or a later sketch starts the stale tool;
  // why_new=pre-landing review; seam=an in-process transport.
  it("drops pending tool state on other commands and a cancelled Create Sketch", async () => {
    await connected();
    await start("sketch.line");
    expect(useStore.getState().dialog?.kind).toBe("createSketch");
    expect(pendingToolAfterSketch()).toBe("sketch.line");
    useStore.getState().openDialog(null);
    expect(pendingToolAfterSketch()).toBeNull();
    await start("sketch.line");
    await createSketchOn("XY");
    expect(useStore.getState().tool).toBe("sketch.line");
    await place({ pos: [0, 0] });
    expect(useTool.getState().pts).toHaveLength(1);
    const drawing = place({ pos: [10, 0] });
    resetToolPending(); // undo pressed while the line was being drawn
    await drawing;
    expect(useTool.getState().pts).toEqual([]);
    await place({ pos: [0, 5] });
    await start("edit.undo");
    expect(useTool.getState().pts).toEqual([]);
    expect(useStore.getState().tool).toBe("sketch.line");
  });

  // Value: protects=the inline dimension editor amends the step that placed the dimension with the new value, and only
  // that length changes (the core pins the scale the first dimension applied); a driven dimension has no value to
  // edit; fails_when=the edit rescales the sketch (QA ISSUE-002) or targets another step; why_new=pre-landing QA;
  // seam=an in-process transport.
  it("edits a dimension's value from the inline editor", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 10] } }, "a square");
    const w = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l1"], value: 20, scale_sketch: true } }, "20 wide");
    const edit = dimensionAmend(w.created!.dimensions[0]!, 40)!;
    expect(edit).toEqual({ stepId: w.feature, params: { value: 40 } });
    await mutated({ op: "amend", ...edit }, "40 wide");
    const p3 = activeSketch()!.points.find((p) => p.id === "p3")!.pos;
    expect([p3[0], p3[1]].map((v) => Number(v.toFixed(9)))).toEqual([40, 20]);
    const ref = await mutated({ op: "sketch.edit", command: "sketch.dimension", params: { entities: ["l2"], driven: true } }, "the height, for reference");
    expect(dimensionAmend(ref.created!.dimensions[0]!, 30)).toBeNull();
  });

  // Value: protects=a dialog takes Enter and Esc only from its own fields or with nothing focused, and an open menu
  // keeps Esc, Enter and the arrows from what is behind it while a press on its own button is left to that button;
  // fails_when=Enter in the command line applies the dialog, Esc in a menu also cancels the dialog, or a second click
  // on File reopens the menu; why_new=pre-landing review; seam=stand-in elements (no DOM in the unit lane);
  // no_claim=the React wiring (checked in the browser).
  it("scopes dialog and menu keys", () => {
    const g = globalThis as { document?: unknown };
    const saved = g.document;
    const body = { contains: () => false };
    g.document = { body };
    try {
      const inside = { contains: () => false }, outside = { contains: () => false };
      const dialog = { contains: (n: unknown) => n === inside };
      expect(dialogKeyTarget(inside as unknown as Element, dialog as unknown as Element)).toBe(true);
      expect(dialogKeyTarget(body as unknown as Element, dialog as unknown as Element)).toBe(true);
      expect(dialogKeyTarget(outside as unknown as Element, dialog as unknown as Element)).toBe(false);
    } finally {
      g.document = saved;
    }
    const button = { contains: (n: unknown) => n === button }, menu = { contains: (n: unknown) => n === menu };
    expect(pressClosesMenu(button as unknown as Node, menu as unknown as Element, button as unknown as Element)).toBe(false);
    expect(pressClosesMenu(menu as unknown as Node, menu as unknown as Element, button as unknown as Element)).toBe(false);
    expect(pressClosesMenu({} as Node, menu as unknown as Element, button as unknown as Element)).toBe(true);
    expect(["Escape", "Enter", "ArrowUp", "ArrowDown"].every((k) => MENU_KEYS.has(k))).toBe(true);
    expect(MENU_KEYS.has("l")).toBe(false);
  });

  // Value: protects=a held key acts once: undo, redo, Delete and command keys skip the browser's auto-repeat;
  // fails_when=holding Ctrl+Z undoes the whole history at the repeat rate; why_new=pre-landing review; seam=the
  // keydown listener with stand-in events and a counting mutate; no_claim=focus handling (checked in the browser).
  it("acts once per key press", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const g = globalThis as unknown as { addEventListener: unknown; removeEventListener: unknown; innerWidth: number; innerHeight: number };
    const saved = [g.addEventListener, g.removeEventListener];
    const handlers = new Map<string, (e: unknown) => void>();
    g.addEventListener = (type: string, fn: (e: unknown) => void) => handlers.set(type, fn);
    g.removeEventListener = () => undefined;
    g.innerWidth ??= 800;
    g.innerHeight ??= 600;
    const real = useStore.getState().mutate;
    const calls: string[] = [];
    useStore.setState({ mutate: (call) => (calls.push(call.op), Promise.resolve({ ok: false, error: { code: "Internal", what: "counted", recovery: "", sideEffects: "none", context: {} } })) });
    try {
      const { installKeys } = await import("../src/ui/keys.js");
      installKeys();
      const key = (k: string, repeat: boolean, ctrl = false) => handlers.get("keydown")!({ key: k, repeat, ctrlKey: ctrl, metaKey: false, altKey: false, shiftKey: false, target: { tagName: "DIV" }, preventDefault: () => undefined });
      key("z", true, true);
      key("z", false, true);
      useStore.setState({ selection: [{ kind: "feature", step: useStore.getState().snapshot!.state.steps[0]!.stepId }] });
      key("Delete", true);
      key("Delete", false);
      expect(calls).toEqual(["undo", "retract"]);
      key("L", true);
      expect(useStore.getState().tool).toBeNull();
    } finally {
      useStore.setState({ mutate: real, selection: [] });
      [g.addEventListener, g.removeEventListener] = saved;
    }
  });
});
