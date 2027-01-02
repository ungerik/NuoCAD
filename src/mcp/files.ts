// Handlers of the file-io commands (file.save, doc.open) over Node's file system, for a server that serves one design
// from a file (nuocad-mcp; docs/plans/2026-11-22-mcp-library.md, the file tool). The runtime holds no files, so these run
// beside the server: file.save asks the runtime for the log and writes it with the project's other files, doc.open reads a
// file and opens it in the runtime. Every path is resolved inside one directory (`root`), symbolic links followed, so an
// agent never reads or writes outside it. Node only: nuocad/mcp/server exports it.
//
// The exports with a `path` (file.save_mesh, sketch.export_dxf, file.export_face_dxf, file.export_step, file.package, inspect.failure_report, sketch.solver_report; src/ops/exportPath.ts) run here too, through the file
// tool: the export read runs without the path, and its file is written there, replacing one already there in one rename
// (upstream file.export), with an export record (src/project/evidence.ts) kept with the design and written into its file
// at the next file.save, as the app's exports do. file.save also writes the design's Also save as files beside it
// (src/project/alsoExport.ts; upstream also_export), their records in the design file it writes. It never replaces a design
// that is not as this one was last opened or saved there, unless the call says `overwrite` (upstream file.save).

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { designContent, linkCycle } from "../project/content.js";
import type { LinkEntry, LinkFiles, Looked } from "./links.js";
import path from "node:path";
import type { ErrorBase } from "../ops/errors.js";
import { assetsOf, MAX_PART_BYTES, newProject, PREVIEW_FILE, ProjectBoundsError, readDesignFile, writeProject, type Project } from "../project/container.js";
import { isSolidcraftFile } from "../solidcraftImport/file.js";
import { projectOf, toldOf } from "../solidcraftImport/report.js";
import { encodeMaxPng } from "../project/png.js";
import { applyAutoPreview, PREVIEW_HEIGHT, PREVIEW_WIDTH, screenshotsOf } from "../project/screenshots.js";
import { directoryUse, ignoreRulesOf, loadDirectory, localLocator, saveDirectory } from "../storage/localFs.js";
import { StorageError } from "../storage/types.js";
import { turned } from "../view/cameras.js";
import { DEFAULT_CAMERA } from "../view/orbit.js";
import { renderScene } from "../view/render.js";
import { sceneBounds, sceneOfSnapshot } from "../view/scene.js";
import { imageOf } from "../view/headless.js";
import { PaintStore } from "../view/paintTextures.js";
import { entryDigests, isManagedProjectPath, LOG_FILE, MANIFEST_FILE, projectToEntries, RESULTS_FILE, REVISION_FILES } from "../project/tree.js";
import { addEvidence, EVIDENCE_INDEX, evidenceFile } from "../project/evidence.js";
import { alsoExportFormatsFor, makeAlsoExports, recordAlsoExports, type AlsoExportFile, type ExportReader } from "../project/alsoExport.js";
import { alsoExportFormats, type AlsoExportFormat, type Metadata } from "../ops/metadata.js";
import { builtOtherwise, designLink, fileNameIn, fromBase64Url, LINKED_FILE_EXPANDED, LINKED_URL_BYTES, LINKED_URL_EXPANDED, linkProject, linkResult, MAX_FILE_TEXT, MAX_MADE_LINK, readLinkText, toBase64Url, type LinkOptions } from "../project/link.js";
import { projectUpTo } from "../project/handover.js";
import { version } from "../version.js";
import { differsText, linkAdvice, linkOptions, MAX_TYPED_LINK, tooLongLink, type Fetched } from "./designLinks.js";
import { fetchDesignFile } from "./fetchDesign.js";
import { exportedBytes, PATH_EXPORTS, stemName, withoutFile } from "../ops/exportPath.js";
import { isUnmet } from "../ops/requirements.js";
import type { State } from "../ops/cadops.js";
import type { ToolContext } from "./context.js";
import { badParams } from "../ops/errors.js";
import type { DesignWriter } from "./definition.js";
import type { CommandHandler, ImageReader } from "./tools.js";
import type { DesignTarget } from "./extract.js";
import { nameKey } from "../ops/partFiles.js";
import { MAX_CANVAS_BYTES, tooLarge } from "../ops/canvas.js";
import { MAX_MESH_BYTES, MAX_STEP_BYTES } from "../ops/assets.js";
import { errorText } from "../util/error.js";
import type { DesignMark } from "../runtime/protocol.js";

export interface FileHandlersOptions {
  /** The directory every path is resolved in and confined to. */
  readonly root: string;
  /** The design's own file (what file.save writes when given no path), and its project as read (whose other files,
   *  voice notes and assets, a save keeps). Null for a design not saved yet. */
  readonly file?: string | null;
  readonly project?: Project | null;
  /** What `file` held as its project was read (designContents, taken ahead of reading it), so that a change since then is
   *  noticed at the first save. Default: what it holds as the handlers are made. */
  readonly contents?: string | null;
  /** Called whenever file.save wrote the design to a file or doc.open opened one: the design's file from then on, and the
   *  revision it holds. */
  readonly onFile?: (file: string | null, revision: number) => void;
  /** Fetches the design file a link names (fetchDesign.ts); null: this host opens no address (nuocad-mcp --no-fetch). */
  readonly fetch?: ((url: string) => Promise<Fetched>) | null;
  /** Called when the design got an export record its file does not hold: after an export, whose record makes no new
   *  revision, and after onFile when a bare log (.jsonl), which holds none, was saved. */
  readonly onUnsavedRecord?: () => void;
}

/** Server instructions that go with these handlers: nothing else keeps an agent's work. */
export const FILE_INSTRUCTIONS =
  "Nothing is saved by itself. While you work without the open NuoCAD app, the design is in this server's memory, and changes no file holds are gone when the session ends or the server restarts: save each finished piece of work with the file tool (file.save; give a path when the design has no file yet) and tell the user which file holds it. Until then, tell them it is not saved. A design in the open app is the user's to save.";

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
export function readConfined(rootReal: string, given: string, max: number): { bytes: Uint8Array; real: string } | { refused: string; size?: number } {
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
    return { bytes: buf.slice(0, n), real };
  } catch (e) {
    return { refused: `it cannot be read: ${errorText(e)}` };
  } finally {
    fs.closeSync(fd);
  }
}

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Ahead of the digest of a file that the folder's ignore rules name (designContents). */
const IGNORED = "ignored ";

/** What the design at `target` holds, to tell later whether another program changed it: a file's digest, or those of the
 *  records of a project folder (REVISION_FILES), as local Git compares them, and those of its session tracks, as a save
 *  deletes those that are not the design's and writes the others again (the app's save after a mere camera move changes
 *  nothing but the track). Not its time, which a sync service changes alone. Null when a save there replaces no design:
 *  nothing is there, or a symbolic link, whose file stays as it is. */
export function designContents(target: string): string | null {
  return contentsBeside(target, new Map());
}

/** designContents, with the digests in `written`, by the names in a folder ("" for a file), for what a save just wrote
 *  there: read again, a change made right after it would count as its own. `rules`: the ignore rules it saved by. */
function contentsBeside(target: string, written: ReadonlyMap<string, string>, rules = ignoreRulesOf(target)): string | null {
  const at = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!at || at.isSymbolicLink()) return null;
  try {
    if (!at.isDirectory() && !at.isFile()) return "unreadable"; // a pipe: reading it would wait, or take what is in it
    if (!at.isDirectory()) return written.get("") ?? digestOf(fs.readFileSync(target));
    if (!fs.existsSync(path.join(target, LOG_FILE))) return null;
    const digest = (name: string): string => {
      const file = path.join(target, name);
      const own = written.get(name);
      if (own) return own;
      const there = fs.statSync(file, { throwIfNoEntry: false });
      if (there && !there.isFile()) throw new Error(`${name} is no file`);
      return there ? digestOf(fs.readFileSync(file)) : "-";
    };
    const sessions = path.join(target, "sessions");
    const names = new Set([...written.keys(), ...(fs.existsSync(sessions) ? fs.readdirSync(sessions).map((name) => `sessions/${name}`) : [])]);
    // Opening leaves out a file the rules name. Marked, as a save would delete it once the rule is gone.
    const marked = (name: string): string => {
      const now = digest(name);
      return now !== "-" && rules.ignores(name) ? `${IGNORED}${now}` : now;
    };
    // An ignored track is in no save's way, so one that can't be read stops none.
    const markedTrack = (name: string): string => {
      try {
        return marked(name);
      } catch (e) {
        if (rules.ignores(name)) return IGNORED;
        throw e;
      }
    };
    const tracks = [...names]
      .filter((name) => name.startsWith("sessions/") && isManagedProjectPath(name))
      .filter((name) => written.size === 0 || written.has(name) || rules.ignores(name)) // another came after the save
      .sort();
    return [...REVISION_FILES.map(marked), ...tracks.map((name) => `${name}:${markedTrack(name)}`)].join("|");
  } catch {
    return "unreadable";
  }
}

/** Whether a folder that holds `now` differs from `before` only by files a save of `project` writes (designContents). */
function isOwnWork(now: string, before: string | null, project: Project): boolean {
  const was = (before ?? "").split("|");
  const own = entryDigests(projectToEntries(project));
  const tracks = new Set(now.split("|").slice(REVISION_FILES.length).map((part) => part.split(":")[0]!));
  // A track of the design that is gone was deleted by another program.
  if (was.slice(REVISION_FILES.length).some((part) => own.has(part.split(":")[0]!) && !tracks.has(part.split(":")[0]!))) return false;
  return now.split("|").every((part, i) => {
    const record = REVISION_FILES[i];
    if (record !== undefined) return part.replace(IGNORED, "") === (own.get(record) ?? "-") || part === (was[i] ?? "-");
    const [name, digest] = part.split(":");
    return was.includes(part) || own.get(name!) === digest!.replace(IGNORED, "");
  });
}

/** What a project keeps of its bodies' results (file.save's `results`, which a later save goes on with). */
function resultsKept(project: Project | null): "none" | "measures" | "shapes" {
  const part = project?.files.get(RESULTS_FILE);
  if (!part) return "none";
  const text = new TextDecoder().decode(part);
  try {
    return (JSON.parse(text) as { with_shapes?: unknown } | null)?.with_shapes === true ? "shapes" : "measures";
  } catch {
    return "none";
  }
}

export function nodeFileHandlers(options: FileHandlersOptions): Record<string, CommandHandler> {
  const root = fs.realpathSync(options.root);
  /** The design's own file with its directory's links followed, as `inside` resolves a path, so the two compare. */
  const ownFile = (file: string): string => {
    const resolved = path.resolve(options.root, file);
    try {
      return path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch {
      return resolved;
    }
  };
  let current: { file: string | null; project: Project | null } = { file: options.file ? ownFile(options.file) : null, project: options.project ?? null };
  /** Counts the designs doc.open put in place: an export that returns after one must not record into it. */
  let opened = 0;
  /** Whether a rename to `file` would replace `own`: the same path, or the same file under another name (a case variant on
   *  a file system that ignores case, as macOS's does). A symbolic link at `file` is replaced, not followed, so it is not
   *  that file. */
  const isSameFile = (file: string, own: string): boolean => {
    if (file === own) return true;
    try {
      const at = fs.lstatSync(file);
      const to = fs.statSync(own);
      return at.dev === to.dev && at.ino === to.ino;
    } catch {
      return false;
    }
  };
  const isOwnFile = (file: string): boolean => current.file !== null && isSameFile(file, current.file);
  /** What each place held (designContents) as the open design was last opened or saved there. */
  const held = new Map<string, string | null>();
  if (current.file !== null) held.set(current.file, options.contents === undefined ? designContents(current.file) : options.contents);
  const hold = (target: string, contents: string | null): void => {
    // One file can have two names, in another case (isSameFile): the older one's contents are out of date.
    for (const file of [...held.keys()]) if (isSameFile(target, file)) held.delete(file);
    held.set(target, contents);
  };
  const refuse = (what: string, pointer: string, got: unknown, recovery = `name a file inside ${root}`): { structured: null; error: ErrorBase } => ({
    structured: null,
    error: { code: "BadParams", what, recovery, sideEffects: "none", context: { pointer, got } },
  });
  const conflict = (what: string, recovery: string): { structured: null; error: ErrorBase } => ({ structured: null, error: { code: "Conflict", what, recovery, sideEffects: "none", context: {} } });
  const refuseReadOnly = (given: string) => refuse(`${given}: the file is read-only on disk, so it is not replaced; name another \`path\``, "/path", given);
  /** Why a save would lose what is at `target`: another design, or a change made since this one was opened or saved there. */
  const refuseReplacing = (given: string, target: string) => {
    const now = designContents(target);
    if (now === null) return null;
    const known = [...held].find(([file]) => isSameFile(target, file));
    if (known?.[1] === now && now !== "unreadable") return null;
    return known
      ? conflict(`${given} changed on disk since this design was opened or saved there; nothing was written`, "ask the user which version to keep: save this one under another `path`, or pass overwrite: true to replace the file and lose the other changes")
      : conflict(`there is already a file or another design at ${given}; nothing was written`, "save under another `path`, or pass overwrite: true to replace what is there, if the user wants that");
  };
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

  // Saves run one after another: each writes the log it fetched, and Also save as makes its files in between, so a save
  // that started first and finished last would put an older design over a newer one.
  let saving: Promise<unknown> = Promise.resolve();
  const save: CommandHandler = (params, ctx) => {
    // The design the call is of, taken when it arrives: a doc.open that lands while this save waits its turn puts
    // another in place, whose log must not be written where this call asked.
    const design = opened;
    const run = saving.then(() => saveNow(params, ctx, design));
    saving = run.catch(() => undefined);
    return run;
  };

  const saveNow = async (params: Record<string, unknown>, ctx: ToolContext, design: number): ReturnType<CommandHandler> => {
    const given = typeof params["path"] === "string" ? params["path"] : current.file;
    if (!given) return refuse("the design has no file yet: give a path", "/path", undefined);
    // Confine the path BEFORE probing the filesystem so paths outside `root` cannot be probed for existence/type.
    const target = inside(given, "/path", false);
    if (typeof target !== "string") return target;
    const ext = path.extname(given).toLowerCase();
    const askedFormat = params["format"] === "directory" || params["format"] === "zip" ? params["format"] : null;
    let existsAsDir = false;
    let isLeafSymlink = false;
    try {
      const lst = fs.lstatSync(target);
      isLeafSymlink = lst.isSymbolicLink();
      existsAsDir = !isLeafSymlink && lst.isDirectory();
    } catch {
      existsAsDir = false;
    }
    if (isLeafSymlink && askedFormat === "directory") {
      return refuse(`${given}: refusing to save a project directory through a symbolic link`, "/path", given);
    }
    if (askedFormat === "zip" && existsAsDir) {
      return refuse(`${given}: a directory already exists at that path; pass format: "directory" or choose another path`, "/path", given);
    }
    const isDirTarget = askedFormat === "directory" || (askedFormat === null && ext !== ".jsonl" && existsAsDir);
    // Any folder can be named by mistake: only a project's is saved into without being asked to, and none whose files
    // the project's would overwrite.
    if (isDirTarget && existsAsDir) {
      const use = directoryUse(target);
      if (use === "foreign") return refuse(`${given}: the directory is no NuoCAD project, but holds files a project's would overwrite (such as manifest.json); choose another path`, "/path", given);
      if (use === "free" && askedFormat === null && fs.readdirSync(target).length > 0) return refuse(`${given}: a directory that holds no NuoCAD project; pass format: "directory" to save one into it, or choose another path`, "/path", given);
    }
    if (!isDirTarget && ext !== ".nuocad" && ext !== ".jsonl") return refuse(`${given}: NuoCAD saves a project (.nuocad), a directory (format: "directory"), or a bare log (.jsonl)`, "/path", given);
    if (design !== opened) return { structured: null, error: { code: "Conflict", what: `${given}: another design was opened before this save ran; nothing was written`, recovery: "save again", sideEffects: "none", context: { pointer: "/path" } } };
    const r = await ctx.request({ kind: "log" });
    if (r.kind !== "log") return { structured: null, error: r.kind === "failed" ? r.error : { code: "Internal", what: `unexpected runtime answer ${r.kind}`, recovery: "retry", sideEffects: "none", context: {} } };
    // A project folder is locked by its log or its manifest, which every save of it replaces.
    const locked = () => (isDirTarget ? [LOG_FILE, MANIFEST_FILE].map((f) => path.join(target, f)) : [target]).some(readOnlyOnDisk);
    // Once another design is open, `held` is that one's: the check of `opened` below refuses the save.
    const refusal = () => (locked() ? refuseReadOnly(given) : params["overwrite"] === true || design !== opened ? null : refuseReplacing(given, target));
    const refused = refusal();
    if (refused) return refused;
    // The path looked at again after an await: a directory swapped meanwhile (for a link out of the root, say) is
    // refused, and so is a file made read-only or changed meanwhile.
    const moved = () => (inside(given, "/path", false) !== target ? refuse(`${given}: its directory changed while the design was saved`, "/path", given) : refusal());
    // The images the canvases show and the STEP and mesh files the imports read go beside the log: a bare log cannot
    // carry them.
    const assets = Object.entries(r.assets ?? {});
    if (!isDirTarget && ext === ".jsonl" && assets.length) {
      const step = assets.filter(([name]) => name.endsWith(".step")).length;
      const mesh = assets.filter(([name]) => /\.(stl|obj|ply|3mf|gltf|glb)$/u.test(name)).length;
      const images = assets.length - step - mesh;
      const imports = [step ? "STEP" : "", mesh ? "mesh" : ""].filter(Boolean).join(" and ");
      const what = !images ? `imports ${imports} files` : imports ? `shows images and imports ${imports} files` : "shows images (its canvases' assets)";
      return refuse(`${given}: the design ${what}, which a bare log cannot hold: save it as a project (.nuocad)`, "/path", given);
    }
    const warnings: string[] = [];
    // Also save as: the exports read the revision just fetched, before the design is written, so their records go into it.
    const asked = params["also_export"] == null ? null : alsoExportFormats(params["also_export"]);
    const staged: { format: AlsoExportFormat; target: string; tmp: string }[] = [];
    let made: AlsoExportFile[] = [];
    let at: State | null = null;
    const failed = new Map<AlsoExportFormat, string>();
    const rel = (name: string) => path.relative(root, path.join(path.dirname(target), name));
    let formats: AlsoExportFormat[] = asked ?? [];
    if (!asked) {
      // The design's own choice, from its properties (a cheap read; the state below measures every body).
      const md = await ctx.read("document.metadata", {});
      if (md.ok) formats = alsoExportFormatsFor(null, (md.value.value as { metadata?: Metadata }).metadata);
      else warnings.push(`Export on save wrote nothing: the design's properties could not be read (${md.error.what})`);
    }
    const state = formats.length ? await ctx.state() : null;
    // A state that cannot be read writes no Also save as file; it never fails the save (upstream).
    if (state && !state.ok) warnings.push(`Export on save wrote nothing: ${state.error.what}`);
    if (state?.ok) {
      const s: State = state.value;
      if (s.revision !== r.revision) warnings.push("Export on save wrote nothing: the design changed while it was saved; save again");
      else {
        at = s;
        try {
          made = await makeAlsoExports(formats, path.basename(target), s, reader(ctx));
        } catch (e) {
          warnings.push(`Export on save wrote nothing: ${errorText(e)}`);
        }
        // Past the last await, the directory is resolved again before anything is staged in it: one swapped for a link
        // out of the root while the exports ran gets no file. Nothing below awaits, so it is the one the design goes to.
        const swapped = moved();
        if (swapped) return swapped;
        // Each file staged beside its target first; one that cannot be gets no record.
        for (const f of made) {
          if ("error" in f) continue;
          const sibling = path.join(path.dirname(target), f.name);
          try {
            if (fs.existsSync(sibling) && fs.statSync(sibling).isDirectory()) throw new Error("a folder has that name");
            // The design opened from a file of that name (a project file may have any name): never replaced by an export.
            if (isOwnFile(sibling)) throw new Error("the open design's own file has that name");
            if (readOnlyOnDisk(sibling)) throw new Error("the file of that name is read-only on disk");
            staged.push({ format: f.format, target: sibling, tmp: stage(sibling, f.bytes) });
          } catch (e) {
            failed.set(f.format, errorText(e));
          }
        }
      }
    }
    const unstage = () => {
      for (const st of staged) fs.rmSync(st.tmp, { force: true });
    };
    // Auto-generate `preview.png` for headless saves when preview mode is `"auto"` (no-op if pinned or bare log).
    let autoPreviewComputed = false;
    let autoPreviewPng: Uint8Array | null = null;
    if (isDirTarget || ext === ".nuocad") {
      const baseProject = current.project ?? newProject(r.log);
      if (screenshotsOf(baseProject).preview.mode === "auto") {
        try {
          const snapRes = await ctx.request({ kind: "snapshot" });
          if (snapRes.kind === "snapshot" && snapRes.snapshot.state.revision === r.revision) {
            autoPreviewComputed = true;
            if (snapRes.snapshot.bodies.length > 0) {
              const paints = Object.values(snapRes.snapshot.meshes).flatMap((m) => (m.paint ? [m.paint] : []));
              const textures = await new PaintStore((asset, n) => imageOf(ctx, asset, n)).want(paints);
              const scene = { ...sceneOfSnapshot(snapRes.snapshot), textures };
              const cam = turned(DEFAULT_CAMERA, "home", PREVIEW_WIDTH / PREVIEW_HEIGHT, sceneBounds(scene), snapRes.snapshot.state.viewFrame);
              const { img } = renderScene(scene, cam, PREVIEW_WIDTH, PREVIEW_HEIGHT, null, { grid: false, axes: false });
              autoPreviewPng = encodeMaxPng(img.data, PREVIEW_WIDTH, PREVIEW_HEIGHT);
            }
          }
        } catch {
          // Best-effort: never fail a save if headless preview rendering fails.
        }
      }
    }
    // What the bodies came out as, read at the very revision saved (src/ops/agent/saved.ts).
    const keeps = params["results"] ?? resultsKept(current.project);
    let results: Uint8Array | null = null;
    if (keeps === "measures" || keeps === "shapes") {
      if (!isDirTarget && ext === ".jsonl") warnings.push(`${given}: a bare log holds no results: save a project (.nuocad) to keep them`);
      else {
        const built = await ctx.read("timeline.results", { shapes: keeps === "shapes" });
        if (!built.ok || built.value.revision !== r.revision) {
          unstage();
          return { structured: null, error: built.ok ? { code: "Conflict", what: `${given}: the design changed while its results were read; nothing was written`, recovery: "save again", sideEffects: "none", context: { pointer: "/results" } } : built.error };
        }
        results = new TextEncoder().encode(JSON.stringify({ nuocad: version, ...(built.value.value as object) }) + "\n");
      }
    }
    // Past the last await: the design and its project are taken as they are now, so an export record added meanwhile
    // (exportTo) is kept, and a design opened meanwhile is not written under this one's log.
    if (design !== opened) {
      unstage();
      return { structured: null, error: { code: "Conflict", what: `${given}: another design was opened while this one was saved; nothing was written`, recovery: "save again", sideEffects: "none", context: { pointer: "/path" } } };
    }
    const files = new Map(current.project?.files ?? []);
    for (const [name, bytes] of assets) files.set(name, bytes);
    let saved: Project = { ...(current.project ?? newProject(r.log)), log: r.log, files };
    if (results) files.set(RESULTS_FILE, results);
    else if (isDirTarget || ext !== ".jsonl") files.delete(RESULTS_FILE);
    if (autoPreviewComputed) saved = applyAutoPreview(saved, autoPreviewPng);
    const rows: { format: AlsoExportFormat; path: string; error?: string; evidence?: string }[] = [];
    if (at) {
      const recorded = recordAlsoExports(saved, made.filter((f) => !failed.has(f.format)), at, rel, new Date().toISOString());
      saved = recorded.project;
      warnings.push(...recorded.warnings);
      for (const f of made) rows.push({ format: f.format, path: rel(f.name), ...("error" in f ? { error: f.error } : failed.has(f.format) ? { error: failed.get(f.format)! } : recorded.ids[f.format] ? { evidence: recorded.ids[f.format]! } : {}) });
    }
    if (!isDirTarget && ext === ".jsonl" && saved.files.has(EVIDENCE_INDEX)) warnings.push(`${given}: a bare log holds no export records (evidence.jsonl): they stay with the design until it is saved as a project (.nuocad)`);
    // Resolved again after the awaits, right before the write, so the directory is the one written in.
    const swapped = moved();
    if (swapped) {
      unstage();
      return swapped;
    }
    let writtenBytes: number;
    let written: ReadonlyMap<string, string>;
    let savedBy: ReturnType<typeof ignoreRulesOf> | undefined;
    try {
      if (isDirTarget) {
        // Re-verify right before write that `target` was not swapped for a symlink pointing outside `root`.
        try {
          const lst = fs.lstatSync(target);
          if (lst.isSymbolicLink()) return unstage(), refuse(`${given}: refusing to save a project directory through a symbolic link`, "/path", given);
          if (!isBelow(path.relative(root, fs.realpathSync(target)))) {
            return unstage(), refuse(`${given} is outside ${root}, the directory this server reads and writes`, "/path", given);
          }
        } catch {
          // Directory does not exist yet; parent dir was verified by `moved()` above.
        }
        const before = designContents(target);
        savedBy = ignoreRulesOf(target);
        let late: ReturnType<typeof moved> = null;
        let res: ReturnType<typeof saveDirectory>;
        try {
          // Packing a large design takes a while: looked at once more, right before the first file is written.
          res = saveDirectory(target, localLocator(target, "directory"), saved, undefined, undefined, () => {
            late = moved();
            if (late) throw new StorageError("Conflict", `${given} changed while the design was saved`);
          });
        } catch (e) {
          if (late) return unstage(), late;
          // A disk that filled up halfway: what this save did write is no other program's change to the next try.
          const now = designContents(target);
          if (now !== null && now !== before && isOwnWork(now, before, saved)) hold(target, now);
          throw e;
        }
        writtenBytes = res.totalBytes ?? 0;
        written = res.entryDigests ?? new Map();
        warnings.push(...(res.warnings ?? []));
      } else {
        const bytes = ext === ".nuocad" ? writeProject(saved) : new TextEncoder().encode(r.log);
        if (bytes.length > MAX_PART_BYTES) throw new ProjectBoundsError(`the log is ${bytes.length} bytes, more than the ${MAX_PART_BYTES} a log may be`);
        // Compressing and staging a large design takes a while: looked at once more, right before the file is replaced.
        const tmp = stage(target, bytes);
        let late: ReturnType<typeof moved>;
        try {
          late = whileLocked(target, (still) => {
            const no = moved();
            if (!no) still(), putInPlace(tmp, target);
            return no;
          });
        } finally {
          fs.rmSync(tmp, { force: true });
        }
        if (late) return unstage(), late;
        writtenBytes = bytes.length;
        written = new Map([["", digestOf(bytes)]]);
      }
      hold(target, contentsBeside(target, written, savedBy));
    } catch (e) {
      unstage();
      if (e instanceof Locked) return { structured: null, error: { code: "Conflict", what: `${given}: ${e.message}; nothing was written`, recovery: "save again in a moment", sideEffects: "none", context: { pointer: "/path" } } };
      // A project past the bounds a reader keeps is refused before anything is written: the old file stays as it was.
      if (e instanceof ProjectBoundsError || (e instanceof StorageError && (e.code === "TooLarge" || e.code === "Conflict"))) return refuse(`${given}: ${e.message}`, "/path", given);
      throw e;
    }
    // The design is written: each staged export now replaces the file at its name. One that fails is reported, never
    // the save's failure (upstream).
    for (const st of staged) {
      try {
        fs.renameSync(st.tmp, st.target);
      } catch (e) {
        fs.rmSync(st.tmp, { force: true });
        const row = rows.find((x) => x.format === st.format)!;
        row.error = `${errorText(e)}; its export record stays in the design`;
      }
    }
    current = { file: target, project: saved };
    options.onFile?.(target, r.revision);
    if (!isDirTarget && ext === ".jsonl" && saved.files.has(EVIDENCE_INDEX)) options.onUnsavedRecord?.();
    return { structured: { path: path.relative(root, target), bytes: writtenBytes, format: isDirTarget ? "directory" : ext === ".nuocad" ? "zip" : "bare-log", revision: r.revision, ...(results ? { results: keeps as "measures" | "shapes" } : {}), ...(rows.length ? { also_exported: rows } : {}), ...(warnings.length ? { warnings } : {}) }, revision: r.revision };
  };

  /** An export with a `path` (PATH_EXPORTS): the read run without it, its file written there, and its record kept. */
  const exportTo = (id: string): CommandHandler => async (params, ctx) => {
    const kind = PATH_EXPORTS[id]!;
    const given = params["path"];
    if (typeof given !== "string" || !given) return refuse(`${id} through the file tool writes a file: give \`path\` (or call read for the file's bytes)`, "/path", given);
    const ext = path.extname(given).toLowerCase();
    if (!Object.hasOwn(kind.extensions, ext)) return refuse(`${given}: ${id} writes ${kind.what}`, "/path", given);
    const call: Record<string, unknown> = { ...params };
    delete call["path"];
    // The format from the extension when none is given, and a format that disagrees with it refused (upstream: the
    // extension decides); the solid's or product's name from the file stem, as upstream's.
    const byExt = kind.extensions[ext];
    if (byExt != null) {
      const format = typeof call["format"] === "string" ? call["format"].trim().toLowerCase() : null;
      if (format !== null && format !== byExt) return refuse(`${given} is a .${byExt} file, but format is ${String(call["format"])}: give a matching extension or leave format out`, "/format", call["format"]);
      call["format"] = byExt;
    }
    if (kind.stemName && call["name"] == null) call["name"] = stemName(path.basename(given, path.extname(given)));
    const design = opened;
    const r = await ctx.read(id, call);
    if (!r.ok) return { structured: null, error: r.error };
    const bytes = exportedBytes(id, r.value.value);
    if (!bytes && kind.none) return conflict(kind.none, "nothing to do: no file was written");
    if (!bytes) return { structured: null, error: { code: "Internal", what: `${id} answered without a file`, recovery: "retry; if it fails again, report it", sideEffects: "none", context: { id } } };
    // The requirements at the revision the file was made at, for the record (what a pass covered).
    const s = await ctx.state();
    const requirements = s.ok && s.value.revision === r.value.revision ? [...(s.value.requirement_rows ?? [])] : null;
    // Checked after the awaits, right before the write, so the directory is the one written in.
    const target = inside(given, "/path", false);
    if (typeof target !== "string") return target;
    if (isOwnFile(target)) return refuse(`${given} is the design's own file: an export never takes its place`, "/path", given);
    if (kind.unlinked) {
      const links = await ctx.read("component.links", {});
      const linked = ((links.ok ? (links.value.value as { links?: LinkEntry[] }).links : undefined) ?? []).find((l) => path.resolve(root, l.file) === target);
      if (linked) return refuse(`${given} is a file this design links (${linked.name}): give a new file`, "/path", given);
    }
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) return refuse(`${given}: a folder has that name`, "/path", given);
    if (readOnlyOnDisk(target)) return refuseReadOnly(given);
    writeAtomic(target, bytes);
    const rel = path.relative(root, target);
    const file = evidenceFile(rel, bytes);
    const out = { ...withoutFile(r.value.value), path: rel, bytes: bytes.length, sha256: file.sha256 };
    // Every export leaves a record with the design it read, unless another one was opened meanwhile.
    let note: Record<string, unknown>;
    if (kind.design === false) note = {};
    else if (design !== opened) note = { evidence_warning: "another design was opened meanwhile, so no export record was added" };
    else if (!requirements) note = { evidence_warning: "the design changed while it was exported, so no export record was added" };
    else {
      // The record names the params the read ran with (the format and name the path gave) and the path from the root,
      // as the agent may have typed an absolute one: the design file is shared, the host's folders are not.
      const unmet = requirements.filter((x) => isUnmet(x.status)).map((x) => x.step);
      const added = addEvidence(current.project ?? newProject(""), { rev: r.value.revision, at: new Date().toISOString(), command: id, params: { ...call, path: rel }, files: [file], ...(requirements.length ? { requirements } : {}), ...(unmet.length ? { requirements_unmet: unmet } : {}) });
      if (added.ok) {
        current = { ...current, project: added.project };
        options.onUnsavedRecord?.();
        note = { evidence: added.record.id };
      } else note = { evidence_warning: added.what };
    }
    return { structured: { ...out, ...note }, revision: r.value.revision };
  };

  const unexpected = (kind: string): ErrorBase => ({ code: "Internal", what: `unexpected runtime answer ${kind}`, recovery: "retry", sideEffects: "none", context: {} });

  const open: CommandHandler = async (params, ctx: ToolContext) => {
    const given = params["path"] as string;
    const target = inside(given, "/path", true);
    if (typeof target !== "string") return target;
    let project: Project;
    let isContainer: boolean;
    let converted: ReturnType<typeof toldOf> | null = null;
    let over: DesignMark | undefined;
    let contents: string | null;
    if (fs.statSync(target).isDirectory()) {
      try {
        contents = designContents(target); // ahead of reading, so a change meanwhile counts
        const loaded = loadDirectory(target, localLocator(target, "directory"));
        project = loaded.project;
        isContainer = true;
      } catch (e) {
        return { structured: null, error: { code: "BadParams", what: `${given}: ${errorText(e)}`, recovery: "open another file or project directory; the design that was open stays as it was", sideEffects: "none", context: { pointer: "/path" } } };
      }
    } else {
      // Read through one descriptor, at most the bytes a design file may have (readDesignFile's bound): a file swapped or
      // grown after the check above is refused.
      const file = readConfined(root, path.relative(root, target), MAX_PART_BYTES);
      if ("refused" in file) return refuse(`${given}: ${file.refused === "too large" ? `the file is ${file.size} bytes or more, more than the ${MAX_PART_BYTES} a design file may be` : file.refused}`, "/path", given);
      contents = digestOf(file.bytes);
      if (isSolidcraftFile(file.bytes)) {
        const c = await ctx.request({ kind: "design.convert", bytes: file.bytes });
        if (c.kind !== "design.converted") return { structured: null, error: c.kind === "failed" ? c.error : unexpected(c.kind) };
        if (!c.ok) return { structured: null, error: { ...c.error, what: `${given}: ${c.error.what}`, context: { ...c.error.context, pointer: "/path" } } };
        // The converter works beside the open design: one opened meanwhile, or changed, is not dropped unasked.
        over = c.over;
        project = projectOf(c);
        isContainer = true;
        converted = toldOf(c.report);
      } else {
        const read = readDesignFile(file.bytes);
        if (!read.ok) return { structured: null, error: { code: "BadParams", what: `${given}: ${read.code}: ${read.what}`, recovery: "open another file; the design that was open stays as it was", sideEffects: "none", context: { pointer: "/path", code: read.code } } };
        project = read.project;
        isContainer = read.zip;
      }
    }
    const r = await ctx.request({ kind: "open", log: project.log, assets: assetsOf(project), ...(over ? { over } : {}) });
    if (r.kind !== "opened") return { structured: null, error: r.kind === "failed" ? r.error : { code: "Internal", what: `unexpected runtime answer ${r.kind}`, recovery: "retry", sideEffects: "unknown", context: {} } };
    if (!r.ok) return { structured: null, error: r.error };
    // A converted design has no file yet: file.save asks for a path, and the solidcraft file is never written.
    const own = converted ? null : target;
    current = { file: own, project: isContainer ? project : null };
    held.clear();
    if (own !== null) held.set(own, contents);
    const revision = r.snapshot.state.revision;
    options.onFile?.(own, revision);
    opened++;
    return { structured: { path: path.relative(root, target), revision, warnings: [...r.warnings], ...(converted ? { converted } : {}) }, revision };
  };

  const link: CommandHandler = async (params, ctx) => {
    const o = linkOptions(params);
    if ("error" in o) return { structured: null, error: o.error };
    if (params["demo"] !== undefined) {
      // The demos are the app's: their names are not known here, and a link to one that is none says so when opened.
      const text = designLink({ kind: "demo", name: params["demo"] as string }, o.options);
      const back = readLinkText(text);
      return back.ok ? { structured: { link: text, characters: text.length, left_out: [] } } : refuse(back.what, "/demo", params["demo"], "name a built-in demo, as sketch-basics");
    }
    const design = opened;
    const r = await ctx.request({ kind: "log" });
    if (r.kind !== "log") return { structured: null, error: r.kind === "failed" ? r.error : { code: "Internal", what: `unexpected runtime answer ${r.kind}`, recovery: "retry", sideEffects: "none", context: {} } };
    if (r.revision === 0) return refuse("the design is empty: nothing was built yet", "", undefined, "build something first");
    const files = new Map(current.project?.files ?? []);
    for (const [name, bytes] of Object.entries(r.assets ?? {})) files.set(name, bytes);
    const state = await ctx.state();
    if (design !== opened) return conflict("another design was opened before the link was made; no link was made", "make the link again");
    const { project, left } = linkProject({ ...(current.project ?? newProject(r.log)), log: r.log, files }, state.ok && state.value.revision === r.revision ? linkResult(state.value, version) : null);
    const own = current.file ? path.basename(current.file, path.extname(current.file)) : null;
    const name = o.options.name ?? own;
    let text: string;
    try {
      text = designLink({ kind: "file", data: toBase64Url(writeProject(project)) }, { ...o.options, ...(name ? { name } : {}) });
    } catch (e) {
      if (e instanceof ProjectBoundsError) return refuse(e.message, "", undefined, "the design is too large for a link: save it as a .nuocad file for the user to send");
      throw e;
    }
    if (text.length > MAX_MADE_LINK) return { structured: null, error: tooLongLink(text.length).error };
    const advice = linkAdvice(text.length);
    const said = { characters: text.length, left_out: [...left], ...(advice ? { advice } : {}) };
    if (text.length <= MAX_TYPED_LINK) return { structured: { link: text, ...said }, revision: r.revision };
    // A page with the link, as the agent must not type it out.
    const given = typeof params["path"] === "string" ? params["path"] : path.join(current.file ? path.dirname(current.file) : root, `${own ?? "design"}.link.html`);
    if (path.extname(given).toLowerCase() !== ".html") return refuse(`${given}: the page with the link is an .html file`, "/path", given);
    const target = inside(given, "/path", false);
    if (typeof target !== "string") return target;
    if (fs.existsSync(target) && fs.statSync(target).isDirectory()) return refuse(`${given}: a folder has that name`, "/path", given);
    if (isOwnFile(target)) return refuse(`${given} is the design's own file: the page with a link never takes its place`, "/path", given);
    if (readOnlyOnDisk(target)) return refuseReadOnly(given);
    writeAtomic(target, new TextEncoder().encode(linkPage(name ?? "Design", text)));
    return { structured: { page: path.relative(root, target), ...said }, revision: r.revision };
  };

  const openLink: CommandHandler = async (params, ctx) => {
    const given = params["link"] as string;
    const shown = given.length > 200 ? `${given.slice(0, 200)}…` : given;
    const refuseLink = (what: string) => refuse(what, "/link", shown, "open another link; the design that was open stays as it was");
    const read = readLinkText(given);
    if (!read.ok) return refuseLink(read.what);
    const { source, options: o, ignored } = read.link!;
    // A design still loading may be overtaken by a change or another opening: those are not dropped unasked.
    const design = opened;
    const before = await ctx.state();
    let bytes: Uint8Array;
    let name = o.name;
    if (source.kind === "demo") return refuseLink(`the demo "${source.name}" plays in the NuoCAD app only`);
    if (source.kind === "file") {
      const data = fromBase64Url(source.data);
      if (!data) return refuseLink("the design in the link is damaged");
      bytes = data;
    } else {
      const fetcher = options.fetch === undefined ? fetchDesignFile : options.fetch;
      if (!fetcher) return refuseLink("this server opens no design from another address");
      const got = await fetcher(source.url);
      if ("error" in got) return refuseLink(got.error);
      bytes = got.bytes;
      name ??= fileNameIn(new URL(source.url)).replace(/\.(nuocad|jsonl)$/i, "");
    }
    const file = readDesignFile(bytes, source.kind === "file" ? { file: MAX_FILE_TEXT, total: LINKED_FILE_EXPANDED } : { file: LINKED_URL_BYTES, total: LINKED_URL_EXPANDED });
    if (file.ok && !file.zip && source.kind === "file") return refuseLink("the link is incomplete, probably cut by the app it was sent with");
    if (!file.ok) return refuseLink(source.kind === "file" ? `the link is incomplete or damaged, probably cut by the app it was sent with (${file.code}: ${file.what})` : `${file.code}: ${file.what}`);
    const project = o.at !== undefined ? projectUpTo(file.project, o.at) : file.project;
    if (source.kind === "url") {
      const now = await ctx.state();
      if (design !== opened || !before.ok || !now.ok || now.value.revision !== before.value.revision) return conflict("the open design changed while the linked one loaded; it was not replaced", "read the design (get_state), save it if it is to be kept, and open the link again");
    }
    const r = await ctx.request({ kind: "open", log: project.log, assets: assetsOf(project) });
    if (r.kind !== "opened") return { structured: null, error: r.kind === "failed" ? r.error : { code: "Internal", what: `unexpected runtime answer ${r.kind}`, recovery: "retry", sideEffects: "unknown", context: {} } };
    if (!r.ok) return { structured: null, error: r.error };
    // A copy without a file: file.save asks for a path.
    current = { file: null, project };
    held.clear();
    opened++;
    const revision = r.snapshot.state.revision;
    options.onFile?.(null, revision);
    const made = builtOtherwise(project, r.snapshot.state, version);
    const leftOut = [...ignored, ...appOnly(o)];
    return { structured: { name: name || "Linked design", revision, ...(leftOut.length ? { left_out: leftOut } : {}), ...(made ? { differs: differsText(made) } : {}), warnings: [...r.warnings] }, revision };
  };

  return { "file.save": save, "doc.open": open, "doc.link": link, "doc.open_link": openLink, ...Object.fromEntries(Object.keys(PATH_EXPORTS).map((id) => [id, exportTo(id)])) };
}

/** The options of a link that only the app follows, as the link writes them: playing, viewing and how it looks. */
function appOnly(o: LinkOptions): string[] {
  const { name: _name, at: _at, mode, ...rest } = o;
  return Object.entries({ ...(mode !== undefined && mode !== "edit" ? { mode } : {}), ...rest }).map(([key, value]) => (value === true ? key : `${key}=${value}`));
}

/** The page a long link is handed to the user in. */
function linkPage(name: string, link: string): string {
  const safe = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<title>${safe(name)} in NuoCAD</title>
<body style="font: 16px system-ui; margin: 15vh auto; max-width: 30em; padding: 0 1em; text-align: center">
<h1 style="font-size: 1.4em; overflow-wrap: anywhere">${safe(name)}</h1>
<p><a href="${safe(link)}" style="display: inline-block; padding: 0.7em 1.4em; border-radius: 0.5em; background: #2678da; color: #fff; text-decoration: none">Open in NuoCAD</a></p>
<p style="color: #777; font-size: 0.85em">The link holds the design itself. NuoCAD opens it as your own copy.</p>
</body>
</html>
`;
}

/** True for a file nobody may write (upstream's is_read_only_on_disk). A rename needs only the folder's permission, so
 *  without this check writeAtomic would replace a file its owner locked. */
function readOnlyOnDisk(target: string): boolean {
  const at = fs.statSync(target, { throwIfNoEntry: false });
  return at !== undefined && at.isFile() && (at.mode & 0o222) === 0;
}

/** Writes `bytes` beside `target` under a fresh name (created, never followed if something is there) and renames it
 *  over the target, so a failed write never leaves half a file. */
function writeAtomic(target: string, bytes: Uint8Array): void {
  putInPlace(stage(target, bytes), target);
}

/** The staged file put at `target`, which must not be there: another writer's file of that name stays as it is, unless it
 *  holds the same bytes, as where the same call was sent twice. Whether the file is this call's. */
function putNew(tmp: string, target: string): boolean {
  const taken = (e: unknown): false => {
    if (!fs.readFileSync(tmp).equals(fs.readFileSync(target))) throw new Error("a file with that name was made meanwhile", { cause: e });
    return false;
  };
  try {
    // A link is refused where there is a file already, as a rename is not.
    fs.linkSync(tmp, target);
  } catch (e) {
    const { code } = e as NodeJS.ErrnoException;
    if (code === "EEXIST") return taken(e);
    // A file system without links (FAT, some network folders): a copy, refused in the same way.
    if (code !== "EPERM" && code !== "ENOTSUP" && code !== "EOPNOTSUPP" && code !== "ENOSYS") throw e;
    try {
      fs.copyFileSync(tmp, target, fs.constants.COPYFILE_EXCL);
    } catch (no) {
      if ((no as NodeJS.ErrnoException).code !== "EEXIST") throw no;
      return taken(no);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return true;
}

/** The staged file renamed over `target`, or deleted when that fails. */
function putInPlace(tmp: string, target: string): void {
  try {
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/** How long a writer waits for another that holds a file's lock, and after how long a lock is one left by a program that
 *  ended, in ms. Nothing slow is done under it. */
const LOCK_WAIT_MS = 2000, LOCK_STALE_MS = 30_000;
/** One whose writer still runs on this computer is not left behind, only slow (a program that was stopped for a while), until
 *  this much later: another program may have got its number by then. A writer stopped for longer than that between its last look
 *  and the replacing itself would still undo what another one wrote meanwhile: a file system has no way to do both at once. */
const LOCK_HELD_MS = 600_000;
/** What this computer is called in a lock: no name that says anything to others. */
const HERE = digestOf(new TextEncoder().encode(os.hostname())).slice(0, 12);

/** Thrown where another program is writing the file: nothing was written here. */
class Locked extends Error {}

/** Runs `run`, which looks at `target` once more and replaces it, while no other NuoCAD server does the same: both would find
 *  the file as they left it, and the one that writes last would undo the other's change. `still`, asked right before the file
 *  is replaced, throws where another writer took this one for gone meanwhile, as of a computer that slept. */
function whileLocked<T>(target: string, run: (still: () => void) => T): T {
  const lock = path.join(path.dirname(target), `.${[...path.basename(target)].slice(0, 64).join("")}.lock`), turn = randomUUID(), mine = `${HERE} ${process.pid} ${startedAt()} ${turn}`;
  for (const began = Date.now(); ; ) {
    try {
      fs.writeFileSync(lock, mine, { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const old = staleText(lock);
      if (old !== null) {
        // Taken away by a name of its own, which only one writer can do. Where that was another's by then, it goes back.
        const aside = `${lock}.${turn}`;
        try {
          fs.renameSync(lock, aside);
          if (readText(aside) !== old) fs.linkSync(aside, lock);
          fs.rmSync(aside, { force: true });
          continue;
        } catch {
          // Another writer was first, or it can't be taken away here: waited for like any other.
          fs.rmSync(aside, { force: true });
        }
      }
      if (Date.now() - began > LOCK_WAIT_MS) throw new Locked(`another program is writing it (${path.basename(lock)} beside it says so)`, { cause: e });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return run(() => { if (readText(lock) !== mine) throw new Locked("another program took its turn to write it"); });
  } finally {
    // One that another writer took for left behind is that one's now.
    if (readText(lock) === mine) fs.rmSync(lock, { force: true });
  }
}

/** What a lock says that was left behind, or null for one in use or gone. */
function staleText(lock: string): string | null {
  const text = readText(lock), there = fs.statSync(lock, { throwIfNoEntry: false }), age = there ? Date.now() - there.mtimeMs : 0;
  if (text === null || age <= LOCK_STALE_MS) return null;
  const [computer, pid, since] = text.split(" ");
  return age <= LOCK_HELD_MS && computer === HERE && runs(Number(pid), Number(since)) ? null : text;
}

/** When this program started, in seconds: in Node the same for all its threads. */
const startedAt = (): number => Math.round(Date.now() / 1000 - process.uptime());

/** Whether the program of that number, started at `since`, runs on this computer. One of this program's own number that started
 *  at another time is an earlier one, as of a container that was started again. */
function runs(pid: number, since: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return Math.abs(since - startedAt()) <= 5;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A file's text, or null where it can't be read. */
function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/** `bytes` written beside `target` under a fresh name: the staged file's path, for a rename over the target. */
function stage(target: string, bytes: Uint8Array): string {
  // The name's start only: a name near the file system's limit must not make its staging name too long.
  const tmp = path.join(path.dirname(target), `.${[...path.basename(target)].slice(0, 64).join("")}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, bytes, { flag: "wx" });
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return tmp;
}

/** The context's reads as Also save as takes them. */
function reader(ctx: ToolContext): ExportReader {
  return async (id, params) => {
    const r = await ctx.read(id, params);
    return r.ok ? { ok: true, value: r.value.value, revision: r.value.revision } : { ok: false, what: r.error.what };
  };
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
 *  server puts its bytes in the design's assets and the command names the asset. When `projectDir` is given, `relative`
 *  is computed against the current design file's folder (omitted when unsaved or outside that folder). */
export function nodeStepReader(options: { readonly root: string; readonly projectDir?: string | null | (() => string | null) }): ImageReader {
  return nodeFileReader(options.root, MAX_STEP_BYTES, "a STEP file", (size) => `the file has ${size} bytes, more than the ${MAX_STEP_BYTES} a design keeps`, "give a smaller STEP file; nothing was changed", options.projectDir);
}

/** Reads a mesh file (STL, OBJ, PLY, 3MF, glTF, GLB) for file.insert_mesh, confined to `root` as the file handlers are
 *  (nuocadTools' `meshFiles`): the server puts its bytes in the design's assets and the command names the asset. The files the
 *  mesh file names are read through the answer's `beside`. */
export function nodeMeshReader(options: { readonly root: string }): ImageReader {
  const root = fs.realpathSync(options.root);
  const read = nodeFileReader(options.root, MAX_MESH_BYTES, "a mesh file", (size) => `the file has ${size} bytes, more than the ${MAX_MESH_BYTES} a design keeps`, "give a smaller mesh file; nothing was changed");
  return async (given) => {
    const r = await read(given);
    return "error" in r ? r : { ...r, beside: async (named) => readBeside(root, path.dirname(r.file!), named) };
  };
}

/** A file a mesh file in `folder` names (a glTF's .bin, a Blender file's images), confined to `root`: where the file says,
 *  from its own folder; else by the name alone there, or in a folder `textures` beside it, since a file moved from the
 *  computer it was made on names paths of that one. Null: not there. */
function readBeside(root: string, folder: string, named: string): Uint8Array | null {
  const spellings = [named];
  try {
    spellings.unshift(decodeURIComponent(named));
  } catch {
    // Not a URI: the name as it is.
  }
  for (const spelling of new Set(spellings)) {
    const parts = spelling.replace(/^[A-Za-z]:/, "").split(/[\\/]+/).filter((p) => p && p !== ".");
    const last = parts.at(-1);
    if (last === undefined || last === "..") continue;
    for (const at of [path.join(folder, ...parts), path.join(folder, last), path.join(folder, "textures", last)]) {
      const r = readConfined(root, at, MAX_MESH_BYTES);
      if ("bytes" in r) return r.bytes;
    }
  }
  return null;
}

/** Reads a design file (.nuocad, or a .jsonl log) for component.insert_design, component.replace_with_link and component.relink,
 *  confined to `root` as the file handlers are (nuocadTools' `linkedDesigns`). `projectDir` as nodeStepReader takes it; `own`:
 *  the design's own file now, which cannot be linked into itself. */
export function nodeLinkedDesignReader(options: { readonly root: string; readonly projectDir?: string | null | (() => string | null); readonly own?: () => string | null }): ImageReader {
  const read = nodeFileReader(options.root, MAX_PART_BYTES, "a design file", (size) => `the file has ${size} bytes, more than the ${MAX_PART_BYTES} a design file may be`, "give a smaller design file; nothing was changed", options.projectDir);
  return async (given, id = "component.insert_design") => {
    const r = await read(given);
    if ("error" in r) return r;
    const cycle = linkCycle(r.bytes, r.file!, realOf(options.own?.() ?? null));
    return cycle === null ? r : { error: badParams(id, "/path", `another file: ${cycle}`, given) };
  };
}

/** A file's path with its links followed, as the readers give it; of a file that is not there its folder's, and as it is
 *  where there is none either. */
function realOf(file: string | null): string | null {
  if (file === null) return null;
  for (const at of [() => fs.realpathSync(file), () => path.join(fs.realpathSync(path.dirname(file)), path.basename(file))])
    try {
      return at();
    } catch {
      // The next one.
    }
  return file;
}

/** Moves `from` to `target` where nothing is, as the very file it is (a program may have it open); false where something is
 *  there, which stays. On a file system without links that is looked at just before, as nothing there does both at once. */
function moveNew(from: string, target: string): boolean {
  try {
    fs.linkSync(from, target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST" || fs.lstatSync(target, { throwIfNoEntry: false })) return false;
    fs.renameSync(from, target);
    return true;
  }
  fs.rmSync(from, { force: true });
  return true;
}

/** Takes back `bytes`, written to `target`, for what `was` there (null: nothing), but only while it is still what was written:
 *  another program may save into it at any time. So the file is moved aside before it is looked at, and nothing is ever put
 *  over one that is there. One that went missing since comes back as it was. A file is deleted only once it is known to be
 *  the one written here, and the old one, where there is one, is back. */
function takeBack(target: string, bytes: Uint8Array, was: Uint8Array | null): void {
  const aside = path.join(path.dirname(target), `.${randomUUID()}.tmp`), before = was && stage(target, was);
  let there = true;
  try {
    fs.renameSync(target, aside);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      if (before) fs.rmSync(before, { force: true });
      throw e;
    }
    there = false;
  }
  let ours = false, kept = "";
  try {
    ours = !there || fs.readFileSync(aside).equals(bytes);
  } finally {
    // Where somebody saved again meanwhile, that is the newer one.
    if (!ours) {
      if (!moveNew(aside, target)) {
        if (fs.statSync(target, { throwIfNoEntry: false })?.isFile()) fs.rmSync(aside, { force: true });
        else kept = `; what it wrote is in ${aside}, as something that is no file has its place`;
      }
      if (before) fs.rmSync(before, { force: true });
    }
  }
  if (!ours) throw new Error(`${target} was changed by another program since it was written, and was left as it is${kept}`);
  if (before && !moveNew(before, target)) {
    fs.rmSync(before, { force: true });
    if (there) fs.rmSync(aside, { force: true });
    throw new Error(`${target} was saved by another program meanwhile, and was left as it is`);
  }
  if (there) fs.rmSync(aside, { force: true });
}

/** Where component.extract writes the new design's file (nuocadTools' `designTarget`), confined to `root`: a new .nuocad
 *  file, or with `overwrite` one that is there, but never one of `avoid` or `keep`. */
export function nodeDesignTarget(options: { readonly root: string; readonly projectDir?: () => string | null }): DesignTarget {
  const root = fs.realpathSync(options.root);
  return (given, how = {}) => {
    const refuse = (expected: string, why: { taken?: true; there?: true } = {}) => ({ error: badParams("component.extract", "/path", expected, given), ...why });
    if (path.extname(given).toLowerCase() !== ".nuocad") return refuse("a NuoCAD design file (.nuocad)");
    const home = how.beside ? (options.projectDir?.() ?? null) : root;
    if (home === null) return refuse("a path or a folder: the design has no file yet to write beside (file.save first)");
    const at = path.resolve(home, given);
    let target: string;
    try {
      target = path.join(fs.realpathSync(path.dirname(at)), path.basename(at));
    } catch {
      return refuse("a file in a folder that is there");
    }
    if (!isBelow(path.relative(root, target))) return refuse(`a file in ${root}, the directory this server writes`);
    const there = fs.lstatSync(target, { throwIfNoEntry: false }), among = (files?: readonly string[]) => files?.some((f) => nameKey(realOf(path.normalize(f))!) === nameKey(target));
    if (among(how.avoid) || (there !== undefined && among(how.keep))) return refuse(`another file: this one${there ? " is there already, and" : ""} is the design itself, one it links, or one another component goes to`, { taken: true });
    if (there !== undefined && !how.overwrite) return refuse("a new file: this one is there already (overwrite: true replaces it)", { there: true });
    if (there !== undefined && !there.isFile()) return refuse("a file: a folder or a link is there", { there: true });
    const dir = realOf(options.projectDir?.() ?? null), relative = dir === null ? "" : path.relative(dir, target);
    return {
      file: target,
      ...(dir !== null && isBelow(relative) ? { relative: relative.split(path.sep).join("/") } : {}),
      write: (bytes) => {
        if (there === undefined) return putNew(stage(target, bytes), target) ? () => takeBack(target, bytes, null) : () => undefined;
        if (readOnlyOnDisk(target)) throw new Error("the file is read-only on disk");
        const was = fs.readFileSync(target);
        putInPlace(stage(target, bytes), target);
        return () => takeBack(target, bytes, was);
      },
    };
  };
}

/** Writes the files of linked designs for component.edit_in_place (nuocadTools' `designWriter`), confined to `root`: one that
 *  is there and not read-only, whole or not at all. */
export function nodeDesignWriter(options: { readonly root: string }): DesignWriter {
  const root = fs.realpathSync(options.root);
  return {
    refuses: (file) => (readOnlyOnDisk(file) ? "the file is read-only on disk" : null),
    replace(file, { before, after, design }) {
      const r = readConfined(root, file, MAX_PART_BYTES);
      if ("refused" in r) throw new Error(r.refused);
      const content = designContent(r.bytes);
      if (content === after) return true;
      if (content !== before) return false;
      const bytes = withHistory(r.bytes, design);
      if (readOnlyOnDisk(r.real)) throw new Error("the file is read-only on disk");
      const tmp = stage(r.real, bytes);
      // Written by another program while this was staged: that one's is not replaced.
      try {
        whileLocked(r.real, (still) => {
          const again = readConfined(root, file, MAX_PART_BYTES);
          if (!("bytes" in again) || digestOf(again.bytes) !== digestOf(r.bytes)) throw new Error("it was changed while it was written");
          still();
          putInPlace(tmp, r.real);
        });
      } finally {
        fs.rmSync(tmp, { force: true });
      }
      return true;
    },
  };
}

/** The project at `now` with the history of `edited`: its other parts stay, but for the results and the picture taken of
 *  the history it had. A bare log stays one, unless the history names files. */
function withHistory(now: Uint8Array, edited: Uint8Array): Uint8Array {
  const was = readDesignFile(now), is = readDesignFile(edited);
  if (!was.ok || !is.ok) throw new Error("it is no design file");
  const assets = [...is.project.files].filter(([name]) => name.startsWith("assets/"));
  if (!was.zip) {
    if (assets.length) throw new Error("it is a bare log, which can't hold the files the linked design now reads: save it as a project (.nuocad) and relink it");
    return new TextEncoder().encode(is.project.log);
  }
  const stale = new Set([RESULTS_FILE, ...(screenshotsOf(was.project).preview.mode === "auto" ? [PREVIEW_FILE] : [])]);
  const project: Project = { manifest: was.project.manifest, log: is.project.log, files: new Map([...[...was.project.files].filter(([name]) => !stale.has(name)), ...assets]) };
  return writeProject(project);
}

/** Reads a design file (.nuocad, a .jsonl log, or a project's folder) for a command that looks at it, as
 *  inspect.compare_designs, confined to `root` as the file handlers are (nuocadTools' `designFiles`): the server puts its
 *  bytes in for the call and lets them go after it. */
export function nodeDesignReader(options: { readonly root: string }): ImageReader {
  const root = fs.realpathSync(options.root);
  const file = nodeFileReader(options.root, MAX_PART_BYTES, "a design file", (size) => `the file has ${size} bytes, more than the ${MAX_PART_BYTES} a design file may be`, "give a smaller design file; nothing was changed");
  return async (given) => {
    let real: string;
    try {
      real = fs.realpathSync(path.resolve(root, given));
      if (!isBelow(path.relative(root, real)) || !fs.statSync(real).isDirectory()) return file(given);
    } catch {
      return file(given);
    }
    try {
      return { bytes: writeProject(loadDirectory(real, localLocator(real, "directory")).project, undefined, { includeSessions: false }), file: real };
    } catch (e) {
      return { error: { code: "BadParams", what: `${given}: ${errorText(e)}`, recovery: `name a design file or a project's folder inside ${root}`, sideEffects: "none", context: { pointer: "/path", got: given } } };
    }
  };
}

/** Reads a file inside `root` (symbolic links followed) of at most `max` bytes. */
function nodeFileReader(rootDir: string, max: number, what: string, tooBig: (size: number) => string, smaller: string, projectDir?: string | null | (() => string | null)): ImageReader {
  const root = fs.realpathSync(rootDir);
  return async (given: string) => {
    const refuse = (why: string, recovery: string) => ({ error: { code: "BadParams" as const, what: why, recovery, sideEffects: "none" as const, context: { pointer: "/path", got: given } } });
    const r = readConfined(root, given, max);
    // Where the file was read (its links followed), and where below the design's folder (or root when no projectDir option was supplied).
    if ("bytes" in r) {
      let relative: string | undefined;
      if (projectDir === undefined) {
        relative = path.relative(root, r.real).split(path.sep).join("/");
      } else {
        const dir = typeof projectDir === "function" ? projectDir() : projectDir;
        if (dir !== null) {
          let base = dir;
          try {
            base = fs.realpathSync(dir);
          } catch {
            // Keep dir as given if it cannot be resolved.
          }
          const rel = path.relative(base, r.real);
          if (isBelow(rel)) relative = rel.split(path.sep).join("/");
        }
      }
      return { bytes: r.bytes, file: r.real, ...(relative !== undefined ? { relative } : {}) };
    }
    if (r.refused === "too large") return refuse(`${given}: ${tooBig(r.size ?? max + 1)}`, smaller);
    if (r.refused.startsWith("it is outside")) return refuse(`${given} is outside ${root}, the directory this server reads`, `name ${what} inside ${root}`);
    if (r.refused === "no such file") return refuse(`${given}: no such file`, `name ${what} inside ${root}`);
    if (r.refused === "it is not a file") return refuse(`${given} is not a file`, `name ${what} inside ${root}`);
    return refuse(`${given}: ${r.refused}`, `name ${what} inside ${root} this server may read`);
  };
}

/** How the MCP server looks for a linked file (src/mcp/links.ts LinkFiles): confined to `root`, as every file it
 *  reads; `relative` against `projectDir`, the design file's folder (null without a design file); `own`: the design file, which no linked design may link. */
export function nodeLinkFiles(options: { readonly root: string; readonly projectDir: string | null | (() => string | null); readonly own?: () => string | null }): LinkFiles {
  const root = fs.realpathSync(options.root);
  const look = (file: string): Looked => {
    const r = readConfined(root, file, MAX_STEP_BYTES);
    if ("bytes" in r) return { bytes: r.bytes, file: r.real };
    if (r.refused === "no such file") return { state: "missing", reason: "no such file" };
    if (r.refused.startsWith("it is outside")) return { state: "not_allowed", reason: `it is outside ${root}, the directory this server reads: start the server for a folder that holds it` };
    if (r.refused === "too large") return { state: "unreadable", reason: `the file has ${r.size ?? MAX_STEP_BYTES + 1} bytes, more than the ${MAX_STEP_BYTES} a design keeps` };
    return { state: "unreadable", reason: r.refused };
  };
  return {
    look,
    content: designContent,
    cycle: (bytes, file) => linkCycle(bytes, file, realOf(options.own?.() ?? null)),
    lookRelative: (relative) => {
      const dir = typeof options.projectDir === "function" ? options.projectDir() : options.projectDir;
      return dir === null ? null : look(path.resolve(dir, relative));
    },
  };
}
