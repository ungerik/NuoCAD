// An agent's way in, for the tests: the MCP tools over a runtime of its own, each call as an agent makes it.

import { expect } from "vitest";
import { parseLog } from "../src/log/file.js";
import { callTool, nuocadTools, toolContext } from "../src/lib/mcp.js";
import { decodePng } from "../src/image/png.js";
import { viewTools } from "../src/mcp/view.js";
import { DesignOps, loadableCommands, loadedParamsError } from "../src/ops/cadops.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import { headlessViewEndpoint, snapshotOf } from "../src/view/headless.js";
import { kernel, solver } from "./support.js";

export type Said = Record<string, any>;
export interface Reply { structured: Said; text: string; isError?: boolean; images?: { data: Uint8Array }[] }

export function agentClient() {
  const runtime = new CadRuntime(kernel, solver);
  runtime.handle({ kind: "new" });
  const ctx = toolContext(runtime), tools = [...nuocadTools(), ...viewTools(headlessViewEndpoint(() => snapshotOf(ctx)))];
  const call = async (tool: string, args: Said = {}) => (await callTool(tools, tool, args, ctx)) as unknown as Reply;
  const good = async (tool: string, args: Said = {}): Promise<Said> => {
    const r = await call(tool, args);
    if (r.isError) throw new Error(`${tool} ${String(args["id"] ?? "")} ${r.text}`);
    return r.structured;
  };
  const bad = async (tool: string, args: Said = {}): Promise<Said> => {
    const r = await call(tool, args);
    expect(r.isError, r.text).toBe(true);
    return r.structured["error"] as Said;
  };
  const revision = async () => (await good("get_state"))["revision"] as number;
  const asked = async (id: string, params: Said) => ({ id, params, intent: id, expected_revision: await revision() });
  return {
    runtime, ctx, tools, call, good, bad, revision,
    run: async (id: string, params: Said = {}) => good("execute", await asked(id, params)),
    refused: async (id: string, params: Said = {}) => bad("execute", await asked(id, params)),
    read: async (id: string, params: Said = {}) => (await good("read", { id, params }))["value"] as Said,
    unread: async (id: string, params: Said = {}) => bad("read", { id, params }),
    /** What a body measures. */
    measure: async (body: string) => (await good("read", { id: "inspect.measure", params: { body } }))["value"].bodies[0].measures as Said,
    /** The log as it would be saved: what must not change when something is only looked at. */
    log: async () => {
      const r = await ctx.request({ kind: "log" });
      return r.kind === "log" ? r.log.slice(r.log.indexOf("\n")) : ""; // without its first line, which has the time
    },
    /** A picture's pixels with its reply. */
    picture: async (args: Said) => {
      const r = await call("screenshot", args);
      expect(r.isError, r.text).toBeFalsy();
      return { ...r.structured, ...pixels(r.images![0]!.data) } as Said & Pixels;
    },
  };
}
export type AgentClient = ReturnType<typeof agentClient>;

/** The design as its log alone gives it: a log that the program could not open again is an error. */
export async function reopened(a: AgentClient): Promise<DesignOps> {
  const r = await a.ctx.request({ kind: "log" });
  if (r.kind !== "log") throw new Error("no log");
  const parsed = parseLog(r.log, loadableCommands(), loadedParamsError);
  if (!parsed.ok) throw new Error(`the log does not open: ${JSON.stringify(parsed).slice(0, 400)}`);
  return DesignOps.fromEntries(kernel, solver, parsed.log.entries.map((e) => e.entry));
}

interface Pixels { readonly rgba: Uint8Array; readonly at: (x: number, y: number) => readonly [number, number, number]; readonly near: (hex: string, slack?: number) => number }
function pixels(png: Uint8Array): Pixels {
  const { rgba, width } = decodePng(png);
  const at = (x: number, y: number) => [rgba[4 * (y * width + x)]!, rgba[4 * (y * width + x) + 1]!, rgba[4 * (y * width + x) + 2]!] as const;
  /** How many pixels have the hue of a colour, whatever the light makes of its brightness. */
  const near = (hex: string, slack = 0.06) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), sum = c[0]! + c[1]! + c[2]!;
    let n = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const s = rgba[i]! + rgba[i + 1]! + rgba[i + 2]!;
      if (s > 60 && c.every((v, k) => Math.abs(v / sum - rgba[i + k]! / s) < slack)) n++;
    }
    return n;
  };
  return { rgba, at, near };
}
