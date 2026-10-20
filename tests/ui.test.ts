// The UI port's logic, apart from React and the DOM: sketch snapping and length entry (ui-egui viewport.rs,
// sketch_dims.rs), the command model and S box scoring (shortcut_box.rs), the command-line parser (palette.rs), the
// orbit camera (render camera.rs), icon recolouring (icon_svg.rs), the dialogs' op calls (dialogs.rs), and the
// timeline's feature list.

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import { defaultProfileSketch } from "../src/ui/actions.js";
import { BY_ID, COMMANDS, matchScore, promoted, searchCommands } from "../src/ui/commands.js";
import { extrudeCall, filletCall } from "../src/ui/dialogs/calls.js";
import { parseIconTables, renderIcon, resolveIcon } from "../src/ui/icons/render.js";
import { featureList } from "../src/ui/shell/features.js";
import { parseCommandLine } from "../src/ui/shell/parseLine.js";
import { formatLength, parseLength, snapPoint, type SnapInput } from "../src/ui/sketch/snap.js";
import { axes, back, cross, dot, gridStep, HOME, interpolate, lookFrom, pan, zoomAt, DEFAULT_CAMERA, halfHeight, sub } from "../src/ui/viewport/camera.js";
import { kernel, solver } from "./support.js";

const ICONS = path.resolve(import.meta.dirname, "../src/ui/assets/icons");

describe("sketch snapping", () => {
  const base: SnapInput = { cursor: [10.3, 4.9], px: 0.1, points: [{ id: "p1", pos: [10, 5] }], lines: [{ id: "l1", a: [0, 20], b: [8, 20] }], minor: 1, snapOn: true, suppress: false, midpointsOnly: false };
  // Value: protects=the snap order of ui-egui (a point within 8 px, then midpoints within 7 px, then the grid at
  // minor/10; Ctrl/Alt suppresses everything but points; Shift takes midpoints only); fails_when=the order or a
  // tolerance changes; why_new=the rectangle tool's snapping is new with the UI; seam=none; no_claim=on-curve and
  // H/V inference (not ported yet).
  it("snaps to points, midpoints and the grid in upstream's order", () => {
    expect(snapPoint(base)).toEqual({ pos: [10, 5], label: "Pt", pointId: "p1" });
    expect(snapPoint({ ...base, cursor: [11, 5] }).label).toBeNull(); // 10 px away: grid instead
    expect(snapPoint({ ...base, cursor: [11, 5] }).pos).toEqual([11, 5]);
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
  const extrude = { kind: "extrude" as const, sketch: "S1", distance: "10 mm", direction: "one" as const, reverse: false };
  // Value: protects=the op each dialog state produces (upstream's apply_commands): symmetric and reversed extents, a
  // negative distance flips the side, an edit amends and clears dropped keys with null, unparsable text is a reason
  // not a call; fails_when=a field maps to the wrong param; why_new=dialogs are new; seam=none; no_claim=preview.
  it("builds extrude and fillet calls", () => {
    expect(extrudeCall(extrude)).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10 } });
    expect(extrudeCall({ ...extrude, direction: "symmetric" })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10, extent: "symmetric" } });
    expect(extrudeCall({ ...extrude, reverse: true })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 10, direction: "negative" } });
    expect(extrudeCall({ ...extrude, distance: "-4" })).toEqual({ op: "solid.extrude", params: { sketch: "S1", distance: 4, direction: "negative" } });
    expect(extrudeCall({ ...extrude, distance: "0" })).toBe("extrude distance is zero");
    expect(typeof extrudeCall({ ...extrude, distance: "d1*2" })).toBe("string");
    expect(typeof extrudeCall({ ...extrude, sketch: null })).toBe("string");
    expect(extrudeCall({ ...extrude, editing: "E1" })).toEqual({ op: "amend", stepId: "E1", params: { distance: 10, extent: null, direction: null } });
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
    mutate({ op: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }, "outline");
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
