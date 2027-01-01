// The MCP host writing exports (step M4's open item in docs/plans/2026-11-18-extensions-mesh-assemblies.md) and Also save
// as (upstream also_export): nuocad-mcp's file tool takes file.save_mesh, sketch.export_dxf and file.export_step with a `path` and writes
// the file inside its directory, with an export record kept with the design; file.save writes the design's Also save as
// files beside it, their records in the design file it writes. Each case runs the tools over the plate session copied to
// a temp directory, as tests/mcp-extensions.test.ts's file tool cases do.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadCadRuntime, readProject } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext, type ToolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers } from "../src/lib/mcp-server.js";
import { EVIDENCE_INDEX, evidenceOf, findEvidence } from "../src/project/evidence.js";
import { makeAlsoExports, recordAlsoExports, siblingName, stemOf, type ExportReader } from "../src/project/alsoExport.js";
import { stemName } from "../src/ops/exportPath.js";
import { MAX_ENTRIES, newProject } from "../src/project/container.js";
import type { RequirementRow } from "../src/ops/requirements.js";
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

    // Replaced in one rename, no staging file left behind; an absolute path inside the directory is taken too.
    fs.writeFileSync(path.join(dir, "old.stl"), "old");
    await callTool(tools, "file", { id: "file.save_mesh", params: { path: path.join(dir, "old.stl"), ascii: true } }, ctx);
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
    // Each record names the params the export ran with and the path from the directory, never the host's own folders
    // (the design file is shared).
    expect(records[0]!.params).toEqual({ format: "stl", name: "part", path: "out/part.stl" });
    expect(records[2]!.params).toEqual({ format: "stl", name: "old", ascii: true, path: "old.stl" });
    expect(findEvidence(project, written).map((f) => f.record.id)).toEqual(["x1"]);
  });

  it("writes an OBJ and a GLB by their extensions, and passes the settings on", async () => {
    const { dir, tools, ctx } = await plate();
    const obj = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "part.obj", units: "cm" } }, ctx);
    expect(obj.structured).toMatchObject({ format: "Obj", units: "cm", path: "part.obj", evidence: "x1" });
    expect(fs.readFileSync(path.join(dir, "part.obj"), "utf8")).toMatch(/^# NuoCAD\n# unit: cm, Z up\no /);
    const glb = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "part.glb" } }, ctx);
    expect(glb.structured).toMatchObject({ format: "Glb", units: "m", path: "part.glb", evidence: "x2" });
    expect(fs.readFileSync(path.join(dir, "part.glb")).subarray(0, 4).toString()).toBe("glTF");
  });

  // An agent that names a path the export can't write gets a refusal that says which and writes nothing: a mismatched
  // format, an extension of another kind (the design's own .nuocad among them), a folder, a path outside the directory,
  // or a path given to `read` (which returns the file and names the tool that writes it).
  it("refuses a path it would not write, writing nothing", async () => {
    const { dir, tools, ctx } = await plate();
    fs.mkdirSync(path.join(dir, "folder.stl"));
    const before = fs.readdirSync(dir).sort();
    const cases: [Record<string, unknown>, string, string][] = [
      [{ path: "part.stl", format: "3mf" }, "/format", "is a .stl file"],
      [{ path: "part.ply" }, "/path", "writes an STL (.stl), 3MF (.3mf), OBJ (.obj) or GLB (.glb) file"],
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
    // The params `read` takes are taken here too (its parser reads units in any case and join as absent when null).
    const same = await callTool(tools, "file", { id: "sketch.export_dxf", params: { sketch: "01M7QDMCC4F8SNXRZ9T39P88Q9", path: "outline.dxf", units: "MM", join: null } }, ctx);
    expect(same.isError, JSON.stringify(same.structured)).toBeFalsy();
  });

  // A STEP file goes the same way: the read's STEP text written to a .step or .stp file, the product named after the file
  // stem (upstream file.export), its record kept; another extension is refused, and so is a path given to `read`.
  it("writes a STEP file to a path, the product named after the file", async () => {
    const { dir, tools, ctx, revision } = await plate();
    const rev = await revision();
    const r = await callTool(tools, "file", { id: "file.export_step", params: { path: "Bracket.STP" } }, ctx);
    expect(r.isError, JSON.stringify(r.structured)).toBeFalsy();
    const written = new Uint8Array(fs.readFileSync(path.join(dir, "Bracket.STP")));
    expect(r.structured).toMatchObject({ format: "Step", name: "Bracket", path: "Bracket.STP", bytes: written.length, sha256: sha256Bytes(written), evidence: "x1", revision: rev });
    expect(r.structured).not.toHaveProperty("data");
    const text = new TextDecoder().decode(written);
    expect(text).toMatch(/^ISO-10303-21;/);
    expect(text).toContain("FILE_NAME('Bracket.step'");
    // The same file the read gives with that name.
    const read = await callTool(tools, "read", { id: "file.export_step", params: { name: "Bracket" } }, ctx);
    expect((read.structured as { value: { data: string } }).value.data).toBe(text);
    // A name given wins over the stem.
    const named = await callTool(tools, "file", { id: "file.export_step", params: { path: "plate.step", name: "Plate A" } }, ctx);
    expect(named.structured).toMatchObject({ name: "Plate A", path: "plate.step", evidence: "x2" });
    expect((await callTool(tools, "file", { id: "file.export_step", params: { path: "plate.iges" } }, ctx)).structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("a STEP file (.step or .stp)") } });
    expect((await callTool(tools, "read", { id: "file.export_step", params: { path: "plate.step" } }, ctx)).structured).toMatchObject({ error: { code: "BadParams", context: { pointer: "/params/path" } } });
    expect(fs.existsSync(path.join(dir, "plate.iges"))).toBe(false);
  });

  // Value: protects=an export its read refuses writes no file and no record; with proceed the record lists the unmet requirement; fails_when=file written before the gate, or requirements_unmet dropped; why_new=only path refusals tested; seam=none; no_claim=a state read at a later revision
  // The export's own refusal (a requirement not met) reaches the agent through the file tool, nothing written; saying
  // `proceed` writes the file, and its record names the requirement it went out with unmet, as the app's exports do.
  it("passes the export's refusal through, and records an unmet requirement with proceed", async () => {
    const { dir, file, tools, ctx, revision } = await plate();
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
    const state = await ctx.state();
    if (!state.ok) throw new Error(state.error.what);
    // The requirement's step, as get_state lists it.
    const req = { stepId: state.value.requirement_rows![0]!.step };
    const refused = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "part.stl" } }, ctx);
    expect(refused.structured).toMatchObject({ error: { what: expect.stringContaining("requirements_not_met") } });
    expect(fs.existsSync(path.join(dir, "part.stl"))).toBe(false);

    const r = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "part.stl", proceed: true } }, ctx);
    expect(r.structured).toMatchObject({ path: "part.stl", evidence: "x1", requirements_unmet: [expect.objectContaining({ step: req.stepId })] });
    expect(fs.existsSync(path.join(dir, "part.stl"))).toBe(true);
    expect((await callTool(tools, "file", { id: "file.save", params: {} }, ctx)).isError).toBeFalsy();
    const [record] = recordsIn(file).records;
    expect(record).toMatchObject({ id: "x1", params: { path: "part.stl", proceed: true }, requirements_unmet: [req.stepId] });
    expect(record!.requirements?.map((x) => [x.step, x.status])).toEqual([[req.stepId, "fail"]]);
  });

  // Value: protects=an export never replaces the open design's file, and a record never names a revision or a design its file did not come from; fails_when=the own-file guard goes, or the revision or opened check before addEvidence goes; why_new=exportTo's guards were untested; seam=none; no_claim=a doc.open that fails
  // A design opened from a file with an export's extension (part.stl) is never overwritten by that export. An export
  // whose design changes, or is replaced by doc.open, between its read and its record still writes the file but adds no
  // record, and says why; the next save holds none.
  it("never writes over the design's own file, and records no export the design moved past", async () => {
    const { dir, file, tools, ctx, revision } = await plate();
    fs.copyFileSync(file, path.join(dir, "part.stl"));
    expect((await callTool(tools, "file", { id: "doc.open", params: { path: "part.stl" } }, ctx)).isError).toBeFalsy();
    const own = fs.readFileSync(path.join(dir, "part.stl"));
    const onto = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "part.stl" } }, ctx);
    expect(onto.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("is the design's own file"), context: { pointer: "/path" } } });
    expect(fs.readFileSync(path.join(dir, "part.stl")).equals(own)).toBe(true);
    expect((await callTool(tools, "file", { id: "doc.open", params: { path: "plate.nuocad" } }, ctx)).isError).toBeFalsy();

    // A step lands between the export's read and its record.
    const changing: ToolContext = { ...ctx, read: async (id, params) => {
      const r = await ctx.read(id, params);
      if (id === "file.save_mesh") {
        const set = await callTool(tools, "execute", { id: "document.metadata.set", params: { key: "project", value: "Bracket" }, intent: "name the project", expected_revision: await revision() }, ctx);
        expect(set.isError).toBeFalsy();
      }
      return r;
    } };
    const changed = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "changed.stl" } }, changing);
    expect(changed.structured).toMatchObject({ path: "changed.stl", evidence_warning: expect.stringContaining("the design changed while it was exported") });
    expect(changed.structured).not.toHaveProperty("evidence");
    expect(fs.existsSync(path.join(dir, "changed.stl"))).toBe(true);
    expect((await callTool(tools, "file", { id: "file.save", params: {} }, ctx)).isError).toBeFalsy();
    expect(recordsIn(file).records).toEqual([]);

    // Another design opened between the export's read and its record: the record goes into neither.
    fs.copyFileSync(file, path.join(dir, "other.nuocad"));
    const opening: ToolContext = { ...ctx, read: async (id, params) => {
      const r = await ctx.read(id, params);
      if (id === "file.save_mesh") expect((await callTool(tools, "file", { id: "doc.open", params: { path: "other.nuocad" } }, ctx)).isError).toBeFalsy();
      return r;
    } };
    const opened = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "opened.stl" } }, opening);
    expect(opened.structured).toMatchObject({ path: "opened.stl", evidence_warning: expect.stringContaining("another design was opened meanwhile") });
    expect(fs.existsSync(path.join(dir, "opened.stl"))).toBe(true);
    expect((await callTool(tools, "file", { id: "file.save", params: {} }, ctx)).structured).toMatchObject({ path: "other.nuocad" });
    expect(recordsIn(path.join(dir, "other.nuocad")).records).toEqual([]);
  });

  // The file tool's description says which exports it writes, so an agent finds the way without describe_command.
  // A file name longer than an export's `name` may be (200 characters as the schema counts them, in UTF-16 units) names
  // the solid with its first 200, never splitting a character: 188 letters and 15 emoji are 218 units, so the name
  // keeps 6 of the emoji. The stem is 248 bytes, so `.nuocad` still fits the 255 bytes a file name may have (ext4, APFS).
  it("names the solid after a long file name within the name's 200 characters", async () => {
    const { dir, tools, ctx } = await plate();
    const stem = "a".repeat(188) + "😀".repeat(15);
    const r = await callTool(tools, "file", { id: "file.save_mesh", params: { path: `${stem}.stl` } }, ctx);
    expect(r.isError).toBeFalsy();
    expect(r.structured).toMatchObject({ path: `${stem}.stl` });
    expect(fs.existsSync(path.join(dir, `${stem}.stl`))).toBe(true);
    // Also save as names its export from the design file's stem the same way.
    const saved = await callTool(tools, "file", { id: "file.save", params: { path: `${stem}.nuocad`, also_export: ["stl"] } }, ctx);
    expect(saved.structured).toMatchObject({ also_exported: [{ format: "stl", path: `${stem}.stl`, evidence: expect.any(String) }] });
    expect(recordsIn(path.join(dir, `${stem}.nuocad`)).records.map((x) => x.params["name"])).toEqual(["a".repeat(188) + "😀".repeat(6), "a".repeat(188) + "😀".repeat(6)]);
    expect(stemName(`${"a".repeat(199)}😀`)).toBe("a".repeat(199));
    expect(stemName("  ")).toBe("design");
  });

  // On a file system that ignores case (macOS's), PART.stl is the design's own part.stl: an export there would replace
  // it, so it is refused like the same name. Where case counts, PART.stl is another file and is written.
  it("never writes over the design's own file under another case", async () => {
    const { dir, file, tools, ctx } = await plate();
    const own = path.join(dir, "part.stl");
    fs.copyFileSync(file, own);
    expect((await callTool(tools, "file", { id: "doc.open", params: { path: "part.stl" } }, ctx)).isError).toBeFalsy();
    const before = fs.readFileSync(own);
    const ignoresCase = fs.existsSync(path.join(dir, "PART.stl"));
    const onto = await callTool(tools, "file", { id: "file.save_mesh", params: { path: "PART.stl" } }, ctx);
    const sibling = await callTool(tools, "file", { id: "file.save", params: { path: "PART.nuocad", also_export: ["stl"] } }, ctx);
    if (ignoresCase) {
      expect(onto.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("is the design's own file") } });
      expect(sibling.structured).toMatchObject({ also_exported: [{ format: "stl", error: expect.stringContaining("the open design's own file") }] });
    } else {
      expect(onto.isError).toBeFalsy();
    }
    expect(fs.readFileSync(own).equals(before)).toBe(true);
  });

  it("lists the exports in the file tool", async () => {
    const { tools, ctx } = await plate();
    const { listTools } = await import("../src/lib/mcp.js");
    const listed = await listTools(tools, ctx);
    const file = listed.find((t) => t.name === "file")!;
    const exports = /write an export to a file \(([^)]*?) with `path`/.exec(file.description ?? "")?.[1]?.split(", ").sort();
    expect(exports).toEqual(["file.export_face_dxf", "file.export_step", "file.package", "file.save_mesh", "inspect.failure_report", "sketch.export_dxf", "sketch.solver_report"]);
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

  // Also save as STEP writes plate.step beside plate.nuocad, the product named after the design file's stem (upstream
  // takes it from the path), with its record in the design file the same save writes.
  it("writes a STEP file beside the design with its record", async () => {
    const { dir, file, tools, ctx, revision } = await plate();
    const rev = await revision();
    const r = await callTool(tools, "file", { id: "file.save", params: { also_export: ["step", "stl"] } }, ctx);
    expect(r.structured).toMatchObject({ also_exported: [{ format: "stl", path: "plate.stl", evidence: "x1" }, { format: "step", path: "plate.step", evidence: "x2" }] });
    expect(r.structured).not.toHaveProperty("also_exported.1.error");
    const step = new Uint8Array(fs.readFileSync(path.join(dir, "plate.step")));
    expect(new TextDecoder().decode(step)).toContain("FILE_NAME('plate.step'");
    const { records } = recordsIn(file);
    expect(records.map((x) => [x.command, x.rev, x.params, x.files[0]!.name, x.files[0]!.sha256])).toEqual([
      ["file.save_mesh", rev, { format: "stl", name: "plate", path: "plate.stl" }, "plate.stl", sha256Bytes(new Uint8Array(fs.readFileSync(path.join(dir, "plate.stl"))))],
      ["file.export_step", rev, { name: "plate", path: "plate.step" }, "plate.step", sha256Bytes(step)],
    ]);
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

  // Value: protects=a sibling Also save as cannot stage fails only that row, the design and other formats still written; fails_when=staging error aborts save or records the failed file; why_new=folder catch untested; seam=none; no_claim=a rename failing after the design write
  // A folder already named like a sibling (plate.stl) makes that one file fail with the reason, and no record of it goes
  // into the design; the save and the other formats are written as usual, and the folder is left alone.
  it("fails only the file whose name a folder holds, recording the others", async () => {
    const { dir, file, tools, ctx } = await plate();
    fs.mkdirSync(path.join(dir, "plate.stl"));
    const r = await callTool(tools, "file", { id: "file.save", params: { also_export: ["stl", "3mf"] } }, ctx);
    expect(r.isError).toBeFalsy();
    expect((r.structured as { also_exported: unknown[] }).also_exported).toEqual([
      { format: "stl", path: "plate.stl", error: "a folder has that name" },
      { format: "3mf", path: "plate.3mf", evidence: "x1" },
    ]);
    expect(fs.statSync(path.join(dir, "plate.stl")).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(dir, "plate.3mf")).subarray(0, 2).toString()).toBe("PK");
    expect(recordsIn(file).records.map((x) => x.files[0]!.name)).toEqual(["plate.3mf"]);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  // Value: protects=a bare-log save warns its export records are not in the file and keeps them for the next .nuocad save; fails_when=the jsonl warning or the kept records go; why_new=jsonl branch untested; seam=none; no_claim=a .jsonl holding assets
  // A bare log (.jsonl) cannot hold the export records: the save says so, the sibling is still written beside it, and the
  // records (an earlier export's and the sibling's) go into the design file at the next save as a project.
  it("keeps the records of a save as a bare log for the next project save, and says so", async () => {
    const { dir, file, tools, ctx } = await plate();
    expect((await callTool(tools, "file", { id: "file.save_mesh", params: { path: "part.stl" } }, ctx)).structured).toMatchObject({ evidence: "x1" });
    const r = await callTool(tools, "file", { id: "file.save", params: { path: "plate.jsonl", also_export: ["stl"] } }, ctx);
    expect(r.structured).toMatchObject({ path: "plate.jsonl", also_exported: [{ format: "stl", path: "plate.stl", evidence: "x2" }] });
    expect((r.structured as { warnings: string[] }).warnings).toEqual([expect.stringContaining("a bare log holds no export records")]);
    expect(fs.readFileSync(path.join(dir, "plate.jsonl"), "utf8").startsWith("{")).toBe(true);
    expect(fs.existsSync(path.join(dir, "plate.stl"))).toBe(true);
    const back = await callTool(tools, "file", { id: "file.save", params: { path: "plate.nuocad" } }, ctx);
    expect(back.structured).not.toHaveProperty("warnings");
    expect(recordsIn(file).records.map((x) => [x.id, x.files[0]!.name])).toEqual([
      ["x1", "part.stl"],
      ["x2", "plate.stl"],
    ]);
  });

  // Value: protects=a sibling made at another revision or without a file is refused with a reason; records carry requirements and warn when the index is unreadable; fails_when=a stale or empty export is written; why_new=races untestable via tools; seam=none; no_claim=the real export reads
  // makeAlsoExports with a stand-in reader, for what a running server only shows in a race: an export that answers for
  // another revision than the save wrote, one that answers without a file, and a refusal (its command id dropped from the
  // reason). recordAlsoExports keeps the requirements with each record, skips the files not made, and warns, writing the
  // file all the same, when the design's export index is one it cannot add to.
  it("makes and records the files only from exports of the saved revision", async () => {
    const state = { revision: 7, bodies: [{}], requirement_rows: [{ step: "s1", status: "pass" }, { step: "s2", status: "fail" }] as unknown as RequirementRow[] };
    const answers: Record<string, Awaited<ReturnType<ExportReader>>> = {
      stl: { ok: true, value: { data: "c29saWQ=", encoding: "base64" }, revision: 7 },
      "3mf": { ok: true, value: { data: "c29saWQ=", encoding: "base64" }, revision: 8 },
    };
    const read: ExportReader = async (_id, params) => answers[params["format"] as string]!;
    const made = await makeAlsoExports(["stl", "3mf"], "part.nuocad", state, read);
    expect(made[0]).toMatchObject({ format: "stl", name: "part.stl", command: "file.save_mesh", params: { format: "stl", name: "part" } });
    expect(new TextDecoder().decode((made[0] as { bytes: Uint8Array }).bytes)).toBe("solid");
    expect(made[1]).toEqual({ format: "3mf", name: "part.3mf", error: "the design changed while it was saved; save again" });
    answers["stl"] = { ok: true, value: { format: "StlBinary" }, revision: 7 };
    answers["3mf"] = { ok: false, what: "file.save_mesh: the body does not mesh" };
    expect(await makeAlsoExports(["stl", "3mf"], "part.nuocad", state, read)).toEqual([
      { format: "stl", name: "part.stl", error: "file.save_mesh answered without a file" },
      { format: "3mf", name: "part.3mf", error: "the body does not mesh" },
    ]);

    const recorded = recordAlsoExports(newProject(""), made, state, (n) => `out/${n}`, "2026-12-20T00:00:00.000Z");
    expect(recorded.ids).toEqual({ stl: "x1" });
    expect(recorded.warnings).toEqual([]);
    const [record] = evidenceOf(recorded.project).records;
    expect(record).toMatchObject({ rev: 7, params: { format: "stl", name: "part", path: "out/part.stl" }, requirements_unmet: ["s2"] });
    expect(record!.files[0]!.name).toBe("out/part.stl");
    expect(record!.requirements).toHaveLength(2);

    const unreadable = { ...newProject(""), files: new Map([[EVIDENCE_INDEX, new TextEncoder().encode('{"kind":"evidence","schema":99}\n')]]) };
    const warned = recordAlsoExports(unreadable, made, state, (n) => n, "2026-12-20T00:00:00.000Z");
    expect(warned.ids).toEqual({});
    expect(warned.project).toBe(unreadable);
    expect(warned.warnings).toEqual([expect.stringMatching(/^part\.stl: evidence\.jsonl is schema 99, newer than/)]);
  });

  // A design opened from a file named like one of its Also save as files (a project file may have any name) keeps it: a
  // save under another name writes the design there and refuses that sibling.
  it("never replaces the open design's own file with a sibling", async () => {
    const { dir, file, tools, ctx } = await plate();
    fs.copyFileSync(file, path.join(dir, "part.stl"));
    expect((await callTool(tools, "file", { id: "doc.open", params: { path: "part.stl" } }, ctx)).isError).toBeFalsy();
    const before = fs.readFileSync(path.join(dir, "part.stl"));
    const r = await callTool(tools, "file", { id: "file.save", params: { path: "part.nuocad", also_export: ["stl"] } }, ctx);
    expect(r.structured).toMatchObject({ path: "part.nuocad", also_exported: [{ format: "stl", path: "part.stl", error: expect.stringContaining("the open design's own file") }] });
    expect(fs.readFileSync(path.join(dir, "part.stl")).equals(before)).toBe(true);
  });

  // Upstream's a_save_over_a_file_read_only_on_disk_is_refused (#35473): a rename needs only the folder's permission, so
  // the save has to look at the file's own.
  it("never replaces a file that is read-only on disk", async () => {
    const { dir, file, tools, ctx } = await plate();
    const run = (id: string, params: Record<string, unknown>) => callTool(tools, "file", { id, params }, ctx);
    const before = fs.readFileSync(file);
    fs.chmodSync(file, 0o444);
    for (const params of [{}, { path: "plate.nuocad", also_export: ["stl"] }]) {
      const r = await run("file.save", params);
      expect(r.isError).toBe(true);
      expect(JSON.stringify(r.structured)).toContain("the file is read-only on disk");
    }
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(fs.readdirSync(dir)).toEqual(["plate.nuocad"]);

    // An export to its own path, and an Also save as file beside a design that can be written.
    const locked = path.join(dir, "part.stl");
    fs.writeFileSync(locked, "kept", { mode: 0o444 });
    const out = await run("file.save_mesh", { path: "part.stl" });
    expect(out.isError).toBe(true);
    expect(JSON.stringify(out.structured)).toContain("the file is read-only on disk");
    const saved = await run("file.save", { path: "part.nuocad", also_export: ["stl"] });
    expect(saved.structured).toMatchObject({ path: "part.nuocad", also_exported: [{ format: "stl", path: "part.stl", error: expect.stringContaining("read-only on disk") }] });
    expect(fs.readFileSync(locked, "utf8")).toBe("kept");

    // Writable again, it is saved over as before.
    fs.chmodSync(file, 0o644);
    expect((await run("file.save", { path: "plate.nuocad" })).isError).toBeFalsy();
    expect(fs.readdirSync(dir).sort()).toEqual(["part.nuocad", "part.stl", "plate.nuocad"]);
  });

  // The same for a design saved as a folder: a rename would replace its locked log just as it would a locked .nuocad.
  it("never replaces a project folder whose log is read-only on disk", async () => {
    const { dir, tools, ctx } = await plate();
    const save = (more: object = {}) => callTool(tools, "file", { id: "file.save", params: { path: "plate", format: "directory", ...more } }, ctx);
    expect((await save()).isError).toBeFalsy();
    const log = path.join(dir, "plate", "log.jsonl");
    fs.writeFileSync(log, "kept");
    fs.chmodSync(log, 0o444);
    // Nor when told to replace a changed design, which this one is too.
    const r = await save({ overwrite: true });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.structured)).toContain("read-only on disk");
    expect(fs.readFileSync(log, "utf8")).toBe("kept");
    fs.chmodSync(log, 0o644);
    expect((await save({ overwrite: true })).isError).toBeFalsy();
  });

  // Two saves sent together run one after another: the first makes its Also save as files (held here once its export is
  // read) while the second waits, so the later save's newer design is the one left on disk, never the older one written
  // over it.
  it("runs saves one after another, so the later design stays on disk", async () => {
    const { file, tools, ctx, revision } = await plate();
    let release = () => {};
    let held = false;
    const slow: ToolContext = { ...ctx, read: async (id, params) => {
      const r = await ctx.read(id, params);
      if (!held && id === "file.save_mesh") {
        held = true;
        await new Promise<void>((go) => (release = go));
      }
      return r;
    } };
    const first = callTool(tools, "file", { id: "file.save", params: { also_export: ["stl"] } }, slow);
    await vi.waitFor(() => expect(held).toBe(true));
    const set = await callTool(tools, "execute", { id: "document.metadata.set", params: { key: "project", value: "Bracket" }, intent: "name the project", expected_revision: await revision() }, ctx);
    expect(set.isError).toBeFalsy();
    // The later save has reached its handler once the file tool has looked the command up (twice: the id, then its effect).
    let lookedUp = 0;
    const later = callTool(tools, "file", { id: "file.save", params: { also_export: [] } }, { ...ctx, commands: (fresh) => (lookedUp++, ctx.commands(fresh)) });
    await vi.waitFor(() => expect(lookedUp).toBeGreaterThanOrEqual(2));
    release();
    const [a, b] = await Promise.all([first, later]);
    expect(a.isError || b.isError).toBeFalsy();
    const saved = b.structured as { bytes: number; revision: number };
    expect(saved.revision).toBe(await revision());
    expect(fs.statSync(file).size).toBe(saved.bytes);
  });

  // Value: protects=a save past the project bounds removes the Also save as files it staged and writes nothing; fails_when=unstage is dropped from the write's catch, or the refusal is thrown instead of returned; why_new=the rebase moved the bounds refusal inside the try after staging; seam=none; no_claim=the .jsonl MAX_PART_BYTES branch (a log of about 240 MiB)
  // A design holding more parts than a project may is refused after its STL was staged: the refusal names the bound,
  // and neither the STL, its staging file, nor a new design file is left on disk.
  it("refuses a design past the project bounds, leaving no Also save as file behind", async () => {
    const { dir, file, ctx } = await plate();
    const read = readProject(new Uint8Array(fs.readFileSync(file)));
    if (!read.ok) throw new Error(read.error.what);
    const many = new Map([...read.project.files, ...Array.from({ length: MAX_ENTRIES }, (_, k) => [`sessions/${k}.jsonl`, new Uint8Array(1)] as const)]);
    const tools = nuocadTools({ files: nodeFileHandlers({ root: dir, file, project: { ...read.project, files: many } }) });
    const before = fs.readFileSync(file);
    const r = await callTool(tools, "file", { id: "file.save", params: { also_export: ["stl"] } }, ctx);
    expect(r.structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining(`more than the ${MAX_ENTRIES} a project may hold`), context: { pointer: "/path" } } });
    expect(fs.existsSync(path.join(dir, "plate.stl"))).toBe(false);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  // Value: protects=a design opened while a save makes its Also save as files is never written under the old log, and the staged files are removed; fails_when=the opened-counter check or its unstage goes; why_new=the Conflict branch was untested; seam=none; no_claim=a doc.open that fails
  // doc.open lands while the save waits on its STL export: the save writes nothing (Conflict), neither design file
  // changes, and no STL or staging file is left.
  it("writes nothing when another design is opened while it saves", async () => {
    const { dir, file, tools, ctx } = await plate();
    fs.copyFileSync(file, path.join(dir, "other.nuocad"));
    const before = fs.readFileSync(file);
    let release = () => {};
    let held = false;
    const slow: ToolContext = { ...ctx, read: async (id, params) => {
      const r = await ctx.read(id, params);
      if (!held && id === "file.save_mesh") {
        held = true;
        await new Promise<void>((go) => (release = go));
      }
      return r;
    } };
    const saving = callTool(tools, "file", { id: "file.save", params: { also_export: ["stl"] } }, slow);
    await vi.waitFor(() => expect(held).toBe(true));
    expect((await callTool(tools, "file", { id: "doc.open", params: { path: "other.nuocad" } }, ctx)).isError).toBeFalsy();
    release();
    expect((await saving).structured).toMatchObject({ error: { code: "Conflict", what: expect.stringContaining("another design was opened while this one was saved") } });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(fs.readFileSync(path.join(dir, "other.nuocad")).equals(before)).toBe(true);
    expect(fs.existsSync(path.join(dir, "plate.stl"))).toBe(false);
    expect(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  // A save that arrives while another runs waits its turn; a doc.open that lands meanwhile puts another design in
  // place, whose log must not be written where the waiting call asked: it is refused (Conflict) and writes nothing.
  it("refuses a waiting save once another design is opened before its turn", async () => {
    const { dir, file, tools, ctx } = await plate();
    fs.copyFileSync(file, path.join(dir, "other.nuocad"));
    let release = () => {};
    let held = false;
    const slow: ToolContext = { ...ctx, read: async (id, params) => {
      const r = await ctx.read(id, params);
      if (!held && id === "file.save_mesh") {
        held = true;
        await new Promise<void>((go) => (release = go));
      }
      return r;
    } };
    const first = callTool(tools, "file", { id: "file.save", params: { also_export: ["stl"] } }, slow);
    await vi.waitFor(() => expect(held).toBe(true));
    let lookedUp = 0;
    const waiting = callTool(tools, "file", { id: "file.save", params: { path: "copy.nuocad", also_export: [] } }, { ...ctx, commands: (fresh) => (lookedUp++, ctx.commands(fresh)) });
    await vi.waitFor(() => expect(lookedUp).toBeGreaterThanOrEqual(2));
    expect((await callTool(tools, "file", { id: "doc.open", params: { path: "other.nuocad" } }, ctx)).isError).toBeFalsy();
    release();
    await first;
    expect((await waiting).structured).toMatchObject({ error: { code: "Conflict", what: expect.stringContaining("another design was opened before this save ran") } });
    expect(fs.existsSync(path.join(dir, "copy.nuocad"))).toBe(false);
  });

  // Value: protects=no Also save as file is staged through a directory swapped for a link out of the root while the exports ran; fails_when=the directory is resolved again only after staging; why_new=the delta review found staging used the directory resolved before the awaits; seam=none; no_claim=a swap between the last check and the rename (no await there)
  // The design's folder is replaced by a link to a folder outside the root while the save waits on its STL export: the
  // save is refused and nothing is created in (or removed from) the outside folder, whose modification time would
  // show even a staging file written and removed again.
  it("stages nothing through a folder swapped for a link out of its root", async () => {
    const { dir, tools, ctx } = await plate();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-outside-"));
    cleanups.push(() => fs.rmSync(outside, { recursive: true, force: true }));
    fs.mkdirSync(path.join(dir, "d"));
    // A whole second: a time in ms with a fraction comes back from Linux's stat as …348.999 for …349 (the CI flake).
    const past = new Date(Math.floor(Date.now() / 1000) * 1000 - 3_600_000);
    fs.utimesSync(outside, past, past);
    let release = () => {};
    let held = false;
    const slow: ToolContext = { ...ctx, read: async (id, params) => {
      const r = await ctx.read(id, params);
      if (!held && id === "file.save_mesh") {
        held = true;
        await new Promise<void>((go) => (release = go));
      }
      return r;
    } };
    const saving = callTool(tools, "file", { id: "file.save", params: { path: "d/part.nuocad", also_export: ["stl"] } }, slow);
    await vi.waitFor(() => expect(held).toBe(true));
    fs.renameSync(path.join(dir, "d"), path.join(dir, "d.old"));
    fs.symlinkSync(outside, path.join(dir, "d"));
    release();
    expect((await saving).structured).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("its directory changed while the design was saved") } });
    expect(fs.readdirSync(outside)).toEqual([]);
    // Untouched: the time set on it, within the 1 ms a file system's nanosecond clock read back as milliseconds may move.
    expect(Math.abs(fs.statSync(outside).mtimeMs - past.getTime())).toBeLessThan(1);
    expect(fs.readdirSync(path.join(dir, "d.old"))).toEqual([]);
  });

  // Value: protects=Also save as never writes files of another revision than the saved one, and a failed read never fails the save; fails_when=the revision check or the warnings go, or a failed read throws; why_new=saveNow's warning branches were untested; seam=none; no_claim=a failure outside the tool context
  // The design is saved, with a warning and no file beside it, when the design changes between the log and the state
  // read, when the state cannot be read, and when the design's properties (its own also_export) cannot be read.
  it("saves without Also save as files when it cannot read the saved design, and says why", async () => {
    const { dir, tools, ctx, revision } = await plate();
    const set = await callTool(tools, "execute", { id: "document.metadata.set", params: { key: "also_export", value: ["stl"] }, intent: "every save also writes an STL", expected_revision: await revision() }, ctx);
    expect(set.isError).toBeFalsy();
    const failure = { code: "Internal" as const, what: "the kernel is gone", recovery: "retry", sideEffects: "none" as const, context: {} };
    const cases: [string, ToolContext, Record<string, unknown>, string][] = [
      [
        "a step lands after the log is fetched",
        { ...ctx, request: async (req) => {
          const r = await ctx.request(req);
          if (req.kind === "log") {
            const moved = await callTool(tools, "execute", { id: "document.metadata.set", params: { key: "project", value: "Bracket" }, intent: "name the project", expected_revision: await revision() }, ctx);
            expect(moved.isError).toBeFalsy();
          }
          return r;
        } },
        { also_export: ["stl"] },
        "Export on save wrote nothing: the design changed while it was saved; save again",
      ],
      ["the state cannot be read", { ...ctx, state: async () => ({ ok: false, error: failure }) }, { also_export: ["stl"] }, "Export on save wrote nothing: the kernel is gone"],
      [
        "the properties cannot be read",
        { ...ctx, read: async (id, params) => (id === "document.metadata" ? { ok: false, error: failure } : ctx.read(id, params)) },
        {},
        "Export on save wrote nothing: the design's properties could not be read (the kernel is gone)",
      ],
    ];
    for (const [what, at, params, warning] of cases) {
      const r = await callTool(tools, "file", { id: "file.save", params }, at);
      expect(r.isError, what).toBeFalsy();
      expect(r.structured, what).toMatchObject({ path: "plate.nuocad", warnings: [warning] });
      expect(r.structured, what).not.toHaveProperty("also_exported");
      expect(fs.existsSync(path.join(dir, "plate.stl")), what).toBe(false);
    }
  });

  it("names the files beside the design as upstream's sibling_path does", () => {
    expect(siblingName("part.nuocad", "stl")).toBe("part.stl");
    expect(siblingName("Part.NUOCAD", "step")).toBe("Part.step");
    expect(siblingName("rev 1.2.nuocad", "3mf")).toBe("rev 1.2.3mf");
    expect(siblingName("log.jsonl", "stl")).toBe("log.stl");
    expect(siblingName("design", "stl")).toBe("design.stl");
    expect(stemOf("rev 1.2.nuocad")).toBe("rev 1.2");
    expect(stemOf(".nuocad")).toBe("design");
    expect(stemOf(`${"😀".repeat(120)}.nuocad`)).toBe("😀".repeat(100));
  });
});
