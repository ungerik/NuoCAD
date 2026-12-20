// The launcher, bin/nuocad-mcp.mjs: which folder the server works in, which server it runs, and how the first start
// installs the runtime the lockfile pins. A stand-in npm takes the real one's place; the integration test runs npm.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { LAUNCHER } from "../support/plugin.mjs";

const launcher = await import(LAUNCHER);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-launcher-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A plugin folder of its own, with a package.json of `version` and a lockfile of `lock`. */
function fakePlugin(name, version = "9.8.7", lock = "{}") {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version }));
  fs.writeFileSync(path.join(dir, "package-lock.json"), lock);
  return dir;
}

describe("the launcher's working folder", () => {
  it("is NUOCAD_WORKSPACE, else the harness's folder outside the plugin, else home", () => {
    const plugin = fakePlugin("ws-plugin");
    const project = path.join(tmp, "project");
    const home = path.join(tmp, "home");
    for (const d of [project, home]) fs.mkdirSync(d, { recursive: true });
    const ws = (env, cwd) => launcher.resolveWorkspace({ env, cwd, pluginRoot: plugin, home });
    assert.deepEqual(ws({}, project), { ok: true, dir: project, from: "the working directory" });
    assert.deepEqual(ws({ PWD: project }, plugin), { ok: true, dir: project, from: "PWD" });
    assert.equal(ws({ PWD: path.join(plugin, "bin") }, plugin).dir, path.join(home, "NuoCAD"), "never the plugin's own folder, nor home itself");
    assert.deepEqual(ws({ NUOCAD_WORKSPACE: home }, project), { ok: true, dir: home, from: "NUOCAD_WORKSPACE" });
    assert.equal(ws({ NUOCAD_WORKSPACE: path.join(tmp, "missing") }, project).ok, false);
  });
});

describe("the launcher's server", () => {
  it("is NUOCAD_MCP, else a bundled runtime, else the runtime the lockfile pins", () => {
    const plugin = fakePlugin("server-plugin");
    const cache = path.join(tmp, "server-cache");
    const server = (env) => launcher.resolveServer({ env, args: ["x"], platform: "linux", nodePath: "/n", pluginRoot: plugin, cache });
    const given = path.join(tmp, "given.js");
    fs.writeFileSync(given, "");
    assert.deepEqual(server({ NUOCAD_MCP: given }).args, [given, "x"]);
    assert.equal(server({ NUOCAD_MCP: path.join(tmp, "nope.js") }).ok, false);

    const dir = launcher.runtimeDir({ pluginRoot: plugin, cache });
    assert.match(path.basename(dir), /^runtime-9\.8\.7-[0-9a-f]{12}$/);
    assert.deepEqual(server({}), {
      ok: true,
      command: "/n",
      args: [path.join(dir, launcher.SERVER_ENTRY), "x"],
      from: "the runtime the plugin's lockfile pins",
      runtime: dir,
      install: dir,
    });
    const bundled = path.join(plugin, "runtime", launcher.SERVER_ENTRY);
    fs.mkdirSync(path.dirname(bundled), { recursive: true });
    fs.writeFileSync(bundled, "");
    assert.deepEqual(server({}).args, [bundled, "x"]);
  });

  it("keys the runtime by the lockfile, so a changed lockfile installs again", () => {
    const cache = path.join(tmp, "key-cache");
    const one = launcher.runtimeDir({ pluginRoot: fakePlugin("key-a", "1.0.0", "a"), cache });
    const two = launcher.runtimeDir({ pluginRoot: fakePlugin("key-b", "1.0.0", "b"), cache });
    assert.notEqual(one, two);
  });
});

describe("the launcher's install", () => {
  /** A stand-in npm: records its arguments, then fails, or lays out the server entry. */
  function fakeNpm(fail) {
    const file = path.join(tmp, fail ? "npm-fail.mjs" : "npm-ok.mjs");
    fs.writeFileSync(
      file,
      `#!${process.execPath}
import fs from "node:fs"; import path from "node:path";
fs.writeFileSync("args.json", JSON.stringify(process.argv.slice(2)));
${fail ? "process.exit(1);" : ""}
fs.mkdirSync(path.dirname(${JSON.stringify(launcher.SERVER_ENTRY)}), { recursive: true });
fs.writeFileSync(${JSON.stringify(launcher.SERVER_ENTRY)}, "");
`,
    );
    fs.chmodSync(file, 0o755);
    return { command: file };
  }

  it("keeps nothing from a failed install, and runs npm ci without install scripts", async () => {
    const plugin = fakePlugin("install-plugin");
    const cache = path.join(tmp, "install-cache");
    const dir = launcher.runtimeDir({ pluginRoot: plugin, cache });
    assert.match(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: fakeNpm(true) }), /npm ci failed/);
    assert.deepEqual(fs.readdirSync(cache), []);
    assert.equal(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: fakeNpm(false) }), null);
    const args = JSON.parse(fs.readFileSync(path.join(dir, "args.json"), "utf8"));
    assert.equal(args[0], "ci");
    assert.ok(args.includes("--ignore-scripts"));
    assert.equal(await launcher.installRuntime({ pluginRoot: plugin, dir, npm: fakeNpm(false) }), null, "a second start uses the first's runtime");
    assert.deepEqual(fs.readdirSync(cache), [path.basename(dir)]);
  });
});
