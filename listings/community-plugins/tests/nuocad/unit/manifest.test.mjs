// The NuoCAD plugin's manifests, MCP configurations, skills and README: what Codex, Claude Code and Antigravity read
// to install it, and what a reviewer reads first.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { PLUGIN, pluginJson, skills } from "../support/plugin.mjs";

describe("the NuoCAD plugin's manifests", () => {
  it("name the same plugin, version, description and licence in all three harnesses' manifests", () => {
    const codex = pluginJson(".codex-plugin/plugin.json");
    const claude = pluginJson(".claude-plugin/plugin.json");
    const antigravity = pluginJson(".antigravity-plugin/plugin.json");
    const runtime = pluginJson("package.json");
    for (const m of [claude, antigravity]) {
      for (const field of ["name", "version", "description", "license"]) assert.equal(m[field], codex[field], field);
    }
    assert.equal(codex.name, "nuocad");
    assert.equal(runtime.version, codex.version, "package.json's version is the plugin's");
    assert.equal(runtime.license, codex.license);
    assert.ok(fs.readFileSync(path.join(PLUGIN, "LICENSE"), "utf8").length > 1000, "LICENSE");
  });

  it("give Codex what the marketplace and its directory show", () => {
    const codex = pluginJson(".codex-plugin/plugin.json");
    assert.equal(codex.author.name, "Erik Unger");
    for (const field of ["homepage", "repository"]) assert.match(codex[field], /^https:\/\//, field);
    const ui = codex.interface;
    for (const field of ["displayName", "shortDescription", "longDescription", "developerName", "category"]) {
      assert.ok(typeof ui[field] === "string" && ui[field].trim(), `interface.${field}`);
    }
    assert.deepEqual(ui.capabilities, ["Read", "Write"]);
    assert.ok(ui.defaultPrompt.length >= 1);
    for (const prompt of ui.defaultPrompt) assert.match(prompt, /^Use \$(design-part|verify-design) /);
    for (const field of ["logo", "composerIcon"]) assert.ok(fs.statSync(path.join(PLUGIN, ui[field])).isFile(), field);
    for (const field of ["websiteURL", "privacyPolicyURL", "termsOfServiceURL"]) {
      if (ui[field] !== undefined) assert.match(ui[field], /^https:\/\//, field);
    }
  });

  it("start the server the same way in every harness: node running the launcher in the plugin", () => {
    assert.deepEqual(pluginJson(".mcp.json"), { mcpServers: { nuocad: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/bin/nuocad-mcp.mjs"] } } });
    const codex = pluginJson(".codex-plugin/plugin.json");
    assert.equal(codex.mcpServers, "./codex.mcp.json");
    const server = pluginJson("codex.mcp.json").mcpServers.nuocad;
    assert.equal(server.command, "node");
    assert.deepEqual(server.args, ["./bin/nuocad-mcp.mjs"]);
    assert.equal(server.cwd, ".", "Codex resolves the launcher from the plugin's folder");
    // Codex starts the server with a cleared environment: every variable the launcher reads is passed by name (PWD is
    // how it finds the project), and the proxy variables npm needs on the first start.
    const read = new Set([...fs.readFileSync(path.join(PLUGIN, "bin", "nuocad-mcp.mjs"), "utf8").matchAll(/env\.([A-Z_]+)/g)].map((m) => m[1]));
    for (const name of [...read, "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"]) assert.ok(server.env_vars.includes(name), name);
    assert.deepEqual(pluginJson("mcp_config.json"), { mcpServers: { nuocad: { command: "node", args: ["bin/nuocad-mcp.mjs"] } } });
  });
});

describe("the NuoCAD plugin's skills", () => {
  it("follow the Agent Skills rules", () => {
    const all = skills();
    assert.deepEqual(all.map((s) => s.dir).sort(), ["design-part", "verify-design"]);
    for (const s of all) {
      assert.equal(s.name, s.dir);
      assert.match(s.name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
      assert.ok(s.description.length > 80 && s.description.length <= 1024, `${s.dir} description length`);
      assert.doesNotMatch(s.description, /[<>]/);
      assert.match(s.body, /```json/, `${s.dir} has a worked example`);
    }
  });
});

describe("the NuoCAD plugin's README", () => {
  // CONTRIBUTING.md: "the first safe prompt, prerequisites, permissions, authentication, data boundaries, and failure
  // behavior"; Anthropic's checklist: a README of at least 40 words that describes "everything the plugin runs,
  // sends, or fetches".
  const readme = fs.readFileSync(path.join(PLUGIN, "README.md"), "utf8");
  it("has the sections a cold start needs", () => {
    for (const heading of ["First prompt", "Prerequisites", "Authentication", "What it runs and fetches", "Where files go", "When something fails", "Licence"]) {
      assert.match(readme, new RegExp(`^## ${heading}$`, "m"), heading);
    }
  });
  it("names every host the first start downloads from", () => {
    const hosts = new Set(
      Object.values(pluginJson("package-lock.json").packages)
        .map((p) => p.resolved)
        .filter(Boolean)
        .map((u) => new URL(u).host),
    );
    for (const host of hosts) assert.ok(readme.includes(host), host);
  });
});
