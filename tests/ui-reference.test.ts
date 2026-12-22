// The reference-geometry UI (src/ui/sketch/reference.ts, the Redefine Sketch Plane dialog, Break Link, Create Sketch on a
// face), driven through the store over an in-process CadRuntime as tests/ui.test.ts drives the other sketch tools.

import { afterEach, describe, expect, it } from "vitest";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { Envelope, OpCall, Request } from "../src/runtime/protocol.js";
import type { OpResult } from "../src/ops/cadops.js";
import { breakLinks, createSketchOn, openRedefine, start } from "../src/ui/actions.js";
import { intersectCall, planeDescription, redefineCall } from "../src/ui/dialogs/Dialogs.js";
import { DEFAULT_PREFS, setPref } from "../src/ui/prefs.js";
import { referenceBrowserPick, referencePreselection } from "../src/ui/sketch/reference.js";
import { activeSketch, endTool, sketchPointAt, startTool, toolClick, toolMove } from "../src/ui/sketch/tools.js";
import { sketchSelAt } from "../src/ui/sketch/SketchOverlay.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import { camera, DEFAULT_CAMERA } from "../src/ui/viewport/camera.js";
import { project, syncCamera, view } from "../src/ui/viewport/view.js";
import type { Transport } from "../src/runtime/client.js";
import { expectClose, kernel, solver } from "./support.js";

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
  useStore.setState({ dialog: null, selection: [], busy: false, messages: [], status: null, replay: null });
  await useStore.getState().connect(inProcess(rt));
  view.width = 800;
  view.height = 600;
  camera.set({ ...DEFAULT_CAMERA, distance: 120 });
  syncCamera(camera.get());
  return rt;
}

async function mutated(call: OpCall, intent: string): Promise<OpResult> {
  const r = await useStore.getState().mutate(call, intent);
  if (!r.ok) throw new Error(r.error.what);
  return r.result;
}

/** A 40 × 30 × 20 plate; the extrude's step. */
async function plate(): Promise<string> {
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Plate" } }, "plate")).feature;
}

describe("reference geometry in the UI", () => {
  // Also when a test fails before its end: the preference outlives the test.
  afterEach(() => setPref("auto_project", DEFAULT_PREFS.auto_project));

  // Value: protects=Create Sketch on a picked face (the face's role, never a point), and the Project tool: a click on a
  // model corner projects it as a linked point and the tool stays on (sketch_tools.rs ModelRef); Break Link from the menu
  // frees it; fails_when=the pick sends an index beside the role (the core refuses it) or the click projects nothing;
  // why_new=port; seam=store → in-process runtime; no_claim=hover drawing.
  it("sketches on a face, projects a clicked corner and breaks its link", async () => {
    await connected();
    const extrude = await plate();
    // Without the face's outline, which would hold the corner already (tests/ui-face-outline.test.ts).
    setPref("auto_project", false);
    useStore.getState().openDialog({ kind: "createSketch" });
    await createSketchOn({ face: { step: extrude, role: "top" } }, "the top");
    const sk = activeSketch()!;
    expectClose([...sk.frame.origin], [0, 0, 20]);
    startTool("sketch.project");
    const body = useStore.getState().snapshot!.bodies[0]!;
    const corner = body.vertices!.find((v) => v.ref?.role === "side:l2|side:l3|top")!;
    const at = project(corner.point);
    toolMove(at.x, at.y, { ctrl: false, alt: false, shift: false });
    await toolClick(at.x, at.y, false);
    await useStore.getState().settled();
    expect(useStore.getState().tool).toBe("sketch.project");
    const linked = activeSketch()!.points.filter((p) => p.link !== undefined);
    expect(linked).toHaveLength(1);
    expectClose([...linked[0]!.pos], [40, 30], 1e-9);
    await breakLinks([linked[0]!.id]);
    expect(activeSketch()!.points.filter((p) => p.link !== undefined)).toEqual([]);
  });

  // Value: protects=upstream 12cf0b295 (#16343, projection_preselection.rs
  // clicking_a_hole_opening_projects_its_rim_and_a_miss_is_an_error, its miss half): a Project click on nothing says
  // "Project: nothing under the cursor" as an error, sends nothing and leaves the tool on; fails_when=the click returns
  // silently, as if the tool were not running; why_new=port; seam=store → in-process runtime; no_claim=the rim of a hole
  // (not ported).
  it("says so when a Project click hits nothing", async () => {
    await connected();
    await plate();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a second sketch");
    startTool("sketch.project");
    const steps = useStore.getState().snapshot!.state.revision;
    toolMove(3, 3, { ctrl: false, alt: false, shift: false });
    await toolClick(3, 3, false);
    await useStore.getState().settled();
    expect(useStore.getState().status).toMatchObject({ text: "Project: nothing under the cursor", error: true });
    expect(useStore.getState().snapshot!.state.revision).toBe(steps);
    expect(useStore.getState().tool).toBe("sketch.project");
  });

  // Value: protects=Create Sketch from a face's right-click menu (no Create Sketch dialog open) turns the view to the new
  // sketch, as from the dialog; fails_when=createSketchOn returns early because no dialog is open, so the view stays
  // oblique; why_new=review finding; seam=actions.ts createSketchOn; no_claim=the camera animation itself.
  it("turns the view to a sketch made from the right-click menu", async () => {
    await connected();
    const extrude = await plate();
    const look = useStore.getState().lookAtSketch;
    await createSketchOn({ face: { step: extrude, role: "top" } }, "the top");
    expect(activeSketch()).toBeDefined();
    expect(useStore.getState().lookAtSketch).toBe(look + 1);
    expect(useStore.getState().dialog).toBeNull();
  });

  // Value: protects=upstream projection_preselection: a selection of references runs the command at once, a selection
  // with anything else does not; a face carries its role alone; fails_when=a partial selection is taken; why_new=port;
  // seam=reference.ts referencePreselection; no_claim=none.
  it("takes a selection of references at once", async () => {
    await connected();
    await plate();
    const call = referencePreselection("sketch.project", [{ kind: "axis", name: "Y" }, { kind: "plane", name: "XZ" }, { kind: "origin" }, { kind: "face", body: "Plate", index: 0 }]);
    expect(call).toMatchObject({ op: "sketch.edit", command: "sketch.project" });
    const refs = (call as { params: { refs: unknown[] } }).params.refs;
    expect(refs.slice(0, 3)).toEqual([{ axis: "Y" }, { plane: "XZ" }, "origin"]);
    expect(Object.keys((refs[3] as { face: object }).face).sort()).toEqual(["role", "step"]);
    expect(referencePreselection("sketch.project", [{ kind: "axis", name: "Y" }, { kind: "skcurve", id: "l1" }])).toBeNull();
    expect(referencePreselection("sketch.line", [{ kind: "axis", name: "Y" }])).toBeNull();
  });

  // Value: protects=the Redefine Sketch Plane dialog's call: nothing until a plane is picked, a face takes no flip, Keep
  // facing sends none (the core keeps the facing, #12705), Plane's own side sends false; and applied, the sketch's
  // extrude moves; fails_when=the dialog sends a flip with a face or redefines without a plane; why_new=port of
  // sketch_attachment_ui.rs; seam=Dialogs.tsx redefineCall → execute sketch.redefine; no_claim=the panel's layout.
  it("redefines a sketch's plane from its dialog", async () => {
    await connected();
    await plate();
    const sketch = useStore.getState().snapshot!.sketches[0]!.stepId;
    openRedefine(sketch);
    const d = useStore.getState().dialog as Extract<Dialog, { kind: "redefine" }>;
    expect(typeof redefineCall(d)).toBe("string");
    expect(redefineCall({ ...d, plane: { face: { step: "s", role: "top" } }, flip: "x" })).toEqual({ op: "execute", id: "sketch.redefine", params: { sketch, plane: { face: { step: "s", role: "top" } } } });
    expect(redefineCall({ ...d, plane: "XZ", flip: "plane" })).toMatchObject({ params: { flip: false } });
    useStore.getState().patchDialog({ plane: "XZ", planeLabel: "XZ plane" });
    const call = redefineCall(useStore.getState().dialog as Extract<Dialog, { kind: "redefine" }>);
    expect(call).toEqual({ op: "execute", id: "sketch.redefine", params: { sketch, plane: "XZ" } });
    await mutated(call as OpCall, "onto XZ");
    const b = useStore.getState().snapshot!.state.bodies[0]!.measures.bbox;
    expectClose([b.min[2], b.max[2]], [-30, 0]);
    expect(planeDescription("XZ", "x")).toBe("XZ plane, turned about x");
  });

  // Value: protects=upstream intersect_dialog_filters_geometry_or_whole_bodies_and_controls_projection_link: Intersect opens
  // its dialog in Bodies mode with a selected body as its item, Projection Link off sends projection_link false, and OK
  // cuts the body with the sketch plane; fails_when=Intersect starts a click tool or drops the selection; why_new=port of
  // dialogs.rs SketchIntersect; seam=actions.start → Dialogs.tsx intersectCall; no_claim=the segmented control's look.
  it("intersects through its dialog, a selected body first", async () => {
    await connected();
    const extrude = await plate();
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "10 up");
    useStore.getState().select({ kind: "body", body: "Plate" });
    await start("sketch.intersect");
    const d = useStore.getState().dialog as Extract<Dialog, { kind: "intersect" }>;
    expect(d).toMatchObject({ kind: "intersect", bodies: true, projectionLink: true });
    expect(d.items.map((i) => i.ref)).toEqual([{ body: { step: extrude } }]);
    useStore.getState().patchDialog({ projectionLink: false });
    const call = intersectCall(useStore.getState().dialog as Extract<Dialog, { kind: "intersect" }>);
    expect(call).toEqual({ op: "sketch.edit", command: "sketch.intersect", params: { refs: [{ body: { step: extrude } }], projection_link: false } });
    const r = await mutated(call as OpCall, "the section");
    expect(r.created!.curves).toHaveLength(4);
    expect(activeSketch()!.curves.every((c) => c.link === undefined)).toBe(true);
    expect(typeof intersectCall({ ...d, items: [] })).toBe("string");
  });

  // Value: protects=the palette's Projected Geometries (sketch_palette.rs show_projected) is view state per sketch, kept
  // out of the log, and a projection it hides says so (upstream link_status, dialogs_sketch_tests.rs); fails_when=the
  // switch appends an entry or the hidden result goes unexplained; why_new=port; seam=store.toggleProjected, reference.ts
  // run; no_claim=the drawing itself.
  it("hides projected geometry from the palette and says when a result is hidden", async () => {
    const rt = await connected();
    await plate();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const sketch = useStore.getState().snapshot!.state.activeSketch!;
    const revision = rt.ops.getState().revision;
    useStore.getState().toggleProjected(sketch);
    expect(useStore.getState().hiddenProjected.has(sketch)).toBe(true);
    expect(rt.ops.getState().revision).toBe(revision);
    startTool("sketch.project");
    const body = useStore.getState().snapshot!.bodies[0]!;
    const at = project(body.vertices!.find((v) => v.ref?.role === "side:l1|side:l2|top")!.point);
    await toolClick(at.x, at.y, false);
    await useStore.getState().settled();
    expect(useStore.getState().status?.text).toContain("Projected Geometries is off");
    useStore.getState().toggleProjected(sketch);
    expect(useStore.getState().hiddenProjected.has(sketch)).toBe(false);
    endTool();
  });

  // Value: protects=a design put in place of this one (New Design, Open) starts with every sketch's Projected Geometries
  // shown and no Sketch Inspect report open; fails_when=replaceDocument's reset drops hiddenProjected or sketchReport (the
  // two sides of the #23 merge's conflict on that line), so a reopened design, whose step ids are the same, hides projected
  // geometry; why_new=no test replaced the document; seam=none; no_claim=Open's file reading (New Design's request only).
  it("shows projected geometry again, with no sketch report open, in a design put in its place", async () => {
    const rt = await connected();
    await plate();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    const sketch = useStore.getState().snapshot!.state.activeSketch!;
    useStore.getState().toggleProjected(sketch);
    useStore.setState({ sketchReport: sketch });
    const r = await useStore.getState().replaceDocument({ kind: "new" });
    expect(r.ok).toBe(true);
    expect(rt.ops.getState().steps).toEqual([]);
    expect(useStore.getState().hiddenProjected.size).toBe(0);
    expect(useStore.getState().sketchReport).toBeNull();
  });

  // Value: protects=with Projected Geometries off, hidden linked curves and points are neither picked nor snapped to
  // (upstream dialogs.rs SnapPoints.takes), so a click cannot select, and Delete cannot remove, what the user cannot see;
  // switched on again they pick as before; fails_when=pickSketch, the midpoint pick or the snap candidates still take linked
  // geometry; why_new=/ship specialist finding; seam=SketchOverlay sketchSelAt, tools.ts sketchPointAt; no_claim=hover drawing.
  it("neither picks nor snaps to projected geometry it hides", async () => {
    await connected();
    const extrude = await plate();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await mutated({ op: "sketch.edit", command: "sketch.project", params: { refs: [{ edge: { step: extrude, role: "side:l3|top" } }] } }, "the back edge");
    const sk = activeSketch()!;
    const line = sk.curves.find((c) => c.link !== undefined)!;
    const on = project([10, 30, 0]), mid = project([20, 30, 0]), corner = project([40, 30, 0]);
    expect(sketchSelAt(sk, on.x, on.y)).toEqual({ kind: "skcurve", id: line.id });
    expect(sketchPointAt(sk, corner.x + 2, corner.y, { ctrl: false, alt: false, shift: false }, null)?.label).toBe("Pt");
    useStore.getState().toggleProjected(sk.stepId);
    expect(sketchSelAt(sk, on.x, on.y)).toBeNull();
    expect(sketchSelAt(sk, mid.x, mid.y)).toBeNull();
    const snapped = sketchPointAt(sk, corner.x + 2, corner.y, { ctrl: false, alt: false, shift: false }, null);
    expect(snapped?.pointId).toBeUndefined();
    useStore.getState().toggleProjected(sk.stepId);
    expect(sketchSelAt(sk, on.x, on.y)).toEqual({ kind: "skcurve", id: line.id });
  });

  // Value: protects=reference.ts referenceBrowserPick and sourceSketches: with Project on, a browser pick of the Y axis
  // projects it; a click on a curve of an earlier finished sketch no body consumed projects that curve by its sketch and
  // id; with no reference tool on, a browser pick is not taken; fails_when=the browser pick is ignored, or sourceSketches
  // drops unextruded sketches (the click finds nothing); why_new=pass-1 UI tests click model corners only; seam=none;
  // no_claim=hover drawing and the Browser.tsx row wiring (no DOM lane).
  it("projects an axis picked in the browser and a clicked curve of an earlier sketch", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY", name: "Guide" } }, "a guide sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10], [30, 10]] } }, "a guide line");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const guide = useStore.getState().snapshot!.sketches[0]!.stepId;
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "5 up");
    expect(await referenceBrowserPick({ kind: "axis", name: "Y" })).toBe(false);
    startTool("sketch.project");
    expect(await referenceBrowserPick({ kind: "axis", name: "Y" })).toBe(true);
    await useStore.getState().settled();
    const lines = () => activeSketch()!.curves.filter((c) => c.link !== undefined && c.type === "line");
    expect(lines()).toHaveLength(1);
    const at = project([20, 10, 0]);
    await toolClick(at.x, at.y, false);
    await useStore.getState().settled();
    expect(useStore.getState().tool).toBe("sketch.project");
    const sk = activeSketch()!;
    expect(lines()).toHaveLength(2);
    const taken = lines()[1]! as { start: string; end: string };
    const ends = [taken.start, taken.end].map((id) => [...sk.points.find((p) => p.id === id)!.pos]).sort((a, b) => a[0]! - b[0]!);
    expectClose(ends.flat(), [10, 10, 30, 10], 1e-9);
    const step = useStore.getState().snapshot!.steps.at(-1)!;
    expect(step.params["refs"]).toEqual([{ sketch: guide, curve: "l1" }]);
    endTool();
  });

  // Value: protects=reference.ts sketchAt takes the nearest curve across every source sketch: with two earlier sketches'
  // lines both within reach, the click projects the one under the pointer, whatever order the sketches came in;
  // fails_when=a hit in an earlier sketch stops the curve search, so the farther line of the first sketch is taken;
  // why_new=/code-review finding; seam=reference.ts sketchAt; no_claim=points (a point under the pointer still wins).
  it("projects the nearest curve across overlapping earlier sketches", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY", name: "Near" } }, "a first sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10.4], [30, 10.4]] } }, "a line just off the pointer");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "sketch.create", params: { plane: "XY", name: "Under" } }, "a second sketch");
    await mutated({ op: "sketch.edit", command: "sketch.line", params: { points: [[10, 10], [30, 10]] } }, "a line under the pointer");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const under = useStore.getState().snapshot!.sketches[1]!.stepId;
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 5], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "5 up");
    // Both lines are within the curve reach of the pointer, the first sketch's farther away.
    const at = project([20, 10, 0]), off = project([20, 10.4, 0]);
    const gap = Math.hypot(at.x - off.x, at.y - off.y);
    expect(gap).toBeGreaterThan(0.5);
    expect(gap).toBeLessThan(6);
    startTool("sketch.project");
    await toolClick(at.x, at.y, false);
    await useStore.getState().settled();
    expect(useStore.getState().snapshot!.steps.at(-1)!.params["refs"]).toEqual([{ sketch: under, curve: "l1" }]);
    endTool();
  });

  // Value: protects=the Project command starts as a tool inside a sketch and Create Sketch first outside one (the tools'
  // rule); fails_when=it is disabled as not ported; why_new=port; seam=actions.start; no_claim=none.
  it("starts Project as a sketch tool", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "a sketch");
    await start("sketch.project");
    expect(useStore.getState().tool).toBe("sketch.project");
    endTool();
  });
});
