// Starting commands, as ui-egui lib.rs `start()` does: a command opens its dialog, starts its sketch tool, or runs at
// once. A command the core does not implement yet says so instead. Also the keyboard map (ui-egui toolbar.rs:1376-1453,
// keymap.rs) and the enabled state the toolbar shows.

import type { Snapshot } from "../runtime/protocol";
import { BY_ID, IMPLEMENTED, label, NOT_PORTED } from "./commands";
import { useStore, type EdgePick } from "./store";
import { camera, DEFAULT_CAMERA, type OrbitCamera } from "./viewport/camera";

/** The camera before a sketch opened, restored on Finish Sketch (ui-egui dialogs.rs:3622-3624, lib.rs:1008-1022). */
let preSketchCamera: OrbitCamera | null = null;
/** A sketch tool started outside a sketch: Create Sketch runs first, then this tool (keymap.rs:114-134). */
let toolAfterSketch: string | null = null;

/** The sketch an extrude takes by default: the last finished sketch no extrude uses yet (dialogs.rs:799-806). */
export function defaultProfileSketch(snap: Snapshot): string | null {
  const used = new Set(snap.steps.filter((s) => s.command === "solid.extrude" && !s.retracted).map((s) => String(s.params["sketch"])));
  const free = snap.sketches.filter((k) => k.finished && !used.has(k.stepId) && snap.state.activeSketch !== k.stepId);
  return free.at(-1)?.stepId ?? null;
}

/** Why a command cannot start now, or null when it can. */
export function disabledReason(id: string): string | null {
  const s = useStore.getState();
  const state = s.snapshot?.state;
  if (!IMPLEMENTED.has(id)) return NOT_PORTED;
  if (!state) return "the CAD runtime is starting";
  const sketching = state.activeSketch !== null;
  switch (id) {
    case "sketch.rectangle.two_point":
      return null; // outside a sketch it starts Create Sketch first
    case "sketch.finish":
      return sketching ? null : "no sketch is being edited";
    case "solid.fillet":
      return state.bodies.length ? null : "no body to fillet yet";
    case "inspect.measure":
      return state.bodies.length ? null : "no body to measure yet";
    case "edit.undo":
      return state.head >= 0 ? null : "nothing to undo";
    default:
      return null;
  }
}

export async function start(id: string): Promise<void> {
  const s = useStore.getState();
  const why = disabledReason(id);
  if (why) {
    s.say(`${label(id)}: ${why}`, why !== NOT_PORTED);
    return;
  }
  const state = s.snapshot!.state;
  const sketching = state.activeSketch !== null;
  switch (id) {
    case "sketch.create":
      if (sketching) return s.say("Create Sketch: finish the open sketch first (Finish Sketch)", true);
      s.openDialog({ kind: "createSketch" });
      return;
    case "sketch.rectangle.two_point":
      if (!sketching) {
        toolAfterSketch = id;
        s.openDialog({ kind: "createSketch" });
        return;
      }
      if (s.dialog) s.openDialog(null);
      s.setTool({ kind: "rectangle", first: null });
      return;
    case "sketch.finish":
      await finishSketch();
      return;
    case "solid.extrude": {
      if (sketching) await finishSketch();
      const snap = useStore.getState().snapshot!;
      s.openDialog({ kind: "extrude", sketch: defaultProfileSketch(snap), distance: "10 mm", direction: "one", reverse: false });
      return;
    }
    case "solid.fillet": {
      if (sketching) await finishSketch();
      const edges = preselectedEdges();
      s.select(null);
      s.openDialog({ kind: "fillet", edges, radius: "2 mm" });
      return;
    }
    case "inspect.measure": {
      const items = s.selection.slice(-2);
      s.select(null);
      s.openDialog({ kind: "measure", items });
      return;
    }
    case "edit.undo":
      await s.mutate({ op: "undo" }, "undo");
      return;
    case "edit.redo":
      await s.mutate({ op: "redo" }, "redo");
      return;
  }
}

/** Selected edges that carry a reference become the fillet's input (dialogs.rs:740-790). */
function preselectedEdges(): EdgePick[] {
  const s = useStore.getState();
  const out: EdgePick[] = [];
  for (const sel of s.selection) {
    if (sel.kind !== "edge") continue;
    const view = s.snapshot?.bodies.find((b) => b.name === sel.body)?.edges[sel.index];
    if (view?.ref) out.push({ body: sel.body, index: sel.index, ref: view.ref, label: view.label });
  }
  return out;
}

/** Create Sketch on an origin plane: runs at once and turns the camera to face it (dialogs.rs:3245-3258, 3611-3625). */
export async function createSketchOn(plane: "XY" | "XZ" | "YZ"): Promise<void> {
  const s = useStore.getState();
  preSketchCamera = camera.get();
  const r = await s.mutate({ op: "sketch.create", params: { plane } }, `sketch on the ${plane} plane`);
  if (!r.ok) return;
  s.openDialog(null);
  s.requestLookAtSketch();
  if (toolAfterSketch === "sketch.rectangle.two_point") s.setTool({ kind: "rectangle", first: null });
  toolAfterSketch = null;
}

export async function finishSketch(): Promise<void> {
  const s = useStore.getState();
  s.setTool(null);
  const r = await s.mutate({ op: "sketch.finish", params: {} }, "finish the sketch");
  if (r.ok) {
    camera.animateTo(preSketchCamera ?? { ...DEFAULT_CAMERA, distance: camera.get().distance, target: camera.get().target });
    preSketchCamera = null;
  }
}

export function commandLabel(id: string): string {
  return BY_ID.get(id)?.label ?? id;
}
