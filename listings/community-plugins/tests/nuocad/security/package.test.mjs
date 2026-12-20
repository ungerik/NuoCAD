// What the NuoCAD plugin installs and runs, checked against what its README declares: every package pinned with an
// sha512 from two hosts, no install scripts, no shell, nothing personal or secret in the files, and the size limits
// Anthropic's directory applies (the same files are listed there).

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { PLUGIN, pluginFiles, pluginJson } from "../support/plugin.mjs";

describe("the runtime the NuoCAD plugin installs", () => {
  const runtime = pluginJson("package.json");
  const lock = pluginJson("package-lock.json");
  const tarball = `https://github.com/ungerik/NuoCAD/releases/download/v${runtime.version}/nuocad-${runtime.version}.tgz`;

  it("pins every package to an exact version", () => {
    assert.equal(runtime.private, true);
    for (const [name, spec] of Object.entries(runtime.dependencies)) {
      if (name === "nuocad") assert.equal(spec, tarball);
      else assert.match(spec, /^\d+\.\d+\.\d+$/, name);
    }
    assert.equal(lock.lockfileVersion, 3);
    assert.deepEqual(lock.packages[""].dependencies, runtime.dependencies, "npm ci needs the lockfile to match package.json");
  });

  it("downloads only from registry.npmjs.org and NuoCAD's own release, each with an sha512", () => {
    const entries = Object.entries(lock.packages).filter(([k]) => k !== "");
    assert.ok(entries.length > 50);
    for (const [name, p] of entries) {
      assert.match(p.integrity ?? "", /^sha512-/, name);
      assert.ok(p.resolved === tarball || p.resolved?.startsWith("https://registry.npmjs.org/"), `${name}: ${p.resolved}`);
    }
  });

  it("is installed without install scripts and without a shell", () => {
    const source = fs.readFileSync(path.join(PLUGIN, "bin", "nuocad-mcp.mjs"), "utf8");
    assert.match(source, /"ci", "--ignore-scripts"/);
    // npm runs as `node npm-cli.js`, without a shell; a shell only for the fallback to npm.cmd on PATH on Windows,
    // which Node cannot start without one.
    assert.deepEqual(source.match(/shell: [^,\n}]+/g).map((m) => m.trim()), ["shell: true", "shell: npm.shell ?? false"]);
    assert.doesNotMatch(source, /\bexec(Sync)?\(|eval\(|new Function/);
  });
});

describe("the NuoCAD plugin's files", () => {
  const files = pluginFiles();
  const text = files.filter((f) => !/\.(png|jpe?g|gif|webp)$/.test(f));

  it("hold no installed packages, personal paths or secrets", () => {
    assert.ok(!files.some((f) => f.split(path.sep).includes("node_modules")), "node_modules");
    for (const f of text) {
      const content = fs.readFileSync(path.join(PLUGIN, f), "utf8");
      assert.doesNotMatch(content, /\/Users\/[a-z]|\/home\/[a-z]|C:\\{1,2}Users\\{1,2}/i, `${f}: a personal path`);
      assert.doesNotMatch(content, /-----BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{20}|sk-[A-Za-z0-9]{20}|AKIA[0-9A-Z]{16}/, `${f}: a secret`);
    }
  });

  it("stay within Anthropic's directory limits: at most 512 files, text files under 256 KiB, images the only binaries", () => {
    assert.ok(files.length <= 512, `${files.length} files`);
    for (const f of text) {
      assert.ok(fs.statSync(path.join(PLUGIN, f)).size < 256 * 1024, `${f} is 256 KiB or more`);
      assert.ok(!fs.readFileSync(path.join(PLUGIN, f)).includes(0), `${f} is binary`);
    }
  });
});
