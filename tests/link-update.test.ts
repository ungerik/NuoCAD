// Linked STEP files (step A3a, "Linked files (A3)" of docs/plans/2026-11-18-extensions-mesh-assemblies.md, decisions 54
// to 57): file.insert_step's `link`, component.links, component.apply_link_update's matching of a changed file (parts,
// placements, bodies and faces, decision 55) and its report (decision 56), and component.break_link. Upstream
// solidcraft crates/engine/src/cmd/component_link.rs at b01cd9515700 binds a linked face by its place in the file; the
// matching is NuoCAD's own.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { linkHandlers, nodeLinkFiles, nodeStepReader } from "../src/lib/mcp-server.js";
import { PilotCadOps, type OpResult } from "../src/ops/cadops.js";
import { mapRole } from "../src/ops/linkUpdate.js";
import { matchFaces, type FaceDesc } from "../src/ops/linkMatch.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

/** A design exported as a STEP file at a fixed time, so the same design gives the same bytes. */
function stepOf(build: (ops: PilotCadOps) => void, product = "Fixture"): string {
  const src = new PilotCadOps(kernel, solver, { now: () => Date.UTC(2026, 11, 20, 9, 48, 18) });
  build(src);
  return must(src.file.exportStep({ name: product })).data;
}

/** Box (40 × 30 × 20) and Peg (10 × 10 × 20). */
const twoBoxes = (ops: PilotCadOps) => {
  box(ops);
  box(ops, { p0: [50, 0], p1: [60, 10], name: "Peg" });
};

/** Box with a hole through it at (x, 15), 6 mm across. */
const holed = (x: number) => (ops: PilotCadOps) => {
  box(ops);
  must(ops.sketch.create({ plane: "XY" }, meta(ops, "the hole's sketch")));
  must(ops.sketch.circleCenter({ center: [x, 15], radius: 3 } as never, meta(ops, "the hole")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 20, operation: "cut", targets: ["Box"] } as never, meta(ops, "through")));
};

const LINK = { file: "/parts/fixture.step" };

/** A BadParams refusal at `pointer`, nothing changed. */
function refusedAt(r: Parameters<typeof refused>[0], pointer: string): void {
  expect(refused(r, "BadParams").what).toContain(`${pointer} must be`);
}

/** A design with `first` imported as a link, and the asset of `second` added. */
function linked(first: string, second: string) {
  const ops = new PilotCadOps(kernel, solver);
  const asset = must(ops.addAsset(new TextEncoder().encode(first))).asset;
  const other = must(ops.addAsset(new TextEncoder().encode(second))).asset;
  const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture", link: LINK }, meta(ops, "bring the fixture in, linked")));
  return { ops, asset, other, r };
}

const bodies = (ops: PilotCadOps) => ops.getState().bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3!)]);
const topOf = (ops: PilotCadOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!.faces.find((f) => f.normal?.[2] === 1)!.role;

/** A pocket cut into the top face of the import's body `block`. */
function pocket(ops: PilotCadOps, r: OpResult, block: string): string {
  must(ops.execute("component.activate", { component: r.component }, meta(ops, "work in the import")));
  const sketch = must(ops.sketch.create({ plane: { face: { step: block, role: topOf(ops, block) } } } as never, meta(ops, "on the box's top")));
  must(ops.sketch.circleCenter({ center: [10, 8], radius: 2 } as never, meta(ops, "a pocket")));
  must(ops.sketch.finish({}, meta(ops, "done")));
  must(ops.solid.extrude({ distance: 5, direction: "negative", operation: "cut", targets: ["Box"] } as never, meta(ops, "cut it")));
  return sketch.feature;
}

describe("file.insert_step link", () => {
  // Value: protects=a link is a record a host wrote, kept as a value of the import step; `link: true` that reached the
  // core unrecorded is refused (no host turned it into a file); component.links lists each linked import with its copy;
  // fails_when=true is taken and nothing records the file, or a linked import is missing from component.links.
  it("keeps the record a host wrote and lists it", () => {
    const ops = new PilotCadOps(kernel, solver);
    const asset = must(ops.addAsset(new TextEncoder().encode(stepOf(twoBoxes)))).asset;
    refusedAt(ops.execute("file.insert_step", { path: asset, link: true }, meta(ops, "linked")), "/link");
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture", link: { ...LINK, relative: "fixture.step" } }, meta(ops, "linked")));
    expect(must(ops.read("component.links", {}))).toEqual({ links: [{ component: r.component, name: "Fixture", step: r.feature, path: asset, file: LINK.file, relative: "fixture.step", importer: { format: "step" } }] });
  });
});

describe("component.apply_link_update", () => {
  // Value: protects=decision 55's exact tier: a file that only lists its faces in another order keeps every reference
  // into it, so the pocket stays in the top face and nothing asks again, and one undo takes the update back;
  // fails_when=the update leaves the pocket's sketch a conflict (X2's behaviour) or cuts it into a side face.
  it("follows a file that reorders its faces", () => {
    const first = stepOf(twoBoxes);
    const turned = first.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    const { ops, other, r } = linked(first, turned);
    const block = r.generated!["body-1"]!;
    const top = topOf(ops, block);
    pocket(ops, r, block);
    const cut = bodies(ops);
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other, link: LINK }] }, meta(ops, "the supplier's new file")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(bodies(ops)).toEqual(cut);
    expect(topOf(ops, block)).not.toBe(top);
    const report = u.link_update!.report[0]!;
    expect(report).toMatchObject({ component: r.component, step: r.feature, file: LINK.file, conflicts: [], moved_refs: [] });
    expect([...report.bodies.kept].sort()).toEqual(["Box", "Peg"]);
    expect(report.faces).toMatchObject({ moved: 0, new: 0, gone: 0 });
    // One undo restores the import and its rebinds.
    must(ops.undo(meta(ops, "back")));
    expect(topOf(ops, block)).toBe(top);
    expect(ops.getState().conflicts).toEqual([]);
  });

  // Value: protects=decision 55's moved tier: a revision whose hole moved a little moves the top face's centroid, which
  // matches within tolerance; the sketch on it is rebound with match "moved" and reported in moved_refs;
  // fails_when=the top face is not found (a conflict) or it is rebound silently without the report naming it.
  it("rebinds to a face that moved a little and says so", () => {
    const { ops, other, r } = linked(stepOf(holed(20)), stepOf(holed(20.5)));
    const block = r.generated!["body-1"]!;
    const sketch = pocket(ops, r, block);
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other }] }, meta(ops, "the hole moved")));
    expect(ops.getState().conflicts).toEqual([]);
    const report = u.link_update!.report[0]!;
    expect(report.bodies.kept).toEqual(["Box"]);
    expect(report.faces.moved).toBeGreaterThan(0);
    expect(report.moved_refs.map((m) => m.step)).toEqual([sketch]);
    const entry = ops.entries().map((e) => e.entry).filter((e) => e.kind === "resolution").at(-1) as { match?: string };
    expect(entry.match).toBe("moved");
  });

  // Value: protects=bodies match by the file's solid names first: a file that lists its solids the other way round keeps
  // each body's step id (so the references into it); fails_when=bodies are matched by place and Box takes Peg's step.
  it("keeps each body's step when the file lists its solids in another order", () => {
    const { ops, other, r } = linked(stepOf(twoBoxes), stepOf((o) => {
      box(o, { p0: [50, 0], p1: [60, 10], name: "Peg" });
      box(o);
    }));
    const steps = { ...r.generated };
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other }] }, meta(ops, "reordered")));
    const byName = new Map(ops.getState().bodies.map((b) => [b.name, b.step]));
    expect(byName.get("Box")).toBe(steps["body-1"]);
    expect(byName.get("Peg")).toBe(steps["body-2"]);
    expect({ ...u.link_update!.report[0]!.bodies, kept: [...u.link_update!.report[0]!.bodies.kept].sort() }).toEqual({ kept: ["Box", "Peg"], new: [], gone: [] });
  });

  // Value: protects=the update refuses what is not an import or not an asset before writing anything;
  // fails_when=a typo'd step lands a half update.
  it("refuses a step that is no import, and a path that is no asset", () => {
    const { ops, other, r } = linked(stepOf(twoBoxes), stepOf(holed(20)));
    const at = ops.getState().revision;
    refusedAt(ops.execute("component.apply_link_update", { updates: [{ step: "nope", path: other }] }, meta(ops, "x")), "/updates/0/step");
    refusedAt(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: "assets/0000.step" }] }, meta(ops, "x")), "/updates/0/path");
    refusedAt(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other }, { step: r.feature, path: other }] }, meta(ops, "x")), "/updates/1/step");
    expect(ops.getState().revision).toBe(at);
  });
});

describe("component.apply_link_update of a clearance on imported faces", () => {
  /** A clearance from the import's Box, by its face toward Peg, to Peg: 10 mm apart, at least 4. */
  const clearance = (ops: PilotCadOps, block: string) => {
    const side = ops.getState().steps.find((s) => s.stepId === block)!.topology!.faces.find((f) => f.normal?.[0] === 1)!.role;
    return must(ops.requirement.clearance({ prose: "the box clears the peg", a: "Box", b: "Peg", min_mm: 4, a_faces: [{ step: block, role: side }] }, meta(ops, "keep them apart"))).requirement!;
  };
  const verdict = (ops: PilotCadOps, step: string) => (must(ops.requirement.list({})) as { requirements: { step: string; status: string; nominal_mm: number | null; why: string | null }[] }).requirements.find((v) => v.step === step)!;

  // Value: protects=a requirement has no resolutions, so the update amends a clearance whose faces it matched (and
  // records the new file), and one face it could not match leaves the requirement a conflict the report names, never a
  // gap measured from whatever face holds the old role now; fails_when=the clearance measures another face of the new
  // file silently (passing or failing on the wrong face), or a matched one is left a conflict.
  it("moves a clearance's faces it matched and leaves the others a conflict", () => {
    const first = stepOf(twoBoxes);
    const turned = first.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    const wider = stepOf((ops) => {
      box(ops, { p1: [45, 30] });
      box(ops, { p0: [50, 0], p1: [60, 10], name: "Peg" });
    });
    const { ops, other, r } = linked(first, turned);
    const block = r.generated!["body-1"]!;
    const req = clearance(ops, block);
    expect(req).toMatchObject({ status: "pass", nominal_mm: 10 });
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other, link: LINK }] }, meta(ops, "the supplier's new file")));
    expect(u.link_update!.report[0]!.conflicts).toEqual([]);
    expect(verdict(ops, req.step)).toMatchObject({ status: "pass", nominal_mm: 10 });
    // The box grew toward the peg by 5 mm: its side face is another face now, which the matching does not pass off as
    // the one picked.
    const grown = must(ops.addAsset(new TextEncoder().encode(wider))).asset;
    const v = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: grown, link: LINK }] }, meta(ops, "the box grew")));
    expect(v.link_update!.report[0]!.conflicts).toContain(req.step);
    expect(verdict(ops, req.step)).toMatchObject({ status: "conflict" });
    expect(verdict(ops, req.step).why).toContain("pick the face again");
    // Picking it again ends the conflict: the amend records the file the face is picked on now. Other faces are a change
    // the requirement's history keeps, with why (upstream's rule for a_faces).
    const side = ops.getState().steps.find((s) => s.stepId === block)!.topology!.faces.find((f) => f.normal?.[0] === 1)!.role;
    must(ops.amend(req.step, { a_faces: [{ step: block, role: side }], weaken: { reason: "the supplier's box grew toward the peg" } }, meta(ops, "the box's side again")));
    expect(verdict(ops, req.step)).toMatchObject({ status: "pass", nominal_mm: 5 });
  });
});

describe("component.apply_link_update of an assembly", () => {
  /** A box `name` of `size` on XY. */
  const block = (ops: PilotCadOps, name: string, size: [number, number, number]) => {
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [size[0], size[1]] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: size[2], name }, meta(ops, "the box")));
  };
  /** Base (the design's own) and a part Bracket (Block) placed twice; `pin` adds a part Pin placed once, before the
   *  bracket, so the file numbers every entity after it anew. */
  const assembly = (pin: boolean) => (ops: PilotCadOps) => {
    block(ops, "Base", [40, 40, 2]);
    if (pin) {
      must(ops.component.create({ name: "Pin", transform: [1, 0, 0, 30, 0, 1, 0, 30, 0, 0, 1, 2] }, meta(ops, "the pin part")));
      block(ops, "Peg", [2, 2, 8]);
      must(ops.component.activateParent({}, meta(ops, "back")));
    }
    must(ops.component.create({ name: "Bracket", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 2] }, meta(ops, "the bracket part")));
    block(ops, "Block", [20, 10, 5]);
    must(ops.component.activateParent({}, meta(ops, "back")));
    must(ops.occurrence.copy({ component: "Bracket", transform: [0, -1, 0, 100, 1, 0, 0, 0, 0, 0, 1, 2] }, meta(ops, "a second bracket, turned")));
  };

  // Value: protects=decision 55 for assemblies: a revision written again (its entities renumbered) with a part added
  // keeps the matched part's component, its body's step and its placements, a placement the user moved stays where it
  // was moved and the report says so, and the new part comes in; fails_when=every part, placement and body is a new
  // step (renumbered entities), or the moved placement jumps back to where the file puts it.
  it("keeps parts, placements and bodies across a renumbered file, and a placement the user moved", () => {
    const { ops, other, r } = linked(stepOf(assembly(false)), stepOf(assembly(true)));
    const st = ops.getState();
    const bracket = st.components!.find((c) => c.name === "Bracket")!.id;
    const blockStep = st.bodies.find((b) => b.name === "Block")!.step;
    const second = st.occurrences!.find((o) => o.component === bracket && o.name.endsWith(":2"))!;
    must(ops.occurrence.move({ occurrence: second.name, translate: [0, 30, 0] }, meta(ops, "move the turned bracket")));
    const moved = ops.getState().occurrences!.find((o) => o.id === second.id)!.transform;
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other }] }, meta(ops, "the revision with a pin")));
    const after = ops.getState();
    expect(after.components!.find((c) => c.name === "Bracket")!.id).toBe(bracket);
    expect(after.bodies.find((b) => b.name === "Block")!.step).toBe(blockStep);
    expect(after.bodies.map((b) => b.name).sort()).toEqual(["Base", "Block", "Peg"]);
    expect(after.occurrences!.find((o) => o.id === second.id)!.transform).toEqual(moved);
    const report = u.link_update!.report[0]!;
    expect(report.parts).toEqual({ kept: ["Bracket"], new: ["Pin"], gone: [] });
    expect(report.placements.kept).toHaveLength(1);
    expect(report.placements.user_moved).toEqual(report.placements.kept);
    expect(report.bodies).toMatchObject({ new: ["Peg"], gone: [] });
    expect([...report.bodies.kept].sort()).toEqual(["Base", "Block"]);
    expect(after.steps.every((s) => s.status === "ok")).toBe(true);
  });
});

describe("component.break_link", () => {
  // Value: protects=Break Link removes the record and nothing else: the bodies and references stay, upstream's notice
  // says a STEP file has no history, and the link is gone from component.links; fails_when=the bodies are rebuilt or
  // lost, or the link is still listed.
  it("keeps the bodies and drops the record", () => {
    const { ops, r } = linked(stepOf(twoBoxes), stepOf(holed(20)));
    const before = bodies(ops);
    const b = must(ops.execute("component.break_link", { component: r.component! }, meta(ops, "unlink")));
    expect(b.break_link).toMatchObject({ component: r.component, path: LINK.file, history: false, notices: [expect.stringContaining("which has no history: it keeps its bodies as imported bodies")] });
    expect(bodies(ops)).toEqual(before);
    expect(must(ops.read("component.links", {}))).toEqual({ links: [] });
    refusedAt(ops.execute("component.break_link", { component: r.component! }, meta(ops, "again")), "/component");
  });
});

describe("mapRole", () => {
  const face = (role: string, x: number, neighbours: string[] = []): FaceDesc => ({ role, type: "plane", area: 100, center: [x, 0, 0], normal: [1, 0, 0], neighbours });
  // Value: protects=an edge follows when both its faces matched, sorted as the kernel names it; an operand's qualified
  // face follows through its import; a `#2` sibling or a bare face with two changed imports behind it does not;
  // fails_when=an edge keeps unsorted faces, or a role that may mean two entities is rebound.
  it("maps faces, edges and qualified faces, and refuses what may mean two", () => {
    const m = matchFaces([face("f1", 0), face("f2", 10)], [face("f2", 0), face("f1", 10)], 20);
    const matches = new Map([["imp", m]]);
    expect(mapRole("f1", matches, () => false)).toEqual({ role: "f2", moved: false });
    expect(mapRole("f1|f2", matches, () => false)).toEqual({ role: "f1|f2", moved: false });
    expect(mapRole("imp:f1|top", matches, (x) => x === "imp")).toEqual({ role: "imp:f2|top", moved: false });
    expect(mapRole("side:l1", matches, () => false)).toEqual({ role: "side:l1", moved: false });
    expect(mapRole("f1|f2#2", matches, () => false)).toBeNull();
    expect(mapRole("f1", new Map([["a", m], ["b", m]]), () => false)).toBeNull();
  });
});

describe("the MCP server's linked files", () => {
  // Value: protects=an agent's file.insert_step by path stays linked (the server records where it read the file),
  // component.links says whether each file is found and changed, Update Links brings a changed file in with its
  // report and leaves an unchanged one alone, a missing file is in failed and keeps its bodies, and Relink points the
  // link at a file's new place; fails_when=the link is lost at the server, a changed file is not seen, an update of an
  // unchanged file writes anything, or a missing file fails the whole update; why_new=step A3a; seam=nuocadTools with
  // nodeStepReader, nodeLinkFiles and linkHandlers over a temp directory; no_claim=the app's file handles.
  it("links, lists, updates and relinks by path", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-link-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const first = stepOf(twoBoxes);
    fs.writeFileSync(path.join(dir, "fixture.step"), first);
    const ctx = toolContext(await loadCadRuntime());
    const stepFiles = nodeStepReader({ root: dir });
    const linkFiles = nodeLinkFiles({ root: dir, projectDir: dir });
    const tools = nuocadTools({ stepFiles, linkFiles, files: linkHandlers(linkFiles, stepFiles) });
    const revision = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
    const links = async () => ((await callTool(tools, "read", { id: "component.links" }, ctx)).structured as { value: { links: Record<string, unknown>[] } }).value.links;
    const r = await callTool(tools, "execute", { id: "file.insert_step", params: { path: "fixture.step" }, intent: "bring the fixture in", expected_revision: await revision() }, ctx);
    expect(r.structured).toMatchObject({ created_bodies: ["Box", "Peg"] });
    const real = fs.realpathSync(path.join(dir, "fixture.step"));
    expect(await links()).toEqual([expect.objectContaining({ name: "fixture", file: real, relative: "fixture.step", found: true, changed: false })]);

    // Unchanged: nothing is written.
    const at = await revision();
    expect((await callTool(tools, "file", { id: "component.update_links", params: {} }, ctx)).structured).toMatchObject({ updated: [], unchanged: [{ name: "fixture" }], failed: [] });
    expect(await revision()).toBe(at);

    // Changed: the new file comes in, matched, with its report.
    fs.writeFileSync(path.join(dir, "fixture.step"), stepOf(holed(20)));
    expect(await links()).toEqual([expect.objectContaining({ found: true, changed: true })]);
    const u = (await callTool(tools, "file", { id: "component.update_links", params: { component: "fixture" } }, ctx)).structured as { updated: unknown[]; report: { bodies: { kept: string[]; gone: string[] } }[] };
    expect(u.updated).toEqual([expect.objectContaining({ name: "fixture" })]);
    expect(u.report[0]!.bodies).toMatchObject({ kept: ["Box"], gone: ["Peg"] });
    expect(await links()).toEqual([expect.objectContaining({ changed: false })]);

    // Missing: failed, the bodies kept.
    fs.renameSync(path.join(dir, "fixture.step"), path.join(dir, "moved.step"));
    expect(await links()).toEqual([expect.objectContaining({ found: false, state: "missing" })]);
    expect((await callTool(tools, "file", { id: "component.update_links", params: {} }, ctx)).structured).toMatchObject({ updated: [], failed: [{ name: "fixture", error: expect.stringContaining("keeps its bodies") }] });

    // Relink to its new place: the same bytes, so only the record changes.
    const rl = (await callTool(tools, "file", { id: "component.relink", params: { component: "fixture", path: "moved.step" } }, ctx)).structured as Record<string, unknown>;
    expect(rl).toMatchObject({ path: fs.realpathSync(path.join(dir, "moved.step")), previous_path: real });
    expect(await links()).toEqual([expect.objectContaining({ relative: "moved.step", found: true, changed: false })]);
  });
});
