// A failure of the geometry kernel as data: what is kept of one beside the sentence a user reads, what an error's context
// says of it, and the file that reports it (inspect.failure_report).

import type { DebugRecord, Failure, PartKind, Refusal, Reproduction } from "../kernel/generated/api.js";
import type { KernelRequest } from "../kernel/kernel.js";
import { KernelFailure, type Topology } from "../kernel/types.js";
import { toBase64 } from "../util/base64.js";
import { clip } from "../util/clip.js";

/** Why the kernel did not build something. `request` is what it was asked, with the bodies it names, so whoever keeps one
 *  keeps those (held.ts). `crash`: it ended on it, twice, and is not asked again, so nothing more is known. */
export type Fault = { readonly failure: Failure; readonly request?: KernelRequest } | { readonly crash: string };

/** The fault of something thrown, or of the kernel's failure it was made from (`cause`); null for what the kernel has no
 *  part in, as a refusal of NuoCAD's own. */
export function faultOf(e: unknown): Fault | null {
  const f = e instanceof Error && !(e instanceof KernelFailure) ? e.cause : e;
  return f instanceof KernelFailure && f.failure ? { failure: f.failure, ...(f.request ? { request: f.request } : {}) } : null;
}

/** Whether the kernel ended on it. */
export const isCrash = (fault: Fault): boolean => "crash" in fault || fault.failure.kind.type === "crashed";

/** A part of a body the kernel holds to be at fault: `input` counts the bodies it was given from 0, `index` the body's parts
 *  of that kind (an edge has no name in it: the kernel counts them another way than the names do), and `role` is a face's name. */
export interface FaultyPart {
  readonly input: number;
  readonly kind: PartKind;
  readonly index: number;
  readonly role?: string;
}

/** What an error's context says of a fault (`kernel`). For developers and agents: the sentence says what a user needs. It
 *  holds no times and no memory, which are in the report, so that the same failure reads the same every time. */
export interface KernelRecord {
  /** The kernel's operation that failed. */
  readonly operation?: string;
  /** refused: it was not tried. notBuilt: it was, and made nothing sound. */
  readonly kind: Failure["kind"]["type"];
  /** Why it was refused: what was asked is wrong, not supported, not there, or no request. */
  readonly refusal?: Refusal;
  /** OpenCascade's own words for what is wrong. */
  readonly alerts?: readonly string[];
  readonly parts?: readonly FaultyPart[];
  /** The call into OpenCascade that failed. */
  readonly call?: string;
  /** Every way that was tried and every check, with what came of it. */
  readonly tried?: readonly string[];
  readonly checks?: readonly string[];
  /** How many faces and edges the last body had that was built on the way. */
  readonly built?: DebugRecord["built"];
  /** What OpenCascade wrote down meanwhile. */
  readonly messages?: readonly string[];
  /** How it crashed. */
  readonly crash?: string;
}

/** An error is repeated in an agent's context, so it lists no more than this of anything; the report holds the rest. */
const LISTED = 8;
const some = <T>(xs: readonly T[]): readonly T[] | undefined => (xs.length ? xs.slice(0, LISTED) : undefined);
const texts = (xs: readonly string[]): readonly string[] | undefined => some(xs)?.map((x) => clip(x));

export function recordOf(fault: Fault): KernelRecord {
  if ("crash" in fault) return { kind: "crashed", crash: clip(fault.crash) };
  const { failure: { operation, kind, debug }, request } = fault, alerts = kind.type === "notBuilt" ? kind.alerts : [];
  const record: { [K in keyof KernelRecord]: KernelRecord[K] | undefined } & { kind: KernelRecord["kind"] } = {
    operation,
    kind: kind.type,
    refusal: kind.type === "refused" ? kind.refusal : undefined,
    alerts: texts([...new Set(alerts.map((a) => a.code))]),
    parts: some(alerts.flatMap((a) => a.parts).map((p) => ({ input: p.input, kind: p.kind, index: p.index, ...roleOf(request, p) }))),
    call: debug.call ? clip(`${[debug.call.function, debug.call.step].filter(Boolean).join(", ")}: ${debug.call.exception} ${debug.call.message}`.trim()) : undefined,
    tried: texts(debug.attempts.map((t) => `${t.what}: ${t.outcome}`)),
    checks: texts(debug.checks.map((t) => `${t.what}: ${t.outcome}`)),
    built: debug.built ?? undefined,
    messages: texts(debug.messages),
    crash: kind.type === "crashed" ? clip(fault.failure.detail) : undefined,
  };
  return Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined)) as unknown as KernelRecord;
}

/** The name of a face the kernel gives by number, where the request holds the body's names. */
function roleOf(request: KernelRequest | undefined, part: { readonly input: number; readonly kind: PartKind; readonly index: number }): { readonly role?: string } {
  if (part.kind !== "face" || !request) return {};
  const named: (((index: number) => string | undefined) | null)[] = [], seen = new Set<unknown>();
  // The bodies in the order of the request, each once, as the kernel counts them.
  const look = (x: unknown, names: ((index: number) => string | undefined) | null): void => {
    if (typeof x !== "object" || x === null || ArrayBuffer.isView(x)) return;
    if ((x as { __brand?: unknown }).__brand === "Body") {
      if (!seen.has(x)) seen.add(x), named.push(names);
      return;
    }
    if (Array.isArray(x)) return x.forEach((y) => look(y, null));
    const { topology, faceRoles, names: rule } = x as { topology?: Topology; faceRoles?: readonly string[]; names?: { topology?: Topology } };
    const faces = (topology ?? rule?.topology)?.faces;
    const own = faceRoles ? (i: number) => faceRoles[i] : faces ? (i: number) => faces.find((f) => f.index === i)?.role : null;
    for (const [k, v] of Object.entries(x)) if (k !== "topology" && k !== "names" && k !== "faceRoles") look(v, k === "body" ? own : null);
  };
  look(request, null);
  const role = named[part.input]?.(part.index);
  return role === undefined ? {} : { role };
}

/** The design a fault came up in, for the report of one that cannot be reproduced by itself. */
export interface FaultyDesign {
  /** The design's log, as a file holds it. */
  readonly log: string;
  readonly assets: ReadonlyMap<string, Uint8Array>;
  /** The step that failed; null for a change that was refused, which `call` then is. */
  readonly step: string | null;
  readonly call: { readonly command: string; readonly params: unknown };
  readonly what: string;
}

/** The report's text. A request that fails again by itself is a file of its own, which the kernel's tools replay. Of any
 *  other, as after a crash, the file holds the design, its files and the call that was tried. `kernel`: the module's build. */
export function reportText(fault: Fault, again: Reproduction | null, kernel: string | null, design: () => FaultyDesign): string {
  if (again) return JSON.stringify(again);
  const { assets, ...rest } = design();
  return JSON.stringify({
    format: "nuocad-failure-report",
    version: 1,
    kernel,
    ...rest,
    assets: Object.fromEntries([...assets].map(([name, bytes]) => [name, toBase64(bytes)])),
    ...("crash" in fault ? { failure: null, crash: fault.crash } : { failure: fault.failure, crash: fault.failure.kind.type === "crashed" ? fault.failure.detail : null }),
  });
}
