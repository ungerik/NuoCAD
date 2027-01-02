// The app's state (zustand): the runtime connection, the latest committed snapshot and the meshes it references, the
// selection and hover, the active sketch tool and command dialog, the live preview, and the status line. Every
// mutation goes through the runtime worker with an intent and the revision the UI last saw, one at a time: a mutation
// asked for while another is in flight waits for its snapshot, so it never carries a revision that is already stale.

import type { DragReport } from "../ops/joints/change";
import { create } from "zustand";
import type { Converted, ConvertRequest, FormatInfo } from "../formats/convert";
import type { SolidcraftReport } from "../solidcraftImport/convert";
import type { DisplayTessellation } from "../kernel/types";
import { type EntityRef } from "../log/document";
import type { OpResult, State as DesignState } from "../ops/cadops";
import type { PrimitiveCommand } from "../ops/primitives";
import type { WallCommand } from "../ops/rib";
import type { ThreadSeriesKey } from "../ops/threads";
import type { ProfilePick } from "../sketch/profiles";
import type { ErrorBase, Result } from "../ops/errors";
import type { Asset } from "../ops/assets";
import type { SketchInspected } from "../sketch/inspect";
import { RuntimeClient, type Transport } from "../runtime/client";
import { followRenames, type NamedBodies } from "./dialogs/followRenames";
import type { HistoryLine } from "../ops/cadops";
import type { BodyView, DesignMark, OpCall, PreviewSnapshot, ReplayEntry, Response, Snapshot } from "../runtime/protocol";
import type { PlaneName, Sel } from "../view/sel";
import { stillSelected } from "../view/selection";
import type { History } from "../ops/player";
import type { TrackEvent } from "./track";
import { withReplayedSection } from "./section/replayed";
import type { Project } from "../project/container";
import { label } from "./commands";
import { applyTheme, DEFAULT_THEME_ID } from "./theme";
import type { ThemeName } from "./themeName";
import type { PatternDialogState } from "./dialogs/pattern";
import type { SketchMoveDialogState } from "./dialogs/sketchMove";
import type { MirrorBodiesState, MoveBodiesState } from "./dialogs/bodyMotion";
import type { SolidPatternState } from "./dialogs/solidPattern";
import type { SplitBodyState } from "./dialogs/splitCalls";
import type { StepPick } from "./dialogs/stepPicks";
import type { CapturePositionState, DriveJointState, JointDialogState, RigidGroupState } from "./dialogs/joint";
import type { MoveOccurrenceState } from "./dialogs/occurrenceMove";
import type { InsertSvgState } from "./dialogs/insertSvg";
import type { CalibrateCanvasState, EditCanvasState, InsertCanvasState, StraightenCanvasState, TraceCanvasState } from "./dialogs/canvas";
import type { SaveMeshState } from "./meshExport";
import type { AppearanceState } from "./appearanceDialog";
import type { CenterOfMassState } from "./centerOfMass";
import type { MaterialState } from "./materialDialog";
import type { InsertMeshState } from "./meshImport";
import type { UpdateLinksState } from "./links";
import type { DesignPropertiesState } from "./designProperties";
import type { ParametersState } from "./parameters";
import type { AnglePlaneState, OffsetPlaneState } from "./dialogs/planes";
import type { DatumDialogState } from "./dialogs/datums";
import type { SectionDialogState } from "./section/dialog";
import { overtaking } from "./latest";

export type { PlaneName, Sel };

export const sameSel = (a: Sel, b: Sel): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A picked edge in a dialog's selection box: the viewport item and the reference the command takes. */
export interface EdgePick {
  readonly body: string;
  readonly index: number;
  readonly ref: EntityRef;
  readonly label: string;
  /** The edge the pick means now, when that differs from `ref` (Edit Feature): the edge an index pick recorded, or the edge a
   *  rebind answering the pick names. The viewport finds the pick on the body by it. */
  readonly match?: EntityRef;
}

/** What a call acts on, as a key: the design at one revision, the component made active and its placement. Activating a
 *  component leaves the revision, and the same call then lands in another component, on other bodies. */
export function designNow(state: Pick<DesignState, "revision" | "activeComponent" | "activePath"> | undefined): string {
  return JSON.stringify([state?.revision ?? 0, state?.activeComponent ?? null, state?.activePath ?? null]);
}

/** What a preview answers: the call on the design as designNow tells it (an undo while a dialog is open asks again). */
export function previewKey(call: OpCall, design: string): string {
  return JSON.stringify([call, design]);
}

/** Whether a dialog's edge pick names the body edge `ref` (by the edge it means now, when that differs from its ref). */
export function picksEdge(pick: EdgePick, ref: EntityRef): boolean {
  const r = pick.match ?? pick.ref;
  return r.step === ref.step && (r.role ?? r.index) === (ref.role ?? ref.index);
}

/** A Pipe's or a Sweep's path curve: a curve or 3D wire, by its sketch's step id and its id. */
export interface PathPick {
  readonly sketch: string;
  readonly curve: string;
}

/** What an extrude runs to (solid.extrude `to`): a face or a corner of a body, by its step and role. */
export type ExtrudeTo = { readonly face: { readonly step: string; readonly role: string } } | { readonly vertex: { readonly step: string; readonly role: string } };

export type Dialog =
  | { readonly kind: "createSketch" }
  | {
      readonly kind: "extrude";
      readonly sketch: string | null;
      readonly distance: string;
      /** Direction (dialogs_dense.rs): One Side, Two Sides (a second side the other way) or Symmetric. */
      readonly direction: "one" | "two" | "symmetric";
      readonly reverse: boolean;
      /** Extent Type (dialogs_dense.rs EXTENT_TYPES): Distance when absent, To Object (`to`) or All (Through All). */
      readonly extent?: "distance" | "to" | "all";
      /** To Object's object: a face or a corner of a body by its step and role, and how the dialog names it. */
      readonly to?: { readonly ref: ExtrudeTo; readonly label: string } | null;
      /** To Offset: how far past the To object (empty: none). */
      readonly toOffset?: string;
      /** To Object is the active input: a click in the view picks a face or a corner instead of a region. */
      readonly pickTo?: boolean;
      /** Two Sides' Extent Type 2: Distance 2 when absent, or All. */
      readonly extent2?: "distance" | "all";
      /** Two Sides' Distance 2 (negative turns the second side to the first side's way). */
      readonly distance2?: string;
      /** Taper Angle and Taper Angle 2 (Advanced): degrees, positive growing the profile toward the far end; empty: none. */
      readonly taper?: string;
      readonly taper2?: string;
      /** Edit Extrude: the step's own keys past distance, extent and direction (through_all, to, distance2, the tapers…),
       *  which an edit that drops one sets to null (calls.ts amendShape). */
      readonly held?: readonly string[];
      /** Picked profiles, each by the pick that names it alone (SketchView profiles' `pick`: its curves, or a point
       *  inside it where another region has the same curves), as the command takes them. */
      readonly profiles: readonly ProfilePick[];
      /** The extrude step being edited (timeline double-click), else a new extrude. */
      readonly editing?: string;
      /** The regions the default takes on the sketch (loops inside a region are its holes): a selection equal to them is
       *  sent as the default, so the step records the rule and follows Edit Sketch (calls.ts extrudeCall). */
      readonly defaults?: readonly ProfilePick[];
      /** Edit Extrude of a step whose profiles are "all": OK sends "all" back while the selection is left alone, so the step
       *  keeps taking every profile of its sketch (upstream dialogs.rs apply, `profile_selection_changed`). A pick or a clear
       *  drops it (patchDialog). */
      readonly all?: true;
      /** Operation (dialogs.rs OPS): New Body when absent. */
      readonly operation?: "new" | "join" | "cut" | "intersect";
      /** Target Bodies (dialogs.rs EXTRUDE_TARGETS), for Join and Cut: none picked, the extrude chooses (its sketch's face
       *  body for a join, else every body before it). */
      readonly targets?: readonly string[];
      /** Whole steps in Target Bodies (bodyPicks.ts pickStep): every body each has when this one runs. */
      readonly features?: readonly StepPick[];
      /** Target Bodies is the active input: a click in the view or on a browser row picks a body instead of a region. */
      readonly pickTargets?: boolean;
    }
  | {
      /** Engrave (NuoCAD's own solid.engrave): the sketch, its Curves (empty: every drawn curve; a click on a curve of the
       *  sketch adds or removes it), Target Face (a flat face by its step and role, optional), the tool's shape and its
       *  fields (Angle and Tip Diameter for a V, Diameter for a ball or a flat end mill) and Depth. `pickFace`: Target Face
       *  is the active input, so a click picks a face, not a curve. */
      readonly kind: "engrave";
      readonly sketch: string | null;
      readonly curves: readonly string[];
      readonly face: { readonly ref: { readonly step: string; readonly role: string }; readonly label: string } | null;
      readonly pickFace?: boolean;
      readonly shape: "v" | "ball" | "flat";
      readonly angle: string;
      readonly tip: string;
      readonly diameter: string;
      readonly depth: string;
      readonly editing?: string;
    }
  | {
      /** Pipe (upstream dialogs.rs:312, tool_definitions.rs:22-25): Path (curves and 3D wires of one sketch, in the order
       *  clicked; a click toggles one), Diameter, Type (Solid or Hollow, Wall only for Hollow; what Wall holds is kept while
       *  Solid), Operation and, for Join, Cut and Intersect, Target Bodies (none picked: All). Upstream's body-edge path,
       *  Tangent Chain, New Component and Keep Removed Material are not ported. */
      readonly kind: "pipe";
      readonly path: readonly PathPick[];
      readonly diameter: string;
      readonly hollow: boolean;
      readonly wall: string;
      readonly operation?: "new" | "join" | "cut" | "intersect";
      readonly targets?: readonly string[];
      readonly features?: readonly StepPick[];
      /** Target Bodies is the active input: a click picks a body instead of a path curve. */
      readonly pickTargets?: boolean;
      readonly editing?: string;
    }
  | {
      /** Sweep (upstream dialogs.rs:4806, dialogs_sweep.rs): Profile (regions of one sketch, as Extrude's), Path (curves and
       *  3D wires, several sketches allowed, in the order clicked; the profile's own sketch's curves are not picked),
       *  Orientation (Turn with Path, Keep as Drawn; Follow Direction only as an edited step holds it), Twist (upstream's
       *  Advanced section), Operation and Target Bodies. `pickPath`: Path is the active input, so a click picks a curve,
       *  not a region. Upstream's face profile, Direction pick, rails, end scale, New Component and Keep Removed Material are not ported. */
      readonly kind: "sweep";
      readonly sketch: string | null;
      readonly profiles: readonly ProfilePick[];
      readonly defaults?: readonly ProfilePick[];
      /** Edit Sweep of a step whose profiles are "all": sent back as "all" while the selection is left alone. */
      readonly all?: true;
      readonly path: readonly PathPick[];
      readonly pickPath?: boolean;
      readonly orientation: "perpendicular" | "parallel" | "direction";
      /** Follow Direction's vector, as the edited step holds it (the Direction pick is not ported). */
      readonly direction?: readonly [number, number, number];
      /** The angle the profile turns about the path, as typed; empty: no twist. */
      readonly twist?: string;
      readonly operation?: "new" | "join" | "cut" | "intersect";
      readonly targets?: readonly string[];
      readonly features?: readonly StepPick[];
      readonly pickTargets?: boolean;
      readonly editing?: string;
    }
  | {
      /** Rib and Web (dialogs.rs Kind::Rib), by `command`: Curves (`path`: curves of one sketch), Direction (In plane, or
       *  Normal), Thickness, Depth (empty: to the next face), Operation (Join or New Body), Draft angle and Pull direction
       *  as typed, each left out of the call while empty, Flip, Symmetric and, In plane, Extend ends. */
      readonly kind: "rib";
      readonly command: WallCommand;
      readonly path: readonly PathPick[];
      readonly normal: boolean;
      readonly thickness: string;
      readonly depth: string;
      readonly newBody: boolean;
      readonly draft: string;
      readonly pull: string;
      readonly flip: boolean;
      readonly symmetric: boolean;
      readonly extend: boolean;
      readonly editing?: string;
    }
  | {
      /** Emboss (dialogs.rs Kind::Emboss, tool_definitions.rs Kind::Emboss): Profiles (as Extrude's), Target Face (a flat
       *  face by its step and role, optional), Depth, Type (Emboss or Deboss), and Offset X, Offset Y and Angle, each left
       *  out of the call while empty. `pickFace`: Target Face is the active input, so a click picks a face, not a region. */
      readonly kind: "emboss";
      readonly sketch: string | null;
      readonly profiles: readonly ProfilePick[];
      readonly defaults?: readonly ProfilePick[];
      readonly all?: true;
      readonly face: { readonly ref: { readonly step: string; readonly role: string }; readonly label: string } | null;
      readonly pickFace?: boolean;
      readonly depth: string;
      readonly mode: "emboss" | "deboss";
      readonly offsetX: string;
      readonly offsetY: string;
      readonly angle: string;
      readonly editing?: string;
    }
  | {
      /** Coil (dialogs.rs Kind::Primitive "solid.coil"): Profile (one region of a sketch, optional: it takes the place of
       *  Diameter, Section and Start Angle, which are kept while it stands), Axis and Base (or a round face, which gives
       *  both and the Diameter), two of Revolutions, Height and Pitch (`sizeBy`), the section, and Operation with Target
       *  Bodies. */
      readonly kind: "coil";
      readonly sketch?: string | null;
      readonly profiles?: readonly ProfilePick[];
      readonly defaults?: readonly ProfilePick[];
      /** Edit Coil of a step whose profiles are "all": sent back as "all" while the selection is left alone. */
      readonly all?: true;
      /** Profile is the active input: a click on a region takes it. */
      readonly pickProfile?: boolean;
      readonly axis: "X" | "Y" | "Z" | readonly [number, number, number];
      readonly base: readonly [string, string, string];
      readonly reversed: boolean;
      readonly sizeBy: "pitch" | "height" | "height_pitch";
      readonly diameter: string;
      readonly revolutions: string;
      readonly height: string;
      readonly pitch: string;
      readonly section: "circular" | "square" | "triangle";
      readonly sectionSize: string;
      readonly position: "inside" | "on_center" | "outside";
      readonly startAngle: string;
      readonly clockwise: boolean;
      readonly operation?: "new" | "join" | "cut" | "intersect";
      readonly targets?: readonly string[];
      readonly features?: readonly StepPick[];
      readonly pickTargets?: boolean;
      /** Round Face is the active input: a click takes the axis, the base and the diameter of a round wall. */
      readonly pickAxis?: boolean;
      /** The wall picked is on another component's body, at a place replay does not read that body at: what carries the
       *  axis and the base there, for a coil that joins, cuts or intersects that body. */
      readonly picked?: { readonly body: string; readonly carry: readonly number[] } | null;
      readonly editing?: string;
    }
  | {
      /** Box, Cylinder, Sphere and Torus (dialogs.rs Kind::Primitive), by `command`: the sizes by their param's name, the
       *  place (a box's corner, or its centre when `centred`; a cylinder's base) and a cylinder's axis, and Operation with
       *  Target Bodies. */
      readonly kind: "primitive";
      readonly command: PrimitiveCommand;
      readonly sizes: Readonly<Record<string, string>>;
      readonly at: readonly [string, string, string];
      readonly centred: boolean;
      readonly axis: "X" | "Y" | "Z" | readonly [number | string, number | string, number | string];
      /** The face or corner picked to place it, while X, Y and Z are not typed over: the point and (a flat face) its
       *  outward normal in the step's component. `carry`: the pick is on another component's body, at a place replay does
       *  not read that body at; what carries the point there, for a solid that joins, cuts or intersects that body. */
      readonly on?: { readonly body: string; readonly label: string; readonly point: readonly [number, number, number]; readonly normal: readonly [number, number, number] | null; readonly carry?: readonly number[] } | null;
      /** Point is the active input: a click on a face or a corner places the solid. */
      readonly pickPoint?: boolean;
      readonly operation?: "new" | "join" | "cut" | "intersect";
      readonly targets?: readonly string[];
      readonly pickTargets?: boolean;
      readonly editing?: string;
    }
  | {
      /** Thread (dialogs.rs Kind::Thread, dialogs_thread.rs): the round wall of a hole or a shaft, cosmetic or modeled, of
       *  the size chosen or (`size` empty) the one of `series` that fits it. `from`: where the face was clicked, which says
       *  the end a thread over a Length or with an Offset starts from. */
      readonly kind: "thread";
      readonly face: { readonly ref: { readonly step: string; readonly role: string }; readonly label: string } | null;
      readonly from: readonly [number, number, number] | null;
      readonly series: ThreadSeriesKey;
      readonly size: string;
      readonly threadClass: string;
      readonly hand: "right" | "left";
      readonly starts: number;
      readonly modeled: boolean;
      readonly toBottom: boolean;
      readonly extent: "full" | "length";
      readonly length: string;
      readonly offset: string;
      readonly editing?: string;
    }
  | {
      /** Hole (dialogs.rs Kind::Hole, dialogs_hole.rs): Placement (Point on Face or From Sketch), Hole Type (Simple,
       *  Counterbore, Countersink), Hole Tap Type (Simple, Clearance with ISO 273 size/fit/screw head, Tapped with
       *  thread size/class/hand/depth), Extents (Distance, To Object, All), and Drill Point (Flat or Angle). */
      readonly kind: "hole";
      readonly placement: "point" | "sketch";
      readonly position: readonly [number, number, number] | null;
      readonly positionLabel: string | null;
      readonly sketch: string | null;
      readonly points: readonly string[];
      readonly flip: boolean;
      readonly holeType: "simple" | "counterbore" | "countersink";
      readonly tapType: "simple" | "clearance" | "tapped";
      readonly extent: "distance" | "to" | "all";
      readonly angled: boolean;
      readonly diameter: string;
      readonly depth: string;
      readonly to: {
        readonly ref:
          | { readonly face: { readonly step: string; readonly role: string } }
          | { readonly vertex: { readonly step: string; readonly role: string } }
          | { readonly point: readonly [number, number, number] };
        readonly label: string;
      } | null;
      readonly pickTo?: boolean;
      readonly tipAngle: string;
      readonly cbDiameter: string;
      readonly cbDepth: string;
      readonly csDiameter: string;
      readonly csAngle: string;
      readonly headClearance: string;
      readonly clearanceSize: string;
      readonly clearanceFit: "close" | "normal" | "loose";
      readonly head: "" | "ISO 4762" | "ISO 7380-1" | "ISO 10642";
      readonly headGap: string;
      readonly thread: string;
      readonly threadClass: string;
      /** The groove is cut into the hole, not only recorded. */
      readonly modeled: boolean;
      readonly threadFullDepth: boolean;
      readonly threadDepth: string;
      readonly hand: "right" | "left";
      /** API-authored placement/series fields preserved on Edit Hole until the user changes placement or thread. */
      readonly fromPosition?: true | undefined;
      readonly direction?: readonly [number, number, number] | undefined;
      readonly single?: true | undefined;
      readonly series?: string | undefined;
      readonly editing?: string;
    }
  | {
      /** Combine (dialogs.rs Kind::Combine): Target Body, Tool Bodies, Operation (Join, Cut, Intersect) and Keep Tools;
       *  `active` is the input a body pick goes to. */
      readonly kind: "combine";
      readonly target: string | null;
      readonly tools: readonly string[];
      /** Whole steps in Tool Bodies, as Extrude's in its Target Bodies. */
      readonly features?: readonly StepPick[];
      readonly operation: "join" | "cut" | "intersect";
      readonly keepTools: boolean;
      readonly active: "target" | "tools";
      readonly editing?: string;
    }
  | {
      readonly kind: "fillet";
      readonly edges: readonly EdgePick[];
      /** The edges it was opened with (Edit Feature): while they are the selection, OK sends none, so that a new size answers
       *  no question which edge one of them was. */
      readonly editedEdges?: readonly EdgePick[];
      readonly radius: string;
      /** Type (dialogs_dense.rs FILLET_TYPES): Constant radius when absent, or Full round, which takes `faces` (a side, the
       *  end to round, the parallel side) in place of the edges and the radius. */
      readonly type?: "constant" | "full_round";
      readonly faces?: readonly EdgePick[];
      readonly editing?: string;
      /** Edit Fillet of an {all: <step>} fillet: the step whose body's edges it rounds (`edges` is then empty: the set is
       *  every edge of the body when the fillet runs, which no list names). OK sends {all} back while the selection is left
       *  alone; a pick or a clear drops it (patchDialog), as Extrude's `all`. */
      readonly all?: string;
    }
  | {
      /** Chamfer (dialogs.rs Kind::Chamfer, src/ui/dialogs/ChamferDialog.tsx): the edges and `all` as Fillet's, Chamfer
       *  Type, each size as typed (kept while another type is shown), and Flip. */
      readonly kind: "chamfer";
      readonly edges: readonly EdgePick[];
      /** As Fillet's. */
      readonly editedEdges?: readonly EdgePick[];
      readonly size: "equal" | "two" | "angle";
      readonly distance: string;
      readonly distance2: string;
      readonly angle: string;
      readonly flip: boolean;
      /** Corners: how three bevels meet, a point or the corner cut flat. `cornerWas`, what an edited chamfer
       *  has. */
      readonly corner: "mitre" | "chamfer";
      readonly cornerWas?: "mitre" | "chamfer";
      readonly editing?: string;
      readonly all?: string;
    }
  | {
      /** Shell (dialogs.rs Kind::Shell, src/ui/dialogs/ShellDialog.tsx): Faces/Body is the faces to open, or without any the
       *  body to hollow closed, Thickness as typed, Direction and Tangent Chain. */
      readonly kind: "shell";
      readonly faces: readonly EdgePick[];
      readonly body: string | null;
      readonly thickness: string;
      readonly direction: "inside" | "outside" | "both";
      readonly tangentChain: boolean;
      readonly editing?: string;
    }
  | { readonly kind: "measure"; readonly items: readonly Sel[] }
  /** Section Analysis (src/ui/section/dialog.ts). */
  | SectionDialogState
  /** Offset Plane and Plane at Angle (dialogs/planes.ts). */
  | OffsetPlaneState
  | AnglePlaneState
  /** The other construction planes, the axes and the points (dialogs/datums.ts). */
  | DatumDialogState
  /** Interference (ui-egui dialogs_assembly.rs Asm::Interference, src/ui/interference.ts): the bodies picked (all when
   *  none), the clearance as typed, the listed pair chosen (by its "a · b" label), why it is meant as typed, and NuoCAD's
   *  Make requirement fields: the minimum gap as typed and the requirement's prose. */
  | InterferenceState
  /** Compare Bodies (src/ui/compareBodies.ts): the two bodies picked, the tolerance typed and the place shown alone. */
  | CompareBodiesState
  /** Compare Designs (src/ui/compareDesigns.ts): the two designs chosen, the tolerance typed and the body shown alone. */
  | CompareDesignsState
  /** Appearance (ui-egui dialogs_appearance.rs, src/ui/appearanceDialog.ts): a library look or a colour and opacity, on
   *  the bodies or faces picked. */
  | AppearanceState
  /** Physical Material (ui-egui dialogs_library.rs, src/ui/materialDialog.ts): the bodies picked or a component, the
   *  material chosen, and a material being made or changed. */
  | MaterialState
  /** Center of Mass (src/ui/centerOfMass.ts): the bodies picked, all when none. */
  | CenterOfMassState
  /** Intersect (dialogs.rs SketchIntersect): the picked geometry or bodies, as the references the command takes, the
   *  selection filter (Geometry or Bodies) and Projection Link. */
  | { readonly kind: "intersect"; readonly items: readonly { readonly ref: unknown; readonly label: string }[]; readonly bodies: boolean; readonly projectionLink: boolean }
  /** Redefine Sketch Plane (sketch_attachment_ui.rs): the sketch, the plane picked for it (null: none yet) and how it
   *  faces: "keep" the way it did (the core picks the turn, #12705), "plane" the new plane's own side, or a turn about x or y. */
  | { readonly kind: "redefine"; readonly sketch: string; readonly plane: unknown; readonly planeLabel: string | null; readonly flip: "keep" | "plane" | "x" | "y" }
  | PatternDialogState
  /** Move/Copy Sketch Entities (dialogs/sketchMove.ts). */
  | SketchMoveDialogState
  /** sketch.offset (sketch_modify_ui.rs Mod::Offset): the curves picked, Direction (One Side, Two Sides, Symmetric), the
   *  distances as typed, Flip and Chain. */
  | { readonly kind: "offset"; readonly curves: readonly string[]; readonly mode: "one" | "two" | "symmetric"; readonly distance: string; readonly distance2: string; readonly flip: boolean; readonly chain: boolean }
  /** Insert SVG (dialogs_insert_drawing.rs, with NuoCAD's filter set): the file, its placement and the filter's settings
   *  (dialogs/insertSvg.ts). */
  | InsertSvgState
  /** The canvas dialogs (dialogs/canvas.ts): Insert Canvas, Edit Canvas, Calibrate, Straighten and Trace Region. */
  | InsertCanvasState
  | EditCanvasState
  | CalibrateCanvasState
  | StraightenCanvasState
  | TraceCanvasState
  /** File › Save as mesh… (dialogs_save_mesh.rs, with NuoCAD's chord, ASCII, unit and per-body rows): src/ui/meshExport.ts. */
  | SaveMeshState
  /** Move Occurrence (step A1): src/ui/dialogs/occurrenceMove.ts. */
  | MoveOccurrenceState
  /** Move/Copy and Mirror of bodies: src/ui/dialogs/bodyMotion.ts. */
  | MoveBodiesState
  | MirrorBodiesState
  /** Rectangular and Circular Pattern of bodies: src/ui/dialogs/solidPattern.ts. */
  | SolidPatternState
  /** Split Body: src/ui/dialogs/splitCalls.ts. */
  | SplitBodyState
  /** Insert Mesh: the unit, gap and up axis of a picked mesh file, with a preview (src/ui/meshImport.ts). */
  | InsertMeshState
  /** Joints between placed parts: src/ui/dialogs/joint.ts. */
  | JointDialogState
  | RigidGroupState
  | DriveJointState
  | CapturePositionState
  /** File › Update Links… (step A3a, decision 56): the linked files and which are ticked (src/ui/links.ts). */
  | UpdateLinksState;

export interface InterferenceState {
  readonly kind: "interference";
  readonly bodies: readonly string[];
  readonly clearance: string;
  readonly pair: string | null;
  readonly reason: string;
  readonly minimum: string;
  readonly prose: string;
}

export interface CompareBodiesState {
  readonly kind: "compareBodies";
  readonly a: string | null;
  readonly b: string | null;
  /** The input a body clicked goes to. */
  readonly active: "a" | "b";
  readonly tolerance: string;
  /** The place of the result shown alone in the view, by its number; null: all of them. */
  readonly region: number | null;
}

/** A state of a design to compare (src/ui/compareDesigns.ts): the open one now, as last saved or as it was at a revision,
 *  or a file, put in as a design asset while the dialog is open. */
export type DesignChoice = { readonly from: "now" } | { readonly from: "saved" } | { readonly from: "revision"; readonly revision: number } | { readonly from: "file"; readonly name: string; readonly asset: string };

export interface CompareDesignsState {
  readonly kind: "compareDesigns";
  readonly a: DesignChoice;
  readonly b: DesignChoice;
  readonly tolerance: string;
  /** The row of the result shown alone in the view (compareDesigns.ts DesignRow.body); null: all that differ. */
  readonly body: string | null;
}

/** What the viewport draws over the design for a check (src/ui/interference.ts): the volumes two bodies share in red,
 *  and the closest points of a gap joined by a line (green when it holds, red when not). A comparison
 *  (src/ui/compareBodies.ts) draws material only its second body has in green (`tone`). Drawn only while the design is
 *  at `revision`, so it never shows over a design it was not worked out for. */
export interface Overlay {
  readonly revision: number;
  readonly meshes: readonly { readonly positions: readonly number[]; readonly indices: readonly number[]; readonly tone?: "error" | "success" }[];
  readonly gaps: readonly { readonly from: readonly [number, number, number]; readonly to: readonly [number, number, number]; readonly ok: boolean }[];
}

export interface Status {
  readonly text: string;
  readonly error: boolean;
  readonly at: number;
}

/** The open design as a file: its name, the revision last saved or opened, the project file it came from (its other
 *  files are written back on save) and where Save writes it (a browser file handle, when the browser gives one). */
export interface DocFile {
  readonly name: string;
  readonly savedRevision: number;
  readonly project: Project | null;
  readonly handle: unknown;
  /** Changes outside the log the file does not hold yet: a voice note recorded or deleted (src/ui/voice.ts). */
  readonly changed?: boolean;
}

/** Runs `left` whenever another design takes the place of the open one (AppState.designs): what is under way on the one
 *  that is left (a drag, a menu, a name being typed) would go on in the other, whose steps can have the same ids. */
export function onDesignLeft(left: () => void): () => void {
  return useStore.subscribe((s, prev) => {
    if (s.designs !== prev.designs) left();
  });
}

/** What was done to the design through this store: a change that landed, or another design opened. A person does it, or an
 *  agent that uses this tab's own controls (`agent`: asAgent, or replaceDocument told so); what an agent does on its own
 *  session comes as pushed revisions and is no act of the store's. */
export type StoreAct = { readonly agent: boolean } & (
  | { readonly kind: "changed"; readonly call: OpCall; readonly command: string; readonly intent: string; readonly before: Snapshot | null; readonly after: Snapshot; readonly result: OpResult }
  | { readonly kind: "opened"; readonly after: Snapshot }
);

/** How many acts of an agent through this tab run now (agent/events.ts). */
let agentActing = 0;
export const agentIsActing = (): boolean => agentActing > 0;
/** What is queued from now on is an agent's, until the function this answers is called. */
export function asAgent(): () => void {
  agentActing++;
  let done = false;
  return () => {
    if (!done) agentActing--;
    done = true;
  };
}

const actListeners = new Set<(act: StoreAct) => void>();

/** Hears each StoreAct once the store shows it (the feed an agent reads what the user did from: agent/events.ts). */
export function onStoreAct(heard: (act: StoreAct) => void): () => void {
  actListeners.add(heard);
  return () => void actListeners.delete(heard);
}

const acted = (act: StoreAct) => actListeners.forEach((f) => f(act));

export const UNTITLED: DocFile = { name: "Untitled", savedRevision: 0, project: null, handle: null };

/** The open design's revision. During a replay the snapshot is the prefix shown, so it is the one the replay began on
 *  (nothing changes it until the replay ends). */
export function openRevision(s: Pick<AppState, "snapshot" | "replay">): number {
  return s.replay ? s.replay.docRevision : (s.snapshot?.state.revision ?? 0);
}

/** Whether the design has changes its file does not hold. */
export function unsaved(s: Pick<AppState, "snapshot" | "doc" | "replay">): boolean {
  return openRevision(s) !== s.doc.savedRevision || s.doc.changed === true;
}

/** A replay running (docs/plans/2026-11-18-construction-replay.md step 3): what it plays, which history, how many of its
 *  entries are shown, and whether it plays. The design shown is the prefix; the document is locked until it ends. */
export interface Replay {
  /** The open design's own log, or a recording watched without replacing it (its file name). */
  readonly source: string | null;
  readonly histories: Readonly<Record<History, readonly ReplayEntry[]>>;
  readonly history: History;
  /** Entries of the history shown (0: the empty design). */
  readonly at: number;
  readonly playing: boolean;
  /** The session track recorded with the log (camera, selection, tools), in revision order; empty when none was. */
  readonly track: readonly TrackEvent[];
  /** Whether the camera and selection follow the track (a viewport gesture lets go, the bar's toggle takes it again). */
  readonly follow: boolean;
  /** The open design's revision when the replay began: what Save and leaving the page compare while it runs. */
  readonly docRevision: number;
  /** The runtime was asked to end it. The next snapshot is the open design's and ends it here too (adopt); until then the
   *  prefix stays on show and the design locked, as what is seen is not what an edit would change. */
  readonly ended?: true;
}

/** Why a change to the construction is refused while a replay runs. */
export const REPLAYING = "a replay is running (Esc or End Replay ends it)";
const REPLAY_RUNS: ErrorBase = { code: "Disabled", what: `the design cannot change: ${REPLAYING}`, recovery: "end the replay, then retry", sideEffects: "none", context: {} };

/** Settles once OCCT loaded or failed to (`startError` then says why): at once when the app waits for none. */
let kernelEnd: Promise<void> = Promise.resolve();
export const kernelSettled = (): Promise<void> => kernelEnd;

export interface AppState {
  /** The runtime answers: sketches always, solids once `kernelLoading` is false (they wait until then). */
  readonly ready: boolean;
  readonly kernelLoading: boolean;
  readonly startError: string | null;
  readonly snapshot: Snapshot | null;
  readonly meshes: ReadonlyMap<string, DisplayTessellation>;
  readonly preview: { readonly snapshot: PreviewSnapshot; readonly meshes: ReadonlyMap<string, DisplayTessellation> } | null;
  readonly previewError: string | null;
  /** What to say of a preview that was stopped at its time limit (PREVIEW_LIMIT_MS): nothing is wrong with the call, and OK
   *  builds it without one. */
  readonly previewStopped: string | null;
  /** What the shown preview or preview error answers (previewKey): a dialog commits only what it has seen previewed. */
  readonly previewFor: string | null;
  readonly theme: ThemeName;
  readonly themeId: string;
  readonly tab: "SOLID" | "SKETCH";
  readonly selection: readonly Sel[];
  readonly hover: Sel | null;
  /** The sketch tool's command id (sketch/tools.ts holds its state). */
  readonly tool: string | null;
  readonly dialog: Dialog | null;
  /** The Sketch Report window (sketch_report.rs): the sketch it inspects, read again whenever the design changes. A window
   *  of its own, not a dialog: it stays open while tools edit the sketch. */
  readonly sketchReport: string | null;
  /** File › Design Properties… (design_properties.rs, src/ui/designProperties.ts): a window of its own beside the command
   *  dialog, as upstream's, so starting a command keeps what was typed in it and not applied. */
  readonly properties: DesignPropertiesState | null;
  /** Bumped each time the Design Properties window opens or closes (dialogGen for it). */
  readonly propertiesGen: number;
  /** Why OK in the Design Properties window was refused, until a field changes (dialogError for it). */
  readonly propertiesError: string | null;
  /** What the window's OK applied when it last closed because that landed a step (each changed property's text, empty
   *  when removed), or null: a session track tells that close from a Cancel and shows what it applied. */
  readonly propertiesApplied: Readonly<Record<string, string>> | null;
  /** The Parameters window (Change Parameters, src/ui/parameters.ts; upstream params_dialog.rs): a window of its own
   *  beside the command dialog, as Design Properties is. Each change it makes is a step of its own as it is applied. */
  readonly parameters: ParametersState | null;
  /** Bumped each time the Parameters window opens or closes. */
  readonly parametersGen: number;
  /** Why the Parameters window's last change was refused, until a field changes. */
  readonly parametersError: string | null;
  /** Bumped each time a dialog opens or closes: a dialog's own work (its preview, its commit closing it) belongs to one
   *  opening, and opening the same dialog again starts afresh. */
  readonly dialogGen: number;
  readonly dialogError: string | null;
  /** A check's evidence over the design (the Interference dialog, a requirement's row); a dialog opening or closing
   *  takes it away. */
  readonly overlay: Overlay | null;
  readonly status: Status | null;
  readonly messages: readonly Status[];
  /** A mutation is in flight or queued (sketch tools ignore clicks meanwhile). */
  readonly busy: boolean;
  readonly showOrigin: boolean;
  /** The bodies hidden with their eye, by name: those of the snapshot shown that `hiddenMakers` hides. */
  readonly hiddenBodies: ReadonlySet<string>;
  /** The hidden bodies by the step that made each (BodyView.maker): the eye follows a rename, a new body that takes a
   *  deleted one's name starts shown, and Undo brings the deleted one back hidden (upstream #32615, #34155). */
  readonly hiddenMakers: ReadonlySet<string>;
  /** Construction planes, axes and points hidden with their eye, by step id: view state, as a body's eye is. */
  readonly hiddenPlanes: ReadonlySet<string>;
  /** Sketches whose linked reference geometry is hidden (the palette's Projected Geometries, sketch_palette.rs): view
   *  state, kept out of the log as a body's eye is. */
  readonly hiddenProjected: ReadonlySet<string>;
  /** Sketches whose grid is hidden while open (the Sketch Palette's Sketch Grid, sketch/grid.ts). */
  readonly hiddenGrid: ReadonlySet<string>;
  readonly sbox: { readonly x: number; readonly y: number } | null;
  /** How many menus are open (each registers itself while mounted): the view keys are theirs meanwhile. */
  readonly menus: number;
  readonly recent: readonly string[];
  readonly snap: boolean;
  /** Bumped when the camera should look at the open sketch (Viewport reacts). */
  readonly lookAtSketch: number;
  readonly fitRequest: number;
  readonly doc: DocFile;
  /** Counts the designs that took the place of the open one (Open, New Design, another client's): work that waited on a
   *  picker or a worker looks at it before it writes to `doc`. */
  readonly designs: number;
  readonly replay: Replay | null;
  /** The step last open for editing, in its dialog or as the open sketch, kept after it closes so the timeline still
   *  shows where the work was (ui-egui timeline.rs last_edited, upstream #33061). A replay leaves it. */
  readonly lastEdited: string | null;

  connect(transport: Transport): Promise<void>;
  /** Sends a change to the design. `design` (AppState.designs) is the one it is meant for when something was awaited since
   *  the person asked for it (a file picker, a file being read): refused when another took its place. */
  mutate(call: OpCall, intent: string, design?: number): Promise<{ ok: true; result: OpResult } | { ok: false; error: ErrorBase }>;
  /** Resolves once the mutations queued so far have answered and their snapshots are adopted. */
  settled(): Promise<void>;
  /** When the oldest request the runtime has not answered yet was sent (Date.now()), or null. */
  waitingSince(): number | null;
  /** Whether the runtime is there and has left no request unanswered for longer than `ms`. */
  answers(ms: number): boolean;
  requestPreview(call: OpCall | null): void;
  /** Where occurrence.drag with these parameters would put the parts, nothing changed: each step of a drag in the view. */
  dragStep(params: Readonly<Record<string, unknown>>): Promise<Result<DragReport>>;
  /** A mutation tried on a copy of the design, for a tool that needs to know what it would do (never committed). */
  dryRun(call: OpCall): Promise<Response | null>;
  setTheme(t: ThemeName, themeId?: string): void;
  select(sel: Sel | null, mode?: "replace" | "toggle"): void;
  setHover(sel: Sel | null): void;
  setTool(tool: string | null): void;
  /** Opens `d` (closes the dialog: null). `takeSelection`: `d` is a pick dialog whose inputs the selection filled, so the
   *  selection is cleared and kept for its Cancel (cancelDialog). */
  openDialog(d: Dialog | null, takeSelection?: boolean): void;
  /** Cancel of the open dialog: closes it, and puts back the selection it took when it opened, as long as nothing
   *  changed meanwhile (dialogs.rs restore_preselection, upstream 787e78ab39, aff37b258d, e82b91ef5b). */
  cancelDialog(): void;
  patchDialog(patch: Partial<Dialog>): void;
  setDialogError(e: string | null): void;
  setOverlay(o: Overlay | null): void;
  /** Opens (fresh, as upstream's) or closes the Design Properties window; `applied`, what OK applied, when its OK landed a
   *  step. */
  openProperties(d: DesignPropertiesState | null, applied?: Readonly<Record<string, string>>): void;
  patchProperties(patch: Partial<Pick<DesignPropertiesState, "fields" | "also">>): void;
  setPropertiesError(e: string | null): void;
  /** Opens (fresh) or closes the Parameters window. */
  openParameters(d: ParametersState | null): void;
  /** Changes what the Parameters window holds; `keepError`: the change is not the user's typing (a list read again). */
  patchParameters(patch: Partial<Omit<ParametersState, "kind">>, keepError?: boolean): void;
  setParametersError(e: string | null): void;
  say(text: string, error?: boolean): void;
  toggleBody(name: string): void;
  togglePlane(step: string): void;
  toggleProjected(sketch: string): void;
  /** Shows or hides `sketch`'s grid while it is open (sketch/grid.ts chooses it and keeps the choice). */
  setSketchGrid(sketch: string, shown: boolean): void;
  setShowOrigin(v: boolean): void;
  openSBox(at: { x: number; y: number } | null): void;
  /** An open menu takes the view keys (`menus` + 1) until the returned release, which counts once. */
  claimViewKeys(): () => void;
  noteRecent(id: string): void;
  setSnap(v: boolean): void;
  requestLookAtSketch(): void;
  requestFit(): void;
  /** A solidcraft file's design as a NuoCAD log for `replaceDocument`, with what became of it; the open design stays. */
  convertSolidcraft(bytes: Uint8Array): Promise<{ ok: true; log: string; assets: Readonly<Record<string, Uint8Array>>; report: SolidcraftReport } | { ok: false; error: ErrorBase }>;
  /** Replaces the document with a log file's (Open) or an empty one (New Design), after the mutations queued so far; the
   *  selection, dialog, preview and hidden bodies belonging to the old design go. A refused file leaves it as it was.
   *  `agent`: an agent opens it, not the person (StoreAct). */
  replaceDocument(req: { kind: "open"; log: string; assets?: Readonly<Record<string, Uint8Array>>; over?: DesignMark } | { kind: "new" }, agent?: boolean): Promise<{ ok: true; warnings: readonly string[] } | { ok: false; error: ErrorBase }>;
  /** An image's bytes into the open design's assets (PNG or JPEG; an SVG is drawn into a PNG first, canvasSvg.ts): the
   *  asset's name for canvas.insert's `path`, its format and size. Queued behind the mutations, as the insert after it;
   *  `design` as in mutate. */
  addAsset(bytes: Uint8Array, design?: number): Promise<Result<Asset>>;
  /** Lets an asset go that no step names (the call it was added for was refused), so a refused file does not stay in
   *  memory; the runtime keeps one a log entry names. Queued as addAsset is. */
  dropAsset(name: string): Promise<void>;
  /** A read-only registry command (sketch.drawing_bounds for the Insert SVG dialog) answered by the runtime, not queued
   *  behind the mutations: what it reads does not depend on the design. */
  /** A read-only command by id; on success, the revision of the design it read. */
  read(id: string, params: Record<string, unknown>): Promise<Result<unknown> & { readonly revision?: number }>;
  /** An asset's bytes by name (a canvas's image, for the viewport to draw), answered by the runtime, not queued behind
   *  the mutations: an asset never changes once added. */
  asset(name: string): Promise<Result<Uint8Array>>;
  /** An image of a mesh asset by its number there: what an imported material is drawn with. */
  assetImage(name: string, image: number): Promise<Result<Uint8Array>>;
  /** The file formats extensions read, beside NuoCAD's own. */
  formats(): Promise<readonly FormatInfo[]>;
  /** A picked mesh file as a design can keep it (the runtime's file.convert). It takes no turn among the edits. */
  convertFile(file: ConvertRequest): Promise<Converted>;
  /** The latest entries of the design's history, oldest first (Compare Designs offers the design as it was after each);
   *  none when the runtime cannot say. */
  history(): Promise<readonly HistoryLine[]>;
  /** sketch.inspect of a sketch, after the mutations queued so far (the Sketch Report window). */
  inspectSketch(sketch: string): Promise<Result<SketchInspected>>;
  /** The document's log file and the revision it holds, after the mutations queued so far (Save). */
  fetchLog(): Promise<{ ok: true; log: string; revision: number; assets: Readonly<Record<string, Uint8Array>> } | { ok: false; error: ErrorBase }>;
  /** The log as it is now, for the copy kept of unsaved changes (src/ui/autosave.ts): it waits for no change that is
   *  queued and does not count as busy, so nothing the person does meanwhile is held up. null while it can't be read, and
   *  when another design took the place of the one shown. */
  readLog(assets: boolean): Promise<{ readonly log: string; readonly revision: number; readonly assets: Readonly<Record<string, Uint8Array>> } | null>;
  setDoc(doc: DocFile): void;
  /** Starts a replay of the open design's log, or of a log file (`log`, from file `source`), showing the empty design. */
  beginReplay(log?: { text: string; source: string; assets?: Readonly<Record<string, Uint8Array>> }): Promise<{ ok: true; warnings: readonly string[] } | { ok: false; error: ErrorBase }>;
  /** Shows the first `upTo` entries of `history` (default: the one shown). Answers whether it was shown; a request
   *  overtaken by a later one is not adopted. */
  showReplay(upTo: number, history?: History): Promise<boolean>;
  setReplayPlaying(playing: boolean): void;
  /** Draws entry `upTo` of the history shown (an extrude, fillet or chamfer) at `fraction` of its size, as the preview over the
   *  design before it; false when the runtime could not build it. `null` clears it. */
  growReplay(upTo: number, fraction: number | null): Promise<boolean>;
  /** Sets the replay's track (null: keeps it) and whether the view follows it. */
  setReplayTrack(track: readonly TrackEvent[] | null, follow: boolean): void;
  /** Ends the replay and shows the open design again. */
  endReplay(): Promise<void>;
}

let client: RuntimeClient | null = null;
/** The client of each transport: a worker says hello once, so a second connect on it (NuoCAD mounted again on the same
 *  runtime) reuses the client that heard it instead of waiting for a hello that never comes. */
const clients = new WeakMap<Transport, RuntimeClient>();
/** The mutation queue: each waits for the one before it to answer. */
let queue: Promise<unknown> = Promise.resolve();
let queued = 0;
/** The last redraw that a change pushed by the runtime (another client's, an agent's) asked for. */
let pushed: Promise<unknown> = Promise.resolve();
/** Whether the store shows, within `ms`, every change the runtime has pushed: one of the section on show moves no
 *  revision to wait for. */
export async function pushesShown(ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  try {
    return await Promise.race([pushed.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The selection the open pick dialog took when it opened (dialogs.rs Preselection), with the dialog it belongs to and
 *  the design it named: Cancel puts it back only while the design's revision (which every landed step, Undo and Redo
 *  included, moves) and the open sketch are those, and nothing newer was selected. Any other closing drops it. */
let preselection: { readonly gen: number; readonly items: readonly Sel[]; readonly revision: number | undefined; readonly sketch: string | null } | null = null;
/** Which body each name in the open dialog means (followRenames.ts), as of the snapshot shown. */
let dialogBodies: NamedBodies = new Map();
/** A call as it goes to the runtime: a dialog lists a step's bodies under the names they have now, so an edit's names are
 *  read as those. A call that says how it means them itself (a recorded one, agent/replayInput.ts) goes as it is. */
const asShown = (call: OpCall): OpCall => (call.op === "amend" && call.current_names === undefined ? { ...call, current_names: true } : call);

/** Coalesced previews: one in flight, the latest request waits (no debounce, like ui-egui preview.rs:297-335). */
let previewInFlight = false;
let previewPending: OpCall | null | undefined;
/** Each preview request overtakes the ones before it; closing or clearing the preview (a null call) does too. */
const previews = overtaking();
/** How long a preview may take: one that takes longer holds up every other request. What the user confirms has no limit. */
const PREVIEW_LIMIT_MS = 30_000;
const PREVIEW_STOPPED = `The preview took longer than ${PREVIEW_LIMIT_MS / 1000} s and was stopped. OK still builds it, however long it takes.`;
/** Each replay show overtakes the ones before it, and the end overtakes them all: an answer to an older show is dropped. */
const replayShows = overtaking();
/** A replay.show request is with the runtime, its answer not back yet. */
let showing = false;
/** Overtaken when a growth preview is cleared (a pause, a seek, the end): a growth answered later is dropped. */
const replayGrowths = overtaking();

const ANOTHER_DESIGN: ErrorBase = { code: "Conflict", what: "another design was opened meanwhile", recovery: "look at the design that is open now, then retry", sideEffects: "none", context: {} };

function internalError(what: string): ErrorBase {
  return { code: "Internal", what, recovery: "reload the page", sideEffects: "none", context: {} };
}

export function mergeMeshes(prev: ReadonlyMap<string, DisplayTessellation>, snap: Snapshot): Map<string, DisplayTessellation> {
  // The client keeps exactly the meshes the latest snapshot references (the runtime assumes so).
  const next = new Map<string, DisplayTessellation>();
  for (const b of snap.bodies) {
    const m = snap.meshes[b.meshId] ?? prev.get(b.meshId);
    if (m) next.set(b.meshId, m);
  }
  return next;
}

/** The names of `bodies` that `makers` hides; `before` itself when it holds the same names, so nothing is told of a change. */
export function hiddenNames(bodies: readonly BodyView[], makers: ReadonlySet<string>, before: ReadonlySet<string>): ReadonlySet<string> {
  const names = new Set(bodies.flatMap((b) => (makers.has(b.maker) ? [b.name] : [])));
  return names.size === before.size && [...names].every((n) => before.has(n)) ? before : names;
}

/** The makers of the hidden bodies to show again in `next`: those a Join just took a shown body into. A Join keeps the
 *  name of the first body it meets, a hidden one too, and the body worked on would vanish from the view with it
 *  (crates/engine/src/cmd/features.rs show_joined, upstream #28521). A hidden body that only gained the step's own
 *  material stays hidden. A joined body reaches as far as each body in it, so its box says which it can hold. */
function shownByJoin(prev: Snapshot, next: Snapshot, hidden: ReadonlySet<string>): string[] {
  if (!hidden.size) return [];
  const own = (snap: Snapshot) => snap.bodies.filter((b) => b.placement === undefined);
  const box = (snap: Snapshot, name: string) => snap.state.bodies.find((b) => b.name === name)?.measures.bbox;
  const left = new Set(next.bodies.map((b) => b.maker));
  const taken = own(prev).filter((b) => !hidden.has(b.maker) && !left.has(b.maker)).flatMap((b) => box(prev, b.name) ?? []);
  if (!taken.length) return [];
  const was = new Map(own(prev).map((b) => [b.maker, b.meshId]));
  const EPS = 1e-6;
  return own(next).flatMap((b) => {
    if (!hidden.has(b.maker) || !was.has(b.maker) || was.get(b.maker) === b.meshId) return [];
    const step = next.steps.find((s) => s.stepId === b.step);
    if ((step?.params["operation"] ?? (step?.command === "solid.combine" ? "join" : null)) !== "join") return [];
    const at = box(next, b.name);
    return at && taken.some((t) => [0, 1, 2].every((i) => at.min[i]! <= t.min[i]! + EPS && at.max[i]! >= t.max[i]! - EPS)) ? [b.maker] : [];
  });
}

/** The dialogs of commands upstream enables only in a sketch (`enabled(in_sketch)`): Move/Copy, Offset, Rectangular and
 *  Circular Pattern, Intersect. */
const SKETCH_ONLY_DIALOGS: ReadonlySet<string> = new Set(["sketchMove", "offset", "sketchPattern", "intersect"]);

export const useStore = create<AppState>()((set, get) => {
  /** Lets go of what belongs to the document shown: its file, the dialogs, the selection, the tool, what is hidden. The
   *  design that takes its place has no file until its opener names one (setDoc): Save would write it over the old one's. */
  const leaveDocument = (): void => {
    // In one update, so nothing takes the closed dialog for one of the design that is left (the Edit Canvas card's
    // changes land when it closes).
    set((s) => ({ doc: { ...UNTITLED }, designs: s.designs + 1, dialog: null }));
    get().openDialog(null);
    get().openProperties(null);
    get().openParameters(null);
    set({ selection: [], hover: null, tool: null, hiddenBodies: new Set(), hiddenMakers: new Set(), hiddenPlanes: new Set(), hiddenProjected: new Set(), hiddenGrid: new Set(), sketchReport: null });
  };

  /** Whether `document` (Snapshot.document) is another design than the one shown; not where either is untold. */
  const isAnother = (document: number | undefined): boolean => {
    const shown = get().snapshot?.document;
    return shown !== undefined && document !== undefined && document !== shown;
  };

  /** Keeps tab, tool and selection consistent with the committed state after every snapshot (ui-egui lib.rs:754-759).
   *  `also` adds to the same store update (a replay's new position lands together with the prefix it shows). */
  const adopt = (snap: Snapshot, also?: (s: AppState) => Partial<AppState>): void => {
    // Another client opened another design: a dialog would go on with a design that is gone, on bodies of the same names.
    if (isAnother(snap.document)) leaveDocument();
    const sketching = snap.state.activeSketch !== null;
    // A dialog whose command works only in a sketch (Move/Copy, Offset, the patterns, Intersect) has nothing left to work
    // on once its sketch closes or another opens: it is cancelled rather than staying open to act on the next sketch's
    // ids (lib.rs sketch_closed_in, #7424).
    const wasOpen = get().snapshot?.state.activeSketch ?? null;
    const orphaned = SKETCH_ONLY_DIALOGS.has(get().dialog?.kind ?? "") && (snap.state.activeSketch === null || snap.state.activeSketch !== wasOpen);
    const followed = followRenames(get().dialog, dialogBodies, get().snapshot, snap);
    dialogBodies = followed.held;
    const from = get().snapshot;
    const shown = from && !get().replay && from.document === snap.document ? shownByJoin(from, snap, get().hiddenMakers) : [];
    if (shown.length) set((s) => ({ hiddenMakers: new Set([...s.hiddenMakers].filter((m) => !shown.includes(m))) }));
    set((s) => ({
      snapshot: snap,
      hiddenBodies: hiddenNames(snap.bodies, s.hiddenMakers, s.hiddenBodies),
      dialog: followed.dialog,
      meshes: mergeMeshes(s.meshes, snap),
      tab: sketching ? "SKETCH" : "SOLID",
      tool: sketching ? s.tool : null,
      selection: stillSelected(s.selection, from, snap),
      // In one update with the design: the prefix taken for it could count as saved, and its kept copy would go.
      ...(s.replay?.ended ? { replay: null, dialog: null, selection: [], hover: null, preview: null, previewError: null, previewStopped: null, previewFor: null } : {}),
      ...also?.(s),
    }));
    if (orphaned) get().cancelDialog();
  };

  /** Runs `run` after everything queued before it has answered; busy holds until the queue is empty. */
  const enqueue = <T,>(run: () => Promise<T>): Promise<T> => {
    queued++;
    set({ busy: true });
    const done = queue.then(run, run).finally(() => {
      if (--queued === 0) {
        set({ busy: false });
        // A preview asked for while the edit was out runs now, after the caller's own continuation: an OK that closes its
        // dialog drops it there (openDialog), so the feature just committed is not built again on top of itself.
        setTimeout(flushPreview, 0);
      }
    });
    queue = done.catch(() => undefined);
    return done;
  };

  const runPreview = (call: OpCall | null): void => {
    const current = previews.begin();
    if (!call || !client) {
      set({ preview: null, previewError: null, previewStopped: null, previewFor: null });
      return;
    }
    const answers = previewKey(call, designNow(get().snapshot?.state));
    // Once the current inputs make the feature fail, nothing is previewed: the last good geometry would contradict them
    // (a 1 mm extrusion still drawn at 0 mm). It stays up only while a newer request is out (preview.rs #3254).
    const failed = (what: string) => set({ previewError: what, previewStopped: null, previewFor: answers, ...(previewPending === undefined ? { preview: null } : {}) });
    previewInFlight = true;
    void client.request({ kind: "preview", call: asShown(call), limitMs: PREVIEW_LIMIT_MS }).then((r: Response) => {
      previewInFlight = false;
      if (r.kind === "preview" && current()) {
        const ev = r.ok ? r.preview.result.evaluation : null;
        if (ev && (ev.status === "failed" || ev.status === "conflict")) {
          // Accepted but unbuildable (a fillet too large to fit): an error like a refusal, so OK stays off.
          failed(ev.error?.what ?? ev.reason ?? ev.conflict?.phrase ?? `the step would be ${ev.status}`);
        } else if (r.ok) {
          const meshes = new Map(get().meshes);
          for (const [id, m] of Object.entries(r.preview.meshes)) meshes.set(id, m);
          set({ preview: { snapshot: r.preview, meshes }, previewError: null, previewStopped: null, previewFor: answers });
        } else if (r.error.code === "Stopped") set({ preview: null, previewError: null, previewStopped: PREVIEW_STOPPED, previewFor: answers });
        else failed(r.error.what);
      } else if (r.kind === "failed" && current()) failed(r.error.what);
      flushPreview();
    });
  };

  /** Runs the preview asked for while another was out or an edit was in flight, once neither is. */
  const flushPreview = (): void => {
    if (previewInFlight || get().busy || previewPending === undefined) return;
    const next = previewPending;
    previewPending = undefined;
    runPreview(next);
  };

  return {
    ready: false,
    kernelLoading: false,
    startError: null,
    snapshot: null,
    meshes: new Map(),
    preview: null,
    previewError: null,
    previewStopped: null,
    previewFor: null,
    theme: "dark",
    themeId: DEFAULT_THEME_ID,
    tab: "SOLID",
    selection: [],
    hover: null,
    tool: null,
    dialog: null,
    sketchReport: null,
    properties: null,
    propertiesGen: 0,
    propertiesError: null,
    propertiesApplied: null,
    parameters: null,
    parametersGen: 0,
    parametersError: null,
    dialogGen: 0,
    dialogError: null,
    overlay: null,
    status: null,
    messages: [],
    busy: false,
    showOrigin: true,
    hiddenBodies: new Set(),
    hiddenMakers: new Set(),
    hiddenPlanes: new Set(),
    hiddenProjected: new Set(),
    hiddenGrid: new Set(),
    sbox: null,
    menus: 0,
    recent: [],
    snap: true,
    lookAtSketch: 0,
    fitRequest: 0,
    doc: UNTITLED,
    designs: 0,
    lastEdited: null,
    replay: null,

    async connect(transport) {
      let c = clients.get(transport);
      if (!c) {
        const fresh = new RuntimeClient(transport);
        // Another client of the runtime (an agent's server beside the app) changed the design: draw it as it is now,
        // after the edits queued here have answered. The meshes held stay: only the bodies it changed are sent.
        fresh.onPush((p) => {
          if (client !== fresh) return;
          // A status only, not a line of the message log each time.
          if (p.kind === "design.converting") set({ status: { text: `Converting from solidcraft: ${p.done} of ${p.features} features…`, error: false, at: Date.now() } });
          if (p.kind === "kernel.restarted") get().say("OpenCascade, which builds the solids, crashed and was started again. A step that crashes it each time is marked as failed");
          // Started again, the kernel can have left out a step that crashes it.
          if (p.kind !== "revision" && p.kind !== "kernel.restarted") return;
          pushed = enqueue(async () => {
            const r = await fresh.request({ kind: "snapshot", refresh: true });
            const { replay } = get(), shown = replay && !replay.ended ? replay : null;
            if (client === fresh && r.kind === "snapshot") adopt(shown ? withReplayedSection(r.snapshot, shown, shown.history, shown.at) : r.snapshot);
          }).catch(() => undefined);
        });
        c = fresh;
      }
      clients.set(transport, c);
      client = c;
      set({ ready: false, kernelLoading: false, startError: null });
      try {
        await c.ready;
        const r = await c.request({ kind: "snapshot" });
        if (client !== c) return; // a later connect (the app mounted again) owns the state now
        if (r.kind === "failed") throw new Error(r.error.what);
        if (r.kind === "snapshot") adopt(r.snapshot);
        // OCCT came or failed already, perhaps while the snapshot was answered: a failure is shown as one of the start is.
        if (!c.kernelLoading) await c.kernel;
        if (client !== c) return;
        // OCCT may still load: the app sketches already, and what needs a solid waits in the runtime (runtime/answer.ts).
        set({ ready: true, kernelLoading: c.kernelLoading });
        if (c.kernelLoading)
          kernelEnd = c.kernel.then(
            () => void (client === c && set({ kernelLoading: false })),
            (e: unknown) => void (client === c && set({ ready: false, kernelLoading: false, startError: e instanceof Error ? e.message : String(e) })),
          );
      } catch (e) {
        if (client === c) set({ startError: e instanceof Error ? e.message : String(e) });
      }
    },

    mutate(call, intent, design = get().designs) {
      const c = client;
      if (!c) return Promise.resolve({ ok: false, error: internalError("the CAD runtime is not connected") });
      if (get().replay) {
        get().say(REPLAYING, true);
        return Promise.resolve({ ok: false, error: REPLAY_RUNS });
      }
      const id = call.op === "execute" ? call.id : call.op === "sketch.edit" ? (call.command === "sketch.draw.dimensioned" ? call.params.command : call.command) : call.op === "undo" ? "edit.undo" : call.op === "redo" ? "edit.redo" : call.op;
      const name = id === "amend" ? "Edit Feature" : id === "retract" ? "Delete" : label(id);
      if (get().designs !== design) {
        get().say(`${name}: ${ANOTHER_DESIGN.what}`, true);
        return Promise.resolve({ ok: false, error: ANOTHER_DESIGN });
      }
      // The design the change is meant for is the one shown now: another may be open once the ones queued have answered.
      const document = get().snapshot?.document;
      // Whose change it is shows as it is queued: another's act may run by the time it lands.
      const agent = agentIsActing();
      const run = async (): Promise<{ ok: true; result: OpResult } | { ok: false; error: ErrorBase }> => {
        // The revision is read when the mutation is sent, after the ones queued before it have answered.
        const before = get().snapshot, expectedRevision = before?.state.revision ?? 0;
        const r = await c.request({ kind: "mutate", mutation: { call: asShown(call), intent, expectedRevision, ...(document !== undefined ? { document } : {}) } });
        if (r.kind !== "mutated") {
          const error: ErrorBase = r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`);
          get().say(`${name}: ${error.what}`, true);
          // Whether it landed is unknown: read the design again, so the next edit carries the current revision.
          const fresh = await c.request({ kind: "snapshot" });
          if (fresh.kind === "snapshot") adopt(fresh.snapshot);
          return { ok: false, error };
        }
        adopt(r.snapshot);
        if (!r.ok) {
          get().say(`${name}: ${r.error.what}`, true);
          return { ok: false, error: r.error };
        }
        const ev = r.result.evaluation;
        if (ev.status === "failed" || ev.status === "conflict") get().say(`${name}: ${ev.error?.what ?? ev.reason ?? ev.conflict?.phrase ?? ev.status}`, true);
        else get().say(`${name} done`);
        acted({ kind: "changed", agent, call, command: id, intent, before, after: r.snapshot, result: r.result });
        return { ok: true, result: r.result };
      };
      return enqueue(run);
    },

    settled() {
      return queue.then(() => undefined);
    },

    waitingSince() {
      return client?.waitingSince() ?? null;
    },

    answers(ms) {
      const since = client?.waitingSince() ?? null;
      return client !== null && !client.stopped && (since === null || Date.now() - since <= ms);
    },

    async dryRun(call) {
      if (!client || get().replay) return null;
      return client.request({ kind: "preview", call: asShown(call), limitMs: PREVIEW_LIMIT_MS });
    },

    async dragStep(params) {
      const c = client;
      if (!c) return { ok: false as const, error: internalError("the CAD runtime is not connected") };
      const r = await c.request({ kind: "drag", params });
      if (r.kind === "dragged") return r.ok ? { ok: true as const, value: r.drag } : { ok: false as const, error: r.error };
      return { ok: false as const, error: r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`) };
    },

    requestPreview(call) {
      if (call && get().replay) return;
      // While an edit is in flight the design is about to change: a preview now would build on a revision about to go.
      if (previewInFlight || get().busy) previewPending = call;
      else {
        // This request is newer than any still waiting for an edit to land.
        previewPending = undefined;
        runPreview(call);
      }
    },

    setTheme(t, themeId) {
      const nextId = themeId ?? get().themeId;
      const resolved = applyTheme(t, nextId);
      set({ theme: resolved.appearance, themeId: resolved.theme.id });
    },

    select(sel, mode = "replace") {
      if (!sel) return set({ selection: [] });
      const cur = get().selection;
      if (mode === "toggle") {
        const has = cur.some((x) => sameSel(x, sel));
        return set({ selection: has ? cur.filter((x) => !sameSel(x, sel)) : [...cur, sel] });
      }
      set({ selection: [sel] });
    },

    setHover(sel) {
      const cur = get().hover;
      if (cur === sel || (cur && sel && sameSel(cur, sel))) return;
      set({ hover: sel });
    },

    setTool(tool) {
      set({ tool });
    },

    openDialog(d, takeSelection = false) {
      // A replay is view-only: Measure opens, a dialog that would change the design does not.
      if (d && d.kind !== "measure" && get().replay) return get().say(REPLAYING, true);
      previewPending = undefined;
      runPreview(null);
      dialogBodies = new Map();
      const s = get();
      const gen = s.dialogGen + 1;
      // While a pick dialog is open, its inputs alone show what the command will use (dialogs.rs take_preselection).
      const taken = d && takeSelection && s.selection.length > 0;
      preselection = taken ? { gen, items: s.selection, revision: s.snapshot?.state.revision, sketch: s.snapshot?.state.activeSketch ?? null } : null;
      set({ dialog: d, dialogGen: gen, dialogError: null, tool: d ? null : s.tool, hover: null, overlay: null, ...(taken ? { selection: [] } : {}) });
    },

    cancelDialog() {
      const saved = preselection;
      const gen = get().dialogGen;
      get().openDialog(null);
      const s = get();
      // A newer selection wins; a step landed, undone or redone meanwhile may number faces and edges anew.
      if (!saved || saved.gen !== gen || s.selection.length > 0 || s.replay || s.snapshot?.state.revision !== saved.revision || (s.snapshot?.state.activeSketch ?? null) !== saved.sketch) return;
      set({ selection: saved.items });
    },

    patchDialog(patch) {
      const d = get().dialog;
      if (!d) return;
      const next = { ...d, ...patch } as Dialog & { all?: unknown };
      // A pick or a clear makes an Edit Feature's whole-sketch or whole-body selection explicit, even when it puts back what
      // was there (upstream dialogs.rs `profile_selection_changed`).
      if (("profiles" in patch || "edges" in patch) && !("all" in patch) && "all" in next) delete next.all;
      set({ dialog: next, dialogError: null });
    },

    setDialogError(e) {
      set({ dialogError: e });
    },

    setOverlay(o) {
      set({ overlay: o });
    },

    openProperties(d, applied) {
      // A replay is view-only: the window changes the design.
      if (d && get().replay) return get().say(REPLAYING, true);
      set({ properties: d, propertiesGen: get().propertiesGen + 1, propertiesError: null, propertiesApplied: d === null ? applied ?? null : null });
    },

    patchProperties(patch) {
      const d = get().properties;
      if (d) set({ properties: { ...d, ...patch }, propertiesError: null });
    },

    setPropertiesError(e) {
      set({ propertiesError: e });
    },

    openParameters(d) {
      // A replay is view-only: the window changes the design.
      if (d && get().replay) return get().say(REPLAYING, true);
      set({ parameters: d, parametersGen: get().parametersGen + 1, parametersError: null });
    },

    patchParameters(patch, keepError = false) {
      const d = get().parameters;
      if (d) set({ parameters: { ...d, ...patch }, ...(keepError ? {} : { parametersError: null }) });
    },

    setParametersError(e) {
      set({ parametersError: e });
    },

    say(text, error = false) {
      const status = { text, error, at: Date.now() };
      set((s) => ({ status, messages: [...s.messages.slice(-199), status] }));
    },

    toggleBody(name) {
      const { snapshot, hiddenBodies, hiddenMakers } = get();
      const maker = snapshot?.bodies.find((b) => b.name === name)?.maker;
      if (maker === undefined) return;
      const makers = new Set(hiddenMakers);
      if (hiddenBodies.has(name)) makers.delete(maker);
      else makers.add(maker);
      set({ hiddenMakers: makers, hiddenBodies: hiddenNames(snapshot!.bodies, makers, hiddenBodies) });
    },

    togglePlane(step) {
      const next = new Set(get().hiddenPlanes);
      if (next.has(step)) next.delete(step);
      else next.add(step);
      set({ hiddenPlanes: next });
    },

    toggleProjected(sketch) {
      const next = new Set(get().hiddenProjected);
      if (next.has(sketch)) next.delete(sketch);
      else next.add(sketch);
      set({ hiddenProjected: next });
    },

    setSketchGrid(sketch, shown) {
      if (get().hiddenGrid.has(sketch) !== shown) return;
      const next = new Set(get().hiddenGrid);
      if (shown) next.delete(sketch);
      else next.add(sketch);
      set({ hiddenGrid: next });
    },

    setShowOrigin(v) {
      set({ showOrigin: v });
    },

    openSBox(at) {
      set({ sbox: at });
    },

    claimViewKeys() {
      set((s) => ({ menus: s.menus + 1 }));
      let released = false;
      return () => {
        if (released) return;
        released = true;
        set((s) => ({ menus: s.menus - 1 }));
      };
    },

    noteRecent(id) {
      set((s) => ({ recent: [id, ...s.recent.filter((x) => x !== id)].slice(0, 12) }));
    },

    setSnap(v) {
      set({ snap: v });
    },

    requestLookAtSketch() {
      set((s) => ({ lookAtSketch: s.lookAtSketch + 1 }));
    },

    requestFit() {
      set((s) => ({ fitRequest: s.fitRequest + 1 }));
    },

    convertSolidcraft(bytes) {
      const c = client;
      if (!c) return Promise.resolve({ ok: false as const, error: internalError("the CAD runtime is not connected") });
      return enqueue(async () => {
        const r = await c.request({ kind: "design.convert", bytes });
        if (r.kind === "design.converted") return r;
        return { ok: false as const, error: r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`) };
      });
    },

    replaceDocument(req, agent = agentIsActing()) {
      const c = client;
      if (!c) return Promise.resolve({ ok: false as const, error: internalError("the CAD runtime is not connected") });
      const run = async (): Promise<{ ok: true; warnings: readonly string[] } | { ok: false; error: ErrorBase }> => {
        const r = await c.request(req);
        const snap = r.kind === "snapshot" ? r.snapshot : r.kind === "opened" && r.ok ? r.snapshot : null;
        if (!snap) {
          const error = r.kind === "opened" && !r.ok ? r.error : r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`);
          if (r.kind === "failed") {
            // Whether the document changed is unknown: read it again.
            const fresh = await c.request({ kind: "snapshot" });
            if (fresh.kind === "snapshot") adopt(fresh.snapshot);
          }
          return { ok: false, error };
        }
        // adopt leaves the design before, where the snapshots tell one design from the next.
        if (!isAnother(snap.document)) leaveDocument();
        set({ meshes: new Map() });
        adopt(snap);
        acted({ kind: "opened", agent, after: snap });
        return { ok: true, warnings: r.kind === "opened" && r.ok ? r.warnings : [] };
      };
      return enqueue(run);
    },

    addAsset(bytes, design = get().designs) {
      const c = client;
      if (!c) return Promise.resolve({ ok: false as const, error: internalError("the CAD runtime is not connected") });
      return enqueue(async () => {
        // The file was picked for the design that was open then.
        if (get().designs !== design) return { ok: false as const, error: ANOTHER_DESIGN };
        const r = await c.request({ kind: "asset.add", bytes });
        if (r.kind === "asset.added") return r.ok ? { ok: true as const, value: r.asset } : { ok: false as const, error: r.error };
        return { ok: false as const, error: r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`) };
      });
    },

    dropAsset(name) {
      const c = client;
      if (!c) return Promise.resolve();
      return enqueue(async () => {
        await c.request({ kind: "asset.drop", name });
      });
    },

    async read(id, params) {
      const c = client;
      if (!c) return { ok: false as const, error: internalError("the CAD runtime is not connected") };
      const r = await c.request({ kind: "read", id, params });
      if (r.kind === "read") return r.ok ? { ok: true as const, value: r.value, revision: r.revision } : { ok: false as const, error: r.error };
      return { ok: false as const, error: r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`) };
    },

    async asset(name) {
      const c = client;
      if (!c) return { ok: false as const, error: internalError("the CAD runtime is not connected") };
      const r = await c.request({ kind: "asset", name });
      if (r.kind === "asset") return r.ok ? { ok: true as const, value: r.bytes } : { ok: false as const, error: r.error };
      return { ok: false as const, error: r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`) };
    },

    async assetImage(name, image) {
      const r = await client?.request({ kind: "asset.image", name, image });
      if (r?.kind === "asset.image") return r.ok ? { ok: true as const, value: r.bytes } : { ok: false as const, error: r.error };
      return { ok: false as const, error: r?.kind === "failed" ? r.error : internalError("the CAD runtime is not connected") };
    },

    async formats() {
      const r = await client?.request({ kind: "formats" });
      return r?.kind === "formats" ? r.formats : [];
    },

    async convertFile(file) {
      const r = await client?.request({ kind: "file.convert", ...file });
      if (r?.kind === "file.converted") return r;
      return { ok: false as const, error: r?.kind === "failed" ? r.error : internalError("the CAD runtime is not connected") };
    },

    async history() {
      const r = await client?.request({ kind: "history" });
      return r?.kind === "history" ? r.entries : [];
    },

    inspectSketch(sketch) {
      const c = client;
      if (!c) return Promise.resolve({ ok: false as const, error: internalError("the CAD runtime is not connected") });
      return enqueue(async () => {
        const r = await c.request({ kind: "sketch.inspect", sketch });
        if (r.kind === "sketch.inspected") return r.ok ? { ok: true as const, value: r.report } : { ok: false as const, error: r.error };
        return { ok: false as const, error: r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`) };
      });
    },

    fetchLog() {
      const c = client;
      if (!c) return Promise.resolve({ ok: false as const, error: internalError("the CAD runtime is not connected") });
      return enqueue(async () => {
        const r = await c.request({ kind: "log" });
        if (r.kind === "log" && isAnother(r.document)) {
          // Another client opened another design, and its snapshot is still on the way: the log is not of the design shown.
          const fresh = await c.request({ kind: "snapshot" });
          if (fresh.kind === "snapshot") adopt(fresh.snapshot);
          return { ok: false as const, error: ANOTHER_DESIGN };
        }
        if (r.kind === "log") return { ok: true as const, log: r.log, revision: r.revision, assets: r.assets ?? {} };
        return { ok: false as const, error: r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`) };
      });
    },

    async readLog(assets) {
      const r = await client?.request({ kind: "log", assets });
      return r?.kind === "log" && !isAnother(r.document) ? { log: r.log, revision: r.revision, assets: r.assets ?? {} } : null;
    },

    setDoc(doc) {
      set({ doc });
    },

    beginReplay(log) {
      const c = client;
      if (!c) return Promise.resolve({ ok: false as const, error: internalError("the CAD runtime is not connected") });
      return enqueue(async () => {
        if (get().replay) return { ok: false as const, error: REPLAY_RUNS };
        const r = await c.request(log ? { kind: "replay.begin", log: log.text, ...(log.assets ? { assets: log.assets } : {}) } : { kind: "replay.begin" });
        if (r.kind !== "replay.begun" || !r.ok) return { ok: false as const, error: r.kind === "replay.begun" && !r.ok ? r.error : r.kind === "failed" ? r.error : internalError(`unexpected runtime answer ${r.kind}`) };
        get().openDialog(null);
        get().openProperties(null);
        get().openParameters(null);
        const docRevision = get().snapshot?.state.revision ?? 0;
        set({ replay: { source: log?.source ?? null, histories: r.histories, history: "everything", at: 0, playing: false, track: [], follow: false, docRevision }, selection: [], hover: null, tool: null });
        const shown = await c.request({ kind: "replay.show", history: "everything", upTo: 0 });
        if (shown.kind === "replay.shown" && shown.ok) adopt(shown.snapshot);
        return { ok: true as const, warnings: r.warnings };
      });
    },

    showReplay(upTo, history) {
      const c = client;
      const rp = get().replay;
      if (!c || !rp) return Promise.resolve(false);
      const h = history ?? rp.history;
      const current = replayShows.begin();
      return enqueue(async () => {
        // Overtaken while it waited its turn: the runtime is not moved to a step the bar no longer asks for.
        if (!current() || !get().replay) return false;
        showing = true;
        const r = await c.request({ kind: "replay.show", history: h, upTo }).finally(() => (showing = false));
        // A later show, or the end, overtook this one: its answer is not what the bar asks for any more.
        if (!current() || !get().replay) return false;
        if (r.kind !== "replay.shown" || !r.ok) {
          get().say(`Replay: ${r.kind === "replay.shown" && !r.ok ? r.error.what : r.kind === "failed" ? r.error.what : r.kind}`, true);
          return false;
        }
        adopt(withReplayedSection(r.snapshot, get().replay!, h, upTo), (s) => ({ replay: s.replay && { ...s.replay, history: h, at: upTo }, preview: null }));
        return true;
      });
    },

    async growReplay(upTo, fraction) {
      const c = client;
      const rp = get().replay;
      if (fraction === null || !c || !rp) {
        // A growth still in flight is dropped when it answers.
        replayGrowths.cancel();
        set({ preview: null, previewError: null, previewStopped: null, previewFor: null });
        return false;
      }
      // A growth overtakes nothing: a later show, a clear or the end overtakes it.
      const shown = replayShows.watch(), kept = replayGrowths.watch();
      const r = await c.request({ kind: "replay.grow", history: rp.history, upTo, fraction });
      if (!shown() || !kept() || !get().replay || r.kind !== "replay.grown" || !r.ok) return false;
      const meshes = new Map(get().meshes);
      for (const [id, m] of Object.entries(r.preview.meshes)) meshes.set(id, m);
      set({ preview: { snapshot: r.preview, meshes }, previewError: null, previewStopped: null, previewFor: null });
      return true;
    },

    setReplayPlaying(playing) {
      // A play stopped (Stop, a pause, a seek) drops the step it asked for and the runtime has not answered yet: the
      // replay halts on the step shown, not one more.
      const rp = get().replay;
      if (!playing && rp?.playing) {
        replayShows.cancel();
        // The runtime moves to the step it was asked for: it is shown the step on screen again, so measures and Take
        // over read what the person sees.
        const c = client;
        if (showing && c) void enqueue(() => c.request({ kind: "replay.show", history: rp.history, upTo: rp.at })).catch(() => undefined);
      }
      set((s) => ({ replay: s.replay && { ...s.replay, playing } }));
    },

    setReplayTrack(track, follow) {
      set((s) => {
        if (!s.replay) return {};
        const replay = { ...s.replay, track: track ?? s.replay.track, follow };
        return { replay, ...(track && s.snapshot ? { snapshot: withReplayedSection(s.snapshot, replay, replay.history, replay.at) } : {}) };
      });
    },

    endReplay() {
      const c = client;
      if (!c || !get().replay) return Promise.resolve();
      replayShows.cancel();
      replayGrowths.cancel();
      set((s) => ({ replay: s.replay && { ...s.replay, playing: false } }));
      return enqueue(async () => {
        let r = await c.request({ kind: "replay.end" });
        if (r.kind !== "snapshot") r = await c.request({ kind: "snapshot" });
        // A Measure dialog and a growth preview belong to the prefix shown, not the open design.
        get().openDialog(null);
        set((s) => ({ replay: s.replay && { ...s.replay, ended: true } }));
        if (r.kind === "snapshot") adopt(r.snapshot);
        else get().say(`Replay: ${r.kind === "failed" ? r.error.what : `unexpected runtime answer ${r.kind}`}`, true);
      });
    },
  };
});

/** The step open for editing: the one its dialog was opened for, else the open sketch (timeline.rs editing_feature). */
export function editingStep(s: Pick<AppState, "dialog" | "snapshot">): string | null {
  const step = (s.dialog as { readonly editing?: unknown } | null)?.editing;
  return typeof step === "string" ? step : (s.snapshot?.state.activeSketch ?? null);
}

// Step ids start again in every design, so another design forgets the mark. Only a step that opens is taken: the design
// that is left still shows its open sketch until the next one's snapshot arrives.
useStore.subscribe((s, prev) => {
  if (s.designs !== prev.designs) {
    if (s.lastEdited !== null) useStore.setState({ lastEdited: null });
    return;
  }
  const step = editingStep(s);
  if (step !== null && step !== s.lastEdited && step !== editingStep(prev) && !s.replay && !prev.replay) useStore.setState({ lastEdited: step });
});

// The store holds the runtime connection, made once at start: a dev server hot update that runs this module again would
// leave a fresh store that never hears the runtime is ready ("Starting the CAD runtime…" for good), so it reloads the page.
if (import.meta.hot) import.meta.hot.dispose(() => location.reload());
