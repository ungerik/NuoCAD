// The file a reference to an imported body was picked on. An imported body's faces are numbered in its STEP file's order
// (f1, f2…), its edges and corners named by those faces, so a role names "the 6th face of this file", not a face whose
// shape is known. When the import is amended to another file (or another solid of it), the same role may name another
// face, and a pocket on the old top face would silently move to a side face (the 2026-12-20 outside review, finding 1).
//
// So each face, edge or corner reference a step makes to a file.import_body step records the file it was picked on: the
// asset's hash and the solid's number in the file (`decided.sources`, written with the entry, src/ops/cadops.ts
// appendEntry). The replayer compares it with what the import reads now (Replayer.staleSource): another file is a
// conflict on the reference, answered as any orphaned reference is, by a rebind (to the face meant, in the new file) or
// a retract. A reference an amend leaves as it was keeps the file it was picked on; one it changes takes the current file.

import type { EntityRef, FoldedStep } from "../log/document.js";

/** The `decided` key the sources are recorded under. */
export const SOURCES = "sources";

/** One reference and the file it was picked on: `<sha256>#<solid>`. */
export interface RefSource {
  readonly step: string;
  readonly role?: string;
  readonly index?: number;
  readonly file: string;
}

const ASSET = /^assets\/([0-9a-f]{64})\.step$/u;

/** The file an imported body comes from, `<sha256>#<solid>`, or null for a step that imports nothing. */
export function importSource(step: { readonly command: string; readonly params: Record<string, unknown> } | undefined): string | null {
  if (!step || step.command !== "file.import_body") return null;
  const m = typeof step.params["path"] === "string" ? ASSET.exec(step.params["path"]) : null;
  const solid = step.params["solid"];
  return m && typeof solid === "number" ? `${m[1]}#${solid}` : null;
}

/** Whether `v` is a reference to a face, edge or corner a step built: `{step, role}` or `{step, index}` and nothing else. */
function isEntityRef(v: Record<string, unknown>): boolean {
  if (typeof v["step"] !== "string" || !v["step"]) return false;
  const keys = Object.keys(v);
  if (!keys.every((k) => k === "step" || k === "role" || k === "index")) return false;
  return (typeof v["role"] === "string" && v["role"] !== "" && v["index"] === undefined) || (Number.isInteger(v["index"]) && v["role"] === undefined);
}

/** Every face, edge and corner reference in a step's params, at any depth (a sketch's plane, an emboss's face, a fillet's
 *  edges, a projection's links, an extrude's To object), each once. */
export function entityRefsIn(params: unknown): EntityRef[] {
  const out: EntityRef[] = [];
  const seen = new Set<string>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v.slice(0, 1000)) walk(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    if (isEntityRef(o)) {
      const ref: EntityRef = o["role"] !== undefined ? { step: o["step"] as string, role: o["role"] as string } : { step: o["step"] as string, index: o["index"] as number };
      const key = refKey(ref);
      if (!seen.has(key)) seen.add(key), out.push(ref);
      return;
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(params, 0);
  return out;
}

function refKey(r: { readonly step: string; readonly role?: string | undefined; readonly index?: number | undefined }): string {
  return `${r.step}\u0000${r.role ?? `#${r.index}`}`;
}

/** The sources recorded with a step, or none (a step that names no imported body, or a log written before them). */
export function recordedSources(step: { readonly decided?: Readonly<Record<string, unknown>> | undefined }): RefSource[] {
  const v = step.decided?.[SOURCES];
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is RefSource => x !== null && typeof x === "object" && typeof (x as RefSource).step === "string" && typeof (x as RefSource).file === "string");
}

/**
 * The sources a step's entry records for `params`: each reference to an imported body with the file it names now, or,
 * for a reference the step already held (`before`, an amend's), the file it was picked on. Empty when no reference names
 * an imported body.
 */
export function sourcesFor(params: unknown, producer: (stepId: string) => FoldedStep | undefined, before: readonly RefSource[]): RefSource[] {
  const kept = new Map(before.map((s) => [refKey(s), s.file]));
  const out: RefSource[] = [];
  for (const ref of entityRefsIn(params)) {
    const file = kept.get(refKey(ref)) ?? importSource(producer(ref.step));
    if (file !== null) out.push({ ...ref, file });
  }
  return out;
}

/** The first recorded reference whose import now reads another file than the one it was picked on, skipping those a
 *  resolution answers (`answered`), or null. */
export function staleSource(recorded: readonly RefSource[], producer: (stepId: string) => FoldedStep | undefined, answered: (ref: EntityRef) => boolean): { ref: EntityRef; was: string; now: string } | null {
  for (const s of recorded) {
    const ref: EntityRef = s.role !== undefined ? { step: s.step, role: s.role } : { step: s.step, index: s.index ?? 0 };
    if (answered(ref)) continue;
    const now = importSource(producer(s.step));
    if (now !== null && now !== s.file) return { ref, was: s.file, now };
  }
  return null;
}

/** A source as a person reads it: the file's short hash and the solid's number. */
export function sourceText(file: string): string {
  const [hash, solid] = file.split("#");
  return `solid ${solid} of STEP file ${hash!.slice(0, 12)}…`;
}
