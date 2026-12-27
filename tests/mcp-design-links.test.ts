// doc.link and doc.open_link in nuocad-mcp (src/mcp/files.ts, src/ops/commands/link.ts): an agent makes a link to the
// design it built and opens one it was given. A long link goes into a page for the user, never into the agent's text.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCadRuntime, readProject } from "../src/lib/index.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { nodeFileHandlers, type FileHandlersOptions } from "../src/mcp/files.js";
import { MAX_TYPED_LINK } from "../src/mcp/designLinks.js";
import { readLinkText } from "../src/project/link.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const PLATE = path.join(ROOT, "tests/sessions/plate.nuocad");
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
});

async function served(over: Partial<FileHandlersOptions> = {}, open = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-links-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "plate.nuocad");
  if (open) fs.copyFileSync(PLATE, file);
  const project = open ? readProject(new Uint8Array(fs.readFileSync(file))) : null;
  if (project && !project.ok) throw new Error(project.error.what);
  const runtime = await loadCadRuntime();
  if (project?.ok) runtime.handle({ kind: "open", log: project.project.log });
  const ctx = toolContext(runtime);
  const files: (string | null)[] = [];
  const tools = nuocadTools({ files: nodeFileHandlers({ root: dir, file: open ? file : null, project: project?.ok ? project.project : null, onFile: (f) => files.push(f), ...over }) });
  const call = async (id: string, params: Record<string, unknown>) => (await callTool(tools, "file", { id, params }, ctx)).structured as Record<string, any>;
  const steps = async () => ((await callTool(tools, "get_state", {}, ctx)).structured as { steps: { intent: string }[] }).steps.map((s) => s.intent);
  const change = async () => runtime.handle({ kind: "mutate", mutation: { call: { op: "sketch.create", params: { plane: "XY" } }, intent: "meanwhile", expectedRevision: runtime.ops.revision } });
  return { dir, call, steps, files, change };
}

describe("doc.link", () => {
  it("writes a long link into a page, which opens to the same design", async () => {
    const { dir, call, steps, files } = await served();
    const built = await steps();
    const r = await call("doc.link", { mode: "play", loop: true });
    expect(r).toMatchObject({ page: "plate.link.html", characters: expect.any(Number) });
    expect(r["characters"]).toBeGreaterThan(MAX_TYPED_LINK);
    expect(r["link"], "never in the agent's text").toBeUndefined();
    const html = fs.readFileSync(path.join(dir, "plate.link.html"), "utf8");
    const link = /href="([^"]+)"/.exec(html)![1]!.replace(/&amp;/g, "&");
    expect(link.length).toBe(r["characters"]);
    expect(readLinkText(link)).toMatchObject({ ok: true, link: { options: { mode: "play", loop: true, name: "plate" }, ignored: [] } });

    expect(await call("doc.open_link", { link })).toEqual({ name: "plate", revision: expect.any(Number), left_out: ["mode=play", "loop"], warnings: [] });
    expect(await steps()).toEqual(built);
    expect(files.at(-1), "a copy without a file: a save asks for a path").toBeNull();
    expect(await call("file.save", {})).toMatchObject({ error: { code: "BadParams", what: expect.stringContaining("no file yet") } });
  });

  it("answers a short link as text, and refuses what no link takes", async () => {
    const { call } = await served();
    expect(await call("doc.link", { demo: "ribs", cam: "top" })).toEqual({ link: "https://nuocad.com/#demo=ribs&cam=top", characters: 37, left_out: [] });
    expect(await call("doc.link", { step: 900 })).toMatchObject({ error: { code: "BadParams", what: "a link takes no step of 900" } });
    expect(await call("doc.link", { demo: "../x" })).toMatchObject({ error: { code: "BadParams" } });
    expect(await call("doc.link", { path: "../out.html" })).toMatchObject({ error: { what: expect.stringContaining("outside") } });
    expect(await call("doc.link", { path: "plate.nuocad" })).toMatchObject({ error: { what: expect.stringContaining(".html file") } });
    const empty = await served({}, false);
    expect(await empty.call("doc.link", {})).toMatchObject({ error: { what: expect.stringContaining("empty") } });
  });
});

describe("doc.open_link", () => {
  it("fetches a design through the guarded fetcher, unless the host turned it off", async () => {
    const asked: string[] = [];
    const { call } = await served({ fetch: async (url) => (asked.push(url), { bytes: new Uint8Array(fs.readFileSync(PLATE)), url }) });
    expect(await call("doc.open_link", { link: "https://nuocad.com/#url=https://example.com/lid.nuocad&vr=1" })).toMatchObject({ name: "lid", left_out: ["vr=1"] });
    expect(asked).toEqual(["https://example.com/lid.nuocad"]);
    expect(await call("doc.open_link", { link: "https://example.com/My%20Lid.nuocad" })).toMatchObject({ name: "My Lid" });
    const off = await served({ fetch: null });
    expect(await off.call("doc.open_link", { link: "https://example.com/lid.nuocad" })).toMatchObject({ error: { what: expect.stringContaining("no design from another address") } });
  });

  it("keeps a design that changed while the linked one loaded", async () => {
    let during = async (): Promise<unknown> => undefined;
    const s = await served({ fetch: async (url) => (await during(), { bytes: new Uint8Array(fs.readFileSync(PLATE)), url }) });
    const before = await s.steps();
    during = () => s.change();
    expect(await s.call("doc.open_link", { link: "https://example.com/lid.nuocad" })).toMatchObject({ error: { code: "Conflict", what: expect.stringContaining("changed while") } });
    expect(await s.steps()).toEqual([...before, "meanwhile"]);
    // Another design opened meanwhile, of the same revision or not.
    during = () => s.call("doc.open", { path: "plate.nuocad" });
    expect(await s.call("doc.open_link", { link: "https://example.com/lid.nuocad" })).toMatchObject({ error: { code: "Conflict" } });
    expect(s.files).toEqual([path.join(fs.realpathSync(s.dir), "plate.nuocad")]);
  });

  it("names the options only the app follows, and says it may reach other sites", async () => {
    const { call } = await served({ fetch: async (url) => ({ bytes: new Uint8Array(fs.readFileSync(PLATE)), url }) });
    expect(await call("doc.open_link", { link: "https://nuocad.com/#url=https://example.com/lid.nuocad&mode=play&loop&cam=top&at=2&vr=1" })).toMatchObject({ revision: 2, left_out: ["vr=1", "mode=play", "loop", "cam=top"] });
    const file = (files: Record<string, never>) => nuocadTools({ files }).find((t) => t.name.endsWith("file"))!.annotations.openWorldHint;
    expect([file({ "doc.open_link": (async () => ({ structured: null })) as never }), file({ "file.save": (async () => ({ structured: null })) as never })]).toEqual([true, false]);
  });

  it("refuses a cut link, a local address and a demo, and leaves the design as it was", async () => {
    const { call, steps } = await served();
    const before = await steps();
    for (const [link, why] of [
      ["https://nuocad.com/#file=UEsDBBQAAAAIAAAAIQ", /cut/],
      ["https://nuocad.com/#file=UE", /cut/],
      ["https://127.0.0.1/a.nuocad", /not on the public internet/],
      ["file:///etc/passwd", /not a link/],
      ["#demo=ribs", /in the NuoCAD app only/],
    ] as const)
      expect(await call("doc.open_link", { link })).toMatchObject({ error: { code: "BadParams", what: expect.stringMatching(why), recovery: expect.stringContaining("another link") } });
    expect(await steps()).toEqual(before);
  });
});
