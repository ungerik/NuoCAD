// What the agent commands of this folder need of the document they run in (DesignOps, which hands it out): its state, one
// change of several entries, and the calls a change is made of. They hold no state of their own, so a trial on a copy and
// the change itself run the very same code.

import type { Mat34 } from "../../geom/placement.js";
import type { Entry, Folded, LogEntry } from "../../log/document.js";
import type { ErrorBase, Result } from "../errors.js";
import type { Meta, OpResult } from "../cadops.js";
import type { Replayer, ReplayState } from "../replay.js";
import type { AssetStore } from "../assets.js";
import type { DesignLog, DesignSource } from "../designState.js";
import type { Side } from "./impact.js";

export interface AgentHost {
  /** The design as it stands now, also half way through a change. */
  readonly now: () => Side;
  /** The steps as the log holds them: with expressions, where `now` has the numbers they come to. */
  readonly stored: () => Folded;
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
  /** Puts a STEP file's bytes in with the design's files: the asset's name. */
  readonly addStep: (bytes: Uint8Array) => Result<string>;
  /** Puts files of another design in, by their asset names; the call that is given back lets those go that were new. */
  readonly addFiles: (files: Readonly<Record<string, Uint8Array>>) => () => void;
  /** Lands entries as they are, in the unit at hand (DesignOps.landEntries). */
  readonly landEntries: (entries: readonly Entry[]) => Result<void>;
  /** Moves the history's head to the entry `to` (-1: the empty design). */
  readonly moveHead: (to: number, meta: Meta) => Result<OpResult>;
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

/** A change tried on a copy of the design. */
export interface Tried {
  readonly before: Side;
  readonly after: Side;
  /** What the change answered on the copy, or why it was refused there. */
  readonly result: Result<OpResult>;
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
