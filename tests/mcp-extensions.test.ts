// The MCP library's host half (docs/plans/2026-11-22-mcp-library.md, "Testing"): an embedding app registers an
// extension with a step, a read and an external command in a runtime served over a MessageChannel (as its worker serves
// it), builds its server with createServer and a handler for the external command, and a client of the MCP SDK reaches
// all three; a command registered later reaches the client too. Then the stage-4 tools that ride on the same units and
// handlers: batch, get_history, get_operation and the file tool of nuocad-mcp.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadCadRuntime, registerExtension, RuntimeClient, type Transport } from "../src/lib/index.js";
import { callTool, definePrompt, defineResource, nuocadTools, toolContext, type ToolContext } from "../src/lib/mcp.js";
import { createServer, nodeFileHandlers, nodeImageReader } from "../src/lib/mcp-server.js";
import { defineCommand, length, object } from "../src/lib/sdk.js";
import { serveRuntime, type WorkerScope } from "../src/lib/worker.js";
import { IMAGE_PATH_COMMANDS as TOOLS_IMAGE_PATH_COMMANDS } from "../src/mcp/tools.js";
import { IMAGE_PATH_COMMANDS } from "../src/ops/canvasops.js";
import { ANALYSE, AREA, PLATE, registerFixture } from "./extension-fixture.js";
import { encodePng } from "./image-fixtures.js";

const ROOT = path.resolve(import.meta.dirname, "..");
/** The plate's body after its last entry (tests/sessions/plate.golden.json). */
const PLATE_VOLUME_MM3 = 19585.398163397447;

beforeAll(() => registerFixture());

const cleanups: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A runtime served as a host's worker serves it, and an agent's client of it over a MessagePort. */
async function workerRuntime(): Promise<RuntimeClient> {
  const listeners: ((e: MessageEvent) => void)[] = [];
  const scope: WorkerScope = { postMessage: () => undefined, addEventListener: (_t, l) => void listeners.push(l) };
  const served = serveRuntime({}, {}, scope);
  const { port1, port2 } = new MessageChannel();
  for (const l of listeners) l({ data: { nuocad: 1, kind: "connect", port: port2 } } as MessageEvent);
  await served;
  const client = new RuntimeClient(port1);
  await client.ready;
  cleanups.push(() => port1.close());
  return client;
}

async function connect(server: ReturnType<typeof createServer>): Promise<Client> {
  const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0" });
  await server.connect(serverEnd);
  await client.connect(clientEnd);
  cleanups.push(() => client.close());
  return client;
}

const text = (r: Record<string, unknown>): string => (r["content"] as { text: string }[])[0]!.text;

describe("an embedding app builds its server", () => {
  // Value: protects=the stage-4 acceptance line for hosts: over a runtime in a worker, a client of the SDK sees the
  // host's server, finds the extension's step, read and external command through list_commands and describe_command,
  // builds a plate with the step, answers the read, and runs the external command through the host's handler, which reads
  // through the runtime and answers with the revision it read; an external command without a handler is absent and
  // refused as Unavailable; a command registered after the client connected brings tools/list_changed and runs through
  // execute; fails_when=the server imports the registry instead of asking the runtime (a late command is missed), the
  // external tool skips the runtime's check, or an unhandled command is offered; why_new=extensions, the external tool
  // and the pushed registration are new; seam=a MessageChannel runtime and InMemoryTransport.
  it("reaches an extension's step, read and external command, and a command registered later", async () => {
    const ctx = toolContext(await workerRuntime());
    const seen: unknown[] = [];
    const server = createServer({
      name: "test-host",
      version: "1.0.0",
      context: ctx,
      tools: nuocadTools({
        external: {
          [ANALYSE]: async (params, h) => {
            seen.push(params);
            const area = await h.read(AREA, { step: params["step"] });
            if (!area.ok) return { structured: null, error: area.error };
            const a = (area.value.value as { area_mm2: number }).area_mm2;
            return { structured: { stress: ((params["load"] as number | undefined) ?? 100) / a }, revision: area.value.revision };
          },
        },
      }),
      resources: [defineResource({ uriTemplate: "test://plates/{name}", name: "plates", read: async (_u, v) => `plate ${v["name"]}` })],
      prompts: [definePrompt({ name: "plate", description: "A plate", render: () => "Build a plate." })],
    });
    const client = await connect(server);
    expect(client.getServerVersion()?.name).toBe("test-host");
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("external");
    expect(names).not.toContain("file"); // no file handlers here

    const listed = await client.callTool({ name: "list_commands", arguments: { filter: ["test.nuocad.plate/*"] } });
    expect((listed.structuredContent as { commands: { id: string; effects: string }[] }).commands).toEqual([
      expect.objectContaining({ id: PLATE, effects: "mutating" }),
      expect.objectContaining({ id: AREA, effects: "read-only" }),
      expect.objectContaining({ id: ANALYSE, effects: "external" }),
    ]);
    const described = await client.callTool({ name: "describe_command", arguments: { id: PLATE } });
    // A step's number takes an expression over the design's parameters too (step P1).
    expect(described.structuredContent).toMatchObject({ registered: true, params: { properties: { width: { anyOf: [{ "x-kind": "length" }, { "x-kind": "expression" }] } } } });
    expect(text(await client.callTool({ name: "describe_command", arguments: { id: ANALYSE } }))).toContain("call through external");

    const built = await client.callTool({ name: "execute", arguments: { id: PLATE, params: { width: 40, depth: 25, thickness: 4 }, intent: "a plate", expected_revision: 0 } });
    expect(built.isError, text(built)).toBeUndefined();
    const plate = built.structuredContent as { feature: string; revision: number; generated: Record<string, string> };
    expect(Object.keys(plate.generated)).toEqual(["sketch", "outline", "finish", "body"]);
    expect((await client.callTool({ name: "read", arguments: { id: AREA, params: { step: plate.feature } } })).structuredContent).toEqual({ value: { area_mm2: 1000 }, revision: plate.revision });

    const analysed = await client.callTool({ name: "external", arguments: { id: ANALYSE, params: { step: plate.feature, load: 500 } } });
    expect(analysed.structuredContent).toEqual({ stress: 0.5, revision: plate.revision });
    expect(seen).toEqual([{ step: plate.feature, load: 500 }]);
    // The runtime checks the params before the handler runs: a bad one never reaches it.
    expect((await client.callTool({ name: "external", arguments: { id: ANALYSE, params: { step: plate.feature, load: "heavy" } } })).structuredContent).toMatchObject({ error: { code: "BadParams", context: { pointer: "/load" } } });
    expect((await client.callTool({ name: "execute", arguments: { id: ANALYSE, params: {}, intent: "x", expected_revision: plate.revision } })).structuredContent).toMatchObject({ error: { code: "BadParams" } });
    expect(text(await client.callTool({ name: "execute", arguments: { id: ANALYSE, params: {}, intent: "x", expected_revision: plate.revision } }))).toContain("call external");

    // A server without a handler for it neither lists nor runs the external command.
    const bare = await connect(createServer({ name: "bare", version: "0", context: ctx, tools: nuocadTools() }));
    const bareList = (await bare.callTool({ name: "list_commands", arguments: { filter: ["test.nuocad.plate/*"] } })).structuredContent as { commands: { id: string }[] };
    expect(bareList.commands.map((c) => c.id)).toEqual([PLATE, AREA]);
    expect((await bare.callTool({ name: "describe_command", arguments: { id: ANALYSE } })).structuredContent).toMatchObject({ error: { code: "Unavailable" } });
    expect((await bare.callTool({ name: "execute", arguments: { id: ANALYSE, params: {}, intent: "x", expected_revision: plate.revision } })).structuredContent).toMatchObject({ error: { code: "Unavailable" } });

    // A command registered now: the runtime pushes the count, the server tells the client, execute's description names it.
    let changed = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => void changed++);
    const cube = defineCommand({ id: "test.late/cube", effects: "mutating", summary: "A cube.", params: object({ size: length() }), result: object({}), build: (v) => [
      { local: "s", command: "sketch.create", params: { plane: "XY" } },
      { local: "r", command: "sketch.rectangle.two_point", params: { p0: [100, 0], p1: [100 + v.size, v.size] } },
      { local: "f", command: "sketch.finish", params: {} },
      { local: "b", command: "solid.extrude", params: { distance: v.size, name: "Cube" } },
    ] });
    registerExtension({ id: "test.late", version: "0.1.0", commands: [cube] });
    await expect.poll(() => changed).toBe(1);
    const execute = (await client.listTools()).tools.find((t) => t.name === "execute")!;
    expect(execute.description).toContain("test.late/cube");
    const late = await client.callTool({ name: "execute", arguments: { id: "test.late/cube", params: { size: 3 }, intent: "a cube", expected_revision: ctx.revision } });
    expect(late.isError, text(late)).toBeUndefined();
  });
});

describe("a command registered while a context holds the list", () => {
  // Value: protects=a step registered just now runs through execute at once, before the runtime's commands.changed
  // notice reached the context (it arrives a microtask later in process, later still over a port): a lookup that misses
  // the kept list asks the runtime again before refusing; fails_when=the tools refuse a registered id as unknown until
  // the notice lands (found by scripts/package-check.sh: register, then call, under Node); why_new=regression;
  // seam=toolContext over a CadRuntime in process.
  it("runs it without waiting for the notice", async () => {
    const ctx = toolContext(await loadCadRuntime());
    const tools = nuocadTools();
    await callTool(tools, "list_commands", {}, ctx); // the context keeps this list
    const slab = defineCommand({ id: "test.now/slab", effects: "mutating", summary: "A slab.", params: object({ size: length() }), result: object({}), build: (v) => [
      { local: "s", command: "sketch.create", params: { plane: "XY" } },
      { local: "r", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [v.size, v.size] } },
      { local: "f", command: "sketch.finish", params: {} },
      { local: "b", command: "solid.extrude", params: { distance: 1 } },
    ] });
    registerExtension({ id: "test.now", version: "1.0.0", commands: [slab] });
    const r = await callTool(tools, "execute", { id: "test.now/slab", params: { size: 5 }, intent: "a slab", expected_revision: 0 }, ctx);
    expect(r.isError, r.text).toBeUndefined();
    expect((await callTool(tools, "describe_command", { id: "test.now/slab" }, ctx)).isError).toBeUndefined();
  });
});

describe("batch, get_history and get_operation", () => {
  // Value: protects=the batch tool lands several steps as one change with $n references, refuses one outside the pick
  // before anything runs, and rolls back on a failing step; get_history lists the entries with their unit and whether
  // they are on the path; get_operation answers committed for a batch's operationId and unknown otherwise;
  // fails_when=the tool maps steps wrongly (id vs command), a refusal leaves a partial batch, or history hides undone
  // entries; why_new=the three tools are new; seam=callTool over a runtime in process.
  it("lands a batch as one, and reads how the design was built", async () => {
    const ctx: ToolContext = toolContext(await loadCadRuntime());
    const tools = nuocadTools();
    const steps = [
      { id: "sketch.create", params: { plane: "XY" } },
      { id: "sketch.rectangle.two_point", params: { sketch: "$0", p0: [0, 0], p1: [10, 10] } },
      { id: "sketch.finish", params: { sketch: "$0" } },
      { id: "solid.extrude", params: { sketch: "$0", distance: 2 }, intent: "thickness" },
    ];
    const r = await callTool(tools, "batch", { steps, intent: "a tile", expected_revision: 0, operationId: "tile-1" }, ctx);
    expect(r.isError, r.text).toBeUndefined();
    expect(r.structured).toMatchObject({ revision: 4, operationId: "tile-1", batch: [{}, {}, {}, {}] });
    expect((await callTool(tools, "get_operation", { operationId: "tile-1" }, ctx)).structured).toMatchObject({ status: "committed", revision: 4 });
    expect((await callTool(tools, "get_operation", { operationId: "never" }, ctx)).structured).toEqual({ status: "unknown" });

    const failed = await callTool(tools, "batch", { steps: [{ id: "sketch.create", params: { plane: "XY" } }, { id: "sketch.finish" }, { id: "solid.extrude", params: { distance: 1 } }], intent: "an empty extrude", expected_revision: 4 }, ctx);
    expect(failed.structured).toMatchObject({ error: { context: { index: 2, rolled_back: true } } });
    const picked = nuocadTools({ commands: ["sketch.*"] });
    expect((await callTool(picked, "batch", { steps: [{ id: "solid.extrude", params: {} }], intent: "x", expected_revision: 4 }, ctx)).structured).toMatchObject({ error: { code: "UnknownCommand", context: { index: 0 } } });

    await callTool(tools, "execute", { id: "edit.undo", params: {}, intent: "undo the tile", expected_revision: 4 }, ctx);
    const history = (await callTool(tools, "get_history", {}, ctx)).structured as { revision: number; entries: { kind: string; unit?: string; onPath: boolean; command?: string }[] };
    expect(history.revision).toBe(5);
    expect(history.entries.slice(0, 4).map((e) => [e.command, e.unit, e.onPath])).toEqual([["sketch.create", "tile-1", false], ["sketch.rectangle.two_point", "tile-1", false], ["sketch.finish", "tile-1", false], ["solid.extrude", "tile-1", false]]);
    expect(history.entries.at(-1)).toMatchObject({ kind: "head", to: -1 });
    expect(((await callTool(tools, "get_history", { since: 3, limit: 1 }, ctx)).structured as { entries: unknown[]; omitted: number })).toMatchObject({ entries: [{ kind: "head" }], omitted: 1 });
    expect((await callTool(tools, "get_history", { limit: 0 }, ctx)).isError).toBe(true);
  });
});

describe("the file tool", () => {
  function copyPlate(): { dir: string; file: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-files-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "plate.nuocad");
    fs.copyFileSync(path.join(ROOT, "tests/sessions/plate.nuocad"), file);
    return { dir, file };
  }

  // Value: protects=file.save writes the design the agent changed back to its file (and to a new path, which becomes the
  // design's file), keeping the project's other files, and doc.open opens one in its place; paths outside the file's
  // directory, through a link or `..`, are refused; fails_when=save writes the log as opened rather than as changed, drops
  // the project's assets, or a path escapes the directory (an agent overwrites the user's files); why_new=the file tool
  // and its Node handlers are new; seam=nodeFileHandlers over a temp directory; no_claim=Windows paths.
  it("saves and opens designs inside the design's directory only", async () => {
    const { dir, file } = copyPlate();
    const runtime = await loadCadRuntime();
    const { readProject } = await import("../src/lib/index.js");
    const project = readProject(new Uint8Array(fs.readFileSync(file)));
    if (!project.ok) throw new Error(project.error.what);
    runtime.handle({ kind: "open", log: project.project.log });
    const ctx = toolContext(runtime);
    const tools = nuocadTools({ files: nodeFileHandlers({ root: dir, file, project: project.project }) });
    expect(tools.map((t) => t.name)).toContain("file");
    const state = (await callTool(tools, "get_state", {}, ctx)).structured as { revision: number };
    await callTool(tools, "execute", { id: "edit.undo", params: {}, intent: "undo the last step", expected_revision: state.revision }, ctx);
    const saved = await callTool(tools, "file", { id: "file.save", params: {} }, ctx);
    expect(saved.structured).toMatchObject({ path: "plate.nuocad", revision: state.revision + 1 });
    const again = readProject(new Uint8Array(fs.readFileSync(file)));
    if (!again.ok) throw new Error(again.error.what);
    expect(again.project.log).not.toBe(project.project.log);
    expect([...again.project.files.keys()]).toEqual([...project.project.files.keys()]);

    expect((await callTool(tools, "file", { id: "file.save", params: { path: "copy.nuocad" } }, ctx)).structured).toMatchObject({ path: "copy.nuocad" });
    expect(fs.existsSync(path.join(dir, "copy.nuocad"))).toBe(true);
    const opened = await callTool(tools, "file", { id: "doc.open", params: { path: "plate.nuocad" } }, ctx);
    expect(opened.structured).toMatchObject({ path: "plate.nuocad", revision: state.revision + 1 });

    expect((await callTool(tools, "file", { id: "file.save", params: { path: "../outside.nuocad" } }, ctx)).structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("outside") } });
    fs.symlinkSync(os.tmpdir(), path.join(dir, "escape"));
    expect((await callTool(tools, "file", { id: "file.save", params: { path: "escape/x.nuocad" } }, ctx)).structured).toMatchObject({ error: { code: "BadParams" } });
    expect((await callTool(tools, "file", { id: "file.save", params: { path: "x.step" } }, ctx)).isError).toBe(true);
    expect((await callTool(tools, "file", { id: "doc.open", params: { path: "missing.nuocad" } }, ctx)).structured).toMatchObject({ error: { what: expect.stringContaining("no such file") } });
    expect((await callTool(tools, "file", { id: "doc.open", params: {} }, ctx)).structured).toMatchObject({ error: { code: "BadParams", context: { pointer: "/path" } } });
  });

  // Value: protects=an agent inserts a canvas from an image file in one call (the server reads the file, puts its bytes
  // in the design's assets and names the asset), in execute and in batch, the bytes stored once; file.save keeps the
  // image in the project and doc.open brings it back; files outside the directory, missing files, directories and SVGs
  // are refused as values; a bare log that would lose the image is refused; fails_when=the core is handed a file path,
  // an asset is saved twice or not at all, the reader throws or reads outside its root; why_new=canvases are new (plan
  // scans P3); seam=nuocadTools with nodeImageReader and nodeFileHandlers over a temp directory; no_claim=JPEG decoding.
  it("inserts a canvas from an image file and saves the image in the project", async () => {
    const { dir, file } = copyPlate();
    const calls = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/sessions/canvases.calls.json"), "utf8")) as { assets: string[] };
    fs.writeFileSync(path.join(dir, "plan.png"), Buffer.from(calls.assets[0]!, "base64"));
    fs.writeFileSync(path.join(dir, "drawing.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    fs.mkdirSync(path.join(dir, "sub"));
    const runtime = await loadCadRuntime();
    const { readProject } = await import("../src/lib/index.js");
    const project = readProject(new Uint8Array(fs.readFileSync(file)));
    if (!project.ok) throw new Error(project.error.what);
    runtime.handle({ kind: "open", log: project.project.log });
    const ctx = toolContext(runtime);
    const tools = nuocadTools({ files: nodeFileHandlers({ root: dir, file, project: project.project }), images: nodeImageReader({ root: dir }) });
    const revision = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
    const insert = (p: string, rev: number) => callTool(tools, "execute", { id: "canvas.insert", params: { path: p, width: 50 }, intent: "a reference image", expected_revision: rev }, ctx);

    const one = await insert("plan.png", await revision());
    expect(one.structured).toMatchObject({ canvas: expect.any(String), name: "Canvas1", pixels: [40, 20] });
    const both = await callTool(tools, "batch", { steps: [{ id: "canvas.insert", params: { path: "plan.png", name: "Again" } }, { id: "canvas.edit", params: { canvas: "Again", opacity: 0.9 } }], intent: "the same image twice", expected_revision: await revision() }, ctx);
    expect(both.isError).toBeFalsy();
    const state = (await callTool(tools, "get_state", {}, ctx)).structured as { canvases: { name: string; asset: string; opacity: number }[] };
    expect(state.canvases.map((c) => [c.name, c.opacity])).toEqual([["Canvas1", 0.5], ["Again", 0.9]]);
    expect(state.canvases[0]!.asset).toMatch(/^assets\/[0-9a-f]{64}\.png$/);
    expect(state.canvases[1]!.asset).toBe(state.canvases[0]!.asset);

    const away = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-away-"));
    cleanups.push(() => fs.rmSync(away, { recursive: true, force: true }));
    fs.copyFileSync(path.join(dir, "plan.png"), path.join(away, "plan.png"));
    for (const [given, what] of [[path.join(away, "plan.png"), "outside"], [path.relative(dir, path.join(away, "plan.png")), "outside"], ["missing.png", "no such file"], ["sub", "not a file"], ["drawing.svg", "SVG"]] as const) {
      const r = await insert(given, await revision());
      expect(r.structured, given).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining(what), context: { pointer: "/params/path" } } });
    }

    expect((await callTool(tools, "file", { id: "file.save", params: { path: "plan.jsonl" } }, ctx)).structured).toMatchObject({ error: { what: expect.stringContaining("save it as a project") } });
    await callTool(tools, "file", { id: "file.save", params: {} }, ctx);
    const saved = readProject(new Uint8Array(fs.readFileSync(file)));
    if (!saved.ok) throw new Error(saved.error.what);
    expect([...saved.project.files.keys()].filter((k) => k.startsWith("assets/"))).toEqual([state.canvases[0]!.asset]);
    const opened = await callTool(tools, "file", { id: "doc.open", params: { path: "plate.nuocad" } }, ctx);
    expect(opened.structured).not.toHaveProperty("error");
    expect(JSON.stringify(opened.structured)).not.toContain("E_ASSET_MISSING");
    const reopened = (await callTool(tools, "get_state", {}, ctx)).structured as { canvases: { asset: string }[] };
    expect(reopened.canvases.map((c) => c.asset)).toEqual([state.canvases[0]!.asset, state.canvases[0]!.asset]);
    expect(runtime.handle({ kind: "asset", name: state.canvases[0]!.asset })).toMatchObject({ ok: true, bytes: new Uint8Array(fs.readFileSync(path.join(dir, "plan.png"))) });
    // A name that only starts with two dots is inside the directory (code review 2026-12-14).
    fs.copyFileSync(path.join(dir, "plan.png"), path.join(dir, "..scan.png"));
    expect((await insert("..scan.png", await revision())).structured).toMatchObject({ canvas: expect.any(String) });
  });

  // Value: protects=canvas.decal's `path` names an image file as canvas.insert's does (execute and batch), and an amend
  // of a canvas's step to a new image file reads that file too; fails_when=only canvas.insert's path is read, so the core
  // is handed a file path and refuses it, saying the MCP server reads files; why_new=code review 2026-12-14 (the reader
  // knew canvas.insert alone); seam=nuocadTools with nodeImageReader over a temp directory; no_claim=how a decal draws.
  it("reads a decal's image file, and the new image file of an amended canvas", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-images-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const calls = JSON.parse(fs.readFileSync(path.join(ROOT, "tests/sessions/canvases.calls.json"), "utf8")) as { assets: string[] };
    fs.writeFileSync(path.join(dir, "plan.png"), Buffer.from(calls.assets[0]!, "base64"));
    fs.writeFileSync(path.join(dir, "small.png"), encodePng(4, 2, new Uint8Array(4 * 2 * 4).fill(200)));
    const ctx = toolContext(await loadCadRuntime());
    const tools = nuocadTools({ images: nodeImageReader({ root: dir }) });
    const revision = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
    const canvases = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { canvases: { name: string; asset: string; pixels: number[] }[] }).canvases;
    // A 30 × 30 × 10 box: decals go on its top face.
    const box = [["sketch.create", { plane: "XY" }], ["sketch.rectangle.two_point", { p0: [0, 0], p1: [30, 30] }], ["sketch.finish", {}], ["solid.extrude", { distance: 10, name: "Box" }]] as const;
    expect((await callTool(tools, "batch", { steps: box.map(([id, params]) => ({ id, params })), intent: "a box", expected_revision: await revision() }, ctx)).isError).toBeFalsy();

    const decal = await callTool(tools, "execute", { id: "canvas.decal", params: { path: "plan.png", face: [15, 15, 10], width: 20 }, intent: "a label", expected_revision: await revision() }, ctx);
    expect(decal.structured).toMatchObject({ canvas: expect.any(String), name: "Decal1" });
    const batched = await callTool(tools, "batch", { steps: [{ id: "canvas.decal", params: { path: "plan.png", face: [5, 5, 10], width: 5 } }], intent: "another label", expected_revision: await revision() }, ctx);
    expect(batched.structured).not.toHaveProperty("error");
    expect((await canvases()).map((c) => [c.name, c.pixels])).toEqual([["Decal1", [40, 20]], ["Decal2", [40, 20]]]);

    const step = (decal.structured as { canvas: string }).canvas;
    const amended = await callTool(tools, "amend", { step_id: step, params: { path: "small.png" }, intent: "a smaller label", expected_revision: await revision() }, ctx);
    expect(amended.structured).not.toHaveProperty("error");
    const [first, second] = await canvases();
    expect(first).toMatchObject({ name: "Decal1", pixels: [4, 2], asset: expect.stringMatching(/^assets\/[0-9a-f]{64}\.png$/) });
    expect(first!.asset).not.toBe(second!.asset);
    // A file the reader refuses is refused at the amend's path, the design as it was.
    expect((await callTool(tools, "amend", { step_id: step, params: { path: "missing.png" }, intent: "a label", expected_revision: await revision() }, ctx)).structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("no such file"), context: { pointer: "/params/path" } } });
    expect((await canvases())[0]!.pixels).toEqual([4, 2]);
  });

  // The MCP tools layer repeats the op layer's set of commands whose `path` names an image (it loads no op layer).
  it("reads image files for every command the op layer says takes one", () => {
    expect([...TOOLS_IMAGE_PATH_COMMANDS].sort()).toEqual([...IMAGE_PATH_COMMANDS].sort());
  });

  // Value: protects=a link inside the directory to a file outside it is never followed out: doc.open of it is refused
  // and the design stays, and file.save to it replaces the link with the design's file, leaving the outside file as it
  // was; fails_when=open reads through the link (an agent loads any file the user can read), or save writes through it
  // (a write in place instead of beside-and-rename overwrites the user's file outside); why_new=only a linked directory
  // and `..` were refused; seam=nodeFileHandlers over a temp directory; no_claim=Windows links and junctions.
  it("never follows a linked file out of the directory", async () => {
    const { dir, file } = copyPlate();
    const away = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-away-"));
    cleanups.push(() => fs.rmSync(away, { recursive: true, force: true }));
    const outside = path.join(away, "theirs.nuocad");
    fs.copyFileSync(file, outside);
    const theirs = fs.readFileSync(outside);
    const link = path.join(dir, "link.nuocad");
    fs.symlinkSync(outside, link);
    const ctx = toolContext(await loadCadRuntime());
    const tools = nuocadTools({ files: nodeFileHandlers({ root: dir }) });
    await callTool(tools, "execute", { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0 }, ctx);

    const opened = await callTool(tools, "file", { id: "doc.open", params: { path: "link.nuocad" } }, ctx);
    expect(opened.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("outside") } });
    expect(((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number; steps: unknown[] })).toMatchObject({ revision: 1, steps: [{}] });

    const saved = await callTool(tools, "file", { id: "file.save", params: { path: "link.nuocad" } }, ctx);
    expect(saved.isError, saved.text).toBeUndefined();
    expect(saved.structured).toMatchObject({ path: "link.nuocad", revision: 1 });
    expect(fs.readFileSync(outside).equals(theirs)).toBe(true);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(false);
  });

  // Value: protects=the file handlers' other refusals and the bare log: a save of a design that has no file yet asks for
  // a path, a .jsonl save writes the log alone and opens again at its revision, and a file that is no design is refused
  // with the design that was open kept; fails_when=a save without a file writes somewhere (or throws), .jsonl gets the
  // zip container, or a refused open replaces the design; why_new=only a design opened from a .nuocad was saved, and
  // only a missing file was opened; seam=nodeFileHandlers over a temp directory; no_claim=none beyond protects.
  it("asks for a path, saves a bare log, and keeps the design when a file is no design", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-files-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const ctx = toolContext(await loadCadRuntime());
    const tools = nuocadTools({ files: nodeFileHandlers({ root: dir }) });
    await callTool(tools, "execute", { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0 }, ctx);
    await callTool(tools, "execute", { id: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [10, 5] }, intent: "an outline", expected_revision: 1 }, ctx);

    const nowhere = await callTool(tools, "file", { id: "file.save", params: {} }, ctx);
    expect(nowhere.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("no file yet"), context: { pointer: "/path" } } });
    expect(fs.readdirSync(dir)).toEqual([]);

    const saved = await callTool(tools, "file", { id: "file.save", params: { path: "design.jsonl" } }, ctx);
    expect(saved.structured).toMatchObject({ path: "design.jsonl", revision: 2 });
    const bytes = fs.readFileSync(path.join(dir, "design.jsonl"));
    expect((saved.structured as { bytes: number }).bytes).toBe(bytes.length);
    expect(bytes.toString("utf8")).toMatch(/^\{"kind":"header"/);
    expect(fs.readdirSync(dir)).toEqual(["design.jsonl"]); // the temporary file was renamed over it

    // Bytes that are no project and no log (refused by the handler), and text that is no log (refused by the runtime).
    fs.writeFileSync(path.join(dir, "binary.nuocad"), new Uint8Array([0xff, 0xfe, 0x00, 0x81]));
    fs.writeFileSync(path.join(dir, "notes.jsonl"), "not a design");
    const binary = await callTool(tools, "file", { id: "doc.open", params: { path: "binary.nuocad" } }, ctx);
    expect(binary.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("binary.nuocad: "), context: { pointer: "/path" } } });
    expect((await callTool(tools, "file", { id: "doc.open", params: { path: "notes.jsonl" } }, ctx)).structured).toMatchObject({ error: { code: "BadParams" } });
    expect(((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number; steps: unknown[] })).toMatchObject({ revision: 2, steps: [{}, {}] });

    await callTool(tools, "execute", { id: "sketch.cancel", params: {}, intent: "drop it", expected_revision: 2 }, ctx);
    const reopened = await callTool(tools, "file", { id: "doc.open", params: { path: "design.jsonl" } }, ctx);
    expect(reopened.structured).toMatchObject({ path: "design.jsonl", revision: 2 });
    expect(((await callTool(tools, "get_state", {}, ctx)).structured as { steps: unknown[] }).steps).toHaveLength(2);
  });

  // Value: protects=file.save refuses, and writes nothing, a project past the bounds a reader keeps and a save whose
  // directory moved after it was checked: each comes back as a BadParams refusal at /path and the design's existing file
  // keeps its bytes; fails_when=writeProject's ProjectBoundsError escapes as an internal error, or a save writes (or
  // half-writes) the old file or into the directory swapped in; why_new=the final read-only review of PR #66 (the
  // file.save bound refusal had no test); seam=nodeFileHandlers' file.save with a stubbed runtime answer; no_claim=a
  // swap between the directory check and the rename itself (the window the check narrows, not one a test can time).
  it("refuses a save past the bounds or into a moved directory and keeps the old file", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-bounds-")));
    const away = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-away-")));
    cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }), () => fs.rmSync(away, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, "work"));
    const ctx = toolContext(await loadCadRuntime());
    const save = nodeFileHandlers({ root })["file.save"]!;
    await callTool(nuocadTools(), "execute", { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch", expected_revision: 0 }, ctx);
    expect(await save({ path: "work/design.nuocad" }, ctx)).toMatchObject({ structured: { path: path.join("work", "design.nuocad"), revision: 1 } });
    const target = path.join(root, "work", "design.nuocad");
    const before = fs.readFileSync(target);
    // The runtime's log with the assets `assets` gives: a stub of the one request file.save makes.
    const answering = (assets: Record<string, Uint8Array>): ToolContext => ({ ...ctx, request: async (req) => ({ ...(await ctx.request(req)), ...(req.kind === "log" ? { assets } : {}) }) }) as ToolContext;
    // More parts than a project may hold (MAX_ENTRIES, 10,000): writeProject's ProjectBoundsError, refused.
    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i <= 10_000; i++) many[`assets/${i.toString(16).padStart(64, "0")}.png`] = new Uint8Array([i & 255]);
    const bounded = await save({ path: "work/design.nuocad" }, answering(many));
    expect(bounded).toMatchObject({ structured: null, error: { code: "BadParams", what: expect.stringContaining("more than the 10000 a project may hold"), context: { pointer: "/path" } } });
    expect(fs.readFileSync(target).equals(before)).toBe(true);
    // The directory swapped for a link out of the root after it was checked (as the save reads the runtime's assets):
    // refused, nothing written in either place.
    const swapping: Record<string, Uint8Array> = {};
    Object.defineProperty(swapping, "assets/" + "0".repeat(64) + ".png", {
      enumerable: true,
      get: () => {
        fs.renameSync(path.join(root, "work"), path.join(root, "moved"));
        fs.symlinkSync(away, path.join(root, "work"));
        return new Uint8Array([1]);
      },
    });
    const moved = await save({ path: "work/design.nuocad" }, answering(swapping));
    expect(moved).toMatchObject({ structured: null, error: { code: "BadParams", what: expect.stringContaining("its directory changed while the design was saved"), context: { pointer: "/path" } } });
    expect(fs.readFileSync(path.join(root, "moved", "design.nuocad")).equals(before)).toBe(true);
    expect(fs.readdirSync(path.join(root, "moved"))).toEqual(["design.nuocad"]);
    expect(fs.readdirSync(away)).toEqual([]);
  });

  // Value: protects=nuocad-mcp serves the file tool over stdio: an agent saves the plate it changed back to the file it
  // was started with, named relative to the working directory with a directory in it (as a person types it);
  // fails_when=the command passes no file handlers, the wrong root, or resolves the file's directory twice (the save
  // is then refused, or writes another file); why_new=the command gained the tool; seam=a child process over stdio.
  it("lets an agent of nuocad-mcp save the design it changed", async () => {
    const { dir, file } = copyPlate();
    const client = new Client({ name: "stdio-files", version: "0" });
    const typed = path.join(path.basename(dir), path.basename(file));
    await client.connect(new StdioClientTransport({ command: "bun", args: [path.join(ROOT, "src/lib/nuocad-mcp.ts"), typed], cwd: path.dirname(dir), stderr: "ignore" }));
    cleanups.push(() => client.close());
    const before = fs.readFileSync(file);
    const r = await client.callTool({ name: "file", arguments: { id: "file.save", params: {} } });
    expect(r.isError, text(r)).toBeUndefined();
    expect(fs.readFileSync(file).equals(before)).toBe(false);
    const m = await client.callTool({ name: "read", arguments: { id: "inspect.measure" } });
    expect((m.structuredContent as { value: { bodies: { measures: { volume_mm3: number } }[] } }).value.bodies[0]!.measures.volume_mm3).toBeCloseTo(PLATE_VOLUME_MM3, 6);
  });
});
