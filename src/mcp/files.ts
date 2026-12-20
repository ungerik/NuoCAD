// Handlers of the file-io commands (file.save, doc.open) over Node's file system, for a server that serves one design
// from a file (nuocad-mcp; docs/plans/2026-11-22-mcp-library.md, the file tool). The runtime holds no files, so these run
// beside the server: file.save asks the runtime for the log and writes it with the project's other files, doc.open reads a
// file and opens it in the runtime. Every path is resolved inside one directory (`root`), symbolic links followed, so an
// agent never reads or writes outside it. Node only: nuocad/mcp/server exports it.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ErrorBase } from "../ops/errors.js";
import { assetsOf, MAX_PART_BYTES, newProject, ProjectBoundsError, readDesignFile, writeProject, type Project } from "../project/container.js";
import type { ToolContext } from "./context.js";
import type { CommandHandler, ImageReader } from "./tools.js";
import { MAX_CANVAS_BYTES, tooLarge } from "../ops/canvas.js";
import { MAX_MESH_BYTES, MAX_STEP_BYTES } from "../ops/assets.js";
import { errorText } from "../util/error.js";

export interface FileHandlersOptions {
  /** The directory every path is resolved in and confined to. */
  readonly root: string;
  /** The design's own file (what file.save writes when given no path), and its project as read (whose other files,
   *  voice notes and assets, a save keeps). Null for a design not saved yet. */
  readonly file?: string | null;
  readonly project?: Project | null;
}

/** The file handlers, sharing one notion of the design's current file: a save to a new path or an open moves it. */
/** Whether `rel`, a path.relative from the root, names something below the root: not the root itself, not a step out of
 *  it (`..`, `../x`), not another drive. A name that only starts with two dots (`..scan.png`) is inside. */
export function isBelow(rel: string): boolean {
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * A file's bytes read through one open descriptor, confined to `root` and to `max` bytes. A path checked and then
 * opened by name again can be swapped in between (a link to a file outside the root, a larger file), so the file is
 * opened once without following a link in its last part, the open file is checked to be the one at the confined path
 * now (its device and inode), and at most `max + 1` bytes are read from it: a file that grew past `max` is refused,
 * never held. Answers the bytes, or why not.
 */
export function readConfined(rootReal: string, given: string, max: number): { bytes: Uint8Array } | { refused: string; size?: number } {
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(rootReal, given));
  } catch {
    return { refused: "no such file" };
  }
  if (!isBelow(path.relative(rootReal, real))) return { refused: `it is outside ${rootReal}, the directory this server reads` };
  let fd: number;
  try {
    // O_NONBLOCK: a FIFO put in its place answers at once rather than hold the server.
    fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  } catch (e) {
    return { refused: `it cannot be read: ${errorText(e)}` };
  }
  try {
    const held = fs.fstatSync(fd);
    if (!held.isFile()) return { refused: "it is not a file" };
    // The file held is the one the confined path names now: a swap after the check above is refused.
    let now: fs.Stats;
    try {
      const again = fs.realpathSync(path.resolve(rootReal, given));
      if (!isBelow(path.relative(rootReal, again))) return { refused: "it changed while it was read" };
      now = fs.statSync(again);
    } catch {
      return { refused: "it changed while it was read" };
    }
    if (now.dev !== held.dev || now.ino !== held.ino) return { refused: "it changed while it was read" };
    if (held.size > max) return { refused: "too large", size: held.size };
    const buf = new Uint8Array(Math.min(held.size, max) + 1);
    let n = 0;
    for (;;) {
      const got = fs.readSync(fd, buf, n, buf.length - n, n);
      if (got === 0) break;
      n += got;
      if (n === buf.length) break;
    }
    if (n > max) return { refused: "too large", size: n };
    return { bytes: buf.slice(0, n) };
  } catch (e) {
    return { refused: `it cannot be read: ${errorText(e)}` };
  } finally {
    fs.closeSync(fd);
  }
}

export function nodeFileHandlers(options: FileHandlersOptions): Record<string, CommandHandler> {
  const root = fs.realpathSync(options.root);
  let current: { file: string | null; project: Project | null } = { file: options.file ? path.resolve(options.root, options.file) : null, project: options.project ?? null };
  const refuse = (what: string, pointer: string, got: unknown): { structured: null; error: ErrorBase } => ({
    structured: null,
    error: { code: "BadParams", what, recovery: `name a file inside ${root}`, sideEffects: "none", context: { pointer, got } },
  });
  /** The path resolved inside root, or why not. `exists`: the file itself must exist (its links followed). */
  const inside = (given: string, pointer: string, exists: boolean): string | { structured: null; error: ErrorBase } => {
    const resolved = path.resolve(root, given);
    let real: string;
    try {
      real = exists ? fs.realpathSync(resolved) : path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return refuse(`${given}: ${exists ? "no such file" : "its directory does not exist"}`, pointer, given);
    }
    const rel = path.relative(root, real);
    if (!isBelow(rel)) return refuse(`${given} is outside ${root}, the directory this server reads and writes`, pointer, given);
    return real;
  };

  const save: CommandHandler = async (params, ctx: ToolContext) => {
    const given = typeof params["path"] === "string" ? params["path"] : current.file;
    if (!given) return refuse("the design has no file yet: give a path", "/path", undefined);
    const ext = path.extname(given).toLowerCase();
    if (ext !== ".nuocad" && ext !== ".jsonl") return refuse(`${given}: NuoCAD saves a project (.nuocad) or a bare log (.jsonl)`, "/path", given);
    const r = await ctx.request({ kind: "log" });
    if (r.kind !== "log") return { structured: null, error: r.kind === "failed" ? r.error : { code: "Internal", what: `unexpected runtime answer ${r.kind}`, recovery: "retry", sideEffects: "none", context: {} } };
    // Checked after the await, right before the write, so the directory is the one written in.
    const target = inside(given, "/path", false);
    if (typeof target !== "string") return target;
    // The images the canvases show and the STEP and mesh files the imports read go beside the log: a bare log cannot
    // carry them.
    const assets = Object.entries(r.assets ?? {});
    if (ext === ".jsonl" && assets.length) {
      const step = assets.filter(([name]) => name.endsWith(".step")).length;
      const mesh = assets.filter(([name]) => /\.(stl|obj|ply|3mf|gltf|glb)$/u.test(name)).length;
      const images = assets.length - step - mesh;
      const imports = [step ? "STEP" : "", mesh ? "mesh" : ""].filter(Boolean).join(" and ");
      const what = !images ? `imports ${imports} files` : imports ? `shows images and imports ${imports} files` : "shows images (its canvases' assets)";
      return refuse(`${given}: the design ${what}, which a bare log cannot hold: save it as a project (.nuocad)`, "/path", given);
    }
    const files = new Map(current.project?.files ?? []);
    for (const [name, bytes] of assets) files.set(name, bytes);
    const project: Project = { ...(current.project ?? newProject(r.log)), log: r.log, files };
    // A project past the bounds a reader keeps is refused before anything is written: the old file stays as it was.
    let bytes: Uint8Array;
    try {
      bytes = ext === ".nuocad" ? writeProject(project) : new TextEncoder().encode(r.log);
    } catch (e) {
      if (e instanceof ProjectBoundsError) return refuse(`${given}: ${e.message}`, "/path", given);
      throw e;
    }
    if (bytes.length > MAX_PART_BYTES) return refuse(`${given}: the log is ${bytes.length} bytes, more than the ${MAX_PART_BYTES} a log may be`, "/path", given);
    // Written beside the target under a fresh name (created, never followed if something is there) and renamed over it,
    // so a failed write never leaves half a design.
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
    // The directory is the one checked: one swapped for a link out of the root since is refused, nothing written.
    let dirNow: string | null;
    try {
      dirNow = fs.realpathSync(path.dirname(target));
    } catch {
      dirNow = null;
    }
    if (dirNow !== path.dirname(target)) return refuse(`${given}: its directory changed while the design was saved`, "/path", given);
    try {
      fs.writeFileSync(tmp, bytes, { flag: "wx" });
      fs.renameSync(tmp, target);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
    current = { file: target, project };
    return { structured: { path: path.relative(root, target), bytes: bytes.length, revision: r.revision }, revision: r.revision };
  };

  const open: CommandHandler = async (params, ctx: ToolContext) => {
    const given = params["path"] as string;
    const target = inside(given, "/path", true);
    if (typeof target !== "string") return target;
    // Read through one descriptor, at most the bytes a design file may have (readDesignFile's bound): a file swapped or
    // grown after the check above is refused.
    const file = readConfined(root, path.relative(root, target), MAX_PART_BYTES);
    if ("refused" in file) return refuse(`${given}: ${file.refused === "too large" ? `the file is ${file.size} bytes or more, more than the ${MAX_PART_BYTES} a design file may be` : file.refused}`, "/path", given);
    const read = readDesignFile(file.bytes);
    if (!read.ok) return { structured: null, error: { code: "BadParams", what: `${given}: ${read.code}: ${read.what}`, recovery: "open another file; the design that was open stays as it was", sideEffects: "none", context: { pointer: "/path", code: read.code } } };
    const r = await ctx.request({ kind: "open", log: read.project.log, assets: assetsOf(read.project) });
    if (r.kind !== "opened") return { structured: null, error: r.kind === "failed" ? r.error : { code: "Internal", what: `unexpected runtime answer ${r.kind}`, recovery: "retry", sideEffects: "unknown", context: {} } };
    if (!r.ok) return { structured: null, error: r.error };
    current = { file: target, project: read.zip ? read.project : null };
    const revision = r.snapshot.state.revision;
    return { structured: { path: path.relative(root, target), revision, warnings: [...r.warnings] }, revision };
  };

  return { "file.save": save, "doc.open": open };
}

/** The most bytes an image file the server reads for canvas.insert may have before its bytes are checked: a little over
 *  the canvas cap, so an image just over it is refused with its size (canvas.ts tooLarge). */
const MAX_IMAGE_READ = MAX_CANVAS_BYTES + 1;

/** Reads an image file for canvas.insert, confined to `root` as the file handlers are (nuocadTools' `images`): the
 *  server puts its bytes in the design's assets and the command names the asset, so an agent inserts a canvas from a file
 *  path in one call. */
export function nodeImageReader(options: { readonly root: string }): ImageReader {
  return nodeFileReader(options.root, MAX_IMAGE_READ, "an image file", (size) => `${tooLarge(size)}`, "give a smaller image; nothing was changed");
}

/** Reads a STEP file for file.insert_step, confined to `root` as the file handlers are (nuocadTools' `stepFiles`): the
 *  server puts its bytes in the design's assets and the command names the asset. */
export function nodeStepReader(options: { readonly root: string }): ImageReader {
  return nodeFileReader(options.root, MAX_STEP_BYTES, "a STEP file", (size) => `the file has ${size} bytes, more than the ${MAX_STEP_BYTES} a design keeps`, "give a smaller STEP file; nothing was changed");
}

/** Reads a mesh file (STL, OBJ, PLY, 3MF, glTF, GLB) for file.insert_mesh, confined to `root` as the file handlers are
 *  (nuocadTools' `meshFiles`): the server puts its bytes in the design's assets and the command names the asset. */
export function nodeMeshReader(options: { readonly root: string }): ImageReader {
  return nodeFileReader(options.root, MAX_MESH_BYTES, "a mesh file", (size) => `the file has ${size} bytes, more than the ${MAX_MESH_BYTES} a design keeps`, "give a smaller mesh file; nothing was changed");
}

/** Reads a file inside `root` (symbolic links followed) of at most `max` bytes. */
function nodeFileReader(rootDir: string, max: number, what: string, tooBig: (size: number) => string, smaller: string): ImageReader {
  const root = fs.realpathSync(rootDir);
  return async (given: string) => {
    const refuse = (why: string, recovery: string) => ({ error: { code: "BadParams" as const, what: why, recovery, sideEffects: "none" as const, context: { pointer: "/path", got: given } } });
    const r = readConfined(root, given, max);
    if ("bytes" in r) return { bytes: r.bytes };
    if (r.refused === "too large") return refuse(`${given}: ${tooBig(r.size ?? max + 1)}`, smaller);
    if (r.refused.startsWith("it is outside")) return refuse(`${given} is outside ${root}, the directory this server reads`, `name ${what} inside ${root}`);
    if (r.refused === "no such file") return refuse(`${given}: no such file`, `name ${what} inside ${root}`);
    if (r.refused === "it is not a file") return refuse(`${given} is not a file`, `name ${what} inside ${root}`);
    return refuse(`${given}: ${r.refused}`, `name ${what} inside ${root} this server may read`);
  };
}
