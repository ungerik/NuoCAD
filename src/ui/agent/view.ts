// The tab's view endpoint (docs/plans/2026-12-18-agent-views.md, step V2): what `screenshot` and `view` answer through
// (src/mcp/view.ts). Each MCP session has a camera of its own, at first where the user's was; turning it never moves
// the user's view. Pictures come from the viewport's renderer (viewport/agentCanvas.ts).

import { VIEW_NAMES, ViewRefused, type MoveAnswer, type MoveRequest, type MoveTo, type PictureLabel, type RenderAnswer, type RenderRequest, type ViewCamera, type ViewEndpoint, type ViewName } from "../../mcp/view.js";
import { agentCanvasReady, drawModel, drawViewport, pngOf, writeLabel } from "../viewport/agentCanvas.js";
import { camera, fit, fovOf, rollOf, type OrbitCamera } from "../viewport/camera.js";
import { standardView } from "../viewport/gestures.js";
import { userGesture, view } from "../viewport/view.js";
import { useCompute } from "../compute.js";
import { refsBounds } from "./refs.js";
import { useStore } from "../store.js";
import { selectionNow } from "./selection.js";

const DEG = 180 / Math.PI;
const PITCH_LIMIT = Math.PI / 2 - 1e-4;
/** Cameras kept at most: the oldest session's goes first. */
const MAX_CAMERAS = 32;
/** A body with fewer visible pixels is "covered". */
const MIN_PIXELS = 12;

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

/** An orbit camera in the view tools' terms: degrees, fov 0 for parallel. */
export function viewCamera(c: OrbitCamera): ViewCamera {
  const fov = fovOf(c);
  return {
    target: [round(c.target[0]), round(c.target[1]), round(c.target[2])],
    yaw: round(c.yaw * DEG),
    pitch: round(c.pitch * DEG),
    ...(rollOf(c) ? { roll: round(rollOf(c) * DEG) } : {}),
    distance: round(c.distance),
    ...(fov > 0 ? { fov: round(fov * DEG) } : {}),
  };
}

/** The view tools' camera as an orbit camera; its pitch kept off the poles as the viewport's is. */
export function orbitCamera(v: ViewCamera): OrbitCamera {
  const fov = (v.fov ?? 0) / DEG;
  return {
    target: [v.target[0], v.target[1], v.target[2]],
    yaw: v.yaw / DEG,
    pitch: Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, v.pitch / DEG)),
    ...(v.roll ? { roll: v.roll / DEG } : {}),
    distance: v.distance,
    perspective: fov > 0,
    ...(fov > 0 ? { fov } : {}),
  };
}

const STANDARD: Record<Exclude<ViewName, "fit">, number> = { front: 0, back: 1, left: 2, right: 3, top: 4, bottom: 5, iso: 6, home: 6 };

/** `c` turned to a standard view and fitted to what is drawn, or fitted keeping its direction ("fit"). */
export function turned(c: OrbitCamera, name: ViewName, aspect: number): OrbitCamera {
  const to = name === "fit" ? c : standardView(c, STANDARD[name]);
  const b = view.bounds;
  return b ? fit(to, b.min, b.max, aspect) : to;
}

/** Where `to` takes the camera `from`, for a picture of `aspect`; refused when a fit finds none of its refs. */
export function destination(from: OrbitCamera, to: MoveTo, aspect: number): { camera: OrbitCamera; framed?: MoveAnswer["framed"] } {
  if ("view" in to) return { camera: turned(from, to.view, aspect) };
  if ("camera" in to) return { camera: orbitCamera(to.camera) };
  if (to.fit === null) return { camera: turned(from, "fit", aspect) };
  const { box, found, missing } = refsBounds(to.fit);
  if (!box) throw new ViewRefused("UnresolvedReference", `none of the refs names anything in the design: ${JSON.stringify(to.fit).slice(0, 200)}`, "name bodies by name and faces, edges or corners by {step, role} from get_state, selection.get or a picture's label table");
  return { camera: fit(from, box.min, box.max, aspect), framed: { found, missing } };
}

/** The agent cameras, one per MCP session (key "" for a caller without one), and the size of each one's last picture
 *  (a fit frames for it). */
export class AgentCameras {
  private readonly cams = new Map<string, OrbitCamera>();
  private readonly sizes = new Map<string, number>();

  get(session: string | null): OrbitCamera {
    return this.cams.get(session ?? "") ?? camera.get();
  }

  /** The width over the height of the session's last picture (960 × 600 before any). */
  aspect(session: string | null): number {
    return this.sizes.get(session ?? "") ?? 960 / 600;
  }

  sized(session: string | null, width: number, height: number): void {
    this.sizes.set(session ?? "", width / height);
    while (this.sizes.size > MAX_CAMERAS) this.sizes.delete(this.sizes.keys().next().value!);
  }

  has(session: string | null): boolean {
    return this.cams.has(session ?? "");
  }

  set(session: string | null, c: OrbitCamera): void {
    const k = session ?? "";
    this.cams.delete(k);
    this.cams.set(k, c);
    while (this.cams.size > MAX_CAMERAS) this.cams.delete(this.cams.keys().next().value!);
  }
}

/** The view endpoint of this tab. */
export interface TabViewOptions {
  readonly cameras?: AgentCameras;
  /** The agent moves the user's view: the app says why (agent.ts's chip). */
  readonly onShow?: (why: string) => void;
}

export function tabViewEndpoint(o: TabViewOptions = {}): ViewEndpoint {
  const cameras = o.cameras ?? new AgentCameras();
  return {
    async move(r: MoveRequest): Promise<MoveAnswer> {
      if (r.target === "agent") {
        const { camera: c, framed } = destination(cameras.get(r.session), r.to, cameras.aspect(r.session));
        cameras.set(r.session, c);
        return { target: "agent", camera: viewCamera(c), ...(framed ? { framed } : {}) };
      }
      if (!useCompute.getState().settings.agentMovesView) throw new ViewRefused("Disabled", "the user does not let the agent move their view (Preferences › Compute › Agent access)", "move your own camera (target \"agent\") and take a screenshot, or tell the user where to look");
      if (userGesture()) throw new ViewRefused("Busy", "the user is moving the view right now", "call again in a moment");
      const { camera: c, framed } = destination(camera.goal(), r.to, view.width / Math.max(1, view.height));
      camera.animateTo(c);
      o.onShow?.(r.why ?? "showing its work");
      return { target: "user", camera: viewCamera(camera.goal()), ...(framed ? { framed } : {}) };
    },

    async render(r: RenderRequest): Promise<RenderAnswer> {
      if (!agentCanvasReady()) throw new Error("the viewport is not mounted");
      if (r.source === "viewport") {
        const canvas = await drawViewport(Math.max(r.width, r.height));
        return { png: await pngOf(canvas), width: canvas.width, height: canvas.height, source: "viewport", camera: viewCamera(camera.get()), renderer: "webgl", labelled: [], unlabelled: [], hidden: [] };
      }
      let c = cameras.get(r.session);
      if (r.camera) c = orbitCamera(r.camera);
      else if (r.view) c = turned(c, r.view, r.width / r.height);
      cameras.set(r.session, c);
      cameras.sized(r.session, r.width, r.height);
      const s = useStore.getState();
      const { canvas, bodies } = drawModel(c, { width: r.width, height: r.height, grid: r.grid, axes: r.axes, bodies: r.labels === "bodies" });
      const labelled: PictureLabel[] = [], unlabelled: { body: string }[] = [], hidden: RenderAnswer["hidden"][number][] = [];
      if (bodies) {
        const ctx = canvas.getContext("2d")!;
        const taken: { x: number; y: number; w: number; h: number }[] = [];
        const seen = [...bodies].filter(([, p]) => p.count >= MIN_PIXELS).sort((a, b) => b[1].count - a[1].count);
        for (const [body, p] of seen) {
          if (writeLabel(ctx, body, p.anchor, taken)) labelled.push({ label: body, kind: "body", body, pixel: p.anchor });
          else unlabelled.push({ body });
        }
        for (const b of s.snapshot?.state.bodies ?? []) {
          if (s.hiddenBodies.has(b.name)) hidden.push({ body: b.name, why: "hidden by the user" });
          else if ((bodies.get(b.name)?.count ?? 0) < MIN_PIXELS) hidden.push({ body: b.name, why: "covered" });
        }
      }
      const warning = s.snapshot?.state.activeSketch ? "a sketch is open: its dimensions and constraints are drawn in viewport pictures only (source \"viewport\")" : undefined;
      return { png: await pngOf(canvas), width: r.width, height: r.height, source: "model", camera: viewCamera(c), renderer: "webgl", labelled, unlabelled, hidden, ...(warning ? { warning } : {}) };
    },

    async selection() {
      return selectionNow();
    },

    async state(session: string | null): Promise<Record<string, unknown>> {
      const s = useStore.getState();
      return {
        agent: { camera: viewCamera(cameras.get(session)), own: cameras.has(session) },
        user: { camera: viewCamera(camera.get()), viewport: { width: view.width, height: view.height, devicePixelRatio: globalThis.devicePixelRatio ?? 1 } },
        views: VIEW_NAMES,
        selection: selectionNow(s),
        openSketch: s.snapshot?.state.activeSketch ?? null,
        dialog: s.dialog?.kind ?? null,
        hiddenBodies: [...s.hiddenBodies],
        bodies: (s.snapshot?.state.bodies ?? []).map((b) => b.name),
      };
    },
  };
}
