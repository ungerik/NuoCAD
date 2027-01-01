// Typed results and errors (plan §7, D3 contract). Errors are values, never thrown across an interface
// or MCP boundary: every op returns `Result<T>`. ErrorBase carries what happened, the next safe action,
// and whether anything was committed.

import { clip, SHOW_CHARS } from "../util/clip.js";
import type { KernelFailure } from "../kernel/types.js";
import { faultOf, recordOf, type Fault } from "./failures.js";

export type SideEffects = "none" | "committed" | "unknown";

export interface ErrorBase {
  readonly code: ErrorCode;
  /** One sentence: what went wrong, with the values involved. */
  readonly what: string;
  /** What to change before retrying, when there is a fix. */
  readonly fix?: string;
  /** The next safe action. */
  readonly recovery: string;
  readonly sideEffects: SideEffects;
  readonly context: Record<string, unknown>;
  readonly traceId?: string;
}

export type ErrorCode =
  | "UnknownCommand"
  | "Disabled"
  | "BadParams"
  | "Conflict"
  | "UnresolvedReference"
  | "KernelFailed"
  | "EvaluationFailed"
  /** The call ran into the time limit its caller gave it. It has not failed: with more time it may succeed. */
  | "Stopped"
  | "Internal"
  /** A command registered but run by nothing here (an external or file-io command its host passed no handler for). */
  | "Unavailable"
  /** Not now, because of something under way that ends soon (the user's own gesture in the viewport, or the session's
   *  own call still running): call again once it ends. */
  | "Busy"
  /** The call outlasted its wait and still runs: not a failure. `pending` gives its reply when it lands. */
  | "Running";

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ErrorBase };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });

/** JSON text of a value for an error message, at most SHOW_CHARS long; a value JSON cannot hold (BigInt, a cycle)
 *  is named, never thrown. A refusal never repeats a large input back. */
function show(v: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(v) ?? String(v);
  } catch {
    return `(${typeof v === "bigint" ? "BigInt" : "not serialisable"})`;
  }
  return clip(text);
}

export { clip };

/** How long the reason of a refused sketch edit may be: it names the curves and constraints in the way. */
const REASON_CHARS = 600;

/** What an error's context keeps of an input: the value when its JSON is short, else the clipped text. */
export function preview(v: unknown): unknown {
  try {
    const text = JSON.stringify(v);
    if (text !== undefined && text.length <= SHOW_CHARS) return v;
  } catch {
    /* named by show() */
  }
  return show(v);
}
export const fail = (error: ErrorBase): Result<never> => ({ ok: false, error });

export function unknownCommand(id: string, nearest: string | null): ErrorBase {
  return {
    code: "UnknownCommand",
    what: `no command ${show(id)}`,
    ...(nearest ? { fix: `did you mean ${nearest}?` } : {}),
    recovery: "call list_commands and use an id from it",
    sideEffects: "none",
    context: { id: preview(id), nearest },
  };
}

export function disabled(id: string, precondition: string, satisfiedBy: string): ErrorBase {
  return {
    code: "Disabled",
    what: `${id} is not available: ${precondition}`,
    fix: `run ${satisfiedBy} first`,
    recovery: "satisfy the precondition, then retry the same call",
    sideEffects: "none",
    context: { id, precondition, satisfiedBy },
  };
}

/** What the kernel says of the failure behind an error that kernelFailed made, for the report of it (failures.ts). */
const faults = new WeakMap<ErrorBase, Fault>();
export const faultBehind = (e: ErrorBase): Fault | null => faults.get(e) ?? null;

/** The kernel could not do what the command asked of a body (a mesh that does not close, say): `what` says why. */
export function kernelFailed(id: string, what: string, fix: string, cause?: string | KernelFailure): ErrorBase {
  const fault = faultOf(cause);
  const error: ErrorBase = {
    code: "KernelFailed",
    what: `${id}: ${what}`,
    fix,
    recovery: "change the design or the parameters and retry; nothing was changed",
    sideEffects: "none",
    context: { id, ...(cause !== undefined ? { cause: typeof cause === "string" ? cause : cause.message } : {}), ...(fault ? { kernel: recordOf(fault) } : {}) },
  };
  if (fault) faults.set(error, fault);
  return error;
}

/** The kernel crashed on `id`, twice where it was tried again, and `crash` is the engine's word for how. */
export function kernelCrashed(id: string, crash: string): ErrorBase {
  crash = crash.replace(/ \(evaluating .*/s, ""); // JavaScriptCore adds the line of code
  return {
    code: "KernelFailed",
    what: `${id}: OpenCascade crashed on it (${crash})`,
    fix: "try other values, or another way to the same shape",
    recovery: "nothing was changed, and the design is as it was before",
    sideEffects: "none",
    context: { id, crash },
  };
}

/** `id` ran into its caller's time limit of `ms`. */
export function stoppedAtLimit(id: string, ms: number): ErrorBase {
  return {
    code: "Stopped",
    what: `${id}: stopped at its time limit of ${ms / 1000} s`,
    fix: "send it again with a longer limit, or with none",
    recovery: "nothing was changed; what was built before the limit is kept, so the same call gets further the next time",
    sideEffects: "none",
    context: { id, limit_s: ms / 1000 },
  };
}

/** The design could not be built again on the kernel that started after a crash (DesignOps.outdated), so nothing can be
 *  built on it. `cause`: why, where it is known. */
export function designNotBuilt(id: string, cause?: string): ErrorBase {
  return {
    code: "KernelFailed",
    what: `${id}: the design could not be built again after OpenCascade crashed${cause === undefined ? "" : ` (${cause})`}`,
    fix: "try again; if it goes on, save the design and open it again",
    recovery: "nothing was changed, and the design can still be read and saved",
    sideEffects: "none",
    context: { id, ...(cause !== undefined ? { cause } : {}) },
  };
}

/** `cause`: the kernel's failure that showed it. */
export function badParams(id: string, path: string, expected: string, got: unknown, cause?: KernelFailure): ErrorBase {
  const pointer = clip(path); // an unknown key is part of the pointer
  const fault = faultOf(cause);
  const error: ErrorBase = {
    code: "BadParams",
    what: `${id}: ${pointer} must be ${expected}, got ${show(got)}`,
    fix: `set ${pointer} to ${expected}`,
    recovery: "fix the arguments and retry; nothing was changed",
    sideEffects: "none",
    context: { id, pointer, expected, got: preview(got), ...(fault ? { kernel: recordOf(fault) } : {}) },
  };
  if (fault) faults.set(error, fault);
  return error;
}

/** `changelog` holds the latest entries since expectedRevision; `omitted` counts the older ones left out. */
export function conflict(expectedRevision: number, currentRevision: number, changelog: readonly unknown[], omitted = 0): ErrorBase {
  return {
    code: "Conflict",
    what: `expected_revision ${expectedRevision} is stale; the document is at revision ${currentRevision}`,
    recovery: "re-read with get_state, then retry once with the current revision",
    sideEffects: "none",
    context: { expectedRevision, currentRevision, changelog, ...(omitted ? { omitted } : {}) },
  };
}

/** `noun` names what the candidates are: the roles a step exposes (default), the sketches a reference may name, the
 *  bodies, or the steps that built one. More than LISTED_CANDIDATES are left to `context.candidates`, so a refusal does
 *  not say them twice. */
export function unresolvedReference(ref: unknown, step: string, candidates: readonly string[], noun: "roles" | "sketches" | "bodies" | "steps" = "roles"): ErrorBase {
  // A sketch reference that is absent (null) means the open sketch: none is open, and the call named none.
  const what = noun === "roles" ? `${show(ref)} does not name an entity of step ${clip(step)}` : noun === "sketches" ? (ref == null ? "no sketch is open, and the call names none" : `${show(ref)} names no sketch on the path that built`) : noun === "bodies" ? `${show(ref)} names no body` : `${show(ref)} names no step on the path that built a body`;
  const none = noun === "roles" ? "the step exposes no entities" : noun === "sketches" ? "create and finish a sketch first" : "build a body first";
  const fix = !candidates.length ? none : candidates.length > LISTED_CANDIDATES ? `use one of the ${candidates.length} ${noun} in context.candidates` : `use one of the ${noun} ${candidates.join(", ")}`;
  return {
    code: "UnresolvedReference",
    what,
    fix,
    recovery: "pick a reference from get_state and retry; nothing was changed",
    sideEffects: "none",
    context: { ref: preview(ref), step: clip(step), candidates },
  };
}

/** Candidates a refusal's `fix` lists itself; past this many it points at `context.candidates`. */
export const LISTED_CANDIDATES = 5;

export function evaluationFailed(stepId: string, command: string, detail: string, cause?: string, fault?: Fault): ErrorBase {
  const error: ErrorBase = {
    code: "EvaluationFailed",
    what: `step ${stepId} (${command}) is unbuildable: ${detail}`,
    recovery: "the entry landed; amend the step's parameters or retract the step; downstream steps are skipped until then",
    sideEffects: "committed",
    context: { stepId, command, detail, ...(cause ? { cause } : {}), ...(fault ? { kernel: recordOf(fault) } : {}) },
  };
  if (fault) faults.set(error, fault);
  return error;
}

/** A sketch edit the open sketch cannot take (an unknown point, a zero-length line, a constraint that over-constrains
 *  the sketch): refused before it lands, with the evaluator's reason and, where a caller can act on it, its `cause`
 *  ("determined": a dimension the sketch already determines, which may be placed driven instead). */
export function sketchRefused(id: string, reason: string, cause?: string, kernel?: unknown): ErrorBase {
  return {
    code: "BadParams",
    what: `${id}: ${clip(reason, REASON_CHARS)}`,
    recovery: id.startsWith("construct.") ? "change the request; nothing was changed" : "change the request (sketch.inspect lists the sketch's entities); nothing was changed",
    sideEffects: "none",
    context: { id, reason: clip(reason, REASON_CHARS), ...(cause ? { cause } : {}), ...(kernel ? { kernel } : {}) },
  };
}

/** A defect, not a refusal: whether the call landed is unknown, so the caller reconciles before retrying. */
export function internal(detail: string): ErrorBase {
  const traceId = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return {
    code: "Internal",
    what: `internal error: ${clip(detail)}`,
    recovery: "re-read the state with get_state and reconcile by operationId (get_operation) before retrying",
    sideEffects: "unknown",
    context: { detail: clip(detail) },
    traceId,
  };
}
