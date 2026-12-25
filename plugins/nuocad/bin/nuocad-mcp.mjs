#!/usr/bin/env node
// The NuoCAD plugin's MCP server launcher (docs/plans/2026-12-20-agent-plugin.md, step G1). Claude Code and Codex
// start it from the plugin's MCP configuration; it finds `nuocad-mcp` and runs it on this process's stdio, in the
// folder whose files the design may be opened from and saved to.
//
// Which `nuocad-mcp`:
//   1. NUOCAD_MCP: a path to one (a checkout's dist/lib/nuocad-mcp.js after `bun run build:lib`, its source
//      src/lib/nuocad-mcp.ts, or an installed package's node_modules/.bin/nuocad-mcp). A .js, .mjs or .cjs file runs
//      under this Node, a .ts file under bun.
//   2. Else a runtime bundled in the plugin folder, runtime/node_modules (the ZIP for OpenAI's directory carries one;
//      scripts/listing-openai-zip.sh).
//   3. Else the runtime the plugin's package-lock.json pins: NuoCAD's release tarball, the MCP SDK, replicad, OpenCascade
//      and planegcs, every package at an exact version with its sha512. The first start installs it with
//      `npm ci --ignore-scripts` into a cache folder named after the lockfile's hash (NUOCAD_CACHE, else the
//      platform's cache folder); later starts, and a new plugin version with the same lockfile, reuse it.
//
// Which folder (nuocad-mcp opens and saves files in its working directory only):
//   1. NUOCAD_WORKSPACE.
//   2. Else the harness's own working directory, when it is outside the plugin: Claude Code starts the launcher there.
//      Codex starts it in the plugin's folder (its configuration needs `cwd: "."` to find this file), so the launcher
//      takes PWD, the folder Codex itself was started in, when that is outside the plugin.
//   3. Else a NuoCAD folder in the home directory, created if missing, and it says so on stderr: never the home
//      directory itself, whose other files (an agent's transcripts, say) a save could otherwise replace.
// It names the folder and why on stderr at every start.
//
// Plain Node, no dependencies: it runs from the plugin's folder, which has no node_modules. Nothing but the install
// writes to stdout's place: npm's output goes to stderr, because stdout is the MCP connection.

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Where `nuocad-mcp` sits in an installed runtime (the `bin` of NuoCAD's package.json). */
export const SERVER_ENTRY = path.join("node_modules", "nuocad", "dist", "lib", "nuocad-mcp.js");

/** The folder that holds the runtimes the launcher installs. */
export function cacheRoot({ env, platform, home }) {
  // A relative NUOCAD_CACHE is taken from the home folder: the launcher's own working folder can be the plugin's,
  // which the harness replaces on every update.
  if (env.NUOCAD_CACHE) return path.resolve(home, env.NUOCAD_CACHE);
  if (platform === "darwin") return path.join(home, "Library", "Caches", "nuocad");
  if (platform === "win32") return path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "nuocad", "Cache");
  return path.join(env.XDG_CACHE_HOME || path.join(home, ".cache"), "nuocad");
}

/** The runtime folder for the plugin's lockfile: `runtime-<version>-<first 12 hex of the lockfile's sha256>`. */
export function runtimeDir({ pluginRoot, cache }) {
  const version = JSON.parse(fs.readFileSync(path.join(pluginRoot, "package.json"), "utf8")).version;
  const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(pluginRoot, "package-lock.json"))).digest("hex");
  return path.join(cache, `runtime-${version}-${hash.slice(0, 12)}`);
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
    // A filesystem root is what an app started from the desktop has, not a project.
    if (dir && !within(dir, root) && path.parse(dir).root !== dir) return { ok: true, dir, from };
  }
  return {
    ok: true,
    dir: path.join(home, "NuoCAD"),
    from: "the NuoCAD folder in the home directory",
    create: true,
    note: "no working folder outside the plugin was given; set NUOCAD_WORKSPACE to choose one",
  };
}

/** The file an install writes into a runtime last, before moving it into place: a runtime without it is not trusted. */
export const COMPLETE_MARK = ".nuocad-runtime-complete";

/**
 * The command that runs `nuocad-mcp` with `args`. `install` is set when the runtime it names is not there yet:
 * the folder `installRuntime` must create first.
 */
export function resolveServer({ env, args, platform, nodePath, pluginRoot, cache }) {
  const given = env.NUOCAD_MCP;
  if (given) {
    const file = path.resolve(given);
    if (!fs.existsSync(file)) return { ok: false, error: `NUOCAD_MCP=${given}: no such file` };
    if (/\.(c|m)?js$/.test(file)) return { ok: true, command: nodePath, args: [file, ...args], from: "NUOCAD_MCP" };
    // A checkout's source entry (src/lib/nuocad-mcp.ts) runs under bun, without a build.
    if (/\.ts$/.test(file)) return { ok: true, command: platform === "win32" ? "bun.exe" : "bun", args: [file, ...args], from: "NUOCAD_MCP" };
    return { ok: true, command: file, args: [...args], from: "NUOCAD_MCP" };
  }
  const bundled = path.join(pluginRoot, "runtime", SERVER_ENTRY);
  if (fs.existsSync(bundled)) return { ok: true, command: nodePath, args: [bundled, ...args], from: "the runtime bundled in the plugin" };
  const dir = runtimeDir({ pluginRoot, cache });
  const entry = path.join(dir, SERVER_ENTRY);
  return {
    ok: true,
    command: nodePath,
    args: [entry, ...args],
    from: "the runtime the plugin's lockfile pins",
    runtime: dir,
    install: fs.existsSync(path.join(dir, COMPLETE_MARK)) ? undefined : dir,
  };
}

/**
 * The npm that installs the runtime: npm's own `npm-cli.js` from this Node's installation, run by this Node without a
 * shell (`<prefix>/lib/node_modules/npm` beside `<prefix>/bin/node`; `node_modules\npm` beside `node.exe` on Windows).
 * Else npm on PATH; on Windows that is `npm.cmd`, which Node starts only through a shell.
 */
export function npmCommand({ nodePath, platform }) {
  const dir = path.dirname(nodePath);
  const cli = platform === "win32"
    ? path.join(dir, "node_modules", "npm", "bin", "npm-cli.js")
    : path.join(dir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
  if (fs.existsSync(cli)) return { command: nodePath, prefixArgs: [path.resolve(cli)] };
  return platform === "win32" ? { command: "npm.cmd", prefixArgs: [], shell: true } : { command: "npm", prefixArgs: [] };
}

/** How often a move the system refuses for a moment (EPERM, EACCES, EBUSY) is tried again: 0.1 s doubling, 12.7 s in all. */
const RENAME_RETRIES = 7;

/**
 * How old a leftover `.install-*` folder must be before a start removes it. An install in progress touches its folder
 * every minute (HEARTBEAT_MS), so only a dead one gets this old.
 */
export const STALE_INSTALL_MS = 60 * 60 * 1000;
const HEARTBEAT_MS = 60 * 1000;

/** How long a runtime of another lockfile may go unused before an install removes it: each start touches its own. */
export const OLD_RUNTIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Whether `child` is still running. */
function running(child) {
  return child.exitCode === null && child.signalCode === null;
}

/**
 * Stops a child the launcher started. On Windows, npm on PATH runs as `npm.cmd` under `cmd`, so killing the child
 * would stop only `cmd`; taskkill stops the whole tree.
 */
export function stopChild(child, signal, platform = process.platform) {
  if (!running(child)) return false;
  if (platform === "win32" && child.pid) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill(signal);
  return true;
}

/**
 * Installs the plugin's lockfile into `dir` with `npm ci --ignore-scripts`: into a fresh folder beside it, renamed
 * into place only when npm succeeded, so a failed or interrupted install leaves nothing a later start would trust,
 * and two starts at once both end with one complete runtime. A runtime folder without COMPLETE_MARK (damaged, say by
 * a cache cleaner) is moved aside and replaced. A start that was killed mid-install (a harness's start timeout)
 * leaves its folder behind; the next install removes such folders once they are older than STALE_INSTALL_MS, and
 * runtimes of other lockfiles unused for OLD_RUNTIME_MS. npm's output goes to stderr, and `onChild` gets npm's process
 * so a signal can stop it. Resolves with an error message, or null.
 */
export async function installRuntime({ pluginRoot, dir, npm, now = Date.now(), onChild = () => {} }) {
  const parent = path.dirname(dir);
  fs.mkdirSync(parent, { recursive: true });
  for (const name of fs.readdirSync(parent)) {
    const leftover = name.startsWith(".install-");
    const other = name.startsWith("runtime-") && name !== path.basename(dir);
    if (!leftover && !other) continue;
    const old = path.join(parent, name);
    try {
      if (now - fs.statSync(old).mtimeMs > (leftover ? STALE_INSTALL_MS : OLD_RUNTIME_MS)) fs.rmSync(old, { recursive: true, force: true });
    } catch {
      // Gone already, or another start's: leave it.
    }
  }
  const work = fs.mkdtempSync(path.join(path.dirname(dir), ".install-"));
  const heartbeat = setInterval(() => {
    try {
      const t = new Date();
      fs.utimesSync(work, t, t);
    } catch {
      // The folder went: the install fails on its own.
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();
  try {
    for (const file of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(pluginRoot, file), path.join(work, file));
    const code = await new Promise((resolve) => {
      const child = spawn(npm.command, [...(npm.prefixArgs ?? []), "ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", "--update-notifier=false", "--loglevel=error"], {
        cwd: work,
        stdio: ["ignore", 2, 2],
        shell: npm.shell ?? false,
      });
      onChild(child);
      child.on("error", (e) => resolve(e.message));
      child.on("exit", (c, signal) => resolve(c ?? signal));
    });
    if (typeof code === "string" && code.startsWith("SIG")) return `the install was stopped (${code}); the next start begins it again`;
    if (code !== 0) return `npm ci failed (${code}); npm's message is above. The first start downloads from registry.npmjs.org and github.com`;
    if (!fs.existsSync(path.join(work, SERVER_ENTRY))) return `npm ci finished but ${SERVER_ENTRY} is missing`;
    fs.writeFileSync(path.join(work, COMPLETE_MARK), "");
    // On Windows a virus scanner or the search indexer can hold the new files for a while; npm retries such moves too.
    let movedAside = false;
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(work, dir);
        return null;
      } catch (e) {
        // Another start finished first: use its runtime.
        if (fs.existsSync(path.join(dir, COMPLETE_MARK))) return null;
        // A damaged runtime holds the place: move it aside, where a later sweep removes it, and try again.
        if (!movedAside && fs.existsSync(dir)) {
          movedAside = true;
          const aside = `${work}-damaged`;
          fs.renameSync(dir, aside);
          fs.utimesSync(aside, new Date(0), new Date(0));
          continue;
        }
        if (attempt >= RENAME_RETRIES || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) return `could not move the runtime into ${dir}: ${e.message}`;
        await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
      }
    }
  } finally {
    clearInterval(heartbeat);
    try {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // Still held (Windows): the sweep removes it once it is old.
    }
  }
}

/** Runs the server; resolves with the exit code. */
export async function main(argv = process.argv.slice(2)) {
  const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const workspace = resolveWorkspace({ env: process.env, cwd: process.cwd(), pluginRoot, home: os.homedir() });
  if (!workspace.ok) {
    process.stderr.write(`nuocad plugin: ${workspace.error}\n`);
    return 2;
  }
  if (workspace.create) fs.mkdirSync(workspace.dir, { recursive: true });
  process.stderr.write(`nuocad plugin: working in ${workspace.dir} (from ${workspace.from})${workspace.note ? `: ${workspace.note}` : ""}\n`);
  const platform = process.platform;
  const nodePath = process.execPath;
  const cache = cacheRoot({ env: process.env, platform, home: os.homedir() });
  const server = resolveServer({ env: process.env, args: argv, platform, nodePath, pluginRoot, cache });
  if (!server.ok) {
    process.stderr.write(`nuocad plugin: ${server.error}\n`);
    return 2;
  }
  // A signal goes to the child running at the time: npm during the install, so a harness that gives up on a slow first
  // start leaves no npm running and no half-filled folder, then the server. Between the two, or when the child has
  // already exited, the launcher stops at once and starts nothing.
  let current = null;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (!current || !stopChild(current, signal, platform)) process.exit(1);
    });
  }
  if (server.install) {
    process.stderr.write(`nuocad plugin: installing the NuoCAD runtime (about 180 MB, once) into ${server.install}\n`);
    const npm = npmCommand({ nodePath, platform });
    const error = await installRuntime({ pluginRoot, dir: server.install, npm, onChild: (c) => (current = c) });
    current = null;
    if (error) {
      process.stderr.write(`nuocad plugin: ${error}\n`);
      return 1;
    }
  }
  if (server.runtime) {
    // A start marks its runtime as used, so an install for another lockfile keeps it (OLD_RUNTIME_MS).
    try {
      const t = new Date();
      fs.utimesSync(server.runtime, t, t);
    } catch {
      // Read-only cache: nothing to mark.
    }
  }
  const child = spawn(server.command, server.args, { cwd: workspace.dir, stdio: "inherit" });
  current = child;
  return await new Promise((resolve) => {
    child.on("error", (e) => {
      process.stderr.write(`nuocad plugin: could not start ${server.command} (${server.from}): ${e.message}\n`);
      resolve(1);
    });
    child.on("exit", (code, signal) => {
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}

const invoked = process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (invoked) process.exitCode = await main();
