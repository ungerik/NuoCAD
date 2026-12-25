// Body picks into a dialog's body inputs (ui-egui dialogs.rs SelInput with BODIES): Combine's Target Body and Tool Bodies,
// Extrude's, Pipe's, Sweep's and Coil's Target Bodies, Move/Copy's and Mirror's Bodies, a pattern's Objects, Shell's Faces/Body, Split Body's
// body and tools, Compare Bodies' two. A body clicked in the view or on a browser row goes to the active input; a tool or target
// picked again comes out.

import { useStore, type Dialog, type Sel } from "../store";
import { withCompared } from "../compareBodies";
import { toggledBody } from "./bodyMotion";
import { withBody } from "./solidPattern";
import { splitBodies } from "./splitCalls";
import { splitPick } from "../viewport/splitPick";

/** Puts `body` into the open dialog's active body input; false when no dialog takes a body now. `placement` is the further
 *  place of its component it was clicked in (Pick.placement). */
export function pickBody(body: string, placement?: number): boolean {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind === "combine") {
    // The target is one body: picking it moves on to the tools, as upstream's single-pick input does.
    if (d.active === "target") s.patchDialog({ target: body, tools: d.tools.filter((t) => t !== body), active: "tools" });
    else if (body === d.target) s.say("Combine: that body is the target; a body cannot be its own tool", true);
    else s.patchDialog({ tools: d.tools.includes(body) ? d.tools.filter((t) => t !== body) : [...d.tools, body] });
    return true;
  }
  if ((d?.kind === "moveBodies" || d?.kind === "mirrorBodies") && d.active === "bodies") {
    s.patchDialog({ bodies: toggledBody(d, body) });
    return true;
  }
  if (d?.kind === "solidPattern" && d.active === "objects" && d.objects === "bodies") {
    s.patchDialog({ bodies: withBody(d, body) });
    return true;
  }
  if (d?.kind === "splitBody") return splitPick(d, { kind: "body", body }, false);
  if (d?.kind === "shell") {
    // Faces/Body holds faces to open or, for a closed hollow, a body: one takes the other's place.
    s.patchDialog({ faces: [], body: d.body === body ? null : body });
    return true;
  }
  if (d?.kind === "interference") {
    s.patchDialog({ bodies: d.bodies.includes(body) ? d.bodies.filter((b) => b !== body) : [...d.bodies, body] });
    return true;
  }
  if (d?.kind === "compareBodies") {
    const patch = placement === undefined ? withCompared(d, body) : `Compare Bodies: this is a further place of ${body}, and the dialog compares first places only; pick the first, or have an agent compare this one with inspect.compare`;
    if (typeof patch === "string") s.say(patch, true);
    else s.patchDialog(patch);
    return true;
  }
  if (d?.kind === "appearance" && !d.faces) {
    s.patchDialog({ bodies: d.bodies.includes(body) ? d.bodies.filter((b) => b !== body) : [...d.bodies, body] });
    return true;
  }
  if ((d?.kind === "extrude" || d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "coil" || d?.kind === "primitive") && d.pickTargets) {
    const targets = d.targets ?? [];
    s.patchDialog({ targets: targets.includes(body) ? targets.filter((t) => t !== body) : [...targets, body] });
    return true;
  }
  return false;
}

/** Whether the open dialog takes bodies from a click now. */
export function takesBodies(d: Dialog | null): boolean {
  return d?.kind === "combine" || ((d?.kind === "moveBodies" || d?.kind === "mirrorBodies") && d.active === "bodies") || (d?.kind === "solidPattern" && d.active === "objects" && d.objects === "bodies") || d?.kind === "interference" || d?.kind === "compareBodies" || (d?.kind === "appearance" && !d.faces) || ((d?.kind === "extrude" || d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "coil" || d?.kind === "primitive") && d.pickTargets === true);
}

/** The bodies the open dialog has picked, lit as a selection. Extrude's Target Bodies only while that input is the one
 *  being picked (dialogs.rs, upstream 0bec5dbbc6): lit the rest of the time, the whole target drew over the sketch being
 *  extruded. */
export function pickedBodies(d: Dialog | null): Sel[] {
  const names = d?.kind === "combine" ? [...(d.target ? [d.target] : []), ...d.tools] : d?.kind === "compareBodies" ? [d.a, d.b].filter((b) => b !== null) : d?.kind === "interference" || d?.kind === "moveBodies" || d?.kind === "mirrorBodies" || (d?.kind === "solidPattern" && d.objects === "bodies") ? [...d.bodies] : d?.kind === "shell" ? (d.body !== null ? [d.body] : []) : d?.kind === "splitBody" ? splitBodies(d) : (d?.kind === "extrude" || d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "coil" || d?.kind === "primitive") && d.operation !== undefined && d.operation !== "new" && d.pickTargets ? (d.targets ?? []) : [];
  return names.map((body) => ({ kind: "body", body }));
}
