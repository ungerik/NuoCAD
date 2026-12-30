// Local Git VersionedStorageBackend for Electron / Node / nuocad-bridge (docs/plans/2026-12-21-file-storage.md,
// Decisions D2, D3, D7).
//
// Saves NuoCAD projects as Git commits into a local Git repository:
//   - Default encoding: unpacked `"directory"` (clean diffs on log.jsonl, deduplicated assets/<sha256>.*)
//   - Optional encoding: `.nuocad` `"zip"`
//   - Location: either repo root (`subpath: ""`) or any subdirectory (`subpath: "parts/servo-mount"`)
//   - Stages ONLY the project's managed files (and optional template/also-export files), never unrelated dirty files.
//   - Excludes `sessions/` by default (Decision D7; opt-in via `options.includeSessions = true`).
//   - Supports branch listing/creation, commit history, loading any historical commit (`loadAt`), and git push/pull.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { readProject, readZipPreview, writeProject } from "../project/container.js";
import { createIgnoreMatcher, isHiddenSystemPath, MAX_IGNORE_BYTES, NUOCAD_IGNORE_FILE } from "../project/ignore.js";
import {
  entriesToProject,
  entryDigests,
  foldName,
  isManagedProjectPath,
  LOG_FILE,
  MANIFEST_FILE,
  MAX_ENTRIES,
  MAX_PART_BYTES,
  MAX_TOTAL_BYTES,
  pathError,
  PREVIEW_FILE,
  PROJECT_EXTENSION,
  ProjectBoundsError,
  projectToEntries,
  REVISION_FILES,
  withoutNewSessions,
  type Project,
} from "../project/tree.js";
import { errorText } from "../util/error.js";
import { isRecord } from "../util/json.js";
import { sha256Bytes } from "../util/sha256.js";
import { loadDirectory, planDirectorySave, saveDirectory } from "./localFs.js";
import { defaultRepoTemplate } from "./templates.js";
import {
  StorageError,
  type CommitSummary,
  type LoadedProject,
  type ProjectEncoding,
  type ProjectLocator,
  type ProjectSummary,
  type SavedState,
  type SaveOptions,
  type StorageCapabilities,
  type VersionedStorageBackend,
} from "./types.js";

const execFileAsync = promisify(execFile);

export const LOCAL_GIT_BACKEND_ID = "local-git";

function assertSafeGitArg(value: string, label: string): void {
  if (!value || value.startsWith("-") || /[\0\r\n]/.test(value)) {
    throw new StorageError("BadFormat", `invalid ${label} ${JSON.stringify(value)}`);
  }
}

function isInsideDir(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function hasGitMetaSegment(p: string, sep: string): boolean {
  return p.split(sep).some((s) => s.toLowerCase() === ".git");
}

function writeFileAtomicGit(target: string, bytes: Uint8Array): void {
  const tmp = path.join(path.dirname(target), `.${path.basename(target).slice(0, 48)}.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, bytes, { flag: "wx" });
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

function assertRepoRelPath(repoReal: string, rel: string): string {
  const err = pathError(rel);
  if (err) throw new StorageError("BadFormat", `invalid repository path ${JSON.stringify(rel)}: ${err}`);
  if (hasGitMetaSegment(rel, "/")) {
    throw new StorageError("Forbidden", `cannot write into .git metadata: ${JSON.stringify(rel)}`);
  }
  const abs = path.resolve(repoReal, ...rel.split("/"));
  if (!isInsideDir(repoReal, abs)) throw new StorageError("Forbidden", `${rel} escapes repository`);
  let cur = repoReal;
  const segs = rel.split("/");
  for (let i = 0; i < segs.length; i++) {
    cur = path.join(cur, segs[i]!);
    let lst: fs.Stats;
    try {
      lst = fs.lstatSync(cur);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") break;
      throw e;
    }
    if (lst.isSymbolicLink()) {
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(cur);
      } catch {
        throw new StorageError("Forbidden", `${rel}: broken symbolic link`);
      }
      if (!isInsideDir(repoReal, realTarget)) throw new StorageError("Forbidden", `${rel}: symbolic link escapes repository`);
      if (hasGitMetaSegment(path.relative(repoReal, realTarget), path.sep)) {
        throw new StorageError("Forbidden", `${rel}: symbolic link targets .git metadata`);
      }
      if (i === segs.length - 1) {
        throw new StorageError("Forbidden", `${rel}: refusing to overwrite symbolic link`);
      }
    }
  }
  return abs;
}

export interface LocalGitParams {
  readonly repoPath: string;
  /** Relative POSIX path inside repo: `""` for repo root, `"parts/bracket"` for subdirectory, or `"parts/bracket.nuocad"` for zip. */
  readonly subpath: string;
  readonly branch?: string | undefined;
}

export function localGitLocator(params: LocalGitParams, encoding: "directory" | "zip" = "directory", displayName?: string): ProjectLocator {
  const cleanSub = normalizeSubpath(params.subpath);
  const name =
    displayName ??
    (cleanSub ? path.posix.basename(cleanSub).replace(/\.nuocad$/i, "") : path.basename(params.repoPath)) ??
    "Untitled";
  const branchTag = params.branch ? ` (${params.branch})` : "";
  return {
    backend: LOCAL_GIT_BACKEND_ID,
    encoding,
    displayName: name || "Untitled",
    displayPath: `${params.repoPath}${cleanSub ? `/${cleanSub}` : ""}${branchTag}`,
    params: { repoPath: params.repoPath, subpath: cleanSub, ...(params.branch ? { branch: params.branch } : {}) },
  };
}

function normalizeSubpath(sub: string): string {
  return sub.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function parseParams(locator: ProjectLocator): LocalGitParams {
  const repoPath = locator.params["repoPath"];
  const subpath = locator.params["subpath"];
  const branch = locator.params["branch"];
  if (typeof repoPath !== "string" || !repoPath) throw new StorageError("BadFormat", "local-git locator is missing repoPath");
  if (typeof subpath !== "string") throw new StorageError("BadFormat", "local-git locator is missing subpath");
  const clean = normalizeSubpath(subpath);
  if (clean && clean.split("/").some((s) => s === ".." || s === "." || s.toLowerCase() === ".git")) {
    throw new StorageError("BadFormat", `invalid subpath ${JSON.stringify(subpath)}`);
  }
  if (typeof branch === "string" && branch) assertSafeGitArg(branch, "branch");
  return { repoPath: path.resolve(repoPath), subpath: clean, ...(typeof branch === "string" && branch ? { branch } : {}) };
}

/** The records of the design at `target` now, by name with their bytes, or null when there is none. The preview and the
 *  assets are left out, and so are records its ignore rules name (`ignored`), which opening it doesn't read. `track`: the
 *  bytes of a session track there. */
function recordsAt(target: string): { readonly records: ReadonlyMap<string, Uint8Array>; readonly ignored: (name: string) => boolean; readonly track: (name: string) => Uint8Array | undefined } | "unreadable" | null {
  if (!fs.existsSync(target)) return null;
  if (fs.statSync(target).isDirectory()) {
    const rules = path.join(target, NUOCAD_IGNORE_FILE);
    const matcher = createIgnoreMatcher({ ignoreFileText: fs.existsSync(rules) && fs.statSync(rules).size <= MAX_IGNORE_BYTES ? fs.readFileSync(rules, "utf8") : null });
    const files = REVISION_FILES.map((name) => [name, path.join(target, name)] as const).filter(([, file]) => fs.existsSync(file));
    if (files.length === 0) return null;
    return { records: new Map(files.map(([name, file]) => [name, new Uint8Array(fs.readFileSync(file))])), ignored: (name) => matcher.ignores(name), track: (name) => (fs.statSync(path.join(target, name), { throwIfNoEntry: false })?.isFile() ? new Uint8Array(fs.readFileSync(path.join(target, name))) : undefined) };
  }
  const read = readProject(new Uint8Array(fs.readFileSync(target)));
  if (!read.ok) return "unreadable";
  const { files } = read.project;
  return { records: new Map([...projectToEntries(read.project)].filter(([name]) => REVISION_FILES.includes(name))), ignored: () => false, track: (name) => files.get(name) };
}

/** projectToEntries, whose refusal of a design past the bounds is a StorageError. */
function entriesOf(project: Project, options?: Parameters<typeof projectToEntries>[2]): Map<string, Uint8Array> {
  try {
    return projectToEntries(project, undefined, options);
  } catch (e) {
    throw new StorageError(e instanceof ProjectBoundsError ? "TooLarge" : "IO", errorText(e), { cause: e });
  }
}

/** The lines of a record but its header, whose time is another one at each save. */
function linesOf(record: Uint8Array | undefined): string[] {
  const isHeader = (line: string): boolean => {
    try {
      const v: unknown = JSON.parse(line);
      return isRecord(v) && "schema" in v;
    } catch {
      return false;
    }
  };
  return new TextDecoder().decode(record).split("\n").filter((line) => line.trim() !== "" && !isHeader(line));
}

export class LocalGitBackend implements VersionedStorageBackend {
  readonly id = LOCAL_GIT_BACKEND_ID;
  readonly label = "Local Git Repository";
  /** The digests of what a save wrote whose commit then failed, by its place: another try is no conflict with it. */
  private readonly uncommitted = new Map<string, ReadonlyMap<string, string>>();
  readonly capabilities: StorageCapabilities = {
    encodings: ["directory", "zip"],
    defaultEncoding: "directory",
    canList: true,
    canFastPreview: true,
    canWriteSiblings: true,
    canReadSiblings: true,
    versioned: true,
    canCreateRepo: true,
  };

  private readonly gitBin: string;

  constructor(options?: { readonly gitBin?: string }) {
    this.gitBin = options?.gitBin ?? "git";
  }

  private async git(repoPath: string, args: readonly string[], options?: { readonly encoding?: "utf8" | "buffer" }): Promise<string | Buffer> {
    try {
      const { stdout } = await execFileAsync(this.gitBin, [...args], {
        cwd: repoPath,
        maxBuffer: MAX_PART_BYTES + 1024 * 1024,
        encoding: options?.encoding === "buffer" ? "buffer" : "utf8",
      });
      return stdout;
    } catch (e) {
      const err = e as { stderr?: string | Buffer; message?: string };
      const msg = (err.stderr ? err.stderr.toString("utf8").trim() : err.message) || errorText(e);
      throw new StorageError("IO", `git ${args[0] ?? ""}: ${msg}`, { cause: e });
    }
  }

  private async gitText(repoPath: string, args: readonly string[]): Promise<string> {
    return String(await this.git(repoPath, args, { encoding: "utf8" })).trim();
  }

  private async gitBytes(repoPath: string, args: readonly string[]): Promise<Uint8Array> {
    const buf = (await this.git(repoPath, args, { encoding: "buffer" })) as Buffer;
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  /** Refuses paths a save would add that the repository's ignore rules leave out: `git add` fails on them, which is known
   *  only once the files are written. Files that Git tracks already are not ignored, whatever a rule says. `beside`: the
   *  other files the save adds, whose own `.gitignore` files count too. */
  private async refuseIgnored(repoPath: string, project: readonly string[], beside: ReadonlyMap<string, Uint8Array>): Promise<void> {
    const rels = [...project, ...beside.keys()];
    await this.refuseIgnoredIn(repoPath, rels);
    const rules = [...beside].filter(([rel]) => path.posix.basename(rel) === ".gitignore" && !fs.existsSync(path.join(repoPath, ...rel.split("/"))));
    if (rules.length === 0) return;
    // Git reads rules from files only: it is asked about a folder that has the rules as they will be, and nothing else.
    const gitDir = await this.gitText(repoPath, ["rev-parse", "--absolute-git-dir"]);
    const asSaved = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-git-rules-")));
    try {
      const put = (rel: string, bytes: Uint8Array): void => {
        const at = path.join(asSaved, ...rel.split("/"));
        fs.mkdirSync(path.dirname(at), { recursive: true });
        fs.writeFileSync(at, bytes);
      };
      const folders = new Set(rels.flatMap((rel) => rel.split("/").map((_, i, parts) => parts.slice(0, i).join("/"))));
      for (const folder of folders) {
        const rel = path.posix.join(folder, ".gitignore");
        const own = path.join(repoPath, ...rel.split("/"));
        if (fs.statSync(own, { throwIfNoEntry: false })?.isFile()) put(rel, fs.readFileSync(own));
      }
      for (const [rel, bytes] of rules) put(rel, bytes);
      await this.refuseIgnoredIn(asSaved, rels, [`--git-dir=${gitDir}`, `--work-tree=${asSaved}`]);
    } finally {
      fs.rmSync(asSaved, { recursive: true, force: true });
    }
  }

  private async refuseIgnoredIn(cwd: string, rels: readonly string[], where: readonly string[] = []): Promise<void> {
    if (rels.length === 0) return;
    let out: string;
    try {
      const run = execFileAsync(this.gitBin, [...where, "check-ignore", "-v", "-z", "--stdin"], { cwd, maxBuffer: MAX_PART_BYTES, encoding: "utf8" });
      run.child.stdin?.on("error", () => undefined); // git ended early: its exit code says why
      run.child.stdin?.end(rels.join("\0"));
      out = (await run).stdout;
    } catch (e) {
      const err = e as { code?: unknown; stderr?: string };
      if (err.code === 1) return; // none is ignored
      throw new StorageError("IO", `git check-ignore: ${err.stderr?.trim() || errorText(e)}`, { cause: e });
    }
    // Four fields for each path a rule matches: the rule's file, its line, the rule, the path.
    const fields = out.split("\0");
    const ignored: string[] = [];
    for (let i = 0; i + 3 < fields.length; i += 4) {
      const [source, , rule, rel] = fields.slice(i, i + 4);
      if (!rule!.startsWith("!")) ignored.push(`${rel} (rule ${rule} in ${source})`);
    }
    if (ignored.length === 0) return;
    const more = ignored.length > 3 ? ` and ${ignored.length - 3} more` : "";
    throw new StorageError("Forbidden", `nothing was saved: Git is told to ignore ${ignored.slice(0, 3).join(", ")}${more}. Change the rule, or save to another place`);
  }

  private async headSha(repoPath: string): Promise<string | null> {
    try {
      return await this.gitText(repoPath, ["rev-parse", "HEAD"]);
    } catch {
      return null;
    }
  }

  /** Initializes a new local Git repo (if needed) with default template files and commits `project`. */
  async initAndSave(
    locator: ProjectLocator,
    project: Project,
    options?: SaveOptions & { readonly description?: string; readonly initialBranch?: string },
  ): Promise<SavedState> {
    const p = parseParams(locator);
    fs.mkdirSync(p.repoPath, { recursive: true });
    if (!fs.existsSync(path.join(p.repoPath, ".git"))) {
      const initBranch = options?.initialBranch ?? p.branch ?? "main";
      assertSafeGitArg(initBranch, "initialBranch");
      await this.gitText(p.repoPath, ["init", "-b", initBranch]);
    }
    const templateFiles = defaultRepoTemplate({
      name: locator.displayName,
      description: options?.description,
      subpath: p.subpath,
      encoding: locator.encoding,
      hasPreview: project.files.has(PREVIEW_FILE),
      customFiles: options?.templateFiles,
    });
    return this.save(locator, project, {
      ...options,
      templateFiles,
      commitMessage: options?.commitMessage ?? `Initial commit: ${locator.displayName}`,
    });
  }

  async load(locator: ProjectLocator): Promise<LoadedProject> {
    const p = parseParams(locator);
    // The files on disk are the checked-out branch's: another one's come from its last commit, read-only.
    if (p.branch && (await this.currentBranch(p.repoPath)) !== p.branch) return this.loadAt(locator, p.branch);
    const repoReal = fs.realpathSync(p.repoPath);
    const target = p.subpath ? path.join(repoReal, ...p.subpath.split("/")) : repoReal;
    if (!fs.existsSync(target)) throw new StorageError("NotFound", `${target} does not exist`);
    const targetReal = fs.realpathSync(target);
    if (!isInsideDir(repoReal, targetReal)) throw new StorageError("Forbidden", `${p.subpath} escapes repository`);
    const st = fs.statSync(targetReal);
    const head = (await this.headSha(p.repoPath)) ?? undefined;

    if (st.isDirectory()) {
      const loaded = loadDirectory(targetReal, { ...locator, encoding: "directory" });
      return { ...loaded, revisionToken: head ?? loaded.revisionToken };
    }

    if (!st.isFile()) throw new StorageError("BadFormat", `${target} is neither a directory nor a file`);
    if (st.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${target} exceeds ${MAX_PART_BYTES} bytes`);
    const bytes = new Uint8Array(fs.readFileSync(targetReal));
    const read = readProject(bytes);
    if (!read.ok) throw new StorageError("BadFormat", `${target}: ${read.error.code}: ${read.error.what}`);
    return {
      project: read.project,
      locator: { ...locator, encoding: "zip" },
      revisionToken: head ?? `${st.mtimeMs}:${st.size}`,
      entryDigests: entryDigests(projectToEntries(read.project)),
    };
  }

  async loadAt(locator: ProjectLocator, ref: string): Promise<LoadedProject> {
    const p = parseParams(locator);
    assertSafeGitArg(ref, "ref");
    const commitSha = await this.gitText(p.repoPath, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
    if (locator.encoding === "zip") {
      if (!p.subpath) throw new StorageError("BadFormat", "zip project requires a file path in subpath");
      const bytes = await this.gitBytes(p.repoPath, ["show", `${commitSha}:${p.subpath}`]);
      const read = readProject(bytes);
      if (!read.ok) throw new StorageError("BadFormat", `${ref}:${p.subpath}: ${read.error.code}: ${read.error.what}`);
      return {
        project: read.project,
        locator,
        revisionToken: commitSha,
        entryDigests: entryDigests(projectToEntries(read.project)),
        readOnly: true,
      };
    }

    const treeSpec = p.subpath ? `${commitSha}:${p.subpath}` : commitSha;
    // Use `-c core.quotepath=false` so non-ASCII filenames are emitted verbatim; paths from `<commit>:<subpath>` are
    // already relative to `<subpath>`, so do NOT strip `subpath/` again.
    const rawTree = await this.gitText(p.repoPath, ["-c", "core.quotepath=false", "ls-tree", "-r", "-l", treeSpec]);
    const treeEntries: { readonly rel: string; readonly sha: string; readonly size: number }[] = [];
    let ignoreSha: string | null = null;

    for (const line of rawTree.split("\n")) {
      if (!line.trim()) continue;
      // Format: `<mode> <type> <sha> <size>\t<path>`
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      const meta = line.slice(0, tab).trim().split(/\s+/);
      if (meta[1] !== "blob") continue;
      const sha = meta[2]!;
      const size = Number(meta[3]);
      const rel = line.slice(tab + 1);
      if (rel === NUOCAD_IGNORE_FILE) {
        if (size <= MAX_IGNORE_BYTES) ignoreSha = sha;
        continue;
      }
      treeEntries.push({ rel, sha, size });
    }

    const ignoreFileText = ignoreSha ? new TextDecoder().decode(await this.gitBytes(p.repoPath, ["cat-file", "blob", ignoreSha])) : null;
    const matcher = createIgnoreMatcher({ ignoreFileText });
    const entries = new Map<string, Uint8Array>();
    let total = 0;
    for (const item of treeEntries) {
      if (matcher.ignores(item.rel, false)) continue;
      if (item.size > MAX_PART_BYTES) throw new StorageError("TooLarge", `${item.rel} exceeds ${MAX_PART_BYTES} bytes`);
      total += item.size;
      if (total > MAX_TOTAL_BYTES) throw new StorageError("TooLarge", `project exceeds ${MAX_TOTAL_BYTES} bytes in total`);
      if (entries.size >= MAX_ENTRIES) throw new StorageError("TooLarge", `project exceeds ${MAX_ENTRIES} entries`);
      // diff-guard-ok: bounded by MAX_ENTRIES and MAX_TOTAL_BYTES for on-demand historical commit loadAt
      entries.set(item.rel, await this.gitBytes(p.repoPath, ["cat-file", "blob", item.sha]));
    }

    const read = entriesToProject(entries);
    if (!read.ok) throw new StorageError("BadFormat", `${ref}: ${read.error.code}: ${read.error.what}`);
    return {
      project: read.project,
      locator,
      revisionToken: commitSha,
      entryDigests: entryDigests(entries),
      readOnly: true,
    };
  }

  async save(locator: ProjectLocator, project: Project, options?: SaveOptions): Promise<SavedState> {
    const p = parseParams(locator);
    const includeSessions = options?.includeSessions ?? false; // Decision D7: exclude sessions/ in Git by default
    if (p.branch) {
      const activeBranch = await this.currentBranch(p.repoPath);
      if (activeBranch !== p.branch) {
        throw new StorageError("Conflict", `repository is on ${activeBranch ? `branch ${activeBranch}` : "no branch (a detached HEAD)"}, not ${p.branch}`);
      }
    }
    const currentHead = await this.headSha(p.repoPath);
    if (!options?.force && options?.previous?.revisionToken && currentHead && options.previous.revisionToken !== currentHead) {
      throw new StorageError("Conflict", `repository HEAD moved from ${options.previous.revisionToken.slice(0, 7)} to ${currentHead.slice(0, 7)}`, {
        remoteRevision: currentHead,
      });
    }

    const repoReal = fs.realpathSync(p.repoPath);
    const target = p.subpath ? path.join(repoReal, ...p.subpath.split("/")) : repoReal;
    if (p.subpath) assertRepoRelPath(repoReal, p.subpath);
    // Checked again right before the write, as Git is asked about its ignore rules in between.
    const refuseReplacing = (): void => {
      if (options?.force) return;
      // An edit nobody committed doesn't move HEAD.
      const now = recordsAt(target);
      if (now === null) return;
      const conflict = (what: string) => new StorageError("Conflict", what, { remoteRevision: currentHead ?? undefined });
      const changed = options?.previous ? `${target} changed on disk since it was opened or saved here` : `There is already a design at ${target}`;
      if (now === "unreadable") throw conflict(changed);
      if (!options?.previous?.entryDigests && !now.records.has(LOG_FILE)) return;
      const there = new Map([...now.records].map(([name, bytes]) => [name, sha256Bytes(bytes)]));
      const before = this.uncommitted.get(target);
      const mine = entriesOf(includeSessions ? project : withoutNewSessions(project, options?.previous?.entryDigests));
      const lacks = (name: string, bytes: Uint8Array): boolean => {
        const has = new Set(linesOf(mine.get(name)));
        return !linesOf(bytes).every((line) => has.has(line));
      };
      // A record the ignore rules name counts only while it is one that a save here could not commit, and this save would
      // replace it without having all of it, or delete its assets as it doesn't know them.
      const counts = (name: string): boolean =>
        !now.ignored(name) ||
        ((mine.has(name) || !options?.previous?.entryDigests) && before?.has(name) === true && there.get(name) === before.get(name) && lacks(name, now.records.get(name)!));
      const isAsIn = (digests: ReadonlyMap<string, string> | undefined): boolean =>
        digests !== undefined && REVISION_FILES.every((name) => !counts(name) || there.get(name) === digests.get(name));
      if (isAsIn(options?.previous?.entryDigests)) return;
      // Without a log it is no whole design: what a commit left out.
      if (!before?.has(LOG_FILE) || !isAsIn(before)) throw conflict(changed);
      // Another try of a save whose commit failed has every step and note of it, and maybe more since. A variant of the
      // same design lacks some, which are nowhere else.
      // A folder's session tracks stay where they are in a save without them that knows what was there (planFolderSave).
      const tracks = locator.encoding === "directory" && !includeSessions && options?.previous?.entryDigests ? [] : [...before.keys()].filter((name) => name.startsWith("sessions/"));
      const lost =
        [...now.records].find(([name, bytes]) => counts(name) && lacks(name, bytes))?.[0] ??
        tracks.find((name) => {
          const track = now.track(name);
          return track !== undefined && (!mine.has(name) || lacks(name, track));
        });
      if (lost !== undefined) throw conflict(`The design saved to ${target} before was never committed, and this one lacks a part of it (${lost}): save it to another place, or with \`force\` to replace that one`);
    };
    refuseReplacing();
    // The files beside the project's: template files at the repository's root, where the user has none of their own, and
    // sibling exports (Also save as).
    const beside = new Map<string, Uint8Array>();
    for (const [rel, bytes] of options?.templateFiles ?? []) {
      const abs = assertRepoRelPath(repoReal, rel);
      const own = fs.existsSync(abs) && Buffer.compare(fs.readFileSync(abs), bytes) !== 0;
      if (!own) beside.set(rel, bytes);
    }
    const exportDirRel = locator.encoding === "zip" ? path.posix.dirname(p.subpath) : p.subpath;
    const exportPrefix = exportDirRel && exportDirRel !== "." ? `${exportDirRel}/` : "";
    for (const exp of options?.alsoExports ?? []) {
      if (!exp.name || exp.name.includes("/") || exp.name.includes("\\") || exp.name === "." || exp.name === "..") {
        throw new StorageError("BadFormat", `invalid export filename ${JSON.stringify(exp.name)}`);
      }
      const rel = `${exportPrefix}${exp.name}`;
      assertRepoRelPath(repoReal, rel);
      beside.set(rel, exp.bytes);
    }
    /** Leaves out the template files that would take the place of the design's own. */
    const yieldTo = (own: Iterable<string>): void => {
      const taken = new Set([...own].map(foldName));
      for (const [rel, bytes] of options?.templateFiles ?? []) if (beside.get(rel) === bytes && taken.has(foldName(rel))) beside.delete(rel);
    };
    const stagePaths: string[] = [];
    let digests: ReadonlyMap<string, string>;
    let warnings: readonly string[] | undefined;

    if (locator.encoding === "zip") {
      if (!p.subpath) throw new StorageError("BadFormat", "zip project in Git requires a filename in subpath (e.g. part.nuocad)");
      const whole = includeSessions ? project : withoutNewSessions(project, options?.previous?.entryDigests);
      let bytes: Uint8Array;
      try {
        bytes = writeProject(whole);
      } catch (e) {
        if (e instanceof ProjectBoundsError) throw new StorageError("TooLarge", e.message, { cause: e });
        throw new StorageError("IO", errorText(e), { cause: e });
      }
      yieldTo([p.subpath]);
      await this.refuseIgnored(p.repoPath, [p.subpath], beside);
      refuseReplacing();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      writeFileAtomicGit(target, bytes);
      stagePaths.push(p.subpath);
      digests = entryDigests(projectToEntries(whole));
    } else {
      const prefix = p.subpath ? `${p.subpath}/` : "";
      const entries = entriesOf(project, { includeSessions, maxPngCompression: true });
      // saveDirectory never writes a hidden path, such as a `.git/config` in a design from a stranger.
      for (const rel of entries.keys()) if (!isHiddenSystemPath(rel)) assertRepoRelPath(repoReal, `${prefix}${rel}`);
      // The Git HEAD was compared above: saveDirectory gets no commit to compare with its files' times.
      const directoryOptions: SaveOptions = {
        ...options,
        previous: options?.previous?.entryDigests ? { entryDigests: options.previous.entryDigests } : undefined,
        includeSessions,
        templateFiles: undefined,
        alsoExports: undefined,
      };
      // Session tracks asked for are added whatever the rules say.
      const added = [...new Set([...planDirectorySave(target, entries, directoryOptions).write, ...[...entries.keys()].filter(isManagedProjectPath)])];
      yieldTo(added.map((rel) => `${prefix}${rel}`));
      await this.refuseIgnored(p.repoPath, added.filter((rel) => !rel.startsWith("sessions/")).map((rel) => `${prefix}${rel}`), beside);
      refuseReplacing();
      const savedDir = saveDirectory(target, { ...locator, encoding: "directory" }, project, directoryOptions, repoReal);
      // Of the files NuoCAD doesn't know only those this save wrote: an edit of the user's own to a file beside the
      // project is not this commit's.
      // Session tracks left out of this save stay where they are, and out of the commit too.
      const known = [...entries.keys(), ...(options?.previous?.entryDigests?.keys() ?? [])].filter((rel) => isManagedProjectPath(rel) && (includeSessions || !rel.startsWith("sessions/")));
      for (const rel of new Set([...savedDir.writtenPaths, ...savedDir.removedPaths, ...known])) stagePaths.push(`${prefix}${rel}`);
      digests = savedDir.entryDigests!;
      warnings = savedDir.warnings;
    }

    // Tracks and ignored records of a save before that are still there, left out of this one, are in no commit yet either.
    const left = [...(this.uncommitted.get(target) ?? [])].filter(([name]) => (name.startsWith("sessions/") || REVISION_FILES.includes(name)) && locator.encoding === "directory" && fs.existsSync(path.join(target, name)));
    this.uncommitted.set(target, new Map([...left, ...digests]));

    for (const [rel, bytes] of beside) {
      const abs = assertRepoRelPath(repoReal, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      writeFileAtomicGit(abs, bytes);
      stagePaths.push(rel);
    }

    const uniqueStage = [...new Set(stagePaths)];
    // Filter out removed paths that exist neither on disk nor in the Git index (git add fails on unknown paths).
    const trackedOut = currentHead ? await this.gitText(p.repoPath, ["-c", "core.quotepath=false", "ls-files"]) : "";
    const tracked = new Set(trackedOut ? trackedOut.split("\n").filter(Boolean) : []);
    const existingOrTracked = uniqueStage.filter(
      (rel) => tracked.has(rel) || fs.existsSync(path.join(p.repoPath, ...rel.split("/"))),
    );
    if (existingOrTracked.length > 0) {
      const normalPaths: string[] = [];
      const forcedPaths: string[] = [];
      for (const rel of existingOrTracked) {
        if (includeSessions && (rel.startsWith("sessions/") || rel.includes("/sessions/"))) forcedPaths.push(rel);
        else normalPaths.push(rel);
      }
      if (normalPaths.length > 0) await this.gitText(p.repoPath, ["add", "-A", "--", ...normalPaths]);
      if (forcedPaths.length > 0) await this.gitText(p.repoPath, ["add", "-f", "-A", "--", ...forcedPaths]);
    }

    // Scope cached diff strictly to project paths so unrelated staged files never trigger a failing commit.
    const stagedDiff =
      existingOrTracked.length > 0
        ? await this.gitText(p.repoPath, ["diff", "--cached", "--name-only", "--", ...existingOrTracked])
        : "";
    let commitSha = currentHead ?? undefined;
    if (stagedDiff.length > 0) {
      const message = options?.commitMessage?.trim() || `Save ${locator.displayName}`;
      await this.gitText(p.repoPath, ["commit", "-m", message, "--", ...existingOrTracked]);
      commitSha = (await this.headSha(p.repoPath)) ?? undefined;
    }
    // What this save left out is still in no commit.
    const still = left.filter(([name]) => !digests.has(name));
    if (still.length) this.uncommitted.set(target, new Map(still));
    else this.uncommitted.delete(target);

    return {
      locator,
      revisionToken: commitSha,
      commitSha,
      entryDigests: digests,
      ...(warnings ? { warnings } : {}),
    };
  }

  async readPreview(locator: ProjectLocator): Promise<Uint8Array | null> {
    const p = parseParams(locator);
    try {
      const repoReal = fs.realpathSync(p.repoPath);
      const target = p.subpath ? path.join(repoReal, ...p.subpath.split("/")) : repoReal;
      const targetReal = fs.realpathSync(target);
      if (!isInsideDir(repoReal, targetReal)) return null;
      const st = fs.statSync(targetReal);
      if (st.isDirectory()) {
        const previewPath = path.join(targetReal, PREVIEW_FILE);
        if (!fs.existsSync(previewPath)) return null;
        const previewReal = fs.realpathSync(previewPath);
        if (!isInsideDir(targetReal, previewReal)) return null;
        const pst = fs.statSync(previewReal);
        if (!pst.isFile() || pst.size > MAX_PART_BYTES) return null;
        return new Uint8Array(fs.readFileSync(previewReal));
      }
      if (st.isFile() && st.size <= MAX_PART_BYTES) return readZipPreview(new Uint8Array(fs.readFileSync(targetReal)));
      return null;
    } catch {
      return null;
    }
  }

  async list(scope?: Readonly<Record<string, unknown>>): Promise<readonly ProjectSummary[]> {
    const repoPath = typeof scope?.["repoPath"] === "string" ? path.resolve(scope["repoPath"]) : null;
    if (!repoPath) throw new StorageError("BadFormat", "local-git list requires scope.repoPath");
    const branch = (await this.currentBranch(repoPath)) ?? undefined;
    const out: ProjectSummary[] = [];

    const walk = (absDir: string, relPrefix: string): void => {
      const hasManifest = fs.existsSync(path.join(absDir, MANIFEST_FILE));
      const hasLog = fs.existsSync(path.join(absDir, LOG_FILE));
      if (hasManifest && hasLog) {
        const st = fs.statSync(path.join(absDir, LOG_FILE));
        const loc = localGitLocator({ repoPath, subpath: relPrefix, branch }, "directory");
        out.push({
          locator: loc,
          name: loc.displayName,
          encoding: "directory",
          modifiedAt: st.mtime.toISOString(),
          hasPreview: fs.existsSync(path.join(absDir, PREVIEW_FILE)),
        });
        return; // Don't recurse inside a project directory (assets/, sessions/)
      }
      for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        const abs = path.join(absDir, entry.name);
        if (entry.isDirectory()) {
          walk(abs, rel);
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith(PROJECT_EXTENSION)) {
          const fst = fs.statSync(abs);
          const loc = localGitLocator({ repoPath, subpath: rel, branch }, "zip");
          out.push({
            locator: loc,
            name: loc.displayName,
            encoding: "zip",
            modifiedAt: fst.mtime.toISOString(),
            sizeBytes: fst.size,
          });
        }
      }
    };

    walk(repoPath, "");
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The branch checked out, also before its first commit; null for a detached HEAD. */
  async currentBranch(repoPath: string): Promise<string | null> {
    try {
      return (await this.gitText(repoPath, ["symbolic-ref", "--short", "-q", "HEAD"])) || null;
    } catch {
      return null;
    }
  }

  async listBranches(scope: Readonly<Record<string, unknown>>): Promise<readonly string[]> {
    const repoPath = typeof scope["repoPath"] === "string" ? path.resolve(scope["repoPath"]) : null;
    if (!repoPath) throw new StorageError("BadFormat", "listBranches requires scope.repoPath");
    const out = await this.gitText(repoPath, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"]);
    return out ? out.split("\n").filter(Boolean) : [];
  }

  async createBranch(scope: Readonly<Record<string, unknown>>, name: string, fromRef: string): Promise<void> {
    const repoPath = typeof scope["repoPath"] === "string" ? path.resolve(scope["repoPath"]) : null;
    if (!repoPath) throw new StorageError("BadFormat", "createBranch requires scope.repoPath");
    assertSafeGitArg(name, "branch name");
    assertSafeGitArg(fromRef, "fromRef");
    await this.gitText(repoPath, ["checkout", "-b", name, fromRef]);
  }

  async history(locator: ProjectLocator, limit = 50): Promise<readonly CommitSummary[]> {
    const p = parseParams(locator);
    const args = ["log", `-${Math.max(1, Math.min(limit, 500))}`, "--format=%H%x1f%aI%x1f%an%x1f%s"];
    if (p.subpath) args.push("--", p.subpath);
    const raw = await this.gitText(p.repoPath, args);
    if (!raw) return [];
    return raw.split("\n").filter(Boolean).map((line) => {
      const [sha = "", at = "", author = "", message = ""] = line.split("\x1f");
      return { sha, at, author, message };
    });
  }

  async push(repoPath: string, remote = "origin", branch?: string): Promise<void> {
    assertSafeGitArg(remote, "remote");
    const b = branch ?? (await this.currentBranch(repoPath));
    if (b) assertSafeGitArg(b, "branch");
    const args = b ? ["push", remote, b] : ["push", remote];
    await this.gitText(path.resolve(repoPath), args);
  }

  async pull(repoPath: string, remote = "origin", branch?: string): Promise<void> {
    assertSafeGitArg(remote, "remote");
    const b = branch ?? (await this.currentBranch(repoPath));
    if (b) assertSafeGitArg(b, "branch");
    const args = b ? ["pull", "--ff-only", remote, b] : ["pull", "--ff-only", remote];
    await this.gitText(path.resolve(repoPath), args);
  }
}
