// The UI runtime's message protocol (docs/design.md "shared UI runtime": a transport-agnostic op registry). The UI
// sends requests; the runtime owns the document, the kernel and the solver and answers with values. A Web Worker
// carries the messages in the browser; tests call CadRuntime directly.

import type { SolidcraftReport } from "../solidcraftImport/convert.js";
import type { EntityRef, ResolutionChoice } from "../log/document.js";
import type { Mat34 } from "../geom/placement.js";
import type { DisplayTessellation, Measures, Vec3 } from "../kernel/types.js";
import type { AxisView, BatchStep, BodyLookView, ExtrudeParams, HistoryLine, HistoryStepView, OperationStatus, OpResult, PlaneView, PointView, SketchEditParams, SketchView, State } from "../ops/cadops.js";
import type { FailedFeature } from "../ops/paramops.js";
import type { ErrorBase } from "../ops/errors.js";
import type { DragReport } from "../ops/joints/change.js";
import type { SolidFilletParams } from "../ops/fullRound.js";
import type { History } from "../ops/player.js";
import type { SketchEditCommand } from "../ops/sketchops.js";
import type { SketchInspected } from "../ops/commands/sketch.inspect.js";
import type { Effects } from "../ops/registry.js";
import type { Asset } from "../ops/assets.js";
import type { Converted, ConvertRequest, FormatInfo } from "../formats/convert.js";
import type { Built } from "../view/names.js";

/** A sketch edit: the command and its params (CadOps' typed sketch methods). */
export type SketchEditCall = { [C in SketchEditCommand]: { readonly op: "sketch.edit"; readonly command: C; readonly params: SketchEditParams[C] } }[SketchEditCommand];

/** One mutation, named as the CadOps method it calls. `intent` is required (design.md: every mutation carries it). */
export type OpCall =
  | { readonly op: "sketch.create"; readonly params: { plane: unknown; name?: string; project_edges?: boolean } }
  | SketchEditCall
  | { readonly op: "sketch.finish"; readonly params: { sketch?: string } }
  | { readonly op: "sketch.cancel"; readonly params: Record<string, never> }
  | { readonly op: "solid.extrude"; readonly params: ExtrudeParams }
  | { readonly op: "solid.fillet"; readonly params: SolidFilletParams }
  | { readonly op: "solid.combine"; readonly params: { target: string; tools?: string[]; tool_features?: string[]; operation?: "join" | "cut" | "intersect"; keep_tools?: boolean } }
  | { readonly op: "execute"; readonly id: string; readonly params: Record<string, unknown> }
  /** Several mutations as one change (docs/cad-api.md §5): all land, or none. */
  | { readonly op: "batch"; readonly steps: readonly BatchStep[] }
  /** `current_names`: the names of bodies, and of a blend's edges, in `params` are the ones they have now (cadops.ts amend). */
  | { readonly op: "amend"; readonly stepId: string; readonly params: Record<string, unknown>; readonly current_names?: boolean }
  | { readonly op: "retract"; readonly stepId: string; readonly weaken?: { readonly reason: string } }
  | { readonly op: "resolve"; readonly conflictKey: string; readonly choice: ResolutionChoice }
  | { readonly op: "undo" }
  | { readonly op: "redo" };

export interface Mutation {
  readonly call: OpCall;
  readonly intent: string;
  /** The revision the UI last saw: a stale write is a Conflict, as for any writer. */
  readonly expectedRevision: number;
  /** The document that revision is of (Snapshot.document): another one opened by another client can stand at the same
   *  revision, and a write meant for the one before is a Conflict too. */
  readonly document?: number;
  /** The same by the design's identity (document.revision's `document_id`), for a caller that gets no snapshots: a change tried
   *  on one design (edit.try) lands in no other that came to stand at the same revision. */
  readonly designId?: string;
  /** The caller's id for this mutation, so a retry after a lost answer is answered with the committed result; the runtime
   *  mints one when absent (the UI's). */
  readonly operationId?: string;
  /** As Limited has it. */
  readonly limitMs?: number;
}

/** A call that stops when it takes longer than `limitMs`: it is refused as `Stopped`, and nothing of it lands. The kernel
 *  looks at the clock only at some points, so an answer can come later than the limit. Absent, it runs to its end. */
interface Limited {
  readonly limitMs?: number;
}

/** What a viewport pick on face or edge `k` of a body's mesh refers to, as a fillet or a later command takes it. */
export interface PickRef {
  readonly ref: EntityRef | null;
  /** Shown in the dialog's selection chip and the status bar ("Body1 · edge 3"). */
  readonly label: string;
  /** A face on a cylinder: its axis through `origin`, its radius, whether the material is inside it (`convex`, an outside
   *  wall, not a bore) and whether it goes all the way round (the Emboss handles lay the profiles round it). */
  readonly wall?: { readonly origin: Vec3; readonly axis: Vec3; readonly radius: number; readonly convex: boolean; readonly fullTurn: boolean };
  /** A flat face: its plane as the kernel has it, by a point on it and its outward normal. A mesh's corners and normals are
   *  single precision, too coarse for a solid that must touch the face. */
  readonly flat?: { readonly origin: Vec3; readonly normal: Vec3 };
  /** A face on a cylinder, a cone, a ball or a torus. A strip of one can be so narrow that its mesh looks flat. */
  readonly curved?: true;
}

/** A body as the UI draws it: its mesh by id (meshes are sent once) and what each face and edge picks. */
export interface BodyView {
  readonly name: string;
  /** The step that last changed it. */
  readonly step: string;
  /** The step that made it: the same through every change and rename, and no other body's, so what holds on to a body
   *  holds this rather than its name. */
  readonly maker: string;
  readonly meshId: string;
  readonly faces: readonly PickRef[];
  readonly edges: readonly PickRef[];
  /** The body's corners a pick can name (Project's model vertices): where each is and the extrude vertex it is. */
  readonly vertices?: readonly (PickRef & { readonly point: Vec3 })[];
  /** Owning component id; absent for root. */
  readonly component?: string;
  /** The design's looks on the body (appearance.ts): its whole look and each face's own, by mesh face index. */
  readonly looks?: BodyLookView;
  /** A further place its component stands in the world (step A1): its index among the component's placements, from 1;
   *  absent for the first. The same body is listed once per place, each with its own mesh, and a pick on any names the
   *  same faces and edges. A list of the design's bodies takes the entries without it. */
  readonly placement?: number;
  /** A mesh body (src/kernel/meshbody.ts): its faces select the body and name nothing a step can take. */
  readonly mesh?: true;
  /** A surface body, or a mesh that does not close: a section's cut of it encloses nothing, so no face closes it. */
  readonly open?: true;
}

/** A step on the path with its current params (amendments applied), for the timeline and edit dialogs. */
export interface StepParams {
  readonly stepId: string;
  readonly command: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly intent: string;
  readonly retracted: boolean;
  /** Suppressed by timeline.suppress: not built, and still a feature of the timeline (retracted is true as well). */
  readonly suppressed?: true;
  /** Owning component id; absent for root. */
  readonly component?: string;
  /** The extension step that generated this one (a file.insert_step's bodies and component): the timeline lists that
   *  step, and Delete retracts it, as only its owner's rebuild or retract changes a generated step. */
  readonly owner?: string;
  /** What an extrude's, fillet's or shell's picks mean (cadops.ts foldedSteps): the {curves} regions an extrude's index picks or
   *  default recorded; for a fillet, per pick, the edge a rebind answering it names, else the edge it recorded, else the pick. */
  readonly picks?: readonly unknown[];
  /** Current body names for a combine's target/tools, an extrude's or a thicken's explicit targets and a thicken's
   *  surface, resolved from their recorded maker steps so Edit Combine / Edit Extrude show and highlight renamed bodies. */
  readonly bodyNames?: { readonly target?: string; readonly tools?: readonly string[]; readonly targets?: readonly string[]; readonly bodies?: readonly string[] };
  /** The step that made the body each of `bodyNames` means, by that name, where the step recorded it. */
  readonly bodyMakers?: Readonly<Record<string, string>>;
  /** A thread's axis where its wall lay when the step ran, in its body's own coordinates; `State.threads` has it where
   *  later moves of the body carried it. */
  readonly threaded?: { readonly axis_point: readonly [number, number, number]; readonly axis: readonly [number, number, number] };
  /** A box or torus Paste New brought into a component placed turned: its own axes are not the component's. */
  readonly turned?: true;
  /** The body a shell hollows, or a pattern of picked faces repeats them on: its name now, the step that made it, and the
   *  step that names its faces as this step met them (the step itself or a later one names them in the view). `prefixed`:
   *  the roles that step names with the maker's id before them (`<maker>:top` for `top`), as a boolean or a hole leaves them; on a copied body some are, some not. */
  readonly shelled?: { readonly body: string; readonly maker: string; readonly before: string; readonly prefixed: readonly string[] };
}

export interface Snapshot {
  /** Which of the documents opened in this runtime it is (Mutation.document); absent from a snapshot a client built. */
  readonly document?: number;
  readonly state: State;
  readonly steps: readonly StepParams[];
  readonly sketches: readonly SketchView[];
  /** The construction planes where they are drawn (a component's at its placement, as its sketches); absent when the
   *  design has none. `state.planes` holds them in their component's own coordinates. */
  readonly planes?: readonly PlaneView[];
  /** The construction axes and points, as `planes`. */
  readonly axes?: readonly AxisView[];
  readonly points?: readonly PointView[];
  readonly bodies: readonly BodyView[];
  /** The bodies a step used up (a combine's tool), by name with the step that made each: an edit of a step before it may
   *  still name them. Absent when there is none. */
  readonly usedUp?: readonly { readonly name: string; readonly maker: string }[];
  /** Meshes the client does not have yet, by id. */
  readonly meshes: Readonly<Record<string, DisplayTessellation>>;
  /** What Undo and Redo would change next (the app bar's Undo and Redo tooltips name it, upstream a9de4af40e); null when
   *  there is nothing to undo or redo. Absent from a snapshot a client built itself. */
  readonly undoRedo?: { readonly undo: HistoryStepView | null; readonly redo: HistoryStepView | null };
  /** Where each component stands in the world, by component id; one that stands only where it is built is absent. A picked
   *  point goes through it into the frame a command reads (pickFrames, src/ui/dialogs/frames.ts). */
  readonly placements?: Readonly<Record<string, PlacementsView>>;
  /** What each step built and from what, undone ones the runtime has shown included: an older reference is followed through
   *  them to what it names now (src/view/names.ts followRef). Absent from a snapshot a client built itself. */
  readonly built?: Built;
  /** Which open document this is: the same through every change and undo, and another after Open or New Design, in another
   *  runtime, or while a replay plays another file. Two designs may share step ids (a recording's are the same at each
   *  run), so these do not tell, nor does `document`, a count within this runtime. Absent from a snapshot a client built
   *  itself. */
  readonly design?: string;
}

export interface PlacementsView {
  /** Every place its bodies are drawn at, in the order of BodyView.placement. */
  readonly at: readonly Mat34[];
  /** Its first placement in the design's order (componentWorld), which references across components are read through: not
   *  always the first of `at`, whose order is by depth. */
  readonly first: Mat34;
  /** Where its sketches are drawn: the placement being worked in, else the first of `at`. */
  readonly drawn: Mat34;
}

export interface PreviewSnapshot {
  readonly result: OpResult;
  /** The other steps that build now and would fail, if any. */
  readonly broken?: readonly FailedFeature[];
  /** Of a solid.mirror that makes new bodies: whether an image touches or overlaps the body it was made from. */
  readonly mirrorMeets?: boolean;
  readonly sketches: readonly SketchView[];
  readonly planes?: readonly PlaneView[];
  readonly axes?: readonly AxisView[];
  readonly points?: readonly PointView[];
  readonly bodies: readonly BodyView[];
  readonly meshes: Readonly<Record<string, DisplayTessellation>>;
}

/** The open document as it stood: how many were opened so far, and its revision. */
export interface DesignMark {
  readonly document: number;
  readonly revision: number;
}

export type Request =
  /** The design as the client draws it, with every mesh; `refresh`: the client still holds the meshes of the last
   *  snapshot it was sent (a redraw after another client's change), so only the others are sent. */
  | { readonly kind: "snapshot"; readonly refresh?: boolean }
  /** The document's state alone (getState): what a snapshot holds without the sketches, bodies and meshes drawn. */
  | { readonly kind: "state" }
  /** The log's entries after revision `since` (default 0), at most `limit` (DesignOps.history). */
  | { readonly kind: "history"; readonly since?: number; readonly limit?: number }
  /** What became of a mutation sent with `operationId`: committed (with its result while it is kept), or unknown. */
  | { readonly kind: "operation"; readonly operationId: string }
  | { readonly kind: "mutate"; readonly mutation: Mutation }
  /** A mutation answered with its result and the revision after it, without a snapshot: for a client that draws nothing
   *  (an agent's tools), so no body is meshed or sent for it. */
  | { readonly kind: "apply"; readonly mutation: Mutation }
  | ({ readonly kind: "preview"; readonly call: OpCall } & Limited)
  /** Where occurrence.drag with these parameters would put the parts: nothing is changed, built or drawn, as a drag in the
   *  view asks at every step. */
  | { readonly kind: "drag"; readonly params: Readonly<Record<string, unknown>> }
  | { readonly kind: "measure"; readonly body?: string }
  /** sketch.inspect of a sketch (default: the open one), for the Sketch Report window. */
  | { readonly kind: "sketch.inspect"; readonly sketch?: string }
  /** A read-only command of the registry (src/ops/commands/: sketch.inspect, sketch.solve, inspect.measure, file.save_mesh,
   *  sketch.export_dxf) by id; during the client's own replay it answers for the prefix shown. */
  | ({ readonly kind: "read"; readonly id: string; readonly params: unknown } & Limited)
  /** The document's log as a file (src/log/file.ts), for Save, with the assets its entries name (a project file keeps
   *  them beside the log); `assets: false` leaves them out (a reader of the log alone, which need not copy a STEP file
   *  at each revision). */
  | { readonly kind: "log"; readonly assets?: boolean }
  /** Replaces the document with the one a log file holds (Open), with the project file's assets (`assets/<sha256>.<ext>`
   *  by name; a bare log has none); the document stays as it was when the file is refused. An asset the log names that is
   *  not given opens with a warning (E_ASSET_MISSING): its canvas shows no image. */
  /** `over`: the document and revision it may replace; refused when another is open by now, or the design has changed. */
  | { readonly kind: "open"; readonly log: string; readonly assets?: Readonly<Record<string, Uint8Array>>; readonly over?: DesignMark }
  /** Builds the design of a solidcraft file (`.sc`, src/solidcraftImport/) as NuoCAD steps beside the open document, which it
   *  leaves alone: the answer's log and assets are for an `open`, and its `over` what was open as it began. Answered by CadRuntime.aside, not handle, once the kernel is there. */
  | { readonly kind: "design.convert"; readonly bytes: Uint8Array }
  /** An image's or a STEP file's bytes into the open document's assets (src/ops/assets.ts), an image checked as a canvas
   *  image (PNG or JPEG; the app draws an SVG into a PNG first, src/ui/canvasSvg.ts): its asset name, for canvas.insert's
   *  or file.insert_step's `path`. Refused when a save of the design with it, and with the files other adds hold, would
   *  be. Held once per hash and counted per add until this client lets it go (asset.drop); saved only once a step names
   *  it. Not a mutation: the revision does not move. */
  | { readonly kind: "asset.add"; readonly bytes: Uint8Array }
  /** Lets go of this client's own add of an asset in the open design: what a client sends after the call it added the
   *  asset for was refused, so refused files do not pile up in memory. The bytes go once no log entry names the asset
   *  (undone entries included) and no other add of it (another client's, or this client's own) is outstanding; a client
   *  that disconnects has its adds let go. Not a mutation. */
  | {
      readonly kind: "asset.drop";
      readonly name: string;
      /** The asset was put in only for a read (file.stl_to_step's STL) and was not held before it: it goes even when a
       *  log entry names it (that entry's file was missing; keeping it would build the entry's body at the next replay,
       *  a design changed by a read). */
      readonly afterRead?: boolean;
    }
  /** An asset's bytes by name, for the viewport to draw a canvas's image. */
  | { readonly kind: "asset"; readonly name: string }
  /** The file formats the extensions registered read, beside NuoCAD's own (src/formats/convert.ts). */
  | { readonly kind: "formats" }
  /** A file made into one a design can keep, without touching the design: by the importer an extension registered, or a
   *  glTF in several files, or compressed, into one plain .glb. The answer may take a while and may come after those of
   *  later requests. */
  | ({ readonly kind: "file.convert" } & ConvertRequest)
  /** An image a mesh asset's file holds, by its number there (src/mesh/paint.ts MeshTexture.image), for a viewport to draw
   *  an imported mesh's materials. */
  | { readonly kind: "asset.image"; readonly name: string; readonly image: number }
  /** Replaces the document with an empty one (New Design). */
  | { readonly kind: "new" }
  /** Starts a replay (docs/plans/2026-11-18-construction-replay.md step 3) of the open document's log, or of a log file
   *  watched without replacing the document. Until replay.end (or the client's disconnect), every client's mutation,
   *  preview, open and new is refused. Snapshot, state, measure and read answer the client that began it for the prefix
   *  shown, and every other client for the open document. replay.show, replay.grow and replay.end act on the client's
   *  own replay only. `assets`: a watched log's canvas images, as `open` takes them (the open document's own replay
   *  shows its own). */
  | { readonly kind: "replay.begin"; readonly log?: string; readonly assets?: Readonly<Record<string, Uint8Array>> }
  /** Shows the design after the first `upTo` entries of a history. */
  | { readonly kind: "replay.show"; readonly history: History; readonly upTo: number }
  /** Ends the replay: the answer is the open document's snapshot. */
  | { readonly kind: "replay.end" }
  /** The entry `upTo` of a history (an extrude or a fillet) as it grows: the design before it with that step previewed
   *  at `fraction` (0..1] of its distance or radius. Nothing is shown or kept; the answer has the shape of a preview. */
  | { readonly kind: "replay.grow"; readonly history: History; readonly upTo: number; readonly fraction: number }
  /** The commands an agent can call, each with its effect class and a one-line signature
   *  (docs/plans/2026-11-22-mcp-library.md, "Commands listed across processes"). `filter` keeps the ids that match one
   *  of its patterns (an id, or a prefix ending in `*`: `sketch.*`); absent, every command. */
  | { readonly kind: "commands"; readonly filter?: readonly string[] }
  /** One command's summary, effect class and JSON Schemas, as describe_command answers it. */
  | { readonly kind: "describe"; readonly id: string }
  /** Checks a command's params against its definition without running it (an external command's, before its handler). */
  | { readonly kind: "check"; readonly id: string; readonly params: unknown }
  /** The client is done: the runtime stops pushing to it and ends a replay it was running. RuntimeClient.close sends it,
   *  since a MessagePort's close event does not fire in every engine. */
  | { readonly kind: "disconnect" };

/** A command as list_commands shows it. */
export interface CommandSummary {
  readonly id: string;
  readonly effects: Effects;
  /** One sentence. */
  readonly summary: string;
  /** `id(key, key?)`: the params' keys, `?` marking an optional one. */
  readonly signature: string;
}

/** A command as describe_command shows it. */
export interface CommandDescription extends CommandSummary {
  /** JSON Schema 2020-12 of the params. */
  readonly params: Readonly<Record<string, unknown>>;
  /** JSON Schema 2020-12 of the result, or null where it is not described yet. */
  readonly result: Readonly<Record<string, unknown>> | null;
  /** What the port covers and refuses of the upstream command. */
  readonly supported: readonly string[];
  readonly rejected: readonly string[];
  /** Whether `params` is the very schema that checks a call (a definition in the registry). False for a command
   *  implemented by hand, whose description is written beside the code that checks it: `check` then tests only the keys. */
  readonly registered: boolean;
}

/** One entry as the replay bar lists it: its index in the log, kind, intent, time and command (an op's). */
export interface ReplayEntry {
  readonly index: number;
  readonly kind: string;
  readonly intent: string;
  readonly at: string;
  readonly command?: string;
}

export type Response =
  | { readonly kind: "snapshot"; readonly snapshot: Snapshot }
  | { readonly kind: "state"; readonly state: State }
  | { readonly kind: "history"; readonly revision: number; readonly head: number; readonly entries: readonly HistoryLine[]; readonly omitted: number }
  | { readonly kind: "operation"; readonly operation: OperationStatus }
  | { readonly kind: "mutated"; readonly ok: true; readonly result: OpResult; readonly snapshot: Snapshot }
  | { readonly kind: "mutated"; readonly ok: false; readonly error: ErrorBase; readonly snapshot: Snapshot }
  /** `revision`: the open document's revision after the mutation, landed or refused. */
  | { readonly kind: "applied"; readonly ok: true; readonly result: OpResult; readonly revision: number }
  | { readonly kind: "applied"; readonly ok: false; readonly error: ErrorBase; readonly revision: number }
  | { readonly kind: "preview"; readonly ok: true; readonly preview: PreviewSnapshot }
  | { readonly kind: "preview"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "dragged"; readonly ok: true; readonly drag: DragReport }
  | { readonly kind: "dragged"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "measured"; readonly ok: true; readonly bodies: readonly { name: string; measures: Measures }[] }
  | { readonly kind: "measured"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "sketch.inspected"; readonly ok: true; readonly report: SketchInspected }
  | { readonly kind: "sketch.inspected"; readonly ok: false; readonly error: ErrorBase }
  /** `revision`: the open document's revision (also while the client's own replay shows it a prefix). */
  | { readonly kind: "read"; readonly ok: true; readonly value: unknown; readonly revision: number }
  | { readonly kind: "read"; readonly ok: false; readonly error: ErrorBase }
  /** `document`: which of the documents opened in this runtime the log is of (Snapshot.document). */
  | { readonly kind: "log"; readonly log: string; readonly revision: number; readonly document?: number; readonly assets: Readonly<Record<string, Uint8Array>> }
  | { readonly kind: "asset.added"; readonly ok: true; readonly asset: Asset }
  | { readonly kind: "asset.added"; readonly ok: false; readonly error: ErrorBase }
  /** `dropped`: false when this client holds no add of the asset in the open design, an entry names it, another add
   *  of it (another client's, or this client's own) is outstanding, or the design does not hold it. */
  | { readonly kind: "asset.dropped"; readonly dropped: boolean }
  | { readonly kind: "asset"; readonly ok: true; readonly name: string; readonly bytes: Uint8Array }
  | { readonly kind: "asset"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "formats"; readonly formats: readonly FormatInfo[] }
  | ({ readonly kind: "file.converted" } & Converted)
  | { readonly kind: "asset.image"; readonly ok: true; readonly bytes: Uint8Array; readonly mime: string }
  | { readonly kind: "asset.image"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "opened"; readonly ok: true; readonly snapshot: Snapshot; readonly warnings: readonly string[] }
  | { readonly kind: "opened"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "design.converted"; readonly ok: true; readonly log: string; readonly assets: Readonly<Record<string, Uint8Array>>; readonly report: SolidcraftReport; readonly over: DesignMark }
  | { readonly kind: "design.converted"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "replay.begun"; readonly ok: true; readonly histories: Readonly<Record<History, readonly ReplayEntry[]>>; readonly warnings: readonly string[] }
  | { readonly kind: "replay.begun"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "replay.shown"; readonly ok: true; readonly history: History; readonly upTo: number; readonly snapshot: Snapshot }
  | { readonly kind: "replay.shown"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "replay.grown"; readonly ok: true; readonly preview: PreviewSnapshot }
  | { readonly kind: "replay.grown"; readonly ok: false; readonly error: ErrorBase }
  /** `registry` counts the registrations so far: a client keeps the list it got per count. */
  | { readonly kind: "commands"; readonly registry: number; readonly list: readonly CommandSummary[] }
  | { readonly kind: "described"; readonly ok: true; readonly command: CommandDescription }
  | { readonly kind: "described"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "checked"; readonly ok: true; readonly params: unknown }
  | { readonly kind: "checked"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "disconnected" }
  /** A defect: the runtime could not answer (whether a mutation landed is unknown until the next snapshot). */
  | { readonly kind: "failed"; readonly error: ErrorBase };

/** The protocol's tag and version: every message of the runtime protocol carries `nuocad: PROTOCOL`, so a host's own
 *  messages in the same worker or port are never taken for the runtime's, and the runtime's never for the host's. */
export const PROTOCOL = 1;

/** Worker envelope: a request id so concurrent calls resolve to their own answers. */
export interface Envelope<T> {
  readonly nuocad: typeof PROTOCOL;
  readonly id: number;
  readonly body: T;
}

/** The runtime's first message on each connection: ready, or why the WASM modules did not load. `kernel: "loading"`:
 *  sketches are answered already, and a request that needs OCCT waits for it; a KernelArrival follows. */
export type Hello =
  | { readonly nuocad: typeof PROTOCOL; readonly kind: "ready"; readonly kernel?: "loading" }
  | { readonly nuocad: typeof PROTOCOL; readonly kind: "failed"; readonly error: string };

/** The client's first message: say hello again. A Worker delivers what it posts at once, to nobody while nobody listens,
 *  so the hello of a runtime that was ready before its client was made is lost. */
export interface HelloAsked {
  readonly nuocad: typeof PROTOCOL;
  readonly kind: "hello";
}

/** Follows a hello that said the kernel still loads: OCCT is there, or why it did not load (`error`). */
export interface KernelArrival {
  readonly nuocad: typeof PROTOCOL;
  readonly kind: "kernel";
  readonly error?: string;
}

/** What the runtime tells a client unasked: an envelope without an id. */
export type Pushed =
  /** Another client changed or replaced the document (a mutation, Open, New): `revision` is the log's revision now, and
   *  `document` counts the documents opened, so a client also notices a replacement at the same revision. `section` counts
   *  the changes of the Section Analysis on show, which are no revision of the design. */
  | { readonly kind: "revision"; readonly revision: number; readonly document: number; readonly section?: number }
  /** A command was registered (extensions, step E2): `registry` is the new count. */
  | { readonly kind: "commands.changed"; readonly registry: number }
  /** How far this client's `design.convert` request has come: `done` of the solidcraft file's `features`. */
  | { readonly kind: "design.converting"; readonly done: number; readonly features: number }
  /** The kernel crashed (`crash`: how, in the engine's words) and started again, and the design was built anew: it is the
   *  one the revision names, and only its bodies' meshes are others. Every client is told, the one that asked too. */
  | { readonly kind: "kernel.restarted"; readonly crash: string };

export interface Push {
  readonly nuocad: typeof PROTOCOL;
  readonly body: Pushed;
}

/** Posted to a worker serving the runtime: answer a further client on `port` (an agent's server beside the UI). The
 *  port gets its own hello and is answered by the same runtime; a mutation through either reaches the other as a
 *  pushed revision. Post it with the port in the transfer list. */
export interface Connect {
  readonly nuocad: typeof PROTOCOL;
  readonly kind: "connect";
  readonly port: MessagePort;
}

/** Whether a message carries the protocol's tag. */
export function isTagged(data: unknown): data is { readonly nuocad: typeof PROTOCOL } & Record<string, unknown> {
  return typeof data === "object" && data !== null && (data as { nuocad?: unknown }).nuocad === PROTOCOL;
}
