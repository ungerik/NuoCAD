// The session track (docs/plans/2026-11-18-construction-replay.md step 4): how a person worked, beside the log of what
// they built. One JSON line per event, keyed by the log revision it happened at: the camera at each commit and where a
// move stopped, the viewport size, the selection, the active tool and tab, a dialog and its field values, display
// settings (hidden bodies, the origin, theme and snap; the sketches whose projected geometry is hidden, the construction
// drawing mode and the sketch the Sketch Report window shows), the Section Analysis on show, and attempts that never landed (a refusal the status line showed). It is a sidecar in the project file
// (`sessions/<id>.jsonl`), never log entries: a camera move in the log would advance the revision other writers check
// and make a regression replay depend on how someone orbited. Its header names the log (the operationId of its first
// entry) and the revisions it spans, so it is refused against another log. Deleting it loses nothing of the design.

import { MODEL_RANGE_MM } from "../sketch/model";
import { ALSO_EXPORT, DESIGN_KEYS, MAX_TOTAL_BYTES } from "../ops/metadata";
import { isSectionState, NO_SECTION, sameSection, type SectionState } from "../ops/section";
import { MAX_EXPRESSION_BYTES } from "../ops/parameters";
import { readCard } from "../ops/materialCard";
import { choiceLabel } from "./compareDesigns";
import { CHAMFER_CORNERS, CHAMFER_TYPES } from "./dialogs/calls";
import { datumInputs, datumLabel, datumValues, defaultAngle, DEFAULTS } from "./dialogs/datums";
import { isAutoCommand, isDatumCommand, MAX_AVERAGE } from "../ops/construct";
import { SHELL_DIRECTIONS } from "./dialogs/shellCalls";
import { CUT_WITH, moreInput } from "./dialogs/splitCalls";
import { useStore, type Dialog, type Sel } from "./store";
import { activeSketch } from "./sketch/tools";
import { drawingLineType, onDrawingLineType } from "./sketch/lineType";
import { keptAxisName } from "./dialogs/bodyMotion";
import { PATTERN_DISTANCES, solidPatternFields } from "./dialogs/solidPattern";
import { hasPatternDialog } from "../ops/bodyPattern";
import { fieldBodies, type StepPick } from "./dialogs/stepPicks";
import { axisNow, axisText, placeLabel, placeTexts, PRIMITIVE_FIELDS, sizeFields } from "./dialogs/primitiveCalls";
import { isPrimitive, standsOnBase } from "../ops/primitives";
import { back, camera, type OrbitCamera, type V3 } from "./viewport/camera";
import { onPlane, view } from "./viewport/view";
import { MAX_TRACK_EVENTS, serializeTrack, TRACK_SCHEMA, type LogId, type TrackHeader } from "../project/track-file";

export { MAX_TRACK_EVENTS };

export { logIdOf, serializeTrack, TRACK_SCHEMA, type LogId, type TrackHeader } from "../project/track-file";

export type TrackEvent = { readonly rev: number; /** ms since the track started */ readonly t: number } & (
  | { readonly kind: "camera"; readonly camera: OrbitCamera }
  | { readonly kind: "viewport"; readonly width: number; readonly height: number }
  | { readonly kind: "selection"; readonly selection: readonly Sel[] }
  | { readonly kind: "tool"; readonly tool: string | null }
  | { readonly kind: "tab"; readonly tab: string }
  | { readonly kind: "dialog"; readonly dialog: Dialog | null }
  /** The Design Properties window (store `properties`), a window beside the command dialog: whether it is open, and on
   *  the close its OK made (a step landed) what that applied (each changed property's text, empty when removed: the
   *  step's values, which the log holds anyway). What is typed in it is not recorded: the track is saved and shared with
   *  the design, and a draft cancelled or refused stays the person's own (and a licence typed over keystroke by
   *  keystroke would grow the file by its whole text each time). */
  | { readonly kind: "properties"; readonly open: boolean; readonly applied?: Readonly<Record<string, string>> }
  /** `projected` (sketches whose linked geometry is hidden), `construction` (the drawing mode) and `report` (the sketch
   *  the Sketch Report window shows) came with the sketch packages: a track recorded before has none of them. `grid`
   *  (sketches whose Sketch Grid is hidden) came with the b01cd951 port; a track recorded before has none. */
  | { readonly kind: "display"; readonly hidden: readonly string[]; readonly origin: boolean; readonly theme: string; readonly snap: boolean; readonly planes?: readonly string[]; readonly projected?: readonly string[]; readonly construction?: boolean; readonly report?: string | null; readonly grid?: readonly string[] }
  /** The Section Analysis on show from here on (null: none), which no log entry holds; a track recorded before 2026-12-27
   *  has none, and its replay shows the design whole (section/replayed.ts). */
  | { readonly kind: "section"; readonly section: SectionState | null }
  | { readonly kind: "refused"; readonly text: string }
  /** What a demo says about the step it is about to make (its calls file's `say`): a replay shows it while that step
   *  plays. */
  | { readonly kind: "caption"; readonly text: string }
  /** A press released where it was made, in model coordinates: on the open sketch's plane, else on the plane through
   *  the camera's target facing the view (so the same camera puts it back on the same pixel). */
  | { readonly kind: "click"; readonly at: V3 }
  /** A press that moved before its release: its path, sampled. */
  | { readonly kind: "drag"; readonly path: readonly V3[] }
);

/** Points a recorded drag keeps at most (a long drag is thinned evenly). */
export const MAX_DRAG_POINTS = 64;

/** A viewport pixel in model coordinates, as the track records a click. */
export function worldAt(x: number, y: number): V3 | null {
  const sk = activeSketch();
  if (sk) return onPlane(x, y, sk.frame.origin, sk.frame.normal);
  const c = camera.get();
  return onPlane(x, y, c.target, back(c));
}

/** The presses and drags that made the entry shown at revision `rev` (they happened at the revision before it). */
export function picksFor(events: readonly TrackEvent[], rev: number): (Extract<TrackEvent, { kind: "click" }> | Extract<TrackEvent, { kind: "drag" }>)[] {
  return events.filter((e): e is Extract<TrackEvent, { kind: "click" | "drag" }> => (e.kind === "click" || e.kind === "drag") && e.rev === rev - 1);
}

/** The caption of the step shown at revision `rev` (said at the revision before it), or null. */
export function captionFor(events: readonly TrackEvent[], rev: number): string | null {
  return events.find((e): e is Extract<TrackEvent, { kind: "caption" }> => e.kind === "caption" && e.rev === rev - 1)?.text ?? null;
}

/** The rows of a dialog that joins, cuts or intersects, with the bodies it does that to; none for a new body. */
const operationFields = (d: { readonly operation?: string | undefined; readonly targets?: readonly string[] | undefined; readonly features?: readonly StepPick[] | undefined }): [string, string][] =>
  d.operation && d.operation !== "new" ? [["Operation", d.operation === "join" ? "Join" : d.operation === "cut" ? "Cut" : "Intersect"], ...(fieldBodies(d.targets ?? [], d.features) ? [["Targets", fieldBodies(d.targets ?? [], d.features)] as [string, string]] : [])] : [];

/** A recorded dialog as label and value pairs, for the card a replay shows: what the step was made with. */
export function dialogFields(d: Dialog): [string, string][] {
  switch (d.kind) {
    case "createSketch":
      return [];
    case "extrude":
      return [
        // Extent Type: the distance, Through All, or the To object and its offset.
        ...((d.extent === "all"
          ? [["Extent", "Through All"]]
          : d.extent === "to"
            ? [["To Object", d.to?.label ?? "none"], ...(d.toOffset?.trim() ? [["To Offset", d.toOffset]] : [])]
            : [["Distance", d.distance]]) as [string, string][]),
        ["Direction", d.direction === "symmetric" ? "Symmetric" : d.direction === "two" ? "Two Sides" : "One side"],
        ...(d.reverse ? ([["Reverse", "yes"]] as [string, string][]) : []),
        ...(d.direction === "two" ? ([d.extent2 === "all" ? ["Extent 2", "Through All"] : ["Distance 2", d.distance2 ?? ""]] as [string, string][]) : []),
        ...(d.taper?.trim() ? ([["Taper Angle", d.taper]] as [string, string][]) : []),
        ...(d.direction === "two" && d.taper2?.trim() ? ([["Taper Angle 2", d.taper2]] as [string, string][]) : []),
        ["Profiles", d.all ? "All profiles" : String(d.profiles.length)],
        ...(d.operation && d.operation !== "new"
          ? ([["Operation", d.operation === "join" ? "Join" : d.operation === "cut" ? "Cut" : "Intersect"]] as [string, string][])
          : []),
        ...(d.operation && d.operation !== "new" && fieldBodies(d.targets ?? [], d.features) ? ([["Targets", fieldBodies(d.targets ?? [], d.features)]] as [string, string][]) : []),
      ];
    case "combine":
      return [
        ["Target", d.target ?? "none"],
        ["Tools", fieldBodies(d.tools, d.features) || "none"],
        ["Operation", d.operation === "cut" ? "Cut" : d.operation === "intersect" ? "Intersect" : "Join"],
        ...(d.keepTools ? ([["Keep Tools", "yes"]] as [string, string][]) : []),
      ];
    case "moveBodies":
      return [
        ["Bodies", fieldBodies(d.bodies, d.features) || "none"],
        ...([["X Distance", d.x], ["Y Distance", d.y], ["Z Distance", d.z], ["Angle", d.angle]] as [string, string][]),
        ["Axis", d.axis === "kept" ? keptAxisName(d.keptAxis) : d.axis],
        ...(d.about ? ([["Axis Line", d.about.label]] as [string, string][]) : []),
        ...(d.copy ? ([["Create Copy", "yes"]] as [string, string][]) : []),
      ];
    case "mirrorBodies":
      return [["Bodies", d.bodies.join(", ") || "none"], ["Mirror Plane", d.plane?.label ?? "none"], ["Operation", d.combine ? "Join" : "New Body"]];
    case "solidPattern":
      return solidPatternFields(d);
    case "fillet":
      if (d.type === "full_round") return [["Type", "Full round"], ["Faces", d.faces?.map((f) => f.label).join(", ") || "none"]];
      return [["Radius", d.radius], ["Edges", d.all !== undefined ? "All edges" : d.edges.map((e) => e.label).join(", ") || "none"]];
    case "chamfer":
      return [
        ["Chamfer Type", CHAMFER_TYPES[d.size]],
        ["Distance", d.distance],
        ...(d.size === "two" ? ([["Distance 2", d.distance2]] as [string, string][]) : d.size === "angle" ? ([["Angle", d.angle]] as [string, string][]) : []),
        ...(d.size !== "equal" && d.flip ? ([["Flip", "yes"]] as [string, string][]) : []),
        ...(d.size === "equal" && d.corner === "chamfer" ? ([["Corners", CHAMFER_CORNERS.chamfer]] as [string, string][]) : []),
        ["Edges", d.all !== undefined ? "All edges" : d.edges.map((e) => e.label).join(", ") || "none"],
      ];
    case "shell":
      return [["Faces/Body", d.faces.map((f) => f.label).join(", ") || (d.body ?? "none")], ["Thickness", d.thickness], ["Direction", SHELL_DIRECTIONS[d.direction]], ...(d.tangentChain ? ([["Tangent Chain", "yes"]] as [string, string][]) : [])];
    case "splitBody": {
      const more = moreInput(d);
      return [
        ["Result", d.keepOne ? "Keep One Piece" : "Keep All Pieces"],
        ["Body to split", d.body ?? "none"],
        [d.keepOne ? "Trimming Planes" : "Splitting tool", d.tools.map((t) => t.label).join(", ") || "none"],
        ...(!d.keepOne && d.tools[0]?.kind === "face" ? ([["Cut with", CUT_WITH[d.cutWith]]] as [string, string][]) : []),
        ...(more === "faces" && d.faces.length ? ([["Other tool faces", d.faces.map((f) => f.label).join(", ")]] as [string, string][]) : []),
        ...(more === "bodies" && d.bodies.length ? ([["Other bodies", d.bodies.join(", ")]] as [string, string][]) : []),
      ];
    }
    case "measure":
      return [["Items", String(d.items.length)]];
    case "emboss":
      return [
        ["Type", d.mode === "deboss" ? "Deboss" : "Emboss"],
        ["Depth", d.depth],
        ["Profiles", d.all ? "All profiles" : String(d.profiles.length)],
        ...(d.face ? ([["Target Face", d.face.label]] as [string, string][]) : []),
        ...([["Offset X", d.offsetX], ["Offset Y", d.offsetY], ["Angle", d.angle]] as [string, string][]).filter(([, v]) => v.trim() !== ""),
      ];
    case "engrave":
      return [
        ["Tool", d.shape === "v" ? "V bit" : d.shape === "ball" ? "Ball end" : "Flat end"],
        ...(d.shape === "v" ? ([["Angle", d.angle], ...(d.tip.trim() ? [["Tip Diameter", d.tip]] : [])] as [string, string][]) : ([["Diameter", d.diameter]] as [string, string][])),
        ["Depth", d.depth],
        ["Curves", d.curves.length ? d.curves.join(", ") : "All curves"],
        ...(d.face ? ([["Target Face", d.face.label]] as [string, string][]) : []),
      ];
    case "pipe":
    case "sweep": {
      const op = operationFields(d);
      const path: [string, string] = ["Path", d.path.map((x) => x.curve).join(", ") || "none"];
      if (d.kind === "pipe") return [path, ["Diameter", d.diameter], ["Type", d.hollow ? "Hollow" : "Solid"], ...(d.hollow ? ([["Wall", d.wall]] as [string, string][]) : []), ...op];
      const orientation = d.orientation === "parallel" ? "Keep as Drawn" : d.orientation === "direction" ? "Follow Direction" : "Turn with Path";
      return [["Profiles", d.all ? "All profiles" : String(d.profiles.length)], path, ["Orientation", orientation], ...(d.twist?.trim() ? ([["Twist", d.twist]] as [string, string][]) : []), ...op];
    }
    case "sketchPattern":
      return d.command === "sketch.pattern.circular"
        ? [["Quantity", d.count], ["Total angle", d.angle], ["Entities", String(d.entities.length)]]
        : [["Quantity", `${d.count} × ${d.count2}`], ["Spacing", `${d.spacing}, ${d.spacing2}`], ["Entities", String(d.entities.length)]];
    case "sketchMove":
      if (d.spatial)
        return [
          ["3D Manipulator", "yes"],
          ...(["X", "Y", "Z"] as const).map((a, i): [string, string] => [`${a} Distance`, d.move3[i]!]),
          ...(["X", "Y", "Z"] as const).map((a, i): [string, string] => [`${a} Rotation`, d.turn3[i]!]),
          ...(d.copy ? ([["Create Copy", "yes"]] as [string, string][]) : []),
          ["Entities", String(d.entities.length)],
        ];
      return [
        ["X Distance", d.x],
        ["Y Distance", d.y],
        ...(d.threeD ? ([["Z Distance", d.z]] as [string, string][]) : []),
        ["Angle", d.angle],
        ...(d.center ? ([["Center", "point" in d.center ? d.center.point : `(${d.center.at[0]}, ${d.center.at[1]})`]] as [string, string][]) : []),
        ...(d.copy ? ([["Create Copy", "yes"]] as [string, string][]) : []),
        ["Entities", String(d.entities.length)],
      ];
    case "offset":
      return [
        ["Distance", d.distance],
        ["Direction", d.mode === "symmetric" ? "Symmetric" : d.mode === "two" ? "Two Sides" : "One Side"],
        ...(d.mode === "two" ? ([["Distance 2", d.distance2]] as [string, string][]) : []),
        ...(d.flip ? ([["Flip", "yes"]] as [string, string][]) : []),
        ...(d.chain ? [] : ([["Chain", "off"]] as [string, string][])),
        ["Curves", String(d.curves.length)],
      ];
    case "intersect":
      return [
        ["Select", d.bodies ? "Bodies" : "Geometry"],
        ["Items", d.items.map((i) => i.label).join(", ") || "none"],
        ...(d.projectionLink ? [] : ([["Projection Link", "off"]] as [string, string][])),
      ];
    case "insertSvg":
      return [
        ["File", d.file],
        ["Place by", d.align === "center" ? "Middle" : "File origin"],
        ["At", `${d.x}, ${d.y}`],
        ["Scale", d.scale],
        ["Angle", d.angle],
        ["Simplify", d.auto ? "Auto" : d.simplify],
      ];
    case "insertCanvas":
      return [
        ["File", d.file],
        ...(d.svg ? ([["Resolution", d.resolution]] as [string, string][]) : []),
        ...(d.frame ? ([["Frame", "yes"]] as [string, string][]) : []),
      ];
    case "editCanvas":
      return [["Name", d.name], ["Centre", `${d.x}, ${d.y}`], ["Width", d.width], ["Angle", d.angle], ["Opacity", d.opacity]];
    case "calibrateCanvas":
      return [["Point A", d.a.join(", ")], ["Point B", d.b.join(", ")], ["Distance", d.distance]];
    case "straightenCanvas":
      return [["Point A", d.a.join(", ")], ["Point B", d.b.join(", ")], ["Edge direction", d.direction === "angle" ? `${d.angle}°` : d.direction === "vertical" ? "Vertical" : "Horizontal"]];
    case "traceCanvas":
      return [["Regions", d.points.map((p) => `(${p[0]}, ${p[1]})`).join(" ") || "none"], ["Tolerance", d.tolerance]];
    case "redefine":
      return [["Plane", d.planeLabel ?? "none"], ["Facing", d.flip === "keep" ? "as before" : d.flip === "plane" ? "the plane's side" : `turned about ${d.flip}`]];
    case "offsetPlane":
      return [["Plane", d.base?.label ?? "none"], d.through ? ["Through point", d.through.label] : ["Distance", d.distance], ...(d.reverse ? ([["Reverse normal", "yes"]] as [string, string][]) : [])];
    case "anglePlane":
      return [
        ...(d.base ? ([["Plane", d.base.label]] as [string, string][]) : []),
        ["Axis", d.axis?.label ?? "none"],
        ["Angle", d.angle],
        ...(d.directionOnly ? ([["Use axis direction only", "yes"], ["Pivot", d.pivot?.label ?? "the plane's origin"]] as [string, string][]) : d.base && d.throughAxis ? ([["Through the axis", "yes"]] as [string, string][]) : []),
        ...(d.reverse ? ([["Reverse normal", "yes"]] as [string, string][]) : []),
      ];
    case "datum":
      return [
        ...datumInputs(d.command).flatMap((x): [string, string][] => (x.optional && !d.picks[x.key]?.length ? [] : [[x.label, (d.picks[x.key] ?? []).map((p) => p.label).join(", ") || "none"]])),
        ...datumValues(d).map((v): [string, string] => {
          switch (v) {
            case "t": return ["Position", d.t ?? DEFAULTS.t];
            case "angle": return ["Angle", d.angle ?? defaultAngle(d.method ?? d.command)];
            case "distance": return ["Distance", d.distance ?? DEFAULTS.distance];
            case "chain": return ["Tangent chain", d.chain ? "yes" : "no"];
            case "along": return ["Orientation", d.along ? "Along the path" : "Across the path"];
            case "otherSide": return ["Other crossing", d.otherSide ? "yes" : "no"];
          }
        }),
        ...(d.reverse ? ([[d.command.startsWith("construct.axis") ? "Reverse direction" : "Reverse normal", "yes"]] as [string, string][]) : []),
      ];
    case "section":
      return [["Plane", d.base?.label ?? "none"], ["Distance", d.distance], ["X Angle", d.xAngle], ["Y Angle", d.yAngle], ["Keep", d.keep === "slice" ? `Slice ${d.thickness}` : d.keep === "other" ? "Other side" : "This side"], ...(d.hatch ? [] : ([["Hatch lines", "no"]] as [string, string][]))];
    case "interference":
      return [
        ["Bodies", d.bodies.join(", ") || "All bodies"],
        ...([["Clearance", d.clearance], ["Pair", d.pair ?? ""], ["Reason", d.reason], ["Minimum gap", d.minimum], ["Requirement", d.prose]] as [string, string][]).filter(([, v]) => v !== ""),
      ];
    case "centerOfMass":
      return [["Bodies", d.bodies.join(", ") || "All bodies"]];
    case "material":
      return [[d.component !== null ? "Component" : "Bodies", d.component ?? (d.bodies.join(", ") || "none")], ["Material", d.material ?? "as it is"], ...(d.draft ? [["Name", d.draft.name], ["Density", d.draft.density]] as [string, string][] : [])];
    case "compareBodies":
      return [["First", d.a ?? "none"], ["Second", d.b ?? "none"], ["Tolerance", d.tolerance]];
    case "compareDesigns":
      return [["First", choiceLabel(d.a)], ["Second", choiceLabel(d.b)], ["Tolerance", d.tolerance]];
    case "appearance":
      return [
        [d.faces ? "Faces" : "Bodies", d.faces ? d.picks.map((p) => p.label).join(", ") || "none" : d.bodies.join(", ") || "none"],
        ["Appearance", d.look ?? "Custom"],
        ["Color", d.color],
        ["Opacity", d.opacity],
      ];
    case "rib":
      return [
        ["Curves", d.path.map((x) => x.curve).join(", ") || "none"],
        ["Direction", d.normal ? "Normal" : "In plane"],
        ["Thickness", d.thickness],
        ["Depth", d.depth.trim() || "to the next face"],
        ["Operation", d.newBody ? "New Body" : "Join"],
        ...(d.draft.trim() ? ([["Draft angle", d.draft], ...(d.pull.trim() ? [["Pull direction", d.pull]] : [])] as [string, string][]) : []),
        ...(["flip", "symmetric", "extend"] as const).flatMap((k): [string, string][] => (d[k] && !(k === "extend" && d.normal) ? [[{ flip: "Flip", symmetric: "Symmetric", extend: "Extend ends" }[k], "yes"]] : [])),
      ];
    case "coil":
      return [
        ...(d.sketch ? ([["Profile", d.all ? "All profiles" : String(d.profiles?.length ?? 0)]] as [string, string][]) : []),
        ["Axis", typeof d.axis === "string" ? d.axis : d.axis.join(", ")],
        ...(d.sketch ? [] : ([["Diameter", d.diameter]] as [string, string][])),
        ...(d.sizeBy !== "height_pitch" ? ([["Revolutions", d.revolutions]] as [string, string][]) : []),
        ...(d.sizeBy !== "pitch" ? ([["Height", d.height]] as [string, string][]) : []),
        ...(d.sizeBy !== "height" ? ([["Pitch", d.pitch]] as [string, string][]) : []),
        ...(d.sketch ? [] : ([["Section", `${d.section === "square" ? "Square" : d.section === "triangle" ? "Triangular" : "Circular"} ${d.sectionSize}`]] as [string, string][])),
        ...(d.clockwise ? ([["Direction", "Left Hand"]] as [string, string][]) : []),
        ...operationFields(d),
      ];
    case "primitive":
      return [
        ...sizeFields(d).map(([k, label]) => [label, d.sizes[k] ?? ""] as [string, string]),
        [placeLabel(d), placeTexts(d).join(", ")],
        ...(standsOnBase(d.command) ? ([["Axis", axisText(axisNow(d))]] as [string, string][]) : []),
        ...operationFields(d),
      ];
    case "thread":
      return [
        ["Face", d.face?.label ?? "none"],
        ["Size", d.size ? (d.threadClass && !d.modeled ? `${d.size} ${d.threadClass}` : d.size) : "The one that fits"],
        ["Thread Type", d.modeled ? "Modeled" : "Cosmetic"],
        ...(d.hand === "left" ? ([["Direction", "Left Hand"]] as [string, string][]) : []),
        ...(d.starts > 1 ? ([["Starts", String(d.starts)]] as [string, string][]) : []),
        ["Extent", d.extent === "length" ? d.length : "Full"],
        ...(d.offset.trim() ? ([["Offset", d.offset]] as [string, string][]) : []),
      ];
    case "hole":
      return [
        ["Placement", d.placement === "sketch" ? `Sketch (${d.sketch ?? "none"})` : (d.positionLabel ?? "none")],
        ["Hole Type", d.holeType === "counterbore" ? "Counterbore" : d.holeType === "countersink" ? "Countersink" : "Simple"],
        ...(d.tapType === "clearance"
          ? ([["Clearance", `${d.clearanceSize} (${d.clearanceFit})`], ...(d.head ? ([["Head", d.head]] as [string, string][]) : [])] as [string, string][])
          : d.tapType === "tapped"
            ? ([["Thread", d.modeled ? `${d.thread}, modeled` : d.threadClass ? `${d.thread} ${d.threadClass}` : d.thread]] as [string, string][])
            : ([["Diameter", d.diameter]] as [string, string][])),
        ["Extent", d.extent === "all" ? "All" : d.extent === "to" ? (d.to?.label ?? "To Object") : d.depth],
      ];
    default:
      return [];
  }
}

/** The dialog titles a replay names. */
/** A dialog's title: its kind's, and Insert DXF for Insert SVG's dialog holding a DXF. */
export const dialogTitle = (d: Dialog): string => (d.kind === "insertSvg" && d.format === "dxf" ? "Insert DXF" : d.kind === "insertCanvas" && d.decal ? "Decal" : d.kind === "datum" ? datumLabel(d.command) : d.kind === "primitive" ? PRIMITIVE_FIELDS[d.command].title : d.kind === "rib" && d.command === "solid.web" ? "Web" : (DIALOG_TITLES[d.kind] ?? d.kind));

export const DIALOG_TITLES: Readonly<Record<Dialog["kind"], string>> = {
  createSketch: "Create Sketch",
  extrude: "Extrude",
  fillet: "Fillet",
  chamfer: "Chamfer",
  shell: "Shell",
  splitBody: "Split Body",
  combine: "Combine",
  emboss: "Emboss",
  engrave: "Engrave",
  pipe: "Pipe",
  sweep: "Sweep",
  coil: "Coil",
  rib: "Rib",
  primitive: "Basic Solid",
  thread: "Thread",
  hole: "Hole",
  measure: "Measure",
  section: "Section Analysis",
  sketchPattern: "Sketch Pattern",
  sketchMove: "Move/Copy",
  moveBodies: "Move/Copy",
  mirrorBodies: "Mirror",
  solidPattern: "Pattern",
  offset: "Offset",
  redefine: "Redefine Sketch Plane",
  offsetPlane: "Offset Plane",
  anglePlane: "Plane at Angle",
  // Its title says which (dialogTitle).
  datum: "Construction",
  intersect: "Intersect",
  insertSvg: "Insert SVG",
  insertCanvas: "Insert Canvas",
  editCanvas: "Edit Canvas",
  calibrateCanvas: "Calibrate Canvas",
  straightenCanvas: "Straighten Canvas",
  traceCanvas: "Trace Region",
  saveMesh: "Save As Mesh",
  insertMesh: "Insert Mesh",
  interference: "Interference",
  compareBodies: "Compare Bodies",
  compareDesigns: "Compare Designs",
  moveOccurrence: "Move",
  joint: "Joint",
  rigidGroup: "Rigid Group",
  driveJoint: "Drive Joint",
  capturePosition: "Capture Position",
  appearance: "Appearance",
  material: "Physical Material",
  centerOfMass: "Center of Mass",
  updateLinks: "Update Links",
};

/** An event without its revision and time (what the recorder fills in). */
type EventBody = TrackEvent extends infer E ? (E extends TrackEvent ? Omit<E, "rev" | "t"> : never) : never;


export type TrackParse = { readonly ok: true; readonly header: TrackHeader; readonly events: TrackEvent[] } | { readonly ok: false; readonly what: string };

/** Reads a track for a log: refused when it belongs to another log or names revisions the log does not have. */
export function parseTrack(text: string, log: LogId): TrackParse {
  const lines = text.split("\n").filter((l) => l.trim() !== "");
  let header: TrackHeader;
  try {
    header = JSON.parse(lines[0] ?? "") as TrackHeader;
  } catch {
    return { ok: false, what: "line 1 is not a track header" };
  }
  if (header?.kind !== "track" || !Number.isInteger(header.schema) || !str(header.id) || !str(header.started) || !obj(header.log) || !Number.isInteger(header.log.from) || !Number.isInteger(header.log.to)) return { ok: false, what: "line 1 is not a track header" };
  if (header.schema > TRACK_SCHEMA) return { ok: false, what: `the track is schema ${header.schema}, newer than this app's ${TRACK_SCHEMA}` };
  const { first, revision } = log;
  if (!header.log || header.log.first !== first) return { ok: false, what: `the track belongs to another log (its first entry ${JSON.stringify(header.log?.first)}, this log's ${JSON.stringify(first)})` };
  if (!(header.log.from >= 0 && header.log.to >= header.log.from && header.log.to <= revision)) return { ok: false, what: `the track spans revisions ${header.log.from} to ${header.log.to}, and the log has ${revision}` };
  const events: TrackEvent[] = [];
  for (let i = 1; i < lines.length && events.length < MAX_TRACK_EVENTS; i++) {
    let e: TrackEvent;
    try {
      e = JSON.parse(lines[i]!) as TrackEvent;
    } catch {
      return { ok: false, what: `line ${i + 1} is not an event` };
    }
    if (!Number.isInteger(e?.rev) || e.rev < header.log.from || e.rev > header.log.to || typeof e.kind !== "string") return { ok: false, what: `line ${i + 1} is not an event within revisions ${header.log.from} to ${header.log.to}` };
    // A track comes from a file: an event this app cannot draw as it is (an unknown kind from a later NuoCAD, or one of
    // the wrong shape) is skipped, never handed to the camera, the selection or the overlay.
    if (eventShapeOk(e)) events.push(e);
  }
  return { ok: true, header, events };
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const v3 = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every(num);
const str = (v: unknown): v is string => typeof v === "string" && v.length <= 10_000;
const obj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
/** A dialog's lists as a recording keeps them: at most as many items as a person picks. */
const list = (v: unknown): boolean => Array.isArray(v) && v.length <= 1000;
/** Three short texts (Move/Copy's 3D Manipulator fields). */
const texts3 = (v: unknown): boolean => list(v) && (v as unknown[]).length === 3 && (v as unknown[]).every((t) => str(t) && (t as string).length <= 200);
/** Features picked by step (dialogs/featurePicks.ts). */
const featuresOk = (v: unknown): boolean => list(v) && (v as unknown[]).every((f) => obj(f) && str(f["step"]) && (f["step"] as string).length <= 200 && str(f["label"]) && (f["label"] as string).length <= 200);
/** Faces picked by step and role (dialogs/facePicks.ts). */
const facesOk = (v: unknown): boolean => list(v) && (v as unknown[]).every((f) => obj(f) && str(f["label"]) && (f["label"] as string).length <= 200);
/** The bodies picked into Move/Copy, Mirror or a pattern, by name. */
const bodyNamesOk = (v: unknown): boolean => list(v) && (v as unknown[]).every((t) => str(t) && t.length <= 200);
/** An emboss's or an engrave's Target Face, none picked allowed. */
const targetFaceOk = (v: unknown): boolean => v === null || (obj(v) && str(v["label"]) && v["label"].length <= 200 && obj(v["ref"]) && str(v["ref"]["step"]) && str(v["ref"]["role"]));
/** The whole steps in a body field: each with its id and its name. */
const stepsOk = (v: unknown): boolean => v === undefined || (list(v) && (v as unknown[]).every((f) => obj(f) && str(f["step"]) && f["step"].length <= 200 && str(f["label"]) && f["label"].length <= 200));
/** The Pipe's and the Sweep's path picks: {sketch, curve} ids. */
const pathPicksOk = (v: unknown): boolean => list(v) && (v as unknown[]).every((p) => obj(p) && str(p["sketch"]) && (p["sketch"] as string).length <= 200 && str(p["curve"]) && (p["curve"] as string).length <= 200);
/** A pick of the plane dialogs: none, or what the command takes with its label. */
const planePickOk = (v: unknown): boolean => v === null || (obj(v) && (str(v["ref"]) || obj(v["ref"])) && str(v["label"]) && (v["label"] as string).length <= 300
  && (v["at"] === undefined || (Array.isArray(v["at"]) && v["at"].length === 3 && v["at"].every(num))));
/** Offset Plane and Plane at Angle chosen in Plane's Type row. */
const planeToolOk = (v: unknown): boolean => v === undefined || v === "construct.plane";
/** A dialog's Operation and Target Bodies (Extrude's, the Pipe's and the Sweep's). */
const operationOk = (d: Record<string, unknown>): boolean =>
  (d["operation"] === undefined || d["operation"] === "new" || d["operation"] === "join" || d["operation"] === "cut" || d["operation"] === "intersect")
  && (d["targets"] === undefined || (list(d["targets"]) && (d["targets"] as unknown[]).every((t) => str(t) && (t as string).length <= 200)))
  && stepsOk(d["features"])
  && (d["pickTargets"] === undefined || typeof d["pickTargets"] === "boolean");
/** The farthest a recorded camera may stand (mm): the model range and then some. */
const MAX_CAMERA_DISTANCE = 1e7;
const SEL_KINDS: ReadonlySet<string> = new Set(["body", "face", "edge", "vertex", "feature", "plane", "cplane", "caxis", "cpoint", "origin", "axis", "sketch", "skpoint", "skcurve", "skcons", "skmid", "canvas"]);

/** Whether a recorded event has the shape its kind needs (what the player and the overlay read of it). */
export function eventShapeOk(e: TrackEvent): boolean {
  const x = e as unknown as Record<string, unknown>;
  switch (e.kind) {
    case "camera": {
      const c = x["camera"];
      // Within what the view can draw: a target in the model range, a distance the near and far planes can hold.
      return obj(c) && v3(c["target"]) && (c["target"] as number[]).every((v) => Math.abs(v) <= MODEL_RANGE_MM) && num(c["yaw"]) && Math.abs(c["yaw"] as number) <= 1e6 && num(c["pitch"]) && Math.abs(c["pitch"] as number) <= 2 * Math.PI && (c["roll"] === undefined || (num(c["roll"]) && Math.abs(c["roll"] as number) <= 1e6)) && num(c["distance"]) && (c["distance"] as number) > 0 && (c["distance"] as number) <= MAX_CAMERA_DISTANCE && typeof c["perspective"] === "boolean";
    }
    case "viewport":
      return num(x["width"]) && num(x["height"]);
    case "selection":
      return Array.isArray(x["selection"]) && (x["selection"] as unknown[]).length <= 10_000 && (x["selection"] as unknown[]).every((s) => obj(s) && SEL_KINDS.has(s["kind"] as string));
    case "tool":
      return x["tool"] === null || str(x["tool"]);
    case "tab":
      return str(x["tab"]);
    case "dialog":
      return x["dialog"] === null || dialogShapeOk(x["dialog"]);
    case "properties":
      return typeof x["open"] === "boolean" && (x["applied"] === undefined || (x["open"] === false && appliedShapeOk(x["applied"])));
    case "display":
      return Array.isArray(x["hidden"]) && (x["hidden"] as unknown[]).every(str) && typeof x["origin"] === "boolean" && str(x["theme"]) && typeof x["snap"] === "boolean"
        && (x["planes"] === undefined || (list(x["planes"]) && (x["planes"] as unknown[]).every(str)))
        && (x["projected"] === undefined || (list(x["projected"]) && (x["projected"] as unknown[]).every(str)))
        && (x["construction"] === undefined || typeof x["construction"] === "boolean")
        && (x["report"] === undefined || x["report"] === null || str(x["report"]))
        && (x["grid"] === undefined || (list(x["grid"]) && (x["grid"] as unknown[]).every(str)));
    case "section":
      return x["section"] === null || isSectionState(x["section"]);
    case "refused":
    case "caption":
      return str(x["text"]);
    case "click":
      return v3(x["at"]);
    case "drag":
      return Array.isArray(x["path"]) && (x["path"] as unknown[]).length >= 1 && (x["path"] as unknown[]).length <= MAX_DRAG_POINTS + 1 && (x["path"] as unknown[]).every(v3);
    default:
      return false;
  }
}

function dialogShapeOk(d: unknown): boolean {
  if (!obj(d)) return false;
  switch (d["kind"]) {
    case "createSketch":
      return true;
    case "pipe":
      return pathPicksOk(d["path"]) && str(d["diameter"]) && (d["diameter"] as string).length <= 200 && typeof d["hollow"] === "boolean" && str(d["wall"]) && (d["wall"] as string).length <= 200
        && operationOk(d) && (d["editing"] === undefined || str(d["editing"]));
    case "sweep":
      return (d["sketch"] === null || str(d["sketch"])) && list(d["profiles"]) && (d["defaults"] === undefined || list(d["defaults"])) && (d["all"] === undefined || d["all"] === true)
        && pathPicksOk(d["path"]) && (d["pickPath"] === undefined || typeof d["pickPath"] === "boolean")
        && (d["orientation"] === "perpendicular" || d["orientation"] === "parallel" || d["orientation"] === "direction") && (d["direction"] === undefined || v3(d["direction"]))
        && (d["twist"] === undefined || (str(d["twist"]) && (d["twist"] as string).length <= MAX_EXPRESSION_BYTES))
        && operationOk(d) && (d["editing"] === undefined || str(d["editing"]));
    case "extrude":
      return str(d["distance"]) && str(d["direction"]) && typeof d["reverse"] === "boolean" && list(d["profiles"])
        && (d["operation"] === undefined || d["operation"] === "new" || d["operation"] === "join" || d["operation"] === "cut" || d["operation"] === "intersect")
        && (d["targets"] === undefined || (list(d["targets"]) && (d["targets"] as unknown[]).every((t) => str(t) && (t as string).length <= 200)))
        && stepsOk(d["features"])
        && (d["pickTargets"] === undefined || typeof d["pickTargets"] === "boolean")
        && (d["extent"] === undefined || d["extent"] === "distance" || d["extent"] === "to" || d["extent"] === "all")
        && (d["extent2"] === undefined || d["extent2"] === "distance" || d["extent2"] === "all")
        && ["toOffset", "distance2", "taper", "taper2"].every((k) => d[k] === undefined || (str(d[k]) && (d[k] as string).length <= 200))
        && (d["pickTo"] === undefined || typeof d["pickTo"] === "boolean")
        && (d["held"] === undefined || (list(d["held"]) && (d["held"] as unknown[]).every((k) => str(k) && (k as string).length <= 40)))
        && (d["to"] === undefined || d["to"] === null || (obj(d["to"]) && str(d["to"]["label"]) && obj(d["to"]["ref"])));
    case "emboss":
      return (d["sketch"] === null || str(d["sketch"])) && list(d["profiles"]) && (d["defaults"] === undefined || list(d["defaults"])) && (d["all"] === undefined || d["all"] === true)
        && targetFaceOk(d["face"]) && (d["pickFace"] === undefined || typeof d["pickFace"] === "boolean") && (d["mode"] === "emboss" || d["mode"] === "deboss")
        && ["depth", "offsetX", "offsetY", "angle"].every((k) => str(d[k]) && (d[k] as string).length <= 200) && (d["editing"] === undefined || str(d["editing"]));
    case "engrave":
      return (d["sketch"] === null || str(d["sketch"])) && list(d["curves"]) && (d["curves"] as unknown[]).every((c) => str(c) && (c as string).length <= 200)
        && targetFaceOk(d["face"]) && (d["pickFace"] === undefined || typeof d["pickFace"] === "boolean") && (d["shape"] === "v" || d["shape"] === "ball" || d["shape"] === "flat")
        && ["angle", "tip", "diameter", "depth"].every((k) => str(d[k]) && (d[k] as string).length <= 200) && (d["editing"] === undefined || str(d["editing"]));
    case "combine":
      return (d["target"] === null || (str(d["target"]) && (d["target"] as string).length <= 200))
        && stepsOk(d["features"]) && list(d["tools"]) && (d["tools"] as unknown[]).every((t) => str(t) && (t as string).length <= 200)
        && (d["operation"] === "join" || d["operation"] === "cut" || d["operation"] === "intersect")
        && typeof d["keepTools"] === "boolean"
        && (d["active"] === "target" || d["active"] === "tools")
        && (d["editing"] === undefined || str(d["editing"]));
    case "moveBodies":
      return bodyNamesOk(d["bodies"]) && stepsOk(d["features"]) && ["x", "y", "z", "angle"].every((k) => str(d[k]) && (d[k] as string).length <= 200)
        && (d["axis"] === "X" || d["axis"] === "Y" || d["axis"] === "Z" || d["axis"] === "kept") && (d["keptAxis"] === undefined || v3(d["keptAxis"]))
        && (d["about"] === null || (obj(d["about"]) && str(d["about"]["label"]) && obj(d["about"]["ref"])))
        && typeof d["copy"] === "boolean" && (d["active"] === "bodies" || d["active"] === "about") && (d["editing"] === undefined || str(d["editing"]));
    case "mirrorBodies":
      return bodyNamesOk(d["bodies"]) && (d["plane"] === null || (obj(d["plane"]) && str(d["plane"]["label"]))) && typeof d["combine"] === "boolean" && (d["decidedFor"] === undefined || str(d["decidedFor"]))
        && (d["active"] === "bodies" || d["active"] === "plane") && (d["editing"] === undefined || str(d["editing"]));
    case "solidPattern":
      return typeof d["command"] === "string" && hasPatternDialog(d["command"]) && (d["objects"] === "bodies" || d["objects"] === "features" || d["objects"] === "faces") && featuresOk(d["features"]) && bodyNamesOk(d["bodies"]) && facesOk(d["faces"])
        && ["dir1", "dir2", "axis"].every((k) => d[k] === null || (obj(d[k]) && str((d[k] as Record<string, unknown>)["label"])))
        && list(d["rows"]) && (d["rows"] as unknown[]).length === 2 && (d["rows"] as unknown[]).every((r) => obj(r) && PATTERN_DISTANCES.some(([id]) => id === r["distance"]) && ["count", "spacing", "extent", "list"].every((k) => str(r[k]) && (r[k] as string).length <= MAX_EXPRESSION_BYTES) && ["atEnd", "flip", "centered"].every((k) => typeof r[k] === "boolean"))
        && ["angle", "skip"].every((k) => str(d[k]) && (d[k] as string).length <= MAX_EXPRESSION_BYTES) && typeof d["join"] === "boolean"
        && (d["active"] === "objects" || d["active"] === "dir1" || d["active"] === "dir2" || d["active"] === "axis") && (d["editing"] === undefined || str(d["editing"]));
    case "fillet":
      return str(d["radius"]) && (d["type"] === undefined || d["type"] === "constant" || d["type"] === "full_round")
        && [d["edges"], d["faces"] ?? []].every((picks) => list(picks) && (picks as unknown[]).every((e) => obj(e) && str(e["label"]) && (e["label"] as string).length <= 200));
    case "chamfer":
      return (d["size"] === "equal" || d["size"] === "two" || d["size"] === "angle")
        && str(d["distance"]) && str(d["distance2"]) && str(d["angle"]) && typeof d["flip"] === "boolean" && (d["corner"] === undefined || d["corner"] === "mitre" || d["corner"] === "chamfer")
        && list(d["edges"]) && (d["edges"] as unknown[]).every((e) => obj(e) && str(e["label"]) && (e["label"] as string).length <= 200);
    case "shell":
      return str(d["thickness"]) && (d["body"] === null || (str(d["body"]) && (d["body"] as string).length <= 200))
        && (d["direction"] === "inside" || d["direction"] === "outside" || d["direction"] === "both") && typeof d["tangentChain"] === "boolean"
        && facesOk(d["faces"]);
    case "splitBody": {
      const label = (v: unknown): boolean => str(v) && v.length <= 300;
      const face = (f: unknown): boolean => obj(f) && label(f["label"]) && obj(f["ref"]) && label(f["body"]);
      return (d["body"] === null || label(d["body"])) && typeof d["keepOne"] === "boolean" && (d["cutWith"] === "extended" || d["cutWith"] === "faces" || d["cutWith"] === "body")
        && list(d["tools"]) && (d["tools"] as unknown[]).every((t) => obj(t) && label(t["label"]) && (t["kind"] === "plane" || t["kind"] === "body" || t["kind"] === "curve" || (t["kind"] === "face" && face(t))))
        && list(d["faces"]) && (d["faces"] as unknown[]).every(face) && bodyNamesOk(d["bodies"]) && (d["editing"] === undefined || str(d["editing"]));
    }
    case "primitive":
      return typeof d["command"] === "string" && isPrimitive(d["command"]) && obj(d["sizes"]) && Object.keys(d["sizes"]).length <= 10 && Object.values(d["sizes"]).every((t) => str(t) && t.length <= MAX_EXPRESSION_BYTES)
        && Array.isArray(d["at"]) && d["at"].length === 3 && d["at"].every((t) => str(t) && t.length <= MAX_EXPRESSION_BYTES) && typeof d["centred"] === "boolean"
        && (d["axis"] === "X" || d["axis"] === "Y" || d["axis"] === "Z" || (Array.isArray(d["axis"]) && d["axis"].length === 3 && d["axis"].every((x) => num(x) || (str(x) && x.length <= MAX_EXPRESSION_BYTES))))
        && (d["on"] === undefined || d["on"] === null || (obj(d["on"]) && str(d["on"]["body"]) && d["on"]["body"].length <= 300 && str(d["on"]["label"]) && d["on"]["label"].length <= 300 && v3(d["on"]["point"]) && (d["on"]["normal"] === null || v3(d["on"]["normal"])) && (d["on"]["carry"] === undefined || (Array.isArray(d["on"]["carry"]) && d["on"]["carry"].length === 12 && d["on"]["carry"].every(num)))))
        && (d["pickPoint"] === undefined || typeof d["pickPoint"] === "boolean")
        && operationOk(d) && (d["editing"] === undefined || str(d["editing"]));
    case "rib":
      return (d["command"] === "solid.rib" || d["command"] === "solid.web") && pathPicksOk(d["path"])
        && ["thickness", "depth", "draft", "pull"].every((k) => str(d[k]) && (d[k] as string).length <= MAX_EXPRESSION_BYTES)
        && ["normal", "newBody", "flip", "symmetric", "extend"].every((k) => typeof d[k] === "boolean")
        && (d["editing"] === undefined || str(d["editing"]));
    case "coil":
      return (d["axis"] === "X" || d["axis"] === "Y" || d["axis"] === "Z" || v3(d["axis"]))
        && Array.isArray(d["base"]) && d["base"].length === 3 && [...d["base"], ...["diameter", "revolutions", "height", "pitch", "sectionSize", "startAngle"].map((k) => d[k])].every((t) => str(t) && (t as string).length <= 200)
        && typeof d["reversed"] === "boolean" && typeof d["clockwise"] === "boolean"
        && (d["sizeBy"] === "pitch" || d["sizeBy"] === "height" || d["sizeBy"] === "height_pitch")
        && (d["section"] === "circular" || d["section"] === "square" || d["section"] === "triangle")
        && (d["position"] === "inside" || d["position"] === "on_center" || d["position"] === "outside")
        && (d["pickAxis"] === undefined || typeof d["pickAxis"] === "boolean") && (d["pickProfile"] === undefined || typeof d["pickProfile"] === "boolean")
        && (d["sketch"] === undefined || d["sketch"] === null || str(d["sketch"])) && (d["profiles"] === undefined || list(d["profiles"])) && (d["defaults"] === undefined || list(d["defaults"])) && (d["all"] === undefined || d["all"] === true)
        && operationOk(d) && (d["editing"] === undefined || str(d["editing"]));
    case "thread":
      return (d["face"] === null || (obj(d["face"]) && str(d["face"]["label"]) && (d["face"]["label"] as string).length <= 200 && obj(d["face"]["ref"]) && str(d["face"]["ref"]["step"]) && str(d["face"]["ref"]["role"])))
        && (d["from"] === null || v3(d["from"]))
        && ["series", "size", "threadClass", "length", "offset"].every((k) => str(d[k]) && (d[k] as string).length <= 200)
        && (d["hand"] === "right" || d["hand"] === "left") && Number.isInteger(d["starts"]) && (d["starts"] as number) >= 1 && (d["starts"] as number) <= 8
        && typeof d["modeled"] === "boolean" && typeof d["toBottom"] === "boolean" && (d["extent"] === "full" || d["extent"] === "length")
        && (d["editing"] === undefined || str(d["editing"]));
    case "hole":
      return (d["placement"] === "point" || d["placement"] === "sketch")
        && (d["position"] === null || (Array.isArray(d["position"]) && d["position"].length === 3 && d["position"].every(num)))
        && (d["positionLabel"] === null || (str(d["positionLabel"]) && (d["positionLabel"] as string).length <= 200))
        && (d["sketch"] === null || str(d["sketch"]))
        && list(d["points"]) && (d["points"] as unknown[]).every((p) => str(p) && (p as string).length <= 200)
        && typeof d["flip"] === "boolean"
        && (d["holeType"] === "simple" || d["holeType"] === "counterbore" || d["holeType"] === "countersink")
        && (d["tapType"] === "simple" || d["tapType"] === "clearance" || d["tapType"] === "tapped")
        && (d["extent"] === "distance" || d["extent"] === "to" || d["extent"] === "all")
        && typeof d["angled"] === "boolean"
        && ["diameter", "depth", "tipAngle", "cbDiameter", "cbDepth", "csDiameter", "csAngle", "headClearance", "clearanceSize", "headGap", "thread", "threadClass", "threadDepth"].every((k) => str(d[k]) && (d[k] as string).length <= 200)
        && (d["clearanceFit"] === "close" || d["clearanceFit"] === "normal" || d["clearanceFit"] === "loose")
        && (d["head"] === "" || d["head"] === "ISO 4762" || d["head"] === "ISO 7380-1" || d["head"] === "ISO 10642")
        && typeof d["threadFullDepth"] === "boolean"
        // A track recorded before modelled threads has none.
        && (d["modeled"] === undefined || typeof d["modeled"] === "boolean")
        && (d["hand"] === "right" || d["hand"] === "left")
        && (d["to"] === null || (obj(d["to"]) && str(d["to"]["label"]) && obj(d["to"]["ref"])))
        && (d["pickTo"] === undefined || typeof d["pickTo"] === "boolean")
        && (d["editing"] === undefined || str(d["editing"]));
    case "measure":
      return list(d["items"]);
    case "section": {
      const b = d["base"], worked = d["worked"];
      return (b === null || (obj(b) && v3(b["origin"]) && v3(b["x"]) && v3(b["y"]) && str(b["label"]) && (b["label"] as string).length <= 300 && (b["name"] === undefined || ["XY", "XZ", "YZ"].includes(b["name"] as string))))
        && ["distance", "xAngle", "yAngle", "thickness"].every((k) => str(d[k]) && (d[k] as string).length <= 200)
        && ["this", "other", "slice"].includes(d["keep"] as string) && ["hatch", "showPlanes"].every((k) => typeof d[k] === "boolean")
        && (d["editing"] === null || num(d["editing"])) && (d["saved"] === null || (str(d["saved"]) && (d["saved"] as string).length <= 200)) && (d["pivot"] === null || v3(d["pivot"]))
        && obj(worked) && Object.keys(worked).length <= 8 && Object.values(worked).every((v) => v === null || num(v));
    }
    case "insertSvg": {
      const f = d["filter"];
      const flags = (v: unknown) => obj(v) && Object.keys(v).length <= 10_000 && Object.values(v).every((x) => typeof x === "boolean");
      return ["file", "x", "y", "dpi", "scale", "angle", "simplify", "tolerance"].every((k) => str(d[k]) && (d[k] as string).length <= 500)
        && (d["format"] === undefined || d["format"] === "svg" || d["format"] === "dxf")
        && (d["align"] === "center" || d["align"] === "origin") && (d["sizeFrom"] === "geometry" || d["sizeFrom"] === "viewbox")
        && (d["auto"] === null || typeof d["auto"] === "boolean") && typeof d["fixed"] === "boolean"
        && (d["planeLabel"] === null || str(d["planeLabel"]))
        && obj(f) && flags(f["classes"]) && flags(f["colours"]) && flags(f["layers"]) && flags(f["picks"]) && num(f["tiny"]);
    }
    case "insertCanvas":
      return ["file", "resolution"].every((k) => str(d[k]) && (d[k] as string).length <= 500) && ["svg", "frame"].every((k) => typeof d[k] === "boolean") && (d["decal"] === undefined || typeof d["decal"] === "boolean");
    case "editCanvas":
      return ["canvas", "name", "x", "y", "width", "angle", "opacity"].every((k) => str(d[k]) && (d[k] as string).length <= 500) && ["flip", "visible", "locked", "follow"].every((k) => typeof d[k] === "boolean");
    case "calibrateCanvas":
    case "straightenCanvas": {
      const pt = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every((x) => str(x) && (x as string).length <= 200);
      return str(d["canvas"]) && pt(d["a"]) && pt(d["b"]) && (d["next"] === "a" || d["next"] === "b") && num(d["picked"])
        && (d["kind"] === "calibrateCanvas" ? str(d["distance"]) && (d["distance"] as string).length <= 200 : ["horizontal", "vertical", "angle"].includes(d["direction"] as string) && str(d["angle"]) && (d["angle"] as string).length <= 200);
    }
    case "traceCanvas":
      return str(d["canvas"]) && list(d["points"]) && (d["points"] as unknown[]).length <= 64 && (d["points"] as unknown[]).every((p) => Array.isArray(p) && p.length === 2 && p.every(num)) && str(d["tolerance"]) && (d["tolerance"] as string).length <= 200
        && (d["active"] === null || (Number.isInteger(d["active"]) && (d["active"] as number) >= 0 && (d["active"] as number) < (d["points"] as unknown[]).length));
    case "offsetPlane":
      return planePickOk(d["base"]) && planePickOk(d["through"]) && str(d["distance"]) && (d["distance"] as string).length <= 200
        && (d["active"] === "base" || d["active"] === "through") && (d["centredOn"] === undefined || str(d["centredOn"])) && (d["reverse"] === undefined || typeof d["reverse"] === "boolean") && (d["editing"] === undefined || str(d["editing"])) && planeToolOk(d["tool"]);
    case "anglePlane":
      return ["base", "axis", "pivot"].every((k) => planePickOk(d[k])) && str(d["angle"]) && (d["angle"] as string).length <= 200
        && typeof d["directionOnly"] === "boolean" && typeof d["throughAxis"] === "boolean" && (d["reverse"] === undefined || typeof d["reverse"] === "boolean")
        && ["base", "axis", "pivot"].includes(d["active"] as string) && (d["editing"] === undefined || str(d["editing"])) && planeToolOk(d["tool"]);
    case "datum": {
      const command = d["command"], picks = d["picks"];
      if (!str(command) || !(isAutoCommand(command) || isDatumCommand(command)) || !obj(picks)) return false;
      const inputs = datumInputs(command);
      const text = (k: string) => d[k] === undefined || (str(d[k]) && (d[k] as string).length <= 200);
      return Object.entries(picks).every(([k, v]) => inputs.some((x) => x.key === k) && list(v) && (v as unknown[]).length <= MAX_AVERAGE && (v as unknown[]).every((p) => p !== null && planePickOk(p)))
        && inputs.some((x) => x.key === d["active"]) && ["t", "angle", "distance", "method", "editing"].every(text)
        && ["chain", "along", "otherSide", "reverse"].every((k) => d[k] === undefined || typeof d[k] === "boolean")
        && (d["tool"] === undefined || (str(d["tool"]) && isAutoCommand(d["tool"] as string)));
    }
    case "redefine":
      return str(d["sketch"]) && (d["planeLabel"] === null || str(d["planeLabel"])) && ["keep", "plane", "x", "y"].includes(d["flip"] as string);
    case "intersect":
      return list(d["items"]) && (d["items"] as unknown[]).every((e) => obj(e) && str(e["label"]) && (e["label"] as string).length <= 200) && typeof d["bodies"] === "boolean" && typeof d["projectionLink"] === "boolean";
    case "sketchPattern":
      return (d["command"] === "sketch.pattern.rectangular" || d["command"] === "sketch.pattern.circular") && list(d["entities"]) && (d["entities"] as unknown[]).every(str)
        && ["count", "spacing", "count2", "spacing2", "angle"].every((k) => str(d[k]) && (d[k] as string).length <= 200)
        && ["direction", "direction2", "center"].every((k) => d[k] === null || str(d[k]))
        && (d["input"] === 0 || d["input"] === 1 || d["input"] === 2)
        && ["centered", "centered2", "flip", "flip2"].every((k) => typeof d[k] === "boolean")
        && (d["editing"] === undefined || str(d["editing"]));
    case "sketchMove": {
      const c = d["center"];
      const center = c === null || (obj(c) && ((str(c["point"]) && Object.keys(c).length === 1) || (list(c["at"]) && (c["at"] as unknown[]).length === 2 && (c["at"] as unknown[]).every(num) && Object.keys(c).length === 1)));
      return list(d["entities"]) && (d["entities"] as unknown[]).every((e) => str(e) && (e as string).length <= 200) && center
        && ["from", "to"].every((k) => d[k] === null || str(d[k]))
        && [0, 1, 2, 3].includes(d["input"] as number)
        && ["x", "y", "angle"].every((k) => str(d[k]) && (d[k] as string).length <= 200)
        && typeof d["copy"] === "boolean" && typeof d["anchor"] === "boolean"
        && (d["anchorText"] === null || (list(d["anchorText"]) && (d["anchorText"] as unknown[]).length === 2 && (d["anchorText"] as unknown[]).every((t) => str(t) && (t as string).length <= 200)))
        && [0, 1, 2, 3].includes(d["field"] as number)
        && typeof d["threeD"] === "boolean" && typeof d["spatial"] === "boolean" && str(d["z"]) && (d["z"] as string).length <= 200
        && ["move3", "turn3"].every((k) => texts3(d[k]))
        && (d["anchorText3"] === null || texts3(d["anchorText3"]))
        && (d["pivot3"] === null || v3(d["pivot3"]))
        && [0, 1, 2, 3, 4, 5].includes(d["field3"] as number);
    }
    case "interference":
      return list(d["bodies"]) && (d["bodies"] as unknown[]).every((b) => str(b) && (b as string).length <= 200)
        && (d["pair"] === null || (str(d["pair"]) && (d["pair"] as string).length <= 500))
        && ["clearance", "reason", "minimum", "prose"].every((k) => str(d[k]) && (d[k] as string).length <= 500);
    case "compareBodies":
      return ["a", "b"].every((k) => d[k] === null || (str(d[k]) && (d[k] as string).length <= 200)) && (d["active"] === "a" || d["active"] === "b")
        && str(d["tolerance"]) && (d["tolerance"] as string).length <= 500 && (d["region"] === null || num(d["region"]));
    case "compareDesigns": {
      const choice = (v: unknown) => obj(v) && (v["from"] === "now" || v["from"] === "saved" || (v["from"] === "revision" && num(v["revision"])) || (v["from"] === "file" && str(v["asset"]) && str(v["name"]) && (v["name"] as string).length <= 500));
      return choice(d["a"]) && choice(d["b"]) && str(d["tolerance"]) && (d["tolerance"] as string).length <= 500 && (d["body"] === null || str(d["body"]));
    }
    case "centerOfMass":
      return list(d["bodies"]) && (d["bodies"] as unknown[]).every((b) => str(b) && (b as string).length <= 200);
    case "material": {
      const m = d["draft"], name = (v: unknown) => v === null || (str(v) && (v as string).length <= 512);
      return list(d["bodies"]) && (d["bodies"] as unknown[]).every((b) => str(b) && (b as string).length <= 200)
        && ["component", "material", "replace"].every((k) => name(d[k]))
        && (m === null || (obj(m) && name(m["of"]) && ["name", "density", "color"].every((k) => str(m[k]) && (m[k] as string).length <= 512) && typeof m["shown"] === "boolean" && num(m["opacity"]) && (m["card"] === undefined || !("error" in readCard(m["card"])))));
    }
    case "appearance": {
      const spot = (v: unknown) => obj(v) && ((str(v["step"]) && str(v["role"])) || (str(v["body"]) && v3(v["point"])));
      return typeof d["faces"] === "boolean"
        && list(d["bodies"]) && (d["bodies"] as unknown[]).every((b) => str(b) && (b as string).length <= 200)
        && list(d["picks"]) && (d["picks"] as unknown[]).every((p) => obj(p) && str(p["body"]) && num(p["index"]) && str(p["label"]) && (p["label"] as string).length <= 200 && spot(p["spot"]))
        && (d["look"] === null || (str(d["look"]) && (d["look"] as string).length <= 200))
        && ["color", "opacity"].every((k) => str(d[k]) && (d[k] as string).length <= 200);
    }
    case "updateLinks":
      return (d["ticked"] === null || (list(d["ticked"]) && (d["ticked"] as unknown[]).every((t) => str(t) && (t as string).length <= 200))) && (d["keepUnits"] === undefined || typeof d["keepUnits"] === "boolean");
    case "offset":
      return list(d["curves"]) && (d["curves"] as unknown[]).every((c) => str(c) && (c as string).length <= 200) && (d["mode"] === "one" || d["mode"] === "two" || d["mode"] === "symmetric") && str(d["distance"]) && str(d["distance2"]) && typeof d["flip"] === "boolean" && typeof d["chain"] === "boolean";
    default:
      return false;
  }
}

function appliedShapeOk(a: unknown): boolean {
  // A text property has no length limit of its own (metadata.ts): the whole metadata object's bound caps each one.
  return obj(a) && Object.entries(a).every(([k, v]) => (DESIGN_KEYS.some((r) => r.name === k) || k === ALSO_EXPORT) && typeof v === "string" && v.length <= MAX_TOTAL_BYTES);
}

/** Longest value a replay card shows of a property the window applied: its first line, cut (a licence is pages long). */
const CARD_CHARS = 80;

/** The rows a replay card lists for what the Design Properties window applied: each changed property by its label, its
 *  text's first line cut to CARD_CHARS, or "(removed)". */
export function appliedFields(applied: Readonly<Record<string, string>>): [string, string][] {
  return [...DESIGN_KEYS, { name: ALSO_EXPORT, label: "Export on save" }].flatMap((k) => {
    if (!Object.hasOwn(applied, k.name)) return [];
    const text = applied[k.name]!;
    const lines = text.split(/\r?\n/);
    const chars = [...lines[0]!];
    const cut = chars.length > CARD_CHARS || lines.length > 1;
    return [[k.label, text ? `${chars.slice(0, CARD_CHARS).join("")}${cut ? "…" : ""}` : "(removed)"] as [string, string]];
  });
}

/** The events of every track that belongs to the log, in revision order (a design saved and opened several times has
 *  one track per sitting). Tracks that belong elsewhere are skipped. */
export function mergeTracks(texts: readonly string[], log: LogId): TrackEvent[] {
  const tracks = texts.map((t) => parseTrack(t, log)).flatMap((r) => (r.ok ? [r] : []));
  tracks.sort((a, b) => a.header.log.from - b.header.log.from || a.header.started.localeCompare(b.header.started));
  return tracks.flatMap((t) => t.events).sort((a, b) => a.rev - b.rev);
}

/** What the track says at revision `rev`: the last event of each kind at or before it. */
export function stateAt(events: readonly TrackEvent[], rev: number): Partial<{ [K in TrackEvent["kind"]]: Extract<TrackEvent, { kind: K }> }> {
  const out: Record<string, TrackEvent> = {};
  for (const e of events) {
    if (e.rev > rev) break;
    out[e.kind] = e;
  }
  return out;
}

/** Records the session as it happens: started once the app has connected, paused while a replay plays (the player moves
 *  the camera then, not the person). */

/** The messages of the file commands (src/ui/file.ts, src/ui/storage.ts, src/ui/video.ts, Also save as's "Saved …; …" and "Also save as: …")
 *  and of a replay that would not begin (a watched file's refusal quotes its lines): they can name other files and
 *  folders on this machine, and so can what kept the storage sign-ins from being read or written. So can what is said
 *  of a file or a part of the design that another one took the place of. */
export const FILE_MESSAGE = /^(Open|Save|Saved|Export on save|Each Save now also exports|Watch Recording|Export Video|Replay|Opened|Created|GitHub)\b|^The (remembered )?(credentials|sign-ins) could not be |another design was opened meanwhile/;

export class TrackRecorder {
  private events: TrackEvent[] = [];
  private header: Omit<TrackHeader, "log"> & { from: number } = { kind: "track", schema: TRACK_SCHEMA, id: "", started: "", from: 0 };
  private t0 = 0;
  private stop: (() => void) | null = null;
  private settle: ReturnType<typeof setTimeout> | null = null;
  /** The highest revision an event was recorded at (the track's `to`). */
  private maxRev = 0;
  /** The document recorded (Snapshot.document). */
  private document: number | undefined;
  /** The press under way: where it started and the path so far (model coordinates). */
  private press: { path: V3[] } | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  /** Starts a new track at the design's current revision, dropping the one recorded so far. */
  start(): void {
    this.stop?.();
    const t = this.now();
    this.t0 = t;
    this.events = [];
    this.maxRev = 0;
    this.document = useStore.getState().snapshot?.document;
    this.header = { kind: "track", schema: TRACK_SCHEMA, id: `s${new Date(t).toISOString().replace(/[-:.TZ]/g, "")}`, started: new Date(t).toISOString(), from: this.revision() };
    this.push({ kind: "viewport", width: view.width, height: view.height });
    this.push({ kind: "camera", camera: camera.goal() });
    this.push(displayOf(useStore.getState()));
    // The sitting before may have left a section on show; a design opens whole.
    const on = sectionOf(useStore.getState());
    if (on || this.header.from > 0) this.push({ kind: "section", section: on });
    const offStore = useStore.subscribe((n, p) => {
      // A replay's shown prefix is not this sitting's work: neither its changes nor the step back to the open design.
      if (n.replay || p.replay) return;
      // Another design is open: what was recorded is not its, and must not be saved into its file.
      if (n.snapshot?.document !== this.document) return this.start();
      if (n.snapshot?.state.revision !== p.snapshot?.state.revision) this.push({ kind: "camera", camera: camera.goal() });
      if (n.snapshot !== p.snapshot && !sameSection(sectionOf(n) ?? NO_SECTION, sectionOf(p) ?? NO_SECTION)) this.push({ kind: "section", section: sectionOf(n) });
      if (n.selection !== p.selection) this.push({ kind: "selection", selection: n.selection });
      if (n.tool !== p.tool) this.push({ kind: "tool", tool: n.tool });
      if (n.tab !== p.tab) this.push({ kind: "tab", tab: n.tab });
      if (n.dialog !== p.dialog) this.push({ kind: "dialog", dialog: n.dialog });
      if (n.propertiesGen !== p.propertiesGen) this.push({ kind: "properties", open: n.properties !== null, ...(n.properties === null && n.propertiesApplied ? { applied: n.propertiesApplied } : {}) });
      if (n.hiddenBodies !== p.hiddenBodies || n.hiddenPlanes !== p.hiddenPlanes || n.showOrigin !== p.showOrigin || n.theme !== p.theme || n.snap !== p.snap || n.hiddenProjected !== p.hiddenProjected || n.hiddenGrid !== p.hiddenGrid || n.sketchReport !== p.sketchReport) this.push(displayOf(n));
      // A file command's message names files (another design that would not open): it stays out of a track that is
      // saved into this design's file and shared with it.
      if (n.status !== p.status && n.status?.error && !FILE_MESSAGE.test(n.status.text)) this.push({ kind: "refused", text: n.status.text });
    });
    // Where a camera move stopped: the view after a quarter of a second without change.
    const offCamera = camera.subscribe(() => {
      if (useStore.getState().replay) return;
      if (this.settle) clearTimeout(this.settle);
      this.settle = setTimeout(() => useStore.getState().replay || this.push({ kind: "camera", camera: camera.goal() }), 250);
    });
    // The drawing mode lives beside the store (sketch/lineType.ts), which resets it when the sketch closes.
    let construction = drawingLineType() === 1;
    const offMode = onDrawingLineType(() => {
      const now = drawingLineType() === 1;
      if (now === construction || useStore.getState().replay) return;
      construction = now;
      this.push(displayOf(useStore.getState()));
    });
    this.stop = () => {
      offStore();
      offCamera();
      offMode();
      if (this.settle) clearTimeout(this.settle);
    };
  }

  /** Stops recording and drops what was recorded. */
  dispose(): void {
    this.stop?.();
    this.stop = null;
    this.events = [];
    this.maxRev = 0;
    this.press = null;
  }

  /** The track so far for a log whose first entry has `firstOperationId`, or null when nothing was recorded. */
  text(firstOperationId: string | undefined): { id: string; text: string } | null {
    if (!firstOperationId || this.events.length === 0) return null;
    // Revisions only grow within a sitting: the last event's is the highest.
    const to = Math.max(this.header.from, this.maxRev);
    const { from, ...h } = this.header;
    return { id: h.id, text: serializeTrack({ ...h, log: { first: firstOperationId, from, to } }, this.events) };
  }

  /** A primary press in the viewport at pixel (x, y). */
  pressAt(x: number, y: number): void {
    if (!this.stop || useStore.getState().replay) return;
    const p = worldAt(x, y);
    this.press = p ? { path: [p] } : null;
  }

  /** The press moved to (x, y). */
  moveTo(x: number, y: number): void {
    if (!this.press) return;
    const p = worldAt(x, y);
    if (p) this.press.path.push(p);
  }

  /** The press ended at (x, y): a click when it did not move, else a drag. Recorded at the revision before whatever the
   *  press commits, so the player draws it before the step it made. */
  releaseAt(x: number, y: number, moved: boolean): void {
    const press = this.press;
    this.press = null;
    if (!press || !this.stop || useStore.getState().replay) return;
    const end = worldAt(x, y);
    if (!moved) return this.push({ kind: "click", at: end ?? press.path[0]! });
    const path = end ? [...press.path, end] : press.path;
    const step = Math.max(1, Math.ceil(path.length / MAX_DRAG_POINTS));
    this.push({ kind: "drag", path: path.filter((_, i) => i % step === 0 || i === path.length - 1) });
  }

  /** The events recorded so far (the player reads the open design's own sitting from here). */
  recorded(): readonly TrackEvent[] {
    return this.events;
  }

  private revision(): number {
    return useStore.getState().snapshot?.state.revision ?? 0;
  }

  private push(e: EventBody): void {
    if (this.events.length >= MAX_TRACK_EVENTS) return;
    const rev = this.revision();
    if (rev < this.header.from) return; // not this sitting's design
    const event = { rev, t: this.now() - this.t0, ...e } as TrackEvent;
    // A camera that did not move since the last camera event of this revision is not worth a line, whatever was recorded
    // in between (a commit's selection, a View-menu setting that drew the camera again).
    let last: TrackEvent | undefined;
    for (let i = this.events.length - 1; i >= 0 && !last; i--) if (this.events[i]!.kind === "camera") last = this.events[i];
    if (e.kind === "camera" && last?.kind === "camera" && last.rev === rev && JSON.stringify(last.camera) === JSON.stringify((e as { camera: OrbitCamera }).camera)) return;
    this.maxRev = Math.max(this.maxRev, rev);
    this.events.push(event);
  }
}

/** The section on show in the open design; null when it has no plane. */
const sectionOf = (s: ReturnType<typeof useStore.getState>): SectionState | null => (s.snapshot?.state.section?.planes.length ? s.snapshot.state.section : null);

/** The display settings a track records, as the store and the drawing mode stand. */
function displayOf(s: ReturnType<typeof useStore.getState>): EventBody {
  return { kind: "display", hidden: [...s.hiddenBodies], origin: s.showOrigin, theme: s.theme, snap: s.snap, ...(s.hiddenPlanes.size ? { planes: [...s.hiddenPlanes] } : {}), projected: [...s.hiddenProjected], construction: drawingLineType() === 1, report: s.sketchReport, grid: [...s.hiddenGrid] };
}

/** The app's recorder. */
export const recorder = new TrackRecorder();
