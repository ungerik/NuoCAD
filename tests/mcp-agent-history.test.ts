// The history commands for agents through the MCP server, with real files (docs/plans/2027-01-01-agent-command-interfaces.md):
// trials of calls that name files, and a design compared with and taken back to its own saved file.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext, type NuocadToolsOptions } from "../src/lib/mcp.js";
import { nodeDesignReader, nodeFileHandlers, nodeLinkedDesignReader, nodeStepReader } from "../src/lib/mcp-server.js";
import { readDesignFile } from "../src/project/container.js";
import { RESULTS_FILE } from "../src/project/tree.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});
const folder = (): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-agent-history-")));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

type Said = Record<string, any>;

async function server(dir: string, more: NuocadToolsOptions = {}) {
  const ctx = toolContext(await loadCadRuntime());
  let file: string | null = null;
  const own = () => file, projectDir = () => (file === null ? null : path.dirname(file));
  const tools = nuocadTools({
    stepFiles: nodeStepReader({ root: dir, projectDir }),
    linkedDesigns: nodeLinkedDesignReader({ root: dir, projectDir, own }),
    designFiles: nodeDesignReader({ root: dir }),
    ownDesign: own,
    files: nodeFileHandlers({ root: dir, onFile: (f) => void (file = f) }),
    ...more,
  });
  const call = async (tool: string, args: Said): Promise<Said> => (await callTool(tools, tool, args, ctx)).structured as Said;
  const state = () => call("get_state", {});
  const change = async (tool: string, args: Said) => call(tool, { intent: "a step", expected_revision: (await state())["revision"], ...args });
  const good = (r: Said): Said => (expect(r["error"]).toBeUndefined(), r);
  return {
    ctx, call, state, change,
    run: async (id: string, params: Said) => good(await change("execute", { id, params })),
    read: async (id: string, params: Said = {}) => good(await call("read", { id, params }))["value"] as Said,
    save: async (params: Said) => good(await call("file", { id: "file.save", params })),
    bodies: async () => ((await state())["bodies"] as Said[]).map((b) => b["name"]),
    assets: async () => (await ctx.request({ kind: "log" }) as unknown as { assets: unknown }).assets,
  };
}
const box = (name: string, length: number) => ["solid.box", { corner: [0, 0, 0], length, width: 10, height: 5, name }] as const;

describe("history commands through the MCP server", () => {
  it("tries calls that name files and repeats them as they were given", async () => {
    const dir = folder(), part = await server(dir), whole = await server(dir);
    await part.run(...box("Bar", 40));
    await part.save({ path: "bar.nuocad" });
    await whole.run(...box("Base", 10));
    const before = await whole.state();
    const one = await whole.read("edit.try", { id: "component.insert_design", params: { path: "bar.nuocad", name: "Linked" } });
    expect(one).toMatchObject({ would: "land", harm: false, apply: { tool: "execute", arguments: { id: "component.insert_design", params: { path: "bar.nuocad", name: "Linked" } } } });
    expect(one["impact"].bodies).toEqual([expect.objectContaining({ body: "Bar", change: "created", before: null })]);
    const many = await whole.read("edit.try", { steps: [{ id: "component.insert_design", params: { path: "bar.nuocad" } }, { id: "solid.remove", params: { bodies: ["Base"] } }] });
    expect(many["apply"].arguments.steps[0].params).toEqual({ path: "bar.nuocad" });
    expect(await whole.state()).toEqual(before);
    // What it says to call is what lands.
    const landed = await whole.change(one["apply"].tool, one["apply"].arguments);
    expect(landed["error"]).toBeUndefined();
    expect(await whole.bodies()).toEqual(["Base", "Bar"]);

    const missing = await whole.call("read", { id: "edit.try", params: { steps: [{ id: "solid.box", params: {} }, { id: "component.insert_design", params: { path: "none.nuocad" } }] } });
    expect(missing["error"].context.pointer).toBe("/params/steps/1/params/path");
  });

  it("tells two files that changed places, and refuses params that are none", async () => {
    const dir = folder(), s = await server(dir), at = (name: string) => path.join(dir, name);
    for (const [name, file] of [["A", "a.nuocad"], ["B", "b.nuocad"]] as const) {
      const one = await server(dir);
      await one.run(...box(name, 10));
      await one.save({ path: file });
    }
    await s.run(...box("Mine", 10));
    const back = (design: string) => ({ id: "file.revert_saved", params: { design } });
    const both = (await s.read("edit.try", { steps: [back("a.nuocad"), back("b.nuocad")] }))["apply"];
    expect(both.arguments.expected_files).toHaveLength(2);
    const a = fs.readFileSync(at("a.nuocad"));
    fs.copyFileSync(at("b.nuocad"), at("a.nuocad"));
    fs.writeFileSync(at("b.nuocad"), a);
    expect((await s.change(both.tool, both.arguments))["error"]).toMatchObject({ code: "Conflict", context: { pointer: "/expected_files" } });
    expect(await s.bodies()).toEqual(["Mine"]);
    // Two files that hold the same when it is tried keep their own names, and one that changes is noticed.
    fs.copyFileSync(at("a.nuocad"), at("b.nuocad"));
    const alike = (await s.read("edit.try", { steps: [back("a.nuocad"), back("b.nuocad")] }))["apply"];
    expect(alike.arguments.steps.map((x: Said) => x["params"].design)).toEqual(["a.nuocad", "b.nuocad"]);
    fs.writeFileSync(at("a.nuocad"), a);
    expect((await s.change(alike.tool, alike.arguments))["error"]).toMatchObject({ code: "Conflict", context: { pointer: "/expected_files" } });
    await s.save({ path: "mine.nuocad" });
    await s.run(...box("More", 20));
    expect((await s.change("batch", { steps: [{ id: "file.revert_saved", params: null }] }))["error"]).toMatchObject({ code: "BadParams" });
    expect(await s.bodies()).toEqual(["Mine", "More"]);
  });

  it("says of a call sent again that it landed, also where its file changed since", async () => {
    const dir = folder(), part = await server(dir), s = await server(dir);
    await part.run(...box("Bar", 40));
    await part.save({ path: "bar.nuocad" });
    const { tool, arguments: args } = (await s.read("edit.try", { id: "component.insert_design", params: { path: "bar.nuocad", name: "Linked" } }))["apply"];
    const landed = await s.change(tool, { ...args, operationId: "once" });
    expect(landed["error"]).toBeUndefined();
    await part.run(...box("More", 5));
    await part.save({});
    const e = (await s.change(tool, { ...args, operationId: "once" }))["error"];
    expect(e).toMatchObject({ code: "Conflict", context: { pointer: "/operationId", revision: landed["revision"] } });
    expect(e.recovery).toMatch(/if that is this call, nothing is left to send; another call takes a fresh operationId/);
    fs.rmSync(path.join(dir, "bar.nuocad"));
    for (const [with_, id] of [[args, "once"], [{ ...args, expected_files: undefined }, "once"]] as const) expect((await s.change(tool, { ...with_, operationId: id }))["error"]).toMatchObject({ code: "Conflict", context: { pointer: "/operationId" } });
    expect((await s.change(tool, { ...args, operationId: "never" }))["error"]).toMatchObject({ code: "BadParams" });
  });

  it("applies a trial to the design it was tried on alone, and to files that still say what they said", async () => {
    const dir = folder(), part = await server(dir), s = await server(dir);
    await part.run(...box("Original", 40));
    await part.save({ path: "bar.nuocad" });
    await s.run(...box("Mine", 10));
    const deletes = (await s.read("edit.try", { id: "timeline.delete", params: { features: ["Mine"] } }))["apply"];
    const reverts = (await s.read("edit.try", { id: "file.revert_saved", params: { design: "bar.nuocad" } }))["apply"];
    const inBatch = (await s.read("edit.try", { steps: [{ id: "file.revert_saved", params: { design: "bar.nuocad" } }] }))["apply"];
    expect(inBatch.arguments).toMatchObject({ steps: [{ params: { design: "bar.nuocad" } }], expected_files: [expect.stringMatching(/^assets\/[0-9a-f]{64}\./)] });

    // The file is another design by now, at the same revision.
    const was = fs.readFileSync(path.join(dir, "bar.nuocad")), other = await server(dir);
    await other.run(...box("Different", 20));
    await other.save({ path: "other.nuocad" });
    fs.copyFileSync(path.join(dir, "other.nuocad"), path.join(dir, "bar.nuocad"));
    for (const { tool, arguments: args } of [reverts, inBatch]) expect((await s.change(tool, args))["error"]).toMatchObject({ code: "Conflict", sideEffects: "none", context: { pointer: "/expected_files" } });
    expect(await s.bodies()).toEqual(["Mine"]);
    expect(Object.keys((await s.assets()) as object)).toEqual([]);
    fs.writeFileSync(path.join(dir, "bar.nuocad"), was);
    expect((await s.change(inBatch.tool, inBatch.arguments))["error"]).toBeUndefined();
    expect(await s.bodies()).toEqual(["Original"]);
    expect(Object.keys((await s.assets()) as object)).toEqual([]);

    // Another design is open, at the revision of the trial.
    const t = await server(dir);
    await t.run(...box("Mine", 30));
    await t.save({ path: "third.nuocad" });
    await s.call("file", { id: "doc.open", params: { path: "third.nuocad" } });
    expect((await s.state())["revision"]).toBe(deletes.arguments.expected_revision);
    expect((await s.change(deletes.tool, deletes.arguments))["error"]).toMatchObject({ code: "Conflict", context: { pointer: "/expected_document" } });
    expect(await s.bodies()).toEqual(["Mine"]);
  });

  it("goes back to the design's own file in a batch as alone", async () => {
    const s = await server(folder());
    await s.run(...box("Bar", 40));
    await s.save({ path: "bar.nuocad" });
    await s.run("solid.box", { corner: [0, 20, 0], length: 1, width: 1, height: 1, name: "Two" });
    const r = await s.change("batch", { steps: [{ id: "file.revert_saved" }, { id: "solid.box", params: { corner: [0, 40, 0], length: 1, width: 1, height: 1, name: "Three" } }] });
    expect(r["error"]).toBeUndefined();
    expect(await s.bodies()).toEqual(["Bar", "Three"]);
    await s.run("edit.undo", {});
    expect(await s.bodies()).toEqual(["Bar", "Two"]);
  });

  it("keeps to the commands this server serves inside a trial too", async () => {
    const s = await server(folder(), { commands: ["solid.box", "edit.try", "timeline.roll_to"] });
    await s.run(...box("Bar", 40));
    for (const params of [{ id: "solid.remove", params: {} }, { steps: [{ id: "solid.remove", params: {} }] }]) expect((await s.call("read", { id: "edit.try", params }))["error"].code).toBe("BadParams");
    const r = await s.call("read", { id: "timeline.roll_to", params: { position: 1, read: { id: "inspect.measure", params: { body: "Bar" } } } });
    expect(r["error"].context.pointer).toBe("/params/read/id");
  });

  it("groups features, keeps a body apart from its history, and deletes the features under it once told what goes along", async () => {
    const s = await server(folder());
    const volume = async (name: string) => ((await s.state())["bodies"] as Said[]).find((b) => b["name"] === name)!["measures"].volume_mm3 as number;
    const base = (await s.run(...box("Bar", 40)))["feature"] as string;
    const pocket = (await s.run("solid.box", { corner: [5, 2, 0], length: 10, width: 6, height: 5, operation: "cut", targets: ["Bar"] }))["feature"] as string;
    const grouped = await s.run("timeline.move_to_group", { features: [base, pocket], name: "Bar with its pocket" });
    expect(grouped).toMatchObject({ members: [base, pocket], contiguous: true, evaluation_order: "unchanged" });
    expect((await s.read("document.inspect"))["groups"]).toMatchObject([{ group: grouped["group"], features: [base, pocket] }]);

    const frozen = await s.run("body.remove_history", { body: "Bar", name: "Frozen" });
    expect(frozen).toMatchObject({ body: "Frozen", provenance: { body: "Bar", maker: base, step: pocket } });
    const before = await s.state();
    const refused = await s.change("execute", { id: "timeline.delete", params: { features: [base] } });
    expect(refused["error"].context.impact.features.breaking.map((f: Said) => f["feature"])).toContain(pocket);
    expect(await s.state()).toEqual(before);
    const tried = await s.read("edit.try", { id: "timeline.delete", params: { features: [base], dependents: "delete" } });
    expect(tried["would"]).toBe("land");
    expect(await s.state()).toEqual(before);
    const gone = await s.change(tried["apply"].tool, tried["apply"].arguments);
    expect(gone["error"]).toBeUndefined();
    expect(gone["also_deleted"].map((f: Said) => f["feature"])).toEqual([pocket]);
    expect(await s.bodies()).toEqual(["Frozen"]);
    expect(await volume("Frozen")).toBeCloseTo(40 * 10 * 5 - 10 * 6 * 5, 6);
    expect((await s.read("document.inspect"))["groups"]).toBeUndefined();
    await s.run("edit.undo", {});
    expect(await s.bodies()).toEqual(["Bar", "Frozen"]);
  });

  it("goes on saving shapes where the bodies had none to save at first", async () => {
    const dir = folder(), s = await server(dir);
    expect(await s.save({ path: "part.nuocad", results: "shapes" })).toMatchObject({ results: "shapes" });
    await s.run(...box("Bar", 40));
    expect(await s.save({})).toMatchObject({ results: "shapes" });
    expect(await s.read("timeline.compare_saved")).toMatchObject({ saved: { with_shapes: true } });
  });

  for (const [what, target] of [["file", { path: "part.nuocad" }], ["folder", { path: "part", format: "directory" }]] as const) {
    it(`compares the design with its own saved ${what}, and takes a saved body back`, async () => {
      const dir = folder(), s = await server(dir);
      await s.run(...box("Bar", 40));
      expect((await s.call("read", { id: "timeline.compare_saved" }))["error"].what).toMatch(/none of its own yet/);
      expect(await s.save({ ...target })).not.toHaveProperty("results");
      expect((await s.call("read", { id: "timeline.compare_saved" }))["error"].what).toMatch(/results/);
      expect(await s.save({ results: "shapes" })).toMatchObject({ results: "shapes" });
      expect(await s.read("timeline.compare_saved")).toMatchObject({ of: "this_state", saved: { with_shapes: true } });
      // A later save goes on with what the file has, at the state saved.
      await s.run("solid.box", { corner: [0, 20, 0], length: 1, width: 1, height: 1, name: "Two" });
      expect(await s.read("timeline.compare_saved")).toMatchObject({ of: "earlier_state" });
      expect(await s.save({})).toMatchObject({ results: "shapes" });
      const compared = await s.read("timeline.compare_saved");
      expect(compared).toMatchObject({ of: "this_state" });
      expect(compared["bodies"].map((b: Said) => b["status"])).toEqual(["same", "same"]);
      const taken = await s.run("timeline.use_rebuilt", { use: "saved", bodies: ["Two"] });
      expect(taken["warnings"]).toEqual([]);
      expect(await s.bodies()).toEqual(["Bar", "Two"]);
      // Dropped when asked to, and the folder's file with it.
      expect(await s.save({ results: "none" })).not.toHaveProperty("results");
      if (what === "folder") expect(fs.existsSync(path.join(dir, "part", RESULTS_FILE))).toBe(false);
      else {
        const read = readDesignFile(fs.readFileSync(path.join(dir, "part.nuocad")));
        expect(read.ok && read.project.files.has(RESULTS_FILE)).toBe(false);
      }
    });

    it(`goes back to the saved ${what} and forward again, keeping no asset of it`, async () => {
      const dir = folder(), s = await server(dir);
      await s.run(...box("Bar", 40));
      await s.save({ ...target });
      await s.run("solid.box", { corner: [0, 20, 0], length: 1, width: 1, height: 1, name: "Two" });
      const revision = (await s.state())["revision"] as number;
      const tried = await s.read("edit.try", { id: "file.revert_saved", params: {} });
      expect(tried).toMatchObject({ would: "land", apply: { arguments: { id: "file.revert_saved", params: {} } } });
      expect(await s.bodies()).toEqual(["Bar", "Two"]);
      const stale = await s.call("execute", { id: "file.revert_saved", params: {}, intent: "back", expected_revision: revision - 1 });
      expect(stale["error"].code).toBe("Conflict");
      const back = await s.run("file.revert_saved", {});
      expect(back).toMatchObject({ already_there: false, shares_history: "whole" });
      expect(back["set_aside"].length).toBeGreaterThan(0);
      expect(await s.bodies()).toEqual(["Bar"]);
      expect(Object.keys((await s.assets()) as object)).toEqual([]);
      await s.run(back["recover"].id, back["recover"].params);
      expect(await s.bodies()).toEqual(["Bar", "Two"]);
    });
  }

  it("says when a bare log cannot hold results, and refuses a file outside its folder", async () => {
    const dir = folder(), s = await server(dir);
    await s.run(...box("Bar", 40));
    const saved = await s.save({ path: "part.jsonl", results: "measures" });
    expect(saved["warnings"].join()).toMatch(/bare log holds no results/);
    const out = await s.change("execute", { id: "file.revert_saved", params: { design: "../other.nuocad" } });
    expect(out["error"]).toMatchObject({ code: "BadParams", context: { pointer: "/params/design" } });
  });
});
