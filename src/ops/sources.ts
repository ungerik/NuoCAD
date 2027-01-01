// The files a reference to an imported body's faces was picked on. An imported body's faces are numbered in its STEP
// file's order (f1, f2…), its edges and corners named by those faces, so a role names "the 6th face of this file", not a
// face whose shape is known. When the import is amended to another file (or another solid of it), the same role may name
// another face, and a pocket on the old top face would silently move to a side face (the 2026-12-20 outside review,
// finding 1).
//
// A later step keeps those numbers: a boolean names the faces it keeps of an operand `<maker>:<role>` (replay.ts
// Replayer.roled), so a cut of an import names its top `<import>:f6`, and a fillet keeps its input's roles as they
// were (`f6`, its body's maker being the import). So each face, edge or corner reference a step makes records every
// import its role reaches through those names (importsBehind), with the file each read then: the asset's hash and the
// solid's number (`decided.sources`, written with the entry, src/ops/cadops.ts appendEntry; a rebind's in its resolution
// entry). A body of a linked design (file.import_design_body) has the faces that design gave it: an import in there is
// recorded as `<the body's step>/<the import's step in that design>`, with the file it read there. The replayer compares them with what the imports read now (Replayer.staleReference): another file is a
// conflict on the reference, answered as any orphaned reference is, by a rebind (to the face meant, in the new file) or
// a retract. A reference an amend leaves as it was keeps the files it was picked on; one it changes takes the current
// ones.

import type { EntityRef } from "../log/document.js";
import { patternSource } from "./bodyPattern.js";
import { DESIGN_BODY } from "./linkedDesign.js";
import { IMPORTED_FACE, makerStep } from "./roles.js";

/** The `decided` key the sources are recorded under. */
export const SOURCES = "sources";

/** One reference and the files it was picked on: each import its role reaches, by step id, as `<sha256>#<solid>`. */
export interface RefSource {
  readonly step: string;
  readonly role?: string;
  readonly index?: number;
  readonly imports: Readonly<Record<string, string>>;
}

/** What tracing a role needs: a step by id as the log holds it now, and the maker of the body a step built (ReplayState
 *  makerOf: a fillet's or a cut's, the body it changed). */
export interface SourceLookup {
  step(id: string): { readonly command: string; readonly params: Readonly<Record<string, unknown>>; readonly decided?: Readonly<Record<string, unknown>> } | undefined;
  maker(id: string): string | undefined;
  /** The steps of the design the step `id` shows a body of (file.import_design_body), as that design holds them. */
  inner?(id: string): SourceLookup | undefined;
}

const ASSET = /^assets\/([0-9a-f]{64})\.step$/u;
/** How far a role is followed through the steps that kept it: deeper chains name no import. */
const MAX_DEPTH = 32;

/** The file an imported body comes from, `<sha256>#<solid>`, or null for a step that imports nothing. */
export function importSource(step: { readonly command: string; readonly params: Readonly<Record<string, unknown>> } | undefined): string | null {
  if (!step || step.command !== "file.import_body") return null;
  const m = typeof step.params["path"] === "string" ? ASSET.exec(step.params["path"]) : null;
  const solid = step.params["solid"];
  return m && typeof solid === "number" ? `${m[1]}#${solid}` : null;
}

/** What the import recorded as `id` reads now (importSource); one in a linked design is looked up in there. */
export function importNow(look: Pick<SourceLookup, "step" | "inner">, id: string): string | null {
  const own = importSource(look.step(id)), slash = id.indexOf("/");
  if (own !== null || slash < 0) return own;
  const inner = look.inner?.(id.slice(0, slash));
  return inner ? importNow(inner, id.slice(slash + 1)) : null;
}

/** Splits an import source (`<sha256>#<solid>`) back into its STEP asset path and 1-based solid number. */
export function parseImportSource(file: string): { readonly asset: string; readonly solid: number } | null {
  const hash = file.indexOf("#");
  if (hash <= 0) return null;
  const solid = Number(file.slice(hash + 1));
  if (!Number.isInteger(solid) || solid < 1) return null;
  return { asset: `assets/${file.slice(0, hash)}.step`, solid };
}

/** The imports a reference's role reaches, with the file each reads now: the import step itself, an operand's face a
 *  boolean qualified (`<step>:<role>`, followed to that step), and an imported face a step kept by its number (followed
 *  to the maker of the body the step changed). Empty for a reference to faces no import numbered. */
export function importsBehind(ref: EntityRef, look: SourceLookup): Record<string, string> {
  const out: Record<string, string> = {};
  const follow = (maker: string, role: string | undefined, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    const stepId = makerStep(maker);
    const step = look.step(stepId);
    if (!step) return;
    const file = importSource(step);
    if (file !== null) {
      out[stepId] = file;
      return;
    }
    if (step.command === DESIGN_BODY) {
      const inner = look.inner?.(stepId);
      // Each face has the name the other design gave it, behind this step's id and that of the step that made the body.
      for (const part of (inner && role?.split("|")) || []) {
        const name = part.startsWith(`${stepId}:`) ? part.slice(stepId.length + 1) : part, colon = name.indexOf(":");
        if (colon > 0) for (const [id, file] of Object.entries(importsBehind({ step: name.slice(0, colon), role: name.slice(colon + 1) }, inner!))) out[`${stepId}/${id}`] = file;
      }
      return;
    }
    // A pattern's copy has the faces of the body it is of, by their numbers too.
    const holds = maker === stepId ? look.maker(stepId) : patternSource({ ...step, stepId }, maker);
    if (role === undefined) {
      // A pick by index names a face of the body as the step left it: its numbers may be an import's.
      if (holds && makerStep(holds) !== stepId) follow(holds, undefined, depth + 1);
      return;
    }
    for (const part of role.split("|")) {
      const colon = part.indexOf(":");
      if (colon > 0 && look.step(makerStep(part.slice(0, colon)))) follow(part.slice(0, colon), part.slice(colon + 1), depth + 1);
      else if (holds && makerStep(holds) !== stepId && (IMPORTED_FACE.test(part) || look.step(makerStep(holds))?.command === DESIGN_BODY)) follow(holds, part, depth + 1);
    }
  };
  follow(ref.step, ref.role, 0);
  return out;
}

/** Whether `v` is a reference to a face, edge or corner a step built: `{step, role}` or `{step, index}` and nothing else. */
function isEntityRef(v: Record<string, unknown>): boolean {
  if (typeof v["step"] !== "string" || !v["step"]) return false;
  const keys = Object.keys(v);
  if (!keys.every((k) => k === "step" || k === "role" || k === "index")) return false;
  return (typeof v["role"] === "string" && v["role"] !== "" && v["index"] === undefined) || (Number.isInteger(v["index"]) && v["role"] === undefined);
}

/** The most items of one list entityRefsIn reads: a look's faces (up to 10 000) and a fillet's edges are read whole. */
export const MAX_REFS_READ = 10_000;

/** Every face, edge and corner reference in a step's params, at any depth (a sketch's plane, an emboss's face, a fillet's
 *  edges, a projection's links, an extrude's To object, a resolution's rebind), each once. */
export function entityRefsIn(params: unknown): EntityRef[] {
  const out: EntityRef[] = [];
  const seen = new Set<string>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v.slice(0, MAX_REFS_READ)) walk(x, depth + 1);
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

/** The references a step holds now: its params', and a look's faces as its `decided` binds them (appearance.ts FaceTarget). */
export function heldRefs(step: { readonly params: unknown; readonly decided?: Readonly<Record<string, unknown>> | undefined }): EntityRef[] {
  const faces = step.decided?.["faces"];
  return entityRefsIn(Array.isArray(faces) ? [step.params, faces.map((f) => (f !== null && typeof f === "object" ? ((f as { ref?: unknown }).ref ?? null) : null))] : step.params);
}

/** Stable map key for a face, edge or corner reference (`step` + role or `#index`). */
export function refKey(r: { readonly step: string; readonly role?: string | undefined; readonly index?: number | undefined }): string {
  return `${r.step}\u0000${r.role ?? `#${r.index}`}`;
}

/** Recorded sources as a log holds them, or none (a step that names no imported body, a log written before them, or a
 *  hand-written entry of another shape). */
export function parseSources(v: unknown): RefSource[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is RefSource => {
    if (x === null || typeof x !== "object") return false;
    const s = x as Record<string, unknown>;
    const imports = s["imports"];
    return typeof s["step"] === "string" && imports !== null && typeof imports === "object" && !Array.isArray(imports) && Object.values(imports).every((f) => typeof f === "string");
  });
}

/** The sources recorded with a step. */
export function recordedSources(step: { readonly decided?: Readonly<Record<string, unknown>> | undefined }): RefSource[] {
  return parseSources(step.decided?.[SOURCES]);
}

/**
 * The sources an entry records for `params`: each reference whose role reaches an import, with the files those imports
 * read now, or, for a reference the step already held (`before`, an amend's), the files it was picked on. Empty when no
 * reference reaches an import.
 */
export function sourcesFor(params: unknown, look: SourceLookup, before: readonly RefSource[]): RefSource[] {
  const kept = new Map(before.map((s) => [refKey(s), s.imports]));
  const out: RefSource[] = [];
  for (const ref of entityRefsIn(params)) {
    const imports = kept.get(refKey(ref)) ?? importsBehind(ref, look);
    if (Object.keys(imports).length) out.push({ ...ref, imports: { ...imports } });
  }
  return out;
}

/** The first recorded reference one of whose imports now reads another file than the one it was picked on, or null. An
 *  import no longer on the path is no change of file: the reference fails or retracts as its step's other references do. */
export function staleSource(recorded: readonly RefSource[], look: Pick<SourceLookup, "step" | "inner">): { ref: EntityRef; was: string; now: string } | null {
  for (const s of recorded) {
    for (const [stepId, was] of Object.entries(s.imports)) {
      const now = importNow(look, stepId);
      if (now !== null && now !== was) return { ref: s.role !== undefined ? { step: s.step, role: s.role } : { step: s.step, index: s.index ?? 0 }, was, now };
    }
  }
  return null;
}

/** The `decided` key a requirement's faces are recorded under (PickedFace). */
export const PICKED = "picked";

/** How a face lay among those it shares a name with (`side`, `side#2`), at one step that numbered them. */
export interface PickedPlace {
  /** That step: where another one numbers them now, they are not the same faces. */
  readonly step: string;
  /** How many they are. */
  readonly of: number;
  /** The mean direction from it to the others (replay.ts lies). */
  readonly way: readonly number[];
  /** The names of the faces beside it that not every one of them lies beside, and of those only others lie beside. */
  readonly by: readonly string[];
  readonly not: readonly string[];
  /** Where those names tell nothing (a cap a round groove cuts off a ball and the rest of it): above 0 when more of the others
   *  are clearly smaller than larger, below 0 when more are larger. 0 otherwise. */
  readonly size: number;
  /** The directions of its surface (FaceAmong.axes). Where none of the above but `way` tells it from another, it is known
   *  only while these stay: a ball with a groove round it, turned over before the groove is cut, looks the same. */
  readonly axes: readonly (readonly number[])[];
}
/** At each step that numbered them, the first one first; empty for a face that never shared its name. */
export type PickedPlaces = readonly PickedPlace[];

/** Which face a requirement's reference meant. The names are numbered by the exact coordinates, so two faces straight above
 *  one another can trade theirs when their step is built again. */
export interface PickedFace {
  readonly step: string;
  readonly role: string;
  readonly among: PickedPlaces;
}

const isPlace = (x: Partial<PickedPlace> | null): boolean =>
  typeof x?.step === "string" && Number.isInteger(x.of) && Array.isArray(x?.way) && x.way.length === 4 && x.way.every(Number.isFinite) && Number.isFinite(x.size) && Array.isArray(x.axes) && x.axes.length === 2 && x.axes.every((a) => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite)) && [x.by, x.not].every((v) => Array.isArray(v) && v.every((name) => typeof name === "string"));

/** The picked faces recorded with a requirement, by refKey; a hand-written record of another shape is none. */
export function recordedPicked(step: { readonly decided?: Readonly<Record<string, unknown>> | undefined }): Map<string, PickedFace> {
  const v = step.decided?.[PICKED], out = new Map<string, PickedFace>();
  for (const x of Array.isArray(v) ? (v as (Partial<PickedFace> | null)[]) : []) {
    if (typeof x?.step === "string" && typeof x.role === "string" && Array.isArray(x.among) && x.among.every(isPlace)) out.set(refKey({ step: x.step, role: x.role }), x as PickedFace);
  }
  return out;
}

/** A source as a person reads it: the file's short hash and the solid's number. */
export function sourceText(file: string): string {
  const [hash, solid] = file.split("#");
  return `solid ${solid} of STEP file ${hash!.slice(0, 12)}…`;
}
