// A picked file made into one a design can keep (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "File formats"):
// the runtime's `file.convert`, which the app's Insert Mesh and the MCP server ask before they add a mesh file. A format
// NuoCAD does not read itself goes through the importer an extension registered for it; a glTF that lies in several files
// or is compressed becomes one plain .glb; a zip is unpacked and what it holds is taken the same way; any other file is
// answered as `kept`: it goes in as it is. It touches no design.

import { unzipSync } from "fflate";
import { badParams, type ErrorBase } from "../ops/errors.js";
import { sniffMeshFormat } from "../mesh/import.js";
import { MeshReadError } from "../mesh/read/types.js";
import { isZip } from "../mesh/read/threemf.js";
import { errorText } from "../util/error.js";
import { writeGlb } from "./glb.js";
import { GLTF_IMPORTER } from "./gltf.js";
import { extensionRank, fileFinder, ImportError, modelExtensions, pathParts, type FileImporter } from "./importer.js";

/** The formats importers of extensions read, as a client lists them. */
export interface FormatInfo {
  readonly format: string;
  readonly title: string;
  readonly extensions: readonly string[];
  /** The extension that reads it, with its version. */
  readonly by: { readonly id: string; readonly version: string };
}

export interface RegisteredImporter {
  readonly importer: FileImporter;
  readonly by: { readonly id: string; readonly version: string };
}

export interface ConvertRequest {
  readonly name: string;
  readonly bytes: Uint8Array;
  /** Files that lie beside it, by their paths below its folder. */
  readonly files?: Readonly<Record<string, Uint8Array>>;
}

/** Where a converted mesh came from (file.insert_mesh's `source`). */
export interface MeshSource {
  /** The file read: the one given, or the one in the zip. */
  readonly file: string;
  readonly format: string;
  /** The extension that read it, with its version. */
  readonly by?: string;
}

export type Converted =
  /** The file goes into the design as it is. */
  | { readonly ok: true; readonly kept: true }
  | {
      readonly ok: true;
      readonly kept: false;
      /** The .glb (or, from a zip, the mesh file in it) to put into the design. */
      readonly bytes: Uint8Array;
      /** What it was made from, as file.insert_mesh records it. */
      readonly source: MeshSource;
      /** What a person calls that format. */
      readonly title: string;
      readonly warnings: readonly string[];
      /** Files it names that were not given: with them the model would be more complete. */
      readonly missing: readonly string[];
    }
  /** `missing`: files it cannot be read without; `title`: what a person calls its format. */
  | { readonly ok: false; readonly error: ErrorBase; readonly missing?: readonly string[]; readonly title?: string };

/** The most a zip may expand to. */
const MAX_UNPACKED = 1 << 30;

export async function convertFile(req: ConvertRequest, importers: readonly RegisteredImporter[]): Promise<Converted> {
  if (typeof req.name !== "string" || !(req.bytes instanceof Uint8Array)) return { ok: false, error: badParams("file.convert", "/bytes", "a file's bytes, with its name", req.name) };
  const refused = (why: string): Converted => ({ ok: false, error: unreadable(req.name, why, "take a file NuoCAD reads, or export the model as a .glb") });
  // The extensions' importers, then NuoCAD's own for a glTF it cannot keep as it is.
  const readers: readonly { readonly importer: FileImporter; readonly by?: RegisteredImporter["by"] }[] = [...importers, { importer: GLTF_IMPORTER }];
  /** Of several that know the bytes, the one that also knows the name. */
  const readerOf = (name: string, bytes: Uint8Array) => {
    const able = readers.filter((x) => x.importer.sniff(bytes));
    return able.find((x) => extensionRank(name, x.importer.extensions) < x.importer.extensions.length) ?? able[0];
  };
  let { name, bytes } = req, find = fileFinder(req.files ?? {}), packed = false, title: string | undefined;
  try {
    let reader = readerOf(name, bytes);
    if (!reader && isZip(bytes)) {
      const inside = unpack(bytes, modelExtensions(importers.map((x) => x.importer)));
      if (!inside) return { ok: true, kept: true };
      ({ name, bytes } = inside);
      // What the zip does not hold may lie beside it.
      const packedWith = fileFinder(inside.files), beside = find;
      find = (path) => packedWith(path) ?? beside(path);
      packed = true;
      reader = readerOf(name, bytes);
    }
    const file = pathParts(name).at(-1) ?? name;
    const made = (model: Uint8Array, format: string, title: string, warnings: readonly string[] = [], missing: readonly string[] = []): Converted => ({
      ok: true,
      kept: false,
      bytes: model,
      source: { file: file.slice(0, 255), format, ...(reader?.by ? { by: `${reader.by.id} ${reader.by.version}` } : {}) },
      title,
      warnings,
      missing: [...new Set(missing)],
    });
    if (!reader) {
      if (!packed) return { ok: true, kept: true };
      if (!sniffMeshFormat(bytes)) return refused(`${name} in the zip is no mesh file NuoCAD reads`);
      return made(bytes, "zip", "zip");
    }
    title = reader.importer.title;
    const out = await reader.importer.convert({ name: file, bytes, file: find });
    return made(out.model instanceof Uint8Array ? out.model : writeGlb(out.model), reader.importer.format, title, out.warnings, out.missing);
  } catch (e) {
    if (e instanceof ImportError && e.missing.length) return { ok: false, error: unreadable(req.name, e.message, "put the files it names beside it"), missing: e.missing, ...(title !== undefined ? { title } : {}) };
    if (e instanceof ImportError || e instanceof MeshReadError) return refused(e.message);
    // A file an importer did not foresee is the file's fault or the importer's, never the design's.
    return refused(`it cannot be read: ${errorText(e)}`);
  }
}

/** The refusal of a file, its reason as the reader words it. */
function unreadable(name: string, why: string, fix: string): ErrorBase {
  return { code: "BadParams", what: `${name}: ${why}`, fix, recovery: "nothing was changed", sideEffects: "none", context: { file: name } };
}

/** The model a zip holds and the files beside it, or null for a zip that is a 3MF or holds no model (`extensions`, the
 *  ones with the most to them first). */
function unpack(bytes: Uint8Array, extensions: readonly string[]): { name: string; bytes: Uint8Array; files: Record<string, Uint8Array> } | null {
  // The names first, so a 3MF, which goes in as it is, is not expanded.
  const names: string[] = [];
  let expanded = 0;
  unzipSync(bytes, { filter: (f) => (names.push(f.name), (expanded += f.originalSize), false) });
  const models = names.filter((n) => isFile(n) && extensionRank(n, extensions) < extensions.length);
  if (names.includes("[Content_Types].xml") || !models.length) return null;
  if (expanded > MAX_UNPACKED) throw new MeshReadError("the zip expands to more than 1 GB");
  const parts = unzipSync(bytes, { filter: (f) => isFile(f.name) });
  // A model often comes in several formats and qualities: the one with the most to it, then the one nearest the top, then
  // the largest.
  const depth = (n: string) => n.split("/").length;
  models.sort((a, b) => extensionRank(a, extensions) - extensionRank(b, extensions) || depth(a) - depth(b) || parts[b]!.length - parts[a]!.length || (a < b ? -1 : 1));
  const name = models[0]!;
  const folder = name.slice(0, name.lastIndexOf("/") + 1);
  const files: Record<string, Uint8Array> = {};
  for (const [n, b] of Object.entries(parts)) if (n !== name) files[n.startsWith(folder) ? n.slice(folder.length) : n] = b;
  return { name, bytes: parts[name]!, files };
}

/** Whether a zip's entry is a file of its own: no folder, and none of the notes macOS adds. */
function isFile(name: string): boolean {
  return !name.endsWith("/") && !/(^|\/)(__MACOSX\/|\._)/.test(name);
}
