// nuocad-bridge's MCP relay (src/bridge/relay.ts) and the tab's end of the agent link (src/ui/agent/link.ts), end to end
// in Node: the real bridge on an ephemeral loopback port, a "tab" that is the link over a CAD runtime in process, and
// the SDK's own MCP client as the agent. What GATE-LOCAL-BRIDGE taught is held here: the tools are listed with no tab
// (the package's list, then the one the last tab sent), a call without a tab or past the timeout answers Unavailable,
// one tab holds the link, the agent is told when a tab links or the user changes the design, sessions are capped.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ResourceUpdatedNotificationSchema, ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { defaultSettings } from "../src/bridge/config.js";
import { mcpClientToken, mcpSetupText, mcpTokenFile } from "../src/bridge/mcpToken.js";
import { createBridge } from "../src/bridge/server.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import { wrapTools } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import { LONG_CALL_TOOLS } from "../src/mcp/longCalls.js";
import { uiTools } from "../src/mcp/ui.js";
import { userTools } from "../src/mcp/user.js";
import { viewTools } from "../src/mcp/view.js";
import { agent, bridge, cad, cleanUp, closers, CREDENTIAL, description, structured, tab, text } from "./bridge-support.js";

afterEach(cleanUp);

describe("the MCP relay", () => {
  it("lists NuoCAD's tools before any tab linked, and answers a call Unavailable without a headless runtime", async () => {
    const { url } = await bridge({ headlessRuntime: false });
    const c = await agent(url);
    const names = (await c.listTools()).tools.map((t) => t.name);
    expect(names).toEqual([...nuocadTools(), ...viewTools(null), ...uiTools(null), ...userTools(null), ...LONG_CALL_TOOLS].map((t) => t.name));
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect(r.isError).toBe(true);
    expect(structured(r)["error"]).toMatchObject({ code: "Unavailable", sideEffects: "none" });
    expect(text(r)).toMatch(/no NuoCAD tab is linked/);
  });

  it("forwards an agent's calls to the linked tab, which runs them on its own design", async () => {
    const { url, token, bridge: b } = await bridge();
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const c = await agent(url);
    expect(await description(c, "execute")).toContain("sketch.create");
    const made = await c.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch on XY", expected_revision: 0 } });
    expect(made.isError).toBeFalsy();
    const state = structured(await c.callTool({ name: "get_state", arguments: {} }));
    expect(state["revision"]).toBe(1);
    expect(t.calls).toContainEqual({ tool: "execute", intent: "a sketch on XY" });
    expect(t.calls.at(-1)).toBeNull();
    const log = await c.readResource({ uri: "nuocad://design/log" });
    expect((log.contents[0] as { text: string }).text).toContain("sketch.create");
    expect(b.relayProblem).toBeNull();
  });

  it("keeps the list the last tab sent, and refuses calls once the tab is gone", async () => {
    const { url, token } = await bridge({ headlessRuntime: false });
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const c = await agent(url);
    await c.listTools(); // the tab's list, kept
    t.link.stop();
    await new Promise((r) => setTimeout(r, 50));
    expect(await description(c, "execute")).toContain("sketch.create");
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect(structured(r)["error"]).toMatchObject({ code: "Unavailable" });
  });

  it("adds the tools that came since to a list an older tab left", async () => {
    // The file the bridge keeps the last tab's list in, from before show_design.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-bridge-"));
    closers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "bridge-mcp-tools.json"), JSON.stringify({ tools: [{ name: "get_state", description: "the older tab's", inputSchema: { type: "object" } }] }));
    const { url, token } = await bridge({ stateFile: path.join(dir, "bridge-tokens.json") });
    const c = await agent(url);
    const names = async () => (await c.listTools()).tools.map((t) => t.name);
    const all = [...nuocadTools(), ...viewTools(null), ...uiTools(null), ...userTools(null), ...LONG_CALL_TOOLS].map((t) => t.name);
    expect((await names()).sort()).toEqual([...all].sort());
    expect(await description(c, "get_state")).toBe("the older tab's");
    // A tab that is linked says what it has itself.
    await tab(url, token, toolContext(await cad())).reach("linked");
    expect(await description(c, "get_state")).not.toBe("the older tab's");
  });

  it("answers the kept list, never an error, when the tab fails to list its tools", async () => {
    const { url, token } = await bridge();
    const ctx = toolContext(await cad());
    const failing: ToolContext = { ...ctx, commands: () => Promise.reject(new Error("the runtime is busy")), onPush: (l) => ctx.onPush(l) };
    await tab(url, token, failing).reach("linked");
    const names = (await (await agent(url)).listTools()).tools.map((t) => t.name);
    expect(names).toEqual([...nuocadTools(), ...viewTools(null), ...uiTools(null), ...userTools(null), ...LONG_CALL_TOOLS].map((t) => t.name));
  });

  it("tells a connected agent the tool list changed when a tab links", async () => {
    const { url, token } = await bridge();
    const c = await agent(url);
    const told = new Promise<void>((r) => c.setNotificationHandler(ToolListChangedNotificationSchema, async () => r()));
    await new Promise((r) => setTimeout(r, 100)); // the client's notification stream opens
    await tab(url, token, toolContext(await cad())).reach("linked");
    await told;
  });

  it("tells a subscribed agent when the user changes the design", async () => {
    const { url, token } = await bridge();
    const rt = await cad();
    await tab(url, token, toolContext(rt)).reach("linked");
    const c = await agent(url);
    const updated = new Promise<string>((r) => c.setNotificationHandler(ResourceUpdatedNotificationSchema, async (n) => r(n.params.uri)));
    await c.subscribeResource({ uri: "nuocad://design/state" });
    // The user, in the same tab: another session of the runtime.
    const user = toolContext(rt);
    closers.push(() => user.dispose());
    await user.execute("sketch.create", { plane: "XY" }, user.meta("the user's sketch"));
    expect(await updated).toBe("nuocad://design/state");
  });

  it("answers Running, nothing changed, when a read outlasts its wait", async () => {
    const { url, token } = await bridge({ relayTimeoutMs: 200 });
    const hang = wrapTools(nuocadTools(), (call, next) => (call.tool.name === "get_state" ? new Promise(() => undefined) : next(call)));
    await tab(url, token, toolContext(await cad()), { tools: hang }).reach("linked");
    const r = await (await agent(url)).callTool({ name: "get_state", arguments: {} });
    expect(structured(r)["error"]).toMatchObject({ code: "Running", sideEffects: "none", context: { tool: "get_state", pending: expect.any(String) } });
    expect(text(r)).toMatch(/still running in the NuoCAD tab after 200 ms: it only reads/);
  });

  it("lets one tab hold the link: a second is refused until it takes over", async () => {
    const { url, token } = await bridge();
    const rt = await cad();
    const first = tab(url, token, toolContext(rt));
    await first.reach("linked");
    const second = tab(url, token, toolContext(rt));
    await second.reach("taken");
    expect(second.states.at(-1)).toMatchObject({ state: "taken", detail: expect.stringMatching(/another NuoCAD tab holds/) });
    const third = tab(url, token, toolContext(rt), { takeover: true });
    await third.reach("linked");
    await first.reach("taken");
  });

  // Value: protects=only the tab a request was sent to settles it, and only the tab holding the link sends change
  // events; fails_when=the tabId check on /v1/tab/answers or /v1/tab/events is dropped or loosened (a second paired tab,
  // or one taken over and posting late, settles an agent's call or fakes its notifications); why_new=the tab tests above
  // drive the real link, which always sends its own tabId; seam=none; no_claim=the browser's fetch stream (Node fetch).
  it("lets only the linked tab answer its requests and send change events", async () => {
    const { url, token } = await bridge({ relayTimeoutMs: 5000 });
    const auth = { Authorization: `Bearer ${token}` };
    const stream = await fetch(`${url}/v1/tab/requests`, { headers: auth });
    const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
    closers.push(() => reader.cancel());
    let buffered = "";
    const next = async (): Promise<{ event: string; data: Record<string, unknown> }> => {
      for (;;) {
        const end = buffered.indexOf("\n\n");
        if (end >= 0) {
          const block = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) return { event, data: JSON.parse(data) as Record<string, unknown> };
          continue; // a keep-alive comment
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("the stream ended");
        buffered += value;
      }
    };
    const post = (route: string, body: unknown) => fetch(`${url}${route}`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const hello = await next();
    expect(hello.event).toBe("hello");
    const tabId = hello.data["tabId"] as string;

    const c = await agent(url);
    const pending = c.callTool({ name: "get_state", arguments: {} });
    let request = await next();
    // The agent's own requests on connect (tools/list…): an error makes the relay answer its kept list.
    while (request.event !== "request" || request.data["method"] !== "tools/call") {
      if (request.event === "request") await post("/v1/tab/answers", { tabId, id: request.data["id"], error: { code: -32603, message: "not in this test" } });
      request = await next();
    }
    const id = request.data["id"];
    expect((await post("/v1/tab/answers", { tabId: "another-tab", id, result: { content: [{ type: "text", text: "forged" }] } })).status).toBe(409);
    expect((await post("/v1/tab/events", { tabId: "another-tab", changed: "revision" })).status).toBe(409);
    expect((await post("/v1/tab/events", { tabId, changed: "revision" })).status).toBe(200);
    // The forged answer settled nothing: the request still waits for its own tab.
    expect((await post("/v1/tab/answers", { tabId, id, result: { content: [{ type: "text", text: "from the linked tab" }] } })).status).toBe(200);
    expect(text(await pending)).toBe("from the linked tab");
  });

  // Value: protects=a pairing removed while a tab is linked (nuocad-bridge --unpair) stops agent calls reaching that
  // tab, and the tab learns it must pair again; fails_when=the relay forwards down an open stream without asking the
  // pairing again; why_new=the pairing tests check new connections only; seam=none; no_claim=the CLI writing the file.
  it("runs nothing more in a tab whose pairing was removed while it was linked, and tells it to pair again", async () => {
    const { url, token, bridge: b } = await bridge();
    const t = tab(url, token, toolContext(await cad()));
    await t.reach("linked");
    const c = await agent(url);
    b.pairing.unpairAll();
    const r = await c.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "after the unpair", expected_revision: 0 } });
    expect(structured(r)["error"]).toMatchObject({ code: "Unavailable", sideEffects: "none" });
    expect(t.calls).not.toContainEqual({ tool: "execute", intent: "after the unpair" });
    expect(t.ctx.revision).toBe(0);
    await t.reach("unpaired");
  });

  // Value: protects=an agent's tools/list answers within the list timeout when the tab is slow, from the kept list;
  // fails_when=the list waits the call timeout (60 s), past an MCP client's own, which drops the server;
  // why_new=the kept-list test above has a tab that fails at once; seam=none (listTimeoutMs is the bridge's option);
  // no_claim=a real client's startup timeout.
  it("answers the kept tool list when the tab is slow to list its tools", async () => {
    const { url, token } = await bridge({ relayTimeoutMs: 5000, relayListTimeoutMs: 150 });
    const ctx = toolContext(await cad());
    const slow: ToolContext = { ...ctx, commands: () => new Promise(() => undefined), onPush: (l) => ctx.onPush(l) };
    await tab(url, token, slow).reach("linked");
    const started = Date.now();
    const names = (await (await agent(url)).listTools()).tools.map((t) => t.name);
    expect(names).toEqual([...nuocadTools(), ...viewTools(null), ...uiTools(null), ...userTools(null), ...LONG_CALL_TOOLS].map((t) => t.name));
    expect(Date.now() - started).toBeLessThan(3000); // gstack-timing-ok: the bound under test is the list timeout
  });

  it("tells the tab to pair again when the bridge does not know its token", async () => {
    const { url } = await bridge();
    const t = tab(url, "not-a-token", toolContext(await cad()));
    await t.reach("unpaired");
  });

  it("names both causes when the bridge cannot be reached, and keeps trying", async () => {
    const t = tab("http://127.0.0.1:9", "x", toolContext(await cad()));
    await t.reach("unreachable");
    expect(t.states.find((s) => s.state === "unreachable")).toMatchObject({ detail: expect.stringMatching(/not running, or this browser's permission/) });
    await new Promise((r) => setTimeout(r, 300));
    expect(t.states.filter((s) => s.state === "connecting").length).toBeGreaterThan(1);
  });

  it("keeps at most maxSessions agent sessions, closing the least recently used", async () => {
    const { url, bridge: b } = await bridge({ maxMcpSessions: 2 });
    const first = await agent(url);
    await agent(url);
    await agent(url);
    expect(b.relayProblem).toBeNull();
    await expect(first.listTools()).rejects.toThrow(/404|no session/);
  });

  it("refuses an agent without the client credential", async () => {
    const { url } = await bridge();
    await expect(agent(url, "wrong")).rejects.toThrow(/401|credential/);
  });
});

describe("the MCP client credential", () => {
  it("is made once, kept for the owner only, and given to Claude Code and Codex by --mcp-setup", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-mcp-token-"));
    closers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = mcpTokenFile(path.join(dir, "bridge-tokens.json"))!;
    const token = mcpClientToken(file);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mcpClientToken(file)).toBe(token);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const text = mcpSetupText(8765, token);
    expect(text).toContain(`claude mcp add --transport http nuocad http://127.0.0.1:8765/mcp --header "Authorization: Bearer ${token}"`);
    expect(text).toContain("codex mcp add nuocad --url http://127.0.0.1:8765/mcp --bearer-token-env-var NUOCAD_MCP_TOKEN");
    expect(mcpClientToken(null)).not.toBe(mcpClientToken(null));
  });

  // Value: protects=a kept token file that is empty or too short is replaced, never taken as the credential (an empty
  // one would let a request with no Authorization through /mcp's constant-time compare), and a state directory the
  // credential cannot be kept in leaves the bridge serving with a fresh one; fails_when=the kept-token check is loosened
  // or a write failure stops the bridge; why_new=the test above reads back a good file only; seam=none;
  // no_claim=permissions on other platforms (POSIX mode bits only).
  it("replaces a kept file too short to be a token, and runs with a fresh one where it cannot keep it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-mcp-token-"));
    closers.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = mcpTokenFile(path.join(dir, "bridge-tokens.json"))!;
    for (const kept of ["", "short\n"]) {
      fs.rmSync(file, { force: true });
      fs.writeFileSync(file, kept, { mode: 0o644 });
      const token = mcpClientToken(file);
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(fs.readFileSync(file, "utf8")).toBe(`${token}\n`);
      // A replaced file is the owner's alone, whatever mode it had.
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }
    // The state directory is a file: the credential cannot be kept, the bridge still answers with one of its own.
    const blocker = path.join(dir, "not-a-dir");
    fs.writeFileSync(blocker, "");
    const lines: string[] = [];
    const b = createBridge({ ...defaultSettings(), stateFile: path.join(blocker, "state", "bridge-tokens.json") }, { version: "test", adapters: [], log: (l) => lines.push(l) });
    const port = await b.listen(0);
    closers.push(() => b.close());
    expect(b.mcpToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(lines.join("\n")).toContain("cannot keep the MCP client credential");
    const r = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { Authorization: "Bearer " } });
    expect(r.status).toBe(401);
  });
});
