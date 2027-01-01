// Views without a browser (docs/plans/2026-12-18-agent-views.md, V4): what `screenshot` and `view` answer through in
// `nuocad-mcp` and wherever a runtime runs with no tab, and the `view.*` reads of a calls file (tests/sessions/).
// Pictures come from the software renderer (render.ts); cameras, picks and labels from the same view core the tab
// answers through, so a label, a pick or a fit lands where it would in the tab. No app is open: there is no user's view to
// draw or move; what an agent selects is its own, for the next command, and what it lights shows in the live 3D view alone (V11).

import { moveRequest, pickRequest, renderRequest, renderResult, VIEW_NAMES, ViewRefused, MAX_SELECTION_ITEMS, type HighlightAnswer, type MoveAnswer, type MoveRequest, type PickAnswer, type PickRequest, type RenderAnswer, type RenderRequest, type SelectionAnswer, type ViewEndpoint } from "../mcp/view.js";
import { REGISTRY } from "../ops/commands/index.js";
import type { ToolResult } from "../mcp/tool.js";
import { encodePng } from "../project/png.js";
import type { ToolContext } from "../mcp/context.js";
import type { Snapshot } from "../runtime/protocol.js";
import { labelAnswer, lightRefs, noPicture, pickPixels, pickRays, underPicks } from "./answers.js";
import { AgentCameras, destination, frameIn, orbitCamera, turned, viewCamera } from "./cameras.js";
import { writeLabel, type Box } from "./font.js";
import { DEFAULT_CAMERA } from "./orbit.js";
import { screenFor } from "./project.js";
import { renderScene, renderTransparent } from "./render.js";
import { colorMaps, PaintStore, type PaintImages } from "./paintTextures.js";
import { sceneBounds, sceneOfSnapshot, type Bounds, type ViewScene } from "./scene.js";
import { marksIn, type Marks } from "./refs.js";
import { pictureBounds, pictureScene } from "./shown.js";
import type { ViewFrame } from "./viewFrame.js";
import { sceneAnswer } from "./scenePayload.js";
import { SELECT_RULES, type SelectRule } from "./selectNames.js";
import { runSelect, type SelectContext } from "./selectRules.js";
import { selectionItem, stillSelected } from "./selection.js";
import type { Sel } from "./sel.js";
import type { SceneAnswer } from "../mcp/app/scene.js";

/** The refusal of what needs someone looking at the app. */
function noUser(what: string, recovery: string): ViewRefused {
  return new ViewRefused("Unavailable", `${what}: this runs the design without the app, so no one is looking`, recovery);
}

/** The views of one design with no one looking: a camera per session, each answer drawn from the snapshot given (the
 *  runtime's, every mesh in it). Synchronous, so a recording checks its view reads where they stand. What the agent
 *  lights shows in the live 3D view alone (step V11: show_design), which reads it through scene(). */
export class HeadlessView {
  // A session's camera starts at Home fitted to the design as it was when the session first looked.
  private bounds: Bounds | null = null;
  private readonly cameras = new AgentCameras(() => turned(DEFAULT_CAMERA, "home", 960 / 600, this.bounds, this.frame));
  private frame: ViewFrame | undefined;
  /** What the agent lit, kept as refs so the marks follow the design as it changes (src/ui/agent/marks.ts). */
  private marks: Marks | null = null;
  /** What the agents selected (select.*), and the design they selected it in: no one looks, so it is theirs. */
  private selected: { readonly items: readonly Sel[]; readonly on: Snapshot } | null = null;

  /** The images the design's imported materials are drawn with; without `image` none are, and their plain colours show. */
  private readonly paints: PaintStore | null;

  constructor(image?: HeadlessViewOptions["image"]) {
    this.paints = image ? new PaintStore(image) : null;
  }

  /** The images `snapshot` is drawn with, for `render` and `sceneAnswer`. `only`: the live 3D view's scene needs the colour
   *  images alone. */
  async images(snapshot: Snapshot, only?: typeof colorMaps): Promise<PaintImages | undefined> {
    return this.paints?.want(Object.values(snapshot.meshes).flatMap((m) => (m.paint ? [m.paint] : [])), only);
  }

  private scene(snapshot: Snapshot, textures?: PaintImages): ViewScene {
    const s: ViewScene = { ...sceneOfSnapshot(snapshot), ...(textures ? { textures } : {}) };
    this.bounds = sceneBounds(s);
    this.frame = frameIn(s);
    return s;
  }

  render(snapshot: Snapshot, r: RenderRequest, images?: PaintImages): RenderAnswer {
    if (r.source === "viewport") throw noUser("there is no user's view to take", "take your own picture: source \"model\" (the default)");
    const design = this.scene(snapshot, images), s = pictureScene(design, r.shown);
    let c = this.cameras.get(r.session);
    if (r.camera) c = orbitCamera(r.camera);
    else if (r.view) c = turned(c, r.view, r.width / r.height, pictureBounds(s, r.shown, design.meshes, this.bounds), this.frame);
    this.cameras.set(r.session, c);
    this.cameras.sized(r.session, r.width, r.height);
    this.cameras.shoot(r.session, c, r.width, r.height, r.shown);
    const ids = r.labels === "none" || r.labels === "sketch" ? null : r.labels;
    const guides = { grid: r.grid, axes: r.axes };
    const { img, pixels } = r.transparent ? { img: renderTransparent(s, c, r.width, r.height, guides), pixels: null } : renderScene(s, c, r.width, r.height, ids, guides);
    const taken: Box[] = [];
    const { labelled, unlabelled, more, hidden } = labelAnswer(r.labels, s, pixels, screenFor(c, r.width, r.height), (tag, at) => writeLabel(img, tag, at, taken));
    const warning = s.snapshot?.state.activeSketch ? "a sketch is open: its dimensions and constraints are drawn in the app's viewport only" : undefined;
    return { png: encodePng(img.data, r.width, r.height), width: r.width, height: r.height, source: "model", camera: viewCamera(c), renderer: "software", labelled, unlabelled, ...(more ? { more } : {}), hidden, ...(warning ? { warning } : {}) };
  }

  /** Whether anything may be selected: no snapshot need be taken to say nothing is. */
  get selects(): boolean {
    return Boolean(this.selected?.items.length);
  }

  /** What is selected in `snapshot`: what the agents selected, less what a change since took away. */
  private selectedNow(snapshot: Snapshot): readonly Sel[] {
    if (!this.selected || this.selected.on.design !== snapshot.design) return [];
    if (this.selected.on !== snapshot) this.selected = { items: stillSelected(this.selected.items, this.selected.on, snapshot), on: snapshot };
    return this.selected.items;
  }

  selection(snapshot: Snapshot): SelectionAnswer {
    const items = this.selectedNow(snapshot), s = this.scene(snapshot);
    return { count: items.length, items: items.slice(0, MAX_SELECTION_ITEMS).map((x) => selectionItem(x, s)), dialog: null };
  }

  async select(snapshot: Snapshot, id: SelectRule, params: Readonly<Record<string, unknown>>, edges: SelectContext["edges"]): Promise<{ readonly selected: number }> {
    const { selection, reply } = await runSelect(id, params, { scene: { ...this.scene(snapshot), snapshot }, selection: this.selectedNow(snapshot), edges });
    this.selected = { items: selection, on: snapshot };
    return { selected: selection.length, ...reply };
  }

  state(snapshot: Snapshot, session: string | null): Record<string, unknown> {
    const s = this.scene(snapshot), { count, items } = this.selection(snapshot);
    return {
      agent: { camera: viewCamera(this.cameras.get(session)), own: this.cameras.has(session) },
      user: null,
      views: VIEW_NAMES,
      selection: { count, items },
      openSketch: s.snapshot?.state.activeSketch ?? null,
      dialog: null,
      hiddenBodies: [],
      bodies: (s.snapshot?.state.bodies ?? []).map((b) => b.name),
    };
  }

  move(snapshot: Snapshot, r: MoveRequest): MoveAnswer {
    if (r.target === "user") throw noUser("there is no user's view to move", "move your own camera (target \"agent\") and take a screenshot");
    const s = this.scene(snapshot);
    const { camera: c, framed } = destination(this.cameras.get(r.session), r.to, this.cameras.aspect(r.session), s, this.bounds);
    this.cameras.set(r.session, c);
    return { target: "agent", camera: viewCamera(c), ...(framed ? { framed } : {}) };
  }

  pick(snapshot: Snapshot, r: PickRequest): PickAnswer {
    const s = this.scene(snapshot);
    if ("rays" in r) return { frame: "rays", hits: pickRays(r.rays, s, this.bounds), ...underPicks(r, null, s, s, this.bounds) };
    if (r.frame === "viewport") throw noUser("there is no user's view to pick in", "pick in your own last picture: frame \"model\" (the default)");
    const shot = this.cameras.shot(r.session);
    if (!shot) throw noPicture(false);
    const screen = screenFor(shot.camera, shot.width, shot.height);
    const drawn = pictureScene(s, shot.shown, true), hits = pickPixels(r.pixels, screen, drawn, this.bounds);
    return { frame: "model", hits, ...underPicks(r, screen, s, drawn, this.bounds), width: shot.width, height: shot.height, camera: viewCamera(shot.camera) };
  }

  /** Lights entities in the live 3D view, as the tab's endpoint lights them in the app (null `refs`: clears them). */
  highlight(snapshot: Snapshot, refs: readonly unknown[] | null, note: string | null): HighlightAnswer {
    if (refs === null) {
      this.marks = null;
      return { lit: 0, missing: [], shownIn: SHOWN_IN };
    }
    const s = this.scene(snapshot), { kept, lit, missing } = lightRefs(refs, s);
    this.marks = marksIn(s, kept, note);
    return { lit, missing, shownIn: SHOWN_IN };
  }

  /** The scene the live 3D view draws, the marks, and whether the design has changes no file holds. */
  sceneAnswer(snapshot: Snapshot, since: string | null, unsaved?: boolean, images?: PaintImages): SceneAnswer {
    return sceneAnswer(this.scene(snapshot, images), this.marks, since, "headless", unsaved);
  }
}

/** Where a headless highlight shows: no app is open on the design. */
const SHOWN_IN = "in the live 3D view show_design draws, where the client shows MCP Apps; no NuoCAD app is open on this design";

/** An image of a mesh asset of the design `context` holds (HeadlessViewOptions.image). */
export async function imageOf(context: Pick<ToolContext, "request">, asset: string, image: number): Promise<Uint8Array | null> {
  const r = await context.request({ kind: "asset.image", name: asset, image });
  return r.kind === "asset.image" && r.ok ? r.bytes : null;
}

/** The design `context` holds, every mesh in it. */
export async function snapshotOf(context: Pick<ToolContext, "request">): Promise<Snapshot> {
  const r = await context.request({ kind: "snapshot" });
  if (r.kind !== "snapshot") throw new Error(`the runtime answered ${r.kind} to a snapshot`);
  return r.snapshot;
}

export interface HeadlessViewOptions {
  /** An image of a mesh asset by its number there (the runtime's `asset.image`), or null when there is none. Absent:
   *  imported materials show their plain colours. */
  readonly image?: (asset: string, image: number) => Promise<Uint8Array | null>;
  /** A key that changes with what the design draws (CadRuntime.drawnKey), null when nothing says: while it holds, the live
   *  3D view's polls ask for no snapshot, which takes tens of milliseconds in a design of some hundred steps. Absent: each
   *  asks for one. */
  readonly drawn?: () => string | null;
  /** Whether the design has changes no file holds, for the live 3D view and show_design's reply to say so. Absent: they
   *  say nothing of it. */
  readonly unsaved?: () => boolean;
  /** Whether the server gives the live 3D view (default true). Without it there is no scene for one, and a highlight, which
   *  would show nowhere, is refused. */
  readonly liveView?: boolean;
}

/** A view endpoint over the design `design` gives (the runtime's snapshot, every mesh in it). */
export function headlessViewEndpoint(design: () => Promise<Snapshot>, { image, drawn, unsaved, liveView = true }: HeadlessViewOptions = {}): ViewEndpoint {
  const view = new HeadlessView(image);
  let last: { readonly key: string | null; readonly snapshot: Snapshot } | null = null;
  const polled = async (): Promise<Snapshot> => {
    const key = drawn?.() ?? null;
    if (key === null || last?.key !== key) last = { key, snapshot: await design() };
    return last.snapshot;
  };
  return {
    render: async (r) => {
      const snapshot = await design();
      return view.render(snapshot, r, await view.images(snapshot));
    },
    state: async (session) => view.state(await design(), session),
    selection: async () => (view.selects ? view.selection(await polled()) : { count: 0, items: [], dialog: null }),
    select: async (id, params, edges) => {
      const rule = SELECT_RULES.find((x) => x === id);
      if (!rule) throw noUser("there is no user whose clicks it would change", "select what you mean with select.set or a rule (select.sharp_edges, select.edge_loop)");
      return view.select(await design(), rule, params, edges);
    },
    move: async (r) => view.move(await design(), r),
    pick: async (r) => view.pick(await design(), r),
    highlight: async (refs, note): Promise<HighlightAnswer> => {
      if (!liveView) throw noUser("there is no one to light entities for", "take a screenshot with labels to see where they are");
      return view.highlight(await design(), refs, note);
    },
    ...(liveView ? { scene: async (since: string | null) => {
      const snapshot = await polled();
      const images = await view.images(snapshot, colorMaps);
      return view.sceneAnswer(snapshot, since, unsaved?.(), images);
    } } : {}),
  };
}

/** The view commands a calls file may read (not view.highlight, whose marks show in the live 3D view alone, nor selection.get: there is no user). */
export const VIEW_READS = ["view.render", "view.state", "view.apply", "view.fit", "view.home", "view.pick"] as const;

/** Whether a calls file's read is one of the `view` tool's, which looks through a camera: not one of the design's own, as
 *  view.list is. */
export const readByView = (id: string): boolean => id.startsWith("view.") && !REGISTRY.has(id);

/** A `view.*` read of a calls file, answered as the `view` tool answers an agent: its reply's structured value, or the
 *  refusal's code. A calls file is one session (null). */
export function viewRead(view: HeadlessView, snapshot: Snapshot, id: string, params: Record<string, unknown>): { ok: true; value: unknown } | { ok: false; code: string; what: string } {
  const refused = (r: ToolResult) => {
    const e = (r.structured as { error: { code: string; what: string } }).error;
    return { ok: false as const, code: e.code, what: e.what };
  };
  try {
    switch (id) {
      case "view.render": {
        const r = renderRequest(params, null);
        return "structured" in r ? refused(r) : { ok: true, value: renderResult(view.render(snapshot, r)).structured };
      }
      case "view.state":
        return { ok: true, value: view.state(snapshot, null) };
      case "view.apply":
      case "view.fit":
      case "view.home": {
        const r = moveRequest(id, params, null);
        return "structured" in r ? refused(r) : { ok: true, value: view.move(snapshot, r) };
      }
      case "view.pick": {
        const r = pickRequest(params, null);
        return "structured" in r ? refused(r) : { ok: true, value: view.pick(snapshot, r) };
      }
      default:
        return { ok: false, code: "UnknownCommand", what: `${id} is no view read; a calls file reads ${VIEW_READS.join(", ")}` };
    }
  } catch (e) {
    if (e instanceof ViewRefused) return { ok: false, code: e.code, what: e.message };
    throw e;
  }
}
