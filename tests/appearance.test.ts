// Appearances (step AP1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md; upstream appearance.* at
// b01cd9515700fedc2f2bc2051b472dc93859d65e), called through PilotCadOps as an agent calls them. The oracle cases are
// upstream's crates/engine/src/tests.rs `appearances_by_face_body_and_component` (precedence, clearing back down the
// chain), `a_slot_cut_across_a_painted_top_leaves_both_halves_painted` and
// `setting_a_value_it_already_has_adds_no_undo_step_and_keeps_redo`, and the library values of library.rs.

import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseLog, serializeLog } from "../src/log/file.js";
import { loadableCommands, loadedParamsError, PilotCadOps } from "../src/ops/cadops.js";
import { colorParam, LIBRARY } from "../src/ops/appearance.js";
import { displayColor, modelXml, THREEMF_MODEL } from "../src/ops/threemf.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

type LookReply = { name: string; color: string; opacity: number };
type BodyLooks = { name: string; appearance: LookReply | null; faces: { face: number; appearance: LookReply }[] };

const assign = (ops: PilotCadOps, params: Record<string, unknown>) => must(ops.appearance.assign(params, meta(ops, "a look")));
const bodyLooks = (ops: PilotCadOps, body: string) => (must(ops.appearance.list({ body })) as { body: BodyLooks }).body;
/** The face of `body` whose centre has z = `z` (a box's top at its height). */
const topFaces = (ops: PilotCadOps, body: string, z: number) => ops.displayBodies().find((b) => b.name === body)!.topology!.faces.filter((f) => Math.abs(f.center[2] - z) < 1e-6 && f.normal[2] > 0.99).map((f) => f.index);

describe("appearance.library", () => {
  // Value: protects=the twenty plain looks upstream's library holds, by name with their colour and opacity, and their
  // category; fails_when=a value is mistyped or the PBR finishes leak in; why_new=appearances are new; seam=the read;
  // no_claim=PBR finishes and starter recipes (refused, decision 41).
  it("lists upstream's twenty plain looks with their categories", () => {
    const ops = new PilotCadOps(kernel, solver);
    const lib = (must(ops.appearance.library()) as { appearances: (LookReply & { category: string })[] }).appearances;
    expect(lib).toHaveLength(20);
    expect(lib.find((l) => l.name === "ABS - Red")).toEqual({ name: "ABS - Red", color: "#c42828", opacity: 1, category: "ABS" });
    expect(lib.find((l) => l.name === "Glass - Clear")).toEqual({ name: "Glass - Clear", color: "#bedce4", opacity: 0.25, category: "Glass" });
    expect(lib.some((l) => l.name.includes("PBR"))).toBe(false);
    expect(LIBRARY.map((l) => l.name)).toEqual(lib.map((l) => l.name));
  });

  // Value: protects=upstream's color_param: `#` optional and repeated, spaces trimmed, a `+` digit, numbers rounded;
  // fails_when=a form upstream takes is refused or a wrong one taken; seam=colorParam; no_claim=none.
  it("reads colours as upstream's color_param does", () => {
    expect(colorParam("#FF8000")).toEqual([255, 128, 0]);
    expect(colorParam("  ##ff8000 ")).toEqual([255, 128, 0]);
    expect(colorParam("+f+f+f")).toEqual([15, 15, 15]);
    expect(colorParam([254.6, 0, 1.2])).toEqual([255, 0, 1]);
    expect(colorParam("#ff80")).toBeNull();
    expect(colorParam([256, 0, 0])).toBeNull();
    expect(colorParam("#gg0000")).toBeNull();
  });
});

describe("appearance.assign", () => {
  // Value: protects=the chain: a body's own look over its component's, a face's own over both, and a clear going back
  // down the chain; a clear by another point on the same face; fails_when=precedence is reversed or a clear takes only
  // the entry at its exact point; why_new=appearances are new; seam=assignLook, applyAppearanceStep, resolveLooks;
  // no_claim=the material step (material.* is not ported).
  it("resolves face over body over component, and clears back down the chain", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "Root" });
    must(ops.component.create({ name: "Case" }, meta(ops, "a component")));
    box(ops, { p0: [50, 0], p1: [60, 10], distance: 10, name: "Shell" });
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    assign(ops, { components: ["Case"], appearance: "ABS - Blue" });
    expect(bodyLooks(ops, "Shell").appearance?.name).toBe("ABS - Blue");
    expect(bodyLooks(ops, "Root").appearance).toBeNull();
    const r = assign(ops, { bodies: ["Shell"], color: [255, 0, 0], opacity: 0.5 });
    expect(r.appearance).toEqual({ bodies: ["Shell"], faces: [], components: expect.any(Array), appearance: { name: "Custom", color: "#ff0000", opacity: 0.5 } });
    expect(bodyLooks(ops, "Shell").appearance).toEqual({ name: "Custom", color: "#ff0000", opacity: 0.5 });
    // The top of Shell.
    assign(ops, { faces: [[55, 5, 10]], appearance: "Glass - Clear" });
    const l = bodyLooks(ops, "Shell");
    expect(l.faces).toHaveLength(1);
    expect(l.faces[0]!.appearance.name).toBe("Glass - Clear");
    expect(l.faces[0]!.face).toBe(topFaces(ops, "Shell", 10)[0]);
    const chain = must(ops.appearance.chain({ target: { body: "Shell", face: l.faces[0]!.face } })) as { steps: { step: string; look: LookReply | null }[]; active: string };
    expect(chain.steps.map((s) => [s.step, s.look?.name ?? null])).toEqual([["face", "Glass - Clear"], ["body", "Custom"], ["component", "ABS - Blue"], ["material", null]]);
    expect(chain.active).toBe("face");
    // Cleared by another point on the same face.
    assign(ops, { faces: [[56, 6, 10]] });
    expect(bodyLooks(ops, "Shell").faces).toHaveLength(0);
    assign(ops, { bodies: ["Shell"], color: null });
    expect(bodyLooks(ops, "Shell").appearance?.name).toBe("ABS - Blue");
    assign(ops, { components: ["Case"] });
    expect(bodyLooks(ops, "Shell").appearance).toBeNull();
  });

  // Value: protects=a face look follows its face when a later step parts it (both halves keep it, upstream's oracle);
  // fails_when=the look is lost or lands on the slot's walls; why_new=as above; seam=faceLookIndices; no_claim=a face a
  // fillet reshapes (the role holds it).
  it("keeps a look on both halves of a top a slot cuts across", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p0: [0, 0], p1: [100, 40], distance: 10, name: "Base" });
    assign(ops, { faces: [[20, 20, 10]], color: "#ffff00" });
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "slot sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [45, -1], p1: [55, 41] }, meta(ops, "slot")));
    must(ops.sketch.finish({ sketch: sk }, meta(ops, "done")));
    must(ops.solid.extrude({ sketch: sk, distance: 20, name: "Slot" }, meta(ops, "slot tool")));
    must(ops.solid.combine({ target: "Base", tools: ["Slot"], operation: "cut" }, meta(ops, "cut the slot")));
    const tops = topFaces(ops, "Base", 10);
    expect(tops).toHaveLength(2);
    const painted = bodyLooks(ops, "Base").faces;
    expect(painted.map((f) => f.face).sort()).toEqual([...tops].sort());
    expect(painted.every((f) => f.appearance.color === "#ffff00")).toBe(true);
  });

  // Value: protects=a face look on every piece of a face a cut splits off its centre (the role's own place then names
  // one piece), and a clear on any piece takes the look away, as the look shows on all; fails_when=the role's face is
  // taken alone when it still resolves (the other piece loses the look), or a clear matches the stored point only (a
  // clear of the other piece changes nothing); why_new=the 2026-12-20 Codex review, findings 4 and 5;
  // seam=faceLookIndices, BodyLooks.faceEntries in assignLook; no_claim=keeping the look on one piece only (upstream
  // keys a face look by the face it was given to, which both pieces descend from).
  it("keeps a look on both pieces of a top a slot cuts off its centre, and clears it from either", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { p0: [0, 0], p1: [100, 40], distance: 10, name: "Base" });
    // Given at a point on what becomes the left piece (x 0 to 65).
    assign(ops, { faces: [[20, 20, 10]], color: "#ffff00" });
    const sk = must(ops.sketch.create({ plane: "XY" }, meta(ops, "slot sketch"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [65, -1], p1: [75, 41] }, meta(ops, "slot")));
    must(ops.sketch.finish({ sketch: sk }, meta(ops, "done")));
    must(ops.solid.extrude({ sketch: sk, distance: 20, name: "Slot" }, meta(ops, "slot tool")));
    must(ops.solid.combine({ target: "Base", tools: ["Slot"], operation: "cut" }, meta(ops, "cut the slot")));
    const tops = topFaces(ops, "Base", 10);
    expect(tops).toHaveLength(2);
    expect(bodyLooks(ops, "Base").faces.map((f) => f.face).sort()).toEqual([...tops].sort());
    // Cleared from the right piece (x 75 to 100), away from the point it was given at.
    assign(ops, { faces: [[90, 20, 10]] });
    expect(bodyLooks(ops, "Base").faces).toEqual([]);
    // A look given to a piece after the cut is that piece's alone.
    assign(ops, { faces: [[90, 20, 10]], color: "#00ffff" });
    const right = ops.displayBodies().find((b) => b.name === "Base")!.topology!.faces.find((f) => tops.includes(f.index) && f.center[0] > 75)!.index;
    expect(bodyLooks(ops, "Base").faces.map((f) => f.face)).toEqual([right]);
  });

  // Value: protects=a look bound by the step that made the body survives its rename, and undo and redo take the step;
  // a call that changes nothing adds no step and keeps redo (upstream SETS_A_VALUE); fails_when=looks are keyed by name, or
  // a repeat adds an undo step; why_new=as above; seam=AssignDecided, sameAppearances; no_claim=none.
  it("keeps a body's look through a rename, undoes as one step, and adds no step for a repeat", () => {
    const ops = new PilotCadOps(kernel, solver);
    const b = box(ops, { name: "Lid" });
    const r = assign(ops, { bodies: ["Lid"], appearance: "ABS - Red" });
    const rev = ops.getState().revision;
    const again = assign(ops, { bodies: ["Lid"], appearance: "ABS - Red" });
    expect(again.revision).toBe(rev);
    expect(again.feature).toBe("");
    must(ops.amend(b.extrude.feature, { name: "Cover" }, meta(ops, "rename")));
    expect(bodyLooks(ops, "Cover").appearance?.name).toBe("ABS - Red");
    must(ops.edit.undo(meta(ops, "undo rename")));
    must(ops.edit.undo(meta(ops, "undo look")));
    expect(bodyLooks(ops, "Lid").appearance).toBeNull();
    must(ops.edit.redo(meta(ops, "redo look")));
    expect(bodyLooks(ops, "Lid").appearance?.name).toBe("ABS - Red");
    expect(r.feature).not.toBe("");
    refused(ops.amend(r.feature, { appearance: "ABS - Blue" }, meta(ops, "amend a look")), "Disabled");
  });

  // Value: protects=the log alone rebuilds the looks: a saved and reopened design shows the same body and face looks;
  // fails_when=replay decides again from params, or the loader refuses the commands; seam=parseLog, fromEntries;
  // no_claim=none.
  it("saves and reopens with the same looks", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "Part" });
    assign(ops, { bodies: ["Part"], appearance: "Copper" });
    assign(ops, { faces: [[10, 10, 20]], color: "#00ff00", name: "Signal green" });
    const text = serializeLog(ops.entries(), "2026-12-20T00:00:00.000Z");
    const parsed = parseLog(text, loadableCommands(), loadedParamsError);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const reopened = PilotCadOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
    expect(bodyLooks(reopened, "Part")).toEqual(bodyLooks(ops, "Part"));
    expect(bodyLooks(reopened, "Part").faces[0]!.appearance).toEqual({ name: "Signal green", color: "#00ff00", opacity: 1 });
  });

  // Value: protects=a look step whose decided targets a file holds in another shape (edited by hand, cut short) fails on
  // its own when the design opens, and the rest of the design and its other looks still build; fails_when=the bad entry
  // throws out of the replay (a face without its point reached the kernel's facesAt) and the design does not open;
  // why_new=the 2026-12-20 ship review; seam=appearanceDecidedError in Replayer.runStep; no_claim=a well-formed decided
  // naming steps that are gone (that look waits, unattached).
  it("fails a look step whose decided is malformed, alone", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "Part" });
    assign(ops, { bodies: ["Part"], appearance: "Copper" });
    assign(ops, { faces: [[10, 10, 20]], color: "#00ff00" });
    const entries = ops.entries().map((e) => structuredClone(e.entry));
    const last = entries[entries.length - 1]! as unknown as { decided: { faces: { point?: unknown }[] } };
    delete last.decided.faces[0]!.point;
    const reopened = PilotCadOps.fromEntries(kernel, solver, entries);
    const steps = reopened.getState().steps;
    expect(steps.filter((x) => x.status === "failed").map((x) => [x.command, x.error])).toEqual([["appearance.assign", "appearance.assign's decided faces are not faces"]]);
    expect(bodyLooks(reopened, "Part")).toMatchObject({ appearance: { name: "Copper" }, faces: [] });
  });

  // Value: protects=upstream's refusals, word for word where it has them, and NuoCAD's for what it does not take (PBR,
  // starter recipes, face names); fails_when=a bad call lands or is refused with a different pointer; seam=lookParam,
  // shapeError, faceTarget; no_claim=none.
  it("refuses what upstream refuses, and PBR", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "Part" });
    const no = (params: Record<string, unknown>) => refused(ops.appearance.assign(params, meta(ops, "bad")), "BadParams");
    expect(no({ bodies: ["Part"], appearance: "Unobtainium" }).what).toMatch(/no appearance `Unobtainium` in the library/);
    expect(no({ color: "#ffffff" }).what).toMatch(/give `bodies`, `faces` or `components`/);
    expect(no({ faces: [[500, 500, 500]], color: "#ffffff" }).what).toMatch(/no face at/);
    expect(no({ bodies: ["Nope"], color: "#ffffff" }).what).toMatch(/must list existing bodies/);
    expect(no({ bodies: ["Part"], color: "#fff" }).what).toMatch(/#rrggbb/);
    expect(no({ bodies: ["Part"], color: "#ffffff", opacity: 1.5 }).what).toMatch(/opacity/);
    expect(no({ bodies: ["Part"], name: "Mine", appearance: "Copper" }).what).toMatch(/`name` requires an explicit color/);
    expect(no({ bodies: ["Part"], appearance: "starter.oak" }).what).toMatch(/PBR/);
    expect(no({ bodies: ["Part"], appearance: "Steel - Satin PBR" }).what).toMatch(/PBR/);
    expect(no({ bodies: ["Part"], color: "#ffffff", pbr: { metallic: 1, roughness: 0.5, dielectric_ior: 1.5 } }).what).toMatch(/PBR/);
    expect(no({ faces: ["top"], color: "#ffffff" }).what).toMatch(/\{step, role\}/);
    // With appearance, opacity is clamped (upstream); with a name, the colour is called that.
    expect(assign(ops, { bodies: ["Part"], appearance: "Copper", opacity: 3 }).appearance).toMatchObject({ appearance: { name: "Copper", opacity: 1 } });
    expect(assign(ops, { bodies: ["Part"], appearance: "Mine", color: "#123456" }).appearance).toMatchObject({ appearance: { name: "Mine", color: "#123456" } });
  });
});

describe("appearance.copy, .paste, .replace", () => {
  // Value: protects=copy keeps the resolved look for the session, paste gives it (refused before any copy), replace
  // rewrites every exact match within its scope and counts them, zero adding no step; fails_when=paste reads the log,
  // or replace matches by name alone; seam=copiedLook, replaceLook; no_claim=none.
  it("copies, pastes and replaces looks", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "A" });
    box(ops, { p0: [50, 0], p1: [60, 10], name: "B" });
    refused(ops.appearance.paste({ bodies: ["B"] }, meta(ops, "paste nothing")), "BadParams");
    assign(ops, { bodies: ["A"], appearance: "Brass - Polished" });
    expect(must(ops.appearance.copy({ target: { body: "A" } }))).toEqual({ look: { name: "Brass - Polished", color: "#d0ac58", opacity: 1 } });
    must(ops.appearance.paste({ bodies: ["B"] }, meta(ops, "paste")));
    expect(bodyLooks(ops, "B").appearance?.name).toBe("Brass - Polished");
    const scoped = must(ops.appearance.replace({ from: "Brass - Polished", to: { name: "Gold", color: "#ffd700", opacity: 1 }, scope: { bodies: ["A"] } }, meta(ops, "replace on A")));
    expect(scoped.appearance).toEqual({ count: 1 });
    expect(bodyLooks(ops, "A").appearance?.name).toBe("Gold");
    expect(bodyLooks(ops, "B").appearance?.name).toBe("Brass - Polished");
    const rev = ops.getState().revision;
    expect(must(ops.appearance.replace({ from: "ABS - Red", to: "Copper" }, meta(ops, "nothing to replace"))).appearance).toEqual({ count: 0 });
    expect(ops.getState().revision).toBe(rev);
    // A look replaced by itself rewrites none (upstream replacing: `from == to` is no change, count 0), though B has it.
    expect(must(ops.appearance.replace({ from: "Brass - Polished", to: "Brass - Polished" }, meta(ops, "same look"))).appearance).toEqual({ count: 0 });
    expect(ops.getState().revision).toBe(rev);
    // pick_up without a target asks for the tool; on a body with no look it answers Default.
    expect(must(ops.appearance.pickUp({}))).toEqual({ tool: "pick_up" });
    box(ops, { p0: [80, 0], p1: [90, 10], name: "C" });
    expect(must(ops.appearance.pickUp({ target: { body: "C" } }))).toEqual({ look: { name: "Default", color: "#b0bac6", opacity: 1 } });
    const listed = must(ops.appearance.list({})) as { in_design: { name: string; bodies: string[]; sources: string[] }[] };
    expect(listed.in_design.map((l) => [l.name, l.bodies, l.sources])).toEqual([["Gold", ["A"], ["assigned"]], ["Brass - Polished", ["B"], ["assigned"]]]);
  });

  // Value: protects=a scoped replace reaches face looks of the bodies in scope and component looks of the components in
  // scope, and nothing outside them; fails_when=the scope filters body looks only, or a component scope rewrites the
  // looks of the bodies in it; seam=applyAppearanceStep (appearance.replace); no_claim=none.
  it("scopes a replace to the faces of its bodies and to its components", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "A" });
    box(ops, { p0: [50, 0], p1: [60, 10], name: "B" });
    must(ops.component.create({ name: "Case" }, meta(ops, "a component")));
    box(ops, { p0: [80, 0], p1: [90, 10], name: "Shell" });
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    assign(ops, { faces: [[10, 10, 20]], appearance: "Brass - Polished" });
    assign(ops, { faces: [[55, 5, 20]], appearance: "Brass - Polished" });
    assign(ops, { bodies: ["Shell"], appearance: "Brass - Polished" });
    assign(ops, { components: ["Case"], appearance: "Brass - Polished" });
    const gold = { name: "Gold", color: "#ffd700", opacity: 1 };
    const onA = must(ops.appearance.replace({ from: "Brass - Polished", to: gold, scope: { bodies: ["A"] } }, meta(ops, "replace on A")));
    expect(onA.appearance).toEqual({ count: 1 });
    expect(bodyLooks(ops, "A").faces.map((f) => f.appearance.name)).toEqual(["Gold"]);
    expect(bodyLooks(ops, "B").faces.map((f) => f.appearance.name)).toEqual(["Brass - Polished"]);
    const components = () => (must(ops.appearance.list({})) as { components: { component: string; appearance: LookReply }[] }).components.map((c) => c.appearance.name);
    expect(components()).toEqual(["Brass - Polished"]);
    const onCase = must(ops.appearance.replace({ from: "Brass - Polished", to: gold, scope: { components: ["Case"] } }, meta(ops, "replace on Case")));
    expect(onCase.appearance).toEqual({ count: 1 });
    expect(components()).toEqual(["Gold"]);
    expect(bodyLooks(ops, "Shell").appearance?.name).toBe("Brass - Polished");
    expect(bodyLooks(ops, "B").faces.map((f) => f.appearance.name)).toEqual(["Brass - Polished"]);
  });
});

describe("3MF colours (AP2)", () => {
  /** A tetrahedron of four triangles, as upstream's `tetra`. */
  const tetra = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1], indices: [0, 2, 1, 0, 1, 3, 1, 2, 3, 0, 3, 2] };
  const model = (bytes: Uint8Array) => new TextDecoder().decode(unzipSync(bytes)[THREEMF_MODEL]!);

  // Value: protects=upstream's face_colours_and_alpha (threemf.rs): a see-through object's colour carries its alpha
  // (#2040BF80 for 0.125, 0.25, 0.75 at half opacity), a face's own colour is its own base, and only that face's
  // triangles point at it; fails_when=the alpha is dropped or inverted, or every triangle is tagged; seam=modelXml;
  // no_claim=none.
  it("writes a see-through colour with its alpha and a face colour on its triangles (upstream oracle)", () => {
    const { xml } = modelXml([{ name: "T", mesh: tetra, look: { color: "#2040bf", opacity: 0.5 }, looks: [{ color: "#ff0000", opacity: 1 }], triLooks: [0, 1, 0, 0] }]);
    expect(xml).toContain('displaycolor="#2040BF80"');
    expect(xml).toContain('displaycolor="#FF0000"');
    expect(xml.match(/p1="1"/g)).toHaveLength(1);
    expect(xml).toContain('<object id="2" type="model" name="T" pid="1" pindex="0">');
    expect(displayColor({ color: "#2040bf", opacity: 1 })).toBe("#2040BF");
    // A file with no looks writes no materials, as before; an uncoloured object beside a coloured one takes none.
    expect(modelXml([{ name: "T", mesh: tetra }]).xml).not.toContain("basematerials");
    const two = modelXml([{ name: "A", mesh: tetra }, { name: "B", mesh: tetra, look: { color: "#c42828", opacity: 1 } }]).xml;
    expect(two).toContain('<base name="A" displaycolor="#B3B3B3"/>');
    expect(two).toContain('<object id="2" type="model" name="A">');
    expect(two).toContain('<object id="3" type="model" name="B" pid="1" pindex="1">');
  });

  // Value: protects=file.save_mesh's 3MF carries the design's looks: the body's (or its component's) as the object's
  // colour, and a face's own look on that face's triangles alone; an STL is unchanged; fails_when=the export ignores the
  // looks, tags the wrong face, or a body whose faces alone have looks is written in its face's colour; why_new=AP2;
  // seam=file.save_mesh meshObject over state.looks and the print mesh's face ranges; no_claim=a slicer's reading of it.
  it("exports a body's look and a face's look in file.save_mesh's 3MF", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { name: "Part", distance: 10 });
    const save = () => model(Uint8Array.from(atob((must(ops.read("file.save_mesh", { format: "3mf" })) as { data: string }).data), (c) => c.charCodeAt(0)));
    expect(save()).not.toContain("basematerials");
    assign(ops, { faces: [{ step: extrude.feature, role: "top" }], color: "#2040bf", opacity: 0.5 });
    let xml = save();
    expect(xml).toContain('<base name="Part" displaycolor="#B3B3B3"/>');
    expect(xml).toContain('<base name="Part face 1" displaycolor="#2040BF80"/>');
    // A box's flat top is two triangles.
    expect(xml.match(/p1="1"/g)).toHaveLength(2);
    assign(ops, { bodies: ["Part"], appearance: "ABS - Red" });
    xml = save();
    expect(xml).toContain('<base name="Part" displaycolor="#C42828"/>');
    expect(xml).toContain('name="Part" pid="1" pindex="0"');
  });
});

describe("appearance edges (ship coverage audit)", () => {
  // Value: protects=appearance.replace refuses a `from`/`to` it cannot match exactly (a PBR response, an unknown key, a
  // clear given as a look) and a scope naming a body or component the design lacks, and appearance.assign refuses a
  // component name two components share; fails_when=lookValue drops the extra keys and matches anyway, or an unknown scope
  // entry is skipped so the replace widens to every override; why_new=the replace test only sends valid looks and scopes;
  // seam=none; no_claim=the wording beyond the pointer and its key phrase.
  it("refuses replace looks and scopes it cannot bind, and an ambiguous component name", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "A" });
    assign(ops, { bodies: ["A"], appearance: "Copper" });
    const no = (params: Record<string, unknown>) => refused(ops.appearance.replace(params, meta(ops, "bad replace")), "BadParams");
    // A PBR response or another key is refused by the params' schema, before lookValue reads the look.
    expect(no({ from: { color: "#cc7a50", pbr: { metallic: 1 } }, to: "Copper" }).what).toMatch(/\/from must be a library name or a look/);
    expect(no({ from: "Copper", to: { color: "#ffffff", texture: "wood.png" } }).what).toMatch(/\/to must be a library name or a look/);
    expect(no({ from: "Copper", to: {} }).what).toMatch(/a clear is no look/);
    expect(no({ from: "Unobtainium", to: "Copper" }).what).toMatch(/no appearance `Unobtainium`/);
    expect(no({ from: "Copper", to: "ABS - Red", scope: { bodies: ["Nope"] } }).what).toMatch(/a body of the design/);
    expect(no({ from: "Copper", to: "ABS - Red", scope: { components: ["Nope"] } }).what).toMatch(/no component `Nope`/);
    // Nothing changed: A is still copper.
    expect(bodyLooks(ops, "A").appearance?.name).toBe("Copper");
    must(ops.component.create({ name: "Twin" }, meta(ops, "first Twin")));
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    must(ops.component.create({ name: "Twin" }, meta(ops, "second Twin")));
    must(ops.component.activate({ component: "root" }, meta(ops, "root again")));
    expect(refused(ops.appearance.assign({ components: ["Twin"], appearance: "Copper" }, meta(ops, "which Twin")), "BadParams").what).toMatch(/ambiguous component `Twin`; matching IDs: .*; use a component ID/);
  });

  // Value: protects=a clear at the point a face look was given takes it away even when no face is there any more (upstream
  // #29206), while a look at such a point, or a role the step never made, is refused; fails_when=faceTarget's clearing
  // fallback is removed (the stale look can then never be cleared by its point) or applies to a non-clear; why_new=no
  // test moves a painted face before clearing it; seam=none; no_claim=which face the look then shows on (the role follows).
  it("clears a face look at its stored point after the face moved away", () => {
    const ops = new PilotCadOps(kernel, solver);
    const { extrude } = box(ops, { name: "Part", distance: 20 });
    assign(ops, { faces: [[10, 10, 20]], color: "#00ff00" });
    must(ops.amend(extrude.feature, { distance: 30 }, meta(ops, "taller")));
    // The look followed the top by its role.
    expect(bodyLooks(ops, "Part").faces.map((f) => f.face)).toEqual(topFaces(ops, "Part", 30));
    expect(refused(ops.appearance.assign({ faces: [[10, 10, 20]], color: "#ff0000" }, meta(ops, "paint inside")), "BadParams").what).toMatch(/no face at \[10, 10, 20\]/);
    expect(refused(ops.appearance.assign({ faces: [{ step: extrude.feature, role: "nope" }], color: "#ff0000" }, meta(ops, "no such role")), "BadParams").what).toMatch(/no face nope of step/);
    const rev = ops.getState().revision;
    const cleared = assign(ops, { faces: [[10, 10, 20]] });
    expect(cleared.revision).toBe(rev + 1);
    expect(bodyLooks(ops, "Part").faces).toEqual([]);
  });

  // Value: protects=a look on a body a later step consumes stays in the design unattached: appearance.list reports it under
  // inactive_bodies, active_only leaves it out, and undoing the step shows it on the body again; fails_when=looks are
  // dropped with their body, or active_only/inactive_bodies are inverted; why_new=no test lists a look whose body is gone;
  // seam=none; no_claim=a body deleted by selection.delete (the same maker lookup).
  it("keeps a consumed body's look unattached and lists it as inactive", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "A" });
    box(ops, { p0: [30, 0], p1: [60, 30], name: "B" });
    assign(ops, { bodies: ["A"], appearance: "Copper" });
    must(ops.solid.combine({ target: "B", tools: ["A"], operation: "join" }, meta(ops, "join A into B")));
    const all = must(ops.appearance.list({})) as { bodies: { body: string }[]; inactive_bodies?: string[] };
    expect(all.bodies.map((b) => b.body)).toEqual(["A"]);
    expect(all.inactive_bodies).toEqual(["A"]);
    const active = must(ops.appearance.list({ active_only: true })) as { bodies: unknown[]; inactive_bodies?: string[] };
    expect(active.bodies).toEqual([]);
    expect(active.inactive_bodies).toBeUndefined();
    // B shows none of A's look.
    expect(bodyLooks(ops, "B").appearance).toBeNull();
    must(ops.edit.undo(meta(ops, "undo the join")));
    expect(bodyLooks(ops, "A").appearance?.name).toBe("Copper");
  });

  // Value: protects=the appearance reads refuse a target the design lacks (an unknown body, a face index past the body's
  // faces, an unknown body for list) instead of answering Default, chain resolves a component target, and paint/favorite
  // refuse a call with no look while paint's done ends the tool; fails_when=targetOf skips its checks, or paint answers a
  // look for empty params; why_new=the reads are tested on valid targets only (paint and favorite by a session with no
  // expect); seam=none; no_claim=the app's paint tool itself (UI).
  it("refuses read targets the design lacks and looks that are none", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "Part" });
    assign(ops, { components: ["root"], appearance: "Wood - Oak" });
    const bad = <T>(r: { ok: boolean } & T) => expect(r.ok).toBe(false);
    bad(ops.appearance.chain({ target: { body: "Nope" } }));
    const past = ops.appearance.chain({ target: { body: "Part", face: 99 } });
    expect(past.ok).toBe(false);
    if (!past.ok) expect(past.error.what).toMatch(/a face index of Part below 6/);
    bad(ops.appearance.copy({ target: { component: "Nope" } }));
    bad(ops.appearance.list({ body: "Nope" }));
    const comp = must(ops.appearance.chain({ target: { component: "root" } })) as { steps: { step: string; look: LookReply | null }[]; active: string };
    expect(comp.steps.map((s) => [s.step, s.look?.name ?? null])).toEqual([["component", "Wood - Oak"], ["material", null]]);
    expect(comp.active).toBe("component");
    expect(must(ops.appearance.paint({ done: true }))).toEqual({ done: true });
    expect(refused(ops.appearance.paint({}), "BadParams").what).toMatch(/a look: appearance or color/);
    expect(must(ops.appearance.paint({ color: "#123456" }))).toEqual({ look: { name: "Custom", color: "#123456", opacity: 1 } });
    expect(refused(ops.appearance.favorite({ look: {}, favorite: true }), "BadParams").what).toMatch(/a look: appearance or color/);
  });

  // Value: protects=a look given while a sketch is open is a property step outside the sketch: cancelling the sketch is not
  // refused for it and the look stays; fails_when=isAppearanceStep is left out of the cancel's inert set, so the cancel
  // reports "something outside the sketch changed"; why_new=no test cancels a sketch around a look; seam=none;
  // no_claim=the app's own flow (the dialog finishes a sketch first).
  it("cancels a sketch around a look given while it was open, keeping the look", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "Part" });
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "an open sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [50, 0], p1: [60, 10] }, meta(ops, "an outline")));
    assign(ops, { bodies: ["Part"], appearance: "ABS - Green" });
    must(ops.sketch.cancel({}, meta(ops, "cancel the sketch")));
    expect(ops.getState().steps.some((s) => s.command === "sketch.create")).toBe(true);
    expect(bodyLooks(ops, "Part").appearance?.name).toBe("ABS - Green");
  });
});

describe("appearances the final review found wanting (2026-12-20)", () => {
  // Value: protects=a component named as the design (the root) is refused as ambiguous, as component.activate refuses
  // it, never taken for the root; fails_when=the appearance commands resolve names their own way and paint the root;
  // why_new=the 2026-12-20 Codex review, finding 7; seam=resolveComponent in assignLook, replaceLook and targetOf;
  // no_claim=none.
  it("refuses a component name the root shares", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "A" });
    const root = ops.getState().components?.find((c) => c.id === "root")?.name ?? "Untitled";
    must(ops.component.create({ name: root }, meta(ops, "a child named as the root")));
    must(ops.component.activate({ component: "root" }, meta(ops, "root")));
    expect(refused(ops.appearance.assign({ components: [root], appearance: "Copper" }, meta(ops, "which one")), "BadParams").what).toMatch(/ambiguous component/);
    expect(refused(ops.appearance.replace({ from: "Copper", to: "ABS - Red", scope: { components: [root] } }, meta(ops, "which one")), "BadParams").what).toMatch(/ambiguous component/);
    expect(bodyLooks(ops, "A").appearance).toBeNull();
  });

  // Value: protects=`opacity: null` is no opacity, as the schema's nullable says (an MCP client sends null for an
  // optional field), and a name given through `appearance` with `color` is a label as `name` is; fails_when=null is
  // refused as out of range, or a control character is kept as a look's name that appearance.replace then refuses;
  // why_new=the 2026-12-20 reviews (Claude 3 and 4, Codex 15); seam=lookParam; no_claim=none.
  it("takes a null opacity as none and refuses a name with controls", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "A" });
    assign(ops, { bodies: ["A"], color: "#ff0000", opacity: null });
    expect(bodyLooks(ops, "A").appearance).toEqual({ name: "Custom", color: "#ff0000", opacity: 1 });
    assign(ops, { bodies: ["A"], appearance: "Copper", opacity: null });
    expect(bodyLooks(ops, "A").appearance?.name).toBe("Copper");
    expect(refused(ops.appearance.assign({ bodies: ["A"], appearance: "A\nB", color: "#00ff00" }, meta(ops, "a control")), "BadParams").what).toMatch(/\/appearance/);
    expect(bodyLooks(ops, "A").appearance?.name).toBe("Copper");
  });

  // Value: protects=a read answers with copies of the design's looks: changing what it returned changes neither the
  // design, its export nor its next read; fails_when=a read hands out the looks the state holds and an in-process caller
  // repaints the design without a step; why_new=the 2026-12-20 Codex review, finding 6; seam=PilotCadOps.read;
  // no_claim=reads outside appearance.*.
  it("answers reads with copies of the design's looks", () => {
    const ops = new PilotCadOps(kernel, solver);
    box(ops, { name: "A" });
    assign(ops, { bodies: ["A"], appearance: "Copper" });
    const copper = bodyLooks(ops, "A").appearance!;
    bodyLooks(ops, "A").appearance!.color = "#00ff00";
    (must(ops.appearance.chain({ target: { body: "A" } })) as { steps: { look: LookReply | null }[] }).steps[0]!.look!.color = "#00ff00";
    (must(ops.appearance.copy({ target: { body: "A" } })) as { look: LookReply }).look.color = "#00ff00";
    expect(bodyLooks(ops, "A").appearance).toEqual(copper);
    must(ops.appearance.paste({ bodies: ["A"] }, meta(ops, "paste")));
    expect(must(ops.file.exportStep({})).data).not.toMatch(/COLOUR_RGB\('Copper',0\.,1\.,0\.\)/u);
    expect(bodyLooks(ops, "A").appearance).toEqual(copper);
  });

  // Value: protects=each client of a runtime keeps its own clipboard (the UI and an agent's server are two sessions of
  // one runtime), as each keeps its own active component; fails_when=appearance.copy keeps the look on the shared
  // document and one client's copy is pasted by another; why_new=the 2026-12-20 Codex review, finding 3;
  // seam=CadRuntime.handle, RuntimeSession.lookClipboard; no_claim=a clipboard kept between runs.
  it("keeps a clipboard per client of a runtime", () => {
    const rt = new CadRuntime(kernel, solver);
    const a = rt.connect();
    const b = rt.connect();
    box(rt.ops, { name: "Copper" });
    box(rt.ops, { p0: [50, 0], p1: [60, 10], name: "Plain" });
    box(rt.ops, { p0: [80, 0], p1: [90, 10], name: "Target" });
    must(rt.ops.appearance.assign({ bodies: ["Copper"], appearance: "Copper" }, meta(rt.ops, "copper")));
    const read = (session: typeof a, body: string) => rt.handle({ kind: "read", id: "appearance.copy", params: { target: { body } } }, session);
    expect(read(a, "Copper")).toMatchObject({ ok: true, value: { look: { name: "Copper" } } });
    expect(read(b, "Plain")).toMatchObject({ ok: true, value: { look: { name: "Default" } } });
    const pasted = rt.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "appearance.paste", params: { bodies: ["Target"] } }, intent: "paste A's", expectedRevision: rt.ops.revision } }, a);
    expect(pasted).toMatchObject({ kind: "mutated", ok: true });
    expect(bodyLooks(rt.ops, "Target").appearance?.name).toBe("Copper");
  });
});
