// @vitest-environment happy-dom
// The MCP debug window's page (src/bridge/debugPage.ts) run as the bridge serves it, against a stand-in bridge: it
// trades the link's code for a token, follows the event stream, lists the calls newest first, opens a call's detail,
// filters, and shows what an agent sees now. Agent data reaches the page as text only.

import { ReadableStream } from "node:stream/web";
import { TextDecoderStream } from "node:stream/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEBUG_PAGE_HTML, debugPageScript } from "../src/bridge/debugPage.js";

const session = { id: "s-1", client: { name: "claude-code", version: "2.1" }, startedAt: Date.now(), closedAt: null };
const call = (seq: number, over: Record<string, unknown> = {}) => ({
  seq,
  at: Date.now(),
  session: "s-1",
  method: "tools/call",
  target: "execute",
  command: "sketch.create",
  intent: "a sketch on XY",
  status: "done",
  ms: 12,
  refused: null,
  revision: { before: 0, after: 1 },
  pictures: 0,
  replyBytes: 420,
  ...over,
});

interface Stub {
  readonly requests: string[];
  push(event: string, data: unknown): void;
}

function stubBridge(): Stub {
  const requests: string[] = [];
  let send: (s: string) => void = () => undefined;
  const reply = (status: number, body: unknown) => ({ ok: status < 400, status, headers: new Headers(), json: async () => body, blob: async () => new Blob([JSON.stringify(body)]) });
  vi.stubGlobal("TextDecoderStream", TextDecoderStream);
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${path} ${new Headers(init?.headers).get("authorization") ?? ""}`.trim());
    if (path === "/debug/session") return reply(200, { token: "debug-token" });
    if (path === "/debug/events") {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          const enc = new TextEncoder();
          send = (s) => c.enqueue(enc.encode(s));
          send(`event: hello\ndata: ${JSON.stringify({ relay: { available: true, linked: true, sessions: 1 }, sessions: [session], calls: [call(1), call(2, { target: "get_state", command: null, intent: null, revision: { before: 1, after: 1 } })] })}\n\n`);
        },
      });
      return { ok: true, status: 200, body };
    }
    if (path === "/debug/agent-view")
      return reply(200, {
        available: true,
        at: Date.now(),
        linked: true,
        instructions: "Work in NuoCAD through its tools.",
        tools: { from: "tab", list: [{ name: "get_state", description: "The design's state.", inputSchema: { type: "object" } }] },
        reads: { get_state: { result: { content: [{ type: "text", text: "revision: 1" }], structuredContent: { revision: 1 } } }, get_history: { unavailable: "no tab" }, list_commands: { unavailable: "no tab" } },
      });
    if (path === "/debug/calls/1")
      return reply(200, { session: "s-1", method: "tools/call", target: "execute", params: { id: "sketch.create", intent: "<img src=x onerror=alert(1)>" }, result: { content: [{ type: "text", text: "made Sketch1" }], structuredContent: { revision: 1 } }, error: null, revision: { before: 0, after: 1 }, ms: 12, status: "done", pictures: [] });
    return reply(404, { error: { message: `nothing at ${path}` } });
  });
  return { requests, push: (event, data) => send(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`) };
}

/** The page's markup without its stylesheet and script (happy-dom loads neither; the test runs the script itself). */
const load = () => {
  document.documentElement.innerHTML = DEBUG_PAGE_HTML.replace(/^<!doctype html>\s*<html lang="en">/, "").replace(/<\/html>\s*$/, "").replace(/<link [^>]*>|<script [^>]*><\/script>/g, "");
};
const settle = () => new Promise((r) => setTimeout(r, 30));
const rowsText = () => [...document.querySelectorAll("#calls > li")].filter((li) => !(li as HTMLElement).hidden).map((li) => li.querySelector(".row")!.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("the MCP debug window's page", () => {
  it("trades the link's code, lists the calls newest first, and shows what an agent sees", async () => {
    const bridge = stubBridge();
    load();
    history.replaceState(null, "", "/debug#code=one-time-code");
    new Function(debugPageScript())();
    await settle();
    await settle();

    expect(bridge.requests[0]).toBe("POST /debug/session");
    expect(location.hash).toBe("");
    expect(sessionStorage.getItem("nuocad-mcp-debug-token")).toBe("debug-token");
    expect(bridge.requests).toContain("GET /debug/events Bearer debug-token");
    expect(document.getElementById("status")!.textContent).toBe("NuoCAD tab linked · 1 agent session");
    expect(rowsText()).toEqual([expect.stringContaining("get_state"), expect.stringContaining("execute sketch.create")]);
    expect(rowsText()[1]).toContain("r0→r1");
    expect(rowsText()[1]).toContain("claude-code");

    bridge.push("call", call(3, { status: "running", ms: null, command: "extrude", intent: "a box", revision: null, replyBytes: null }));
    await settle();
    expect(rowsText()[0]).toContain("execute extrude");
    expect(rowsText()[0]).toContain("running");

    const filter = document.getElementById("f-text") as HTMLInputElement;
    filter.value = "extrude";
    filter.dispatchEvent(new Event("input"));
    expect(rowsText()).toHaveLength(1);
    filter.value = "";
    filter.dispatchEvent(new Event("input"));

    (document.querySelector('#calls > li[data-seq="1"] .row') as HTMLElement).click();
    await settle();
    const detail = document.querySelector('#calls > li[data-seq="1"] .detail')!;
    expect(detail.textContent).toContain("made Sketch1");
    // An argument that looks like HTML stays text.
    expect(detail.querySelector("img")).toBeNull();
    expect(detail.textContent).toContain("<img src=x onerror=alert(1)>");

    await new Promise((r) => setTimeout(r, 300));
    const sees = document.getElementById("sees")!.textContent!;
    expect(sees).toContain("A NuoCAD tab is linked");
    expect(sees).toContain("Tools: 1");
    expect(sees).toContain("get_history: unavailable");
  });

  it("says how to open it when it has no link", async () => {
    stubBridge();
    load();
    history.replaceState(null, "", "/debug");
    new Function(debugPageScript())();
    await settle();
    expect(document.getElementById("notice")!.textContent).toMatch(/Open the debug window from NuoCAD/);
    expect(document.getElementById("status")!.textContent).toBe("Not connected");
  });
});
