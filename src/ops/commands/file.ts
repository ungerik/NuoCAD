// file.save and doc.open (upstream solidcraft 578451de, crates/engine/src/cmd/file.rs): the file-io commands an agent
// saves and opens a design with. The runtime holds no files, so it never runs them: the host does, through the handlers
// it passes the MCP file tool (src/mcp/tools.ts; nuocad-mcp's write and read the .nuocad it serves). These definitions
// give them their schemas, so a host's handler gets checked params and describe_command answers for them.

import { ALSO_EXPORT_FORMATS, alsoExportFormats } from "../metadata.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, nullable, object, oneOf, optional, string, text, type Schema } from "../schema.js";

/** `also_export`: a list of stl, 3mf and step in any ASCII case (upstream also_export::formats). */
const alsoExportList = (description: string): Schema<string[]> => {
  const base = array(text(16), { max: 16 }, description);
  const expected = `a list of formats: ${ALSO_EXPORT_FORMATS.join(", ")} (ASCII case ignored)`;
  return { ...base, check: (v, at) => base.check(v, at) ?? (alsoExportFormats(v) ? null : { pointer: at, expected, got: v }), json: () => ({ ...base.json(), items: { type: "string", enum: [...ALSO_EXPORT_FORMATS] } }) };
};

export const fileSave = defineCommand({
  id: "file.save",
  effects: "file-io",
  summary: "Save the design: its log and the project's assets, as a .nuocad zip or an unpacked project directory; with export on save, an STL, 3MF or STEP beside it.",
  params: object({
    path: optional(text(1000, "where to save; default the design's own file or directory. The host decides which paths it writes")),
    format: optional(oneOf(["zip", "directory"] as const, "project encoding: zip (.nuocad archive, max compression with uncompressed preview.png) or directory (unpacked project folder); default inferred from path")),
    overwrite: optional(flag("replace what is at path even though it is another design, or another program changed it since this one was opened or saved there; without it that save is refused with Conflict and nothing is written (default false)")),
    results: optional(oneOf(["none", "measures", "shapes"] as const, "keep in the file what the bodies came out as: \"measures\" for timeline.compare_saved, \"shapes\" with their exact shapes too, which timeline.use_rebuilt can take back; \"none\" drops them. Default: as the design's file already has it, none in a new one")),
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
    bytes: integer("the file's size (or total written bytes for a directory)"),
    revision: integer("the revision saved"),
    format: optional(oneOf(["zip", "directory", "bare-log"] as const, "the encoding written")),
    results: optional(oneOf(["measures", "shapes"] as const, "what the file holds of the bodies as they are built at this revision; absent: nothing")),
    also_exported: optional(array(object({ format: oneOf(ALSO_EXPORT_FORMATS), path: text(1000, "the file beside the design"), error: optional(string("why it was not written; a file already at path is as it was")), evidence: optional(string("its export record's id in the saved design (evidence.jsonl)")) }), {}, "each file export on save wrote, or failed to; absent when it wrote none (none asked for, or the design has no body)")),
    warnings: optional(array(string("something the file left out"))),
  }),
  supported: ["path (default the design's own file or directory)", "format: zip|directory", "overwrite (upstream #5467; here it is also needed to replace another design)", "results: measures|shapes, in results.json", "also_export: stl|3mf|step (upstream #30835: files written beside the design, each with an export record in the saved design)"],
  rejected: ["compression", "cache", "preview", "sign, signing_key", "cache_level (upstream #25968: NuoCAD keeps no model cache)"],
});

const converted = object(
  {
    from: string("the file's document format, solidcraft/<n>"),
    features: integer("how many features the file holds"),
    converted: integer("how many of them were built"),
    left_out: array(object({ feature: string(), type: string(), why: string() }), {}, "what is not in the design: features, parameters, joints, drawings"),
    changed: array(object({ feature: string(), what: string() }), {}, "what is there but not as solidcraft has it"),
    not_shown: optional(integer("how many entries of the two lists are not told")),
  },
  "of a solidcraft file: what became of it",
);

export const docOpen = defineCommand({
  id: "doc.open",
  effects: "file-io",
  summary: "Open a design from a .nuocad zip file, an unpacked project directory, a bare log, or a solidcraft file (.sc), replacing the one open.",
  params: object({ path: text(1000, "the file or project directory to open. The host decides which paths it reads") }),
  result: object({ path: text(1000), revision: integer("the revision of the design opened"), warnings: array(text(1000)), converted: optional(converted) }),
  supported: ["path: a NuoCAD project zip (.nuocad), an unpacked project directory (manifest.json + log.jsonl, respecting .nuocad-ignore and ignoring dotfiles), or a bare log (log.jsonl)", "a solidcraft design (.sc, .solidcraft or its document as JSON; upstream 0b976da3): each feature becomes a NuoCAD step, and converted tells what was left out or differs. The design then has no file: file.save asks for a path"],
  rejected: ["a STEP file as a new design (file.insert_step brings its bodies into the open one)", "IGES, drawings and point clouds (no imports of those yet)", "a mesh file as a new design (file.insert_mesh brings its meshes into the open one)", "up, names, units, origin, folder, reuse_import, history, reader, read_only, verify"],
});
