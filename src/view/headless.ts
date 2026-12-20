// The view endpoint without a browser (docs/plans/2026-12-18-agent-views.md, V4): what `screenshot` and `view` answer
// through in `nuocad-mcp` and wherever a runtime runs with no tab. Pictures come from the software renderer
// (render.ts); cameras, picks and labels from the same view core the tab answers through, so a label, a pick or a fit
// lands where it would in the tab. No one is looking: there is no user's view to draw, move or light, and no
// selection.

import { VIEW_NAMES, ViewRefused, type HighlightAnswer, type MoveAnswer, type MoveRequest, type PickAnswer, type PickRequest, type RenderAnswer, type RenderRequest, type SelectionAnswer, type ViewEndpoint } from "../mcp/view.js";
import { encodePng } from "../project/png.js";
import type { Snapshot } from "../runtime/protocol.js";
import { DEFAULT_CAMERA } from "./orbit.js";
import { labelAnswer, noPicture, pickPixels, pickRays } from "./answers.js";
import { AgentCameras, destination, orbitCamera, turned, viewCamera } from "./cameras.js";
import { writeLabel, type Box } from "./font.js";
import { screenFor } from "./project.js";
import { renderScene } from "./render.js";
import { sceneBounds, sceneOfSnapshot, type Bounds, type ViewScene } from "./scene.js";

/** The refusal of what needs someone looking at the app. */
function noUser(what: string, recovery: string): ViewRefused {
  return new ViewRefused("Unavailable", `${what}: this server runs the design without the app, so no one is looking`, recovery);
}

/** A view endpoint over the design `design` gives (the runtime's snapshot, every mesh in it). */
export function headlessViewEndpoint(design: () => Promise<Snapshot>): ViewEndpoint {
  // A session's camera starts at Home fitted to the design as it was when the session first looked.
  let bounds: Bounds | null = null;
  const cameras = new AgentCameras(() => turned(DEFAULT_CAMERA, "home", 960 / 600, bounds));
  const scene = async (): Promise<ViewScene> => {
    const s = sceneOfSnapshot(await design());
    bounds = sceneBounds(s);
    return s;
  };

  return {
    async render(r: RenderRequest): Promise<RenderAnswer> {
      if (r.source === "viewport") throw noUser("there is no user's view to take", "take your own picture: source \"model\" (the default)");
      const s = await scene();
      let c = cameras.get(r.session);
      if (r.camera) c = orbitCamera(r.camera);
      else if (r.view) c = turned(c, r.view, r.width / r.height, bounds);
      cameras.set(r.session, c);
      cameras.sized(r.session, r.width, r.height);
      cameras.shoot(r.session, c, r.width, r.height);
      const ids = r.labels === "none" || r.labels === "sketch" ? null : r.labels;
      const { img, pixels } = renderScene(s, c, r.width, r.height, ids, { grid: r.grid, axes: r.axes });
      const taken: Box[] = [];
      const { labelled, unlabelled, more, hidden } = labelAnswer(r.labels, s, pixels, screenFor(c, r.width, r.height), (tag, at) => writeLabel(img, tag, at, taken));
      const warning = s.snapshot?.state.activeSketch ? "a sketch is open: its dimensions and constraints are drawn in the app's viewport only" : undefined;
      return { png: encodePng(img.data, r.width, r.height), width: r.width, height: r.height, source: "model", camera: viewCamera(c), renderer: "software", labelled, unlabelled, ...(more ? { more } : {}), hidden, ...(warning ? { warning } : {}) };
    },

    async state(session: string | null): Promise<Record<string, unknown>> {
      const s = await scene();
      return {
        agent: { camera: viewCamera(cameras.get(session)), own: cameras.has(session) },
        user: null,
        views: VIEW_NAMES,
        selection: { count: 0, items: [] },
        openSketch: s.snapshot?.state.activeSketch ?? null,
        dialog: null,
        hiddenBodies: [],
        bodies: (s.snapshot?.state.bodies ?? []).map((b) => b.name),
      };
    },

    async selection(): Promise<SelectionAnswer> {
      return { count: 0, items: [], dialog: null };
    },

    async move(r: MoveRequest): Promise<MoveAnswer> {
      if (r.target === "user") throw noUser("there is no user's view to move", "move your own camera (target \"agent\") and take a screenshot");
      const s = await scene();
      const { camera: c, framed } = destination(cameras.get(r.session), r.to, cameras.aspect(r.session), s, bounds);
      cameras.set(r.session, c);
      return { target: "agent", camera: viewCamera(c), ...(framed ? { framed } : {}) };
    },

    async pick(r: PickRequest): Promise<PickAnswer> {
      const s = await scene();
      if ("rays" in r) return { frame: "rays", hits: pickRays(r.rays, s, bounds) };
      if (r.frame === "viewport") throw noUser("there is no user's view to pick in", "pick in your own last picture: frame \"model\" (the default)");
      const shot = cameras.shot(r.session);
      if (!shot) throw noPicture(false);
      const hits = pickPixels(r.pixels, screenFor(shot.camera, shot.width, shot.height), s, bounds);
      return { frame: "model", hits, width: shot.width, height: shot.height, camera: viewCamera(shot.camera) };
    },

    async highlight(): Promise<HighlightAnswer> {
      throw noUser("there is no one to light entities for", "take a screenshot with labels to see where they are");
    },
  };
}
