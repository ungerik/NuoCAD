// The session track generated for a demo (src/runtime/demo-track.ts; "Feature demos" D2 in
// docs/plans/2026-11-18-construction-replay.md): what a replay of a demo shows beside its steps, made from its script.

import { describe, expect, it } from "vitest";
import type { SketchView } from "../src/ops/cadops.js";
import { clicksOf, DEMO_TRACK_ID, demoTrack, dialogOf, type DemoStep } from "../src/runtime/demo-track.js";
import { recordCalls, type CallsFile } from "../src/runtime/record.js";
import { captionFor, parseTrack, picksFor, stateAt, logIdOf } from "../src/ui/track.js";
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
