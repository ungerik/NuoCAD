// file.insert_step and file.import_body (step X2 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): a STEP file
// brought in as one body per solid (owner decision 2026-12-20) in a component of its own, its faces named f1, f2… so
// later steps may build on them (owner decision 2026-12-20); kept as a design asset so the design replays from the same
// bytes; and the MCP server reading the file for an agent. Ported from solidcraft crates/engine/src/cmd/file.rs
// insert_step at b01cd9515700; NuoCAD's differences are listed in src/ops/commands/file.insert_step.ts.

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMAND_IDS, loadableCommands, loadCadRuntime, parseLog } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers, nodeStepReader } from "../src/lib/mcp-server.js";
import { readConfined } from "../src/mcp/files.js";
import { execFileSync } from "node:child_process";
import { MAX_GENERATED_STEPS, PilotCadOps } from "../src/ops/cadops.js";
import { AssetStore } from "../src/ops/assets.js";
import { DocumentLog, refOfConflictKey } from "../src/log/document.js";
import { serializeLog } from "../src/log/file.js";
import { MAX_GENERATED_STEPS_IMPORT, readStepText } from "../src/ops/step.js";
import { addLine, addPoint, emptySketch } from "../src/sketch/model.js";
import { findProfiles } from "../src/sketch/profiles.js";
import { getOC } from "replicad";
import { entityRefsIn, importsBehind, importSource, parseSources, type SourceLookup, sourcesFor, staleSource } from "../src/ops/sources.js";
import { STEP_PATH_COMMANDS } from "../src/mcp/tools.js";
import { BUILDER_RESULT, defineCommand } from "../src/ops/registry.js";
import { REGISTRY } from "../src/ops/commands/index.js";
import { object, validate } from "../src/ops/schema.js";
import { CadRuntime, type RuntimeSession } from "../src/runtime/runtime.js";
import { assetsOf, MAX_PART_BYTES, newProject, ProjectBoundsError, readDesignFile, writeProject, type ProjectBounds } from "../src/project/container.js";
import { box, kernel, meta, must, onReplicad, refused, solver } from "./support.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

/** The revised file the matching of a changed file cannot vouch for (decision 55): Box 25 mm tall rather than 20, so its
 *  top and sides moved past the moved tier's reach, and its faces listed the other way round. */
const revisedStep = (): string => twoBoxesStep("Fixture", 25).replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);

/** A STEP file of two boxes, Box (40 × 30 × 20, 24000 mm³) and Peg (10 × 10 × 20, 2000 mm³), as NuoCAD exports it: made
 *  at a fixed time, so the header's time stamp (the head's log time) and the file's hash are the same on every call. */
function twoBoxesStep(product = "Fixture", height = 20): string {
  const src = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 20, 9, 48, 18) });
  box(src, { distance: height });
  box(src, { p0: [50, 0], p1: [60, 10], name: "Peg" });
  return must(src.file.exportStep({ name: product })).data;
}

/** A PNG's signature and IHDR alone, `w` by `h` pixels: as much of an image as a canvas reads. */
function png(w: number, h: number): Uint8Array {
  const b = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];
  for (const v of [w, h]) b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  b.push(8, 6, 0, 0, 0, 0, 0, 0, 0);
  return new Uint8Array(b);
}

/** An image a canvas takes (png's signature and IHDR) followed by `bytes` bytes that do not deflate (seeded by `seed`),
 *  as a photo's compressed data does not. */
function noisyPng(bytes: number, seed: number): Uint8Array {
  const head = png(16, 16);
  const out = new Uint8Array(head.length + bytes);
  out.set(head);
  let x = (seed + 1) * 2654435761;
  for (let i = head.length; i < out.length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

/** A design holding `step` as an asset, and the asset's name. */
function withAsset(step: string): { ops: PilotCadOps; asset: string } {
  const ops = new PilotCadOps(kernel, solver);
  const a = must(ops.addAsset(new TextEncoder().encode(step)));
  expect(a).toMatchObject({ format: "step", asset: expect.stringMatching(/^assets\/[0-9a-f]{64}\.step$/) });
  return { ops, asset: a.asset };
}

/** `step` with a second product beside its solids: a wireframe of one polyline, which OCCT reads as a loose edge. */
function withWireframe(step: string): string {
  const id = (pattern: RegExp) => pattern.exec(step)![1]!;
  const product = id(/(#\d+) = PRODUCT_CONTEXT\(/u);
  const definition = id(/(#\d+) = PRODUCT_DEFINITION_CONTEXT\(/u);
  const context = id(/#\d+ = (?:ADVANCED_BREP_)?SHAPE_REPRESENTATION\('',\([^)]*\),(#\d+)\)/u);
  const wire = [
    "#90003=SHAPE_DEFINITION_REPRESENTATION(#90004,#90010);",
    "#90004=PRODUCT_DEFINITION_SHAPE('','',#90005);",
    `#90005=PRODUCT_DEFINITION('design','',#90006,${definition});`,
    "#90006=PRODUCT_DEFINITION_FORMATION('','',#90007);",
    `#90007=PRODUCT('Sketch','Sketch','',(${product}));`,
    `#90010=GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(#90011),${context});`,
    "#90011=GEOMETRIC_CURVE_SET('',(#90012));",
    "#90012=POLYLINE('',(#90013,#90014));",
    "#90013=CARTESIAN_POINT('',(0.,0.,50.));",
    "#90014=CARTESIAN_POINT('',(10.,0.,50.));",
  ].join("\n");
  return step.replace("ENDSEC;\nEND-ISO", `${wire}\nENDSEC;\nEND-ISO`);
}

const bodies = (ops: PilotCadOps) => ops.getState().bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3!)]);

describe("file.insert_step", () => {
  // Value: protects=a STEP file's solids come in as one body each, with the volumes written, named from the file, in a
  // component named by the import, one locked file.import_body step per body; the reply names the bodies made and the
  // generated steps; fails_when=the solids fuse into one body, a name is lost, the bodies land in the active component
  // rather than their own, or the reply reports no body (the owner step builds none itself); why_new=the STEP port is
  // new; seam=file.insert_step's builder, the replayer's file.import_body; no_claim=STEP files of other CAD (OCCT reads
  // them as it reads this one).
  it("brings each solid in as a body of its own, in a component of its own", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture" }, meta(ops, "bring the fixture in")));
    expect(r).toMatchObject({ created_bodies: ["Box", "Peg"], generated: { "body-1": expect.any(String), "body-2": expect.any(String) }, component: expect.any(String), evaluation: { status: "ok" } });
    expect(bodies(ops)).toEqual([["Box", 24000], ["Peg", 2000]]);
    const st = ops.getState();
    expect(st.steps.map((s) => [s.command, s.status])).toEqual([["component.create", "ok"], ["file.import_body", "ok"], ["file.import_body", "ok"], ["file.insert_step", "ok"]]);
    expect(st.components!.find((c) => c.id === r.component)?.name).toBe("Fixture");
    expect(st.bodies.every((b) => b.component === r.component)).toBe(true);
    // An imported body's faces are numbered in the file's order; its edges are named by their faces.
    const block = st.steps.find((s) => s.stepId === r.generated!["body-1"])!;
    expect(block.topology!.faces.map((f) => f.role)).toEqual(["f1", "f2", "f3", "f4", "f5", "f6"]);
    expect(block.topology!.edges.map((e) => e.role)).toContain("f1|f2");
    // A generated step is the import's to change.
    expect(refused(ops.amend(block.stepId, { name: "Brick" }, meta(ops, "rename one body")), "Disabled").what).toContain("generated by the file.insert_step step");
    // Undo takes the whole import back as one change.
    must(ops.undo(meta(ops, "take it back")));
    expect(ops.getState().bodies).toEqual([]);
  });

  // Value: protects=the import's params: body_index picks one body, up "y" turns a Y-up file a quarter turn about X so its
  // +Y becomes +Z, a second import's names are made unique against the design's bodies, and the import's name names
  // the component without the file's names giving way; fails_when=up turns the wrong way, body_index counts from 1, or a
  // second import's Box collides with the first's; why_new=the STEP port is new; seam=file.insert_step build and
  // ReplicadKernel.readStep's turnYUp; no_claim=surface bodies' order among solids (they follow the solids).
  it("picks one body, turns a Y-up file, and keeps names unique", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the whole file")));
    expect(ops.getState().components!.map((c) => c.name)).toContain("Import");
    const r = must(ops.execute("file.insert_step", { path: asset, body_index: 1, up: "y", name: "Spare" }, meta(ops, "the peg again, Y up")));
    expect(r.created_bodies).toEqual(["Peg 2"]);
    const peg = ops.getState().bodies.find((b) => b.name === "Peg 2")!;
    const { min, max } = peg.measures.bbox;
    // Written at x 50…60, y 0…10, z 0…20: turned, y = −z and z = y.
    for (const [got, want] of [[min, [50, -20, 0]], [max, [60, 0, 10]]] as const) for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(want[k]!, 6);
    refused(ops.execute("file.insert_step", { path: asset, body_index: 2 }, meta(ops, "past the file's bodies")), "BadParams");
    refused(ops.execute("file.insert_step", { path: asset, body_index: -1 }, meta(ops, "before them")), "BadParams");
    refused(ops.execute("file.insert_step", { path: asset, up: "x" }, meta(ops, "no such axis")), "BadParams");
  });

  // Value: protects=file.insert_step's number takes an expression (step P1 of
  // docs/plans/2026-11-18-extensions-mesh-assemblies.md, decision 49: a builder step's numbers), the log keeps its text,
  // and a parameter change rebuilds the import (one its build refuses is refused whole); fails_when=the import's
  // values are checked before their expressions are evaluated, or a change leaves the generated bodies as they were;
  // why_new=the STEP import landed after the parameters port; seam=cadops expressed/changeParameters over the registry
  // build; no_claim=`up` and `name` (a text and a choice, which take no expression).
  it("takes an expression for body_index and follows a parameter change", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    must(ops.parameters.add({ name: "pick", expression: "1", unit: "" }, meta(ops, "which body")));
    const r = must(ops.execute("file.insert_step", { path: asset, body_index: "pick" }, meta(ops, "the body the parameter picks")));
    expect(r.created_bodies).toEqual(["Peg"]);
    expect(ops.foldedSteps().find((s) => s.command === "file.insert_step")!.params["body_index"]).toBe("pick");
    const changed = must(ops.parameters.change({ name: "pick", expression: "0" }, meta(ops, "the other body")));
    expect(changed.regenerated).toEqual([r.feature]);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box"]);
    // A change the import's build refuses is refused whole, as for an extension step: the design keeps the Box.
    expect(refused(ops.parameters.change({ name: "pick", expression: "2" }, meta(ops, "past the file's bodies")), "BadParams").what).toContain("0 to 1, got 2");
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box"]);
    refused(ops.execute("file.insert_step", { path: asset, body_index: "pick + 0.5" }, meta(ops, "half a body")), "BadParams");
  });

  /** Where the import's component stands in the world, as its first placement puts it. */
  const placedAt = (ops: PilotCadOps, component: string) => ops.getState().instances![component]![0]!.world;

  // Value: protects=decision 53 of docs/plans/2026-11-18-extensions-mesh-assemblies.md (matrix wired once A1 and P1 were
  // both on main): matrix places the import's component, its translation entries length expressions the step keeps as
  // text, and a parameter change moves the import with them, as upstream's expressed move does; fails_when=the matrix is
  // refused or dropped, the step stores the number rather than the text, or a change leaves the import where it was;
  // why_new=matrix was refused until A1; seam=CommandDef.ownPlacement, cadops extensionStep and rebuildExtension;
  // no_claim=a split_to_files import (not ported).
  it("places the import by matrix, its translation following a parameter", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    // A part before it, so the import is not the design's first part (which is grounded and stays where it is).
    must(ops.execute("component.create", { name: "Base", activate: false }, meta(ops, "a base part")));
    must(ops.parameters.add({ name: "dx", expression: "100 mm" }, meta(ops, "how far along")));
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture", matrix: [0, -1, 0, "dx", 1, 0, 0, 0, 0, 0, 1, "5 mm"] }, meta(ops, "the fixture, turned and moved")));
    expect(ops.foldedSteps().find((s) => s.command === "file.insert_step")!.params["matrix"]).toEqual([0, -1, 0, "dx", 1, 0, 0, 0, 0, 0, 1, "5 mm"]);
    expect(placedAt(ops, r.component!)).toEqual([0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 5]);
    // The Box (0…40 × 0…30 × 0…20) and the Peg (50…60 × 0…10 × 0…20) turned a quarter turn about Z, then moved by
    // (100, 0, 5), where the component's placement puts them.
    const { min, max } = (must(ops.read("component.properties", { component: r.component })) as { total: { bbox: { min: number[]; max: number[] } } }).total.bbox;
    for (const [got, want] of [[min, [70, 0, 5]], [max, [100, 60, 25]]] as const) for (let k = 0; k < 3; k++) expect(got[k]).toBeCloseTo(want[k]!, 6);
    const changed = must(ops.parameters.change({ name: "dx", expression: "120 mm" }, meta(ops, "further along")));
    expect(changed.regenerated).toEqual([r.feature]);
    expect(placedAt(ops, r.component!)[3]).toBe(120);
    // Undo of the change takes the import back.
    must(ops.undo(meta(ops, "back")));
    expect(placedAt(ops, r.component!)[3]).toBe(100);
    must(ops.redo(meta(ops, "again")));
    // An amend that states another matrix places it there.
    must(ops.amend(r.feature, { matrix: [1, 0, 0, "dx + 10 mm", 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "square, a little further")));
    expect(placedAt(ops, r.component!)).toEqual([1, 0, 0, 130, 0, 1, 0, 0, 0, 0, 1, 0]);
    // The design opened from its log stands the same.
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets });
    expect(placedAt(cold, r.component!)).toEqual(placedAt(ops, r.component!));
  });

  // Value: protects=translate moves the import's component after `up`, as [x, y, z] or {x, y, z}, in one undo step, its
  // entries length expressions the import follows, and never together with matrix (upstream #35446,
  // a_step_file_can_be_inserted_with_translate); fails_when=the translation is turned by `up`, a parameter change leaves
  // the import behind, or a malformed value lands something; why_new=translate was no value of the command;
  // seam=file.insert_step's ownPlacement and check; no_claim=split_to_files (not ported).
  it("places the import by translate, after up", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    must(ops.execute("component.create", { name: "Base", activate: false }, meta(ops, "a base part")));
    const extent = (component: string) => {
      const { min, max } = (must(ops.read("component.properties", { component })) as { total: { bbox: { min: number[]; max: number[] } } }).total.bbox;
      return [...min, ...max].map((x) => Math.round(x * 1e6) / 1e6 + 0);
    };
    const insert = (values: Record<string, unknown>) => ops.execute("file.insert_step", { path: asset, name: "Fixture", ...values }, meta(ops, "the fixture, moved"));
    // The Box and the Peg stand in (0, 0, 0) to (60, 30, 20).
    const before = ops.foldedSteps().length;
    const r = must(insert({ translate: [100, -25, 10] }));
    expect(placedAt(ops, r.component!)).toEqual([1, 0, 0, 100, 0, 1, 0, -25, 0, 0, 1, 10]);
    expect(extent(r.component!)).toEqual([100, -25, 10, 160, 5, 30]);
    must(ops.undo(meta(ops, "one undo takes it back")));
    expect(ops.foldedSteps()).toHaveLength(before);
    // Stood up first, (0, -20, 0) to (60, 0, 30), then moved.
    expect(extent(must(insert({ up: "y", translate: { x: 10, y: 20, z: 30 } })).component!)).toEqual([10, 0, 30, 70, 20, 60]);
    // An entry follows its parameter; an amend changes from a translation to a matrix and back.
    must(ops.parameters.add({ name: "dx", expression: "5 mm" }, meta(ops, "how far along")));
    const f = must(insert({ translate: ["dx", -3, 2] }));
    expect(placedAt(ops, f.component!)).toEqual([1, 0, 0, 5, 0, 1, 0, -3, 0, 0, 1, 2]);
    must(ops.parameters.change({ name: "dx", expression: "7 mm" }, meta(ops, "further along")));
    expect(placedAt(ops, f.component!)[3]).toBe(7);
    refused(ops.amend(f.feature, { matrix: [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0] }, meta(ops, "both")), "BadParams");
    must(ops.amend(f.feature, { matrix: [0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0], translate: null }, meta(ops, "turned instead")));
    expect(placedAt(ops, f.component!)).toEqual([0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]);
    must(ops.amend(f.feature, { matrix: null, translate: [1, 2, 3] }, meta(ops, "moved again")));
    expect(placedAt(ops, f.component!)).toEqual([1, 0, 0, 1, 0, 1, 0, 2, 0, 0, 1, 3]);
    const cold = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets });
    expect(placedAt(cold, f.component!)).toEqual(placedAt(ops, f.component!));
    // Both at once, and values that are no translation, land nothing.
    const landed = ops.entries().length;
    expect(refused(insert({ matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], translate: [10, 0, 0] }), "BadParams").what).toContain("either matrix or translate, not both");
    for (const translate of [[1, 2], "shift", [1, "a", 2], [1e9, 0, 0], { x: 1, y: 2 }]) refused(insert({ translate }), "BadParams");
    expect(ops.entries()).toHaveLength(landed);
  });

  // Value: protects=upstream's two exceptions to following a parameter (a grounded placement stays, and so does one moved
  // since), and a state of the matrix that is no placement: a rotation entry given as text, a scale, a rotation off by
  // more than tolerance; fails_when=a parameter change undoes someone's move, moves a grounded import, or a skewed
  // matrix lands; why_new=matrix was refused until A1; seam=cadops rebuildExtension, file.insert_step's check;
  // no_claim=move_grounded (occurrence.move's).
  it("leaves a grounded or moved import where it is, and refuses a matrix that is no placement", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    must(ops.parameters.add({ name: "dx", expression: "100 mm" }, meta(ops, "how far along")));
    // The design's first part is grounded: a parameter change leaves it.
    const first = must(ops.execute("file.insert_step", { path: asset, name: "First", matrix: [1, 0, 0, "dx", 0, 1, 0, 0, 0, 0, 1, 0] }, meta(ops, "the first part")));
    expect(placedAt(ops, first.component!)[3]).toBe(100);
    const second = must(ops.execute("file.insert_step", { path: asset, name: "Second", matrix: [[1, 0, 0, "dx"], [0, 1, 0, 50], [0, 0, 1, 0]] }, meta(ops, "a second, as rows")));
    expect(placedAt(ops, second.component!)).toEqual([1, 0, 0, 100, 0, 1, 0, 50, 0, 0, 1, 0]);
    // Someone moves the second import: their move stays through a parameter change.
    must(ops.occurrence.move({ occurrence: "Second:1", translate: [0, 10, 0] }, meta(ops, "a little aside")));
    const third = must(ops.execute("file.insert_step", { path: asset, name: "Third", matrix: [1, 0, 0, "dx", 0, 1, 0, 100, 0, 0, 1, 0, 0, 0, 0, 1] }, meta(ops, "a third, 4×4")));
    must(ops.parameters.change({ name: "dx", expression: "150 mm" }, meta(ops, "further along")));
    expect(placedAt(ops, first.component!)[3]).toBe(100);
    expect(placedAt(ops, second.component!)).toEqual([1, 0, 0, 100, 0, 1, 0, 60, 0, 0, 1, 0]);
    expect(placedAt(ops, third.component!)[3]).toBe(150);
    // Only the translation entries take an expression; a scale or a skew is no placement.
    expect(refused(ops.execute("file.insert_step", { path: asset, matrix: [1, 0, 0, 0, 0, "dx / 100 mm", 0, 0, 0, 0, 1, 0] }, meta(ops, "a scale by parameter")), "BadParams").what).toContain("translation entries");
    expect(refused(ops.execute("file.insert_step", { path: asset, matrix: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0] }, meta(ops, "twice the size")), "BadParams").what).toContain("rigid placement");
    const skew = [1, 1e-5, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
    refused(ops.execute("file.insert_step", { path: asset, matrix: skew }, meta(ops, "a little skewed")), "BadParams");
    refused(ops.execute("file.insert_step", { path: asset, matrix: skew, tolerance: 0.01 }, meta(ops, "past the tolerance limit")), "BadParams");
    const loose = must(ops.execute("file.insert_step", { path: asset, matrix: skew, tolerance: 1e-4 }, meta(ops, "within a looser tolerance")));
    // Taken as the nearest rotation.
    const m = placedAt(ops, loose.component!);
    expect(Math.hypot(m[0]!, m[4]!, m[8]!)).toBeCloseTo(1, 12);
    expect(m[0]! * m[1]! + m[4]! * m[5]! + m[8]! * m[9]!).toBeCloseTo(0, 12);
  });

  // Value: protects=a file imported twice exports every body under its own name, though the replayer reads the file
  // once and both imports hold the same shapes; fails_when=the second body's name overwrites the first's in the file
  // and the copies go out unnamed; why_new=review finding (two bodies sharing one OCCT shape); seam=ReplicadKernel
  // writeStep's sub-shape names; no_claim=how OCCT orders the solids.
  it("exports a file imported twice with each body's own name", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    must(ops.execute("file.insert_step", { path: asset, name: "A" }, meta(ops, "the file")));
    must(ops.execute("file.insert_step", { path: asset, name: "B" }, meta(ops, "the file again")));
    const data = must(ops.file.exportStep({ name: "Both" })).data;
    const named = [...data.matchAll(/MANIFOLD_SOLID_BREP\('([^']*)'/gu)].map((m) => m[1]).sort();
    expect(named).toEqual(["Box", "Box 2", "Peg", "Peg 2"]);
  });

  // Value: protects=an import is refused, landing nothing, for a path that is no STEP asset of the design, an asset the
  // design lacks, and bytes the kernel cannot read as STEP; and the asset store takes STEP text but no other text;
  // fails_when=a file path reaches the core (it reads no files), a missing asset lands an empty component, or garbage
  // lands a failed step; why_new=the STEP port is new; seam=cadops stepFileInfo, AssetStore.add, ReplicadKernel.readStep;
  // no_claim=IGES (OCCT's reader here reads STEP only).
  it("refuses a path that is no readable STEP asset, landing nothing", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const before = ops.getState().revision;
    expect(refused(ops.execute("file.insert_step", { path: "/tmp/part.step" }, meta(ops, "a file path")), "BadParams").context).toMatchObject({ pointer: "/path" });
    refused(ops.execute("file.insert_step", { path: asset.replace(/[0-9a-f]{8}\.step$/, "00000000.step") }, meta(ops, "an asset the design lacks")), "BadParams");
    expect(ops.getState().revision).toBe(before);
    expect(ops.addAsset(new TextEncoder().encode("hello")).ok).toBe(false);
    const broken = must(ops.addAsset(new TextEncoder().encode("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n")));
    expect(broken.format).toBe("step");
    expect(refused(ops.execute("file.insert_step", { path: broken.asset }, meta(ops, "a file with no shape")), "BadParams").what).toContain("STEP file the kernel reads");
    expect(ops.getState().steps).toEqual([]);
  });

  // Value: protects=the asset store keeps bytes of its own: a caller (the MCP server, a Node script) reusing its Buffer
  // after asset.add leaves the asset its hash names as it was; fails_when=the store holds a view of the caller's Buffer
  // (Buffer.slice() is no copy) and the import reads the changed bytes; why_new=the 2026-12-20 outside review;
  // seam=AssetStore.addStep's copy; no_claim=images (the same copy, through addImage).
  it("keeps an asset's bytes when the caller changes its Buffer", () => {
    const ops = new PilotCadOps(kernel, solver);
    const buffer = Buffer.from(twoBoxesStep());
    const a = must(ops.addAsset(buffer));
    buffer.fill(0x20);
    must(ops.execute("file.insert_step", { path: a.asset }, meta(ops, "the file as it was added")));
    expect(bodies(ops)).toEqual([["Box", 24000], ["Peg", 2000]]);
  });

  // Value: protects=an amend of an import frees only the names its own bodies hold: the component it makes may share
  // its name with another body of the design, which keeps it; fails_when=the rebuild frees the component's name and
  // the import's body takes a name another body holds; why_new=the 2026-12-20 outside review; seam=cadops
  // stepFileInfo; no_claim=names freed by a retract (a retracted step holds none).
  it("keeps another body's name when an amended import shares it with its component", () => {
    const src = new PilotCadOps(kernel, solver);
    box(src, { name: "Solid1" });
    const { ops, asset } = withAsset(must(src.file.exportStep({ name: "Widget" })).data);
    box(ops, { name: "Widget" });
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Widget" }, meta(ops, "bring the widget in")));
    expect(r.created_bodies).toEqual(["Widget 2"]);
    must(ops.amend(r.feature, { up: "y" }, meta(ops, "Y up after all")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Widget", "Widget 2"]);
  });

  // Value: protects=what a file holds beside its solids and shells (here a wireframe's edge) is left out and said so,
  // each Import step warning and the import's reply saying it once; fails_when=the loose edge is dropped silently, or
  // the reply repeats one warning per body; why_new=the pre-landing review's fix (1dc896f2) had no test;
  // seam=ReplicadKernel.readStep's leftOut, stepNotes (a loose edge of a curve set is a free curve, #37884), the
  // replayer's file.import_body warning, extensionStep's warnings; no_claim=loose faces (counted by leftOut).
  it("says once that it left out the file's loose edges", () => {
    const { ops, asset } = withAsset(withWireframe(twoBoxesStep()));
    const r = must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the file with its sketch")));
    expect(bodies(ops)).toEqual([["Box", 24000], ["Peg", 2000]]);
    expect(r.warnings.filter((w) => w.includes("free curve") || w.includes("loose faces and edges"))).toEqual(["the STEP file: 1 free curve(s) not imported: curves that belong to no face or edge can't be imported yet"]);
  });

  // Value: protects=an imported body takes the name of the solid it was made of: the file's entity numbers and OCCT's
  // order are unrelated, so names pair by entity, never by position; fails_when=renumbering the two solids swaps their
  // names (Codex: Pin on the 12000 mm³ body); why_new=the 2026-12-20 outside review (finding 3);
  // seam=ReplicadKernel.readStep's stepEntities, stepBodyNames; no_claim=names of solids repeated in an assembly.
  it("names each body after the solid it was made of, whatever the entity numbers", () => {
    const step = twoBoxesStep();
    const [box, peg] = [/#(\d+) = MANIFOLD_SOLID_BREP\('Box'/u, /#(\d+) = MANIFOLD_SOLID_BREP\('Peg'/u].map((re) => re.exec(step)![1]!);
    const swapped = step.replace(new RegExp(`#(${box}|${peg})(?!\\d)`, "gu"), (_, n: string) => `#${n === box ? peg : box}`);
    expect(swapped).not.toBe(step);
    const { ops, asset } = withAsset(swapped);
    must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the renumbered file")));
    expect(bodies(ops).sort()).toEqual([["Box", 24000], ["Peg", 2000]]);
  });

  // Value: protects=a design of more STEP files than the read cache holds (8) reads each file once: a replay that finds
  // a body built reads no file, so a later import or an edit elsewhere reads none again; fails_when=the replayer reads
  // the file before it looks at its memo and every replay reads all imports again (Codex: 37 reads for the ninth
  // import, 9 for an author edit); why_new=the 2026-12-20 outside review (finding 15); seam=the file.import_body
  // build behind Replayer.buildBodies' memo; no_claim=the cost of the first read.
  it("reads each STEP file once, however many a design imports", () => {
    const files = Array.from({ length: 10 }, (_, k) => {
      const src = new PilotCadOps(kernel, solver);
      box(src, { p0: [0, 0], p1: [10 + k, 10], name: `Part ${k + 1}` });
      return must(src.file.exportStep({ name: `part-${k + 1}` })).data;
    });
    const ops = new PilotCadOps(kernel, solver);
    const reads = vi.spyOn(kernel, "readStep");
    try {
      for (const [k, data] of files.entries()) {
        const asset = must(ops.addAsset(new TextEncoder().encode(data))).asset;
        must(ops.execute("file.insert_step", { path: asset }, meta(ops, `part ${k + 1}`)));
      }
      expect(reads).toHaveBeenCalledTimes(10);
      must(ops.execute("document.metadata.set", { values: { author: "A" } }, meta(ops, "an edit elsewhere")));
      expect(reads).toHaveBeenCalledTimes(10);
      expect(ops.getState().bodies).toHaveLength(10);
    } finally {
      reads.mockRestore();
    }
  });

  // Value: protects=a solid OCCT cannot read (here its shell names an entity the file lacks) is said to be left out:
  // OCCT drops it without a word, so the solids the text names are counted against those read; fails_when=the import
  // lands one body of two with no warning; why_new=the 2026-12-20 outside review; seam=Replayer.stepFile's missing
  // count, the file.import_body warning; no_claim=which body keeps which name (names pair by position, TODOS.md).
  it("says when the file names a solid OCCT could not read", () => {
    const broken = twoBoxesStep().replace(/MANIFOLD_SOLID_BREP\('Peg',#\d+\)/u, "MANIFOLD_SOLID_BREP('Peg',#99999)");
    const { ops, asset } = withAsset(broken);
    const r = must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the file with a broken solid")));
    expect(ops.getState().bodies).toHaveLength(1);
    expect(r.warnings).toContain("the STEP file names 1 more solids than OCCT could read; they were left out");
  });

  // Value: protects=imported faces and edges are references later steps build on (owner decision 2026-12-20): a sketch
  // on a numbered face, a cut from it, a fillet on an edge named by its faces; and an amend of the import's name renames
  // its component, the bodies keeping the file's names and what was built on them; a retract takes the import and its
  // bodies away as one change; fails_when=a face role does not resolve, the amend regenerates the bodies (the steps on
  // them conflict), or the retract leaves a body behind; why_new=the STEP port is new; seam=positional roles for
  // file.import_body (NAMED_STEPS), rebuildExtension, retractExtension; no_claim=a part in another component (A2,
  // tests/step-cross-component.test.ts).
  it("lets later steps build on imported faces and edges, through an amend of the import", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture" }, meta(ops, "bring the fixture in")));
    const [block, peg] = [r.generated!["body-1"]!, r.generated!["body-2"]!];
    const top = ops.getState().steps.find((s) => s.stepId === block)!.topology!.faces.find((f) => f.normal?.[2] === 1)!;
    must(ops.sketch.create({ plane: { face: { step: block, role: top.role } } } as never, meta(ops, "on the box's top")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 } as never, meta(ops, "a pocket")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, direction: "negative", operation: "cut", targets: ["Box"] } as never, meta(ops, "cut it")));
    must(ops.solid.fillet({ edges: [{ step: peg, role: "f1|f2" }], radius: 1 } as never, meta(ops, "round the peg")));
    const [boxVolume] = bodies(ops).find(([n]) => n === "Box")!.slice(1) as number[];
    expect(boxVolume).toBe(Math.round(24000 - Math.PI * 25 * 5));

    const renamed = must(ops.amend(r.feature, { name: "Jig" }, meta(ops, "rename the import")));
    expect(renamed.changed).toMatchObject({ values: [{ path: "/name" }] });
    const st = ops.getState();
    expect(st.components!.find((c) => c.id === r.component)?.name).toBe("Jig");
    expect(st.steps.filter((s) => s.status !== "ok")).toEqual([]);
    expect(st.bodies.map((b) => b.name)).toEqual(["Box", "Peg"]);

    must(ops.retract(r.feature, meta(ops, "take the import out")));
    expect(ops.getState().bodies).toEqual([]);
    must(ops.undo(meta(ops, "bring it back")));
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box", "Peg"]);
  });

  // Value: protects=a face look picked by a point on an imported body is bound to the face's role on that file: an amend
  // of the import to a file whose faces come in another order makes the look step a conflict (no look on a wrong face), a
  // rebind to the face meant puts the look there, and a retract takes the step away; fails_when=the look's role is not
  // recorded as picked on the file (it moves to whatever face now has that number), or the look step ignores the
  // resolution (a rebind refused, a retract leaving the look on the old number); why_new=the 2026-12-20 Codex review,
  // findings 1 and 2; seam=cadops withSources and resolve (onLook), the appearance step's resolutions in Replayer.runStep;
  // no_claim=matching faces by their shape.
  it("asks again for a face look picked on another file the import now reads", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    // A revision the matching cannot vouch for: the box grew (decision 55 rebinds only what it matched).
    const turned = revisedStep();
    const other = must(ops.addAsset(new TextEncoder().encode(turned))).asset;
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture" }, meta(ops, "bring the fixture in")));
    const block = r.generated!["body-1"]!;
    const topNow = () => ops.getState().steps.find((s) => s.stepId === block)!.topology!.faces.find((f) => f.normal?.[2] === 1)!;
    const top = topNow();
    const painted = () => (must(ops.appearance.list({ body: "Box" })) as { body: { faces: { face: number; appearance: { name: string } }[] } }).body.faces.map((f) => [f.face, f.appearance.name]);
    const look = must(ops.appearance.assign({ faces: [top.center], color: "#ffff00", name: "Signal" }, meta(ops, "paint the top")));
    expect(painted()).toEqual([[top.index, "Signal"]]);

    must(ops.amend(r.feature, { path: other }, meta(ops, "the supplier's new file")));
    const newTop = topNow();
    expect(newTop.index).not.toBe(top.index);
    expect(ops.getState().steps.find((s) => s.stepId === look.feature)).toMatchObject({ status: "conflict", error: expect.stringContaining(`face ${top.role} of step ${block} was picked on solid 1 of STEP file`) });
    expect(painted()).toEqual([]);
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === look.feature)!;
    expect(conflict.candidates).toContain(newTop.role);
    expect(refused(ops.resolve(conflict.conflictKey, { rebind: { step: block, role: "f99" } }, meta(ops, "no such face")), "BadParams").what).toMatch(/a face of a body/);
    must(ops.resolve(conflict.conflictKey, { rebind: { step: block, role: newTop.role } }, meta(ops, "the top, in the new file")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(painted()).toEqual([[newTop.index, "Signal"]]);

    // Back on the old file it asks again; a retract takes the look away rather than leave it on a face by number.
    must(ops.amend(r.feature, { path: asset }, meta(ops, "the old file after all")));
    const again = ops.getState().conflicts.find((c) => c.ownerStep === look.feature)!;
    must(ops.resolve(again.conflictKey, { retract: true }, meta(ops, "no look")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(ops.getState().steps.find((s) => s.stepId === look.feature)?.status).toBe("retracted");
    expect(painted()).toEqual([]);
  });

  // Value: protects=a reference to an imported face names the file it was picked on (owner, 2026-12-20: a hash for the
  // referenced file): an amend of the import to another file whose faces come in another order makes the sketch on the
  // old top face a conflict, rather than moving the pocket to whatever face now has that number, and a rebind to the
  // face meant brings it back; fails_when=the sketch follows role f-number into the new file and the pocket is cut into a
  // side, every step ok; why_new=the 2026-12-20 outside review (finding 1); seam=src/ops/sources.ts, cadops
  // withSources, Replayer.staleReference; no_claim=matching faces by their shape (the person picks again).
  it("asks again for a face picked on another file the import now reads", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    // The same solids, the box's faces listed the other way round.
    // A revision the matching cannot vouch for: the box grew (decision 55 rebinds only what it matched).
    const turned = revisedStep();
    const other = must(ops.addAsset(new TextEncoder().encode(turned))).asset;
    expect(other).not.toBe(asset);
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture" }, meta(ops, "bring the fixture in")));
    const block = r.generated!["body-1"]!;
    const topOf = () => ops.getState().steps.find((s) => s.stepId === block)!.topology!.faces.find((f) => f.normal?.[2] === 1)!.role;
    const top = topOf();
    const sketch = must(ops.sketch.create({ plane: { face: { step: block, role: top } } } as never, meta(ops, "on the box's top")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 5 } as never, meta(ops, "a pocket")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: 5, direction: "negative", operation: "cut", targets: ["Box"] } as never, meta(ops, "cut it")));
    const cut = Math.round(24000 - Math.PI * 25 * 5);
    expect(bodies(ops)).toEqual([["Box", cut], ["Peg", 2000]]);

    const moved = must(ops.amend(r.feature, { path: other }, meta(ops, "the supplier's new file")));
    expect(moved.warnings.join("\n")).toContain("open conflict");
    expect(ops.getState().steps.find((s) => s.stepId === sketch.feature)).toMatchObject({ status: "conflict", error: expect.stringContaining(`face ${top} of step ${block} was picked on solid 1 of STEP file`) });
    const newTop = topOf();
    expect(newTop).not.toBe(top);
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === sketch.feature)!;
    expect(conflict).toMatchObject({ ref: { step: block, role: top }, reason: "orphan" });
    expect(conflict.candidates).toContain(newTop);
    expect(bodies(ops)).toEqual([["Box", 30000], ["Peg", 2000]]);

    must(ops.resolve(conflict.conflictKey, { rebind: { step: block, role: newTop } }, meta(ops, "the top face, in the new file")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(bodies(ops)).toEqual([["Box", Math.round(30000 - Math.PI * 25 * 5)], ["Peg", 2000]]);

    // The face picked again was picked on the new file: back on the old one, it is asked for again, under the same key.
    must(ops.amend(r.feature, { path: asset }, meta(ops, "the old file after all")));
    expect(ops.getState().steps.find((s) => s.stepId === sketch.feature)).toMatchObject({ status: "conflict", error: expect.stringContaining(`face ${newTop} of step ${block} (picked again for face ${top} of step ${block}) was picked on`) });
    expect(ops.getState().conflicts.map((c) => c.conflictKey)).toEqual([conflict.conflictKey]);
    must(ops.resolve(conflict.conflictKey, { rebind: { step: block, role: top } }, meta(ops, "the top face, in the old file")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(bodies(ops)).toEqual([["Box", cut], ["Peg", 2000]]);
  });

  // Value: protects=a face of a later feature keeps the import's numbers (a cut names the box's top `<import>:f6`, a
  // fillet of the import keeps `f6`), so a reference to it was picked on the import's file too and asks again when the
  // import reads another; fails_when=only references naming the import step are checked, and a sketch on the cut's top
  // moves to a side face in the new file; why_new=blocking finding B of the 2026-12-20 read-only review; seam=importsBehind
  // through Replayer.roled's qualified roles and makerOf; no_claim=the faces a boolean makes itself (no import numbered them).
  it("asks again for a face of a later feature that kept the import's numbers", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    // A revision the matching cannot vouch for: the box grew (decision 55 rebinds only what it matched).
    const turned = revisedStep();
    const other = must(ops.addAsset(new TextEncoder().encode(turned))).asset;
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture" }, meta(ops, "bring the fixture in")));
    const block = r.generated!["body-1"]!;
    // A hole through the box from the XY plane: no reference to the import.
    must(ops.sketch.create({ plane: "XY" } as never, meta(ops, "on the ground")));
    must(ops.sketch.circleCenter({ center: [20, 15], radius: 3 } as never, meta(ops, "a hole")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    const hole = must(ops.solid.extrude({ distance: 50, operation: "cut", targets: ["Box"] } as never, meta(ops, "through")));
    const topOf = (step: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!.faces.find((f) => f.normal?.[2] === 1)!.role;
    const cutTop = topOf(hole.feature);
    expect(cutTop).toMatch(new RegExp(`^${block}:f[0-9]+$`, "u"));
    const sketch = must(ops.sketch.create({ plane: { face: { step: hole.feature, role: cutTop } } } as never, meta(ops, "on the cut's top")));
    must(ops.sketch.circleCenter({ center: [5, 5], radius: 2 } as never, meta(ops, "a pin")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    expect(ops.getState().steps.find((s) => s.stepId === sketch.feature)!.status).toBe("ok");

    must(ops.amend(r.feature, { path: other }, meta(ops, "the supplier's new file")));
    expect(ops.getState().steps.find((s) => s.stepId === hole.feature)!.status).toBe("ok");
    expect(ops.getState().steps.find((s) => s.stepId === sketch.feature)).toMatchObject({ status: "conflict", error: expect.stringContaining(`face ${cutTop} of step ${hole.feature} was picked on solid 1 of STEP file`) });
    const conflict = ops.getState().conflicts.find((c) => c.ownerStep === sketch.feature)!;
    expect(conflict.candidates).toContain(topOf(hole.feature));
    must(ops.resolve(conflict.conflictKey, { rebind: { step: hole.feature, role: topOf(hole.feature) } }, meta(ops, "the top, in the new file")));
    expect(ops.getState().conflicts).toEqual([]);
  });

  it("asks again for a face a fillet of the import kept by its number", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    // A revision the matching cannot vouch for: the box grew (decision 55 rebinds only what it matched).
    const turned = revisedStep();
    const other = must(ops.addAsset(new TextEncoder().encode(turned))).asset;
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture" }, meta(ops, "bring the fixture in")));
    const block = r.generated!["body-1"]!;
    const fillet = must(ops.solid.fillet({ edges: [{ step: block, index: 0 }], radius: 1 } as never, meta(ops, "round an edge")));
    const top = ops.getState().steps.find((s) => s.stepId === fillet.feature)!.topology!.faces.find((f) => f.normal?.[2] === 1)!.role;
    expect(top).toMatch(/^f[0-9]+$/u);
    const sketch = must(ops.sketch.create({ plane: { face: { step: fillet.feature, role: top } } } as never, meta(ops, "on the fillet's top")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.amend(r.feature, { path: other }, meta(ops, "the supplier's new file")));
    expect(ops.getState().steps.find((s) => s.stepId === sketch.feature)).toMatchObject({ status: "conflict", error: expect.stringContaining(`face ${top} of step ${fillet.feature} was picked on`) });
  });

  // Value: protects=an amend to body_index retracts the body it leaves out and keeps the other's step (by difference),
  // and an amend back lands it again; each reply, and a retract's, names the bodies the whole change made and removed;
  // fails_when=the amend regenerates every body, or leaves the dropped one, or a reply names only what the import's own
  // entry built (nothing); why_new=the STEP port is new (the replies: the 2026-12-20 outside review); seam=rebuildExtension,
  // retractExtension, unitBodies; no_claim=amending to another file (a new asset lands new steps where the solids' count
  // or names change).
  it("rebuilds by difference when the import is amended", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const r = must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the whole file")));
    const bodiesOf = (x: { created_bodies: readonly string[]; removed_bodies: readonly string[] }) => [x.created_bodies, x.removed_bodies];
    expect(bodiesOf(must(ops.amend(r.feature, { body_index: 0 }, meta(ops, "only the box"))))).toEqual([[], ["Peg"]]);
    expect(ops.getState().bodies.map((b) => [b.name, b.step])).toEqual([["Box", r.generated!["body-1"]]]);
    expect(bodiesOf(must(ops.amend(r.feature, { body_index: null }, meta(ops, "every body again"))))).toEqual([["Peg"], []]);
    expect(ops.getState().bodies.map((b) => b.name)).toEqual(["Box", "Peg"]);
    expect(bodiesOf(must(ops.retract(r.feature, meta(ops, "take the import away"))))).toEqual([[], ["Box", "Peg"]]);
  });

  // Value: protects=an import's component takes the file's top product data as part properties (owner, 2026-12-20): the
  // part number (PRODUCT.id), description and revision (the formation's id), so a NuoCAD export comes back with them; a
  // component.metadata.set after the import changes them and survives a reload; an amend to a file without them takes
  // the file's values away, the user's own change staying; fails_when=the properties land on the design, a part number
  // equal to the name is taken, the user's change is overwritten on replay, or an amend keeps the old file's data;
  // why_new=STEP product data (owner, 2026-12-20); seam=Replayer.importPartProperties at the file.insert_step step;
  // no_claim=an assembly's parts (they come in flat until A1).
  it("gives the import's component the file's part number, description and revision", () => {
    const src = new PilotCadOps(kernel, solver);
    box(src);
    must(src.document.metadataSet({ values: { part_number: "FX-7", description: "Welding fixture", revision: "D" } }, meta(src, "its properties")));
    const { ops, asset } = withAsset(must(src.file.exportStep({ name: "Fixture" })).data);
    const r = must(ops.execute("file.insert_step", { path: asset }, meta(ops, "bring it in")));
    const part = () => must(ops.component.metadata({ component: r.component! }));
    expect(part()).toMatchObject({ part_number: "FX-7", description: "Welding fixture", revision: "D" });
    expect(must(ops.document.metadata()).properties).toMatchObject({ part_number: null, description: null, revision: null });
    must(ops.component.metadataSet({ component: r.component!, revision: "E" }, meta(ops, "our own revision")));
    expect(part()).toMatchObject({ part_number: "FX-7", revision: "E" });
    const reloaded = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry), { assets: ops.assets });
    expect(must(reloaded.component.metadata({ component: r.component! }))).toMatchObject({ part_number: "FX-7", description: "Welding fixture", revision: "E" });
    // A file without product data: the file's values go, the revision set after the import stays.
    const plain = must(ops.addAsset(new TextEncoder().encode(twoBoxesStep("Plain")))).asset;
    must(ops.amend(r.feature, { path: plain }, meta(ops, "another file")));
    expect(part()).toMatchObject({ part_number: null, description: null, revision: "E" });
  });

  // Value: protects=an import amended to a revised file whose bodies trade places (Box and Peg listed the other way round)
  // lands, each body keeping its step and name (matched by name, decision 55); fails_when=the rebuild checks each body's new name against its own sibling,
  // which still holds it, and refuses the amend; why_new=finding 1 of the final read-only review (2026-12-20);
  // seam=amendError's file.import_body name check under rebuildExtension; no_claim=a name another import or body holds.
  it("amends an import to a file whose bodies trade names", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const src = new PilotCadOps(kernel, solver);
    box(src, { p0: [50, 0], p1: [60, 10], name: "Peg" });
    box(src);
    const swapped = must(ops.addAsset(new TextEncoder().encode(must(src.file.exportStep({ name: "Fixture" })).data))).asset;
    const r = must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the first file")));
    expect(ops.getState().bodies.map((b) => [b.name, b.step])).toEqual([["Box", r.generated!["body-1"]], ["Peg", r.generated!["body-2"]]]);
    must(ops.amend(r.feature, { path: swapped }, meta(ops, "the revised file, its bodies listed the other way round")));
    // Matched by their solid names (decision 55), each body keeps its step, so the references into it.
    expect(ops.getState().bodies.map((b) => [b.name, b.step]).sort()).toEqual([["Box", r.generated!["body-1"]], ["Peg", r.generated!["body-2"]]]);
    expect(bodies(ops).sort()).toEqual([["Box", 24000], ["Peg", 2000]]);
    expect(ops.getState().steps.every((s) => s.status === "ok")).toBe(true);
  });

  // Value: protects=an amend that moves a reference off an imported face keeps no record of that face's file, so a
  // later change of the import's file asks nothing of it; fails_when=the amend carries the step's old `sources` forward
  // (a canvas amend copies its decision) and the canvas turns into a conflict about a face it no longer uses;
  // why_new=finding 2 of the final read-only review (2026-12-20); seam=withSources on an amend; no_claim=references the
  // amend keeps (they keep their files, tested above).
  it("forgets the file of a face an amend moved off", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const turned = twoBoxesStep().replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    const other = must(ops.addAsset(new TextEncoder().encode(turned))).asset;
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture" }, meta(ops, "bring the fixture in")));
    const block = r.generated!["body-1"]!;
    const top = ops.getState().steps.find((s) => s.stepId === block)!.topology!.faces.find((f) => f.normal?.[2] === 1)!.role;
    const image = must(ops.addAsset(png(40, 20))).asset;
    const canvas = must(ops.execute("canvas.insert", { path: image, plane: { face: { step: block, role: top } }, name: "Label", width: 20 }, meta(ops, "a label on the top")));
    const logged = () => ops.entries().map((x) => x.entry).filter((e) => (e.kind === "op" || e.kind === "amend") && e.stepId === canvas.feature).at(-1)!;
    expect((logged() as { decided?: Record<string, unknown> }).decided).toHaveProperty("sources");
    must(ops.amend(canvas.feature, { plane: "XY" }, meta(ops, "on the ground instead")));
    expect((logged() as { decided?: Record<string, unknown> }).decided).not.toHaveProperty("sources");
    must(ops.amend(r.feature, { path: other }, meta(ops, "the supplier's new file")));
    expect(ops.getState().steps.find((s) => s.stepId === canvas.feature)!.status).toBe("ok");
    expect(ops.getState().conflicts).toEqual([]);
  });

  // Value: protects=an import whose STEP file was missing builds once the same file is added to the design;
  // fails_when=the body memo keeps the failed build (its key names the path, not whether the file is there) and the
  // import stays failed until the design is saved and opened again; why_new=finding 3 of the final read-only review
  // (2026-12-20); seam=the file.import_body memo key; no_claim=another file under the same name (a name is a hash).
  it("builds an import whose missing file is added back", () => {
    const step = twoBoxesStep();
    const { ops } = withAsset(step);
    const asset = must(ops.addAsset(new TextEncoder().encode(step))).asset;
    must(ops.execute("file.insert_step", { path: asset }, meta(ops, "bring it in")));
    const bare = PilotCadOps.fromEntries(kernel, solver, ops.entries().map((e) => e.entry));
    expect(bare.getState().steps.filter((s) => s.command === "file.import_body").map((s) => s.status)).toEqual(["failed", "failed"]);
    must(bare.addAsset(new TextEncoder().encode(step)));
    box(bare, { p0: [100, 0], p1: [110, 10], name: "Later" });
    expect(bare.getState().steps.filter((s) => s.command === "file.import_body").map((s) => s.status)).toEqual(["ok", "ok"]);
    expect(bodies(bare).sort()).toEqual([["Box", 24000], ["Later", 2000], ["Peg", 2000]]);
  });

  // Value: protects=the file travels with the design: a log replayed with its assets builds the same bodies, without
  // them its import bodies fail (nothing guessed), and the project's assets list the STEP file; fails_when=replay reads
  // the file from anywhere but the asset store, or a save leaves the STEP asset out; why_new=the STEP port is new;
  // seam=PilotCadOps.fromEntries with assets, Replayer.useAssets, assetNames; no_claim=the zip container's compression.
  it("replays from the asset kept with the design", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    must(ops.execute("file.insert_step", { path: asset }, meta(ops, "bring it in")));
    expect(ops.assetNames()).toEqual([asset]);
    const entries = ops.entries().map((e) => e.entry);
    const again = PilotCadOps.fromEntries(kernel, solver, entries, { assets: ops.assets });
    expect(bodies(again)).toEqual(bodies(ops));
    const bare = PilotCadOps.fromEntries(kernel, solver, entries);
    expect(bare.getState().bodies).toEqual([]);
    expect(bare.getState().steps.filter((s) => s.command === "file.import_body").map((s) => s.status)).toEqual(["failed", "failed"]);
  });

  // Value: protects=a surface body (an open sheet) goes out as a named surface model and comes back as a surface body
  // beside the solids, after them in the kernel's order, its own name kept; fails_when=the sheet is dropped, written as a
  // solid, or comes back closed; why_new=the STEP port is new; seam=writeStep's surface model, readStep's free shells;
  // no_claim=a closed shell outside a solid (made a solid on import).
  it("brings a surface body back as a surface body", () => {
    const src = new PilotCadOps(kernel, solver);
    box(src);
    must(src.sketch.create({ plane: "XY" }, meta(src, "a sketch")));
    must(src.sketch.line({ points: [[0, 40], [10, 40]] }, meta(src, "a line")));
    must(src.sketch.finish({}, meta(src, "done")));
    must(src.surface.extrude({ curves: ["l1"], distance: 5, name: "Sheet" }, meta(src, "a wall")));
    const ex = must(src.file.exportStep({ name: "Mixed" }));
    expect(ex.bodies).toEqual([{ name: "Box", solid: true }, { name: "Sheet", solid: false }]);
    const { ops, asset } = withAsset(ex.data);
    const r = must(ops.execute("file.insert_step", { path: asset }, meta(ops, "bring both in")));
    expect(r.created_bodies).toEqual(["Box", "Sheet"]);
    const sheet = ops.getState().bodies.find((b) => b.name === "Sheet")!;
    expect([sheet.measures.closed, sheet.measures.volume_mm3, Math.round(sheet.measures.area_mm2)]).toEqual([false, null, 50]);
  });

  // Value: protects=a closed shell the file did not call a solid is numbered with the solids, before the open shells,
  // whatever the order the file lists them in, so body_index and the names keep solids first; fails_when=readStep adds
  // the shells in the file's order and the open sheet listed first becomes body 1; why_new=the 2026-12-20 adversarial
  // review; seam=readStep's shell order; no_claim=how OCCT orders the solids themselves.
  it("numbers a closed shell with the solids, before an open one listed first", () => {
    const src = new PilotCadOps(kernel, solver);
    must(src.sketch.create({ plane: "XY" }, meta(src, "a sketch")));
    must(src.sketch.line({ points: [[0, 40], [10, 40]] }, meta(src, "a line")));
    must(src.sketch.finish({}, meta(src, "done")));
    must(src.surface.extrude({ curves: ["l1"], distance: 5, name: "Sheet" }, meta(src, "a wall")));
    box(src);
    const data = must(src.file.exportStep({ name: "Shells" })).data;
    // Box written as a shell (some writers leave the solid out), and the sheet listed before it.
    const brep = /#(\d+) = MANIFOLD_SOLID_BREP\('Box',(#\d+)\)/u.exec(data)!;
    const sheet = /#(\d+) = SHELL_BASED_SURFACE_MODEL\('Sheet'/u.exec(data)!;
    const shells = data
      .replace(brep[0], `#${brep[1]} = SHELL_BASED_SURFACE_MODEL('Box',(${brep[2]}))`)
      .replace(new RegExp(`#${brep[1]},#${sheet[1]}\\)`, "u"), `#${sheet[1]},#${brep[1]})`);
    expect(shells).toContain(`#${sheet[1]},#${brep[1]})`);
    const read = kernel.readStep(new TextEncoder().encode(shells), "z");
    expect(read.shapes.map((x) => [x.solid, x.entity])).toEqual([[true, Number(brep[1])], [false, Number(sheet[1])]]);
    const { ops, asset } = withAsset(shells);
    const r = must(ops.execute("file.insert_step", { path: asset }, meta(ops, "bring both in")));
    expect(r.created_bodies).toEqual(["Box", "Sheet"]);
    expect(Math.round(ops.getState().bodies.find((b) => b.name === "Box")!.measures.volume_mm3!)).toBe(24000);
  });

  // Value: protects=the reader pairs each solid with its entity by a hash of its shape, one IsPartner check per solid,
  // each body still named after its own solid; fails_when=stepEntities compares every shape the file's entities make
  // with every solid again (N(N+1)/2 calls into WASM, 2,001,000 for a 2000-solid file), or the hash misses a solid
  // the reader placed or turned and it loses its name; why_new=the final read-only review of PR #66 (quadratic name
  // matching in stepEntities); seam=ReplicadKernel.readStep's stepEntities and partnerHash, counted on the OCCT
  // prototype; no_claim=the time a read takes (measured, not tested: it depends on the machine).
  it("pairs each solid with its entity in one IsPartner check per solid", onReplicad(() => {
    const sketch = emptySketch();
    const corners = [[0, 0], [8, 0], [8, 8], [0, 8]].map((p) => addPoint(sketch, p as [number, number]).id);
    corners.forEach((p, k) => addLine(sketch, p, corners[(k + 1) % 4]!));
    const profiles = findProfiles(sketch).profiles;
    const count = 60;
    const bodies = Array.from({ length: count }, (_, k) => ({
      name: `B${k}`,
      body: kernel.extrude(profiles, { origin: [(k % 10) * 10, Math.floor(k / 10) * 10, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, { type: "distance", distance: 5, direction: "positive" }).body,
    }));
    const text = kernel.writeStep("Grid", bodies);
    const partner = vi.spyOn((getOC() as unknown as { TopoDS_Shape: { prototype: { IsPartner(x: unknown): boolean } } }).TopoDS_Shape.prototype, "IsPartner");
    let read: ReturnType<typeof kernel.readStep>;
    let checks: number;
    try {
      read = kernel.readStep(new TextEncoder().encode(text), "z");
      checks = partner.mock.calls.length;
    } finally {
      partner.mockRestore();
    }
    // Each body named after its own solid, the grid in the order it was written; one check per solid (the old loop
    // made 1830 here).
    const named = readStepText(new TextEncoder().encode(text)).named;
    expect(read.shapes.map((x) => named.get(x.entity!))).toEqual(bodies.map((b) => b.name));
    expect(checks).toBe(count);
  }));

  // Value: protects=a solid an assembly places by a transform keeps its own name: the reader's placed solid and the
  // entity's bare one hash alike; fails_when=partnerHash hashes the shape with its location, so each placed solid finds
  // no entity and takes the fallback name; why_new=the grid test's solids sit unplaced in one part; seam=none (XCAF
  // writes the assembly, file.insert_step reads it); no_claim=a reversed instance (orientation) and one part placed twice.
  it("names each solid an assembly places after its own entity", onReplicad(() => {
    // OCCT's own XCAF calls, which the kernel does not wrap: the test writes the assembly as another CAD system would.
    const o = getOC() as unknown as Record<string, any>;
    const sketch = emptySketch();
    const corners = [[0, 0], [8, 0], [8, 8], [0, 8]].map((p) => addPoint(sketch, p as [number, number]).id);
    corners.forEach((p, k) => addLine(sketch, p, corners[(k + 1) % 4]!));
    const profiles = findProfiles(sketch).profiles;
    const frame = { origin: [0, 0, 0] as [number, number, number], xDir: [1, 0, 0] as [number, number, number], yDir: [0, 1, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    // Two parts, Short (8 × 8 × 5, 320 mm³) and Tall (8 × 8 × 9, 576 mm³), each placed in the assembly by a translation.
    const parts = [["Short", 5], ["Tall", 9]] as const;
    const text = (t: string) => new o.TCollection_ExtendedString(t, true);
    const doc = new o.TDocStd_Document(text("XmlOcaf"));
    const tool = o.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
    const assembly = tool.NewShape();
    o.TDataStd_Name.Set(assembly, text("Rig"));
    parts.forEach(([name, distance], k) => {
      const solid = (kernel.extrude(profiles, frame, { type: "distance", distance, direction: "positive" }).body as unknown as { shape: { wrapped: unknown } }).shape.wrapped;
      const builder = new o.TopoDS_Builder();
      const part = new o.TopoDS_Compound();
      builder.MakeCompound(part);
      builder.Add(part, solid);
      const label = tool.AddShape(part, false, false);
      o.TDataStd_Name.Set(label, text(`${name} part`));
      o.TDataStd_Name.Set(tool.AddSubShape(label, solid), text(name));
      const move = new o.gp_Trsf();
      move.SetTranslation(new o.gp_Vec(30 * (k + 1), 15 * k, 0));
      tool.AddComponent(assembly, label, new o.TopLoc_Location(move));
    });
    tool.UpdateAssemblies();
    const file = "/nuocad-test-assembly.step";
    const writer = new o.STEPCAFControl_Writer(new o.XSControl_WorkSession(), false);
    writer.SetNameMode(true);
    o.Interface_Static.SetIVal("write.step.schema", 5);
    o.Interface_Static.SetIVal("write.stepcaf.subshapes.name", 1);
    expect(writer.Perform(doc, file, new o.Message_ProgressRange())).toBe(true);
    const step = new TextDecoder().decode(o.FS.readFile(file) as Uint8Array);
    o.FS.unlink(file);
    // The file places its parts: each solid comes back where the assembly put it, not where its part holds it.
    expect(step).toContain("NEXT_ASSEMBLY_USAGE_OCCURRENCE");
    const { ops, asset } = withAsset(step);
    must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the rig")));
    expect(bodies(ops).sort()).toEqual([["Short", 320], ["Tall", 576]]);
  }));

  // Value: protects=an import while a sketch is being edited is refused, file.import_body as Disabled and file.insert_step
  // as a whole unit, landing nothing and leaving the sketch open (the app disables Insert STEP then; an agent may still
  // call it); fails_when=the import lands its component or a body in the middle of the sketch session, or closes the
  // sketch; why_new=no test opens a sketch before an import; seam=none; no_claim=which generated step refuses first.
  it("refuses an import while a sketch is being edited, landing nothing", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch left open")));
    const before = ops.getState();
    expect(refused(ops.file.importBody({ path: asset, solid: 1 }, meta(ops, "a body mid-sketch")), "Disabled").what).toContain("a sketch is being edited");
    const r = ops.execute("file.insert_step", { path: asset }, meta(ops, "the file mid-sketch"));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.sideEffects).toBe("none");
    const after = ops.getState();
    expect([after.revision, after.steps.length, after.bodies, after.components?.length]).toEqual([before.revision, before.steps.length, [], before.components?.length]);
    expect(after.activeSketch).toBe(sketch.feature);
  });

  // Value: protects=the user's save and Open of a design with a STEP import: the runtime takes the file's bytes
  // (asset.add), the log's assets hold it, the project file keeps it, Open rebuilds the bodies, and the imported faces
  // are pickable in the view by their numbered roles; a bare log opens with a STEP-specific E_ASSET_MISSING warning and
  // no bodies; fails_when=assetNames or writeProject drop the STEP asset, Open's missing-asset check ignores STEP
  // imports, or file.import_body leaves NAMING_COMMANDS so a click on an imported face names nothing;
  // why_new=step-import tests replay through PilotCadOps.fromEntries, never through the runtime and the project file;
  // seam=none; no_claim=the browser's file picker (src/ui/stepFile.ts insertStep).
  it("saves the STEP file with the design and opens it again through the runtime", () => {
    const rt = new CadRuntime(kernel, solver);
    const added = rt.handle({ kind: "asset.add", bytes: new TextEncoder().encode(twoBoxesStep()) });
    expect(added).toMatchObject({ kind: "asset.added", ok: true, asset: { format: "step", asset: expect.stringMatching(/^assets\/[0-9a-f]{64}\.step$/) } });
    const name = added.kind === "asset.added" && added.ok ? added.asset.asset : "";
    const m = rt.handle({ kind: "mutate", mutation: { call: { op: "execute", id: "file.insert_step", params: { path: name, name: "Fixture" } }, intent: "bring the fixture in", expectedRevision: 0 } });
    expect(m).toMatchObject({ kind: "mutated", ok: true });
    const view = m.kind === "mutated" && m.ok ? m.snapshot.bodies : [];
    expect(view.map((b) => b.name)).toEqual(["Box", "Peg"]);
    // Each imported face is a reference a pick may name: its step and its number in the file.
    expect(view[0]!.faces.map((f) => f.ref?.role)).toEqual(["f1", "f2", "f3", "f4", "f5", "f6"]);
    expect(view[0]!.faces.every((f) => f.ref?.step === view[0]!.step)).toBe(true);
    const saved = rt.handle({ kind: "log" });
    if (saved.kind !== "log") throw new Error(saved.kind);
    expect(Object.keys(saved.assets)).toEqual([name]);
    // A reader of the log alone (the MCP server's log resource, at each revision) copies no asset.
    const bare0 = rt.handle({ kind: "log", assets: false });
    expect(bare0.kind === "log" && [bare0.log.includes("file.insert_step"), Object.keys(bare0.assets)]).toEqual([true, []]);
    // A library user parses the saved log with the commands the library names: the import's own command is a builder
    // step, which loadableCommands() holds and COMMAND_IDS does not.
    expect(parseLog(saved.log, loadableCommands()).ok).toBe(true);
    expect(COMMAND_IDS.has("file.insert_step")).toBe(false);
    const read = readDesignFile(writeProject({ ...newProject(saved.log), files: new Map(Object.entries(saved.assets)) }));
    if (!read.ok) throw new Error(read.what);
    expect(new TextDecoder().decode(assetsOf(read.project)[name])).toBe(twoBoxesStep());
    const opened = new CadRuntime(kernel, solver).handle({ kind: "open", log: read.project.log, assets: assetsOf(read.project) });
    expect(opened).toMatchObject({ kind: "opened", ok: true, warnings: [] });
    const reopened = opened.kind === "opened" && opened.ok ? opened.snapshot.state.bodies : [];
    expect(reopened.map((b) => [b.name, Math.round(b.measures.volume_mm3!)])).toEqual([["Box", 24000], ["Peg", 2000]]);
    const bare = new CadRuntime(kernel, solver).handle({ kind: "open", log: saved.log });
    expect(bare).toMatchObject({ kind: "opened", ok: true });
    expect(bare.kind === "opened" && bare.ok && bare.warnings.join("\n")).toContain(`E_ASSET_MISSING: asset ${name} is not in the file, so the STEP import that names it builds no bodies`);
    expect(bare.kind === "opened" && bare.ok && bare.snapshot.state.bodies).toEqual([]);
  });

  // The builder refuses a file of more bodies than a builder may generate with its own count; the two limits agree.
  it("keeps its body limit at the builders' limit", () => {
    expect(MAX_GENERATED_STEPS_IMPORT).toBe(MAX_GENERATED_STEPS);
  });
});

describe("the files references were picked on", () => {
  // Value: protects=the rules of src/ops/sources.ts: references are found at any depth (a sketch's plane, a fillet's
  // edges, a projection's links) but an {all} fillet and sketch entities are none; a reference an amend keeps keeps the
  // file it was picked on, a new one takes the current file; fails_when=an amend of the referencing step (a radius, a
  // name) silently accepts the new file, or an index pick is missed; why_new=finding 1 of the 2026-12-20 outside review;
  // seam=entityRefsIn, sourcesFor, staleSource; no_claim=the replayer's conflict, tested below through the ops.
  const a = "a".repeat(64), b = "b".repeat(64);
  const imp = (sha: string, solid = 1) => ({ command: "file.import_body", params: { path: `assets/${sha}.step`, solid } });
  const lookup = (steps: Map<string, { command: string; params: Record<string, unknown> }>, makers: Record<string, string> = {}): SourceLookup => ({ step: (id) => steps.get(id), maker: (id) => makers[id] ?? (steps.has(id) ? id : undefined) });

  it("records the file per reference and keeps it through an amend", () => {
    expect(importSource(imp(a, 2))).toBe(`${a}#2`);
    expect(importSource({ command: "solid.extrude", params: {} })).toBeNull();
    const params = { plane: { face: { step: "imp", role: "f6" } }, edges: [{ step: "imp", index: 3 }, { step: "imp", role: "f6" }], links: [{ edge: { step: "x", role: "top" } }, { sketch: "s", curve: "c1" }], all: { all: "imp" } };
    expect(entityRefsIn(params)).toEqual([{ step: "imp", role: "f6" }, { step: "imp", index: 3 }, { step: "x", role: "top" }]);
    const now = new Map<string, { command: string; params: Record<string, unknown> }>([["imp", imp(a)], ["x", { command: "solid.extrude", params: {} }]]);
    const first = sourcesFor(params, lookup(now), []);
    expect(first).toEqual([{ step: "imp", role: "f6", imports: { imp: `${a}#1` } }, { step: "imp", index: 3, imports: { imp: `${a}#1` } }]);
    // The import now reads another file: the kept reference keeps its file and is stale; a new one takes the new file.
    now.set("imp", imp(b));
    const amended = sourcesFor({ ...params, edges: [{ step: "imp", role: "f1|f2" }] }, lookup(now), first);
    expect(amended).toEqual([{ step: "imp", role: "f6", imports: { imp: `${a}#1` } }, { step: "imp", role: "f1|f2", imports: { imp: `${b}#1` } }]);
    expect(staleSource(amended, lookup(now))).toEqual({ ref: { step: "imp", role: "f6" }, was: `${a}#1`, now: `${b}#1` });
    expect(staleSource(amended.slice(1), lookup(now))).toBeNull();
    // Another solid of the same file is another source.
    now.set("imp", imp(a, 2));
    expect(staleSource(first, lookup(now))?.now).toBe(`${a}#2`);
    // An import no longer there is no change of file.
    expect(staleSource(first, lookup(new Map()))).toBeNull();
  });

  it("follows a role through the steps that kept an import's face numbers", () => {
    // A cut of the import names its kept faces `imp:f6`; a fillet after it keeps the cut's names; a fillet of the import
    // keeps `f6` unqualified, its body's maker being the import; a combine of two imports names both.
    const steps = new Map<string, { command: string; params: Record<string, unknown> }>([
      ["imp", imp(a)],
      ["imp2", imp(b, 2)],
      ["cut", { command: "solid.extrude", params: {} }],
      ["fil", { command: "solid.fillet", params: {} }],
      ["box", { command: "solid.extrude", params: {} }],
    ]);
    const look = lookup(steps, { cut: "imp", fil: "imp" });
    expect(importsBehind({ step: "cut", role: "imp:f6" }, look)).toEqual({ imp: `${a}#1` });
    expect(importsBehind({ step: "fil", role: "imp:f6|face:3" }, look)).toEqual({ imp: `${a}#1` });
    expect(importsBehind({ step: "fil", role: "f6" }, look)).toEqual({ imp: `${a}#1` });
    expect(importsBehind({ step: "fil", index: 4 }, look)).toEqual({ imp: `${a}#1` });
    expect(importsBehind({ step: "cut", role: "imp:f6|imp2:f1" }, look)).toEqual({ imp: `${a}#1`, imp2: `${b}#2` });
    // Faces no import numbered reach none: a box's own face, a tool's new face.
    expect(importsBehind({ step: "box", role: "f6" }, look)).toEqual({});
    expect(importsBehind({ step: "cut", role: "face:3" }, look)).toEqual({});
    expect(sourcesFor({ face: { step: "box", role: "top" } }, look, [])).toEqual([]);
  });

  // Value: protects=an amend that records only the files its references were picked on keeps the step's earlier
  // decision as `prior`, and a rebind's files are kept per conflict key, the latest resolution's; fails_when=a second
  // such amend makes `{sources}` the prior and the step's earlier decision (an emboss's targets) is lost, or an answer
  // without files keeps an older answer's; why_new=finding 5 and blocking finding A of the 2026-12-20 read-only review;
  // seam=DocumentLog.fold; no_claim=what the replayer does with a prior.
  it("keeps a step's decision through amends that record only files, and a resolution's files per key", () => {
    const at = { intent: "x", operationId: "", at: "2026-12-20T00:00:00Z" };
    const log = new DocumentLog();
    const src = [{ step: "imp", role: "f1", imports: { imp: `${a}#1` } }];
    let n = 0;
    const add = (e: Record<string, unknown>) => log.append({ ...at, operationId: `op${++n}`, ...e } as never);
    add({ kind: "op", stepId: "e", command: "solid.emboss", params: { depth: 1 }, decided: { targets: ["imp"] } });
    add({ kind: "amend", stepId: "e", params: { depth: 2 }, decided: { sources: src } });
    add({ kind: "amend", stepId: "e", params: { depth: 3 }, decided: { sources: src } });
    expect(log.fold().steps[0]).toMatchObject({ params: { depth: 3 }, decided: { sources: src }, prior: { targets: ["imp"] } });
    add({ kind: "resolution", conflictKey: "e:imp:f1", choice: { rebind: { step: "imp", role: "f2" } }, sources: src });
    expect(log.fold().resolutionSources?.get("e:imp:f1")).toEqual(src);
    add({ kind: "resolution", conflictKey: "e:imp:f1", choice: { rebind: { step: "x", role: "top" } } });
    expect(log.fold().resolutionSources).toBeUndefined();
    expect(refOfConflictKey("e:imp:imp:f6|face:2", "e")).toEqual({ step: "imp", role: "imp:f6|face:2" });
    expect(refOfConflictKey("e:imp:#3", "e")).toEqual({ step: "imp", index: 3 });
    expect(refOfConflictKey("ee:imp:f1", "e")).toBeNull();
  });

  it("reads back only the shape it writes", () => {
    expect(parseSources([{ step: "imp", role: "f1", imports: { imp: `${a}#1` } }, { step: "imp", role: "f1", file: `${a}#1` }, { step: 3, imports: {} }, null])).toEqual([{ step: "imp", role: "f1", imports: { imp: `${a}#1` } }]);
    expect(parseSources("x")).toEqual([]);
  });
});

describe("file.import_body", () => {
  // Value: protects=NuoCAD's own one-body step, as an agent may call it alone: the body numbered from 1, a fresh name by
  // default, a name in use and a body past the file's refused; fails_when=solid counts from 0, or a taken name lands a
  // second body of that name; why_new=the STEP port is new; seam=cadops file.importBody, paramsError; no_claim=none.
  it("brings one body of a STEP asset, by its number", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const r = must(ops.file.importBody({ path: asset, solid: 2 }, meta(ops, "the peg alone")));
    expect(r.created_bodies).toHaveLength(1);
    expect(bodies(ops)).toEqual([[r.created_bodies[0]!, 2000]]);
    must(ops.file.importBody({ path: asset, solid: 1, name: "Base" }, meta(ops, "the box, named")));
    refused(ops.file.importBody({ path: asset, solid: 1, name: "Base" }, meta(ops, "a name in use")), "BadParams");
    refused(ops.file.importBody({ path: asset, solid: 3 }, meta(ops, "past the file")), "BadParams");
    refused(ops.file.importBody({ path: asset, solid: 0 }, meta(ops, "counted from 0")), "BadParams");
    refused(ops.file.importBody({ path: asset, solid: 1, extra: true }, meta(ops, "an unknown key")), "BadParams");
    // Value: protects=an amend of the step keeps names unique too; fails_when=the amend lands and one of the two bodies of
    // that name drops out of the design; why_new=the 2026-12-20 outside review; seam=cadops amend's name check;
    // no_claim=none beyond protects.
    const base = ops.getState().bodies.find((b) => b.name === "Base")!.step;
    expect(refused(ops.amend(base, { name: r.created_bodies[0]! }, meta(ops, "the peg's name")), "BadParams").context).toMatchObject({ pointer: "/name" });
    expect(ops.getState().bodies.map((b) => b.name).sort()).toEqual(["Base", r.created_bodies[0]!].sort());
    must(ops.amend(base, { name: "Plate" }, meta(ops, "a name of its own")));
  });
});

describe("the MCP server's STEP files", () => {
  // Value: protects=an agent imports a STEP file by its path in one call: the server reads it (confined to its root),
  // puts it in the design's assets, names the import after the file, and an amend keeps the import's name; a file outside
  // the root and a file that is no STEP are refused at /params/path; fails_when=the core is handed a file path, the
  // name stays "Import", an amend renames the import after the file, or a PNG is taken as STEP; why_new=the STEP port is
  // new; seam=nuocadTools with nodeStepReader over a temp directory; no_claim=IGES.
  it("reads a STEP file by path and names the import after it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-step-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "Gear Box.step"), twoBoxesStep());
    fs.writeFileSync(path.join(dir, "note.step"), "not a STEP file");
    const ctx = toolContext(await loadCadRuntime());
    const tools = nuocadTools({ stepFiles: nodeStepReader({ root: dir }) });
    const revision = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
    const r = await callTool(tools, "execute", { id: "file.insert_step", params: { path: "Gear Box.step" }, intent: "bring the gear box in", expected_revision: await revision() }, ctx);
    expect(r.structured).toMatchObject({ created_bodies: ["Box", "Peg"] });
    const components = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { components: { name: string }[] }).components.map((c) => c.name);
    expect(await components()).toContain("Gear Box");
    const step = (r.structured as { feature: string }).feature;
    const amend = async (params: Record<string, unknown>, intent: string) => callTool(tools, "amend", { step_id: step, params, intent, expected_revision: await revision() }, ctx);
    expect((await amend({ name: "Box Set" }, "rename the import")).structured).not.toHaveProperty("error");
    // An amend to the same file by its path keeps the name the import has.
    expect((await amend({ path: "Gear Box.step", body_index: 0 }, "only the box")).structured).not.toHaveProperty("error");
    expect(await components()).toContain("Box Set");
    expect(await components()).not.toContain("Gear Box");
    // Value: protects=a path already naming a STEP asset of the design goes through unread (no file of that name is
    // looked for), and a file in a folder names the import by its last part's stem alone; fails_when=the asset pattern
    // loses `.step` and an agent's asset name is refused as a missing file, or the stem keeps the folder or cuts at the
    // first dot; why_new=the calls above name files by a bare file name only; seam=none; no_claim=Windows separators.
    const asset = `assets/${createHash("sha256").update(twoBoxesStep()).digest("hex")}.step`;
    const again = await callTool(tools, "execute", { id: "file.insert_step", params: { path: asset, body_index: 1, name: "Spare" }, intent: "the peg again, by its asset", expected_revision: await revision() }, ctx);
    expect(again.structured).toMatchObject({ created_bodies: ["Peg"] });
    // An agent's body_index may be an expression (step P1): the server passes the text through to the core.
    const byExpr = await callTool(tools, "execute", { id: "file.insert_step", params: { path: asset, body_index: "3 - 2", name: "Spare again" }, intent: "the peg by an expression", expected_revision: await revision() }, ctx);
    expect(byExpr.structured).toMatchObject({ created_bodies: ["Peg 2"] });
    fs.mkdirSync(path.join(dir, "parts"));
    fs.writeFileSync(path.join(dir, "parts", "Pin.v2.step"), twoBoxesStep());
    expect((await callTool(tools, "execute", { id: "file.insert_step", params: { path: "parts/Pin.v2.step", body_index: 0 }, intent: "a file in a folder", expected_revision: await revision() }, ctx)).structured).not.toHaveProperty("error");
    expect(await components()).toContain("Pin.v2");
    expect((await callTool(tools, "execute", { id: "file.insert_step", params: { path: "../outside.step" }, intent: "outside", expected_revision: await revision() }, ctx)).structured).toMatchObject({ error: { code: "BadParams", context: { pointer: "/params/path" } } });
    expect((await callTool(tools, "execute", { id: "file.insert_step", params: { path: "note.step" }, intent: "not STEP", expected_revision: await revision() }, ctx)).structured).toMatchObject({ error: { context: { pointer: "/params/path" } } });
    expect([...STEP_PATH_COMMANDS]).toEqual(["file.insert_step"]);
    // A bare log cannot carry the STEP file: the refusal says that, not that the design shows images (finding 7 of the
    // 2026-12-20 read-only review).
    const saved = await callTool(nuocadTools({ files: nodeFileHandlers({ root: dir }) }), "file", { id: "file.save", params: { path: "design.jsonl" } }, ctx);
    expect(saved.structured).toMatchObject({ error: { what: expect.stringContaining("the design imports STEP files, which a bare log cannot hold") } });
    expect(fs.existsSync(path.join(dir, "design.jsonl"))).toBe(false);
    // Value: protects=a refused import lets go of the file it put in the design's assets (up to 256 MiB each), while a
    // file a step names stays; fails_when=refused files pile up in the runtime's memory until the design closes;
    // why_new=the 2026-12-20 outside review (finding 16); seam=the MCP tools' dropAssets over the runtime's asset.drop;
    // no_claim=the app's Insert STEP (the same request, src/ui/stepFile.ts).
    const other = twoBoxesStep("Other");
    fs.writeFileSync(path.join(dir, "Other.step"), other);
    const otherAsset = `assets/${createHash("sha256").update(other).digest("hex")}.step`;
    expect((await callTool(tools, "execute", { id: "file.insert_step", params: { path: "Other.step", body_index: 9 }, intent: "past the file's bodies", expected_revision: await revision() }, ctx)).structured).toMatchObject({ error: { code: "BadParams" } });
    expect(await ctx.request({ kind: "asset", name: otherAsset })).toMatchObject({ kind: "asset", ok: false });
    expect(await ctx.request({ kind: "asset", name: asset })).toMatchObject({ kind: "asset", ok: true });
  });
});

describe("an agent and the app sharing one runtime", () => {
  // Value: protects=an agent's refused call lets go only of its own add: a STEP file the app put in the same runtime
  // and has not yet imported stays, so the app's import lands; fails_when=the MCP server's dropAssets takes the app's
  // file and its file.insert_step finds no STEP file; why_new=the final read-only review of PR #66 (two clients can drop
  // each other's asset); seam=withImageAsset's added asset over the runtime's asset.add and asset.drop; no_claim=the
  // app's Insert STEP itself (src/ui/stepFile.ts, the same requests).
  it("keeps the app's file when the agent's call with the same file is refused", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-shared-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const step = twoBoxesStep();
    fs.writeFileSync(path.join(dir, "Shared.step"), step);
    const ctx = toolContext(await loadCadRuntime());
    const tools = nuocadTools({ stepFiles: nodeStepReader({ root: dir }) });
    const revision = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
    // The app puts the file in, as Insert STEP does, and has not yet sent its import.
    const app = await ctx.request({ kind: "asset.add", bytes: new TextEncoder().encode(step) });
    expect(app).toMatchObject({ kind: "asset.added", ok: true });
    const asset = (app as { asset: { asset: string } }).asset.asset;
    // The agent imports the same file asking for a body it does not have: refused, and it lets go of its own add.
    const agent = await callTool(tools, "execute", { id: "file.insert_step", params: { path: "Shared.step", body_index: 9 }, intent: "a body past the file's", expected_revision: await revision() }, ctx);
    expect(agent.structured).toMatchObject({ error: { code: "BadParams" } });
    expect(await ctx.request({ kind: "asset", name: asset })).toMatchObject({ kind: "asset", ok: true });
    const landed = await callTool(tools, "execute", { id: "file.insert_step", params: { path: asset, name: "Shared" }, intent: "the app's import", expected_revision: await revision() }, ctx);
    expect(landed.structured).toMatchObject({ created_bodies: ["Box", "Peg"] });
  });

  // Value: protects=a client that disconnects mid-call (an agent's port closed between its asset.add and its step or
  // asset.drop) leaves no add counted, so the files it added do not count toward what later adds may take; a file its
  // step names stays; fails_when=CadRuntime.disconnect forgets the session but not its adds, and the app's later imports
  // are refused as if the gone agent's file would be saved; why_new=the ship review of this branch (Red Team, pass 2);
  // seam=none (the runtime's asset.add, asset.drop and disconnect); no_claim=a connected client that never names or
  // lets go of a file (it counts until the design closes).
  it("lets go of a disconnected client's adds", () => {
    const rt = new CadRuntime(kernel, solver);
    const agent = rt.connect();
    const [gone, named] = ["Gone", "Named"].map((n) => new TextEncoder().encode(twoBoxesStep(n)));
    // The app's requests come without a session (the runtime's primary one).
    const added = (bytes: Uint8Array, session?: RuntimeSession) => (rt.handle({ kind: "asset.add", bytes }, session) as { asset: { asset: string } }).asset.asset;
    const a = added(gone!, agent);
    const b = added(named!, agent);
    must(rt.ops.execute("file.insert_step", { path: b }, meta(rt.ops, "the agent's import")));
    // The app adds the same file the agent did; then the agent's port closes before its step.
    expect(added(gone!)).toBe(a);
    rt.disconnect(agent);
    expect([rt.ops.assets.has(a), rt.ops.assets.has(b)]).toEqual([true, true]);
    // The app's call is refused and it lets go: its was the only add left, so the file goes; the named one stays.
    expect(rt.handle({ kind: "asset.drop", name: a })).toEqual({ kind: "asset.dropped", dropped: true });
    expect([rt.ops.assets.has(a), rt.ops.assets.has(b)]).toEqual([false, true]);
  });

  // Value: protects=a client lets go only of its own adds in the open design: an agent whose call is refused after
  // Open or New took its design away does not take the file the app has just added to the new one; fails_when=asset.drop
  // releases a count the dropping client does not hold, the file goes, and the app's step finds no asset; why_new=the
  // ship review of this branch (adversarial pass); seam=none (the runtime's asset.add, new and asset.drop);
  // no_claim=two adds of one client (counted once each, as above).
  it("lets a client drop only its own add of a file in the open design", () => {
    const rt = new CadRuntime(kernel, solver);
    const agent = rt.connect();
    const bytes = new TextEncoder().encode(twoBoxesStep());
    const add = (session?: RuntimeSession) => (rt.handle({ kind: "asset.add", bytes }, session) as { asset: { asset: string } }).asset.asset;
    const x = add(agent);
    expect(rt.handle({ kind: "new" })).toMatchObject({ kind: "snapshot" });
    expect(add()).toBe(x); // the app, in the new design
    expect(rt.handle({ kind: "asset.drop", name: x }, agent)).toEqual({ kind: "asset.dropped", dropped: false });
    expect(rt.ops.assets.has(x)).toBe(true);
    // The agent's disconnect leaves it too; the app's own drop lets it go.
    rt.disconnect(agent);
    expect(rt.ops.assets.has(x)).toBe(true);
    expect(rt.handle({ kind: "asset.drop", name: x })).toEqual({ kind: "asset.dropped", dropped: true });
  });

  // Value: protects=a refused batch that put one file in twice (two steps naming it) lets go of both adds, so the file
  // leaves the runtime; fails_when=the batch lets go of each name once (its list deduplicated) and the counted second add
  // keeps a refused file of up to 256 MiB until the design closes; why_new=the other tests add a file once per call;
  // seam=none (the batch tool over the runtime's asset.add and asset.drop); no_claim=a batch whose steps land.
  it("lets go of every add a refused batch made of one file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-batch-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const step = twoBoxesStep("Twice");
    fs.writeFileSync(path.join(dir, "Twice.step"), step);
    const asset = `assets/${createHash("sha256").update(step).digest("hex")}.step`;
    const ctx = toolContext(await loadCadRuntime());
    const tools = nuocadTools({ stepFiles: nodeStepReader({ root: dir }) });
    const revision = ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
    const steps = [
      { id: "file.insert_step", params: { path: "Twice.step", name: "First" } },
      { id: "file.insert_step", params: { path: "Twice.step", body_index: 9, name: "Second" } },
    ];
    const r = await callTool(tools, "batch", { steps, intent: "the file twice, the second past its bodies", expected_revision: revision }, ctx);
    expect(r.structured).toMatchObject({ error: { code: "BadParams" } });
    expect(((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision).toBe(revision);
    expect(await ctx.request({ kind: "asset", name: asset })).toMatchObject({ kind: "asset", ok: false });
  });
});

describe("the MCP server's confined reads", () => {
  // Value: protects=a file the server reads is read through one descriptor, inside its root, at most the cap: a link
  // out of the root, a directory, a FIFO (which must not hold the server) and a file past the cap are refused, a file
  // inside comes back whole; fails_when=the server stats a path and opens it by name again, follows a link swapped in,
  // blocks on a FIFO, or reads a file past the cap into memory; why_new=the 2026-12-20 outside review (finding 7);
  // seam=readConfined; no_claim=the swap between the check and the open itself (a race no test can time; the device and
  // inode check covers it).
  it("reads a file inside the root through one descriptor, at most the cap", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-read-")));
    const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-out-")));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }), () => fs.rmSync(out, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "a.step"), "ISO-10303-21;");
    fs.writeFileSync(path.join(out, "secret.step"), "outside");
    fs.symlinkSync(path.join(out, "secret.step"), path.join(dir, "link.step"));
    fs.mkdirSync(path.join(dir, "folder"));
    execFileSync("mkfifo", [path.join(dir, "pipe.step")]);
    const read = readConfined(dir, "a.step", 100);
    expect("bytes" in read && new TextDecoder().decode(read.bytes)).toBe("ISO-10303-21;");
    expect(readConfined(dir, "link.step", 100)).toMatchObject({ refused: expect.stringContaining("outside") });
    expect(readConfined(dir, "folder", 100)).toEqual({ refused: "it is not a file" });
    expect(readConfined(dir, "pipe.step", 100)).toEqual({ refused: "it is not a file" });
    expect(readConfined(dir, "a.step", 5)).toEqual({ refused: "too large", size: 13 });
    expect(readConfined(dir, "missing.step", 5)).toEqual({ refused: "no such file" });
  });
});

describe("a builder step's declared reply", () => {
  // Value: protects=describe_command states what file.insert_step (and any step that lands others) answers: the
  // OpResult keys an agent relies on, others allowed, and a real reply passes it; an extension that declares the empty
  // object({}) gets the same; fails_when=the declared result is a closed empty object a schema-checking client refuses
  // every reply against; why_new=the 2026-12-20 outside review (finding 17); seam=BUILDER_RESULT, defineCommand,
  // openObject; no_claim=the shape of keys left open.
  it("declares the reply a builder step gives", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    const reply = must(ops.execute("file.insert_step", { path: asset }, meta(ops, "the file")));
    const declared = REGISTRY.get("file.insert_step")!.result;
    expect(validate("file.insert_step", declared, JSON.parse(JSON.stringify(reply)))).toBeNull();
    expect(declared.json()).toMatchObject({ additionalProperties: true, required: expect.arrayContaining(["feature", "created_bodies"]) });
    expect(validate("file.insert_step", declared, { feature: 1 })).toMatchObject({ code: "BadParams" });
    const ext = defineCommand({ id: "test.builder/empty", effects: "mutating", summary: "a builder", params: object({}), result: object({}), build: () => [] });
    expect(ext.result).toBe(BUILDER_RESULT);
    const read = defineCommand({ id: "test.read/empty", effects: "read", summary: "a read", params: object({}), result: object({}), run: () => ({ ok: true, value: {} }) } as never);
    expect((read as { result: unknown }).result).not.toBe(BUILDER_RESULT);
  });
});

describe("asset.drop", () => {
  // Value: protects=an asset goes only when no log entry names it: one an undone import names stays, so redo finds it;
  // fails_when=a drop after an undo loses the file and redo builds nothing; why_new=asset.drop is new (finding 16);
  // seam=PilotCadOps.dropAsset; no_claim=none beyond protects.
  it("keeps an asset an undone step names", () => {
    const { ops, asset } = withAsset(twoBoxesStep());
    must(ops.execute("file.insert_step", { path: asset }, meta(ops, "bring it in")));
    must(ops.undo(meta(ops, "take it back")));
    expect(ops.dropAsset(asset)).toBe(false);
    must(ops.redo(meta(ops, "and again")));
    expect(bodies(ops)).toEqual([["Box", 24000], ["Peg", 2000]]);
    const spare = must(ops.addAsset(new TextEncoder().encode(twoBoxesStep("Spare")))).asset;
    expect(ops.dropAsset(spare)).toBe(true);
    expect(ops.dropAsset(spare)).toBe(false);
  });

  // Value: protects=two clients of one runtime (the app and an agent) that add the same file each let go of their own
  // add only: the file stays until both have, whichever added first; fails_when=one client's refused call drops the
  // file the other added and has not yet named, whose file.insert_step then finds no STEP file; why_new=the final
  // read-only review of PR #66 (two clients can drop each other's asset); seam=AssetStore.add and release through
  // PilotCadOps.dropAsset; no_claim=an add whose caller neither names the asset nor lets it go (it stays, unsaved, until
  // the design closes).
  it("keeps a file another client added until that client lets go too", () => {
    const ops = new PilotCadOps(kernel, solver);
    const bytes = new TextEncoder().encode(twoBoxesStep());
    const agent = must(ops.addAsset(bytes)).asset;
    const app = must(ops.addAsset(bytes)).asset;
    expect(app).toBe(agent);
    // The agent's call was refused and it lets go: the app's import still finds the file.
    expect(ops.dropAsset(agent)).toBe(false);
    expect(ops.assets.has(app)).toBe(true);
    expect(must(ops.execute("file.insert_step", { path: app }, meta(ops, "the app's import"))).created_bodies).toEqual(["Box", "Peg"]);
    // Both clients refused: the file goes with the second let-go, not the first.
    const other = new TextEncoder().encode(twoBoxesStep("Other"));
    const spare = must(ops.addAsset(other)).asset;
    must(ops.addAsset(other));
    expect(ops.dropAsset(spare)).toBe(false);
    expect(ops.dropAsset(spare)).toBe(true);
    expect(ops.assets.has(spare)).toBe(false);
    // The app's import lands first, then the agent's call is refused: the file its step names stays.
    const third = new TextEncoder().encode(twoBoxesStep("Third"));
    const named = must(ops.addAsset(third)).asset;
    must(ops.addAsset(third));
    must(ops.execute("file.insert_step", { path: named }, meta(ops, "the app's second import")));
    expect(ops.dropAsset(named)).toBe(false);
    expect(ops.assets.has(named)).toBe(true);
  });

  // Value: protects=files added for steps not yet landed (a batch's earlier steps, another client's call) count toward
  // what a save will write, so two adds that each fit but together do not are not both taken; fails_when=add counts only
  // the files the log names, a batch of two large imports lands, and every later save refuses the design; why_new=the
  // ship review of this branch (Red Team); seam=AssetStore.saveRefusal with the add counts; no_claim=an add whose
  // caller neither names the asset nor lets it go, which counts until the design closes.
  it("counts the files other adds hold for steps not yet landed", () => {
    const [a, b] = ["A", "B"].map((n) => new TextEncoder().encode(twoBoxesStep(n)));
    const ops = new PilotCadOps(kernel, solver, { assets: new AssetStore({ total: Math.round(a!.length * 1.5), file: MAX_PART_BYTES }) });
    const first = must(ops.addAsset(a!)).asset;
    expect(ops.addAsset(b!)).toMatchObject({ ok: false, error: { what: expect.stringContaining("with this file") } });
    // Once the first add is let go, the second file fits.
    expect(ops.dropAsset(first)).toBe(true);
    must(ops.addAsset(b!));
  });

  // Value: protects=asset.add and Save check one bound: a file is refused exactly when a save of the design with it
  // would be (the log counted; images stored as they are, STEP files deflated as the zip deflates them), so no import is
  // taken that every later save refuses, and none refused that a save would write; fails_when=add counts the raw STEP
  // bytes against the file's bound (refusing what deflates to fit), or leaves out the zip's bound and the log (taking
  // images a save then refuses); why_new=the final read-only review of PR #66 (asset.add checks a different bound than
  // save does); seam=AssetStore.saveRefusal with container.ts partsRefusal and fileRefusal; no_claim=session tracks,
  // evidence and voice notes, which the runtime does not hold (a save may still refuse a design they take past it).
  it("refuses a file exactly when a save of the design with it would be refused", () => {
    const step = new TextEncoder().encode(twoBoxesStep("A"));
    // The project file may be one and a half STEP files: three STEP files deflate to well under it.
    const bounds: ProjectBounds = { total: step.length * 20, file: Math.round(step.length * 1.5) };
    const ops = new PilotCadOps(kernel, solver, { assets: new AssetStore(bounds) });
    // What a save writes now, with `extra` beside the files the log names: whether it writes it, and how many bytes.
    const save = (extra?: readonly [string, Uint8Array]): number | null => {
      const files = ops.assets.pick(ops.assetNames());
      if (extra) files.set(extra[0], extra[1]);
      try {
        return writeProject({ ...newProject(serializeLog(ops.entries(), new Date(0).toISOString())), files }, bounds).length;
      } catch (e) {
        if (e instanceof ProjectBoundsError) return null;
        throw e;
      }
    };
    for (const name of ["A", "B", "C"]) {
      const a = must(ops.addAsset(new TextEncoder().encode(twoBoxesStep(name)))).asset;
      must(ops.execute("file.insert_step", { path: a, name }, meta(ops, `the file ${name}`)));
    }
    expect(ops.assetNames().reduce((sum, n) => sum + ops.assets.get(n)!.length, 0)).toBeGreaterThan(bounds.file);
    expect(save()).not.toBeNull();
    // Images are stored as they are: each adds its bytes to the file, until the next would take it past its bound. Each
    // answer is a save's of the design as it is when the image is added.
    let refusal: ReturnType<PilotCadOps["addAsset"]> | null = null;
    for (let k = 0; k < 10 && !refusal; k++) {
      const image = noisyPng(Math.round(step.length * 0.2), k);
      const name = `assets/${createHash("sha256").update(image).digest("hex")}.png`;
      const saved = save([name, image]);
      const added = ops.addAsset(image);
      expect(added.ok, `image ${k}: a save writes ${saved ?? "nothing"}, the file's bound is ${bounds.file}`).toBe(saved !== null);
      if (!added.ok) refusal = added;
      else must(ops.execute("canvas.insert", { path: added.value.asset, plane: "XY" }, meta(ops, `image ${k}`)));
    }
    expect(refusal).toMatchObject({ ok: false, error: { code: "BadParams", what: expect.stringContaining("the project file would be at least") } });
    // To the byte: an image that fills the file to its bound is taken, one a byte larger is refused. An image's part
    // takes its bytes and its name twice with 76 bytes of headers.
    const room = bounds.file - save()! - (76 + 2 * "assets/".length + 2 * (64 + ".png".length));
    const head = png(16, 16).length;
    expect(ops.addAsset(noisyPng(room - head + 1, 100)).ok).toBe(false);
    const fits = noisyPng(room - head, 101);
    expect(save([`assets/${createHash("sha256").update(fits).digest("hex")}.png`, fits])).toBe(bounds.file);
    expect(ops.addAsset(fits).ok).toBe(true);
  });

  // Value: protects=a STEP file that does not compress is refused exactly when a save would refuse it, the quick
  // estimate that skips the deflate never under the bytes fflate writes; fails_when=the estimate assumes 65,535-byte
  // stored blocks (fflate ends a block after about 7,000 literals, 5 bytes each) and a file one save refuses is taken;
  // why_new=the ship coverage audit of this branch found it; the test above adds images, which are stored;
  // seam=AssetStore bounds; no_claim=session tracks and notes, which the runtime does not hold.
  it("refuses a STEP file that does not compress exactly when a save would", () => {
    const head = new TextEncoder().encode("ISO-10303-21;\n");
    const step = new Uint8Array(head.length + 1_000_000);
    step.set(head);
    let x = 12345;
    for (let i = head.length; i < step.length; i++) {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      step[i] = x >>> 24;
    }
    const name = `assets/${createHash("sha256").update(step).digest("hex")}.step`;
    const log = serializeLog([], new Date(0).toISOString());
    // What a save of an empty design holding the file writes.
    const saved = writeProject({ ...newProject(log), files: new Map([[name, step]]) }).length;
    for (const file of [saved - 1, saved]) {
      const ops = new PilotCadOps(kernel, solver, { assets: new AssetStore({ total: MAX_PART_BYTES, file }) });
      expect(ops.addAsset(step).ok, `the file's bound is ${file}, a save writes ${saved}`).toBe(file >= saved);
    }
  });

  // Value: protects=a design never takes on more files than its project file can hold: the files its log names (an
  // import amended away included) and the new one are counted, a file refused is not kept, and one already kept costs
  // nothing again; fails_when=repeated large imports leave a design no save can write, its error advising a retract that
  // frees nothing; why_new=finding 4 of the 2026-12-20 read-only review; seam=AssetStore.add's kept bound through
  // PilotCadOps.addAsset; no_claim=the real 512 MiB bound, given smaller here.
  it("refuses a file that would take the kept files past what a project holds", () => {
    const files = ["A", "B", "C"].map((n) => new TextEncoder().encode(twoBoxesStep(n)));
    const ops = new PilotCadOps(kernel, solver, { assets: new AssetStore({ total: Math.round(files[0]!.length * 2.5), file: MAX_PART_BYTES }) });
    const a = must(ops.addAsset(files[0]!)).asset;
    const r = must(ops.execute("file.insert_step", { path: a }, meta(ops, "the first file")));
    const b = must(ops.addAsset(files[1]!)).asset;
    must(ops.amend(r.feature, { path: b }, meta(ops, "the second file")));
    expect(ops.assetNames()).toEqual([a, b].sort());
    const refusal = ops.addAsset(files[2]!);
    expect(refusal).toMatchObject({ ok: false, error: { code: "BadParams", what: expect.stringContaining("imports undone, deleted or amended to another file included") } });
    expect(ops.assets.has(`assets/${createHash("sha256").update(files[2]!).digest("hex")}.step`)).toBe(false);
    expect(must(ops.addAsset(files[0]!)).asset).toBe(a);
  });
});
