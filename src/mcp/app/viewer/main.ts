// NuoCAD's live 3D view, an MCP App (docs/plans/2026-12-18-agent-views.md, step V11). A client that shows MCP Apps
// frames this page below a `show_design` call. It asks the server for the design with the app-only tool
// `design_scene`, asks again every second (every five while nothing happens, pace.ts) with the key it holds (the answer
// leaves the scene out while it holds, so a poll is a few hundred bytes), and redraws when the design, what the agent lit, or what the user hid in the app
// changed. What the user clicks is lit here and sent to the model with `ui/update-model-context`: never to the app's
// selection, which stays the user's. Built into one HTML file with three.js inlined (scripts/lib/mcpAppViewer.ts), so it
// needs no network under the host's sandbox.

import { Host, HostRefused, type CallToolResult, type DisplayMode, type HostContext } from "./host.js";
import { Pace } from "./pace.js";
import { View3D, VIEWS } from "./view3d.js";
import { commandRef, pickedKey, repickAll, resolveInScene, type Picked, type SceneAnswer, type ScenePayload } from "../scene.js";

declare const __NUOCAD_VERSION__: string;
const VERSION = typeof __NUOCAD_VERSION__ === "string" ? __NUOCAD_VERSION__ : "dev";
const SCENE_TOOL = "design_scene";
const INLINE_HEIGHT = 460;
const MODES: DisplayMode[] = ["inline", "fullscreen", "pip"];

const CSS = /*css*/ `
:root { color-scheme: dark; --bg: var(--color-background-secondary, #23272f); --panel: var(--color-background-primary, #1b1e24);
  --fg: var(--color-text-primary, #e8eaee); --muted: var(--color-text-secondary, #9aa1ad); --border: var(--color-border-primary, #3a404b);
  --accent: var(--color-ring-primary, #3d8bff); --radius: var(--border-radius-md, 8px); --font: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  --mono: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); }
:root[data-theme="light"] { color-scheme: light; --bg: var(--color-background-secondary, #f3f4f6); --panel: var(--color-background-primary, #ffffff);
  --fg: var(--color-text-primary, #1d2026); --muted: var(--color-text-secondary, #5d6470); --border: var(--color-border-primary, #d5d9e0); }
html, body { margin: 0; padding: 0; background: transparent; font: 12px/1.4 var(--font); color: var(--fg); }
#app { position: relative; height: min(${INLINE_HEIGHT}px, 100vh); background: var(--bg); border-radius: var(--radius); overflow: hidden; user-select: none; }
#app.full { height: 100vh; border-radius: 0; }
canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; outline: none; }
.bar { position: absolute; display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
#tools { top: 8px; left: 8px; right: 8px; }
button, select { font: inherit; color: var(--fg); background: var(--panel); border: 1px solid var(--border); border-radius: 6px; padding: 3px 8px; cursor: pointer; }
button:hover, select:hover { border-color: var(--accent); }
button.on { border-color: var(--accent); color: var(--accent); }
.spacer { flex: 1; }
#bodies { position: absolute; top: 40px; right: 8px; max-height: calc(100% - 90px); overflow: auto; background: var(--panel); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 6px 8px; display: none; min-width: 150px; }
#bodies.open { display: block; }
#bodies label { display: flex; gap: 6px; align-items: center; padding: 2px 0; white-space: nowrap; cursor: pointer; }
#bodies .sw { width: 10px; height: 10px; border-radius: 3px; border: 1px solid var(--border); flex: none; }
#bodies .app { color: var(--muted); font-size: 11px; }
#status { bottom: 8px; left: 8px; right: 8px; color: var(--muted); pointer-events: none; }
#status > * { pointer-events: auto; }
#live::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: #3caa3c; margin-right: 5px; vertical-align: 0; }
#live.off::before { background: #c0763e; }
#unsaved { display: none; color: var(--fg); background: var(--panel); border: 1px solid #c0763e; border-radius: 6px; padding: 1px 7px; cursor: help; }
#unsaved.on { display: inline; }
#sel { display: none; background: var(--panel); border: 1px solid #3d8bff; color: var(--fg); border-radius: 6px; padding: 2px 4px 2px 8px; max-width: 60%; }
#sel.on { display: inline-flex; gap: 6px; align-items: center; }
#sel span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#sel button { padding: 0 6px; }
#note { position: absolute; display: none; background: #b84cf0; color: #fff; padding: 4px 8px; border-radius: 6px; max-width: 260px; pointer-events: none;
  box-shadow: 0 2px 8px rgba(0,0,0,.35); font-weight: 500; transform: translate(14px, -50%); }
#msg { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; text-align: center; padding: 24px; color: var(--muted); pointer-events: none; }
#msg.on { display: flex; }
#hint { color: var(--muted); }
`;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
};

class ViewerApp {
  private readonly root = el("div", { id: "app" });
  private readonly views = el("select", { "aria-label": "Standard view", title: "Standard view" });
  private readonly canvas = el("canvas", { tabindex: "0", "aria-label": "3D view of the design" });
  private readonly bodiesPanel = el("div", { id: "bodies", role: "dialog", "aria-label": "Bodies" });
  private readonly live = el("span", { id: "live" }, "Connecting…");
  private readonly unsaved = el("span", { id: "unsaved" });
  private readonly selChip = el("div", { id: "sel" });
  private readonly note = el("div", { id: "note", role: "note" });
  private readonly msg = el("div", { id: "msg" });
  private readonly modeButtons = el("span", { class: "bar", style: "position: static" });
  private view: View3D | null = null;
  private host: Host | null = null;
  private key: string | null = null;
  /** The last scene that held something, which the camera was framed on; null until there is one. */
  private framed: ScenePayload | null = null;
  private picks: Picked[] = [];
  /** The scene the picks are of: the last one that no replay showed. */
  private pickedIn: ScenePayload | null = null;
  private replaying = false;
  /** Whether the client may hold picks for the model, and how often it was told of them: an answer to an older one says
   *  nothing any more. */
  private held = false;
  private told = 0;
  /** The wait for the next poll; null while one runs. */
  private polling: ReturnType<typeof setTimeout> | null = null;
  private readonly pace = new Pace();
  private stopped = false;
  private input: { view?: string; refs?: unknown[] } = {};
  private scene: ScenePayload | null = null;
  private last: SceneAnswer | null = null;
  /** The revision whose unsaved changes went (the server started anew, another design was opened) until the next change. */
  private lost: { readonly from: number; readonly at: number } | null = null;

  constructor() {
    const style = el("style");
    style.textContent = CSS;
    document.head.append(style);
    const tools = el("div", { id: "tools", class: "bar" });
    const views = this.views;
    for (const v of VIEWS) views.append(el("option", { value: v }, v[0]!.toUpperCase() + v.slice(1)));
    views.addEventListener("change", () => this.view?.standard(views.value));
    const fit = el("button", { title: "Fit what is shown" }, "Fit");
    fit.addEventListener("click", () => this.view?.fit(null));
    const bodies = el("button", { title: "Show or hide bodies" }, "Bodies");
    bodies.addEventListener("click", () => {
      this.bodiesPanel.classList.toggle("open");
      bodies.classList.toggle("on", this.bodiesPanel.classList.contains("open"));
    });
    const hint = el("span", { id: "hint" }, "Drag to turn · right-drag to pan · scroll to zoom · click to pick, ⇧ to add, ⌥ for a body");
    tools.append(views, fit, bodies, el("span", { class: "spacer" }), this.modeButtons);
    const status = el("div", { id: "status", class: "bar" });
    status.append(this.live, this.unsaved, this.selChip, el("span", { class: "spacer" }), hint);
    this.root.append(this.canvas, tools, this.bodiesPanel, status, this.note, this.msg);
    document.body.append(this.root);
  }

  /** Shows `text` over the view (null: hides it). */
  private message(text: string | null): void {
    this.msg.textContent = text ?? "";
    this.msg.classList.toggle("on", text !== null);
  }

  start(): void {
    try {
      this.view = new View3D(this.canvas);
    } catch (e) {
      this.message(`This view needs WebGL, which this client's frame does not give (${e instanceof Error ? e.message : String(e)}).`);
      return;
    }
    // The list names the standard view shown, or none once the user turned away from it, so any of them can be chosen.
    this.view.controls.addEventListener("change", () => (this.views.value = this.view!.facing() ?? ""));
    new ResizeObserver(() => this.resize()).observe(this.root);
    this.resize();
    this.bindPicking();
    const frame = () => {
      if (this.stopped) return;
      if (this.view!.render()) this.placeNote();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    // A page opened with a scene in it (a preview, a test) draws that and asks no host.
    const given = (globalThis as { __NUOCAD_SCENE__?: SceneAnswer }).__NUOCAD_SCENE__;
    if (given) {
      this.apply(given);
      this.live.textContent = "Preview";
      return;
    }
    if (window.parent === window) {
      this.message("NuoCAD's live 3D view: open it through an MCP client that shows MCP Apps (show_design).");
      return;
    }
    this.host = new Host({
      onToolInput: (args) => {
        this.input = { ...(typeof args["view"] === "string" ? { view: args["view"] } : {}), ...(Array.isArray(args["refs"]) ? { refs: args["refs"] } : {}) };
        if (this.scene) this.frameInput();
      },
      onToolResult: (r: CallToolResult) => {
        if (r.isError && !this.scene) this.message(r.content?.find((c) => c.type === "text")?.text ?? "show_design was refused");
      },
      onContext: (ctx) => this.applyContext(ctx),
      onTeardown: () => this.stop(),
    });
    for (const type of ["pointerdown", "pointerenter", "wheel", "keydown"]) this.root.addEventListener(type, this.wake, { passive: true });
    document.addEventListener("visibilitychange", this.wake);
    this.host
      .connect({ name: "nuocad-3d-view", version: VERSION }, MODES)
      .then(() => this.poll())
      .catch((e: unknown) => {
        this.live.classList.add("off");
        this.live.textContent = "No host";
        this.message(`The client did not answer: ${e instanceof Error ? e.message : String(e)}`);
      });
  }

  private stop(): void {
    this.stopped = true;
    if (this.polling) clearTimeout(this.polling);
  }

  private resize(): void {
    const r = this.root.getBoundingClientRect();
    this.view?.resize(r.width, r.height);
  }

  private applyContext(ctx: HostContext): void {
    const theme = ctx.theme ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
    document.documentElement.dataset["theme"] = theme;
    this.view?.setTheme(theme);
    for (const [k, v] of Object.entries(ctx.styles?.variables ?? {})) if (v) document.documentElement.style.setProperty(k, v);
    if (ctx.styles?.css?.fonts && !document.getElementById("host-fonts")) {
      const f = el("style", { id: "host-fonts" });
      f.textContent = ctx.styles.css.fonts;
      document.head.append(f);
    }
    const mode = ctx.displayMode ?? "inline";
    this.root.classList.toggle("full", mode !== "inline");
    this.modeButtons.replaceChildren();
    for (const m of (ctx.availableDisplayModes ?? []).filter((x) => x !== mode && MODES.includes(x))) {
      const b = el("button", { title: `Show the view ${m === "pip" ? "picture-in-picture" : m}` }, m === "fullscreen" ? "Full screen" : m === "pip" ? "Float" : "Inline");
      b.addEventListener("click", () => void this.host?.requestDisplayMode(m).catch(() => undefined));
      this.modeButtons.append(b);
    }
    this.resize();
    this.host?.sizeChanged(mode === "inline" ? INLINE_HEIGHT : this.root.getBoundingClientRect().height);
  }

  private poll = async (): Promise<void> => {
    if (this.stopped || !this.host) return;
    this.polling = null;
    let wait = this.pace.failed();
    if (document.visibilityState === "visible") {
      try {
        const r = await this.host.callTool(SCENE_TOOL, this.key ? { since: this.key } : {});
        const text = r.content?.find((c) => c.type === "text")?.text;
        if (r.isError || !r.structuredContent) throw new Error(text ?? "no scene");
        const a = r.structuredContent as unknown as SceneAnswer;
        this.apply(a);
        wait = this.pace.answered(JSON.stringify([a.key, a.marks, a.unsaved]));
        this.live.classList.remove("off");
      } catch (e) {
        this.live.classList.add("off");
        this.live.textContent = `Not live: ${e instanceof Error ? e.message : String(e)}`.slice(0, 120);
      }
    }
    this.polling = setTimeout(() => void this.poll(), wait);
  };

  /** The user is at the view, or it shows again: a view gone idle asks at once. */
  private wake = (): void => {
    if (!this.pace.touched() || !this.polling) return;
    clearTimeout(this.polling);
    void this.poll();
  };

  private apply(a: SceneAnswer): void {
    if (!this.view) return;
    // Revisions only go up, an undo's too: a lower one is a design opened anew, without what was not saved. Not in a
    // replay, whose steps are earlier revisions of a design that is still there.
    if (!a.replaying) {
      const was = this.last;
      this.last = a;
      if (was?.unsaved && a.where === was.where && a.revision < was.revision) this.lost = { from: was.revision, at: a.revision };
      else if (this.lost && a.revision !== this.lost.at) this.lost = null;
    }
    if (a.scene) {
      this.key = a.key;
      this.scene = a.scene;
      // Another design in this one's place may lie anywhere: it is framed anew, also when it was empty at first.
      const framed = this.framed;
      this.view.load(a.scene, framed === null || (a.scene.bounds !== null && framed.design !== a.scene.design));
      if (framed === null) this.frameInput();
      if (a.scene.bounds) this.framed = a.scene;
      this.renderBodies();
      const shows = a.scene.bodies.length || a.scene.sketches.length || a.scene.planes.some((p) => !p.hidden);
      this.message(shows ? null : a.scene.omitted ? "The design is too large to show here: ask for a screenshot of it." : "The design is empty: nothing to show yet.");
    }
    const replaying = a.replaying === true;
    if (a.scene || replaying !== this.replaying) {
      this.replaying = replaying;
      this.followPicks();
    }
    this.view.setMarks(a.marks);
    this.note.textContent = a.marks?.note ?? "";
    const omitted = this.scene?.omitted ?? [];
    const left = omitted.length ? ` · too large to show here: ${omitted.slice(0, 3).join(", ")}${omitted.length > 3 ? ", …" : ""}` : "";
    this.live.textContent = `Live · revision ${a.revision}${a.where === "tab" ? " · the open NuoCAD app" : ""}${replaying ? " · a replay: picking is off" : ""}${left}`;
    this.unsaved.classList.toggle("on", this.lost !== null || a.unsaved === true);
    this.unsaved.textContent = this.lost ? `Changes lost: revision ${this.lost.from} was not saved` : "Not saved";
    this.unsaved.title = this.lost
      ? "The design was opened anew, without the changes no file held."
      : a.where === "tab"
        ? "The design has changes its file does not hold: save it in NuoCAD."
        : "The design has changes no file holds: they are gone when the agent's session ends, unless it saves them first.";
  }

  /** The picks follow their refs into the design as it is now; one that names nothing there goes, and the model is told.
   *  A replay shows earlier steps or another file, and a ref of those may name something else in the design the agent works
   *  on: until it ends the picks stay as they are, unlit, and no new one is made. */
  private followPicks(): void {
    if (this.replaying) return this.view?.setSelection([]);
    const before = this.pickedIn, now = this.scene;
    this.pickedIn = now;
    const picks = before && now ? repickAll(this.picks, before, now) : this.picks;
    if (JSON.stringify(picks) !== JSON.stringify(this.picks)) this.select(picks);
    else this.view?.setSelection(picks);
  }

  /** The view and refs show_design was called with. */
  private frameInput(): void {
    if (!this.view) return;
    // "home" and "fit" open as Iso does (view3d.ts STANDARD).
    if (this.input.view) this.view.standard(this.input.view);
    if (this.input.refs?.length && this.scene) {
      const pts = this.input.refs.flatMap((r) => resolveInScene(r, this.scene!)).flatMap((f) => this.view!.pointsOf(f));
      if (pts.length) this.view.fit(pts);
    }
  }

  private renderBodies(): void {
    if (!this.view) return;
    this.bodiesPanel.replaceChildren();
    const list = this.view.bodyList();
    if (!list.length) this.bodiesPanel.append(el("div", { class: "app" }, "No bodies"));
    list.forEach((b, i) => {
      const row = el("label");
      const box = el("input", { type: "checkbox" });
      box.checked = b.shown;
      box.addEventListener("change", () => this.view?.setShown(i, box.checked));
      const sw = el("span", { class: "sw" });
      sw.style.background = b.color;
      row.append(box, sw, el("span", {}, b.name));
      if (b.hiddenInApp) row.append(el("span", { class: "app" }, "hidden in the app"));
      this.bodiesPanel.append(row);
    });
  }

  private placeNote(): void {
    const at = this.view?.notePixel();
    const show = !!at && !!this.note.textContent;
    this.note.style.display = show ? "block" : "none";
    if (show) {
      this.note.style.left = `${at!.x}px`;
      this.note.style.top = `${at!.y}px`;
    }
  }

  private bindPicking(): void {
    let down: { x: number; y: number } | null = null;
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button === 0) down = { x: e.clientX, y: e.clientY };
    });
    this.canvas.addEventListener("pointerup", (e) => {
      if (e.button !== 0 || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || !this.view) return;
      down = null;
      if (this.replaying) return;
      const r = this.canvas.getBoundingClientRect();
      const p = this.view.pick(e.clientX - r.left, e.clientY - r.top, e.altKey);
      const add = e.shiftKey || e.metaKey || e.ctrlKey;
      if (!p) {
        if (!add) this.select([]);
        return;
      }
      const k = pickedKey(p);
      if (add) this.select(this.picks.some((x) => pickedKey(x) === k) ? this.picks.filter((x) => pickedKey(x) !== k) : [...this.picks, p]);
      else this.select([p]);
    });
    this.canvas.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.select([]);
    });
  }

  /** The user's picks: lit here, named in the chip, and sent to the model for the next message. */
  private select(picks: Picked[]): void {
    // A click beside the design, with nothing picked: there is nothing to tell, unless the client did not take the last clear.
    if (!picks.length && !this.picks.length && !this.held) return;
    this.picks = picks.slice(0, 64);
    this.view?.setSelection(this.picks);
    const some = this.picks.length > 0;
    const name = this.picks.length === 1 ? this.picks[0]!.label : `${this.picks.length} picked`;
    this.chip(some ? name : null);
    if (!this.host?.connected) return;
    if (!this.host.capabilities.updateModelContext) return this.chip(some ? `${name} · this client cannot pass it on` : null);
    const n = ++this.told, before = this.held;
    // Until it answers, the client may have taken the picks.
    this.held ||= some;
    // Nothing picked sends neither text nor a value: a host adds whatever it is sent to the user's message.
    const sent = some ? this.host.updateModelContext(contextText(this.picks), { nuocad_selection: { count: this.picks.length, items: this.picks.map(item) } }) : this.host.updateModelContext(null);
    sent.then(
      () => {
        if (n !== this.told) return;
        this.held = some;
        this.chip(some ? `${name} · sent to the agent` : null);
      },
      (e: unknown) => {
        if (n !== this.told) return;
        // A client that refused did not take it; one that did not answer may have.
        if (some && e instanceof HostRefused) this.held = before;
        const still = this.held ? "the agent may still have the last pick" : null;
        this.chip(some ? `${name} · not sent: ${before ? still : "the client did not take it"}` : still && `Nothing picked · ${still}`);
      },
    );
  }

  /** Shows `text` in the chip of the picks, with the button that clears them (null: no chip). */
  private chip(text: string | null): void {
    this.selChip.classList.toggle("on", text !== null);
    const clear = el("button", { title: "Clear (Esc)", "aria-label": "Clear the selection" }, "×");
    clear.addEventListener("click", () => this.select([]));
    this.selChip.replaceChildren(...(text !== null ? [el("span", {}, text), clear] : []));
  }
}

/** A pick as the model reads it: the kind, the label, and the ref a command takes. */
function item(p: Picked): Record<string, unknown> {
  if (p.kind === "body") return { kind: "body", body: p.body, label: p.label };
  if (p.kind === "sketch_curve") return { kind: "sketch_curve", label: p.label, ref: { sketch: p.sketch, id: p.id } };
  return { kind: p.kind, body: p.body, index: p.index, label: p.label, ref: commandRef(p.ref) };
}

const refText = (r: { step: string; role?: string; index?: number } | null) => (r ? ` {step: ${r.step}${r.role !== undefined ? `, role: ${r.role}` : ""}${r.index !== undefined ? `, index: ${r.index}` : ""}}` : "");

/** The text the host passes to the model with the user's next message (as view.ts selectionBlock writes the app's). */
function contextText(picks: readonly Picked[]): string {
  const heads: Record<string, string> = { body: "Bodies", face: "Faces", edge: "Edges", vertex: "Corners", sketch_curve: "Sketch curves" };
  const lines = [`[Picked by the user in NuoCAD's 3D view in the chat: ${picks.length} item(s). A ref goes on naming its face, edge or corner through the steps added after it, though the view gives it a newer one then; the app's own selection is not changed.]`];
  for (const kind of Object.keys(heads)) {
    const of = picks.filter((p) => p.kind === kind);
    if (!of.length) continue;
    lines.push(`${heads[kind]}:`);
    for (const p of of) lines.push(`- ${p.label}${p.kind === "sketch_curve" ? ` {sketch: ${p.sketch}, id: ${p.id}}` : p.kind === "body" ? "" : refText(commandRef(p.ref))}`);
  }
  return lines.join("\n");
}

new ViewerApp().start();
