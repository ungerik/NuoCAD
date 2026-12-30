// The NuoCAD plugin for Claude Code and Codex (docs/plans/2026-12-20-agent-plugin.md, step G1): its manifests and
// marketplace files agree with the package, its launcher finds the server and the working folder, and every worked
// example in its skills runs, call by call, against a real nuocad-mcp started through the launcher, as a harness
// starts it. A skill that names a command or tool the server does not have, or an example whose revision, refs or
// params are wrong, fails here.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { askRequest } from "../src/mcp/user.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const PLUGIN = path.join(ROOT, "plugins/nuocad");
/** The plugin holds nothing of the geometry kernel, for which package.json names two licences more. */
const PLUGIN_LICENSE = "BUSL-1.1";
const LAUNCHER = path.join(PLUGIN, "bin/nuocad-mcp.mjs");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
  version: string;
  license: string;
  devDependencies: Record<string, string>;
};
const json = (rel: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as Record<string, unknown>;

interface Launcher {
  SERVER_ENTRY: string;
  cacheRoot(o: { env: Record<string, string | undefined>; platform: string; home: string }): string;
  runtimeDir(o: { pluginRoot: string; cache: string }): string;
  resolveWorkspace(o: { env: Record<string, string | undefined>; cwd: string; pluginRoot: string; home: string }):
    | { ok: true; dir: string; from: string; note?: string; create?: boolean }
    | { ok: false; error: string };
  resolveServer(o: { env: Record<string, string | undefined>; args: string[]; platform: string; nodePath: string; pluginRoot: string; cache: string }):
    | { ok: true; command: string; args: string[]; from: string; runtime?: string; install?: string }
    | { ok: false; error: string };
  installRuntime(o: { pluginRoot: string; dir: string; npm: { command: string; prefixArgs?: string[]; shell?: boolean }; now?: number; onChild?: (c: import("node:child_process").ChildProcess) => void }): Promise<string | null>;
  npmCommand(o: { nodePath: string; platform: string }): { command: string; prefixArgs: string[]; shell?: boolean };
  STALE_INSTALL_MS: number;
  OLD_RUNTIME_MS: number;
  COMPLETE_MARK: string;
  stopChild(child: import("node:child_process").ChildProcess, signal: NodeJS.Signals, platform?: string): boolean;
}
const launcher = (await import(LAUNCHER)) as Launcher;

/** The skills: each folder of plugins/nuocad/skills with its SKILL.md split into frontmatter and body. */
function skills(): { dir: string; name: string; description: string; body: string }[] {
  const base = path.join(PLUGIN, "skills");
  return fs.readdirSync(base).map((dir) => {
    const text = fs.readFileSync(path.join(base, dir, "SKILL.md"), "utf8");
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
    if (!m) throw new Error(`${dir}/SKILL.md has no frontmatter`);
    const field = (k: string): string => new RegExp(`^${k}: (.+)$`, "m").exec(m[1]!)?.[1] ?? "";
    return { dir, name: field("name"), description: field("description"), body: m[2]! };
  });
}

/** A skill's worked example: its ```json blocks in order, each a tool call, `refused=<code>` when it is meant to fail. */
function examples(body: string): { tool: string; arguments: Record<string, unknown>; refused: string | null }[] {
  return [...body.matchAll(/```json([^\n]*)\n([\s\S]*?)```/g)].map((m) => {
    const call = JSON.parse(m[2]!) as { tool: string; arguments: Record<string, unknown> };
    return { ...call, refused: /refused=(\w+)/.exec(m[1]!)?.[1] ?? null };
  });
}

describe("the plugin's manifests", () => {
  // Value: protects=what a harness reads to install the plugin: three manifests, two marketplace files and three MCP
  // configurations name the same plugin, version and licence, point at files that exist, and the plugin's version is
  // a released one at or below package.json's (its lockfile needs the published tarball, so a release bumps
  // package.json first and the plugin after it, scripts/plugin-runtime-lock.sh); fails_when=one manifest keeps an old
  // version, the plugin names a version not released yet, a path in a manifest is renamed, or the licence changes in
  // one place only; why_new=the plugin is new; seam=the JSON files; no_claim=that Claude Code or Codex accept the files
  // (`claude plugin validate` and `agy plugin validate`, run by hand, plan "Testing").
  it("agree with each other and pin a released version", () => {
    const claude = json("plugins/nuocad/.claude-plugin/plugin.json");
    const codex = json("plugins/nuocad/.codex-plugin/plugin.json");
    const antigravity = json("plugins/nuocad/.antigravity-plugin/plugin.json");
    const version = (json("plugins/nuocad/package.json") as { version: string }).version;
    const parts = (v: string): number[] => v.split(".").map(Number);
    const [a, b] = [parts(version), parts(pkg.version)];
    expect(a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!, `plugin ${version} is above package.json's ${pkg.version}`).toBeLessThanOrEqual(0);
    for (const m of [claude, codex, antigravity]) expect(m).toMatchObject({ name: "nuocad", version, license: PLUGIN_LICENSE, description: claude["description"] });
    for (const icon of [claude["icon"], (codex["interface"] as Record<string, string>)["logo"], antigravity["logo"]]) {
      expect(fs.existsSync(path.join(PLUGIN, icon as string)), String(icon)).toBe(true);
    }
    expect(path.join("node_modules", "nuocad", (pkg as unknown as { bin: Record<string, string> }).bin["nuocad-mcp"]!)).toBe(launcher.SERVER_ENTRY);

    const claudeMarket = json(".claude-plugin/marketplace.json") as { name: string; plugins: { name: string; version: string; source: string }[] };
    expect(claudeMarket.plugins).toEqual([expect.objectContaining({ name: "nuocad", version, source: "./plugins/nuocad" })]);
    const codexMarket = json(".agents/plugins/marketplace.json") as { plugins: { name: string; source: { source: string; path: string } }[] };
    expect(codexMarket.plugins).toEqual([expect.objectContaining({ name: "nuocad", source: { source: "local", path: "./plugins/nuocad" } })]);

    // Claude Code reads .mcp.json at the plugin's root; Codex the file its manifest names, run from the plugin's folder;
    // Antigravity mcp_config.json, its args relative to the plugin's folder.
    expect(json("plugins/nuocad/.mcp.json")).toEqual({ mcpServers: { nuocad: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/bin/nuocad-mcp.mjs"] } } });
    expect(codex["mcpServers"]).toBe("./codex.mcp.json");
    expect(json("plugins/nuocad/codex.mcp.json")).toMatchObject({ mcpServers: { nuocad: { command: "node", args: ["./bin/nuocad-mcp.mjs"], cwd: "." } } });
    // Codex starts the server with a cleared environment: every variable the launcher reads must be passed by name
    // (PWD is how it finds the project under Codex), and the proxy variables npm needs for the first start.
    const passed = (json("plugins/nuocad/codex.mcp.json") as { mcpServers: { nuocad: { env_vars: string[] } } }).mcpServers.nuocad.env_vars;
    const read = new Set([...fs.readFileSync(LAUNCHER, "utf8").matchAll(/env\.([A-Z_]+)/g)].map((m) => m[1]!));
    // XDG_CONFIG_HOME is read by the server (auto mode looks there for the bridge's port), not by the launcher.
    for (const name of [...read, "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "XDG_CONFIG_HOME"]) expect(passed, name).toContain(name);
    expect(json("plugins/nuocad/mcp_config.json")).toEqual({ mcpServers: { nuocad: { command: "node", args: ["bin/nuocad-mcp.mjs"] } } });
    expect(codex["skills"]).toBe("./skills/");
    expect(fs.readFileSync(path.join(PLUGIN, "LICENSE"), "utf8")).toBe(fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8"));
  });

  // Value: protects=what the launcher installs: the plugin's package.json names NuoCAD's release tarball of this
  // version and the exact MCP SDK this checkout tests with, and its lockfile pins
  // every package with an sha512 from the npm registry or NuoCAD's own release, matching package.json (npm ci refuses
  // a lockfile that does not); fails_when=a release bumps package.json but the lockfile is not written again
  // (scripts/plugin-runtime-lock.sh), a dependency is bumped in the repo only, a package comes from anywhere else, or
  // the lock was written under a newer Node and took a package that no longer supports Node 20, which the README promises;
  // why_new=the lockfile replaced npx for Anthropic's directory (plan, step G6); seam=the two JSON files; no_claim=that
  // the tarball's bytes match (npm ci checks the sha512 when it installs).
  it("pins the runtime the launcher installs", () => {
    const runtime = json("plugins/nuocad/package.json") as { version: string; license: string; private: boolean; dependencies: Record<string, string> };
    const installed = (name: string): string => (json(`node_modules/${name}/package.json`) as { version: string }).version;
    const tarball = `https://github.com/ungerik/NuoCAD/releases/download/v${runtime.version}/nuocad-${runtime.version}.tgz`;
    expect(runtime).toMatchObject({ license: PLUGIN_LICENSE, private: true });
    // Named too while the plugin runs a release that asks for them: its solver of sketches (0.16 and before) and its
    // kernel (0.18.3 and before), at the versions this checkout has.
    const { "@salusoft89/planegcs": _, replicad, "replicad-opencascadejs": occt, ...dependencies } = runtime.dependencies;
    if (/^0\.((\d|1[0-7])\.|18\.[0-3]$)/.test(runtime.version)) expect([replicad, occt]).toEqual([installed("replicad"), installed("replicad-opencascadejs")]);
    else expect([replicad, occt]).toEqual([undefined, undefined]);
    expect(dependencies).toEqual({
      "@modelcontextprotocol/sdk": pkg.devDependencies["@modelcontextprotocol/sdk"],
      nuocad: tarball,
    });
    const lock = json("plugins/nuocad/package-lock.json") as { lockfileVersion: number; packages: Record<string, { version?: string; resolved?: string; integrity?: string; engines?: { node?: string }; dependencies?: Record<string, string> }> };
    expect(lock.lockfileVersion).toBe(3);
    expect(lock.packages[""]!.dependencies).toEqual(runtime.dependencies);
    const entries = Object.entries(lock.packages).filter(([k]) => k !== "");
    expect(entries.length).toBeGreaterThan(50);
    // One of the range's alternatives takes Node 20: `>=18`, `^20.19 || >=22`, but not `>=22.12.0`. An alternative this
    // cannot read whole (`>=18 <20`, `18 - 20`, `<20`) counts as refusing it: the test then fails and someone looks.
    const takesNode20 = (range: string): boolean =>
      range.split("||").some((r) => {
        if (/^\s*\*?\s*$/.test(r)) return true;
        const m = /^\s*(>=|\^|~)?\s*v?(\d+)(?:\.(?:\d+|[x*])){0,2}\s*$/.exec(r);
        return m !== null && (m[1] === ">=" ? Number(m[2]) <= 20 : Number(m[2]) === 20);
      });
    for (const yes of ["*", ">=18", ">= 0.6", "^20.19.0 || >=22", "20.x"]) expect(takesNode20(yes), yes).toBe(true);
    for (const no of [">=22.12.0", "^18", "<20", ">=18 <20", ">21", "18 - 20"]) expect(takesNode20(no), no).toBe(false);
    for (const [name, p] of entries) {
      expect(p.integrity, name).toMatch(/^sha512-/);
      expect(p.resolved === tarball || p.resolved?.startsWith("https://registry.npmjs.org/"), `${name} from ${p.resolved}`).toBe(true);
      expect(takesNode20(p.engines?.node ?? "*"), `${name} ${p.version} needs Node ${p.engines?.node}`).toBe(true);
    }
    expect(lock.packages["node_modules/nuocad"]).toMatchObject({ version: runtime.version, resolved: tarball });
    expect(fs.existsSync(path.join(PLUGIN, "node_modules")), "node_modules beside the lockfile").toBe(false);
  });

  // Value: protects=the Agent Skills rules a harness enforces: a name of lowercase letters, digits and hyphens equal
  // to its folder, a description a harness can match a request against; fails_when=a skill is renamed in one place or
  // its description grows past the spec's 1024 characters; why_new=the plugin is new; seam=SKILL.md frontmatter.
  it("has skills a harness can load", () => {
    const all = skills();
    expect(all.map((s) => s.dir).sort()).toEqual(["design-part", "verify-design"]);
    for (const s of all) {
      expect(s.name, s.dir).toBe(s.dir);
      expect(s.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(s.description.length, s.dir).toBeGreaterThan(80);
      expect(s.description.length, s.dir).toBeLessThanOrEqual(1024);
      expect(s.description, s.dir).not.toMatch(/[<>]/);
    }
  });
});

// The kit for a contribution to openai/community-plugins (listings/community-plugins, prepared but not submitted).
// scripts/listing-community-plugins.sh copies it into a clone of that repository; these cases check what can be
// checked without the clone, so a broken kit shows here rather than on the day the owner submits it.
describe("the community-plugins listing kit", () => {
  const KIT = "listings/community-plugins";

  it("adds a marketplace entry for this plugin and a master script that exists", () => {
    const add = json(`${KIT}/additions.json`) as {
      marketplaceEntry: { name: string; source: { source: string; path: string }; policy: Record<string, string> };
      packageScripts: Record<string, string>;
    };
    expect(add.marketplaceEntry.name).toBe(json("plugins/nuocad/.codex-plugin/plugin.json").name);
    expect(add.marketplaceEntry.source).toEqual({ source: "local", path: "./plugins/nuocad" });
    expect(Object.keys(add.packageScripts)).toEqual(["test:nuocad"]);
    // The clone puts the kit's tests/ at its root, so the script's path is relative to the kit.
    const script = /^node (\S+)$/.exec(add.packageScripts["test:nuocad"]!)?.[1];
    expect(script).toBeDefined();
    expect(fs.existsSync(path.join(ROOT, KIT, script!))).toBe(true);
  });

  it("has a workflow that runs the master script with pinned actions", () => {
    const wf = fs.readFileSync(path.join(ROOT, KIT, ".github/workflows/nuocad.yml"), "utf8");
    const uses = [...wf.matchAll(/uses: (\S+)/g)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u, u).toMatch(/@[0-9a-f]{40}$/);
    expect(wf.match(/run: npm run test:nuocad/g)?.length).toBe(3);
    expect(wf).toContain('node-version: "22.19.0"');
  });

  it("passes its own suite offline", () => {
    // The suite's two download cases skip under NUOCAD_OFFLINE; its run.mjs exits non-zero on any failure.
    const r = spawnSync("node", [path.join(ROOT, KIT, "tests/nuocad/run.mjs")], {
      env: { ...process.env, NUOCAD_OFFLINE: "1" },
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  }, 150_000);
});

describe("the launcher", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-plugin-")));
  const plugin = path.join(tmp, "plugin");
  const project = path.join(tmp, "project");
  const home = path.join(tmp, "home");
  for (const d of [plugin, path.join(plugin, "bin"), project, home]) fs.mkdirSync(d, { recursive: true });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  // A spied fs.renameSync is restored even when its test fails, so a failure does not spread to the next test.
  afterEach(() => vi.restoreAllMocks());

  // Value: protects=where the design's files are read and written: Claude Code starts the server in the project,
  // Codex in the plugin's folder with the project in PWD, NUOCAD_WORKSPACE overrides both, and the plugin's own folder
  // (a cache the harness may replace) is never used; fails_when=the launcher saves into the plugin cache, ignores the
  // override, or takes a folder that does not exist; why_new=the launcher is new; seam=resolveWorkspace.
  it("works in the project folder, wherever the harness started it", () => {
    const ws = (env: Record<string, string | undefined>, cwd: string) => launcher.resolveWorkspace({ env, cwd, pluginRoot: plugin, home });
    expect(ws({}, project)).toEqual({ ok: true, dir: project, from: "the working directory" });
    expect(ws({ PWD: project }, plugin)).toEqual({ ok: true, dir: project, from: "PWD" });
    // With no folder outside the plugin, a NuoCAD folder in home, never home itself: a save there could replace any
    // .jsonl under home, an agent's transcript among them.
    const fallback = { ok: true, dir: path.join(home, "NuoCAD"), from: "the NuoCAD folder in the home directory", create: true };
    expect(ws({ PWD: path.join(plugin, "bin") }, plugin)).toMatchObject({ ...fallback, note: expect.stringContaining("NUOCAD_WORKSPACE") });
    // An app started from the desktop has the filesystem root as its folder, which is no project.
    expect(ws({ PWD: path.parse(project).root }, plugin)).toMatchObject(fallback);
    expect(ws({ NUOCAD_WORKSPACE: home, PWD: project }, project)).toEqual({ ok: true, dir: home, from: "NUOCAD_WORKSPACE" });
    expect(ws({ NUOCAD_WORKSPACE: path.join(tmp, "missing") }, project)).toMatchObject({ ok: false, error: expect.stringContaining("is not a folder") });
  });

  // Value: protects=which server runs: NUOCAD_MCP for a checkout or an installed package (JavaScript under this Node,
  // TypeScript under bun, anything else run directly), else a runtime bundled in the plugin (the ZIP for OpenAI's
  // directory), else the runtime the lockfile pins, in a cache folder named after the lockfile's hash, installed first
  // when it is missing; fails_when=a missing NUOCAD_MCP is run anyway, a changed lockfile reuses an old runtime, or an
  // installed runtime is installed again; why_new=the lockfile replaced npx (plan, step G6); seam=resolveServer.
  it("runs NUOCAD_MCP, else a bundled runtime, else the one the lockfile pins", () => {
    const js = path.join(tmp, "nuocad-mcp.js");
    const ts = path.join(tmp, "nuocad-mcp.ts");
    const bin = path.join(tmp, "nuocad-mcp");
    for (const f of [js, ts, bin]) fs.writeFileSync(f, "");
    fs.writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ version: "9.8.7" }));
    fs.writeFileSync(path.join(plugin, "package-lock.json"), "lock one");
    const cache = path.join(tmp, "cache");
    const server = (env: Record<string, string | undefined>, platform = "darwin") =>
      launcher.resolveServer({ env, args: ["--tools", "read"], platform, nodePath: "/usr/bin/node", pluginRoot: plugin, cache });
    expect(server({ NUOCAD_MCP: js })).toMatchObject({ ok: true, command: "/usr/bin/node", args: [js, "--tools", "read"] });
    expect(server({ NUOCAD_MCP: ts })).toMatchObject({ ok: true, command: "bun", args: [ts, "--tools", "read"] });
    expect(server({ NUOCAD_MCP: bin })).toMatchObject({ ok: true, command: bin, args: ["--tools", "read"] });
    expect(server({ NUOCAD_MCP: path.join(tmp, "nope.js") })).toMatchObject({ ok: false, error: expect.stringContaining("no such file") });

    const dir = launcher.runtimeDir({ pluginRoot: plugin, cache });
    expect(path.basename(dir)).toMatch(/^runtime-9\.8\.7-[0-9a-f]{12}$/);
    const entry = path.join(dir, launcher.SERVER_ENTRY);
    expect(server({})).toEqual({ ok: true, command: "/usr/bin/node", args: [entry, "--tools", "read"], from: "the runtime the plugin's lockfile pins", runtime: dir, install: dir });
    // The server file alone is not a runtime (a cache cleaner may have taken the rest): only the install's mark is.
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, "");
    expect(server({})).toMatchObject({ install: dir });
    fs.writeFileSync(path.join(dir, launcher.COMPLETE_MARK), "");
    expect(server({})).toMatchObject({ args: [entry, "--tools", "read"], install: undefined });
    fs.writeFileSync(path.join(plugin, "package-lock.json"), "lock two");
    expect(launcher.runtimeDir({ pluginRoot: plugin, cache })).not.toBe(dir);

    const bundled = path.join(plugin, "runtime", launcher.SERVER_ENTRY);
    fs.mkdirSync(path.dirname(bundled), { recursive: true });
    fs.writeFileSync(bundled, "");
    expect(server({})).toMatchObject({ args: [bundled, "--tools", "read"], from: "the runtime bundled in the plugin" });
    fs.rmSync(path.join(plugin, "runtime"), { recursive: true });
  });

  // Value: protects=the first start: npm ci runs in a fresh folder with --ignore-scripts and the plugin's two files,
  // and only a finished install is moved into place, so a failed one leaves nothing a later start would trust;
  // fails_when=a failed npm leaves a runtime folder behind, the install runs package scripts, or a second start that
  // lost the race reports an error; why_new=the lockfile install is new (plan, step G6); seam=installRuntime with a
  // stand-in npm; no_claim=the real npm and network (scripts/listing-community-plugins.sh's integration test runs it).
  it("installs the runtime once, and only a complete one", async () => {
    fs.writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ version: "9.8.7" }));
    fs.writeFileSync(path.join(plugin, "package-lock.json"), "{}");
    const cache = path.join(tmp, "install-cache");
    const dir = launcher.runtimeDir({ pluginRoot: plugin, cache });
    // The stand-in npm records its arguments and lays out the server entry; with FAIL it exits 1 first.
    const fakeNpm = (fail: boolean) => {
      const file = path.join(tmp, fail ? "npm-fail.mjs" : "npm-ok.mjs");
      fs.writeFileSync(file, `#!/usr/bin/env node
import fs from "node:fs"; import path from "node:path";
fs.writeFileSync("args.json", JSON.stringify(process.argv.slice(2)));
${fail ? "process.exit(1);" : ""}
const entry = ${JSON.stringify(launcher.SERVER_ENTRY)};
fs.mkdirSync(path.dirname(entry), { recursive: true }); fs.writeFileSync(entry, "");
`);
      fs.chmodSync(file, 0o755);
      return { command: file };
    };
    expect(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: fakeNpm(true) })).toMatch(/npm ci failed/);
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.readdirSync(cache)).toEqual([]);

    expect(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: fakeNpm(false) })).toBeNull();
    expect(JSON.parse(fs.readFileSync(path.join(dir, "args.json"), "utf8"))).toEqual(expect.arrayContaining(["ci", "--ignore-scripts"]));
    expect(fs.readFileSync(path.join(dir, "package-lock.json"), "utf8")).toBe("{}");
    expect(fs.existsSync(path.join(dir, launcher.SERVER_ENTRY))).toBe(true);
    // A second start that installed at the same time finds the folder taken and uses it.
    expect(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: fakeNpm(false) })).toBeNull();
    expect(fs.readdirSync(cache)).toEqual([path.basename(dir)]);
  });

  // Value: protects=the two ways an install ends early: npm exits 0 without the server (a broken lockfile or registry),
  // and a harness that gives up on a slow first start stops npm through the launcher; both leave no runtime and no
  // .install-* folder; fails_when=the entry check goes (an empty folder blocks every later install), `onChild` is no
  // longer called, or the cleanup moves out of `finally`; why_new=adversarial review 2026-12-20; seam=installRuntime's
  // `npm` and `onChild`; no_claim=Windows signal semantics.
  it("keeps nothing from an install that ends without the server or is stopped", async () => {
    fs.writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ version: "9.8.7" }));
    fs.writeFileSync(path.join(plugin, "package-lock.json"), "{}");
    const cache = path.join(tmp, "early-cache");
    const dir = launcher.runtimeDir({ pluginRoot: plugin, cache });
    const script = (name: string, body: string) => {
      const file = path.join(tmp, name);
      fs.writeFileSync(file, `#!/usr/bin/env node\n${body}\n`);
      fs.chmodSync(file, 0o755);
      return { command: file };
    };
    expect(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: script("npm-empty.mjs", "") })).toMatch(/is missing/);
    expect(fs.readdirSync(cache)).toEqual([]);

    const slow = script("npm-slow.mjs", "setTimeout(() => {}, 30_000);");
    const stopped = await launcher.installRuntime({ pluginRoot: plugin, dir, npm: slow, onChild: (c) => setTimeout(() => c.kill("SIGTERM"), 200) });
    expect(stopped).toMatch(/install was stopped \(SIGTERM\)/);
    expect(fs.readdirSync(cache)).toEqual([]);
  });

  // Value: protects=first starts on Windows, where a virus scanner or the indexer holds the new files for a moment:
  // the move into place is tried again on EPERM, EACCES and EBUSY, and any other error is reported at once;
  // fails_when=the retried codes, the count or the loop's exit change; why_new=adversarial review 2026-12-20;
  // seam=none (fs.renameSync is spied on in the test); no_claim=a real Windows file lock.
  it("tries the move into place again while the system holds the files", async () => {
    fs.writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ version: "9.8.7" }));
    fs.writeFileSync(path.join(plugin, "package-lock.json"), "{}");
    const npm = path.join(tmp, "npm-entry.mjs");
    fs.writeFileSync(npm, `#!/usr/bin/env node\nimport fs from "node:fs"; import path from "node:path";\nfs.mkdirSync(path.dirname(${JSON.stringify(launcher.SERVER_ENTRY)}), { recursive: true }); fs.writeFileSync(${JSON.stringify(launcher.SERVER_ENTRY)}, "");\n`);
    fs.chmodSync(npm, 0o755);
    const fail = (code: string) => Object.assign(new Error(`${code}: held`), { code });
    const real = fs.renameSync.bind(fs);

    const held = vi.spyOn(fs, "renameSync");
    held.mockImplementationOnce(() => { throw fail("EPERM"); }).mockImplementationOnce(() => { throw fail("EBUSY"); }).mockImplementation(real);
    const dir = launcher.runtimeDir({ pluginRoot: plugin, cache: path.join(tmp, "retry-cache") });
    expect(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: { command: npm } })).toBeNull();
    expect(held).toHaveBeenCalledTimes(3);
    expect(fs.existsSync(path.join(dir, launcher.SERVER_ENTRY))).toBe(true);
    held.mockRestore();

    const other = vi.spyOn(fs, "renameSync").mockImplementation(() => { throw fail("EXDEV"); });
    const cache = path.join(tmp, "exdev-cache");
    const dir2 = launcher.runtimeDir({ pluginRoot: plugin, cache });
    expect(await launcher.installRuntime({ pluginRoot: plugin, dir: dir2, npm: { command: npm } })).toMatch(/could not move the runtime/);
    expect(other).toHaveBeenCalledTimes(1);
    other.mockRestore();
    expect(fs.readdirSync(cache)).toEqual([]);
  });

  // Value: protects=a harness that stops the launcher stops what it runs, and the server's exit code reaches the
  // harness; fails_when=the signal handlers go, `current` stops naming the server, or the exit code is replaced;
  // why_new=adversarial review 2026-12-20; seam=none (the real launcher process with NUOCAD_MCP); no_claim=the same
  // during npm (the previous test stops npm through `onChild`), or Windows, which has no SIGTERM to forward.
  it.skipIf(process.platform === "win32")("passes a signal on to the server and returns its exit code", async () => {
    const mark = path.join(tmp, "signal-mark");
    const server = path.join(tmp, "server-signal.mjs");
    fs.writeFileSync(server, `import fs from "node:fs";
process.on("SIGTERM", () => { fs.writeFileSync(${JSON.stringify(mark)}, "SIGTERM"); process.exit(143); });
fs.writeFileSync(${JSON.stringify(mark + ".ready")}, "");
setInterval(() => {}, 1000);
`);
    const child = spawn("node", [LAUNCHER], { env: { ...process.env, NUOCAD_MCP: server, NUOCAD_WORKSPACE: project }, stdio: ["ignore", "ignore", "pipe"] });
    onTestFinished(() => void child.kill("SIGKILL"));
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    const exited = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
    for (let i = 0; i < 100 && !fs.existsSync(mark + ".ready"); i++) await new Promise((r) => setTimeout(r, 50));
    expect(fs.existsSync(mark + ".ready")).toBe(true);
    child.kill("SIGTERM");
    expect(await exited).toBe(143);
    expect(fs.readFileSync(mark, "utf8")).toBe("SIGTERM");
    // Every start names its folder and why, so a wrong guess (Codex's PWD) shows in the harness's server log.
    expect(stderr).toContain(`working in ${fs.realpathSync(project)} (from NUOCAD_WORKSPACE)`);
  });

  // Value: protects=a cache that lost files repairs itself: a runtime counts only with the install's mark, a damaged one
  // is moved aside and replaced, and the next sweep removes the moved folder; runtimes of other lockfiles go once unused
  // for OLD_RUNTIME_MS; fails_when=a half-cleaned runtime crashes every start, or blocks the move with ENOTEMPTY until a
  // user deletes it, or old 90 MB runtimes pile up; why_new=final review 2026-12-20; seam=installRuntime's `now`;
  // no_claim=a real cache cleaner, or a runtime still in use by another session's server.
  it("replaces a damaged runtime and removes old ones", async () => {
    fs.writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ version: "9.8.7" }));
    fs.writeFileSync(path.join(plugin, "package-lock.json"), "{}");
    const cache = path.join(tmp, "repair-cache");
    const dir = launcher.runtimeDir({ pluginRoot: plugin, cache });
    // Damaged: the server file is there, the rest and the mark are not.
    fs.mkdirSync(path.dirname(path.join(dir, launcher.SERVER_ENTRY)), { recursive: true });
    fs.writeFileSync(path.join(dir, launcher.SERVER_ENTRY), "");
    const now = Date.now();
    const old = path.join(cache, "runtime-0.0.9-000000000000");
    const recent = path.join(cache, "runtime-0.0.8-111111111111");
    for (const d of [old, recent]) fs.mkdirSync(d);
    const longAgo = new Date(now - 2 * launcher.OLD_RUNTIME_MS);
    fs.utimesSync(old, longAgo, longAgo);
    const npm = path.join(tmp, "npm-full.mjs");
    fs.writeFileSync(npm, `#!/usr/bin/env node
import fs from "node:fs"; import path from "node:path";
fs.mkdirSync(path.dirname(${JSON.stringify(launcher.SERVER_ENTRY)}), { recursive: true }); fs.writeFileSync(${JSON.stringify(launcher.SERVER_ENTRY)}, "");
fs.writeFileSync("dependency.js", "");
`);
    fs.chmodSync(npm, 0o755);

    expect(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: { command: npm }, now })).toBeNull();
    expect(fs.existsSync(path.join(dir, launcher.COMPLETE_MARK))).toBe(true);
    expect(fs.existsSync(path.join(dir, "dependency.js"))).toBe(true);
    const names = fs.readdirSync(cache);
    expect(names).not.toContain(path.basename(old));
    expect(names).toContain(path.basename(recent));
    const aside = names.filter((n) => n.endsWith("-damaged"));
    expect(aside).toHaveLength(1);
    // The next install's sweep removes the moved-aside folder (its time is set long past).
    fs.rmSync(path.join(dir, launcher.COMPLETE_MARK));
    expect(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: { command: npm }, now })).toBeNull();
    expect(fs.readdirSync(cache)).not.toContain(aside[0]);
  });

  // Value: protects=a signal after a child has exited stops the launcher instead of being lost (the gap between npm's
  // exit and the server's start); fails_when=stopChild reports an exited child as stopped; why_new=final review
  // 2026-12-20; seam=stopChild; no_claim=Windows' taskkill branch, which runs only on Windows.
  it("does not count an exited child as stopped", async () => {
    const child = spawn("node", ["-e", ""], { stdio: "ignore" });
    await new Promise((r) => child.on("exit", r));
    expect(launcher.stopChild(child, "SIGTERM", "linux")).toBe(false);
    const live = spawn("node", ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    onTestFinished(() => void live.kill("SIGKILL"));
    const gone = new Promise((r) => live.on("exit", r));
    expect(launcher.stopChild(live, "SIGTERM", "linux")).toBe(true);
    await gone;
  });

  // Value: protects=how npm is started: npm's own npm-cli.js beside this Node (a Unix prefix's lib/, Windows'
  // node_modules beside node.exe), run by this Node with no shell, so a Node installed under C:\Program Files starts it;
  // only a Node without its npm falls back to npm on PATH; fails_when=npm.cmd is run through a shell from a path with a
  // space (cmd splits it, the first start fails on a default Windows install); why_new=review finding 2026-12-20;
  // seam=npmCommand; no_claim=a real Windows run.
  it("starts npm without a shell when this Node has its own", () => {
    const unix = path.join(tmp, "prefix");
    const unixCli = path.join(unix, "lib", "node_modules", "npm", "bin", "npm-cli.js");
    const win = path.join(tmp, "Program Files", "nodejs");
    const winCli = path.join(win, "node_modules", "npm", "bin", "npm-cli.js");
    for (const f of [unixCli, winCli]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, "");
    }
    const unixNode = path.join(unix, "bin", "node");
    expect(launcher.npmCommand({ nodePath: unixNode, platform: "linux" })).toEqual({ command: unixNode, prefixArgs: [unixCli] });
    const winNode = path.join(win, "node.exe");
    expect(launcher.npmCommand({ nodePath: winNode, platform: "win32" })).toEqual({ command: winNode, prefixArgs: [winCli] });
    const bare = path.join(tmp, "bare", "bin", "node");
    expect(launcher.npmCommand({ nodePath: bare, platform: "linux" })).toEqual({ command: "npm", prefixArgs: [] });
    expect(launcher.npmCommand({ nodePath: bare, platform: "win32" })).toEqual({ command: "npm.cmd", prefixArgs: [], shell: true });
  });

  // Value: protects=the README's "nothing half-installed is kept" when a harness kills a first start mid-install:
  // the next install removes an `.install-*` folder older than an hour and keeps a younger one (another start's
  // install in progress); fails_when=killed installs pile up 90 MB each, or a concurrent install's folder is deleted
  // under it; why_new=review finding 2026-12-20; seam=installRuntime's `now`.
  it("removes what a killed install left, and not an install in progress", async () => {
    fs.writeFileSync(path.join(plugin, "package.json"), JSON.stringify({ version: "9.8.7" }));
    fs.writeFileSync(path.join(plugin, "package-lock.json"), "{}");
    const cache = path.join(tmp, "sweep-cache");
    const dir = launcher.runtimeDir({ pluginRoot: plugin, cache });
    const old = path.join(cache, ".install-old");
    const young = path.join(cache, ".install-young");
    for (const d of [old, young]) fs.mkdirSync(d, { recursive: true });
    const now = Date.now();
    fs.utimesSync(old, new Date(now - 2 * launcher.STALE_INSTALL_MS), new Date(now - 2 * launcher.STALE_INSTALL_MS));
    const npm = path.join(tmp, "npm-noop.mjs");
    fs.writeFileSync(npm, `#!/usr/bin/env node\nimport fs from "node:fs"; import path from "node:path";\nfs.mkdirSync(path.dirname(${JSON.stringify(launcher.SERVER_ENTRY)}), { recursive: true }); fs.writeFileSync(${JSON.stringify(launcher.SERVER_ENTRY)}, "");\n`);
    fs.chmodSync(npm, 0o755);
    expect(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: { command: npm }, now })).toBeNull();
    expect(fs.readdirSync(cache).sort()).toEqual([".install-young", path.basename(dir)].sort());
  });

  // Value: protects=where runtimes go when NUOCAD_CACHE is not set: the platform's cache folder, never the plugin;
  // fails_when=a platform's path changes or NUOCAD_CACHE is ignored; why_new=the cache is new; seam=cacheRoot.
  it("keeps runtimes in the platform's cache folder", () => {
    const home = "/h";
    expect(launcher.cacheRoot({ env: { NUOCAD_CACHE: "/c" }, platform: "darwin", home })).toBe(path.resolve("/c"));
    // A relative NUOCAD_CACHE counts from home, not from the launcher's folder (under Codex, the plugin's own).
    expect(launcher.cacheRoot({ env: { NUOCAD_CACHE: "nc" }, platform: "darwin", home })).toBe(path.resolve(home, "nc"));
    expect(launcher.cacheRoot({ env: {}, platform: "darwin", home })).toBe(path.join("/h", "Library", "Caches", "nuocad"));
    expect(launcher.cacheRoot({ env: {}, platform: "linux", home })).toBe(path.join("/h", ".cache", "nuocad"));
    expect(launcher.cacheRoot({ env: { XDG_CACHE_HOME: "/x" }, platform: "linux", home })).toBe(path.join("/x", "nuocad"));
    expect(launcher.cacheRoot({ env: { LOCALAPPDATA: "/l" }, platform: "win32", home })).toBe(path.join("/l", "nuocad", "Cache"));
  });
});

describe("the skills' worked examples", () => {
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-plugin-ws-")));
  const clients: Client[] = [];
  afterAll(async () => {
    for (const c of clients) await c.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  });

  /**
   * A server as Codex starts it: the launcher in the plugin's folder, the project named by NUOCAD_WORKSPACE, the server
   * from this checkout's source (NUOCAD_MCP), so the examples test the code beside them. Each example gets its own, so each starts
   * from an empty design.
   */
  async function connect(): Promise<Client> {
    const client = new Client({ name: "agent-plugin-test", version: "0" });
    // XDG_CONFIG_HOME names an empty folder, so the server finds no bridge of this machine and never moves into a tab it links.
    const env = { ...(process.env as Record<string, string>), NUOCAD_MCP: path.join(ROOT, "src/lib/nuocad-mcp.ts"), NUOCAD_WORKSPACE: workspace, XDG_CONFIG_HOME: path.join(workspace, ".config") };
    await client.connect(new StdioClientTransport({ command: "node", args: [LAUNCHER], cwd: PLUGIN, env, stderr: "ignore" }));
    clients.push(client);
    return client;
  }

  /** Runs one skill's example on a new server; answers the server and each call's structured reply. */
  async function run(skill: string): Promise<{ client: Client; replies: Record<string, unknown>[] }> {
    const client = await connect();
    const toolNames = new Set((await client.listTools()).tools.map((t) => t.name));
    const s = skills().find((x) => x.dir === skill)!;
    const replies: Record<string, unknown>[] = [];
    for (const [i, call] of examples(s.body).entries()) {
      let args = JSON.stringify(call.arguments);
      // "<stepId of step N in get_state>": the agent reads it from get_state, and so does the test.
      for (const m of args.matchAll(/<stepId of step (\d+) in get_state>/g)) {
        const state = (await client.callTool({ name: "get_state", arguments: {} })).structuredContent as { steps: { stepId: string }[] };
        args = args.replace(m[0], state.steps[Number(m[1])]!.stepId);
      }
      expect(toolNames, `${skill} call ${i}: tool ${call.tool}`).toContain(call.tool);
      const reply = await client.callTool({ name: call.tool, arguments: JSON.parse(args) as Record<string, unknown> });
      const structured = (reply.structuredContent ?? {}) as Record<string, unknown>;
      if (call.refused) {
        expect(reply.isError, `${skill} call ${i} should be refused`).toBe(true);
        expect(structured, `${skill} call ${i}`).toMatchObject({ error: { code: call.refused } });
      } else {
        expect(reply.isError, `${skill} call ${i} (${call.tool}): ${JSON.stringify(reply.content).slice(0, 800)}`).toBeFalsy();
      }
      replies.push({ ...structured, images: (reply.content as { type: string }[]).filter((c) => c.type === "image").length });
    }
    return { client, replies };
  }

  // Value: protects=that the skills name only what the server has: every `namespace.command` in backticks is a
  // command list_commands answers (or a view command), and `sketch.constraint.*` matches at least one; fails_when=a
  // command is renamed or removed and the skill still teaches it; why_new=the skills are new; seam=list_commands.
  it("name only commands the server has", async () => {
    const client = await connect();
    const listed = (await client.callTool({ name: "list_commands", arguments: {} })).structuredContent as { commands: { id: string }[] };
    const commandIds = new Set(listed.commands.map((c) => c.id));
    const namespaces = new Set([...commandIds].map((id) => id.split(".")[0]!));
    const viewCommands = ["view.state", "view.render", "view.apply", "view.fit", "view.home", "view.pick"];
    let checked = 0;
    for (const s of skills()) {
      for (const m of s.body.matchAll(/`([a-z_]+(?:\.[a-z_*]+)+)`/g)) {
        const id = m[1]!;
        if (!namespaces.has(id.split(".")[0]!) && id.split(".")[0] !== "view") continue; // a file name such as plate.nuocad
        if (id.endsWith(".*")) expect([...commandIds].some((c) => c.startsWith(id.slice(0, -1))), `${s.dir}: ${id}`).toBe(true);
        else expect(commandIds.has(id) || viewCommands.includes(id), `${s.dir}: ${id}`).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  }, 120_000);

  // They need the open app, so they are not run with the other examples.
  it("design-part asks the user with params user.ask takes", () => {
    const asks = [...skills().find((x) => x.dir === "design-part")!.body.matchAll(/`(\{"id": "user\.ask".*\})`/g)].map((m) => JSON.parse(m[1]!) as { params: Record<string, unknown> });
    expect(asks).toHaveLength(2);
    for (const a of asks) expect(askRequest(a.params)).toMatchObject({ prompt: a.params["prompt"] });
  });

  // Value: protects=design-part's example as an agent sends it: one batch builds the plate (the fillet naming the
  // extrude's edges by "$3"), the screenshot answers a picture, the volume is the plate's (60 × 40 × 5 less four
  // 3 mm corner fillets and four ISO 273 M3 normal clearance holes of 3.4 mm), the file lands in the project folder,
  // and the amend at the revision the skill names rebuilds the plate 8 mm thick with its holes; fails_when=a param
  // shape, a role, a revision or the claimed volume drifts from what the server does; why_new=the skill is new;
  // seam=the launcher and nuocad-mcp over stdio.
  it("design-part builds, shows, measures, saves and amends the plate", async () => {
    const { client, replies } = await run("design-part");
    expect(replies[0]).toMatchObject({ revision: 12 });
    expect(replies[1]!["images"]).toBe(1);
    const corner = 9 - (Math.PI * 9) / 4;
    const hole = Math.PI * 1.7 ** 2;
    const volume = (h: number): number => 60 * 40 * h - 4 * corner * h - 4 * hole * h;
    type Measured = { value: { bodies: { measures: { volume_mm3: number } }[] } };
    const measured = replies[2] as unknown as Measured;
    expect(measured.value.bodies).toHaveLength(1);
    expect(measured.value.bodies[0]!.measures.volume_mm3).toBeCloseTo(volume(5), 1);
    expect(Math.round(volume(5) / 100) * 100).toBe(11_800);
    expect(fs.existsSync(path.join(workspace, "plate.nuocad"))).toBe(true);
    expect(replies[4]).toMatchObject({ revision: 13 });
    expect(JSON.stringify(replies[4])).not.toContain("steps_broke");
    const thick = (await client.callTool({ name: "read", arguments: { id: "inspect.measure", params: { body: "Plate" } } })).structuredContent as Measured;
    expect(thick.value.bodies[0]!.measures.volume_mm3).toBeCloseTo(volume(8), 1);
  }, 120_000);

  // Value: protects=verify-design's example: the clearance read sees the 1 mm gap, the requirement passes at it, the
  // amend that moves B to 0.2 mm makes it fail, and the mesh export is refused while it fails; fails_when=a requirement
  // param, a revision or the refusal code drifts; why_new=the skill is new; seam=the launcher and nuocad-mcp over stdio.
  it("verify-design records a clearance that fails after a change and stops the export", async () => {
    const { replies } = await run("verify-design");
    expect(replies[0]).toMatchObject({ revision: 8 });
    expect(replies[3]).toMatchObject({ value: { counts: { pass: 1, fail: 0 } } });
    expect(replies[4]).toMatchObject({ revision: 10 });
    expect(replies[5]).toMatchObject({ value: { counts: { pass: 0, fail: 1 } } });
  }, 120_000);
});
