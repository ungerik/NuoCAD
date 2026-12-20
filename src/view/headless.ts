// Views without a browser (docs/plans/2026-12-18-agent-views.md, V4): what `screenshot` and `view` answer through in
// `nuocad-mcp` and wherever a runtime runs with no tab, and the `view.*` reads of a calls file (tests/sessions/).
// Pictures come from the software renderer (render.ts); cameras, picks and labels from the same view core the tab
// answers through, so a label, a pick or a fit lands where it would in the tab. No one is looking: there is no user's
// view to draw, move or light, and no selection.

import { moveRequest, pickRequest, renderRequest, renderResult, VIEW_NAMES, ViewRefused, type HighlightAnswer, type MoveAnswer, type MoveRequest, type PickAnswer, type PickRequest, type RenderAnswer, type RenderRequest, type SelectionAnswer, type ViewEndpoint } from "../mcp/view.js";
import type { ToolResult } from "../mcp/tool.js";
import { encodePng } from "../project/png.js";
import type { Snapshot } from "../runtime/protocol.js";
import { labelAnswer, noPicture, pickPixels, pickRays } from "./answers.js";
import { AgentCameras, destination, orbitCamera, turned, viewCamera } from "./cameras.js";
import { writeLabel, type Box } from "./font.js";
import { DEFAULT_CAMERA } from "./orbit.js";
import { screenFor } from "./project.js";
import { renderScene } from "./render.js";
import { sceneBounds, sceneOfSnapshot, type Bounds, type ViewScene } from "./scene.js";

/** The refusal of what needs someone looking at the app. */
function noUser(what: string, recovery: string): ViewRefused {
  return new ViewRefused("Unavailable", `${what}: this runs the design without the app, so no one is looking`, recovery);
}

/** The views of one design with no one looking: a camera per session, each answer drawn from the snapshot given (the
 *  runtime's, every mesh in it). Synchronous, so a recording checks its view reads where they stand. */
export class HeadlessView {
  // A session's camera starts at Home fitted to the design as it was when the session first looked.
  private bounds: Bounds | null = null;
  private readonly cameras = new AgentCameras(() => turned(DEFAULT_CAMERA, "home", 960 / 600, this.bounds));

  private scene(snapshot: Snapshot): ViewScene {
    const s = sceneOfSnapshot(snapshot);
    this.bounds = sceneBounds(s);
    return s;
  }

  render(snapshot: Snapshot, r: RenderRequest): RenderAnswer {
    if (r.source === "viewport") throw noUser("there is no user's view to take", "take your own picture: source \"model\" (the default)");
    const s = this.scene(snapshot);
    let c = this.cameras.get(r.session);
    if (r.camera) c = orbitCamera(r.camera);
    else if (r.view) c = turned(c, r.view, r.width / r.height, this.bounds);
    this.cameras.set(r.session, c);
    this.cameras.sized(r.session, r.width, r.height);
    this.cameras.shoot(r.session, c, r.width, r.height);
    const ids = r.labels === "none" || r.labels === "sketch" ? null : r.labels;
    const { img, pixels } = renderScene(s, c, r.width, r.height, ids, { grid: r.grid, axes: r.axes });
    const taken: Box[] = [];
    const { labelled, unlabelled, more, hidden } = labelAnswer(r.labels, s, pixels, screenFor(c, r.width, r.height), (tag, at) => writeLabel(img, tag, at, taken));
    const warning = s.snapshot?.state.activeSketch ? "a sketch is open: its dimensions and constraints are drawn in the app's viewport only" : undefined;
    return { png: encodePng(img.data, r.width, r.height), width: r.width, height: r.height, source: "model", camera: viewCamera(c), renderer: "software", labelled, unlabelled, ...(more ? { more } : {}), hidden, ...(warning ? { warning } : {}) };
  }

  state(snapshot: Snapshot, session: string | null): Record<string, unknown> {
    const s = this.scene(snapshot);
    return {
      agent: { camera: viewCamera(this.cameras.get(session)), own: this.cameras.has(session) },
      user: null,
      views: VIEW_NAMES,
      selection: { count: 0, items: [] },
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
    if ("rays" in r) return { frame: "rays", hits: pickRays(r.rays, s, this.bounds) };
    if (r.frame === "viewport") throw noUser("there is no user's view to pick in", "pick in your own last picture: frame \"model\" (the default)");
    const shot = this.cameras.shot(r.session);
    if (!shot) throw noPicture(false);
    const hits = pickPixels(r.pixels, screenFor(shot.camera, shot.width, shot.height), s, this.bounds);
    return { frame: "model", hits, width: shot.width, height: shot.height, camera: viewCamera(shot.camera) };
  }
}

/** A view endpoint over the design `design` gives (the runtime's snapshot, every mesh in it). */
export function headlessViewEndpoint(design: () => Promise<Snapshot>): ViewEndpoint {
  const view = new HeadlessView();
  return {
    render: async (r) => view.render(await design(), r),
    state: async (session) => view.state(await design(), session),
    selection: async (): Promise<SelectionAnswer> => ({ count: 0, items: [], dialog: null }),
    move: async (r) => view.move(await design(), r),
    pick: async (r) => view.pick(await design(), r),
    highlight: async (): Promise<HighlightAnswer> => {
      throw noUser("there is no one to light entities for", "take a screenshot with labels to see where they are");
    },
  };
}

/** The view commands a calls file may read (view.highlight lights nothing without a user, selection.get has none). */
export const VIEW_READS = ["view.render", "view.state", "view.apply", "view.fit", "view.home", "view.pick"] as const;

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
