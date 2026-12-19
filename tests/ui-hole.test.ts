// Hole dialog and toolbar entry (upstream dialogs_hole.rs, dialogs.rs Kind::Hole at b01cd95157),
// through the app's store over an in-process runtime: opening from the command, preselection,
// simple/counterbore/countersink, ISO 273 clearance + screw head, cosmetic tapped hole, sketch placement,
// timeline/browser listing and Edit Feature.

import { describe, expect, it } from "vitest";
import { disabledReason, start } from "../src/ui/actions.js";
import { holeCall, holeDialogFromParams, newHoleDialog } from "../src/ui/dialogs/calls.js";
import { parseTrack } from "../src/ui/track.js";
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
});
