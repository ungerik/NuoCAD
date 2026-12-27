// The live 3D view in a client (docs/plans/2026-12-18-agent-views.md, step V11): the viewer's HTML in a headless Chrome,
// framed as an MCP host frames an app (a sandbox without same-origin, a policy that allows no network), by a page that
// answers the extension's messages with the real tools over a runtime here. It draws the design, follows its changes and
// view.highlight, and what the user clicks reaches the model by its ref. A machine without Chrome skips it.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { float32Of, uint32Of, type SceneAnswer, type ScenePayload } from "../src/mcp/app/scene.js";
import { viewerHtml } from "../src/mcp/app/viewerHtml.js";
import { toolContext, type ToolContext } from "../src/mcp/context.js";
import { POLL_MS } from "../src/mcp/app/viewer/pace.js";
import { callToolResult } from "../src/mcp/dispatch.js";
import { callTool, listTools, type Tool } from "../src/mcp/tool.js";
import { SCENE_TOOL, viewTools } from "../src/mcp/view.js";
import { recordCalls } from "../src/runtime/record.js";
import { CadRuntime } from "../src/runtime/runtime.js";
import type { OpCall, Snapshot } from "../src/runtime/protocol.js";
import { headlessViewEndpoint, snapshotOf } from "../src/view/headless.js";
import type { V3 } from "../src/view/orbit.js";
import { sceneOfSnapshot } from "../src/view/scene.js";
import { sceneAnswer } from "../src/view/scenePayload.js";
import { findChrome, launchChrome, type Chrome, type Page } from "./browser/chrome.js";
import { kernel, solver } from "./support.js";

const CHROME = findChrome();
/** A folder to keep a picture of each step in, to look at (unset: none). */
const PICTURES = process.env["NUOCAD_LIVE_VIEW_PICTURES"];
/** The frame, and the view's height in the chat (main.ts INLINE_HEIGHT). */
const WIDTH = 900, HEIGHT = 460;
/** A place beside a design that is framed whole. Not below it: the status line takes a second row there when it has much to
 *  say, sooner with a wider font. */
const BESIDE = [2, HEIGHT / 2] as const;

/** What an MCP host allows an app that asks for no domain (the extension's default policy). */
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'";

interface Client {
  /** It refuses what the user picks (`window.refusing`, which a test may change); the test may read its frame, as with
   *  `readable`. */
  readonly refuse?: boolean;
  /** The frame has the page's origin, so the test sees what the view says in it. A real client's has not. */
  readonly readable?: boolean;
  /** Whether it takes context for the model at all. */
  readonly takesContext?: boolean;
}

/** The client: frames the view, answers its requests, and keeps what it sent (`window.seen`, `window.context`), with the
 *  view's own answers in `window.answers`. While `window.failing` is above 0 the server refuses a scene call. An answer
 *  with a scene in it waits for the promise in `window.holding`. */
const hostPage = (html: string, input: Record<string, unknown>, { refuse = false, readable = refuse, takesContext = true }: Client) => /*html*/ `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#fff">
<iframe id="app" sandbox="allow-scripts${readable ? " allow-same-origin" : ""}" style="border:0;width:${WIDTH}px;height:${HEIGHT}px;display:block"></iframe>
<script>
const frame = document.getElementById("app");
window.seen = []; window.context = null; window.keys = []; window.modes = []; window.answers = []; window.failing = 0; window.refusing = ${refuse};
const post = (m) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...m }, "*");
addEventListener("message", async (e) => {
  if (e.source !== frame.contentWindow) return;
  const m = e.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (!m.method) return void window.answers.push(m);
  window.seen.push(m.method);
  if (m.method === "ui/initialize") return post({ id: m.id, result: { protocolVersion: m.params.protocolVersion, hostInfo: { name: "test", version: "0" },
    hostCapabilities: { serverTools: {}${takesContext ? ", updateModelContext: { text: {}, structuredContent: {} }" : ""} }, hostContext: { theme: "light", displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"] } } });
  if (m.method === "ui/notifications/initialized") return post({ method: "ui/notifications/tool-input", params: { arguments: ${JSON.stringify(input)} } });
  if (m.method === "tools/call") {
    if (window.failing > 0) return void (window.failing--, post({ id: m.id, result: { isError: true, content: [{ type: "text", text: "no NuoCAD tab is linked" }] } }));
    const result = await (await fetch("/call", { method: "POST", body: JSON.stringify(m.params) })).json();
    window.keys.push([m.params.arguments.since ?? null, result.structuredContent.key, result.structuredContent.scene !== null]);
    if (result.structuredContent.scene) await window.holding;
    return post({ id: m.id, result });
  }
  if (m.method === "ui/request-display-mode") { window.modes.push(m.params.mode); return post({ id: m.id, result: { mode: m.params.mode } }); }
  if (m.method === "ui/update-model-context" && window.refusing) return post({ id: m.id, error: { code: -32000, message: "no" } });
  if (m.method === "ui/update-model-context") { window.context = m.params; return post({ id: m.id, result: {} }); }
  if (m.id !== undefined) post({ id: m.id, result: {} });
});
frame.srcdoc = ${JSON.stringify(html).replace(/</g, "\\u003c")};
</script></body></html>`;

interface ModelContext {
  readonly content: { readonly text: string }[];
  readonly structuredContent: { readonly nuocad_selection: { readonly count: number; readonly items: { kind: string; body: string; index: number; ref: { step: string; role?: string } | null; path?: string[] }[] } };
}

interface Design {
  readonly ctx: ToolContext;
  readonly tools: Tool[];
  snapshot(): Promise<Snapshot>;
  /** The revision a file holds, which the tests move as a save would. */
  saved: number;
}

/** A plate 40 × 30 × 12 at the origin, as the user or the agent goes on to change it. */
function plate(): Design {
  const r = recordCalls(kernel, solver, {
    description: "a plate",
    calls: [
      { intent: "sketch", call: { op: "sketch.create", params: { plane: "XY" } } },
      { intent: "outline", call: { op: "sketch.edit", command: "sketch.rectangle.two_point", params: { p0: [0, 0], p1: [40, 30] } } },
      { intent: "finish", call: { op: "sketch.finish", params: {} } },
      { intent: "plate", call: { op: "solid.extrude", params: { distance: 12, name: "Plate" } } },
    ],
  });
  if (!r.ok) throw new Error(r.what);
  const runtime = new CadRuntime(kernel, solver);
  const opened = runtime.handle({ kind: "open", log: r.log });
  if (opened.kind !== "opened" || !opened.ok) throw new Error("the design did not open");
  return designIn(runtime);
}

/** Makes the view ask ten times a second instead of once (pace.ts), as each test waits for several answers; each time only
 *  after the frame that shows the last answer, which on a busy machine may take longer than that. */
const HURRY = `<script>{ const wait = window.setTimeout; window.setTimeout = (f, ms, ...a) => ms === ${POLL_MS} ? wait(() => requestAnimationFrame(() => f(...a)), 100) : wait(f, ms, ...a); }</script>`;

/** The design of `runtime`, with the view tools over it. */
function designIn(runtime: CadRuntime): Design {
  const ctx = toolContext(runtime);
  const snapshot = () => snapshotOf(ctx);
  const design: Design = { ctx, tools: [], snapshot, saved: runtime.ops.revision };
  design.tools.push(...viewTools(headlessViewEndpoint(snapshot, { unsaved: () => runtime.ops.revision !== design.saved })));
  return design;
}

/** Runs commands on `design` one after the other. */
async function run(design: Design, ...commands: readonly (readonly [string, Record<string, unknown>])[]): Promise<void> {
  for (const [id, params] of commands) {
    await design.ctx.state(); // the revision the change is decided on
    const r = await design.ctx.execute(id, params, design.ctx.meta(id));
    if (!r.ok) throw new Error(`${id}: ${r.error.what}`);
  }
}

/** A box extruded from z = 0, over the rectangle from `p0` to `p1`. */
const box = (name: string, p0: [number, number], p1: [number, number], distance: number) =>
  [
    ["sketch.create", { plane: "XY" }],
    ["sketch.rectangle.two_point", { p0, p1 }],
    ["sketch.finish", {}],
    ["solid.extrude", { distance, name, operation: "new" }],
  ] as const;

/** Where the view shows `p` once it stands in the standard view that looks from `from`, fitted to the scene. */
function pixel(scene: ScenePayload, from: V3, p: V3): [number, number] {
  const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (a: V3): V3 => [a[0] / Math.hypot(...a), a[1] / Math.hypot(...a), a[2] / Math.hypot(...a)];
  const { min, max } = scene.bounds!;
  const d = unit(from), right = unit([-d[1], d[0], 0]);
  const up: V3 = [d[1] * right[2] - d[2] * right[1], d[2] * right[0] - d[0] * right[2], d[0] * right[1] - d[1] * right[0]];
  const v: V3 = [p[0] - (min[0] + max[0]) / 2, p[1] - (min[1] + max[1]) / 2, p[2] - (min[2] + max[2]) / 2];
  // view3d.ts fit: half the box's diagonal and 15 % more is half the view's height.
  const scale = HEIGHT / 2 / ((Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2) * 1.15);
  return [WIDTH / 2 + dot(v, right) * scale, HEIGHT / 2 - dot(v, up) * scale];
}

/** The y all points of the first body's edge `k` share, null when they share none. */
function sharedY(scene: ScenePayload, k: number): number | null {
  const m = scene.meshes[scene.bodies[0]!.meshId]!, lines = float32Of(m.lines), [start, count] = m.edges[k]!;
  const y = new Set(Array.from({ length: count }, (_, i) => lines[3 * (start + i) + 1]!));
  return y.size === 1 ? [...y][0]! : null;
}

describe.skipIf(!CHROME)("the live 3D view in a client", () => {
  let chrome: Chrome;
  const servers: http.Server[] = [];

  beforeAll(async () => {
    chrome = await launchChrome(CHROME!);
  }, 60_000);
  afterAll(async () => {
    await chrome?.close();
    for (const s of servers) s.close();
  });

  /** The view of a new plate, opened as show_design with `input` opens it, once it drew the first scene. */
  async function open(input: Record<string, unknown> | ((s: Snapshot) => Record<string, unknown>), { design = plate(), ...client }: { design?: Design } & Client = {}) {
    const html = (await viewerHtml()).replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${POLICY}">${HURRY}`);
    const page = hostPage(html, typeof input === "function" ? input(await design.snapshot()) : input, client);
    const server = http.createServer((req, res) => {
      if (req.url !== "/call") return void res.setHeader("content-type", "text/html").end(req.url === "/" ? page : "");
      let body = "";
      req.on("data", (d) => (body += String(d)));
      req.on("end", () => {
        const p = JSON.parse(body) as { name: string; arguments: Record<string, unknown> };
        // A client runs a view's call only of a tool the server listed (T3 Code: "This app cannot call that tool.").
        void listTools(design.tools, design.ctx)
          .then((listed) => {
            if (!listed.some((t) => t.name === p.name)) throw new Error(`not listed: ${p.name}`);
            return callTool(design.tools, p.name, p.arguments, design.ctx);
          })
          .then((r) => res.end(JSON.stringify(callToolResult(r))), (e: unknown) => res.writeHead(500).end(String(e)));
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const p = await chrome.open(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const polls = () => p.evaluate<[string | null, string, boolean][]>("window.keys");
    await expect.poll(async () => (await polls()).length, { timeout: 20_000 }).toBeGreaterThan(0);
    /** After the view has drawn the design as it is now: the answer under way may be older, the next is not, and the view asks
     *  once more only when that one is drawn (HURRY). */
    const drawn = async () => {
      const n = (await polls()).length;
      await expect.poll(async () => (await polls()).length, { timeout: 10_000 }).toBeGreaterThan(n + 2);
    };
    /** `expression` with the view's own window and document, which the client made readable (its policy forbids eval). */
    const inView = <T>(expression: string) => p.evaluate<T>(`((window, document) => (${expression}))(document.getElementById("app").contentWindow, document.getElementById("app").contentDocument)`);
    return { ...design, design, page: p, polls, drawn, inView };
  }

  /** The view's page by itself with `design` in it, as wide as the frame, turned to the standard view `view`. */
  async function preview(design: Design, view: string) {
    const answer = sceneAnswer(sceneOfSnapshot(await design.snapshot()), null, null, "headless");
    const given = `<script>window.__NUOCAD_SCENE__ = ${JSON.stringify(answer).replace(/</g, "\\u003c")};</script><style>#app { width: ${WIDTH}px; }</style>`;
    const html = (await viewerHtml()).replace("<head>", () => `<head>${given}`);
    // The scene comes before the page's own charset, too far down for the browser to look for that.
    const server = http.createServer((_, res) => void res.setHeader("content-type", "text/html; charset=utf-8").end(html));
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const page = await chrome.open(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const shownView = () => page.evaluate<string>(`document.querySelector("select").value`);
    const turnTo = (v: string) => page.evaluate(`(() => { const s = document.querySelector("select"); s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event("change")); })()`);
    await turnTo(view);
    /** The name of what a click at `at` picks, null for nothing. */
    const pick = async (at: readonly [number, number]) => {
      await page.click(at[0], at[1]);
      return page.evaluate<string | null>(`document.querySelector("#sel span")?.textContent ?? null`);
    };
    return { page, scene: answer.scene!, shownView, turnTo, pick };
  }

  const picked = async (page: Page) => (await page.evaluate<Partial<ModelContext> | null>("window.context"))?.structuredContent?.nuocad_selection ?? null;

  /** The share of the view's pixels in the agent's purple. */
  async function purple(page: Page, name: string): Promise<number> {
    const png = await page.screenshot();
    if (PICTURES) fs.writeFileSync(path.join(PICTURES, `${name}.png`), Buffer.from(png, "base64"));
    return page.evaluate<number>(`(async () => {
      const b = await createImageBitmap(await (await fetch("data:image/png;base64,${png}")).blob());
      const c = new OffscreenCanvas(b.width, b.height).getContext("2d");
      c.drawImage(b, 0, 0);
      const d = c.getImageData(0, 0, b.width, b.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > d[i + 1] + 50 && d[i + 2] > d[i + 1] + 50) n++;
      return n / (d.length / 4);
    })()`);
  }

  /** Whether a pixel of the colour `is` says (of r, g and b) is drawn at each of `points`, within two pixels. */
  async function drawnAt(page: Page, points: readonly (readonly [number, number])[], is: string, name: string): Promise<boolean[]> {
    const png = await page.screenshot();
    if (PICTURES) fs.writeFileSync(path.join(PICTURES, `${name}.png`), Buffer.from(png, "base64"));
    return page.evaluate<boolean[]>(`(async () => {
      const b = await createImageBitmap(await (await fetch("data:image/png;base64,${png}")).blob());
      const c = new OffscreenCanvas(b.width, b.height).getContext("2d");
      c.drawImage(b, 0, 0);
      const k = b.width / innerWidth;
      return ${JSON.stringify(points)}.map(([x, y]) => {
        const d = c.getImageData(Math.round((x - 2) * k), Math.round((y - 2) * k), Math.ceil(5 * k), Math.ceil(5 * k)).data;
        for (let i = 0; i < d.length; i += 4) {
          const [r, g, b] = d.slice(i, i + 3);
          if (${is}) return true;
        }
        return false;
      });
    })()`);
  }

  /** The face of the plate every corner of which lies at z = `z`. */
  const faceAt = (s: Snapshot, z: number) => {
    const b = s.bodies[0]!, m = s.meshes[b.meshId]!;
    return m.faces.findIndex((f) => m.indices.slice(f.start, f.start + f.count).every((i) => Math.abs(m.positions[3 * i + 2]! - z) < 1e-6));
  };

  it("draws the design with no network, then asks only whether it changed", async () => {
    const v = await open({});
    await v.drawn();
    expect(await v.page.evaluate("window.seen.slice(0, 2)")).toEqual(["ui/initialize", "ui/notifications/initialized"]);
    const [first, ...rest] = await v.polls();
    expect(first).toEqual([null, first![1], true]);
    for (const poll of rest) expect(poll).toEqual([first![1], first![1], false]);
    expect(v.page.errors).toEqual([]);
  });

  it("shows what the agent lights, and stops when it is cleared", async () => {
    const v = await open({ view: "iso" });
    await v.drawn();
    expect(await purple(v.page, "design")).toBeLessThan(0.0005);
    const top = (await v.snapshot()).bodies[0]!.faces[faceAt(await v.snapshot(), 12)]!.ref;
    await callTool(v.tools, "view", { id: "view.highlight", params: { refs: [{ face: top }], note: "this face" } }, v.ctx);
    await v.drawn();
    expect(await purple(v.page, "highlight")).toBeGreaterThan(0.02);
    await callTool(v.tools, "view", { id: "view.highlight", params: { clear: true } }, v.ctx);
    await v.drawn();
    expect(await purple(v.page, "cleared")).toBeLessThan(0.0005);
  });

  it("shows the agent's note beside what it lit, and keeps both and the user's pick when the client changes its theme", async () => {
    const design = plate();
    await run(design, ...box("Slab", [60, 0], [100, 30], 12));
    const v = await open({ view: "top" }, { design, readable: true });
    await v.drawn();
    const note = () => v.inView<{ text: string; shown: boolean; x: number; y: number }>(`(() => { const n = document.querySelector("#note"), r = n.getBoundingClientRect(); return { text: n.textContent, shown: getComputedStyle(n).display !== "none", x: r.left, y: r.top }; })()`);
    expect((await note()).shown).toBe(false);
    await callTool(v.tools, "view", { id: "view.highlight", params: { refs: [{ body: "Slab" }], note: "this one" } }, v.ctx);
    await expect.poll(async () => (await note()).shown, { timeout: 5000 }).toBe(true);
    const at = await note();
    expect(at.text).toBe("this one");
    // The slab lies right of the middle of the view, the plate left of it.
    expect(at.x).toBeGreaterThan(WIDTH / 2);
    expect(Math.abs(at.y - HEIGHT / 2)).toBeLessThan(60);
    await v.page.click(WIDTH / 2 - 120, HEIGHT / 2);
    await expect.poll(async () => (await picked(v.page))?.items).toMatchObject([{ body: "Plate" }]);
    const lit = await purple(v.page, "lit, light theme");
    expect(lit).toBeGreaterThan(0.01);
    await v.page.evaluate(`post({ method: "ui/notifications/host-context-changed", params: { theme: "dark" } })`);
    await expect.poll(() => v.inView("document.documentElement.dataset.theme")).toBe("dark");
    await v.drawn();
    expect(await purple(v.page, "lit, dark theme")).toBeGreaterThan(lit * 0.7);
    expect((await picked(v.page))!.count).toBe(1);
    await callTool(v.tools, "view", { id: "view.highlight", params: { clear: true } }, v.ctx);
    await expect.poll(async () => (await note()).shown, { timeout: 5000 }).toBe(false);
  });

  it("keeps what the agent lit alight while its body changes, by the ref it was lit by", async () => {
    const v = await open({ view: "iso" });
    const first = await v.snapshot();
    const top = first.bodies[0]!.faces[faceAt(first, 12)]!.ref!;
    await callTool(v.tools, "view", { id: "view.highlight", params: { refs: [{ face: top }] } }, v.ctx);
    await v.drawn();
    const lit = await purple(v.page, "lit");
    expect(lit).toBeGreaterThan(0.02);
    const edge = first.bodies[0]!.edges.find((e) => e.ref?.role === "bottom|side:l1")!.ref!;
    await run(v, ["solid.chamfer", { edges: [edge], distance: 2 }], ["sketch.create", { plane: "XY" }], ["sketch.rectangle.two_point", { p0: [10, 10], p1: [14, 14] }], ["sketch.finish", {}], ["solid.extrude", { distance: 14, operation: "join" }]);
    expect((await v.snapshot()).bodies[0]!.faces[faceAt(await v.snapshot(), 12)]!.ref!.step).not.toBe(top.step);
    await v.drawn();
    expect(await purple(v.page, "lit after a chamfer and a join")).toBeGreaterThan(lit * 0.7);
  });

  it("keeps a body lit by its name alight, and one the user switched off out of sight, when they are renamed", async () => {
    const design = plate();
    await run(design, ...box("Slab", [60, 0], [80, 20], 5));
    // The host's page may read the frame here, as in the refusing client.
    const v = await open({ view: "iso" }, { design, refuse: true });
    const rename = async (from: string, to: string) => {
      const { maker } = (await v.snapshot()).bodies.find((b) => b.name === from)!;
      await v.ctx.state(); // the revision the change is decided on
      expect((await v.ctx.mutate({ op: "amend", stepId: maker, params: { name: to } }, v.ctx.meta("rename"))).ok).toBe(true);
    };
    const list = () => v.page.evaluate<[string, boolean][]>(`[...document.getElementById("app").contentDocument.querySelectorAll("#bodies label")].map((l) => [l.textContent, l.querySelector("input").checked])`);
    await callTool(v.tools, "view", { id: "view.highlight", params: { refs: ["Plate"] } }, v.ctx);
    await v.drawn();
    await v.page.evaluate(`[...document.getElementById("app").contentDocument.querySelectorAll("#bodies label")].find((l) => l.textContent === "Slab").querySelector("input").click()`);
    expect(await list()).toEqual([["Plate", true], ["Slab", false]]);
    const lit = await purple(v.page, "a body lit by its name");
    expect(lit).toBeGreaterThan(0.02);
    await rename("Plate", "Base");
    await rename("Slab", "Shelf");
    await expect.poll(async () => (await list()).sort(), { timeout: 5000 }).toEqual([["Base", true], ["Shelf", false]]);
    await v.drawn();
    expect(await purple(v.page, "lit after its rename")).toBeCloseTo(lit, 3);
  });

  it("says that changes are not saved, and that they are gone when the design was opened anew", async () => {
    // The host's page may read the frame here, as in the refusing client.
    const v = await open({}, { refuse: true });
    const says = () => v.page.evaluate<string | null>(`(() => { const e = document.getElementById("app").contentDocument.querySelector("#unsaved"); return e.classList.contains("on") ? e.textContent : null; })()`);
    await v.drawn();
    expect(await says()).toBeNull();
    await run(v, ...box("Slab", [60, 0], [80, 20], 5));
    await expect.poll(says, { timeout: 5000 }).toBe("Not saved");
    const at = (await v.snapshot()).state.revision;
    v.design.saved = at;
    await expect.poll(says, { timeout: 5000 }).toBeNull();
    // Changed again, and then the design as the file holds it: a server started anew.
    const file = await v.ctx.request({ kind: "log" });
    if (file.kind !== "log") throw new Error(file.kind);
    await run(v, ...box("Lost", [100, 0], [110, 10], 5));
    await expect.poll(says, { timeout: 5000 }).toBe("Not saved");
    const lost = (await v.snapshot()).state.revision;
    expect((await v.ctx.request({ kind: "open", log: file.log })).kind).toBe("opened");
    await expect.poll(says, { timeout: 5000 }).toBe(`Changes lost: revision ${lost} was not saved`);
  });

  it("does not take a replay in the open app for lost changes", async () => {
    const v = await open({}, { refuse: true });
    const says = () => v.page.evaluate<string | null>(`(() => { const e = document.getElementById("app").contentDocument.querySelector("#unsaved"); return e.classList.contains("on") ? e.textContent : null; })()`);
    await run(v, ...box("Slab", [60, 0], [80, 20], 5));
    await expect.poll(says, { timeout: 5000 }).toBe("Not saved");
    // The tab answers so while it plays a replay: an earlier step's revision, and that it is one.
    const at = v.tools.findIndex((t) => t.name === SCENE_TOOL), tool = v.tools[at]!;
    v.tools[at] = {
      ...tool,
      handler: async (args, ctx) => {
        const r = await tool.handler(args, ctx), answer = r.structured as SceneAnswer;
        return { ...r, structured: { ...answer, key: `replay-${answer.key}`, revision: 1, replaying: true } };
      },
    };
    await v.drawn();
    expect(await says()).toBe("Not saved");
    v.tools[at] = tool;
    await v.drawn();
    expect(await says()).toBe("Not saved");
  });

  it("keeps every piece of a picked face, however many a cut leaves, and tells the agent how many", async () => {
    const v = await open({ view: "top" }, { readable: true });
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(async () => (await picked(v.page))?.count).toBe(1);
    // 8 slots one way and 8 the other: 9 × 9 pieces of the top.
    const slots = Array.from({ length: 8 }, (_, i) => 3 + 3 * i);
    for (const rectangle of [(at: number) => ({ p0: [at, -5], p1: [at + 1, 35] }), (at: number) => ({ p0: [-5, at], p1: [45, at + 1] })]) {
      await run(v.design, ["sketch.create", { plane: { origin: [0, 0, 11], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }], ...slots.map((at) => ["sketch.rectangle.two_point", rectangle(at)] as const), ["sketch.finish", {}], ["solid.extrude", { distance: 5, operation: "cut", profiles: slots.map((_, i) => i) }]);
    }
    await expect.poll(async () => (await picked(v.page))?.count, { timeout: 20_000 }).toBe(81);
    const context = await v.page.evaluate<{ content: { text: string }[]; structuredContent: { nuocad_selection: { items: unknown[] } } }>("window.context");
    expect(context.content[0]!.text).toContain("81 item(s)");
    expect(context.structuredContent.nuocad_selection.items).toHaveLength(81);
    expect(await v.inView<string>(`document.querySelector("#sel span").textContent`)).toBe("81 picked · sent to the agent");

    // Lit again, they send the body's vertices to the graphics card once, not once for each piece.
    await v.drawn();
    await v.inView(`(() => { const p = window.WebGL2RenderingContext.prototype, f = p.bufferData; window.sent = 0; p.bufferData = function (at, data, ...more) { window.sent += data.byteLength ?? 0; return f.call(this, at, data, ...more); }; })()`);
    for (let i = 0; i < 2; i++) await v.inView(`document.querySelector("#bodies input").click()`);
    const s = await v.snapshot(), mesh = s.meshes[s.bodies[0]!.meshId]!, whole = mesh.positions.byteLength + mesh.normals.byteLength + mesh.indices.byteLength;
    const sent = () => v.inView<number>("window.sent");
    await expect.poll(sent).toBeGreaterThan(0);
    await v.drawn();
    expect(await sent()).toBeLessThanOrEqual(whole);
  }, 60_000);

  it("picks nothing while the open app plays a replay, and has the user's pick again after it", async () => {
    const v = await open({ view: "top" }, { readable: true });
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(async () => (await picked(v.page))?.items).toMatchObject([{ kind: "face", body: "Plate" }]);
    const mine = await picked(v.page);
    // An earlier step of the same design, as a replay shows it: another body in the plate's place. The agent works on the
    // design as it is, where the ref of what the replay shows may name something else.
    const earlier = designIn(new CadRuntime(kernel, solver));
    await run(earlier, ...box("Blank", [0, 0], [40, 30], 5));
    const { design } = await v.snapshot();
    const shown = { ...sceneAnswer(sceneOfSnapshot({ ...(await earlier.snapshot()), design: design! }), null, null, "tab"), replaying: true };
    const at = v.tools.findIndex((t) => t.name === SCENE_TOOL), tool = v.tools[at]!;
    v.tools[at] = { ...tool, handler: async (args, ctx) => ({ ...(await tool.handler(args, ctx)), structured: { ...shown, scene: args["since"] === shown.key ? null : shown.scene } }) };
    const live = () => v.inView<string>(`document.querySelector("#live").textContent`);
    await expect.poll(live, { timeout: 5000 }).toContain("a replay: picking is off");
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await v.drawn();
    expect(await picked(v.page)).toEqual(mine);
    v.tools[at] = tool;
    await expect.poll(live, { timeout: 5000 }).not.toContain("replay");
    expect(await picked(v.page)).toEqual(mine);
    expect(await v.inView<string>(`document.querySelector("#sel span").textContent`)).toMatch(/^Plate · face \d+ · sent to the agent$/);
    // A click beside the design clears it as ever.
    await v.page.click(...BESIDE);
    await expect.poll(async () => picked(v.page)).toBeNull();
  });

  it("frames a design opened in place of the one it showed", async () => {
    const v = await open({ view: "top" });
    await v.drawn();
    const far = designIn(new CadRuntime(kernel, solver));
    await run(far, ...box("Far", [1000, 1000], [1400, 1300], 12));
    const file = await far.ctx.request({ kind: "log" });
    if (file.kind !== "log") throw new Error(file.kind);
    expect((await v.ctx.request({ kind: "open", log: file.log })).kind).toBe("opened");
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(async () => (await picked(v.page))?.items).toMatchObject([{ kind: "face", body: "Far" }]);
  });

  it("frames the first body of a design begun anew, and leaves the camera where it was when an undone one comes back", async () => {
    const v = await open({ view: "top" }, { readable: true });
    await v.drawn();
    const scenes = async () => (await v.polls()).filter(([, , scene]) => scene).length;
    const redrawn = async (change: () => Promise<unknown>) => {
      const n = await scenes();
      await change();
      await expect.poll(scenes, { timeout: 5000 }).toBeGreaterThan(n);
      await v.drawn();
    };
    const facing = () => v.inView<string>(`document.querySelector("select").value`);
    const mutate = async (op: "undo" | "redo") => {
      await v.ctx.state(); // the revision the change is decided on
      expect((await v.ctx.mutate({ op }, v.ctx.meta(op))).ok).toBe(true);
    };
    await redrawn(() => mutate("undo"));
    await redrawn(() => mutate("redo"));
    expect(await facing()).toBe("top");
    // New Design, seen empty before anything is built in it.
    await redrawn(() => v.ctx.request({ kind: "new" }));
    await redrawn(() => run(v, ...box("Far", [1000, 1000], [1400, 1300], 12)));
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(async () => (await picked(v.page))?.items, { timeout: 3000 }).toMatchObject([{ kind: "face", body: "Far" }]);
  });

  it("lights a sketch a feature used up, which it does not draw otherwise", async () => {
    const v = await open({ view: "iso" });
    await v.drawn();
    expect(await purple(v.page, "used sketch dark")).toBeLessThan(0.0005);
    await callTool(v.tools, "view", { id: "view.highlight", params: { refs: [{ sketch: (await v.snapshot()).sketches[0]!.stepId }] } }, v.ctx);
    await v.drawn();
    expect(await purple(v.page, "used sketch lit")).toBeGreaterThan(0.002);
  });

  it("keeps its status line in a frame lower than it asks for", async () => {
    const v = await open({}, { refuse: true });
    await v.drawn();
    await v.page.evaluate(`document.getElementById("app").style.height = "300px"`);
    const bottom = () => v.page.evaluate<number>(`document.getElementById("app").contentDocument.querySelector("#status").getBoundingClientRect().bottom`);
    await expect.poll(bottom).toBeLessThanOrEqual(300);
  });

  it("draws when something changed, and not while nothing does", async () => {
    const v = await open({ view: "top" }, { readable: true });
    await v.drawn();
    await v.inView(`(window.draws = 0, ["drawElements", "drawArrays", "clear"].forEach((name) => { const p = window.WebGL2RenderingContext.prototype, own = p[name]; p[name] = function (...a) { window.draws++; return own.apply(this, a); }; }))`);
    const draws = () => v.inView<number>("window.draws");
    await v.drawn();
    expect(await draws()).toBe(0);
    for (const change of [
      () => callTool(v.tools, "view", { id: "view.highlight", params: { refs: [{ body: "Plate" }] } }, v.ctx),
      () => v.page.click(WIDTH / 2, HEIGHT / 2),
      () => v.inView(`(document.querySelector("select").value = "front", document.querySelector("select").dispatchEvent(new Event("change")))`),
      () => v.page.evaluate(`document.getElementById("app").style.width = "700px"`),
      () => run(v, ...box("Slab", [60, 0], [100, 30], 12)),
    ]) {
      const before = await draws();
      await change();
      await expect.poll(draws, { timeout: 5000 }).toBeGreaterThan(before);
      await v.drawn(); // settled
    }
  });

  it("names a body that is too large to show, shows the rest, and does not ask for them again", async () => {
    const design = plate();
    await run(design, ...box("Scan", [60, 0], [100, 30], 12));
    const inflated = async () => {
      const s = await design.snapshot(), id = s.bodies.find((b) => b.name === "Scan")!.meshId;
      return { ...s, meshes: { ...s.meshes, [id]: { ...s.meshes[id]!, normals: new Float32Array(3e6) } } };
    };
    design.tools.splice(0, design.tools.length, ...viewTools(headlessViewEndpoint(inflated)));
    const v = await open({}, { design, readable: true });
    await v.drawn();
    expect(await v.inView(`document.querySelector("#live").textContent`)).toMatch(/^Live · revision \d+ · too large to show here: Scan$/);
    expect(await v.inView(`[...document.querySelectorAll("#bodies label")].map((x) => x.textContent)`)).toEqual(["Plate"]);
    expect((await v.polls()).filter(([, , scene]) => scene)).toHaveLength(1);
  });

  it("says that it is not live while the server refuses it, comes back by itself, and asks nothing while it is hidden", async () => {
    const v = await open({}, { readable: true });
    await v.drawn();
    const live = () => v.inView<string>(`document.querySelector("#live").textContent`);
    await v.page.evaluate("window.failing = 1");
    await expect.poll(live, { timeout: 5000 }).toBe("Not live: no NuoCAD tab is linked");
    await expect.poll(live, { timeout: 8000 }).toMatch(/^Live · revision/);
    const calls = () => v.page.evaluate<number>(`window.seen.filter((m) => m === "tools/call").length`);
    const visible = (state: string) => v.inView(`(Object.defineProperty(document, "visibilityState", { value: ${JSON.stringify(state)}, configurable: true }), document.dispatchEvent(new Event("visibilitychange")))`);
    await visible("hidden");
    await new Promise((r) => setTimeout(r, 300)); // a call already under way
    const hidden = await calls();
    await new Promise((r) => setTimeout(r, 2500));
    expect(await calls()).toBe(hidden);
    await visible("visible");
    await expect.poll(calls, { timeout: 5000 }).toBeGreaterThan(hidden);
  });

  it("answers its client's requests, listens to no other window, and stops asking once it is torn down", async () => {
    const v = await open({}, { readable: true });
    await v.drawn();
    const answer = (id: number) => v.page.evaluate(`window.answers.find((a) => a.id === ${id}) ?? null`);
    await v.page.evaluate(`post({ id: 901, method: "ping" }); post({ id: 902, method: "x/unknown" })`);
    await expect.poll(() => answer(902)).toMatchObject({ error: { code: -32601 } });
    expect(await answer(901)).toMatchObject({ result: {} });
    // Another frame of the page speaks to the view as its client would.
    const full = () => v.inView<boolean>(`document.querySelector("#app").classList.contains("full")`);
    await v.page.evaluate(`(() => { const f = document.createElement("iframe"); document.body.append(f); f.contentWindow.eval('parent.document.getElementById("app").contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "fullscreen" } }, "*")'); })()`);
    await v.drawn();
    expect(await full()).toBe(false);
    await v.page.evaluate(`post({ method: "ui/notifications/host-context-changed", params: { displayMode: "fullscreen" } })`);
    await expect.poll(full).toBe(true);

    await v.page.evaluate(`post({ id: 903, method: "ui/resource-teardown" })`);
    await expect.poll(() => answer(903)).toMatchObject({ result: {} });
    await new Promise((r) => setTimeout(r, 300)); // a call already under way
    const calls = () => v.page.evaluate<number>(`window.seen.filter((m) => m === "tools/call").length`);
    const ended = await calls();
    await new Promise((r) => setTimeout(r, 2500));
    expect(await calls()).toBe(ended);
  });

  // Its client may take the view down between a call and the answer: what the user picked in it is no longer shown then.
  it("tells the model nothing more once it is torn down, though a changed design was on its way", async () => {
    const v = await open({ view: "top" });
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(() => picked(v.page)).not.toBeNull();
    const told = () => v.page.evaluate<number>(`window.seen.filter((m) => m === "ui/update-model-context").length`);
    const before = await told(), scenes = async () => (await v.polls()).filter(([, , scene]) => scene).length, had = await scenes();
    await v.page.evaluate(`void (window.holding = new Promise((done) => (window.release = done)))`);
    // The round numbers the faces anew, so the view would tell the pick's new number.
    const edge = (await v.snapshot()).bodies[0]!.edges.find((e) => e.ref?.role)!.ref!;
    await run(v, ["solid.fillet", { edges: [{ step: edge.step, role: edge.role }], radius: 2 }]);
    await expect.poll(scenes, { timeout: 10_000 }).toBe(had + 1); // the view asks once a second
    await v.page.evaluate(`post({ id: 904, method: "ui/resource-teardown" })`);
    await expect.poll(() => v.page.evaluate(`window.answers.find((a) => a.id === 904) ?? null`), { timeout: 10_000 }).toMatchObject({ result: {} });
    const calls = () => v.page.evaluate<number>(`window.seen.filter((m) => m === "tools/call").length`), asked = await calls();
    await v.page.evaluate("window.release()");
    await new Promise((r) => setTimeout(r, 2000));
    expect([await told(), await calls()]).toEqual([before, asked]);
  });

  it("asks less often once nothing happened for a minute, and at once when the user is back", async () => {
    const v = await open({}, { refuse: true });
    await v.drawn();
    const count = async () => (await v.polls()).length;
    // A minute later, as the page's clock has it.
    await v.page.evaluate(`(() => { const w = document.getElementById("app").contentWindow; const now = w.Date.now; w.Date.now = () => now.call(w.Date) + 60000; })()`);
    const then = await count();
    await expect.poll(count, { timeout: 10_000 }).toBeGreaterThan(then + 1); // the poll already waiting, and the one after it that finds nothing new
    const idle = await count();
    await new Promise((r) => setTimeout(r, 2500));
    expect(await count()).toBe(idle);
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(count, { timeout: 1500 }).toBeGreaterThan(idle);
    expect(v.page.errors).toEqual([]);
  });

  it("tells the model the face the user clicked, and keeps to it when a change numbers the faces anew", async () => {
    const v = await open({ view: "top" });
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(() => picked(v.page)).not.toBeNull();
    const before = await v.snapshot();
    const face = before.bodies[0]!.faces[faceAt(before, 12)]!;
    expect((await picked(v.page))!.items).toMatchObject([{ kind: "face", body: "Plate", index: faceAt(before, 12), ref: { step: face.ref!.step, role: face.ref!.role } }]);
    expect((await v.page.evaluate<ModelContext>("window.context")).content[0]!.text).toContain(face.ref!.role!);

    await v.ctx.state(); // the revision the change is decided on
    const edge = before.bodies[0]!.edges.find((e) => e.ref?.role)!.ref!;
    const r = await v.ctx.execute("solid.fillet", { edges: [{ step: edge.step, role: edge.role }], radius: 2 }, v.ctx.meta("round an edge"));
    expect(r.ok ? null : r.error).toBeNull();
    await v.drawn();
    await purple(v.page, "picked");
    const after = await v.snapshot();
    const now = (await picked(v.page))!;
    expect(now.count).toBe(1);
    // The same face under its new number, by the ref it has now (the fillet is the plate's latest step).
    const top = after.bodies[0]!.faces[faceAt(after, 12)]!.ref!;
    expect(faceAt(after, 12)).not.toBe(faceAt(before, 12));
    expect(now.items[0]).toMatchObject({ index: faceAt(after, 12), ref: { step: top.step, role: top.role } });
  });

  it("has the one face that was clicked again once a join that made it one with another is undone", async () => {
    const design = plate();
    await run(design, ...box("Wing", [40, 0], [80, 30], 12));
    const v = await open({ view: "top" }, { design });
    await v.drawn();
    const bodies = async () => (await picked(v.page))?.items.map((i) => i.body);
    const mutate = async (call: OpCall) => {
      await v.ctx.state(); // the revision the change is decided on
      const r = await v.ctx.mutate(call, v.ctx.meta(call.op));
      expect(r.ok ? null : r.error).toBeNull();
    };
    await v.page.click(WIDTH / 2 + 120, HEIGHT / 2); // the wing, right of the middle
    await expect.poll(bodies, { timeout: 5000 }).toEqual(["Wing"]);
    await run(v, ["solid.combine", { target: "Plate", tools: ["Wing"], operation: "join" }]);
    await expect.poll(bodies, { timeout: 5000 }).toEqual(["Plate"]);
    await mutate({ op: "undo" });
    await expect.poll(bodies, { timeout: 5000 }).toEqual(["Wing"]);
  });

  it("tells the model at which place of a component the user clicked, and lights the pick there alone", async () => {
    const runtime = new CadRuntime(kernel, solver);
    runtime.handle({ kind: "new" });
    const design = designIn(runtime);
    await run(design, ["component.create", { name: "Motor" }], ...box("Housing", [0, 0], [30, 30], 12), ["component.activate", { component: "root" }], ["occurrence.copy", { component: "Motor", translate: [60, 0, 0] }]);
    const copy = (await design.snapshot()).state.occurrences!.at(-1)!;
    const v = await open({ view: "top" }, { design });
    await v.drawn();
    const left = [WIDTH / 2 - 120, HEIGHT / 2] as const, right = [WIDTH / 2 + 120, HEIGHT / 2] as const;
    await v.page.click(...right);
    await expect.poll(async () => (await picked(v.page))?.items).toMatchObject([{ kind: "face", body: "Housing", path: [copy.id] }]);
    expect((await v.page.evaluate<ModelContext>("window.context")).content[0]!.text).toContain(`(${copy.name})`);
    await v.drawn();
    expect(await drawnAt(v.page, [left, right], "b > r + 80 && b > g + 40", "place")).toEqual([false, true]);
    await v.page.click(...left, "shift");
    await expect.poll(async () => (await picked(v.page))?.count).toBe(2);
    // Taking the first out again leaves the one at the other place.
    await v.page.click(...right, "shift");
    await expect.poll(async () => (await picked(v.page))?.items.map((i) => i.path?.[0] === copy.id)).toEqual([false]);
  });

  it("keeps the place that was switched off out of sight when another copy is made before it, and in another assembly", async () => {
    const runtime = new CadRuntime(kernel, solver);
    runtime.handle({ kind: "new" });
    const design = designIn(runtime);
    // A wheel in an axle: a copy of the wheel beside the axle is listed before it.
    await run(design, ["component.create", { name: "Wheel" }], ...box("Tyre", [0, 0], [30, 30], 12), ["component.activate", { component: "root" }], ["component.create", { name: "Axle" }], ["component.activate", { component: "root" }], ["occurrence.reparent", { occurrence: "Wheel:1", parent: "Axle" }]);
    const v = await open({ view: "iso" }, { design, refuse: true });
    await v.drawn();
    const list = () => v.page.evaluate<[string, boolean][]>(`[...document.getElementById("app").contentDocument.querySelectorAll("#bodies label")].map((l) => [l.textContent, l.querySelector("input").checked])`);
    await v.page.evaluate(`document.getElementById("app").contentDocument.querySelector("#bodies input").click()`);
    expect(await list()).toEqual([["Tyre", false]]);
    await run(v, ["occurrence.copy", { component: "Wheel", parent: "root", translate: [60, 0, 0] }]);
    await expect.poll(list, { timeout: 5000 }).toEqual([["Tyre (Wheel:2)", true], ["Tyre (Axle:1/Wheel:1)", false]]);
    await run(v, ["component.create", { name: "Cart" }], ["component.activate", { component: "root" }], ["occurrence.reparent", { occurrence: "Axle:1", parent: "Cart" }]);
    await expect.poll(list, { timeout: 5000 }).toEqual([["Tyre (Wheel:2)", true], ["Tyre (Cart:1/Axle:1/Wheel:1)", false]]);
  });

  it("gives the model a ref a command takes as it stands", async () => {
    const v = await open({ view: "top" });
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(() => picked(v.page)).not.toBeNull();
    const { ref } = (await picked(v.page))!.items[0]!;
    // A command refuses a ref with a role and a number both (sketchplane.ts parseFaceRef).
    expect((await v.page.evaluate<ModelContext>("window.context")).content[0]!.text).toContain(`{step: ${ref!.step}, role: ${ref!.role}}`);
    await run(v, ["sketch.create", { plane: { face: ref } }], ["sketch.finish", {}]);
  });

  it("tells the model nothing while nothing is picked", async () => {
    // A client adds whatever the view sends to the user's next message, so "0 picked" would be noise there.
    const v = await open({ view: "top" });
    await v.drawn();
    const told = () => v.page.evaluate<number>(`window.seen.filter((m) => m === "ui/update-model-context").length`);
    await v.page.click(...BESIDE);
    await v.drawn();
    expect(await told()).toBe(0);
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(() => picked(v.page)).not.toBeNull();
    await v.page.click(...BESIDE);
    await expect.poll(told).toBe(2);
    expect(await v.page.evaluate("window.context")).toEqual({});
  });

  it("adds a pick with ⇧ and takes it out again, picks the whole body with ⌥, and clears with Esc", async () => {
    const design = plate();
    await run(design, ...box("Slab", [60, 0], [100, 30], 12));
    const v = await open({ view: "top" }, { design });
    await v.drawn();
    const bodies = async () => (await picked(v.page))?.items.map((i) => [i.kind, i.body]);
    // The plate left of the middle of the view, the slab right of it.
    const left = [WIDTH / 2 - 120, HEIGHT / 2] as const, right = [WIDTH / 2 + 120, HEIGHT / 2] as const;
    await v.page.click(...left);
    await expect.poll(bodies).toEqual([["face", "Plate"]]);
    await v.page.click(...right, "shift");
    await expect.poll(bodies).toEqual([["face", "Plate"], ["face", "Slab"]]);
    await v.page.click(...left, "shift");
    await expect.poll(bodies).toEqual([["face", "Slab"]]);
    await v.page.click(...left, "alt");
    await expect.poll(bodies).toEqual([["body", "Plate"]]);
    expect((await v.page.evaluate<ModelContext>("window.context")).content[0]!.text).toMatch(/\nBodies:\n- Plate$/);
    await v.page.press("Escape");
    await expect.poll(() => v.page.evaluate("window.context")).toEqual({});
  });

  it("says that a client which takes no picks cannot pass them on, and sends it none", async () => {
    const v = await open({ view: "top" }, { readable: true, takesContext: false });
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(() => v.inView(`document.querySelector("#sel span")?.textContent`)).toMatch(/^Plate · .* · this client cannot pass it on$/);
    expect(await v.page.evaluate<string[]>("window.seen")).not.toContain("ui/update-model-context");
  });

  it("picks the face the user sees when it frames a corner behind the body", async () => {
    // From the default view the corner at (0, 30, 0) lies behind the plate, whose top is what shows there.
    const v = await open((s) => ({ refs: [{ vertex: s.bodies[0]!.vertices!.find((x) => x.point[0] === 0 && x.point[1] === 30 && x.point[2] === 0)!.ref }] }));
    await v.drawn();
    await v.page.click(WIDTH / 2 + 60, HEIGHT / 2 - 60);
    await expect.poll(() => picked(v.page)).not.toBeNull();
    await purple(v.page, "corner");
    expect((await picked(v.page))!.items).toMatchObject([{ kind: "face", index: faceAt(await v.snapshot(), 12) }]);
  });

  it("frames the first body of a design it was opened on empty, and takes clicks on its buttons before", async () => {
    const v = await open({}, { design: designIn(new CadRuntime(kernel, solver)) });
    await v.drawn();
    // The message over the empty view lets the button at the top right through, and the view takes the mode it is given.
    const button = [WIDTH - 30, 20] as const;
    const modes = () => v.page.evaluate("window.modes");
    await v.page.click(...button);
    await expect.poll(modes).toEqual(["fullscreen"]);
    await v.page.click(...button);
    await expect.poll(modes).toEqual(["fullscreen", "inline"]);

    await run(v, ...box("Slab", [0, 0], [400, 300], 12));
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(() => picked(v.page)).not.toBeNull();
    // The middle of the view shows the middle of the slab, not its corner at the origin.
    expect((await picked(v.page))!.items).toMatchObject([{ kind: "face", body: "Slab", index: faceAt(await v.snapshot(), 12) }]);
  });

  // An empty sketch has its origin alone, which the view would frame a few millimetres wide.
  it("frames the first curves of a design whose sketch it showed while that was empty", async () => {
    const v = await open({}, { design: designIn(new CadRuntime(kernel, solver)) });
    await v.drawn();
    const [sketch, ...rest] = box("Slab", [100, 100], [500, 400], 12);
    await run(v, sketch!);
    await v.drawn();
    await run(v, ...rest);
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(() => picked(v.page)).not.toBeNull();
    expect((await picked(v.page))!.items).toMatchObject([{ kind: "face", body: "Slab", index: faceAt(await v.snapshot(), 12) }]);
  });

  it("does not say the agent has a pick the client refused", async () => {
    const v = await open({ view: "top" }, { refuse: true });
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(() => v.page.evaluate(`document.getElementById("app").contentDocument.querySelector("#sel span")?.textContent`)).toMatch(/^Plate · .* · not sent/);
  });

  it("says that the agent may still have a pick whose clearing the client refused, until the client takes it", async () => {
    const v = await open({ view: "top" }, { readable: true });
    await v.drawn();
    const chip = () => v.inView<string | null>(`document.querySelector("#sel.on span")?.textContent ?? null`);
    const refuse = (on: boolean) => v.page.evaluate(`window.refusing = ${on}`);
    const middle = [WIDTH / 2, HEIGHT / 2] as const;
    await v.page.click(...middle);
    await expect.poll(chip).toMatch(/^Plate · .* · sent to the agent$/);
    await refuse(true);
    await v.page.click(...BESIDE);
    await expect.poll(chip).toBe("Nothing picked · the agent may still have the last pick");
    expect(await picked(v.page)).not.toBeNull(); // it has
    // Another pick it does not take leaves the first one there too.
    await v.page.click(...middle);
    await expect.poll(chip).toMatch(/^Plate · .* · not sent: the agent may still have the last pick$/);
    await v.page.press("Escape");
    await expect.poll(chip).toBe("Nothing picked · the agent may still have the last pick");
    // The next click beside the design tries again.
    await refuse(false);
    await v.page.click(...BESIDE);
    await expect.poll(() => v.page.evaluate("window.context")).toEqual({});
    await expect.poll(chip).toBeNull();
  });

  it("drops the picks and what the user switched off when another design is opened, though its steps have the same ids", async () => {
    const v = await open({ view: "top" }, { readable: true });
    await v.drawn();
    await v.page.click(WIDTH / 2, HEIGHT / 2);
    await expect.poll(async () => (await picked(v.page))?.items).toMatchObject([{ body: "Plate" }]);
    await v.inView(`document.querySelector("#bodies input").click()`);
    const shown = () => v.inView<boolean[]>(`[...document.querySelectorAll("#bodies input")].map((x) => x.checked)`);
    expect(await shown()).toEqual([false]);
    const file = await v.ctx.request({ kind: "log" });
    if (file.kind !== "log") throw new Error(file.kind);
    expect((await v.ctx.request({ kind: "open", log: file.log })).kind).toBe("opened");
    await expect.poll(() => v.page.evaluate("window.context"), { timeout: 5000 }).toEqual({});
    expect(await shown()).toEqual([true]);
  });

  it("keeps what the user switched off through a replay of another design in the open app", async () => {
    const v = await open({ view: "top" }, { readable: true });
    await v.drawn();
    const shown = () => v.inView<boolean[]>(`[...document.querySelectorAll("#bodies input")].map((x) => x.checked)`);
    await v.inView(`document.querySelector("#bodies input").click()`);
    expect(await shown()).toEqual([false]);
    const demo = plate();
    await run(demo, ...box("Slab", [60, 0], [80, 20], 5));
    const played = { ...sceneAnswer(sceneOfSnapshot(await demo.snapshot()), null, null, "tab"), replaying: true };
    const at = v.tools.findIndex((t) => t.name === SCENE_TOOL), tool = v.tools[at]!;
    v.tools[at] = { ...tool, handler: async () => ({ structured: played, text: "" }) };
    await expect.poll(shown, { timeout: 5000 }).toEqual([true, true]);
    v.tools[at] = tool;
    await expect.poll(shown, { timeout: 5000 }).toEqual([false]);
  });

  it("draws no mark on a body the user switched off, where a click picks what lies behind", async () => {
    const design = plate();
    await run(design, ["sketch.create", { plane: { origin: [0, 0, 20], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }], ["sketch.rectangle.two_point", { p0: [0, 0], p1: [40, 30] }], ["sketch.finish", {}], ["solid.extrude", { distance: 5, name: "Lid", operation: "new" }]);
    const v = await open({ view: "top" }, { design, readable: true });
    await callTool(v.tools, "view", { id: "view.highlight", params: { refs: ["Lid", "Plate"], note: "these two" } }, v.ctx);
    await v.drawn();
    const note = () => v.inView<boolean>(`document.querySelector("#note").style.display !== "none"`);
    const pick = async () => {
      await v.page.click(WIDTH / 2, HEIGHT / 2);
      return (await picked(v.page))?.items.map((i) => i.body);
    };
    const nothing = async () => {
      await v.page.click(...BESIDE); // the picks' colour would lie over the marks'
      await expect.poll(() => v.page.evaluate("window.context")).toEqual({});
    };
    const flip = (name: string) => v.inView(`[...document.querySelectorAll("#bodies label")].find((l) => l.textContent === "${name}").querySelector("input").click()`);
    expect(await note()).toBe(true);
    await expect.poll(pick).toEqual(["Lid"]);
    // The note goes to the one that still shows, and with that one too.
    await flip("Lid");
    await expect.poll(pick).toEqual(["Plate"]);
    await nothing();
    expect(await note()).toBe(true);
    expect(await purple(v.page, "one of two lit bodies switched off")).toBeGreaterThan(0.02);
    await flip("Plate");
    await expect.poll(note).toBe(false);
    expect(await purple(v.page, "both lit bodies switched off")).toBe(0);
    await flip("Lid");
    await expect.poll(note).toBe(true);
    expect(await purple(v.page, "a lit body switched on again")).toBeGreaterThan(0.02);
  });

  it("returns to the standard view the user turned away from", async () => {
    const v = await preview(plate(), "iso");
    expect(await v.shownView()).toBe("iso");
    await v.page.drag([300, 200], [420, 260]);
    await expect.poll(v.shownView).toBe("");
    await v.turnTo("iso");
    expect(await v.shownView()).toBe("iso");
    expect(v.page.errors).toEqual([]);
  });

  it("picks nothing by a pinch, though one finger rests on the design", async () => {
    const v = await preview(plate(), "top");
    await v.page.pinch([WIDTH / 2 + 60, HEIGHT / 2], [WIDTH / 2 + 160, HEIGHT / 2], [WIDTH / 2 - 60, HEIGHT / 2]);
    expect(await v.page.evaluate(`document.querySelector("#sel span")?.textContent ?? null`)).toBeNull();
    expect(await v.pick([WIDTH / 2, HEIGHT / 2])).toContain("Plate");
    expect(v.page.errors).toEqual([]);
  });

  it("picks the face the user sees after a long pan and a turn", async () => {
    const v = await preview(plate(), "front");
    // The point the view turns about goes some 130 mm to the right of the plate, and the camera a quarter turn to the left:
    // where the camera stood 124 mm from that point, that is in the middle of the plate.
    for (let i = 0; i < 2; i++) await v.page.drag([700, 230], [200, 230], "shift");
    await v.page.drag([300, 230], [300 + HEIGHT / 4, 230]);
    await new Promise((r) => setTimeout(r, 1500)); // the view glides to a stop
    const b = v.scene.bodies[0]!, m = v.scene.meshes[b.meshId]!, positions = float32Of(m.positions), indices = uint32Of(m.indices);
    const left = m.faces.findIndex(([start, count]) => indices.subarray(start, start + count).every((i) => Math.abs(positions[3 * i]!) < 1e-6));
    expect(await v.pick([WIDTH / 2, HEIGHT / 2])).toBe(b.faces[left]!.label);
  });

  it("picks the corner and the edge in front of the ones behind them, beside the outline where no face is hit", async () => {
    const v = await preview(plate(), "front");
    const b = v.scene.bodies[0]!, m = v.scene.meshes[b.meshId]!, lines = float32Of(m.lines);
    for (const [view, from] of [["front", [0, -1, 0]], ["back", [0, 1, 0]], ["left", [-1, 0, 0]], ["right", [1, 0, 0]]] as const) {
      await v.turnTo(view);
      const y = from[1] !== 0, near = y ? (from[1] < 0 ? 0 : 30) : from[0] < 0 ? 0 : 40;
      const corner: V3 = y ? [40, near, 12] : [near, 30, 12], middle: V3 = y ? [20, near, 12] : [near, 15, 12];
      const [x0, y0] = pixel(v.scene, from, corner), side = x0 > WIDTH / 2 ? 2 : -2;
      expect(await v.pick([x0 + side, y0 - 2]), `the corner from the ${view}`).toBe(b.vertices.find((c) => Math.hypot(c.point[0] - corner[0], c.point[1] - corner[1], c.point[2] - corner[2]) < 1e-6)!.label);
      // The top edge on the near side: every point of it at that depth and 12 mm up.
      const edge = m.edges.findIndex(([start, count]) => Array.from({ length: count }, (_, i) => start + i).every((i) => Math.abs(lines[3 * i + (y ? 1 : 0)]! - near) < 1e-6 && Math.abs(lines[3 * i + 2]! - 12) < 1e-6));
      const [x1, y1] = pixel(v.scene, from, middle);
      expect(await v.pick([x1, y1 - 2]), `the edge from the ${view}`).toBe(b.edges[edge]!.label);
    }
  });

  it("frames the sketches it draws, 3D curves too, and calls no design with a plane in it empty", async () => {
    const ISO: V3 = [1, -1, 1];
    const beside = plate();
    await run(beside, ["sketch.create", { plane: "XY" }], ["sketch.line", { points: [[400, 0], [440, 0]] }], ["sketch.finish", {}]);
    const a = await preview(beside, "iso");
    expect(await a.pick(pixel(a.scene, ISO, [420, 0, 0]))).toMatch(/^sketch /);
    const wire = designIn(new CadRuntime(kernel, solver));
    await run(wire, ["sketch.create3d", {}], ["sketch.line3d", { points: [[0, 0, 0], [500, 0, 300]] }], ["sketch.finish", {}]);
    const b = await preview(wire, "iso");
    expect(await b.pick(pixel(b.scene, ISO, [400, 0, 240]))).toMatch(/^sketch /);
    const plane = designIn(new CadRuntime(kernel, solver));
    const says = (p: Page) => p.evaluate<string>(`document.querySelector("#msg.on")?.textContent ?? ""`);
    expect(await says((await preview(plane, "iso")).page)).toContain("empty");
    await run(plane, ["construct.plane.offset", { base: "XY", offset: 40 }]);
    expect(await says((await preview(plane, "iso")).page)).toBe("");
    // Nor does it leave a plane that is all there is out of the picture: a pale orange on the blue-grey ground, looked for
    // below the middle, where no axis runs.
    const high = designIn(new CadRuntime(kernel, solver));
    await run(high, ["construct.plane.offset", { base: "XY", offset: 5000 }]);
    expect(await drawnAt((await preview(high, "iso")).page, [[WIDTH / 2, HEIGHT / 2 + 40]], "r > b + 5", "plane alone")).toEqual([true]);
  });

  it("draws a large circle whole, though the only point of its sketch is the centre", async () => {
    const design = designIn(new CadRuntime(kernel, solver));
    await run(design, ["sketch.create", { plane: "XY" }], ["sketch.circle.center", { center: [0, 0], radius: 200 }], ["sketch.finish", {}]);
    const v = await preview(design, "iso"), { min, max } = v.scene.bounds!;
    expect([...min, ...max].map(Math.round)).toEqual([-200, -200, 0, 200, 200, 0]);
    // The points nearest to the eye and farthest from it, and the two at the sides, all on the circle.
    const at = [-45, 135, 45, 225].map((deg) => pixel(v.scene, [1, -1, 1], [200 * Math.cos((deg * Math.PI) / 180), 200 * Math.sin((deg * Math.PI) / 180), 0]));
    // On the dark ground a finished sketch is nearly white, the grid a dark grey.
    expect(await drawnAt(v.page, at, "Math.min(r, g, b) > 150", "circle")).toEqual([true, true, true, true]);
  });

  it("draws a construction plane far above a small design", async () => {
    const design = plate();
    await run(design, ["construct.plane.offset", { base: "XY", offset: 5000 }]);
    const v = await preview(design, "top"), [a, , c] = v.scene.planes[0]!.quad;
    // Beside the plate, a little inside the plane's corner; the plane is a pale orange on the blue-grey ground.
    const corner = a.map((x, i) => c[i]! + (x - c[i]!) * 0.95) as unknown as V3;
    expect(await drawnAt(v.page, [pixel(v.scene, [0, -1e-4, 1], corner)], "r > b + 5", "plane")).toEqual([true]);
  });

  it("picks nothing that a thin sheet covers", async () => {
    const design = designIn(new CadRuntime(kernel, solver));
    await run(design, ...box("Sheet", [0, 0], [400, 300], 1));
    await run(design, ["sketch.create", { plane: "XY" }], ["sketch.line", { points: [[100, 150], [300, 150]] }], ["sketch.finish", {}]);
    const v = await preview(design, "top"), TOP: V3 = [0, -1e-4, 1], sheet = v.scene.bodies[0]!;
    const at = (p: V3) => pixel(v.scene, TOP, p);
    const label = (role: string) => sheet.faces.find((f) => f.ref?.role === role)!.label;
    expect(await v.pick(at([200, 150, 1]))).toBe(label("top"));
    // At the outline the corner and the edge on top, not those 1 mm below them at the same place.
    for (const y of [0, 300]) {
      expect(await v.pick(at([400, y, 1])), `the corner at y = ${y}`).toBe(sheet.vertices.find((c) => Math.hypot(c.point[0] - 400, c.point[1] - y, c.point[2] - 1) < 1e-6)!.label);
      const edge = sheet.edges.find((e) => e.ref?.role?.split("|").includes("top") && sharedY(v.scene, sheet.edges.indexOf(e)) === y)!;
      expect(await v.pick(at([200, y, 1])), `the edge at y = ${y}`).toBe(edge.label);
    }
    // From below the sketch lies on the sheet's face, where nothing covers it.
    await v.turnTo("bottom");
    expect(await v.pick([WIDTH / 2, HEIGHT / 2])).toMatch(/^sketch /);

    // A kilometre from the origin too, where the mesh is good to 0.03 mm.
    const FAR = 995_000, away = designIn(new CadRuntime(kernel, solver));
    await run(away, ...box("Under", [FAR + 100, 100], [FAR + 200, 200], 10));
    await run(away, ["sketch.create", { plane: { origin: [0, 0, 10], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }], ["sketch.rectangle.two_point", { p0: [FAR, 0], p1: [FAR + 400, 300] }], ["sketch.finish", {}], ["solid.extrude", { distance: 1, name: "Cover", operation: "new" }]);
    const far = await preview(away, "top"), farAt = (from: V3, p: V3) => pixel({ ...far.scene, bounds: { min: [FAR, 0, 0], max: [FAR + 400, 300, 11] } }, from, p);
    expect(await far.pick(farAt(TOP, [FAR + 100, 100, 11]))).toMatch(/^Cover · face /);
    expect(await far.pick(farAt(TOP, [FAR, 0, 11]))).toMatch(/^Cover · (?!face)/);
    await far.turnTo("bottom");
    const corner = far.scene.bodies.find((b) => b.name === "Under")!.vertices.find((c) => Math.hypot(c.point[0] - FAR - 100, c.point[1] - 100, c.point[2]) < 1e-6)!;
    expect(await far.pick(farAt([0, -1e-4, -1], [FAR + 100, 100, 0]))).toBe(corner.label);
  });

  it("picks what the user sees at the point: the nearest corner, no curve or edge a body covers there", async () => {
    const design = plate();
    // A post so thin that its corners stand within one click's reach of each other.
    await run(design, ...box("Post", [50, 10], [50.6, 10.6], 12));
    await run(design, ["sketch.create", { plane: "XY" }], ["sketch.line", { points: [[5, 15], [35, 15]] }], ["sketch.finish", {}]);
    const above = await preview(design, "top"), TOP: V3 = [0, -1e-4, 1];
    for (const [x, y] of [[50, 10], [50.6, 10], [50.6, 10.6], [50, 10.6]] as const) {
      const post = above.scene.bodies.find((b) => b.name === "Post")!;
      const corner = post.vertices.find((c) => Math.hypot(c.point[0] - x, c.point[1] - y, c.point[2] - 12) < 1e-6)!;
      expect(await above.pick(pixel(above.scene, TOP, [x, y, 12]))).toBe(corner.label);
    }
    // The finished sketch lies under the plate; the open one is drawn over it.
    expect(await above.pick(pixel(above.scene, TOP, [20, 15, 12]))).toMatch(/^Plate · /);
    await run(design, ["sketch.create", { plane: "XY" }], ["sketch.line", { points: [[5, 20], [35, 20]] }]);
    // So does one just under the plate's top.
    const under = plate();
    await run(under, ["sketch.create", { plane: { origin: [0, 0, 11.99], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }], ["sketch.line", { points: [[5, 15], [35, 15]] }], ["sketch.finish", {}]);
    const sunk = await preview(under, "top");
    expect(await sunk.pick(pixel(sunk.scene, TOP, [20, 15, 12]))).toMatch(/^Plate · /);
    await run(under, ["sketch.create", { plane: { origin: [0, 0, 12], x_dir: [1, 0, 0], y_dir: [0, 1, 0] } }], ["sketch.line", { points: [[5, 20], [35, 20]] }], ["sketch.finish", {}]);
    const flush = await preview(under, "top");
    expect(await flush.pick(pixel(flush.scene, TOP, [20, 20, 12]))).toMatch(/^sketch /);
    const editing = await preview(design, "top");
    expect(await editing.pick(pixel(editing.scene, TOP, [20, 20, 12]))).toMatch(/^sketch /);
    expect(await editing.pick(pixel(editing.scene, TOP, [20, 15, 12]))).toMatch(/^Plate · /);

    // A rail whose near end shows and whose middle a wall in front of it covers.
    const other = designIn(new CadRuntime(kernel, solver));
    await run(other, ...box("Rail", [0, 0], [100, 4], 4), ...box("Wall", [40, -14], [60, -10], 30));
    const v = await preview(other, "iso"), ISO: V3 = [1, -1, 1];
    expect(await v.pick(pixel(v.scene, ISO, [80, 0, 4]))).toMatch(/^Rail · /);
    expect(await v.pick(pixel(v.scene, ISO, [40, 0, 4]))).toMatch(/^Wall · /);
  });

  it("cuts the design by the section on show, closes the cut with hatched faces, and picks what is left", async () => {
    const design = plate();
    await run(design, ...box("Slab", [40, 0], [70, 30], 12), ["inspect.section", { plane: "XY", at: 6 }]);
    const v = await preview(design, "top"), at = (x: number, y: number) => pixel(v.scene, [0, -1e-4, 1], [x, y, 6]);
    expect(v.scene.bodies.map((b) => [b.section!.caps.length, b.section!.hatch])).toEqual([[1, expect.any(Number)], [1, expect.any(Number)]]);
    expect(new Set(v.scene.bodies.map((b) => b.section!.hatch)).size).toBe(2);
    // Between the darker lines the cut face goes toward its hatch's green; no body or grid is that colour.
    expect(await drawnAt(v.page, [at(20, 15)], "g > r + 12 && g > b + 4", "section")).toEqual([true]);
    // The cut face is the body's: a click takes the body, no face a command could be given.
    expect(await v.pick(at(20, 15))).toBe("Plate");
    // The upper corners and edges are cut away; what is left is picked as before.
    await v.turnTo("front");
    expect(await v.pick(pixel(v.scene, [0, -1, 0], [20, 0, 9]))).toBeNull();
    expect(await v.pick(pixel(v.scene, [0, -1, 0], [20, 0, 3]))).toMatch(/^Plate · face \d+$/);
  });
});
