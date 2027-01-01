// The UI of package 5's constraint commands: the Sketch Report window (ui-egui sketch_report.rs), which opens
// sketch.inspect of the open sketch in a window that follows edits, and the Polygon tool (sketch_tools.rs). Drives the
// store through an in-process CadRuntime, as tests/ui.test.ts does.

import { describe, expect, it } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import { disabledReason, start } from "../src/ui/actions.js";
import { AGENT_ONLY, IMPLEMENTED, searchCommands } from "../src/ui/commands.js";
import { reportRows } from "../src/ui/dialogs/reportRows.js";
import { activeSketch, commitDimension, endTool, farPicks, preselectionCall, projector, setDimensionText, startTool, symmetryOperands, toolClick, toolEscape, toolMove, useTool } from "../src/ui/sketch/tools.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { syncCamera, view } from "../src/ui/viewport/view.js";
import { useStore } from "../src/ui/store.js";
import type { Transport } from "../src/runtime/client.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import { kernel, solver } from "./support.js";

function inProcess(rt: CadRuntime): Transport {
  const t: Transport = {
    onmessage: null,
    postMessage(message) {
      const { id, body } = message as Envelope<Request>;
      setTimeout(() => t.onmessage?.({ data: { nuocad: 1, id, body: rt.handle(body) } }), 0);
    },
  };
  queueMicrotask(() => t.onmessage?.({ data: { nuocad: 1, kind: "ready" } }));
  return t;
}

async function connected(): Promise<CadRuntime> {
  const rt = new CadRuntime(kernel, solver);
  endTool();
  useStore.setState({ dialog: null, sketchReport: null, selection: [], busy: false, messages: [], status: null, replay: null });
  await useStore.getState().connect(inProcess(rt));
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, distance: 60 });
  syncCamera(camera.get());
  return rt;
}

async function mutated(call: OpCall, intent: string): Promise<void> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
}

describe("the Sketch Report window", () => {
  // Value: protects=a person reads DOF and what is not fully constrained without an agent; fails_when=Inspect stays
  // disabled in a sketch, opens on another sketch, the rows miss the free line, or closing appends an entry;
  // why_new=sketch.inspect is new; seam=actions.start → store.inspectSketch → the runtime's sketch.inspect;
  // no_claim=the React rendering (reportRows is what it shows).
  it("opens on the open sketch, lists what is not fully constrained and follows edits (upstream the_ribbon_button_opens_a_report_that_follows_the_sketch)", async () => {
    const rt = await connected();
    expect(IMPLEMENTED.has("sketch.inspect")).toBe(true);
    expect(disabledReason("sketch.inspect")).toBe("no sketch is being edited");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [10, 0]], connect: false } }, "a free line");
    expect(disabledReason("sketch.inspect")).toBeNull();
    await start("sketch.inspect");
    expect(useStore.getState().sketchReport).toBe(rt.ops.getState().activeSketch);
    // A window of its own: a sketch tool starting keeps it open (upstream draws it beside the dialogs).
    await start("sketch.line");
    expect(useStore.getState().sketchReport).toBe(rt.ops.getState().activeSketch);
    endTool();
    let r = await useStore.getState().inspectSketch(rt.ops.getState().activeSketch!);
    if (!r.ok) throw new Error(r.error.what);
    let rows = reportRows(r.value);
    expect(rows.rows).toContainEqual(["Degrees of freedom", "4"]);
    expect(rows.rows).toContainEqual(["Curves", "1"]);
    expect(rows.loose).toContainEqual(["Curve", "l1 (line)"]);
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 0], [10, 10]] } }, "a second line");
    r = await useStore.getState().inspectSketch(rt.ops.getState().activeSketch!);
    if (!r.ok) throw new Error(r.error.what);
    rows = reportRows(r.value);
    expect(rows.rows).toContainEqual(["Curves", "2"]);
    const revision = rt.ops.getState().revision;
    useStore.setState({ sketchReport: null });
    expect(rt.ops.getState().revision).toBe(revision);
  });

  // Value: protects=sketch.solve stays off the UI (upstream workspace.rs AGENT_ONLY): sketches solve on every edit;
  // fails_when=the S box offers it or another of upstream's AGENT_ONLY ids; why_new=sketch.solve is new, AGENT_ONLY grew at 54dafd85; seam=commands.ts AGENT_ONLY; no_claim=the toolbar.
  it("keeps Solve Sketch for agents", () => {
    expect(AGENT_ONLY).toEqual(new Set(["sketch.solve", "sketch.move3d", "surface.offset_curve", "view.toolbar_reset_all"]));
    expect(searchCommands("solve", () => true, []).map((c) => c.id)).not.toContain("sketch.solve");
    // In the registry since 54dafd85, and agents' only there too (workspace.rs:583).
    expect(searchCommands("offset", () => true, []).map((c) => c.id)).not.toContain("surface.offset_curve");
  });
});

describe("the Polygon tool", () => {
  // Value: protects=a person makes a polygon regular by clicking its lines and right-clicking, or with the lines
  // selected first; fails_when=the tool applies after two picks, right-click drops the picks, or a selection of points
  // is taken; why_new=sketch.constraint.polygon is new; seam=TOOLS kind pick n 0, toolEscape, preselectionCall;
  // no_claim=hit-testing (geom.ts pickSketch, shared with every pick tool).
  it("applies the picked lines on right-click, and a selection of three or more lines at once", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [11, 1], [10, 9], [-1, 10]], closed: true } }, "a rough quadrilateral");
    expect(IMPLEMENTED.has("sketch.constraint.polygon")).toBe(true);
    const sel = ["l1", "l2", "l3", "l4"].map((id) => ({ kind: "skcurve", id }));
    expect(preselectionCall("sketch.constraint.polygon", sel)).toEqual({ op: "sketch.edit", command: "sketch.constraint.polygon", params: { lines: ["l1", "l2", "l3", "l4"] } });
    expect(preselectionCall("sketch.constraint.polygon", sel.slice(0, 2))).toBeNull();
    // Concentric takes a circle or arc and a point, never a line and a point (the /ship adversarial finding).
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [30, 30], radius: 3 } }, "a circle");
    expect(preselectionCall("sketch.constraint.concentric", [{ kind: "skcurve", id: "l1" }, { kind: "skpoint", id: "origin" }])).toBeNull();
    expect(preselectionCall("sketch.constraint.concentric", [{ kind: "skcurve", id: "c1" }, { kind: "skpoint", id: "origin" }])).toEqual({ op: "sketch.edit", command: "sketch.constraint.concentric", params: { a: "c1", b: "origin" } });
    expect(preselectionCall("sketch.constraint.polygon", [...sel.slice(0, 3), { kind: "skpoint", id: "p1" }])).toBeNull();
    startTool("sketch.constraint.polygon");
    useTool.setState({ picks: ["l1", "l2", "l3", "l4"] });
    const before = rt.ops.getState().revision;
    toolEscape(); // right-click
    await useStore.getState().settled();
    expect(rt.ops.getState().revision).toBe(before + 1);
    expect(useStore.getState().tool).toBe("sketch.constraint.polygon"); // the tool stays for the next polygon
    expect(rt.ops.sketches().at(-1)!.curves.some((c) => c.type === "circle" && c.construction)).toBe(true);
    toolEscape(); // nothing picked: the tool ends
    expect(useStore.getState().tool).toBeNull();
  });
});

describe("the Coincident tool and a line's middle", () => {
  // Value: protects=a person puts a line's middle on a point by Shift-clicking the middle, then the point; fails_when=the
  // Shift-click picks the line or an end, or the call sends "mid:" text the command refuses; why_new=upstream #10311's
  // {midpoint: line} operand; seam=the pick tool's Shift branch and runPick's alignArg; no_claim=selecting a midpoint
  // without a tool (not ported).
  it("Shift-clicks a line's middle and a point", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[-10, 5], [10, 15]], connect: false } }, "a slanted line");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [3, -8] } }, "a point");
    startTool("sketch.constraint.coincident");
    const sk = activeSketch()!;
    const at = (p: [number, number]) => projector(sk)(p)!;
    const mid = at([0, 10]);
    await toolClick(mid.x, mid.y, false, { shift: true });
    expect(useTool.getState().picks).toEqual(["mid:l1"]);
    const pointId = sk.points.find((q) => q.pos[0] === 3 && q.pos[1] === -8)!.id;
    const pt = at([3, -8]);
    const before = rt.ops.getState().revision;
    await toolClick(pt.x, pt.y, false);
    await useStore.getState().settled();
    expect(rt.ops.getState().revision).toBe(before + 1);
    const after = rt.ops.sketches().at(-1)!;
    const l = after.curves.find((c) => c.id === "l1") as { start: string; end: string };
    const p = (id: string) => after.points.find((q) => q.id === id)!.pos;
    const m: [number, number] = [(p(l.start)[0] + p(l.end)[0]) / 2, (p(l.start)[1] + p(l.end)[1]) / 2];
    const target = p(pointId);
    expect(Math.hypot(m[0] - target[0], m[1] - target[1])).toBeLessThan(1e-6);
    endTool();
  });
});

describe("a negative distance in the Dimension tool", () => {
  // Value: protects=a person types a negative horizontal distance and the point flips across, as upstream's
  // negative_and_zero_distance_dimensions_are_accepted_in_editor; fails_when=the tool refuses the minus sign or sends the
  // magnitude; why_new=#17503; seam=LiveDimension.sided and commitDimension; no_claim=the click-to-edit editor (the same
  // rule in SketchOverlay.tsx).
  it("flips the point when -10 is typed", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [15, 0] } }, "a point");
    startTool("sketch.dimension");
    const sk = activeSketch()!;
    const pid = sk.points.find((q) => q.pos[0] === 15)!.id;
    const at = (p: [number, number]) => projector(sk)(p)!;
    const o = at([0, 0]), q = at([15, 0]);
    await toolClick(o.x, o.y, false);
    await toolClick(q.x, q.y, false);
    for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useTool.getState().dim?.sided).toBe(true);
    // The sketch preview follows the typed value, the flip included (it went blank for a negative value before).
    const previews: unknown[] = [];
    const request = useStore.getState().requestPreview;
    useStore.setState({ requestPreview: (call) => (previews.push(call), request(call)) });
    setDimensionText("-10");
    useStore.setState({ requestPreview: request });
    expect(previews.at(-1)).toMatchObject({ command: "sketch.dimension", params: { value: -10 } });
    await commitDimension();
    await useStore.getState().settled();
    const p = rt.ops.sketches().at(-1)!.points.find((x) => x.id === pid)!.pos;
    expect(Math.hypot(p[0] + 10, p[1])).toBeLessThan(1e-6);
    endTool();
  });

  // Value: protects=a dimension whose reading changes as its text moves takes the new reading's sides: a line's length
  // (no sides) turned into its horizontal distance (sides) by moving the text above takes -10 and flips;
  // fails_when=the re-derived reading keeps the first reading's `sided` (the box refuses -10 as "greater than zero",
  // the /ship pass-3 Red Team finding); why_new=the test above picks two points, read as one kind throughout;
  // seam=an in-process runtime; no_claim=which end moves.
  it("takes -10 once moving the text turns a length into a horizontal distance", async () => {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[5, 5], [25, 15]], connect: false } }, "a slanted line");
    startTool("sketch.dimension");
    const sk = activeSketch()!;
    const at = (p: [number, number]) => projector(sk)(p)!;
    const mid = at([15, 10]);
    await toolClick(mid.x, mid.y, false);
    for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useTool.getState().dim?.sided ?? false).toBe(false); // a length first
    const above = at([15, 40]);
    toolMove(above.x, above.y, { ctrl: false, alt: false, shift: false });
    for (let i = 0; i < 100 && useTool.getState().dim?.text !== "20"; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useTool.getState().dim).toMatchObject({ text: "20", sided: true });
    setDimensionText("-10");
    await commitDimension();
    await useStore.getState().settled();
    const v = rt.ops.sketches().at(-1)!;
    const kind = v.constraints.find((c) => c.kind.kind === "distance_x")!.kind as { value: number };
    expect(kind.value).toBeCloseTo(10, 9);
    const l = v.curves.find((c) => c.id === "l1") as { start: string; end: string };
    const s0 = v.points.find((q) => q.id === l.start)!.pos, e0 = v.points.find((q) => q.id === l.end)!.pos;
    expect(e0[0] - s0[0]).toBeCloseTo(-10, 6);
    endTool();
  });
});

describe("the Symmetry tool's line", () => {
  // Value: protects=the only construction line among three picked lines is the symmetry line whatever the pick order,
  // and the only line among two points and a line (upstream #1796's tool side); fails_when=picking the construction
  // line first mirrors it out past the other line; why_new=52e496d0; seam=symmetryOperands.
  it("takes the only construction line, or the only line beside two points, as the line", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [0, 20]] } }, "left");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 20], [10, 0]], connect: false } }, "right");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[3, 2], [3, 18]], construction: true, connect: false } }, "between");
    for (const order of [["l3", "l1", "l2"], ["l1", "l3", "l2"], ["l1", "l2", "l3"]]) expect(symmetryOperands(order), order.join()).toEqual({ a: order.filter((x) => x !== "l3")[0], b: order.filter((x) => x !== "l3")[1], line: "l3" });
    expect(symmetryOperands(["l1", "l1.start", "l2.start"])).toEqual({ a: "l1.start", b: "l2.start", line: "l1" });
    expect(preselectionCall("sketch.constraint.symmetry", [{ kind: "skcurve", id: "l3" }, { kind: "skcurve", id: "l1" }, { kind: "skcurve", id: "l2" }])).toEqual({ op: "sketch.edit", command: "sketch.constraint.symmetry", params: { a: "l1", b: "l2", line: "l3" } });
  });
});

describe("AutoConstrain from the ribbon", () => {
  // Value: protects=a person constrains a rough drawing in one click: the button runs the command at once on the open
  // sketch with upstream's defaults, one undo step; fails_when=it is disabled in a sketch, opens nothing and does
  // nothing, or leaves freedom on a closed rectangle; why_new=sketch.auto_constrain is new; seam=actions.start.
  it("runs on the open sketch in one step", async () => {
    const rt = await connected();
    expect(disabledReason("sketch.auto_constrain")).toBe("no sketch is being edited");
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[0, 0], [40, 0.004], [40.003, 30], [0, 30.002]], closed: true } }, "a crooked rectangle");
    expect(disabledReason("sketch.auto_constrain")).toBeNull();
    const before = rt.ops.getState().revision;
    await start("sketch.auto_constrain");
    await useStore.getState().settled();
    expect(rt.ops.getState().revision).toBe(before + 1);
    expect(rt.ops.sketches().at(-1)!.report.dof).toBe(0);
  });
});

describe("the Sketch Report's rows", () => {
  // Value: protects=what the window lists beyond dof: redundant and conflicting ids, the construction count, and the
  // unmeasured flag that replaces the free list on a sketch too large to measure; fails_when=a row drops or an unmeasured
  // sketch reads as everything free; why_new=the /ship coverage audit's U2 gap and the design review's finding;
  // seam=none (reportRows is what the window renders); no_claim=the React layout.
  it("lists redundancy, conflicts and construction, and flags an unmeasured sketch", () => {
    const base = { id: "s", name: "Sketch1", plane: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, status: "solved", dof: 2, fully_constrained: false, failing: ["k9"], redundant: ["k3"], inactive: ["k5"], solver: "solidcraft", determination: "skipped", points: [{ id: "p1", at: [0, 0], world: [0, 0, 0], fixed: false, fully_constrained: false }], constraints: [], profiles: [], open: true, curves: [{ id: "l1", type: "line", start: "p1", end: "p2", start_at: [0, 0], end_at: [1, 0], construction: true, fixed: false, fully_constrained: false }] } as const;
    const r = reportRows(base as never);
    expect(r.rows).toContainEqual(["Redundant", "k3"]);
    expect(r.rows).toContainEqual(["Conflicting", "k9"]);
    expect(r.rows).toContainEqual(["Inactive", "k5 (the curves no longer share an end)"]);
    expect(r.rows).toContainEqual(["Curves", "1 (1 construction)"]);
    expect(r.unmeasured).toBe(true);
    expect(reportRows({ ...base, determination: "measured" } as never).unmeasured).toBe(false);
  });
});

describe("clicks on the far side of circles in the Dimension tool (#26202)", () => {
  type Setup = OpCall[];
  const circles: Setup = [
    { op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 5 } },
    { op: "sketch.edit", command: "sketch.circle.center", params: { center: [20, 0], radius: 3 } },
  ];
  const lineCircle: Setup = [
    { op: "sketch.edit", command: "sketch.line", params: { points: [[-10, -10], [30, -10]], infer: false } },
    { op: "sketch.edit", command: "sketch.circle.center", params: { center: [10, 5], radius: 5 } },
  ];

  /** The dimension the clicks at `picks` placed, with its text moved 12 above `centre` and committed. */
  async function dimensioned(setup: Setup, centre: [number, number], picks: [number, number][], placeAt?: [number, number]) {
    const rt = await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    for (const s of setup) await mutated(s, "a curve");
    startTool("sketch.dimension");
    const sk = activeSketch()!;
    const at = (p: [number, number]) => projector(sk)(p)!;
    const before = sk.constraints.length;
    for (const p of picks) {
      const q = at(p);
      await toolClick(q.x, q.y, false);
    }
    for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useTool.getState().dim, `${JSON.stringify(picks)}`).toBeTruthy();
    if (placeAt) {
      const q = at(placeAt);
      await toolClick(q.x, q.y, false);
    } else {
      const q = at([centre[0], centre[1] + 12]);
      toolMove(q.x, q.y, { ctrl: false, alt: false, shift: false });
    }
    await commitDimension();
    await useStore.getState().settled();
    endTool();
    const added = rt.ops.sketches().at(-1)!.constraints.slice(before);
    expect(added).toHaveLength(1);
    return added[0]!.kind as { kind: string; value: number; circles?: string; far?: boolean };
  }

  // Value: protects=the side of a circle clicked picks the edge a dimension goes to, as upstream's
  // clicks_on_the_far_side_of_circles_dimension_to_their_far_edges; fails_when=the tool sends no `far` (every case reads
  // the near gap) or names the wrong circle; why_new=#26202; seam=farPicks and the tool's sketch.dimension calls;
  // no_claim=the far half's margin (sketch-dimension-far.test.ts).
  it("gives the overall extent, one far edge, or the gap as clicked", async () => {
    expect(await dimensioned(circles, [10, 0], [[-5, 0], [23, 0]])).toMatchObject({ kind: "circle_distance", circles: "overall" });
    expect((await dimensioned(circles, [10, 0], [[-5, 0], [23, 0]])).value).toBeCloseTo(28, 6);
    const gap = await dimensioned(circles, [10, 0], [[5, 0], [17, 0]]);
    expect(gap.circles).toBeUndefined();
    expect(gap.value).toBeCloseTo(12, 6);
    const farA = await dimensioned(circles, [10, 0], [[-5, 0], [17, 0]]);
    expect(farA).toMatchObject({ kind: "circle_distance", circles: "far_a" });
    expect(farA.value).toBeCloseTo(22, 6);
    // The centre 15 above the line, radius 5: its top is 20 from the line.
    const line = await dimensioned(lineCircle, [10, 0], [[0, -10], [10, 10]]);
    expect(line).toMatchObject({ kind: "line_circle_distance", far: true });
    expect(line.value).toBeCloseTo(20, 6);
  });

  // Value: protects=Escape and ending the tool forget where its picks were clicked, as upstream's c48b7e39b7 (dim_view.rs
  // forget_picks), so a later dimension of the same curves (a preselection) does not take its side from here;
  // fails_when=pickedAt outlives the tool; why_new=c48b7e39b7; seam=endTool and resetToolPending.
  it("forgets where its picks were clicked when it is cancelled", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    for (const s of circles) await mutated(s, "a circle");
    startTool("sketch.dimension");
    const sk = activeSketch()!;
    const q = projector(sk)([-5, 0])!;
    await toolClick(q.x, q.y, false);
    expect(farPicks(activeSketch()!, ["c1", "c2"])).toEqual(["c1"]);
    toolEscape();
    expect(farPicks(activeSketch()!, ["c1", "c2"])).toEqual([]);
    await toolClick(q.x, q.y, false);
    expect(farPicks(activeSketch()!, ["c1", "c2"])).toEqual(["c1"]);
    endTool();
    expect(farPicks(activeSketch()!, ["c1", "c2"])).toEqual([]);
  });

  // Value: protects=a click that only places the text keeps the edges the picks chose, as upstream's
  // a_click_that_only_places_the_text_keeps_the_far_edges; fails_when=the text click on the near side of the first
  // circle records it as a near pick; why_new=as above; seam=the tool's pickedAt bookkeeping.
  it("keeps the far edges when a click only places the text", async () => {
    const k = await dimensioned(circles, [10, 0], [[-5, 0], [23, 0]], [5, 0]);
    expect(k).toMatchObject({ kind: "circle_distance", circles: "overall" });
    expect(k.value).toBeCloseTo(28, 6);
  });
});

describe("the Dimension tool to a circle's edge along x or y (082ddf5740, e0e562c8c2, 3680647ea1)", () => {
  type Setup = OpCall[];
  const circle = (center: [number, number], radius: number): OpCall => ({ op: "sketch.edit", command: "sketch.circle.center", params: { center, radius } });
  const point = (at: [number, number]): OpCall => ({ op: "sketch.edit", command: "sketch.point", params: { point: at } });

  /** Clicks `picks` with the camera on `centre`, types `typed` when given, moves the text to `text` and commits: the
   *  dimension added, and the one the preview drew before the commit. */
  async function placed(setup: Setup, centre: [number, number], picks: [number, number][], text: [number, number], typed?: string) {
    const rt = await connected();
    camera.set({ ...DEFAULT_CAMERA, distance: 60, target: [centre[0], centre[1], 0] });
    syncCamera(camera.get());
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    for (const s of setup) await mutated(s, "the setup");
    startTool("sketch.dimension");
    const sk = activeSketch()!;
    const at = (p: [number, number]) => projector(sk)(p)!;
    const before = sk.constraints.length;
    for (const p of picks) {
      const q = at(p);
      await toolClick(q.x, q.y, false);
    }
    for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useTool.getState().dim, JSON.stringify(picks)).toBeTruthy();
    if (typed !== undefined) setDimensionText(typed);
    const q = at(text);
    toolMove(q.x, q.y, { ctrl: false, alt: false, shift: false });
    await useStore.getState().settled();
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 2));
    const preview = useTool.getState().dim?.draft?.constraint.kind;
    await commitDimension();
    await useStore.getState().settled();
    endTool();
    const added = rt.ops.sketches().at(-1)!.constraints.slice(before);
    expect(added, JSON.stringify({ picks, text })).toHaveLength(1);
    return { kind: added[0]!.kind as { kind: string; value: number; circles?: string; far?: boolean; axis?: string }, preview: preview as { kind: string; axis?: string } | undefined, driven: added[0]!.driven === true, rt };
  }

  // Value: protects=moving the text of a dimension between circles chooses aligned, horizontal or vertical, far clicks
  // along x giving the overall extent, as upstream's moving_the_text_of_a_dimension_between_circles_picks_horizontal_
  // vertical_or_aligned; fails_when=the text move does not re-derive for circles, or the axis rule differs;
  // why_new=082ddf5740; seam=edgeChoice and orientation() in tools.ts.
  it("picks horizontal, vertical or aligned as the text moves between circles", async () => {
    const circles = [circle([0, 0], 5), circle([20, 12], 3)];
    const l = Math.hypot(20, 12), u: [number, number] = [20 / l, 12 / l];
    const near: [number, number][] = [[u[0] * 5, u[1] * 5], [20 - u[0] * 3, 12 - u[1] * 3]];
    const far: [number, number][] = [[-u[0] * 5, -u[1] * 5], [20 + u[0] * 3, 12 + u[1] * 3]];
    for (const [picks, text, axis, circlesAre, want] of [
      [near, [4, 16], undefined, undefined, l - 8],
      [near, [22, 20], "horizontal", undefined, 12],
      [near, [30, 14], "vertical", undefined, 4],
      [far, [26, 22], "horizontal", "overall", 28],
    ] as const) {
      const { kind } = await placed(circles, [10, 6], picks as [number, number][], text as [number, number]);
      expect(kind.kind, `${text}`).toBe("circle_distance");
      expect([kind.axis, kind.circles], `${text}`).toEqual([axis, circlesAre]);
      expect(kind.value, `${text}`).toBeCloseTo(want, 5);
    }
  });

  // Value: protects=from a point, the clicked edge of a circle along the axis the text picks, the preview the same as what
  // Enter adds, in either pick order, as upstream's a_point_dimensions_to_the_clicked_edge_of_a_circle_along_the_axis_
  // the_text_picks; fails_when=the click is judged by the aligned half along an axis, or the orientation the tool sends
  // disagrees with the text; why_new=3680647ea1; seam=edgeChoice's point arm.
  it("from a point, measures to the clicked edge along the axis the text picks", async () => {
    const l = Math.hypot(20, 12), u: [number, number] = [20 / l, 12 / l];
    const near: [number, number] = [20 - 5 * u[0], 12 - 5 * u[1]], far: [number, number] = [20 + 5 * u[0], 12 + 5 * u[1]];
    const slanted: [number, number] = [20, 12], above: [number, number] = [3, 20];
    for (const [centre, click, text, axis, want] of [
      [slanted, near, [4, 14], undefined, l - 5],
      [slanted, far, [4, 14], undefined, l + 5],
      [slanted, near, [24, 24], "horizontal", 15],
      [slanted, far, [28, 25], "horizontal", 25],
      [slanted, near, [34, 14], "vertical", 7],
      [slanted, far, [-8, 1], "vertical", 17],
      [above, [8, 20], [4, 30], "horizontal", 8],
      [above, [-2, 20], [4, 30], "horizontal", 2],
    ] as const) {
      for (const circleFirst of [false, true]) {
        const clicks: [number, number][] = circleFirst ? [click as [number, number], [0, 0]] : [[0, 0], click as [number, number]];
        const { kind, preview } = await placed([point([0, 0]), circle(centre as [number, number], 5)], [10, 10], clicks, text as [number, number]);
        const label = `${click} ${text} ${circleFirst}`;
        expect(kind.kind, label).toBe("point_circle_distance");
        expect(kind.axis, label).toBe(axis);
        expect(kind.value, label).toBeCloseTo(want, 5);
        expect(preview?.axis, label).toBe(axis);
      }
    }
  });

  // Value: protects=a point held on a circle dimensions from its far edge and drives the radius (the near edge, already
  // determined, does not make it a reference), as upstream's a_point_on_a_circle_dimensions_to_its_far_edge_and_drives_
  // the_radius; fails_when=the far click is a reference, or 14 does not make the radius 7; why_new=3cf72dd8a1;
  // seam=the tool's far choice before its first dry run.
  it("from a point on a circle, drives the radius from the far edge", async () => {
    const setup: Setup = [circle([20, 12], 5), point([15, 12])];
    const on: OpCall = { op: "sketch.edit", command: "sketch.constraint.coincident", params: { a: "p1", b: "c1" } };
    const { kind, driven, rt } = await placed([...setup, on], [10, 10], [[15, 12], [25, 12]], [20, 25], "14");
    expect(driven).toBe(false);
    expect(kind).toMatchObject({ kind: "point_circle_distance", far: true });
    expect(kind.value).toBeCloseTo(14, 6);
    const v = rt.ops.sketches().at(-1)!, c = v.curves.find((x) => x.id === "c1") as { radius?: number; center: string };
    const centre = v.points.find((q) => q.id === c.center)!.pos, p = v.points.find((q) => q.id === "p1")!.pos;
    expect(Math.hypot(p[0] - centre[0], p[1] - centre[1])).toBeCloseTo(7, 6);
  });

  // Value: protects=a typed value stays as the text then picks the axis and the clicked edge, as upstream's
  // a_typed_value_keeps_the_clicked_edge_of_a_circle_when_the_text_moves; fails_when=the typed call drops `orientation`
  // or `far`; why_new=3680647ea1; seam=typedDimensionCall and commitDimension with the choice.
  it("keeps the clicked edge when a typed value's text moves", async () => {
    const { kind } = await placed([point([0, 0]), circle([3, 20], 5)], [10, 10], [[0, 0], [8, 20]], [4, 30], "30");
    expect(kind).toMatchObject({ kind: "point_circle_distance", far: true, axis: "horizontal" });
    expect(kind.value).toBeCloseTo(30, 6);
  });

  // Value: protects=the edges and axis follow the text where the sketch already determines the dimension, so Enter
  // sends what the text position asks; fails_when=a text move whose dry run does not give a value to drive keeps the
  // edges and axis of the text's earlier place (rederive returning before it stores them); seam=rederive in tools.ts.
  it("follows the text with the axis where the sketch determines the dimension", async () => {
    // The circle's x and radius are held, its y is free: aligned is free to drive, along x it is already determined.
    await connected();
    camera.set({ ...DEFAULT_CAMERA, distance: 60, target: [10, 10, 0] });
    syncCamera(camera.get());
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    for (const s of [
      point([0, 0]),
      circle([20, 12], 5),
      { op: "sketch.edit", command: "sketch.dimension", params: { entities: ["p1", "c1.center"], type: "horizontal", value: 20 } },
      { op: "sketch.edit", command: "sketch.dimension", params: { entities: ["c1"], type: "diameter", value: 10 } },
    ] as OpCall[]) await mutated(s, "the setup");
    startTool("sketch.dimension");
    const at = (p: [number, number]) => projector(activeSketch()!)(p)!;
    const l = Math.hypot(20, 12);
    // The far edge clicked: aligned while the text has not moved.
    for (const p of [[0, 0], [20 + (5 * 20) / l, 12 + (5 * 12) / l]] as [number, number][]) await toolClick(at(p).x, at(p).y, false);
    for (let i = 0; i < 50 && !useTool.getState().dim; i++) await new Promise((r) => setTimeout(r, 2));
    expect(useTool.getState().dim).toMatchObject({ far: ["c1"], orientation: "aligned" });
    const q = at([28, 25]);
    toolMove(q.x, q.y, { ctrl: false, alt: false, shift: false });
    await useStore.getState().settled();
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 2));
    // Along x the far edge is already determined (the dry run refuses to drive it); Enter still sends the axis the
    // text asks for, not the aligned one of the text's first place.
    expect(useTool.getState().dim).toMatchObject({ far: ["c1"], orientation: "horizontal" });
    endTool();
  });

  // Value: protects=along x a click picks a circle's edge by its side of the centre, as upstream's
  // along_x_a_click_right_of_a_circles_centre_picks_its_rightmost_point; fails_when=the aligned half decides (both near,
  // overlapping along x: the dimension stays aligned); why_new=e0e562c8c2; seam=edgeChoice's circles arm.
  it("along x, a click right of a circle's centre picks its rightmost point", async () => {
    const { kind } = await placed([circle([0, 0], 5), circle([4, 20], 3)], [4, 14], [[5, 0], [7, 20]], [6, 32]);
    expect(kind).toMatchObject({ kind: "circle_distance", circles: "far_b", axis: "horizontal" });
    expect(kind.value).toBeCloseTo(2, 5);
  });
});
