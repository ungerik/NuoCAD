// Hole dialog and toolbar entry (upstream dialogs_hole.rs, dialogs.rs Kind::Hole at b01cd95157),
// through the app's store over an in-process runtime: opening from the command, preselection,
// simple/counterbore/countersink, ISO 273 clearance + screw head, cosmetic tapped hole, sketch placement,
// timeline/browser listing and Edit Feature.

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { holeCall, holeDialogFromParams, newHoleDialog } from "../src/ui/dialogs/calls.js";
import { HoleDialog } from "../src/ui/dialogs/HoleDialog.js";
import { dialogFields, parseTrack } from "../src/ui/track.js";
import { editFeature } from "../src/ui/shell/Browser.js";
import { featureFolder, featureList } from "../src/ui/shell/features.js";
import { useStore, type Dialog } from "../src/ui/store.js";
import type { OpCall } from "../src/runtime/protocol.js";
import { connected, mutated } from "./ui-support.js";

async function plate(w = 60, d = 40, h = 20, name = "Plate"): Promise<string> {
  await connected();
  await mutated({ op: "sketch.create", params: { plane: "XY" } }, "plate sketch");
  await mutated({ op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [w, d] } }, "plate rect");
  await mutated({ op: "sketch.finish", params: {} }, "finish sketch");
  return (await mutated({ op: "solid.extrude", params: { distance: h, name } }, "extrude plate")).feature;
}

const dialog = <K extends Dialog["kind"]>(kind: K) => {
  const d = useStore.getState().dialog;
  expect(d?.kind).toBe(kind);
  return d as Extract<Dialog, { kind: K }>;
};
const volume = (name = "Plate") => useStore.getState().snapshot!.state.bodies.find((b) => b.name === name)!.measures.volume_mm3;

describe("the Hole dialog", () => {
  // Value: protects=Hole is disabled until a body exists, opens from solid.hole (pre-filling position when a face is selected),
  // drills an ISO 273 M5 clearance counterbore for an ISO 4762 socket head, and appears in the timeline and Features folder as Hole1;
  // fails_when=toolbar command is missing, holeCall emits wrong params, or timeline icon/name is missing;
  // why_new=first Hole UI port; seam=actions start + calls holeCall + features featureList; no_claim=canvas pointer hit-testing.
  it("opens from solid.hole, drills an ISO 273 clearance counterbore, and lists Hole1 in timeline", async () => {
    await connected();
    expect(disabledReason("solid.hole")).toBe("no body to drill yet");

    await plate(60, 40, 20, "Plate");
    expect(disabledReason("solid.hole")).toBeNull();

    await start("solid.hole");
    expect(dialog("hole")).toMatchObject({ placement: "point", holeType: "simple", tapType: "simple", extent: "distance" });
    expect(typeof holeCall(dialog("hole"))).toBe("string"); // waiting for face pick

    // Pick a point on the top face (z = 20), switch to Clearance M5 normal + ISO 4762 counterbore, Through All.
    useStore.getState().patchDialog({
      position: [20, 20, 20],
      positionLabel: "Plate (20, 20, 20)",
      holeType: "counterbore",
      tapType: "clearance",
      clearanceSize: "M5",
      clearanceFit: "normal",
      head: "ISO 4762",
      diameter: "5.5 mm",
      cbDiameter: "9.5 mm",
      cbDepth: "5.5 mm",
      extent: "all",
    });

    const call = holeCall(dialog("hole"));
    expect(call).toEqual({
      op: "execute",
      id: "solid.hole",
      params: {
        position: [20, 20, 20],
        clearance: "M5",
        fit: "normal",
        head: "ISO 4762",
        type: "counterbore",
      },
    });

    const r = await mutated(call as OpCall, "drill M5 SHCS clearance hole");
    expect(r.evaluation.status).toBe("ok");
    const vShcs = Math.PI * (9.5 / 2) ** 2 * 5.5 + Math.PI * (5.5 / 2) ** 2 * (20 - 5.5);
    expect(volume("Plate")).toBeCloseTo(60 * 40 * 20 - vShcs, 3);

    const snap = useStore.getState().snapshot!;
    expect(featureList(snap).map((f) => [f.name, f.icon])).toEqual([
      ["Sketch1", "sketch"],
      ["Extrude1", "extrude"],
      ["Hole1", "hole"],
    ]);
    expect(featureFolder(snap).map((f) => f.name)).toEqual(["Extrude1", "Hole1"]);
  });

  // Value: protects=tapped hole creation via the Hole dialog and Edit Feature round-tripping through holeDialogFromParams
  // and amending to a different hole configuration (clearing old keys with null);
  // fails_when=Edit Hole drops thread fields or amend leaves stale keys behind;
  // why_new=Edit Hole flow; seam=Browser editFeature + holeDialogFromParams + holeCall amend; no_claim=none.
  it("drills a cosmetic tapped hole and edits it via Edit Feature", async () => {
    await plate(60, 40, 20, "Plate");
    await start("solid.hole");
    useStore.getState().patchDialog({
      position: [30, 20, 20],
      positionLabel: "Plate (30, 20, 20)",
      tapType: "tapped",
      thread: "M8",
      threadClass: "6H",
      diameter: "6.8 mm",
      extent: "distance",
      depth: "12 mm",
      angled: true,
      tipAngle: "118 deg",
    });

    const call = holeCall(dialog("hole"));
    expect(call).toEqual({
      op: "execute",
      id: "solid.hole",
      params: {
        position: [30, 20, 20],
        thread: "M8",
        thread_class: "6H",
        type: "simple",
        depth: 12,
        tip_angle: 118,
      },
    });
    const created = await mutated(call as OpCall, "M8-6H blind tapped hole");
    expect(useStore.getState().snapshot!.state.threads).toHaveLength(1);
    expect(useStore.getState().snapshot!.state.threads![0]!.designation).toBe("M8-6H");

    // Reopen with Edit Feature -> recalls tapped M8-6H, depth 12, tip_angle 118.
    useStore.getState().openDialog(null);
    await editFeature(created.feature);
    expect(dialog("hole")).toMatchObject({
      editing: created.feature,
      placement: "point",
      tapType: "tapped",
      thread: "M8",
      threadClass: "6H",
      extent: "distance",
      depth: "12 mm",
      angled: true,
      tipAngle: "118 deg",
    });

    // Switch to Simple through-all d=10 mm and apply amend -> clears thread keys cleanly.
    useStore.getState().patchDialog({
      tapType: "simple",
      diameter: "10 mm",
      extent: "all",
    });
    const amendCall = holeCall(dialog("hole"));
    expect(amendCall).toMatchObject({ op: "amend", stepId: created.feature });
    await mutated(amendCall as OpCall, "amend to 10 mm through hole");
    expect(useStore.getState().snapshot!.state.threads ?? []).toHaveLength(0);
    expect(volume("Plate")).toBeCloseTo(60 * 40 * 20 - Math.PI * 25 * 20, 3);
  });

  // Value: protects=sketch-placed multiple holes through the Hole dialog (From Sketch mode);
  // fails_when=holeCall emits position instead of sketch or omits flip;
  // why_new=sketch placement in Hole dialog; seam=holeCall + runtime execute; no_claim=none.
  it("drills holes at sketch points in From Sketch mode", async () => {
    const ext = await plate(60, 40, 10, "Plate");
    const sk = (await mutated({ op: "sketch.create", params: { plane: { face: { step: ext, role: "top" } }, name: "Pts" } }, "face sketch")).feature;
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [15, 20] } }, "pt 1");
    await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [45, 20] } }, "pt 2");
    await mutated({ op: "sketch.finish", params: {} }, "finish");

    await start("solid.hole");
    useStore.getState().patchDialog({
      placement: "sketch",
      sketch: sk,
      diameter: "6 mm",
      extent: "all",
    });
    const call = holeCall(dialog("hole"));
    expect(call).toEqual({
      op: "execute",
      id: "solid.hole",
      params: { sketch: sk, diameter: 6, type: "simple" },
    });
    await mutated(call as OpCall, "2 sketch holes");
    expect(volume("Plate")).toBeCloseTo(60 * 40 * 10 - 2 * Math.PI * 9 * 10, 3);
  });

  // Value: protects=Edit Hole preserves head_gap and to:{point}, clears series on switch to Simple, refuses missing screw
  // head size, and session tracks accept Hole dialog records (dialogShapeOk); fails_when=Edit Hole corrupts head_gap or
  // to:{point}, leaves stale series, or saved tracks reject Hole dialog events; why_new=code-review fixes;
  // seam=holeDialogFromParams + holeCall + track.ts parseTrack; no_claim=none.
  it("preserves head_gap and to:{point} on Edit Hole, clears series, refuses missing head size, and passes track validation", async () => {
    await plate(60, 40, 20, "Plate");

    // 1. Custom head_gap = 1.0 mm on M5 ISO 4762: Edit Hole recalls 10.5 x 6.0 and unchanged OK does not shrink it.
    const hGap = await mutated(
      { op: "execute", id: "solid.hole", params: { position: [15, 20, 20], clearance: "M5", head: "ISO 4762", head_gap: 1.0 } },
      "M5 SHCS with 1 mm head gap",
    );
    await editFeature(hGap.feature);
    expect(dialog("hole")).toMatchObject({ cbDiameter: "10.5 mm", cbDepth: "6 mm", headGap: "1 mm" });
    const unchanged = holeCall(dialog("hole"));
    expect(unchanged).toMatchObject({ op: "amend", stepId: hGap.feature });
    expect((unchanged as { params: Record<string, unknown> }).params["cb_diameter"]).toBeNull();
    expect((unchanged as { params: Record<string, unknown> }).params["head_gap"]).toBe(1);

    // 2. Tapped hole with `series`: switching to Simple in Edit Hole clears `series` so amend succeeds.
    const hSeries = await mutated(
      { op: "execute", id: "solid.hole", params: { position: [35, 20, 20], thread: "M6", series: "iso_metric_coarse", depth: 10 } },
      "M6 tapped with explicit series",
    );
    await editFeature(hSeries.feature);
    useStore.getState().patchDialog({ tapType: "simple", diameter: "6 mm" });
    const clearedCall = holeCall(dialog("hole"));
    expect((clearedCall as { params: Record<string, unknown> }).params["series"]).toBeNull();
    const amended = await mutated(clearedCall as OpCall, "switch to simple hole");
    expect(amended.evaluation.status).toBe("ok");

    // 3. `to: { point }` is preserved by holeDialogFromParams (not silently converted to Through All).
    const fromPt = holeDialogFromParams("step-1", { position: [20, 20, 20], diameter: 6, to: { point: [20, 20, 5] } });
    expect(fromPt.extent).toBe("to");
    expect(fromPt.to).toEqual({ ref: { point: [20, 20, 5] }, label: "(20, 20, 5)" });

    // 4. Missing head size (M1.6 has no ISO 4762 head): holeCall refuses cleanly before hitting the core.
    const badHead = holeCall(newHoleDialog({ position: [20, 20, 20], holeType: "counterbore", tapType: "clearance", clearanceSize: "M1.6", head: "ISO 4762", extent: "all" }));
    expect(typeof badHead).toBe("string");

    // 5. Session track validation accepts a Hole dialog event.
    const header = JSON.stringify({ kind: "track", schema: 1, id: "t1", started: "2026-12-19T00:00:00Z", log: { first: "op-1", from: 0, to: 1 } });
    const trackLine = JSON.stringify({
      rev: 1,
      t: 100,
      kind: "dialog",
      dialog: newHoleDialog({ position: [20, 20, 20], positionLabel: "Plate (20, 20, 20)" }),
    });
    const parsed = parseTrack(`${header}\n${trackLine}\n`, { first: "op-1", revision: 1 });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.events).toHaveLength(1);
  });

  // Value: protects=start("solid.hole") pre-fills a point on a preselected planar face, skips pre-fill on a curved
  // cylindrical wall, and finishes an open sketch before opening the Hole dialog; fails_when=planar preselection drops
  // position, curved preselection picks a bogus off-surface point, or an open sketch blocks starting Hole; why_new=covers
  // actions.ts solid.hole preselection & open-sketch branches; seam=actions start + store selection; no_claim=canvas raycast.
  it("pre-fills planar face preselection, skips curved faces, and auto-finishes an open sketch", async () => {
    await plate(60, 40, 20, "Plate");
    const snap = useStore.getState().snapshot!;
    const plateBody = snap.bodies.find((b) => b.name === "Plate")!;
    const plateMesh = useStore.getState().meshes.get(plateBody.meshId)!;
    // Find the top face (z = 20) in the tessellated mesh.
    const topFaceIdx = plateMesh.faces.findIndex((f) => {
      const vi = plateMesh.indices[f.start]!;
      return Math.abs(plateMesh.normals[vi * 3 + 2]! - 1) < 1e-4;
    });
    expect(topFaceIdx).toBeGreaterThanOrEqual(0);

    // 1. Preselected planar face -> start("solid.hole") auto-fills a point lying on z = 20.
    useStore.setState({ selection: [{ kind: "face", body: "Plate", index: topFaceIdx }] });
    await start("solid.hole");
    const pre = dialog("hole");
    expect(pre.position).not.toBeNull();
    expect(pre.position![2]).toBeCloseTo(20, 3);
    expect(pre.positionLabel).toContain("Plate");

    // 2. Preselected curved cylindrical face -> start("solid.hole") leaves position null.
    useStore.getState().openDialog(null);
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "cyl sketch");
    await mutated({ op: "sketch.edit", command: "sketch.circle.center", params: { center: [100, 20], radius: 10 } }, "cyl circle");
    await mutated({ op: "sketch.finish", params: {} }, "finish cyl");
    await mutated({ op: "solid.extrude", params: { distance: 20, name: "Shaft" } }, "extrude shaft");
    const shaftBody = useStore.getState().snapshot!.bodies.find((b) => b.name === "Shaft")!;
    const shaftMesh = useStore.getState().meshes.get(shaftBody.meshId)!;
    const curvedIdx = shaftMesh.faces.findIndex((f) => {
      const vi = shaftMesh.indices[f.start]!;
      return Math.abs(shaftMesh.normals[vi * 3 + 2]!) < 0.1;
    });
    expect(curvedIdx).toBeGreaterThanOrEqual(0);
    useStore.setState({ selection: [{ kind: "face", body: "Shaft", index: curvedIdx }] });
    await start("solid.hole");
    expect(dialog("hole").position).toBeNull();

    // 3. Starting Hole while a sketch is open finishes the sketch first and opens the dialog.
    useStore.getState().openDialog(null);
    useStore.setState({ selection: [] });
    await mutated({ op: "sketch.create", params: { plane: "XY" } }, "open sketch");
    expect(useStore.getState().snapshot!.state.activeSketch).not.toBeNull();
    await start("solid.hole");
    expect(useStore.getState().snapshot!.state.activeSketch).toBeNull();
    expect(dialog("hole").kind).toBe("hole");
  });

  // Value: protects=holeCall and holeDialogFromParams branches for countersink (+ ISO 10642, custom csAngle, headClearance),
  // tapped left-hand partial-depth with custom tap drill, To Object (face/vertex/missing), drilled/flat tip_angle,
  // sketch points/flip/missing, and shown body scope (NO_SHOWN_BODY); fails_when=a UI field drops or mis-maps on execute or
  // Edit Hole; why_new=covers remaining calls.ts branches; seam=calls.ts holeCall + holeDialogFromParams; no_claim=none.
  it("maps countersink, left-hand partial thread, To Object, sketch flip/points and shown scope in calls.ts", () => {
    // 1. Countersink ISO 10642 with custom angle + headClearance + shown targets.
    const csCall = holeCall(
      newHoleDialog({
        position: [20, 20, 20],
        holeType: "countersink",
        tapType: "clearance",
        clearanceSize: "M5",
        clearanceFit: "close",
        head: "ISO 10642",
        diameter: "5.3 mm",
        csDiameter: "12.2 mm",
        csAngle: "82 deg",
        headClearance: "1.5 mm",
        extent: "all",
      }),
      ["Plate"],
    );
    expect(csCall).toEqual({
      op: "execute",
      id: "solid.hole",
      params: {
        position: [20, 20, 20],
        clearance: "M5",
        fit: "close",
        head: "ISO 10642",
        type: "countersink",
        cs_angle: 82,
        head_clearance: 1.5,
        targets: ["Plate"],
      },
    });
    // Empty shown scope refuses with NO_SHOWN_BODY.
    expect(typeof holeCall(newHoleDialog({ position: [20, 20, 20], extent: "all" }), [])).toBe("string");

    // 2. Tapped left-hand partial-depth with custom tap drill & validation errors.
    const tapCall = holeCall(
      newHoleDialog({
        position: [20, 20, 20],
        tapType: "tapped",
        thread: "M8",
        threadClass: "6H",
        hand: "left",
        threadFullDepth: false,
        threadDepth: "8 mm",
        diameter: "6.7 mm",
        extent: "distance",
        depth: "14 mm",
        angled: false,
      }),
    );
    expect(tapCall).toEqual({
      op: "execute",
      id: "solid.hole",
      params: {
        position: [20, 20, 20],
        thread: "M8",
        thread_class: "6H",
        hand: "left",
        thread_depth: 8,
        diameter: 6.7,
        type: "simple",
        depth: 14,
      },
    });
    expect(holeCall(newHoleDialog({ position: [20, 20, 20], tapType: "tapped", threadFullDepth: false, threadDepth: "0" }))).toMatch(/Thread depth/);
    expect(holeCall(newHoleDialog({ position: [20, 20, 20], holeType: "countersink", csAngle: "180 deg" }))).toMatch(/Countersink angle/);
    expect(holeCall(newHoleDialog({ position: [20, 20, 20], extent: "to", to: null }))).toMatch(/To face or corner/);
    expect(holeCall(newHoleDialog({ placement: "sketch", sketch: null }))).toMatch(/finished sketch/);

    // 3. Sketch placement with points + flip + To Object vertex.
    const skCall = holeCall(
      newHoleDialog({
        placement: "sketch",
        sketch: "sk-1",
        points: ["p1", "p2"],
        flip: true,
        extent: "to",
        to: { ref: { vertex: { step: "s1", role: "v1" } }, label: "v1" },
        angled: true,
        tipAngle: "135 deg",
      }),
    );
    expect(skCall).toEqual({
      op: "execute",
      id: "solid.hole",
      params: {
        sketch: "sk-1",
        points: ["p1", "p2"],
        flip: true,
        diameter: 10,
        type: "simple",
        to: { vertex: { step: "s1", role: "v1" } },
        tip_angle: 135,
      },
    });

    // 4. holeDialogFromParams round-trips countersink + ISO 10642 + to:{face}/{vertex} + drilled/flat tip_angle.
    const fromCs = holeDialogFromParams("st-1", {
      position: [10, 10, 10],
      clearance: "M5",
      head: "ISO 10642",
      head_clearance: 1.5,
      to: { face: { step: "ext-1", role: "bottom" } },
      tip_angle: 180,
    });
    expect(fromCs).toMatchObject({
      holeType: "countersink",
      tapType: "clearance",
      head: "ISO 10642",
      csDiameter: "12.2 mm",
      headClearance: "1.5 mm",
      extent: "to",
      to: { ref: { face: { step: "ext-1", role: "bottom" } }, label: "bottom" },
      angled: false,
    });
    const fromDrilled = holeDialogFromParams("st-2", {
      sketch: "sk-1",
      points: ["p1"],
      flip: true,
      type: "drilled",
      diameter: 6,
      to: { vertex: { step: "ext-1", role: "v0" } },
    });
    expect(fromDrilled).toMatchObject({
      placement: "sketch",
      sketch: "sk-1",
      points: ["p1"],
      flip: true,
      angled: true,
      tipAngle: "118 deg",
      extent: "to",
      to: { ref: { vertex: { step: "ext-1", role: "v0" } }, label: "v0" },
    });
  });

  // Value: protects=HoleDialog JSX renders every mode cleanly without throwing (Simple/Point, Clearance/Counterbore with
  // unsupported-head warning, Countersink/To Object, Tapped partial-depth, and Sketch/Edit Hole); fails_when=a branch in
  // HoleDialog.tsx crashes or omits its mode-specific controls/warnings; why_new=HoleDialog.tsx had zero render coverage;
  // seam=HoleDialog React component via renderToStaticMarkup; no_claim=interactive DOM events.
  it("renders HoleDialog across placement, hole type, tap type, extent and edit modes", async () => {
    await plate(60, 40, 20, "Plate");

    // 1. Default Point + Simple + Distance + Angle
    const mSimple = renderToStaticMarkup(createElement(HoleDialog, { d: newHoleDialog() }));
    expect(mSimple).toContain("HOLE");
    expect(mSimple).toContain("Click a face");
    expect(mSimple).toContain('aria-label="Diameter"');
    expect(mSimple).toContain('aria-label="Depth"');
    expect(mSimple).toContain('aria-label="Tip Angle"');

    // 2. Clearance + Counterbore + ISO 4762 with M1.6 -> renders headProblem warning + Counterbore inputs
    const mHeadWarn = renderToStaticMarkup(
      createElement(HoleDialog, {
        d: newHoleDialog({
          position: [20, 20, 20],
          holeType: "counterbore",
          tapType: "clearance",
          clearanceSize: "M1.6",
          head: "ISO 4762",
        }),
      }),
    );
    expect(mHeadWarn).toContain('aria-label="Screw Head"');
    expect(mHeadWarn).toContain('aria-label="Counterbore Diameter"');
    // dialogs_hole.rs captions, with the diameter sign U+2300 (upstream #36516).
    expect(mHeadWarn).toContain(">Counterbore \u2300<");
    expect(mHeadWarn).toContain("no ISO 4762 head");

    // 3. Countersink + To Object
    const mCsink = renderToStaticMarkup(
      createElement(HoleDialog, {
        d: newHoleDialog({
          position: [20, 20, 20],
          holeType: "countersink",
          extent: "to",
          to: { ref: { face: { step: "s1", role: "bottom" } }, label: "bottom" },
        }),
      }),
    );
    expect(mCsink).toContain('aria-label="Countersink Diameter"');
    expect(mCsink).toContain(">Countersink \u2300<");
    expect(mCsink).toContain('aria-label="Head Clearance"');
    expect(mCsink).toContain("bottom");

    // 4. Tapped + partial depth + custom non-catalog thread
    const mTapped = renderToStaticMarkup(
      createElement(HoleDialog, {
        d: newHoleDialog({
          position: [20, 20, 20],
          tapType: "tapped",
          thread: "M11x1",
          threadFullDepth: false,
          threadDepth: "9 mm",
        }),
      }),
    );
    expect(mTapped).toContain("Tap Drill");
    expect(mTapped).toContain("M11x1");
    expect(mTapped).toContain('aria-label="Thread Depth"');

    // 5. Sketch placement + Through All + Edit mode
    const mEditSketch = renderToStaticMarkup(
      createElement(HoleDialog, {
        d: newHoleDialog({
          placement: "sketch",
          extent: "all",
          editing: "step-1",
        }),
      }),
    );
    expect(mEditSketch).toContain("EDIT HOLE");
    expect(mEditSketch).toContain('aria-label="Flip Direction"');
    expect(mEditSketch).not.toContain('aria-label="Depth"');
    expect(mEditSketch).not.toContain('aria-label="Drill Point"');
  });

  // Value: protects=Edit Hole preserves from_position/direction/single/series and normalizes clearance size, allows
  // amending diameter after a referenced sketch point is retracted, keeps parent sketch status ok when a sketch hole fails,
  // enforces shown-body scope for From Sketch, and populates dialogFields for track replay;
  // fails_when=Edit Hole drops API placement fields, locks out edits after point deletion, fails parent sketches, drills
  // hidden bodies in From Sketch mode, or renders empty track cards; why_new=Pass-1 UI review regression tests;
  // seam=none; no_claim=WebGL canvas raycasts.
  it("preserves API placement fields on Edit Hole, supports retracted-point amend, isolates sketch status, enforces sketch shownScope, and formats dialogFields", async () => {
    const ext = await plate(60, 40, 20, "Plate");

    // 1. Edit Hole preserves from_position + direction + series, and normalizes lowercase clearance ("m6" -> "M6").
    const fpHole = await mutated(
      { op: "execute", id: "solid.hole", params: { position: [20, 20, 25], from_position: true, direction: [0, 0, -1], diameter: 6, depth: 10 } },
      "from_position hole",
    );
    await editFeature(fpHole.feature);
    expect(dialog("hole").fromPosition).toBe(true);
    expect(dialog("hole").direction).toEqual([0, 0, -1]);
    useStore.getState().patchDialog({ diameter: "8 mm" });
    const fpAmended = await mutated(holeCall(dialog("hole")) as OpCall, "widen from_position hole");
    expect(fpAmended.evaluation.status).toBe("ok");

    const normDlg = holeDialogFromParams("s9", { position: [10, 10, 20], clearance: "m6", fit: "close" });
    expect(normDlg.clearanceSize).toBe("M6");

    // 2. Amending diameter via Edit Hole succeeds even after one of the sketch hole's points was retracted.
    const sk = (await mutated({ op: "sketch.create", params: { plane: { face: { step: ext, role: "top" } }, name: "Pts" } }, "sk")).feature;
    const p1 = (await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [15, 20] } }, "p1")).created!.points[0]!;
    const p2Res = await mutated({ op: "sketch.edit", command: "sketch.point", params: { point: [45, 20] } }, "p2");
    const p2 = p2Res.created!.points[0]!;
    await mutated({ op: "sketch.finish", params: {} }, "fin");
    const skHole = await mutated({ op: "execute", id: "solid.hole", params: { sketch: sk, points: [p1, p2], diameter: 4, depth: 5 } }, "2 holes");
    await mutated({ op: "retract", stepId: p2Res.feature }, "delete p2");
    await editFeature(skHole.feature);
    useStore.getState().patchDialog({ diameter: "6 mm" });
    const widened = await mutated(holeCall(dialog("hole")) as OpCall, "widen surviving sketch hole");
    expect(widened.evaluation.status).toBe("ok");

    // 3. When all points of a sketch-based solid.hole are retracted, solid.hole fails while parent sketch stays ok.
    const p1Step = useStore.getState().snapshot!.steps.find((s) => s.command === "sketch.point" && !s.retracted)!;
    await mutated({ op: "retract", stepId: p1Step.stepId }, "delete last point");
    const items = featureList(useStore.getState().snapshot!);
    expect(items.find((f) => f.step === sk)!.status).toBe("ok");
    expect(items.find((f) => f.step === skHole.feature)!.status).toBe("failed");

    // 4. From Sketch enforces shown-body scope: empty shown refuses, plane sketch targets shown, hidden face body refuses.
    const skDlg = newHoleDialog({ placement: "sketch", sketch: sk, diameter: "6 mm" });
    expect(typeof holeCall(skDlg, [])).toBe("string");
    expect(typeof holeCall(skDlg, ["Other"], "Plate")).toBe("string");
    const planeCall = holeCall(skDlg, ["Plate"], null);
    expect(typeof planeCall).toBe("object");
    if (typeof planeCall === "object" && planeCall.op === "execute") {
      expect(planeCall.params["targets"]).toEqual(["Plate"]);
    }

    // 5. dialogFields returns populated rows for kind: "hole" in track replay, and single + object direction + series
    //    round-trip cleanly through holeDialogFromParams -> holeCall.
    const fields = dialogFields(newHoleDialog({ position: [10, 10, 20], positionLabel: "Plate (10, 10, 20)", tapType: "tapped", thread: "M8", threadClass: "6H" }));
    expect(fields.length).toBeGreaterThanOrEqual(4);
    expect(fields.some(([k, v]) => k === "Thread" && v === "M8 6H")).toBe(true);

    const singleDlg = holeDialogFromParams("s-single", {
      sketch: sk,
      points: [p1],
      single: true,
      direction: { x: 0, y: 0, z: -1 },
      thread: "M8",
      series: "iso_metric_coarse",
      depth: 8,
    });
    expect(singleDlg.single).toBe(true);
    expect(singleDlg.direction).toEqual([0, 0, -1]);
    expect(singleDlg.series).toBe("iso_metric_coarse");
    const singleCall = holeCall(singleDlg);
    expect(typeof singleCall).toBe("object");
    if (typeof singleCall === "object" && singleCall.op === "amend") {
      expect(singleCall.params["single"]).toBe(true);
      expect(singleCall.params["direction"]).toEqual([0, 0, -1]);
      expect(singleCall.params["series"]).toBe("iso_metric_coarse");
    }
  });
});
