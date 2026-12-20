// file.save and doc.open (upstream solidcraft 578451de, crates/engine/src/cmd/file.rs): the file-io commands an agent
// saves and opens a design with. The runtime holds no files, so it never runs them: the host does, through the handlers
// it passes the MCP file tool (src/mcp/tools.ts; nuocad-mcp's write and read the .nuocad it serves). These definitions
// give them their schemas, so a host's handler gets checked params and describe_command answers for them.

import { ALSO_EXPORT_FORMATS, alsoExportFormats } from "../metadata.js";
import { defineCommand } from "../registry.js";
import { array, integer, nullable, object, oneOf, optional, string, text, type Schema } from "../schema.js";

/** `also_export`: a list of stl, 3mf and step in any ASCII case (upstream also_export::formats). */
const alsoExportList = (description: string): Schema<string[]> => {
  const base = array(text(16), { max: 16 }, description);
  const expected = `a list of formats: ${ALSO_EXPORT_FORMATS.join(", ")} (ASCII case ignored)`;
  return { ...base, check: (v, at) => base.check(v, at) ?? (alsoExportFormats(v) ? null : { pointer: at, expected, got: v }), json: () => ({ ...base.json(), items: { type: "string", enum: [...ALSO_EXPORT_FORMATS] } }) };
};

export const fileSave = defineCommand({
  id: "file.save",
  effects: "file-io",
  summary: "Save the design: its log and the project's assets, as a .nuocad project file; with Also save as, an STL, 3MF or STEP of it beside the file.",
  params: object({
    path: optional(text(1000, "where to save; default the design's own file. The host decides which paths it writes")),
    also_export: optional(
      nullable(
        alsoExportList(
          "once the design is written, also export it beside the design file with the same base name (part.nuocad: part.stl, part.3mf, part.step), as each export writes the whole design with its default options; files already there are replaced. An export that fails (a requirement not met, a body that does not mesh) is listed in also_exported and does not fail the save. Left out or null: the design's own choice (its also_export property, document.metadata.set); [] writes none",
        ),
      ),
    ),
  }),
  result: object({
    path: text(1000),
    bytes: integer("the file's size"),
    revision: integer("the revision saved"),
    also_exported: optional(array(object({ format: oneOf(ALSO_EXPORT_FORMATS), path: text(1000, "the file beside the design"), error: optional(string("why it was not written; a file already at path is as it was")), evidence: optional(string("its export record's id in the saved design (evidence.jsonl)")) }), {}, "each file Also save as wrote, or failed to; absent when it wrote none (none asked for, or the design has no body)")),
    warnings: optional(array(string("something the file left out"))),
  }),
  supported: ["path (default the design's own file)", "also_export: stl|3mf|step (upstream #30835: files written beside the design, each with an export record in the saved design)"],
  rejected: ["format: container|json (NuoCAD writes its project container only)", "compression", "cache", "preview", "overwrite", "sign, signing_key", "cache_level (upstream #25968: NuoCAD keeps no model cache)"],
});

export const docOpen = defineCommand({
  id: "doc.open",
  effects: "file-io",
  summary: "Open a design from a .nuocad project file or a log, replacing the one open.",
  params: object({ path: text(1000, "the file to open. The host decides which paths it reads") }),
  result: object({ path: text(1000), revision: integer("the revision of the design opened"), warnings: array(text(1000)) }),
  supported: ["path: a NuoCAD project file (.nuocad) or a bare log (log.jsonl)"],
  rejected: ["a STEP file as a new design (file.insert_step brings its bodies into the open one)", "IGES, drawings and point clouds (no imports of those yet)", "a mesh file as a new design (file.insert_mesh brings its meshes into the open one)", "up, names, units, origin, folder, reuse_import, history, reader, read_only, verify"],
});
