// Shared by the NuoCAD plugin's tests in openai/community-plugins: where the plugin is, its files, its skills' worked
// examples, and a minimal MCP client over stdio. No dependencies, so the suite runs from a cold checkout.
//
// The same files live in NuoCAD's repository under listings/community-plugins/tests/nuocad/ (its README says how
// they are copied); both layouts have the plugin at plugins/nuocad/ of an ancestor folder, which is how they find it.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root: the nearest ancestor of this file with plugins/nuocad/.codex-plugin/plugin.json. */
function findRoot() {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (fs.existsSync(path.join(dir, "plugins", "nuocad", ".codex-plugin", "plugin.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("no plugins/nuocad/ above the tests");
    dir = parent;
  }
}

export const ROOT = findRoot();
export const PLUGIN = path.join(ROOT, "plugins", "nuocad");
export const LAUNCHER = path.join(PLUGIN, "bin", "nuocad-mcp.mjs");

/** A JSON file of the plugin, by its path inside the plugin. */
export function pluginJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(PLUGIN, rel), "utf8"));
}

/** Every file of the plugin, as paths relative to it. */
export function pluginFiles(dir = PLUGIN) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? pluginFiles(full) : [path.relative(PLUGIN, full)];
  });
}

/** The skills: each folder of skills/ with its SKILL.md split into frontmatter fields and body. */
export function skills() {
  const base = path.join(PLUGIN, "skills");
  return fs.readdirSync(base).map((dir) => {
    const text = fs.readFileSync(path.join(base, dir, "SKILL.md"), "utf8");
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
    if (!m) throw new Error(`${dir}/SKILL.md has no frontmatter`);
    const field = (k) => new RegExp(`^${k}: (.+)$`, "m").exec(m[1])?.[1] ?? "";
    return { dir, name: field("name"), description: field("description"), body: m[2] };
  });
}

/** A skill's worked example: its ```json blocks in order, each a tool call, `refused=<code>` when it is meant to fail. */
export function examples(body) {
  return [...body.matchAll(/```json([^\n]*)\n([\s\S]*?)```/g)].map((m) => ({
    ...JSON.parse(m[2]),
    refused: /refused=(\w+)/.exec(m[1])?.[1] ?? null,
  }));
}

/**
 * Starts the plugin's MCP server as a harness does (`node bin/nuocad-mcp.mjs`) and speaks MCP to it over stdio:
 * newline-delimited JSON-RPC. Answers `call(tool, args)`, `listTools()`, `close()` and the server's stderr so far.
 */
export async function connect({ env, cwd = PLUGIN }) {
  const child = spawn(process.execPath, [LAUNCHER], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map();
  let nextId = 1;
  let buffer = "";
  let stderr = "";
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => (stderr += d));
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buffer += d;
    for (let i = buffer.indexOf("\n"); i >= 0; i = buffer.indexOf("\n")) {
      const line = buffer.slice(0, i).trim();
      buffer = buffer.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method !== undefined) {
        // A request from the server (this client offers no capabilities) or a notification.
        if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: `not supported: ${msg.method}` } });
        continue;
      }
      const waiter = pending.get(msg.id);
      if (!waiter) continue;
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(`${JSON.stringify(msg.error)}\nstderr:\n${stderr}`));
      else waiter.resolve(msg.result);
    }
  });
  child.on("exit", (code) => {
    for (const { reject } of pending.values()) reject(new Error(`the server exited (${code})\nstderr:\n${stderr}`));
    pending.clear();
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "community-plugins-test", version: "0" } });
  send({ method: "notifications/initialized" });
  return {
    call: (name, args = {}) => request("tools/call", { name, arguments: args }),
    listTools: async () => (await request("tools/list", {})).tools,
    stderr: () => stderr,
    close: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.stdin.end();
        setTimeout(() => child.kill(), 2000).unref();
      }),
  };
}
