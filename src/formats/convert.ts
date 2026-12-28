// A picked file made into one a design can keep (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "File formats"):
// the runtime's `file.convert`, which the app's Insert Mesh and the MCP server ask before they add a mesh file. A format
// NuoCAD does not read itself goes through the importer an extension registered for it; a glTF that lies in several files
// or is compressed becomes one plain .glb; a zip is unpacked and what it holds is taken the same way; any other file is
// answered as `kept`: it goes in as it is. It touches no design.

import { unzipSync } from "fflate";
import { badParams, type ErrorBase } from "../ops/errors.js";
import { sniffMeshFormat } from "../mesh/import.js";
import { MeshReadError } from "../mesh/read/types.js";
import { isGlb, isGltfJson } from "../mesh/read/gltfFile.js";
import { isZip } from "../mesh/read/threemf.js";
import { errorText } from "../util/error.js";
import { writeGlb } from "./glb.js";
import { gltfNeedsWork, MissingFiles, plainGltf } from "./gltf.js";
import { fileFinder, ImportError, pathParts, type FileImporter, type ImportInput, type ImportOutput } from "./importer.js";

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

export type Converted =
  /** The file goes into the design as it is. */
  | { readonly ok: true; readonly kept: true }
  | {
      readonly ok: true;
      readonly kept: false;
      /** The .glb (or, from a zip, the mesh file in it) to put into the design. */
      readonly bytes: Uint8Array;
      /** The file read: the one given, or the one in the zip. */
      readonly name: string;
      readonly from: string;
      readonly by?: { readonly id: string; readonly version: string };
      readonly warnings: readonly string[];
      /** Files it names that were not given: with them the model would be more complete. */
      readonly missing: readonly string[];
    }
  /** `missing`: files it cannot be read without. */
  | { readonly ok: false; readonly error: ErrorBase; readonly missing?: readonly string[] };

/** The most a zip may expand to. */
const MAX_UNPACKED = 1 << 30;
const MODEL = /\.(gltf|glb|stl|obj|ply|3mf)$/i;

export async function convertFile(req: ConvertRequest, importers: readonly RegisteredImporter[]): Promise<Converted> {
  if (typeof req.name !== "string" || !(req.bytes instanceof Uint8Array)) return { ok: false, error: badParams("file.convert", "/bytes", "a file's bytes, with its name", req.name) };
  const refused = (why: string): Converted => ({ ok: false, error: unreadable(req.name, why, "take a file NuoCAD reads, or export the model as a .glb") });
  const importerOf = (name: string, bytes: Uint8Array) => importers.find((x) => x.importer.sniff(bytes)) ?? null;
  let { name, bytes } = req, files = req.files ?? {}, packed = false;
  try {
    if (!importerOf(name, bytes) && isZip(bytes)) {
      const inside = unpack(bytes, (n) => MODEL.test(n) || importers.some((x) => x.importer.extensions.some((e) => n.toLowerCase().endsWith(e))));
      if (!inside) return { ok: true, kept: true };
      ({ name, bytes, files } = inside);
      packed = true;
    }
    const importer = importerOf(name, bytes);
    const find = fileFinder(files);
    const input: ImportInput = { name: pathParts(name).at(-1) ?? name, bytes, file: find };
    let out: ImportOutput | null = null;
    if (importer) out = await importer.importer.convert(input);
    else if ((isGlb(bytes) || isGltfJson(bytes)) && gltfNeedsWork(bytes)) out = await plainGltf(input);
    if (!out) {
      if (!packed) return { ok: true, kept: true };
      if (!sniffMeshFormat(bytes)) return refused(`${name} in the zip is no mesh file NuoCAD reads`);
      return { ok: true, kept: false, bytes, name: input.name, from: "zip", warnings: [], missing: [] };
    }
    const model = out.model instanceof Uint8Array ? out.model : writeGlb(out.model);
    return { ok: true, kept: false, bytes: model, name: input.name, from: importer?.importer.format ?? "gltf", ...(importer ? { by: importer.by } : {}), warnings: out.warnings, missing: [...new Set(out.missing ?? [])] };
  } catch (e) {
    if (e instanceof MissingFiles) return { ok: false, error: unreadable(req.name, e.message, "put the files it names beside it"), missing: e.missing };
    if (e instanceof ImportError || e instanceof MeshReadError) return refused(e.message);
    // A file an importer did not foresee is the file's fault or the importer's, never the design's.
    return refused(`it cannot be read: ${errorText(e)}`);
  }
}

/** The refusal of a file, its reason as the reader words it. */
function unreadable(name: string, why: string, fix: string): ErrorBase {
  return { code: "BadParams", what: `${name}: ${why}`, fix, recovery: "nothing was changed", sideEffects: "none", context: { file: name } };
}

/** The model a zip holds and the files beside it, or null for a zip that is a 3MF or holds no model. */
function unpack(bytes: Uint8Array, isModel: (name: string) => boolean): { name: string; bytes: Uint8Array; files: Record<string, Uint8Array> } | null {
  let expanded = 0, package3mf = false;
  const parts = unzipSync(bytes, {
    filter: (f) => {
      if (f.name === "[Content_Types].xml") package3mf = true;
      expanded += f.originalSize;
      if (expanded > MAX_UNPACKED) throw new MeshReadError("the zip expands to more than 1 GB");
      return !f.name.endsWith("/") && !/(^|\/)(__MACOSX\/|\._)/.test(f.name);
    },
  });
  if (package3mf) return null;
  const models = Object.keys(parts).filter(isModel);
  // A model often comes in several formats and qualities: the one with the most to it (a scene before a bare mesh), then
  // the one nearest the top, then the largest.
  const rank = (n: string) => ["blend", "glb", "gltf", "3mf", "obj", "ply", "stl"].indexOf(n.toLowerCase().split(".").at(-1)!);
  const depth = (n: string) => n.split("/").length;
  models.sort((a, b) => rank(a) - rank(b) || depth(a) - depth(b) || parts[b]!.length - parts[a]!.length || (a < b ? -1 : 1));
  const name = models[0];
  if (name === undefined) return null;
  const folder = name.slice(0, name.lastIndexOf("/") + 1);
  const files: Record<string, Uint8Array> = {};
  for (const [n, b] of Object.entries(parts)) if (n !== name) files[n.startsWith(folder) ? n.slice(folder.length) : n] = b;
  return { name, bytes: parts[name]!, files };
}
