// What the open dialog's inputs hold and what each may take, for whatever puts picks in (a click, a box, Select Other's
// list, a selection rule), lights them (Viewport.tsx) or reads them back (the agent's selection.get). Faces and edges are
// numbered on the bodies asked for: the preview's where it is drawn, the design's own where a rule or an agent names them.

import type { SketchView } from "../../ops/cadops";
import type { BodyView } from "../../runtime/protocol";
import { pickKey } from "../../sketch/profiles";
import { resolveRef } from "../../view/refs";
import { selKey } from "../../view/selectRules";
import { pickedBodies, stepsOf } from "../dialogs/bodyPicks";
import { picksOfDialog } from "../dialogs/datums";
import { litFaces, picksFace } from "../dialogs/facePicks";
import { litFeatures } from "../dialogs/featurePicks";
import { isPlaneDialog } from "../dialogs/planes";
import { holdsFace } from "../dialogs/splitCalls";
import { sourceSketches } from "../sketch/reference";
import { picksEdge, useStore, type AppState, type Dialog, type Sel } from "../store";
import { jointPicked } from "./jointPicks";
import { shownSketches } from "./planePick";
import { engraveSketch, extrudeSketch, pathSketchesNow } from "./Viewport";

type Of<K extends Dialog["kind"]> = Extract<Dialog, { kind: K }>;

/** The sketches whose regions the active input takes, the dialog's own first; none when it takes no region. */
export function profileSketches(d: Dialog | null): readonly SketchView[] {
  const own = (d?.kind === "extrude" && !d.pickTargets && !d.pickTo) || (d?.kind === "emboss" && !d.pickFace) ? extrudeSketch() : null;
  if (own) return [own];
  return (d?.kind === "sweep" && !d.pickTargets && !d.pickPath) || (d?.kind === "coil" && d.pickProfile) ? pathSketchesNow() : [];
}

/** The sketches whose curves the active input takes: a path, the curves of a rib or an engraving, Intersect's Geometry and
 *  a split's tool; none when it takes no curve. */
export function curveSketches(d: Dialog | null): readonly SketchView[] {
  if ((d?.kind === "pipe" && !d.pickTargets) || d?.kind === "rib") return pathSketchesNow();
  if (d?.kind === "sweep") return !d.pickTargets && d.pickPath ? pathSketchesNow().filter((k) => k.stepId !== d.sketch) : [];
  if (d?.kind === "engrave") return d.pickFace ? [] : [engraveSketch()].filter((k) => k !== null);
  if (d?.kind === "intersect") return d.bodies ? [] : sourceSketches();
  return d?.kind === "splitBody" && d.active === "tool" && !d.keepOne ? shownSketches() : [];
}

/** The list the open dialog's active input fills, by its field; null when the input holds one item. */
export function listOf(d: Dialog): string | null {
  switch (d.kind) {
    case "extrude":
    case "emboss":
      return d.kind === "extrude" && d.pickTargets ? "targets" : (d.kind === "extrude" && d.pickTo) || (d.kind === "emboss" && d.pickFace) ? null : "profiles";
    case "sweep":
    case "pipe":
      return d.pickTargets ? "targets" : d.kind === "sweep" && !d.pickPath ? "profiles" : "path";
    case "rib":
      return "path";
    case "coil":
    case "primitive":
      return d.pickTargets ? "targets" : null;
    case "engrave":
      return d.pickFace ? null : "curves";
    case "offset":
      return "curves";
    case "fillet":
      return d.type === "full_round" ? "faces" : "edges";
    case "chamfer":
      return "edges";
    case "shell":
      return "faces";
    case "combine":
      return d.active === "tools" ? "tools" : null;
    case "moveBodies":
    case "mirrorBodies":
      return d.active === "bodies" ? "bodies" : null;
    case "solidPattern":
      return d.active === "objects" ? d.objects : null;
    case "interference":
    case "centerOfMass":
      return "bodies";
    case "material":
      return d.component === null ? "bodies" : null;
    case "appearance":
      return d.faces ? "picks" : "bodies";
    case "intersect":
    case "measure":
      return "items";
    case "sketchPattern":
    case "sketchMove":
      return d.input === 0 ? "entities" : null;
    case "splitBody":
      return d.active === "more" ? (d.tools[0]?.kind === "face" ? "faces" : "bodies") : null;
    default:
      return null;
  }
}

/** The patch that empties the list `list` of `d`, the whole steps picked among its bodies with it. */
export const emptied = (d: Dialog, list: string): Partial<Dialog> => ({ [list]: [], ...(["targets", "tools", "bodies"].includes(list) && stepsOf(d) ? { features: [] } : {}) }) as Partial<Dialog>;

/** The bodies, faces, edges and construction geometry the dialog holds, as they are lit: found on `bodies` by their
 *  references (ui-egui lib.rs:1030-1038), so a picked edge stays lit on the preview's freshly meshed body. */
export function pickedOn(d: Dialog, bodies: readonly BodyView[], scene: Pick<AppState, "snapshot" | "meshes" | "hiddenBodies">): Sel[] {
  const snap = scene.snapshot;
  const facesWhere = (is: (b: BodyView, ref: BodyView["faces"][number]["ref"]) => boolean): Sel[] => bodies.flatMap((b) => b.faces.flatMap((x, index) => (is(b, x.ref) ? [{ kind: "face" as const, body: b.name, index }] : [])));
  const named = (ref: unknown): Sel[] => resolveRef(ref, scene).flatMap((f) => (f.kind === "sketch" ? [] : [f]));
  switch (d.kind) {
    case "joint":
    case "rigidGroup":
      return jointPicked(d, scene);
    case "measure":
      return [...d.items];
    case "emboss":
    case "engrave":
    case "thread": {
      // The Target Face, or a thread's, found again on its body by its reference.
      const f = d.face?.ref;
      return f ? facesWhere((_, ref) => ref?.step === f.step && ref.role === f.role) : [];
    }
    case "splitBody":
      // The faces it cuts with, and its bodies: the one split only while it is being picked, so the pieces show as they are.
      return [...pickedBodies(d).filter((x) => x.kind === "body" && (x.body !== d.body || d.active === "body")), ...facesWhere((b, ref) => Boolean(ref && holdsFace(d, b, ref)))];
    case "solidPattern": {
      const axis = d.axis?.value;
      const objects = d.objects === "faces" ? litFaces(d, snap, bodies) : d.objects === "features" ? litFeatures(d, snap, bodies) : pickedBodies(d);
      return [...(d.active === "objects" ? objects : []), ...(axis && typeof axis === "object" ? named(axis) : [])];
    }
    case "shell":
      return [...pickedBodies(d), ...litFaces(d, snap, bodies)];
    case "fillet":
      if (d.type === "full_round") return facesWhere((b, ref) => d.faces?.some((f) => picksFace(f, b.name, ref, b.maker)) ?? false);
      return edgesOn(d, bodies);
    case "chamfer":
      return edgesOn(d, bodies);
    default:
      // The face, edge or corner of each input of a construction dialog, found again on its body by its reference.
      return isPlaneDialog(d) ? picksOfDialog(d).flatMap((p) => named(p.ref)) : pickedBodies(d);
  }
}

const edgesOn = (d: Of<"fillet"> | Of<"chamfer">, bodies: readonly BodyView[]): Sel[] =>
  bodies.flatMap((b) => b.edges.flatMap((e, index) => (e.ref && d.edges.some((p) => picksEdge(p, e.ref!)) ? [{ kind: "edge" as const, body: b.name, index }] : [])));

/** What the list `list` of `d` holds, numbered on the design's own bodies. */
function listed(d: Dialog, list: string): Sel[] {
  const s = useStore.getState(), snap = s.snapshot, open = snap?.sketches.find((k) => k.stepId === snap.state.activeSketch);
  const firsts = (snap?.bodies ?? []).filter((b) => b.placement === undefined);
  const inOpen = (ids: readonly string[]): Sel[] => ids.map((id) => ({ kind: open?.points.some((p) => p.id === id) ? "skpoint" : "skcurve", id }));
  switch (list) {
    case "profiles": {
      const { sketch, profiles } = d as Of<"extrude" | "emboss" | "sweep" | "coil">;
      const k = sketch ? snap?.sketches.find((q) => q.stepId === sketch) : d.kind === "extrude" || d.kind === "emboss" ? extrudeSketch() : null, picked = new Set((profiles ?? []).map(pickKey));
      return k ? k.profiles.flatMap((p, index) => (picked.has(pickKey(p.pick)) ? [{ kind: "region" as const, sketch: k.stepId, index }] : [])) : [];
    }
    case "path":
      return (d as Of<"pipe" | "sweep" | "rib">).path.map((p) => ({ kind: "excurve", sketch: p.sketch, id: p.curve }));
    case "curves":
      return d.kind === "engrave" ? d.curves.map((id) => ({ kind: "excurve", sketch: d.sketch!, id })) : inOpen((d as Of<"offset">).curves);
    case "entities":
      return inOpen((d as Of<"sketchPattern" | "sketchMove">).entities);
    case "picks":
      return (d as Of<"appearance">).picks.map(({ body, index }) => ({ kind: "face", body, index }));
    case "items":
      if (d.kind === "intersect") {
        return d.items.flatMap(({ ref }): Sel[] => {
          const curve = ref as { readonly sketch?: unknown; readonly curve?: unknown };
          return typeof curve.sketch === "string" && typeof curve.curve === "string" ? [{ kind: "excurve", sketch: curve.sketch, id: curve.curve }] : resolveRef(ref, s).flatMap((f) => (f.kind === "sketch" ? [] : [f]));
        });
      }
      return [...(d as Of<"measure">).items];
    case "bodies":
      if (d.kind === "material" || d.kind === "appearance") return d.bodies.map((body) => ({ kind: "body", body }));
      return pickedOn(d, firsts, s).filter((x) => x.kind === "body");
    default:
      return pickedOn(d, firsts, s).filter((x) => x.kind === (list === "edges" ? "edge" : list === "faces" || list === "features" ? "face" : "body") && (d.kind !== "combine" || x.kind !== "body" || x.body !== d.target));
  }
}

/** What the open dialog's active input holds: what a selection rule starts from. */
export function heldPicks(): Sel[] {
  const d = useStore.getState().dialog, list = d && listOf(d);
  return d && list ? listed(d, list) : [];
}

/** Everything the open dialog's inputs hold, for an agent to read. */
export function dialogPicks(): Sel[] {
  const s = useStore.getState(), d = s.dialog;
  if (!d) return [];
  const active = listOf(d), lists = ["profiles", "path", "curves", "entities", "items", "picks", ...(d.kind === "material" || d.kind === "appearance" ? ["bodies"] : [])].filter((k) => k !== active && Array.isArray((d as unknown as Record<string, unknown>)[k]));
  const all = [...heldPicks(), ...lists.flatMap((k) => listed(d, k)), ...pickedOn(d, (s.snapshot?.bodies ?? []).filter((b) => b.placement === undefined), s)];
  return [...new Map(all.map((x) => [selKey(x), x])).values()];
}
