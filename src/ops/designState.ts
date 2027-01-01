// Another state of a design for a read to look at beside the open one (inspect.compare_designs): an earlier revision of
// the open design, or a design file at its last save or at an earlier revision of its own history. It is built by a
// replayer of its own (Replayer.fork), so the open design and what it has cached stay as they are, and the steps two
// states share give the very same bodies.

import { readDesignFile, assetsOf } from "../project/container.js";
import { DocumentLog, type Folded, type LogEntry } from "../log/document.js";
import { parseLog } from "../log/file.js";
import { KernelFailure } from "../kernel/types.js";
import { badParams, fail, kernelFailed, ok, type Result } from "./errors.js";
import type { Replayer, ReplayState } from "./replay.js";

/** Which state: `file` a design file's asset (assets.ts DESIGN_ASSET), absent the open design; `revision` how much of its
 *  history, absent all of it as the file or the design has it now. */
export interface DesignSource {
  readonly file?: string | null;
  readonly revision?: number | null;
}

export interface DesignState {
  readonly state: ReplayState;
  readonly folded: Folded;
  /** The log's entries up to this state, undone ones included. */
  readonly entries: readonly LogEntry[];
  /** The revision it is at. */
  readonly revision: number;
  /** What reading the file left out (parseLog). */
  readonly warnings: readonly string[];
}

/** What building a state needs of the open design (cadops.ts read). */
export interface DesignStateContext {
  /** The command that asks, for its refusals. */
  readonly id: string;
  readonly now: DesignState;
  readonly replayer: Replayer;
  /** An asset's bytes as the design's store holds them. */
  readonly asset: (name: string) => Uint8Array | undefined;
  /** The commands a design file's log may hold and the check of their params (cadops.ts loadableCommands,
   *  loadedParamsError). */
  readonly commands: ReadonlySet<string>;
  readonly paramsError: (id: string, params: Record<string, unknown>, sent?: Record<string, unknown>) => string | null;
}

/** A design's history at one of its revisions, nothing built: the open design's, or a design file's. */
export interface DesignLog {
  readonly log: DocumentLog;
  readonly warnings: readonly string[];
  /** A design file's assets, by name; none for the open design's. */
  readonly files: Readonly<Record<string, Uint8Array>>;
  /** The revisions before and after the one change that the revision read lies inside of (a batch, say). */
  readonly inside?: { readonly from: number; readonly to: number };
}

export function logAt(ctx: Omit<DesignStateContext, "replayer">, source: DesignSource, pointer: string, label: string): Result<DesignLog> {
  const file = source.file ?? null, revision = source.revision ?? null;
  let entries = ctx.now.entries, warnings: readonly string[] = [], files: Readonly<Record<string, Uint8Array>> = {};
  if (file !== null) {
    const bytes = ctx.asset(file);
    if (!bytes) return fail(badParams(ctx.id, `${pointer}/file`, "a design file (.nuocad): a path below the folder nuocad-mcp serves, or in the app a file the Compare Designs dialog picked; in the open design, name a `revision` instead", file));
    const read = readDesignFile(bytes);
    if (!read.ok) return fail(badParams(ctx.id, `${pointer}/file`, `a design file that opens (version ${label}: ${read.what})`, file));
    const log = parseLog(read.project.log, ctx.commands, ctx.paramsError);
    if (!log.ok) return fail(badParams(ctx.id, `${pointer}/file`, `a design file that opens (version ${label}: ${log.error.what})`, file));
    entries = log.log.entries;
    warnings = log.log.warnings;
    files = assetsOf(read.project);
  }
  if (revision !== null && revision > entries.length) return fail(badParams(ctx.id, `${pointer}/revision`, `a revision of ${file === null ? "the open design" : "that file"}: 0 (empty) to ${entries.length}`, revision));
  const log = new DocumentLog();
  for (const e of entries.slice(0, revision ?? entries.length)) log.append(e.entry);
  // The entries beside that revision, where one change made both: no undo stops there.
  const unit = (k: number) => entries[k]?.entry.unit, at = revision ?? entries.length, one = at > 0 && unit(at) !== undefined && unit(at - 1) === unit(at);
  let from = at, to = at;
  while (one && from > 0 && unit(from - 1) === unit(at)) from--;
  while (one && unit(to) === unit(at)) to++;
  return ok({ log, warnings, files, ...(one ? { inside: { from, to } } : {}) });
}

/** The states kept: both sides of the last comparison, so asking again with another tolerance builds nothing. */
const KEPT = 2;

export class DesignStates {
  private readonly kept = new Map<string, DesignState>();

  /** A reader for one read of the design. Both states of a comparison share its one fork. */
  reader(ctx: DesignStateContext): (source: DesignSource, pointer: string, label: string) => Result<DesignState> {
    let fork: Replayer | undefined;
    return (source, pointer, label) => {
      const file = source.file ?? null, revision = source.revision ?? null;
      if (file === null && (revision === null || revision === ctx.now.revision)) return ok(ctx.now);
      const key = `${file ?? ""}@${revision ?? ""}`;
      const known = this.kept.get(key);
      if (known) {
        this.kept.delete(key);
        this.kept.set(key, known);
        return ok(known);
      }
      const read = logAt(ctx, source, pointer, label);
      if (!read.ok) return read;
      const { log, warnings, files } = read.value;
      fork ??= ctx.replayer.fork();
      // A file's assets are named by their contents, so one the open design holds is the same one.
      fork.useAssets((name) => files[name] ?? ctx.asset(name));
      const folded = log.fold();
      let state: ReplayState;
      try {
        // No requirement is measured: a comparison reads none.
        state = fork.replay(folded, []);
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        return fail(kernelFailed(ctx.id, `version ${label} cannot be built: ${e.detail}`, "open that design to see what fails", e));
      }
      const made: DesignState = { state, folded, entries: log.all(), revision: log.revision, warnings };
      this.kept.set(key, made);
      while (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value!);
      return ok(made);
    };
  }

  /** Lets go of every state: the kernel started again, so their bodies are gone. */
  clear(): void {
    this.kept.clear();
  }

  /** Lets go of the states of a design file whose asset goes (DesignOps.dropAsset). */
  forget(file: string): void {
    for (const key of [...this.kept.keys()]) if (key.startsWith(`${file}@`)) this.kept.delete(key);
  }
}
