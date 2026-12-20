// The MCP host writing exports (step M4's open item in docs/plans/2026-11-18-extensions-mesh-assemblies.md) and Also save
// as (upstream also_export): nuocad-mcp's file tool takes file.save_mesh and sketch.export_dxf with a `path` and writes
// the file inside its directory, with an export record kept with the design; file.save writes the design's Also save as
// files beside it, their records in the design file it writes. Each case runs the tools over the plate session copied to
// a temp directory, as tests/mcp-extensions.test.ts's file tool cases do.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCadRuntime, readProject } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext, type ToolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers } from "../src/lib/mcp-server.js";
import { evidenceOf, findEvidence } from "../src/project/evidence.js";
import { siblingName, stemOf } from "../src/project/alsoExport.js";
import { sha256Bytes } from "../src/util/sha256.js";
import type { Tool } from "../src/mcp/tool.js";

const ROOT = path.resolve(import.meta.dirname, "..");

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

/** The plate (one body, Body1, and its sketch) opened from a copy in a temp directory, served with the file handlers. */
async function plate(): Promise<{ dir: string; file: string; tools: Tool[]; ctx: ToolContext; revision: () => Promise<number> }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-exports-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "plate.nuocad");
  fs.copyFileSync(path.join(ROOT, "tests/sessions/plate.nuocad"), file);
  const project = readProject(new Uint8Array(fs.readFileSync(file)));
  if (!project.ok) throw new Error(project.error.what);
  const runtime = await loadCadRuntime();
  runtime.handle({ kind: "open", log: project.project.log });
  const ctx = toolContext(runtime);
  const tools = nuocadTools({ files: nodeFileHandlers({ root: dir, file, project: project.project }) });
  const revision = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { revision: number }).revision;
  return { dir, file, tools, ctx, revision };
}

/** The design file's export records as written on disk. */
function recordsIn(file: string) {
  const read = readProject(new Uint8Array(fs.readFileSync(file)));
  if (!read.ok) throw new Error(read.error.what);
  return { project: read.project, records: evidenceOf(read.project).records };
}

describe("exports written by the MCP host", () => {
  // A mesh written to a path is the same file the read returns, its format taken from the extension and its solid
  // named after the file stem (upstream file.export); its record names the file's hash and the revision, and goes into
  // the design file at the next save, so the file can be traced back to the design state that made it.
  it("writes an STL or 3MF to a path inside its directory and records it", async () => {
    const { dir, file, tools, ctx, revision } = await plate();
    const rev = await revision();
    const r = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "out/part.stl" } }, ctx);
    expect(r.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("directory does not exist") } });
    fs.mkdirSync(path.join(dir, "out"));
    const stl = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "out/part.stl" } }, ctx);
    expect(stl.isError).toBeFalsy();
    const written = new Uint8Array(fs.readFileSync(path.join(dir, "out/part.stl")));
    expect(stl.structured).toMatchObject({ format: "StlBinary", name: "part", path: "out/part.stl", bytes: written.length, sha256: sha256Bytes(written), evidence: "x1", revision: rev });
    expect(stl.structured).not.toHaveProperty("data");
    // The same file the read gives (the read answers base64).
    const read = await callTool(tools, "read", { id: "file.save_mesh", params: { name: "part" } }, ctx);
    expect(Buffer.from((read.structured as { value: { data: string } }).value.data, "base64").equals(Buffer.from(written))).toBe(true);

    const threeMf = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "part.3MF", units: "cm" } }, ctx);
    expect(threeMf.structured).toMatchObject({ format: "ThreeMf", units: "cm", path: "part.3MF", evidence: "x2" });
    expect(fs.readFileSync(path.join(dir, "part.3MF")).subarray(0, 2).toString()).toBe("PK");

    // Replaced in one rename, no staging file left behind.
    fs.writeFileSync(path.join(dir, "old.stl"), "old");
    await callTool(tools, "file", { id: "file.save_mesh", params: { path: "old.stl", ascii: true } }, ctx);
    expect(fs.readFileSync(path.join(dir, "old.stl"), "utf8")).toMatch(/^solid old\n/);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);

    // Nothing on disk changes until the design is saved; then its file holds the three records.
    expect(recordsIn(file).records).toEqual([]);
    expect((await callTool(tools, "file", { id: "file.save", params: {} }, ctx)).isError).toBeFalsy();
    const { project, records } = recordsIn(file);
    expect(records.map((x) => [x.id, x.command, x.rev, x.files[0]!.name])).toEqual([
      ["x1", "file.save_mesh", rev, "out/part.stl"],
      ["x2", "file.save_mesh", rev, "part.3MF"],
      ["x3", "file.save_mesh", rev, "old.stl"],
    ]);
    expect(records[0]!.params).toEqual({ path: "out/part.stl" });
    expect(findEvidence(project, written).map((f) => f.record.id)).toEqual(["x1"]);
  });

  // An agent that names a path the export can't write gets a refusal that says which and writes nothing: a mismatched
  // format, an extension of another kind, the design's own file, a folder, a path outside the directory, or a path given
  // to `read` (which returns the file and names the tool that writes it).
  it("refuses a path it would not write, writing nothing", async () => {
    const { dir, tools, ctx } = await plate();
    fs.mkdirSync(path.join(dir, "folder.stl"));
    const before = fs.readdirSync(dir).sort();
    const cases: [Record<string, unknown>, string, string][] = [
      [{ path: "part.stl", format: "3mf" }, "/format", "is a .stl file"],
      [{ path: "part.obj" }, "/path", "writes an STL (.stl) or 3MF (.3mf) file"],
      [{ path: "plate.nuocad" }, "/path", "writes an STL"],
      [{ path: "folder.stl" }, "/path", "a folder has that name"],
      [{ path: "../outside.stl" }, "/path", "outside"],
      [{}, "/path", "give `path`"],
    ];
    for (const [params, pointer, what] of cases) {
      const r = await callTool(tools, "file", { id: "file.save_mesh", params }, ctx);
      expect(r.structured, JSON.stringify(params)).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining(what), context: { pointer } } });
    }
    const viaRead = await callTool(tools, "read", { id: "file.save_mesh", params: { path: "part.stl" } }, ctx);
    expect(viaRead.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("send the same call to file"), context: { pointer: "/params/path" } } });
    // A host without file handlers: the core's own refusal, naming the file tool too.
    const bare = nuocadTools();
    const core = await callTool(bare, "read", { id: "sketch.export_dxf", params: { path: "a.dxf" } }, ctx);
    expect(core.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("`file` tool"), context: { pointer: "/path" } } });
    // A read-only command without a file handler stays with `read`.
    const other = await callTool(tools, "file", { id: "inspect.measure", params: {} }, ctx);
    expect(other.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("call read") } });
    expect(fs.readdirSync(dir).sort()).toEqual(before);
  });

  // A DXF goes the same way: the sketch's DXF text written to a .dxf file, its record kept.
  it("writes a sketch's DXF to a path", async () => {
    const { dir, tools, ctx } = await plate();
    const r = await callTool(tools, "file", { id: "sketch.export_dxf", params: { sketch: "01M7QDMCC4F8SNXRZ9T39P88Q9", path: "outline.DXF", units: "in" } }, ctx);
    expect(r.structured).toMatchObject({ path: "outline.DXF", entities: 8, evidence: "x1" });
    expect(r.structured).not.toHaveProperty("dxf");
    const text = fs.readFileSync(path.join(dir, "outline.DXF"), "utf8");
    expect(text).toContain("$INSUNITS");
    expect((await callTool(tools, "file", { id: "sketch.export_dxf", params: { path: "outline.svg" } }, ctx)).structured).toMatchObject({ error: { what: expect.stringContaining("a DXF file (.dxf)") } });
  });

  // The file tool's description says which exports it writes, so an agent finds the way without describe_command.
  it("lists the exports in the file tool", async () => {
    const { tools, ctx } = await plate();
    const { listTools } = await import("../src/lib/mcp.js");
    const listed = await listTools(tools, ctx);
    const file = listed.find((t) => t.name === "file")!;
    expect(file.description).toMatch(/write an export to a file \((file\.save_mesh|sketch\.export_dxf), (file\.save_mesh|sketch\.export_dxf) with `path`/);
    expect(file.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
  });
});

describe("Also save as from the MCP server's file.save", () => {
  // Upstream also_export: a save writes the design, then the asked formats beside it with the same base name; each has
  // an export record in the design file the save wrote, so a file found beside the design names the revision it came
  // from and the design does not need saving again for it.
  it("writes the asked formats beside the design, with their records in the saved file", async () => {
    const { dir, file, tools, ctx, revision } = await plate();
    const rev = await revision();
    const r = await callTool(tools, "file", { id: "file.save", params: { also_export: ["3MF", "stl", "stl"] } }, ctx);
    expect(r.structured).toMatchObject({ path: "plate.nuocad", revision: rev, also_exported: [{ format: "stl", path: "plate.stl", evidence: "x1" }, { format: "3mf", path: "plate.3mf", evidence: "x2" }] });
    const stl = new Uint8Array(fs.readFileSync(path.join(dir, "plate.stl")));
    expect(new TextDecoder().decode(stl.subarray(0, 80))).toContain("plate");
    const { project, records } = recordsIn(file);
    expect(records.map((x) => [x.command, x.rev, x.files[0]!.name, x.params["format"], x.params["name"]])).toEqual([
      ["file.save_mesh", rev, "plate.stl", "stl", "plate"],
      ["file.save_mesh", rev, "plate.3mf", "3mf", "plate"],
    ]);
    expect(findEvidence(project, stl)).toHaveLength(1);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);

    // [] writes none; a list that is not one of formats is refused before anything is written.
    fs.rmSync(path.join(dir, "plate.stl"));
    expect((await callTool(tools, "file", { id: "file.save", params: { also_export: [] } }, ctx)).structured).not.toHaveProperty("also_exported");
    expect(fs.existsSync(path.join(dir, "plate.stl"))).toBe(false);
    expect((await callTool(tools, "file", { id: "file.save", params: { also_export: ["obj"] } }, ctx)).structured).toMatchObject({ error: { code: "BadParams", context: { pointer: "/also_export" } } });
  });

  // The design's own property (Design Properties, document.metadata.set) is what a save follows when it names none; a
  // save to a new name writes the siblings of that name.
  it("follows the design's also_export property", async () => {
    const { dir, tools, ctx, revision } = await plate();
    const set = await callTool(tools, "execute", { id: "document.metadata.set", params: { key: "also_export", value: ["STL"] }, intent: "every save also writes an STL", expected_revision: await revision() }, ctx);
    expect(set.isError).toBeFalsy();
    const r = await callTool(tools, "file", { id: "file.save", params: { path: "rev 1.2.nuocad" } }, ctx);
    expect(r.structured).toMatchObject({ path: "rev 1.2.nuocad", also_exported: [{ format: "stl", path: "rev 1.2.stl" }] });
    expect(fs.existsSync(path.join(dir, "rev 1.2.stl"))).toBe(true);
  });

  // STEP is one of upstream's three formats, so the property takes it, but file.export_step is not ported yet: the row
  // says so and the other formats are still written. (When the STEP export lands, this test writes plate.step instead.)
  it("says STEP cannot be exported yet, writing the other formats", async () => {
    const { dir, tools, ctx } = await plate();
    const r = await callTool(tools, "file", { id: "file.save", params: { also_export: ["step", "stl"] } }, ctx);
    expect(r.structured).toMatchObject({ also_exported: [{ format: "stl", path: "plate.stl" }, { format: "step", path: "plate.step", error: "this build cannot export STEP yet (file.export_step is not ported)" }] });
    expect(fs.existsSync(path.join(dir, "plate.stl"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "plate.step"))).toBe(false);
  });

  // A requirement not met skips the files with the export's refusal as the reason (owner, 2026-12-20): the design is
  // saved and a file already beside it stays as it was. A design with no body writes none and lists none (upstream).
  it("skips the files while a requirement is not met, and writes none for a design without bodies", async () => {
    const { dir, tools, ctx, revision } = await plate();
    const exec = async (id: string, params: Record<string, unknown>) => {
      const r = await callTool(tools, "execute", { id, params, intent: id, expected_revision: await revision() }, ctx);
      expect(r.isError, `${id}: ${JSON.stringify(r.structured)}`).toBeFalsy();
      return r.structured as { stepId: string };
    };
    await exec("sketch.create", { plane: "XY" });
    await exec("sketch.rectangle.two_point", { p0: [30, 25], p1: [38, 45] });
    await exec("sketch.finish", {});
    await exec("solid.extrude", { distance: 5, name: "C" });
    await exec("requirement.no_overlap", { prose: "C sits beside the plate", a: "Body1", b: "C" });
    fs.writeFileSync(path.join(dir, "plate.stl"), "kept");
    const r = await callTool(tools, "file", { id: "file.save", params: { also_export: ["stl"] } }, ctx);
    expect(r.structured).toMatchObject({ path: "plate.nuocad", also_exported: [{ format: "stl", path: "plate.stl", error: expect.stringContaining("requirements_not_met") }] });
    expect(fs.readFileSync(path.join(dir, "plate.stl"), "utf8")).toBe("kept");

    expect((await ctx.request({ kind: "new" })).kind).toBe("snapshot");
    const empty = await callTool(tools, "file", { id: "file.save", params: { path: "empty.nuocad", also_export: ["stl", "3mf"] } }, ctx);
    expect(empty.structured).toMatchObject({ path: "empty.nuocad" });
    expect(empty.structured).not.toHaveProperty("also_exported");
    expect(fs.existsSync(path.join(dir, "empty.stl"))).toBe(false);
  });

  it("names the files beside the design as upstream's sibling_path does", () => {
    expect(siblingName("part.nuocad", "stl")).toBe("part.stl");
    expect(siblingName("Part.NUOCAD", "step")).toBe("Part.step");
    expect(siblingName("rev 1.2.nuocad", "3mf")).toBe("rev 1.2.3mf");
    expect(siblingName("log.jsonl", "stl")).toBe("log.stl");
    expect(siblingName("design", "stl")).toBe("design.stl");
    expect(stemOf("rev 1.2.nuocad")).toBe("rev 1.2");
    expect(stemOf(".nuocad")).toBe("design");
  });
});
