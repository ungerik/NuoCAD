// What the agent commands of this folder need of the document they run in (DesignOps, which hands it out): its state, one
// change of several entries, and the calls a change is made of. They hold no state of their own, so a trial on a copy and
// the change itself run the very same code.

import type { Mat34 } from "../../geom/placement.js";
import type { Entry, Folded, FoldedStep, LogEntry } from "../../log/document.js";
import type { ErrorBase, Result } from "../errors.js";
import type { Meta, OpResult } from "../cadops.js";
import type { Replayer, ReplayState } from "../replay.js";
import type { AssetStore } from "../assets.js";
import type { DesignLog, DesignSource } from "../designState.js";
import type { LinkRecord } from "../commands/file.insert_step.js";
import type { Side } from "./impact.js";

export interface AgentHost {
  /** The design as it stands now, also half way through a change. */
  readonly now: () => Side;
  /** The steps as the log holds them: with expressions, where `now` has the numbers they come to. */
  readonly stored: () => Folded;
  /** They by id, with the references a rebind answered as the answers. */
  readonly answered: () => ReadonlyMap<string, FoldedStep>;
  /** The files a reference stands on now that was kept under `key` (sources.ts RefSource.imports): of an import the one it
   *  reads, of another step of an imported body those of its imports. */
  readonly importsOf: (key: string) => Readonly<Record<string, string>>;
  readonly head: () => number;
  readonly revision: () => number;
  /** The whole log, undone entries too, and the entries that lead to the design as it stands. */
  readonly entries: () => readonly LogEntry[];
  readonly path: () => readonly LogEntry[];
  readonly activeComponent: () => string;
  readonly measure: Replayer["measure"];
  readonly replayer: () => Replayer;
  readonly assets: AssetStore;
  /** A design's history, nothing built (ReadContext.logAt), and a design file's bytes by its asset's name. */
  readonly logAt: (source: DesignSource, pointer: string, label: string) => Result<DesignLog>;
  readonly designBytes: (asset: string) => Uint8Array | undefined;
  readonly read: (id: string, params: unknown) => Result<unknown>;
  /** Puts a file's bytes in with the design's files (a STEP file, a design): the asset's name. */
  readonly addFile: (bytes: Uint8Array) => Result<string>;
  /** A design file opened on its own, as it stands or at one of its revisions; or what it should be. */
  readonly openDesign: (bytes: Uint8Array, revision?: number) => { readonly design: OtherDesign } | { readonly error: string; readonly pointer?: "revision" };
  /** The linked design a component's bodies come from, or null. */
  readonly linkOf: (component: string) => DesignLink | null;
  /** Has links read other copies, as one change (component.apply_link_update). */
  readonly linkUpdate: (id: string, updates: readonly { readonly step: string; readonly path: string; readonly link?: LinkRecord | null }[], meta: Meta) => Result<OpResult>;
  /** Puts a design asset in as a component of `parent` with its own steps, in the unit at hand. */
  readonly bringIn: (asset: string, o: { readonly name: string; readonly parent: string; readonly transform: Mat34; readonly structure: boolean }, next: (intent?: string) => Meta) => Result<Brought>;
  /** Puts files of another design in, by their asset names. As with every file a call puts in, they go again when it is refused. */
  readonly addFiles: (files: Readonly<Record<string, Uint8Array>>) => void;
  /** Lands entries as they are, in the unit at hand (DesignOps.landEntries). */
  readonly landEntries: (entries: readonly Entry[]) => Result<void>;
  /** Has the design stand as at the entry `to` (-1: empty), as a change that an undo takes back. */
  readonly goBack: (to: number, meta: Meta) => Result<OpResult>;
  /** One change of several entries: undone together, and nothing of it stays where `run` refuses. In a preview too. */
  readonly unit: (meta: Meta, run: (next: (intent?: string) => Meta) => Result<OpResult>) => Result<OpResult>;
  readonly execute: (id: string, params: Record<string, unknown>, meta: Meta) => Result<OpResult>;
  readonly amend: (stepId: string, params: Record<string, unknown>, meta: Meta) => Result<OpResult>;
  readonly retract: (stepId: string, meta: Meta) => Result<OpResult>;
  readonly appendOp: (command: string, params: Record<string, unknown>, meta: Meta, stepId: string, component: string, decided?: Record<string, unknown>) => Result<OpResult>;
  /** Puts a placement at a place in the component it stands in, for the command `id`. */
  readonly place: (id: string, occurrence: string, transform: Mat34, meta: Meta) => Result<OpResult>;
  readonly appendEntry: (entry: Entry, meta: Meta, feature: string) => Result<OpResult>;
  readonly mintStep: () => string;
  readonly stamp: () => string;
  /** The reply of a call that changed nothing. */
  readonly unchanged: (meta: Meta) => Result<OpResult>;
  /** The reply of a unit that began at `before`, for the step `feature`. */
  readonly reply: (meta: Meta, before: ReplayState, feature: string) => OpResult;
}

/** A linked design and the component that shows it. */
export interface DesignLink {
  /** The component.insert_design step. */
  readonly step: FoldedStep;
  readonly component: string;
  /** Asked of a component inside it: what that is in the linked design. Null: the design itself. */
  readonly inner: string | null;
}

/** What came in with a design's steps (AgentHost.bringIn). */
export interface Brought {
  readonly component: string;
  readonly features: readonly string[];
  readonly parameters: readonly string[];
  readonly renamed: readonly { readonly from: string; readonly to: string }[];
  /** The steps among them that link files themselves. */
  readonly links: readonly string[];
  readonly notices: readonly string[];
  /** Step ids, components and placements: there to here. */
  readonly ids: ReadonlyMap<string, string>;
  readonly joints: readonly { readonly joint: string; readonly name: string }[];
  readonly poses: readonly string[];
}

/** A design file open beside this one. What its host changes reaches no file and no other design. */
export interface OtherDesign {
  readonly host: AgentHost;
  /** What is wrong with a call before it runs, as batch checks its steps. */
  readonly check: (step: { readonly command: string; readonly params?: Record<string, unknown>; readonly intent?: string }, index: number) => ErrorBase | null;
  /** Why a change that landed builds nothing, or null. */
  readonly notBuilt: (command: string, r: OpResult) => ErrorBase | null;
  readonly activate: (component: string) => void;
  /** One component as a design of its own (component.extract), for a command that names it by `key` at `pointer`. */
  readonly part: (id: string, component: string, pointer: string, key: unknown) => Result<{ readonly bytes: Uint8Array; readonly notices: readonly string[]; readonly structure: boolean }>;
  /** The file with its history as it is now, all else it held kept but saved results. */
  readonly bytes: () => Uint8Array;
}

/** What edit.try runs: as the tools `execute`, `batch`, `amend`, `retract` and `resolve` take it. */
export type TrialCall =
  | { readonly tool: "execute"; readonly id: string; readonly params: Record<string, unknown> }
  | { readonly tool: "batch"; readonly steps: readonly { readonly command: string; readonly params?: Record<string, unknown>; readonly intent?: string }[] }
  | { readonly tool: "amend"; readonly step_id: string; readonly params: Record<string, unknown>; readonly current_names?: boolean }
  | { readonly tool: "retract"; readonly step_id: string; readonly weaken?: { readonly reason: string } }
  | { readonly tool: "resolve"; readonly conflict_key: string; readonly choice: Record<string, unknown> };

/** A copy of the open design, for a read to change as it likes: nothing of it reaches the design, its log or its files. */
export interface DesignCopy {
  readonly now: () => { readonly state: ReplayState; readonly folded: Folded };
  readonly call: (call: TrialCall) => Result<OpResult>;
  /** Takes steps out of what is built, as timeline.suppress does, whatever they are. */
  readonly leaveOut: (steps: readonly string[]) => void;
  /** A read of the copy. */
  readonly read: (id: string, params: unknown) => Result<unknown>;
}

export const withContext = (e: ErrorBase, context: Record<string, unknown>): ErrorBase => ({ ...e, context: { ...e.context, ...context } });
