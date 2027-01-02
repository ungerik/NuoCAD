// Starting commands, as ui-egui lib.rs `start()` does: a command opens its dialog, starts its sketch tool, or runs at
// once. A command the core does not implement yet says so instead. Also the enabled state the toolbar shows.

import { newCapturePosition, newJointDialog, pickedSides } from "./dialogs/joint";
import { deleteJoints, selectedJoints, solveJoints, unlock, useJoints } from "./joints";
import type { ProfilePick } from "../sketch/profiles";
import type { SketchView } from "../ops/cadops";
import { asModel } from "../sketch/geom";
import { isDimension, ORIGIN } from "../sketch/model";
import { showsDiameter } from "../sketch/diameter";
import type { Snapshot } from "../runtime/protocol";
import { ROOT_COMPONENT, type EntityRef } from "../log/document";
import type { OccurrenceView } from "../ops/occurrences";
import { pickedBodies, pickedComponent, pickedCurves, pickedPlace, pickedPlaces, pickedRegions, sketchOfSel, withBodies } from "./picked";
import { BY_ID, IMPLEMENTED, label } from "./commands";
import { consumedSketches } from "../ops/views";
import { OUTLINE_BEFORE } from "../sketch/link";
import { unported } from "./unported";
import { applyGridChoice } from "./sketch/grid";
import { activeSketch, endTool, preselectionCall, resetToolPending, seedPicks, startTool, TOOLS, useTool, keepsLineChain, rejoinLineChain } from "./sketch/tools";
import { modelRef, referencePreselection } from "./sketch/reference";
import { alignmentPoints } from "./sketch/midpoints";
import type { MenuItem } from "./shell/Menu";
import { newPatternDialog } from "./dialogs/pattern";
import { newMoveDialog } from "./dialogs/sketchMove";
import { newCompareDialog } from "./compareBodies";
import { newCompareDesignsDialog } from "./compareDesigns";
import { DEFAULT_MATERIAL } from "../ops/materials";
import type { ComponentPropertiesResult } from "../ops/commands/component.properties";
import type { OccurrencePropertiesResult } from "../ops/commands/occurrence.properties";
import { centerText, newCenterOfMassDialog } from "./centerOfMass";
import type { Vec3 } from "../kernel/types";
import { newInterferenceDialog } from "./interference";
import { newDraft, newMaterialDialog } from "./materialDialog";
import { listed, massText, readWeights } from "./weights";
import { newHoleDialog } from "./dialogs/calls";
import { dialogComponent, pickFrames } from "./dialogs/frames";
import { coilFromWall, newCoilDialog, newThreadDialog } from "./dialogs/helixCalls";
import { newRibDialog } from "./dialogs/ribCalls";
import { primitiveOnSelection } from "./dialogs/primitiveCalls";
import { PRIMITIVES, type PrimitiveCommand } from "../ops/primitives";
import { newShellDialog, shellPreselection } from "./dialogs/shellCalls";
import { splitPreselection } from "./dialogs/splitCalls";
import { flatFace } from "./viewport/splitPick";
import { newMirrorBodies, newMoveBodies } from "./dialogs/bodyMotion";
import { selectedFaces } from "./dialogs/facePicks";
import { selectedFeatures } from "./dialogs/featurePicks";
import { newSolidPattern } from "./dialogs/solidPattern";
import { selectedSteps } from "./dialogs/stepPicks";
import { newMoveOccurrence } from "./dialogs/occurrenceMove";
import { datumPreselection, planePreselection } from "./dialogs/planePicks";
import { AUTO_COMMANDS, DATUM_COMMANDS, isAutoCommand, isDatumCommand } from "../ops/construct";
import { prefs } from "./prefs";
import { toggleConstruction } from "./sketch/lineType";
import { startSection } from "./section/actions";
import type { SelectRule } from "../view/selectNames";
import { REPLAYING, useStore, type EdgePick, type Sel } from "./store";
import { linkKey, openUpdateLinks } from "./links";
import { lookAtOpenedSketch, noteCommandView, sketchEnded } from "./viewTurns";
import { reloadOnHotUpdate } from "./hot";

/** A sketch tool started outside a sketch: Create Sketch runs first, then this tool (keymap.rs:114-134). */
let toolAfterSketch: string | null = null;
/** The last command started that has a tool or a dialog, for Shift+R (lib.rs last_command, upstream #3045). */
let repeatable: string | null = null;
/** Commands that open a dialog and Shift+R repeats (the others with UI are the sketch tools); Create Sketch opens one
 *  too but is not repeated. */
const DIALOG_COMMANDS: ReadonlySet<string> = new Set(["joint.create", "joint.rigid_group", "solid.extrude", "solid.fillet", "solid.chamfer", "solid.split_body", "solid.combine", "solid.move", "solid.mirror", "solid.pattern.rectangular", "solid.pattern.circular", "solid.emboss", "solid.engrave", "solid.pipe", "solid.sweep", "solid.coil", "solid.rib", "solid.web", ...PRIMITIVES, "solid.thread", "solid.shell", "solid.hole", "construct.plane.offset", "construct.plane.at_angle", ...AUTO_COMMANDS, ...DATUM_COMMANDS, "inspect.measure", "inspect.interference", "inspect.compare", "inspect.compare_designs", "inspect.section", "inspect.center_of_mass", "material.assign", "sketch.pattern.rectangular", "sketch.pattern.circular", "sketch.move", "sketch.offset", "sketch.intersect", "sketch.insert_svg", "sketch.insert_dxf", "canvas.insert", "canvas.decal", "appearance.assign"]);

/** A select command started from a menu, the S box or a key: a rule runs on the selection; the mode and the filters open
 *  their menu at the pointer; Show Dimensions on Click switches over. */
async function startSelect(id: string): Promise<void> {
  if (id === "select.mode" || id === "select.filter") {
    const { selectionMenuItems } = await import("./viewport/selectMode");
    const { useChoiceMenu } = await import("./shell/ChoiceMenu");
    const { pointerAt } = await import("./keys");
    useChoiceMenu.setState({ at: pointerAt(), items: selectionMenuItems().map((x) => (typeof x === "object" && "label" in x ? { ...x, stay: false } : x)) }, true);
    return;
  }
  if (id === "select.dimensions_on_click") {
    const { setDimensionsOnClick } = await import("./viewport/featureDims");
    return useStore.getState().say(setDimensionsOnClick({}).on ? "Show dimensions on click: on" : "Show dimensions on click: off");
  }
  const { selectBy } = await import("./select");
  await selectBy(id as SelectRule);
}

/** The command Shift+R repeats, or null before any tool or dialog was started. */
export function lastCommand(): string | null {
  return repeatable;
}

/** Shift+R: the last tool or dialog started, again (lib.rs repeat_last); false when none was started yet. */
export function repeatLast(): boolean {
  if (!repeatable) return false;
  void start(repeatable);
  return true;
}

// Create Sketch closed (Cancel, Esc, another command, or after its sketch was made): the tool it was opened for is
// dropped; createSketchOn takes it before closing the dialog.
useStore.subscribe((s, prev) => {
  if (prev.dialog?.kind === "createSketch" && s.dialog?.kind !== "createSketch") toolAfterSketch = null;
  // A dialog opening ends the tool (the store's openDialog), however it was opened: what the tool has pending goes with
  // it, as start() drops it, so a Dimension draft is not left drawn over Redefine Sketch Plane (opened from the
  // timeline) or a sketch pattern's Edit (patterns.ts editPatternOf), which do not go through start().
  if (s.dialog && s.dialogGen !== prev.dialogGen) resetToolPending();
});

/** The tool Create Sketch will start once its sketch exists (for tests). */
export function pendingToolAfterSketch(): string | null {
  return toolAfterSketch;
}

/** The sketch an extrude takes by default: the last finished sketch in the active component no extrude uses yet (dialogs.rs:799-806). */
export function defaultProfileSketch(snap: Snapshot): string | null {
  const active = snap.state.activeComponent ?? ROOT_COMPONENT;
  const used = consumedSketches(snap.steps);
  const free = snap.sketches.filter((k) => k.finished && !used.has(k.stepId) && snap.state.activeSketch !== k.stepId && (k.component ?? ROOT_COMPONENT) === active);
  return free.at(-1)?.stepId ?? null;
}

/** The step that links a linked component selected in the browser, or null. */
function linkedStepOf(selection: readonly Sel[]): string | null {
  const snap = useStore.getState().snapshot;
  for (const x of selection) {
    if (x.kind !== "component" || !snap) continue;
    const linked = (st: Snapshot["steps"][number]) => (st.command === "file.insert_step" || st.command === "component.insert_design") && !st.retracted && typeof st.params["link"] === "object" && st.params["link"] !== null;
    const create = snap.steps.find((s) => s.stepId === x.id && s.command === "component.create" && !s.retracted);
    const step = create?.owner ? snap.steps.find((st) => st.stepId === create.owner) : undefined;
    if (step && linked(step)) return step.stepId;
    // A component that went to a file of its own (component.extract) was there before its link.
    const own = snap.steps.find((st) => linked(st) && st.component === x.id && !snap.steps.some((g) => g.owner === st.stepId && g.command === "component.create" && g.component === x.id && !g.retracted));
    if (own) return own.stepId;
  }
  return null;
}

/** Deletes a child component with component.delete. A component an import made (a STEP file's) goes with the import, or
 *  stays in the history with it while another component builds on its bodies (decision 63 of
 *  docs/plans/2026-11-18-extensions-mesh-assemblies.md); the warning names who still uses it. */
export async function deleteComponent(id: string, label: string): Promise<void> {
  await useStore.getState().mutate({ op: "execute", id: "component.delete", params: { component: id } }, `delete ${label}`);
}

/** Include in Mass: leaves `bodies` out of the mass (body.mass), or counts them again when every one is left out. */
export async function toggleInMass(bodies: readonly string[]): Promise<void> {
  const s = useStore.getState();
  const w = await readWeights();
  if ("error" in w) return s.say(`Include in Mass: ${w.error}`, true);
  const include = bodies.every((b) => w.bodies.get(b)?.out === true);
  const names = bodies.join(", ");
  const r = await s.mutate({ op: "execute", id: "body.mass", params: { bodies: [...bodies], include } }, `${include ? "count" : "leave"} ${[...names].length <= 200 ? names : `${bodies.length} bodies`} ${include ? "in" : "out of"} the mass`);
  if (r.ok) s.say(`${listed(bodies)}: ${include ? "counted in the mass again" : "left out of the mass"}`);
}

/** What the properties of a component or a placement say of its mass: how much, where its centre is, which bodies of it are
 *  a guess or left out, and the mass a robot's file gives it instead. */
function massLine(v: { total: { mass_g: number; center_of_mass: Vec3 | null }; bodies: readonly { name: string; material: string; mass_g: number | null; mass_given?: boolean }[]; left_out: readonly string[]; physical_override?: { mass: number } }): string {
  const guessed = [...new Set(v.bodies.filter((b) => b.mass_g !== null && !b.mass_given && b.material === DEFAULT_MATERIAL).map((b) => b.name))];
  const notes = [
    ...(guessed.length ? [`no material, weighed as Default: ${listed(guessed, 3)}`] : []),
    ...(v.left_out.length ? [`left out: ${listed(v.left_out, 3)}`] : []),
    ...(v.physical_override ? [`a robot's file gives it ${v.physical_override.mass} kg`] : []),
  ];
  const center = v.total.center_of_mass ? `, center of mass ${centerText(v.total.center_of_mass)}` : "";
  return `, mass ${massText(v.total.mass_g)}${center}${notes.length ? ` (${notes.join("; ")})` : ""}`;
}

/** Reads occurrence.properties and announces the summary in the status bar. */
export async function showOccurrenceProperties(occurrence: string, path?: readonly string[]): Promise<void> {
  const s = useStore.getState();
  const r = await s.read("occurrence.properties", { occurrence, ...(path ? { path: [...path] } : {}) });
  if (!r.ok) return s.say(`Occurrence Properties: ${r.error.what}`, true);
  const v = r.value as OccurrencePropertiesResult;
  const [x, y, z] = v.placement.world.position;
  s.say(`${v.name}: at (${x!.toFixed(1)}, ${y!.toFixed(1)}, ${z!.toFixed(1)}) mm, ${v.body_count} ${v.body_count === 1 ? "body" : "bodies"}, volume ${v.total.volume_mm3.toFixed(1)} mm³, area ${v.total.area_mm2.toFixed(1)} mm²${massLine(v)}`);
}

/** Reads component.properties and announces the summary in the status bar. */
export async function showComponentProperties(id: string): Promise<void> {
  const s = useStore.getState();
  const r = await s.read("component.properties", { component: id });
  if (!r.ok) return s.say(`Component Properties: ${r.error.what}`, true);
  const v = r.value as ComponentPropertiesResult;
  s.say(`${v.name}: ${v.body_count} ${v.body_count === 1 ? "body" : "bodies"}, volume ${v.total.volume_mm3.toFixed(1)} mm³, area ${v.total.area_mm2.toFixed(1)} mm²${massLine(v)}`);
}

/** The regions an extrude without profiles takes on the sketch, by their picks: every profile of the drawn curves,
 *  except that a loop inside another is its hole (the sketch view's `material`, as replay builds the default). */
export function defaultRegions(snap: Snapshot, sketch: string | null): ProfilePick[] {
  const sk = snap.sketches.find((k) => k.stepId === sketch);
  return sk ? sk.profiles.filter((p) => p.material).map((p) => p.pick) : [];
}

/** The profiles an extrude starts with: the sketch's only profile, else none until picked (dialogs.rs default_profiles). */
export function defaultProfiles(snap: Snapshot, sketch: string | null): ProfilePick[] {
  const sk = snap.sketches.find((k) => k.stepId === sketch);
  return sk && sk.profiles.length === 1 ? [sk.profiles[0]!.pick] : [];
}

/** Whether the command, started outside a sketch, opens Create Sketch and starts once the sketch is made: the sketch
 *  tools, and a SKETCH command a key starts (keymap.rs sketch_tool_for: Offset's O, which opens its dialog then). */
function startsASketch(id: string): boolean {
  if (Object.hasOwn(TOOLS, id)) return true;
  const c = BY_ID.get(id);
  return c !== undefined && c.tab === "SKETCH" && c.panel !== "FINISH SKETCH" && c.shortcut !== null && id !== "sketch.construction";
}

/** The mesh body Convert Mesh takes (upstream's default: the selected mesh body): the one selected, else the only mesh
 *  body of the active component; null when there is none or the choice is not clear. */
function meshToConvert(): string | null {
  const s = useStore.getState();
  const meshes = (s.snapshot?.bodies ?? []).filter((b) => b.mesh);
  const picked = pickedBodies(s.selection).filter((n) => meshes.some((b) => b.name === n));
  if (picked.length) return picked.length === 1 ? picked[0]! : null;
  const comp = s.snapshot?.state.activeComponent ?? ROOT_COMPONENT;
  const here = meshes.filter((b) => (b.component ?? ROOT_COMPONENT) === comp);
  return here.length === 1 ? here[0]!.name : null;
}

/** Why a command cannot start now, or null when it can. */
export function disabledReason(id: string): string | null {
  const s = useStore.getState();
  const state = s.snapshot?.state;
  if (!IMPLEMENTED.has(id)) return unported().command;
  if (!state) return "the CAD runtime is starting";
  // A replay is view-only: Measure reads the design shown, nothing else may change it.
  if (s.replay && id !== "inspect.measure") return REPLAYING;
  const sketching = state.activeSketch !== null;
  if (startsASketch(id)) return null; // outside a sketch it starts Create Sketch first
  switch (id) {
    case "sketch.construction":
    case "sketch.pattern.rectangular":
    case "sketch.pattern.circular":
      return sketching ? null : "no sketch is being edited";
    case "sketch.finish":
    case "sketch.cancel":
    case "sketch.toggle_driven":
    case "sketch.toggle_diameter":
    case "sketch.delete":
    case "sketch.break_link":
      return sketching ? null : "no sketch is being edited";
    case "sketch.export_dxf":
      return s.snapshot?.sketches.length ? null : "there is no sketch to export";
    case "sketch.edit":
      return s.snapshot?.sketches.length ? null : "there is no sketch to edit";
    // A fillet, combine, emboss, engrave or hole may name a body, face or sketch of any component (step A2, decision 62
    // of docs/plans/2026-11-18-extensions-mesh-assemblies.md), so the design's bodies and sketches enable them. A
    // further placement of a body (step A1) is not a body of its own to combine.
    case "solid.fillet":
      return s.snapshot?.bodies.length ? null : "no body to fillet yet";
    case "solid.chamfer":
      return s.snapshot?.bodies.length ? null : "no body to chamfer yet";
    case "solid.combine":
      return (s.snapshot?.bodies.filter((b) => b.placement === undefined).length ?? 0) >= 2 ? null : "combine needs two bodies";
    case "solid.remove":
      return sketching ? "finish the open sketch first" : s.snapshot?.bodies.length ? null : "there is no body to remove";
    case "solid.move":
      return s.snapshot?.bodies.length ? null : "there is no body to move";
    case "solid.mirror":
      return s.snapshot?.bodies.length ? null : "there is no body to mirror";
    case "solid.pattern.rectangular":
    case "solid.pattern.circular":
      return s.snapshot?.bodies.length ? null : "there is no body to pattern";
    case "solid.emboss": {
      const hasSk = s.snapshot?.sketches.some((k) => k.finished) ?? false;
      return !s.snapshot?.bodies.length ? "no body to emboss yet" : hasSk || state.activeSketch ? null : "there is no finished sketch to emboss";
    }
    case "solid.engrave": {
      const hasSk = s.snapshot?.sketches.some((k) => k.finished) ?? false;
      return !s.snapshot?.bodies.length ? "no body to engrave yet" : hasSk || state.activeSketch ? null : "there is no finished sketch to engrave";
    }
    // A pipe's path and a sweep's profile and path may be sketches of any component (step A2), as an engrave's.
    case "solid.pipe":
    case "solid.sweep": {
      const hasSk = s.snapshot?.sketches.some((k) => k.finished) ?? false;
      return hasSk || state.activeSketch ? null : id === "solid.pipe" ? "there is no finished sketch with a path for the pipe" : "there is no finished sketch with a profile and a path to sweep";
    }
    case "solid.rib":
    case "solid.web": {
      const hasSk = s.snapshot?.sketches.some((k) => k.finished) ?? false;
      return hasSk || state.activeSketch ? null : `there is no finished sketch with a curve for the ${id === "solid.rib" ? "rib" : "web"}`;
    }
    case "solid.thread":
      return s.snapshot?.bodies.length ? null : "no body to thread yet";
    case "solid.shell":
      return s.snapshot?.bodies.length ? null : "no body to shell yet";
    case "solid.split_body":
      return s.snapshot?.bodies.length ? null : "there is no body to split";
    case "solid.hole":
      return s.snapshot?.bodies.length ? null : "no body to drill yet";
    case "inspect.measure":
      return state.bodies.length ? null : "no body to measure yet";
    case "inspect.interference":
      return state.bodies.length >= 2 ? null : "interference needs two bodies";
    case "inspect.section":
      return sketching ? "finish the open sketch first" : state.bodies.length ? null : "no body to section yet";
    case "inspect.compare":
      return state.bodies.length >= 2 ? null : "comparing needs two bodies";
    case "inspect.compare_designs":
      return null;
    case "material.assign":
      return state.bodies.length ? null : "there is no body to give a material yet";
    case "body.mass":
      return pickedBodies(withBodies(s.selection, s.snapshot)).length ? null : "select the bodies to count in the mass or leave out of it";
    case "inspect.center_of_mass":
      return state.bodies.length ? null : "no body to weigh yet";
    case "appearance.assign":
      return state.bodies.length ? null : "there is no body to give a look yet";
    case "file.save_mesh":
      return state.bodies.length ? null : "there is no body to save yet";
    case "file.export_step":
      return state.bodies.length ? null : "there is no body to export yet";
    case "file.insert_step":
    case "file.insert_mesh":
      return sketching ? "finish the open sketch first" : null;
    case "mesh.convert":
      return sketching ? "finish the open sketch first" : meshToConvert() ? null : "select a mesh body to convert (or have one alone in the active component)";
    case "sketch.inspect":
    case "sketch.auto_constrain":
      return sketching ? null : "no sketch is being edited";
    case "edit.undo":
      return state.head >= 0 || s.snapshot?.undoRedo?.undo ? null : "nothing to undo";
    case "sketch.redefine":
      return s.snapshot?.sketches.length ? null : "there is no sketch to redefine";
    case "sketch.intersect":
      return sketching ? null : "no sketch is being edited";
    case "canvas.edit":
    case "canvas.frame_sketch":
    case "canvas.calibrate":
    case "canvas.straighten":
    case "canvas.delete":
      return state.canvases?.length ? null : "there is no canvas yet (Insert Canvas places one)";
    case "canvas.to_sketch":
      return state.canvases?.length ? null : "there is no canvas yet (Insert Canvas places one)";
    case "component.create":
      return sketching ? "finish the open sketch first" : null;
    case "component.activate":
      return sketching ? "finish the open sketch first" : state.components?.length ? null : "there is only the root component";
    case "component.activate.parent":
      return sketching ? "finish the open sketch first" : state.activeComponent ? null : "the design is already active";
    case "component.delete":
      return sketching ? "finish the open sketch first" : state.components?.length ? null : "there are no child components to delete";
    case "component.from_bodies":
      return sketching ? "finish the open sketch first" : state.bodies.length ? null : "there is no body yet";
    case "component.move_bodies":
      return sketching ? "finish the open sketch first" : state.bodies.length && state.components?.length ? null : "need a body and another component";
    case "component.move_features":
      return sketching ? "finish the open sketch first" : state.components?.length ? null : "need another component to move features to";
    case "component.rename":
    case "component.list":
    case "component.properties":
      return null;
    case "component.links":
      return linkKey(s) ? null : "the design has no linked file (Insert STEP links the file it brings in)";
    case "component.update_links":
    case "component.relink":
    case "component.break_link":
      return sketching ? "finish the open sketch first" : linkKey(s) ? null : "the design has no linked file (Insert STEP links the file it brings in)";
    case "occurrence.properties":
      return state.occurrences?.length ? null : "there are no component placements yet";
    case "occurrence.copy":
    case "occurrence.move":
    case "occurrence.ground":
    case "occurrence.reparent":
    case "component.paste_new":
    case "component.mirror":
    case "occurrence.drag":
      return sketching ? "finish the open sketch first" : state.occurrences?.length ? null : "there are no component placements yet";
    case "joint.create":
      return sketching ? "finish the open sketch first" : state.occurrences?.length ? null : "a joint is between placed components: make one first (Create Components from Bodies, or New Component)";
    case "joint.rigid_group":
      return sketching ? "finish the open sketch first" : (state.occurrences?.length ?? 0) >= 2 ? null : "a rigid group needs two placed components";
    case "component.capture_position":
      return sketching ? "finish the open sketch first" : state.occurrences?.length ? null : "there are no component placements yet";
    case "joint.delete":
    case "joint.list":
    case "joint.solve":
      return sketching ? "finish the open sketch first" : state.joints?.length ? null : "the design has no joints yet";
    case "component.unlock":
      return sketching ? "finish the open sketch first" : state.joints?.some((j) => j.kind === "rigid") ? null : "no rigid joint holds anything";
    default:
      return null;
  }
}

export async function start(id: string): Promise<void> {
  const s = useStore.getState();
  const why = disabledReason(id);
  if (why) {
    s.say(`${label(id)}: ${why}`, why !== unported().command);
    return;
  }
  // A selection rule changes no design: the tool and its pending points stay.
  if (id.startsWith("select.")) return startSelect(id);
  const state = s.snapshot!.state;
  const sketching = state.activeSketch !== null;
  if (Object.hasOwn(TOOLS, id) || DIALOG_COMMANDS.has(id)) repeatable = id;
  // Any other command may change what the tool's pending points and picks name: they are dropped, the tool stays.
  // Undo and Redo keep a Line chain that has drawn a segment: it rejoins what is left once they land (#10016).
  const chain = (id === "edit.undo" || id === "edit.redo") && keepsLineChain();
  // Construction with no curves selected switches the drawing mode only: the shape being drawn keeps its points.
  const modeOnly = id === "sketch.construction" && !s.selection.some((x) => x.kind === "skcurve" || x.kind === "skmid");
  // The Design Properties window sits beside the tool, as beside the command dialog: a line half drawn keeps its point.
  const beside = id === "document.metadata" || id === "document.metadata.set" || id === "parameters.change";
  if (!Object.hasOwn(TOOLS, id) && !chain && !modeOnly && !beside) resetToolPending();
  if (!sketching && startsASketch(id)) {
    toolAfterSketch = id;
    s.openDialog({ kind: "createSketch" });
    return;
  }
  if (Object.hasOwn(TOOLS, id)) {
    if (s.dialog) s.openDialog(null);
    // A complete preselection applies at once (tools.rs constraint_preselection).
    const pre = preselectionCall(id, s.selection) ?? referencePreselection(id, s.selection);
    if (pre) {
      s.select(null);
      await s.mutate(pre, `${label(id)} on the selection`);
      return;
    }
    // A drawing tool starts with nothing selected, so Construction then switches the drawing mode instead of the
    // curves picked before (upstream c1aa8e43d, #17440).
    if (TOOLS[id]!.kind === "draw" && s.selection.length) s.select(null);
    // A part of what a constraint takes becomes its first picks, and the rest are clicked.
    const seed = seedPicks(id, s.selection);
    if (seed) s.select(null);
    startTool(id);
    if (seed) useTool.setState({ picks: seed });
    return;
  }
  if (isDatumCommand(id) || isAutoCommand(id)) {
    // The other construction planes, the axes and the points: what is selected goes in the inputs it fits.
    if (sketching && !(await finishSketch())) return;
    s.openDialog(datumPreselection(id, s.selection), true);
    return;
  }
  switch (id) {
    case "sketch.construction":
      // With curves selected they switch; with nothing selected the drawing mode does (sketch/lineType.ts).
      return toggleConstruction();
    case "sketch.edit": {
      // One sketch picked opens again: a sketch's row or timeline item, the sketch a selected extrude was built from, or
      // the open sketch for its own entities; none picked and one sketch in the design, that one; else a menu of the
      // sketches asks which (lib.rs start_sketch_edit, upstream ab665ee3b #9705). A selected feature built from no
      // sketch is refused rather than opening some other sketch.
      const sketches = s.snapshot!.sketches;
      const isSketch = (id: unknown): id is string => typeof id === "string" && sketches.some((k) => k.stepId === id);
      const picked = new Set<string>();
      for (const x of s.selection) {
        if (x.kind === "sketch" || x.kind === "feature") {
          const from = isSketch(x.step) ? x.step : s.snapshot!.steps.find((st) => st.stepId === x.step)?.params["sketch"];
          if (!isSketch(from)) return s.say("Edit Sketch: the selected feature is not built from a sketch (select a sketch or an extrude)", true);
          picked.add(from);
        } else if (sketchOfSel(x) !== null) picked.add(sketchOfSel(x)!);
        else if ((x.kind === "skpoint" || x.kind === "skcurve" || x.kind === "skcons" || x.kind === "skmid") && state.activeSketch) picked.add(state.activeSketch);
      }
      const { editFeature } = await import("./shell/Browser");
      const only = picked.size === 1 ? [...picked][0] : picked.size === 0 && sketches.length === 1 ? sketches[0]!.stepId : undefined;
      if (only) return editFeature(only);
      if (!sketches.length) return s.say("Edit Sketch: there is no sketch to edit", true);
      const { featureList } = await import("./shell/features");
      const names = new Map(featureList(s.snapshot!).map((f) => [f.step, f.name]));
      const choices = picked.size ? [...picked] : sketches.map((k) => k.stepId);
      const { useChoiceMenu } = await import("./shell/ChoiceMenu");
      const { pointerAt } = await import("./keys");
      useChoiceMenu.setState({ at: pointerAt(), items: [{ heading: "Edit which sketch?" }, ...choices.map((id) => ({ label: names.get(id) ?? id, icon: "sketch", run: () => void editFeature(id) }))] }, true);
      return;
    }
    case "sketch.create":
      if (sketching) return s.say("Create Sketch: finish the open sketch first (Finish Sketch)", true);
      // A construction plane selected is the plane to sketch on (dialogs.rs preselection).
      if (s.selection.length === 1 && s.selection[0]!.kind === "cplane") {
        const step = s.selection[0]!.step;
        return createSketchOn(step, s.snapshot!.planes?.find((p) => p.id === step)?.name);
      }
      s.openDialog({ kind: "createSketch" });
      return;
    case "sketch.create3d": {
      // 3D Sketch has no plane to pick (lib.rs start at b01cd951, #19426): the sketch opens at once and the view stays.
      // Upstream starts 3D Line in it; the 3D tools are step W3 of docs/plans/2026-12-18-3d-sketches.md.
      if (sketching) return s.say("3D Sketch: finish the open sketch first (Finish Sketch)", true);
      const r = await s.mutate({ op: "execute", id: "sketch.create3d", params: {} }, "a 3D sketch");
      if (r.ok) applyGridChoice(r.result.feature);
      return;
    }
    case "sketch.finish":
      await finishSketch();
      return;
    case "sketch.cancel":
      await cancelSketch();
      return;
    case "solid.extrude": {
      // Extrude goes back to the view it was clicked in, not to where the sketch's end turned it (viewTurns.ts).
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const snap = useStore.getState().snapshot!;
      const { sketch, profiles } = startProfiles(snap, s.selection);
      s.openDialog({ kind: "extrude", sketch, profiles, defaults: defaultRegions(snap, sketch), distance: "10 mm", direction: "one", reverse: false }, fromSketch(s.selection));
      return;
    }
    case "solid.fillet": {
      if (sketching && !(await finishSketch())) return;
      const edges = preselectedEdges();
      // Selected faces wait for Type's Full round, which takes them.
      const { faces } = shellPreselection(s.selection, s.snapshot?.bodies ?? []);
      s.openDialog({ kind: "fillet", edges, radius: "2 mm", ...(faces.length ? { faces } : {}) }, true);
      return;
    }
    case "solid.chamfer": {
      if (sketching && !(await finishSketch())) return;
      s.openDialog({ kind: "chamfer", edges: preselectedEdges(), size: "equal", distance: "1 mm", distance2: "1 mm", angle: "45 deg", flip: false, corner: "mitre" }, true);
      return;
    }
    case "solid.emboss": {
      // As Extrude: the last sketch no feature uses yet, its only profile picked (dialogs.rs default_profiles).
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const snap = useStore.getState().snapshot!;
      const { sketch, profiles } = startProfiles(snap, s.selection);
      s.openDialog({ kind: "emboss", sketch, profiles, defaults: defaultRegions(snap, sketch), face: null, depth: "1 mm", mode: "emboss", offsetX: "", offsetY: "", angle: "" }, fromSketch(s.selection));
      return;
    }
    case "solid.engrave": {
      // The last sketch in the active component no feature uses yet (else the last finished one there), every drawn curve, a 90° V bit 0.5 mm deep.
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const snap = useStore.getState().snapshot!;
      const active = snap.state.activeComponent ?? ROOT_COMPONENT;
      const picked = pickedCurves(s.selection, snap, true), from = picked[0]?.sketch;
      const sketch = from ?? defaultProfileSketch(snap) ?? snap.sketches.filter((k) => k.finished && (k.component ?? ROOT_COMPONENT) === active).at(-1)?.stepId ?? null;
      s.openDialog({ kind: "engrave", sketch, curves: picked.filter((p) => p.sketch === from).map((p) => p.curve), face: null, shape: "v", angle: "90 deg", tip: "", diameter: "2 mm", depth: "0.5 mm" }, picked.length > 0);
      return;
    }
    case "solid.pipe": {
      // The curves selected are its path (upstream preselects only what is selected); a 5 mm solid pipe, a new body (tool_definitions.rs:22-25).
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const path = pickedCurves(s.selection, useStore.getState().snapshot!);
      s.openDialog({ kind: "pipe", path, diameter: "5 mm", hollow: false, wall: "" }, path.length > 0);
      return;
    }
    case "solid.sweep": {
      // Only what is selected is picked, regions as the profile and curves as the path (dialogs.rs:2240: the automatic
      // profile pick is Extrude's and Revolve's); Join while the active
      // component has a body, else New Body (dialogs.rs:1809, op_auto.rs).
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const snap = useStore.getState().snapshot!;
      const comp = snap.state.activeComponent ?? ROOT_COMPONENT;
      const join = snap.bodies.some((b) => (b.component ?? ROOT_COMPONENT) === comp);
      const regions = pickedRegions(s.selection, snap), path = pickedCurves(s.selection, snap).filter((p) => p.sketch !== regions?.sketch.stepId);
      s.openDialog({ kind: "sweep", sketch: regions?.sketch.stepId ?? null, profiles: regions?.profiles ?? [], ...(regions ? { defaults: defaultRegions(snap, regions.sketch.stepId), pickPath: true } : {}), path, orientation: "perpendicular", ...(join ? { operation: "join" as const } : {}) }, regions !== null || path.length > 0);
      return;
    }
    case "solid.rib":
    case "solid.web": {
      // The curves selected, in the open sketch or of a finished one, are its Curves (upstream preselects only what is selected).
      // Not a 3D curve: walls stand along planar ones only, so a click could not take it out again.
      const snap = useStore.getState().snapshot, sketch = snap?.state.activeSketch;
      const planar = new Set(snap?.sketches.find((k) => k.stepId === sketch)?.curves.map((c) => c.id));
      const path = sketch ? s.selection.flatMap((x) => (x.kind === "skcurve" && planar.has(x.id) ? [{ sketch, curve: x.id }] : [])) : snap ? pickedCurves(s.selection, snap, true) : [];
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      s.openDialog(newRibDialog(id, { path }), !sketching && path.length > 0);
      return;
    }
    case "solid.coil": {
      // A new body unless Operation says otherwise (upstream's Coil starts at New Body); a round face selected gives the
      // axis and the diameter. A sketch no feature has used up may hold the profile, so Profile is then the input a click
      // goes to; only a region selected is picked (upstream preselects only what is selected).
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const face = s.selection.find((x) => x.kind === "face");
      const snap = useStore.getState().snapshot!;
      const body = face?.kind === "face" ? snap.bodies.find((b) => b.name === face.body) : undefined;
      const wall = face?.kind === "face" ? body?.faces[face.index]?.wall : undefined;
      const region = pickedRegions(s.selection, snap);
      const used = consumedSketches(snap.steps), drawn = snap.sketches.some((k) => k.finished && k.profiles.length > 0 && !used.has(k.stepId));
      s.openDialog(newCoilDialog({ ...(body && wall ? coilFromWall(body.name, wall, pickFrames(snap, body, dialogComponent(snap, undefined))) : {}), ...(region ? { sketch: region.sketch.stepId, profiles: region.profiles.slice(0, 1), defaults: defaultRegions(snap, region.sketch.stepId) } : {}), ...(drawn ? { pickProfile: true } : {}) }), region !== null);
      return;
    }
    case "solid.box":
    case "solid.cylinder":
    case "solid.cone":
    case "solid.sphere":
    case "solid.torus":
    case "solid.wedge": {
      // A new body at the origin, or on the flat face selected (upstream: a preselected face places it).
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const face = s.selection.find((x) => x.kind === "face");
      s.openDialog(primitiveOnSelection(id satisfies PrimitiveCommand, useStore.getState().snapshot!, s.meshes, face?.kind === "face" ? face : undefined));
      return;
    }
    case "solid.thread": {
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const face = s.selection.find((x) => x.kind === "face");
      const f = face?.kind === "face" ? useStore.getState().snapshot!.bodies.find((b) => b.name === face.body)?.faces[face.index] : undefined;
      s.openDialog(newThreadDialog(f?.wall && f.ref?.role !== undefined ? { face: { ref: { step: f.ref.step, role: f.ref.role }, label: `${f.label} (${f.ref.role})` } } : {}));
      return;
    }
    case "solid.shell": {
      if (sketching) await finishSketch();
      s.openDialog(newShellDialog(shellPreselection(s.selection, useStore.getState().snapshot!.bodies)), true);
      return;
    }
    case "solid.split_body": {
      if (sketching && !(await finishSketch())) return;
      const now = useStore.getState();
      s.openDialog(splitPreselection(s.selection, now.snapshot!, (view, index) => flatFace(now, view.meshId, index)), true);
      return;
    }
    case "solid.hole": {
      if (sketching && (noteCommandView(), !(await finishSketch()))) return;
      const snap = useStore.getState().snapshot!;
      const faceSel = s.selection.find((x) => x.kind === "face");
      if (faceSel && faceSel.kind === "face") {
        const body = snap.bodies.find((b) => b.name === faceSel.body);
        const mesh = body ? s.meshes.get(body.meshId) : undefined;
        const face = mesh?.faces[faceSel.index];
        // Pre-fill only on a planar face, using a point guaranteed to lie on the face (its center if inside a face
        // triangle, else the first triangle's centroid so annular faces with central cutouts never pick the void).
        if (mesh && face && face.count >= 3) {
          const i0 = mesh.indices[face.start]!;
          const nx = mesh.normals[i0 * 3]!, ny = mesh.normals[i0 * 3 + 1]!, nz = mesh.normals[i0 * 3 + 2]!;
          let planar = true;
          for (let k = face.start + 1; k < face.start + face.count; k++) {
            const vi = mesh.indices[k]!;
            if (nx * mesh.normals[vi * 3]! + ny * mesh.normals[vi * 3 + 1]! + nz * mesh.normals[vi * 3 + 2]! < 1 - 1e-4) {
              planar = false;
              break;
            }
          }
          if (planar) {
            const a = mesh.indices[face.start]!, b = mesh.indices[face.start + 1]!, c = mesh.indices[face.start + 2]!;
            const pos: [number, number, number] = [
              (mesh.positions[a * 3]! + mesh.positions[b * 3]! + mesh.positions[c * 3]!) / 3,
              (mesh.positions[a * 3 + 1]! + mesh.positions[b * 3 + 1]! + mesh.positions[c * 3 + 1]!) / 3,
              (mesh.positions[a * 3 + 2]! + mesh.positions[b * 3 + 2]! + mesh.positions[c * 3 + 2]!) / 3,
            ];
            const label = pos.map((v) => Number(v.toFixed(2))).join(", ");
            s.openDialog(newHoleDialog({ position: pos, positionLabel: `${faceSel.body} (${label})` }), true);
            return;
          }
        }
      }
      s.openDialog(newHoleDialog(), true);
      return;
    }
    case "document.metadata":
    case "document.metadata.set": {
      // File › Design Properties… (upstream: ui.start of document.metadata or document.metadata.set opens the window, a
      // window of its own: the command dialog and the tool stay).
      // Chosen again while it is open, it stays as it is: opening it fresh would drop what was typed in it.
      if (s.properties) return;
      const { newDesignPropertiesDialog } = await import("./designProperties");
      s.openProperties(newDesignPropertiesDialog());
      return;
    }
    case "file.export_step": {
      // File › Export STEP…: a read, so a sketch being edited stays open, as for Save as mesh.
      const { exportStep } = await import("./stepFile");
      return exportStep();
    }
    case "component.links":
    case "component.update_links":
    case "component.relink":
    case "component.break_link": {
      // File › Update Links… (decision 56): every link listed with its state, the Changed ones ticked, Relink… and Break
      // Link on each row. Relink and Break Link from the S box tick the linked component selected, if one is.
      const picked = id === "component.relink" || id === "component.break_link" ? linkedStepOf(s.selection) : null;
      return openUpdateLinks(picked ? [picked] : undefined);
    }
    case "file.insert_step": {
      // Insert STEP: the file picker at once (upstream's), then the import in a component of its own.
      const { insertStep } = await import("./stepFile");
      return insertStep();
    }
    case "parameters.change": {
      // Change Parameters (upstream toolbar.rs OpenWindow: SOLID › CONFIGURE's button, and File › Change Parameters…
      // here): the Parameters window, a window of its own beside the command dialog and the tool, as Design Properties.
      const { openParameters } = await import("./parameters");
      await openParameters();
      return;
    }
    case "file.insert_mesh": {
      // Insert Mesh: the file picker at once (upstream's), then the dialog for its unit, gap and up axis with a preview.
      const { insertMesh } = await import("./meshImport");
      return insertMesh();
    }
    case "mesh.convert": {
      // Convert Mesh from the command search (upstream gives it no toolbar place): the selected mesh body, as the
      // context menu of a mesh face converts its body.
      const body = meshToConvert();
      if (!body) return s.say("Convert Mesh: select a mesh body first", true);
      const { convertMesh } = await import("./meshPick");
      return convertMesh(body);
    }
    case "file.save_mesh": {
      // File › Save as mesh… (dialogs_save_mesh.rs): the dialog as last used, Bodies on Selected when bodies are selected.
      // An export is a read: a sketch being edited stays open (finishing it would land a log entry).
      const { newSaveMeshDialog } = await import("./meshExport");
      s.openDialog(newSaveMeshDialog());
      return;
    }
    case "solid.combine": {
      if (sketching && !(await finishSketch())) return;
      // The bodies selected fill the inputs (dialogs.rs preselection): the first is the target, the rest are tools.
      const picked = pickedBodies(s.selection);
      const [target = null, ...tools] = picked;
      const features = selectedSteps(s.selection, s.snapshot);
      s.openDialog({ kind: "combine", target, tools, ...(features.length ? { features } : {}), operation: "join", keepTools: false, active: target ? "tools" : "target" }, true);
      return;
    }
    case "sketch.pattern.rectangular":
    case "sketch.pattern.circular": {
      // What is selected becomes the pattern's entities (dialogs.rs:1-3); clicks in the sketch then fill its inputs.
      const entities = s.selection.flatMap((x) => ((x.kind === "skcurve" || x.kind === "skpoint") && x.id !== ORIGIN ? [x.id] : []));
      s.openDialog(newPatternDialog(id, entities), true);
      return;
    }
    case "sketch.move": {
      // Move/Copy Sketch Entities (sketch_modify_ui.rs start): the selection becomes its entities, and as a pick dialog
      // (dialogs.rs wants_picks) it keeps the selection for its Cancel.
      const entities = s.selection.flatMap((x) => ((x.kind === "skcurve" || x.kind === "skpoint") && x.id !== ORIGIN ? [x.id] : []));
      // In a sketch with 3D on, Z Distance shows (sketch_modify_ui.rs start: three_d, taken when the window opens).
      s.openDialog(newMoveDialog(entities, activeSketch()?.options?.three_d === true), true);
      return;
    }
    case "sketch.offset": {
      // The curves selected become its input (the dialog pattern); more are picked in the viewport.
      const curves = s.selection.flatMap((x) => (x.kind === "skcurve" ? [x.id] : []));
      s.openDialog({ kind: "offset", curves, mode: "one", distance: "2 mm", distance2: "2 mm", flip: false, chain: true }, true);
      return;
    }
    case "construct.plane.offset":
    case "construct.plane.at_angle": {
      // The plane, face or sketch selected becomes the plane, a selected edge or axis the axis (dialogs.rs take_preselection).
      if (sketching && !(await finishSketch())) return;
      s.openDialog(planePreselection(id === "construct.plane.offset" ? "offsetPlane" : "anglePlane", s.selection), true);
      return;
    }
    case "inspect.measure": {
      const items = s.selection.filter((x) => x.kind === "body" || x.kind === "face" || x.kind === "edge").slice(-2);
      s.openDialog({ kind: "measure", items }, true);
      return;
    }
    case "inspect.section":
      return startSection();
    case "appearance.assign": {
      // Appearance (dialogs_appearance.rs start): faces when only faces are selected, else the bodies selected; a click
      // in the view adds more. A look lands in no sketch: a sketch being edited is finished first, as Combine does.
      const { newAppearanceDialog } = await import("./appearanceDialog");
      if (sketching && !(await finishSketch())) return;
      const now = useStore.getState();
      s.openDialog(newAppearanceDialog(withBodies(now.selection, now.snapshot), now.snapshot?.bodies ?? [], (id) => now.meshes.get(id)), true);
      return;
    }
    case "material.assign":
    case "material.create":
    case "material.edit":
    case "material.delete":
    case "material.list":
    case "material.inspect": {
      // The bodies selected become its Bodies; a click in the view adds more. A sketch being edited is finished first.
      if (sketching && !(await finishSketch())) return;
      const d = newMaterialDialog(withBodies(useStore.getState().selection, useStore.getState().snapshot));
      s.openDialog(id === "material.create" ? { ...d, draft: newDraft() } : d, true);
      return;
    }
    case "body.mass": {
      const bodies = pickedBodies(withBodies(s.selection, s.snapshot));
      if (sketching && !(await finishSketch())) return;
      return toggleInMass(bodies);
    }
    case "inspect.center_of_mass": {
      const d = newCenterOfMassDialog(withBodies(s.selection, s.snapshot));
      s.select(null);
      s.openDialog(d);
      return;
    }
    case "inspect.interference": {
      // The bodies selected become its Bodies (upstream SelInput "Bodies (all if none)"); none checks every body.
      const bodies = pickedBodies(withBodies(s.selection, s.snapshot));
      s.select(null);
      s.openDialog(newInterferenceDialog(bodies));
      return;
    }
    case "inspect.compare": {
      // The two bodies selected, else the design's only two (upstream compare.rs pair).
      const bodies = pickedBodies(s.selection);
      s.select(null);
      s.openDialog(newCompareDialog(bodies, s.snapshot?.state.bodies.map((b) => b.name) ?? []));
      return;
    }
    case "inspect.compare_designs":
      s.select(null);
      s.openDialog(newCompareDesignsDialog(s.doc, s.snapshot?.state.revision ?? 0));
      return;
    case "sketch.intersect": {
      // Upstream start_hook: Intersect opens its dialog, the selection its first items (Bodies when a body is selected).
      const bodies = s.selection.some((x) => x.kind === "body");
      const items = s.selection.filter((x) => (bodies ? x.kind === "body" : x.kind === "edge" || x.kind === "face")).flatMap((x) => {
        const found = modelRef(x);
        return found && !("refused" in found) ? [{ ref: found.ref, label: found.label }] : [];
      });
      s.openDialog({ kind: "intersect", items, bodies, projectionLink: true }, true);
      return;
    }
    case "sketch.redefine": {
      // The selected sketch (its browser row or timeline item), else the open one, else the last (sketch_attachment_ui.rs).
      const sketches = s.snapshot!.sketches;
      const target = pickedSketch(s.selection, sketches) ?? state.activeSketch ?? sketches.at(-1)?.stepId;
      if (!target) return s.say("Redefine Sketch Plane: there is no sketch to redefine", true);
      openRedefine(target);
      return;
    }
    case "sketch.inspect":
      useStore.setState({ sketchReport: state.activeSketch });
      return;
    // Runs at once with upstream's defaults (its ribbon button opens no dialog): coincident within 0.01 mm, level within
    // 1°, then dimensions until nothing is left free.
    case "sketch.auto_constrain":
      await s.mutate({ op: "sketch.edit", command: "sketch.auto_constrain", params: {} }, "AutoConstrain: infer constraints and dimension the sketch");
      return;
    // From the S box (or the command line) these act on the selection, as their right-click items do; with nothing
    // to act on they say what to pick (upstream lib.rs start, #17189, for Toggle Driven Dimension).
    case "sketch.toggle_driven": {
      const sk = s.snapshot!.sketches.find((k) => k.stepId === state.activeSketch);
      const dims = s.selection.flatMap((x) => {
        const c = x.kind === "skcons" ? sk?.constraints.find((k) => k.id === x.id) : undefined;
        return c && isDimension(c.kind) && c.kind.kind !== "offset_distance" ? [c.id] : [];
      });
      if (!dims.length) return s.say("Select a dimension first: click one in the sketch.");
      const { toggleDrivenDimension } = await import("./viewport/Viewport");
      for (const id of dims) await toggleDrivenDimension(id);
      return;
    }
    case "sketch.toggle_diameter": {
      const sk = s.snapshot!.sketches.find((k) => k.stepId === state.activeSketch);
      const dims = s.selection.flatMap((x) => {
        const c = x.kind === "skcons" ? sk?.constraints.find((k) => k.id === x.id) : undefined;
        return sk && c && showsDiameter(asModel(sk), c) !== null ? [c.id] : [];
      });
      if (!dims.length) return s.say("Select a radius or a diameter first: a circle's or an arc's, or a distance from a construction line.");
      const { toggleDiameter } = await import("./viewport/Viewport");
      for (const id of dims) await toggleDiameter(id);
      return;
    }
    case "sketch.delete": {
      if (!s.selection.some((x) => (x.kind === "skpoint" || x.kind === "skcurve" || x.kind === "skcons") && x.id !== ORIGIN)) return s.say("Select what to delete first: sketch geometry, constraints or dimensions");
      const { deleteSketchSelection } = await import("./viewport/Viewport");
      return deleteSketchSelection();
    }
    case "sketch.break_link": {
      const sk = s.snapshot!.sketches.find((k) => k.stepId === state.activeSketch);
      const linked = s.selection.flatMap((x) => ((x.kind === "skcurve" && sk?.curves.find((c) => c.id === x.id)?.link !== undefined) || (x.kind === "skpoint" && sk?.points.find((p) => p.id === x.id)?.link !== undefined) ? [x.id] : []));
      if (!linked.length) return s.say("Select projected geometry first: what Project, Intersect or Include 3D Geometry made");
      return breakLinks(linked);
    }
    case "sketch.insert_svg":
      return openInsertSvg();
    case "sketch.insert_dxf":
      return openInsertDxf();
    case "canvas.insert":
    case "canvas.decal": {
      const { openInsertCanvas } = await import("./canvasActions");
      return openInsertCanvas(id === "canvas.decal");
    }
    // The canvas the last pick names, else the first (sketch_tools.rs:451-459); Delete takes every canvas picked.
    case "canvas.edit":
    case "canvas.calibrate":
    case "canvas.straighten":
    case "canvas.frame_sketch":
    case "canvas.to_sketch":
    case "canvas.delete": {
      const c = await import("./canvasActions");
      const v = c.targetCanvas();
      if (!v) return s.say(`${label(id)}: there is no canvas yet (Insert Canvas places one)`, true);
      if (id === "canvas.edit") return c.editCanvas(v.id);
      if (id === "canvas.frame_sketch") return c.frameCanvas(v.id);
      if (id === "canvas.to_sketch") return c.traceCanvas(v.id);
      if (id === "canvas.delete") return c.deleteCanvases(c.selectedCanvases().length ? c.selectedCanvases().map((x) => x.id) : [v.id]);
      return c.pickCanvasPoints(id, v.id);
    }
    case "sketch.export_dxf": {
      // The selected sketch (its browser row or timeline item), else the open one, else the only one (the timeline's
      // Export DXF…, context_menu.rs ui.exportDxf).
      const sketches = s.snapshot!.sketches;
      const target = pickedSketch(s.selection, sketches) ?? state.activeSketch ?? (sketches.length === 1 ? sketches[0]!.stepId : null);
      if (!target) return s.say("Save As DXF: select the sketch to save first (its row in the browser or the timeline)", true);
      const { featureList } = await import("./shell/features");
      const { exportSketchDxf } = await import("./dxfExport");
      return exportSketchDxf(target, featureList(s.snapshot!).find((f) => f.step === target)?.name ?? "sketch");
    }
    case "edit.undo":
      // The Edit Canvas card's changes have not landed: Undo drops them first (the card lands them when it closes).
      if (s.dialog?.kind === "editCanvas" && (await import("./canvasActions")).dropEditCardChanges()) return;
      await s.mutate({ op: "undo" }, "undo");
      if (chain) rejoinLineChain();
      return;
    case "edit.redo":
      await s.mutate({ op: "redo" }, "redo");
      if (chain) rejoinLineChain();
      return;
    case "component.create":
      await s.mutate({ op: "execute", id: "component.create", params: {} }, "create new component");
      return;
    case "component.activate.parent":
      await s.mutate({ op: "execute", id: "component.activate.parent", params: {} }, "activate parent component");
      return;
    case "component.activate": {
      // A placement selected is the one activated, where the component stands there.
      const place = pickedPlace(s.selection, s.snapshot!);
      const target = pickedComponent(s.selection, s.snapshot!) ?? (state.activeComponent ? ROOT_COMPONENT : state.components?.[0]?.id);
      if (!target) return s.say("Activate Component: select a component in the browser", true);
      await s.mutate({ op: "execute", id: "component.activate", params: { component: target, ...(place?.occurrence.component === target ? { occurrence: place.occurrence.id, path: place.path } : {}) } }, "activate component");
      return;
    }
    case "solid.move":
    case "solid.pattern.rectangular":
    case "solid.pattern.circular":
    case "solid.mirror": {
      if (sketching && !(await finishSketch())) return;
      // A placement selected moves as one, in its parent (upstream's Move/Copy on components).
      const place = id === "solid.move" && s.selection.length === 1 ? pickedPlace(s.selection, useStore.getState().snapshot!) : null;
      if (place) return openMoveOccurrence(place.occurrence, place.path);
      // The body a placement shows is the component's: changed by itself it changes in every place.
      if (pickedPlace(s.selection, useStore.getState().snapshot!)) {
        return s.say(id === "solid.move" ? "Move/Copy: select one placed component alone, or only bodies" : id === "solid.mirror" ? "Mirror: a placed component is mirrored from its right-click menu; select bodies to mirror those" : `${label(id)}: copies bodies, features or faces, not placed components; Copy Instance in a component's right-click menu places it again`, true);
      }
      // The bodies selected fill the input (dialogs.rs preselection), a lone body of the design by itself.
      const picked = pickedBodies(s.selection);
      const own = useStore.getState().snapshot!.bodies.filter((b) => b.placement === undefined);
      // Whole steps selected in the timeline go in too (Move/Copy only: Mirror takes bodies, a pattern the features themselves).
      const features = id === "solid.move" ? selectedSteps(s.selection, s.snapshot) : [];
      const bodies = picked.length ? picked : own.length === 1 && !features.length ? [own[0]!.name] : [];
      s.openDialog(id === "solid.move" ? { ...newMoveBodies(bodies), ...(features.length ? { features } : {}) } : id === "solid.mirror" ? newMirrorBodies(bodies) : newSolidPattern(id, bodies, selectedFaces(s.selection, own), selectedFeatures(s.selection, useStore.getState().snapshot!)), true);
      return;
    }
    case "component.delete": {
      const target = pickedComponent(s.selection, s.snapshot!) ?? state.activeComponent;
      if (!target || target === ROOT_COMPONENT) return s.say("Delete Component: select a child component first", true);
      // One place of several was picked: all of them would go.
      const place = pickedPlace(s.selection, s.snapshot!), places = state.instances?.[target]?.length ?? 0;
      if (place?.occurrence.component === target && places > 1) return s.say(`Delete Component: ${state.components?.find((c) => c.id === target)?.name ?? "it"} stands in ${places} places and all would go; press Delete to remove the placement selected, or select the component in the browser`, true);
      await deleteComponent(target, "component");
      return;
    }
    case "solid.remove": {
      // Remove (upstream's SOLID › MODIFY and the body menu): the selected bodies leave the design from here on in the
      // history; Delete of the step brings them back.
      const bodies = pickedBodies(s.selection);
      if (!bodies.length) return s.say("Remove: select one or more bodies first", true);
      await s.mutate({ op: "execute", id: "solid.remove", params: { bodies } }, `remove ${bodies.join(", ")}`);
      return;
    }
    case "component.from_bodies": {
      const picked = pickedBodies(s.selection);
      const bodies = picked.length ? picked : state.bodies.length === 1 ? [state.bodies[0]!.name] : [];
      if (!bodies.length) return s.say("Create Components from Bodies: select one or more bodies first", true);
      await s.mutate({ op: "execute", id: "component.from_bodies", params: { bodies } }, "create components from bodies");
      return;
    }
    case "component.list": {
      const r = await s.read("component.list", {});
      if (!r.ok) return s.say(`Component List: ${r.error.what}`, true);
      const list = (r.value as { components: readonly unknown[] }).components;
      s.say(`${list.length} component${list.length === 1 ? "" : "s"} in the design`);
      return;
    }
    case "component.properties": {
      const target = pickedComponent(s.selection, s.snapshot!) ?? state.activeComponent ?? ROOT_COMPONENT;
      await showComponentProperties(target);
      return;
    }
    case "component.rename":
    case "component.move_bodies":
      s.say(`${label(id)}: right-click a component or body in the browser`);
      return;
    case "component.move_features":
      s.say(`${label(id)}: right-click a sketch or feature in the browser`);
      return;
    case "occurrence.move":
    case "occurrence.ground":
    case "occurrence.copy":
    case "occurrence.properties":
    case "component.paste_new": {
      const occs = state.occurrences ?? [];
      const activeId = state.activePath?.at(-1);
      const place = pickedPlace(s.selection, s.snapshot!), preferredComp = pickedComponent(s.selection, s.snapshot!) ?? state.activeComponent;
      const o = place?.occurrence ?? occs.find((x) => x.id === activeId) ?? occs.find((x) => x.component === preferredComp) ?? occs[0];
      if (!o) return s.say(`${label(id)}: there are no component placements yet`, true);
      const activePath = place?.path ?? (state.activePath?.length && state.activePath.at(-1) === o.id ? state.activePath : undefined);
      if (id === "occurrence.move") {
        openMoveOccurrence(o, activePath);
      } else if (id === "occurrence.ground") {
        await s.mutate({ op: "execute", id: "occurrence.ground", params: { occurrence: o.id, grounded: !o.grounded } }, `${o.grounded ? "unground" : "ground"} ${o.name}`);
      } else if (id === "occurrence.copy") {
        await s.mutate({ op: "execute", id: "occurrence.copy", params: { occurrence: o.id } }, `place ${o.name} again`);
      } else if (id === "component.paste_new") {
        await s.mutate({ op: "execute", id: "component.paste_new", params: { occurrence: o.id } }, `paste a new copy of ${o.name}`);
      } else {
        await showOccurrenceProperties(o.id, activePath);
      }
      return;
    }
    case "joint.create":
      s.openDialog(newJointDialog(...pickedSides(s.selection, s.snapshot!)), true);
      return;
    case "joint.rigid_group":
      s.openDialog({ kind: "rigidGroup", parts: pickedPlaces(s.selection, s.snapshot).map((p) => p.path) }, true);
      return;
    case "joint.solve":
      return solveJoints();
    case "joint.delete": {
      const picked = selectedJoints();
      if (!picked.length) return s.say("Delete Joint: select a joint in the view or the browser first", true);
      return deleteJoints(picked);
    }
    case "joint.list": {
      const { joints } = useJoints.getState(), off = joints.filter((j) => j.state !== "holds");
      s.say(`${joints.length} joint${joints.length === 1 ? "" : "s"}${off.length ? `, of which ${off.length} ${off.length === 1 ? "does" : "do"} not hold: ${off.map((j) => j.name).join(", ")}` : ", all holding"}`);
      return;
    }
    case "component.unlock": {
      const place = pickedPlace(s.selection, s.snapshot!), component = place?.occurrence.parent ?? pickedComponent(s.selection, s.snapshot!) ?? state.activeComponent ?? ROOT_COMPONENT;
      return unlock(component, place ? { occurrences: [place.occurrence.id] } : {});
    }
    case "component.capture_position":
      s.openDialog(newCapturePosition(state.activeComponent ?? ROOT_COMPONENT, s.snapshot!));
      return;
    case "occurrence.drag":
      s.say("Drag Occurrence: press on a part that a joint leaves free and move it in the view");
      return;
    case "occurrence.reparent":
    case "component.mirror":
      s.say(`${label(id)}: right-click a placement under Placements in the browser`);
      return;
  }
}

/** The sketch and regions Extrude and Emboss start with: the regions selected, the sketch of a curve or point selected,
 *  else the last sketch no feature uses yet; a sketch's only region by itself (dialogs.rs default_profiles). */
function startProfiles(snap: Snapshot, selection: readonly Sel[]): { sketch: string | null; profiles: ProfilePick[] } {
  const regions = pickedRegions(selection, snap);
  if (regions) return { sketch: regions.sketch.stepId, profiles: regions.profiles };
  const sketch = selection.map(sketchOfSel).find((id) => id !== null) ?? defaultProfileSketch(snap);
  return { sketch, profiles: defaultProfiles(snap, sketch) };
}

/** Whether a dialog started from something of a finished sketch, which it then takes out of the selection. */
const fromSketch = (selection: readonly Sel[]): boolean => selection.some((x) => sketchOfSel(x) !== null);

/** The sketch selected: its row, its timeline item, or a part of it in the view. */
function pickedSketch(selection: readonly Sel[], sketches: readonly SketchView[]): string | undefined {
  for (const x of selection) {
    const id = x.kind === "sketch" || x.kind === "feature" ? x.step : sketchOfSel(x);
    if (id !== null && sketches.some((k) => k.stepId === id)) return id;
  }
  return undefined;
}

/** Opens Move for one placement of a component; `path`: which of its places in the world, when its parent has several. */
export function openMoveOccurrence(o: OccurrenceView, path?: readonly string[]): void {
  useStore.getState().openDialog(newMoveOccurrence(o.id, o.name, [o.transform[3]!, o.transform[7]!, o.transform[11]!], o.grounded, path && [...path]));
}

/** Selected edges that carry a reference become the fillet's or chamfer's input (dialogs.rs:740-790). */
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

/** Create Sketch on an origin plane, a construction plane (by its step id, `what` its name) or a flat face: runs at once and turns the camera to face it (dialogs.rs:3245-3258,
 *  3611-3625; a face is named by its step and role, sketch_face.rs). */
export async function createSketchOn(plane: string | { readonly face: EntityRef }, what?: string): Promise<void> {
  const s = useStore.getState();
  const gen = s.dialogGen;
  // From a right-click menu there is no dialog to close and no tool waiting: the sketch opens and the view turns to it.
  const fromDialog = s.dialog?.kind === "createSketch";
  // A face's outline comes into the sketch with it, so its edges and their middles snap (upstream sketch.create's default).
  const outline = typeof plane === "object" && prefs().auto_project;
  const r = await s.mutate({ op: "sketch.create", params: { plane, ...(outline ? { project_edges: true } : {}) } }, typeof plane === "string" && !what ? `sketch on the ${plane} plane` : `sketch on ${what ?? "a face"}`);
  // The new sketch starts with the Sketch Grid choice made last (sketch/grid.ts, upstream be9ecd4d0c).
  if (r.ok) applyGridChoice(r.result.feature);
  const opened = () => {
    const id = useStore.getState().snapshot?.state.activeSketch;
    if (id) lookAtOpenedSketch(id);
  };
  // An outline the sketch cannot hold yet (an ellipse, a spline) is left out: the warning says which, after the hint of
  // a tool that was waiting for the sketch, which would replace it.
  const leftOut = () => {
    if (r.ok && r.result.projected === null && r.result.warnings[0]) s.say(r.result.warnings[0], true);
  };
  if (r.ok && !fromDialog) return opened(), leftOut();
  // Refused: the dialog stays for another plane. Closed or opened again meanwhile: its tool was dropped with it.
  if (!r.ok || useStore.getState().dialog?.kind !== "createSketch" || useStore.getState().dialogGen !== gen) return leftOut();
  const tool = toolAfterSketch;
  s.openDialog(null);
  opened();
  // A dialog command (Offset) opens as start() opens it; a tool starts.
  if (tool) Object.hasOwn(TOOLS, tool) ? startTool(tool) : await start(tool);
  leftOut();
}

/** Opens Redefine Sketch Plane for a sketch (sketch_attachment_ui.rs panel): the Plane field takes an origin plane or a
 *  flat face picked in the view; the sketch's present plane is described until one is picked. */
export function openRedefine(sketch: string): void {
  const s = useStore.getState();
  s.select(null);
  s.openDialog({ kind: "redefine", sketch, plane: null, planeLabel: null, flip: "keep" });
}

/** Upstream Break Link from the sketch's right-click menu (context_menu.rs:1321): the links of the selected linked curves
 *  and points become normal geometry. */
export async function breakLinks(entities: readonly string[]): Promise<void> {
  if (!entities.length) return;
  await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.break_link", params: { entities: [...entities] } }, `break the link of ${entities.join(", ")}`);
}

/** The Horizontal and Vertical rows of the sketch's context menu (context_menu.rs alignment_items, upstream #34264): two or
 *  more selected points or line midpoints line up with the first in one step. A constraint glyph selected with them
 *  changes nothing. The selection stays, so the other axis can follow. */
export function alignmentMenuItems(selection: readonly { kind: string; id?: string }[]): MenuItem[] {
  const points = alignmentPoints(selection.filter((q) => q.kind !== "skcons"));
  if (!points) return [];
  const row = (mode: "horizontal" | "vertical", label: string): MenuItem => ({
    label,
    icon: "c_hv",
    run: () => void useStore.getState().mutate({ op: "sketch.edit", command: "sketch.constraint.horizontal_vertical", params: { points, mode, if_redundant: "refuse" } }, `${mode === "horizontal" ? "level" : "line up vertically"} ${points.length} points`),
  });
  return [row("horizontal", "Horizontal Constraint"), row("vertical", "Vertical Constraint"), "sep"];
}

/** Finish Sketch. Leaving a sketch, however it is left, keeps the camera where it is (upstream #4909); entering one
 *  still turns the view to face it. False when what was to follow must not: the finish was refused (the status line says
 *  why), or another client opened another design meanwhile. */
export async function finishSketch(): Promise<boolean> {
  const s = useStore.getState();
  const id = s.snapshot?.state.activeSketch;
  endTool();
  const r = await s.mutate({ op: "sketch.finish", params: {} }, "finish the sketch");
  // The view goes where Preferences › Sketch › "When a sketch ends" says (viewTurns.ts).
  if (r.ok && id) sketchEnded(id);
  // This sketch, or one it reads, follows a body as it was before a later step: what it projects changed as it was finished.
  const before = r.ok ? r.result.warnings.find((w) => w.includes(OUTLINE_BEFORE)) : undefined;
  if (before) s.say(before, true);
  const now = useStore.getState();
  return now.designs === s.designs && now.snapshot?.state.activeSketch == null;
}

/** Cancel Sketch (upstream #3838): leaves the sketch without keeping it, as one step Undo brings back. When the core
 *  refuses (the sketch was finished before, or something outside it changed since), the sketch stays open and the
 *  status line says why. */
export async function cancelSketch(): Promise<void> {
  const s = useStore.getState();
  const id = s.snapshot?.state.activeSketch;
  endTool();
  const r = await s.mutate({ op: "sketch.cancel", params: {} }, "cancel the sketch");
  if (r.ok && id) sketchEnded(id);
}

/** Two Esc presses within this many ms finish the open sketch (toolbar.rs ESCAPE_TWICE_S, 0.4 s). */
export const ESCAPE_TWICE_MS = 400;
let lastEscape: number | null = null;

/** An Esc press at `now` (keys.ts, or a field that handled it itself): true when it is the second of a quick pair. */
export function escapeTwice(now: number): boolean {
  const again = lastEscape !== null && now >= lastEscape && now - lastEscape <= ESCAPE_TWICE_MS;
  lastEscape = now;
  return again;
}

/** Any other key: the next Esc starts a new pair. */
export function otherKey(): void {
  lastEscape = null;
}

/** Upstream sketch_palette is_blank: nothing the user added (no curve, no constraint, no point but the origin). */
export function isBlankSketch(sk: SketchView): boolean {
  return !sk.curves.length && !sk.constraints.length && sk.points.every((p) => p.id === ORIGIN);
}

/** The double Esc being carried out: another pair meanwhile finds the sketch already being finished. */
let escaping: Promise<void> | null = null;

/** A quick double Esc in a sketch (toolbar.rs, upstream #3950): finishes it, or takes a blank one away (upstream is_blank:
 *  nothing in it, also when its entities were drawn and deleted again), as one retract of its sketch.create that takes
 *  its own steps along, the view staying where it is (upstream #4909) unless Preferences › Sketch › "When a sketch ends" says otherwise. An edit still queued lands first, so a sketch that
 *  just got its first entity is finished, not taken away. As upstream, a blank sketch goes whatever builds on it (an
 *  extrude of a sketch reopened by retracting its finish has no profile left either way). */
export function escapeSketch(): Promise<void> {
  escaping ??= (async () => {
    try {
      await useStore.getState().settled();
      const s = useStore.getState();
      const id = s.snapshot?.state.activeSketch;
      const sk = s.snapshot?.sketches.find((k) => k.stepId === id);
      if (!id || !sk) return;
      if (!isBlankSketch(sk)) return void (await finishSketch());
      endTool();
      const r = await s.mutate({ op: "retract", stepId: id }, "discard the blank sketch");
      if (r.ok) sketchEnded(id);
    } finally {
      escaping = null;
    }
  })();
  return escaping;
}

/** Insert SVG (upstream's file picker for "svg", then the window): asks for a drawing and opens the dialog for it, on the
 *  open sketch or, with none open, a new one on the plane the dialog picks. Cancelled: nothing changes. */
async function openInsertSvg(): Promise<void> {
  const { pickFile } = await import("./file");
  const picked = await pickFile({ description: "SVG drawing", mime: "image/svg+xml", extensions: [".svg", ".svgz"] });
  if (!picked) return;
  const { decodeSvgBytes, newInsertSvgDialog } = await import("./dialogs/insertSvg");
  let text: string;
  try {
    text = decodeSvgBytes(picked.bytes);
  } catch {
    return useStore.getState().say(`Insert SVG: ${picked.name} is not a readable SVG file (a damaged .svgz?)`, true);
  }
  useStore.getState().openDialog(newInsertSvgDialog(picked.name, text));
}

/** Insert DXF (upstream's file picker for "dxf", then the same window): an ASCII DXF's text, or a binary DXF's bytes
 *  turned into the ASCII groups they hold, so the filter can cut entities out and OK sends text. */
async function openInsertDxf(): Promise<void> {
  const { pickFile } = await import("./file");
  const picked = await pickFile({ description: "DXF drawing", mime: "image/vnd.dxf", extensions: [".dxf"] });
  if (!picked) return;
  const [{ newInsertDxfDialog }, { dxfTextFromBytes }, { DrawingError }] = await Promise.all([import("./dialogs/insertSvg"), import("../sketch/dxfRead"), import("../sketch/svg")]);
  let text: string;
  try {
    text = dxfTextFromBytes(picked.bytes);
  } catch (e) {
    if (!(e instanceof DrawingError)) throw e;
    return useStore.getState().say(`Insert DXF: ${picked.name}: ${e.message}`, true);
  }
  useStore.getState().openDialog(newInsertDxfDialog(picked.name, text));
}

// It subscribes at load: a hot update reloads the page rather than subscribing twice (hot.ts).
reloadOnHotUpdate(import.meta.hot);
