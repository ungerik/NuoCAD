// The section on show with its undo and redo (upstream crates/engine/src/lib.rs: SectionState is part of an undo step).
// The section is view state, so no change of it is an entry of the log; each is still one undo step, taken back in the
// order the user made them, between the log's own. This keeps those steps beside the log: each remembers where the log's
// head stood, so an undo knows whether the latest change is the section's or the design's.
//
// A change that also lands an entry (a saved section kept with the plane that made it, or deleted with its planes) is tied
// to it and goes back with it. Open and New forget them all: a design opens without a
// section, as upstream's.
//
// The history marker (marker.ts) is the same kind of state: seen by every client, never logged, each move an undo step
// (upstream keeps it in the same undo step as the section). So both are kept here, and a step remembers both.

import { NO_SECTION, sameSection, type SectionState } from "./section.js";

/** What the log tells: its head, how many undos a redo could still take back, and the change an entry is part of. */
export interface LogView {
  readonly head: number;
  readonly undoneCount: number;
  readonly unitAt: (index: number) => string | undefined;
}

interface Shown {
  readonly section: SectionState;
  /** The feature the history is rolled back to just before; null: the end. */
  readonly marker: string | null;
}

interface Step {
  /** The log's head once the change was made. */
  readonly at: number;
  /** It landed the entry `at`, and goes back with it. */
  readonly tied: boolean;
  /** The batch it was part of. */
  readonly unit?: string;
  readonly before: Shown;
  readonly after: Shown;
  readonly command: string;
  readonly intent: string;
}

/** Steps an undo took back. `to`: the log's entry a redo brings back with them; absent when they went back alone. */
interface Undone {
  readonly steps: readonly Step[];
  readonly to?: number;
}

/** A change that a view shows as the next Undo or Redo. */
export interface SectionStepView {
  readonly command: string;
  readonly intent: string;
}

interface StepMade {
  readonly command: string;
  readonly intent: string;
  readonly tied: boolean;
  readonly unit?: string | null;
}

const sameShown = (a: Shown, b: Shown): boolean => a.marker === b.marker && sameSection(a.section, b.section);

/** Most section changes an undo can take back: far more than anyone makes, so only a script meets it. */
const MAX_STEPS = 5000;

export class SectionHistory {
  private _state: Shown = { section: NO_SECTION, marker: null };
  private _changes = 0;
  private done: readonly Step[] = [];
  private undone: readonly Undone[] = [];
  /** The log's undone entries that a section change made since put out of a redo's reach. */
  private floor = 0;

  get state(): SectionState {
    return this._state.section;
  }

  /** The feature the history is rolled back to just before; null: it is not rolled back. */
  get marker(): string | null {
    return this._state.marker;
  }

  /** Counts the changes, so that a view can tell the section or the marker moved while the log's revision did not. */
  get changes(): number {
    return this._changes;
  }

  private show(state: Shown): void {
    if (sameShown(state, this._state)) return;
    this._state = state;
    this._changes++;
  }

  /** A change the user or an agent made. `tied`: it came with the entry the log's head is on. Nothing changed and nothing
   *  landed is no undo step (upstream). */
  change(after: SectionState, log: LogView, step: StepMade): void {
    this.made({ ...this._state, section: after }, log, step);
  }

  /** The marker goes to just before the feature `marker`, or to the end (null). `tied`: the entry the log's head is on made it. */
  moveMarker(marker: string | null, log: LogView, step: StepMade): void {
    this.made({ ...this._state, marker }, log, step);
  }

  /** The marker a copy of a rolled back design starts with: nothing it can undo. */
  startAt(marker: string): void {
    this._state = { ...this._state, marker };
  }

  private made(after: Shown, log: LogView, step: StepMade): void {
    if (sameShown(after, this._state)) return;
    const made: Step = { at: log.head, tied: step.tied, ...(step.unit ? { unit: step.unit } : {}), before: this._state, after, command: step.command, intent: step.intent };
    this.done = [...this.done, made];
    if (this.done.length > MAX_STEPS) {
      // A batch is forgotten whole: half of it would be taken back otherwise.
      const unit = this.done[0]!.unit, next = unit === undefined ? 1 : this.done.findIndex((s) => s.unit !== unit);
      if (next > 0) this.done = this.done.slice(next);
    }
    this.undone = [];
    this.floor = log.undoneCount;
    this.show(after);
  }

  /** The log took a new entry (no undo or redo): what was undone is gone. */
  appended(): void {
    this.undone = [];
    this.floor = 0;
  }

  /** The log went to a checkpoint, which may leave fewer undos to take back than there were at the last section change: one
   *  made from here on is redone as any other. */
  wentTo(log: LogView): void {
    this.floor = Math.min(this.floor, log.undoneCount);
  }

  /** The section steps an undo takes back alone, latest first; empty when the log's change is the latest. */
  private alone(log: LogView): Step[] {
    const top = this.done.at(-1);
    if (!top || top.tied || top.at !== log.head) return [];
    // Part of the batch the head's entry belongs to: the batch goes back as one, through the log.
    if (top.unit !== undefined && log.head >= 0 && log.unitAt(log.head) === top.unit) return [];
    const out: Step[] = [];
    for (let i = this.done.length - 1; i >= 0; i--) {
      const s = this.done[i]!;
      if (s !== top && (top.unit === undefined || s.unit !== top.unit)) break;
      out.push(s);
    }
    return out;
  }

  /** Takes back the latest change when it is the section's alone. False: the log's is, so undo the log. */
  undo(log: LogView): boolean {
    const steps = this.alone(log);
    if (!steps.length) return false;
    this.done = this.done.slice(0, -steps.length);
    this.undone = [...this.undone, { steps }];
    this.show(steps.at(-1)!.before);
    return true;
  }

  /** The log's head moved back `from` one entry to an earlier one, over the change `unit`: the section changes that came
   *  with it go back too. */
  logUndone(from: number, to: number, unit: string | undefined): void {
    const steps: Step[] = [];
    let rest = this.done;
    for (let s = rest.at(-1); s && (s.at > to || (unit !== undefined && s.unit === unit)); s = rest.at(-1)) {
      steps.push(s);
      rest = rest.slice(0, -1);
    }
    this.done = rest;
    if (!steps.length) return;
    this.undone = [...this.undone, { steps, to: from }];
    this.show(steps.at(-1)!.before);
  }

  /** Brings back the change undone last when it was the section's alone. False: the log's was. */
  redo(log: LogView): boolean {
    const top = this.undone.at(-1);
    if (!top || top.to !== undefined || top.steps[0]!.at !== log.head) return false;
    this.back(top);
    return true;
  }

  private back(u: Undone): void {
    this.undone = this.undone.slice(0, -1);
    this.done = [...this.done, ...[...u.steps].reverse()];
    this.show(u.steps[0]!.after);
  }

  /** Whether the log may redo: not past a section change made since its undo. */
  mayRedoLog(log: LogView): boolean {
    return log.undoneCount > this.floor;
  }

  /** The log's redo brought the entry `to` back: with it, the section changes that went with it. */
  logRedone(to: number): void {
    const top = this.undone.at(-1);
    if (top?.to === to) this.back(top);
  }

  /** The section step an undo would take back next, or null when it is the log's. */
  nextUndo(log: LogView): SectionStepView | null {
    return this.alone(log)[0] ?? null;
  }

  nextRedo(log: LogView): SectionStepView | null {
    const top = this.undone.at(-1);
    return top && top.to === undefined && top.steps[0]!.at === log.head ? top.steps[0]! : null;
  }

  /** Where the history stands, to put it back (a batch refused part way). */
  mark(): () => void {
    const { _state, done, undone, floor } = this;
    return () => {
      Object.assign(this, { done, undone, floor });
      this.show(_state);
    };
  }
}
