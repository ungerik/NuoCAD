// The STEP case of step A2 (references across components) of docs/plans/2026-11-18-extensions-mesh-assemblies.md: a
// part modelled in the root on an imported motor's faces f1, f2… while the motor stays in the component its import
// made, with no need to activate that component first. The bracket follows every amend of the import that keeps the
// file; one that reads another file asks for the faces again (X2's per-file sources) and follows once they are picked.
// Deleting the import's component keeps the import whole while the bracket uses it (decision 63).

import { describe, expect, it } from "vitest";
import { PilotCadOps } from "../src/ops/cadops.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** A STEP file of a motor: Housing 40 × 40 × `h` (faces f1 to f6, f6 on top) and a Shaft 10 × 10 × 10 on its top. */
function motorStep(h: number): string {
  const src = new PilotCadOps(kernel, solver);
  box(src, { p0: [0, 0], p1: [40, 40], distance: h, name: "Housing" });
  box(src, { p0: [15, 15], p1: [25, 25], distance: 10, name: "Shaft", plane: { origin: [0, 0, h], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } as never });
  return must(src.file.exportStep({ name: "Motor" })).data;
}

const body = (ops: PilotCadOps, name: string) => ops.getState().bodies.find((b) => b.name === name);
const bbox = (ops: PilotCadOps, name: string) => {
  const b = body(ops, name)!.measures.bbox;
  return [...b.min, ...b.max].map((v) => Math.round(v * 1000) / 1000 + 0);
};

/** An imported motor (30 high, a 45 high file beside it in the assets) with a root bracket sketched on its top face
 *  `f6` and a root fillet on its edge `f1|f2`; nothing activates the import's component. */
function motorWithBracket() {
  const ops = new PilotCadOps(kernel, solver);
  const short = must(ops.addAsset(new TextEncoder().encode(motorStep(30)))).asset;
  const long = must(ops.addAsset(new TextEncoder().encode(motorStep(45)))).asset;
  const r = must(ops.execute("file.insert_step", { path: short, name: "Motor" }, meta(ops, "bring the motor in")));
  const housing = r.generated!["body-1"]!;
  const sketch = must(ops.sketch.create({ plane: { face: { step: housing, role: "f6" } } } as never, meta(ops, "on the motor's top")));
  must(ops.sketch.rectangleTwoPoint({ p0: [-5, -5], p1: [5, 25] }, meta(ops, "the bracket's outline")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 4, name: "Bracket" } as never, meta(ops, "the bracket")));
  const fillet = must(ops.solid.fillet({ edges: [{ step: housing, role: "f1|f2" }], radius: 2 } as never, meta(ops, "round the housing's corner")));
  return { ops, r, housing, sketch: sketch.feature, fillet: fillet.feature, short, long };
}

describe("a part built on an imported STEP body from another component (A2)", () => {
  // Value: protects=a part modelled outside the import's component builds on its numbered faces and edges, and a write
  // on an imported body leaves it in the import's component (decision 62); fails_when=the sketch on f6 or the fillet on
  // f1|f2 is refused across components, or the fillet moves the housing to the root; why_new=the STEP case of A2;
  // seam=Replayer face and edge references, buildBodies keeping the body's component.
  it("sketches on the motor's face and fillets its edge from the root", () => {
    const { ops, r } = motorWithBracket();
    expect(ops.getState().activeComponent ?? "root").toBe("root");
    expect(ops.getState().steps.filter((s) => s.status !== "ok")).toEqual([]);
    expect(bbox(ops, "Bracket")).toEqual([-5, -5, 30, 5, 25, 34]);
    expect(body(ops, "Bracket")!.component).toBeUndefined();
    expect(body(ops, "Housing")!.component).toBe(r.component);
    expect(body(ops, "Housing")!.measures.volume_mm3!).toBeLessThan(48000);
  });

  // Value: protects=an amend of the import that keeps its file moves what was built on it; fails_when=the bracket stays
  // where the top face was, or the turn makes the references conflict; seam=rebuildExtension, the import's face roles.
  it("follows an amend of the import that keeps the file", () => {
    const { ops } = motorWithBracket();
    must(ops.amend(ops.getState().steps.find((s) => s.command === "file.insert_step")!.stepId, { up: "y" }, meta(ops, "the file was Y up")));
    expect(ops.getState().conflicts).toEqual([]);
    // Turned a quarter about X: the top face now faces -y, and the bracket stands on it.
    expect(bbox(ops, "Housing")).toEqual([0, -30, 0, 40, 0, 40]);
    expect(bbox(ops, "Bracket")).toEqual([-5, -34, -5, 5, -30, 25]);
  });

  // Value: protects=a longer motor read from another file: the bracket's face and the fillet's edge ask again (X2,
  // src/ops/sources.ts), and once picked again the bracket stands on the new top; fails_when=the conflict is skipped
  // and the bracket silently lands on whatever face is f6 now, or the rebind does not reach across components;
  // seam=Replayer.staleReference, resolve rebind; no_claim=matching faces by their shape (TODOS).
  it("asks for the faces again when the import reads a longer motor, then follows it", () => {
    const { ops, r, housing, sketch, fillet, long } = motorWithBracket();
    must(ops.amend(r.feature, { path: long }, meta(ops, "the 45 mm motor")));
    const conflicts = ops.getState().conflicts;
    expect(conflicts.map((c) => [c.ownerStep, c.ref.role]).sort()).toEqual([[fillet, "f1|f2"], [sketch, "f6"]].sort());
    expect(body(ops, "Bracket")).toBeUndefined();
    for (const c of conflicts) must(ops.resolve(c.conflictKey, { rebind: { step: housing, role: c.ref.role! } }, meta(ops, `pick ${c.ref.role} again`)));
    expect(ops.getState().conflicts).toEqual([]);
    expect(bbox(ops, "Bracket")).toEqual([-5, -5, 45, 5, 25, 49]);
    expect(body(ops, "Housing")!.measures.volume_mm3!).toBeLessThan(72000);
  });

  // A frozen outline (sketch.project `frozen`) keeps what it recorded, so the file its face came from no longer matters
  // to it: only the sketch that lies on the face asks again.
  it("asks nothing for a frozen outline of the motor's face when the import reads a longer motor", () => {
    for (const frozen of [false, true]) {
      const { ops, r, housing, long } = motorWithBracket();
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "a drawing below")));
      const outline = must(ops.sketch.project({ refs: [{ face: { step: housing, role: "f6" } }], ...(frozen ? { frozen } : {}) }, meta(ops, "the motor's top")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.amend(r.feature, { path: long }, meta(ops, "the 45 mm motor")));
      expect(ops.getState().conflicts.some((c) => c.ownerStep === outline.feature)).toBe(!frozen);
      expect(ops.getState().steps.find((s) => s.stepId === outline.feature)!.status).toBe(frozen ? "ok" : "conflict");
    }
  });

  // Value: protects=deleting the import's component while the root builds on it keeps the import whole in the history
  // (its file.insert_step, its component and every file.import_body: decision 63, an owner goes or stays with all it
  // generated), warns naming the root, and the bracket keeps following an amend of the import made through the
  // history; the delete undoes and a cold replay builds the same; fails_when=the delete is refused as a change of a
  // generated step (as before A2), retracts the import and leaves the bracket a conflict, or keeps half the import;
  // seam=component.delete, ownersWithin and usedFromOutside in replay.ts.
  it("keeps the import whole when its component is deleted under the bracket", () => {
    const { ops, r } = motorWithBracket();
    const del = must(ops.execute("component.delete", { component: r.component }, meta(ops, "delete the motor")));
    expect(new Set(del.kept)).toEqual(new Set([r.feature, r.component, ...Object.values(r.generated!)]));
    expect(del.users).toEqual(["root"]);
    expect(del.warnings.join("\n")).toMatch(/4 steps of the deleted component stay in the history because `[^`]+` still uses them: component `Motor`, Import1, Import2, file\.insert_step `Motor`/u);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Bracket"]);
    expect(ops.getState().components ?? []).toEqual([]);
    expect(bbox(ops, "Bracket")).toEqual([-5, -5, 30, 5, 25, 34]);

    must(ops.amend(r.feature, { up: "y" }, meta(ops, "Y up after all, through the history")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(bbox(ops, "Bracket")).toEqual([-5, -34, -5, 5, -30, 25]);

    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets });
    expect(cold.getState().bodies.map((b) => [b.name, bbox(cold, b.name)])).toEqual([["Bracket", [-5, -34, -5, 5, -30, 25]]]);

    must(ops.undo(meta(ops, "undo the amend")));
    must(ops.undo(meta(ops, "undo the delete")));
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Bracket", "Housing", "Shaft"]);
    expect(body(ops, "Housing")!.component).toBe(r.component);
  });

  // Value: protects=an import nothing outside uses goes with its component, owner and all; fails_when=the
  // file.insert_step stays behind with no component, or the delete is refused; seam=ownersWithin.
  it("deletes an unused import along with its component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const asset = must(ops.addAsset(new TextEncoder().encode(motorStep(30)))).asset;
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Motor" }, meta(ops, "bring the motor in")));
    const del = must(ops.execute("component.delete", { component: r.component }, meta(ops, "delete the motor")));
    expect(del.kept).toBeUndefined();
    expect(del.warnings).toEqual([]);
    expect(ops.getState().bodies).toEqual([]);
    expect(ops.getState().components ?? []).toEqual([]);
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets });
    // A deleted step shows as retracted: the import, its component and both bodies' steps.
    expect(new Set(cold.getState().steps.filter((s) => s.status !== "ok").map((s) => [s.stepId, s.status].join(" ")))).toEqual(new Set([r.feature, r.component, ...Object.values(r.generated!)].map((id) => `${id} retracted`)));
    expect(cold.getState().bodies).toEqual([]);
  });

  // Value: protects=a later delete of a component that has nothing to do with the import keeps nothing and warns of
  // nothing, while the import an earlier delete kept stays (its file.insert_step lies in the root, outside that tree),
  // through a cold replay; fails_when=a later delete counts the earlier delete's kept owner step as its own again;
  // why_new=the tests above delete once; seam=none; no_claim=a later delete that releases the import.
  // Value: protects=an amend of an import that a component delete kept (its component gone, the bracket still using it)
  // to a file with a third body is refused, naming the body it would add, and changes nothing, while an amend that only
  // changes its steps still lands; fails_when=rebuildExtension lands the new file.import_body in the root, where it
  // outlives its owner once the bracket goes and can be neither retracted nor deleted; why_new=the tests above amend a
  // kept import without adding a body; seam=none; no_claim=an extension step with a component of its own.
  it("refuses an amend that would add a body to an import a delete kept", () => {
    const { ops, r } = motorWithBracket();
    const plug = new PilotCadOps(kernel, solver);
    box(plug, { p0: [0, 0], p1: [40, 40], distance: 30, name: "Housing" });
    box(plug, { p0: [15, 15], p1: [25, 25], distance: 10, name: "Shaft", plane: { origin: [0, 0, 30], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } as never });
    box(plug, { p0: [60, 0], p1: [70, 10], distance: 5, name: "Plug" });
    const three = must(ops.addAsset(new TextEncoder().encode(must(plug.file.exportStep({ name: "Motor" })).data))).asset;
    must(ops.execute("component.delete", { component: r.component }, meta(ops, "delete the motor")));
    const revision = ops.getState().revision;
    const no = refused(ops.amend(r.feature, { path: three }, meta(ops, "a motor with a plug")), "Disabled");
    expect(no.what).toMatch(/belongs to a deleted component.*not add body-3/u);
    expect(ops.getState().revision).toBe(revision);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Bracket"]);
    must(ops.amend(r.feature, { up: "y" }, meta(ops, "Y up, through the history")));
  });

  it("does not report a kept import again on a later, unrelated delete", () => {
    const { ops, r } = motorWithBracket();
    const other = must(ops.component.create({ name: "Other", parent: "root" }, meta(ops, "other"))).component!;
    must(ops.component.activate({ component: "root" }, meta(ops, "back to root")));
    expect(must(ops.execute("component.delete", { component: r.component }, meta(ops, "delete the motor"))).kept).toContain(r.feature);
    const second = must(ops.execute("component.delete", { component: other }, meta(ops, "delete other")));
    expect(second.kept).toBeUndefined();
    expect(second.users).toBeUndefined();
    expect(second.warnings.filter((w) => /in the history/.test(w))).toEqual([]);
    const check = (o: PilotCadOps) => {
      expect(o.getState().steps.find((s) => s.stepId === r.feature)?.status).toBe("ok");
      expect(o.getState().bodies.map((b) => b.name)).toEqual(["Bracket"]);
    };
    check(ops);
    check(PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets }));
  });
});
