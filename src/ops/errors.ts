// Typed results and errors (plan §7, D3 contract). Errors are values, never thrown across an interface
// or MCP boundary: every op returns `Result<T>`. ErrorBase carries what happened, the next safe action,
// and whether anything was committed.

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
  | "Internal";

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ErrorBase };

export const ok = <T>(value: T): Result<T> => ({ ok: true, value });
export const fail = (error: ErrorBase): Result<never> => ({ ok: false, error });

export function unknownCommand(id: string, nearest: string | null): ErrorBase {
  return {
    code: "UnknownCommand",
    what: `no command ${id}`,
    ...(nearest ? { fix: `did you mean ${nearest}?` } : {}),
    recovery: "call list_commands and use an id from it",
    sideEffects: "none",
    context: { id, nearest },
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

export function badParams(id: string, pointer: string, expected: string, got: unknown): ErrorBase {
  return {
    code: "BadParams",
    what: `${id}: ${pointer} must be ${expected}, got ${JSON.stringify(got)}`,
    fix: `set ${pointer} to ${expected}`,
    recovery: "fix the arguments and retry; nothing was changed",
    sideEffects: "none",
    context: { id, pointer, expected, got },
  };
}

export function conflict(expectedRevision: number, currentRevision: number, changelog: readonly unknown[]): ErrorBase {
  return {
    code: "Conflict",
    what: `expected_revision ${expectedRevision} is stale; the document is at revision ${currentRevision}`,
    recovery: "re-read with get_state, then retry once with the current revision",
    sideEffects: "none",
    context: { expectedRevision, currentRevision, changelog },
  };
}

export function unresolvedReference(ref: unknown, step: string, candidates: readonly string[]): ErrorBase {
  return {
    code: "UnresolvedReference",
    what: `${JSON.stringify(ref)} does not name an entity of step ${step}`,
    fix: candidates.length ? `use one of the roles ${candidates.join(", ")}` : "the step exposes no entities",
    recovery: "pick a reference from get_state and retry; nothing was changed",
    sideEffects: "none",
    context: { ref, step, candidates },
  };
}

export function kernelFailed(operation: string, inputSummary: string, detail: string, traceId: string): ErrorBase {
  return {
    code: "KernelFailed",
    what: `${operation} failed in the kernel: ${detail}`,
    recovery: "change the parameters (smaller radius, non-degenerate profile) and retry; nothing was committed",
    sideEffects: "none",
    context: { operation, inputSummary, detail },
    traceId,
  };
}

export function evaluationFailed(stepId: string, command: string, detail: string): ErrorBase {
  return {
    code: "EvaluationFailed",
    what: `step ${stepId} (${command}) is unbuildable: ${detail}`,
    recovery: "the entry landed; amend the step's parameters or retract the step; downstream steps are skipped until then",
    sideEffects: "committed",
    context: { stepId, command, detail },
  };
}

export function internal(correlationId: string, detail: string): ErrorBase {
  return {
    code: "Internal",
    what: `internal error ${correlationId}: ${detail}`,
    recovery: "reconcile with get_operation(operationId) before retrying",
    sideEffects: "unknown",
    context: { correlationId, detail },
    traceId: correlationId,
  };
}
