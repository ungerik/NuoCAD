// The `path` of an export (file.save_mesh, sketch.export_dxf, file.export_face_dxf, file.export_step, file.package, inspect.failure_report, sketch.solver_report). NuoCAD's core writes no files: an export
// is a read that returns the file, and the app saves it where the person picks. A host that writes files (nuocad-mcp,
// src/mcp/files.ts) takes `path` through its `file` tool, runs the read without it and writes the file it returns, inside
// its own directory, with an evidence record (step M4's open item in docs/plans/2026-11-18-extensions-mesh-assemblies.md).
// The read itself refuses a path, naming that tool.

import { badParams, type ErrorBase } from "./errors.js";
import { fromBase64 } from "./stl.js";

/** What an export's `path` param says (its schema's description). */
export const EXPORT_PATH =
  "the file to write: only through the `file` tool of a host that writes files (nuocad-mcp, inside its directory; an existing file is replaced); `read` returns the file instead and refuses a path; null is absent";

/** The refusal of a path given to the read itself. */
export function pathRefused(id: string, path: string): ErrorBase {
  return {
    ...badParams(id, "/path", "absent or null here: NuoCAD's core writes no files, it returns the file; to write it to a file, send the same call to the host's `file` tool (nuocad-mcp), or save the returned file yourself", path),
    recovery: "call again without `path` to get the file, or send the call to the `file` tool; nothing was written",
  };
}

/** The exports a host writes to a path, with the file extensions each writes (lower case), the format an extension
 *  picks when the call names none (upstream file.export: the extension decides), and whether the export's `name` comes
 *  from the file stem when the call gives none (upstream: the path's file stem names the solid or product). `none`: why the
 *  read may have no file to write. `unlinked`: never written over a file the design links. `design` false: the file is no export of the design, which keeps no record of it. */
export const PATH_EXPORTS: Readonly<Record<string, { readonly extensions: Readonly<Record<string, string | null>>; readonly what: string; readonly stemName: boolean; readonly none?: string; readonly design?: false; readonly unlinked?: true }>> = {
  "file.save_mesh": { extensions: { ".stl": "stl", ".3mf": "3mf", ".obj": "obj", ".glb": "glb" }, what: "an STL (.stl), 3MF (.3mf), OBJ (.obj) or GLB (.glb) file", stemName: true },
  "sketch.export_dxf": { extensions: { ".dxf": null }, what: "a DXF file (.dxf)", stemName: false },
  "file.export_face_dxf": { extensions: { ".dxf": null }, what: "a DXF file (.dxf)", stemName: false },
  "file.export_step": { extensions: { ".step": null, ".stp": null }, what: "a STEP file (.step or .stp)", stemName: true },
  "file.package": { extensions: { ".nuocad": null }, what: "a NuoCAD design file (.nuocad)", stemName: false, unlinked: true },
  "inspect.failure_report": { extensions: { ".json": null }, what: "a JSON file (.json)", stemName: false, none: "the geometry kernel has built everything it was asked to, so there is nothing to report", design: false },
  "sketch.solver_report": { extensions: { ".json": null }, what: "a JSON file (.json)", stemName: false, none: "the sketch solver has not crashed since NuoCAD started, so there is nothing to report", design: false },
};

/** The most characters an export's `name` may have (file.save_mesh's and file.export_step's schema, in UTF-16 units). */
const MAX_NAME = 200;

/** A file stem as an export's `name`: cut to MAX_NAME UTF-16 units as the schema counts them, never inside a character,
 *  and trimmed; "design" when nothing is left. */
export function stemName(stem: string): string {
  let out = "";
  for (const c of stem) {
    if (out.length + c.length > MAX_NAME) break;
    out += c;
  }
  return out.trim() || "design";
}

/** The file an export's result holds, as bytes: a mesh's `data` (base64 or text), a DXF's or a STEP file's text. Null
 *  when `value` is not such a result. */
export function exportedBytes(id: string, value: unknown): Uint8Array | null {
  const v = value as Record<string, unknown> | null;
  if (v === null || typeof v !== "object") return null;
  if (id === "file.save_mesh" && typeof v["data"] === "string") return v["encoding"] === "base64" ? fromBase64(v["data"]) : new TextEncoder().encode(v["data"]);
  if ((id === "sketch.export_dxf" || id === "file.export_face_dxf") && typeof v["dxf"] === "string") return new TextEncoder().encode(v["dxf"]);
  if ((id === "sketch.solver_report" || id === "inspect.failure_report") && typeof v["file"] === "string") return new TextEncoder().encode(v["file"]);
  if (id === "file.export_step" && typeof v["data"] === "string") return new TextEncoder().encode(v["data"]);
  if (id === "file.package" && typeof v["nuocad"] === "string") return fromBase64(v["nuocad"]);
  return null;
}

/** An export's result without the file itself (`data`, `dxf`, `file`, `nuocad`): what a host that wrote the file answers with. */
export function withoutFile(value: unknown): Record<string, unknown> {
  const { data: _d, dxf: _x, file: _f, encoding: _e, nuocad: _n, ...rest } = (value ?? {}) as Record<string, unknown>;
  void _d, void _x, void _f, void _e, void _n;
  return rest;
}
