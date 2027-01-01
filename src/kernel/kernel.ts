// What everything above the kernel asks it through: requests (docs/kernel-api.md, "Requests"). A request is the kernel
// module's own (src/kernel/generated/api.ts) with a Body where the module has a body's id, and so is its answer.
// src/kernel/module.ts answers them with NuoCAD's kernel module, src/kernel/operations.ts says what each needs besides.

import type * as api from "./generated/api.js";
import type { Body, Held, StepRead, TessellationFor, TessellationPurpose } from "./types.js";

/** The operations an app asks for: all but the session's own (bodies as bytes, failures for tests). */
export type Op = Exclude<api.Request["op"], (typeof api.FAMILIES)["session"][number]>;

/** One operation, told by its `op`. */
export type KernelRequest = Held<Extract<api.Request, { readonly op: Op }>>;
export type RequestOf<O extends Op> = Extract<KernelRequest, { readonly op: O }>;

/** What an operation answers. Three differ from the module's own answer: triangles are of the purpose asked for, a STEP
 *  file is read into bodies that may be meshes, and one that is written is text. */
export type AnswerOf<R extends KernelRequest> =
  R extends { readonly op: "tessellate"; readonly purpose: infer P extends TessellationPurpose } ? TessellationFor<P>
  : R extends { readonly op: "readStep" } ? StepRead
  : R extends { readonly op: "writeStep" | "writeStepAssembly" } ? string
  : Held<api.Answers[R["op"]]>;

/** What came of a request: what it made with its history, notices and times, or why it made nothing. */
export type Outcome<T> =
  | { readonly ok: true; readonly value: T; readonly history: api.History | null; readonly notices: readonly api.Notice[]; readonly spent: api.Spent | null }
  | { readonly ok: false; readonly failure: api.Failure };

export interface Kernel {
  /** Runs one operation and answers what came of it, a failure too. */
  run<const R extends KernelRequest>(request: R, budget?: api.Budget): Outcome<AnswerOf<R>>;
  /** Runs one operation and answers its value alone; throws a KernelFailure where it has none. */
  take<const R extends KernelRequest>(request: R): AnswerOf<R>;
  /** How many bytes the kernel's memory takes now; it never shrinks, and what was freed in it is used again. OCCT's ends
   *  at 4 GB, and the kernel with it. */
  memoryBytes(): number;
}

/** Every body in a request or an answer, wherever it stands. */
export function bodiesOf(value: unknown): Body[] {
  const found: Body[] = [];
  const look = (x: unknown): void => {
    if (typeof x !== "object" || x === null || ArrayBuffer.isView(x)) return;
    if ((x as Partial<Body>).__brand === "Body") found.push(x as Body);
    else if (Array.isArray(x)) {
      // A list of numbers or texts, by far the most of them, holds none.
      if (typeof x[0] === "object") x.forEach(look);
    } else for (const k in x) if (!BARE.has(k)) look((x as Record<string, unknown>)[k]);
  };
  look(value);
  return found;
}
/** Fields that hold a great deal and never a body. */
const BARE: ReadonlySet<string> = new Set(["topology", "frame", "profiles", "section", "chains", "chain", "path", "points", "mesh"]);
