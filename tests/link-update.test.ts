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
import { DesignOps, type OpResult } from "../src/ops/cadops.js";
import type { Replayer, ReplayState } from "../src/ops/replay.js";
import { AssetStore } from "../src/ops/assets.js";
import { MAX_PART_BYTES } from "../src/project/container.js";
import { mapReference, mapRole } from "../src/ops/linkUpdate.js";
import type { Topology } from "../src/kernel/types.js";
import { matchBodies, matchFaces, type BodyDesc, type FaceDesc } from "../src/ops/linkMatch.js";
import { box, kernel, meta, must, refused, solver } from "./support.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

/** A design exported as a STEP file at a fixed time, so the same design gives the same bytes. */
function stepOf(build: (ops: DesignOps) => void, product = "Fixture"): string {
  const src = new DesignOps(kernel, solver, { now: () => Date.UTC(2026, 11, 20, 9, 48, 18) });
  build(src);
  return must(src.file.exportStep({ name: product })).data;
}

/** Box (40 × 30 × 20) and Peg (10 × 10 × 20). */
const twoBoxes = (ops: DesignOps) => {
  box(ops);
  box(ops, { p0: [50, 0], p1: [60, 10], name: "Peg" });
};

/** Box with a hole through it at (x, 15), 6 mm across. */
const holed = (x: number) => (ops: DesignOps) => {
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
  const ops = new DesignOps(kernel, solver);
  const asset = must(ops.addAsset(new TextEncoder().encode(first))).asset;
  const other = must(ops.addAsset(new TextEncoder().encode(second))).asset;
  const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture", link: LINK }, meta(ops, "bring the fixture in, linked")));
  return { ops, asset, other, r };
}

const bodies = (ops: DesignOps) => ops.getState().bodies.map((b) => [b.name, Math.round(b.measures.volume_mm3!)]);
const topOf = (ops: DesignOps, step: string) => ops.getState().steps.find((s) => s.stepId === step)!.topology!.faces.find((f) => f.normal?.[2] === 1)!.role;

/** A pocket cut into the top face of the import's body `block`. */
function pocket(ops: DesignOps, r: OpResult, block: string): string {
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
    const ops = new DesignOps(kernel, solver);
    const asset = must(ops.addAsset(new TextEncoder().encode(stepOf(twoBoxes)))).asset;
    refusedAt(ops.execute("file.insert_step", { path: asset, link: true }, meta(ops, "linked")), "/link");
    const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture", link: { ...LINK, relative: "fixture.step" } }, meta(ops, "linked")));
    expect(must(ops.read("component.links", {}))).toEqual({ links: [{ component: r.component, name: "Fixture", step: r.feature, path: asset, file: LINK.file, relative: "fixture.step", importer: { format: "step" }, read_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/u) }] });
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

  it("keeps where the linked part stood when an extrude was raised to its face", () => {
    const first = stepOf(twoBoxes);
    const turned = first.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    const { ops, other, r } = linked(first, turned);
    const block = r.generated!["body-1"]!;
    must(ops.execute("component.activate", { component: "root" }, meta(ops, "work beside it")));
    const sketch = must(ops.sketch.create({ plane: "XY" }, meta(ops, "a post's outline"))).feature;
    must(ops.sketch.rectangleTwoPoint({ p0: [200, 0], p1: [210, 10] }, meta(ops, "10 square")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ sketch, to: { face: { step: block, role: topOf(ops, block) } }, name: "Post" }, meta(ops, "as tall as the box")));
    const occurrence = ops.getState().occurrences!.find((o) => o.component === r.component)!.id;
    must(ops.occurrence.move({ occurrence, translate: [0, 0, 30], move_grounded: true }, meta(ops, "lift the part")));
    const height = () => ops.getState().bodies.find((b) => b.name === "Post")!.measures.bbox.max[2];
    expect(height()).toBeCloseTo(20, 6);
    must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other, link: LINK }] }, meta(ops, "the supplier's new file")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(height()).toBeCloseTo(20, 6);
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

  // Value: protects=an edge a fillet picked by its place among the edges (`{step, index}`, not a role) follows a file
  // that lists its faces in another order: the fillet recorded the edge's role when it landed, and that role is matched
  // and rebound; fails_when=it is left a conflict ("A3a as built" had every reference by index stay one), or it is
  // rebound to whatever edge the new file lists at that place.
  it("follows an edge a fillet picked by its place", () => {
    const first = stepOf(twoBoxes);
    const turned = first.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    const { ops, other, r } = linked(first, turned);
    const block = r.generated!["body-1"]!;
    const edges = () => ops.getState().steps.find((s) => s.stepId === block)!.topology!.edges;
    const picked = edges().find((e) => e.index === 0)!;
    must(ops.execute("component.activate", { component: r.component }, meta(ops, "work in the import")));
    const fillet = must(ops.solid.fillet({ edges: [{ step: block, index: 0 }], radius: 1 } as never, meta(ops, "round an edge by its place")));
    const rounded = bodies(ops);
    must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other, link: LINK }] }, meta(ops, "the supplier's new file")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(bodies(ops)).toEqual(rounded);
    const rebind = ops.entries().map((e) => e.entry).filter((e) => e.kind === "resolution" && e.conflictKey === `${fillet.feature}:${block}:#0`).at(-1) as { choice: { rebind: { step: string; role: string } } };
    const now = edges().find((e) => e.role === rebind.choice.rebind.role)!;
    expect(now.midpoint.map((v) => Math.round(v))).toEqual(picked.midpoint.map((v) => Math.round(v)));
  });

  // Value: protects=an edge that shares both its faces with another (a half drum's two straight edges, `f1|f2` and
  // `f1|f2#2`) follows a file that lists its faces in another order, by the place it was at: the fillet stays on the
  // same edge; fails_when=a `#2` sibling is left a conflict ("A3a as built"), or the fillet moves to the other edge.
  it("follows an edge that shares its faces with another", () => {
    const drum = (ops: DesignOps) => {
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "the drum's sketch")));
      must(ops.sketch.circleCenter({ center: [0, 0], radius: 10 } as never, meta(ops, "the drum")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 20, name: "Drum" } as never, meta(ops, "its height")));
      must(ops.sketch.create({ plane: "XY" }, meta(ops, "the cut's sketch")));
      must(ops.sketch.rectangleTwoPoint({ p0: [-15, 0], p1: [15, 15] }, meta(ops, "half of it")));
      must(ops.sketch.finish({}, meta(ops, "done")));
      must(ops.solid.extrude({ distance: 20, operation: "cut", targets: ["Drum"] } as never, meta(ops, "cut away")));
    };
    const first = stepOf(drum);
    const turned = first.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    const { ops, other, r } = linked(first, turned);
    const half = r.generated!["body-1"]!;
    const edges = () => ops.getState().steps.find((s) => s.stepId === half)!.topology!.edges;
    const pair = edges().filter((e) => /#2$/u.test(e.role));
    expect(pair).toHaveLength(1);
    const edge = pair[0]!;
    must(ops.execute("component.activate", { component: r.component }, meta(ops, "work in the import")));
    const fillet = must(ops.solid.fillet({ edges: [{ step: half, role: edge.role }], radius: 2 } as never, meta(ops, "round one edge")));
    const rounded = bodies(ops);
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other, link: LINK }] }, meta(ops, "the supplier's new file")));
    expect(ops.getState().conflicts).toEqual([]);
    expect(u.link_update!.report[0]!.conflicts).toEqual([]);
    expect(bodies(ops)).toEqual(rounded);
    // The rebound edge is the one at the same place.
    const rebind = ops.entries().map((e) => e.entry).filter((e) => e.kind === "resolution" && e.conflictKey.startsWith(fillet.feature!)).at(-1) as { choice: { rebind: { role: string } } };
    const now = edges().find((e) => e.role === rebind.choice.rebind.role)!;
    expect(now.midpoint.map((v) => Math.round(v))).toEqual(edge.midpoint.map((v) => Math.round(v)));
  });

  // Value: protects=decision 56: every revision of a linked file stays in the project, so an update that takes the
  // project's parts past 80% of what a project may hold says so (with what to do), and one well within says nothing;
  // fails_when=the design grows silently to its limit and the first sign is a save refused; no_claim=the real 512 MiB
  // bound, given smaller here.
  it("warns when the project nears its limits", () => {
    const first = stepOf(twoBoxes), second = stepOf(holed(20));
    const bytes = (t: string) => new TextEncoder().encode(t).length;
    const run = (total: number) => {
      const ops = new DesignOps(kernel, solver, { assets: new AssetStore({ total, file: MAX_PART_BYTES }) });
      const asset = must(ops.addAsset(new TextEncoder().encode(first))).asset;
      const other = must(ops.addAsset(new TextEncoder().encode(second))).asset;
      const r = must(ops.execute("file.insert_step", { path: asset, name: "Fixture", link: LINK }, meta(ops, "linked")));
      return must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other }] }, meta(ops, "the new file"))).link_update!;
    };
    const near = run(Math.round((bytes(first) + bytes(second)) * 1.15));
    expect(near.warnings).toEqual([expect.stringMatching(/^the project's parts are \d+ bytes together, (8|9)\d% of the \d+ a project may hold: a design keeps every revision/u)]);
    expect(run(MAX_PART_BYTES).warnings).toBeUndefined();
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

describe("component.apply_link_update and body_index", () => {
  const live = (ops: DesignOps) => ops.getState().bodies.map((b) => [b.name, b.step]).sort();

  // Value: protects=a body_index sent with a new file to an import that took every body takes that one body (the matched
  // body keeping its step), and once an update wrote the import's maps an amend of body_index on the same file still
  // works, another body of it being a step of its own; fails_when=the body_index is dropped and every body comes in, or
  // the amend is refused because the maps name no entry for the body, or another body takes the old one's step.
  it("takes the one body asked for, with a new file or the same", () => {
    const first = stepOf(twoBoxes);
    const turned = first.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    const { ops, other, r } = linked(first, turned);
    const peg = r.generated!["body-2"]!;
    must(ops.amend(r.feature, { path: other, body_index: 1 }, meta(ops, "only the peg, from the new file")));
    expect(live(ops)).toEqual([["Peg", peg]]);
    // The import has its maps now: the same file, another body.
    must(ops.amend(r.feature, { body_index: 0 }, meta(ops, "the box instead")));
    const box = ops.getState().bodies;
    expect(box.map((b) => b.name)).toEqual(["Box"]);
    expect(box[0]!.step).not.toBe(peg);
    // Every body again: the box keeps the step it has.
    must(ops.amend(r.feature, { body_index: null }, meta(ops, "both")));
    expect(live(ops).map(([n]) => n)).toEqual(["Box", "Peg"]);
    expect(ops.getState().bodies.find((b) => b.name === "Box")!.step).toBe(box[0]!.step);
    // The bodies an amend dropped are retracted steps; nothing failed or asks again.
    expect(ops.getState().steps.filter((s) => s.status !== "ok" && s.status !== "retracted")).toEqual([]);
  });
});

describe("component.apply_link_update of a clearance on imported faces", () => {
  /** A clearance from the import's Box, by its face toward Peg, to Peg: 10 mm apart, at least 4. */
  const clearance = (ops: DesignOps, block: string) => {
    const side = ops.getState().steps.find((s) => s.stepId === block)!.topology!.faces.find((f) => f.normal?.[0] === 1)!.role;
    return must(ops.requirement.clearance({ prose: "the box clears the peg", a: "Box", b: "Peg", min_mm: 4, a_faces: [{ step: block, role: side }] }, meta(ops, "keep them apart"))).requirement!;
  };
  const verdict = (ops: DesignOps, step: string) => (must(ops.requirement.list({})) as { requirements: { step: string; status: string; nominal_mm: number | null; why: string | null }[] }).requirements.find((v) => v.step === step)!;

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

describe("component.apply_link_update of a clearance whose other face traded its name", () => {
  // The update sends every face of the clearance again. A post beside the import has a wall in two pieces of one name, which
  // a post leant by a hair numbers the other way round; the piece picked is recorded, and the update must not take the name for it.
  it("keeps the other body's face as it was picked", () => {
    const first = stepOf((ops) => must(ops.execute("solid.box", { corner: [6, -0.5, 14], length: 1, width: 1, height: 1, name: "Peg" }, meta(ops, "a peg"))));
    const turned = first.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    let traded = 0;
    for (const [height, lean] of [[23, 0], [26, -0.001], [31, 0.001]] as const) {
      const { ops, other, r } = linked(first, turned);
      const post = must(ops.execute("solid.cylinder", { radius: 5, height: 20, name: "Post" }, meta(ops, "a post beside the peg")));
      must(ops.execute("solid.box", { corner: [-6, -6, 9], length: 12, width: 12, height: 2, operation: "cut", targets: ["Post"] }, meta(ops, "cut across")));
      const inner = ops as unknown as { state: ReplayState; replayer: Replayer };
      const upper = (lean = 0) => inner.replayer.facesNamedAt(inner.state, "Post", [0, 5 + 15 * lean, 15])[0]!;
      const peg = r.generated!["body-1"]!, side = ops.getState().steps.find((s) => s.stepId === peg)!.topology!.faces.find((f) => f.normal?.[0] === -1)!.role;
      const picked = upper();
      const req = must(ops.requirement.clearance({ prose: "the post clears the peg", a: "Peg", b: "Post", min_mm: 3, a_faces: [{ step: peg, role: side }], b_faces: [picked] }, meta(ops, "keep them apart"))).feature;
      const now = () => ops.getState().requirement_rows!.find((x) => x.step === req)!;
      must(ops.amend(post.feature, { height, axis: [0, lean, 1] }, meta(ops, "another height and lean")));
      expect([now().status, now().nominal_mm]).toEqual(["fail", expect.closeTo(1, 6)]);
      traded += Number(upper(lean).role !== picked.role);
      must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other, link: LINK }] }, meta(ops, "the supplier's new file")));
      expect([now().status, now().nominal_mm], `at a height of ${height} mm, leant by ${lean}`).toEqual(["fail", expect.closeTo(1, 6)]);
    }
    expect(traded, "no lean swapped the names: the test shows nothing").toBeGreaterThan(0);
  });
});

describe("component.apply_link_update of a look on an imported face", () => {
  type Shown = { faces: { face: number; appearance: { name: string } }[] };
  /** The faces of Box with a look of their own, as the z of each face's centre. */
  const painted = (ops: DesignOps, block: string) => {
    const faces = ops.getState().steps.find((s) => s.stepId === block)!.topology!.faces;
    return (must(ops.appearance.list({ body: "Box" })) as { body: Shown }).body.faces.map((f) => [faces[f.face]!.center[2], f.appearance.name]);
  };

  // Value: protects=a look names its faces by role as any step does, so the matching rebinds it: Box's top keeps its
  // colour when the file lists its faces the other way round, and a file the faces cannot be matched in leaves the
  // look a conflict rather than painting whichever face holds the role now; fails_when=the colour lands on another face
  // after the update, or a stale look paints silently.
  it("keeps a face's look on its face, or asks", () => {
    const first = stepOf(twoBoxes);
    const turned = first.replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`);
    const { ops, other, r } = linked(first, turned);
    const block = r.generated!["body-1"]!;
    const look = must(ops.appearance.assign({ faces: [{ step: block, role: topOf(ops, block) }], appearance: "Rubber - Black" }, meta(ops, "a black top")));
    expect(painted(ops, block)).toEqual([[20, "Rubber - Black"]]);
    const u = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: other, link: LINK }] }, meta(ops, "the supplier's new file")));
    expect(u.link_update!.report[0]!.conflicts).toEqual([]);
    expect(ops.getState().conflicts).toEqual([]);
    expect(painted(ops, block)).toEqual([[20, "Rubber - Black"]]);
    // A box 25 mm tall with its faces turned: no face of it is the top picked (another height, another area).
    const taller = must(ops.addAsset(new TextEncoder().encode(stepOf((o) => {
      box(o, { distance: 25 });
      box(o, { p0: [50, 0], p1: [60, 10], name: "Peg" });
    }).replace(/CLOSED_SHELL\('',\(([^)]*)\)\)/u, (_, list: string) => `CLOSED_SHELL('',(${list.split(",").reverse().join(",")}))`)))).asset;
    const v = must(ops.execute("component.apply_link_update", { updates: [{ step: r.feature, path: taller, link: LINK }] }, meta(ops, "a taller box")));
    expect(v.link_update!.report[0]!.conflicts).toContain(look.feature);
    expect(ops.getState().conflicts.map((c) => c.ownerStep)).toContain(look.feature);
  });
});

describe("component.apply_link_update of an assembly", () => {
  /** A box `name` of `size` on XY. */
  const block = (ops: DesignOps, name: string, size: [number, number, number]) => {
    must(ops.sketch.create({ plane: "XY" }, meta(ops, "a sketch")));
    must(ops.sketch.rectangleTwoPoint({ p0: [0, 0], p1: [size[0], size[1]] }, meta(ops, "the outline")));
    must(ops.sketch.finish({}, meta(ops, "done")));
    must(ops.solid.extrude({ distance: size[2], name }, meta(ops, "the box")));
  };
  /** Base (the design's own) and a part Bracket (Block) placed twice; `pin` adds a part Pin placed once, before the
   *  bracket, so the file numbers every entity after it anew. */
  const assembly = (pin: boolean) => (ops: DesignOps) => {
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
    expect(b.break_link).toMatchObject({ component: r.component, path: LINK.file, history: false, renamed_parameters: [], notices: [expect.stringContaining("which has no history: it keeps its bodies as imported bodies")] });
    expect(bodies(ops)).toEqual(before);
    expect(must(ops.read("component.links", {}))).toEqual({ links: [] });
    refusedAt(ops.execute("component.break_link", { component: r.component! }, meta(ops, "again")), "/component");
  });
});

describe("mapRole", () => {
  const face = (role: string, x: number, neighbours: string[] = []): FaceDesc => ({ role, type: "plane", area: 100, center: [x, 0, 0], normal: [1, 0, 0], neighbours });
  // Value: protects=an edge follows when both its faces matched, sorted as the kernel names it; an operand's qualified
  // face follows through its import; a `#2` sibling (mapReference places it) or a bare face with two changed imports
  // behind it does not;
  // fails_when=an edge keeps unsorted faces, or a role that may mean two entities is rebound.
  it("maps faces, edges and qualified faces, and refuses what may mean two", () => {
    const m = matchFaces([face("f1", 0), face("f2", 10)], [face("f2", 0), face("f1", 10)], 20);
    const matches = new Map([["imp", m]]);
    expect(mapRole("f1", matches)).toEqual({ role: "f2", moved: false });
    expect(mapRole("f1|f2", matches)).toEqual({ role: "f1|f2", moved: false });
    expect(mapRole("imp:f1|top", matches)).toEqual({ role: "imp:f2|top", moved: false });
    expect(mapRole("side:l1", matches)).toEqual({ role: "side:l1", moved: false });
    expect(mapRole("seam:f1", matches)).toEqual({ role: "seam:f2", moved: false });
    expect(mapRole("f1|f2#2", matches)).toBeNull();
    expect(mapRole("f1", new Map([["a", m], ["b", m]]))).toBeNull();
  });
});

describe("mapReference", () => {
  const face = (role: string, x: number, neighbours: string[] = []): FaceDesc => ({ role, type: "plane", area: 100, center: [x, 0, 0], normal: [1, 0, 0], neighbours });
  const topo = (faces: [string, number][], edges: [string, number][]): Topology => ({
    faces: faces.map(([role, x], index) => ({ index, role, center: [x, 0, 0], normal: [1, 0, 0] })),
    edges: edges.map(([role, y], index) => ({ index, role, midpoint: [5, y, 0] })),
  });
  // Value: protects=a sibling edge is the new sibling nearest its old place (the kernel numbers siblings by position, so
  // a new file may number them the other way); an index with no role it meant, two siblings equally near, or a count of
  // siblings that changed stay a conflict; fails_when=`#2` is kept as `#2` when the new file swapped them, or a guess is
  // made where the place does not tell.
  it("follows siblings by place, and refuses a guess", () => {
    const matches = new Map([["imp", matchFaces([face("f1", 0), face("f2", 10)], [face("f2", 0), face("f1", 10)], 20)]]);
    const before = topo([["f1", 0], ["f2", 10]], [["f1|f2", -10], ["f1|f2#2", 10]]);
    const swapped = topo([["f2", 0], ["f1", 10]], [["f1|f2", 10], ["f1|f2#2", -10]]);
    expect(mapReference({ step: "s", role: "f1|f2#2" }, matches, before, swapped)).toEqual({ role: "f1|f2", moved: false });
    expect(mapReference({ step: "s", role: "f1|f2" }, matches, before, swapped)).toEqual({ role: "f1|f2#2", moved: false });
    expect(mapReference({ step: "s", index: 0 }, matches, before, swapped)).toBeNull();
    // Both new siblings as near: no guess.
    expect(mapReference({ step: "s", role: "f1|f2#2" }, matches, before, topo([["f2", 0], ["f1", 10]], [["f1|f2", 0.1], ["f1|f2#2", -0.1]]))).toBeNull();
    // A sibling more or less: no guess.
    expect(mapReference({ step: "s", role: "f1|f2#2" }, matches, before, topo([["f2", 0], ["f1", 10]], [["f1|f2", 10]]))).toBeNull();
  });
});

describe("the matching's fixtures (decision 55)", () => {
  type V = [number, number, number];
  const plane = (role: string, center: V, area: number, neighbours: string[] = []): FaceDesc => ({ role, type: "plane", area, center, normal: [0, 0, 1], neighbours });
  const tube = (role: string, radius: number, neighbours: string[]): FaceDesc => ({ role, type: "cylinder", area: 2 * Math.PI * radius * 10, center: [0, 0, 5], normal: [1, 0, 0], axis: [0, 0, 1], radius, neighbours });
  const renamed = (faces: FaceDesc[], to: Record<string, string>) => faces.map((f) => ({ ...f, role: to[f.role]!, neighbours: f.neighbours.map((r) => to[r]!) }));

  // Value: protects=two faces alike (two equal coaxial rings on one plane) never match on the exact tier, which would
  // take either; their neighbours tell them apart on the moved tier, and without such neighbours they are ambiguous;
  // fails_when=one ring is bound to the other's role, or a ring told apart by its tube is left unmatched.
  it("tells two faces alike apart by their neighbours, or leaves them ambiguous", () => {
    const rings = [plane("f1", [0, 0, 10], 50, ["f3"]), plane("f2", [0, 0, 10], 50, ["f4"]), tube("f3", 4, ["f1"]), tube("f4", 6, ["f2"])];
    const m = matchFaces(rings, renamed(rings, { f1: "f9", f2: "f8", f3: "f7", f4: "f6" }), 20);
    expect(Object.fromEntries(m.map)).toEqual({ f1: "f9", f2: "f8", f3: "f7", f4: "f6" });
    expect([...m.moved].sort()).toEqual(["f1", "f2"]);
    const bare = [plane("f1", [0, 0, 10], 50), plane("f2", [0, 0, 10], 50)];
    const a = matchFaces(bare, renamed(bare, { f1: "f2", f2: "f1" }), 20);
    expect([a.map.size, [...a.ambiguous].sort()]).toEqual([0, ["f1", "f2"]]);
  });

  // Value: protects=a face split in two is not found (neither piece is the face), and two faces merged into one are
  // not either; fails_when=a reference to the split face lands on one of its pieces.
  it("finds no face split in two or merged", () => {
    const whole = [plane("f1", [0, 0, 0], 100)];
    const halves = [plane("f1", [-2.5, 0, 0], 50), plane("f2", [2.5, 0, 0], 50)];
    expect(matchFaces(whole, halves, 20)).toMatchObject({ map: new Map(), gone: ["f1"], added: ["f1", "f2"] });
    expect(matchFaces(halves, whole, 20).map.size).toBe(0);
  });

  const body = (solid: number, kind: BodyDesc["kind"], center: V, o: Partial<BodyDesc> = {}): BodyDesc => ({ solid, kind, name: null, part: null, volume: kind === "solid" ? 1000 : null, area: 600, center: kind === "solid" ? center : null, bbox: { min: [center[0] - 5, center[1] - 5, center[2] - 5], max: [center[0] + 5, center[1] + 5, center[2] + 5] }, faces: 6, triangles: kind === "mesh" ? 12 : null, ...o });

  // Value: protects=a mirrored pair (the same volume, area and size, unnamed) listed the other way round is matched by
  // where each stands, and a surface body or a mesh body is matched only to its own kind (by face or triangle count);
  // fails_when=the pair is swapped (each step's references land on the other half), or a solid takes a surface body's
  // place.
  it("matches a mirrored pair by place and bodies only to their own kind", () => {
    expect(matchBodies([body(1, "solid", [-20, 0, 0]), body(2, "solid", [20, 0, 0])], [body(1, "solid", [20, 0, 0]), body(2, "solid", [-20, 0, 0])])).toEqual(new Map([[1, 2], [2, 1]]));
    const old = [body(1, "surface", [0, 0, 0]), body(2, "mesh", [30, 0, 0]), body(3, "solid", [60, 0, 0])];
    const neu = [body(1, "solid", [0, 0, 0]), body(2, "surface", [0, 0, 0], { faces: 7 }), body(3, "mesh", [30, 0, 0], { triangles: 14 })];
    expect(matchBodies(old, neu)).toEqual(new Map([[1, 2], [2, 3], [3, 1]]));
  });

  // Value: protects=the plan's cost bound: candidates come from a grid by type and place, so a body of 4000 faces that
  // moved as a whole (every face on the moved tier) matches in well under a second (43 ms measured on an M-series Mac,
  // 750 ms before the grid; a denser body, its faces within reach of several others, took 0.35 s against 5.1 s);
  // fails_when=the tiers score every pair of faces again.
  it("matches 4000 moved faces quickly", () => {
    const n = 4000, side = 64;
    const faces: FaceDesc[] = Array.from({ length: n }, (_, i) => ({ ...plane(`f${i + 1}`, [(i % side) * 3, Math.floor(i / side) * 3, 0], 5 + (i % 7)), neighbours: [i - 1, i + 1, i - side, i + side].filter((k) => k >= 0 && k < n).map((k) => `f${k + 1}`) }));
    const diag = side * 3 * Math.SQRT2;
    const moved = faces.map((f) => ({ ...f, center: [f.center[0] + diag * 0.001, f.center[1], 0] as V }));
    const t = performance.now();
    const m = matchFaces(faces, moved, diag);
    expect(performance.now() - t).toBeLessThan(3000);
    expect(m.map.size).toBe(n);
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
    expect((await callTool(tools, "file", { id: "component.update_links", params: {} }, ctx)).structured).toMatchObject({ updated: [], failed: [{ name: "fixture", step: expect.any(String), error: expect.stringContaining("keeps its bodies") }] });

    // Relink to its new place: the same bytes, so only the record changes.
    const rl = (await callTool(tools, "file", { id: "component.relink", params: { component: "fixture", path: "moved.step" } }, ctx)).structured as Record<string, unknown>;
    expect(rl).toMatchObject({ path: fs.realpathSync(path.join(dir, "moved.step")), previous_path: real });
    expect(await links()).toEqual([expect.objectContaining({ relative: "moved.step", found: true, changed: false })]);

    // Relink to a non-STEP file (both plain text rejected by asset.add and a PNG accepted by asset.add as non-STEP)
    // returns a structured BadParams pointing at /path (cad-api.md §3).
    fs.writeFileSync(path.join(dir, "not-step.txt"), "hello, not ISO-10303-21");
    const badText = await callTool(tools, "file", { id: "component.relink", params: { component: "fixture", path: "not-step.txt" } }, ctx);
    expect(badText.isError).toBe(true);
    expect((badText.structured as { error: Record<string, unknown> }).error).toMatchObject({
      code: "BadParams",
      sideEffects: "none",
      context: { id: "component.relink", pointer: "/path" },
    });
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0, 0, 0, 0, 0]);
    fs.writeFileSync(path.join(dir, "pic.png"), png);
    const badPng = await callTool(tools, "file", { id: "component.relink", params: { component: "fixture", path: "pic.png" } }, ctx);
    expect(badPng.isError).toBe(true);
    expect((badPng.structured as { error: Record<string, unknown> }).error).toMatchObject({
      code: "BadParams",
      sideEffects: "none",
      fix: expect.stringContaining("/path"),
      context: { id: "component.relink", pointer: "/path", expected: "a STEP file (ISO 10303-21 text)", got: "pic.png" },
    });

    // An amend to another file by its path keeps the import linked, to that file: the next Update Links reads it, not
    // the old one back over it.
    fs.writeFileSync(path.join(dir, "v2.step"), first);
    const step = (await links())[0]!["step"] as string;
    expect((await callTool(tools, "amend", { step_id: step, params: { path: "v2.step" }, intent: "the second version", expected_revision: await revision() }, ctx)).isError).toBeFalsy();
    expect(await links()).toEqual([expect.objectContaining({ file: fs.realpathSync(path.join(dir, "v2.step")), relative: "v2.step", found: true, changed: false })]);
  });

  // Value: protects=findLinkFile flags diverged dual/relative files as ambiguous, follows an identical relative copy, and nodeLinkFiles confines reads with not_allowed;
  // fails_when=a moved project silently reads an unrelated sibling file, picks one of two differing files arbitrarily, or reads outside the server root;
  // why_new=existing MCP link test only exercises same-path found and missing; none of ambiguous, relative fallback, or not_allowed run;
  // seam=none; no_claim=browser File System Access handle permissions (Node fs confinement only)
  it("flags ambiguous dual or diverged relative files, follows an identical relative copy, and refuses paths outside root", async () => {
    const outer = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-link-bounds-"));
    cleanups.push(() => fs.rmSync(outer, { recursive: true, force: true }));
    const root = path.join(outer, "root");
    const origDir = path.join(root, "orig");
    const projDir = path.join(root, "project");
    fs.mkdirSync(origDir, { recursive: true });
    fs.mkdirSync(projDir, { recursive: true });
    const first = stepOf(twoBoxes);
    const second = stepOf(holed(20));
    const origPath = path.join(origDir, "fixture.step");
    const relPath = path.join(projDir, "fixture.step");
    const outsidePath = path.join(outer, "outside.step");
    fs.writeFileSync(origPath, first);
    fs.writeFileSync(relPath, second);
    fs.writeFileSync(outsidePath, second);
    const realOrig = fs.realpathSync(origPath);
    const realRel = fs.realpathSync(relPath);
    const realOutside = fs.realpathSync(outsidePath);

    const ctx = toolContext(await loadCadRuntime());
    const stepFiles = nodeStepReader({ root });
    const linkFiles = nodeLinkFiles({ root, projectDir: projDir });
    const tools = nuocadTools({ stepFiles, linkFiles, files: linkHandlers(linkFiles, stepFiles) });
    const revision = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
    const links = async () => ((await callTool(tools, "read", { id: "component.links" }, ctx)).structured as { value: { links: Record<string, unknown>[] } }).value.links;
    const added = await ctx.request({ kind: "asset.add", bytes: new TextEncoder().encode(first) });
    if (added.kind !== "asset.added" || !added.ok) throw new Error("asset.add failed");
    const asset = added.asset.asset;

    // Insert a link whose absolute `file` and project-relative `relative` both exist with differing bytes.
    const ins = await callTool(
      tools,
      "execute",
      { id: "file.insert_step", params: { path: asset, name: "Fixture", link: { file: realOrig, relative: "fixture.step" } }, intent: "linked import", expected_revision: await revision() },
      ctx,
    );
    expect(ins.isError).toBeFalsy();
    // 1. Both exist and differ -> ambiguous, Update Links refuses to guess and keeps bodies.
    expect(await links()).toEqual([expect.objectContaining({ name: "Fixture", found: true, changed: true, state: "ambiguous", paths: [realOrig, realRel] })]);
    const revBefore = await revision();
    expect((await callTool(tools, "file", { id: "component.update_links", params: { component: "Fixture" } }, ctx)).structured).toMatchObject({
      updated: [],
      unchanged: [],
      failed: [{ name: "Fixture", error: expect.stringContaining("two files differ") }],
    });
    expect(await revision()).toBe(revBefore);

    // 2. Absolute `file` is gone, relative exists beside the moved project with different bytes than the copy -> ambiguous.
    fs.rmSync(origPath);
    expect(await links()).toEqual([expect.objectContaining({ name: "Fixture", found: true, changed: true, state: "ambiguous", paths: [realOrig, realRel] })]);
    expect((await callTool(tools, "file", { id: "component.update_links", params: { component: "Fixture" } }, ctx)).structured).toMatchObject({
      updated: [],
      unchanged: [],
      failed: [{ name: "Fixture", error: expect.stringContaining("another file than the copy") }],
    });

    // 3. Absolute `file` is gone, relative holds the exact copy's bytes -> follows moved project's copy cleanly.
    fs.writeFileSync(relPath, first);
    const foundRel = await links();
    expect(foundRel).toEqual([expect.objectContaining({ name: "Fixture", found: true, changed: false })]);
    expect(foundRel[0]!["state"]).toBeUndefined();
    expect((await callTool(tools, "file", { id: "component.update_links", params: { component: "Fixture" } }, ctx)).structured).toMatchObject({
      updated: [],
      unchanged: [{ name: "Fixture" }],
      failed: [],
    });

    // 4. Link pointing outside the server root -> state not_allowed, never read by Update Links.
    const insOut = await callTool(
      tools,
      "execute",
      { id: "file.insert_step", params: { path: asset, name: "Escaped", link: { file: realOutside } }, intent: "link outside root", expected_revision: await revision() },
      ctx,
    );
    expect(insOut.isError).toBeFalsy();
    expect((await links()).find((l) => l["name"] === "Escaped")).toMatchObject({
      found: false,
      changed: null,
      state: "not_allowed",
      reason: expect.stringContaining("outside"),
    });
    expect((await callTool(tools, "file", { id: "component.update_links", params: { component: "Escaped" } }, ctx)).structured).toMatchObject({
      updated: [],
      unchanged: [],
      failed: [{ name: "Escaped", error: expect.stringContaining("outside") }],
    });

    // 5. Absolute `file` outside root (`not_allowed`) with a diverged `relative` file inside root -> ambiguous, never
    //    silently overwrites with the relative file.
    fs.writeFileSync(relPath, second);
    const insOutRel = await callTool(
      tools,
      "execute",
      { id: "file.insert_step", params: { path: asset, name: "CopiedProject", link: { file: realOutside, relative: "fixture.step" } }, intent: "copied project link", expected_revision: await revision() },
      ctx,
    );
    expect(insOutRel.isError).toBeFalsy();
    expect((await links()).find((l) => l["name"] === "CopiedProject")).toMatchObject({
      found: true,
      changed: true,
      state: "ambiguous",
      paths: [realOutside, realRel],
    });
    const revBeforeAmb = await revision();
    expect((await callTool(tools, "file", { id: "component.update_links", params: { component: "CopiedProject" } }, ctx)).structured).toMatchObject({
      updated: [],
      unchanged: [],
      failed: [{ name: "CopiedProject", error: expect.stringContaining("another file than the copy") }],
    });
    expect(await revision()).toBe(revBeforeAmb);

    // 6. Relinking to a STEP file with different bytes runs matching and returns a report; ambiguous component names are refused.
    fs.writeFileSync(path.join(root, "mod.step"), second);
    const relinkMod = await callTool(tools, "file", { id: "component.relink", params: { component: "CopiedProject", path: "mod.step" } }, ctx);
    expect(relinkMod.isError).toBeFalsy();
    expect(relinkMod.structured).toMatchObject({
      path: fs.realpathSync(path.join(root, "mod.step")),
      previous_path: realOutside,
      report: expect.objectContaining({ name: "CopiedProject" }),
    });

    const dup = await callTool(
      tools,
      "execute",
      { id: "file.insert_step", params: { path: asset, name: "Fixture", link: { file: realRel } }, intent: "duplicate name", expected_revision: await revision() },
      ctx,
    );
    expect(dup.isError).toBeFalsy();
    const ambName = await callTool(tools, "file", { id: "component.update_links", params: { component: "Fixture" } }, ctx);
    expect(ambName.isError).toBe(true);
    expect((ambName.structured as { error: Record<string, unknown> }).error).toMatchObject({
      code: "BadParams",
      context: { pointer: "/component", got: "Fixture" },
    });
  });

  // Value: protects=mapRole leaves another untouched step's qualified face verbatim in multi-import boolean edges while
  // still mapping role prefixes like seam:f3; fails_when=updating one import applies its FaceMatch to another import's face;
  // seam=none; no_claim=kernel boolean naming beyond <step>:<face>
  it("mapRole preserves an untouched step's qualified face in multi-import roles", () => {
    const mA = { map: new Map([["f1", "f4"], ["f2", "f5"]]), moved: new Set<string>(), added: [], gone: [], ambiguous: [] };
    const matches = new Map([["impA", mA]]);
    const isStep = (id: string) => id === "impA" || id === "impB";
    // Edge touching impA:f1 and untouched impB:f2: impA remaps f1->f4, impB stays impB:f2 (not impB:f5!).
    expect(mapRole("impA:f1|impB:f2", matches, isStep)).toEqual({ role: "impA:f4|impB:f2", moved: false });
    // Non-step role prefix (`seam:f1`) still recurses into the updated import's face match.
    expect(mapRole("seam:f1", matches, isStep)).toEqual({ role: "seam:f4", moved: false });
  });

  // Value: protects=updating import A never clears an existing stale-source clearance conflict on untouched import B, and
  // linkReport.conflicts includes conflicts referencing bodies removed by an update;
  // fails_when=withSources re-stamps untouched stale import B to pass, or linkReport omits retracted body conflicts;
  // seam=none; no_claim=UI dialog rendering
  it("preserves stale-source clearance conflicts on untouched imports and reports removed-body conflicts", () => {
    const boxA1 = stepOf((o) => box(o, { p0: [0, 0], p1: [20, 20], distance: 10, name: "PartA" }), "PartA");
    const boxA3 = stepOf((o) => box(o, { p0: [0, 0], p1: [20, 20], distance: 11, name: "PartA" }), "PartA");
    const boxB1 = stepOf((o) => box(o, { p0: [40, 0], p1: [50, 10], distance: 10, name: "PartB" }), "PartB");
    const boxB2 = stepOf((o) => box(o, { p0: [40, 0], p1: [80, 40], distance: 40, name: "PartB" }), "PartB"); // scaled so no face matches B1 -> conflict
    const ops = new DesignOps(kernel, solver);
    const a1 = must(ops.addAsset(new TextEncoder().encode(boxA1))).asset;
    const a3 = must(ops.addAsset(new TextEncoder().encode(boxA3))).asset;
    const b1 = must(ops.addAsset(new TextEncoder().encode(boxB1))).asset;
    const b2 = must(ops.addAsset(new TextEncoder().encode(boxB2))).asset;

    const impA = must(ops.execute("file.insert_step", { path: a1, name: "PartA", link: { file: "/a.step" } }, meta(ops, "insert A"))).feature;
    const impB = must(ops.execute("file.insert_step", { path: b1, name: "PartB", link: { file: "/b.step" } }, meta(ops, "insert B"))).feature;
    const bodyA = ops.getState().bodies.find((b) => b.name === "PartA")!.step;
    const bodyB = ops.getState().bodies.find((b) => b.name === "PartB")!.step;

    const req = must(ops.execute("requirement.clearance", {
      prose: "A clears B",
      a: "PartA",
      b: "PartB",
      min_mm: 0,
      a_faces: [{ step: bodyA, role: topOf(ops, bodyA) }],
      b_faces: [{ step: bodyB, role: topOf(ops, bodyB) }],
    }, meta(ops, "clearance"))).feature;

    // Update B to unmatched geometry -> clearance becomes a conflict.
    must(ops.execute("component.apply_link_update", { updates: [{ step: impB, path: b2 }] }, meta(ops, "update B")));
    expect(ops.getState().requirement_rows?.find((r) => r.step === req)?.status).toBe("conflict");

    // Now update A (matched cleanly) -> clearance MUST stay a conflict because B is still stale!
    must(ops.execute("component.apply_link_update", { updates: [{ step: impA, path: a3 }] }, meta(ops, "update A")));
    expect(ops.getState().requirement_rows?.find((r) => r.step === req)?.status).toBe("conflict");

    // Re-sending the stale B face with the same role string must require weaken:{reason} and record weakened history.
    const sameRoleA = topOf(ops, bodyA);
    const sameRoleB = topOf(ops, bodyB);
    const noWeaken = ops.amend(req, { b_faces: [{ step: bodyB, role: sameRoleB }] }, meta(ops, "repick without reason"));
    expect(refused(noWeaken, "BadParams").context?.["pointer"]).toBe("/params/weaken");
    must(ops.amend(req, { a_faces: [{ step: bodyA, role: sameRoleA }], b_faces: [{ step: bodyB, role: sameRoleB }], weaken: { reason: "verified new faces on PartA/PartB v2" } }, meta(ops, "repick with reason")));
    expect(ops.getState().requirement_rows?.find((r) => r.step === req)?.status).not.toBe("conflict");

    // Removed-body conflict reporting: import two boxes, reference Peg, then update to a single-box file (Peg gone).
    const two = must(ops.addAsset(new TextEncoder().encode(stepOf(twoBoxes)))).asset;
    const one = must(ops.addAsset(new TextEncoder().encode(stepOf((o) => box(o), "Fixture")))).asset;
    const impTwo = must(ops.execute("file.insert_step", { path: two, name: "Pair", link: { file: "/pair.step" } }, meta(ops, "insert pair"))).feature;
    const peg = ops.getState().bodies.find((b) => b.name === "Peg")!.step;
    const sk = must(ops.sketch.create({ plane: { face: { step: peg, role: topOf(ops, peg) } } } as never, meta(ops, "sketch on peg"))).feature;
    const up = must(ops.execute("component.apply_link_update", { updates: [{ step: impTwo, path: one }] }, meta(ops, "drop peg")));
    expect(up.link_update?.report[0]?.bodies.gone).toEqual(["Peg"]);
    expect(up.link_update?.report[0]?.conflicts).toContain(sk);
  });
});
