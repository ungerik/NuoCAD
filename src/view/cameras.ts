// The agent's cameras (docs/plans/2026-12-18-agent-views.md, steps V2 to V4): one per MCP session, in the view tools'
// terms (degrees and mm, fov 0 for parallel), turned to standard views and fitted to what is drawn or to entities. The
// tab and a headless runtime keep them alike; neither moves the user's view through them.

import { ViewRefused, type MoveAnswer, type MoveTo, type PictureShown, type ViewCamera, type ViewName } from "../mcp/view.js";
import { fit, fovOf, rollOf, type OrbitCamera } from "./orbit.js";
import { standardIn, type ViewFrame } from "./viewFrame.js";
import { refsBounds } from "./refs.js";
import type { Bounds, ViewScene } from "./scene.js";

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

/** Which way the design faces in its standard views (view.frame); undefined: as the world's axes say. */
export const frameIn = (s: Pick<ViewScene, "snapshot">): ViewFrame | undefined => s.snapshot?.state.viewFrame;

/** `c` turned to a standard view of `frame` and fitted to `bounds` (what is drawn), or fitted keeping its direction ("fit"). */
export function turned(c: OrbitCamera, name: ViewName, aspect: number, bounds: Bounds | null, frame?: ViewFrame): OrbitCamera {
  const to = name === "fit" ? c : standardIn(c, STANDARD[name], frame);
  return bounds ? fit(to, bounds.min, bounds.max, aspect) : to;
}

/** Where `to` takes the camera `from`, for a picture of `aspect`; refused when a fit finds none of its refs. */
export function destination(from: OrbitCamera, to: MoveTo, aspect: number, scene: ViewScene, bounds: Bounds | null): { camera: OrbitCamera; framed?: MoveAnswer["framed"] } {
  if ("view" in to) return { camera: turned(from, to.view, aspect, bounds, frameIn(scene)) };
  if ("camera" in to) return { camera: orbitCamera(to.camera) };
  if (to.fit === null) return { camera: turned(from, "fit", aspect, bounds) };
  const { box, found, missing } = refsBounds(to.fit, scene, from);
  if (!box) throw new ViewRefused("UnresolvedReference", `none of the refs names anything in the design: ${JSON.stringify(to.fit).slice(0, 200)}`, "name bodies by name and faces, edges or corners by {step, role} from get_state, selection.get or a picture's label table");
  return { camera: fit(from, box.min, box.max, aspect), framed: { found, missing } };
}

/** A picture taken: its camera and size, and what it showed differently from the design. */
export interface Shot {
  readonly camera: OrbitCamera;
  readonly width: number;
  readonly height: number;
  readonly shown?: PictureShown;
}

/** The agent cameras, one per MCP session (key "" for a caller without one), and the size of each one's last picture
 *  (a fit frames for it). A session's camera starts as `start` gives it (in the tab: the user's camera now). */
export class AgentCameras {
  constructor(private readonly start: () => OrbitCamera) {}

  private readonly cams = new Map<string, OrbitCamera>();
  private readonly sizes = new Map<string, number>();
  private readonly shots = new Map<string, Shot>();

  get(session: string | null): OrbitCamera {
    return this.cams.get(session ?? "") ?? this.start();
  }

  /** The width over the height of the session's last picture (960 × 600 before any). */
  aspect(session: string | null): number {
    return this.sizes.get(session ?? "") ?? 960 / 600;
  }

  sized(session: string | null, width: number, height: number): void {
    this.sizes.set(session ?? "", width / height);
    while (this.sizes.size > MAX_CAMERAS) this.sizes.delete(this.sizes.keys().next().value!);
  }

  /** The session's last model picture: what view.pick's pixels are of. */
  shot(session: string | null): Shot | null {
    return this.shots.get(session ?? "") ?? null;
  }

  shoot(session: string | null, camera: OrbitCamera, width: number, height: number, shown?: PictureShown): void {
    const k = session ?? "";
    this.shots.delete(k);
    this.shots.set(k, { camera, width, height, ...(shown ? { shown } : {}) });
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

