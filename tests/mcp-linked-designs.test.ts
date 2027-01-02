// Designs linked by an agent through the MCP server (step A3b of docs/plans/2026-11-18-extensions-mesh-assemblies.md): a
// design file named by its path, its changes brought in, a component written to a file of its own, and the package.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCadRuntime } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { linkHandlers, nodeDesignTarget, nodeFileHandlers, nodeLinkedDesignReader, nodeLinkFiles, nodeStepReader } from "../src/lib/mcp-server.js";
import { designContent, linksBackTo } from "../src/project/content.js";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

type Said = Record<string, unknown> & { error?: { code: string; what: string; context: Record<string, unknown> } };

/** A server over a design of its own in `dir`. */
async function server(dir: string) {
  const ctx = toolContext(await loadCadRuntime());
  let file: string | null = null;
  const own = () => file, projectDir = () => (file === null ? null : path.dirname(file));
  const stepFiles = nodeStepReader({ root: dir, projectDir });
  const linkFiles = nodeLinkFiles({ root: dir, projectDir, own });
  const linkedDesigns = nodeLinkedDesignReader({ root: dir, projectDir, own });
  const tools = nuocadTools({
    stepFiles,
    linkFiles,
    linkedDesigns,
    designTarget: nodeDesignTarget({ root: dir, projectDir }),
    files: { ...nodeFileHandlers({ root: dir, onFile: (f) => void (file = f) }), ...linkHandlers(linkFiles, stepFiles, linkedDesigns) },
  });
  const call = async (tool: string, args: Record<string, unknown>): Promise<Said> => (await callTool(tools, tool, args, ctx)).structured as Said;
  const revision = async () => (await call("get_state", {}))["revision"] as number;
  const change = async (tool: string, args: Record<string, unknown>) => call(tool, { intent: "a step", expected_revision: await revision(), ...args });
  return {
    call,
    revision,
    change,
    run: async (id: string, params: Record<string, unknown>) => {
      const r = await change("execute", { id, params });
      expect(r.error).toBeUndefined();
      return r;
    },
    file: (id: string, params: Record<string, unknown> = {}) => call("file", { id, params }),
    links: async () => ((await call("read", { id: "component.links" }))["value"] as { links: Record<string, unknown>[] }).links,
    bodies: async () => ((await call("get_state", {}))["bodies"] as { name: string }[]).map((b) => b.name),
  };
}

const folder = (): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-linked-designs-")));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const box = (name: string, length: number, more: Record<string, unknown> = {}) => ["solid.box", { corner: [0, 0, 0], length, width: 10, height: 5, name, ...more }] as const;

describe("the MCP server's linked designs", () => {
  it("links a design by its path, says when its content changed, and brings the change in", async () => {
    const dir = folder(), part = await server(dir), whole = await server(dir);
    await part.run(...box("Bar", 40));
    await part.file("file.save", { path: "bar.nuocad" });
    await whole.run(...box("Base", 10, { corner: [0, 50, 0] }));
    await whole.file("file.save", { path: "whole.nuocad" });
    const r = await whole.run("component.insert_design", { path: "bar.nuocad", name: "Bar" });
    expect(r["created_bodies"]).toEqual(["Bar"]);
    expect(await whole.links()).toEqual([expect.objectContaining({ name: "Bar", file: path.join(dir, "bar.nuocad"), relative: "bar.nuocad", importer: { format: "nuocad" }, found: true, changed: false })]);

    // Saved again without a change: its bytes say another time, its content is the same.
    const before = fs.readFileSync(path.join(dir, "bar.nuocad"));
    await part.run(...box("Two", 5, { corner: [0, 20, 0] }));
    await part.run("edit.undo", {});
    await part.run("edit.redo", {});
    await part.file("file.save", {});
    expect(designContent(fs.readFileSync(path.join(dir, "bar.nuocad")))).not.toBe(designContent(before));
    expect(await whole.links()).toEqual([expect.objectContaining({ found: true, changed: true })]);
    const at = fs.readFileSync(path.join(dir, "bar.nuocad"));
    await new Promise((done) => setTimeout(done, 5));
    await part.file("file.save", {});
    expect(Buffer.compare(at, fs.readFileSync(path.join(dir, "bar.nuocad")))).not.toBe(0);
    expect(designContent(fs.readFileSync(path.join(dir, "bar.nuocad")))).toBe(designContent(at));

    const u = await whole.file("component.update_links");
    expect(u).toMatchObject({ updated: [{ name: "Bar" }], failed: [], report: [{ bodies: { kept: ["Bar"], new: ["Two"], gone: [] } }] });
    expect(await whole.bodies()).toEqual(["Base", "Bar", "Two"]);
    expect(await whole.links()).toEqual([expect.objectContaining({ changed: false })]);
    expect(await whole.file("component.update_links")).toMatchObject({ updated: [], unchanged: [{ name: "Bar" }] });

    // Another place, another format, and a file that is gone.
    fs.renameSync(path.join(dir, "bar.nuocad"), path.join(dir, "moved.nuocad"));
    expect(await whole.links()).toEqual([expect.objectContaining({ found: false, state: "missing" })]);
    fs.writeFileSync(path.join(dir, "no.nuocad"), "no design");
    expect((await whole.file("component.relink", { component: "Bar", path: "no.nuocad" })).error!.context).toMatchObject({ pointer: "/path" });
    expect(await whole.file("component.relink", { component: "Bar", path: "moved.nuocad" })).toMatchObject({ path: path.join(dir, "moved.nuocad"), previous_path: path.join(dir, "bar.nuocad") });
    expect(await whole.links()).toEqual([expect.objectContaining({ relative: "moved.nuocad", found: true, changed: false })]);
  });

  it("refuses a design that links this one, by a path, an update and a relink", async () => {
    const dir = folder(), a = await server(dir), b = await server(dir);
    await b.run(...box("B", 10));
    await b.file("file.save", { path: "b.nuocad" });
    await a.run(...box("A", 20));
    await a.run("component.insert_design", { path: "b.nuocad" });
    await a.file("file.save", { path: "a.nuocad" });
    const at = await b.revision();
    const r = await b.change("execute", { id: "component.insert_design", params: { path: "a.nuocad" } });
    expect(r.error!.what).toContain("a design can't be linked into itself: b.nuocad → a.nuocad → b.nuocad");
    expect((await b.change("execute", { id: "component.insert_design", params: { path: "b.nuocad" } })).error!.what).toContain("b.nuocad → b.nuocad");
    expect(await b.revision()).toBe(at);
    expect(linksBackTo(fs.readFileSync(path.join(dir, "a.nuocad")), path.join(dir, "b.nuocad"))).toEqual([path.join(dir, "b.nuocad")]);

    // A file linked first and made to link this design later keeps its bodies.
    const c = await server(dir);
    await c.run(...box("C", 7));
    await c.file("file.save", { path: "c.nuocad" });
    await b.run("component.insert_design", { path: "c.nuocad", name: "C" });
    await b.file("file.save", {});
    fs.copyFileSync(path.join(dir, "a.nuocad"), path.join(dir, "c.nuocad"));
    expect(await b.file("component.update_links")).toMatchObject({ updated: [], failed: [{ name: "C", error: expect.stringContaining("can't be linked into itself") }] });
    expect((await b.file("component.relink", { component: "C", path: "a.nuocad" })).error).toMatchObject({ what: expect.stringContaining("can't be linked into itself"), context: { id: "component.relink" } });
  });

  it("links a design again that links this one no longer", async () => {
    const dir = folder(), a = await server(dir), b = await server(dir);
    await b.run(...box("B", 10));
    await b.file("file.save", { path: "b.nuocad" });
    await a.run(...box("A", 20));
    const link = await a.run("component.insert_design", { path: "b.nuocad" });
    const saved = async () => {
      await a.file("file.save", { path: "a.nuocad" });
      return linksBackTo(fs.readFileSync(path.join(dir, "a.nuocad")), path.join(dir, "b.nuocad"));
    };
    expect(await saved()).not.toBeNull();
    // A suppressed link comes back with an unsuppress, so it counts; one undone or broken does not.
    await a.run("timeline.suppress", { feature: link["feature"] });
    expect(await saved()).not.toBeNull();
    await a.run("edit.undo", {});
    await a.run("component.break_link", { component: link["component"] });
    expect(await saved()).toBeNull();
    await a.run("edit.undo", {});
    expect(await saved()).not.toBeNull();
    await a.run("edit.undo", {});
    expect(await saved()).toBeNull();
    await b.run("component.insert_design", { path: "a.nuocad", name: "A" });
  });

  it("still links a design whose body it moved out of the component it deleted", async () => {
    const dir = folder(), a = await server(dir), b = await server(dir);
    await b.run(...box("B", 10));
    await b.file("file.save", { path: "b.nuocad" });
    const link = (await a.run("component.insert_design", { path: "b.nuocad" }))["component"];
    await a.run("component.move_bodies", { bodies: await a.bodies(), component: "root" });
    await a.run("component.delete", { component: link });
    await a.file("file.save", { path: "a.nuocad" });
    expect((await b.change("execute", { id: "component.insert_design", params: { path: "a.nuocad" } })).error!.what).toContain("can't be linked into itself");
  });

  it("writes an extracted component to a new file, or leaves the design as it was", async () => {
    const dir = folder(), s = await server(dir);
    const arm = (await s.run("component.create", { name: "Arm", activate: true }))["component"];
    await s.run(...box("Lever", 30));
    await s.run("component.activate", { component: "root" });
    await s.file("file.save", { path: "whole.nuocad" });
    const at = await s.revision();
    for (const [name, why] of [["whole.nuocad", "there already"], ["arm.step", ".nuocad"], ["../arm.nuocad", "directory this server writes"], ["gone/arm.nuocad", "folder that is there"]] as const) {
      const r = await s.change("execute", { id: "component.extract", params: { component: arm, path: name } });
      expect(r.error!.what).toContain(why);
      expect(r.error!.context).toMatchObject({ pointer: "/params/path" });
    }
    expect((await s.change("batch", { steps: [{ id: "component.extract", params: { component: arm, path: "arm.nuocad" } }] })).error!.what).toContain("by itself");
    expect(await s.revision()).toBe(at);
    expect(fs.readdirSync(dir)).toEqual(["whole.nuocad"]);

    const r = await s.run("component.extract", { component: arm, path: "arm.nuocad" });
    expect(r).toMatchObject({ component: arm, bodies: ["Lever"], notices: [] });
    expect(await s.links()).toEqual([expect.objectContaining({ component: arm, file: path.join(dir, "arm.nuocad"), relative: "arm.nuocad", found: true, changed: false })]);
    const own = await server(dir);
    await own.file("doc.open", { path: "arm.nuocad" });
    expect(await own.bodies()).toEqual(["Lever"]);

    // The same bodies twice: the copy becomes a further placement of the linked file.
    const twin = (await s.run("component.create", { name: "Twin", activate: true }))["component"];
    await s.run(...box("Lever 2", 30));
    await s.run("component.activate", { component: "root" });
    expect(await s.run("component.replace_with_link", { component: twin, path: "arm.nuocad" })).toMatchObject({ component: arm, replaced: ["Twin"] });
  });

  it("answers an extract sent again without undoing what came after it", async () => {
    const dir = folder(), s = await server(dir), file = path.join(dir, "arm.nuocad");
    const arm = (await s.run("component.create", { name: "Arm", activate: true }))["component"];
    await s.run(...box("Lever", 30));
    await s.run("component.activate", { component: "root" });
    const call = { intent: "the arm apart", expected_revision: await s.revision(), operationId: "extract-1", id: "component.extract", params: { component: arm, path: "arm.nuocad" } };
    const first = await s.call("execute", call);
    expect(first.error).toBeUndefined();
    const bytes = fs.readFileSync(file);
    await s.run(...box("Later", 5, { corner: [0, 50, 0] }));
    const at = await s.revision();
    // The answer got lost and the file too: the same call writes it again, and a write that fails takes nothing back.
    fs.rmSync(file);
    expect(await s.call("execute", call)).toMatchObject({ revision: first["revision"] });
    expect(Buffer.compare(fs.readFileSync(file), bytes)).toBe(0);
    fs.rmSync(file);
    fs.chmodSync(dir, 0o555);
    try {
      expect((await s.call("execute", call)).error!.what).toContain("could not be written");
    } finally {
      fs.chmodSync(dir, 0o755);
    }
    expect([await s.revision(), await s.bodies()]).toEqual([at, ["Lever", "Later"]]);
    // Undone since: there is nothing the file would belong to.
    await s.run("edit.undo", {});
    await s.run("edit.undo", {});
    const no = await s.call("execute", call);
    expect(no.error!.context).toMatchObject({ pointer: "/operationId" });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("makes one extract of a call sent twice at once, and again when its file is there", async () => {
    const dir = folder(), s = await server(dir), file = path.join(dir, "arm.nuocad");
    const arm = (await s.run("component.create", { name: "Arm", activate: true }))["component"];
    await s.run(...box("Lever", 30));
    await s.run("component.activate", { component: "root" });
    const call = { intent: "the arm apart", expected_revision: await s.revision(), operationId: "extract-1", id: "component.extract", params: { component: arm, path: "arm.nuocad" } };
    const [one, two] = await Promise.all([s.call("execute", call), s.call("execute", call)]);
    expect([one.error, two.error]).toEqual([undefined, undefined]);
    expect(two["revision"]).toBe(one["revision"]);
    const at = await s.revision(), bytes = fs.readFileSync(file);
    expect(await s.links()).toMatchObject([{ component: arm, found: true, changed: false }]);
    expect(await s.call("execute", call)).toMatchObject({ revision: one["revision"] });
    expect([await s.revision(), Buffer.compare(fs.readFileSync(file), bytes)]).toEqual([at, 0]);
    // Renamed since, it is still the same extract.
    await s.run("component.rename", { component: arm, name: "Lever arm" });
    expect(await s.call("execute", call)).toMatchObject({ revision: one["revision"] });

    // Another component is refused before anything changes: what a redo would bring back is still there.
    const leg = (await s.run("component.create", { name: "Leg", activate: true }))["component"];
    await s.run(...box("Foot", 8));
    await s.run("component.activate", { component: "root" });
    await s.run(...box("Later", 5, { corner: [0, 50, 0] }));
    await s.run("edit.undo", {});
    const now = await s.revision();
    expect((await s.change("execute", { id: "component.extract", params: { component: leg, path: "arm.nuocad" } })).error!.what).toContain("there already");
    expect(await s.revision()).toBe(now);
    await s.run("edit.redo", {});
    expect(await s.bodies()).toContain("Later");

    // Updated since, a lost file is written as the design has it now.
    const other = await server(dir);
    await other.file("doc.open", { path: "arm.nuocad" });
    await other.run(...box("More", 5, { corner: [0, 20, 0] }));
    await other.file("file.save", {});
    const newer = fs.readFileSync(file);
    await s.file("component.update_links");
    fs.rmSync(file);
    expect(await s.call("execute", call)).toMatchObject({ revision: one["revision"] });
    expect(designContent(fs.readFileSync(file))).toBe(designContent(newer));
  });

  it("does not take another design's extract for one sent again", async () => {
    const dir = folder(), other = await server(dir), s = await server(dir);
    const extract = async (from: typeof s, component: unknown, file = "arm.nuocad", at?: number) => from.call("execute", { intent: "apart", expected_revision: at ?? (await from.revision()), operationId: "x", id: "component.extract", params: { component, path: file } });
    const made = async (from: typeof s, name: string) => {
      const c = (await from.run("component.create", { name, activate: true }))["component"];
      await from.run(...box(`${name} body`, 30));
      await from.run("component.activate", { component: "root" });
      return c;
    };
    const leg = await made(other, "Leg");
    await other.run(...box("Later", 5, { corner: [0, 50, 0] }));
    await other.run("edit.undo", {});
    await other.file("file.save", { path: "other.nuocad" });
    expect((await extract(s, await made(s, "Arm"))).error).toBeUndefined();
    await s.file("file.save", { path: "whole.nuocad" });
    await s.file("doc.open", { path: "other.nuocad" });
    await s.run(...box("Later", 5, { corner: [0, 50, 0] }));
    await s.run("edit.undo", {});
    const at = await s.revision();
    expect((await extract(s, leg)).error!.what).toContain("there already");
    expect(await s.revision()).toBe(at);
    await s.run("edit.redo", {});
    expect(await s.bodies()).toEqual(["Leg body", "Later"]);
    // Each design has its own extract of this id, and answers it when it is sent again.
    const then = await s.revision(), one = await extract(s, leg, "leg.nuocad");
    expect(one.error).toBeUndefined();
    expect(await extract(s, leg, "leg.nuocad", then)).toMatchObject({ revision: one["revision"] });
  });

  it("does not write an extracted component over a file made meanwhile", () => {
    const dir = folder(), target = nodeDesignTarget({ root: dir });
    const [one, two] = [target("new.nuocad"), target("new.nuocad")] as { write(b: Uint8Array): void }[];
    one!.write(new Uint8Array([1]));
    expect(() => two!.write(new Uint8Array([2]))).toThrow(/made meanwhile/);
    expect([...fs.readFileSync(path.join(dir, "new.nuocad"))]).toEqual([1]);
    expect(fs.readdirSync(dir)).toEqual(["new.nuocad"]);
  });

  it("writes the package to a file, but not over the design or a file it links", async () => {
    const dir = folder(), part = await server(dir), s = await server(dir);
    await part.run(...box("Bar", 40));
    await part.file("file.save", { path: "bar.nuocad" });
    await s.run("component.insert_design", { path: "bar.nuocad" });
    await s.file("file.save", { path: "whole.nuocad" });
    for (const name of ["whole.nuocad", "bar.nuocad", "pack.step"]) expect((await s.file("file.package", { path: name })).error!.context).toMatchObject({ pointer: "/path" });
    // Nor over one whose link is suppressed.
    await s.run("timeline.suppress", { feature: "bar" });
    expect((await s.file("file.package", { path: "bar.nuocad" })).error!.context).toMatchObject({ pointer: "/path" });
    await s.run("edit.undo", {});
    const r = await s.file("file.package", { path: "pack.nuocad" });
    expect(r).toMatchObject({ path: "pack.nuocad", brought_in: [{ name: "bar" }], not_included: [] });
    expect(r["nuocad"]).toBeUndefined();
    expect(fs.statSync(path.join(dir, "pack.nuocad")).size).toBe(r["bytes"]);
    const got = await server(dir);
    await got.file("doc.open", { path: "pack.nuocad" });
    expect(await got.bodies()).toEqual(["Bar"]);
    expect(await got.links()).toEqual([]);
    expect((await s.call("read", { id: "file.package", params: { path: "x.nuocad" } })).error!.what).toContain("absent or null");
  });
});
