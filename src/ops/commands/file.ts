// file.save and doc.open (upstream solidcraft 578451de, crates/engine/src/cmd/file.rs): the file-io commands an agent
// saves and opens a design with. The runtime holds no files, so it never runs them: the host does, through the handlers
// it passes the MCP file tool (src/mcp/tools.ts; nuocad-mcp's write and read the .nuocad it serves). These definitions
// give them their schemas, so a host's handler gets checked params and describe_command answers for them.

import { defineCommand } from "../registry.js";
import { array, integer, object, optional, text } from "../schema.js";

export const fileSave = defineCommand({
  id: "file.save",
  effects: "file-io",
  summary: "Save the design: its log and the project's assets, as a .nuocad project file.",
  params: object({ path: optional(text(1000, "where to save; default the design's own file. The host decides which paths it writes")) }),
  result: object({ path: text(1000), bytes: integer("the file's size"), revision: integer("the revision saved") }),
  supported: ["path (default the design's own file)"],
  rejected: ["format: container|json (NuoCAD writes its project container only)", "compression", "cache", "preview", "overwrite", "sign, signing_key", "also_export: stl|3mf|step (files written beside the design, upstream #30835)", "cache_level (upstream #25968: NuoCAD keeps no model cache)"],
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
