#!/usr/bin/env node
// The NuoCAD plugin's MCP server launcher (docs/plans/2026-12-20-agent-plugin.md, step G1). Claude Code and Codex
// start it from the plugin's MCP configuration; it finds `nuocad-mcp` and runs it on this process's stdio, in the
// folder whose files the design may be opened from and saved to.
//
// Which `nuocad-mcp`:
//   1. NUOCAD_MCP: a path to one (a checkout's dist/lib/nuocad-mcp.js after `bun run build:lib`, its source
//      src/lib/nuocad-mcp.ts, or an installed package's node_modules/.bin/nuocad-mcp). A .js, .mjs or .cjs file runs
//      under this Node, a .ts file under bun.
//   2. Else the release this plugin version pins, through npx: NuoCAD's release tarball and the MCP SDK (an optional
//      peer of the package, so npx would not install it on its own).
//
// Which folder (nuocad-mcp opens and saves files in its working directory only):
//   1. NUOCAD_WORKSPACE.
//   2. Else the harness's own working directory, when it is outside the plugin: Claude Code starts the launcher there.
//      Codex starts it in the plugin's folder (its configuration needs `cwd: "."` to find this file), so the launcher
//      takes PWD, the folder Codex itself was started in, when that is outside the plugin.
//   3. Else the home directory, and it says so on stderr.
//
// Plain Node, no dependencies: it runs from the plugin's folder, which has no node_modules.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The NuoCAD version this plugin pins: its release tarball is the server npx runs (kept equal to package.json). */
export const NUOCAD_VERSION = "0.1.0";
/**
 * The MCP SDK npx installs beside it: the exact version NuoCAD is developed and tested with (package.json's
 * devDependency, inside its peer range). Exact, because a plugin directory refuses a launcher that runs a range.
 */
export const MCP_SDK = "@modelcontextprotocol/sdk@1.32.2";

/** The release tarball of a NuoCAD version (.github/workflows/release.yml attaches it to the tag's release). */
export function releaseTarball(version) {
  return `https://github.com/ungerik/NuoCAD/releases/download/v${version}/nuocad-${version}.tgz`;
}

/** Whether `dir` is `root` or inside it. */
function within(dir, root) {
  const rel = path.relative(root, dir);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** A directory that exists, resolved, or null. */
function existingDir(dir) {
  if (!dir) return null;
  try {
    const real = fs.realpathSync(dir);
    return fs.statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

/**
 * The folder the server works in, and why. `env` is the process environment, `cwd` the working directory the harness
 * gave, `pluginRoot` the plugin's folder.
 */
export function resolveWorkspace({ env, cwd, pluginRoot, home }) {
  const root = existingDir(pluginRoot) ?? path.resolve(pluginRoot);
  if (env.NUOCAD_WORKSPACE) {
    const dir = existingDir(env.NUOCAD_WORKSPACE);
    if (!dir) return { ok: false, error: `NUOCAD_WORKSPACE=${env.NUOCAD_WORKSPACE} is not a folder` };
    return { ok: true, dir, from: "NUOCAD_WORKSPACE" };
  }
  for (const [from, candidate] of [["the working directory", cwd], ["PWD", env.PWD]]) {
    const dir = existingDir(candidate);
    if (dir && !within(dir, root)) return { ok: true, dir, from };
  }
  return { ok: true, dir: home, from: "the home directory", note: "no working folder outside the plugin was given; set NUOCAD_WORKSPACE to choose one" };
}

/** The command that runs `nuocad-mcp` with `args`. */
export function resolveServer({ env, args, platform, nodePath }) {
  const given = env.NUOCAD_MCP;
  if (given) {
    const file = path.resolve(given);
    if (!fs.existsSync(file)) return { ok: false, error: `NUOCAD_MCP=${given}: no such file` };
    if (/\.(c|m)?js$/.test(file)) return { ok: true, command: nodePath, args: [file, ...args], from: "NUOCAD_MCP" };
    // A checkout's source entry (src/lib/nuocad-mcp.ts) runs under bun, without a build.
    if (/\.ts$/.test(file)) return { ok: true, command: platform === "win32" ? "bun.exe" : "bun", args: [file, ...args], from: "NUOCAD_MCP" };
    return { ok: true, command: file, args: [...args], from: "NUOCAD_MCP" };
  }
  const npx = platform === "win32" ? "npx.cmd" : "npx";
  return {
    ok: true,
    command: npx,
    args: ["--yes", `--package=${MCP_SDK}`, `--package=${releaseTarball(NUOCAD_VERSION)}`, "--", "nuocad-mcp", ...args],
    from: `NuoCAD ${NUOCAD_VERSION}'s release`,
    shell: platform === "win32",
  };
}

/** Runs the server; resolves with the exit code. */
export async function main(argv = process.argv.slice(2)) {
  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const workspace = resolveWorkspace({ env: process.env, cwd: process.cwd(), pluginRoot, home: os.homedir() });
  if (!workspace.ok) {
    process.stderr.write(`nuocad plugin: ${workspace.error}\n`);
    return 2;
  }
  if (workspace.note) process.stderr.write(`nuocad plugin: working in ${workspace.dir}: ${workspace.note}\n`);
  const server = resolveServer({ env: process.env, args: argv, platform: process.platform, nodePath: process.execPath });
  if (!server.ok) {
    process.stderr.write(`nuocad plugin: ${server.error}\n`);
    return 2;
  }
  const started = Date.now();
  const child = spawn(server.command, server.args, { cwd: workspace.dir, stdio: "inherit", shell: server.shell ?? false });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  return await new Promise((resolve) => {
    child.on("error", (e) => {
      process.stderr.write(`nuocad plugin: could not start ${server.command} (${server.from}): ${e.message}\n`);
      resolve(1);
    });
    child.on("exit", (code, signal) => {
      // A start that fails at once from the release usually means that version has not been published yet.
      if (code && server.from !== "NUOCAD_MCP" && Date.now() - started < 60_000) {
        process.stderr.write(
          `nuocad plugin: ${server.from} did not start (exit ${code}). If v${NUOCAD_VERSION} is not released yet, point NUOCAD_MCP at a nuocad-mcp from a checkout (bun run build:lib, then dist/lib/nuocad-mcp.js).\n`,
        );
      }
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

const invoked = process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (invoked) process.exitCode = await main();
