// The command registry (docs/plans/2026-11-21-agent-interface.md, stage 1): one definition per command, in
// src/ops/commands/, from which validation, dispatch and the catalogue overlay's schema fields are derived. Stage 1
// holds the four reads; stage 2 moves the mutating commands here.
//
// The map of definitions is built in src/ops/commands/index.ts, not here: a definition file imports defineCommand
// from this module, so this module imports no definition (an import cycle would leave the map half built).

import type { Folded } from "../log/document.js";
import { fail, ok, unresolvedReference, type ErrorBase, type Result } from "./errors.js";
import type { Replayer, ReplayState } from "./replay.js";
import type { ObjectSchema, Schema } from "./schema.js";

export type Effects = "read-only" | "mutating" | "file-io" | "external";

/** What a read may see, and no more: the replay state, the folded path (each step's params, intent and name), the log's
 *  revision and head, and the replayer's caches. */
export interface ReadContext {
  readonly state: ReplayState;
  readonly folded: Folded;
  readonly revision: number;
  readonly head: number;
  readonly replayer: Pick<Replayer, "profiles" | "determined" | "freedoms" | "measure">;
}

export interface CommandDef<P = unknown, R = unknown> {
  /** Upstream's id grammar (porting guide §4, rule 1). */
  readonly id: string;
  readonly effects: Effects;
  /** One sentence: the first line of the tool description and of describe. */
  readonly summary: string;
  readonly params: ObjectSchema<P>;
  readonly result: Schema<R>;
  /** What the port covers and refuses (the overlay's supportedVariants and rejectedModes). */
  readonly supported?: readonly string[];
  readonly rejected?: readonly string[];
  /** A rule across fields that the schema cannot say; the refusal names a pointer. */
  readonly check?: (params: P) => ErrorBase | null;
  /** A read: answers from the document, appends nothing. Its params arrive validated, with every reference resolved
   *  (a sketch reference is the sketch's step id, the open sketch's when it was absent). */
  readonly read?: (params: P, doc: ReadContext) => Result<R>;
  /** Stage 1 only, for the reads that keep the checks they had before the registry (inspect.measure, sketch.export_dxf,
   *  and #23's sketch.inspect and sketch.solve): the pipeline
   *  skips schema validation and reference resolution, and PilotCadOps answers with the handler of that name, which
   *  holds the checks it always had. Stage 2 removes it. */
  readonly ownChecks?: "measureRead" | "exportDxfRead" | "inspectRead" | "solveRead";
}

/** A definition, typed by its schemas. */
export function defineCommand<P, R>(def: CommandDef<P, R>): CommandDef<P, R> {
  return def;
}

/** Any definition, as the registry holds them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyCommandDef = CommandDef<any, any>;

/** The sketches on the path in path order, with their names (a sketch's name is a param of its sketch.create). */
export function sketchesOnPath(doc: Pick<ReadContext, "state" | "folded">): { id: string; name: string | null }[] {
  return doc.folded.steps.filter((s) => s.command === "sketch.create" && doc.state.sketches.has(s.stepId)).map((s) => ({ id: s.stepId, name: typeof s.params["name"] === "string" ? s.params["name"] : null }));
}

/** A sketch by its step id or its name (case matched exactly, as sketch.edit takes it), or null; absent means the open
 *  sketch. The one rule for a sketch reference: the typed mutations (PilotCadOps.sketchByKey) resolve through it too. */
export function sketchOf(doc: Pick<ReadContext, "state" | "folded">, key: string | undefined | null): string | null {
  if (key == null) return doc.state.openSketch;
  if (doc.state.sketches.has(key)) return key;
  const named = sketchesOnPath(doc).filter((s) => s.name === key);
  return named.length === 1 ? named[0]!.id : null;
}

/**
 * The params with every top-level reference resolved: a sketch reference becomes the sketch's step id (absent: the open
 * sketch's), a body reference is checked to name a body. A reference that names nothing is UnresolvedReference with the
 * candidates: one per sketch on the path (its name when it has one, else its step id), or the bodies' names.
 */
export function resolveReferences(def: AnyCommandDef, params: Record<string, unknown>, doc: ReadContext): Result<Record<string, unknown>> {
  const out: Record<string, unknown> = { ...params };
  for (const [key, schema] of Object.entries(def.params.properties)) {
    const given = params[key];
    if (schema.kind === "sketch-ref") {
      const id = sketchOf(doc, given as string | undefined);
      if (!id) return fail(unresolvedReference(given ?? null, given === undefined ? "" : String(given), sketchesOnPath(doc).map((s) => s.name ?? s.id), "sketches"));
      out[key] = id;
    } else if (schema.kind === "body-ref" && given !== undefined && !doc.state.bodies.has(given as string)) {
      return fail(unresolvedReference(given, String(given), [...doc.state.bodies.keys()], "bodies"));
    }
  }
  return ok(out);
}
