// What nuocad-mcp says of changes no file holds (src/mcp/cli.ts): its design is in the server's memory, so an agent is told
// to save, and the live 3D view and show_design's reply say "not saved" from the first change to the next file.save. The
// server is the command's own, taken where it would be served over stdio.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { SceneAnswer } from "../src/mcp/app/scene.js";
import { main } from "../src/mcp/cli.js";
import { FILE_INSTRUCTIONS } from "../src/mcp/files.js";
import type { ServerOptions } from "../src/mcp/server.js";
import { callTool } from "../src/mcp/tool.js";
import { SCENE_TOOL, SHOW_TOOL, VIEWER_URI } from "../src/mcp/view.js";

const serve = vi.hoisted(() => ({ options: null as unknown }));
vi.mock("../src/mcp/server.js", async (original) => ({ ...(await original<object>()), serveStdio: async (o: unknown) => void (serve.options = o) }));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-saves-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** The server `nuocad-mcp <args>` serves, with its tools called as an agent calls them. */
async function started(...args: string[]) {
  expect(await main(args)).toBeNull(); // it goes on serving
  const o = serve.options as ServerOptions;
  const call = async (name: string, a: Record<string, unknown>) => {
    const r = await callTool(o.tools!, name, a, o.context);
    if (r.isError) throw new Error(r.text);
    return r;
  };
  const revision = async () => ((await call("get_state", {})).structured as { revision: number }).revision;
  return {
    instructions: o.instructions!,
    tools: o.tools!.map((t) => t.name),
    resources: (o.resources ?? []).map((r) => r.uri),
    change: async () => call("execute", { id: "construct.plane.offset", params: { base: "XY", offset: 40 }, intent: "a plane", expected_revision: await revision() }),
    /** A plate 40 × 30 × 12, each command a call of its own. */
    plate: async () => {
      for (const [id, params] of [
        ["sketch.create", { plane: "XY" }],
        ["sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] }],
        ["sketch.finish", {}],
        ["solid.extrude", { distance: 12, name: "Plate" }],
      ] as const) await call("execute", { id, params, intent: id, expected_revision: await revision() });
    },
    exportMesh: (file: string) => call("file", { id: "file.save_mesh", params: { path: file } }),
    save: (params: Record<string, unknown>) => call("file", { id: "file.save", params }),
    open: (file: string) => call("file", { id: "doc.open", params: { path: file } }),
    compareWith: async (file: string) => ((await call("read", { id: "inspect.compare_designs", params: { a: { file } } })).structured as { value: { verdict: string } }).value.verdict,
    unsaved: async () => ((await call(SCENE_TOOL, {})).structured as SceneAnswer).unsaved,
    show: () => call(SHOW_TOOL, {}),
    highlight: (ref: string) => call("view", { id: "view.highlight", params: { refs: [ref] } }),
  };
}

describe("nuocad-mcp's unsaved changes", () => {
  it("are said from the first change to the save, and again after the next change", async () => {
    const file = path.join(dir, "part.jsonl");
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
    try {
      const fresh = await started("--headless");
      expect(await fresh.unsaved()).toBe(false);
      await fresh.change();
      expect(await fresh.unsaved()).toBe(true);
      const shown = await fresh.show();
      expect(shown.structured).toMatchObject({ unsaved: true });
      expect(shown.text).toContain("no file holds");
      await fresh.save({ path: "part.jsonl" });
      expect(await fresh.unsaved()).toBe(false);
      expect((await fresh.show()).structured).not.toHaveProperty("unsaved");
    } finally {
      cwd.mockRestore();
    }

    const opened = await started(file);
    expect(await opened.unsaved()).toBe(false);
    await opened.change();
    expect(await opened.unsaved()).toBe(true);
    await opened.open("part.jsonl");
    expect(await opened.unsaved()).toBe(false);
  });

  it("count an export's record, which makes no new revision, until a project holds it", async () => {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
    try {
      const s = await started("--headless");
      await s.plate();
      await s.save({ path: "exported.nuocad" });
      expect(await s.unsaved()).toBe(false);
      await s.exportMesh("plate.stl");
      expect(await s.unsaved()).toBe(true);
      // A bare log holds no records.
      await s.save({ path: "exported.jsonl" });
      expect(await s.unsaved()).toBe(true);
      await s.save({ path: "exported.nuocad" });
      expect(await s.unsaved()).toBe(false);
      await s.exportMesh("again.stl");
      await s.open("exported.nuocad");
      expect(await s.unsaved()).toBe(false);
    } finally {
      cwd.mockRestore();
    }
  });

  it("come with the instruction to save, where the server can save", async () => {
    expect((await started("--headless")).instructions).toContain(FILE_INSTRUCTIONS);
    expect((await started("--tools", "read,execute,show_design")).instructions).not.toContain(FILE_INSTRUCTIONS);
    expect((await started("--commands", "sketch.*,solid.*")).instructions).not.toContain(FILE_INSTRUCTIONS);
  });
});

describe("nuocad-mcp --tools", () => {
  it("serves the live 3D view's own tool and page with show_design, and neither without it", async () => {
    // The user names show_design; the page it opens calls design_scene, which no help text lists.
    const shown = await started("--tools", "read,execute,show_design");
    expect(shown.tools).toEqual(expect.arrayContaining(["read", "execute", SHOW_TOOL, SCENE_TOOL]));
    expect(shown.tools).toHaveLength(4);
    expect(shown.resources).toContain(VIEWER_URI);
    const without = await started("--tools", "read,screenshot");
    expect([...without.tools].sort()).toEqual(["read", "screenshot"]);
    expect(without.resources).not.toContain(VIEWER_URI);
  });

  it("lights nothing where the live 3D view is not served, and says so", async () => {
    const highlight = async (tools: string) => {
      const s = await started("--tools", tools);
      await s.plate();
      return s.highlight("Plate");
    };
    expect((await highlight("execute,get_state,view,show_design")).structured).toMatchObject({ lit: 1 });
    await expect(highlight("execute,get_state,view")).rejects.toThrow("there is no one to light entities for");
  });
});

describe("nuocad-mcp's view instructions", () => {
  it("name show_design only where it is served", async () => {
    expect((await started("--headless")).instructions).toContain(`call ${SHOW_TOOL}`);
    const pictures = (await started("--tools", "read,screenshot")).instructions;
    expect(pictures).toContain("take a screenshot");
    expect(pictures).not.toContain(SHOW_TOOL);
  });
});

describe("nuocad-mcp's other designs", () => {
  it("are compared with the open one by their paths, which leaves it as it was", async () => {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
    try {
      const server = await started("--headless");
      await server.plate();
      await server.save({ path: "plate.nuocad" });
      expect(await server.compareWith("plate.nuocad")).toBe("no change: 1 body is the same (tolerance 0.0100 mm)");
      expect(await server.unsaved()).toBe(false);
      await expect(server.compareWith("none.nuocad")).rejects.toThrow("none.nuocad");
    } finally {
      cwd.mockRestore();
    }
  });
});
