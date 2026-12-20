// The tab's view endpoint (docs/plans/2026-12-18-agent-views.md, step V2): what `screenshot` and `view` answer through
// (src/mcp/view.ts). Each MCP session has a camera of its own, at first where the user's was; turning it never moves
// the user's view. Pictures come from the viewport's renderer (viewport/agentCanvas.ts).

import * as THREE from "three";
import { VIEW_NAMES, ViewRefused, type HighlightAnswer, type MoveAnswer, type PickAnswer, type PickRequest, type PictureEntity, type MoveRequest, type MoveTo, type PictureLabel, type RenderAnswer, type RenderRequest, type ViewCamera, type ViewEndpoint, type ViewName } from "../../mcp/view.js";
import { agentCanvasReady, drawModel, drawViewport, pngOf, writeLabel } from "../viewport/agentCanvas.js";
import { camera, fit, fovOf, rollOf, type OrbitCamera } from "../viewport/camera.js";
import { standardView } from "../viewport/gestures.js";
import { cameraFor, userGesture, view } from "../viewport/view.js";
import { useCompute } from "../compute.js";
import { labelledSketches, labelTable, MIN_PIXELS, pixelCandidates, sketchCandidates } from "./labels.js";
import { setAgentMarks } from "./marks.js";
import { watchChange } from "./userView.js";
import { pickRay, screenOf } from "./pick.js";
import { refsBounds, resolveRef } from "./refs.js";
import { useStore } from "../store.js";
import { selectionNow } from "./selection.js";

const DEG = 180 / Math.PI;
const PITCH_LIMIT = Math.PI / 2 - 1e-4;
/** Cameras kept at most: the oldest session's goes first. */
const MAX_CAMERAS = 32;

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
  private readonly shots = new Map<string, { camera: OrbitCamera; width: number; height: number }>();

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

  /** The camera and size of the session's last model picture: what view.pick's pixels are of. */
  shot(session: string | null): { camera: OrbitCamera; width: number; height: number } | null {
    return this.shots.get(session ?? "") ?? null;
  }

  shoot(session: string | null, camera: OrbitCamera, width: number, height: number): void {
    const k = session ?? "";
    this.shots.delete(k);
    this.shots.set(k, { camera, width, height });
    while (this.shots.size > MAX_CAMERAS) this.shots.delete(this.shots.keys().next().value!);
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
      cameras.shoot(r.session, c, r.width, r.height);
      const s = useStore.getState();
      const meshOf = (body: string) => {
        const b = s.snapshot?.bodies.find((x) => x.name === body);
        return b ? s.meshes.get(b.meshId) : undefined;
      };
      const ids = r.labels === "none" || r.labels === "sketch" ? null : r.labels;
      const { canvas, pixels } = drawModel(c, { width: r.width, height: r.height, grid: r.grid, axes: r.axes, ids, meshOf });
      let table: { labelled: PictureLabel[]; unlabelled: PictureEntity[]; more: number } = { labelled: [], unlabelled: [], more: 0 };
      const hidden: RenderAnswer["hidden"][number][] = [];
      if (r.labels !== "none") {
        const ctx = canvas.getContext("2d")!;
        const taken: { x: number; y: number; w: number; h: number }[] = [];
        const candidates = ids ? pixelCandidates(ids, pixels ?? [], s) : sketchCandidates(labelledSketches(s), screenOf(cameraFor(c, r.width, r.height), r.width, r.height), r.width, r.height);
        table = labelTable(candidates, (tag, at) => writeLabel(ctx, tag, at, taken));
        const seen = new Map((r.labels === "bodies" ? (pixels ?? []) : []).map((p) => [p.body, p.count]));
        for (const b of s.snapshot?.state.bodies ?? []) {
          if (s.hiddenBodies.has(b.name)) hidden.push({ body: b.name, why: "hidden by the user" });
          else if (r.labels === "bodies" && (seen.get(b.name) ?? 0) < MIN_PIXELS) hidden.push({ body: b.name, why: "covered" });
        }
      }
      const { labelled, unlabelled, more } = table;
      const warning = s.snapshot?.state.activeSketch ? "a sketch is open: its dimensions and constraints are drawn in viewport pictures only (source \"viewport\")" : undefined;
      return { png: await pngOf(canvas), width: r.width, height: r.height, source: "model", camera: viewCamera(c), renderer: "webgl", labelled, unlabelled, ...(more ? { more } : {}), hidden, ...(warning ? { warning } : {}) };
    },

    async pick(r: PickRequest): Promise<PickAnswer> {
      if ("rays" in r) {
        const hits = r.rays.map((ray) => pickRay(new THREE.Ray(new THREE.Vector3(...ray.origin), new THREE.Vector3(...ray.dir).normalize())));
        return { frame: "rays", hits };
      }
      let cam: THREE.Camera, width: number, height: number, at: ViewCamera;
      if (r.frame === "viewport") {
        cam = view.camera;
        ({ width, height } = view);
        at = viewCamera(camera.get());
      } else {
        const shot = cameras.shot(r.session);
        if (!shot) throw new ViewRefused("Disabled", "there is no picture of yours to pick in yet", "take a screenshot first (source \"model\"), or pick in the user's view with frame \"viewport\"");
        cam = cameraFor(shot.camera, shot.width, shot.height);
        ({ width, height } = shot);
        at = viewCamera(shot.camera);
      }
      cam.updateMatrixWorld();
      const screen = screenOf(cam, width, height);
      const hits = r.pixels.map(([x, y]) => pickRay(screen.rayAt(x, y), useStore.getState(), { screen, x, y }));
      return { frame: r.frame, hits, width, height, camera: at };
    },

    async highlight(refs: readonly unknown[] | null, note: string | null): Promise<HighlightAnswer> {
      if (refs === null) {
        setAgentMarks(null);
        return { lit: 0, missing: [] };
      }
      const s = useStore.getState();
      const kept: unknown[] = [], missing: unknown[] = [];
      let lit = 0;
      for (const ref of refs) {
        const found = resolveRef(ref, s);
        if (found.length) (kept.push(ref), (lit += found.length));
        else missing.push(ref);
      }
      if (!lit) throw new ViewRefused("UnresolvedReference", `none of the refs names anything in the design: ${JSON.stringify(refs).slice(0, 200)}`, "name bodies by name and faces, edges or corners by {step, role} from get_state, selection.get, view.pick or a picture's label table");
      setAgentMarks({ refs: kept, note });
      return { lit, missing };
    },

    async selection() {
      return selectionNow();
    },

    watch: watchChange,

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
