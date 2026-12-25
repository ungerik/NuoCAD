// The Emboss dialog (ui-egui dialogs.rs Kind::Emboss and tool_definitions.rs Kind::Emboss at
// 0d753a903ace19a2d8c0ddee6f98d845df70b223), through the app's store over an in-process runtime: the dialog opens from the
// command with the last unused sketch's profile, a face pick fills Target Face, the empty placement fields stay out of the
// call, and Edit Feature opens the step again. Its handles on the canvas (src/ui/dialogs/embossHandles.ts: upstream's
// marker and ring, NuoCAD's own depth arrow) are dragged through the screen at the live camera, as a person drags them.

import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { embossCall, NO_SHOWN_BODY, shownScope } from "../src/ui/dialogs/calls.js";
import { depthDragTo, embossArrow, embossOnto, embossPicked, facePlane, gripAngle, markerPlace, moveTo, pointerRingAngle, ringPoint, ringRadius, turnTo, type EmbossPicked } from "../src/ui/dialogs/embossHandles.js";
import { extrudeDialogSketch, pressGap, snapStep } from "../src/ui/dialogs/extrudeArrow.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureList } from "../src/ui/shell/features.js";
import { label } from "../src/ui/commands.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { add, camera, dot, halfHeight, lookingFrom, sub, type V3 } from "../src/ui/viewport/camera.js";
import { pickAt } from "../src/ui/viewport/pick.js";
import { project, syncCamera } from "../src/ui/viewport/view.js";
import { connected, mutated } from "./ui-support.js";

/** Upstream's block_logo as the UI's calls build it: Block, 40 × 30 × 10, and a 10 × 10 square on its top. */
async function blockLogo(): Promise<{ block: string; logo: string }> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the block's sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } }, "the outline");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  const block = (await mutated({ op: "solid.extrude", params: { distance: 10, name: "Block" } }, "Block")).feature;
  const logo = (await mutated({ op: "sketch.create", params: { plane: { face: { step: block, role: "top" } } } }, "the logo's sketch")).feature;
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [15, 15] } }, "the logo");
  await mutated({ op: "sketch.finish", params: {} }, "done");
  return { block, logo };
}

const dialog = () => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe("emboss");
  return d as Extract<Dialog, { kind: "emboss" }>;
};
const volume = (name: string) => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3!;

describe("the Emboss dialog", () => {
  // Value: protects=Emboss opens from SOLID › CREATE as upstream's dialog does (Depth 1 mm, Type Emboss, empty Offset X,
  // Offset Y and Angle, the sketch's only profile picked), OK sends the default profiles as the default and leaves the
  // empty placement fields out, and the timeline lists the step; fails_when=the dialog starts on no sketch, sends empty
  // fields as zeros, or the step has no feature row; why_new=new command; seam=actions start, calls embossCall,
  // features.ts; no_claim=the canvas clicks (Viewport's pickAt is covered by other dialogs' tests).
  it("opens with upstream's defaults and raises the profile", async () => {
    const { logo } = await blockLogo();
    expect(label("solid.emboss")).toBe("Emboss");
    expect(disabledReason("solid.emboss")).toBeNull();
    await start("solid.emboss");
    expect(dialog()).toMatchObject({ sketch: logo, depth: "1 mm", mode: "emboss", offsetX: "", offsetY: "", angle: "", face: null });
    expect(dialog().profiles).toHaveLength(1);
    const call = embossCall(dialog());
    expect(call).toEqual({ op: "execute", id: "solid.emboss", params: { sketch: logo, depth: 1, mode: "emboss" } });
    await mutated(call as OpCall, "emboss 1 mm");
    expect(volume("Block")).toBeCloseTo(12000 + 100, 6);
    const snap = useStore.getState().snapshot!;
    expect(featureList(snap).map((f) => [f.name, f.icon]).at(-1)).toEqual(["Emboss1", "emboss"]);
  });

  // Value: protects=Target Face, Type and the placement fields go into the call (the face by its step and role, the angle
  // in degrees), a bad field says why instead of sending, and Edit Feature opens the step with what it holds and OK
  // amends it, clearing what was emptied; fails_when=a picked face is lost, a field is sent unparsed, or an edit keeps an
  // offset that was cleared; why_new=new dialog; seam=calls embossCall, Browser editFeature; no_claim=preview rendering.
  it("sends the face, the type and the placement, and edits them", async () => {
    const { block, logo } = await blockLogo();
    await start("solid.emboss");
    const s = useStore.getState();
    s.patchDialog({ angle: "a lot" });
    expect(embossCall(dialog())).toMatch(/Angle must be an angle/);
    s.patchDialog({ face: { ref: { step: block, role: "top" }, label: "top" }, mode: "deboss", depth: "2", offsetX: "10 mm", offsetY: "5", angle: "90 deg" });
    const call = embossCall(dialog()) as Extract<OpCall, { op: "execute" }>;
    expect(call.params).toEqual({ sketch: logo, depth: 2, mode: "deboss", offset_x: 10, offset_y: 5, angle: 90, face: { step: block, role: "top" } });
    const r = await mutated(call, "deboss 2 mm");
    expect(volume("Block")).toBeCloseTo(12000 - 200, 6);
    s.openDialog(null);
    await editFeature(r.feature);
    expect(dialog()).toMatchObject({ editing: r.feature, depth: "2 mm", mode: "deboss", offsetX: "10 mm", offsetY: "5 mm", angle: "90 deg", face: { ref: { step: block, role: "top" } } });
    useStore.getState().patchDialog({ mode: "emboss", offsetX: "", offsetY: "", angle: "" });
    const amend = embossCall(dialog()) as Extract<OpCall, { op: "amend" }>;
    expect(amend.params).toMatchObject({ mode: "emboss", offset_x: null, offset_y: null, angle: null, face: { step: block, role: "top" } });
    await mutated(amend, "raise it instead");
    expect(volume("Block")).toBeCloseTo(12000 + 200, 6);
    const step = useStore.getState().snapshot!.steps.find((x) => x.stepId === r.feature)!;
    expect(step.params).not.toHaveProperty("offset_x");
  });

  // Value: protects=upstream op_auto.rs scope_targets (op_auto_tests.rs, three boxes with B hidden and a square over A
  // and over B): a new Emboss or Deboss with no Target Face names the shown A and C as its targets and leaves the hidden B
  // as it was, an edit keeps the targets it was saved with, every body hidden refuses with upstream's words, and a Target
  // Face is left as it is; fails_when=a hidden body is embossed through, the edit sends the bodies shown now, or nothing
  // shown sends a call that changes hidden bodies; why_new=new port; seam=calls embossCall and shownScope, store
  // hiddenBodies; no_claim=components (NuoCAD has none: every body is in scope), and an Emboss's square over B (it
  // would stand apart from A, which the engine refuses).
  it("changes only the shown bodies when some are hidden", async () => {
    const boxes = async () => {
      await connected();
      useStore.setState({ hiddenBodies: new Set() });
      const made: Record<string, string> = {};
      for (const [name, x] of [["A", 0], ["B", 40], ["C", 80]] as const) {
        await mutated({ op: "sketch.create", params: { plane: "XY" } }, `${name}'s sketch`);
        await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [x, 0], p1: [x + 20, 20] } }, "its outline");
        await mutated({ op: "sketch.finish", params: {} }, "done");
        made[name] = (await mutated({ op: "solid.extrude", params: { distance: 20, name, ...(name === "A" ? {} : { operation: "new" }) } }, name)).feature;
      }
      await mutated({ op: "sketch.create", params: { plane: { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } } }, "the lid's sketch");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [5, 5], p1: [15, 15] } }, "over A");
      await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [45, 5], p1: [55, 15] } }, "over B");
      await mutated({ op: "sketch.finish", params: {} }, "done");
      return made;
    };
    const shown = () => shownScope(useStore.getState().snapshot!.bodies, useStore.getState().hiddenBodies);
    const bothSquares = () => useStore.getState().patchDialog({ profiles: useStore.getState().snapshot!.sketches.at(-1)!.profiles.map((p) => p.pick) });
    for (const mode of ["emboss", "deboss"] as const) {
      await boxes();
      expect(shown()).toBeNull();
      useStore.getState().toggleBody("B");
      expect(shown()).toEqual(["A", "C"]);
      await start("solid.emboss");
      useStore.getState().patchDialog({ mode });
      bothSquares();
      // Raised over the hidden B alone, the second square would leave A in two pieces, which is refused (#32606).
      if (mode === "emboss") useStore.getState().patchDialog({ profiles: dialog().profiles.slice(0, 1) });
      const call = embossCall(dialog(), shown()) as Extract<OpCall, { op: "execute" }>;
      expect(call.params["targets"]).toEqual(["A", "C"]);
      // Every body shown: the call names none, as before.
      expect((embossCall(dialog(), null) as Extract<OpCall, { op: "execute" }>).params).not.toHaveProperty("targets");
      const r = await mutated(call, `${mode} the shown boxes`);
      expect(volume("B")).toBeCloseTo(8000, 6);
      if (mode === "deboss") expect([volume("A"), volume("C")].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([7900, 8000]);
      useStore.getState().openDialog(null);
      // Edit Feature with C hidden as well now: the edit keeps A and C.
      useStore.getState().toggleBody("C");
      await editFeature(r.feature);
      const amend = embossCall(dialog()) as Extract<OpCall, { op: "amend" }>;
      expect(amend.op).toBe("amend");
      expect(amend.params).not.toHaveProperty("targets");
      await mutated(amend, "edit it");
      const step = useStore.getState().snapshot!.steps.find((x) => x.stepId === r.feature)!;
      expect(step.params["targets"]).toEqual(["A", "C"]);
      expect(volume("B")).toBeCloseTo(8000, 6);
      useStore.getState().openDialog(null);
    }
    // Every body hidden: nothing to change, with upstream's words.
    const made = await boxes();
    for (const name of ["A", "B", "C"]) useStore.getState().toggleBody(name);
    await start("solid.emboss");
    bothSquares();
    expect(shown()).toEqual([]);
    expect(embossCall(dialog(), shown())).toBe(NO_SHOWN_BODY);
    expect(NO_SHOWN_BODY).toBe("No shown body to change: show one");
    // A Target Face on A with only A and C shown: the face's body is the emboss's one target, and no targets are sent.
    useStore.getState().toggleBody("A");
    useStore.getState().toggleBody("C");
    useStore.getState().patchDialog({ face: { ref: { step: made["A"]!, role: "top" }, label: "top" } });
    expect((embossCall(dialog(), shown()) as Extract<OpCall, { op: "execute" }>).params).not.toHaveProperty("targets");
    useStore.getState().openDialog(null);
    useStore.setState({ hiddenBodies: new Set() });
  });

  // Value: protects=Emboss says why it cannot start with no body; fails_when=it opens a dialog that can only fail;
  // why_new=new command; seam=actions disabledReason; no_claim=none.
  it("needs a body", async () => {
    await connected();
    expect(disabledReason("solid.emboss")).toBe("no body to emboss yet");
  });
});

/** What the open Emboss dialog's handles place, as the canvas reads it from the store. */
function handles(): EmbossPicked {
  const s = useStore.getState();
  const d = dialog();
  const p = embossPicked(d, extrudeDialogSketch(d, s.snapshot!.sketches, s.snapshot!.steps), embossOnto(d, s.snapshot!.bodies, s.meshes));
  if (!p) throw new Error("the dialog shows no handles");
  return p;
}

/** A drag of the depth arrow from `from` to `to` mm along it, written into the dialog as the overlay writes it. */
function dragDepth(from: number, to: number): void {
  const d = dialog();
  const g = embossArrow(handles(), d)!;
  const at = (mm: number) => project(add(g.base, g.n, mm));
  const next = depthDragTo({ geom: g, mode: d.mode }, pressGap(g, at(from)), at(to), false);
  if (!next) throw new Error("nothing to drag");
  useStore.getState().patchDialog(next);
}

/** A drag of the marker to the screen point over the world point `to`: the face under it as the overlay picks it. */
function dragMarker(to: V3): void {
  const s = useStore.getState();
  const px = project(to);
  const hit = pickAt(px.x, px.y, { bodies: s.snapshot!.bodies, meshes: s.meshes, hidden: s.hiddenBodies, planeSize: 0, accept: new Set(["face"]), planesXray: false });
  const face = hit?.sel.kind === "face" ? { body: hit.sel.body, index: hit.sel.index, point: [hit.point.x, hit.point.y, hit.point.z] as V3 } : null;
  const next = moveTo(handles(), dialog(), face, snapStep(halfHeight(camera.get())), false);
  if (!next) throw new Error("nothing under the pointer takes the profiles");
  useStore.getState().patchDialog(next);
}

/** A turn of the ring's grip by `degrees` about the marker, counter-clockwise seen from the face's front. */
function turnGrip(degrees: number): void {
  const p = handles();
  const { at, n } = markerPlace(p)!;
  const r = ringRadius(at, n)!;
  const grip = gripAngle(p, n);
  const from = ringPoint(at, n, r, grip), to = ringPoint(at, n, r, grip + (degrees * Math.PI) / 180);
  const grab = pointerRingAngle(at, n, from)! - grip;
  useStore.getState().patchDialog({ angle: turnTo(p, dialog().angle, n, pointerRingAngle(at, n, to)! - grab, false) });
}

describe("the Emboss handles", () => {
  /** Block and logo, Emboss open with the block's top as its Target Face. */
  async function onTheTop(): Promise<{ block: string; logo: string }> {
    const made = await blockLogo();
    await start("solid.emboss");
    useStore.getState().patchDialog({ face: { ref: { step: made.block, role: "top" }, label: "top" } });
    return made;
  }

  // Value: protects=the depth arrow on the drawn block: on the top face, pointing out of it (the mesh's normals read as
  // the face's outward side), a drag of 10 mm along it adding 1 mm of depth, and a drag back past the face making a
  // deboss that OK builds; fails_when=the mesh normal points in, the drag runs 1:1, or the flip is lost in the call;
  // seam=EmbossHandles.tsx onDepth, calls embossCall; no_claim=pointer events (emboss-handles-overlay.test.ts).
  it("drags the depth at a tenth of the arrow's rate and past the face into a deboss", async () => {
    await onTheTop();
    const p = handles();
    expect(p.onto.kind).toBe("flat");
    const g = embossArrow(p, dialog())!;
    expect(g.n.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, 1]);
    expect(g.base[2]).toBeCloseTo(10, 9);
    dragDepth(10, 20);
    expect(dialog()).toMatchObject({ depth: "2.00 mm", mode: "emboss" });
    dragDepth(20, -15);
    expect(dialog()).toMatchObject({ depth: "1.50 mm", mode: "deboss" });
    await mutated(embossCall(dialog()) as OpCall, "deboss by the arrow");
    expect(volume("Block")).toBeCloseTo(12000 - 150, 6);
  });

  // Value: protects=upstream's marker on a picked face: a drag puts the profiles' middle under the pointer on the round
  // step, the marker follows, and OK builds the offsets the drag wrote; fails_when=the pick under the pointer is not
  // the Target Face's, or the offsets count from the wrong point; seam=view.ts project and pick.ts pickAt at the live
  // camera; no_claim=a free drag (emboss-handles.test.ts).
  it("moves the profiles with the marker and builds them there", async () => {
    await onTheTop();
    const f = handles().frame;
    // The logo's middle (10, 10) in its sketch, dragged to the world point (25, 20) on the top.
    const to: V3 = [25, 20, 10];
    dragMarker(to);
    const want = [dot(sub(to, f.origin), f.xDir) - 10, dot(sub(to, f.origin), f.yDir) - 10];
    expect([parseFloat(dialog().offsetX || "0"), parseFloat(dialog().offsetY || "0")]).toEqual(want.map((v) => Math.round(v / 0.5) * 0.5));
    expect(markerPlace(handles())!.at.map((v) => Math.round(v * 1e6) / 1e6)).toEqual([25, 20, 10]);
    const r = await mutated(embossCall(dialog()) as OpCall, "emboss moved by the marker");
    expect(volume("Block")).toBeCloseTo(12000 + 100, 6);
    const step = useStore.getState().snapshot!.steps.find((x) => x.stepId === r.feature)!;
    expect([step.params["offset_x"] ?? 0, step.params["offset_y"] ?? 0]).toEqual(want);
  });

  // Value: protects=the ring dragged on screen setting Angle in 5° steps, counter-clockwise seen from the face's front
  // positive; fails_when=the screen angle is read about the wrong normal or the grab offset jumps the grip;
  // seam=embossHandles.ts ringPoint, pointerRingAngle; no_claim=none beyond protects.
  it("turns the profiles with the ring", async () => {
    await onTheTop();
    turnGrip(90);
    expect(dialog().angle).toBe("90 deg");
    turnGrip(37);
    expect(dialog().angle).toBe("125 deg");
    expect(dialog()).toMatchObject({ offsetX: "", offsetY: "" });
  });

  // Value: protects=handles editing the open dialog only: Esc or Cancel after dragging all three leaves the log as it
  // was; fails_when=a drag commits a step; seam=store openDialog; no_claim=the preview's own lifecycle.
  it("changes nothing in the log until OK", async () => {
    await onTheTop();
    const before = useStore.getState().snapshot!.state.revision;
    dragDepth(10, 30);
    dragMarker([30, 20, 10]);
    turnGrip(45);
    useStore.getState().openDialog(null);
    expect(useStore.getState().snapshot!.state.revision).toBe(before);
  });

  // Value: protects=upstream's handles round a cylinder wall (place_gizmo/emboss.rs Onto::Wall): with the sleeve's wall
  // as Target Face the marker stands on the wall where the wrap puts the badge's middle, the depth arrow points out of the
  // wall, a drag of the marker round the wall writes the arc length into Offset X and the height into Offset Y, and OK
  // builds the wrap there (+21, upstream cylinder_badge); fails_when=the wall shows no handles, the marker is put along
  // the sketch's normal, or the drag reads the chord as the offset; seam=embossHandles.ts unrolled, land, lift,
  // onTheTurnOf, runtime faceRefs' wall; no_claim=pointer events (emboss-handles-overlay.test.ts).
  it("stands on a cylinder wall and moves the profiles round it", async () => {
    await connected();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "the sleeve's sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [0, 0], radius: 10 } }, "its circle");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    const sleeve = (await mutated({ op: "solid.extrude", params: { distance: 20, name: "Sleeve" } }, "Sleeve")).feature;
    await mutated({ op: "sketch.create", params: { plane: { origin: [0, 10, 0], x_dir: [-1, 0, 0], y_dir: [0, 0, 1] } } }, "the badge's sketch");
    await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [-2, 5], p1: [2, 10] } }, "the badge");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    // Seen from the badge's side, so the wall there is what the pointer is over.
    camera.set({ ...lookingFrom(camera.get(), [0, 1, 0.3]), target: [0, 0, 10], distance: 80 });
    syncCamera(camera.get());
    await start("solid.emboss");
    useStore.getState().patchDialog({ face: { ref: { step: sleeve, role: "side:c1" }, label: "the wall" } });
    const p = handles();
    expect(p.onto.kind).toBe("wall");
    const round = (v: V3) => v.map((x) => Math.round(x * 1e6) / 1e6 + 0);
    expect(round(markerPlace(p)!.at)).toEqual([0, 10, 7.5]);
    expect(round(embossArrow(p, dialog())!.n)).toEqual([0, 1, 0]);
    // 3 round the wall towards the sketch's x (−X) and 5 up: 0.3 rad on a wall of radius 10.
    dragMarker([-10 * Math.sin(0.3), 10 * Math.cos(0.3), 12.5]);
    expect([parseFloat(dialog().offsetX), parseFloat(dialog().offsetY)]).toEqual([3, 5]);
    expect(round(markerPlace(handles())!.at)).toEqual(round([-10 * Math.sin(0.3), 10 * Math.cos(0.3), 12.5]));
    const before = volume("Sleeve");
    await mutated(embossCall(dialog()) as OpCall, "emboss round the wall");
    expect(volume("Sleeve") - before).toBeCloseTo(21, 4);
  });

  // Value: protects=no handles on a curved Target Face that is not a cylinder wall (an oval's side), which NuoCAD's emboss
  // does not place on (upstream shows none for faces it does not place on); fails_when=such a face gets a marker and an
  // arrow that place nothing the build makes; seam=embossHandles.ts embossOnto; no_claim=none beyond protects.
  it("shows no handles on a curved face that is not a cylinder wall", async () => {
    await blockLogo();
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "an oval's sketch");
    await mutated({ op: "sketch.edit", command: "sketch.ellipse", params: { center: [70, 15], major: [80, 15], minor_radius: 5, axes: false } }, "an oval");
    await mutated({ op: "sketch.finish", params: {} }, "done");
    await mutated({ op: "solid.extrude", params: { distance: 10, name: "Oval", operation: "new" } }, "Oval");
    const s = useStore.getState();
    const oval = s.snapshot!.bodies.find((b) => b.name === "Oval")!;
    const side = oval.faces.find((f, k) => f.ref?.role !== undefined && facePlane(s.meshes.get(oval.meshId)!, k) === null)!;
    expect(side.wall).toBeUndefined();
    await start("solid.emboss");
    useStore.getState().patchDialog({ face: { ref: { step: side.ref!.step, role: side.ref!.role! }, label: side.label } });
    expect(embossOnto(dialog(), useStore.getState().snapshot!.bodies, useStore.getState().meshes)).toBeNull();
  });
});
