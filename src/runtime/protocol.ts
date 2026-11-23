// The UI runtime's message protocol (docs/design.md "shared UI runtime": a transport-agnostic op registry). The UI
// sends requests; the runtime owns the document, the kernel and the solver and answers with values. A Web Worker
// carries the messages in the browser; tests call CadRuntime directly.

import type { EntityRef, ResolutionChoice } from "../log/document.js";
import type { Measures, DisplayTessellation, Vec3 } from "../kernel/types.js";
import type { OpResult, SketchEditParams, SketchView, State } from "../ops/cadops.js";
import type { ErrorBase } from "../ops/errors.js";
import type { History } from "../ops/player.js";
import type { SketchEditCommand } from "../ops/sketchops.js";
import type { SketchInspected } from "../ops/commands/sketch.inspect.js";

/** A sketch edit: the command and its params (CadOps' typed sketch methods). */
export type SketchEditCall = { [C in SketchEditCommand]: { readonly op: "sketch.edit"; readonly command: C; readonly params: SketchEditParams[C] } }[SketchEditCommand];

/** One mutation, named as the CadOps method it calls. `intent` is required (design.md: every mutation carries it). */
export type OpCall =
  | { readonly op: "sketch.create"; readonly params: { plane: unknown; name?: string } }
  | SketchEditCall
  | { readonly op: "sketch.finish"; readonly params: { sketch?: string } }
  | { readonly op: "sketch.cancel"; readonly params: Record<string, never> }
  | { readonly op: "solid.extrude"; readonly params: { sketch?: string; distance: number; extent?: "distance" | "symmetric"; direction?: "positive" | "negative"; profiles?: "all" | (number | { curves: string[] } | { point: [number, number] })[]; name?: string } }
  | { readonly op: "solid.fillet"; readonly params: { edges: EntityRef[] | { all: string }; radius: number } }
  | { readonly op: "execute"; readonly id: string; readonly params: Record<string, unknown> }
  | { readonly op: "amend"; readonly stepId: string; readonly params: Record<string, unknown> }
  | { readonly op: "retract"; readonly stepId: string }
  | { readonly op: "resolve"; readonly conflictKey: string; readonly choice: ResolutionChoice }
  | { readonly op: "undo" }
  | { readonly op: "redo" };

export interface Mutation {
  readonly call: OpCall;
  readonly intent: string;
  /** The revision the UI last saw: a stale write is a Conflict, as for any writer. */
  readonly expectedRevision: number;
}

/** What a viewport pick on face or edge `k` of a body's mesh refers to, as a fillet or a later command takes it. */
export interface PickRef {
  readonly ref: EntityRef | null;
  /** Shown in the dialog's selection chip and the status bar ("Body1 · edge 3"). */
  readonly label: string;
}

/** A body as the UI draws it: its mesh by id (meshes are sent once) and what each face and edge picks. */
export interface BodyView {
  readonly name: string;
  readonly step: string;
  readonly meshId: string;
  readonly faces: readonly PickRef[];
  readonly edges: readonly PickRef[];
  /** The body's corners a pick can name (Project's model vertices): where each is and the extrude vertex it is. */
  readonly vertices?: readonly (PickRef & { readonly point: Vec3 })[];
}

/** A step on the path with its current params (amendments applied), for the timeline and edit dialogs. */
export interface StepParams {
  readonly stepId: string;
  readonly command: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly intent: string;
  readonly retracted: boolean;
  /** What an extrude's or fillet's picks mean (cadops.ts foldedSteps): the {curves} regions an extrude's index picks or
   *  default recorded; for a fillet, per pick, the edge a rebind answering it names, else the edge it recorded, else the pick. */
  readonly picks?: readonly unknown[];
  /** An extrude that recorded the default rule ("nested": loops inside are holes); an older extrude that names no
   *  profiles and recorded nothing takes every profile. */
  readonly nested?: true;
}

export interface Snapshot {
  readonly state: State;
  readonly steps: readonly StepParams[];
  readonly sketches: readonly SketchView[];
  readonly bodies: readonly BodyView[];
  /** Meshes the client does not have yet, by id. */
  readonly meshes: Readonly<Record<string, DisplayTessellation>>;
}

export interface PreviewSnapshot {
  readonly result: OpResult;
  readonly sketches: readonly SketchView[];
  readonly bodies: readonly BodyView[];
  readonly meshes: Readonly<Record<string, DisplayTessellation>>;
}

export type Request =
  | { readonly kind: "snapshot" }
  | { readonly kind: "mutate"; readonly mutation: Mutation }
  | { readonly kind: "preview"; readonly call: OpCall }
  | { readonly kind: "measure"; readonly body?: string }
  /** sketch.inspect of a sketch (default: the open one), for the Sketch Report window. */
  | { readonly kind: "sketch.inspect"; readonly sketch?: string }
  /** A read-only command of the registry (src/ops/commands/: sketch.inspect, sketch.solve, inspect.measure,
   *  sketch.export_dxf) by id; during a replay it answers for the prefix shown. */
  | { readonly kind: "read"; readonly id: string; readonly params: unknown }
  /** The document's log as a file (src/log/file.ts), for Save. */
  | { readonly kind: "log" }
  /** Replaces the document with the one a log file holds (Open); the document stays as it was when the file is refused. */
  | { readonly kind: "open"; readonly log: string }
  /** Replaces the document with an empty one (New Design). */
  | { readonly kind: "new" }
  /** Starts a replay (docs/plans/2026-11-18-construction-replay.md step 3) of the open document's log, or of a log file
   *  watched without replacing the document. Until replay.end, every mutation, preview, open and new is refused, and
   *  snapshot and measure answer for the prefix shown. */
  | { readonly kind: "replay.begin"; readonly log?: string }
  /** Shows the design after the first `upTo` entries of a history. */
  | { readonly kind: "replay.show"; readonly history: History; readonly upTo: number }
  /** Ends the replay: the answer is the open document's snapshot. */
  | { readonly kind: "replay.end" }
  /** The entry `upTo` of a history (an extrude or a fillet) as it grows: the design before it with that step previewed
   *  at `fraction` (0..1] of its distance or radius. Nothing is shown or kept; the answer has the shape of a preview. */
  | { readonly kind: "replay.grow"; readonly history: History; readonly upTo: number; readonly fraction: number };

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
  | { readonly kind: "mutated"; readonly ok: true; readonly result: OpResult; readonly snapshot: Snapshot }
  | { readonly kind: "mutated"; readonly ok: false; readonly error: ErrorBase; readonly snapshot: Snapshot }
  | { readonly kind: "preview"; readonly ok: true; readonly preview: PreviewSnapshot }
  | { readonly kind: "preview"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "measured"; readonly ok: true; readonly bodies: readonly { name: string; measures: Measures }[] }
  | { readonly kind: "measured"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "sketch.inspected"; readonly ok: true; readonly report: SketchInspected }
  | { readonly kind: "sketch.inspected"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "read"; readonly ok: true; readonly value: unknown }
  | { readonly kind: "read"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "log"; readonly log: string; readonly revision: number }
  | { readonly kind: "opened"; readonly ok: true; readonly snapshot: Snapshot; readonly warnings: readonly string[] }
  | { readonly kind: "opened"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "replay.begun"; readonly ok: true; readonly histories: Readonly<Record<History, readonly ReplayEntry[]>>; readonly warnings: readonly string[] }
  | { readonly kind: "replay.begun"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "replay.shown"; readonly ok: true; readonly history: History; readonly upTo: number; readonly snapshot: Snapshot }
  | { readonly kind: "replay.shown"; readonly ok: false; readonly error: ErrorBase }
  | { readonly kind: "replay.grown"; readonly ok: true; readonly preview: PreviewSnapshot }
  | { readonly kind: "replay.grown"; readonly ok: false; readonly error: ErrorBase }
  /** A defect: the runtime could not answer (whether a mutation landed is unknown until the next snapshot). */
  | { readonly kind: "failed"; readonly error: ErrorBase };

/** Worker envelope: a request id so concurrent calls resolve to their own answers. */
export interface Envelope<T> {
  readonly id: number;
  readonly body: T;
}

/** The worker's first message: ready, or why the WASM modules did not load. */
export type Hello = { readonly kind: "ready" } | { readonly kind: "failed"; readonly error: string };
