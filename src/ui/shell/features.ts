// Features as the timeline and the browser list them (ui-egui timeline.rs:40-128): upstream's timeline holds one
// Sketch feature per sketch, while NuoCAD's log holds sketch.create, the geometry ops and sketch.finish as separate
// steps, so those are folded into the sketch.create step's item. A sketch shows by its name, as upstream's rows show
// a feature's stored name (browser.rs, timeline.rs: `feature.name`): the one its sketch.create step was given (a traced
// "Canvas1 sketch", a renamed one), else Sketch<n> by its place among the sketches, as the core names it
// (cadops.ts inspectOf). References never go by this name: they hold the sketch's step id. A STEP or mesh import is one
// row too: its file.insert_step (file.insert_mesh), which generated a file.import_body (file.import_mesh) step per body
// and the component holding them, all folded into it, so Delete retracts the import as a whole (a generated step refuses an amend or a retract of its own).

import { BODY_STEPS } from "../../ops/bodySteps";
import { DATUM_COMMANDS, datumKind, isConstructCommand } from "../../ops/construct";
import type { StepStatus } from "../../ops/replay";
import type { Snapshot } from "../../runtime/protocol";
import { sketchNames } from "../../view/sketchNames";

export interface FeatureItem {
  readonly step: string;
  readonly command: string;
  readonly name: string;
  readonly icon: string;
  readonly status: StepStatus;
  readonly error?: string;
  /** Left out of what is built until it is unsuppressed (timeline.suppress); its status is then `retracted`. */
  readonly suppressed?: true;
  /** Behind the history marker: left out until the history is rolled forward; its status is then `retracted`. */
  readonly rolledBack?: true;
  /** The geometry kernel has a report of why it is not built. */
  readonly kernel?: true;
  readonly intent: string;
  readonly component?: string;
}

/** The icons of the steps that work finished bodies over (upstream's, timeline.rs). */
const BODY_STEP_ICON: Record<string, string> = { "solid.offset_face": "offset_face", "solid.transform_face": "move", "solid.replace_face": "replace_face", "face.delete": "delete_face", "solid.split_face": "split_face", "solid.vertex_chamfer": "chamfer", "body.repair": "body", "solid.scale": "scale", "solid.bounding_solid": "bounding_solid", "solid.align": "align", "solid.boundary_fill": "boundary_fill", "solid.solid_sweep": "sweep" };
/** Timeline icons by command (timeline.rs:40-115 by FeatureKind). */
const ICON: Record<string, string> = { ...BODY_STEP_ICON, ...Object.fromEntries(DATUM_COMMANDS.map((id) => [id, id === "construct.point.average" ? "c_midpoint" : id.split(".").slice(1).join("_")])), "construct.plane.offset": "plane", "construct.plane.at_angle": "plane_angle", "sketch.create": "sketch", "solid.extrude": "extrude", "solid.fillet": "fillet", "solid.chamfer": "chamfer", "solid.shell": "shell", "solid.split_body": "split_body", "solid.combine": "combine", "solid.remove": "delete", "solid.move": "move", "solid.mirror": "mirror", "solid.pattern.rectangular": "pattern_rect", "solid.pattern.circular": "pattern_circ", "solid.pattern.path": "pattern_path", "solid.emboss": "emboss", "solid.engrave": "engrave", "solid.hole": "hole", "solid.pipe": "pipe", "solid.sweep": "sweep", "solid.coil": "coil", "solid.rib": "rib", "solid.web": "web", "solid.box": "box", "solid.cylinder": "cylinder", "solid.cone": "cone", "solid.wedge": "wedge", "solid.sphere": "sphere", "solid.torus": "torus", "solid.thread": "thread", "surface.extrude": "surface_extrude", "surface.thicken": "surface_thicken", "file.import_body": "import", "file.insert_step": "import", "component.insert_design": "import", "file.import_mesh": "import", "file.insert_mesh": "import", "mesh.convert": "import", "surface.stitch": "surface_stitch", "surface.unstitch": "surface_unstitch", "surface.reverse_normal": "surface_reverse_normal", "surface.offset": "surface_offset", "surface.patch": "surface_patch", "surface.trim": "surface_trim", "surface.untrim": "surface_untrim", "surface.extend": "surface_extend", "surface.ruled": "surface_ruled", "surface.blend": "surface_blend", "surface.boundary": "surface_boundary", "surface.fillet": "surface_fillet", "surface.chamfer": "surface_fillet", "surface.fair": "surface_fair", "surface.match": "continuity", "solid.revolve": "revolve", "surface.revolve": "surface_revolve", "surface.sweep": "surface_sweep", "solid.loft": "loft", "surface.loft": "surface_loft" };
/** The icon a command's features show, if they have a row. */
export const commandIcon = (command: string | undefined): string | undefined => (command === undefined ? undefined : ICON[command]);
/** Feature names by command: upstream's type names (document.rs type_name), numbered per kind. */
const KIND: Record<string, string> = { ...Object.fromEntries([...BODY_STEPS].map(([id, k]) => [id, k.label])), ...Object.fromEntries(DATUM_COMMANDS.map((id) => [id, { plane: "Plane", axis: "Axis", point: "Point" }[datumKind(id)!]])), "construct.plane.offset": "Plane", "construct.plane.at_angle": "Plane", "sketch.create": "Sketch", "solid.extrude": "Extrude", "solid.fillet": "Fillet", "solid.chamfer": "Chamfer", "solid.shell": "Shell", "solid.split_body": "Split", "solid.combine": "Combine", "solid.remove": "Remove", "solid.move": "Move", "solid.mirror": "Mirror", "solid.pattern.rectangular": "Pattern", "solid.pattern.circular": "Pattern", "solid.pattern.path": "Pattern", "solid.emboss": "Emboss", "solid.engrave": "Engrave", "solid.hole": "Hole", "solid.pipe": "Pipe", "solid.sweep": "Sweep", "solid.coil": "Coil", "solid.rib": "Rib", "solid.web": "Web", "solid.box": "Box", "solid.cylinder": "Cylinder", "solid.cone": "Cone", "solid.wedge": "Wedge", "solid.sphere": "Sphere", "solid.torus": "Torus", "solid.thread": "Thread", "surface.extrude": "SurfaceExtrude", "surface.thicken": "Thicken", "file.import_body": "Import", "file.insert_step": "Import", "component.insert_design": "Import", "file.import_mesh": "Mesh", "file.insert_mesh": "Mesh", "mesh.convert": "MeshConvert", "surface.stitch": "Stitch", "surface.unstitch": "Unstitch", "surface.reverse_normal": "ReverseNormal", "surface.offset": "SurfaceOffset", "surface.patch": "Patch", "surface.trim": "SurfaceTrim", "surface.untrim": "SurfaceUntrim", "surface.extend": "SurfaceExtend", "surface.ruled": "RuledSurface", "surface.blend": "Blend", "surface.boundary": "Boundary", "surface.fillet": "SurfaceFillet", "surface.chamfer": "SurfaceChamfer", "surface.fair": "SurfaceFair", "surface.match": "SurfaceMatch", "solid.revolve": "Revolve", "surface.revolve": "SurfaceRevolve", "surface.sweep": "SurfaceSweep", "solid.loft": "Loft", "surface.loft": "SurfaceLoft" };

/** The browser's Features folder: the features other than sketches and construction geometry, which have their own folders
 *  (browser/features.rs, upstream #3584); the folder is shown only when there are any. */
export function featureFolder(snap: Snapshot): FeatureItem[] {
  return featureList(snap).filter((f) => f.command !== "sketch.create" && !isConstructCommand(f.command));
}

export { sketchNames };

/** A sketch's name as the browser and timeline show it, or null when it is no sketch of the snapshot. */
export function sketchName(snap: Pick<Snapshot, "steps" | "sketches">, stepId: string): string | null {
  return sketchNames(snap).get(stepId) ?? null;
}

/** The live owner steps whose row stands for the steps they generated (an import's file.insert_step): those steps are
 *  folded into it. Another extension's generated steps, its owner having no row, keep rows of their own. */
function folding(snap: Pick<Snapshot, "steps">): Set<string> {
  return new Set(snap.steps.flatMap((s) => ((!s.retracted || s.suppressed || s.rolledBack) && s.command in ICON ? [s.stepId] : [])));
}

export function featureList(snap: Snapshot): FeatureItem[] {
  const sketches = sketchNames(snap);
  const status = new Map(snap.state.steps.map((s) => [s.stepId, s]));
  const counts = new Map<string, number>();
  const out: FeatureItem[] = [];
  const rowOwners = folding(snap);
  for (const s of snap.steps) {
    if ((s.retracted && !s.suppressed && !s.rolledBack) || !(s.command in ICON) || (s.owner !== undefined && rowOwners.has(s.owner))) continue;
    const st = status.get(s.stepId);
    const kind = KIND[s.command]!;
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    // A sketch is broken when any of its own steps is: the finish carries the solve. A step with an item of its own (an
    // extrude or a surface extrude that reads the sketch) shows its status there. An import is broken when a body it
    // generated is.
    let worst: StepStatus = st?.status ?? "ok";
    let error = st?.error;
    if (s.command === "sketch.create" || s.command === "file.insert_step" || s.command === "component.insert_design" || s.command === "file.insert_mesh") {
      for (const own of snap.steps) {
        const folded = s.command === "sketch.create" ? own.params["sketch"] === s.stepId && !(own.command in ICON) : own.owner === s.stepId;
        if (!folded || own.retracted) continue;
        const o = status.get(own.stepId);
        if (o && o.status !== "ok" && o.status !== "retracted") (worst = o.status), (error = o.error);
      }
    }
    // Construction geometry shows the name its step holds (cadops.ts gives every one a name).
    const own = (isConstructCommand(s.command) || ((s.suppressed || s.rolledBack) && s.command === "sketch.create")) && typeof s.params["name"] === "string" ? s.params["name"] : undefined;
    const name = own ?? (s.command === "sketch.create" ? sketches.get(s.stepId) : undefined) ?? `${kind}${n}`;
    out.push({ step: s.stepId, command: s.command, name, icon: ICON[s.command]!, status: worst, ...(s.suppressed ? { suppressed: true as const } : {}), ...(s.rolledBack ? { rolledBack: true as const } : {}), ...(error ? { error } : {}), ...(st?.kernel ? { kernel: true as const } : {}), intent: s.intent, ...(s.component ? { component: s.component } : {}) });
  }
  return out;
}

/** The bodies the features of `steps` made, as V on their Features rows shows and hides them (context_menu.rs
 *  toggle_visibility, upstream dd4a40b25c, #31675: session.feature_bodies, a body standing for the feature that last
 *  built it, as upstream's `feature`). Sketches have their own visibility and make no body. */
export function bodiesMadeBy(snap: Pick<Snapshot, "state" | "steps">, steps: readonly string[]): string[] {
  const features = new Set(steps.filter((id) => snap.steps.some((s) => s.stepId === id && s.command !== "sketch.create" && !s.retracted)));
  // An import's row stands for the bodies its generated steps made.
  const rowOwners = folding(snap);
  for (const s of snap.steps) if (s.owner !== undefined && features.has(s.owner) && rowOwners.has(s.owner) && !s.retracted) features.add(s.stepId);
  // A split's row stands for the bodies of its further pieces, each a step without a row.
  for (const s of snap.steps) if (s.command === "solid.split_piece" && features.has(String(s.params["split"])) && !s.retracted) features.add(s.stepId);
  return snap.state.bodies.filter((b) => features.has(b.step)).map((b) => b.name);
}

