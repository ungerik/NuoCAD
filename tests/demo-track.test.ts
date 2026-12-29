// The session track generated for a demo (src/runtime/demo-track.ts; "Feature demos" D2 in
// docs/plans/2026-11-18-construction-replay.md): what a replay of a demo shows beside its steps, made from its script.

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { SketchView } from "../src/ops/cadops.js";
import { clicksOf, DEMO_TRACK_ID, demoTrack, dialogOf, lastSection, type DemoStep } from "../src/runtime/demo-track.js";
import { recordCalls, type CallsFile } from "../src/runtime/record.js";
import { captionFor, dialogFields, parseTrack, picksFor, stateAt, logIdOf } from "../src/ui/track.js";
import { kernel, solver } from "./support.js";

/** A sketch on a frame with two points, enough for clicksOf. */
function sketchOn(frame: SketchView["frame"]): SketchView {
  return { stepId: "S1", frame, points: [{ id: "p1", pos: [3, 4], fixed: false }, { id: "p2", pos: [7, 1], fixed: false }] } as unknown as SketchView;
}
const XY = sketchOn({ origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });

describe("a demo's generated track", () => {
  // Value: protects=a demo's clicks are where its calls place points: [x, y] and point ids alike, through a line's list
  // and nested parameters, in order, plus the click that sets a typed radius or slot width; fails_when=a point id is
  // skipped, the order changes, or a size gets no click; why_new=D2 (a pointer for a demo no one drew);
  // seam=clicksOf; no_claim=where a person would really click for a size (any point on the circle sets it).
  it("clicks every point a call places, and the size typed beside them", () => {
    expect(clicksOf("sketch.line", { points: ["p1", [10, 0], "p2"] }, XY)).toEqual([[3, 4], [10, 0], [7, 1]]);
    expect(clicksOf("sketch.circle.center", { center: [1, 1], radius: 2 }, XY)).toEqual([[1, 1], [3, 1]]);
    expect(clicksOf("sketch.circle.center", { center: "p1", diameter: 4 }, XY)).toEqual([[3, 4], [5, 4]]);
    const hex = clicksOf("sketch.polygon.inscribed", { center: [0, 0], radius: 6 }, XY);
    expect(hex[1]![0]).toBeCloseTo(0, 9); // its first corner, at 90°
    expect(hex[1]![1]).toBeCloseTo(6, 9);
    expect(clicksOf("sketch.slot.center_to_center", { p0: [0, 0], p1: [10, 0], width: 4 }, XY)).toEqual([[0, 0], [10, 0], [5, 2]]);
    expect(clicksOf("sketch.arc.tangent", { start: "p2", end: [9, 9], sketch: "p1" }, XY)).toEqual([[7, 1], [9, 9]]);
    expect(clicksOf("sketch.line", { points: ["nope", [1, 2]] }, XY)).toEqual([[1, 2]]); // an unknown id is no click
  });

  // Value: protects=a point snapped while drawing is clicked where it snapped ("on:" and "x:" carry the place, "mid:" is
  // the line's middle), a centre-point slot gets its width click beside its centre, and an ellipse its minor radius on
  // the minor axis; fails_when=a snapped end, the slot's width or the ellipse's minor radius gets no click (Codex at ship,
  // 2026-12-14: the wall line of Sketching on a part lost both ends); why_new=clicksOf read [x, y] and point ids only;
  // seam=clicksOf; no_claim=the snap itself (sketchops.ts pointArg).
  it("clicks snapped points, a centre-point slot's width and an ellipse's minor radius", () => {
    const withLine = { ...XY, curves: [{ id: "l1", type: "line", start: "p1", end: "p2", construction: false }] } as unknown as SketchView;
    expect(clicksOf("sketch.line", { points: ["on:l4:-30,32", "x:l1+l2:5.5,-2", "mid:l1"] }, withLine)).toEqual([[-30, 32], [5.5, -2], [5, 2.5]]);
    expect(clicksOf("sketch.line", { points: ["mid:nope", "on:l1:a,b"] }, withLine)).toEqual([]); // nothing to place: no click
    expect(clicksOf("sketch.slot.center_point", { center: [0, 0], end: [10, 0], width: 4 }, XY)).toEqual([[0, 0], [10, 0], [0, 2]]);
    expect(clicksOf("sketch.ellipse", { center: [0, 0], major: [10, 0], minor_radius: 4 }, XY)).toEqual([[0, 0], [10, 0], [0, 4]]);
  });

  // Value: protects=the dialog card of a generated step names what the call sent: Create Sketch, Extrude's distance,
  // direction, reverse, profiles and operation, Fillet's radius and edges, Combine's bodies; and a sketch command opens
  // none; fails_when=a value is lost or mislabelled on the card; why_new=D2; seam=dialogOf; no_claim=the dialog as the
  // app would fill it while picking.
  it("names the dialog each step is made in", () => {
    expect(dialogOf({ op: "sketch.create", params: { plane: "XY" } })).toEqual({ kind: "createSketch" });
    expect(dialogOf({ op: "solid.extrude", params: { distance: 5, extent: "symmetric", direction: "negative", operation: "cut", targets: ["Plate"] } })).toEqual({
      kind: "extrude", sketch: null, distance: "5 mm", direction: "symmetric", reverse: true, profiles: [], all: true, operation: "cut", targets: ["Plate"],
    });
    expect(dialogOf({ op: "solid.extrude", params: { distance: 2, profiles: [0, { curves: ["c1"] }] } })).toMatchObject({ profiles: [{ curves: [] }, { curves: ["c1"] }] });
    // Value (extension): protects=an extrude that is not one plain distance shows where it runs, as Edit Extrude would:
    // Through All, the To object and its offset, Two Sides with Distance 2 or All, and the tapers; fails_when=the card
    // reads "Distance: undefined mm, One side" for a Through All cut; why_new=/code-review of the feature demos
    // (2026-12-16); seam=dialogOf → dialogFields; no_claim=the To object's label beyond its role.
    const card = (params: Record<string, unknown>) => dialogFields(dialogOf({ op: "solid.extrude", params } as never)!);
    expect(card({ through_all: true, operation: "cut" })).toEqual([["Extent", "Through All"], ["Direction", "One side"], ["Profiles", "All profiles"], ["Operation", "Cut"]]);
    expect(card({ distance: "height / 2" })).toContainEqual(["Distance", "height / 2"]); // an expression as typed
    expect(card({ extent: "through_all" })).toContainEqual(["Extent", "Through All"]);
    expect(card({ to: { face: { step: "E1", role: "end" } }, to_offset: 2 })).toEqual([["To Object", "Face end"], ["To Offset", "2 mm"], ["Direction", "One side"], ["Profiles", "All profiles"]]);
    expect(card({ distance: 5, distance2: 3, taper: 4, taper2: -2 })).toEqual([["Distance", "5 mm"], ["Direction", "Two Sides"], ["Distance 2", "3 mm"], ["Taper Angle", "4 deg"], ["Taper Angle 2", "-2 deg"], ["Profiles", "All profiles"]]);
    expect(card({ distance: 5, through_all2: true, direction: "negative" })).toEqual([["Distance", "5 mm"], ["Direction", "Two Sides"], ["Reverse", "yes"], ["Extent 2", "Through All"], ["Profiles", "All profiles"]]);
    expect(dialogOf({ op: "solid.extrude", params: { distance: 5, to_offset: 1 } as never })).not.toHaveProperty("held");
    expect(dialogOf({ op: "solid.fillet", params: { edges: { all: "E1" }, radius: 1 } })).toEqual({ kind: "fillet", edges: [], radius: "1 mm", all: "E1" });
    expect(dialogOf({ op: "solid.fillet", params: { edges: [{ step: "E1", role: "a" }] as never, radius: 1 } })).toMatchObject({ edges: [{ label: "Edge 1" }] });
    expect(dialogOf({ op: "solid.combine", params: { target: "A", tools: ["B"] } })).toEqual({ kind: "combine", target: "A", tools: ["B"], operation: "join", keepTools: false, active: "tools" });
    expect(dialogOf({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [1, 0]] } })).toBeNull();
  });

  // Value: protects=the track's events sit where the player reads them: a step's caption, tool, dialog and clicks at the
  // revision before it lands, its dialog closed at the revision after, the tool put away at the end, clicks mapped onto
  // a plane that is not XY, and a header that names the log; fails_when=an event lands a step late or early, the dialog
  // stays open over later steps, a click ignores the sketch's frame, or the header names another log; why_new=D2;
  // seam=demoTrack → parseTrack, captionFor, picksFor, stateAt; no_claim=the pace a replay plays them at.
  it("puts each step's events at the revision before it, on the sketch's plane", () => {
    const XZ = sketchOn({ origin: [0, 0, 10], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] });
    const log = ['{"kind":"header"}', '{"entry":{"operationId":"op-1"}}', '{"entry":{"operationId":"op-2"}}', '{"entry":{"operationId":"op-3"}}', '{"entry":{"operationId":"op-4"}}'].join("\n") + "\n";
    const steps: DemoStep[] = [
      { rev: 0, say: "a sketch", sketch: null, call: { op: "sketch.create", params: { plane: "XZ" } } },
      { rev: 1, say: "a line", sketch: XZ, call: { op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [5, 2]] } } },
      { rev: 2, say: "done", sketch: XZ, call: { op: "sketch.finish", params: {} } },
      { rev: 3, say: "solid", sketch: null, call: { op: "solid.extrude", params: { distance: 3 } } },
    ];
    const text = demoTrack(steps, log);
    const r = parseTrack(text, logIdOf(log));
    if (!r.ok) throw new Error(r.what);
    expect(r.header).toEqual({ kind: "track", schema: 1, id: DEMO_TRACK_ID, started: "2026-01-01T00:00:00.000Z", log: { first: "op-1", from: 0, to: 4 } });
    // Every event has the shape the player reads (parseTrack drops any that does not).
    expect(r.events.length).toBe(text.trim().split("\n").length - 1);
    const ev = r.events;
    expect([1, 2, 3, 4].map((rev) => captionFor(ev, rev))).toEqual(["a sketch", "a line", "done", "solid"]);
    expect(captionFor(ev, 0)).toBeNull();
    expect(picksFor(ev, 2).map((e) => (e.kind === "click" ? e.at : null))).toEqual([[0, 0, 10], [5, 0, 12]]);
    expect([0, 1, 2, 3, 4].map((rev) => stateAt(ev, rev).tool?.tool ?? null)).toEqual([null, "sketch.line", null, null, null]);
    expect([0, 1, 2, 3, 4].map((rev) => stateAt(ev, rev).dialog?.dialog?.kind ?? null)).toEqual(["createSketch", null, null, "extrude", null]);
    expect(ev.some((e) => e.kind === "camera")).toBe(false); // the replay turns to each new feature instead
  });

  // Value: protects=the caption of a call that lands no log entry (Activate Component) is said with the next step's, and
  // that of a call that lands several (Insert STEP) stays through all of them; fails_when=one hides another, or a step in
  // between has none; why_new=Convert Mesh in the demo of imported parts played without its explanation (review of
  // 2026-12-29); seam=demoTrack → captionFor; no_claim=how long a caption stays on screen.
  it("says every caption, of calls that land no entry or several", () => {
    const run = (id: string) => ({ op: "execute", id, params: {} }) as never;
    const log = ['{"kind":"header"}', ...[1, 2, 3, 4].map((i) => `{"entry":{"operationId":"op-${i}"}}`)].join("\n") + "\n";
    const steps: DemoStep[] = [
      { rev: 0, say: "Three at once.", sketch: null, call: run("file.insert_step") },
      { rev: 3, say: "Go in.", sketch: null, call: run("component.activate") },
      { rev: 3, say: "Convert it.", sketch: null, call: run("mesh.convert") },
    ];
    const r = parseTrack(demoTrack(steps, log), logIdOf(log));
    if (!r.ok) throw new Error(r.what);
    expect([1, 2, 3, 4].map((rev) => captionFor(r.events, rev))).toEqual(["Three at once.", "Three at once.", "Three at once.", "Go in. Convert it."]);
    // One that lands nothing at the very end is said with the last step.
    const end = parseTrack(demoTrack([...steps, { rev: 4, say: "Go out.", sketch: null, call: run("component.activate") }], log), logIdOf(log));
    if (!end.ok) throw new Error(end.what);
    expect(captionFor(end.events, 4)).toBe("Go in. Convert it. Go out.");
  });

  // Value: protects=a card counts the regions the call takes by itself, a hole in a region left out, as the dialog has
  // them picked, and says "All profiles" only for "all"; fails_when=an Emboss that keeps a gear's hole open reads as one
  // that fills it (review of 2026-12-29); why_new=as above; seam=dialogOf → dialogFields; no_claim=which regions they are.
  it("counts the regions a call without profiles takes", () => {
    const sketch = { ...XY, stepId: "S1", profiles: [{ material: true, pick: { point: [1, 0] } }, { material: false, pick: { point: [0, 0] } }] };
    const snap = { steps: [{ stepId: "S1", command: "sketch.create", params: {} }], sketches: [sketch] } as never;
    const profiles = (params: Record<string, unknown>) => dialogFields(dialogOf({ op: "execute", id: "solid.emboss", params: { depth: 1, ...params } } as never, snap)!).find(([k]) => k === "Profiles")![1];
    expect(profiles({ sketch: "S1" })).toBe("1");
    expect(profiles({})).toBe("1"); // the last sketch
    expect(profiles({ sketch: "S1", profiles: "all" })).toBe("All profiles");
    expect(profiles({ sketch: "S1", profiles: [0, 1] })).toBe("2");
  });

  // Value: protects=the four dialogs D5's demos open have their card: Offset, both Sketch Patterns, Intersect and
  // Redefine Sketch Plane, with the values the call sent, in the shape the player reads (parseTrack keeps them) and as the
  // card lists them (dialogFields); fails_when=a dialog kind maps to none, a value is lost, or its shape is one parseTrack
  // drops; why_new=plan gap at ship (the dialog event per dialog kind); seam=dialogOf → demoTrack → parseTrack;
  // no_claim=how the app's own dialog would look mid-pick.
  it("gives Offset, Sketch Pattern, Intersect and Redefine Sketch Plane their dialog card", () => {
    const calls = [
      { op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1"], distance: 2, side: [1, 1] } },
      { op: "sketch.edit", command: "sketch.offset", params: { curves: ["l1", "l2"], distance: 1.5, distance2: 3, chain: false } },
      { op: "sketch.edit", command: "sketch.pattern.circular", params: { entities: ["c4"], center: "c3.center", count: 6 } },
      { op: "sketch.edit", command: "sketch.pattern.rectangular", params: { entities: ["c10"], count: 2, spacing: 12, count2: 4, spacing2: 16, alignment: "center" } },
      { op: "sketch.edit", command: "sketch.intersect", params: { refs: [{ body: { step: "B1" } }], construction: true } },
      { op: "sketch.edit", command: "sketch.intersect", params: { refs: [{ face: { step: "B1", role: "top" } }], projection_link: false } },
      { op: "execute", id: "sketch.redefine", params: { sketch: "S1", plane: "YZ" } },
      { op: "execute", id: "sketch.redefine", params: { sketch: "S1", plane: "XZ", flip: "x" } },
    ] as const;
    const made = calls.map((c) => dialogOf(c as never));
    expect(made.map((d) => d?.kind)).toEqual(["offset", "offset", "sketchPattern", "sketchPattern", "intersect", "intersect", "redefine", "redefine"]);
    expect(dialogFields(made[0]!)).toEqual([["Distance", "2 mm"], ["Direction", "One Side"], ["Curves", "1"]]);
    expect(dialogFields(made[1]!)).toEqual([["Distance", "1.5 mm"], ["Direction", "Two Sides"], ["Distance 2", "3 mm"], ["Chain", "off"], ["Curves", "2"]]);
    expect(made[2]).toMatchObject({ command: "sketch.pattern.circular", entities: ["c4"], center: "c3.center", count: "6", angle: "360 deg" });
    expect(made[3]).toMatchObject({ command: "sketch.pattern.rectangular", count: "2", spacing: "12 mm", count2: "4", spacing2: "16 mm", centered: true, centered2: false });
    expect(dialogFields(made[4]!)).toEqual([["Select", "Bodies"], ["Items", "body"]]);
    expect(dialogFields(made[5]!)).toEqual([["Select", "Geometry"], ["Items", "face top"], ["Projection Link", "off"]]);
    expect(dialogFields(made[6]!)).toEqual([["Plane", "YZ plane"], ["Facing", "as before"]]);
    expect(dialogFields(made[7]!)).toEqual([["Plane", "XZ plane, turned about x"], ["Facing", "turned about x"]]);
    // Each is a dialog event the player keeps.
    const log = ['{"kind":"header"}', ...calls.map((_, i) => `{"entry":{"operationId":"op-${i}"}}`)].join("\n") + "\n";
    const steps: DemoStep[] = calls.map((call, rev) => ({ rev, say: "s", sketch: null, call: call as never }));
    const r = parseTrack(demoTrack(steps, log), logIdOf(log));
    if (!r.ok) throw new Error(r.what);
    expect(r.events.filter((e) => e.kind === "dialog" && e.dialog !== null).length).toBe(calls.length);
  });

  // Value: protects=the Hole, Emboss, Engrave, Insert SVG/DXF, Interference and canvas dialogs show in a demo with the
  // values its call sent, in the shape the player reads; fails_when=one maps to no card, loses a value, or has a shape
  // parseTrack drops; why_new=the demos of 2026-12-29 were the first to open them; seam=dialogOf → demoTrack →
  // parseTrack; no_claim=the canvas cards that show a canvas's present values (the next test).
  it("gives Hole, Emboss, Engrave, Insert SVG and DXF and Interference their dialog card", () => {
    const run = (id: string, params: Record<string, unknown>) => ({ op: "execute", id, params });
    const draw = (command: string, params: Record<string, unknown>) => ({ op: "sketch.edit", command, params });
    const face = { step: "E1", role: "end" };
    const calls = [
      run("solid.hole", { position: [0, 0, 5], diameter: 6, depth: 9 }),
      run("solid.emboss", { sketch: "S1", profiles: [{ point: [1, 2] }], face, depth: 0.8, mode: "deboss", angle: 15 }),
      run("solid.emboss", { sketch: "S1", depth: 1 }),
      run("solid.engrave", { sketch: "S1", curves: ["l1", "l2"], face, tool: { shape: "ball", diameter: 3, depth: 1 } }),
      run("solid.engrave", { sketch: "S1", tool: { shape: "v", angle: 60, depth: 0.5 } }),
      draw("sketch.insert_svg", { text: "<svg/>", name: "Gear", plane: { face }, align: "center", at: [3, -4], scale: 2, angle: 30 }),
      draw("sketch.insert_dxf", { text: "0", plane: "XY" }), // without align it goes in by its own origin
      run("assembly.intended_contact.add", { a: "Pin", b: "Block", reason: "press fit" }),
      run("requirement.clearance", { prose: "it turns", a: "Pin", b: "Block", min_mm: 0.1 }),
    ];
    const made = calls.map((c) => dialogOf(c as never));
    expect(made[0]).toMatchObject({ kind: "hole" });
    expect(made[0]).not.toHaveProperty("editing");
    expect(made[1]).toMatchObject({ kind: "emboss", sketch: "S1", profiles: [{ point: [1, 2] }], face: { ref: face, label: "end" }, depth: "0.8 mm", mode: "deboss", angle: "15 deg" });
    expect(made[1]).not.toHaveProperty("all");
    expect(made[2]).toMatchObject({ kind: "emboss", profiles: [], all: true, face: null, depth: "1 mm", mode: "emboss" });
    expect(made[3]).toMatchObject({ kind: "engrave", curves: ["l1", "l2"], face: { label: "end" }, shape: "ball", diameter: "3 mm", depth: "1 mm" });
    expect(made[4]).toMatchObject({ kind: "engrave", curves: [], face: null, shape: "v", angle: "60 deg", depth: "0.5 mm" });
    expect(made[5]).toMatchObject({ kind: "insertSvg", format: "svg", file: "Gear.svg", align: "center", x: "3", y: "-4", scale: "2", angle: "30" });
    expect(made[6]).toMatchObject({ kind: "insertSvg", format: "dxf", align: "origin", x: "0", y: "0", scale: "1", angle: "0" });
    expect(dialogFields(made[1]!)).toEqual([["Type", "Deboss"], ["Depth", "0.8 mm"], ["Profiles", "1"], ["Target Face", "end"], ["Angle", "15 deg"]]);
    expect(dialogFields(made[7]!)).toEqual([["Bodies", "All bodies"], ["Clearance", "0"], ["Pair", "Pin · Block"], ["Reason", "press fit"]]);
    expect(dialogFields(made[8]!)).toEqual([["Bodies", "All bodies"], ["Pair", "Pin · Block"], ["Minimum gap", "0.1"], ["Requirement", "it turns"]]);
    expect(dialogOf(run("requirement.clearance", { prose: "it turns", a: "Pin", b: "Block", min_mm: 0.1, max_mm: null }) as never)).toEqual(made[8]); // null: no largest gap
    expect(dialogOf(run("canvas.decal", { path: "assets/0.png", face: { face }, name: "Label" }) as never)).toMatchObject({ kind: "insertCanvas", decal: true, file: "Label.png" });
    // A requirement the dialog cannot make has none: one in words, and one with a largest gap.
    expect(dialogOf(run("requirement.clearance", { prose: "it turns", a: "Pin", b: "Block", min_mm: 0.1, max_mm: 0.2 }) as never)).toBeNull();
    expect(dialogOf(run("requirement.rationale", { prose: "why" }) as never)).toBeNull();
    const log = ['{"kind":"header"}', ...calls.map((_, i) => `{"entry":{"operationId":"op-${i}"}}`)].join("\n") + "\n";
    const steps: DemoStep[] = calls.map((call, rev) => ({ rev, say: "s", sketch: null, call: call as never }));
    const text = demoTrack(steps, log);
    const kinds = (t: string) => {
      const r = parseTrack(t, logIdOf(log));
      if (!r.ok) throw new Error(r.what);
      return r.events.flatMap((e) => (e.kind === "dialog" && e.dialog !== null ? [e.dialog.kind] : []));
    };
    const all = made.map((d) => d!.kind);
    expect(kinds(text)).toEqual(all);
    // One of another shape is dropped, and only it.
    expect(kinds(text.replace('"mode":"deboss"', '"mode":"both"'))).toEqual(all.filter((_, i) => i !== 1));
    expect(kinds(text.replace('"shape":"ball"', '"shape":"round"'))).toEqual(all.filter((_, i) => i !== 3));
  });

  // Value: protects=the clicks and cards that need the design: a sketch's hole points, a hole's own point, the two bodies
  // of an intended contact, and a canvas's calibration points on its own plane; fails_when=a hole is drilled with no
  // click at one of its points, or a canvas card has the canvas's old name or size; why_new=as above; seam=recordCalls →
  // picksOf, canvasDialogOf; no_claim=the picture's pixels.
  it("clicks where holes are drilled and a canvas is measured", () => {
    const c = (intent: string, call: unknown) => ({ intent, say: intent, call: call as never });
    const run = (id: string, params: Record<string, unknown>) => ({ op: "execute", id, params });
    const fish = JSON.parse(fs.readFileSync(new URL("../demos/tracing-a-picture.calls.json", import.meta.url), "utf8")) as CallsFile;
    const insert = (fish.calls[0] as unknown as { call: { params: Record<string, unknown> } }).call;
    const r = recordCalls(kernel, solver, {
      title: "T", group: "G", order: 1, description: "d", assets: fish.assets,
      calls: [
        c("block", run("solid.box", { length: 40, width: 20, height: 10, name: "Block" })),
        c("points", { op: "sketch.create", params: { plane: { face: { step: "$0", role: "+z" } } } }),
        c("one", { op: "sketch.edit", command: "sketch.point", params: { point: [5, 5] } }),
        c("two", { op: "sketch.edit", command: "sketch.point", params: { point: [15, 5] } }),
        c("done", { op: "sketch.finish", params: {} }),
        c("at the points", run("solid.hole", { sketch: "$1", diameter: 3 })),
        c("by its place", run("solid.hole", { position: [30, 10, 10], diameter: 3 })),
        c("a pin", run("solid.cylinder", { diameter: 3, height: 4, base: [30, 10, 10], operation: "new", name: "Pin" })),
        c("it is glued", run("assembly.intended_contact.add", { a: "Pin", b: "Block", reason: "glued" })),
        c("a picture", { op: "execute", id: "canvas.insert", params: { ...insert.params, name: "Scan" } }),
        c("its size", run("canvas.calibrate", { canvas: "$9", a: [0, 0], b: [10, 0], distance: 20 })),
        c("fade it", run("canvas.edit", { canvas: "$9", opacity: 0.25 })),
        c("a label", run("canvas.decal", { path: insert.params["path"], face: { face: { step: "$0", role: "+z" } }, width: 5 })),
      ],
    } as CallsFile);
    if (!r.ok || r.track === undefined) throw new Error(r.ok ? "no track" : r.what);
    const t = parseTrack(r.track, logIdOf(r.log));
    if (!t.ok) throw new Error(t.what);
    const clicks = (rev: number) => t.events.flatMap((e) => (e.kind === "click" && e.rev === rev ? [e.at.map((v) => Math.round(v * 100) / 100 + 0)] : []));
    const holes = clicks(5);
    expect(holes).toHaveLength(2);
    expect(holes.every((q) => q[2] === 10)).toBe(true); // on the face the sketch is on
    expect(Math.abs(holes[1]![0]! - holes[0]![0]!)).toBe(10);
    expect(clicks(6)).toEqual([[30, 10, 10]]);
    expect(clicks(8)[0]).toEqual([30, 10, 12]); // the pin's middle, then the block's
    expect(clicks(8)).toHaveLength(2);
    expect(clicks(10)).toEqual([[0, 0, 0], [10, 0, 0]]);
    const card = (rev: number) => t.events.flatMap((e) => (e.kind === "dialog" && e.rev === rev && e.dialog !== null ? [e.dialog] : []));
    expect(card(9)).toMatchObject([{ kind: "insertCanvas" }]);
    expect(card(10)).toMatchObject([{ a: ["0", "0"], b: ["10", "0"], distance: "20 mm" }]);
    expect(card(11)).toMatchObject([{ kind: "editCanvas", name: "Scan", opacity: "0.25" }]);
    expect(card(12)).toMatchObject([{ kind: "insertCanvas", decal: true }]);
    expect(clicks(12)).toHaveLength(1); // on the face it is laid on
    expect(clicks(12)[0]![2]).toBe(10);
  });

  it("keeps a Move/Copy card with an axis of its own, and drops one whose kept axis is no direction", () => {
    const call = { op: "execute", id: "solid.move", params: { bodies: ["A"], axis: [1, 1, 0], angle: 30 } };
    const log = '{"kind":"header"}\n{"entry":{"operationId":"op-0"}}\n';
    const text = demoTrack([{ rev: 0, say: "s", sketch: null, call: call as never }], log);
    const cards = (t: string) => {
      const r = parseTrack(t, logIdOf(log));
      if (!r.ok) throw new Error(r.what);
      return r.events.flatMap((e) => (e.kind === "dialog" && e.dialog !== null ? [e.dialog] : []));
    };
    expect(cards(text)).toMatchObject([{ kind: "moveBodies", axis: "kept", keptAxis: [1, 1, 0] }]);
    // The dialog lists the kept axis while another is chosen too, so its shape is checked either way.
    const bad = text.replace('"axis":"kept"', '"axis":"X"').replace('"keptAxis":[1,1,0]', '"keptAxis":"no"');
    expect(bad).toContain('"keptAxis":"no"');
    expect(cards(bad)).toEqual([]);
  });

  it("keeps a recorded Compare Bodies dialog and lists its fields, and drops one of another shape", () => {
    const call = { op: "solid.combine", params: { target: "A", tools: ["B"] } };
    const log = '{"kind":"header"}\n{"entry":{"operationId":"op-0"}}\n';
    const text = demoTrack([{ rev: 0, say: "s", sketch: null, call: call as never }], log);
    // A comparison changes nothing, so no call of a demo opens the dialog: a recording of the app holds it.
    const cards = (d: object) => {
      const at = JSON.stringify(dialogOf(call as never));
      expect(text).toContain(at);
      const r = parseTrack(text.replace(at, JSON.stringify(d)), logIdOf(log));
      if (!r.ok) throw new Error(r.what);
      return r.events.flatMap((e) => (e.kind === "dialog" && e.dialog !== null ? [dialogFields(e.dialog)] : []));
    };
    const d = { kind: "compareBodies", a: "A", b: null, active: "b", tolerance: "0.01", region: null };
    expect(cards(d)).toEqual([[["First", "A"], ["Second", "none"], ["Tolerance", "0.01"]]]);
    for (const bad of [{ a: 1 }, { active: "c" }, { tolerance: 0.01 }, { region: "1" }]) expect(cards({ ...d, ...bad }), JSON.stringify(bad)).toEqual([]);
    const designs = { kind: "compareDesigns", a: { from: "revision", revision: 3 }, b: { from: "now" }, tolerance: "0.01", body: null };
    expect(cards(designs)).toEqual([[["First", "the design at revision 3"], ["Second", "the design now"], ["Tolerance", "0.01"]]]);
    for (const bad of [{ a: null }, { a: { from: "revision" } }, { b: { from: "file", name: "x.nuocad" } }, { tolerance: 0.01 }, { body: 1 }]) expect(cards({ ...designs, ...bad }), JSON.stringify(bad)).toEqual([]);
  });

  it("gives a mirror its card, and a copy turned about no named axis its own", () => {
    const mirrored = { op: "execute", id: "solid.mirror", params: { bodies: ["A"], plane: { face: { step: "s", role: "top" } }, combine: true } };
    const turned = { op: "execute", id: "solid.move", params: { bodies: ["A"], angle: 30, copy: true } };
    const log = '{"kind":"header"}\n{"entry":{"operationId":"op-0"}}\n{"entry":{"operationId":"op-1"}}\n';
    const steps: DemoStep[] = [mirrored, turned].map((call, rev) => ({ rev, say: "s", sketch: null, call: call as never }));
    const r = parseTrack(demoTrack(steps, log), logIdOf(log));
    if (!r.ok) throw new Error(r.what);
    const cards = r.events.flatMap((e) => (e.kind === "dialog" && e.dialog !== null ? [dialogFields(e.dialog)] : []));
    expect(cards).toEqual([
      [["Bodies", "A"], ["Mirror Plane", "top"], ["Operation", "Join"]],
      [["Bodies", "A"], ["X Distance", "0 mm"], ["Y Distance", "0 mm"], ["Z Distance", "0 mm"], ["Angle", "30 deg"], ["Axis", "Component Z"], ["Create Copy", "yes"]],
    ]);
  });

  // Value: protects=a generated step that picks in the model points where a person would: a sketch on a face at the
  // face's centre, an extrude's region picked by a point at that point, a combine's bodies at their middles, and a
  // fillet's edge at its midpoint even after a combine renamed the edge's role; fails_when=picksOf finds no part for a
  // reference, takes another face or edge, or misses an edge a combine qualified; why_new=plan gap at ship ("a face or
  // edge pick at its centre"); seam=recordCalls → picksOf; no_claim=which pixel a person would choose on a large face.
  it("clicks a picked face at its centre, an edge at its midpoint and a body at its middle", () => {
    const c = (intent: string, call: unknown) => ({ intent, say: intent, call: call as never });
    const r = recordCalls(kernel, solver, {
      title: "T", group: "G", order: 1, description: "d",
      calls: [
        c("box sketch", { op: "sketch.create", params: { plane: "XY" } }),
        c("box", { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [20, 10] } }),
        c("finish", { op: "sketch.finish", params: {} }),
        c("extrude", { op: "solid.extrude", params: { distance: 5, name: "Box" } }),
        c("on top", { op: "sketch.create", params: { plane: { face: { step: "$3", role: "top" } } } }),
        c("peg", { op: "sketch.edit", command: "sketch.circle.center", params: { center: [10, 5], radius: 2 } }),
        c("finish", { op: "sketch.finish", params: {} }),
        c("peg body", { op: "solid.extrude", params: { distance: 4, name: "Peg", profiles: [{ point: [10, 5] }] } }),
        c("join", { op: "solid.combine", params: { target: "Box", tools: ["Peg"], operation: "join" } }),
        c("round", { op: "solid.fillet", params: { edges: [{ step: "$3", role: "side:l1|side:l2" }], radius: 1 } }),
      ],
    });
    if (!r.ok || r.track === undefined) throw new Error(r.ok ? "no track" : r.what);
    const t = parseTrack(r.track, logIdOf(r.log));
    if (!t.ok) throw new Error(t.what);
    // To 0.01 mm: a body's middle comes from its tessellation (+ 0 makes -0 a 0).
    const clicks = (rev: number) => t.events.filter((e) => e.kind === "click" && e.rev === rev).map((e) => (e.kind === "click" ? e.at.map((v) => Math.round(v * 100) / 100 + 0) : []));
    expect(clicks(4)).toEqual([[10, 5, 5]]); // the top face's centre
    expect(clicks(7)).toEqual([[10, 5, 5]]); // the peg's region, picked by its point on the top
    expect(clicks(8)).toEqual([[10, 5, 2.5], [10, 5, 7]]); // Box, then Peg
    const [edge] = clicks(9);
    expect(edge![2]).toBeCloseTo(2.5, 6); // a vertical corner edge's midpoint, though the combine renamed it
    expect([0, 20]).toContain(edge![0]);
    expect([0, 10]).toContain(edge![1]);
  });

  // Value: protects=an Intersect (or any pick) naming a body by the step that built it is clicked at that body after a
  // later step (a fillet) changed it, as the runtime follows the reference; fails_when=the pick looks for a body whose
  // step is still the builder and finds none (Codex at ship, 2026-12-14: the bracket of Sketching on a part);
  // why_new=the picks test names bodies only right after they were built; seam=recordCalls; no_claim=the section drawn.
  it("clicks a body a later step changed at its middle", () => {
    const c = (intent: string, call: unknown) => ({ intent, say: intent, call: call as never });
    const r = recordCalls(kernel, solver, {
      title: "T", group: "G", order: 1, description: "d",
      calls: [
        c("box sketch", { op: "sketch.create", params: { plane: "XY" } }),
        c("box", { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [-10, -5], p1: [10, 5] } }),
        c("finish", { op: "sketch.finish", params: {} }),
        c("extrude", { op: "solid.extrude", params: { distance: 5, name: "Box" } }),
        c("round", { op: "solid.fillet", params: { edges: [{ step: "$3", role: "side:l1|side:l2" }], radius: 1 } }),
        c("section sketch", { op: "sketch.create", params: { plane: "YZ" } }),
        c("section", { op: "sketch.edit", command: "sketch.intersect", params: { refs: [{ body: { step: "$3" } }], construction: true } }),
      ],
    });
    if (!r.ok || r.track === undefined) throw new Error(r.ok ? "no track" : r.what);
    const t = parseTrack(r.track, logIdOf(r.log));
    if (!t.ok) throw new Error(t.what);
    const at = t.events.filter((e) => e.kind === "click" && e.rev === 6).map((e) => (e.kind === "click" ? e.at.map((v) => Math.round(v * 100) / 100 + 0) : []));
    expect(at).toEqual([[0, 0, 2.5]]);
  });

  it("says which section is on show, which no log entry holds, and gives Section Analysis its card", () => {
    const step = (intent: string, id: string, params: Record<string, unknown>) => ({ intent, say: `${intent}.`, call: { op: "execute", id, params } });
    const r = recordCalls(kernel, solver, {
      title: "Cut", group: "Inspect", order: 1, description: "a block cut open",
      calls: [
        step("a block", "solid.box", { length: 10, width: 10, height: 10, name: "Block" }),
        step("a cut", "inspect.section", { plane: "XY", offset: -2, save: "Low" }),
        step("a pin", "solid.box", { length: 2, width: 2, height: 2, corner: [20, 0, 0], name: "Pin" }),
        step("another", "inspect.section", { plane: "XZ", slice: 3, flip: true, hatch: false, save: "Side" }),
      ],
    } as unknown as CallsFile);
    if (!r.ok || r.track === undefined) throw new Error(r.ok ? "no track" : r.what);
    const p = parseTrack(r.track, logIdOf(r.log));
    if (!p.ok) throw new Error(p.what);
    // From the revision that has it on: a step that leaves it alone says nothing.
    expect(p.events.flatMap((e) => (e.kind === "section" ? [[e.rev, e.section?.planes.map((c) => [c.origin[2], c.slice ?? null])]] : []))).toEqual([[2, [[2, null]]], [4, [[0, 3]]]]);
    expect(lastSection(r.track)).toMatchObject({ hatch: false, planes: [{ slice: 3 }] });
    const card = p.events.filter((e) => e.kind === "dialog" && e.dialog !== null).at(-1) as { dialog: Parameters<typeof dialogFields>[0] };
    expect(dialogFields(card.dialog)).toEqual([["Plane", "XZ plane"], ["Distance", "0 mm"], ["X Angle", "0 deg"], ["Y Angle", "0 deg"], ["Keep", "Slice 3 mm"], ["Hatch lines", "no"]]);
    // One that places no plane was made in no dialog.
    expect(dialogOf({ op: "execute", id: "inspect.section", params: { clear: true } })).toBeNull();
  });

  // Value: protects=recording a demo returns its track, made against the log it wrote, and a session gets none;
  // fails_when=recordCalls stops generating it, or generates it against another log; why_new=D2; seam=recordCalls;
  // no_claim=the project file (scripts/project.ts record; the sessions lane compares the stored track).
  it("comes with a recorded demo, and not with a session", () => {
    const calls: CallsFile["calls"] = [
      { intent: "a sketch", say: "A sketch.", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "a box", say: "A rectangle.", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [4, 3] } } },
    ];
    const demo = recordCalls(kernel, solver, { title: "T", group: "G", order: 1, description: "d", calls });
    if (!demo.ok || demo.track === undefined) throw new Error("no track");
    const r = parseTrack(demo.track, logIdOf(demo.log));
    expect(r.ok && picksFor(r.events, 2).map((e) => (e.kind === "click" ? e.at : null))).toEqual([[0, 0, 0], [4, 3, 0]]);
    const session = recordCalls(kernel, solver, { description: "d", calls });
    expect(session.ok && session.track).toBeUndefined();
  });
});
