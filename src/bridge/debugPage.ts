// The MCP debug window's page (docs/plans/2026-12-18-agent-views.md, step V1; its routes are debug.ts): served by
// nuocad-bridge at /debug, with three panes, the calls agents made (newest first, filtered by session, tool and
// command), the agents' canvases (each session's latest picture, and a look of the window's own: V2), and what an agent
// sees now, and Export as a JSON transcript or as a calls file for tests/sessions/.
//
// The page's script is `debugPage` below, type-checked with the rest of the code and served as its own source
// (Function.prototype.toString): the bridge ships as one module with no files beside it, and the page's policy runs no
// inline script. So `debugPage` must stand alone: nothing from outside its body but the browser's globals. A runner
// that names functions (tsx, esbuild's keepNames) calls a `__name` helper inside it; the served script defines one.
//
// Agent data (arguments, replies, tool descriptions) is untrusted: it is written with textContent only, never as HTML.

export const DEBUG_PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>NuoCAD · MCP debug</title>
<link rel="stylesheet" href="/debug/page.css">
<script type="module" src="/debug/page.js"></script>
</head>
<body>
<header class="top">
  <h1>NuoCAD <span>MCP debug</span></h1>
  <span id="status" class="status">Connecting…</span>
  <span class="grow"></span>
  <label class="export">Export <select id="export-session"><option value="">All sessions</option></select></label>
  <button id="export" type="button" title="Every call with its reply and pictures, for a bug report">Download transcript</button>
  <button id="export-calls" type="button" title="The calls as a calls file for tests/sessions/: record it with bun scripts/project.ts record">Download calls file</button>
</header>
<p id="notice" class="notice" hidden></p>
<main>
  <section class="pane">
    <div class="pane-head">
      <h2>Calls</h2>
      <select id="f-session" aria-label="Session"><option value="">All sessions</option></select>
      <select id="f-tool" aria-label="Tool"><option value="">All tools</option></select>
      <input id="f-text" type="search" placeholder="Command id or intent" aria-label="Command id or intent">
    </div>
    <p id="calls-empty" class="empty">No calls yet. Calls an agent makes through the bridge appear here as they happen.</p>
    <ol id="calls" class="calls"></ol>
  </section>
  <section class="pane">
    <div class="pane-head">
      <h2>Agent canvases</h2>
      <span class="grow"></span>
      <select id="look-view" aria-label="View"><option value="">Same camera</option><option>iso</option><option>front</option><option>back</option><option>left</option><option>right</option><option>top</option><option>bottom</option><option>fit</option></select>
      <select id="look-source" aria-label="Source"><option value="model">Own camera</option><option value="viewport">User's viewport</option></select>
      <select id="look-labels" aria-label="Labels"><option value="">No labels</option><option value="bodies">Body labels</option><option value="faces">Face labels</option><option value="edges">Edge labels</option><option value="sketch">Sketch labels</option></select>
      <button id="look" type="button">Look</button>
    </div>
    <div id="look-out" class="canvases" hidden></div>
    <p id="canvases-empty" class="empty">No pictures yet. Each agent session's latest screenshot shows here; Look takes one from this window's own camera, which moves neither the user's view nor an agent's.</p>
    <div id="canvases" class="canvases"></div>
  </section>
  <section class="pane">
    <div class="pane-head">
      <h2>What an agent sees now</h2>
      <span id="sees-at" class="dim"></span>
      <span class="grow"></span>
      <button id="refresh" type="button">Refresh</button>
    </div>
    <div id="sees"></div>
  </section>
</main>
</body>
</html>
`;

export const DEBUG_PAGE_CSS = `
:root { color-scheme: light dark; --bg: #f7f9fb; --surface: #ffffff; --border: #e0e5ec; --text: #1b2430; --dim: #5d6a7c;
  --accent: #236ead; --soft: #e3f0fb; --bad: #be2d2d; --bad-soft: #fbe9e9; --warn: #a55500; --good: #1e7d41; }
@media (prefers-color-scheme: dark) { :root { --bg: #1f232b; --surface: #272b34; --border: #3f4552; --text: #e6e9ee;
  --dim: #9aa4b4; --accent: #64a5fa; --soft: #1b3048; --bad: #f56464; --bad-soft: #43262a; --warn: #f5aa3c; --good: #5ac373; } }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text);
  display: flex; flex-direction: column; }
code, pre, .mono { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
button, select, input { font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--border);
  border-radius: 4px; padding: 3px 8px; }
button { cursor: pointer; }
button:hover { border-color: var(--accent); }
.top { display: flex; align-items: center; gap: 12px; padding: 8px 14px; background: var(--surface);
  border-bottom: 1px solid var(--border); }
.top h1 { font-size: 15px; margin: 0; font-weight: 600; }
.top h1 span { font-weight: 400; color: var(--dim); }
.status { padding: 2px 8px; border-radius: 10px; background: var(--soft); }
.status.bad { background: var(--bad-soft); color: var(--bad); }
.grow { flex: 1; }
.dim { color: var(--dim); }
.notice { margin: 10px 14px 0; padding: 8px 12px; border: 1px solid var(--bad); background: var(--bad-soft);
  border-radius: 4px; }
main { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr) minmax(0, 2fr); gap: 0; }
@media (max-width: 1200px) { main { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
@media (max-width: 900px) { main { grid-template-columns: minmax(0, 1fr); } }
.pane { min-height: 0; overflow: auto; border-right: 1px solid var(--border); }
.pane-head { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 8px 14px; background: var(--bg); border-bottom: 1px solid var(--border); }
.pane-head h2 { font-size: 13px; margin: 0 8px 0 0; }
.pane-head input { flex: 1; min-width: 120px; }
.empty { color: var(--dim); padding: 12px 14px; margin: 0; }
.calls { list-style: none; margin: 0; padding: 0; }
.call { border-bottom: 1px solid var(--border); }
.row { display: grid; grid-template-columns: 64px 92px minmax(0, 1fr) auto; gap: 8px; align-items: baseline;
  padding: 5px 14px; cursor: pointer; }
.row:hover { background: var(--soft); }
.row .who { color: var(--dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .what .intent { color: var(--dim); margin-left: 8px; }
.row .facts { display: flex; gap: 6px; color: var(--dim); white-space: nowrap; }
.badge { padding: 0 6px; border-radius: 8px; font-size: 11px; }
.badge.refused { background: var(--bad-soft); color: var(--bad); }
.badge.running { background: var(--soft); color: var(--accent); }
.badge.rev { background: var(--soft); }
.call.open > .row { background: var(--soft); }
.detail { padding: 6px 14px 12px 30px; display: grid; gap: 8px; }
.detail h3, .sees h3 { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--dim); margin: 0; }
pre.block { margin: 0; padding: 8px; background: var(--surface); border: 1px solid var(--border); border-radius: 4px;
  white-space: pre-wrap; word-break: break-word; max-height: 420px; overflow: auto; }
.tree { background: var(--surface); border: 1px solid var(--border); border-radius: 4px; padding: 6px 8px;
  max-height: 520px; overflow: auto; }
.tree details { margin-left: 14px; }
.tree > details { margin-left: 0; }
.tree summary { cursor: pointer; color: var(--dim); }
.tree .kv { display: block; margin-left: 14px; }
.tree .k { color: var(--accent); }
.tree .s { color: var(--good); white-space: pre-wrap; word-break: break-word; }
.tree .n { color: var(--warn); }
.tree .b, .tree .z { color: var(--dim); }
.pictures img { max-width: 100%; border: 1px solid var(--border); border-radius: 4px; background: #fff; }
.sees { padding: 8px 14px 16px; display: grid; gap: 10px; }
.sees > details > summary { cursor: pointer; font-weight: 600; padding: 4px 0; }
.sees .line { color: var(--dim); }
table.tools { width: 100%; border-collapse: collapse; }
.canvases { padding: 8px 14px; display: grid; gap: 12px; }
.canvases figure { margin: 0; display: grid; gap: 4px; }
.canvases img { max-width: 100%; border: 1px solid var(--border); border-radius: 4px; }
.canvases figcaption { color: var(--dim); }
.canvases figcaption b { color: var(--text); font-weight: 600; }
table.tools td { padding: 2px 6px; border-bottom: 1px solid var(--border); vertical-align: top; }
table.tools td.num { text-align: right; white-space: nowrap; color: var(--dim); }
table.tools details summary { cursor: pointer; }
`;

/** The page's script: a function that stands alone (see the file's head). */
export function debugPage(): void {
  interface Summary {
    seq: number;
    at: number;
    session: string | null;
    method: string;
    target: string;
    command: string | null;
    intent: string | null;
    status: "running" | "done" | "failed";
    ms: number | null;
    refused: string | null;
    revision: { before: number; after: number } | null;
    pictures: number;
    replyBytes: number | null;
  }
  interface Session {
    id: string;
    client: { name: string; version: string } | null;
    startedAt: number;
    closedAt: number | null;
  }
  interface Status {
    available?: boolean;
    problem?: string;
    linked: boolean;
    sessions: number;
  }
  type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

  const TOKEN_KEY = "nuocad-mcp-debug-token";
  /** As many calls as the bridge keeps: older rows go as new ones come. */
  const MAX_ROWS = 500;
  const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} kB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
  const utf8 = (s: string) => new TextEncoder().encode(s).length;
  const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });

  let token: string | null = sessionStorage.getItem(TOKEN_KEY);
  const calls = new Map<number, Summary>();
  const rows = new Map<number, HTMLLIElement>();
  const open = new Set<number>();
  const sessions = new Map<string, Session>();
  let relay: Status = { linked: false, sessions: 0 };
  /** Each session's latest call with a picture (key "" for none), and what was fetched for a call's picture. */
  const latest = new Map<string, number>();
  const shown = new Map<number, Promise<HTMLElement>>();
  let streaming = false;

  const notice = (text: string | null) => {
    const n = byId<HTMLParagraphElement>("notice");
    n.hidden = text === null;
    n.textContent = text ?? "";
  };
  const api = (path: string) => fetch(path, { headers: { Authorization: `Bearer ${token ?? ""}` }, cache: "no-store" });
  /** The message of a refusal the bridge answered, or the status. */
  const refusalText = async (r: Response) => {
    try {
      const v = (await r.json()) as { error?: { message?: string } };
      return v.error?.message ?? `the bridge answered ${r.status}`;
    } catch {
      return `the bridge answered ${r.status}`;
    }
  };
  const lost = async (r: Response) => {
    token = null;
    sessionStorage.removeItem(TOKEN_KEY);
    streaming = false;
    notice(await refusalText(r));
    showStatus();
  };

  /** Runs a request of the page's own in the background: a bridge that went away shows in the status, not as an
   *  unhandled rejection. */
  const background = (p: Promise<unknown>) => void p.catch((e: unknown) => console.warn("MCP debug window:", e));

  // ── JSON as a folded tree ──────────────────────────────────────────────────────────────────────────────────────
  const MAX_ITEMS = 200;
  const tree = (value: unknown, openDepth = 1): HTMLElement => {
    const box = make("div", "tree mono");
    box.append(node(value, 0, openDepth));
    return box;
  };
  const node = (v: unknown, depth: number, openDepth: number): Node => {
    if (v === null || v === undefined) return make("span", "z", String(v));
    if (typeof v === "string") return make("span", "s", JSON.stringify(v));
    if (typeof v === "number") return make("span", "n", String(v));
    if (typeof v === "boolean") return make("span", "b", String(v));
    const entries: [string, unknown][] = Array.isArray(v) ? v.map((x, i) => [String(i), x]) : Object.entries(v as object);
    if (entries.length === 0) return make("span", "z", Array.isArray(v) ? "[]" : "{}");
    const d = make("details");
    d.open = depth < openDepth;
    d.append(make("summary", undefined, Array.isArray(v) ? `[${entries.length}]` : `{${entries.length}} ${entries.slice(0, 4).map(([k]) => k).join(", ")}${entries.length > 4 ? ", …" : ""}`));
    let filled = false;
    const fill = () => {
      if (filled) return;
      filled = true;
      for (const [k, x] of entries.slice(0, MAX_ITEMS)) {
        const kv = make("div", "kv");
        kv.append(make("span", "k", `${k}: `), node(x, depth + 1, openDepth));
        d.append(kv);
      }
      if (entries.length > MAX_ITEMS) d.append(make("div", "kv z", `… ${entries.length - MAX_ITEMS} more`));
    };
    // A folded node is built when it is first opened: a large reply stays cheap until it is read.
    if (d.open) fill();
    else d.addEventListener("toggle", fill);
    return d;
  };

  // ── Status ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const showStatus = () => {
    const s = byId<HTMLSpanElement>("status");
    if (!token) {
      s.textContent = "Not connected";
      s.className = "status bad";
    } else if (!streaming) {
      s.textContent = "The bridge does not answer: retrying…";
      s.className = "status bad";
    } else if (relay.available === false) {
      s.textContent = `MCP relay off: ${relay.problem ?? ""}`;
      s.className = "status bad";
    } else {
      const n = relay.sessions;
      s.textContent = `${relay.linked ? "NuoCAD tab linked" : "No NuoCAD tab linked"} · ${n} agent session${n === 1 ? "" : "s"}`;
      s.className = relay.linked ? "status" : "status bad";
    }
  };

  // ── Sessions and filters ───────────────────────────────────────────────────────────────────────────────────────
  const sessionName = (id: string | null) => {
    if (id === null) return "no session";
    const s = sessions.get(id);
    return s?.client ? s.client.name : `session ${id.slice(0, 4)}`;
  };
  const fillSelect = (sel: HTMLSelectElement, values: [string, string][]) => {
    const keep = sel.value;
    while (sel.options.length > 1) sel.remove(1);
    for (const [v, label] of values) {
      const o = make("option", undefined, label);
      o.value = v;
      sel.add(o);
    }
    sel.value = values.some(([v]) => v === keep) ? keep : "";
  };
  const showSessions = () => {
    const list: [string, string][] = [...sessions.values()].sort((a, b) => b.startedAt - a.startedAt).map((s) => [s.id, `${sessionName(s.id)} · ${clock(s.startedAt)}${s.closedAt ? " (ended)" : ""}`]);
    fillSelect(byId("f-session"), list);
    fillSelect(byId("export-session"), list);
  };
  const showTools = () => {
    const tools = [...new Set([...calls.values()].map((c) => c.target))].sort();
    fillSelect(byId("f-tool"), tools.map((t) => [t, t]));
  };
  const passes = (c: Summary) => {
    const session = byId<HTMLSelectElement>("f-session").value;
    const tool = byId<HTMLSelectElement>("f-tool").value;
    const text = byId<HTMLInputElement>("f-text").value.trim().toLowerCase();
    if (session && c.session !== session) return false;
    if (tool && c.target !== tool) return false;
    if (text && !`${c.command ?? ""} ${c.intent ?? ""} ${c.target}`.toLowerCase().includes(text)) return false;
    return true;
  };
  const filter = () => {
    for (const [seq, li] of rows) li.hidden = !passes(calls.get(seq)!);
    byId("calls-empty").hidden = rows.size > 0;
  };

  // ── Calls ──────────────────────────────────────────────────────────────────────────────────────────────────────
  const rowOf = (c: Summary): HTMLElement => {
    const row = make("div", "row");
    row.append(make("span", "when mono", clock(c.at)), make("span", "who", sessionName(c.session)));
    const what = make("span", "what");
    what.append(make("span", "mono", c.command ? `${c.target} ${c.command}` : c.target));
    if (c.intent) what.append(make("span", "intent", c.intent));
    row.append(what);
    const facts = make("span", "facts");
    if (c.status === "running") facts.append(make("span", "badge running", "running"));
    if (c.refused) facts.append(make("span", "badge refused", c.refused));
    if (c.revision) facts.append(make("span", "badge rev mono", c.revision.before === c.revision.after ? `r${c.revision.after}` : `r${c.revision.before}→r${c.revision.after}`));
    if (c.pictures) facts.append(make("span", undefined, `${c.pictures} picture${c.pictures === 1 ? "" : "s"}`));
    if (c.replyBytes !== null) facts.append(make("span", undefined, bytes(c.replyBytes)));
    if (c.ms !== null) facts.append(make("span", "mono", `${c.ms} ms`));
    row.append(facts);
    row.title = `${c.method} ${c.target}`;
    return row;
  };
  const showCall = (c: Summary) => {
    calls.set(c.seq, c);
    let li = rows.get(c.seq);
    if (!li) {
      li = make("li", "call");
      li.dataset["seq"] = String(c.seq);
      rows.set(c.seq, li);
      const list = byId<HTMLOListElement>("calls");
      // Newest first: a call goes before the first one older than it.
      const after = [...rows.keys()].filter((s) => s > c.seq).sort((a, b) => a - b)[0];
      list.insertBefore(li, after === undefined ? list.firstChild : rows.get(after)!.nextSibling);
      while (rows.size > MAX_ROWS) {
        const oldest = Math.min(...rows.keys());
        revokePictures(rows.get(oldest));
        rows.get(oldest)!.remove();
        rows.delete(oldest);
        calls.delete(oldest);
        open.delete(oldest);
      }
      const seq = c.seq;
      li.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest(".detail")) return;
        if (open.has(seq)) {
          open.delete(seq);
          li!.classList.remove("open");
          const detail = li!.querySelector(".detail");
          revokePictures(detail);
          detail?.remove();
        } else {
          open.add(seq);
          li!.classList.add("open");
          background(showDetail(seq));
        }
      });
    }
    li.querySelector(".row")?.remove();
    li.prepend(rowOf(c));
    li.hidden = !passes(c);
    byId("calls-empty").hidden = true;
    if (open.has(c.seq) && c.status !== "running") background(showDetail(c.seq));
  };
  /** Frees the object URLs of the pictures in `el`, which is leaving the page. */
  const revokePictures = (el: Element | null | undefined) => {
    for (const img of el?.querySelectorAll("img") ?? []) if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
  };
  const section = (title: string, body: Node) => {
    const s = make("div");
    s.append(make("h3", undefined, title), body);
    return s;
  };
  const showDetail = async (seq: number) => {
    const li = rows.get(seq);
    if (!li) return;
    const r = await api(`/debug/calls/${seq}`);
    if (r.status === 401) return lost(r);
    const box = make("div", "detail");
    if (!r.ok) box.append(make("p", "dim", await refusalText(r)));
    else {
      const c = (await r.json()) as { session: string | null; method: string; target: string; params: unknown; result: unknown; error: { code: number | null; message: string } | null; revision: Summary["revision"]; ms: number | null; status: string; pictures: { mimeType: string; bytes: number; dropped: boolean }[] };
      const s = c.session ? sessions.get(c.session) : undefined;
      box.append(make("div", "dim", `${c.method} ${c.target} · ${s?.client ? `${s.client.name} ${s.client.version}` : "client unknown"} · session ${c.session ?? "none"}${c.revision ? ` · revision ${c.revision.before} → ${c.revision.after}` : ""}${c.ms !== null ? ` · ${c.ms} ms` : ""}`));
      box.append(section("Arguments", tree(c.params, 2)));
      if (c.error) box.append(section(`Error ${c.error.code ?? ""}`, make("pre", "block", c.error.message)));
      const result = isObj(c.result) ? c.result : null;
      const content = result && Array.isArray(result["content"]) ? (result["content"] as unknown[]) : [];
      for (const block of content) {
        if (isObj(block) && block["type"] === "text" && typeof block["text"] === "string") box.append(section(`Text block${result?.["isError"] ? " (isError)" : ""} · ${bytes(utf8(block["text"]))}`, make("pre", "block", block["text"])));
      }
      if (result && "structuredContent" in result) box.append(section(`structuredContent · ${bytes(utf8(JSON.stringify(result["structuredContent"])))}`, tree(result["structuredContent"], 1)));
      if (result && "contents" in result) box.append(section("Contents", tree(result["contents"], 2)));
      if (c.pictures.length) {
        const pics = make("div", "pictures");
        c.pictures.forEach((p, i) => {
          if (p.dropped) return void pics.append(make("p", "dim", `Picture ${i + 1} (${p.mimeType}, ${bytes(p.bytes)}): dropped by the debug window's 64 MB cap.`));
          const img = make("img");
          img.alt = `Picture ${i + 1} of the reply`;
          pics.append(img);
          void api(`/debug/calls/${seq}/pictures/${i}`).then(async (pr) => {
            if (pr.ok) img.src = URL.createObjectURL(await pr.blob());
          });
        });
        box.append(section("Pictures", pics));
      }
      if (result) box.append(section("Reply as the agent got it", tree(result, 0)));
    }
    if (!open.has(seq)) return;
    const old = li.querySelector(".detail");
    revokePictures(old);
    old?.remove();
    li.append(box);
  };

  // ── What an agent sees now ─────────────────────────────────────────────────────────────────────────────────────
  let seesTimer: ReturnType<typeof setTimeout> | null = null;
  const refreshSees = () => {
    if (seesTimer) clearTimeout(seesTimer);
    seesTimer = setTimeout(() => background(showSees()), 250);
  };
  const fold = (title: string, body: Node, opened = false) => {
    const d = make("details");
    d.open = opened;
    d.append(make("summary", undefined, title), body);
    return d;
  };
  const readOf = (title: string, read: unknown) => {
    if (!isObj(read) || !isObj(read["result"])) return fold(`${title}: unavailable`, make("p", "line", isObj(read) && typeof read["unavailable"] === "string" ? read["unavailable"] : "no answer"));
    const r = read["result"];
    const text = Array.isArray(r["content"]) ? (r["content"] as unknown[]).map((b) => (isObj(b) && typeof b["text"] === "string" ? b["text"] : "")).join("\n") : "";
    const body = make("div");
    body.append(section(`Text block · ${bytes(utf8(text))}`, make("pre", "block", text)), section(`structuredContent · ${bytes(utf8(JSON.stringify(r["structuredContent"] ?? null)))}`, tree(r["structuredContent"], 1)));
    return fold(`${title}${r["isError"] ? " (refused)" : ""}`, body);
  };
  const showSees = async () => {
    if (!token) return;
    const r = await api("/debug/agent-view");
    if (r.status === 401) return lost(r);
    const box = byId<HTMLDivElement>("sees");
    const out = make("div", "sees");
    const v = (await r.json()) as { available: boolean; problem?: string; at?: number; linked?: boolean; instructions?: string; tools?: { from: "tab" | "kept" | "package"; list: Json[] }; reads?: Record<string, unknown> };
    if (!v.available) {
      out.append(make("p", "line", `Nothing to show: ${v.problem ?? "the MCP relay is not running"}`));
    } else {
      const from = { tab: "the linked tab's", kept: "the one the last linked tab sent (no tab is linked now)", package: "the package's own (no tab has linked yet)" }[v.tools!.from];
      out.append(make("p", "line", v.linked ? "A NuoCAD tab is linked: an agent's calls run in it." : "No NuoCAD tab is linked: an agent still lists the tools, and each call answers Unavailable."));
      out.append(fold(`Server instructions · ${bytes(utf8(v.instructions ?? ""))}`, make("pre", "block", v.instructions ?? "")));
      const list = v.tools!.list;
      const table = make("table", "tools");
      for (const t of list) {
        const tr = make("tr");
        const name = isObj(t) && typeof t["name"] === "string" ? t["name"] : "?";
        const d = make("details");
        d.append(make("summary", "mono", name));
        d.addEventListener("toggle", () => {
          if (d.childElementCount > 1) return;
          if (isObj(t) && typeof t["description"] === "string") d.append(make("pre", "block", t["description"]));
          d.append(tree(isObj(t) ? t["inputSchema"] : null, 2));
          if (isObj(t) && t["annotations"]) d.append(tree(t["annotations"], 1));
        });
        const cell = make("td");
        cell.append(d);
        tr.append(cell, make("td", "num", bytes(utf8(JSON.stringify(t)))));
        table.append(tr);
      }
      out.append(fold(`Tools: ${list.length}, ${bytes(utf8(JSON.stringify({ tools: list })))} as listed · ${from}`, table, true));
      out.append(readOf("get_state", v.reads?.["get_state"]), readOf("get_history", v.reads?.["get_history"]), readOf("list_commands", v.reads?.["list_commands"]));
    }
    box.replaceChildren(out);
    byId("sees-at").textContent = `as of ${clock(v.at ?? Date.now())}`;
  };

  // ── Agent canvases (V2) ───────────────────────────────────────────────────────────────────────────────────────
  const notePicture = (c: Summary): boolean => {
    if (!c.pictures || c.status !== "done") return false;
    const k = c.session ?? "";
    if ((latest.get(k) ?? -1) >= c.seq) return false;
    latest.set(k, c.seq);
    return true;
  };
  const cameraLine = (cam: unknown): string => {
    if (!isObj(cam) || !Array.isArray(cam["target"])) return "";
    const n = (v: unknown) => (typeof v === "number" ? Math.round(v * 10) / 10 : "?");
    return `target [${(cam["target"] as unknown[]).map(n).join(", ")}] · yaw ${n(cam["yaw"])}° · pitch ${n(cam["pitch"])}°${cam["roll"] ? ` · roll ${n(cam["roll"])}°` : ""} · distance ${n(cam["distance"])} · ${cam["fov"] ? `perspective ${n(cam["fov"])}°` : "parallel"}`;
  };
  const figure = (title: string, when: number, structured: unknown, src: string | null, problem?: string): HTMLElement => {
    const f = make("figure");
    if (src) {
      const img = make("img");
      img.src = src;
      img.alt = title;
      f.append(img);
    }
    const cap = make("figcaption");
    const s = isObj(structured) ? structured : {};
    cap.append(make("b", undefined, title), ` · ${clock(when)}${typeof s["source"] === "string" ? ` · ${s["source"]}` : ""}${typeof s["width"] === "number" ? ` · ${s["width"]} × ${s["height"]}` : ""}`);
    const line = problem ?? cameraLine(s["camera"]);
    if (line) cap.append(make("div", "mono", line));
    f.append(cap);
    return f;
  };
  const canvasOf = (seq: number, session: string | null): Promise<HTMLElement> => {
    let p = shown.get(seq);
    if (!p) {
      p = (async () => {
        const r = await api(`/debug/calls/${seq}`);
        if (!r.ok) return figure(sessionName(session), Date.now(), null, null, await refusalText(r));
        const c = (await r.json()) as { at: number; result: unknown; pictures: { dropped: boolean }[] };
        const structured = isObj(c.result) ? c.result["structuredContent"] : null;
        const pr = c.pictures[0]?.dropped ? null : await api(`/debug/calls/${seq}/pictures/0`);
        return figure(sessionName(session), c.at, structured, pr?.ok ? URL.createObjectURL(await pr.blob()) : null, pr?.ok ? undefined : "the picture is no longer kept");
      })();
      shown.set(seq, p);
    }
    return p;
  };
  const showCanvases = async () => {
    const list = [...latest].sort((a, b) => b[1] - a[1]);
    const figures = await Promise.all(list.map(([k, seq]) => canvasOf(seq, k === "" ? null : k)));
    for (const [seq, p] of [...shown]) {
      if (list.some(([, s]) => s === seq)) continue;
      shown.delete(seq);
      // The picture's object URL goes with its figure.
      background(p.then(revokePictures));
    }
    byId("canvases").replaceChildren(...figures);
    byId("canvases-empty").hidden = figures.length > 0 || !byId("look-out").hidden;
  };
  const look = async () => {
    const out = byId<HTMLDivElement>("look-out");
    const view = byId<HTMLSelectElement>("look-view").value, source = byId<HTMLSelectElement>("look-source").value;
    const args: Record<string, unknown> = { source };
    if (source === "model" && view) args["view"] = view;
    const labels = byId<HTMLSelectElement>("look-labels").value;
    if (source === "model" && labels) args["labels"] = labels;
    const r = await fetch("/debug/look", { method: "POST", headers: { Authorization: `Bearer ${token ?? ""}`, "Content-Type": "application/json" }, body: JSON.stringify(args), cache: "no-store" });
    if (r.status === 401) return lost(r);
    out.hidden = false;
    byId("canvases-empty").hidden = true;
    if (!r.ok) return out.replaceChildren(figure("This window's look", Date.now(), null, null, await refusalText(r)));
    const v = (await r.json()) as { at: number; result: unknown };
    const result = isObj(v.result) ? v.result : {};
    const blocks = Array.isArray(result["content"]) ? (result["content"] as unknown[]) : [];
    const image = blocks.find((b) => isObj(b) && b["type"] === "image" && typeof b["data"] === "string") as { data: string; mimeType: string } | undefined;
    const text = blocks.map((b) => (isObj(b) && typeof b["text"] === "string" ? b["text"] : "")).join("\n");
    let src: string | null = null;
    if (image) {
      const raw = atob(image.data);
      const buf = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
      src = URL.createObjectURL(new Blob([buf], { type: image.mimeType }));
    }
    const old = out.querySelector("img")?.src;
    out.replaceChildren(figure("This window's look", v.at, result["structuredContent"], src, image ? undefined : text || "no picture"));
    if (old) URL.revokeObjectURL(old);
  };

  // ── The event stream ───────────────────────────────────────────────────────────────────────────────────────────
  const follow = async () => {
    let wait = 1000;
    while (token) {
      let r: Response;
      try {
        r = await api("/debug/events");
      } catch {
        streaming = false;
        showStatus();
        await new Promise((ok) => setTimeout(ok, wait));
        wait = Math.min(10_000, wait * 2);
        continue;
      }
      if (r.status === 401) return lost(r);
      if (!r.ok || !r.body) {
        streaming = false;
        showStatus();
        await new Promise((ok) => setTimeout(ok, wait));
        continue;
      }
      wait = 1000;
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let cut: number;
          while ((cut = buf.indexOf("\n\n")) >= 0) {
            const chunk = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            let event = "message", data = "";
            for (const line of chunk.split("\n")) {
              if (line.startsWith("event:")) event = line.slice(6).trim();
              else if (line.startsWith("data:")) data += line.slice(5).trim();
            }
            // A page bug shows in the console and costs one event, not the stream.
            if (data) {
              try {
                handle(event, JSON.parse(data));
              } catch (e) {
                console.error(`MCP debug window: the ${event} event`, e);
              }
            }
          }
        }
      } catch {
        // the bridge went away: connect again below
      }
      streaming = false;
      showStatus();
      await new Promise((ok) => setTimeout(ok, wait));
    }
  };
  const handle = (event: string, data: unknown) => {
    if (event === "hello") {
      const h = data as { relay: Status; sessions: Session[]; calls: Summary[] };
      streaming = true;
      notice(null);
      relay = h.relay;
      sessions.clear();
      for (const s of h.sessions) sessions.set(s.id, s);
      calls.clear();
      rows.clear();
      byId("calls").replaceChildren();
      for (const c of h.calls) showCall(c);
      latest.clear();
      for (const c of h.calls) notePicture(c);
      background(showCanvases());
      filter();
      showSessions();
      showTools();
      showStatus();
      refreshSees();
    } else if (event === "call") {
      showCall(data as Summary);
      showTools();
      if (notePicture(data as Summary)) background(showCanvases());
    } else if (event === "session") {
      const s = data as Session;
      sessions.set(s.id, s);
      showSessions();
      for (const c of calls.values()) if (c.session === s.id) showCall(c);
    } else if (event === "status") {
      const before = relay.linked;
      relay = { ...relay, ...(data as Status) };
      showStatus();
      if (relay.linked !== before) refreshSees();
    } else if (event === "changed") {
      refreshSees();
    }
  };

  // ── Export ─────────────────────────────────────────────────────────────────────────────────────────────────────
  const exportTranscript = async (what: "transcript" | "calls-file") => {
    const session = byId<HTMLSelectElement>("export-session").value;
    const r = await api(`/debug/${what}${session ? `?session=${encodeURIComponent(session)}` : ""}`);
    if (r.status === 401) return lost(r);
    if (!r.ok) return notice(await refusalText(r));
    const name = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") ?? "")?.[1] ?? "nuocad-mcp.json";
    const a = make("a");
    a.href = URL.createObjectURL(await r.blob());
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  // ── Start: trade the link's one-time code for a token ─────────────────────────────────────────────────────────
  const start = async () => {
    byId("f-session").addEventListener("change", filter);
    byId("f-tool").addEventListener("change", filter);
    byId("f-text").addEventListener("input", filter);
    byId("refresh").addEventListener("click", () => background(showSees()));
    byId("look").addEventListener("click", () => background(look()));
    byId("export").addEventListener("click", () => background(exportTranscript("transcript")));
    byId("export-calls").addEventListener("click", () => background(exportTranscript("calls-file")));
    const code = /[#&]code=([\w-]+)/.exec(location.hash)?.[1];
    if (code) {
      // The code works once: out of the address bar, so a reload does not try it again.
      history.replaceState(null, "", location.pathname);
      const r = await fetch("/debug/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
      if (r.ok) {
        token = ((await r.json()) as { token: string }).token;
        sessionStorage.setItem(TOKEN_KEY, token);
      } else if (!token) {
        notice(await refusalText(r));
      }
    }
    if (!token) {
      if (!code) notice("Open the debug window from NuoCAD (Preferences › Compute & MCP › MCP & Agent access › Open MCP debug window) or from the link nuocad-bridge printed when it started: each link opens it once.");
      return showStatus();
    }
    showStatus();
    void follow();
  };
  void start();
}

/** The script the page loads: `debugPage`'s own source, called. */
export function debugPageScript(): string {
  return `// NuoCAD MCP debug window (served by nuocad-bridge)\nconst __name = (f) => f;\n(${debugPage.toString()})();\n`;
}
