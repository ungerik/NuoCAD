// The 3D viewport (ui-egui viewport.rs, navigation.rs): an orbit camera with Z up, orthographic or in perspective (the
// view settings; a sketch is always orthographic), drawn in the chosen visual style, the "fusion" mouse
// preset (wheel zooms at the cursor, middle drag pans, right drag orbits; nav-bar modes put orbit/pan/zoom on the left
// button), hover picking and clicks that select or feed the open dialog, and the overlays: axis compass, navigation
// bar, sketch status, status chip, the sketch tool's cursor and value boxes, docked dialogs and the sketch palette.

import { facePick, toggleFace } from "../appearanceDialog";
import { ReplayOverlay } from "./ReplayOverlay";
import { recorder } from "../track";
import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { BodyView } from "../../runtime/protocol";
import { alignmentMenuItems, breakLinks, cancelSketch, createSketchOn, disabledReason, finishSketch, lastCommand, repeatLast, start } from "../actions";
import { label } from "../commands";
import { DialogDock, SketchPalette } from "../dialogs/Dialogs";
import { dialogComponent, pickFrames } from "../dialogs/frames";
import { coilFromWall, threadClick } from "../dialogs/helixCalls";
import { facePlane, onMesh, placedOn } from "../dialogs/primitiveCalls";
import { faceMadeSince, picksFace, toggledFace } from "../dialogs/facePicks";
import { featureOfFace, pickFeature, takesFeatures } from "../dialogs/featurePicks";
import { shellFacePick } from "../dialogs/shellCalls";
import { cutBodies, sectionedScene } from "../../view/section";
import { cutDesign, shownSection } from "../section/shown";
import { pickSectionBase, rememberPlace, SECTION_PICKS } from "../section/picks";
import { sectionViewItem } from "../section/actions";
import { SectionHandles } from "../section/SectionHandles";
import { SectionStatus } from "../section/SectionStatus";
import { SectionCaps } from "./SectionCaps";
import { SketchReportWindow } from "../dialogs/SketchReport";
import { DesignPropertiesWindow } from "../dialogs/DesignPropertiesDialog";
import { AskWindow } from "../dialogs/AskWindow";
import { ParametersWindow } from "../dialogs/ParametersDialog";
import { DemosLink } from "../dialogs/DemosWindow";
import { DemoBanner } from "./DemoBanner";
import { Menu, type MenuItem } from "../shell/Menu";
import type { SketchView } from "../../ops/cadops";
import { pickKey } from "../../sketch/profiles";
import { featureCurves } from "../../sketch/link";
import { ORIGIN } from "../../sketch/model";
import { showsDiameter } from "../../sketch/diameter";
import { lookAtSketch } from "./lookAtSketch.js";
import { asModel, pickSketch, profileAt } from "../../sketch/geom";
import { isWireId, wireBounds } from "../sketch/wires";
import { pathCurveAt, pathDialogSketches, sweepRegionAt, usedUpSketches } from "../dialogs/pathPicks";
import { gridShownIn } from "../sketch/grid";
import { SketchOverlay, sketchSelAt, startDimensionEdit, switchDimensionEdit } from "../sketch/SketchOverlay";
import { editPatternOf, patternDialogPicks, patternOfEntity } from "../sketch/patterns";
import { sketchMoveClick, sketchMoveHover } from "../sketch/moveDialog";
import { moveDialogPicks } from "../dialogs/sketchMove";
import { ToolOverlay, ToolPreview } from "../sketch/ToolOverlay";
import { DragSnapOverlay } from "../sketch/DragSnapOverlay";
import { ExtrudeArrow } from "./ExtrudeArrow";
import { EmbossHandles } from "./EmbossHandles";
import { SketchMoveHandles } from "./SketchMoveHandles";
import { InsertSvgGhost } from "./InsertSvgGhost";
import { CanvasImages } from "./CanvasImages";
import { PaintImages } from "../paints";
import { CanvasPointsOverlay } from "./CanvasPointsOverlay";
import { TraceRegionOverlay } from "./TraceRegionOverlay";
import { canvasAt, canvasDragCancel, canvasDragging, canvasDragMove, canvasDragPress, canvasDragRelease, canvasInFront, canvasPointsClick, canvasPointsMove } from "./canvasPick";
import { canvasById, canvasMenuItems, placeCanvas } from "../canvasActions";
import { rayOnPlane } from "../canvases";
import { DECAL_HINT, PLACE_HINT, placeOnFace, placeOnPlane, placeOnSketch, useCanvasPlacement, type PlacementTarget } from "../dialogs/canvas";
import type { Vec3 } from "../../kernel/types";
import { extrudeDialogSketch } from "../dialogs/extrudeArrow";
import { choosesPlane as dialogChoosesPlane, dialogAccepts, dialogTakes } from "../dialogs/planePicks";
import { pickedCurves } from "../dialogs/datums";
import { isPlaneDialog } from "../dialogs/planes";
import type { PlaneView } from "../../ops/cadops";
import { axisSpan, shownDatums } from "../../view/datums";
import { planeQuad, planesInScene, shownPlanes } from "../../view/planes";
import { ConstructionLines } from "./ConstructionLines";
import { ConstructionPlanes } from "./ConstructionPlanes";
import { mirrorPlanePick, planeDialogClick, planeDialogHover, takePlanePick } from "./planePick";
import { choosesPiece, splitAccepts, splitDialogClick, splitDialogHover, splitPick } from "./splitPick";
import { cutFaceItems, datumMenuItems } from "../planeActions";
import { editFeature } from "../shell/Browser";
import { ReferenceOverlay } from "../sketch/ReferenceOverlay";
import { modelRef, pickedModel, referenceAt } from "../sketch/reference";
import { IdleReadout } from "../sketch/IdleReadout";
import { facedSketch } from "../viewTurns";
import { trackLeave, trackPointer, TrackingOverlay } from "../sketch/TrackingOverlay";
import { curveChain } from "../sketch/chains";
import { useIdlePointer } from "../sketch/readout";
import { glyphDeletion } from "../sketch/annotate";
import { activeSketch, projector, toolClick, toolEscape, toolMove, toolPress, toSketch, trimDragCancel, trimDragTo, useTool } from "../sketch/tools";
import { dragCancel, dragMove, dragPress, dragRelease } from "../sketch/drag";
import { onDesignLeft, picksEdge, sameSel, useStore, type AppState, type Dialog, type EdgePick, type PathPick, type Sel } from "../store";
import { useStorageDialog } from "../dialogs/storageState";
import { back, camera, fit, HOME, originSize, pan, zoomAt, type V3 } from "./camera";
import { arcballStep, OrbitDrag, orbitDragTurn, orbitFlip, orbitStep, pressKind, type PressFacts } from "./navigation";
import { Compass } from "./Compass";
import { designHome } from "./designViews";
import { emptySpaceItems } from "./menus";
import { wheelAction } from "./gestures";
import { feedWheelHint, sampleOf } from "./wheelHint";
import { WheelHintNotice } from "./WheelHintNotice";
import { LinksNotice } from "./LinksNotice";
import { jointAccepts, takeJointPick } from "./jointPicks";
import { JointsNotice, JointSymbols } from "./JointSymbols";
import { Carried, partDragCancel, partDragging, partDragMove, partDragPress, partDragRelease } from "./partDrag";
import { setLineResolution } from "./lines";
import { sketchOfSel } from "../picked";
import { AgentViewHost } from "./agentCanvas";
import { AgentAsk } from "./AgentAsk";
import { AgentMarks3D, AgentNote } from "./AgentMarks";
import { clearAgentMarks } from "../agent/marks";
import { NavBar, useNavMode, type StickyMode } from "./NavBar";
import { hoverLit } from "./hover";
import { boxCancel, boxMove, boxPress, boxRelease, ownPress, useBox } from "./boxSelect";
import { modelKinds, objectOf, shownAs } from "./selectMode";
import { selectMenuItems } from "./selectMenu";
import { FeatureDimsOverlay } from "./FeatureDimsOverlay";
import { editDimensionsItem, showFeatureDims } from "./featureDims";
import { shownPartOver } from "./shownPick";
import { drawnIn, occurrenceAt, placeLabel } from "../../view/places";
import { stillSelected } from "../../view/selection";
import { occurrenceMenuItems, sketchPartMenuItems } from "../shell/itemMenus";
import { cycleClick, holdCancel, holdPress, noteClick, openSelectOther, useSelectOther } from "./selectOther";
import { BoxOverlay, CornerMarks, SelectOther } from "./SelectOverlay";
import { pickedOn } from "./dialogPicks";
import { takeCurve, takeRegion, takeSketch } from "./take";
import { flatFaceNormal, pickAt, sectionPlaneAt, type Pick, type PickInput } from "./pick";
import { Body, CameraAnimator, EdgeHighlight, FaceHover, Grid, Origin, Sketch, ThroughFaces, type SketchLit } from "./scene";
import { previewLooks, type BodyLook } from "./previewLook";
import { minZoomDistance, onPlane, rayAt, syncCamera, toScreen, view } from "./view";
import { drawnCamera, useViewSettings } from "./viewSettings";
import { prefs } from "../prefs";
import type { MirrorBodiesState, MoveBodiesState } from "../dialogs/bodyMotion";
import { picksLine } from "../dialogs/solidPattern";
import { pickBody, takesBodies } from "../dialogs/bodyPicks";
import { EvidenceOverlay } from "./EvidenceOverlay";
import { convertMesh, meshFaceRefusal } from "../meshPick";
import { SHOW_UNPORTED, unported } from "../unported";

/** Hands react-three-fiber's invalidate to the camera controller and keeps the three.js camera in sync: the view settings
 *  decide the projection (an open sketch draws orthographic), and react-three-fiber draws with the camera that gives. */
function Sync() {
  const invalidate = useThree((s) => s.invalidate);
  const set = useThree((s) => s.set);
  const get = useThree((s) => s.get);
  useEffect(() => {
    const apply = () => {
      syncCamera(camera.get());
      if (get().camera !== view.camera) set({ camera: view.camera });
      invalidate();
    };
    const sketchOpen = () => useStore.getState().snapshot?.state.activeSketch != null;
    const offCamera = camera.subscribe(apply);
    camera.setProjection((c) => drawnCamera(c, useViewSettings.getState(), sketchOpen(), minZoomDistance()));
    const offSettings = useViewSettings.subscribe(() => camera.reproject());
    const offSketch = useStore.subscribe((n, p) => void (n.snapshot?.state.activeSketch !== p.snapshot?.state.activeSketch && camera.reproject()));
    return () => {
      offCamera();
      offSettings();
      offSketch();
      camera.setProjection((c) => c);
    };
  }, [invalidate, set, get]);
  return null;
}

/** Insert SVG with no sketch open takes the plane of the sketch it makes, as Create Sketch does. */
function insertChoosesPlane(): boolean {
  const s = useStore.getState();
  return s.dialog?.kind === "insertSvg" && !s.snapshot?.state.activeSketch;
}

/** Insert Canvas waits for the click that places its image: on a body face or an origin plane, whichever is nearer
 *  (upstream's hits, nearest first: no x-ray planes), else the open sketch's plane. */
function canvasChoosesPlane(): boolean {
  return useStore.getState().dialog?.kind === "insertCanvas";
}

/** Where a click at (x, y) would place Insert Canvas's image (sketch_tools.rs, the canvas.insert click) and what the
 *  pointer lights: the body face or origin plane under it, else the open sketch's plane; null over empty space with no
 *  sketch open. A decal (the Decal tool, the canvas.decal click) goes on a body face alone. */
function canvasPlacementAt(x: number, y: number): { target: PlacementTarget | null; hover: Sel | null } {
  const s = useStore.getState();
  const decal = s.dialog?.kind === "insertCanvas" && s.dialog.decal === true;
  const input = pickInput();
  const p = input ? pickAt(x, y, input) : null;
  const r = rayAt(x, y);
  const ray: Vec3 = [r.direction.x, r.direction.y, r.direction.z];
  if (p?.sel.kind === "face") {
    const sel = p.sel;
    const body = s.snapshot?.bodies.find((b) => b.name === sel.body);
    const mesh = body ? s.meshes.get(body.meshId) : undefined;
    const face = faceRef(sel.body, sel.index);
    return { target: placeOnFace(face?.ref ?? null, face?.label ?? "", mesh ? flatFaceNormal(mesh, sel.index) : null, [p.point.x, p.point.y, p.point.z]), hover: sel };
  }
  // A decal goes on a face alone: the planes are not picked, and empty space places nothing (upstream's tool).
  if (decal) return { target: null, hover: null };
  if (p?.sel.kind === "plane") return { target: placeOnPlane(p.sel.name, [p.point.x, p.point.y, p.point.z], ray), hover: p.sel };
  const sk = activeSketch();
  const on = sk ? rayOnPlane({ origin: [r.origin.x, r.origin.y, r.origin.z], direction: ray }, sk.frame) : null;
  return { target: sk && on && on.t >= 0 ? placeOnSketch(sk.frame, on.at) : null, hover: null };
}

/** A dialog of a construction plane, axis or point waiting for a plane: it shows the origin planes, as Create Sketch. */
function planeDialogChoosesPlane(d: Dialog | null): boolean {
  return isPlaneDialog(d) && dialogChoosesPlane(d);
}

/** A dialog waits for a plane, origin or construction: planes are drawn and picked through the bodies (upstream
 *  picking_plane). */
function waitsForPlane(s: AppState): boolean {
  const d = s.dialog;
  return d?.kind === "createSketch" || d?.kind === "redefine" || d?.kind === "section" || (d?.kind === "insertSvg" && !s.snapshot?.state.activeSketch) || planeDialogChoosesPlane(d) || (d?.kind === "splitBody" && d.active === "tool" && !choosesPiece(d));
}

/** A construction plane picked for a sketch: as the command takes it (its step id), and its name. */
function builtPlane(sel: Sel | undefined): { plane: string; planeLabel: string } | null {
  if (sel?.kind !== "cplane") return null;
  return { plane: sel.step, planeLabel: useStore.getState().snapshot?.planes?.find((p) => p.id === sel.step)?.name ?? "a construction plane" };
}

/** What a pick looks through now. `hiddenPlanes`: the construction planes switched off too (Select Other's list). */
export function pickInput(hiddenPlanes = false): PickInput | null {
  const s = useStore.getState();
  if (!s.snapshot || s.tool) return null;
  const kinds: Sel["kind"][] =
    s.dialog?.kind === "createSketch" || s.dialog?.kind === "redefine" || insertChoosesPlane() ? ["plane", "cplane", "face"]
    : jointAccepts(s.dialog) ? [...jointAccepts(s.dialog)!]
    : s.dialog?.kind === "section" ? [...SECTION_PICKS]
    : isPlaneDialog(s.dialog) ? [...dialogAccepts(s.dialog)]
    : s.dialog?.kind === "splitBody" ? [...splitAccepts(s.dialog)]
    : canvasChoosesPlane() ? (s.dialog?.kind === "insertCanvas" && s.dialog.decal ? ["face"] : ["plane", "face"])
    : s.dialog?.kind === "fillet" || s.dialog?.kind === "chamfer" ? [s.dialog.kind === "fillet" && s.dialog.type === "full_round" ? "face" : "edge"]
    : s.dialog?.kind === "measure" ? ["face", "edge", "body"]
    : s.dialog?.kind === "intersect" ? (s.dialog.bodies ? ["body"] : ["edge", "face"])
    : s.dialog?.kind === "emboss" || s.dialog?.kind === "engrave" ? (s.dialog.pickFace ? ["face"] : [])
    : s.dialog?.kind === "shell" || (s.dialog?.kind === "solidPattern" && s.dialog.active === "objects" && s.dialog.objects !== "bodies") || s.dialog?.kind === "thread" || (s.dialog?.kind === "coil" && s.dialog.pickAxis) ? ["face"]
    : s.dialog?.kind === "primitive" && s.dialog.pickPoint ? ["vertex", "face"]
    : s.dialog?.kind === "hole" ? (s.dialog.pickTo ? ["vertex", "face"] : s.dialog.placement === "point" ? ["face"] : [])
    : s.dialog?.kind === "extrude" && s.dialog.pickTo ? ["vertex", "face"]
    : s.dialog?.kind === "appearance" && s.dialog.faces ? ["face"]
    : s.dialog?.kind === "moveBodies" && s.dialog.active === "about" ? ["edge", "face"]
    : s.dialog?.kind === "mirrorBodies" && s.dialog.active === "plane" ? ["plane", "cplane", "face"]
    : picksLine(s.dialog) ? (s.dialog.active === "axis" ? ["edge", "face", "caxis"] : ["edge"])
    : takesBodies(s.dialog) ? ["body"]
    : s.dialog ? []
    : modelKinds();
  const choosesPlane = waitsForPlane(s) || canvasChoosesPlane();
  const decal = s.dialog?.kind === "insertCanvas" && s.dialog.decal === true;
  const showPlanes = s.showOrigin || (choosesPlane && !decal);
  // The piece to keep is clicked where the preview draws it.
  const pieces = choosesPiece(s.dialog) ? s.preview : null;
  const constructing = isPlaneDialog(s.dialog) ? s.dialog : null;
  // What is being edited is nothing to build it from.
  const others = (x: { readonly id: string }) => x.id !== constructing?.editing;
  const size = originSize(camera.get());
  const drawn = pieces ? sectionedScene({ snapshot: { ...s.snapshot, bodies: pieces.snapshot.bodies }, meshes: new Map([...s.meshes, ...pieces.meshes]), hiddenBodies: s.hiddenBodies }, shownSection(s)) : cutDesign(s);
  const hidden = hiddenPlanes ? undefined : s.hiddenPlanes;
  return {
    bodies: pieces ? pieces.snapshot.bodies : s.snapshot.bodies,
    meshes: drawn.meshes,
    section: drawn.section,
    hidden: s.hiddenBodies,
    planes: planesInScene(shownPlanes(s.snapshot.planes, hidden).filter(others), size, s),
    axes: shownDatums(s.snapshot.axes, hidden).filter(others).map((a) => ({ id: a.id, ends: axisSpan(a, size, view.bounds) })),
    points: shownDatums(s.snapshot.points, hidden).filter(others),
    axesXray: constructing !== null || (picksLine(s.dialog) && s.dialog.active === "axis"),
    ...(constructing ? { takes: (body, kind, index) => dialogTakes(constructing, body, kind, index) } : {}),
    planeSize: showPlanes ? size : 0,
    accept: new Set(kinds),
    planesXray: choosesPlane,
    wireframe: useViewSettings.getState().visualStyle === 2,
  };
}

/** A click into the open dialog's active input, or a selection (ui-egui viewport.rs:2561-2600, dialogs.rs:1066-1109). */
function clickPick(p: Pick | null, toggle: boolean): void {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind === "createSketch") {
    if (p?.sel.kind === "plane") void createSketchOn(p.sel.name);
    const built = builtPlane(p?.sel);
    if (built) void createSketchOn(built.plane, built.planeLabel);
    // A flat face, named by its step and role (sketch_face.rs).
    if (p?.sel.kind === "face") {
      const face = faceRef(p.sel.body, p.sel.index);
      if (!face) return s.say(meshFaceRefusal("Create Sketch", p.sel.body) ?? "Create Sketch: this face has no stable reference yet (it was not made by an extrude)", true);
      void createSketchOn({ face: face.ref }, face.label);
    }
    return;
  }
  if (d?.kind === "intersect") {
    if (!p) return;
    const found = modelRef(p.sel);
    if (!found) return;
    if ("refused" in found) return s.say(found.refused, true);
    toggleIntersectItem(found);
    return;
  }
  if (d?.kind === "insertSvg") {
    if (!insertChoosesPlane()) return;
    if (p?.sel.kind === "plane") s.patchDialog({ plane: p.sel.name, planeLabel: `${p.sel.name} plane` });
    const built = builtPlane(p?.sel);
    if (built) s.patchDialog(built);
    if (p?.sel.kind === "face") {
      const face = faceRef(p.sel.body, p.sel.index);
      if (!face) return s.say(meshFaceRefusal("Insert SVG", p.sel.body) ?? "Insert SVG: this face has no stable reference yet (it was not made by an extrude)", true);
      s.patchDialog({ plane: { face: face.ref }, planeLabel: face.label });
    }
    return;
  }
  if (d?.kind === "redefine") {
    // The Plane field takes a plane or face picked in the view (#12540).
    if (p?.sel.kind === "plane") s.patchDialog({ plane: p.sel.name, planeLabel: `${p.sel.name} plane` });
    const built = builtPlane(p?.sel);
    if (built) s.patchDialog(built);
    if (p?.sel.kind === "face") {
      const face = faceRef(p.sel.body, p.sel.index);
      if (!face) return s.say(meshFaceRefusal("Redefine Sketch Plane", p.sel.body) ?? "Redefine Sketch Plane: this face has no stable reference yet (it was not made by an extrude)", true);
      s.patchDialog({ plane: { face: face.ref }, planeLabel: face.label });
    }
    return;
  }
  if (d?.kind === "fillet" && d.type === "full_round") {
    if (p?.sel.kind !== "face" || !s.snapshot) return;
    const sel = p.sel, face = faceRef(sel.body, sel.index), view = s.snapshot.bodies.find((b) => b.name === sel.body);
    if (!face || !view) return s.say(meshFaceRefusal("Fillet", sel.body) ?? "Fillet: this face has no stable reference yet (its step does not name it by a role)", true);
    // The faces of the body being edited are named by the round itself or a later step, those it had before too.
    const faces = d.faces ?? [], same = (f: EdgePick) => picksFace(f, view.name, face.ref, view.maker);
    const since = d.editing !== undefined && !faces.some(same) ? faceMadeSince(d.editing, s.snapshot, view, face.ref) : null;
    if (since) return s.say(`Fillet: this face was made ${since} the step being edited`, true);
    s.patchDialog({ faces: faces.some(same) ? faces.filter((f) => !same(f)) : [...faces, { body: sel.body, index: sel.index, ref: face.ref, label: face.label }] });
    return;
  }
  if (d?.kind === "fillet" || d?.kind === "chamfer") {
    if (p?.sel.kind !== "edge") return;
    const sel = p.sel;
    const view = s.snapshot?.bodies.find((b) => b.name === sel.body)?.edges[sel.index];
    if (!view?.ref) return s.say(`${d.kind === "fillet" ? "Fillet" : "Chamfer"}: this edge has no stable reference yet (its step does not name it by a role)`, true);
    const ref = view.ref;
    if (ref.step === d.editing) return s.say(`${d.kind === "fillet" ? "Fillet" : "Chamfer"}: this edge was made by the step being edited`, true);
    const same = (e: EdgePick) => picksEdge(e, ref);
    const edges = d.edges.some(same) ? d.edges.filter((e) => !same(e)) : [...d.edges, { body: sel.body, index: sel.index, ref, label: view.label }];
    s.patchDialog({ edges });
    return;
  }
  if (d?.kind === "shell") {
    if (p?.sel.kind !== "face" || !s.snapshot) return;
    const sel = p.sel;
    const view = s.snapshot.bodies.find((b) => b.name === sel.body);
    if (!view) return;
    const picked = shellFacePick(d, s.snapshot, view, sel.index);
    if (typeof picked === "string") s.say(meshFaceRefusal("Shell", sel.body) ?? picked, true);
    else s.patchDialog(picked);
    return;
  }
  if (d?.kind === "solidPattern" && d.active === "objects" && d.objects === "faces") {
    const sel = p?.sel, view = sel?.kind === "face" ? s.snapshot?.bodies.find((b) => b.name === sel.body) : undefined;
    if (sel?.kind !== "face" || !s.snapshot || !view) return;
    const faces = toggledFace("pattern", d, s.snapshot, view, sel.index);
    if (typeof faces === "string") s.say(meshFaceRefusal("Pattern", sel.body) ?? faces, true);
    else s.patchDialog({ faces });
    return;
  }
  if (takesFeatures(d)) {
    const sel = p?.sel, view = sel?.kind === "face" ? s.snapshot?.bodies.find((b) => b.name === sel.body) : undefined;
    const step = sel?.kind === "face" && s.snapshot && view ? featureOfFace(view, sel.index, s.snapshot) : null;
    if (step) pickFeature(step, true);
    return;
  }
  if ((d?.kind === "moveBodies" && d.active === "about") || (d?.kind === "mirrorBodies" && d.active === "plane")) {
    if (p && mirrorPlanePick(p.sel)) return;
    if (p?.sel.kind === "face" || p?.sel.kind === "edge") pickMotionRef(d, p.sel);
    return;
  }
  if (d?.kind === "combine" || d?.kind === "moveBodies" || d?.kind === "mirrorBodies" || d?.kind === "solidPattern" || d?.kind === "interference" || d?.kind === "compareBodies" || d?.kind === "centerOfMass" || d?.kind === "material" || (d?.kind === "appearance" && !d.faces)) {
    if (p?.sel.kind === "body") pickBody(p.sel.body, p.placement);
    return;
  }
  if (d?.kind === "appearance") {
    // A face clicked goes into Faces, or out again; it is named by its step and role, else by the point clicked.
    if (p?.sel.kind !== "face") return;
    const sel = p.sel;
    const body = s.snapshot?.bodies.find((b) => b.name === sel.body);
    const pick = body ? facePick(body, sel.index, s.meshes.get(body.meshId), [p.point.x, p.point.y, p.point.z]) : null;
    if (pick) s.patchDialog(toggleFace(d, pick));
    return;
  }
  if (d?.kind === "section") {
    if (p) pickSectionBase(p.sel, p.placement);
    return;
  }
  if (d?.kind === "measure") {
    if (!p) return;
    const items = d.items.length >= 2 ? [p.sel] : [...d.items, p.sel]; // a third pick starts over (dialogs.rs:1069-1072)
    s.patchDialog({ items });
    return;
  }
  if (d) return;
  if (!p) return toggle ? undefined : s.select(null);
  s.select(pickedObject(p), toggle ? "toggle" : "replace");
}

/** What a pick selects by the mode, its component's place remembered with it (Section Analysis starts there). */
function pickedObject(p: Pick): Sel {
  const sel = objectOf(p, useStore.getState().snapshot);
  rememberPlace(sel, p.placement);
  return sel;
}

/** What a click at (x, y) selects with no dialog or tool out, and where on the model it lies: the open sketch's things
 *  first, then a canvas in front of the rest, then a finished sketch's part (shownPick.ts), then the model by the mode. */
function freePick(x: number, y: number): { readonly sel: Sel; readonly at: V3 | null } | null {
  const own = activeSketch(), hit = own ? sketchSelAt(own, x, y) : null;
  if (hit) return { sel: hit, at: null };
  const input = pickInput(), p = input ? pickAt(x, y, input) : null, part = input ? shownPartOver(x, y, input, p) : null;
  const c = canvasAt(x, y);
  if (c && (part ? canvasInFront(x, y, c, new THREE.Vector3(...part.point)) : !p || p.sel.kind === "plane" || p.sel.kind === "cplane" || canvasInFront(x, y, c, p.point))) return { sel: { kind: "canvas", id: c.id }, at: null };
  if (part) return { sel: part.sel, at: part.point };
  return p && { sel: pickedObject(p), at: p.point.toArray() as V3 };
}

/** What pick.ts finds under (x, y) for the open dialog's active input, or for a selection. */
export function modelAt(x: number, y: number): Pick | null {
  const input = pickInput();
  return input ? pickAt(x, y, input) : null;
}

/** The dialogs whose active input takes a body, face or corner where it was picked (takeModel's first part). */
function takesPlacedPick(d: Dialog): boolean {
  return (
    ((d.kind === "extrude" || d.kind === "pipe" || d.kind === "sweep" || d.kind === "coil" || d.kind === "primitive") && d.pickTargets === true) ||
    ((d.kind === "extrude" || d.kind === "hole") && d.pickTo === true) ||
    d.kind === "primitive" || d.kind === "thread" || d.kind === "hole" || (d.kind === "coil" && !d.pickProfile) || ((d.kind === "emboss" || d.kind === "engrave") && d.pickFace === true)
  );
}

/** An item of the model into the open dialog's active input, or into the selection: from a click, a box (boxSelect.ts) or
 *  Select Other's list (selectOther.ts). `toggle`: Ctrl/Cmd or Shift held. */
export function takeModel(p: Pick | null, toggle: boolean): void {
  const s = useStore.getState();
  const dlg = s.dialog;
  if (dlg && jointAccepts(dlg) && takeJointPick(p?.sel ?? null, p?.placement)) return;
  if (!dlg || !takesPlacedPick(dlg)) {
    if (takePlanePick(p)) return;
    if (dlg?.kind === "splitBody") return void (p && splitPick(dlg, p.sel, toggle));
    return clickPick(p, toggle);
  }
  if ((dlg?.kind === "extrude" || dlg?.kind === "pipe" || dlg?.kind === "sweep" || dlg?.kind === "coil" || dlg?.kind === "primitive") && dlg.pickTargets) {
    // Target Bodies is the active input: a click picks a body (dialogs.rs EXTRUDE_TARGETS).
    if (p?.sel.kind === "body") pickBody(p.sel.body);
    return;
  }
  if ((dlg?.kind === "extrude" || dlg?.kind === "hole") && dlg.pickTo) {
    // To Object is the active input: a click picks a face or a corner by its step and role (dialogs.rs EXTRUDE_TO).
    const to = p?.sel.kind === "face" ? faceRef(p.sel.body, p.sel.index) : p?.sel.kind === "vertex" ? vertexRef(p.sel.body, p.sel.index) : null;
    const label = dlg.kind === "hole" ? "Hole" : "Extrude";
    if (p && (p.sel.kind === "face" || p.sel.kind === "vertex") && !to) return s.say(meshFaceRefusal(label, p.sel.body) ?? `${label}: this face or corner has no stable reference yet (its step does not name it by a role)`, true);
    if (to) s.patchDialog({ to: { ref: p!.sel.kind === "face" ? { face: to.ref } : { vertex: to.ref }, label: to.label }, pickTo: false });
    return;
  }
  if (dlg?.kind === "primitive") {
    // Point is the active input: a click on a face or a corner places the solid, standing on a flat face.
    const sel = p?.sel;
    if (!p || (sel?.kind !== "face" && sel?.kind !== "vertex")) return;
    // The place it was clicked at: a component's body is listed once per placement.
    const snap = s.snapshot, view = snap?.bodies.find((b) => b.name === sel.body && b.placement === p.placement);
    if (!snap || !view) return;
    const mesh = s.meshes.get(view.meshId), label = (sel.kind === "face" ? view.faces : view.vertices)?.[sel.index]?.label ?? view.name;
    const at = [p.point.x, p.point.y, p.point.z] as const;
    s.patchDialog(placedOn(dlg, snap, view, sel.kind === "face" ? onMesh(at) : at, sel.kind === "face" && mesh ? facePlane(view, mesh, sel.index) : null, label));
    return;
  }
  if (dlg?.kind === "thread" || dlg?.kind === "coil") {
    // A round wall: the face a thread runs on, near the end it starts from; the axis and the diameter of a coil.
    const sel = p?.sel;
    if (!p || sel?.kind !== "face") return;
    // The place it was clicked at: a component's body is listed once per placement.
    const view = s.snapshot?.bodies.find((b) => b.name === sel.body && b.placement === p.placement);
    const wall = view?.faces[sel.index]?.wall;
    const snap = s.snapshot;
    if (!snap || !view) return;
    if (dlg.kind === "coil") return wall ? s.patchDialog(coilFromWall(view.name, wall, pickFrames(snap, view, dialogComponent(snap, dlg.editing)))) : s.say("Coil: this face is not round; pick the wall of a shaft or a hole, or choose an axis", true);
    const face = faceRef(sel.body, sel.index);
    if (!wall) return s.say(meshFaceRefusal("Thread", sel.body) ?? "Thread needs the round wall of a hole or shaft; for a threaded hole in this face, use Hole with a thread.", true);
    if (!face) return s.say("Thread: this face has no stable reference yet (its step does not name it by a role)", true);
    const picked = threadClick(dlg, snap, view, sel.index, face, s.meshes.get(view.meshId), [p.point.x, p.point.y, p.point.z]);
    if (typeof picked === "string") s.say(picked, true);
    else s.patchDialog(picked);
    return;
  }
  if (dlg?.kind === "hole") {
    if (dlg.placement === "point" && p?.sel.kind === "face") {
      const sel = p.sel;
      let pos: [number, number, number] = [p.point.x, p.point.y, p.point.z];
      // Display-mesh triangles on cylindrical walls sag inward by up to displayTolerance (0.01 mm, more on a
      // body over 200 mm: src/ops/replay.ts), which can exceed facesAt's B-rep
      // tolerance; project onto the exact cylinder carried on the face ref.
      const wall = s.snapshot?.bodies.find((b) => b.name === sel.body)?.faces[sel.index]?.wall;
      if (wall) {
        const vx = pos[0] - wall.origin[0], vy = pos[1] - wall.origin[1], vz = pos[2] - wall.origin[2];
        const h = vx * wall.axis[0] + vy * wall.axis[1] + vz * wall.axis[2];
        const rx = vx - h * wall.axis[0], ry = vy - h * wall.axis[1], rz = vz - h * wall.axis[2];
        const rLen = Math.hypot(rx, ry, rz);
        if (rLen > 1e-12) {
          pos = [
            wall.origin[0] + h * wall.axis[0] + (rx / rLen) * wall.radius,
            wall.origin[1] + h * wall.axis[1] + (ry / rLen) * wall.radius,
            wall.origin[2] + h * wall.axis[2] + (rz / rLen) * wall.radius,
          ];
        }
      }
      const label = pos.map((v) => Number(v.toFixed(2))).join(", ");
      s.patchDialog({ position: pos, positionLabel: `${sel.body} (${label})`, fromPosition: undefined, direction: undefined });
    }
    return;
  }
  if ((dlg?.kind === "emboss" || dlg?.kind === "engrave") && dlg.pickFace) {
    // Target Face is the active input: a click picks a flat face by its step and role.
    if (p?.sel.kind === "face") {
      const face = faceRef(p.sel.body, p.sel.index);
      if (!face) return s.say(meshFaceRefusal(dlg.kind === "emboss" ? "Emboss" : "Engrave", p.sel.body) ?? `${dlg.kind === "emboss" ? "Emboss" : "Engrave"}: this face has no stable reference yet (its step does not name it by a role)`, true);
      s.patchDialog({ face, pickFace: false });
    }
    return;
  }
}

/** A move's axis line or a mirror's plane, picked: an edge or face by its step and role. An edge or face of the wrong shape
 *  is refused by the call the preview runs, in its words. */
export function pickMotionRef(d: MoveBodiesState | MirrorBodiesState, sel: { readonly kind: "face" | "edge"; readonly body: string; readonly index: number }): void {
  const s = useStore.getState();
  const label = d.kind === "moveBodies" ? "Move/Copy" : "Mirror";
  const edge = sel.kind === "edge" ? s.snapshot?.bodies.find((b) => b.name === sel.body)?.edges[sel.index] : undefined;
  const found = sel.kind === "face" ? faceRef(sel.body, sel.index) : edge?.ref ? { ref: edge.ref, label: edge.label } : null;
  if (!found) return s.say(meshFaceRefusal(label, sel.body) ?? `${label}: this ${sel.kind} has no stable reference yet (its step does not name it by a role)`, true);
  if (d.kind === "moveBodies") s.patchDialog({ about: { ref: sel.kind === "face" ? { face: found.ref } : { edge: found.ref }, label: found.label } });
  else s.patchDialog({ plane: { value: { face: found.ref }, label: found.label } });
}

/** An item picked into the Intersect dialog, or taken out when it is there (dialogs.rs selection inputs toggle). */
export function toggleIntersectItem(found: { ref: unknown; label: string }): void {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind !== "intersect") return;
  const key = JSON.stringify(found.ref);
  const has = d.items.some((i) => JSON.stringify(i.ref) === key);
  s.patchDialog({ items: has ? d.items.filter((i) => JSON.stringify(i.ref) !== key) : [...d.items, { ref: found.ref, label: found.label }] });
}

/** A body face as a sketch plane takes it: its step and role, and how the dialog names it. */
function faceRef(body: string, index: number): { ref: { step: string; role: string }; label: string } | null {
  const f = useStore.getState().snapshot?.bodies.find((b) => b.name === body)?.faces[index];
  return f?.ref?.role !== undefined ? { ref: { step: f.ref.step, role: f.ref.role }, label: `${f.label} (${f.ref.role})` } : null;
}

/** A body corner as To Object takes it: its step and role, and how the dialog names it. */
function vertexRef(body: string, index: number): { ref: { step: string; role: string }; label: string } | null {
  const v = useStore.getState().snapshot?.bodies.find((b) => b.name === body)?.vertices?.[index];
  return v?.ref?.role !== undefined ? { ref: { step: v.ref.step, role: v.ref.role }, label: `${v.label} (${v.ref.role})` } : null;
}

/** The sketch the Extrude or Emboss dialog takes its profiles from. */
export function extrudeSketch(): SketchView | null {
  const s = useStore.getState();
  const d = s.dialog;
  if ((d?.kind !== "extrude" && d?.kind !== "emboss") || !s.snapshot) return null;
  return extrudeDialogSketch(d, s.preview?.snapshot.sketches ?? s.snapshot.sketches, s.snapshot.steps);
}

/** The Engrave dialog's sketch, as the preview shows it, and the drawn curve of it under (x, y). */
export function engraveSketch(): SketchView | null {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind !== "engrave" || !d.sketch || !s.snapshot) return null;
  return (s.preview?.snapshot.sketches ?? s.snapshot.sketches).find((k) => k.stepId === d.sketch) ?? null;
}
function engraveCurveUnder(x: number, y: number): string | null {
  const sk = engraveSketch();
  const hit = sk ? pickSketch(sk, projector(sk), x, y, { points: false, active: false }) : null;
  return hit?.kind === "curve" && !sk!.curves.find((c) => c.id === hit.id)?.construction ? hit.id : null;
}

/** The Pipe's, the Sweep's, the Coil's or the Rib's dialog sketches as the view shows them (pathPicks.ts), and what is under (x, y) there. */
export function pathSketchesNow(): SketchView[] {
  const s = useStore.getState();
  const d = s.dialog;
  if ((d?.kind !== "pipe" && d?.kind !== "sweep" && d?.kind !== "coil" && d?.kind !== "rib") || !s.snapshot) return [];
  return pathDialogSketches(d, s.preview?.snapshot.sketches ?? s.snapshot.sketches, usedUpSketches(s.snapshot.steps, d.kind === "rib" ? d : undefined));
}
function pathCurveUnder(x: number, y: number): PathPick | null {
  const d = useStore.getState().dialog;
  return d?.kind === "pipe" || d?.kind === "sweep" || d?.kind === "rib" ? pathCurveAt(d, pathSketchesNow(), x, y) : null;
}

/** The profile of the Extrude dialog's sketch under (x, y). */
function profileUnder(x: number, y: number): { sketch: SketchView; index: number } | null {
  const sk = extrudeSketch();
  if (!sk) return null;
  const p = toSketch(sk, x, y);
  const index = p ? profileAt(sk, p) : null;
  return index === null ? null : { sketch: sk, index };
}


/** What is drawn, as a box: the shown bodies and the sketches, or only the bodies named in `only`. */
function sceneBounds(only?: ReadonlySet<string>): { min: V3; max: V3 } | null {
  const s = useStore.getState();
  const snap = s.snapshot;
  if (!snap) return null;
  const box = new THREE.Box3();
  for (const b of snap.state.bodies) {
    if (s.hiddenBodies.has(b.name) || (only && !only.has(b.name))) continue;
    box.expandByPoint(new THREE.Vector3(...b.measures.bbox.min)).expandByPoint(new THREE.Vector3(...b.measures.bbox.max));
  }
  for (const k of only ? [] : snap.sketches) {
    for (const p of k.points) {
      const f = k.frame;
      box.expandByPoint(new THREE.Vector3(f.origin[0] + p.pos[0] * f.xDir[0] + p.pos[1] * f.yDir[0], f.origin[1] + p.pos[0] * f.xDir[1] + p.pos[1] * f.yDir[1], f.origin[2] + p.pos[0] * f.xDir[2] + p.pos[1] * f.yDir[2]));
    }
    for (const q of wireBounds(k)) box.expandByPoint(new THREE.Vector3(...q));
  }
  return box.isEmpty() ? null : { min: box.min.toArray() as unknown as V3, max: box.max.toArray() as unknown as V3 };
}

/** Where the construction planes are, whatever the zoom: each one's origin, and the corners of the face it covers. */
function planePoints(planes: readonly PlaneView[]): V3[] {
  return planes.flatMap(({ frame, face: f }) => [frame.origin, ...(f ? planeQuad({ frame, extent: f }) : [])]);
}

/** Delete with sketch entities selected: sketch.delete (selection.delete upstream). A MidPoint glyph shared by lines
 *  whose midpoints meet removes every constraint it shows, and the point they shared when nothing else holds it. */
export async function deleteSketchSelection(): Promise<void> {
  const s = useStore.getState();
  const sk = activeSketch();
  const ids = [...new Set(s.selection.flatMap((q) => (q.kind === "skcons" && sk ? glyphDeletion(sk, q.id) : (q.kind === "skpoint" || q.kind === "skcurve" || q.kind === "skcons") && q.id !== ORIGIN ? [q.id] : [])))];
  if (!ids.length) return;
  s.select(null);
  await s.mutate({ op: "sketch.edit", command: "sketch.delete", params: { entities: ids } }, `delete ${ids.join(", ")}`);
}

/** Upstream sketch.toggle_driven from the right-click menu: a dimension becomes a reference, or drives again. */
export async function toggleDrivenDimension(id: string): Promise<void> {
  const c = activeSketch()?.constraints.find((k) => k.id === id);
  if (!c) return;
  await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.toggle_driven", params: { constraint: id } }, c.driven ? `make ${id} driving` : `make ${id} a reference`);
}

/** Upstream sketch.toggle_diameter from the right-click menu: a radius becomes a diameter, or the other way. */
export async function toggleDiameter(id: string): Promise<void> {
  const sk = activeSketch(), c = sk?.constraints.find((k) => k.id === id);
  const now = sk && c ? showsDiameter(asModel(sk), c) : null;
  if (now === null) return;
  await useStore.getState().mutate({ op: "sketch.edit", command: "sketch.toggle_diameter", params: { constraint: id, diameter: !now } }, now ? `show ${id} as a radius` : `show ${id} as a diameter`);
}

/** Turns the view onto the named bodies, keeping its direction (a replay showing a new feature). */
export function fitBodies(names: readonly string[]): void {
  const b = sceneBounds(new Set(names));
  if (b) camera.animateTo(fit(camera.goal(), b.min, b.max, view.width / Math.max(1, view.height)));
}

/** Frames the whole design when a corner of its bounds lies outside the view (a replayed sketch growing past it, at the
 *  zoom the open design had): true when it moved the view. A view still gliding (a Look At) is left to arrive. */
export function fitViewIfOutside(): boolean {
  const b = sceneBounds();
  if (!b || view.width < 1 || view.height < 1 || camera.goal() !== camera.get()) return false;
  for (const x of [b.min[0], b.max[0]])
    for (const y of [b.min[1], b.max[1]])
      for (const z of [b.min[2], b.max[2]]) {
        const p = toScreen([x, y, z]);
        if (!p || p.x < 0 || p.y < 0 || p.x > view.width || p.y > view.height) return fitView(), true;
      }
  return false;
}

export function fitView(): void {
  const b = sceneBounds();
  const c = camera.get();
  camera.animateTo(b ? fit(c, b.min, b.max, view.width / Math.max(1, view.height)) : { ...c, target: [0, 0, 0], distance: 150 });
}

interface Drag {
  /** What the drag does; a middle drag with "A drag keeps the navigation it started with" off follows Shift. */
  kind: "orbit" | "pan" | "zoom" | "click";
  /** The pointer that started the gesture: another one (a second finger) is ignored until it ends. */
  readonly pointerId: number;
  readonly button: number;
  readonly x0: number;
  readonly y0: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  /** The free-orbit key flipped this drag's orbit style at its press (navigation.ts orbitFlip). */
  readonly flip: boolean;
  /** The orbit under way, for Shift's snap. */
  readonly orbit: OrbitDrag;
  /** Where the orbit last turned the view from: each move turns the camera as it is by the pointer's step since. */
  ox: number;
  oy: number;
}

/** Whether nothing is under the viewport pixel (x, y): no canvas, sketch geometry or glyph, body, plane or origin
 *  (navigation.rs empty_space, for the Ctrl+left orbit). */
function emptyAt(x: number, y: number): boolean {
  if (canvasAt(x, y)) return false;
  const sk = activeSketch();
  if (sk && sketchSelAt(sk, x, y)) return false;
  const input = pickInput(), p = input && pickAt(x, y, input);
  return !p && !(input && shownPartOver(x, y, input, p));
}

/** One step of an orbit drag (navigation.rs orbit_drag_styled): the pointer moved (dx, dy) to (x, y); `shift` is held
 *  now. The camera as it is now turns, in the drag's style. */
function orbitDragStep(d: Drag, x: number, y: number, dx: number, dy: number, shift: boolean): void {
  camera.set(orbitDragTurn(d.orbit, camera.get(), { x, y, dx, dy }, { button: d.button, flip: d.flip, shift }, prefs(), view.width, view.height));
  d.orbit.shownAs(camera.get());
}

/** No selection drawn: one list for every render, so the memoised bodies stay as they are. */
const NOTHING_SELECTED: readonly Sel[] = [];

export function Viewport() {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const mode = useNavMode((n) => n.mode);
  const setMode = (m: StickyMode) => useNavMode.setState({ mode: m });
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [profileHover, setProfileHover] = useState<number | null>(null);
  const [curveHover, setCurveHover] = useState<string | null>(null);
  const [pathHover, setPathHover] = useState<PathPick | null>(null);
  // A press held while another design opens is over: its release would act on that one.
  useEffect(() => onDesignLeft(() => {
    drag.current = null;
    view.dragging = false;
    holdCancel();
    setMenu(null);
  }), []);
  useStore((s) => s.tool); // re-render when a tool starts or ends: picking and the hover depend on it
  // The busy cursor shows only for an edit slower than 250 ms: a quick one would make it flicker on every click.
  const editing = useStore((s) => s.busy);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!editing) return setBusy(false);
    const t = setTimeout(() => setBusy(true), 250);
    return () => clearTimeout(t);
  }, [editing]);
  const toolPicks = useTool((s) => s.picks);
  const toolHit = useTool((s) => s.hoverHit);
  const snap = useStore((s) => s.snapshot);
  const preview = useStore((s) => s.preview);
  const meshes = useStore((s) => s.meshes);
  const dialog = useStore((s) => s.dialog);
  const planesXray = useStore(waitsForPlane);
  // Insert Canvas shows the origin planes but picks the nearest of them and the faces (no x-ray).
  const canvasPlane = useStore((s) => s.dialog?.kind === "insertCanvas" && !s.dialog.decal);
  const hover = useStore((s) => s.hover);
  const selection = useStore((s) => s.selection);
  const hidden = useStore((s) => s.hiddenBodies);
  const showOrigin = useStore((s) => s.showOrigin);
  const visualStyle = useViewSettings((v) => v.visualStyle);
  const showGrid = useViewSettings((v) => v.showGrid);
  const sketchGridOn = useStore((s) => !s.snapshot?.state.activeSketch || gridShownIn(s, s.snapshot.state.activeSketch));
  const status = useStore((s) => s.status);
  const lookReq = useStore((s) => s.lookAtSketch);
  const fitReq = useStore((s) => s.fitRequest);
  const ready = useStore((s) => s.ready);
  const startError = useStore((s) => s.startError);
  const kernelLoading = useStore((s) => s.kernelLoading);
  const [, setNow] = useState(0);

  // Canvas size → camera frustum and line widths.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      view.width = el.clientWidth;
      view.height = el.clientHeight;
      const dpr = globalThis.devicePixelRatio ?? 1;
      setLineResolution(view.width * dpr, view.height * dpr);
      camera.refresh();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Near/far follow what is drawn (camera.rs clip_bounds), and so does the perspective eye's least distance.
  const draftPlanes = preview?.snapshot.planes, draftAxes = preview?.snapshot.axes, draftPoints = preview?.snapshot.points;
  useEffect(() => {
    view.bounds = sceneBounds();
    view.guides = [...planePoints(draftPlanes ?? snap?.planes ?? []), ...(draftAxes ?? snap?.axes ?? []).map((a) => a.origin), ...(draftPoints ?? snap?.points ?? []).map((p) => p.at)];
    camera.reproject();
  }, [snap, draftPlanes, draftAxes, draftPoints]);

  const activeFrame = useMemo(() => snap?.sketches.find((k) => k.stepId === snap.state.activeSketch)?.frame ?? null, [snap]);

  // Look at the open sketch: along its normal, the sketch's x axis to the right in top and bottom views
  // (dialogs.rs:3682-3695), centred on its geometry (onto_sketch).
  useEffect(() => {
    const sk = snap?.sketches.find((k) => k.stepId === snap.state.activeSketch);
    if (!lookReq || !activeFrame || !sk) return;
    camera.animateTo(lookAtSketch(camera.get(), sk, view.width / Math.max(1, view.height)));
    facedSketch(sk.stepId, camera.goal()); // the view the sketch opened with, for "When a sketch ends" (viewTurns.ts)
  }, [lookReq]);

  useEffect(() => {
    if (fitReq) fitView();
  }, [fitReq]);

  // The status chip shows for 6 s (viewport.rs:2914-2931).
  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setNow(Date.now()), 6100);
    return () => clearTimeout(t);
  }, [status]);

  // What is drawn: the preview's bodies while a dialog previews, else the committed ones.
  // A changed body keeps its own colour, the faces the previewed feature adds tinted (previewLook.ts, upstream 0bec5dbbc6).
  const combinePreview = dialog?.kind === "combine";
  const bodies: BodyLook[] = useMemo(
    () => previewLooks(snap?.bodies ?? [], preview && { bodies: preview.snapshot.bodies, feature: preview.snapshot.result.feature }, combinePreview),
    [snap, preview, combinePreview],
  );
  const meshOf = (id: string) => preview?.meshes.get(id) ?? meshes.get(id);
  // Section Analysis: the bodies drawn, cut, with the faces that close the cuts (upstream scene_with_section).
  const section = useStore(shownSection);
  const drawn = useMemo(() => (section ? cutBodies(bodies.map((b) => b.view), meshOf, hidden, section) : null), [bodies, section, hidden, meshes, preview]);
  // The Save dialog's picture is drawn from this scene (PreviewViewport.tsx): nothing in it is lit while that is open.
  const savePreviewOpen = useStorageDialog((s) => s.dialog === "save");
  // The hover names a committed body's item (pickInput): lit on the drawn body that is that body, else over the preview
  // from the committed mesh, so the face or edge lit is the one a click picks (hover.ts).
  const hovered = useMemo(() => hoverLit(savePreviewOpen ? null : hover, snap?.bodies ?? [], bodies.map((b) => b.view)), [savePreviewOpen, hover, snap, bodies]);
  const hoverOverMesh = hovered.over ? cutDesign(useStore.getState()).meshes.get(hovered.over.meshId) : undefined;
  const hoverOverTint = bodies.find((b) => b.view.name === hovered.over?.body)?.tint ?? "normal";
  // A dialog's picked items are highlighted like a selection, on the bodies drawn (dialogPicks.ts).
  const lit: Sel[] = useMemo(() => {
    const drawn = bodies.map((b) => b.view);
    return dialog ? pickedOn(dialog, drawn, { snapshot: snap, meshes, hiddenBodies: hidden }) : pickedModel(toolPicks, drawn).edges; // a constraint tool's
  }, [dialog, bodies, snap, meshes, hidden, toolPicks]);
  // One list until it changes: every body is drawn again when it does (scene.tsx Body).
  const litSelection = useMemo(() => {
    if (savePreviewOpen) return NOTHING_SELECTED;
    // A selected feature lights its faces, a component its bodies.
    const shown = selection.some((x) => x.kind === "feature" || x.kind === "component") ? selection.flatMap((x) => shownAs(x, snap)) : selection;
    return lit.length ? [...shown, ...lit] : shown;
  }, [savePreviewOpen, selection, lit, snap]);
  const hoverParts = useMemo(() => (!savePreviewOpen && (hover?.kind === "feature" || hover?.kind === "component") ? shownAs(hover, snap) : []), [savePreviewOpen, hover, snap]);
  // A placement selected or hovered lights what is drawn in that place alone.
  const litPlaces = useMemo(() => selection.flatMap((x) => (x.kind === "occurrence" ? [x.path] : [])), [selection]);
  const wholeLook = (b: BodyView): "selected" | "hover" | undefined =>
    !snap || savePreviewOpen ? undefined : litPlaces.some((path) => drawnIn(b, path, snap)) ? "selected" : hover?.kind === "occurrence" && drawnIn(b, hover.path, snap) ? "hover" : undefined;
  const ribOpen = dialog?.kind === "rib", editedRib = ribOpen ? dialog.editing : undefined;
  const consumed = useMemo(() => usedUpSketches(snap?.steps ?? [], ribOpen ? { editing: editedRib } : undefined), [snap, ribOpen, editedRib]);
  const dialogSketch =
    dialog?.kind === "extrude" || dialog?.kind === "emboss"
      ? extrudeSketch()?.stepId
      : dialog?.kind === "engrave" || dialog?.kind === "sweep" || dialog?.kind === "coil" || (dialog?.kind === "hole" && dialog.placement === "sketch")
        ? (dialog.sketch ?? undefined)
        : undefined;
  const shownSketches = preview?.snapshot.sketches ?? snap?.sketches;
  const activeSketchId = snap?.state.activeSketch;
  // Memoised: profileLit below depends on it, and a fresh list each render rebuilt the dialog sketch's geometry.
  const splitCurve = dialog?.kind === "splitBody" && dialog.tools[0]?.kind === "curve" ? dialog.tools[0] : undefined;
  const pathSketchIds = dialog?.kind === "pipe" || dialog?.kind === "sweep" || dialog?.kind === "rib" ? dialog.path.map((p) => p.sketch).join(",") : (splitCurve?.sketch ?? "");
  // A hidden sketch shows while one of its parts is selected or hovered in Select Other's list.
  const partSketchIds = [...selection, ...(hover ? [hover] : [])].flatMap((x) => sketchOfSel(x) ?? []).join(",");
  const sketches = useMemo(() => {
    const onPath = new Set([...pathSketchIds.split(","), ...partSketchIds.split(",")]);
    return (shownSketches ?? []).filter((k) => k.stepId === activeSketchId || k.stepId === dialogSketch || onPath.has(k.stepId) || (k.finished && !consumed.has(k.stepId)));
  }, [shownSketches, activeSketchId, dialogSketch, consumed, pathSketchIds, partSketchIds]);
  // How the open sketch's curves are lit (hover, selection, a tool's picks) and the Extrude dialog's profiles.
  // The hovered curve's id, not the hover itself: hovering a face or a plane must not rebuild the open sketch's lines.
  const litCurve = toolHit?.kind === "curve" ? toolHit.id : hover?.kind === "skcurve" ? hover.id : null;
  const sketchLit = useMemo((): SketchLit => {
    const selected = new Set([...selection.flatMap((x) => (x.kind === "skcurve" ? [x.id] : [])), ...toolPicks, ...patternDialogPicks(dialog), ...moveDialogPicks(dialog), ...(dialog?.kind === "offset" ? dialog.curves : [])]);
    return { hover: litCurve, selected };
  }, [selection, toolPicks, litCurve, dialog]);
  const profileLit = useMemo((): SketchLit | undefined => {
    if (dialog?.kind === "engrave") {
      // The curves the groove follows: those picked, or the default's while none is.
      const sk = sketches.find((k) => k.stepId === dialogSketch);
      const selected = new Set(dialog.curves.length ? dialog.curves : (sk ? featureCurves(sk) : []).map((c) => c.id));
      return { hover: dialog.pickFace ? null : curveHover, selected };
    }
    if (dialog?.kind !== "extrude" && dialog?.kind !== "emboss" && dialog?.kind !== "sweep" && dialog?.kind !== "coil") return undefined;
    const sk = sketches.find((k) => k.stepId === dialogSketch);
    const picked = new Set((dialog.profiles ?? []).map(pickKey));
    const profiles = new Set((sk?.profiles ?? []).flatMap((p, i) => (picked.has(pickKey(p.pick)) ? [i] : [])));
    return { hover: null, selected: new Set(), profileHover, profiles };
  }, [dialog, sketches, dialogSketch, profileHover, curveHover]);
  // The Pipe's and the Sweep's path, the Rib's curves: each sketch's picked curves and 3D wires lit, and the one under the pointer.
  const pathLit = useMemo((): ReadonlyMap<string, SketchLit> => {
    const out = new Map<string, SketchLit>();
    // Split Body's curves are lit as a path is.
    if (splitCurve) out.set(splitCurve.sketch, { hover: null, selected: new Set(splitCurve.curves ?? [splitCurve.curve]) });
    // So are those a construction plane, axis or point is built from.
    if (isPlaneDialog(dialog)) for (const p of pickedCurves(dialog)) out.set(p.sketch, { hover: null, selected: new Set([...(out.get(p.sketch)?.selected ?? []), p.curve]) });
    if (dialog?.kind !== "pipe" && dialog?.kind !== "sweep" && dialog?.kind !== "rib") return out;
    for (const p of dialog.path) {
      const lit = out.get(p.sketch) ?? { hover: null, selected: new Set<string>() };
      (lit.selected as Set<string>).add(p.curve);
      out.set(p.sketch, lit);
    }
    if (pathHover && (dialog.kind === "rib" || (!dialog.pickTargets && (dialog.kind === "pipe" || dialog.pickPath)))) out.set(pathHover.sketch, { ...(out.get(pathHover.sketch) ?? { selected: new Set<string>() }), hover: pathHover.curve });
    return out;
  }, [dialog, pathHover]);

  // The regions and curves of finished sketches selected, and the one under the pointer.
  const partHover = hover?.kind === "region" || hover?.kind === "excurve" ? hover : null;
  const listing = useSelectOther((o) => o.list !== null);
  // What a row of Select Other's list names, seen through what covers it: the body as it is placed there.
  const listed = useSelectOther((o) => (typeof o.list?.lit === "number" ? (o.list.rows[o.list.lit]?.item ?? null) : null));
  const seenThrough = listed?.kind === "model" && prefs().select_other_hidden && "body" in listed.pick.sel ? { sel: listed.pick.sel, placement: listed.pick.placement } : null;
  const throughBody = seenThrough && snap?.bodies.find((b) => b.name === seenThrough.sel.body && b.placement === seenThrough.placement);
  const throughMesh = throughBody ? cutDesign(useStore.getState()).meshes.get(throughBody.meshId) : undefined;
  const partLit = useMemo((): ReadonlyMap<string, SketchLit> => {
    const out = new Map<string, { hover: string | null; selected: Set<string>; profileHover: number | null; profiles: Set<number> }>();
    const of = (sketch: string) => out.get(sketch) ?? out.set(sketch, { hover: null, selected: new Set(), profileHover: null, profiles: new Set() }).get(sketch)!;
    for (const x of selection) {
      if (x.kind === "excurve") of(x.sketch).selected.add(x.id);
      if (x.kind === "region") of(x.sketch).profiles.add(x.index);
    }
    if (partHover?.kind === "excurve") of(partHover.sketch).hover = partHover.id;
    if (partHover?.kind === "region") Object.assign(of(partHover.sketch), { profileHover: partHover.index, through: listing });
    return out;
  }, [selection, partHover, listing]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (drag.current && drag.current.pointerId !== e.pointerId) return; // one gesture at a time
    setMenu(null);
    clearAgentMarks(); // the user's own press takes the view back from what the agent pointed at
    // A grip, handle or value box over the view owns its press (they stop it themselves; this keeps one that does not
    // from starting an orbit under it).
    if ((e.target as Element | null)?.closest?.(".extrude-grip, .place-grip, .canvas-value")) return;
    const { x, y } = local(e);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    boxCancel();
    holdCancel();
    const s = useStore.getState();
    const ctrl = e.ctrlKey || e.metaKey;
    // Ctrl/Cmd + left drag orbits from empty space only (navigation.rs ctrl_orbit); in Trace Region a Ctrl/Cmd+click adds
    // or removes a region (#20798). Nothing under the pointer is looked for only when it decides that.
    const facts: PressFacts = { button: e.button, shift: e.shiftKey, ctrl, alt: e.altKey, mode, tool: Boolean(s.tool), traceRegion: s.dialog?.kind === "traceCanvas", empty: false };
    const needsEmpty = e.button === 0 && !mode && ctrl && !e.shiftKey && !e.altKey && !s.tool && !facts.traceRegion;
    const press = needsEmpty ? { ...facts, empty: emptyAt(x, y) } : facts;
    const kind: Drag["kind"] = pressKind(press);
    // The free-orbit key counts at the press only, and only for an orbit whose binding does not need it.
    const flip = kind === "orbit" && orbitFlip(prefs().free_orbit_key, press);
    drag.current = { kind, pointerId: e.pointerId, button: e.button, x0: x, y0: y, lastX: x, lastY: y, moved: false, flip, orbit: new OrbitDrag(), ox: x, oy: y };
    view.dragging = true;
    if (kind === "click" && e.button === 0) recorder.pressAt(x, y);
    if (kind === "click" && s.tool) toolPress(x, y);
    // With no tool out, a press on the open sketch's geometry grabs it: moving past the click threshold drags it.
    // Else a press on a selected canvas grabs it (canvasPick.ts), and one that grabbed nothing draws a box (boxSelect.ts).
    // So does one on a part that its joints leave free to move (partDrag.ts).
    else if (kind === "click" && e.button === 0 && (e.shiftKey || !(dragPress(x, y) || canvasDragPress(x, y) || partDragPress(x, y)))) boxPress(x, y);
    // Held still, the press lists everything under it, and is no click or drag any more (selectOther.ts).
    if (kind === "click" && e.button === 0) {
      holdPress(x, y, e.shiftKey || ctrl, () => {
        drag.current = null;
        view.dragging = false;
        dragCancel();
        canvasDragCancel();
        partDragCancel();
        boxCancel();
      });
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const { x, y } = local(e);
    const d = drag.current;
    const s = useStore.getState();
    const mods = { ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey };
    if (d && d.pointerId !== e.pointerId) return; // a second pointer moves nothing while a gesture runs
    // The idle readout follows the pointer over the model, not over a dialog or a panel on top of it.
    useIdlePointer.setState({ at: (e.target as Element).tagName === "CANVAS" ? { x, y } : null });
    // Alignment guides from hovered centres, midpoints and (drawing) points; a drag hides them (tracking.ts).
    trackPointer(x, y, mods, Boolean(d && d.moved && d.kind === "click" && !s.tool));
    if (d) {
      if (Math.hypot(x - d.x0, y - d.y0) > 4) {
        d.moved = true;
        holdCancel();
      }
      if (d.kind === "click" && d.button === 0 && d.moved) recorder.moveTo(x, y);
      const dx = x - d.lastX, dy = y - d.lastY;
      d.lastX = x;
      d.lastY = y;
      // With "A drag keeps the navigation it started with" off, Shift held now decides a middle drag (#9557).
      if (d.button === 1 && !prefs().nav_drag_keeps_mode && (d.kind === "orbit" || d.kind === "pan")) {
        const kind = e.shiftKey ? "orbit" : "pan";
        if (kind !== d.kind) [d.kind, d.ox, d.oy] = [kind, d.lastX, d.lastY];
      }
      if (d.kind === "orbit" && d.moved) {
        orbitDragStep(d, x, y, x - d.ox, y - d.oy, e.shiftKey);
        d.ox = x;
        d.oy = y;
      } else if (d.kind === "pan") camera.set(pan(camera.get(), dx, dy, view.height));
      else if (d.kind === "zoom") camera.set(zoomAt(camera.get(), Math.exp(dy * 0.01), camera.get().target));
      // A Trim press that moves draws a path across the pieces to remove (sketch_tools.rs trim_drag_*).
      else if (d.kind === "click" && s.tool === "sketch.trim" && d.button === 0 && d.moved) trimDragTo(x, y);
      else if (d.kind === "click" && s.tool) toolMove(x, y, mods);
      else if (d.kind === "click" && d.moved && canvasDragging()) canvasDragMove(x, y);
      else if (d.kind === "click" && d.moved && partDragging()) partDragMove(x, y);
      else if (d.kind === "click" && d.moved) {
        dragMove(x, y, mods);
        if (d.button === 0) boxMove(x, y);
      }
      return;
    }
    // Select Other's list lights the item of its row, not what lies under the list.
    if (useSelectOther.getState().list) return;
    if (s.tool) return toolMove(x, y, mods);
    // Insert Canvas draws its image where a click would place it.
    if (s.dialog?.kind === "insertCanvas") {
      const at = canvasPlacementAt(x, y);
      useCanvasPlacement.setState({ target: at.target });
      return s.setHover(at.hover);
    }
    // Over a section's handles nothing under them is hovered.
    if (s.dialog?.kind === "section" && (e.target as Element).closest?.(".extrude-grip, .move-grip, .canvas-value")) return s.setHover(null);
    if (planeDialogHover(x, y) || splitDialogHover(x, y)) return s.setHover(null);
    // Calibrate and Straighten show where a click would land.
    if (canvasPointsMove(x, y)) return s.setHover(null);
    if ((s.dialog?.kind === "extrude" && !s.dialog.pickTargets && !s.dialog.pickTo) || (s.dialog?.kind === "emboss" && !s.dialog.pickFace)) {
      // Over the extrude's or the emboss's arrow, the emboss's marker and ring, or a value box (ExtrudeArrow.tsx,
      // EmbossHandles.tsx), nothing under them is hovered.
      const onArrow = Boolean((e.target as Element).closest?.(".extrude-grip, .place-grip, .canvas-value"));
      const p = onArrow ? null : profileUnder(x, y);
      setProfileHover(p?.index ?? null);
      if (p || onArrow) return s.setHover(null);
    }
    if ((s.dialog?.kind === "pipe" || s.dialog?.kind === "sweep") && !s.dialog.pickTargets) {
      if (s.dialog.kind === "sweep" && !s.dialog.pickPath) {
        const p = sweepRegionAt(pathSketchesNow(), x, y);
        setProfileHover(p && p.sketch.stepId === s.dialog.sketch ? p.index : null);
        setPathHover(null);
        if (p) return s.setHover(null);
      } else {
        const p = pathCurveUnder(x, y);
        setPathHover(p);
        if (p) return s.setHover(null);
      }
    }
    if (s.dialog?.kind === "rib") {
      const p = pathCurveUnder(x, y);
      setPathHover(p);
      if (p) return s.setHover(null);
    }
    if (s.dialog?.kind === "coil") {
      const p = s.dialog.pickProfile ? sweepRegionAt(pathSketchesNow(), x, y) : null;
      setProfileHover(p && p.sketch.stepId === s.dialog.sketch ? p.index : null);
      if (p) return s.setHover(null);
    }
    if (s.dialog?.kind === "engrave" && !s.dialog.pickFace) {
      const id = engraveCurveUnder(x, y);
      setCurveHover(id);
      if (id) return s.setHover(null);
    }
    const sk = activeSketch();
    // Over Move/Copy's handles or its value box (SketchMoveHandles.tsx), nothing under them is hovered.
    if (sk && s.dialog?.kind === "sketchMove") return s.setHover((e.target as Element).closest?.(".move-grip, .canvas-value") ? null : sketchMoveHover(sk, x, y));
    if (!s.dialog) return s.setHover(freePick(x, y)?.sel ?? null);
    if (sk && (s.dialog.kind === "sketchPattern" || s.dialog.kind === "offset")) {
      // The Offset and Pattern dialogs take curves: a line's middle is the line there, not its midpoint.
      const hit = sketchSelAt(sk, x, y, { midpoints: false });
      if (hit?.kind === "skcurve") return s.setHover(hit);
    }
    const input = pickInput();
    s.setHover((input ? pickAt(x, y, input) : null)?.sel ?? null);
  };

  // A cancelled pointer (the browser took the gesture, the pen left) ends the drag without committing it.
  const onPointerCancel = (e: React.PointerEvent) => {
    if (drag.current && drag.current.pointerId !== e.pointerId) return;
    drag.current = null;
    view.dragging = false;
    dragCancel();
    canvasDragCancel();
    partDragCancel();
    boxCancel();
    holdCancel();
    trimDragCancel();
  };

  // The browser took the gesture's pointer away without a release reaching the viewport: the gesture ends, as a cancel,
  // so a pointer that never comes back cannot hold the viewport. After an ordinary release the gesture is already gone.
  const onLostPointerCapture = (e: React.PointerEvent) => {
    if (drag.current?.pointerId === e.pointerId) onPointerCancel(e);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (d && d.pointerId !== e.pointerId) return; // another pointer than the gesture's
    drag.current = null;
    view.dragging = false;
    holdCancel();
    if (!d) return;
    const { x, y } = local(e);
    const s = useStore.getState();
    // A Ctrl/Cmd+left press on empty space that never moved was a Ctrl+click, not an orbit: it selects as one.
    const ctrlClick = d.kind === "orbit" && d.button === 0 && !d.moved && !mode;
    if (ctrlClick) recorder.pressAt(d.x0, d.y0);
    if ((d.kind === "click" || ctrlClick) && d.button === 0) {
      recorder.releaseAt(x, y, d.moved);
      if (s.tool) return void toolClick(x, y, d.moved, { ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey });
      const toggle = e.shiftKey || e.ctrlKey || e.metaKey;
      if (d.moved && useBox.getState().box) {
        boxMove(x, y); // the release may come somewhere no move did
        return boxRelease(toggle);
      }
      if (d.moved) return void (canvasDragging() ? canvasDragRelease() : partDragging() ? partDragRelease(x, y) : dragRelease());
      boxCancel();
      dragCancel(); // a press that did not move is a click: it selects below
      canvasDragCancel();
      partDragCancel();
      // Insert Canvas: the click places the image (or says why it cannot go there).
      if (s.dialog?.kind === "insertCanvas") {
        const target = canvasPlacementAt(x, y).target;
        return target ? void placeCanvas(target) : s.say(s.dialog.decal ? DECAL_HINT : PLACE_HINT);
      }
      // Calibrate and Straighten take clicks on the image; so does Trace Region, Ctrl/Cmd or Shift adding or removing a
      // region as they add to or take from a selection.
      if (canvasPointsClick(x, y, e.ctrlKey || e.metaKey || e.shiftKey)) return;
      if (planeDialogClick(x, y, () => { const input = pickInput(); return input ? pickAt(x, y, input) : null; })) return;
      if (splitDialogClick(x, y, toggle, () => { const input = pickInput(); return input ? pickAt(x, y, input) : null; })) return;
      // The Extrude dialog takes profiles: a click on a closed region of its sketch adds or removes it.
      const dlg = s.dialog;
      if ((dlg?.kind === "pipe" || dlg?.kind === "sweep") && !dlg.pickTargets) {
        if (dlg.kind === "sweep" && !dlg.pickPath) {
          // Profile is the active input: a click on a region adds or removes it; one of another sketch starts over there
          // (upstream keeps one sketch's regions, dialogs.rs:4015-4042).
          const r = sweepRegionAt(pathSketchesNow(), x, y);
          if (r) takeRegion(r.sketch, r.index);
          return;
        }
        // Path is the active input: a click on a curve or a 3D wire adds it at the end, or takes it out (selection.rs:306-333).
        const p = pathCurveUnder(x, y);
        if (p) takeCurve(p);
        return;
      }
      if (dlg?.kind === "rib") {
        // Curves is the only input: a click on a curve adds it, or takes it out.
        const p = pathCurveUnder(x, y);
        if (p) takeCurve(p);
        return;
      }
      if (dlg?.kind === "coil" && dlg.pickProfile) {
        // Profile is the active input: a click on a region takes it; one beside every region does nothing (a round wall is
        // picked with Round Face active).
        const r = sweepRegionAt(pathSketchesNow(), x, y);
        if (r) takeRegion(r.sketch, r.index);
        return;
      }
      if (dlg && (takesPlacedPick(dlg) || jointAccepts(dlg))) return takeModel(modelAt(x, y), toggle);
      if (dlg?.kind === "engrave") {
        // Curves is the active input: a click on a drawn curve of the sketch adds or removes it.
        const id = engraveCurveUnder(x, y);
        if (id) takeCurve({ sketch: dlg.sketch!, curve: id });
        return;
      }
      if (dlg?.kind === "extrude" || dlg?.kind === "emboss") {
        const p = profileUnder(x, y);
        if (p) takeRegion(p.sketch, p.index);
        return;
      }
      // Intersect's Geometry takes other sketches' curves too (dialogs.rs INTERSECT_GEOMETRY, #10484).
      if (dlg?.kind === "intersect" && !dlg.bodies) {
        const found = referenceAt(x, y, "sketch.intersect");
        if (found && "refused" in found) return s.say(found.refused, true);
        if (found) toggleIntersectItem(found);
        return;
      }
      const sk = activeSketch();
      // A pattern dialog takes clicks in the sketch into its active input.
      if (sk && dlg?.kind === "sketchPattern") return takeSketch(sk, sketchSelAt(sk, x, y, { midpoints: false }), toggle);
      // So does Move/Copy (sketch/moveDialog.ts).
      if (sk && dlg?.kind === "sketchMove") return sketchMoveClick(sk, x, y, e.altKey || e.ctrlKey || e.metaKey);
      // The Offset dialog takes sketch curves: a click on one adds or removes it.
      if (sk && dlg?.kind === "offset") {
        return takeSketch(sk, sketchSelAt(sk, x, y, { midpoints: false }), toggle);
      }
      // A plain click repeated on one spot takes the next thing there (selectOther.ts).
      if (!dlg && !toggle && cycleClick(x, y, e.timeStamp)) return showFeatureDims(useStore.getState().selection[0] ?? null);
      const clicked = (sel: Sel | null, at: V3 | null = null) => {
        if (sel || !toggle) s.select(sel, toggle ? "toggle" : "replace");
        noteClick(x, y, toggle ? null : sel, e.timeStamp);
        if (!toggle) showFeatureDims(sel, at);
      };
      if (!dlg) {
        const found = freePick(x, y);
        return clicked(found?.sel ?? null, found?.at ?? null);
      }
      const input = pickInput();
      clickPick(input ? pickAt(x, y, input) : null, toggle);
      return;
    }
    if (d.button === 2 && !d.moved) {
      if ((e.target as Element | null)?.closest?.(".joint-symbol")) return; // it has a menu of its own (JointSymbols.tsx)
      if (s.tool) return toolEscape(); // right-click ends the pending shape (tools.rs:542-562)
      openContextMenu(e.clientX, e.clientY, x, y);
    }
  };

  /** Edit Dimensions of the feature that made a face; none for one with nothing to change (context_menu.rs, #28162). */
  const dimensionsOfFace = (sel: { readonly body: string; readonly index: number }, at: V3): MenuItem[] => {
    const now = useStore.getState().snapshot, view = now?.bodies.find((b) => b.name === sel.body && b.placement === undefined);
    const step = now && view ? featureOfFace(view, sel.index, now) : null, item = step ? editDimensionsItem(step, at) : null;
    return item && typeof item === "object" && "label" in item && !item.disabled ? [item] : [];
  };

  /** The menu of a picked corner, body or feature. */
  const pickedItems = (sel: Sel): MenuItem[] => [
    ...(sel.kind === "feature" ? [{ label: "Edit Feature", icon: "edit", run: () => void editFeature(sel.step) }, editDimensionsItem(sel.step), "sep" as const] : []),
    ...(sel.kind === "body" ? [{ label: "Measure", icon: "measure", key: "I", run: () => void start("inspect.measure") }, "sep" as const] : []),
    { label: "Clear Selection", key: "Esc", run: () => useStore.getState().select(null) },
  ];

  const openContextMenu = (cx: number, cy: number, x: number, y: number) => {
    const s = useStore.getState();
    const input = pickInput();
    const under = input ? pickAt(x, y, input) : null, part = input && !s.dialog ? shownPartOver(x, y, input, under) : null;
    const p = part ? { sel: part.sel, point: new THREE.Vector3(...part.point) } : under && !s.dialog ? { ...under, sel: pickedObject(under) } : under;
    const sketching = s.snapshot?.state.activeSketch != null, before = s.selection;
    // In a sketch its own geometry is picked first (viewport.rs): a body edge under a sketch curve does not take the menu.
    const own = sketching ? activeSketch() : null;
    const ownHit = own ? sketchSelAt(own, x, y) : null;
    // A canvas in front of what else is there takes the menu (its browser row's items).
    const canvasHere = !ownHit && !s.dialog ? canvasAt(x, y) : null;
    const canvasView = canvasHere && (!p || p.sel.kind === "plane" || p.sel.kind === "cplane" || canvasInFront(x, y, canvasHere, p.point)) ? canvasById(canvasHere.id) : null;
    if (canvasView) {
      if (!s.selection.some((q) => q.kind === "canvas" && q.id === canvasView.id)) s.select({ kind: "canvas", id: canvasView.id });
      setMenu({ x: cx, y: cy, items: [{ heading: canvasView.name }, ...canvasMenuItems(canvasView)] });
      return;
    }
    // Lists what is under the pointer; a choice there replaces what this right-click selected.
    const other: MenuItem = { label: "Select Other…", icon: "select", key: "Hold click", run: () => {
      const now = useStore.getState().snapshot;
      // An agent may have changed the design while the menu was open: an index of then names another edge now.
      if (!s.dialog && now) useStore.setState({ selection: now === s.snapshot ? before : stillSelected(before, s.snapshot, now) });
      openSelectOther(x, y);
    } };
    // A cut face takes the menu of the plane that made it, with that of the construction geometry or sketch part picked over it.
    const cut = input && !ownHit && !s.dialog ? sectionPlaneAt(x, y, input) : null;
    if (cut !== null && !sketching) {
      if (p && (part || p.sel.kind === "cplane" || p.sel.kind === "caxis" || p.sel.kind === "cpoint") && !s.selection.some((q) => sameSel(q, p.sel))) s.select(p.sel);
      return setMenu({ x: cx, y: cy, items: [other, "sep", ...cutFaceItems(cut, p?.sel ?? null), ...(part ? ["sep" as const, ...sketchPartMenuItems(part.sel.sketch)] : [])] });
    }
    if (p && !ownHit && !s.selection.some((q) => sameSel(q, p.sel)) && p.sel.kind !== "plane") s.select(p.sel);
    let items: MenuItem[];
    if (sketching) {
      const sk = activeSketch();
      const hit = sk ? sketchSelAt(sk, x, y) : null;
      if (hit && !s.selection.some((q) => sameSel(q, hit))) s.select(hit);
      const chosen = useStore.getState().selection.filter((q) => q.kind === "skpoint" || q.kind === "skcurve" || q.kind === "skcons");
      const ids = chosen.flatMap((q) => ("id" in q && q.id !== ORIGIN ? [q.id] : []));
      // A 3D curve has no Normal/Construction (upstream's wires carry no line type).
      const curves = chosen.flatMap((q) => (q.kind === "skcurve" && !(sk && isWireId(sk, q.id)) ? [q.id] : []));
      // Linked curves and points among them: Break Link makes them normal geometry (context_menu.rs:1321).
      const linkedIds = chosen.flatMap((q) => (q.kind === "skcurve" && sk?.curves.find((c) => c.id === q.id)?.link !== undefined) || (q.kind === "skpoint" && sk?.points.find((x) => x.id === q.id)?.link !== undefined) ? [(q as { id: string }).id] : []);
      const dim = chosen.length === 1 && chosen[0]!.kind === "skcons" && sk?.constraints.find((c) => c.id === (chosen[0] as { id: string }).id && "value" in c.kind) ? (chosen[0] as { id: string }).id : null;
      items = [
        ...alignmentMenuItems(useStore.getState().selection),
        ...(ids.length
          ? ([
              ...(dim ? [{ label: "Edit Dimension", icon: "dimension", run: () => startDimensionEdit(dim) }] : []),
              // An offset's distance always drives its copies: it has no driven form to toggle to.
              ...(dim && sk?.constraints.find((c) => c.id === dim)?.kind.kind !== "offset_distance" ? [{ label: "Toggle Driven Dimension", icon: "dimension", run: () => void toggleDrivenDimension(dim) }] : []),
              ...(dim && sk && showsDiameter(asModel(sk), sk.constraints.find((c) => c.id === dim)!) !== null ? [{ label: "Toggle Radius / Diameter", icon: "dimension", run: () => void toggleDiameter(dim) }] : []),
              ...(curves.length ? [{ label: "Normal/Construction", icon: "construction", key: "X", run: () => void start("sketch.construction") }] : []),
              ...(linkedIds.length ? [{ label: "Break Link", icon: "sketch_break", run: () => void breakLinks(linkedIds) }] : []),
              ...(sk && ids.some((id) => patternOfEntity(sk, id)) ? [{ label: "Edit Pattern", icon: "sketch_rect_pattern", run: () => void editPatternOf(sk, ids.find((id) => patternOfEntity(sk, id))!) }] : []),
              { label: "Delete", icon: "delete", key: "Del", run: () => void deleteSketchSelection() },
              "sep",
            ] as MenuItem[])
          : []),
        { label: "Line", icon: "line", key: "L", run: () => void start("sketch.line") },
        { label: "2-Point Rectangle", icon: "rect", key: "R", run: () => void start("sketch.rectangle.two_point") },
        { label: "Center Diameter Circle", icon: "circle", key: "C", run: () => void start("sketch.circle.center") },
        { label: "3-Point Arc", icon: "arc3", run: () => void start("sketch.arc.three_point") },
        { label: "Sketch Dimension", icon: "dimension", key: "D", run: () => void start("sketch.dimension") },
        "sep",
        { label: "Finish Sketch", icon: "finish", run: () => void finishSketch() },
        { label: "Cancel Sketch", icon: "sketch_cancel", run: () => void cancelSketch() },
        "sep",
        { label: "Undo", key: "Ctrl+Z", run: () => void start("edit.undo") },
        { label: "Redo", key: "Ctrl+Y", run: () => void start("edit.redo") },
      ];
    } else if (p?.sel.kind === "edge") {
      items = [
        { label: "Fillet", icon: "fillet", key: "F", run: () => void start("solid.fillet") },
        { label: "Chamfer", icon: "chamfer", run: () => void start("solid.chamfer") },
        "sep",
        { label: "Measure", icon: "measure", key: "I", run: () => void start("inspect.measure") },
        "sep",
        { label: "Clear Selection", key: "Esc", run: () => s.select(null) },
      ];
    } else if (p?.sel.kind === "face") {
      const meshBody = s.snapshot?.bodies.find((b) => b.name === (p.sel as { body: string }).body && b.mesh)?.name;
      items = [
        ...(meshBody ? [{ label: "Convert Mesh", icon: "import", run: () => void convertMesh(meshBody) }, "sep" as const] : []),
        { label: "Create Sketch", icon: "sketch", run: () => { const sel = p.sel as { body: string; index: number }; const face = faceRef(sel.body, sel.index); if (face) void createSketchOn({ face: face.ref }, face.label); else s.say(meshFaceRefusal("Create Sketch", sel.body) ?? "Create Sketch: this face has no stable reference yet (it was not made by an extrude)", true); } },
        ...(SHOW_UNPORTED ? [{ label: "Extrude", icon: "extrude", key: "E", unported: unported().extrudeFace }] : []),
        { label: "Offset Plane", icon: "plane", run: () => void start("construct.plane.offset") },
        { label: "Shell", icon: "shell", run: () => void start("solid.shell") },
        { label: "Split Body", icon: "split_body", run: () => void start("solid.split_body") },
        sectionViewItem(p.sel, p.placement),
        ...dimensionsOfFace(p.sel, p.point.toArray() as V3),
        "sep",
        { label: "Measure", icon: "measure", key: "I", run: () => void start("inspect.measure") },
        "sep",
        { label: "Clear Selection", key: "Esc", run: () => s.select(null) },
      ];
    } else if (p?.sel.kind === "region" || p?.sel.kind === "excurve" || p?.sel.kind === "expoint") {
      items = [...sketchPartMenuItems(p.sel.sketch), "sep", { label: "Clear Selection", key: "Esc", run: () => s.select(null) }];
    } else if (p?.sel.kind === "occurrence" && s.snapshot && occurrenceAt(p.sel.path, s.snapshot)) {
      const { path } = p.sel;
      items = [{ heading: placeLabel(path, s.snapshot) }, ...occurrenceMenuItems(occurrenceAt(path, s.snapshot)!, path), "sep", { label: "Clear Selection", key: "Esc", run: () => s.select(null) }];
    } else if (p?.sel.kind === "cplane" || p?.sel.kind === "caxis" || p?.sel.kind === "cpoint") {
      items = datumMenuItems(p.sel.step);
    } else if (p?.sel.kind === "plane") {
      const name = p.sel.name;
      items = [{ label: "Create Sketch", icon: "sketch", run: () => void createSketchOn(name) }, sectionViewItem(p.sel)];
    } else {
      items = p?.sel.kind === "vertex" || p?.sel.kind === "body" || p?.sel.kind === "feature" ? pickedItems(p.sel) : emptySpaceItems({ fit: fitView, home: () => camera.animateTo({ ...camera.get(), ...HOME }), showOrigin: s.showOrigin, setShowOrigin: s.setShowOrigin });
    }
    // The rules that start from what is selected now, before the last group (Clear Selection).
    if (!sketching && !s.dialog) {
      const rules = selectMenuItems(useStore.getState().selection);
      if (rules.length) items = [...items.slice(0, -1), ...rules, ...items.slice(-1)];
    }
    if ((p || ownHit) && !ownPress(s.dialog)) {
      items = [other, "sep", ...items];
    }
    // Repeat the last tool or dialog first (context_menu.rs viewport_items, upstream #3045).
    const last = lastCommand();
    if (last) items = [{ label: `Repeat ${label(last)}`, icon: "redo", key: "Shift+R", disabled: disabledReason(last), run: () => void repeatLast() }, "sep", ...items];
    setMenu({ x: cx, y: cy, items });
  };

  const onWheel = (e: React.WheelEvent) => {
    view.wheelAt = performance.now();
    const { x, y } = local(e);
    const c = camera.get();
    // A trackpad swipe pans, Shift+swipe orbits; a wheel notch or a pinch zooms (gestures.ts, upstream #4834, #3446), and
    // every unmodified vertical step with Preferences › Navigation › Scroll wheel in the browser on Always zoom (#16464).
    // A steady smooth-scrolling wheel is offered Always zoom once (wheelHint.ts).
    feedWheelHint(sampleOf(e.nativeEvent));
    const action = wheelAction(e, e.timeStamp, prefs().browser_scroll_wheel);
    if (action === "pan") return camera.set(pan(c, -e.deltaX, -e.deltaY, view.height));
    if (action === "orbit") {
      // The trackpad's orbit takes the Orbit style preference; the free-orbit key is a mouse drag's (navigation.rs orbit).
      const p = prefs();
      const [dx, dy] = [-e.deltaX, -e.deltaY];
      return camera.set(p.arcball_orbit ? arcballStep(c, x, y, dx, dy, view.width, view.height, p.arcball_sensitivity) : orbitStep(c, dx, dy, p, p.free_orbit));
    }
    // Anchor: the face under the cursor (a section's cut face too, which picks its body), else the cursor ray on the plane through the target (navigation.rs:132-145).
    const input = pickInput();
    const hit = input ? pickAt(x, y, { ...input, accept: new Set(["face", "body"]), planeSize: 0 }) : null;
    const anchor: V3 = hit ? (hit.point.toArray() as unknown as V3) : (onPlane(x, y, c.target, back(c)) ?? c.target);
    const steps = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
    const factor = Math.exp(steps * (e.ctrlKey ? 0.01 : 0.0015)); // pinch arrives as a wheel with Ctrl
    camera.set(zoomAt(c, factor, anchor));
  };

  const statusVisible = status && Date.now() - status.at < 6000;

  return (
    <div
      ref={ref}
      className={`viewport ${busy ? "busy" : ""}`}
      onPointerDown={onPointerDown}
      // A tool's click keeps the keyboard in its value box (a corner tool's radius, the Dimension tool's value), as
      // upstream's boxes keep it: the press would otherwise take focus off the box and the typed value would be lost.
      onMouseDown={(e) => {
        const box = document.activeElement as HTMLElement | null;
        if (useStore.getState().tool && box?.matches?.(".valuebox, .dimeditor") && !(e.target as HTMLElement).closest?.("input")) e.preventDefault();
        // A press on another dimension keeps the open editor, so its double-click applies the typed value first.
        else if (box?.matches?.(".dimeditor") && !(e.target as HTMLElement).closest?.("input")) {
          const sk = activeSketch(), { x, y } = local(e);
          if (sk && sketchSelAt(sk, x, y)?.kind === "skcons") e.preventDefault();
        }
      }}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onPointerLeave={() => (useStore.getState().setHover(null), useIdlePointer.setState({ at: null }), trackLeave())}
      onDoubleClick={(e) => {
        // A double-click on a dimension edits its value (dim_view.rs).
        const sk = activeSketch();
        const { x, y } = local(e);
        // On construction geometry it edits that (viewport.rs double-click edits a feature).
        if (!sk && !useStore.getState().dialog) {
          const sel = freePick(x, y)?.sel;
          if (sel?.kind === "cplane" || sel?.kind === "caxis" || sel?.kind === "cpoint") void editFeature(sel.step);
        }
        if (!sk || useStore.getState().tool) return;
        const hit = sketchSelAt(sk, x, y);
        // A pattern's glyph opens the pattern's dialog (sketch_modify_ui.rs double_click_pattern), a dimension its editor.
        if (hit?.kind === "skcons") {
          if (!editPatternOf(sk, hit.id)) void switchDimensionEdit(hit.id);
        }
        // A double-click on a curve selects its whole chain, which Mirror and Move then take (upstream #8390).
        else if (hit?.kind === "skcurve") useStore.setState({ selection: curveChain(sk, hit.id).map((id) => ({ kind: "skcurve" as const, id })) });
      }}
      onWheel={onWheel}
      onContextMenu={(e) => e.preventDefault()}
      style={{ cursor: mode && !busy ? "move" : undefined }}
    >
      <Canvas camera={view.camera} frameloop="demand" gl={{ antialias: true, alpha: true }} dpr={[1, 2]} style={{ position: "absolute", inset: 0 }}>
        <Sync />
        <AgentViewHost />
        <CameraAnimator />
        {/* An open sketch shows its grid unless its Sketch Grid is off; outside a sketch the Grid switch decides
            (viewport.rs build_sketch_scene, grid_shown; upstream be9ecd4d0c). */}
        {(activeFrame ? sketchGridOn : showGrid) && <Grid frame={activeFrame} />}
        <group userData={{ previewChrome: true }}>
          {(showOrigin || planesXray || canvasPlane) && <Origin xray={planesXray} hover={hover} />}
          <ConstructionPlanes xray={planesXray} />
          <ConstructionLines xray={isPlaneDialog(dialog) || (picksLine(dialog) && dialog.active === "axis")} />
          <CanvasImages />
          <PaintImages />
        </group>
        {bodies.map(({ view: b, tint, added }) => {
          const m = drawn?.bodies.get(b)?.mesh ?? meshOf(b.meshId);
          return m && !hidden.has(b.name) ? <Carried key={`${b.name}-${b.meshId}-${b.placement ?? 0}`} view={b}><Body view={b} mesh={m} tint={tint} added={added} hover={hovered.body && "body" in hovered.body && hovered.body.body === b.name ? hovered.body : (hoverParts.find((x) => x.kind === "body" && x.body === b.name) ?? null)} selection={litSelection} whole={wholeLook(b)} style={visualStyle} /></Carried> : null;
        })}
        {drawn && bodies.map(({ view: b, tint }) => {
          const cut = drawn.bodies.get(b);
          if (!cut?.caps.length || hidden.has(b.name)) return null;
          const lit = wholeLook(b) ?? (litSelection.some((x) => x.kind === "body" && x.body === b.name) ? "selected" : (hovered.body?.kind === "body" && hovered.body.body === b.name) || hoverParts.some((x) => x.kind === "body" && x.body === b.name) ? "hover" : null);
          return <Carried key={`${b.name}-${b.placement ?? 0}`} view={b}><SectionCaps view={b} cut={cut} hatch={drawn.state.hatch ? (drawn.hatches.get(b) ?? 0) : null} tint={tint} lit={lit} style={visualStyle} /></Carried>;
        })}
        <group userData={{ previewChrome: true }}>
          {hovered.over && hoverOverMesh && (hovered.over.kind === "edge"
            ? <EdgeHighlight mesh={hoverOverMesh} index={hovered.over.index} kind="hover" />
            : <FaceHover mesh={hoverOverMesh} index={hovered.over.index} tint={hoverOverTint} />)}
          {hoverParts.map((x) => {
            const b = x.kind === "face" ? snap?.bodies.find((q) => q.name === x.body && q.placement === undefined) : undefined, m = b && cutDesign(useStore.getState()).meshes.get(b.meshId);
            return m && x.kind === "face" && !hidden.has(x.body) ? <FaceHover key={`${x.body}-${x.index}`} mesh={m} index={x.index} tint="normal" /> : null;
          })}
          {throughMesh && seenThrough?.sel.kind === "face" && <ThroughFaces mesh={throughMesh} index={seenThrough.sel.index} />}
          {throughMesh && seenThrough?.sel.kind === "body" && hidden.has(seenThrough.sel.body) && <ThroughFaces mesh={throughMesh} index={null} />}
          {throughMesh && seenThrough?.sel.kind === "edge" && hidden.has(seenThrough.sel.body) && <EdgeHighlight mesh={throughMesh} index={seenThrough.sel.index} kind="hover" />}
          {sketches.map((k) => {
            const active = k.stepId === snap?.state.activeSketch;
            const lit = active ? sketchLit : k.stepId === dialogSketch && profileLit ? profileLit : (pathLit.get(k.stepId) ?? partLit.get(k.stepId));
            return <Sketch key={k.stepId + (active ? "-a" : "")} sketch={k} active={active} {...(lit ? { lit } : {})} />;
          })}
          <ToolPreview />
          <EvidenceOverlay />
          <AgentMarks3D />
          {dialog?.kind === "insertSvg" && <InsertSvgGhost />}
        </group>
      </Canvas>
      <Compass home={designHome} />
      <NavBar mode={mode} setMode={setMode} />

      <SectionStatus />
      {statusVisible && (
        <div className={`overlay-chip ${status.error ? "error" : ""}`} title="Click for all messages of this session" onPointerDown={(e) => e.stopPropagation()} onClick={() => console.table(useStore.getState().messages)}>
          {status.text}
        </div>
      )}
      <SketchOverlay />
      <FeatureDimsOverlay />
      <CornerMarks />
      <JointSymbols />
      <BoxOverlay />
      <ToolOverlay />
      <IdleReadout />
      <TrackingOverlay />
      <ReplayOverlay />
      <DragSnapOverlay />
      <ReferenceOverlay />
      <CanvasPointsOverlay />
      <TraceRegionOverlay />
      <AgentNote />
      <AgentAsk />
      <ExtrudeArrow />
      <SectionHandles />
      <EmbossHandles />
      <SketchMoveHandles />
      <SketchPalette />
      <DialogDock />
      <SketchReportWindow />
      <DesignPropertiesWindow />
      <AskWindow />
      <ParametersWindow />
      <DemosLink />
      <DemoBanner />
      <WheelHintNotice />
      <LinksNotice />
      <JointsNotice />
      <SelectOther />
      {menu && <Menu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {!ready && <div className={`startup ${startError ? "error" : ""}`}>{startError ?? "Starting the CAD runtime…"}</div>}
      {kernelLoading && <div className="kernel-loading" role="status">Sketching is ready. Solid modelling is still loading (OpenCascade)…</div>}
    </div>
  );
}
