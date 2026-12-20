// @vitest-environment happy-dom
// Insert › STEP… in the app (src/ui/stepFile.ts insertStep): the import is one Import feature in the timeline, its
// file.insert_step, and Delete on it, or on the component it made, takes the whole import away. The steps it generated
// (a file.import_body per body, the component.create) refuse a retract of their own.

import { afterEach, describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops";
import { setFileIO } from "../src/ui/file";
import { insertStep } from "../src/ui/stepFile";
import { deleteComponent } from "../src/ui/actions";
import { useStore } from "../src/ui/store";
import { bodiesMadeBy, featureList, ownerOfComponent } from "../src/ui/shell/features";
import { box, kernel, must, solver } from "./support";
import { connected, mutated } from "./ui-support";

afterEach(() => setFileIO(null));

/** A STEP file of two boxes, Box and Peg, as NuoCAD exports it. */
function twoBoxes(): Uint8Array {
  const src = new PilotCadOps(kernel, solver);
  box(src);
  box(src, { p0: [50, 0], p1: [60, 10], name: "Peg" });
  return new TextEncoder().encode(must(src.file.exportStep({ name: "Fixture" })).data);
}

/** A fresh app with fixture.step inserted through Insert › STEP…. */
async function inserted(): Promise<void> {
  await connected();
  const bytes = twoBoxes();
  setFileIO({ pick: async () => ({ name: "fixture.step", bytes }), save: async () => null, confirm: () => true });
  await insertStep();
  expect(useStore.getState().snapshot!.state.bodies.map((b) => b.name).sort()).toEqual(["Box", "Peg"]);
}

describe("Insert › STEP… in the timeline", () => {
  // Value: protects=an import can be taken away from the app; fails_when=the timeline lists the generated
  // file.import_body steps, whose retract is refused, and not the file.insert_step that owns them; why_new=the
  // 2026-12-20 outside review (#13, the UI cannot delete an import); seam=featureList over a snapshot's step owners;
  // no_claim=the timeline's drawing.
  it("lists the import as one Import feature, and Delete on it removes its bodies", async () => {
    await inserted();
    const snap = useStore.getState().snapshot!;
    const rows = featureList(snap);
    expect(rows.map((f) => [f.command, f.name, f.icon])).toEqual([["file.insert_step", "Import1", "import"]]);
    expect(bodiesMadeBy(snap, [rows[0]!.step]).sort()).toEqual(["Box", "Peg"]);
    // The timeline's Delete (Timeline.tsx, keys.ts): a retract of the row's step.
    await mutated({ op: "retract", stepId: rows[0]!.step }, "delete Import1");
    const after = useStore.getState().snapshot!;
    expect(after.state.bodies).toEqual([]);
    expect(after.state.components ?? []).toEqual([]);
    expect(featureList(after)).toEqual([]);
  });

  // Value: protects=the browser's Delete on an imported component; fails_when=it sends component.delete, which a
  // generated component refuses; why_new=#13 of the 2026-12-20 outside review; seam=deleteComponent's owner lookup;
  // no_claim=components the user made, which keep component.delete.
  it("deletes the component an import made by retracting the import", async () => {
    await inserted();
    const snap = useStore.getState().snapshot!;
    const comp = snap.state.components![0]!.id;
    const owner = snap.steps.find((s) => s.command === "file.insert_step")!.stepId;
    expect(ownerOfComponent(snap, comp)).toBe(owner);
    await deleteComponent(comp, "Fixture");
    const after = useStore.getState().snapshot!;
    expect(after.state.bodies).toEqual([]);
    expect(after.state.components ?? []).toEqual([]);
    expect(after.steps.find((s) => s.stepId === owner)!.retracted).toBe(true);
  });

  it("keeps component.delete for a component the user made", async () => {
    await connected();
    await mutated({ op: "execute", id: "component.create", params: { name: "Mine" } }, "a component");
    const comp = useStore.getState().snapshot!.state.components![0]!.id;
    expect(ownerOfComponent(useStore.getState().snapshot!, comp)).toBeNull();
    await deleteComponent(comp, "Mine");
    expect(useStore.getState().snapshot!.state.components ?? []).toEqual([]);
  });
});
