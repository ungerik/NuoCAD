// The NuoCAD plugin end to end, as a harness runs it: `node bin/nuocad-mcp.mjs` from the plugin's folder installs the
// runtime its lockfile pins into an empty cache (npm ci, network), then serves MCP over stdio, and each skill's worked
// example runs call by call with the results its text claims. Also the safe failure paths: no folder to work in, and
// a first start that cannot download.
//
// NUOCAD_OFFLINE=1 skips the tests that download, and says so: a skipped test is no evidence that the plugin installs.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { after, before, describe, it } from "node:test";
import { LAUNCHER, PLUGIN, connect, examples, skills } from "../support/plugin.mjs";

const offline = process.env.NUOCAD_OFFLINE === "1";
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-e2e-")));
const cache = path.join(tmp, "cache");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/**
 * The environment a harness gives the launcher, with the runtime cache and the project folder of this test. XDG_CONFIG_HOME
 * names an empty folder, so the server finds no NuoCAD bridge of this machine and never moves into a tab it links.
 */
function harnessEnv(workspace, extra = {}) {
  return { ...process.env, NUOCAD_CACHE: cache, NUOCAD_WORKSPACE: workspace, NUOCAD_MCP: "", XDG_CONFIG_HOME: path.join(tmp, "config"), ...extra };
}

/** Runs one skill's example on a new server; answers each call's structured reply and its picture count. */
async function runExample(skill, workspace) {
  const client = await connect({ env: harnessEnv(workspace) });
  try {
    const tools = new Set((await client.listTools()).map((t) => t.name));
    const replies = [];
    for (const [i, call] of examples(skills().find((s) => s.dir === skill).body).entries()) {
      let args = JSON.stringify(call.arguments);
      // "<stepId of step N in get_state>": the agent reads it from get_state, and so does the test.
      for (const m of args.matchAll(/<stepId of step (\d+) in get_state>/g)) {
        const state = (await client.call("get_state")).structuredContent;
        args = args.replace(m[0], state.steps[Number(m[1])].stepId);
      }
      assert.ok(tools.has(call.tool), `${skill} call ${i}: no tool ${call.tool}`);
      const reply = await client.call(call.tool, JSON.parse(args));
      const structured = reply.structuredContent ?? {};
      if (call.refused) {
        assert.equal(reply.isError, true, `${skill} call ${i} should be refused`);
        assert.equal(structured.error?.code, call.refused);
      } else {
        assert.ok(!reply.isError, `${skill} call ${i} (${call.tool}): ${JSON.stringify(reply.content).slice(0, 600)}`);
      }
      replies.push({ ...structured, images: reply.content.filter((c) => c.type === "image").length });
    }
    return { client, replies };
  } catch (e) {
    await client.close();
    throw e;
  }
}

describe("the NuoCAD plugin's server", { timeout: 600_000 }, () => {
  before(() => fs.mkdirSync(cache, { recursive: true }));

  it("installs its runtime on the first start and runs design-part's example", { skip: offline && "NUOCAD_OFFLINE=1: not downloaded, not tested" }, async () => {
    const workspace = fs.mkdtempSync(path.join(tmp, "ws-"));
    const { client, replies } = await runExample("design-part", workspace);
    try {
      assert.match(client.stderr(), /installing the NuoCAD runtime/);
      assert.equal(fs.readdirSync(cache).filter((d) => d.startsWith("runtime-")).length, 1);
      assert.equal(replies[0].revision, 12);
      assert.equal(replies[1].images, 1, "the screenshot answers a picture");
      // 60 × 40 plate, four r3 corner fillets, four 3.4 mm (ISO 273 M3 normal) holes.
      const volume = (h) => 60 * 40 * h - 4 * (9 - (Math.PI * 9) / 4) * h - 4 * Math.PI * 1.7 ** 2 * h;
      assert.ok(Math.abs(replies[2].value.bodies[0].measures.volume_mm3 - volume(5)) < 0.1);
      assert.ok(fs.existsSync(path.join(workspace, "plate.nuocad")), "saved in the project folder");
      assert.equal(replies[4].revision, 13);
      const thick = (await client.call("read", { id: "inspect.measure", params: { body: "Plate" } })).structuredContent;
      assert.ok(Math.abs(thick.value.bodies[0].measures.volume_mm3 - volume(8)) < 0.1, "the holes follow the thicker plate");
    } finally {
      await client.close();
    }
  });

  it("reuses the runtime and runs verify-design's example", { skip: offline && "NUOCAD_OFFLINE=1: not downloaded, not tested" }, async () => {
    const workspace = fs.mkdtempSync(path.join(tmp, "ws-"));
    const { client, replies } = await runExample("verify-design", workspace);
    try {
      assert.doesNotMatch(client.stderr(), /installing the NuoCAD runtime/);
      assert.equal(replies[0].revision, 8);
      assert.deepEqual([replies[3].value.counts.pass, replies[3].value.counts.fail], [1, 0], "pass, fail");
      assert.equal(replies[4].revision, 10);
      assert.deepEqual([replies[5].value.counts.pass, replies[5].value.counts.fail], [0, 1], "pass, fail");
    } finally {
      await client.close();
    }
  });
});

describe("the NuoCAD plugin's safe failures", () => {
  it("refuses to start without a folder to work in, before installing anything", () => {
    const empty = path.join(tmp, "unused-cache");
    const r = spawnSync(process.execPath, [LAUNCHER], { cwd: PLUGIN, env: { ...harnessEnv(path.join(tmp, "missing")), NUOCAD_CACHE: empty }, encoding: "utf8", input: "" });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /NUOCAD_WORKSPACE=.* is not a folder/);
    assert.equal(r.stdout, "", "stdout is the MCP connection");
    assert.ok(!fs.existsSync(empty));
  });

  it("exits with a reason and keeps nothing when the first start cannot download", () => {
    const failing = path.join(tmp, "offline-cache");
    const env = harnessEnv(tmp, { NUOCAD_CACHE: failing, npm_config_offline: "true", npm_config_cache: path.join(tmp, "empty-npm-cache") });
    const r = spawnSync(process.execPath, [LAUNCHER], { cwd: PLUGIN, env, encoding: "utf8", input: "" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /npm ci failed .*downloads from registry.npmjs.org/);
    assert.equal(r.stdout, "", "stdout is the MCP connection");
    assert.deepEqual(fs.readdirSync(failing), [], "no runtime folder, no leftover install folder");
  });
});
