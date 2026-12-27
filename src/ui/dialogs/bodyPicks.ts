// Body picks into a dialog's body inputs (ui-egui dialogs.rs SelInput with BODIES): Combine's Target Body and Tool Bodies,
// Extrude's, Pipe's, Sweep's and Coil's Target Bodies, Move/Copy's and Mirror's Bodies, a pattern's Objects, Shell's Faces/Body, Split Body's
// body and tools, Compare Bodies' two. A body clicked in the view or on a browser row goes to the active input; a tool or target
// picked again comes out. A step clicked in the timeline or on its browser row goes into Combine's Tool Bodies, Move/Copy's
// Bodies and the Target Bodies of Extrude, Pipe, Sweep and Coil as every body it has (stepPicks.ts).

import { useStore, type Dialog, type Sel } from "../store";
import { withCompared } from "../compareBodies";
import { bodiesOwner } from "../../log/stepOrder";
import { canHaveBodies } from "../../ops/featureBodies";
import { toggledBody } from "./bodyMotion";
import { withBody } from "./solidPattern";
import { splitBodies } from "./splitCalls";
import { splitPick } from "../viewport/splitPick";
import { stepName, type StepPick } from "./stepPicks";
import type { Snapshot } from "../../runtime/protocol";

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
  if (d?.kind === "interference" || d?.kind === "centerOfMass") {
    s.patchDialog({ bodies: d.bodies.includes(body) ? d.bodies.filter((b) => b !== body) : [...d.bodies, body] });
    return true;
  }
  if (d?.kind === "compareBodies") {
    const patch = placement === undefined ? withCompared(d, body) : `Compare Bodies: this is a further place of ${body}, and the dialog compares first places only; pick the first, or have an agent compare this one with inspect.compare`;
    if (typeof patch === "string") s.say(patch, true);
    else s.patchDialog(patch);
    return true;
  }
  if (d?.kind === "material") {
    // Opened on a component, the dialog is about its bodies: a body clicked changes nothing. Until a material is chosen the
    // one shown is the bodies', so what to use instead of a material deleted is asked again for the next one shown.
    if (d.component === null) s.patchDialog({ bodies: d.bodies.includes(body) ? d.bodies.filter((b) => b !== body) : [...d.bodies, body], ...(d.material === null ? { replace: null } : {}) });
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
  return d?.kind === "combine" || ((d?.kind === "moveBodies" || d?.kind === "mirrorBodies") && d.active === "bodies") || (d?.kind === "solidPattern" && d.active === "objects" && d.objects === "bodies") || d?.kind === "interference" || d?.kind === "compareBodies" || d?.kind === "centerOfMass" || d?.kind === "material" || (d?.kind === "appearance" && !d.faces) || ((d?.kind === "extrude" || d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "coil" || d?.kind === "primitive") && d.pickTargets === true);
}

/** The bodies the open dialog has picked, lit as a selection. Extrude's Target Bodies only while that input is the one
 *  being picked (dialogs.rs, upstream 0bec5dbbc6): lit the rest of the time, the whole target drew over the sketch being
 *  extruded. */
export function pickedBodies(d: Dialog | null): Sel[] {
  const names = d?.kind === "combine" ? [...(d.target ? [d.target] : []), ...d.tools] : d?.kind === "compareBodies" ? [d.a, d.b].filter((b) => b !== null) : d?.kind === "interference" || d?.kind === "centerOfMass" || d?.kind === "moveBodies" || d?.kind === "mirrorBodies" || (d?.kind === "solidPattern" && d.objects === "bodies") ? [...d.bodies] : d?.kind === "shell" ? (d.body !== null ? [d.body] : []) : d?.kind === "splitBody" ? splitBodies(d) : (d?.kind === "extrude" || d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "coil" || d?.kind === "primitive") && d.operation !== undefined && d.operation !== "new" && d.pickTargets ? (d.targets ?? []) : [];
  // A step's bodies of now stand for it, as V on its row shows and hides them.
  const snap = useStore.getState().snapshot, lit = d?.kind === "combine" || d?.kind === "moveBodies" || takesSteps(d) ? pickedSteps(d) : [];
  const made = snap && lit.length ? bodiesOfSteps(snap, lit).filter((b) => !(names as readonly string[]).includes(b)) : [];
  return [...names, ...made].map((body) => ({ kind: "body", body }));
}

/** The bodies the listed steps give a command: those they, or the steps they generated, made or changed, also where a later
 *  step changed them since (replay.ts withFeatureBodies; V on a step's row goes by the step that changed a body last). */
function bodiesOfSteps(snap: Snapshot, steps: readonly string[]): string[] {
  // Only what built now: `built` keeps what a step that makes nothing any more made before.
  const builds = new Set(snap.state.steps.filter((s) => s.status === "ok" && s.topology !== undefined).map((s) => s.stepId));
  const from = snap.steps.filter((s) => builds.has(s.stepId) && (steps.includes(s.stepId) || steps.includes(bodiesOwner(s) ?? ""))).map((s) => s.stepId);
  const makers = new Set(from.flatMap((id) => (snap.built?.[id] ?? []).map((b) => b.maker)));
  return snap.bodies.filter((b) => b.placement === undefined && (makers.has(b.maker) || from.includes(b.step) || from.includes(b.maker))).map((b) => b.name);
}

/** The steps in the open dialog's body field; none for a dialog that takes no steps. */
export function pickedSteps(d: Dialog | null): readonly string[] {
  return (stepsOf(d) ?? []).map((f) => f.step);
}

/** The body field's steps of a dialog that takes them; undefined when it takes none, or none was ever in it. */
export function stepsOf(d: Dialog | null): readonly StepPick[] | undefined {
  return d?.kind === "combine" || d?.kind === "moveBodies" || d?.kind === "extrude" || d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "coil" ? d.features : undefined;
}

/** Whether a step clicked now goes into the open dialog's body field. */
function takesSteps(d: Dialog | null): d is Extract<Dialog, { kind: "combine" | "moveBodies" | "extrude" | "pipe" | "sweep" | "coil" }> {
  return (d?.kind === "combine" && d.active === "tools") || (d?.kind === "moveBodies" && d.active === "bodies") || ((d?.kind === "extrude" || d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "coil") && d.pickTargets === true);
}

/** Puts a whole step into the open dialog's active body field, or takes it out again; false when no dialog takes one now.
 *  A step that has no bodies, or that comes after the step being edited, is refused (dialogs.rs pick, upstream #23780). */
export function pickStep(step: string): boolean {
  const s = useStore.getState(), d = s.dialog;
  if (!takesSteps(d) || !s.snapshot) return false;
  const steps = s.snapshot.steps, at = steps.findIndex((x) => x.stepId === step), label = stepName(s.snapshot, step);
  if (at < 0 || label === null) return false;
  const features = d.features ?? [];
  if (features.some((f) => f.step === step)) s.patchDialog({ features: features.filter((f) => f.step !== step) });
  else if (!canHaveBodies(steps[at]!.command)) s.say(`${label} makes no bodies`, true);
  else if (d.editing !== undefined && at >= steps.findIndex((x) => x.stepId === d.editing)) s.say(`${label} must come before ${stepName(s.snapshot, d.editing)} in the timeline`, true);
  else if (d.kind === "moveBodies" && d.copy) s.say("Move/Copy: a copy takes bodies, not whole steps; click the bodies to copy", true);
  else s.patchDialog({ features: [...features, { step, label }] });
  return true;
}
