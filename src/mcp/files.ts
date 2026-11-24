// Handlers of the file-io commands (file.save, doc.open) over Node's file system, for a server that serves one design
// from a file (nuocad-mcp; docs/plans/2026-11-22-mcp-library.md, the file tool). The runtime holds no files, so these run
// beside the server: file.save asks the runtime for the log and writes it with the project's other files, doc.open reads a
// file and opens it in the runtime. Every path is resolved inside one directory (`root`), symbolic links followed, so an
// agent never reads or writes outside it. Node only: nuocad/mcp/server exports it.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ErrorBase } from "../ops/errors.js";
import { newProject, readDesignFile, writeProject, type Project } from "../project/container.js";
import type { ToolContext } from "./context.js";
import type { CommandHandler } from "./tools.js";

export interface FileHandlersOptions {
  /** The directory every path is resolved in and confined to. */
  readonly root: string;
  /** The design's own file (what file.save writes when given no path), and its project as read (whose other files,
   *  voice notes and assets, a save keeps). Null for a design not saved yet. */
  readonly file?: string | null;
  readonly project?: Project | null;
}

/** The file handlers, sharing one notion of the design's current file: a save to a new path or an open moves it. */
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
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return refuse(`${given} is outside ${root}, the directory this server reads and writes`, pointer, given);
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
    const project = { ...(current.project ?? newProject(r.log)), log: r.log };
    const bytes = ext === ".nuocad" ? writeProject(project) : new TextEncoder().encode(r.log);
    // Written beside the target under a fresh name (created, never followed if something is there) and renamed over it,
    // so a failed write never leaves half a design.
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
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
    const read = readDesignFile(new Uint8Array(fs.readFileSync(target)));
    if (!read.ok) return { structured: null, error: { code: "BadParams", what: `${given}: ${read.code}: ${read.what}`, recovery: "open another file; the design that was open stays as it was", sideEffects: "none", context: { pointer: "/path", code: read.code } } };
    const r = await ctx.request({ kind: "open", log: read.project.log });
    if (r.kind !== "opened") return { structured: null, error: r.kind === "failed" ? r.error : { code: "Internal", what: `unexpected runtime answer ${r.kind}`, recovery: "retry", sideEffects: "unknown", context: {} } };
    if (!r.ok) return { structured: null, error: r.error };
    current = { file: target, project: read.zip ? read.project : null };
    const revision = r.snapshot.state.revision;
    return { structured: { path: path.relative(root, target), revision, warnings: [...r.warnings] }, revision };
  };

  return { "file.save": save, "doc.open": open };
}
