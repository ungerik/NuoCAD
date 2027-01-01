// The tab's view endpoint (docs/plans/2026-12-18-agent-views.md, steps V2 and V3): what `screenshot` and `view` answer
// through (src/mcp/view.ts). Each MCP session has a camera of its own, at first where the user's was; turning it never
// moves the user's view. Pictures come from the viewport's renderer (viewport/agentCanvas.ts); picks, labels and refs
// from the view core (src/view/), which the headless endpoint shares.

import { paintPixels, paintsReady, texturesReady } from "../paints";
import { drawnApart, VIEW_NAMES, ViewRefused, type HighlightAnswer, type MoveAnswer, type PickAnswer, type PickRequest, type MoveRequest, type RenderAnswer, type RenderRequest, type ViewEndpoint } from "../../mcp/view.js";
import { agentCanvasReady, drawModel, drawViewport, pngOf, writeLabel } from "../viewport/agentCanvas.js";
import { camera } from "../viewport/camera.js";
import { userGesture, view } from "../viewport/view.js";
import { useCompute } from "../compute.js";
import { AgentCameras, destination, frameIn, orbitCamera, turned, viewCamera, type Shot } from "../../view/cameras.js";
import { labelAnswer, lightRefs, noPicture, pickPixels, pickRays, underPicks } from "../../view/answers.js";
import { marksIn, resolveRef } from "../../view/refs.js";
import { screenFor } from "../../view/project.js";
import { pictureBounds, pictureScene } from "../../view/shown.js";
import { softwarePicture } from "../../view/picture.js";
import { sectionedScene } from "../../view/section.js";
import type { PictureShown } from "../../mcp/view.js";
import type { ViewScene } from "../../view/scene.js";
import { shownSection } from "../section/shown.js";
import { agentActs } from "./events.js";
import { setAgentMarks, useAgentMarks } from "./marks.js";
import { storeAt, WAIT_MS, watchChange } from "./userView.js";
import { pushesShown, unsaved, useStore } from "../store.js";
import { runOnSelection } from "../select.js";
import { setDimensionsOnClick } from "../viewport/featureDims.js";
import { setMode } from "../viewport/selectMode.js";
import { selectionNow } from "./selection.js";
import { sceneAnswer } from "../../view/scenePayload.js";

/** The view endpoint of this tab. */
export interface TabViewOptions {
  readonly cameras?: AgentCameras;
  /** The agent moves the user's view: the app says why (agent.ts's chip). */
  readonly onShow?: (why: string) => void;
}

/** Whether the tab shows `revision` (the caller's last change) or later, waiting for it up to WAIT_MS: the tab's store
 *  catches up with an agent's session asynchronously, so a picture or a pick right after a change would otherwise see
 *  the design before it (V5). A change of the section on show moves no revision, so what the runtime pushed is waited
 *  for as well. No revision: true at once. */
async function caughtUp(revision: number | undefined): Promise<boolean> {
  return revision === undefined || ((await storeAt(revision, WAIT_MS)) !== null && (await pushesShown(WAIT_MS)));
}

/** What a picture shows of the tab's design: cut by its own planes, else as the user's view is, an open dialog's too. */
function shownScene(shown: PictureShown | undefined, lenient = false): ViewScene {
  return sectionedScene(uncutScene(shown, lenient));
}

/** The same before it is cut, for the software renderer, which cuts it itself. */
function uncutScene(shown: PictureShown | undefined, lenient = false): ViewScene {
  const s = useStore.getState();
  return pictureScene({ ...s, cut: shownSection(s) }, shown, lenient);
}

export function tabViewEndpoint(o: TabViewOptions = {}): ViewEndpoint {
  const cameras = o.cameras ?? new AgentCameras(() => camera.get());
  /** The view.highlight calls so far: one that waited for the app gives way to a newer. */
  let highlights = 0;
  return {
    async move(r: MoveRequest): Promise<MoveAnswer> {
      await caughtUp(r.revision);
      if (r.target === "agent") {
        const { camera: c, framed } = destination(cameras.get(r.session), r.to, cameras.aspect(r.session), useStore.getState(), view.bounds);
        cameras.set(r.session, c);
        return { target: "agent", camera: viewCamera(c), ...(framed ? { framed } : {}) };
      }
      if (!useCompute.getState().settings.agentMovesView) throw new ViewRefused("Disabled", "the user does not let the agent move their view (Preferences › Compute & MCP › MCP & Agent access)", "move your own camera (target \"agent\") and take a screenshot, or tell the user where to look");
      if (userGesture()) throw new ViewRefused("Busy", "the user is moving the view right now", "call again in a moment");
      const { camera: c, framed } = destination(camera.goal(), r.to, view.width / Math.max(1, view.height), useStore.getState(), view.bounds);
      camera.animateTo(c);
      o.onShow?.(r.why ?? "showing its work");
      return { target: "user", camera: viewCamera(camera.goal()), ...(framed ? { framed } : {}) };
    },

    async render(r: RenderRequest): Promise<RenderAnswer> {
      if (!agentCanvasReady()) throw new Error("the viewport is not mounted");
      const behind = !(await caughtUp(r.revision));
      const stale = behind ? `the tab did not show revision ${r.revision} within ${WAIT_MS / 1000} s: the picture may show the design before your last change` : null;
      const plain = (await texturesReady()) ? null : "the images of the imported materials are still loading: they show in plain colours";
      const late = [stale, plain].filter((w) => w !== null);
      if (r.source === "viewport") {
        const canvas = await drawViewport(Math.max(r.width, r.height));
        return { png: await pngOf(canvas), width: canvas.width, height: canvas.height, source: "viewport", camera: viewCamera(camera.get()), renderer: "webgl", labelled: [], unlabelled: [], hidden: [], ...(late.length ? { warning: late.join("; ") } : {}) };
      }
      // The cut faces of a section of the picture's own are in the mean colour of their body's images.
      if (r.shown) await paintsReady();
      const s = shownScene(r.shown);
      let c = cameras.get(r.session);
      if (r.camera) c = orbitCamera(r.camera);
      else if (r.view) c = turned(c, r.view, r.width / r.height, pictureBounds(s, r.shown, useStore.getState().meshes, view.bounds), frameIn(useStore.getState()));
      cameras.set(r.session, c);
      cameras.sized(r.session, r.width, r.height);
      cameras.shoot(r.session, c, r.width, r.height, r.shown);
      const open = s.snapshot?.state.activeSketch ? "a sketch is open: its dimensions and constraints are drawn in viewport pictures only (source \"viewport\")" : null;
      if (drawnApart(r.shown)) return softwarePicture({ ...uncutScene(r.shown), textures: paintPixels.get }, c, r, [...late, open].filter((w) => w !== null));
      const meshOf = (body: string, placement: number) => {
        const b = s.snapshot?.bodies.find((x) => x.name === body && (x.placement ?? 0) === placement);
        return b ? s.meshes.get(b.meshId) : undefined;
      };
      const ids = r.labels === "none" || r.labels === "sketch" ? null : r.labels;
      const { canvas, pixels } = drawModel(c, { width: r.width, height: r.height, grid: r.grid, axes: r.axes, ids, meshOf, transparent: r.transparent === true, shown: s, recut: r.shown?.section !== undefined });
      const ctx = canvas.getContext("2d")!;
      const taken: { x: number; y: number; w: number; h: number }[] = [];
      const { labelled, unlabelled, more, hidden } = labelAnswer(r.labels, s, pixels, screenFor(c, r.width, r.height), (tag, at) => writeLabel(ctx, tag, at, taken));
      const warning =
        [
          ...late,
          open,
        ]
          .filter((w) => w !== null)
          .join("; ") || undefined;
      return { png: await pngOf(canvas), width: r.width, height: r.height, source: "model", camera: viewCamera(c), renderer: "webgl", labelled, unlabelled, ...(more ? { more } : {}), hidden, ...(warning ? { warning } : {}) };
    },

    async pick(r: PickRequest): Promise<PickAnswer> {
      await caughtUp(r.revision);
      if ("rays" in r) {
        const drawn = shownScene(undefined);
        return { frame: "rays", hits: pickRays(r.rays, drawn, view.bounds), ...underPicks(r, null, useStore.getState(), drawn, view.bounds) };
      }
      // The user's view as it is drawn now, or the session's last picture.
      const shot: Shot | null = r.frame === "viewport" ? { camera: camera.get(), width: view.width, height: view.height } : cameras.shot(r.session);
      if (!shot) throw noPicture();
      const screen = screenFor(shot.camera, shot.width, shot.height);
      const drawn = shownScene(shot.shown, true), hits = pickPixels(r.pixels, screen, drawn, view.bounds);
      return { frame: r.frame, hits, ...underPicks(r, screen, useStore.getState(), drawn, view.bounds), width: shot.width, height: shot.height, camera: viewCamera(shot.camera) };
    },

    // The user's own selection, or the open dialog's picks. The kernel is asked by the tab itself, of the design it shows.
    async select(id, params, _edges, revision) {
      await caughtUp(revision);
      if (id === "select.dimensions_on_click") return setDimensionsOnClick(params);
      // What an agent selects is not told as a pick of the user's (events.ts).
      return id === "select.mode" || id === "select.filter" ? setMode(id, params) : agentActs(() => runOnSelection(id, params));
    },

    async highlight(refs: readonly unknown[] | null, note: string | null, revision?: number): Promise<HighlightAnswer> {
      const call = ++highlights;
      if (refs === null) {
        setAgentMarks(null);
        return { lit: 0, missing: [] };
      }
      // A replay shows earlier revisions (or another file's) until it ends: the refs are looked up in the step it shows. A
      // tab that is only behind would call what the last change made missing.
      const design = useStore.getState().snapshot?.design;
      const there = await caughtUp(revision);
      if (call !== highlights) throw new ViewRefused("Busy", "a newer view.highlight call came while this one waited for the app to show your last change", "call again if its refs are still to be lit");
      if (design !== undefined && useStore.getState().snapshot?.design !== design) throw new ViewRefused("Busy", "the app opened another design while the call waited for it to show your last change", "read the design again, then call again");
      if (!there && !useStore.getState().replay) throw new ViewRefused("Busy", `the app did not show revision ${revision}, your last change, within ${WAIT_MS / 1000} s`, "call again in a moment");
      const s = useStore.getState();
      if (s.replay && !refs.some((r) => resolveRef(r, s).length)) throw new ViewRefused("Busy", "the app plays a replay, and none of the refs names anything in the step it shows", "call again when the replay has ended");
      const { kept, lit, missing } = lightRefs(refs, s);
      setAgentMarks(marksIn(s, kept, note));
      return { lit, missing, ...(s.replay ? { replaying: true as const } : {}) };
    },

    async selection() {
      return selectionNow();
    },

    watch: watchChange,

    // The live 3D view (V11) draws the design as this tab shows it, a replay's steps too, and the marks the agent lit here.
    // A tab still behind answers the older design with its revision, which show_design compares; the view asks again.
    async scene(since, revision) {
      await caughtUp(revision);
      await paintsReady();
      const s = useStore.getState();
      return { ...sceneAnswer({ ...s, textures: paintPixels.get }, useAgentMarks.getState().marks, since, "tab", unsaved(s)), ...(s.replay ? { replaying: true as const } : {}) };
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
        ...(s.hiddenPlanes.size ? { hiddenPlanes: [...s.hiddenPlanes] } : {}),
        bodies: (s.snapshot?.state.bodies ?? []).map((b) => b.name),
      };
    },
  };
}
