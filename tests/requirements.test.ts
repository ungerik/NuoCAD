// Requirements in construction (docs/plans/2026-12-16-clearance-requirements.md, NuoCAD's own) and intended contacts
// (upstream assembly.intended_contact.*, #32248, at b01cd9515700fedc2f2bc2051b472dc93859d65e), called through
// PilotCadOps as an agent calls them. The oracle values are exact for boxes: a gap is the distance between parallel faces.

import { describe, expect, it, vi } from "vitest";
import { KernelFailure, type Vec3 } from "../src/kernel/types.js";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { ClearanceResult } from "../src/ops/commands/inspect.clearance.js";
import type { InterferenceResult } from "../src/ops/commands/inspect.interference.js";
import { loosens, type RequirementVerdict } from "../src/ops/requirements.js";
import { Replayer, type ReplayState } from "../src/ops/replay.js";
import { MAX_PROSE } from "../src/ops/requirement-params.js";
import { box, expectClose, kernel, meta, must, refused, solver } from "./support.js";

/** A: 40 × 30 × 20 from the origin. B: x 42..60, 2 mm past A. */
function design() {
  const ops = new PilotCadOps(kernel, solver);
  const a = box(ops, { name: "A" });
  const b = box(ops, { p0: [42, 0], p1: [60, 30], name: "B" });
  return { ops, a, b };
}

const PROSE = "the lid must clear the chip";
const clearanceReq = (ops: PilotCadOps, params: Record<string, unknown>) => must(ops.requirement.clearance({ prose: PROSE, a: "A", b: "B", ...params }, meta(ops, "a clearance requirement")));
const verdict = (r: OpResult) => r.requirement!;
const listed = (ops: PilotCadOps, params: Record<string, unknown> = {}) => must(ops.requirement.list(params)) as { requirements: (RequirementVerdict & { weakened?: { reason: string; loosened: string; while: string }[] })[]; counts: Record<string, number> };
const statusOf = (ops: PilotCadOps, step: string) => listed(ops).requirements.find((v) => v.step === step)!;

describe("requirements", () => {
  // Value: protects=a requirement is checked again on every change: it passes with its margin, a parameter edit that
  // closes the gap fails it, an undo passes it again; fails_when=the verdict is computed once when the requirement lands,
  // or the margin ignores the minimum; why_new=requirements were prose in a plan; seam=evaluateRequirements after every
  // replay; no_claim=the faces named at the closest point (inspect.clearance's tests).
  it("passes with its margin, fails when an edit closes the gap, and passes again on undo", () => {
    const { ops, b } = design();
    const r = clearanceReq(ops, { min_mm: 1.5 });
    expect(verdict(r)).toMatchObject({ status: "pass", why: null, measured: "shortest_3d", a: { maker: expect.any(String), body: "A" }, b: { body: "B" } });
    expectClose(verdict(r).nominal_mm!, 2);
    expectClose(verdict(r).margin_mm!, 0.5);
    must(ops.amend(b.rect.feature, { p0: [41, 0] }, meta(ops, "B 1 mm closer")));
    const now = statusOf(ops, r.feature);
    expect(now.status).toBe("fail");
    expectClose(now.margin_mm!, -0.5);
    expect(now.why).toMatch(/0\.5 mm short of 1\.5 mm/);
    must(ops.edit.undo(meta(ops, "undo")));
    expect(statusOf(ops, r.feature).status).toBe("pass");
    expect(listed(ops).counts).toEqual({ pass: 1, fail: 0, conflict: 0, unknown: 0, inert: 0 });
  });

  // Value: protects=the worst case: allowances close the gap before the minimum is compared, a band's maximum bounds the
  // nominal gap, a direction measures the gap along it; fails_when=allowances are ignored or added, or max_mm compares the
  // worst gap; why_new=as above; seam=evaluateRequirements; no_claim=statistical stacking (not built).
  it("takes allowances off the gap, bounds a fit band, and measures along a direction", () => {
    const { ops } = design();
    const tight = verdict(clearanceReq(ops, { min_mm: 1.5, allowances: [{ label: "print tolerance, A", mm: 0.3 }, { label: "print tolerance, B", mm: 0.3 }] }));
    expect(tight.status).toBe("fail");
    expectClose(tight.worst_mm!, 1.4);
    expectClose(tight.allowances_mm, 0.6);
    const band = verdict(clearanceReq(ops, { min_mm: 0.5, max_mm: 1.8 }));
    expect(band.status).toBe("fail");
    expect(band.why).toMatch(/over the 1\.8 mm the fit allows/);
    const along = verdict(clearanceReq(ops, { min_mm: 2, along: "x" }));
    expect(along).toMatchObject({ status: "pass", measured: "along", along: [1, 0, 0] });
    expectClose(along.nominal_mm!, 2);
    refused(ops.requirement.clearance({ prose: PROSE, a: "A", b: "B", min_mm: 2, max_mm: 1 }, meta(ops, "upside down")), "BadParams");
    expect(refused(ops.requirement.clearance({ prose: " ", a: "A", b: "B", min_mm: 2 }, meta(ops, "no prose")), "BadParams").context).toMatchObject({ pointer: "/prose" });
    expect(refused(ops.requirement.clearance({ prose: PROSE, a: "A", b: "Nope", min_mm: 2 }, meta(ops, "no body")), "UnresolvedReference").context).toMatchObject({ pointer: "/b", candidates: ["A", "B"] });
    expect(refused(ops.requirement.clearance({ prose: PROSE, a: "A", b: "A", min_mm: 2 }, meta(ops, "itself")), "BadParams").context).toMatchObject({ pointer: "/b" });
    expect(refused(ops.requirement.clearance({ prose: PROSE, a: "A", b: "B", min_mm: 2, a_faces: [{ step: "nope", role: "top" }] }, meta(ops, "no face")), "UnresolvedReference").context).toMatchObject({ pointer: "/a_faces/0" });
  });

  // Value: protects=references survive renames, and a body gone is a conflict that names why, mended by an amend; a step
  // that does not build makes every check unknown, never a pass; fails_when=a rename orphans the requirement, a consumed
  // body passes, or a broken design passes; why_new=as above; seam=evaluateRequirements, requirementMakers;
  // no_claim=resolution entries (a conflict is mended by an amend).
  it("follows a rename, is a conflict when a body is consumed, and unknown while a step does not build", () => {
    const { ops, a, b } = design();
    const r = clearanceReq(ops, { min_mm: 1 });
    must(ops.amend(a.extrude.feature, { name: "Base" }, meta(ops, "rename")));
    expect(statusOf(ops, r.feature)).toMatchObject({ status: "pass", a: { maker: a.extrude.feature, body: "Base" } });
    box(ops, { p0: [70, 0], p1: [80, 30], name: "C" });
    must(ops.solid.combine({ target: "C", tools: ["B"] }, meta(ops, "join B into C")));
    const gone = statusOf(ops, r.feature);
    expect(gone.status).toBe("conflict");
    expect(gone.why).toMatch(/consumed the body/);
    must(ops.amend(r.feature, { b: "C" }, meta(ops, "the joined body now")));
    expect(statusOf(ops, r.feature)).toMatchObject({ status: "pass", b: { body: "C" } });
    // A fillet on the consumed tool fails: the design is not what the log says, so nothing passes.
    const broken = must(ops.solid.fillet({ edges: [{ step: b.extrude.feature, role: "side:l1|side:l2" }], radius: 1 }, meta(ops, "round the tool")));
    expect(broken.evaluation.status).toBe("failed");
    const unknown = statusOf(ops, r.feature);
    expect(unknown.status).toBe("unknown");
    expect(unknown.why).toMatch(/did not build/);
  });

  // Value: protects=limits are not weakened silently: an amend that loosens a requirement is refused without a reason, and
  // with one the history keeps it and the status it had ("weakened while failing"); a tighter amend needs none; retracting
  // a requirement that is not met needs a reason too; fails_when=the checker can be edited until it passes with no trace;
  // why_new=the plan's Q2 (owner, 2026-12-16); seam=amendRequirement, loosens, retract; no_claim=the wording beyond the
  // pointer.
  it("refuses a loosening without a reason, and keeps the reason and the failing status", () => {
    const { ops, b } = design();
    const r = clearanceReq(ops, { min_mm: 1.5 });
    must(ops.amend(r.feature, { min_mm: 1.8 }, meta(ops, "tighter")));
    must(ops.amend(b.rect.feature, { p0: [41, 0] }, meta(ops, "B closer")));
    expect(statusOf(ops, r.feature).status).toBe("fail");
    expect(refused(ops.amend(r.feature, { min_mm: 0.5 }, meta(ops, "looser")), "BadParams").context).toMatchObject({ pointer: "/params/weaken" });
    expect(refused(ops.amend(r.feature, { along: "z" }, meta(ops, "another measure")), "BadParams").context).toMatchObject({ pointer: "/params/weaken" });
    const w = must(ops.amend(r.feature, { min_mm: 0.5, weaken: { reason: "the datasheet allows 0.5 mm" } }, meta(ops, "looser, with why")));
    expect(verdict(w).status).toBe("pass");
    expect(listed(ops, { history: true }).requirements[0]!.weakened).toEqual([{ reason: "the datasheet allows 0.5 mm", loosened: "min_mm 1.8 → 0.5", while: "fail", at: expect.any(String) }]);
    // Not met again: a retract needs a reason; a passing one goes without.
    must(ops.amend(r.feature, { min_mm: 1.2 }, meta(ops, "tighter again")));
    expect(statusOf(ops, r.feature).status).toBe("fail");
    expect(refused(ops.retract(r.feature, meta(ops, "away")), "BadParams").context).toMatchObject({ pointer: "/weaken" });
    must(ops.retract(r.feature, meta(ops, "away, with why"), { reason: "the lid is redesigned" }));
    expect(listed(ops).requirements).toEqual([]);
    const retract = ops.entries().at(-1)!.entry;
    expect(retract).toMatchObject({ kind: "retract", weaken: { reason: "the lid is redesigned", while: "fail" } });
    const ok2 = clearanceReq(ops, { min_mm: 0.5 });
    must(ops.retract(ok2.feature, meta(ops, "a passing one")));
  });

  // Value: protects=no_overlap fails on shared volume and passes on contact, rationale is inert (never a pass), and a
  // requirement is no timeline feature and builds nothing; fails_when=contact fails no_overlap, or prose reads as passing;
  // why_new=as above; seam=evaluateRequirements; no_claim=the overlap's box.
  it("checks no_overlap, keeps rationale inert, and builds nothing", () => {
    const { ops } = design();
    box(ops, { p0: [35, 0], p1: [41, 30], name: "C" });
    const clash = verdict(must(ops.requirement.noOverlap({ prose: "C sits beside A", a: "A", b: "C" }, meta(ops, "no overlap"))));
    expect(clash.status).toBe("fail");
    expectClose(clash.overlap_mm3!, 5 * 30 * 20);
    const touch = verdict(must(ops.requirement.noOverlap({ prose: "B may touch C", a: "B", b: "C" }, meta(ops, "touching is fine"))));
    expect(touch.status).toBe("pass");
    const why = verdict(must(ops.requirement.rationale({ prose: "keep the walls printable", source: "stated by the owner" }, meta(ops, "why"))));
    expect(why).toMatchObject({ status: "inert", source: "stated by the owner", a: null });
    expect(listed(ops).counts).toEqual({ pass: 1, fail: 1, conflict: 0, unknown: 0, inert: 1 });
    expect(ops.getState().bodies.map((x) => x.name).sort()).toEqual(["A", "B", "C"]);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(listed(fresh).counts).toEqual(listed(ops).counts);
  });
});

describe("requirements, surfaced", () => {
  // Value: protects=an edit that breaks a requirement says so in its own result: a requirement_failed notice naming the
  // requirement, its move in `changed.requirements`, a line in `warnings`, and the counts and rows in get_state; an undo
  // reports the move back; fails_when=a requirement fails silently and only requirement.list shows it; why_new=R5 of the
  // plan (surfacing); seam=noticesOf, requirementChanges, the warnings builder, getState; no_claim=the notice's wording
  // beyond the code.
  it("reports a requirement that fails in the edit's notices, changed, warnings and the state", () => {
    const { ops, b } = design();
    const r = clearanceReq(ops, { min_mm: 1.5 });
    expect(r.changed?.requirements).toEqual([{ step: r.feature, after: "pass" }]);
    expect(r.notices?.map((n) => n.code) ?? []).not.toContain("requirement_failed");
    const broke = must(ops.amend(b.rect.feature, { p0: [41, 0] }, meta(ops, "B 1 mm closer")));
    expect(broke.notices).toContainEqual(expect.objectContaining({ code: "requirement_failed", entities: [r.feature] }));
    expect(broke.changed?.requirements).toEqual([{ step: r.feature, before: "pass", after: "fail" }]);
    expect(broke.warnings.join("\n")).toMatch(new RegExp(`requirement ${r.feature} fails: .*${PROSE}`));
    const s = ops.getState();
    expect(s.requirements).toEqual({ pass: 0, fail: 1, conflict: 0, unknown: 0, inert: 0 });
    expect(s.requirement_rows).toMatchObject([{ step: r.feature, status: "fail" }]);
    const back = must(ops.edit.undo(meta(ops, "undo")));
    expect(back.changed?.requirements).toEqual([{ step: r.feature, before: "fail", after: "pass" }]);
    expect(back.warnings.join("\n")).not.toMatch(/requirement/);
  });

  // Value: protects=requirement_conflict and requirement_unknown: a Combine that consumes a body the requirement names, and
  // a step that stops building, each say so in the edit's own notices, changed and warnings, and a conflict holds an
  // export back as a failure does; fails_when=only `fail` raises a notice, or the gate lets a conflict through;
  // why_new=plan audit of R5 (only requirement_failed had a test); seam=none; no_claim=the notices' wording beyond the code.
  it("reports a requirement that conflicts or turns unknown in the edit's notices, changed and warnings", () => {
    const { ops, b } = design();
    const r = clearanceReq(ops, { min_mm: 1 });
    box(ops, { p0: [70, 0], p1: [80, 30], name: "C" });
    const joined = must(ops.solid.combine({ target: "C", tools: ["B"] }, meta(ops, "join B into C")));
    expect(joined.notices).toContainEqual(expect.objectContaining({ code: "requirement_conflict", entities: [r.feature] }));
    expect(joined.changed?.requirements).toEqual([{ step: r.feature, before: "pass", after: "conflict" }]);
    expect(joined.warnings.join("\n")).toMatch(new RegExp(`requirement ${r.feature} conflicts: .*${PROSE}`));
    expect(refused(ops.file.saveMesh({ bodies: ["A"] }), "Disabled").context).toMatchObject({ reason: "requirements_not_met", requirements: [{ step: r.feature, status: "conflict" }] });
    must(ops.amend(r.feature, { b: "C" }, meta(ops, "the joined body now")));
    // A fillet on the consumed tool does not build: nothing measured on the design is evidence now.
    const broken = must(ops.solid.fillet({ edges: [{ step: b.extrude.feature, role: "side:l1|side:l2" }], radius: 1 }, meta(ops, "round the tool")));
    expect(broken.notices).toContainEqual(expect.objectContaining({ code: "requirement_unknown", entities: [r.feature] }));
    expect((broken.notices ?? []).map((n) => n.code)).not.toContain("requirement_failed");
    expect(broken.changed?.requirements).toEqual([{ step: r.feature, before: "pass", after: "unknown" }]);
    expect(broken.warnings.join("\n")).toMatch(new RegExp(`requirement ${r.feature} is unknown: .*did not build`));
  });

  // Value: protects=an undo of the requirement entry itself takes it out of requirement.list, get_state and the export
  // warning, reported as gone in `changed`; a redo brings it back with its bodies; fails_when=an undone requirement is
  // still evaluated (an export keeps asking for proceed), or a redo loses it; why_new=plan audit of R3 (undo was tested
  // only on an edit under a requirement); seam=none; no_claim=undo past several requirements at once.
  it("undoes the requirement itself, out of the list, the state and the export warning, and redoes it", () => {
    const { ops } = design();
    const r = clearanceReq(ops, { min_mm: 3 });
    expect(verdict(r).status).toBe("fail");
    const undone = must(ops.edit.undo(meta(ops, "no such requirement after all")));
    expect(undone.changed?.requirements).toEqual([{ step: r.feature, before: "fail" }]);
    expect(listed(ops)).toMatchObject({ requirements: [], counts: { pass: 0, fail: 0, conflict: 0, unknown: 0, inert: 0 } });
    const s = ops.getState();
    expect(s.requirements).toBeUndefined();
    expect(s.requirement_rows).toBeUndefined();
    expect(must(ops.file.saveMesh({ bodies: ["A"] })).requirements_unmet).toBeUndefined();
    const redone = must(ops.edit.redo(meta(ops, "it stands after all")));
    expect(redone.changed?.requirements).toEqual([{ step: r.feature, after: "fail" }]);
    expect(statusOf(ops, r.feature)).toMatchObject({ status: "fail", a: { body: "A" }, b: { body: "B" } });
    expect(refused(ops.file.saveMesh({ bodies: ["A"] }), "Disabled").context).toMatchObject({ reason: "requirements_not_met" });
  });

  // Value: protects=the export warning (Q3, revised 2026-12-18: warn and ask, never refuse): with a requirement not met,
  // file.save_mesh and sketch.export_dxf write nothing and answer requirements_not_met with the list, and with
  // proceed: true they export and name the unmet requirements in the result; a passing or inert requirement never warns;
  // a step that does not build is still refused first, proceed or not; fails_when=an export goes out silently with a
  // failing requirement, or proceed also overrides the unbuildable-step gate; why_new=R5 of the plan; seam=requirementsGate
  // beside exportGateError; no_claim=the UI's confirm (tests/ui*.test.ts).
  it("holds an export back while a requirement is not met, until proceed: true", () => {
    const { ops, a, b } = design();
    const r = clearanceReq(ops, { min_mm: 1.5 });
    must(ops.requirement.rationale({ prose: "keep the walls printable" }, meta(ops, "why")));
    expect(must(ops.file.saveMesh({ bodies: ["A"] })).requirements_unmet).toBeUndefined();
    expect(must(ops.sketch.exportDxf({ sketch: a.sketch.feature })).requirements_unmet).toBeUndefined();
    // file.export_step rides the same gate (Value: protects=a STEP export is held back and then marked as save_mesh's is;
    // fails_when=file.export_step drops its requirementsGate call or its requirements_unmet; why_new=the gate was tested
    // for save_mesh and export_dxf only; seam=none; no_claim=the STEP file's content, tests/step-export.test.ts).
    expect(must(ops.file.exportStep({ bodies: ["A"] })).requirements_unmet).toBeUndefined();
    must(ops.amend(b.rect.feature, { p0: [41, 0] }, meta(ops, "B closer")));
    for (const e of [refused(ops.file.saveMesh({ bodies: ["A"] }), "Disabled"), refused(ops.sketch.exportDxf({ sketch: a.sketch.feature }), "Disabled"), refused(ops.file.exportStep({ bodies: ["A"] }), "Disabled")]) {
      expect(e.what).toMatch(/requirements_not_met/);
      expect(e.context).toMatchObject({ reason: "requirements_not_met", satisfiedBy: "proceed: true", requirements: [{ step: r.feature, prose: PROSE, status: "fail", margin_mm: expect.any(Number) }] });
    }
    const mesh = must(ops.file.saveMesh({ bodies: ["A"], proceed: true }));
    expect(mesh.requirements_unmet).toMatchObject([{ step: r.feature, status: "fail" }]);
    const dxf = must(ops.sketch.exportDxf({ sketch: a.sketch.feature, proceed: true }));
    expect(dxf.requirements_unmet).toMatchObject([{ step: r.feature, status: "fail" }]);
    const stepFile = must(ops.file.exportStep({ bodies: ["A"], proceed: true }));
    expect(stepFile.requirements_unmet).toMatchObject([{ step: r.feature, status: "fail" }]);
    expect(stepFile.data).toContain("MANIFOLD_SOLID_BREP('A'");
    refused(ops.sketch.exportDxf({ sketch: a.sketch.feature, proceed: "yes" } as never), "BadParams");
    // A step that does not build: refused before the requirements, proceed or not.
    must(ops.solid.fillet({ edges: { all: a.extrude.feature }, radius: 50 }, meta(ops, "a radius that cannot fit")));
    const gate = refused(ops.file.saveMesh({ bodies: ["A"], proceed: true }), "Disabled");
    expect(gate.what).toMatch(/steps do not build/);
  });
});

describe("assembly.intended_contact", () => {
  // Value: protects=upstream's intended contacts: a saved pair is "intended: declared (reason)" in interference and listed
  // apart in clearance with the sides to remove it by; a pair saved again takes the new reason (`replaced`); the sides
  // follow a rename; remove takes the pair by its names; fails_when=a saved pair still reads as a clash, or a rename drops
  // it; why_new=upstream #32248; seam=applyContactStep, declaredContact; no_claim=occurrences (not ported).
  it("saves a pair, marks its overlap intended, follows a rename and removes it", () => {
    const { ops, a } = design();
    box(ops, { p0: [35, 0], p1: [41, 30], name: "C" });
    const add = must(ops.assembly.intendedContactAdd({ a: "A", b: "C", reason: "  press fit  " }, meta(ops, "the press fit is meant")));
    expect(add.intended_contact).toEqual({ contact: { a: { body: "A", name: "A", found: true }, b: { body: "C", name: "C", found: true }, reason: "press fit" }, replaced: false, count: 1 });
    const hit = (must(ops.inspect.interference()) as InterferenceResult).interferences.find((h) => h.a === "A" && h.b === "C")!;
    expect(hit.intent).toBe("intended: declared (press fit)");
    const c = must(ops.inspect.clearance({ clearance: 1 })) as ClearanceResult;
    expect(c.overlaps).toEqual([]);
    expect(c.intended).toMatchObject([{ a: "A", b: "C", reason: "press fit", saved: { a: { body: "A" }, b: { body: "C" } } }]);
    expectClose(c.intended![0]!.volume_mm3!, 5 * 30 * 20);
    const again = must(ops.assembly.intendedContactAdd({ a: "C", b: "A", reason: "interference fit, 0.1 mm" }, meta(ops, "a better reason")));
    expect(again.intended_contact).toMatchObject({ replaced: true, count: 1 });
    must(ops.amend(a.extrude.feature, { name: "Base" }, meta(ops, "rename")));
    expect(must(ops.assembly.intendedContactList())).toEqual({ contacts: [{ a: { body: "Base", name: "Base", found: true }, b: { body: "C", name: "C", found: true }, reason: "interference fit, 0.1 mm" }] });
    refused(ops.amend(add.feature, { reason: "x" }, meta(ops, "edit")), "Disabled");
    refused(ops.assembly.intendedContactAdd({ a: "C", b: "C", reason: "x" }, meta(ops, "itself")), "BadParams");
    refused(ops.assembly.intendedContactAdd({ a: "C", b: "B", reason: " " }, meta(ops, "no reason")), "BadParams");
    refused(ops.assembly.intendedContactRemove({ a: "C", b: "B" }, meta(ops, "not saved")), "BadParams");
    const rm = must(ops.assembly.intendedContactRemove({ a: "C", b: "Base" }, meta(ops, "not meant after all")));
    expect(rm.intended_contact).toMatchObject({ removed: { reason: "interference fit, 0.1 mm" }, count: 0 });
    expect((must(ops.inspect.interference()) as InterferenceResult).interferences.find((h) => h.b === "C")!.intent).toBe("unintended");
  });
});

describe("requirements, at the edges", () => {
  // Value: protects=a face reference is bound only on the body its step built: a step that built another body is named
  // as such; fails_when=the step's faces are matched on the wrong body (a face of A bound by B's step) or the refusal
  // blames a later step; why_new=review of R3 (faceIndexOn fell back to any single-body step's topology);
  // seam=Replayer.faceIndexOn; no_claim=faces after a boolean (a step that changed several bodies).
  it("refuses a face whose step built the other body", () => {
    const { ops, b } = design();
    const e = refused(ops.requirement.clearance({ prose: PROSE, a: "A", b: "B", min_mm: 1, a_faces: [{ step: b.extrude.feature, role: "top" }] }, meta(ops, "B's face on A")), "UnresolvedReference");
    expect(e.what).toMatch(/did not build A/);
    expect(e.context).toMatchObject({ pointer: "/a_faces/0" });
  });

  // Value: protects=a requirement and an intended contact build nothing, so neither blocks Cancel Sketch, and both stay
  // after it; fails_when=cancelBlocker counts them as "something outside the sketch changed"; why_new=review of R3/R4;
  // seam=PilotCadOps.cancelBlocker; no_claim=a body edit while the sketch is open (still blocks).
  it("lets a sketch opened before a requirement or an intended contact be cancelled", () => {
    const { ops } = design();
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    const r = must(ops.requirement.noOverlap({ prose: "A and B stay apart", a: "A", b: "B" }, meta(ops, "no overlap")));
    must(ops.amend(r.feature, { prose: "A and B stay apart, always" }, meta(ops, "say it better")));
    must(ops.assembly.intendedContactAdd({ a: "A", b: "B", reason: "they may touch" }, meta(ops, "meant")));
    must(ops.sketch.cancel({}, meta(ops, "never mind the sketch")));
    expect(ops.getState().activeSketch).toBeNull();
    expect(statusOf(ops, r.feature)).toMatchObject({ status: "pass", prose: "A and B stay apart, always" });
    expect(must(ops.assembly.intendedContactList())).toMatchObject({ contacts: [{ reason: "they may touch" }] });
  });

  // Value: protects=a retract keeps `weaken` only for a requirement: sent with another step it is refused, not dropped
  // unsaid; fails_when=the extrude is retracted and the reason lost; why_new=review of R4; seam=PilotCadOps.retract;
  // no_claim=none beyond protects.
  it("refuses weaken on the retract of a step that is no requirement", () => {
    const { ops, b } = design();
    expect(refused(ops.retract(b.extrude.feature, meta(ops, "away"), { reason: "not needed" }), "BadParams").context).toMatchObject({ pointer: "/weaken" });
    expect(ops.getState().bodies.map((x) => x.name).sort()).toEqual(["A", "B"]);
  });

  // Value: protects=a requirement is moved to another body without a reason only when its body is gone from the design (a
  // conflict), never while a step does not build and the body is merely missing for now; fails_when=the rebinding
  // exemption reads "no body by that maker" as gone, so a broken step lets an agent rebind a failing requirement silently;
  // why_new=review of R4 (the red team's rebinding finding); seam=none; no_claim=which steps can fail after they land.
  it("refuses to rebind a requirement without a reason while a step does not build", () => {
    const { ops, b } = design();
    box(ops, { p0: [70, 0], p1: [80, 30], name: "C" });
    const r = clearanceReq(ops, { min_mm: 1 });
    // B's outline taken away: its extrude does not build, so B is missing until the outline comes back.
    must(ops.retract(b.rect.feature, meta(ops, "B's outline away")));
    expect(statusOf(ops, r.feature)).toMatchObject({ status: "unknown", why: expect.stringMatching(/did not build/) });
    expect(refused(ops.amend(r.feature, { b: "C" }, meta(ops, "rebind, no reason")), "BadParams").context).toMatchObject({ pointer: "/params/weaken" });
    must(ops.amend(r.feature, { b: "C", weaken: { reason: "C is the part now" } }, meta(ops, "rebind with why")));
    expect(listed(ops, { history: true }).requirements[0]!.weakened![0]).toMatchObject({ reason: "C is the part now", while: "unknown" });
  });

  // Value: protects=each way an amend can loosen a clearance requirement is named, and a tighter amend is not; fails_when=
  // one comparison in loosens is inverted or dropped, so that loosening passes without a reason; why_new=review of R4 (only
  // a lower min_mm and a new direction were tested); seam=none (loosens is what amendRequirement calls); no_claim=the
  // refusal around it (the amend tests above).
  it.each([
    [{ min_mm: 1 }, { min_mm: 0.5 }, "min_mm 1 → 0.5"],
    [{ min_mm: 1, max_mm: 2.5 }, { min_mm: 1, max_mm: 3 }, "max_mm 2.5 → 3"],
    [{ min_mm: 1, max_mm: 2.5 }, { min_mm: 1 }, "max_mm 2.5 → none"],
    [{ min_mm: 1, allowances: [{ label: "tolerance", mm: 0.2 }] }, { min_mm: 1 }, "allowances 0.2 → 0 mm"],
    [{ min_mm: 1 }, { min_mm: 1, a_faces: [{ step: "s", role: "top" }] }, "a_faces narrowed or changed"],
    [{ min_mm: 1, b_faces: [{ step: "s", role: "top" }] }, { min_mm: 1, b_faces: [{ step: "s", role: "side:l1" }] }, "b_faces narrowed or changed"],
    [{ min_mm: 1 }, { min_mm: 1, along: "z" }, "a direction instead of the shortest gap"],
    [{ min_mm: 1, along: "z" }, { min_mm: 1, along: "x" }, "another direction"],
    [{ min_mm: 1, max_mm: 3, allowances: [{ label: "t", mm: 0.1 }] }, { min_mm: 1.5, max_mm: 2, allowances: [{ label: "t", mm: 0.3 }] }, null],
    // Under a maximum, the whole body or the shortest gap can only measure less (outside review, C3); without one, more.
    [{ min_mm: 1, max_mm: 3, a_faces: [{ step: "s", role: "top" }] }, { min_mm: 1, max_mm: 3 }, "a_faces dropped under max_mm 3"],
    [{ min_mm: 1, max_mm: 3, along: "z" }, { min_mm: 1, max_mm: 3 }, "the shortest gap instead of a direction under max_mm 3"],
    [{ min_mm: 1, a_faces: [{ step: "s", role: "top" }], along: "z" }, { min_mm: 1 }, null],
  ])("names the loosening from %o to %o", (before, after, named) => {
    expect(loosens("requirement.clearance", before, after, { a: "m1", b: "m2" }, { a: "m1", b: "m2" })).toBe(named);
  });

  // Value: protects=moving a requirement to another body is a loosening, unless the body it named is gone; fails_when=the
  // maker comparison or the gone exemption is inverted; why_new=review of R4; seam=none; no_claim=what counts as gone
  // (the rebinding test below).
  it("names a move to other bodies, but not one in place of a body that is gone", () => {
    expect(loosens("requirement.no_overlap", {}, {}, { a: "m1", b: "m2" }, { a: "m3", b: "m2" })).toBe("other bodies");
    expect(loosens("requirement.no_overlap", {}, {}, { a: "m1", b: "m2" }, { a: "m3", b: "m2" }, (m) => m === "m1")).toBeNull();
  });

  // Value: protects=weaken is refused on an amend that loosens nothing, as on the retract of a step that is no requirement,
  // so no reason is dropped unsaid; fails_when=the reason is accepted and never kept; why_new=review of R4; seam=none;
  // no_claim=none beyond protects.
  it("refuses weaken on an amend that loosens nothing", () => {
    const { ops } = design();
    const r = clearanceReq(ops, { min_mm: 1 });
    expect(refused(ops.amend(r.feature, { min_mm: 1.5, weaken: { reason: "tighter" } }, meta(ops, "tighter, with why")), "BadParams").context).toMatchObject({ pointer: "/params/weaken" });
    must(ops.amend(r.feature, { min_mm: 1.5 }, meta(ops, "tighter")));
    expect(listed(ops, { history: true }).requirements[0]!.weakened ?? []).toEqual([]);
  });

  // Value: protects=a preview (a widget drag) keeps the committed requirement verdicts and the edit re-checks them when it
  // lands, so requirements settle on release, not per frame (plan, "Statuses on replay"); fails_when=every preview
  // evaluates every requirement again (exact distances and booleans per frame); why_new=review of R3 (owner decision
  // 2026-12-18: skip in previews); seam=none; no_claim=how long a preview takes.
  it("keeps the committed verdicts in a preview, and checks them when the edit lands", () => {
    const { ops, b } = design();
    const r = clearanceReq(ops, { min_mm: 1.5 });
    const p = must(ops.preview((m) => ops.amend(b.rect.feature, { p0: [41, 0] }, m)));
    expect(p.result.warnings ?? []).not.toContainEqual(expect.stringMatching(/^requirement /));
    expect(statusOf(ops, r.feature).status).toBe("pass");
    const landed = must(ops.amend(b.rect.feature, { p0: [41, 0] }, meta(ops, "B 1 mm closer")));
    expect(landed.warnings).toContainEqual(expect.stringMatching(/^requirement .* fails/));
    expect(statusOf(ops, r.feature).status).toBe("fail");
  });

  // Value: protects=a preview of a requirement itself answers with the verdict it would land with, while a preview of a
  // geometry edit keeps the committed ones; fails_when=a draft keeps the committed verdicts for every entry, so previewing
  // requirement.clearance gives no verdict and previewing an amend of one gives the old verdict; why_new=review of the
  // preview change (pass 2 red team); seam=none; no_claim=a retract's preview (the requirement is gone either way).
  it("evaluates a previewed requirement, or a previewed amend of one", () => {
    const { ops } = design();
    const r = clearanceReq(ops, { min_mm: 1.5 });
    const added = must(ops.preview((m) => ops.requirement.clearance({ prose: PROSE, a: "A", b: "B", min_mm: 5 }, m)));
    expect(added.result.requirement).toMatchObject({ status: "fail" });
    const amended = must(ops.preview((m) => ops.amend(r.feature, { min_mm: 5 }, m)));
    expect(amended.result.requirement).toMatchObject({ step: r.feature, status: "fail" });
    expect(statusOf(ops, r.feature).status).toBe("pass");
  });

  // Value: protects=the reason a weakening keeps is bounded like the requirement's prose (MAX_PROSE characters, no other
  // keys), on an amend and on a retract; fails_when=weaken skips the schema check and an agent writes any size of text into
  // the log; why_new=review of R4 (the red team's unbounded reason); seam=none; no_claim=the MCP tool's own schema.
  it("refuses a weakening reason longer than MAX_PROSE, or with other keys", () => {
    const { ops, b } = design();
    const r = clearanceReq(ops, { min_mm: 1.5 });
    must(ops.amend(b.rect.feature, { p0: [41, 0] }, meta(ops, "B 1 mm closer")));
    const long = "x".repeat(MAX_PROSE + 1);
    expect(refused(ops.amend(r.feature, { min_mm: 0.5, weaken: { reason: long } }, meta(ops, "too long")), "BadParams").context).toMatchObject({ pointer: "/params/weaken/reason" });
    expect(refused(ops.amend(r.feature, { min_mm: 0.5, weaken: { reason: "ok", by: "me" } }, meta(ops, "another key")), "BadParams").context).toMatchObject({ pointer: expect.stringMatching(/^\/params\/weaken/) });
    expect(refused(ops.retract(r.feature, meta(ops, "too long"), { reason: long }), "BadParams").context).toMatchObject({ pointer: "/weaken/reason" });
    expect(statusOf(ops, r.feature).status).toBe("fail");
    must(ops.retract(r.feature, meta(ops, "with a short why"), { reason: "x".repeat(MAX_PROSE) }));
  });

  // Value: protects=a step that builds no geometry (a design property) leaves the requirements' verdicts as measured when
  // it fails; fails_when=every requirement turns unknown (and every export asks for proceed) over a property step;
  // why_new=review of R3 (broken skipped only intended contacts); seam=evaluateRequirements; no_claim=how a property step
  // comes to fail (its params are checked when it lands and when a file opens).
  it("keeps verdicts when a design property step does not apply", () => {
    const { ops } = design();
    const r = clearanceReq(ops, { min_mm: 1 });
    const op = ops.entries().find((e) => e.entry.kind === "op")!.entry;
    const bad = { ...op, stepId: "m-bad", command: "document.metadata.set", params: { values: 7 } } as typeof op;
    const fresh = PilotCadOps.fromEntries(kernel, solver, [...ops.entries().map((e) => e.entry), bad]);
    expect(fresh.getState().steps.find((s) => s.stepId === "m-bad")!.status).toBe("failed");
    expect(statusOf(fresh, r.feature).status).toBe("pass");
  });
});

describe("requirements, after review", () => {
  // Value: protects=a body inside another is an overlap however the outer body was built; fails_when=the outer body is a
  // compound of solids after a disjoint join, and the kernel reads the gap to its nearest wall instead of containment;
  // why_new=found by the outside review of the branch (C1); seam=kernel.distance, solid by solid.
  it("sees a body inside another after a disjoint join made the outer one a compound", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p0: [0, 0], p1: [40, 30], distance: 40, extent: "symmetric", name: "A" });
    box(ops, { p0: [10, 10], p1: [15, 15], distance: 10, name: "B" });
    box(ops, { p0: [200, 0], p1: [210, 10], distance: 10, name: "C" });
    const apart = verdict(must(ops.requirement.noOverlap({ prose: "B stays out of A", a: "A", b: "B" }, meta(ops, "no overlap"))));
    const clear = clearanceReq(ops, { min_mm: 1 });
    expect(apart.status).toBe("fail");
    expect(verdict(clear).status).toBe("fail");
    must(ops.solid.combine({ target: "A", tools: ["C"], operation: "join" }, meta(ops, "join C into A")));
    expect(statusOf(ops, apart.step)).toMatchObject({ status: "fail" });
    expectClose(statusOf(ops, apart.step).overlap_mm3!, 5 * 5 * 10);
    expect(statusOf(ops, clear.feature).status).toBe("fail");
  });
});

describe("requirements on a tube, after review", () => {
  // Value: protects=a tube's bore is a face a requirement can name, and its outer wall another, though both have their
  // centre on the axis: the gap is measured from the face named; fails_when=faces are told apart by centre alone, so the
  // bore matches two faces and the requirement is refused (or binds the wall); why_new=outside and native review of the
  // branch (C2, N1); seam=Replayer.faceIndexOn, facesNamedAt (sameFace); no_claim=faces that share centre and normal.
  it("measures from a tube's bore, not its outer wall", () => {
    const ops = new PilotCadOps(kernel, solver);
    const disc = (radii: number[], name: string) => {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, `${name}'s sketch`)));
      for (const radius of radii) must(ops.sketch.circleCenter({ center: [0, 0], radius }, meta(ops, "a circle")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      return must(ops.solid.extrude({ distance: 20, name }, meta(ops, name)));
    };
    const tube = disc([10, 6], "Tube");
    disc([4], "Pin");
    const roles = ops.getState().steps.find((s) => s.stepId === tube.feature)!.topology!.faces.map((f) => f.role);
    expect(roles).toEqual(expect.arrayContaining(["side:c1", "side:c2"]));
    const bore = verdict(must(ops.requirement.clearance({ prose: "the pin clears the bore", a: "Tube", b: "Pin", a_faces: [{ step: tube.feature, role: "side:c2" }], min_mm: 1 }, meta(ops, "bore"))));
    expect(bore.status).toBe("pass");
    expectClose(bore.nominal_mm!, 2);
    const wall = verdict(must(ops.requirement.clearance({ prose: "the pin clears the wall", a: "Tube", b: "Pin", a_faces: [{ step: tube.feature, role: "side:c1" }], min_mm: 1 }, meta(ops, "wall"))));
    expectClose(wall.nominal_mm!, 6);
  });
});

describe("requirements, cost per edit, after review", () => {
  // Value: protects=a requirement naming faces reads its bodies' topology once, not again on every later edit that leaves
  // the bodies as they were (requirements are evaluated after every replay); fails_when=faceIndexOn asks the kernel for
  // the whole topology each time; why_new=native review of the branch (N3); seam=Replayer.topologyOf; no_claim=time.
  it("reads a body's topology once across edits that leave it alone", () => {
    let calls = 0;
    const counting = new Proxy(kernel, {
      get(target, key) {
        const v = Reflect.get(target, key) as unknown;
        if (key === "topology") return (...a: unknown[]) => (calls++, (v as (...x: unknown[]) => unknown).apply(target, a));
        return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(target) : v;
      },
    });
    const ops = new PilotCadOps(counting, solver);
    const a = box(ops, { name: "A" });
    box(ops, { p0: [42, 0], p1: [60, 30], name: "B" });
    must(ops.requirement.clearance({ prose: PROSE, a: "A", b: "B", a_faces: [{ step: a.extrude.feature, role: "side:l2" }], min_mm: 1 }, meta(ops, "faces")));
    const before = calls;
    for (let k = 0; k < 5; k++) must(ops.execute("document.metadata.set", { values: { project: `P${k}` } }, meta(ops, "a property")));
    expect(calls - before).toBeLessThanOrEqual(1);
    expect(statusOf(ops, listed(ops).requirements[0]!.step).status).toBe("pass");
  });
});

describe("requirements and contacts, amends after review", () => {
  // Value: protects=each side of a requirement is judged gone by its own maker: a side whose step does not build is only
  // missing for now, and moving it needs a reason even while the other side's body was consumed (a conflict);
  // fails_when=the exemption reads the requirement's status, so the other side's conflict lets a broken side move
  // silently; why_new=outside review of the branch (C4); seam=amendRequirement's gone; no_claim=the history row.
  it("needs a reason to move a side whose step does not build, while the other side is a conflict", () => {
    const { ops, b } = design();
    box(ops, { p0: [70, 0], p1: [80, 30], name: "C" });
    box(ops, { p0: [0, 0], p1: [10, 10], name: "D" });
    const r = clearanceReq(ops, { min_mm: 1 });
    must(ops.solid.combine({ target: "D", tools: ["A"] }, meta(ops, "A into D")));
    must(ops.retract(b.rect.feature, meta(ops, "B's outline away")));
    expect(statusOf(ops, r.feature).status).toBe("conflict");
    expect(refused(ops.amend(r.feature, { b: "C" }, meta(ops, "move b, no reason")), "BadParams").context).toMatchObject({ pointer: "/params/weaken" });
  });

  // Value: protects=an amend's entry keeps its own loosening only, and the list gathers every one in order: the log grows
  // by one row per weakening, not by the whole history each time; fails_when=each amend copies the history before it
  // (quadratic growth), or the fold keeps only the last amend's; why_new=outside review of the branch (C9);
  // seam=amendRequirement's decided, the fold of a requirement's amends; no_claim=the row's other fields.
  it("records each weakening once, and lists them all in order", () => {
    const { ops } = design();
    const r = clearanceReq(ops, { min_mm: 1 });
    must(ops.amend(r.feature, { min_mm: 0.5, weaken: { reason: "first" } }, meta(ops, "looser")));
    must(ops.amend(r.feature, { min_mm: 0.2, weaken: { reason: "second" } }, meta(ops, "looser still")));
    const amends = ops.entries().map((e) => e.entry).filter((e) => e.kind === "amend");
    expect(amends.map((e) => (e.decided?.["weakened"] as unknown[]).length)).toEqual([1, 1]);
    expect(listed(ops, { history: true }).requirements[0]!.weakened!.map((w) => w.reason)).toEqual(["first", "second"]);
    const fresh = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(listed(fresh, { history: true }).requirements[0]!.weakened!.map((w) => w.reason)).toEqual(["first", "second"]);
  });

  // Value: protects=an amend checks a requirement's faces on the body it is bound to, renamed or not, never on a new body
  // that took the old name; fails_when=faces are looked up by the recorded name, so an unrelated amend is refused after a
  // rename; why_new=outside review of the branch (C10); seam=requirementError's bound names; no_claim=a side moved by the
  // amend (checked by its new name, as a call's).
  it("checks an amend's faces on the renamed body, not on one that took its old name", () => {
    const { ops, a } = design();
    const r = clearanceReq(ops, { min_mm: 1, a_faces: [{ step: a.extrude.feature, role: "side:l2" }] });
    must(ops.amend(a.extrude.feature, { name: "Base" }, meta(ops, "rename A")));
    box(ops, { p0: [0, 100], p1: [10, 110], name: "A" });
    const amended = must(ops.amend(r.feature, { min_mm: 1.5 }, meta(ops, "tighter")));
    expect(amended.requirement).toMatchObject({ status: "pass", a: { body: "Base" } });
  });

  // Value: protects=remove takes the pair its sides name now: a body that took a renamed body's old name removes its own
  // pair, and the renamed one's stays; fails_when=a saved name is matched before the current bodies; why_new=outside
  // review of the branch (C5); seam=changeContacts' names; no_claim=a pair whose body is gone (removed by its saved
  // name, the test above the edges).
  it("removes the pair the names mean now, not one saved under an old name", () => {
    const { ops, a } = design();
    box(ops, { p0: [35, 0], p1: [41, 30], name: "C" });
    must(ops.assembly.intendedContactAdd({ a: "A", b: "C", reason: "press fit" }, meta(ops, "A and C meet")));
    must(ops.amend(a.extrude.feature, { name: "Base" }, meta(ops, "rename A")));
    box(ops, { p0: [38, 0], p1: [45, 30], name: "A" });
    must(ops.assembly.intendedContactAdd({ a: "A", b: "C", reason: "a second fit" }, meta(ops, "the new A and C meet")));
    const rm = must(ops.assembly.intendedContactRemove({ a: "A", b: "C" }, meta(ops, "not the new one")));
    expect(rm.intended_contact).toMatchObject({ removed: { reason: "a second fit" }, count: 1 });
    expect(must(ops.assembly.intendedContactList())).toMatchObject({ contacts: [{ a: { body: "Base" }, b: { body: "C" }, reason: "press fit" }] });
  });
});

describe("requirements, after the second review", () => {
  // Value: protects=a body inside another is an overlap after a cut of the outer one, which leaves it a compound of one
  // solid (every cut and join answers a compound); fails_when=kernel.distance hands a one-solid compound to OCCT as it
  // is, which reads the gap to the nearest wall instead of containment; why_new=native review of the fixes (C1 covered
  // only compounds of several solids); seam=kernel.distance, solid by solid; no_claim=sheets (measured as they are).
  it("sees a body inside another after a cut made the outer one a compound of one solid", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p0: [0, 0], p1: [40, 30], distance: 40, extent: "symmetric", name: "A" });
    box(ops, { p0: [10, 10], p1: [15, 15], distance: 10, name: "B" });
    box(ops, { p0: [35, 25], p1: [45, 35], distance: 40, extent: "symmetric", name: "Corner" });
    const apart = verdict(must(ops.requirement.noOverlap({ prose: "B stays out of A", a: "A", b: "B" }, meta(ops, "no overlap"))));
    must(ops.solid.combine({ target: "A", tools: ["Corner"], operation: "cut" }, meta(ops, "cut a corner off A")));
    expect(statusOf(ops, apart.step).status).toBe("fail");
    expectClose(statusOf(ops, apart.step).overlap_mm3!, 5 * 5 * 10);
    const r = must(ops.read("inspect.interference", { bodies: ["A", "B"] })) as InterferenceResult;
    expect(r.count).toBe(1);
  });
});

/** A saved design as 0.4.0 wrote it: its requirements do not say which of several faces of one name they meant. */
const withoutPicked = (log: string) => log.split("\n").map((line) => (line ? JSON.stringify(JSON.parse(line, (key, value: unknown) => (key === "picked" ? undefined : value))) : line)).join("\n");

describe("a requirement on one of several faces of one name", () => {
  /** A cylinder of radius 5 cut across at half its height, so that its wall is two faces straight above one another, and a
   *  1 mm cube 1 mm beside the upper one, which a clearance of 3 mm names. */
  function split() {
    const ops = new PilotCadOps(kernel, solver);
    const c = must(ops.execute("solid.cylinder", { radius: 5, height: 20, name: "C" }, meta(ops, "a post"))) as OpResult;
    const cut = must(ops.execute("solid.box", { corner: [-6, -6, 9], length: 12, width: 12, height: 2, operation: "cut", targets: ["C"] }, meta(ops, "cut across"))) as OpResult;
    must(ops.execute("solid.box", { corner: [6, -0.5, 18], length: 1, width: 1, height: 1, name: "P" }, meta(ops, "a probe")));
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    const wall = (z: number) => inner.replayer.facesNamedAt(inner.state, "C", [0, 5, z])[0]!;
    const r = clearanceReq(ops, { a: "C", b: "P", a_faces: [wall(15)], min_mm: 3 });
    expect(verdict(r).status).toBe("fail");
    expectClose(verdict(r).nominal_mm!, 1);
    return { ops, c, cut, r, wall };
  }

  // The two walls differ in X and Y by rounding alone, so some heights give the upper one the lower one's name.
  it("stays on the face that was picked when an edit makes the faces trade names", () => {
    const { ops, c, r, wall } = split();
    const was = wall(15).role;
    let traded = 0;
    for (const height of [23, 26, 31, 40]) {
      must(ops.amend(c.feature, { height }, meta(ops, "another height")));
      traded += Number(wall(15).role !== was);
      expect(statusOf(ops, r.feature)).toMatchObject({ status: "fail" });
      expectClose(statusOf(ops, r.feature).nominal_mm!, 1);
    }
    expect(traded, "no height swapped the names: the test shows nothing").toBeGreaterThan(0);
  });

  // Leant the other way the upper wall comes before the lower one by X, so the names trade, and so would their places in order.
  it("stays on the face picked when the post leans the other way, and among several cuts", () => {
    const ops = new PilotCadOps(kernel, solver);
    const c = must(ops.execute("solid.cylinder", { radius: 5, height: 20, axis: [0.001, 0, 1], name: "C" }, meta(ops, "a post"))) as OpResult;
    for (const z of [3, 9]) must(ops.execute("solid.box", { corner: [-6, -6, z], length: 12, width: 12, height: 2, operation: "cut", targets: ["C"] }, meta(ops, "cut across")));
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    const wall = (z: number) => inner.replayer.facesNamedAt(inner.state, "C", [0, 5, z])[0]!;
    const picked = [1, 7, 15].map(wall);
    const reqs = [0.5, 6.5, 18].map((z, i) => {
      must(ops.execute("solid.box", { corner: [6, -0.5, z], length: 1, width: 1, height: 1, name: `P${i}` }, meta(ops, "a probe")));
      return clearanceReq(ops, { a: "C", b: `P${i}`, a_faces: [picked[i]!], min_mm: 2 }).feature;
    });
    const traded = new Set<number>();
    for (const axis of [[-0.001, 0, 1], [0, 0, 1], [0, 0.002, 1], [0.1, -0.1, 1]]) {
      must(ops.amend(c.feature, { axis }, meta(ops, "another lean")));
      for (const [i, z] of [1, 7, 15].entries()) if (wall(z)?.role !== picked[i]!.role) traded.add(i);
      for (const r of reqs.slice(0, 2)) expect(statusOf(ops, r)).toMatchObject({ status: "fail" });
      // The second cut numbers the top wall by the first one's name for it, which a lean changes: it may ask for the face again.
      expect(["fail", "conflict"]).toContain(statusOf(ops, reqs[2]!).status);
    }
    expect(traded.size, "no lean swapped the names: the test shows nothing").toBeGreaterThan(0);
  });

  // One cut that takes the upper wall away and splits the lower one gives the upper one's name to a half of the lower: that
  // half is not the wall that had the name before.
  it("stays on the face picked when its name was another face's before the step that split it", () => {
    const { ops, wall } = split();
    must(ops.execute("solid.box", { corner: [-6, -6, 10], length: 12, width: 12, height: 50, name: "T1" }, meta(ops, "what takes the upper wall")));
    const t2 = must(ops.execute("solid.box", { corner: [-6, -6, 4], length: 12, width: 12, height: 1, name: "T2" }, meta(ops, "what splits the lower one"))) as OpResult;
    must(ops.execute("solid.combine", { target: "C", tools: ["T1", "T2"], operation: "cut" }, meta(ops, "both at once")));
    const reqs = [[2, 0.5], [8, 7.5]].map(([z, at], i) => {
      must(ops.execute("solid.box", { corner: [6, -0.5, at!], length: 1, width: 1, height: 1, name: `Q${i}` }, meta(ops, "a probe")));
      return clearanceReq(ops, { a: "C", b: `Q${i}`, a_faces: [wall(z!)], min_mm: 1.5 }).feature;
    });
    const was = wall(8).role;
    let traded = 0;
    for (const height of [1.2, 1.4, 1.8, 2, 2.2]) {
      must(ops.amend(t2.feature, { height }, meta(ops, "a wider groove")));
      traded += Number(wall(8).role !== was);
      for (const r of reqs) {
        expect(statusOf(ops, r)).toMatchObject({ status: "fail" });
        expectClose(statusOf(ops, r).nominal_mm!, 1);
      }
    }
    expect(traded, "no height swapped the names: the test shows nothing").toBeGreaterThan(0);
  });

  // The centres of a ring and of the disc in it lie beside each other on whichever side the groove between them is off the
  // middle, which says nothing of which is which.
  it("stays on the ring round a groove, and on the disc in it, wherever the groove is moved", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.cylinder", { radius: 10, height: 5, name: "C" }, meta(ops, "a disc")));
    const groove = must(ops.execute("solid.torus", { major: 6, minor: 1, center: [0.1, 0, 5], operation: "cut", targets: ["C"] }, meta(ops, "a groove"))) as OpResult;
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    const top = (x: number) => inner.replayer.facesNamedAt(inner.state, "C", [x, 0, 5])[0]!;
    // Beside each other the two probes would hide which face is measured: one is 1 mm above the ring, one 2 mm above the disc.
    const reqs = [[8.5, 6], [0, 7]].map(([x, z], i) => {
      must(ops.execute("solid.box", { corner: [x! - 0.5, -0.5, z!], length: 1, width: 1, height: 1, name: `P${i}` }, meta(ops, "a probe")));
      return clearanceReq(ops, { a: "C", b: `P${i}`, a_faces: [top(x!)], min_mm: 2.5 }).feature;
    });
    const was = top(0).role;
    let traded = 0;
    for (const center of [[-0.1, 0, 5], [0, 0, 5], [0.3, -0.2, 5], [-1, 1, 5]]) {
      must(ops.amend(groove.feature, { center }, meta(ops, "the groove moved")));
      traded += Number(top(0).role !== was);
      expectClose(statusOf(ops, reqs[0]!).nominal_mm!, 1);
      expectClose(statusOf(ops, reqs[1]!).nominal_mm!, 2);
    }
    expect(traded, "no place swapped the names: the test shows nothing").toBeGreaterThan(0);
  });

  // Far off the middle the ring's own centre lies outside the disc, on the side away from it.
  it("stays on the disc in a groove that is moved from one side of the plate to the other", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.cylinder", { radius: 30, height: 5, name: "C" }, meta(ops, "a plate")));
    const groove = must(ops.execute("solid.torus", { major: 6, minor: 1, center: [12, 0, 5], operation: "cut", targets: ["C"] }, meta(ops, "a groove"))) as OpResult;
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    const top = (x: number) => inner.replayer.facesNamedAt(inner.state, "C", [x, 0, 5])[0]!;
    must(ops.execute("solid.box", { corner: [-12, -0.5, 6], length: 1, width: 1, height: 1, name: "P" }, meta(ops, "a probe")));
    const [disc, ring] = [12, 0].map((x) => clearanceReq(ops, { a: "C", b: "P", a_faces: [top(x)], min_mm: 3 }).feature);
    expectClose(statusOf(ops, ring!).nominal_mm!, 1);
    for (const center of [[-12, 0, 5], [-12, 1, 5]]) {
      must(ops.amend(groove.feature, { center }, meta(ops, "the groove on the other side")));
      expectClose(statusOf(ops, disc!).nominal_mm!, 1);
      expect(statusOf(ops, ring!).nominal_mm!).toBeGreaterThan(5);
    }
  });

  // A hole in the middle of one strip leaves no point of it near its centre, as a ring's: that says nothing of the other strip.
  it("asks which of two strips side by side it is while a hole of the one is in the other", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.box", { corner: [0, 0, 0], length: 40, width: 14, height: 5, name: "C" }, meta(ops, "a plate")));
    const hole = must(ops.execute("solid.cylinder", { radius: 1, height: 10, base: [20, 2.5, -1], operation: "cut", targets: ["C"] }, meta(ops, "a hole"))) as OpResult;
    must(ops.execute("solid.box", { corner: [-1, 5, 3], length: 42, width: 4, height: 5, operation: "cut", targets: ["C"] }, meta(ops, "a slot")));
    must(ops.execute("solid.box", { corner: [5, 1, 6], length: 1, width: 1, height: 1, name: "P" }, meta(ops, "a probe")));
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    const r = clearanceReq(ops, { a: "C", b: "P", a_faces: [inner.replayer.facesNamedAt(inner.state, "C", [5, 1, 5])[0]!], min_mm: 2 }).feature;
    for (const [base, status] of [[[23, 2.5, -1], "fail"], [[20, 11.5, -1], "conflict"], [[20, 2.5, -1], "fail"]] as const) {
      must(ops.amend(hole.feature, { base }, meta(ops, "the hole elsewhere")));
      expect(statusOf(ops, r)).toMatchObject({ status });
      if (status === "fail") expectClose(statusOf(ops, r).nominal_mm!, 1);
    }
  });

  /** The first body's face `C` has at a point, and a 1 mm cube beside it. */
  const pickedAt = (ops: PilotCadOps, at: Vec3, probe: Vec3, name: string) => {
    must(ops.execute("solid.box", { center: probe, length: 1, width: 1, height: 1, name }, meta(ops, "a probe")));
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    return clearanceReq(ops, { a: "C", b: name, a_faces: [inner.replayer.facesNamedAt(inner.state, "C", at)[0]!], min_mm: 3 }).feature;
  };

  // The strip picked stays as it was, but its fellow lies on its other side now: only the cuts beside it tell.
  it("does not pass on another strip when one is cut away and one comes free on the other side", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.box", { corner: [0, 0, 0], length: 40, width: 10, height: 5, name: "C" }, meta(ops, "a plate")));
    const [first] = [[0, 10], [10, 5], [25, 5]].map(([x, length]) => must(ops.execute("solid.box", { corner: [x!, -1, 3], length, width: 12, height: 5, operation: "cut", targets: ["C"] }, meta(ops, "a cut"))) as OpResult);
    const r = pickedAt(ops, [20, 5, 5], [20, 5, 6.5], "P");
    expectClose(statusOf(ops, r).nominal_mm!, 1);
    must(ops.amend(first!.feature, { corner: [30, -1, 3] }, meta(ops, "the cut at the other end")));
    expect(statusOf(ops, r)).toMatchObject({ status: "conflict", nominal_mm: null });
  });

  /** A plate with its first body's top cut across at each `[x, length]`, one step a cut. */
  const strips = (long: number, cuts: readonly (readonly [number, number])[]) => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.box", { corner: [0, 0, 0], length: long, width: 10, height: 5, name: "C" }, meta(ops, "a plate")));
    return { ops, cuts: cuts.map(([x, length]) => must(ops.execute("solid.box", { corner: [x, -1, 3], length, width: 12, height: 5, operation: "cut", targets: ["C"] }, meta(ops, "a cut"))) as OpResult) };
  };

  // Two steps split the top both before and after, but not the same two.
  it("does not pass on another strip when another step is the one that splits the face", () => {
    const { ops, cuts } = strips(100, [[30, 5], [50, 5], [70, 5]]);
    const r = pickedAt(ops, [40, 5, 5], [40.5, 4.5, 6.5], "P");
    expectClose(statusOf(ops, r).nominal_mm!, 1);
    for (const x of [55, 52, 60]) {
      must(ops.amend(cuts[0]!.feature, { corner: [x, -1, 3] }, meta(ops, "the first cut elsewhere")));
      expect(statusOf(ops, r)).toMatchObject({ status: "conflict", nominal_mm: null });
    }
    must(ops.amend(cuts[0]!.feature, { corner: [29, -1, 3] }, meta(ops, "the first cut back")));
    expect(statusOf(ops, r)).toMatchObject({ status: "fail" });
  });

  // One step makes all the cuts, so their number stays: the strip picked is cut in two, and the last one is whole again.
  it("does not pass on one half of the strip when another tool of the same cut splits it", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.box", { corner: [0, 0, 0], length: 100, width: 10, height: 5, name: "C" }, meta(ops, "a plate")));
    const tools = [30, 50, 70].map((x, i) => must(ops.execute("solid.box", { corner: [x, -1, 3], length: 5, width: 12, height: 5, name: `T${i}` }, meta(ops, "a tool"))) as OpResult);
    must(ops.execute("solid.combine", { target: "C", tools: ["T0", "T1", "T2"], operation: "cut" }, meta(ops, "the cuts")));
    const r = pickedAt(ops, [40, 5, 5], [48, 5, 6.5], "P");
    expectClose(statusOf(ops, r).nominal_mm!, 1);
    must(ops.amend(tools[2]!.feature, { corner: [40, -1, 3] }, meta(ops, "the last cut through the strip")));
    expect(statusOf(ops, r)).toMatchObject({ status: "conflict", nominal_mm: null });
  });

  // The strip picked, with a hole in it, stays; the end that was cut away comes free and gets the hole, the other end goes.
  it("does not follow a hole to a strip that comes free", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("parameters.add", { name: "s", expression: "0 mm" }, meta(ops, "a switch")));
    must(ops.execute("solid.box", { corner: [0, 0, 0], length: 40, width: 10, height: 5, name: "C" }, meta(ops, "a plate")));
    const cut = (corner: readonly unknown[], length: number) => must(ops.execute("solid.box", { corner, length, width: 12, height: 5, operation: "cut", targets: ["C"] }, meta(ops, "a cut")));
    cut(["30 * s", -1, 3], 10);
    must(ops.execute("solid.cylinder", { radius: 1, height: 10, base: ["20 mm - 15 * s", 5, -1], operation: "cut", targets: ["C"] }, meta(ops, "a hole")));
    cut([10, -1, 3], 5);
    cut([25, -1, 3], 5);
    const r = pickedAt(ops, [17, 5, 5], [17, 5, 6.5], "P");
    expectClose(statusOf(ops, r).nominal_mm!, 1);
    must(ops.execute("parameters.change", { name: "s", expression: "1 mm" }, meta(ops, "the other way")));
    expect(["fail", "conflict"]).toContain(statusOf(ops, r).status);
    if (statusOf(ops, r).status === "fail") expectClose(statusOf(ops, r).nominal_mm!, 1);
  });

  // On +X a cylinder's wall has its seam, which a groove there cuts through: no hole of the wall holds the disc then.
  it.each([["on the seam of the wall", 0], ["elsewhere", 1]] as const)("never passes on the wall round a disc whose groove moves along a post, %s", (_where, side) => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.cylinder", { radius: 15, height: 200, name: "C" }, meta(ops, "a post")));
    must(ops.execute("solid.torus", { major: 2.5, minor: 0.5, center: [0, 0, 0], name: "Ring" }, meta(ops, "a ring")));
    const moved = must(ops.execute("solid.move", { bodies: ["Ring"], axis: side ? [1, 0, 0] : [0, 1, 0], angle: 90, translate: side ? [0, 15, 20] : [15, 0, 20] }, meta(ops, "against the wall"))) as OpResult;
    must(ops.execute("solid.combine", { target: "C", tools: ["Ring"], operation: "cut" }, meta(ops, "a groove")));
    const out = (r: number, z: number): Vec3 => (side ? [0, r, z] : [r, 0, z]);
    const r = pickedAt(ops, out(15, 20), out(16.5, 180), "P");
    expect(statusOf(ops, r)).toMatchObject({ status: "pass" });
    must(ops.amend(moved.feature, { translate: side ? [0, 15, 180] : [15, 0, 180] }, meta(ops, "the groove higher up")));
    expect(["fail", "conflict"]).toContain(statusOf(ops, r).status);
    if (statusOf(ops, r).status === "fail") expectClose(statusOf(ops, r).nominal_mm!, 1);
  });

  // The cap a groove cuts off a ball and the rest of the ball lie beside the same groove; their sizes tell them apart.
  it("does not pass on the rest of a ball when the groove round its cap moves to the other side", () => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.sphere", { radius: 20, name: "C" }, meta(ops, "a ball")));
    const groove = must(ops.execute("solid.torus", { major: 6, minor: 1, center: [0, 0, 19], operation: "cut", targets: ["C"] }, meta(ops, "a groove"))) as OpResult;
    const r = pickedAt(ops, [0, 0, 20], [0, 0, -21.5], "P");
    expect(statusOf(ops, r)).toMatchObject({ status: "pass" });
    must(ops.amend(groove.feature, { center: [0, 0, -19] }, meta(ops, "the groove below")));
    expect(statusOf(ops, r)).toMatchObject({ status: "conflict" });
    must(ops.amend(groove.feature, { center: [0, 0, 18.8] }, meta(ops, "above again, a little lower")));
    expect(statusOf(ops, r)).toMatchObject({ status: "pass" });
  });

  // The names are given where the post is cut, and stay with their faces however it is turned: which of the two lies higher
  // after a half turn says nothing of which one was picked.
  it.each([
    ["turned", "solid.move", { bodies: ["C"] }, 0],
    ["copied and turned", "solid.move", { bodies: ["C"], copy: true, name: "D", translate: [30, 0, 0] }, 30],
  ])("stays on the face picked on a post that was %s, however far it is turned", (_what, id, params, x) => {
    const { ops, c } = split();
    const turn = must(ops.execute(id, { ...params, origin: [0, 0, 10], axis: [1, 0, 0], angle: 0.001 }, meta(ops, "a slight turn"))) as OpResult;
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer }, body = x ? "D" : "C";
    if (x) must(ops.execute("solid.box", { corner: [x + 6, -0.5, 18], length: 1, width: 1, height: 1, name: "Q" }, meta(ops, "a probe beside the copy")));
    const picked = inner.replayer.facesNamedAt(inner.state, body, [x, 5, 15])[0]!;
    expect(picked.step).toBe(turn.feature);
    const r = clearanceReq(ops, { a: body, b: x ? "Q" : "P", a_faces: [picked], min_mm: 3 }).feature;
    // Upside down the face picked is 9 mm further down: beside the probe is the other one now.
    for (const [change, nominal] of [[{ angle: 180 }, Math.hypot(1, 9)], [{ angle: 0.001 }, 1]] as const) {
      must(ops.amend(turn.feature, change, meta(ops, "another turn")));
      expectClose(statusOf(ops, r).nominal_mm!, nominal, 1e-3);
    }
    for (const height of [23, 26, 31, 40]) {
      must(ops.amend(c.feature, { height }, meta(ops, "another height")));
      expectClose(statusOf(ops, r).nominal_mm!, 1, 1e-3);
    }
  });

  // The halves of a ball beside a groove a little off its middle are alike in all but the way they lie, and so is the ball turned over.
  it.each([[0.4], [0]])("does not pass on the other half of a grooved ball that is turned over, the groove %s mm off its middle", (off) => {
    const ops = new PilotCadOps(kernel, solver);
    must(ops.execute("solid.sphere", { radius: 20, name: "C" }, meta(ops, "a ball")));
    must(ops.execute("solid.torus", { major: 20, minor: 1, center: [0, 0, off], name: "Ring" }, meta(ops, "a ring")));
    const turned = must(ops.execute("solid.move", { bodies: ["C", "Ring"], axis: [1, 0, 0], angle: 1 }, meta(ops, "both turned"))) as OpResult;
    must(ops.execute("solid.combine", { target: "C", tools: ["Ring"], operation: "cut" }, meta(ops, "a groove")));
    const r = pickedAt(ops, [0, 0, 20], [0, 0, -21.5], "P");
    expect(statusOf(ops, r).nominal_mm!).toBeGreaterThan(20);
    must(ops.amend(turned.feature, { angle: 5 }, meta(ops, "a little further")));
    expect(statusOf(ops, r).nominal_mm!).toBeGreaterThan(20);
    must(ops.amend(turned.feature, { angle: 181 }, meta(ops, "turned over")));
    expect(statusOf(ops, r)).toMatchObject({ status: "conflict", nominal_mm: null });
  });

  it("stays on the face picked on the opposite hand of a component", () => {
    const ops = new PilotCadOps(kernel, solver);
    const part = must(ops.component.create({ name: "Part", activate: true }, meta(ops, "a part"))).component!;
    const c = must(ops.execute("solid.cylinder", { radius: 5, height: 20, name: "C" }, meta(ops, "a post"))) as OpResult;
    must(ops.execute("solid.box", { corner: [-6, -6, 9], length: 12, width: 12, height: 2, operation: "cut", targets: ["C"] }, meta(ops, "cut across")));
    must(ops.component.mirror({ components: [part], plane: "XY", as: "opposite_hand" }, meta(ops, "the other hand")));
    must(ops.component.activate({ component: "root" }, meta(ops, "the top")));
    const image = ops.getState().bodies.map((b) => b.name).find((n) => n !== "C")!;
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    const wall = (z: number) => inner.replayer.facesNamedAt(inner.state, image, [0, 5, z])[0]!;
    const reqs = [[-5, -5], [-15, -19]].map(([z, at], i) => {
      must(ops.execute("solid.box", { corner: [6, -0.5, at!], length: 1, width: 1, height: 1, name: `Q${i}` }, meta(ops, "a probe")));
      return clearanceReq(ops, { a: image, b: `Q${i}`, a_faces: [wall(z!)], min_mm: 3 }).feature;
    });
    for (const height of [23, 26, 31, 40]) {
      must(ops.amend(c.feature, { height }, meta(ops, "another height")));
      for (const r of reqs) expectClose(statusOf(ops, r).nominal_mm!, 1);
    }
  });

  it("stays on the face picked on a mirror image", () => {
    const { ops, c } = split();
    must(ops.execute("solid.mirror", { bodies: ["C"], plane: "XY", name: "D" }, meta(ops, "its image")));
    must(ops.execute("solid.box", { corner: [6, -0.5, -19], length: 1, width: 1, height: 1, name: "Q" }, meta(ops, "a probe beside it")));
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    const r = clearanceReq(ops, { a: "D", b: "Q", a_faces: [inner.replayer.facesNamedAt(inner.state, "D", [0, 5, -15])[0]!], min_mm: 3 }).feature;
    for (const height of [23, 26, 31, 40]) {
      must(ops.amend(c.feature, { height }, meta(ops, "another height")));
      expectClose(statusOf(ops, r).nominal_mm!, 1);
    }
  });

  it("asks why when the traded name is sent again, which moves the requirement to the other face", () => {
    const { ops, c, r, wall } = split();
    const picked = wall(15);
    for (const height of [23, 26, 31, 40]) {
      must(ops.amend(c.feature, { height }, meta(ops, "another height")));
      if (wall(15).role !== picked.role) break;
    }
    expect(refused(ops.amend(r.feature, { a_faces: [picked] }, meta(ops, "the same name")), "BadParams").what).toMatch(/a_faces re-picked: its name is another face's now/);
    must(ops.amend(r.feature, { min_mm: 4 }, meta(ops, "a tighter limit keeps the face")));
    expectClose(statusOf(ops, r.feature).nominal_mm!, 1);
    must(ops.amend(r.feature, { a_faces: [picked], weaken: { reason: "the lower wall is meant" } }, meta(ops, "the lower one")));
    expect(statusOf(ops, r.feature).nominal_mm!).toBeGreaterThan(5);
  });

  // A whole wall is one face of its name when it is picked; measured on one of the two pieces an edit makes of it, the
  // requirement could pass on the far one.
  it("is a conflict when an edit splits the face that was picked", () => {
    const { ops, cut } = split();
    must(ops.amend(cut.feature, { corner: [-6, -6, 18] }, meta(ops, "the cut takes the top")));
    const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
    const whole = inner.replayer.facesNamedAt(inner.state, "C", [0, 5, 5])[0]!;
    must(ops.execute("solid.box", { corner: [6, -0.5, 2], length: 1, width: 1, height: 1, name: "Q" }, meta(ops, "a probe below")));
    const r = clearanceReq(ops, { a: "C", b: "Q", a_faces: [whole], min_mm: 0.5 });
    expect(verdict(r).status).toBe("pass");
    must(ops.amend(cut.feature, { corner: [-6, -6, 9] }, meta(ops, "the cut goes across")));
    expect(statusOf(ops, r.feature).status).toBe("conflict");
  });

  it("is a conflict when an edit leaves fewer faces of the name", () => {
    const { ops, cut, r } = split();
    must(ops.amend(cut.feature, { corner: [-6, -6, -1] }, meta(ops, "the cut takes the lower end")));
    expect(statusOf(ops, r.feature)).toMatchObject({ status: "conflict", nominal_mm: null });
  });

  /** A design as 0.4.0 saved it, without which face a requirement picked, opened. */
  const openedOld = (ops: PilotCadOps) => {
    const text = serializeLog(ops.entries(), "2026-12-24T00:00:00.000Z"), old = withoutPicked(text);
    expect(old).not.toBe(text);
    const parsed = parseLog(old, loadableCommands(), loadedParamsError);
    if (!parsed.ok) throw new Error(parsed.error.what);
    return PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
  };

  it("reads which face it picked from the design as it stood, when it was saved without that", () => {
    const { ops, c, r, wall } = split();
    const was = wall(15).role;
    expect(statusOf(openedOld(ops), r.feature)).toMatchObject({ status: "fail" });
    // The names trade in 0.4.0 too, before the design is saved: the face is the one picked, not the one of that name now.
    const height = [23, 26, 31, 40].find((h) => {
      must(ops.amend(c.feature, { height: h }, meta(ops, "another height")));
      return wall(15).role !== was;
    });
    expect(height, "no height swapped the names: the test shows nothing").toBeDefined();
    const opened = openedOld(ops);
    expect(statusOf(opened, r.feature)).toMatchObject({ status: "fail" });
    expectClose(statusOf(opened, r.feature).nominal_mm!, 1);
    // An amend that sends no face records the one that was found.
    must(opened.amend(r.feature, { min_mm: 4 }, meta(opened, "more room")));
    expect(statusOf(opened, r.feature)).toMatchObject({ status: "fail" });
    expect(opened.entries().at(-1)!.entry).toMatchObject({ decided: { picked: [{ role: was }] } });
  });

  // The one piece left has the name of the one picked: only what stood when it was picked says that there were two.
  it("does not pass on the piece left of a face, when it was saved without which one it picked", () => {
    const { ops, cuts } = strips(40, [[10, 5]]);
    const r = pickedAt(ops, [5, 5, 5], [5, 5, 6.5], "P");
    expectClose(statusOf(ops, r).nominal_mm!, 1);
    const before = openedOld(ops);
    expect(statusOf(before, r)).toMatchObject({ status: "fail" });
    must(before.amend(cuts[0]!.feature, { corner: [-1, -1, 3], length: 16 }, meta(before, "the cut through the end")));
    must(ops.amend(cuts[0]!.feature, { corner: [-1, -1, 3], length: 16 }, meta(ops, "the cut through the end")));
    for (const x of [ops, before, openedOld(ops)]) expect(statusOf(x, r)).toMatchObject({ status: "conflict", nominal_mm: null });
  });

  it("opens a design saved without which face was picked, when the kernel can't read that face", () => {
    const { ops, cuts } = strips(40, [[10, 5]]);
    const r = pickedAt(ops, [5, 5, 5], [5, 5, 6.5], "P");
    must(ops.amend(cuts[0]!.feature, { corner: [12, -1, 3] }, meta(ops, "the cut elsewhere")));
    const read = vi.spyOn(Replayer.prototype, "pickedFace").mockImplementation(() => {
      throw new KernelFailure("facesAmong", "the kernel gave up", "");
    });
    try {
      expect(statusOf(openedOld(ops), r)).toMatchObject({ status: "conflict", nominal_mm: null });
    } finally {
      read.mockRestore();
    }
  });
});
