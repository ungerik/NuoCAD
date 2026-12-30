// What a save never does to what is there already (docs/plans/2026-12-21-file-storage.md): delete or replace a file of the
// user's own, put one design over another without asking, or miss that someone else changed it. For folders
// (planFolderSave, src/storage/folder.ts, localFs.ts, git.ts), GitHub and the cloud services.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toolContext } from "../src/mcp/context.js";
import { designContents, nodeFileHandlers } from "../src/mcp/files.js";
import { assetName, writeProject, type Project } from "../src/project/container.js";
import { logIdOf } from "../src/project/track-file.js";
import { createIgnoreMatcher } from "../src/project/ignore.js";
import { entryDigests, foldersOf, folderUse, planFolderSave, projectToEntries } from "../src/project/tree.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { DropboxBackend } from "../src/storage/dropbox.js";
import { gdriveLocator, GoogleDriveBackend } from "../src/storage/gdrive.js";
import { LocalGitBackend, localGitLocator } from "../src/storage/git.js";
import { readFolder, writeFolder } from "../src/storage/folder.js";
import { GitHubBackend, githubLocator } from "../src/storage/github.js";
import { base64ToBytes, bytesToBase64, safeFetch } from "../src/storage/http.js";
import { LocalFsBackend, localLocator } from "../src/storage/localFs.js";
import { OneDriveBackend, onedriveLocator } from "../src/storage/onedrive.js";
import { parseListObjectsXml, S3Backend, s3Locator } from "../src/storage/s3.js";
import { defaultRepoTemplate } from "../src/storage/templates.js";
import { gitBlobSha1 } from "../src/util/sha1.js";
import { memoryFolder } from "./folder-support.js";
import { box, kernel, solver } from "./support.js";

const text = (s: string) => new TextEncoder().encode(s);
const STEP = text("ISO-10303-21;");
const project = (files: Record<string, Uint8Array> = {}): Project => ({ manifest: {}, log: '{"schema":1}\n', files: new Map(Object.entries(files)) });

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
/** A folder with `files` in it. */
function folder(files: Record<string, string> = {}): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-safety-"));
  dirs.push(d);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, name)), { recursive: true });
    fs.writeFileSync(path.join(d, name), content);
  }
  return d;
}
const read = (dir: string, name: string): string | null => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8") : null);

/** The user's own files, in the places a project uses too. */
const OWN = { "assets/logo.svg": "<svg/>", "assets/icons/a.png": "png", "sessions/notes.md": "mine", "src/app.ts": "app", "notes.txt": "my notes" };

describe("a folder's own files", () => {
  const local = new LocalFsBackend();

  it("stay as they are, and the design saved beside them opens again", async () => {
    const dir = folder(OWN);
    const loc = localLocator(dir, "directory");
    const design = project({ [assetName(STEP, "step")]: STEP, "notes.txt": text("the design's") });
    const saved = await local.save(loc, design);
    await local.save(loc, design, { previous: saved });
    await local.save(loc, project(), { force: true });
    for (const [name, content] of Object.entries(OWN)) expect(read(dir, name)).toBe(content);
    // The other design's asset is stale and goes; the user's in the same folder don't make the project unreadable.
    expect(read(dir, assetName(STEP, "step"))).toBeNull();
    expect((await local.load(loc)).project.log).toBe(project().log);
  });

  it("are not replaced by a project's manifest, unless told to", async () => {
    const dir = folder({ "manifest.json": '{"name":"web app"}' });
    await expect(local.save(localLocator(dir, "directory"), project())).rejects.toMatchObject({ code: "Conflict" });
    expect(read(dir, "manifest.json")).toBe('{"name":"web app"}');
    await local.save(localLocator(dir, "directory"), project(), { force: true });
    expect(read(dir, "manifest.json")).toContain("nuocad-project/1");
  });

  // A design may come from a stranger, and a saved folder is often a repository.
  it("get no hidden or ignored file from a design", async () => {
    const dir = folder({ ".nuocad-ignore": "private/\n" });
    await local.save(localLocator(dir, "directory"), project({ ".github/workflows/x.yml": text("on: push"), ".envrc": text("x"), "private/a.txt": text("x"), "readable.txt": text("x") }));
    expect(fs.readdirSync(dir).sort()).toEqual([".nuocad-ignore", "log.jsonl", "manifest.json", "readable.txt"]);
  });

  it("are safe from an agent's file.save, which names a folder it saves into", async () => {
    const root = folder({ "app/manifest.json": '{"name":"web app"}', "app/assets/logo.svg": "<svg/>", "docs/readme.txt": "x" });
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    const save = nodeFileHandlers({ root })["file.save"]!;
    const ctx = toolContext(rt);
    for (const params of [{ path: "app" }, { path: "app", format: "directory" }, { path: "docs" }]) expect((await save(params, ctx)).error).toMatchObject({ code: "BadParams" });
    expect([read(root, "app/manifest.json"), read(root, "app/assets/logo.svg"), read(root, "docs/log.jsonl")]).toEqual(['{"name":"web app"}', "<svg/>", null]);
    expect((await save({ path: "docs", format: "directory" }, ctx)).error).toBeUndefined();
    expect((await save({ path: "docs" }, ctx)).error).toBeUndefined(); // a project's by now
    expect(read(root, "docs/readme.txt")).toBe("x");
  });
});

describe("an agent's file.save", () => {
  /** A design of one box, and the file handlers over `root`. */
  const agent = (root: string) => {
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    const [handlers, ctx] = [nodeFileHandlers({ root }), toolContext(rt)];
    return { save: (params: Record<string, unknown>) => handlers["file.save"]!(params, ctx), open: (p: string) => handlers["doc.open"]!({ path: p }, ctx) };
  };
  const places = [["a file", { path: "part.nuocad" }, "part.nuocad"], ["a bare log", { path: "part.jsonl" }, "part.jsonl"], ["a folder", { path: "part", format: "directory" }, "part/log.jsonl"]] as const;

  it.each(places)("refuses to replace %s changed on disk since it was opened or saved, until told to", async (_, params, changes) => {
    const root = folder();
    const { save, open } = agent(root);
    const at = path.join(root, changes);
    const theirs = (byte: number) => {
      // Of the same size, and with the time it had: only the contents tell.
      const { atime, mtime } = fs.statSync(at);
      const bytes = fs.readFileSync(at);
      bytes[bytes.length - 1]! ^= byte;
      fs.writeFileSync(at, bytes);
      fs.utimesSync(at, atime, mtime);
      return bytes;
    };
    expect((await save(params)).error).toBeUndefined();
    expect((await save(params)).error).toBeUndefined();
    let kept = theirs(1);
    expect((await save(params)).error).toMatchObject({ code: "Conflict", what: expect.stringContaining("changed on disk"), recovery: expect.stringContaining("overwrite") });
    expect(fs.readFileSync(at).equals(kept)).toBe(true);
    expect((await save({ ...params, overwrite: true })).error).toBeUndefined();
    expect(fs.readFileSync(at).equals(kept)).toBe(false);
    // Opened, not saved here.
    expect((await open(params.path)).error).toBeUndefined();
    kept = theirs(1);
    expect((await save({})).error).toMatchObject({ code: "Conflict" });
    expect(fs.readFileSync(at).equals(kept)).toBe(true);
  });

  it.each(places)("writes %s again that was only touched, or deleted", async (_, params, changes) => {
    const root = folder();
    const { save } = agent(root);
    await save(params);
    fs.utimesSync(path.join(root, changes), new Date(0), new Date(0)); // as a sync service does
    expect((await save(params)).error).toBeUndefined();
    fs.rmSync(path.join(root, params.path), { recursive: true });
    expect((await save(params)).error).toBeUndefined();
    expect(fs.existsSync(path.join(root, changes))).toBe(true);
  });

  it.each(places)("refuses another design's place (%s), also one it had open before, until told to", async (_, params, changes) => {
    const root = folder();
    await agent(root).save(params);
    const { save, open } = agent(root);
    await save({ path: "other.nuocad" });
    const before = fs.readFileSync(path.join(root, changes));
    const taken = { code: "Conflict", what: expect.stringContaining("already") };
    expect((await save(params)).error).toMatchObject(taken);
    await open(params.path);
    await open("other.nuocad");
    expect((await save(params)).error).toMatchObject(taken);
    expect(fs.readFileSync(path.join(root, changes)).equals(before)).toBe(true);
    expect((await save({ ...params, overwrite: true })).error).toBeUndefined();
    // Two places of one design: back to the first is no conflict.
    expect((await save({ path: "other.nuocad" })).error).toBeUndefined();
  });

  it("notices a change made while the design of the server's start was read", async () => {
    const root = folder();
    await agent(root).save({ path: "part.nuocad" });
    const file = path.join(root, "part.nuocad");
    const contents = designContents(file);
    fs.appendFileSync(file, "x");
    const rt = new CadRuntime(kernel, solver);
    const save = (options: object) => nodeFileHandlers({ root, file, ...options })["file.save"]!({}, toolContext(rt));
    expect((await save({ contents })).error).toMatchObject({ code: "Conflict" });
    expect((await save({})).error).toBeUndefined();
  });

  it("notices a change made while it makes the files saved beside the design", async () => {
    const root = folder();
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    const ctx = toolContext(rt);
    const save = nodeFileHandlers({ root })["file.save"]!;
    await save({ path: "part.nuocad" }, ctx);
    const file = path.join(root, "part.nuocad");
    const meanwhile = { ...ctx, state: async () => (fs.appendFileSync(file, "theirs"), ctx.state()) };
    expect((await save({ also_export: ["stl"] }, meanwhile)).error).toMatchObject({ code: "Conflict" });
    expect(fs.readFileSync(file, "utf8").endsWith("theirs")).toBe(true);
    expect(fs.readdirSync(root)).toEqual(["part.nuocad"]);
  });

  // macOS and Windows: both names are one file there.
  it("knows a file again that it saved under a name in another case", async () => {
    const { save } = agent(folder());
    for (const path of ["Part.jsonl", "part.jsonl", "part.jsonl", "Part.jsonl"]) expect((await save({ path })).error).toBeUndefined();
  });

  it("notices a change made while it writes the design, or right after", async () => {
    const root = folder();
    const { save } = agent(root);
    const file = path.join(root, "part.nuocad");
    await save({ path: "part.nuocad" });
    const theirs = (when: "writeFileSync" | "renameSync") => {
      const real = fs[when] as (...args: unknown[]) => void;
      const spy = vi.spyOn(fs, when).mockImplementation((...args: unknown[]) => {
        spy.mockRestore();
        real(...args);
        fs.writeFileSync(file, `theirs, ${when}`);
      });
    };
    theirs("writeFileSync");
    expect((await save({})).error).toMatchObject({ code: "Conflict" });
    expect(fs.readFileSync(file, "utf8")).toBe("theirs, writeFileSync");
    expect(fs.readdirSync(root)).toEqual(["part.nuocad"]);
    theirs("renameSync");
    expect((await save({ overwrite: true })).error).toBeUndefined();
    expect((await save({})).error).toMatchObject({ code: "Conflict" });
    expect(fs.readFileSync(file, "utf8")).toBe("theirs, renameSync");
  });

  it("deletes no session track that another program added to its folder", async () => {
    const root = folder();
    const { save } = agent(root);
    await save({ path: "part", format: "directory" });
    fs.mkdirSync(path.join(root, "part/sessions"));
    fs.writeFileSync(path.join(root, "part/sessions/s123.jsonl"), "{}\n");
    expect((await save({})).error).toMatchObject({ code: "Conflict" });
    expect(read(root, "part/sessions/s123.jsonl")).toBe("{}\n");
  });

  // The app's save after a camera move changes only the track.
  it("replaces no session track that another program went on with", async () => {
    const root = folder();
    const { save, open } = agent(root);
    await save({ path: "part", format: "directory" });
    fs.mkdirSync(path.join(root, "part/sessions"));
    const track = path.join(root, "part/sessions/s123.jsonl");
    fs.writeFileSync(track, "{}\n");
    expect((await open("part")).error).toBeUndefined();
    expect((await save({})).error).toBeUndefined();
    expect((await save({})).error).toBeUndefined();
    fs.appendFileSync(track, "{}\n");
    expect((await save({})).error).toMatchObject({ code: "Conflict" });
    expect(fs.readFileSync(track, "utf8")).toBe("{}\n{}\n");
  });

  it.each([
    ["a record", true, "part/log.jsonl"],
    ["a session track added", true, "part/sessions/s123.jsonl"],
    ["a design where there was none", false, "part/log.jsonl"],
  ] as const)("notices a change made to a folder while it packs the design: %s", async (_, exists, changes) => {
    const root = folder();
    const other = folder();
    await agent(other).save({ path: "part", format: "directory" });
    const { save } = agent(root);
    if (exists) await save({ path: "part", format: "directory" });
    // saveDirectory makes the folder once the design is packed, right before it looks at what is there.
    const mkdir = fs.mkdirSync;
    const spy = vi.spyOn(fs, "mkdirSync").mockImplementation(((...args: Parameters<typeof fs.mkdirSync>) => {
      spy.mockRestore();
      if (!exists) fs.cpSync(path.join(other, "part"), path.join(root, "part"), { recursive: true });
      mkdir(path.dirname(path.join(root, changes)), { recursive: true });
      fs.appendFileSync(path.join(root, changes), "theirs");
      return mkdir(...args);
    }) as typeof fs.mkdirSync);
    expect((await save({ path: "part", format: "directory" })).error).toMatchObject({ code: "Conflict" });
    expect(read(root, changes)!.endsWith("theirs")).toBe(true);
  });

  it("goes through when a folder is only touched while it packs the design", async () => {
    const root = folder();
    const { save } = agent(root);
    await save({ path: "part", format: "directory" });
    const mkdir = fs.mkdirSync;
    const spy = vi.spyOn(fs, "mkdirSync").mockImplementation(((...args: Parameters<typeof fs.mkdirSync>) => {
      spy.mockRestore();
      fs.utimesSync(path.join(root, "part/log.jsonl"), new Date(0), new Date(0));
      return mkdir(...args);
    }) as typeof fs.mkdirSync);
    expect((await save({})).error).toBeUndefined();
  });

  it("leaves a track the folder ignores, and takes one that came while it wrote for no part of the design", async () => {
    const root = folder();
    const { save } = agent(root);
    const track = path.join(root, "part/sessions/s123.jsonl");
    await save({ path: "part", format: "directory" });
    fs.mkdirSync(path.dirname(track));
    fs.writeFileSync(path.join(root, "part/.nuocad-ignore"), "sessions/\n");
    fs.writeFileSync(track, "theirs");
    expect((await save({ overwrite: true })).error).toBeUndefined();
    expect((await save({})).error).toBeUndefined();
    expect(fs.readFileSync(track, "utf8")).toBe("theirs");
    fs.rmSync(path.join(root, "part/.nuocad-ignore"));
    fs.rmSync(track);
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      spy.mockRestore();
      rename(from, to);
      fs.mkdirSync(path.dirname(track), { recursive: true });
      fs.writeFileSync(track, "theirs");
    });
    expect((await save({ overwrite: true })).error).toBeUndefined();
    expect((await save({})).error).toMatchObject({ code: "Conflict" });
    expect(fs.readFileSync(track, "utf8")).toBe("theirs");
  });

  it("takes the files of its own save that failed halfway for no change of others", async () => {
    const root = folder();
    const rt = new CadRuntime(kernel, solver);
    box(rt.ops);
    const [save, ctx] = [nodeFileHandlers({ root })["file.save"]!, toolContext(rt)];
    await save({ path: "part", format: "directory" }, ctx);
    fs.writeFileSync(path.join(root, "part/.nuocad-ignore"), "log.jsonl\n"); // its own work also where a rule names it
    expect((await save({ overwrite: true }, ctx)).error).toBeUndefined();
    box(rt.ops, { name: "Box2" });
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to).endsWith("manifest.json")) throw new Error("ENOSPC");
      rename(from, to);
    });
    try {
      await expect(save({}, ctx)).rejects.toThrow("ENOSPC");
    } finally {
      spy.mockRestore();
    }
    expect((await save({}, ctx)).error).toBeUndefined();
    // Another program's change at the same time still counts.
    box(rt.ops, { name: "Box3" });
    const log = path.join(root, "part/log.jsonl");
    const again = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to).endsWith("manifest.json")) {
        fs.appendFileSync(log, "theirs");
        throw new Error("ENOSPC");
      }
      rename(from, to);
    });
    try {
      await expect(save({}, ctx)).rejects.toThrow("ENOSPC");
    } finally {
      again.mockRestore();
    }
    expect((await save({}, ctx)).error).toMatchObject({ code: "Conflict" });
  });

  it.each(["sessions/s123.jsonl", "audio.jsonl"])("refuses to delete a file that the folder ignored when the design was opened (%s)", async (name) => {
    const root = folder();
    const { save, open } = agent(root);
    await save({ path: "part", format: "directory" });
    fs.mkdirSync(path.join(root, "part/sessions"));
    fs.writeFileSync(path.join(root, "part", name), "theirs");
    fs.writeFileSync(path.join(root, "part/.nuocad-ignore"), "sessions/\naudio.jsonl\n");
    expect((await open("part")).error).toBeUndefined();
    expect((await save({})).error).toBeUndefined();
    fs.rmSync(path.join(root, "part/.nuocad-ignore"));
    expect((await save({})).error).toMatchObject({ code: "Conflict" });
    expect(read(root, `part/${name}`)).toBe("theirs");
  });

  it("notices an ignore rule that goes while it writes, and minds none for a file that isn't there", async () => {
    const root = folder();
    const { save, open } = agent(root);
    await save({ path: "part", format: "directory" });
    const rules = path.join(root, "part/.nuocad-ignore");
    fs.writeFileSync(rules, "audio.jsonl\n");
    expect((await save({})).error).toBeUndefined();
    fs.writeFileSync(path.join(root, "part/audio.jsonl"), "theirs");
    expect((await open("part")).error).toBeUndefined();
    const rename = fs.renameSync;
    const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      spy.mockRestore();
      fs.rmSync(rules);
      rename(from, to);
    });
    expect((await save({})).error).toBeUndefined();
    expect((await save({})).error).toMatchObject({ code: "Conflict" });
    expect(read(root, "part/audio.jsonl")).toBe("theirs");
  });

  it.skipIf(process.platform === "win32")("does not wait for a pipe at the path, or in the folder", async () => {
    const root = folder();
    execFileSync("mkfifo", [path.join(root, "part.nuocad")]);
    const { save } = agent(root);
    expect((await save({ path: "part.nuocad" })).error).toMatchObject({ code: "Conflict" });
    await save({ path: "part", format: "directory" });
    fs.mkdirSync(path.join(root, "part/sessions"));
    execFileSync("mkfifo", [path.join(root, "part/sessions/s123.jsonl")]);
    expect((await save({ path: "part" })).error).toMatchObject({ code: "Conflict" });
  });
});

describe("a save into a project folder", () => {
  // macOS and Windows: there `Notes.txt` would be written into the user's `notes.txt`.
  it("takes names that differ only in case for the same file", () => {
    const entries = projectToEntries(project({ "Notes.txt": text("x"), "docs/a.txt": text("x"), "new.txt": text("x") }));
    const plan = planFolderSave({ entries, there: new Map([["notes.txt", 1], ["Docs/a.txt", 1]]), project: false, ignores: () => false });
    expect(plan.write).toEqual(["new.txt", "log.jsonl", "manifest.json"].sort((a, b) => plan.write.indexOf(a) - plan.write.indexOf(b)));
    expect(foldersOf(entries).has("docs")).toBe(true);
    expect(folderUse(["Manifest.json"], null)).toBe("foreign");
  });

  it("writes an asset again that someone changed in place", async () => {
    const dir = folder();
    const loc = localLocator(dir, "directory");
    const design = project({ [assetName(STEP, "step")]: STEP });
    const saved = await local.save(loc, design);
    fs.writeFileSync(path.join(dir, assetName(STEP, "step")), "ISO-10303-21; edited");
    await local.save(loc, { ...design, log: '{"schema":1,"x":1}\n' }, { previous: saved });
    expect((await local.load(loc)).project.files.get(assetName(STEP, "step"))).toEqual(STEP);
  });

  // Opening checks an asset against the hash it is named by, so one left damaged makes the whole project unreadable.
  it("writes an asset again that someone changed without changing its size", async () => {
    const asset = assetName(STEP, "step");
    const design = project({ [asset]: STEP });
    const next = { ...design, log: '{"schema":1,"x":1}\n' };
    const damaged = STEP.map((b, i) => (i === 0 ? b ^ 1 : b));

    const dir = folder();
    const loc = localLocator(dir, "directory");
    const saved = await local.save(loc, design);
    fs.writeFileSync(path.join(dir, asset), damaged);
    await local.save(loc, next, { previous: saved });
    expect((await local.load(loc)).project.files.get(asset)).toEqual(STEP);

    const picked = memoryFolder();
    const before = await writeFolder(picked.handle, "x", design);
    picked.files.set(asset, damaged);
    await writeFolder(picked.handle, "x", next, { previous: before });
    expect((await readFolder(picked.handle, "x")).project.files.get(asset)).toEqual(STEP);
    // One that is as it was is not written again.
    expect(picked.written.filter((f) => f === asset)).toHaveLength(2);
    await writeFolder(picked.handle, "x", { ...design, log: '{"schema":1,"x":2}\n' }, { force: false, previous: { entryDigests: before.entryDigests } });
    expect(picked.written.filter((f) => f === asset)).toHaveLength(2);
  });

  const local = new LocalFsBackend();

  it("writes an asset again that is a link to a damaged file", async () => {
    const asset = assetName(STEP, "step");
    const design = project({ [asset]: STEP });
    const dir = folder();
    const loc = localLocator(dir, "directory");
    const saved = await local.save(loc, design);
    fs.renameSync(path.join(dir, asset), path.join(dir, "linked.step"));
    fs.symlinkSync("../linked.step", path.join(dir, asset));
    fs.writeFileSync(path.join(dir, "linked.step"), STEP.map((b, i) => (i === 0 ? b ^ 1 : b)));
    await local.save(loc, { ...design, log: '{"schema":1,"x":2}\n' }, { previous: saved });
    expect(fs.lstatSync(path.join(dir, asset)).isFile()).toBe(true);
    expect(new Uint8Array(fs.readFileSync(path.join(dir, asset)))).toEqual(STEP);
  });

  it("leaves a link into .git to a whole asset, as git-annex makes them, but no other", async () => {
    const [asset, dir] = [assetName(STEP, "step"), folder()];
    const loc = localLocator(dir, "directory");
    const design = project({ [asset]: STEP, "preview.png": STEP });
    const saved = await local.save(loc, design);
    const link = (to: string) => (fs.rmSync(path.join(dir, asset)), fs.symlinkSync(to, path.join(dir, asset)));
    const isLink = () => fs.lstatSync(path.join(dir, asset)).isSymbolicLink();
    fs.mkdirSync(path.join(dir, ".git"));
    fs.writeFileSync(path.join(dir, ".git/annexed.step"), STEP);
    link("../.git/annexed.step");
    await local.save(loc, design, { previous: saved });
    expect(isLink()).toBe(true);
    link("../preview.png");
    await local.save(loc, design, { previous: saved });
    expect(isLink()).toBe(false);
  });

  it("notices a change made while it reads the assets there", async () => {
    const asset = assetName(STEP, "step");
    const picked = memoryFolder();
    const design = project({ [asset]: STEP });
    const saved = await writeFolder(picked.handle, "x", design);
    const theirs = text('{"schema":1,"theirs":1}\n');
    const get = picked.files.get.bind(picked.files);
    let reads = 0;
    // The first look at the asset is for its size, the second for its bytes.
    picked.files.get = (name) => {
      if (name === asset && ++reads === 2) picked.files.set("log.jsonl", theirs);
      return get(name);
    };
    await expect(writeFolder(picked.handle, "x", { ...design, log: '{"schema":1,"mine":1}\n' }, { previous: saved })).rejects.toMatchObject({ code: "Conflict" });
    expect(get("log.jsonl")).toEqual(theirs);
  });

  it("writes a whole project where someone deleted it, or a part of it", async () => {
    const dir = folder();
    const loc = localLocator(dir, "directory");
    const design = project({ [assetName(STEP, "step")]: STEP });
    const saved = await local.save(loc, design);
    fs.rmSync(path.join(dir, assetName(STEP, "step")));
    const again = await local.save(loc, { ...design, log: '{"schema":1,"x":1}\n' }, { previous: saved });
    fs.rmSync(dir, { recursive: true });
    await local.save(loc, design, { previous: again });
    expect((await local.load(loc)).project.files.has(assetName(STEP, "step"))).toBe(true);
  });

  it("notices a change of its records, not only of its log", async () => {
    const dir = folder();
    const loc = localLocator(dir, "directory");
    const saved = await local.save(loc, project());
    fs.writeFileSync(path.join(dir, "audio.jsonl"), '{"id":"theirs"}\n');
    await expect(local.save(loc, project({ "audio.jsonl": text('{"id":"mine"}\n') }), { previous: saved })).rejects.toMatchObject({ code: "Conflict" });
    expect(read(dir, "audio.jsonl")).toContain("theirs");
  });

  it("overwrites every file when told to, and leaves tracks that are only left out", () => {
    const entries = projectToEntries(project(), undefined, { includeSessions: false });
    const there = new Map(["log.jsonl", "manifest.json", "audio.jsonl", "sessions/s1.jsonl", "sessions/mine.jsonl", "notes.txt"].map((f) => [f, null]));
    const plan = (o: object) => planFolderSave({ entries, there, project: true, ignores: () => false, includeSessions: false, ...o });
    const previous = entryDigests(entries);
    expect(plan({ previous })).toMatchObject({ write: [], remove: [] });
    expect(plan({ previous, force: true })).toMatchObject({ write: ["log.jsonl", "manifest.json"], remove: ["audio.jsonl"] });
    // Another design's folder: its tracks are not this one's.
    expect(plan({}).remove).toEqual(["audio.jsonl", "sessions/s1.jsonl"]);
    expect(plan({ project: false }).remove).toEqual([]);
  });

  it("never hides the design's own files behind an ignore pattern", () => {
    const template = new TextDecoder().decode(defaultRepoTemplate({ name: "x", subpath: "", encoding: "directory" }).get(".nuocad-ignore")!);
    const m = createIgnoreMatcher({ ignoreFileText: `${template}\nassets/\n` });
    expect([m.ignores(assetName(STEP, "step")), m.ignores("assets", true), m.ignores("assets/logo.svg"), m.ignores("part.step")]).toEqual([false, false, true, true]);
  });

  it("knows a project from a folder that only has files of the same names", () => {
    const manifest = text('{"format":"nuocad-project/1"}');
    expect(folderUse(["log.jsonl", "manifest.json", "x"], manifest)).toBe("project");
    expect(folderUse(["README.md"], null)).toBe("free");
    for (const [names, m] of [[["manifest.json"], text("{}")], [["manifest.json"], manifest], [["log.jsonl"], null], [["manifest.json", "log.jsonl"], text("not json")]] as const) expect(folderUse(names, m)).toBe("foreign");
  });
});

describe("local Git", () => {
  it("commits the design alone, and only on the branch it is for", async () => {
    const repo = folder({ "notes.txt": "first\n" });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "NuoCAD Test");
    git("add", ".");
    git("commit", "-m", "first");
    const backend = new LocalGitBackend();
    const loc = localGitLocator({ repoPath: repo, subpath: "", branch: "main" }, "directory", "Part");
    await backend.save(loc, project());
    const loaded = await backend.load(loc);
    fs.writeFileSync(path.join(repo, "notes.txt"), "an edit of the user's\n");
    const change = { ...loaded.project, log: '{"schema":1,"x":1}\n' };
    await backend.save(loc, change, { previous: loaded });
    expect(git("show", "--pretty=", "--name-only", "HEAD")).toBe("log.jsonl");
    expect(git("status", "--porcelain")).toBe("M notes.txt");
    git("checkout", "-q", "--detach");
    await expect(backend.save(loc, project())).rejects.toMatchObject({ code: "Conflict", message: expect.stringContaining("no branch") });
  });
});

describe("local Git, beside the user's own work", () => {
  const start = () => {
    const repo = folder({ ".gitignore": "sessions/\n" });
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "NuoCAD Test");
    return { repo, git, backend: new LocalGitBackend() };
  };
  const changed = (p: ReturnType<typeof project>, log: string) => ({ ...p, log });

  it.each([["directory", "part"], ["zip", "part.nuocad"]] as const)("refuses to save over an edit nobody committed (%s)", async (encoding, subpath) => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath }, encoding);
    await backend.save(loc, project());
    const loaded = await backend.load(loc);
    const other = await new LocalGitBackend().load(loc);
    if (encoding === "directory") fs.writeFileSync(path.join(repo, subpath, "log.jsonl"), '{"schema":1,"other":1}\n');
    else fs.writeFileSync(path.join(repo, subpath), writeProject(changed(other.project, '{"schema":1,"other":1}\n')));
    const mine = changed(loaded.project, '{"schema":1,"mine":1}\n');
    await expect(backend.save(loc, mine, { previous: loaded })).rejects.toMatchObject({ code: "Conflict" });
    const saved = await backend.save(loc, mine, { previous: loaded, force: true });
    await backend.save(loc, changed(mine, '{"schema":1,"mine":2}\n'), { previous: saved });
  });

  it("refuses records another program added or removed, and another design's place", async () => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath: "part" }, "directory");
    const saved = await backend.save(loc, project());
    await expect(backend.save(loc, project())).rejects.toMatchObject({ code: "Conflict", message: expect.stringContaining("already a design") });
    fs.writeFileSync(path.join(repo, "part/audio.jsonl"), "{}\n");
    await expect(backend.save(loc, project({ "audio.jsonl": text("mine") }), { previous: saved })).rejects.toMatchObject({ code: "Conflict" });
  });

  it("finds no change in a record the ignore rules leave out", async () => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath: "part" }, "directory");
    fs.mkdirSync(path.join(repo, "part"));
    fs.writeFileSync(path.join(repo, "part/.nuocad-ignore"), "audio.jsonl\n");
    await backend.save(loc, project());
    fs.writeFileSync(path.join(repo, "part/audio.jsonl"), "{}\n");
    const loaded = await backend.load(loc);
    // The design's own is written all the same, and is no change someone else made either.
    const own = { ...loaded.project, log: '{"schema":1,"x":1}\n', files: new Map([["audio.jsonl", text("mine\n")]]) };
    const saved = await backend.save(loc, own, { previous: loaded });
    await backend.save(loc, { ...own, log: '{"schema":1,"x":2}\n' }, { previous: saved });
  });

  it("can save again after a commit that failed, and starts a repository around the user's files", async () => {
    const { repo, git, backend } = start();
    fs.writeFileSync(path.join(repo, "README.md"), "my own\n");
    const loc = localGitLocator({ repoPath: repo, subpath: "part" }, "directory");
    fs.writeFileSync(path.join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    // As the app writes them: a log's header has the time it was written, another one at each try.
    const at = (time: string, step: string) => changed(project(), `{"schema":1,"saved":"${time}"}\n{"entry":{"operationId":"${step}"}}\n`);
    expect(logIdOf(at("1", "a").log).first).toBe("a");
    await expect(backend.initAndSave(loc, at("1", "a"))).rejects.toMatchObject({ code: "IO" });
    fs.rmSync(path.join(repo, ".git/hooks/pre-commit"));
    // Not another design's place, though: the first was never committed.
    await expect(backend.save(loc, at("2", "b"))).rejects.toMatchObject({ code: "Conflict" });
    await backend.initAndSave(loc, at("3", "a"));
    expect(git("ls-tree", "-r", "--name-only", "HEAD").split("\n")).toEqual(expect.arrayContaining(["part/log.jsonl", ".gitattributes", ".nuocad-ignore"]));
    expect([read(repo, "README.md"), read(repo, ".gitignore")]).toEqual(["my own\n", "sessions/\n"]);
  });

  const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const withPreview = () => project({ "preview.png": PNG });

  it.each([
    ["the preview in a folder", "part", "directory", "*.png\n", {}, "part/preview.png"],
    ["the whole folder", "part", "directory", "part/\n", {}, "part/"],
    ["a design file", "part.nuocad", "zip", "*.nuocad\n", {}, "part.nuocad"],
    ["a file saved beside the design", "part", "directory", "*.stl\n", { alsoExports: [{ name: "part.stl", bytes: PNG }] }, "part/part.stl"],
  ] as const)("writes nothing when the repository ignores %s, and says which rule does", async (_, subpath, encoding, rules, options, named) => {
    const { repo, git, backend } = start();
    fs.writeFileSync(path.join(repo, ".gitignore"), rules);
    const loc = localGitLocator({ repoPath: repo, subpath }, encoding);
    const refused = backend.save(loc, withPreview(), options);
    await expect(refused).rejects.toMatchObject({ code: "Forbidden", message: expect.stringContaining(named) });
    await expect(refused).rejects.toMatchObject({ message: expect.stringContaining(`${rules.trim()} in .gitignore`) });
    expect(fs.readdirSync(repo).sort()).toEqual([".git", ".gitignore"]);
    // Once the rule is gone the same save goes through: nothing was left in its way.
    fs.writeFileSync(path.join(repo, ".gitignore"), "");
    await backend.save(loc, withPreview(), options);
    expect(git("ls-files")).toContain(subpath);
  });

  it.each([
    ["a template of the caller's", "part", { templateFiles: new Map([[".gitignore", text("*.png\n")]]) }, "*.png in .gitignore"],
    ["a template in a folder", "part", { templateFiles: new Map([["part/.gitignore", text("*.png\n")]]) }, "*.png in part/.gitignore"],
  ] as const)("writes nothing when the rules that come with the save ignore a file of it: %s", async (_, subpath, options, named) => {
    const { repo, backend } = start();
    fs.rmSync(path.join(repo, ".gitignore"));
    const loc = localGitLocator({ repoPath: repo, subpath }, "directory");
    await expect(backend.initAndSave(loc, withPreview(), options)).rejects.toMatchObject({ code: "Forbidden", message: expect.stringContaining(named) });
    expect(fs.readdirSync(repo)).toEqual([".git"]);
    await backend.initAndSave(loc, withPreview());
    expect((await backend.load(loc)).project.log).toBe(project().log);
  });

  it.each([["directory", "part", "part/log.jsonl"], ["zip", "part.nuocad", "part.nuocad"]] as const)("puts no template file in the place of the design's own (%s)", async (encoding, subpath, own) => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath }, encoding);
    await backend.save(loc, project(), { templateFiles: new Map([[own, text("template")], ["part/README.md", text("read me")]]) });
    expect((await backend.load(loc)).project.log).toBe(project().log);
    expect(read(repo, "part/README.md")).toBe("read me");
  });

  it("saves ignored files that Git tracks already, or that a rule takes back", async () => {
    const { repo, git, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath: "part" }, "directory");
    const saved = await backend.save(loc, withPreview());
    fs.writeFileSync(path.join(repo, ".gitignore"), "*.png\n");
    await backend.save(loc, { ...withPreview(), log: '{"schema":1,"x":1}\n' }, { previous: saved });
    fs.writeFileSync(path.join(repo, ".gitignore"), "*.png\n!preview.png\n");
    await backend.save(localGitLocator({ repoPath: repo, subpath: "other" }, "directory"), withPreview());
    expect(git("ls-files")).toContain("other/preview.png");
  });

  // Both variants begin with the same step, so that alone doesn't tell a retry from another variant.
  it.each([["directory", "part"], ["zip", "part.nuocad"]] as const)("keeps a variant whose commit failed when another one is saved there (%s)", async (encoding, subpath) => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath }, encoding);
    const log = (time: string, ...steps: string[]) => [`{"kind":"header","schema":1,"saved":"${time}"}`, ...steps.map((id) => `{"entry":{"operationId":"${id}"}}`), ""].join("\n");
    const note = (id: string) => ({ "audio.jsonl": text(`{"kind":"audio","schema":1}\n{"id":"${id}"}\n`) });
    const hook = path.join(repo, ".git/hooks/pre-commit");
    fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const first = changed(project(note("n1")), log("1", "a", "b"));
    await expect(backend.save(loc, first)).rejects.toMatchObject({ code: "IO" });
    for (const other of [changed(first, log("2", "a", "c")), changed(first, log("2", "a")), changed(project(note("n2")), log("2", "a", "b"))]) {
      await expect(backend.save(loc, other)).rejects.toMatchObject({ code: "Conflict" });
    }
    expect((await backend.load(loc)).project.log).toBe(first.log);
    // A retry, also of the design worked on further: all that is there is in it.
    await expect(backend.save(loc, changed(first, log("3", "a", "b")))).rejects.toMatchObject({ code: "IO" });
    fs.rmSync(hook);
    await backend.save(loc, changed(first, log("4", "a", "b", "d")));
    expect((await backend.load(loc)).project.log).toBe(log("4", "a", "b", "d"));
  });

  it.each([["directory", "part"], ["zip", "part.nuocad"]] as const)("keeps the session tracks of a save whose commit failed (%s)", async (encoding, subpath) => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath }, encoding);
    const hook = path.join(repo, ".git/hooks/pre-commit");
    fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const design = project({ "sessions/s1.jsonl": text("{}\n") });
    await expect(backend.save(loc, design, { includeSessions: true })).rejects.toMatchObject({ code: "IO" });
    // A save without them that leaves them there: they are in no commit after it either.
    if (encoding === "directory") {
      const previous = { entryDigests: entryDigests(projectToEntries(project())) };
      await expect(backend.save(loc, design, { previous })).rejects.toMatchObject({ code: "IO" });
    }
    fs.rmSync(hook);
    await expect(backend.save(loc, design)).rejects.toMatchObject({ code: "Conflict", message: expect.stringContaining("sessions/s1.jsonl") });
    await expect(backend.save(loc, project({ "sessions/s2.jsonl": text("{}\n") }), { includeSessions: true })).rejects.toMatchObject({ code: "Conflict" });
    await expect(backend.save(loc, project({ "sessions/s1.jsonl": text("") }), { includeSessions: true })).rejects.toMatchObject({ code: "Conflict" });
    await backend.save(loc, design, { includeSessions: true });
    expect((await backend.load(loc)).project.files.has("sessions/s1.jsonl")).toBe(true);
  });

  it("says that a design is too large, also where one is there already", async () => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath: "part.nuocad" }, "zip");
    const previous = await backend.save(loc, project());
    const many = project(Object.fromEntries(Array.from({ length: 10_001 }, (_, i) => [`f${i}`, new Uint8Array()])));
    await expect(backend.save(loc, many, { previous })).rejects.toMatchObject({ name: "StorageError", code: "TooLarge" });
  });

  // What autosave keeps of a design is a structured clone of where it was saved, and the repository's object is a new one.
  it.each([["directory", "part"], ["zip", "part.nuocad"]] as const)("saves a design recovered after a crash, unless the place changed since (%s)", async (encoding, subpath) => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath }, encoding);
    const kept = structuredClone(await backend.save(loc, project()));
    const recovered = changed(project(), '{"schema":1,"recovered":1}\n');
    await new LocalGitBackend().save(loc, recovered, { previous: kept });
    // The copy of another page, from before that.
    await expect(new LocalGitBackend().save(loc, changed(project(), '{"schema":1,"older":1}\n'), { previous: kept })).rejects.toMatchObject({ code: "Conflict" });
    expect((await backend.load(loc)).project.log).toBe(recovered.log);
  });

  it("goes on after a failed commit from the files there, which leave out an ignored record", async () => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath: "part" }, "directory");
    const hook = path.join(repo, ".git/hooks/pre-commit");
    fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    fs.mkdirSync(path.join(repo, "part"));
    fs.writeFileSync(path.join(repo, "part/.nuocad-ignore"), "evidence.jsonl\n");
    await expect(backend.save(loc, project({ "evidence.jsonl": text('{"id":"e1"}\n') }))).rejects.toMatchObject({ code: "IO" });
    // Nor is it in a commit after another try that leaves it out.
    const previous = await backend.load(loc);
    await expect(backend.save(loc, previous.project, { previous })).rejects.toMatchObject({ code: "IO" });
    fs.rmSync(hook);
    // One that doesn't know what is there would delete the record's assets.
    await expect(backend.save(loc, project())).rejects.toMatchObject({ code: "Conflict" });
    const loaded = await backend.load(loc);
    const saved = await backend.save(loc, changed(loaded.project, '{"schema":1,"x":1}\n'), { previous: loaded });
    await backend.save(loc, changed(loaded.project, '{"schema":1,"x":2}\n'), { previous: saved });
    expect(read(repo, "part/evidence.jsonl")).toBe('{"id":"e1"}\n');
    // It is in no commit after those either.
    const other = project({ "evidence.jsonl": text('{"id":"e2"}\n') });
    await expect(backend.save(loc, changed(other, '{"schema":1,"x":2}\n'), { previous: await backend.load(loc) })).rejects.toMatchObject({ code: "Conflict" });
    // Nor does knowing of it alone allow to replace a log that changed since, which the rules name now as well.
    const same = project({ "evidence.jsonl": text('{"id":"e1"}\n') });
    const edited = '{"schema":1,"edited":1}\n';
    const kept = read(repo, "part/log.jsonl")!;
    fs.writeFileSync(path.join(repo, "part/.nuocad-ignore"), "*.json*\n");
    fs.writeFileSync(path.join(repo, "part/log.jsonl"), edited);
    await expect(backend.save(loc, same)).rejects.toMatchObject({ code: "Conflict" });
    expect(read(repo, "part/log.jsonl")).toBe(edited);
    // A design that has all of the record replaces it.
    fs.writeFileSync(path.join(repo, "part/.nuocad-ignore"), "evidence.jsonl\n");
    fs.writeFileSync(path.join(repo, "part/log.jsonl"), kept);
    await backend.save(loc, changed(same, '{"schema":1,"x":3}\n'), { previous: await backend.load(loc) });
    expect(read(repo, "part/evidence.jsonl")).toBe('{"id":"e1"}\n');
  });

  it("keeps an uncommitted variant whose log the folder's ignore rules name since", async () => {
    const { repo, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath: "part" }, "directory");
    fs.writeFileSync(path.join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const log = '{"schema":1}\n{"entry":{"operationId":"a"}}\n';
    await expect(backend.save(loc, changed(project(), log))).rejects.toMatchObject({ code: "IO" });
    fs.writeFileSync(path.join(repo, "part/.nuocad-ignore"), "log.jsonl\n");
    await expect(backend.save(loc, project())).rejects.toMatchObject({ code: "Conflict" });
    // Nor by a save that knows the design as it was before the variant.
    const first = { entryDigests: entryDigests(projectToEntries(project())) };
    await expect(backend.save(loc, project(), { previous: first })).rejects.toMatchObject({ code: "Conflict" });
    expect(read(repo, "part/log.jsonl")).toBe(log);
  });

  it("leaves session tracks it is not asked for out of the commit, ignored by Git or not", async () => {
    const { repo, git, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath: "part" }, "directory");
    await backend.save(loc, project());
    fs.mkdirSync(path.join(repo, "part/sessions"));
    fs.writeFileSync(path.join(repo, "part/sessions/s.jsonl"), "{}\n");
    const loaded = await backend.load(loc);
    const saved = await backend.save(loc, changed(loaded.project, '{"schema":1,"x":1}\n'), { previous: loaded });
    expect(saved.commitSha).not.toBe(loaded.revisionToken);
    expect(git("ls-files")).not.toContain("sessions");
    fs.rmSync(path.join(repo, ".gitignore"));
    const again = await backend.load(loc);
    await backend.save(loc, changed(again.project, '{"schema":1,"x":2}\n'), { previous: again });
    expect(git("ls-files")).not.toContain("sessions");
  });

  it("loads the branch asked for, not the one checked out", async () => {
    const { repo, git, backend } = start();
    const loc = localGitLocator({ repoPath: repo, subpath: "part", branch: "main" }, "directory");
    await backend.save(loc, project());
    git("checkout", "-q", "-b", "other");
    await backend.save(localGitLocator({ repoPath: repo, subpath: "part", branch: "other" }, "directory"), changed(project(), '{"schema":1,"other":1}\n'), { force: true });
    expect(await backend.load(loc)).toMatchObject({ readOnly: true, project: { log: project().log } });
  });
});

/** A repository of one branch behind GitHub's API; `calls` holds what was asked. */
function github(files: Record<string, Uint8Array>) {
  const blobs = new Map(Object.values(files).map((b) => [gitBlobSha1(b), b]));
  const state = { tree: new Map(Object.entries(files).map(([p, b]) => [p, gitBlobSha1(b)])), head: 1, calls: [] as { url: string; init: RequestInit }[], beforeUpdate: () => undefined as void };
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
  let next = state.tree;
  const fetch = async (u: string | URL, init: RequestInit = {}) => {
    const url = String(u);
    state.calls.push({ url, init });
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (url.includes("/git/ref/heads/")) return json({ object: { sha: `c${state.head}` } });
    if (url.includes("/git/commits/")) return json({ sha: `c${state.head}`, tree: { sha: "t" } });
    if (url.includes("/git/trees/")) return json({ tree: [...state.tree].map(([p, sha]) => ({ path: p, type: "blob", sha, size: blobs.get(sha)!.length })) });
    if (url.includes("/git/blobs/")) return json({ content: bytesToBase64(blobs.get(url.split("/").at(-1)!)!), encoding: "base64" });
    if (url.endsWith("/git/blobs")) {
      const b = base64ToBytes(body.content);
      blobs.set(gitBlobSha1(b), b);
      return json({ sha: gitBlobSha1(b) }, 201);
    }
    if (url.endsWith("/git/trees")) {
      next = new Map(state.tree);
      for (const t of body.tree) t.sha ? next.set(t.path, t.sha) : next.delete(t.path);
      return json({ sha: "t2" }, 201);
    }
    if (url.endsWith("/git/commits")) return json({ sha: `c${state.head + 1}` }, 201);
    state.beforeUpdate();
    if (body.sha !== `c${state.head + 1}` && !body.force) return json({ message: "Update is not a fast forward" }, 422);
    [state.tree, state.head] = [next, state.head + 1];
    return json({ object: { sha: body.sha } });
  };
  return { state, backend: new GitHubBackend({ getToken: () => "ghp_x", fetch: fetch as never }) };
}

describe("GitHub", () => {
  const loc = githubLocator({ owner: "a", repo: "b", branch: "main", subpath: "" }, "directory", "b");
  const other = { ...Object.fromEntries(projectToEntries(project({ "audio.jsonl": text("theirs\n"), "sessions/s1.jsonl": text("t") }))), "assets/logo.svg": text("<svg/>"), "README.md": text("#") };

  it("asks before one design takes another's place, and then keeps none of its records", async () => {
    const { state, backend } = github(other);
    await expect(backend.save(loc, project())).rejects.toMatchObject({ code: "Conflict", message: "There is already a design at a/b (main)" });
    await backend.save(loc, { ...project(), log: '{"schema":1,"mine":1}\n' }, { force: true });
    expect([...state.tree.keys()].sort()).toEqual(["README.md", "assets/logo.svg", "log.jsonl", "manifest.json"]);
  });

  it("keeps the tracks of an earlier save that this one leaves out", async () => {
    const { state, backend } = github(other);
    const loaded = await backend.load(loc);
    await backend.save(loc, { ...loaded.project, log: '{"schema":1,"x":1}\n' }, { previous: loaded, includeSessions: false });
    expect(state.tree.has("sessions/s1.jsonl")).toBe(true);
  });

  it("keeps the tracks of a design kept as one file, and adds none", async () => {
    const zip = githubLocator({ owner: "a", repo: "b", branch: "main", subpath: "part.nuocad" }, "zip", "part");
    const { backend } = github({ "part.nuocad": writeProject(project({ "sessions/s1.jsonl": text("t") })) });
    const loaded = await backend.load(zip);
    const files = new Map([...loaded.project.files, ["sessions/s2.jsonl", text("new")]]);
    const saved = await backend.save(zip, { ...loaded.project, log: '{"schema":1,"x":1}\n', files }, { previous: loaded, includeSessions: false });
    expect([...(await backend.load(zip)).project.files.keys()]).toEqual(["sessions/s1.jsonl"]);
    expect(saved.entryDigests!.has("sessions/s1.jsonl")).toBe(true);
  });

  // GitHub has LOG.JSONL and log.jsonl side by side, so this is no project whose records may go.
  it("takes no folder for a project by names in another case", async () => {
    const { state, backend } = github({ "manifest.json": text('{"format":"nuocad-project/1"}'), "LOG.JSONL": text("x"), "audio.jsonl": text("theirs") });
    await expect(backend.save(loc, project())).rejects.toMatchObject({ code: "Conflict" });
    expect(state.tree.has("audio.jsonl")).toBe(true);
  });

  // Force Overwrite means the files, never the branch: a push between reading its head and moving it would be lost.
  it("never drops a commit pushed meanwhile, and never asks the browser's cache", async () => {
    const { state, backend } = github(other);
    state.beforeUpdate = () => void state.head++;
    await expect(backend.save(loc, project(), { force: true })).rejects.toMatchObject({ code: "Conflict" });
    expect(state.calls.every((c) => c.init.cache === "no-store")).toBe(true);
    expect(JSON.parse(String(state.calls.at(-1)!.init.body)).force).toBe(false);
  });

  it("lists every repository of a token", async () => {
    const repo = (i: number) => ({ name: `r${i}`, full_name: `a/r${i}`, description: null, private: false, default_branch: "main", updated_at: "", owner: { login: "a" } });
    const backend = new GitHubBackend({ getToken: () => "ghp_x", fetch: async (u) => new Response(JSON.stringify(new URL(String(u)).searchParams.get("page") === "1" ? Array.from({ length: 100 }, (_, i) => repo(i)) : [repo(100)])) });
    expect(await backend.listUserRepos()).toHaveLength(101);
  });
});

describe("cloud services", () => {
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

  it("list every page, and the designs in the app folder's folders", async () => {
    const dbx = new DropboxBackend({ getToken: () => "t", fetch: async (u) => json(String(u).endsWith("/continue") ? { entries: [{ ".tag": "file", name: "b.nuocad", path_display: "/parts/b.nuocad" }], has_more: false } : { entries: [{ ".tag": "file", name: "a.nuocad", path_display: "/a.nuocad" }], cursor: "c", has_more: true }) });
    expect((await dbx.list({ recursive: true })).map((x) => x.name)).toEqual(["a", "parts/b"]);

    const drive = new GoogleDriveBackend({ getToken: () => "t", fetch: async (u) => {
      const q = new URL(String(u)).searchParams;
      expect(q.get("q")).not.toContain("contains"); // which finds only what a name begins with
      return json(q.get("pageToken") ? { files: [{ id: "2", name: "b.nuocad" }] } : { files: [{ id: "1", name: "a.nuocad" }, { id: "3", name: "x.txt" }], nextPageToken: "n" });
    } });
    expect((await drive.list()).map((x) => x.name)).toEqual(["a", "b"]);

    const od = new OneDriveBackend({ getToken: () => "t", apiBase: "https://g", fetch: async (u) => {
      const url = String(u);
      if (url === "https://g/next") return json({ value: [{ id: "2", name: "b.nuocad", file: {} }] });
      if (url.includes(":/parts:")) return json({ value: [{ id: "3", name: "c.nuocad", file: {} }] });
      return json({ value: [{ id: "1", name: "parts", folder: {} }], "@odata.nextLink": "https://g/next" });
    } });
    expect((await od.list()).map((x) => x.name)).toEqual(["b", "parts/c"]);
  });

  it("OneDrive compares the version again when a large upload begins", async () => {
    let asked: Record<string, string> = {};
    const od = new OneDriveBackend({ getToken: () => "t", fetch: async (u, init) => {
      if (!String(u).endsWith("/createUploadSession")) return json({ eTag: "e1" });
      asked = init!.headers as Record<string, string>;
      return json({ error: { message: "changed" } }, 412);
    } });
    const big = crypto.getRandomValues(new Uint8Array(65536));
    const bytes = new Uint8Array(5 * 2 ** 20);
    for (let i = 0; i < bytes.length; i += big.length) bytes.set(crypto.getRandomValues(big), i);
    await expect(od.save(onedriveLocator("a", "1"), project({ [assetName(bytes, "bin")]: bytes }), { previous: { revisionToken: "e1" } })).rejects.toMatchObject({ code: "Conflict" });
    expect(asked["If-Match"]).toBe("e1");
  });

  it("give up on one that doesn't answer, and stop when told to", async () => {
    vi.useFakeTimers();
    try {
      const hung = (_u: string | URL, init?: RequestInit) => new Promise<Response>((_, no) => init!.signal!.addEventListener("abort", () => no(new DOMException("x", "AbortError"))));
      const late = expect(safeFetch(hung as never, "https://api.example.com/x?token=1")).rejects.toMatchObject({ code: "Network", message: "api.example.com did not answer in time" });
      await vi.advanceTimersByTimeAsync(61_000);
      await late;
      // Headers and then nothing: a body that doesn't end would hold up every later save.
      const half = new Response(new ReadableStream({ start: (c) => c.enqueue(text("{")) }));
      const stalled = expect(safeFetch(async () => half, "https://api.example.com").then((r) => r.text())).rejects.toMatchObject({ code: "Network", message: "api.example.com stopped answering" });
      await vi.advanceTimersByTimeAsync(61_000);
      await stalled;
      const stop = new AbortController();
      const stopped = expect(safeFetch(hung as never, "https://api.example.com", { signal: stop.signal })).rejects.toMatchObject({ code: "Cancelled" });
      stop.abort();
      await stopped;
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers without a body stay as they are", async () => {
    const res = { status: 204, body: new ReadableStream() } as unknown as Response; // as Chromium has them
    expect(await safeFetch(async () => res, "https://api.example.com")).toBe(res);
  });

  it("Google Drive's file keeps the name it got there, and is not written in the trash", async () => {
    let trashed = false;
    const sent: string[] = [];
    const drive = new GoogleDriveBackend({ getToken: () => "t", fetch: async (_u, init) => {
      if (init?.method === "PATCH") sent.push(String(init.body));
      return json({ id: "1", name: "renamed.nuocad", headRevisionId: "r1", trashed });
    } });
    const loc = gdriveLocator({ name: "a", fileId: "1" });
    expect((await drive.save(loc, project(), { previous: { revisionToken: "r1" } })).locator.displayName).toBe("renamed");
    expect(sent[0]).not.toContain("a.nuocad");
    trashed = true;
    for (const force of [false, true]) await expect(drive.save(loc, project(), { previous: { revisionToken: "r1" }, force })).rejects.toMatchObject({ code: "NotFound" });
    expect(sent).toHaveLength(1);
  });

  it("Google Drive's locator without a file never counts as an update", async () => {
    const methods: string[] = [];
    const drive = new GoogleDriveBackend({ getToken: () => "t", fetch: async (_u, init) => (methods.push(init!.method!), json({ id: "1", name: "a.nuocad" })) });
    await drive.save(gdriveLocator({ name: "a" }), project());
    expect(methods).toEqual(["POST"]);
  });
});

describe("S3", () => {
  const cfg = { endpoint: "https://s3.example.test/", bucket: "parts", region: "auto", accessKeyId: "k", secretAccessKey: "s" };
  /** A bucket; `etag`: whether a page may read that header, `conditions`: whether the server knows If-None-Match. */
  function bucket(o: { etag?: boolean; conditions?: boolean; list?: boolean } = {}) {
    const objects = new Map<string, { bytes: Uint8Array; rev: number }>();
    const puts: string[] = [];
    const fetch = async (u: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(u));
      const h = init.headers as Record<string, string>;
      const headers = (rev: number) => (o.etag === false ? undefined : { etag: `"${rev}"` });
      if (url.searchParams.has("list-type")) {
        if (o.list === false) return new Response("denied", { status: 403 });
        const keys = [...objects.keys()].filter((k) => k.startsWith(url.searchParams.get("prefix") ?? "")).sort();
        const from = Number(url.searchParams.get("continuation-token") ?? 0);
        const more = from + 1 < keys.length ? `<NextContinuationToken>${from + 1}</NextContinuationToken>` : "";
        return new Response(`<R>${keys.slice(from, from + 1).map((k) => `<Contents><Key>${k}</Key><ETag>&quot;${objects.get(k)!.rev}&quot;</ETag></Contents>`).join("")}${more}</R>`);
      }
      const key = url.pathname.split("/").slice(1).join("/");
      const there = objects.get(key.replace(/^parts\//, ""));
      if (init.method !== "PUT") return there ? new Response(init.method === "HEAD" ? null : (there.bytes as BodyInit), { headers: headers(there.rev)! }) : new Response("none", { status: 404 });
      if ((h["if-none-match"] || h["if-match"]) && o.conditions === false) return new Response("NotImplemented", { status: 501 });
      if ((h["if-none-match"] && there) || (h["if-match"] && h["if-match"] !== `"${there?.rev}"`)) return new Response("PreconditionFailed", { status: 412 });
      puts.push(key);
      const rev = (there?.rev ?? 0) + 1;
      objects.set(key.replace(/^parts\//, ""), { bytes: new Uint8Array(init.body as Uint8Array), rev });
      return new Response(null, { headers: headers(rev)! });
    };
    return { objects, puts, fetch: fetch as never };
  }

  it.each([{}, { conditions: false }, { list: false }])("never puts a new design over another (%o)", async (o) => {
    const b = bucket(o);
    const s3 = new S3Backend({ getConfig: () => cfg, fetch: b.fetch });
    const loc = s3Locator("a", "parts", cfg.endpoint);
    const saved = await s3.save(loc, project());
    await expect(s3.save(loc, project())).rejects.toMatchObject({ code: "Conflict" });
    await s3.save(loc, project(), { previous: saved });
    await s3.save(loc, project(), { force: true });
    expect(b.objects.get("a.nuocad")!.rev).toBe(3);
  });

  it("notices a change elsewhere also when the ETag header is hidden, or says that it can't", async () => {
    const listed = bucket({ etag: false });
    const s3 = new S3Backend({ getConfig: () => cfg, fetch: listed.fetch });
    const loc = s3Locator("a", "parts", cfg.endpoint);
    const saved = await s3.save(loc, project());
    expect(saved).toMatchObject({ revisionToken: '"1"' });
    listed.objects.get("a.nuocad")!.rev = 7;
    await expect(s3.save(loc, project(), { previous: saved })).rejects.toMatchObject({ code: "Conflict" });

    const blind = new S3Backend({ getConfig: () => cfg, fetch: bucket({ etag: false, list: false }).fetch });
    const first = await blind.save(loc, project());
    expect(first.warnings).toEqual([expect.stringContaining("ETag")]);
    expect((await blind.save(loc, project(), { previous: first })).warnings).toHaveLength(1); // saved all the same
  });

  it("takes no newer revision for the one it read", async () => {
    const b = bucket({ etag: false });
    let after = () => undefined as void;
    const fetch = (async (u: string, init?: RequestInit) => {
      const res = await (b.fetch as (u: string, init?: RequestInit) => Promise<Response>)(u, init);
      if (init?.method === "GET" && !u.includes("list-type")) after();
      return res;
    }) as never;
    const s3 = new S3Backend({ getConfig: () => cfg, fetch });
    const loc = s3Locator("a", "parts", cfg.endpoint);
    await s3.save(loc, project());
    after = () => {
      after = () => undefined;
      b.objects.set("a.nuocad", { bytes: writeProject({ ...project(), log: '{"schema":1,"theirs":1}\n' }), rev: 2 });
    };
    expect(await s3.load(loc)).toMatchObject({ revisionToken: '"2"', project: { log: '{"schema":1,"theirs":1}\n' } });
  });

  it("compares before a save back where the server knows no conditions", async () => {
    const b = bucket({ conditions: false });
    const s3 = new S3Backend({ getConfig: () => cfg, fetch: b.fetch });
    const saved = await s3.save(s3Locator("a", "parts", cfg.endpoint), project());
    const again = await s3.save(saved.locator, project(), { previous: saved });
    expect(again.revisionToken).toBe('"2"');
    b.objects.get("a.nuocad")!.rev = 7;
    await expect(s3.save(saved.locator, project(), { previous: again })).rejects.toMatchObject({ code: "Conflict" });
  });

  it("reads the numeric references a server may write in its list", () => {
    expect(parseListObjectsXml("<Contents><Key>Erik&#39;s &amp;#34; part.nuocad</Key><ETag>&#34;e1&#x22;</ETag></Contents>")).toEqual([{ key: "Erik's &#34; part.nuocad", etag: '"e1"' }]);
  });

  it("saves back to the bucket a design is from, whatever the settings name by now", async () => {
    const b = bucket();
    let now = cfg;
    const s3 = new S3Backend({ getConfig: () => now, fetch: b.fetch });
    const saved = await s3.save(s3Locator("a", "parts", cfg.endpoint), project());
    now = { ...cfg, bucket: "others" };
    await s3.save(saved.locator, project(), { previous: saved });
    expect(b.puts).toEqual(["parts/a.nuocad", "parts/a.nuocad"]);
    now = { ...cfg, endpoint: "https://elsewhere.test" };
    await expect(s3.save(saved.locator, project(), { previous: saved })).rejects.toThrow("https://s3.example.test");
  });

  it("lists every page", async () => {
    const b = bucket();
    const s3 = new S3Backend({ getConfig: () => cfg, fetch: b.fetch });
    for (const k of ["a", "b", "c"]) await s3.save(s3Locator(k, "parts", cfg.endpoint), project());
    expect((await s3.list()).map((x) => x.name)).toEqual(["a", "b", "c"]);
  });
});
