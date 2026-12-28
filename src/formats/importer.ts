// What an extension gives to teach NuoCAD a file format (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "File
// formats", decision 71): an importer turns the file into a .glb as the file is inserted, once. The design keeps that
// .glb, which NuoCAD reads itself, so it opens and rebuilds without the extension and never reads the old format again,
// and an importer may take its time (a decompressor, another program) where a replay may not.
//
// An importer runs where the runtime does, on bytes alone: it is given the file and those that lie beside it, reads no
// disk and no network, and says which files it missed, for the app or the server to look for them.

import type { GlbScene } from "./glb.js";

export interface ImportInput {
  /** The file's name, without a folder. */
  readonly name: string;
  readonly bytes: Uint8Array;
  /** A file the format names beside its own (`textures/oak.png`, `//textures\\oak.png`), or null when it was not given:
   *  found by its path below the file's folder, else by its name alone when just one has it. */
  file(path: string): Uint8Array | null;
}

export interface ImportOutput {
  /** The model: written as a .glb by NuoCAD, or a finished .glb's bytes. */
  readonly model: GlbScene | Uint8Array;
  /** What was left out or changed, in words. */
  readonly warnings: readonly string[];
  /** Files the format names that were not given, as it names them. */
  readonly missing?: readonly string[];
}

export interface FileImporter {
  /** A short id: `blend`. */
  readonly format: string;
  /** What a person calls it: `Blender`. */
  readonly title: string;
  /** The file extensions it reads, each with its dot, lower case: `.blend`. */
  readonly extensions: readonly string[];
  /** Whether a file is one of this format, by its bytes (the whole file is given; look at its start). */
  readonly sniff: (bytes: Uint8Array) => boolean;
  /** Reads the file. Throws an ImportError for one it cannot read, with the reason and what to do in words. */
  readonly convert: (input: ImportInput) => ImportOutput | Promise<ImportOutput>;
}

/** A file an importer cannot read, with the reason in words. `missing`: files it names that were not given and that it
 *  cannot be read without, as it names them. */
export class ImportError extends Error {
  constructor(message: string, readonly missing: readonly string[] = []) {
    super(message);
  }
}

/** The file extensions of the models NuoCAD takes, those with the most to them first (a scene before a bare mesh): of
 *  several models given together, the first of these is the one meant. */
export function modelExtensions(formats: readonly Pick<FileImporter, "extensions">[]): string[] {
  return [...formats.flatMap((f) => f.extensions), ".glb", ".gltf", ".3mf", ".obj", ".ply", ".stl"];
}

/** A file's place in such a list by its name, or the list's length when it has none. */
export function extensionRank(name: string, extensions: readonly string[]): number {
  const k = extensions.findIndex((e) => name.toLowerCase().endsWith(e));
  return k < 0 ? extensions.length : k;
}

const FORMAT = /^[a-z][a-z0-9]{0,15}$/;
const EXTENSION = /^\.[a-z0-9]{1,8}$/;

/** What is wrong with an importer's definition, or null. */
export function importerError(owner: string, x: FileImporter): string | null {
  if (typeof x?.format !== "string" || !FORMAT.test(x.format)) return `extension ${owner}: importer format ${JSON.stringify(x?.format)} is no short lower-case id (blend)`;
  if (typeof x.title !== "string" || !x.title) return `extension ${owner}: importer ${x.format} has no title`;
  if (!Array.isArray(x.extensions) || !x.extensions.length || !x.extensions.every((e) => EXTENSION.test(e))) return `extension ${owner}: importer ${x.format} names no file extensions (.blend)`;
  if (typeof x.sniff !== "function" || typeof x.convert !== "function") return `extension ${owner}: importer ${x.format} has no sniff or no convert function`;
  return null;
}

/** A path as a file names it, in parts: `//`, `./` and a leading drive or slash gone, `..` resolved, percent signs decoded. */
export function pathParts(path: string): string[] {
  let text = path;
  try {
    text = decodeURIComponent(path);
  } catch {
    // Not a URI: the text as it is.
  }
  const parts: string[] = [];
  for (const p of text.replace(/^[A-Za-z]:/, "").split(/[\\/]+/)) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return parts;
}

/** Looks files up as ImportInput.file does, among `files` by their paths below the folder of the file read: by
 *  as much of the path as names one, else by the name alone. Each is tried as it is written, then with capitals and small
 *  letters alike where that names one file alone. */
export function fileFinder(files: Readonly<Record<string, Uint8Array>>): (path: string) => Uint8Array | null {
  const as = [index(files, (p) => p), index(files, (p) => p.toLowerCase())];
  return (path) => {
    const parts = pathParts(path);
    // The longest part of the path that names a file counts, before its spelling does.
    for (let from = 0; from < parts.length; from++)
      for (const { byPath, spelt } of as) {
        const hit = byPath.get(parts.slice(from).map(spelt).join("/"));
        if (hit) return hit;
      }
    for (const { byName, spelt } of as) {
      const hit = byName.get(spelt(parts.at(-1) ?? ""));
      if (hit) return hit;
    }
    return null;
  };
}

/** The files by path and by name, each as `spelt`; null where several have it. */
function index(files: Readonly<Record<string, Uint8Array>>, spelt: (part: string) => string) {
  const byPath = new Map<string, Uint8Array | null>(), byName = new Map<string, Uint8Array | null>();
  for (const [name, bytes] of Object.entries(files)) {
    const parts = pathParts(name).map(spelt);
    if (!parts.length) continue;
    for (const [map, key] of [[byPath, parts.join("/")], [byName, parts.at(-1)!]] as const) map.set(key, map.has(key) ? null : bytes);
  }
  return { byPath, byName, spelt };
}
