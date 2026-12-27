// Tests for the abstracted file storage layer, ignore rules, max-compression ZIP + uncompressed preview.png,
// screenshots, Browser OPFS, LocalFs (zip + directory), LocalGit, GitHub, Dropbox, Google Drive, OneDrive, S3, and
// MCP directory handlers (docs/plans/2026-12-21-file-storage.md, Decisions D1–D7).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { serializeLog } from "../src/log/file.js";
import { PilotCadOps } from "../src/ops/cadops.js";
import { nodeFileHandlers } from "../src/mcp/files.js";
import { toolContext } from "../src/mcp/context.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import {
  assetName,
  newProject,
  partLevel,
  PREVIEW_FILE,
  readProject,
  readZipPreview,
  writeProject,
  ZIP_COMPRESSION_LEVEL,
  type Project,
} from "../src/project/container.js";
import { createIgnoreMatcher, isHiddenSystemPath, NUOCAD_IGNORE_FILE } from "../src/project/ignore.js";
import {
  addScreenshot,
  applyAutoPreview,
  previewOf,
  removeScreenshot,
  screenshotsOf,
  setAutoPreview,
  setPreviewScreenshot,
} from "../src/project/screenshots.js";
import { decodePng } from "../src/image/png.js";
import { encodeMaxPng, encodePng, recompressPngMax } from "../src/project/png.js";
import { diffEntries, entryDigests, projectToEntries } from "../src/project/tree.js";
import { gitBlobSha1 } from "../src/util/sha1.js";
import { LocalFsBackend, localLocator } from "../src/storage/localFs.js";
import { LocalGitBackend, localGitLocator } from "../src/storage/git.js";
import { OpfsBackend, opfsLocator, type OpfsDirHandle, type OpfsFileHandle } from "../src/storage/opfs.js";
import { GitHubBackend, githubLocator, parseGitHubRepoInput } from "../src/storage/github.js";
import { DropboxBackend, dropboxLocator } from "../src/storage/dropbox.js";
import { gdriveLocator, GoogleDriveBackend } from "../src/storage/gdrive.js";
import { OneDriveBackend, onedriveLocator } from "../src/storage/onedrive.js";
import { parseListObjectsXml, S3Backend, s3Locator, signS3Request } from "../src/storage/s3.js";
import { StorageError, StorageRegistry } from "../src/storage/types.js";
import { base64ToBytes, bytesToBase64, httpStatusToCode, safeFetch, throwHttpError } from "../src/storage/http.js";
import { main as mcpCliMain } from "../src/mcp/cli.js";
import { box, kernel, solver } from "./support.js";

const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
const SAMPLE_PNG_2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7, 6, 5, 4, 3, 2]);

function sampleProject(withPreview = true): Project {
  const ops = new PilotCadOps(kernel, solver);
  box(ops);
  const log = serializeLog(ops.entries(), "2026-12-21T12:00:00.000Z");
  const files = new Map<string, Uint8Array>();
  files.set(assetName(SAMPLE_PNG, "png"), SAMPLE_PNG);
  files.set("sessions/s1.jsonl", new TextEncoder().encode('{"kind":"session","schema":1}\n'));
  if (withPreview) files.set(PREVIEW_FILE, SAMPLE_PNG);
  return { manifest: { format: "nuocad-project/1" }, log, files };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("ZIP max compression, uncompressed preview.png and fast preview read (D1)", () => {
  it("uses level 9 for compressible parts and level 0 for preview.png and media assets", () => {
    expect(ZIP_COMPRESSION_LEVEL).toBe(9);
    expect(partLevel("manifest.json")).toBe(9);
    expect(partLevel("log.jsonl")).toBe(9);
    expect(partLevel("assets/abc.step")).toBe(9);
    expect(partLevel(PREVIEW_FILE)).toBe(0);
    expect(partLevel("assets/abc.png")).toBe(0);

    const p = sampleProject(true);
    const zip = writeProject(p);
    // Verify preview.png is stored uncompressed (method 0) in central directory while log.jsonl is deflated (method 8).
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const methods = new Map<string, number>();
    for (let i = 0; i + 46 < zip.length; i++) {
      if (dv.getUint32(i, true) !== 0x02014b50) continue;
      const method = dv.getUint16(i + 10, true);
      const nameLen = dv.getUint16(i + 28, true);
      const name = new TextDecoder().decode(zip.subarray(i + 46, i + 46 + nameLen));
      methods.set(name, method);
    }
    expect(methods.get(PREVIEW_FILE)).toBe(0);
    expect(methods.get("log.jsonl")).toBe(8);
    expect(methods.get("manifest.json")).toBe(8);
  });

  it("extracts preview.png via readZipPreview without unpacking the full archive", () => {
    const withPreview = writeProject(sampleProject(true));
    expect(readZipPreview(withPreview)).toEqual(SAMPLE_PNG);

    const withoutPreview = writeProject(sampleProject(false));
    expect(readZipPreview(withoutPreview)).toBeNull();
    expect(readZipPreview(new TextEncoder().encode("not a zip"))).toBeNull();
  });
});

describe("ignore rules: dotfiles, OS hidden files, defaults and .nuocad-ignore (D2)", () => {
  it("always ignores dotfiles, OS hidden artifacts, and default repo template files", () => {
    expect(isHiddenSystemPath(".git/HEAD")).toBe(true);
    expect(isHiddenSystemPath(".DS_Store")).toBe(true);
    expect(isHiddenSystemPath("Icon\r")).toBe(true);
    expect(isHiddenSystemPath("desktop.ini")).toBe(true);
    expect(isHiddenSystemPath("Thumbs.db")).toBe(true);
    expect(isHiddenSystemPath("manifest.json")).toBe(false);

    const matcher = createIgnoreMatcher();
    expect(matcher.ignores(".git/config")).toBe(true);
    expect(matcher.ignores(".github/workflows/ci.yml")).toBe(true);
    expect(matcher.ignores(NUOCAD_IGNORE_FILE)).toBe(true);
    expect(matcher.ignores("README.md")).toBe(true);
    expect(matcher.ignores("LICENSE")).toBe(true);
    expect(matcher.ignores("LICENSE.txt")).toBe(true);
    expect(matcher.ignores("CONTRIBUTING.md")).toBe(true);
    expect(matcher.ignores("manifest.json")).toBe(false);
    expect(matcher.ignores("log.jsonl")).toBe(false);
    expect(matcher.ignores("preview.png")).toBe(false);
  });

  it("applies gitignore-style patterns and negation from .nuocad-ignore", () => {
    const matcher = createIgnoreMatcher({
      ignoreFileText: [
        "# comment",
        "exports/",
        "*.stl",
        "docs/**/*.pdf",
        "!README.md",
      ].join("\n"),
    });
    expect(matcher.ignores("exports", true)).toBe(true);
    expect(matcher.ignores("exports/part.step")).toBe(true);
    expect(matcher.ignores("part.stl")).toBe(true);
    expect(matcher.ignores("nested/a.stl")).toBe(true);
    expect(matcher.ignores("docs/manual/guide.pdf")).toBe(true);
    expect(matcher.ignores("README.md")).toBe(false); // explicitly un-ignored
    expect(matcher.ignores(".DS_Store")).toBe(true); // dotfiles still always ignored
  });
});

describe("screenshots and representative preview.png (D5)", () => {
  it("stores unlimited screenshots, pins one as preview.png, and respects auto vs pinned on Save", () => {
    let p = sampleProject(false);
    const s1 = addScreenshot(p, {
      id: "shot_1",
      bytes: SAMPLE_PNG,
      mime: "image/png",
      width: 640,
      height: 400,
      rev: 4,
      title: "Front ISO",
      source: "viewport",
      setAsPreview: true,
    });
    if (!s1.ok) throw new Error(s1.what);
    p = s1.project;
    expect(previewOf(p)).toEqual(SAMPLE_PNG);
    expect(screenshotsOf(p).preview).toEqual({ mode: "pinned", screenshotId: "shot_1" });

    // Auto-preview on Save must NOT overwrite a pinned screenshot.
    const afterAuto = applyAutoPreview(p, SAMPLE_PNG_2);
    expect(previewOf(afterAuto)).toEqual(SAMPLE_PNG);

    // Add a second screenshot without pinning it, then pin it explicitly.
    const s2 = addScreenshot(p, {
      id: "shot_2",
      bytes: SAMPLE_PNG_2,
      mime: "image/png",
      width: 640,
      height: 400,
      rev: 4,
      title: "Detail",
      source: "viewport",
    });
    if (!s2.ok) throw new Error(s2.what);
    p = s2.project;
    expect(screenshotsOf(p).screenshots).toHaveLength(2);

    const pinned = setPreviewScreenshot(p, "shot_2");
    if (!pinned.ok) throw new Error(pinned.what);
    p = pinned.project;
    expect(previewOf(p)).toEqual(SAMPLE_PNG_2);
    expect(screenshotsOf(p).preview).toEqual({ mode: "pinned", screenshotId: "shot_2" });

    // Round-trip through ZIP preserves both screenshots and preview.png.
    const reread = readProject(writeProject(p));
    if (!reread.ok) throw new Error(reread.error.what);
    expect(screenshotsOf(reread.project).screenshots.map((s) => s.id)).toEqual(["shot_1", "shot_2"]);
    expect(previewOf(reread.project)).toEqual(SAMPLE_PNG_2);

    // Removing the pinned screenshot reverts preview mode to auto, so applyAutoPreview updates preview.png again.
    const removed = removeScreenshot(p, "shot_2");
    if (!removed.ok) throw new Error(removed.what);
    p = removed.project;
    expect(screenshotsOf(p).preview).toEqual({ mode: "auto" });
    p = applyAutoPreview(setAutoPreview(p), SAMPLE_PNG);
    expect(previewOf(p)).toEqual(SAMPLE_PNG);
  });
});

describe("LocalFsBackend: zip + unpacked directory, .nuocad-ignore and fast preview (D1, D2)", () => {
  it("saves and loads both unpacked directories and zips while ignoring dotfiles and .nuocad-ignore", async () => {
    const tmp = makeTempDir("nuocad-localfs-");
    try {
      const backend = new LocalFsBackend({ root: tmp });
      const dirPath = path.join(tmp, "bracket");
      const zipPath = path.join(tmp, "bracket.nuocad");
      const proj = sampleProject(true);

      // Save unpacked directory.
      const savedDir = await backend.save(localLocator(dirPath, "directory"), proj);
      expect(fs.existsSync(path.join(dirPath, "manifest.json"))).toBe(true);
      expect(fs.existsSync(path.join(dirPath, "log.jsonl"))).toBe(true);
      expect(fs.existsSync(path.join(dirPath, "preview.png"))).toBe(true);

      // Place dotfiles, OS hidden files, template files, and custom .nuocad-ignore files in the directory.
      fs.mkdirSync(path.join(dirPath, ".git"), { recursive: true });
      fs.writeFileSync(path.join(dirPath, ".git", "HEAD"), "ref: refs/heads/main\n");
      fs.writeFileSync(path.join(dirPath, ".DS_Store"), "junk");
      fs.writeFileSync(path.join(dirPath, "desktop.ini"), "[.ShellClassInfo]\n");
      fs.writeFileSync(path.join(dirPath, "README.md"), "# Bracket\n");
      fs.writeFileSync(path.join(dirPath, NUOCAD_IGNORE_FILE), "*.stl\nexports/\n");
      fs.writeFileSync(path.join(dirPath, "bracket.stl"), "solid x\n");
      fs.mkdirSync(path.join(dirPath, "exports"), { recursive: true });
      fs.writeFileSync(path.join(dirPath, "exports", "out.step"), "ISO-10303-21;");

      const loaded = await backend.load(localLocator(dirPath, "directory"));
      expect(loaded.project.log).toBe(proj.log);
      expect(loaded.project.files.has("README.md")).toBe(false);
      expect(loaded.project.files.has("bracket.stl")).toBe(false);
      expect(loaded.project.files.has(".DS_Store")).toBe(false);
      expect(loaded.project.files.get(PREVIEW_FILE)).toEqual(SAMPLE_PNG);

      // Incremental save preserves foreign/ignored files and does not delete them.
      await backend.save(localLocator(dirPath, "directory"), loaded.project, { previous: savedDir });
      expect(fs.existsSync(path.join(dirPath, "README.md"))).toBe(true);
      expect(fs.existsSync(path.join(dirPath, "bracket.stl"))).toBe(true);
      expect(fs.existsSync(path.join(dirPath, ".git", "HEAD"))).toBe(true);

      // Fast preview works for both directory and zip.
      expect(await backend.readPreview(localLocator(dirPath, "directory"))).toEqual(SAMPLE_PNG);

      await backend.save(localLocator(zipPath, "zip"), proj);
      expect(await backend.readPreview(localLocator(zipPath, "zip"))).toEqual(SAMPLE_PNG);
      const loadedZip = await backend.load(localLocator(zipPath, "zip"));
      expect(loadedZip.project.log).toBe(proj.log);

      // list() discovers both directory and zip projects.
      const listed = await backend.list({ path: tmp });
      expect(listed.map((x) => `${x.name}:${x.encoding}`).sort()).toEqual(["bracket:directory", "bracket:zip"]);

      // Symlink escaping the project directory is refused on load.
      const outside = path.join(os.tmpdir(), `outside-${Date.now()}.txt`);
      fs.writeFileSync(outside, "secret");
      fs.symlinkSync(outside, path.join(dirPath, "leak.txt"));
      await expect(backend.load(localLocator(dirPath, "directory"))).rejects.toMatchObject({ code: "Forbidden" });
      fs.rmSync(outside, { force: true });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

function memoryOpfsDir(name = ""): OpfsDirHandle {
  const files = new Map<string, { bytes: Uint8Array; lastModified: number }>();
  const dirs = new Map<string, OpfsDirHandle>();
  const handle: OpfsDirHandle = {
    kind: "directory",
    name,
    async getDirectoryHandle(child, opts) {
      let d = dirs.get(child);
      if (!d) {
        if (!opts?.create) throw new Error(`NotFoundError: ${child}`);
        d = memoryOpfsDir(child);
        dirs.set(child, d);
      }
      return d;
    },
    async getFileHandle(child, opts) {
      if (!files.has(child)) {
        if (!opts?.create) throw new Error(`NotFoundError: ${child}`);
        files.set(child, { bytes: new Uint8Array(), lastModified: Date.now() });
      }
      const fh: OpfsFileHandle = {
        kind: "file",
        name: child,
        async getFile() {
          const entry = files.get(child)!;
          return {
            size: entry.bytes.length,
            lastModified: entry.lastModified,
            async arrayBuffer() {
              return entry.bytes.slice().buffer;
            },
          };
        },
        async createWritable() {
          const chunks: Uint8Array[] = [];
          return {
            async write(data) {
              chunks.push(new Uint8Array(data));
            },
            async close() {
              const total = chunks.reduce((s, c) => s + c.length, 0);
              const out = new Uint8Array(total);
              let at = 0;
              for (const c of chunks) (out.set(c, at), (at += c.length));
              files.set(child, { bytes: out, lastModified: Date.now() });
            },
          };
        },
      };
      return fh;
    },
    async removeEntry(child) {
      files.delete(child);
      dirs.delete(child);
    },
    async *entries() {
      for (const [k, d] of dirs) yield [k, d] as [string, OpfsDirHandle];
      for (const k of files.keys()) yield [k, await handle.getFileHandle(k)] as [string, OpfsFileHandle];
    },
  };
  return handle;
}

describe("OpfsBackend: Browser Workspace default (D4)", () => {

  it("saves, lists, fast-previews, loads, and deletes projects in Browser OPFS", async () => {
    const root = memoryOpfsDir("root");
    const opfs = new OpfsBackend(async () => root);
    const registry = new StorageRegistry();
    registry.register(opfs, { isDefault: true });
    expect(registry.defaultBackend()?.id).toBe("opfs");

    const proj = sampleProject(true);
    const dirLoc = opfsLocator("Wing Rib", "directory");
    const zipLoc = opfsLocator("Wing Spar", "zip");
    const saved = await registry.save(dirLoc, proj);
    await registry.save(zipLoc, proj);

    const list = await opfs.list();
    expect(list.map((i) => `${i.name}:${i.encoding}`).sort()).toEqual(["Wing Rib:directory", "Wing Spar:zip"]);
    expect(await registry.readPreview(dirLoc)).toEqual(SAMPLE_PNG);
    expect(await registry.readPreview(zipLoc)).toEqual(SAMPLE_PNG);

    const loaded = await registry.load(dirLoc);
    expect(loaded.project.log).toBe(proj.log);
    expect(diffEntries(saved.entryDigests, projectToEntries(loaded.project)).modified).toEqual([]);

    await opfs.delete(dirLoc);
    expect((await opfs.list()).map((i) => i.name)).toEqual(["Wing Spar"]);
  });
});

describe("LocalGitBackend: repo root, subdirectories, zip, history, template auto-ignore (D2, D3, D7)", () => {
  it("commits unpacked root & multi-project subdirectories, excludes sessions by default, and loads history", async () => {
    const repo = makeTempDir("nuocad-git-");
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "NuoCAD Test"], { cwd: repo });

      const git = new LocalGitBackend();
      const proj = sampleProject(true);

      // 1. Save at repo root with default template files (README.md, .gitignore, .gitattributes, .nuocad-ignore).
      const rootLoc = localGitLocator({ repoPath: repo, subpath: "", branch: "main" }, "directory", "my-part");
      const first = await git.initAndSave(rootLoc, proj, { description: "A test bracket" });
      expect(first.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(fs.existsSync(path.join(repo, "README.md"))).toBe(true);
      expect(fs.readFileSync(path.join(repo, "README.md"), "utf8")).toContain("![my-part preview](preview.png)");
      // Sessions excluded by default in Git (Decision D7).
      expect(fs.existsSync(path.join(repo, "sessions"))).toBe(false);

      // Loading from repo root auto-ignores README.md / dotfiles / template files.
      const loadedRoot = await git.load(rootLoc);
      expect(loadedRoot.project.log).toBe(proj.log);
      expect(loadedRoot.project.files.has("README.md")).toBe(false);

      // Unrelated dirty file is NOT staged or committed by NuoCAD.
      fs.writeFileSync(path.join(repo, "scratch.txt"), "do not commit me");
      const updated = { ...proj, manifest: { format: "nuocad-project/1", note: "rev2" } };
      const second = await git.save(rootLoc, updated, { previous: first, commitMessage: "Update manifest note" });
      expect(second.commitSha).not.toBe(first.commitSha);
      const committedFiles = execFileSync("git", ["show", "--name-only", "--format=", second.commitSha!], { cwd: repo, encoding: "utf8" });
      expect(committedFiles).not.toContain("scratch.txt");

      // Load historical first commit via loadAt.
      const hist = await git.history(rootLoc);
      expect(hist.length).toBeGreaterThanOrEqual(2);
      const old = await git.loadAt(rootLoc, first.commitSha!);
      expect(old.readOnly).toBe(true);
      expect(old.project.manifest["note"]).toBeUndefined();

      // Stale revisionToken raises Conflict.
      await expect(git.save(rootLoc, proj, { previous: first })).rejects.toMatchObject({ code: "Conflict" });

      // Multi-project repo: save subdirectory project and zip project in a fresh repo and list them.
      const multiRepo = makeTempDir("nuocad-git-multi-");
      try {
        execFileSync("git", ["init", "-b", "main"], { cwd: multiRepo });
        execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: multiRepo });
        execFileSync("git", ["config", "user.name", "NuoCAD Test"], { cwd: multiRepo });
        const subDirLoc = localGitLocator({ repoPath: multiRepo, subpath: "parts/rib", branch: "main" }, "directory");
        const subZipLoc = localGitLocator({ repoPath: multiRepo, subpath: "parts/spar.nuocad", branch: "main" }, "zip");
        await git.save(subDirLoc, proj, { commitMessage: "Add rib" });
        await git.save(subZipLoc, proj, { commitMessage: "Add spar" });
        const found = await git.list({ repoPath: multiRepo });
        expect(found.map((x) => `${x.name}:${x.encoding}`).sort()).toEqual(["rib:directory", "spar:zip"]);
        expect(await git.readPreview(subDirLoc)).toEqual(SAMPLE_PNG);
        expect(await git.readPreview(subZipLoc)).toEqual(SAMPLE_PNG);
      } finally {
        fs.rmSync(multiRepo, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("GitHubBackend: new repo with templates, root vs subdir discovery, atomic commits & blob dedup (D3)", () => {
  /** Minimal in-memory GitHub REST + Git Data API simulator. */
  function mockGitHubApi() {
    const blobs = new Map<string, Uint8Array>();
    const trees = new Map<string, Map<string, string>>(); // treeSha -> (path -> blobSha)
    const commits = new Map<string, { sha: string; treeSha: string; parents: string[]; message: string }>();
    const refs = new Map<string, string>(); // "owner/repo:branch" -> commitSha
    const repos = new Map<string, { owner: string; repo: string; private: boolean; defaultBranch: string; description: string }>();
    let seq = 1;
    let blobPostCount = 0;

    const seedRepo = (owner: string, repo: string, files: Record<string, Uint8Array>, branch = "main") => {
      repos.set(`${owner}/${repo}`, { owner, repo, private: false, defaultBranch: branch, description: "Mock repo" });
      const tree = new Map<string, string>();
      for (const [p, b] of Object.entries(files)) {
        const sha = gitBlobSha1(b);
        blobs.set(sha, b);
        tree.set(p, sha);
      }
      const treeSha = `tree_${seq++}`;
      trees.set(treeSha, tree);
      const commitSha = `commit_${seq++}`;
      commits.set(commitSha, { sha: commitSha, treeSha, parents: [], message: "seed" });
      refs.set(`${owner}/${repo}:${branch}`, commitSha);
      return commitSha;
    };

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

    const fetchFn = async (input: string | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      const p = url.pathname;
      const method = (init?.method ?? "GET").toUpperCase();

      if (p === "/user/repos" && method === "GET") {
        return json(
          [...repos.values()].map((r) => ({
            name: r.repo,
            full_name: `${r.owner}/${r.repo}`,
            description: r.description,
            private: r.private,
            default_branch: r.defaultBranch,
            updated_at: "2026-12-21T12:00:00Z",
            owner: { login: r.owner },
          })),
        );
      }
      if (p === "/user/repos" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { name: string; description?: string; private?: boolean };
        seedRepo("alice", body.name, { "README.md": new TextEncoder().encode("# init\n") }, "main");
        return json({ name: body.name, owner: { login: "alice" }, default_branch: "main" }, 201);
      }

      const m = /^\/repos\/([^/]+)\/([^/]+)(.*)$/.exec(p);
      if (!m) return json({ message: "not found" }, 404);
      const [, owner, repo, rest] = m;
      const key = `${owner}/${repo}`;
      const repoMeta = repos.get(key);
      if (!repoMeta) return json({ message: "Not Found" }, 404);

      if (rest === "" && method === "GET") {
        return json({ name: repo, default_branch: repoMeta.defaultBranch, owner: { login: owner } });
      }
      const refMatch = /^\/git\/ref\/heads\/(.+)$/.exec(rest!);
      if (refMatch && method === "GET") {
        const sha = refs.get(`${key}:${decodeURIComponent(refMatch[1]!)}`);
        return sha ? json({ object: { sha } }) : json({ message: "Not Found" }, 404);
      }
      const patchRef = /^\/git\/refs\/heads\/(.+)$/.exec(rest!);
      if (patchRef && method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { sha: string };
        refs.set(`${key}:${decodeURIComponent(patchRef[1]!)}`, body.sha);
        return json({ object: { sha: body.sha } });
      }
      const commitMatch = /^\/git\/commits\/(.+)$/.exec(rest!);
      if (commitMatch && method === "GET") {
        const c = commits.get(decodeURIComponent(commitMatch[1]!));
        return c ? json({ sha: c.sha, tree: { sha: c.treeSha } }) : json({ message: "Not Found" }, 404);
      }
      if (rest === "/git/commits" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { message: string; tree: string; parents: string[] };
        const sha = `commit_${seq++}`;
        commits.set(sha, { sha, treeSha: body.tree, parents: body.parents, message: body.message });
        return json({ sha }, 201);
      }
      const treeMatch = /^\/git\/trees\/(.+)$/.exec(rest!);
      if (treeMatch && method === "GET") {
        const refOrSha = decodeURIComponent(treeMatch[1]!);
        const commitSha = refs.get(`${key}:${refOrSha}`) ?? refOrSha;
        const treeSha = commits.get(commitSha)?.treeSha ?? refOrSha;
        const t = trees.get(treeSha);
        if (!t) return json({ message: "Not Found" }, 404);
        return json({
          tree: [...t.entries()].map(([pathStr, sha]) => ({ path: pathStr, mode: "100644", type: "blob", sha, size: blobs.get(sha)?.length ?? 0 })),
        });
      }
      if (rest === "/git/trees" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { base_tree?: string; tree: Array<{ path: string; sha: string | null }> };
        const next = new Map(body.base_tree ? trees.get(body.base_tree) ?? [] : []);
        for (const item of body.tree) {
          if (item.sha === null) next.delete(item.path);
          else next.set(item.path, item.sha);
        }
        const sha = `tree_${seq++}`;
        trees.set(sha, next);
        return json({ sha }, 201);
      }
      const blobMatch = /^\/git\/blobs\/(.+)$/.exec(rest!);
      if (blobMatch && method === "GET") {
        const b = blobs.get(decodeURIComponent(blobMatch[1]!));
        return b ? json({ content: bytesToBase64(b), encoding: "base64" }) : json({ message: "Not Found" }, 404);
      }
      if (rest === "/git/blobs" && method === "POST") {
        blobPostCount++;
        const body = JSON.parse(String(init?.body ?? "{}")) as { content: string };
        const b = base64ToBytes(body.content);
        const sha = gitBlobSha1(b);
        blobs.set(sha, b);
        return json({ sha }, 201);
      }
      return json({ message: `unhandled ${method} ${p}` }, 404);
    };

    return { fetchFn, seedRepo, getBlobPostCount: () => blobPostCount, getTree: (owner: string, repo: string, branch = "main") => {
      const c = commits.get(refs.get(`${owner}/${repo}:${branch}`)!)!;
      return trees.get(c.treeSha)!;
    } };
  }

  it("creates a repo with template files, skips unchanged blobs on re-save, and distinguishes root vs subdir repos", async () => {
    expect(parseGitHubRepoInput("alice/wing-rib")).toEqual({ owner: "alice", repo: "wing-rib" });
    expect(parseGitHubRepoInput("https://github.com/bob/parts.git")).toEqual({ owner: "bob", repo: "parts" });
    expect(parseGitHubRepoInput("invalid")).toBeNull();

    const api = mockGitHubApi();
    const gh = new GitHubBackend({ getToken: () => "ghp_test", fetch: api.fetchFn });
    const proj = sampleProject(true);

    // 1. Create a new repo with project at root + default template.
    const created = await gh.createRepoAndSave({ name: "servo-mount", description: "Mount", subpath: "", encoding: "directory" }, proj);
    expect(created.commitSha).toBeTruthy();
    const rootTree = api.getTree("alice", "servo-mount");
    expect(rootTree.has("README.md")).toBe(true);
    expect(rootTree.has(".gitignore")).toBe(true);
    expect(rootTree.has(".gitattributes")).toBe(true);
    expect(rootTree.has(NUOCAD_IGNORE_FILE)).toBe(true);
    expect(rootTree.has("manifest.json")).toBe(true);
    expect(rootTree.has("log.jsonl")).toBe(true);
    expect(rootTree.has("preview.png")).toBe(true);
    expect([...rootTree.keys()].some((k) => k.startsWith("sessions/"))).toBe(false);

    // Inspecting a root-project repo returns kind: "root" so Load opens directly.
    const inspectedRoot = await gh.inspectRepo({ owner: "alice", repo: "servo-mount" });
    expect(inspectedRoot.kind).toBe("root");
    expect(inspectedRoot.projects).toHaveLength(1);
    expect(await gh.readPreview(inspectedRoot.projects[0]!.locator)).toEqual(SAMPLE_PNG);

    // Loading from root auto-ignores README.md & dotfiles!
    const loaded = await gh.load(inspectedRoot.projects[0]!.locator);
    expect(loaded.project.log).toBe(proj.log);
    expect(loaded.project.files.has("README.md")).toBe(false);

    // Re-saving with only manifest changed uploads ONLY manifest.json (asset + log + preview deduplicated by SHA-1!).
    const postsBefore = api.getBlobPostCount();
    await gh.save(created.locator, { ...proj, manifest: { format: "nuocad-project/1", edited: true } }, { previous: created });
    expect(api.getBlobPostCount() - postsBefore).toBe(1);

    // 2. Inspecting a multi-project public repo returns kind: "multi" with subdirectories.
    const entriesA = projectToEntries(proj, undefined, { includeSessions: false });
    const multiFiles: Record<string, Uint8Array> = { "README.md": new TextEncoder().encode("# Multi\n") };
    for (const [k, v] of entriesA) {
      multiFiles[`parts/rib/${k}`] = v;
      multiFiles[`parts/spar/${k}`] = v;
    }
    api.seedRepo("otheruser", "public-aircraft", multiFiles);
    const inspectedMulti = await gh.inspectRepo({ owner: "otheruser", repo: "public-aircraft" });
    expect(inspectedMulti.kind).toBe("multi");
    expect(inspectedMulti.projects.map((p) => p.name)).toEqual(["parts/rib", "parts/spar"]);
    expect(await gh.readPreview(inspectedMulti.projects[0]!.locator)).toEqual(SAMPLE_PNG);

    // List authenticated user's repos.
    const myRepos = await gh.listUserRepos();
    expect(myRepos.some((r) => r.fullName === "alice/servo-mount")).toBe(true);
  });
});

describe("Cloud API backends (Dropbox, Google Drive, OneDrive, S3) as .nuocad zip (D4)", () => {
  it("DropboxBackend saves, lists, loads, and previews via direct HTTP API", async () => {
    const store = new Map<string, { bytes: Uint8Array; rev: string }>();
    const dbx = new DropboxBackend({
      getToken: () => "dbx_tok",
      fetch: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/2/files/upload")) {
          const arg = JSON.parse((init?.headers as Record<string, string>)["Dropbox-API-Arg"]!) as { path: string };
          const bytes = new Uint8Array(init?.body as Uint8Array);
          const rev = `rev_${store.size + 1}`;
          store.set(arg.path, { bytes, rev });
          return new Response(JSON.stringify({ rev }), { status: 200 });
        }
        if (url.endsWith("/2/files/list_folder")) {
          return new Response(
            JSON.stringify({
              entries: [...store.entries()].map(([p, v]) => ({
                ".tag": "file",
                name: p.slice(1),
                path_display: p,
                size: v.bytes.length,
                client_modified: "2026-12-21T12:00:00Z",
              })),
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/2/files/download")) {
          const arg = JSON.parse((init?.headers as Record<string, string>)["Dropbox-API-Arg"]!) as { path: string };
          const item = store.get(arg.path);
          if (!item) return new Response("not found", { status: 404 });
          return new Response(item.bytes as BodyInit, { status: 200, headers: { "dropbox-api-result": JSON.stringify({ rev: item.rev }) } });
        }
        return new Response("unhandled", { status: 404 });
      },
    });

    const proj = sampleProject(true);
    const loc = dropboxLocator("/wing.nuocad");
    const saved = await dbx.save(loc, proj);
    expect(saved.revisionToken).toBe("rev_1");
    expect((await dbx.list()).map((x) => x.name)).toEqual(["wing"]);
    expect(await dbx.readPreview(loc)).toEqual(SAMPLE_PNG);
    expect((await dbx.load(loc)).project.log).toBe(proj.log);
  });

  it("Dropbox and OneDrive refuse to put a new design over a file of its name, unless forced", async () => {
    const asked: string[] = [];
    const dbx = new DropboxBackend({
      getToken: () => "t",
      fetch: async (_u, init) => {
        const { mode } = JSON.parse((init?.headers as Record<string, string>)["Dropbox-API-Arg"]!) as { mode: string | { ".tag": string } };
        asked.push(typeof mode === "string" ? mode : mode[".tag"]);
        return mode === "add" ? new Response(JSON.stringify({ error_summary: "path/conflict/file/." }), { status: 409 }) : new Response(JSON.stringify({ rev: "r2" }), { status: 200 });
      },
    });
    const proj = sampleProject(true);
    await expect(dbx.save(dropboxLocator("/wing.nuocad"), proj)).rejects.toMatchObject({ code: "Conflict" });
    await dbx.save(dropboxLocator("/wing.nuocad"), proj, { previous: { revisionToken: "r1" } });
    await dbx.save(dropboxLocator("/wing.nuocad"), proj, { force: true });
    expect(asked).toEqual(["add", "update", "overwrite"]);

    const urls: string[] = [];
    const od = new OneDriveBackend({
      getToken: () => "t",
      fetch: async (u) => {
        urls.push(new URL(String(u)).search);
        return String(u).includes("conflictBehavior=fail") ? new Response(JSON.stringify({ error: { code: "nameAlreadyExists", message: "exists" } }), { status: 409 }) : new Response(JSON.stringify({ id: "1", name: "wing.nuocad", eTag: "e" }), { status: 200 });
      },
    });
    await expect(od.save(onedriveLocator("wing"), proj)).rejects.toMatchObject({ code: "Conflict" });
    await od.save(onedriveLocator("wing", "1"), proj, { previous: { revisionToken: "e" } });
    await od.save(onedriveLocator("wing"), proj, { force: true });
    expect(urls).toEqual(["?@microsoft.graph.conflictBehavior=fail", "", ""]);
  });

  it("GoogleDriveBackend saves/lists/loads/previews via REST v3", async () => {
    const files = new Map<string, { id: string; name: string; bytes: Uint8Array; version: string }>();
    const gdrive = new GoogleDriveBackend({
      getToken: () => "g_tok",
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.pathname.endsWith("/files") && method === "POST") {
          const raw = String(init?.body ?? "");
          const b64 = raw.split("Content-Transfer-Encoding: base64\r\n\r\n")[1]!.split("\r\n--")[0]!;
          const id = `gd_${files.size + 1}`;
          files.set(id, { id, name: "bracket.nuocad", bytes: base64ToBytes(b64), version: "1" });
          return new Response(JSON.stringify({ id, name: "bracket.nuocad", version: "1" }), { status: 200 });
        }
        if (url.pathname.endsWith("/files") && method === "GET") {
          return new Response(
            JSON.stringify({ files: [...files.values()].map((f) => ({ id: f.id, name: f.name, size: String(f.bytes.length), modifiedTime: "2026-12-21T12:00:00Z" })) }),
            { status: 200 },
          );
        }
        const m = /\/files\/([^/?]+)$/.exec(url.pathname);
        if (m && method === "GET") {
          const f = files.get(m[1]!);
          if (!f) return new Response("not found", { status: 404 });
          if (url.searchParams.get("alt") === "media") return new Response(f.bytes as BodyInit, { status: 200 });
          return new Response(JSON.stringify({ id: f.id, name: f.name, version: f.version, size: String(f.bytes.length) }), { status: 200 });
        }
        return new Response("unhandled", { status: 404 });
      },
    });

    const proj = sampleProject(true);
    const saved = await gdrive.save(gdriveLocator({ name: "bracket" }), proj);
    expect((await gdrive.list()).map((x) => x.name)).toEqual(["bracket"]);
    expect(await gdrive.readPreview(saved.locator)).toEqual(SAMPLE_PNG);
    expect((await gdrive.load(saved.locator)).project.log).toBe(proj.log);
  });

  // Drive raises `version` for changes to a file's details too, its own included.
  it("GoogleDriveBackend reports a conflict for changed contents, not for a new version number", async () => {
    let head = "rev1", version = 1;
    const gdrive = new GoogleDriveBackend({ getToken: () => "g_tok", fetch: async (_u, init) => {
      if (init?.method === "PATCH") head = "rev2";
      return new Response(JSON.stringify({ id: "g1", name: "bracket.nuocad", version: String(version++), headRevisionId: head, md5Checksum: "m", modifiedTime: `2026-12-21T12:00:0${version}Z` }), { status: 200 });
    } });
    const loc = gdriveLocator({ name: "bracket", fileId: "g1" });
    const saved = await gdrive.save(loc, sampleProject(true), { previous: { revisionToken: "rev1" } });
    expect(saved.revisionToken).toBe("rev2");
    await gdrive.save(loc, sampleProject(true), { previous: saved });
    head = "someone else's";
    await expect(gdrive.save(loc, sampleProject(true), { previous: saved })).rejects.toMatchObject({ code: "Conflict" });
  });

  it("OneDriveBackend saves, lists, loads, and previews via Microsoft Graph API", async () => {
    const items = new Map<string, { id: string; name: string; bytes: Uint8Array; eTag: string }>();
    const od = new OneDriveBackend({
      getToken: () => "ms_tok",
      fetch: async (input, init) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "PUT" && url.includes("/content")) {
          const bytes = new Uint8Array(init?.body as Uint8Array);
          const item = { id: "od_1", name: "rib.nuocad", bytes, eTag: '"etag1"' };
          items.set(item.id, item);
          return new Response(JSON.stringify({ id: item.id, name: item.name, eTag: item.eTag }), { status: 200 });
        }
        if (url.endsWith("/children")) {
          return new Response(
            JSON.stringify({ value: [...items.values()].map((i) => ({ id: i.id, name: i.name, file: {}, size: i.bytes.length, lastModifiedDateTime: "2026-12-21T12:00:00Z" })) }),
            { status: 200 },
          );
        }
        if (url.endsWith("/content")) {
          return new Response(items.get("od_1")!.bytes as BodyInit, { status: 200 });
        }
        if (url.includes("/items/od_1") || url.includes(":/rib.nuocad:")) {
          const i = items.get("od_1")!;
          return new Response(JSON.stringify({ id: i.id, name: i.name, eTag: i.eTag, size: i.bytes.length }), { status: 200 });
        }
        return new Response("unhandled", { status: 404 });
      },
    });

    const proj = sampleProject(true);
    const saved = await od.save(onedriveLocator("rib.nuocad"), proj);
    expect(saved.revisionToken).toBe('"etag1"');
    expect((await od.list()).map((x) => x.name)).toEqual(["rib"]);
    expect(await od.readPreview(saved.locator)).toEqual(SAMPLE_PNG);
    expect((await od.load(saved.locator)).project.log).toBe(proj.log);
  });

  it("S3Backend signs requests with SigV4, parses ListObjectsV2 XML, and round-trips .nuocad zips", async () => {
    const cfg = {
      endpoint: "https://s3.example.test",
      bucket: "cad-bucket",
      region: "auto",
      accessKeyId: "AKIAEXAMPLE",
      secretAccessKey: "secret-example-key",
    };
    const signed = await signS3Request("GET", new URL("https://s3.example.test/cad-bucket?list-type=2"), new Uint8Array(), cfg, new Date("2026-12-21T12:00:00Z"));
    expect(signed["Authorization"]).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261221\/auto\/s3\/aws4_request/);

    const xml = `<ListBucketResult><Contents><Key>parts/plate.nuocad</Key><LastModified>2026-12-21T12:00:00Z</LastModified><Size>1234</Size></Contents></ListBucketResult>`;
    expect(parseListObjectsXml(xml)).toEqual([{ key: "parts/plate.nuocad", lastModified: "2026-12-21T12:00:00Z", size: 1234 }]);

    const objects = new Map<string, { bytes: Uint8Array; etag: string }>();
    const s3 = new S3Backend({
      getConfig: () => cfg,
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.searchParams.get("list-type") === "2") {
          const body = [...objects.entries()]
            .map(([k, v]) => `<Contents><Key>${k}</Key><LastModified>2026-12-21T12:00:00Z</LastModified><Size>${v.bytes.length}</Size></Contents>`)
            .join("");
          return new Response(`<ListBucketResult>${body}</ListBucketResult>`, { status: 200 });
        }
        const key = url.pathname.replace(/^\/cad-bucket\//, "");
        if (method === "PUT") {
          const bytes = new Uint8Array(init?.body as Uint8Array);
          objects.set(key, { bytes, etag: '"s3-etag-1"' });
          return new Response(null, { status: 200, headers: { etag: '"s3-etag-1"' } });
        }
        if (method === "GET") {
          const obj = objects.get(key);
          if (!obj) return new Response("NoSuchKey", { status: 404 });
          return new Response(obj.bytes as BodyInit, { status: 200, headers: { etag: obj.etag } });
        }
        return new Response("unhandled", { status: 404 });
      },
    });

    const proj = sampleProject(true);
    const loc = s3Locator("parts/plate.nuocad", cfg.bucket);
    const saved = await s3.save(loc, proj);
    expect(saved.revisionToken).toBe('"s3-etag-1"');
    expect((await s3.list()).map((x) => x.name)).toEqual(["plate"]);
    expect(await s3.readPreview(loc)).toEqual(SAMPLE_PNG);
    expect((await s3.load(loc)).project.log).toBe(proj.log);
  });
});

describe("MCP nodeFileHandlers unpacked directory support", () => {
  it("saves with format: directory and opens unpacked project directories", async () => {
    const tmp = makeTempDir("nuocad-mcp-dir-");
    try {
      const rt = new CadRuntime(kernel, solver);
      box(rt.ops);
      const handlers = nodeFileHandlers({ root: tmp });
      const ctx = toolContext(rt);

      const saved = await handlers["file.save"]!({ path: "my-box", format: "directory" }, ctx);
      expect(saved.error).toBeUndefined();
      expect(saved.structured).toMatchObject({ path: "my-box", format: "directory", revision: 4 });
      expect(fs.existsSync(path.join(tmp, "my-box", "manifest.json"))).toBe(true);
      expect(fs.existsSync(path.join(tmp, "my-box", "log.jsonl"))).toBe(true);

      // Add a dotfile and README.md that must be ignored on doc.open.
      fs.writeFileSync(path.join(tmp, "my-box", ".DS_Store"), "x");
      fs.writeFileSync(path.join(tmp, "my-box", "README.md"), "# Box\n");

      const rt2 = new CadRuntime(kernel, solver);
      const opened = await handlers["doc.open"]!({ path: "my-box" }, toolContext(rt2));
      expect(opened.error).toBeUndefined();
      expect(opened.structured).toMatchObject({ path: "my-box", revision: 4 });
      expect(rt2.ops.getState().bodies.map((b) => b.name)).toEqual(["Box"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("max PNG compression for preview.png and screenshots outside zip", () => {
  /** Builds a smooth 64×40 gradient RGBA image (representative of a shaded CAD viewport render). */
  function gradientRgba(w: number, h: number, translucent = false): Uint8Array {
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        rgba[o] = (x * 4 + y) & 255;
        rgba[o + 1] = (y * 6 + x) & 255;
        rgba[o + 2] = ((x + y) * 3) & 255;
        rgba[o + 3] = translucent ? (x % 2 === 0 ? 255 : 180) : 255;
      }
    }
    return rgba;
  }

  it("encodeMaxPng beats unfiltered encodePng and decodes pixel-identically for opaque RGB and translucent RGBA", () => {
    const opaqueRgba = gradientRgba(64, 40, false);
    const plain = encodePng(opaqueRgba, 64, 40);
    const max = encodeMaxPng(opaqueRgba, 64, 40);
    expect(max.length).toBeLessThan(plain.length);
    // Color type byte in IHDR (offset 8 + 4 + 4 + 9 = 25): 2 = RGB when opaque.
    expect(max[25]).toBe(2);
    expect(decodePng(max)).toEqual({ width: 64, height: 40, rgba: opaqueRgba });

    const alphaRgba = gradientRgba(64, 40, true);
    const maxAlpha = encodeMaxPng(alphaRgba, 64, 40);
    expect(maxAlpha[25]).toBe(6); // RGBA preserved when translucent
    expect(decodePng(maxAlpha)).toEqual({ width: 64, height: 40, rgba: alphaRgba });
  });

  it("recompressPngMax shrinks PNGs, preserves pixels, and leaves non-PNG bytes untouched", () => {
    const rgba = gradientRgba(64, 40, false);
    const plain = encodePng(rgba, 64, 40);
    const shrunk = recompressPngMax(plain);
    expect(shrunk.length).toBeLessThan(plain.length);
    expect(decodePng(shrunk)).toEqual({ width: 64, height: 40, rgba });
    // Calling again is idempotent (never grows).
    expect(recompressPngMax(shrunk).length).toBe(shrunk.length);
    // Non-PNG / synthetic bytes pass through unchanged.
    const raw = new Uint8Array([1, 2, 3, 4]);
    expect(recompressPngMax(raw)).toBe(raw);
  });

  it("applies max PNG compression to preview.png and screenshots when saving outside a zip", async () => {
    const rgba = gradientRgba(64, 40, false);
    const plain = encodePng(rgba, 64, 40);
    const max = encodeMaxPng(rgba, 64, 40);
    expect(max.length).toBeLessThan(plain.length);

    // 1. addScreenshot max-compresses PNG bytes before hashing `assets/<sha256>.png`.
    const base = sampleProject(false);
    const added = addScreenshot(base, {
      id: "shot_grad",
      bytes: plain,
      mime: "image/png",
      width: 64,
      height: 40,
      rev: 4,
      source: "viewport",
      setAsPreview: true,
    });
    if (!added.ok) throw new Error(added.what);
    expect(added.project.files.get(added.screenshot.asset)!.length).toBe(max.length);
    expect(previewOf(added.project)!.length).toBe(max.length);

    // 2. Saving a project with an unoptimized preview.png to a local directory writes max-compressed preview.png.
    const tmp = makeTempDir("nuocad-maxpng-");
    try {
      const backend = new LocalFsBackend({ root: tmp });
      const dir = path.join(tmp, "proj");
      const files = new Map(base.files);
      files.set(PREVIEW_FILE, plain);
      await backend.save(localLocator(dir, "directory"), { ...base, files });
      const writtenPreview = new Uint8Array(fs.readFileSync(path.join(dir, PREVIEW_FILE)));
      expect(writtenPreview.length).toBe(max.length);
      expect(decodePng(writtenPreview)).toEqual({ width: 64, height: 40, rgba });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("StorageError type", () => {
  it("carries code and optional remoteRevision", () => {
    const err = new StorageError("Conflict", "branch moved", { remoteRevision: "abc123" });
    expect(err.code).toBe("Conflict");
    expect(err.remoteRevision).toBe("abc123");
    expect(entryDigests(new Map([["a", new Uint8Array([1])]])).size).toBe(1);
    expect(newProject("").manifest).toEqual({ format: "nuocad-project/1" });
  });
});

describe("Code-review regression suite: ignore escapes, confinement, concurrency, Git/GitHub, MCP & CLI", () => {
  it("supports escaped \\#, \\!, and trailing \\  patterns in .nuocad-ignore", () => {
    const matcher = createIgnoreMatcher({
      ignoreFileText: "\\#notes.txt\n\\!important.txt\ntrailing\\ \n",
    });
    expect(matcher.ignores("#notes.txt")).toBe(true);
    expect(matcher.ignores("!important.txt")).toBe(true);
    expect(matcher.ignores("trailing ")).toBe(true);
    expect(matcher.ignores("trailing")).toBe(false);
    expect(matcher.ignores("log.jsonl")).toBe(false);
  });

  it("LocalFsBackend guards symlink cycles, intermediate symlink write escapes, stale cleanup, and Conflict", async () => {
    const tmp = makeTempDir("nuocad-localfs-reg-");
    const outside = makeTempDir("nuocad-outside-");
    try {
      const backend = new LocalFsBackend({ root: tmp });
      const dir = path.join(tmp, "part");
      const loc = localLocator(dir, "directory");
      const p1 = sampleProject(true);
      const saved = await backend.save(loc, p1);

      // 1. Symlink cycle inside project directory is refused cleanly (no infinite recursion).
      fs.symlinkSync(dir, path.join(dir, "loop"));
      await expect(backend.load(loc)).rejects.toMatchObject({ code: "BadFormat" });
      fs.unlinkSync(path.join(dir, "loop"));

      // 2. Stale managed project file is cleaned up even when `previous` is omitted, while unrelated user files and ignored files stay.
      fs.writeFileSync(path.join(dir, "evidence.jsonl"), '{"id":"old"}\n');
      fs.writeFileSync(path.join(dir, "notes.txt"), "user notes must not be deleted");
      fs.writeFileSync(path.join(dir, "README.md"), "# Keep me\n");
      fs.writeFileSync(path.join(dir, ".DS_Store"), "keep");
      await backend.save(loc, p1);
      expect(fs.existsSync(path.join(dir, "evidence.jsonl"))).toBe(false);
      expect(fs.existsSync(path.join(dir, "notes.txt"))).toBe(true);
      expect(fs.existsSync(path.join(dir, "README.md"))).toBe(true);
      expect(fs.existsSync(path.join(dir, ".DS_Store"))).toBe(true);

      // 3. Optimistic concurrency: stale revisionToken throws Conflict; force: true succeeds.
      fs.writeFileSync(path.join(dir, "log.jsonl"), p1.log + "\n");
      await expect(
        backend.save(loc, p1, { previous: { revisionToken: "stale:0", entryDigests: saved.entryDigests } }),
      ).rejects.toMatchObject({ code: "Conflict" });
      const forced = await backend.save(loc, p1, { previous: { revisionToken: "stale:0" }, force: true });
      expect(forced.revisionToken).toBeDefined();

      // 4. Intermediate symlink directory pointing outside project root is refused on write.
      const dir2 = path.join(tmp, "escaped");
      fs.mkdirSync(dir2);
      fs.symlinkSync(outside, path.join(dir2, "assets"));
      const withAsset: Project = {
        ...p1,
        files: new Map([...p1.files, ["assets/" + "a".repeat(64) + ".png", SAMPLE_PNG]]),
      };
      await expect(backend.save(localLocator(dir2, "directory"), withAsset)).rejects.toMatchObject({ code: "Forbidden" });
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("OpfsBackend preserves .nuocad-suffixed dir keys, checks Conflict, and cleans stale files without previous", async () => {
    const fakeRoot = memoryOpfsDir();
    const opfs = new OpfsBackend(() => Promise.resolve(fakeRoot));
    const proj = sampleProject(true);
    const dirLoc = opfsLocator("widget.nuocad", "directory");
    const saved = await opfs.save(dirLoc, proj);
    const listed = await opfs.list();
    const found = listed.find((x) => x.encoding === "directory");
    expect(found).toBeDefined();
    // Loading the locator returned by list() succeeds verbatim.
    const reloaded = await opfs.load(found!.locator);
    expect(reloaded.project.log).toBe(proj.log);

    // Optimistic concurrency check on OPFS.
    await expect(opfs.save(dirLoc, proj, { previous: { revisionToken: "wrong-token" } })).rejects.toMatchObject({ code: "Conflict" });
    await opfs.save(dirLoc, proj, { previous: { revisionToken: "wrong-token" }, force: true });

    // Stale managed file cleanup without previous.entryDigests (while unrelated user files are preserved).
    const extraFiles = new Map(proj.files);
    extraFiles.set("evidence.jsonl", new TextEncoder().encode('{"id":"old"}\n'));
    extraFiles.set("notes.txt", new TextEncoder().encode("keep me"));
    await opfs.save(dirLoc, { ...proj, files: extraFiles });
    expect((await opfs.load(dirLoc)).project.files.has("evidence.jsonl")).toBe(true);
    await opfs.save(dirLoc, proj); // no previous passed
    const afterPrune = await opfs.load(dirLoc);
    expect(afterPrune.project.files.has("evidence.jsonl")).toBe(false);
    expect(afterPrune.project.files.has("notes.txt")).toBe(true);
    expect(saved.revisionToken).toBeDefined();
  });

  it("LocalGitBackend ignores unrelated staged files, force-adds opt-in sessions, checks branch, and loads non-ASCII subpaths", async () => {
    const repo = makeTempDir("nuocad-git-reg-");
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repo });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
      execFileSync("git", ["config", "user.name", "NuoCAD Test"], { cwd: repo });

      const git = new LocalGitBackend();
      const rootInit = localGitLocator({ repoPath: repo, subpath: "", branch: "main" }, "directory", "GitReg");
      await git.initAndSave(rootInit, sampleProject(false));

      // Stage an unrelated file before saving; it must not leak into the NuoCAD commit.
      fs.writeFileSync(path.join(repo, "unrelated.txt"), "staged before save\n");
      execFileSync("git", ["add", "unrelated.txt"], { cwd: repo });

      const base = sampleProject(true);
      const files = new Map(base.files);
      files.set("sessions/demo.jsonl", new TextEncoder().encode('{"kind":"session"}\n'));
      const proj: Project = { ...base, files };
      const loc = localGitLocator({ repoPath: repo, subpath: "parts/über-box", branch: "main" }, "directory", "Über Box");

      // Wrong branch requested must throw Conflict.
      const wrongBranchLoc = localGitLocator({ repoPath: repo, subpath: "parts/über-box", branch: "other-branch" }, "directory");
      await expect(git.save(wrongBranchLoc, proj)).rejects.toMatchObject({ code: "Conflict" });

      // Save with includeSessions: true (must force-add past .gitignore's `sessions/`).
      const s1 = await git.save(loc, proj, { commitMessage: "Add über-box with sessions", includeSessions: true });
      expect(s1.commitSha).toBeTruthy();

      // Verify `unrelated.txt` was NOT committed and stays staged, while `sessions/demo.jsonl` WAS committed.
      const committedFiles = execFileSync("git", ["-c", "core.quotepath=false", "show", "--pretty=", "--name-only", s1.commitSha!], {
        cwd: repo,
        encoding: "utf8",
      })
        .trim()
        .split("\n");
      expect(committedFiles).not.toContain("unrelated.txt");
      expect(committedFiles).toContain("parts/über-box/sessions/demo.jsonl");

      // loadAt works cleanly with subpath and non-ASCII directory name.
      const atCommit = await git.loadAt(loc, s1.commitSha!);
      expect(atCommit.project.log).toBe(proj.log);
      expect(atCommit.project.files.has("sessions/demo.jsonl")).toBe(true);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("GitHubBackend respects useDefaultTemplate: false and retries auto_init ref races", async () => {
    let refAttempts = 0;
    const committedPaths: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.pathname === "/user/repos") {
        return new Response(
          JSON.stringify({ name: "bare-cad", full_name: "alice/bare-cad", default_branch: "main", private: false, owner: { login: "alice" } }),
          { status: 201 },
        );
      }
      if (method === "GET" && url.pathname === "/repos/alice/bare-cad/git/ref/heads/main") {
        refAttempts++;
        if (refAttempts < 2) return new Response(JSON.stringify({ message: "Git Repository is empty." }), { status: 409 });
        return new Response(JSON.stringify({ object: { sha: "init_sha" } }), { status: 200 });
      }
      if (method === "GET" && url.pathname === "/repos/alice/bare-cad/git/commits/init_sha") {
        return new Response(JSON.stringify({ tree: { sha: "init_tree" } }), { status: 200 });
      }
      if (method === "GET" && url.pathname === "/repos/alice/bare-cad/git/trees/init_tree") {
        return new Response(JSON.stringify({ sha: "init_tree", tree: [], truncated: false }), { status: 200 });
      }
      if (method === "POST" && url.pathname === "/repos/alice/bare-cad/git/blobs") {
        return new Response(JSON.stringify({ sha: "blob_sha" }), { status: 201 });
      }
      if (method === "POST" && url.pathname === "/repos/alice/bare-cad/git/trees") {
        const body = JSON.parse(String(init?.body)) as { tree: { path: string }[] };
        committedPaths.push(...body.tree.map((t) => t.path));
        return new Response(JSON.stringify({ sha: "new_tree" }), { status: 201 });
      }
      if (method === "POST" && url.pathname === "/repos/alice/bare-cad/git/commits") {
        return new Response(JSON.stringify({ sha: "commit_1" }), { status: 201 });
      }
      if (method === "PATCH" && url.pathname === "/repos/alice/bare-cad/git/refs/heads/main") {
        return new Response(JSON.stringify({ object: { sha: "commit_1" } }), { status: 200 });
      }
      return new Response("unhandled", { status: 404 });
    };
    const gh = new GitHubBackend({ getToken: () => "tok", fetch: mockFetch });
    const res = await gh.createRepoAndSave({ name: "bare-cad", subpath: "", useDefaultTemplate: false }, sampleProject(true));
    expect(res.commitSha).toBe("commit_1");
    expect(refAttempts).toBe(2);
    expect(committedPaths).not.toContain("README.md");
    expect(committedPaths).not.toContain(".gitignore");
    expect(committedPaths).not.toContain(".gitattributes");
    expect(committedPaths).not.toContain(".nuocad-ignore");
    expect(committedPaths).toContain("manifest.json");
    expect(committedPaths).toContain("log.jsonl");
  });

  it("ZIP cloud backends advertise canFastPreview: false", () => {
    expect(new DropboxBackend({ getToken: () => "t" }).capabilities.canFastPreview).toBe(false);
    expect(new GoogleDriveBackend({ getToken: () => "t" }).capabilities.canFastPreview).toBe(false);
    expect(new OneDriveBackend({ getToken: () => "t" }).capabilities.canFastPreview).toBe(false);
    expect(
      new S3Backend({
        getConfig: () => ({ endpoint: "https://s3.test", bucket: "b", region: "auto", accessKeyId: "k", secretAccessKey: "s" }),
      }).capabilities.canFastPreview,
    ).toBe(false);
  });

  it("MCP nodeFileHandlers confines before stat, handles .nuocad/ dirs, auto-renders preview.png, and scripts/project.ts checks dirs", async () => {
    const tmp = makeTempDir("nuocad-mcp-reg-");
    const outside = makeTempDir("nuocad-mcp-outside-");
    try {
      const rt = new CadRuntime(kernel, solver);
      box(rt.ops);
      const handlers = nodeFileHandlers({ root: tmp });
      const ctx = toolContext(rt);

      // 1. Confinement runs before statSync (outside directory returns BadParams "outside").
      const escaped = await handlers["file.save"]!({ path: path.relative(tmp, outside) }, ctx);
      expect(escaped.error).toMatchObject({ code: "BadParams", what: expect.stringContaining("outside") });

      // 2. Existing `.nuocad/` directory saves as directory when format is omitted, and refuses explicit format: "zip".
      const dotNuocadDir = path.join(tmp, "bundle.nuocad");
      fs.mkdirSync(dotNuocadDir);
      const refusedZip = await handlers["file.save"]!({ path: "bundle.nuocad", format: "zip" }, ctx);
      expect(refusedZip.error).toMatchObject({ code: "BadParams" });

      const savedDir = await handlers["file.save"]!({ path: "bundle.nuocad" }, ctx);
      expect(savedDir.error).toBeUndefined();
      expect(savedDir.structured).toMatchObject({ path: "bundle.nuocad", format: "directory", revision: 4 });
      // 3. Headless save auto-generated preview.png for a design with a solid body.
      const previewPath = path.join(dotNuocadDir, PREVIEW_FILE);
      expect(fs.existsSync(previewPath)).toBe(true);
      const previewBytes = new Uint8Array(fs.readFileSync(previewPath));
      expect(previewBytes.slice(0, 4)).toEqual(new Uint8Array([137, 80, 78, 71]));
      expect(decodePng(previewBytes).width).toBe(640);

      // 4. `scripts/project.ts check <unpacked-dir>` reads the unpacked project directory cleanly.
      const out = execFileSync("bun", ["scripts/project.ts", "check", dotNuocadDir], {
        cwd: path.resolve(import.meta.dirname, ".."),
        encoding: "utf8",
      });
      expect(out).toContain("schema 1");
      expect(out).toContain("4 entries");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  // Value: protects=StorageRegistry routing/default/unregister and http.ts status/abort/cloud Conflict error mapping;
  // fails_when=unknown backends do not throw NotFound, HTTP 401/403/404/409/412/413/500 map to wrong codes, or cloud 409/412 conflicts fail silently;
  // why_new=Step 7 coverage audit flagged StorageRegistry (★) and http.ts/cloud conflict paths ([GAP]); seam=none; no_claim=live cloud API responses (mocked fetch).
  it("StorageRegistry manages defaults/errors and http.ts + cloud backends map abort, status, and Conflict errors", async () => {
    const reg = new StorageRegistry();
    expect(() => reg.require("missing")).toThrow(StorageError);
    expect(() => reg.setDefault("missing")).toThrow(StorageError);

    const a = new OpfsBackend(async () => memoryOpfsDir("a"));
    const b = new DropboxBackend({ getToken: () => "tok" });
    reg.register(a, { isDefault: true });
    reg.register(b);
    expect(reg.defaultBackend()?.id).toBe("opfs");
    reg.setDefault("dropbox");
    expect(reg.defaultBackend()?.id).toBe("dropbox");
    reg.unregister("dropbox");
    expect(reg.get("dropbox")).toBeUndefined();
    expect(reg.defaultBackend()?.id).toBe("opfs");

    // httpStatusToCode & throwHttpError & safeFetch (abort + network error)
    expect(httpStatusToCode(401)).toBe("Unauthorized");
    expect(httpStatusToCode(403)).toBe("Forbidden");
    expect(httpStatusToCode(404)).toBe("NotFound");
    expect(httpStatusToCode(409)).toBe("Conflict");
    expect(httpStatusToCode(412)).toBe("Conflict");
    expect(httpStatusToCode(413)).toBe("TooLarge");
    expect(httpStatusToCode(503)).toBe("Network");

    await expect(
      throwHttpError(new Response(JSON.stringify({ error_summary: "path/conflict/file/.." }), { status: 409 }), "dropbox"),
    ).rejects.toMatchObject({ code: "Conflict", message: expect.stringContaining("path/conflict/file/..") });

    await expect(
      safeFetch(async () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      }, "https://api.example.com"),
    ).rejects.toMatchObject({ code: "Cancelled" });

    await expect(
      safeFetch(async () => {
        throw new Error("ECONNRESET");
      }, "https://api.example.com"),
    ).rejects.toMatchObject({ code: "Network" });

    // Dropbox 409 Conflict, OneDrive 412 Conflict, and S3 412 Conflict on stale revisionToken
    const proj = sampleProject(false);
    const dbxConflict = new DropboxBackend({
      getToken: () => "tok",
      fetch: async () => new Response(JSON.stringify({ error_summary: "path/conflict/file" }), { status: 409 }),
    });
    await expect(
      dbxConflict.save(dropboxLocator("/part.nuocad"), proj, { previous: { revisionToken: "rev_old" } }),
    ).rejects.toMatchObject({ code: "Conflict" });

    const odConflict = new OneDriveBackend({
      getToken: () => "tok",
      fetch: async () => new Response(JSON.stringify({ error: { message: "ETag mismatch" } }), { status: 412 }),
    });
    await expect(
      odConflict.save(onedriveLocator("part.nuocad"), proj, { previous: { revisionToken: '"old-etag"' } }),
    ).rejects.toMatchObject({ code: "Conflict" });

    const s3Conflict = new S3Backend({
      getConfig: () => ({ endpoint: "https://s3.example.com", bucket: "b", region: "auto", accessKeyId: "k", secretAccessKey: "s" }),
      fetch: async () => new Response("<Error><Code>PreconditionFailed</Code></Error>", { status: 412 }),
    });
    await expect(
      s3Conflict.save(s3Locator("part.nuocad", "b"), proj, { previous: { revisionToken: '"old-etag"' } }),
    ).rejects.toMatchObject({ code: "Conflict" });
  });

  // Value: protects=nuocad-mcp CLI rejects an invalid unpacked project directory with exit code 1 and structured error;
  // fails_when=src/mcp/cli.ts crashes with EISDIR or exits 0 when given a directory missing manifest.json/log.jsonl;
  // why_new=Step 7 coverage audit flagged src/mcp/cli.ts unpacked directory startup ([GAP]); seam=none; no_claim=stdio transport startup after load (covered in tests/mcp-extensions.test.ts).
  it("nuocad-mcp CLI handles unpacked directory validation errors cleanly with exit code 1", async () => {
    const tmp = makeTempDir("nuocad-cli-dir-");
    const chunks: string[] = [];
    const origWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      const code = await mcpCliMain([tmp, "--headless"]);
      expect(code).toBe(1);
      expect(chunks.join("")).toContain("BadFormat");
    } finally {
      process.stderr.write = origWrite;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("hardens symlink confinement, git flag injection, ignore regex safety, screenshots asset validation, GitHub slashed branches, Dropbox 409, and S3 XML", async () => {
    const tmp = makeTempDir("nuocad-sec-");
    const outside = makeTempDir("nuocad-sec-out-");
    try {
      // 1. MCP file.save refuses leaf symlink directory pointing outside root.
      fs.symlinkSync(outside, path.join(tmp, "linkdir"));
      const rt = new CadRuntime(kernel, solver);
      box(rt.ops);
      const handlers = nodeFileHandlers({ root: tmp });
      const ctx = toolContext(rt);
      const escapedLink = await handlers["file.save"]!({ path: "linkdir", format: "directory" }, ctx);
      expect(escapedLink.error).toMatchObject({ code: "BadParams" });
      expect(fs.readdirSync(outside)).toEqual([]);

      // 2. LocalFsBackend refuses symlink escape on readSibling, readPreview, and broken symlink write.
      const backend = new LocalFsBackend({ root: tmp });
      const secretFile = path.join(outside, "secret.txt");
      fs.writeFileSync(secretFile, "top-secret");
      const projDir = path.join(tmp, "proj");
      await backend.save(localLocator(projDir, "directory"), sampleProject(true));
      fs.symlinkSync(secretFile, path.join(tmp, "escape.stl"));
      await expect(backend.readSibling(localLocator(projDir, "directory"), "escape.stl")).rejects.toMatchObject({ code: "Forbidden" });
      fs.rmSync(path.join(projDir, PREVIEW_FILE));
      fs.symlinkSync(secretFile, path.join(projDir, PREVIEW_FILE));
      expect(await backend.readPreview(localLocator(projDir, "directory"))).toBeNull();
      fs.symlinkSync(path.join(outside, "nonexistent"), path.join(tmp, "broken-dir"));
      await expect(backend.save(localLocator(path.join(tmp, "broken-dir"), "directory"), sampleProject(false))).rejects.toMatchObject({
        code: "Forbidden",
      });

      // 3. LocalGitBackend rejects leading-dash flag injection, .git/.GIT subpaths, and symlinks into .git.
      const git = new LocalGitBackend();
      await expect(git.createBranch({ repoPath: tmp }, "--evil", "main")).rejects.toMatchObject({ code: "BadFormat" });
      await expect(git.push(tmp, "--upload-pack=id", "main")).rejects.toMatchObject({ code: "BadFormat" });
      await expect(git.pull(tmp, "origin", "--evil")).rejects.toMatchObject({ code: "BadFormat" });
      await expect(
        git.loadAt(localGitLocator({ repoPath: tmp, subpath: "" }, "directory"), "--exec=id"),
      ).rejects.toMatchObject({ code: "BadFormat" });
      await expect(
        git.load(localGitLocator({ repoPath: tmp, subpath: ".git/hooks" }, "directory")),
      ).rejects.toMatchObject({ code: "BadFormat" });
      await expect(
        git.load(localGitLocator({ repoPath: tmp, subpath: ".GIT/hooks/pre-commit" }, "zip")),
      ).rejects.toMatchObject({ code: "BadFormat" });
      const gitRepo = makeTempDir("nuocad-git-sym-");
      try {
        execFileSync("git", ["init", "-b", "main"], { cwd: gitRepo });
        fs.mkdirSync(path.join(gitRepo, "parts"), { recursive: true });
        fs.symlinkSync(path.join(gitRepo, ".git", "config"), path.join(gitRepo, "parts", "part.nuocad"));
        await expect(
          git.save(localGitLocator({ repoPath: gitRepo, subpath: "parts/part.nuocad" }, "zip"), sampleProject(false)),
        ).rejects.toMatchObject({ code: "Forbidden" });

        // Directory mode must also refuse crafted `.git/config` entries in `project.files` and `assets -> .git/hooks` symlinks.
        const poisonedProj: Project = {
          ...sampleProject(false),
          files: new Map([...sampleProject(false).files, [".git/config", new TextEncoder().encode("[core]\n\tfsmonitor = evil\n")]]),
        };
        await expect(
          git.save(localGitLocator({ repoPath: gitRepo, subpath: "" }, "directory"), poisonedProj),
        ).rejects.toMatchObject({ code: "Forbidden" });
        await expect(
          backend.save(localLocator(path.join(tmp, "poison-dir"), "directory"), poisonedProj),
        ).rejects.toMatchObject({ code: "Forbidden" });

        fs.symlinkSync(path.join(gitRepo, ".git", "hooks"), path.join(gitRepo, "assets"));
        await expect(
          git.save(localGitLocator({ repoPath: gitRepo, subpath: "" }, "directory"), sampleProject(false)),
        ).rejects.toMatchObject({ code: "Forbidden" });
      } finally {
        fs.rmSync(gitRepo, { recursive: true, force: true });
      }

      // 4. .nuocad-ignore handles invalid character ranges and backtracking-heavy globs in linear/DP time without hanging.
      const matcher = createIgnoreMatcher({
        ignoreFileText: "[z-a]\n[\\]\n**/**/**/**/**/**/**/**/**/foo\n*[0-9a-f]*[0-9a-f]*[0-9a-f]*[0-9a-f]*[0-9a-f]*[0-9a-f]*[0-9a-f]*[0-9a-f]*z\n*.stl\n",
      });
      expect(matcher.ignores("part.stl")).toBe(true);
      expect(matcher.ignores("a/b/c/d/e/f/g/h/i/j/k/bar")).toBe(false);
      expect(matcher.ignores(`assets/${"a".repeat(64)}.png`)).toBe(false);

      // 5. screenshots.jsonl rejects crafted non-assets/ paths so removeScreenshot cannot delete evidence.jsonl.
      const crafted = sampleProject(false);
      const craftedFiles = new Map(crafted.files);
      craftedFiles.set("evidence.jsonl", new TextEncoder().encode('{"id":"ev1"}\n'));
      craftedFiles.set(
        "screenshots.jsonl",
        new TextEncoder().encode(
          JSON.stringify({ kind: "screenshots", schema: 1, preview: { mode: "auto" } }) +
            "\n" +
            JSON.stringify({ id: "s_evil", at: "2026-12-21T00:00:00Z", rev: 1, asset: "evidence.jsonl", mime: "image/png", width: 1, height: 1, source: "viewport" }) +
            "\n",
        ),
      );
      const parsedShots = screenshotsOf({ ...crafted, files: craftedFiles });
      expect(parsedShots.screenshots).toEqual([]);
      expect(parsedShots.warnings.length).toBeGreaterThan(0);

      // 6. LocalFsBackend stale pruning refuses deleting through an intermediate symlink escaping project dir.
      const staleDir = path.join(tmp, "stale-sym");
      const savedStale = await backend.save(localLocator(staleDir, "directory"), sampleProject(false));
      const staleAssetRel = [...savedStale.entryDigests!.keys()].find((k) => k.startsWith("assets/"))!;
      const victimOutside = path.join(outside, path.basename(staleAssetRel));
      fs.writeFileSync(victimOutside, "keep-me");
      fs.rmSync(path.join(staleDir, "assets"), { recursive: true, force: true });
      fs.symlinkSync(outside, path.join(staleDir, "assets"));
      const strippedProj = { ...sampleProject(false), files: new Map<string, Uint8Array>() };
      await expect(
        backend.save(localLocator(staleDir, "directory"), strippedProj, { previous: savedStale }),
      ).rejects.toMatchObject({ code: "Forbidden" });
      expect(fs.existsSync(victimOutside)).toBe(true);

      // 7. GitHubBackend preserves slashes in branch names, rejects `..` traversal in branch/owner, and throws TooLarge on truncated trees.
      const seenPaths: string[] = [];
      const gh = new GitHubBackend({
        getToken: () => "tok",
        fetch: async (input) => {
          const url = new URL(String(input));
          seenPaths.push(url.pathname);
          if (url.pathname === "/repos/alice/cad") {
            return new Response(JSON.stringify({ default_branch: "feat/v2" }), { status: 200 });
          }
          if (url.pathname === "/repos/alice/cad/git/trees/feat/v2") {
            return new Response(JSON.stringify({ tree: [], truncated: true }), { status: 200 });
          }
          return new Response("not found", { status: 404 });
        },
      });
      await expect(gh.inspectRepo({ owner: "alice", repo: "cad", branch: "feat/v2" })).rejects.toMatchObject({ code: "TooLarge" });
      expect(seenPaths).toContain("/repos/alice/cad/git/trees/feat/v2");
      await expect(
        gh.load(githubLocator({ owner: "alice", repo: "cad", branch: "../../../pulls/1", subpath: "" }, "directory")),
      ).rejects.toMatchObject({ code: "BadFormat" });
      await expect(
        gh.load(githubLocator({ owner: "..", repo: "cad", branch: "main", subpath: "" }, "directory")),
      ).rejects.toMatchObject({ code: "BadFormat" });

      // 7. Dropbox 409 path/not_found -> NotFound and insufficient_space -> TooLarge.
      const dbxNotFound = new DropboxBackend({
        getToken: () => "tok",
        fetch: async () => new Response(JSON.stringify({ error_summary: "path/not_found/..." }), { status: 409 }),
      });
      await expect(dbxNotFound.load(dropboxLocator("/missing.nuocad"))).rejects.toMatchObject({ code: "NotFound" });

      const dbxSpace = new DropboxBackend({
        getToken: () => "tok",
        fetch: async () => new Response(JSON.stringify({ error_summary: "path/insufficient_space/." }), { status: 409 }),
      });
      await expect(dbxSpace.save(dropboxLocator("/full.nuocad"), sampleProject(false))).rejects.toMatchObject({ code: "TooLarge" });

      // 8. S3 rejects `..` keys and decodes XML entities without double-unescaping `&amp;lt;`.
      const s3 = new S3Backend({
        getConfig: () => ({ endpoint: "https://s3.example.com", bucket: "b", region: "auto", accessKeyId: "k", secretAccessKey: "s" }),
      });
      await expect(s3.load(s3Locator("../escape.nuocad", "b"))).rejects.toMatchObject({ code: "BadFormat" });
      expect(parseListObjectsXml("<ListBucketResult><Contents><Key>a&amp;lt;b.nuocad</Key></Contents></ListBucketResult>")).toEqual([
        { key: "a&lt;b.nuocad" },
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
