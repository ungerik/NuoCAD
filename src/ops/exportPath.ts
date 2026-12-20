// The `path` of an export (file.save_mesh, sketch.export_dxf, file.export_step). NuoCAD's core writes no files: an export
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

/** The exports a host writes to a path, with the file extensions each writes (lower case) and the format an extension
 *  picks when the call names none (upstream file.export: the extension decides). */
export const PATH_EXPORTS: Readonly<Record<string, { readonly extensions: Readonly<Record<string, string | null>>; readonly what: string }>> = {
  "file.save_mesh": { extensions: { ".stl": "stl", ".3mf": "3mf" }, what: "an STL (.stl) or 3MF (.3mf) file" },
  "sketch.export_dxf": { extensions: { ".dxf": null }, what: "a DXF file (.dxf)" },
};

/** The file an export's result holds, as bytes: a mesh's `data` (base64 or text), a DXF's text. Null when `value` is not
 *  such a result. */
export function exportedBytes(id: string, value: unknown): Uint8Array | null {
  const v = value as Record<string, unknown> | null;
  if (v === null || typeof v !== "object") return null;
  if (id === "file.save_mesh" && typeof v["data"] === "string") return v["encoding"] === "base64" ? fromBase64(v["data"]) : new TextEncoder().encode(v["data"]);
  if (id === "sketch.export_dxf" && typeof v["dxf"] === "string") return new TextEncoder().encode(v["dxf"]);
  return null;
}

/** An export's result without the file itself (`data`, `dxf`): what a host that wrote the file answers with. */
export function withoutFile(value: unknown): Record<string, unknown> {
  const { data: _d, dxf: _x, encoding: _e, ...rest } = (value ?? {}) as Record<string, unknown>;
  void _d, void _x, void _e;
  return rest;
}
