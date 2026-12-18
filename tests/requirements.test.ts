// Requirements in construction (docs/plans/2026-12-16-clearance-requirements.md, NuoCAD's own) and intended contacts
// (upstream assembly.intended_contact.*, #32248, at b01cd9515700fedc2f2bc2051b472dc93859d65e), called through
// PilotCadOps as an agent calls them. The oracle values are exact for boxes: a gap is the distance between parallel faces.

import { describe, expect, it } from "vitest";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import type { ClearanceResult } from "../src/ops/commands/inspect.clearance.js";
import type { InterferenceResult } from "../src/ops/commands/inspect.interference.js";
import type { RequirementVerdict } from "../src/ops/requirements.js";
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
    must(ops.amend(b.rect.feature, { p0: [41, 0] }, meta(ops, "B closer")));
    for (const e of [refused(ops.file.saveMesh({ bodies: ["A"] }), "Disabled"), refused(ops.sketch.exportDxf({ sketch: a.sketch.feature }), "Disabled")]) {
      expect(e.what).toMatch(/requirements_not_met/);
      expect(e.context).toMatchObject({ reason: "requirements_not_met", satisfiedBy: "proceed: true", requirements: [{ step: r.feature, prose: PROSE, status: "fail", margin_mm: expect.any(Number) }] });
    }
    const mesh = must(ops.file.saveMesh({ bodies: ["A"], proceed: true }));
    expect(mesh.requirements_unmet).toMatchObject([{ step: r.feature, status: "fail" }]);
    const dxf = must(ops.sketch.exportDxf({ sketch: a.sketch.feature, proceed: true }));
    expect(dxf.requirements_unmet).toMatchObject([{ step: r.feature, status: "fail" }]);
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
