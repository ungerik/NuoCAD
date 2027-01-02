// component.edit_in_place, component.paste_from_design and inspect.where_used through the MCP server's tools over real
// files: what is written, what stays as it was when something is in the way, and which designs of a folder use one.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { linkHandlers, nodeDesignReader, nodeDesignTarget, nodeDesignWriter, nodeFileHandlers, nodeLinkedDesignReader, nodeLinkFiles, nodeStepReader, nodeWhereUsed } from "../src/lib/mcp-server.js";
import { readDesignFile, writeProject } from "../src/project/container.js";
import { designContent } from "../src/project/content.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

type P = Record<string, any>;
interface Served {
  readonly call: (tool: string, args: P) => Promise<P>;
  readonly change: (tool: string, args: P) => Promise<P>;
  readonly run: (id: string, params?: P) => Promise<P>;
  readonly read: (id: string, params?: P) => Promise<P>;
  readonly file: (id: string, params?: P) => Promise<P>;
  readonly links: () => Promise<P[]>;
  readonly height: (body: string) => Promise<number>;
}
type Options = { readonly limits?: NonNullable<Parameters<typeof nodeWhereUsed>[0]["limits"]>; readonly write?: (file: string) => void };

/** A server over a design of its own in `dir`. */
async function server(dir: string, more: Options = {}): Promise<Served> {
  const ctx = toolContext(await loadCadRuntime());
  let file: string | null = null;
  const own = () => file, projectDir = () => (file === null ? null : path.dirname(file));
  const stepFiles = nodeStepReader({ root: dir, projectDir }), linkFiles = nodeLinkFiles({ root: dir, projectDir, own }), linkedDesigns = nodeLinkedDesignReader({ root: dir, projectDir, own });
  const writer = nodeDesignWriter({ root: dir });
  const tools = nuocadTools({
    stepFiles,
    linkFiles,
    linkedDesigns,
    designFiles: nodeDesignReader({ root: dir }),
    designTarget: nodeDesignTarget({ root: dir, projectDir }),
    designWriter: more.write ? { ...writer, replace: (f, edit) => (more.write!(f), writer.replace(f, edit)) } : writer,
    whereUsed: nodeWhereUsed({ root: dir, own, ...(more.limits ? { limits: more.limits } : {}) }),
    files: { ...nodeFileHandlers({ root: dir, onFile: (f) => void (file = f) }), ...linkHandlers(linkFiles, stepFiles, linkedDesigns) },
  });
  const call = async (tool: string, args: P): Promise<P> => (await callTool(tools, tool, args, ctx)).structured as P;
  const change = async (tool: string, args: P) => call(tool, { intent: "a step", expected_revision: (await call("get_state", {}))["revision"], ...args });
  const good = (r: P): P => {
    expect(r["error"]).toBeUndefined();
    return r;
  };
  const read = async (id: string, params: P = {}) => good(await call("read", { id, params }))["value"] as P;
  return {
    call,
    change,
    read,
    run: async (id, params = {}) => good(await change("execute", { id, params })),
    file: async (id, params = {}) => good(await call("file", { id, params })),
    links: async () => (await read("component.links"))["links"] as P[],
    height: async (body) => ((await read("component.properties", { component: "root" }))["bodies"] as P[]).find((b) => b["name"] === body)!["bbox"].max[2] as number,
  };
}
const folder = (): string => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-other-designs-")));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const contentOf = (file: string): string => designContent(fs.readFileSync(file))!;

/** bar.nuocad, a bar 5 mm high, and whole.nuocad, which shows it twice; the server over the second one. */
async function pair(more: Options = {}) {
  const dir = folder(), part = await server(dir), whole = await server(dir, more);
  const bar = (await part.run("solid.box", { corner: [0, 0, 0], length: 40, width: 10, height: 5, name: "Bar" }))["feature"] as string;
  await part.file("file.save", { path: "bar.nuocad", results: "measures" });
  const link = (await whole.run("component.insert_design", { path: "bar.nuocad", name: "Bar" }))["component"] as string;
  await whole.run("occurrence.copy", { component: link, parent: "root", translate: [0, 50, 0] });
  await whole.file("file.save", { path: "whole.nuocad" });
  const file = path.join(dir, "bar.nuocad"), content = contentOf(file);
  const edit = (height: number, rest: P = {}) => ({ component: "Bar", expected_definition: content, steps: [{ amend: bar, params: { height } }], ...rest });
  return { dir, part, whole, bar, file, content, edit };
}

describe("component.edit_in_place over files", () => {
  it("is shown with its file by edit.try, then changes both and leaves what else the file holds", async () => {
    const { whole, file, content, edit, dir } = await pair();
    const kept = readDesignFile(fs.readFileSync(file));
    if (!kept.ok) throw new Error(kept.what);
    fs.writeFileSync(file, writeProject({ ...kept.project, files: new Map([...kept.project.files, ["notes.txt", new TextEncoder().encode("keep me")]]) }));
    const before = fs.readFileSync(file);
    const tried = await whole.read("edit.try", { id: "component.edit_in_place", params: edit(8) });
    expect(tried["would"]).toBe("land");
    expect(JSON.stringify(tried)).toContain(JSON.stringify(file));
    expect(JSON.stringify(tried["apply"])).not.toContain('"host"');
    expect(fs.readFileSync(file).equals(before)).toBe(true);

    const r = await whole.run("component.edit_in_place", edit(8));
    expect(r).toMatchObject({ destination: { kind: "file", file }, definition: { content_before: content, content: contentOf(file) } });
    expect(r["placements"]).toHaveLength(2);
    expect(await whole.height("Bar")).toBe(8);
    expect(await whole.links()).toEqual([expect.objectContaining({ file, changed: false, content: contentOf(file) })]);
    const now = readDesignFile(fs.readFileSync(file));
    if (!now.ok) throw new Error(now.what);
    expect(new TextDecoder().decode(now.project.files.get("notes.txt"))).toBe("keep me");
    expect(now.project.files.has("results.json")).toBe(false);
    const again = await server(dir);
    await again.file("doc.open", { path: "bar.nuocad" });
    expect(await again.height("Bar")).toBe(8);
    // An undo here leaves the file, and the link then says that the file is another one than the copy.
    await whole.change("execute", { id: "edit.undo" });
    expect(await whole.height("Bar")).toBe(5);
    expect(await whole.links()).toEqual([expect.objectContaining({ changed: true })]);
  });

  it("writes nothing and changes nothing where the file says something else, is read-only or gone", async () => {
    const { whole, part, file, edit } = await pair();
    await part.run("solid.box", { corner: [0, 20, 0], length: 5, width: 5, height: 5, name: "More" });
    await part.file("file.save");
    const theirs = fs.readFileSync(file);
    expect((await whole.change("execute", { id: "component.edit_in_place", params: edit(8) }))["error"]).toMatchObject({ code: "Conflict", sideEffects: "none" });
    expect(fs.readFileSync(file).equals(theirs)).toBe(true);
    await whole.file("component.update_links");
    const params = edit(8, { expected_definition: contentOf(file) });
    fs.chmodSync(file, 0o444);
    expect((await whole.change("execute", { id: "component.edit_in_place", params }))["error"]).toMatchObject({ code: "Disabled", what: expect.stringContaining("read-only") });
    fs.chmodSync(file, 0o644);
    fs.rmSync(file);
    expect((await whole.change("execute", { id: "component.edit_in_place", params }))["error"]).toMatchObject({ code: "Disabled" });
    expect(await whole.height("Bar")).toBe(5);
    await whole.run("component.edit_in_place", { ...params, destination: "here" });
    expect(await whole.height("Bar")).toBe(8);
  });

  it("takes its change back where the file changed while it was made, or can't be written", async () => {
    let meddle: ((file: string) => void) | null = null;
    const { whole, part, file, edit } = await pair({ write: (f) => meddle?.(f) });
    await part.run("solid.box", { corner: [0, 20, 0], length: 5, width: 5, height: 5, name: "More" });
    await part.file("file.save", { path: "other.nuocad" });
    meddle = (f) => fs.copyFileSync(path.join(path.dirname(f), "other.nuocad"), f);
    const e = (await whole.change("execute", { id: "component.edit_in_place", params: edit(8) }))["error"];
    expect(e).toMatchObject({ code: "Conflict", sideEffects: "none" });
    expect(contentOf(file)).toBe(contentOf(path.join(path.dirname(file), "other.nuocad")));
    expect(await whole.height("Bar")).toBe(5);
    await whole.file("component.update_links");
    meddle = () => {
      throw new Error("the disk is full");
    };
    expect((await whole.change("execute", { id: "component.edit_in_place", params: edit(8, { expected_definition: contentOf(file) }) }))["error"]).toMatchObject({ code: "Internal", what: expect.stringContaining("the disk is full"), sideEffects: "none" });
    expect(await whole.height("Bar")).toBe(5);
  });

  it("finishes writing when it is sent again after a lost reply, and answers the same", async () => {
    const { whole, file, content, edit } = await pair(), old = fs.readFileSync(file);
    const call = { id: "component.edit_in_place", params: edit(8), operationId: "once", expected_revision: (await whole.call("get_state", {}))["revision"] };
    const first = await whole.change("execute", call);
    expect(first["error"]).toBeUndefined();
    const written = fs.readFileSync(file);
    expect(await whole.change("execute", call)).toEqual(first);
    expect(fs.readFileSync(file).equals(written)).toBe(true);
    // As if the server had stopped between the change and the file.
    fs.writeFileSync(file, old);
    expect(contentOf(file)).toBe(content);
    expect(await whole.change("execute", call)).toEqual(first);
    expect(contentOf(file)).toBe(first["definition"].content);
    // Changed by someone else since: the edit made here then is not taken back for it.
    fs.copyFileSync(path.join(path.dirname(file), "whole.nuocad"), file);
    expect((await whole.change("execute", call))["error"]).toMatchObject({ code: "Conflict", sideEffects: "none" });
    expect(await whole.height("Bar")).toBe(8);
  });

  it("never writes the file of an edit that is not in the design any more", async () => {
    let broken = true;
    const { whole, file, edit } = await pair({ write: () => { if (broken) throw new Error("the disk is full"); } }), old = fs.readFileSync(file);
    const call = { id: "component.edit_in_place", params: edit(8), operationId: "once", expected_revision: (await whole.call("get_state", {}))["revision"] };
    const failed = (await whole.change("execute", call))["error"];
    expect(failed).toMatchObject({ code: "Internal", sideEffects: "none", recovery: expect.stringContaining("edit.redo") });
    expect(failed.context.revision).toBe((await whole.call("get_state", {}))["revision"]);
    broken = false;
    expect((await whole.change("execute", call))["error"]).toMatchObject({ code: "BadParams", context: { pointer: "/operationId" } });
    expect(fs.readFileSync(file).equals(old)).toBe(true);
    expect(await whole.height("Bar")).toBe(5);
    expect((await whole.change("execute", { ...call, operationId: "twice", expected_revision: failed.context.revision }))["error"]).toBeUndefined();
    expect(contentOf(file)).toBe((await whole.links())[0]!["content"]);
  });

  it("lets one writer replace a file at a time, and takes over a lock that was left behind", async () => {
    const { dir, file, edit, whole } = await pair(), lock = path.join(dir, ".bar.nuocad.lock"), old = fs.readFileSync(file);
    fs.writeFileSync(lock, "another");
    const e = (await whole.change("execute", { id: "component.edit_in_place", params: edit(8) }))["error"];
    expect(e).toMatchObject({ code: "Internal", what: expect.stringContaining("another program is writing it"), sideEffects: "none" });
    expect(fs.readFileSync(file).equals(old)).toBe(true);
    expect(fs.readFileSync(lock, "utf8")).toBe("another");
    const long = new Date(Date.now() - 60_000);
    fs.utimesSync(lock, long, long);
    await whole.run("component.edit_in_place", edit(8));
    expect(fs.readdirSync(dir).sort()).toEqual(["bar.nuocad", "whole.nuocad"]);
  });

  it("says of a save that finds its file locked that nothing was written", async () => {
    const { dir, whole } = await pair(), lock = path.join(dir, ".whole.nuocad.lock"), old = fs.readFileSync(path.join(dir, "whole.nuocad"));
    await whole.run("solid.box", { corner: [0, 0, 20], length: 1, width: 1, height: 1, name: "Dot" });
    fs.writeFileSync(lock, "another");
    expect((await whole.call("file", { id: "file.save", params: {} }))["error"]).toMatchObject({ code: "Conflict", sideEffects: "none", what: expect.stringContaining("another program is writing it") });
    expect(fs.readFileSync(path.join(dir, "whole.nuocad")).equals(old)).toBe(true);
    fs.rmSync(lock);
    await whole.file("file.save", {});
  });

  it("leaves the file alone where its turn was taken meanwhile, and gives up on a lock it can't take away", async () => {
    const { dir, file, edit, whole } = await pair(), lock = path.join(dir, ".bar.nuocad.lock"), old = fs.readFileSync(file);
    const said = async () => (await whole.change("execute", { id: "component.edit_in_place", params: { ...edit(8), expected_definition: contentOf(file) } }))["error"];
    // A writer that slept: another one took its lock for left behind.
    const write = fs.writeFileSync;
    const slept = vi.spyOn(fs, "writeFileSync").mockImplementation((...a: Parameters<typeof write>) => { write(...a); if (a[0] === lock) write(lock, "another"); });
    try {
      expect((await said()).what).toContain("another program took its turn");
    } finally {
      slept.mockRestore();
    }
    expect(fs.readFileSync(file).equals(old)).toBe(true);
    expect(fs.readFileSync(lock, "utf8")).toBe("another");
    // One that is old and whose program still runs is no lock left behind; one of a program that ended is.
    fs.rmSync(lock);
    let held = "";
    const seen = vi.spyOn(fs, "writeFileSync").mockImplementation((...a: Parameters<typeof write>) => { write(...a); if (a[0] === lock) held = String(a[1]); });
    try {
      await whole.run("component.edit_in_place", edit(8));
    } finally {
      seen.mockRestore();
    }
    const [computer, pid, since, turn] = held.split(" ");
    expect([pid, turn?.length]).toEqual([String(process.pid), 36]);
    const aged = new Date(Date.now() - 60_000), next = { ...edit(9), expected_definition: contentOf(file) };
    write(lock, `${computer} ${process.ppid} 1 another`);
    fs.utimesSync(lock, aged, aged);
    expect((await whole.change("execute", { id: "component.edit_in_place", params: next }))["error"].what).toContain("another program is writing it");
    // Another thread of this very program, and an earlier program that had its number.
    write(lock, `${computer} ${pid} ${since} another`);
    fs.utimesSync(lock, aged, aged);
    expect((await whole.change("execute", { id: "component.edit_in_place", params: next }))["error"].what).toContain("another program is writing it");
    write(lock, `${computer} ${pid} ${Number(since) - 100} another`);
    fs.utimesSync(lock, aged, aged);
    await whole.run("component.edit_in_place", next);
    expect(fs.existsSync(lock)).toBe(false);
    write(lock, "another");
    const last = fs.readFileSync(file);
    const long = new Date(Date.now() - 60_000), move = fs.renameSync;
    fs.utimesSync(lock, long, long);
    const fixed = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => { if (from === lock) throw new Error("not permitted"); move(from, to); });
    try {
      expect((await said()).what).toContain("another program is writing it");
    } finally {
      fixed.mockRestore();
    }
    expect(fs.readFileSync(file).equals(last)).toBe(true);
  });

  it("writes a new file and links it, and is no part of a batch", async () => {
    const { whole, file, content, edit, dir } = await pair();
    const taken = await whole.change("execute", { id: "component.edit_in_place", params: edit(8, { destination: "new_file", path: "bar.nuocad" }) });
    expect(taken["error"]).toMatchObject({ code: "Disabled" });
    const r = await whole.run("component.edit_in_place", edit(8, { destination: "new_file", path: "tall.nuocad" }));
    expect(r["destination"]).toEqual({ kind: "new_file", file: path.join(dir, "tall.nuocad") });
    expect(contentOf(path.join(dir, "tall.nuocad"))).toBe(r["definition"].content);
    expect(contentOf(file)).toBe(content);
    expect(await whole.links()).toEqual([expect.objectContaining({ file: path.join(dir, "tall.nuocad"), relative: "tall.nuocad", changed: false })]);
    const steps = [{ id: "component.edit_in_place", params: edit(9) }];
    expect((await whole.change("batch", { steps }))["error"]).toMatchObject({ code: "BadParams", context: { pointer: "/steps/0/id" } });
    expect((await whole.call("read", { id: "edit.try", params: { steps } }))["error"]).toMatchObject({ code: "BadParams" });
  });
});

describe("component.paste_from_design over files", () => {
  it("takes a body of a file named by its path, in a call of its own and in a batch, and keeps no copy of the file", async () => {
    const { dir, file } = await pair(), ops = await server(dir);
    const params = { path: "bar.nuocad", objects: [{ body: "Bar" }] };
    const tried = await ops.read("edit.try", { id: "component.paste_from_design", params });
    expect(tried).toMatchObject({ would: "land", apply: expect.anything() });
    expect(JSON.stringify(tried["apply"])).toContain('"bar.nuocad"');
    const r = await ops.run("component.paste_from_design", params);
    expect(r["source"]).toMatchObject({ file: "bar.nuocad", content: contentOf(file) });
    const b = await ops.change("batch", { steps: [{ id: "component.create", params: { name: "Shelf" } }, { id: "component.paste_from_design", params: { ...params, into: "$0" } }] });
    expect(b["error"]).toBeUndefined();
    await ops.file("file.save", { path: "mine.nuocad" });
    const saved = readDesignFile(fs.readFileSync(path.join(dir, "mine.nuocad")));
    if (!saved.ok) throw new Error(saved.what);
    expect([...saved.project.files.keys()].filter((n) => n.endsWith(".nuocad"))).toEqual([]);
    expect((await ops.change("execute", { id: "component.paste_from_design", params: { ...params, path: "nothing.nuocad" } }))["error"]).toMatchObject({ code: "BadParams", context: { pointer: "/params/path" } });
  });
});

describe("inspect.where_used", () => {
  /** bar ← whole ← site, and site links bar itself too, all in `dir`. */
  async function collection(more: Options = {}) {
    const p = await pair(more), site = await server(p.dir, more);
    fs.mkdirSync(path.join(p.dir, "sites"));
    await site.run("component.insert_design", { path: "whole.nuocad", name: "Whole" });
    await site.run("component.insert_design", { path: "bar.nuocad", name: "Spare", translate: [0, -50, 0] });
    await site.file("file.save", { path: "sites/site.nuocad" });
    return { ...p, site, siteFile: path.join(p.dir, "sites", "site.nuocad"), wholeFile: path.join(p.dir, "whole.nuocad") };
  }

  it("names every design that uses one, where it stands there, and which revision each holds", async () => {
    const { whole, file, content, siteFile, wholeFile, dir } = await collection();
    const r = await whole.read("inspect.where_used", { path: "bar.nuocad" });
    expect(r).toMatchObject({ path: file, content, root: dir, order: [wholeFile, siteFile], warnings: [] });
    expect(r["parents"].map((p: P) => [p["path"], p["depth"]])).toEqual([[siteFile, 1], [wholeFile, 1]]);
    const [site, mid] = r["parents"];
    expect(mid.uses).toEqual([expect.objectContaining({ file, name: "Bar", found_by: "path", copy: expect.objectContaining({ state: "current", content }) })]);
    expect(mid.uses[0].placements.map((p: P) => p["label"])).toEqual(["Bar:1", "Bar:2"]);
    expect(mid.holds).toEqual([{ through: [file], copies: 2, copy: expect.objectContaining({ state: "current" }) }]);
    expect(site.uses.map((u: P) => [u["file"], u["name"]])).toEqual([[wholeFile, "Whole"], [file, "Spare"]]);
    expect(site.holds).toEqual([{ through: [wholeFile, file], copies: 2, copy: expect.anything() }, { through: [file], copies: 1, copy: expect.anything() }]);
    expect(r["coverage"]).toMatchObject({ designs: 3, folders: 2, unreadable: [], truncated: [], unresolved_links: [] });
    // By default the design that is open, which only the site uses.
    expect((await whole.read("inspect.where_used"))["parents"].map((p: P) => p["path"])).toEqual([siteFile]);
    expect((await whole.read("inspect.where_used", { path: "bar.nuocad", root: "sites" }))["parents"]).toHaveLength(1);
  });

  it("tells the copies of a changed design apart: earlier, later, parted, and what a design used before", async () => {
    const { whole, part, file, edit, wholeFile, siteFile } = await collection(), first = fs.readFileSync(file);
    const r = await whole.run("component.edit_in_place", edit(8));
    await whole.file("file.save");
    const now = await whole.read("inspect.where_used", { path: "bar.nuocad", earlier: true });
    const of = (p: string, all = now) => all["parents"].find((x: P) => x["path"] === p);
    expect(of(wholeFile).uses[0].copy).toMatchObject({ state: "current", revision: r["definition"].revision });
    expect(of(wholeFile).earlier.map((e: P) => [e["copy"].state, e["to_revision"] === null])).toEqual([["earlier", false], ["current", true]]);
    // The site holds the old bar itself, and the old bar in its copy of the whole.
    expect(of(siteFile).holds.map((h: P) => h["copy"].state)).toEqual(["earlier", "earlier"]);
    expect(of(siteFile).uses.find((u: P) => u["file"] === wholeFile).copy.state).toBe("earlier");
    expect(now["formerly"]).toEqual([]);
    // The file goes back: the whole's copy goes on further. Then it parts from it.
    fs.writeFileSync(file, first);
    expect(of(wholeFile, await whole.read("inspect.where_used", { path: "bar.nuocad" })).uses[0].copy.state).toBe("later");
    await part.run("solid.box", { corner: [0, 20, 0], length: 5, width: 5, height: 5, name: "More" });
    await part.file("file.save");
    expect(of(wholeFile, await whole.read("inspect.where_used", { path: "bar.nuocad" })).uses[0].copy).toMatchObject({ state: "diverged", revision: 1 });
    // Linked no more, and only its history says so.
    await whole.run("component.delete", { component: "Bar" });
    await whole.file("file.save");
    const after = await whole.read("inspect.where_used", { path: "bar.nuocad", earlier: true });
    expect(of(wholeFile, after)).toBeUndefined();
    expect(after["formerly"].map((f: P) => f["path"])).toEqual([wholeFile]);
  });

  it("finds a use whose component was put under one made after it, and dates the end of one by its component's deletion", async () => {
    const { whole, file, dir } = await pair();
    const late = (await whole.run("component.create", { name: "Late" }))["feature"] as string;
    const at = ((await whole.read("inspect.where_used", { path: "bar.nuocad" }))["parents"] as P[])[0]!["uses"][0].placements[0].path as string[];
    await whole.run("occurrence.reparent", { occurrence: at[0], parent: late });
    await whole.file("file.save");
    const r = await whole.read("inspect.where_used", { path: "bar.nuocad" });
    expect(r["parents"][0].uses).toEqual([expect.objectContaining({ file, name: "Bar" })]);
    expect(r["parents"][0].uses[0].placements.map((p: P) => p["path"].length).sort()).toEqual([1, 2]);
    // The component goes, and the design goes on.
    const gone = (await whole.run("component.delete", { component: "Bar" }))["revision"] as number;
    await whole.run("solid.box", { corner: [0, 0, 0], length: 1, width: 1, height: 1, name: "Dot" });
    await whole.run("component.rename", { component: late, name: "Later" });
    await whole.file("file.save");
    const after = await whole.read("inspect.where_used", { path: "bar.nuocad", earlier: true });
    expect(after["parents"]).toEqual([]);
    expect(after["formerly"]).toMatchObject([{ path: path.join(dir, "whole.nuocad"), earlier: [{ to_revision: gone }] }]);
  });

  it("finds a design that was moved by its history, and says what it could not look at", async () => {
    const { whole, file, dir, wholeFile } = await collection();
    fs.mkdirSync(path.join(dir, "parts"));
    fs.renameSync(file, path.join(dir, "parts", "rod.nuocad"));
    fs.writeFileSync(path.join(dir, "broken.nuocad"), "no design");
    fs.writeFileSync(path.join(dir, "other.jsonl"), '{"a":1}\n');
    fs.symlinkSync(path.join(dir, "parts"), path.join(dir, "again"));
    fs.mkdirSync(path.join(dir, ".hidden"));
    const r = await whole.read("inspect.where_used", { path: "parts/rod.nuocad" });
    expect(r["parents"].map((p: P) => [p["path"] === wholeFile, p["uses"].at(-1).found_by])).toEqual([[false, "history"], [true, "history"]]);
    expect(r["coverage"]).toMatchObject({ unreadable: [{ path: path.join(dir, "broken.nuocad") }], unreadable_count: 1, not_entered: [path.join(dir, "again")], hidden_folders: 1, unresolved_links: [] });
    // Of another design the same links lead nowhere, which is said.
    const other = await server(dir);
    await other.run("solid.box", { corner: [0, 0, 0], length: 1, width: 1, height: 1, name: "Dot" });
    await other.file("file.save", { path: "dot.nuocad" });
    const none = await other.read("inspect.where_used");
    expect(none["parents"]).toEqual([]);
    expect(none["coverage"].unresolved_links.map((u: P) => [path.basename(u["path"]), u["why"]]).sort()).toEqual([["site.nuocad", "the file is gone"], ["whole.nuocad", "the file is gone"]]);
  });

  it("reads a design saved as a folder, without taking its copies for designs", async () => {
    const { whole, dir } = await pair();
    fs.mkdirSync(path.join(dir, "whole-folder"));
    const saved = readDesignFile(fs.readFileSync(path.join(dir, "whole.nuocad")));
    if (!saved.ok) throw new Error(saved.what);
    fs.writeFileSync(path.join(dir, "whole-folder", "log.jsonl"), saved.project.log);
    fs.writeFileSync(path.join(dir, "whole-folder", "manifest.json"), JSON.stringify(saved.project.manifest));
    fs.mkdirSync(path.join(dir, "whole-folder", "assets"), { recursive: true });
    for (const [name, bytes] of saved.project.files) if (name.startsWith("assets/")) fs.writeFileSync(path.join(dir, "whole-folder", name), bytes);
    const r = await whole.read("inspect.where_used", { path: "bar.nuocad" });
    expect(r["parents"].map((p: P) => path.basename(p["path"])).sort()).toEqual(["whole-folder", "whole.nuocad"]);
    expect(r["parents"].every((p: P) => p["holds"][0].copy.state === "current")).toBe(true);
    expect(r["coverage"].designs).toBe(3);
  });

  it("goes round a cycle once, and orders what it can", async () => {
    const { whole, dir, file, wholeFile, siteFile } = await collection();
    // No command makes one: the bar's own history is given a link to the site.
    const site = readDesignFile(fs.readFileSync(siteFile)), bar = readDesignFile(fs.readFileSync(file));
    if (!site.ok || !bar.ok) throw new Error("not read");
    const lines = site.project.log.trimEnd().split("\n").map((l) => JSON.parse(l)), own = bar.project.log.trimEnd().split("\n").map((l) => JSON.parse(l));
    const from = lines.slice(1, 1 + lines.findIndex((l) => l.entry?.command === "component.insert_design"));
    for (const l of from) own.push({ index: own.length - 1, parent: own.length - 2, revision: own.length, entry: JSON.parse(JSON.stringify(l.entry).replaceAll("whole.nuocad", "sites/site.nuocad")) });
    fs.writeFileSync(file, writeProject({ ...bar.project, log: own.map((l) => JSON.stringify(l)).join("\n") + "\n" }));
    const r = await whole.read("inspect.where_used", { path: "bar.nuocad" });
    expect(r["parents"].map((p: P) => p["path"])).toEqual([siteFile, wholeFile]);
    expect(r["parents"][0].cycle).toEqual([siteFile, file, siteFile]);
    expect(r["parents"][1].cycle).toEqual([wholeFile, file, siteFile, wholeFile]);
    expect(r["warnings"].join()).toContain("links itself");
    expect(r["order"]).toEqual([wholeFile, siteFile]);
    expect(r["coverage"].designs).toBe(3);
    expect(dir).toBe(r["root"]);
  });

  it("says which of its limits it reached, and refuses what is outside its folder", async () => {
    const { whole } = await collection({ limits: { designs: 2 } });
    expect((await whole.read("inspect.where_used", { path: "bar.nuocad" }))["coverage"].truncated).toEqual(["2 designs"]);
    const all = await collection();
    const near = await all.part.read("inspect.where_used", { max_depth: 1 });
    expect(near["coverage"].truncated).toEqual([]);
    const no = async (params: P) => (await all.whole.call("read", { id: "inspect.where_used", params }))["error"];
    expect(await no({ path: "nothing.nuocad" })).toMatchObject({ code: "BadParams", context: { pointer: "/path" } });
    expect(await no({ path: "bar.nuocad", root: os.homedir() })).toMatchObject({ code: "BadParams", context: { pointer: "/root" } });
    expect(await no({ max_depth: 0 })).toMatchObject({ code: "BadParams", context: { pointer: "/max_depth" } });
    const fresh = await server(all.dir);
    expect((await fresh.call("read", { id: "inspect.where_used" }))["error"]).toMatchObject({ code: "BadParams", context: { pointer: "/path" } });
    expect((await all.whole.call("read", { id: "inspect.where_used", limit_s: 1e-9 }))["error"]).toMatchObject({ code: "Stopped", sideEffects: "none" });
  });
});
