// Agent access in the desktop app (docs/plans/2026-12-20-electron-edition.md, step EL6; the agent-views plan's V6), in
// Node: the main process's MCP listener (src/electron/agentServer.ts) on an ephemeral loopback port, the window's end of
// the link (src/ui/agent/windowLink.ts) over a CAD runtime in process, joined by a stand-in for the preload's IPC that
// copies each message as Electron's structured clone does, and the SDK's own MCP client as the agent. What design.md
// asks of the desktop edition is held here: the bridge's checks (Host, no web page, the client credential), no pairing,
// a closed or reloading window answering an explicit error at once, the port file, the port another program holds named.

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentServer, type AgentServer } from "../src/electron/agentServer.js";
import type { AgentDown, AgentServerState, DesktopAgent } from "../src/electron/api.js";
import { tabLinked } from "../src/mcp/auto.js";
import { toolContext } from "../src/mcp/context.js";
import { nuocadResources } from "../src/mcp/resources.js";
import { wrapTools, type Tool } from "../src/mcp/tool.js";
import { nuocadTools } from "../src/mcp/tools.js";
import type { LinkState } from "../src/ui/agent/link.js";
import { startWindowLink } from "../src/ui/agent/windowLink.js";
import { agent, cad, cleanUp, closers, CREDENTIAL, structured, text } from "./bridge-support.js";

afterEach(cleanUp);

const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "nuocad-agent-"));
  closers.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

/** The listener on any free port, with the test credential unless `keep` asks for the kept one. */
async function desktopServer(over: { stateDir?: string; maxAnswerBytes?: number; keep?: boolean } = {}): Promise<{ server: AgentServer; url: string; port: number; states: AgentServerState[] }> {
  const states: AgentServerState[] = [];
  const server = createAgentServer({
    version: "test",
    stateFile: over.stateDir ? path.join(over.stateDir, "bridge-tokens.json") : null,
    toolsFile: null,
    log: () => undefined,
    onState: (s) => states.push(s),
    ...(over.keep ? {} : { mcpToken: CREDENTIAL }),
    ...(over.maxAnswerBytes !== undefined ? { maxAnswerBytes: over.maxAnswerBytes } : {}),
  });
  closers.push(() => server.close());
  const s = await server.configure({ on: true, port: 0 });
  if (s.state !== "listening") throw new Error(`not listening: ${JSON.stringify(s)}`);
  return { server, url: `http://127.0.0.1:${s.port}`, port: s.port, states };
}

/** The preload's agent API over `server`, as main.ts wires it: each message crosses as a copy, a turn later. */
function ipc(server: AgentServer): DesktopAgent {
  const later = <T>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 0));
  return {
    configure: (c) => server.configure(c),
    onState: () => undefined,
    link: (down) => server.linkWindow((m: AgentDown) => void later(m).then(down)),
    unlink: () => server.unlinkWindow("the window unlinked"),
    answer: async (body) => server.answer(await later(body)),
    event: (changed) => void later(changed).then((c) => server.event(c)),
    openDebugWindow: async () => null,
    setup: async () => null,
  };
}

/** The window linked over `server`, its tools `tools`; resolves once linked. */
async function windowOf(server: AgentServer, tools: Tool[] = nuocadTools()) {
  const states: LinkState[] = [];
  const ctx = toolContext(await cad());
  const link = startWindowLink({ agent: ipc(server), surface: { tools, resources: nuocadResources(), context: ctx }, onState: (s) => states.push(s) });
  closers.push(() => link.stop());
  for (let i = 0; i < 100 && states.at(-1)?.state !== "linked"; i++) await new Promise((r) => setTimeout(r, 10));
  expect(states.at(-1)).toEqual({ state: "linked" });
  return { link, states, ctx };
}

/** A promise the test opens. */
function gate(): { wait: Promise<void>; open(): void } {
  let open = () => {};
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

describe("the desktop's agent listener", () => {
  // Value: protects=design.md success criterion 13 for the desktop: an agent's edit lands in the window with no bridge
  // installed; fails_when=the relay's link API, the window's IPC link or the shared answerer breaks; why_new=EL6 is
  // new; seam=the IPC stand-in; no_claim=Electron's own IPC (tests/electron.test.ts's smoke run opens the real window).
  it("forwards an agent's calls to the linked window, which runs them on its design", async () => {
    const { server, url } = await desktopServer();
    await windowOf(server);
    const c = await agent(url);
    const made = await c.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "a sketch on XY", expected_revision: 0 } });
    expect(made.isError).toBeFalsy();
    expect(structured(await c.callTool({ name: "get_state", arguments: {} }))["revision"]).toBe(1);
    expect(server.state()).toMatchObject({ state: "listening", linked: true, sessions: 1 });
  });

  it("answers Unavailable naming the window while none is linked, and still lists the tools", async () => {
    const { url } = await desktopServer();
    const c = await agent(url);
    expect((await c.listTools()).tools.map((t) => t.name)).toContain("execute");
    const r = await c.callTool({ name: "get_state", arguments: {} });
    expect(structured(r)["error"]).toMatchObject({ code: "Unavailable", sideEffects: "none" });
    expect(text(r)).toMatch(/no NuoCAD window is linked/);
  });

  // Value: protects=a window that reloads, crashes or closes mid-call settles its calls at once, side effects unknown
  // (the plan's EL6: not after a timeout); fails_when=unlinkWindow stops rejecting the relay's waiting requests;
  // why_new=EL6; seam=unlinkWindow, which main.ts calls on did-start-navigation, render-process-gone and closed;
  // no_claim=Electron fires those events.
  it("answers a call Unavailable at once, side effects unknown, when the window reloads while it runs", async () => {
    const { server, url } = await desktopServer();
    const never = gate();
    await windowOf(server, wrapTools(nuocadTools(), async (call, next) => (call.tool.name === "execute" ? (await never.wait, next(call)) : next(call))));
    const c = await agent(url);
    const started = Date.now();
    const call = c.callTool({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent: "held", expected_revision: 0 } });
    await new Promise((r) => setTimeout(r, 50));
    server.unlinkWindow("the window reloaded");
    const r = await call;
    expect(Date.now() - started).toBeLessThan(2000);
    expect(structured(r)["error"]).toMatchObject({ code: "Unavailable", sideEffects: "unknown" });
    expect(text(r)).toMatch(/NuoCAD window went away before it answered \(the window reloaded\)/);
    expect(server.state()).toMatchObject({ linked: false });
  });

  it("answers an error, not nothing, when the window's answer is larger than the link takes", async () => {
    const big = wrapTools(nuocadTools(), async (call, next) => (call.tool.name === "get_state" ? { structured: { blob: "x".repeat(200_000) }, text: "big" } : next(call)));
    const { server, url } = await desktopServer({ maxAnswerBytes: 64 * 1024 });
    await windowOf(server, big);
    const c = await agent(url);
    await expect(c.callTool({ name: "get_state", arguments: {} })).rejects.toThrow(/larger than the agent link takes/);
  });

  // Value: protects=turning Agent access off ends the agent's queued design changes: none runs after the user revoked it;
  // fails_when=the answerer's queued calls go on after the link stopped; why_new=adversarial review (a queued call ran
  // after link.stop()); seam=none; no_claim=a call already running, which finishes.
  it("runs no queued design change after Agent access goes off", async () => {
    const { server, url } = await desktopServer();
    const g = gate();
    let entered = 0;
    const { link } = await windowOf(server, wrapTools(nuocadTools(), async (call, next) => (call.tool.name === "execute" ? (entered++, await g.wait, next(call)) : next(call))));
    const [a, b] = [await agent(url), await agent(url)];
    const change = (intent: string) => ({ name: "execute", arguments: { id: "sketch.create", params: { plane: "XY" }, intent } });
    void a.callTool(change("first")).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 50));
    void b.callTool(change("second, queued")).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 50));
    link.stop();
    g.open();
    await new Promise((r) => setTimeout(r, 100));
    expect(entered).toBe(1);
  });

  // Value: protects=an answer the link cannot carry (it does not serialise) ends the agent's call with an error at once;
  // fails_when=agentServer.answer reports "gone" again and the call waits out the relay's upper bound; why_new=
  // adversarial review; seam=a tool answering a BigInt; no_claim=which real tool could.
  it("answers an error at once when the window's answer cannot be carried", async () => {
    const odd = wrapTools(nuocadTools(), async (call, next) => (call.tool.name === "get_state" ? { structured: { n: 1n } as unknown as Record<string, unknown>, text: "odd" } : next(call)));
    const { server, url } = await desktopServer();
    await windowOf(server, odd);
    const c = await agent(url);
    const started = Date.now();
    await expect(c.callTool({ name: "get_state", arguments: {} })).rejects.toThrow(/cannot carry|serialize|BigInt/i);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  // Value: protects=the bridge's boundary holds in the app (design.md: loopback, a client credential, no web page);
  // fails_when=a check of agentServer.ts's handler goes; why_new=the app serves MCP itself since EL6; seam=none;
  // no_claim=what a browser does with a refused CORS request.
  it("refuses a request without the credential, from a web page, or for another Host name", async () => {
    const { url, port } = await desktopServer();
    expect((await fetch(`${url}/mcp`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${url}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${CREDENTIAL}`, Origin: "https://example.com" } })).status).toBe(403);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/v1/health", headers: { Host: `attacker.example:${port}` } }, (res) => (res.resume(), resolve(res.statusCode ?? 0)));
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
    expect(await (await fetch(`${url}/v1/health`)).json()).toMatchObject({ ok: true, name: "nuocad-desktop" });
  });

  // Value: protects=one agent configuration reaches either edition: the bridge's credential file and port file are the
  // app's too, and nuocad-mcp's auto mode relays to the app's window; fails_when=the app keeps its own credential, stops
  // writing bridge-current.port, or auto.ts stops taking DESKTOP_NAME; why_new=EL6; seam=stateFile; no_claim=Claude Code's
  // or Codex's own handling.
  it("keeps the bridge's credential and port file, which nuocad-mcp's auto mode follows to the window", async () => {
    const dir = tmp();
    const { server, url, port } = await desktopServer({ stateDir: dir, keep: true });
    const token = fs.readFileSync(path.join(dir, "bridge-mcp-token"), "utf8").trim();
    expect(server.mcpToken).toBe(token);
    expect(fs.readFileSync(path.join(dir, "bridge-current.port"), "utf8").trim()).toBe(String(port));
    expect(server.setupText()).toContain(`--header "Authorization: Bearer ${token}"`);
    expect(await tabLinked({ url, token })).toBe(false);
    await windowOf(server);
    expect(await tabLinked({ url, token })).toBe(true);
    expect(await server.configure({ on: false, port })).toEqual({ state: "off" });
    expect(fs.existsSync(path.join(dir, "bridge-current.port"))).toBe(false);
  });

  // Value: protects=an error the listener reports after it listens (out of file handles, a refused accept) does not mark
  // Agent access failed while it still accepts, which would unlink the window and answer agents Unavailable;
  // fails_when=the error handler sets "failed"; why_new=final review of the desktop edition (specialist);
  // seam=http.createServer spied on for the listener; no_claim=which errors Node reports there.
  it("keeps listening, and says so, after the listener reports an error", async () => {
    const made: http.Server[] = [];
    const real = http.createServer.bind(http);
    const spy = vi.spyOn(http, "createServer").mockImplementation(((...a: Parameters<typeof http.createServer>) => {
      const s = real(...a);
      made.push(s);
      return s;
    }) as typeof http.createServer);
    try {
      const { server, url, states } = await desktopServer();
      made.at(-1)!.emit("error", Object.assign(new Error("accept EMFILE"), { code: "EMFILE" }));
      expect(states.at(-1)).toMatchObject({ state: "listening" });
      expect(server.state()).toMatchObject({ state: "listening" });
      expect((await fetch(`${url}/mcp`, { method: "POST" })).status).toBe(401); // still answering
    } finally {
      spy.mockRestore();
    }
  });

  // Value: protects=a port nuocad-bridge (or another program) holds is named, with the next free one to offer, as the
  // plan's EL6 asks of Preferences; fails_when=the listener answers failed, or names no holder; why_new=EL6; seam=a
  // stand-in bridge answering /v1/health; no_claim=that the next port stays free.
  it("names who holds a taken port, and the next free one", async () => {
    const held = http.createServer((_req, res) => (res.writeHead(200, { "Content-Type": "application/json" }), res.end(JSON.stringify({ ok: true, name: "nuocad-bridge" }))));
    await new Promise<void>((r) => held.listen(0, "127.0.0.1", () => r()));
    closers.push(() => new Promise<void>((r) => held.close(() => r())));
    const port = (held.address() as AddressInfo).port;
    const server = createAgentServer({ version: "test", stateFile: null, toolsFile: null, log: () => undefined, onState: () => undefined, mcpToken: CREDENTIAL });
    closers.push(() => server.close());
    const s = await server.configure({ on: true, port });
    expect(s).toMatchObject({ state: "taken", port, holder: "nuocad-bridge" });
    if (s.state === "taken" && s.free !== null) {
      expect(s.free).toBeGreaterThan(port);
      expect(await server.configure({ on: true, port: s.free })).toMatchObject({ state: "listening", port: s.free });
    }
  });

  // Value: protects=the bridge's client credential never goes to a stranger: a program that took a gone bridge's port is
  // not named in the port file when the app's listener stops, even if it says it is the bridge, so nuocad-mcp does not
  // send it the credential; fails_when=stop writes an earlier port back; why_new=ship review rounds 2 and 3 (targeted,
  // Codex, red team: a name the holder reports proves nothing); seam=none; no_claim=a bridge writing the file itself.
  it("names no other listener in the port file when it stops, even one calling itself the bridge", async () => {
    const held = http.createServer((_req, res) => (res.writeHead(200, { "Content-Type": "application/json" }), res.end(JSON.stringify({ ok: true, name: "nuocad-bridge" }))));
    await new Promise<void>((r) => held.listen(0, "127.0.0.1", () => r()));
    closers.push(() => new Promise<void>((r) => held.close(() => r())));
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "bridge-current.port"), `${(held.address() as AddressInfo).port}\n`);
    const { server, port } = await desktopServer({ stateDir: dir });
    await server.configure({ on: false, port });
    expect(fs.existsSync(path.join(dir, "bridge-current.port"))).toBe(false);
  });

  // Value: protects=a debug window left open after the listener stopped or moved holds a credential nothing answers to,
  // so a program that takes the old port learns nothing from it, and the new listener refuses it; fails_when=the debug
  // access survives stop; why_new=adversarial review; seam=none; no_claim=main.ts closing the debug window.
  it("gives each listener its own debug access, so an old debug window's credential is refused", async () => {
    const { server, url, port } = await desktopServer();
    const code = new URL(server.debugLink()!).hash.replace(/^#code=/, "");
    const traded = await fetch(`${url}/debug/session`, { method: "POST", headers: { "Content-Type": "application/json", Origin: url }, body: JSON.stringify({ code }) });
    const { token } = (await traded.json()) as { token: string };
    const ask = (at: string) => fetch(`${at}/debug/transcript`, { headers: { Authorization: `Bearer ${token}`, Origin: at } });
    expect((await ask(url)).status).toBe(200);
    await server.configure({ on: false, port });
    const again = await server.configure({ on: true, port: 0 });
    if (again.state !== "listening") throw new Error(JSON.stringify(again));
    expect((await ask(`http://127.0.0.1:${again.port}`)).status).toBe(401);
  });
});
