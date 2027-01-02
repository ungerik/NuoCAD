// The command registry (docs/plans/2026-11-21-agent-interface.md, stage 1): one definition per command, in
// src/ops/commands/, from which validation, dispatch and the catalogue overlay's schema fields are derived. Stage 1
// holds the four reads; stage 2 moves the mutating commands here.
//
// The map of definitions is built in src/ops/commands/index.ts, not here: a definition file imports defineCommand
// from this module, so this module imports no definition (an import cycle would leave the map half built).

import type { Retained } from "./agent/retained.js";
import type { DesignCopy } from "./agent/host.js";
import type { KernelRecord } from "./failures.js";
import { importerError, type FileImporter } from "../formats/importer.js";
import type { SectionState } from "./section.js";
import type { RolledBack } from "./rolledBack.js";
import type { SectionPlanes } from "./sectionCalls.js";
import { MAX_ID_CHARS, ROOT_COMPONENT, type Folded, type FoldedStep } from "../log/document.js";
import { textsBySchema } from "./exprFields.js";
import { fail, ok, unresolvedReference, type ErrorBase, type Result } from "./errors.js";
import type { LogDates } from "./metadata.js";
import type { Replayer, ReplayState } from "./replay.js";
import { array, integer, openObject, optional, string, text, type ObjectSchema, type Schema } from "./schema.js";
import type { Measures, StepUp } from "../kernel/types.js";
import type { Mat34 } from "../geom/placement.js";
import type { StepPlan } from "./stepAssembly.js";
import type { StepText } from "./step.js";
import type { MeshFormat, MeshImportOptions, MeshUnit } from "../mesh/import.js";
import type { MeshKind } from "../mesh/trimesh.js";
import type { AssetStore } from "./assets.js";
import type { DesignLog, DesignSource, DesignStates } from "./designState.js";
import type { LinkedDesignInfo, LinkValues } from "./linkedDesign.js";
import type { Packaged, PackageParams } from "./commands/linked.js";
import type { SolverCrash } from "../sketch/solver.js";

export type Effects = "read-only" | "mutating" | "file-io" | "external";

/** What a read may see, and no more: the replay state, the folded path (each step's params, intent and name), the log's
 *  revision and head, the design's assets, and the replayer's caches. */
export interface ReadContext {
  /** For an extension's read, with copies of the sketches: solving or changing one changes nothing in the design. */
  readonly state: ReplayState;
  readonly folded: Folded;
  readonly revision: number;
  readonly head: number;
  /** What of the history is rolled back (session state, marker.ts), or null. */
  readonly rolledBack: RolledBack | null;
  /** The active component (session state; "root" for the design, or a component's stepId). */
  readonly activeComponent: string;
  /** The active placement (component.activate `occurrence`/`path`, step A1): occurrence ids from the design down; empty
   *  when none is chosen. */
  readonly activePath?: readonly string[];
  /** When the design was made and last changed, from the log (metadata.ts LogDates): an export's dates. */
  readonly dates: LogDates;
  /** The steps as the log holds them: with expressions, where `folded` has the numbers they come to; and by id, with the
   *  references a rebind answered as the answers. */
  readonly stored: () => Folded;
  readonly answered: () => ReadonlyMap<string, FoldedStep>;
  /** What the design becomes with some of its parameters set to other expressions (`changes` as parameters.change takes
   *  it), rebuilt in a copy: the design, its log and its undo stay as they are. `ms`: how long the rebuild took. */
  readonly withParameters: (changes: Readonly<Record<string, number | string>>) => { readonly ms: number; readonly built: Result<ReplayState> };
  /** The design as it would be without `steps`, built in a copy. */
  readonly without: (steps: ReadonlySet<string>) => ReplayState;
  /** `run` with a copy of the design, which it may change and read as it likes: nothing of it reaches the design, its log,
   *  its files or what is kept of its builds (edit.try, timeline.roll_to). */
  readonly aside: <T>(run: (copy: DesignCopy) => T) => T;
  /** The design built again from nothing, no kept result used, with what each body measures and how long it took (ms). */
  readonly rebuilt: () => { readonly ms: number; readonly state: ReplayState; readonly bodies: ReadonlyMap<string, Measures> };
  /** The open design's identity: new whenever a design is opened or started. */
  readonly documentId: string;
  /** What Undo and Redo would take back and bring back, next first, each with how many entries of the log it is. */
  readonly undoable: () => { readonly undo: readonly UndoRow[]; readonly redo: readonly UndoRow[] };
  /** Whether what this read built has brought the kernel near the end of its memory. The shapes of its copies are freed
   *  only after the read has answered, so it stops there: past the end, nothing builds until the app starts again. Asked
   *  before each copy, since it counts from the first time it is asked. */
  readonly shortOfMemory: () => boolean;
  /** Another state of the design, or a design file's, built beside this one (inspect.compare_designs): `pointer` is the
   *  param that names it, `label` what refusals call it. */
  readonly designAt: ReturnType<DesignStates["reader"]>;
  /** That state's history alone, nothing built (file.verify_export). */
  readonly logAt: (source: DesignSource, pointer: string, label: string) => Result<DesignLog>;
  /** A STEP asset's bytes, by asset name: what a read of a STEP file looks into. */
  readonly stepBytes: (name: string) => Uint8Array | undefined;
  /** A design file's bytes, by its asset's name. */
  readonly designBytes: (name: string) => Uint8Array | undefined;
  /** The components whose own history builds the same bodies as the linked component named (component.copies). */
  readonly componentCopies: (component: string) => Result<{ copies: { component: string; name: string }[] }>;
  /** The design as one file with every design linked in it brought in (file.package). */
  readonly packaged: (p: PackageParams) => Result<Packaged>;
  /** The design's assets (the images its canvases name), by asset name. */
  readonly assets: Pick<AssetStore, "get">;
  readonly replayer: Pick<
    Replayer,
    | "profiles"
    | "loftAlone"
    | "determined"
    | "freedoms"
    | "measure"
    | "printMesh"
    | "drawnMesh"
    | "outlineMesh"
    | "stepText"
    | "sectionContours"
    | "wiresSolve"
    | "meshFile"
    | "readsOldUnits"
    | "meshSolid"
    | "solveSketch"
    | "trySketchEdit"
    | "distanceBetween"
    | "signedDistances"
    | "overlapOf"
    | "overlapMesh"
    | "compareBodies"
    | "pairKnown"
    | "facesNamedAt"
    | "facesNamed"
    | "gapAlong"
    | "faceIndexOn"
    | "edgeIndexOn"
    | "faceNormal"
    | "edgeTopology"
    | "ask"
    | "partAt"
    | "measurePlaced"
    | "stepAssemblyText"
    | "placedBody"
    | "sectionRegions"
  >;
  /** What the kernel did not build (failures.ts): the change or read it refused last, which is no step, then the failed steps
   *  in order; and the report of one of them. */
  readonly failures: {
    list(): readonly { readonly step: string | null; readonly command: string; readonly what: string; readonly kernel: KernelRecord }[];
    report(step: string | null): { readonly again: boolean; readonly text: string };
  };
  /** The sketch solver's last crash, or null. */
  readonly solverCrash: SolverCrash | null;
  /** The Section Analysis on show (section.ts): the session's, not the design's. */
  readonly section: SectionState;
  /** The construction planes a section command names. */
  readonly sectionPlanes: SectionPlanes;
  /** The continuity checks this session has run, oldest first (view.status_details). */
  readonly retained: readonly Retained[];
}

/** One change of ReadContext.undoable: the command (or amend, retract, resolution) and its intent. */
export interface UndoRow {
  readonly label: string;
  readonly intent: string;
  readonly entries: number;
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
   *  skips schema validation and reference resolution, and DesignOps answers with the handler of that name, which
   *  holds the checks it always had. Stage 2 removes it. */
  readonly ownChecks?: "measureRead" | "exportDxfRead" | "inspectRead" | "solveRead";
  /** An extension step (effects `mutating`): turns the step's values into ordinary NuoCAD steps
   *  (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "The builder"). Pure: the same values give the same list. */
  readonly build?: (values: P, ctx: BuildContext) => readonly GeneratedStep[];
  /** NuoCAD's own mutating commands without a `build`, which cadops.ts runs (runs.ts): `step` lands a step of this
   *  command, which the replay builds and an amend changes, its values checked by `params` and `check` and free to hold
   *  expressions; `sketch` lands a step that edits a sketch (sketchops.ts SKETCH_EDIT_KEYS); `entry` lands an op the fold applies (document.ts isFoldOp) or an entry of another kind; `others`
   *  lands steps of other commands, or amends them, so a log never names it; `session` changes what the session remembers
   *  and lands nothing. */
  readonly runs?: "step" | "sketch" | "entry" | "others" | "session";
  /** A command with `runs: "sketch"` whose numbers may be expressions (a sketch's places stay numbers, decision 49). */
  readonly expressions?: true;
  /** The values an `entry` command's op holds in the log, where they are not the call's. */
  readonly logged?: ObjectSchema<unknown>;
  /** Whether an extension step (mutating) builds in a component of its own (`"own"`) or in the active component
   *  (`"active"`, default). Reads and external commands take none (extensions plan, "Whether an extension step gets a
   *  component of its own"). */
  readonly component?: "own" | "active";
  /** The own component's name when the values give none (`name`); default the command's name after its last `/`. */
  readonly componentName?: string;
  /** NuoCAD's own builders only (file.insert_step's `matrix`): where the own component's placement puts it in the active
   *  component, from the values as numbers; null for where it stands (the identity). A parameter change that moves it
   *  moves the placement, unless the placement is grounded or was moved since (cadops.ts rebuildExtension). */
  readonly ownPlacement?: (values: P) => Mat34 | null;
  /** The extension that registered this command (absent for NuoCAD's own). */
  readonly extension?: { readonly id: string; readonly version: string };
  /** NuoCAD's own command (no upstream solidcraft id, so not in the generated catalogue overlay). */
  readonly own?: true;
}

/** One step a builder generates: an ordinary NuoCAD command and its params, under a local name that is stable across
 *  rebuilds (`section-3`, `skin`), so an amend of the extension step changes the same step rather than a new one. */
export interface GeneratedStep {
  readonly local: string;
  readonly command: string;
  readonly params: Record<string, unknown>;
  /** One line for the step's history entry; default the extension step's intent. */
  readonly intent?: string;
  /** NuoCAD's own builders only (file.insert_step's assemblies): the local name of an earlier generated component.create
   *  the step lands in; default the step's own component. Such a builder may also name an earlier generated step in a
   *  param as `$<local>` (`$component` its own component), landed as that step's id. */
  readonly component?: string;
}

/** What a builder may read: the extension step's id and the steps on the path before it (their params, as amended). It
 *  writes nothing and runs no kernel. */
export interface BuildContext {
  readonly stepId: string;
  readonly steps: readonly { readonly stepId: string; readonly command: string; readonly params: Readonly<Record<string, unknown>> }[];
  /** NuoCAD's own builders only (file.insert_step; an extension's builder sees it absent): what the STEP asset `asset`
   *  holds, read once per file (the file is fixed by its hash, so the same values still give the same steps). `factors`:
   *  its units read by their factors (Replayer.stepFile). */
  readonly stepFile?: (asset: string, up: StepUp, factors: boolean) => StepFileInfo | { readonly error: ErrorBase };
  /** NuoCAD's own builders only (file.insert_mesh): the meshes of the mesh asset `asset` as imported with `options`, done
   *  once per file and options (the file is fixed by its hash). */
  readonly meshFile?: (asset: string, options: MeshImportOptions) => MeshFileInfo | { readonly error: ErrorBase };
  /** NuoCAD's own builders only (component.insert_design): the design the asset `asset` holds, built with `values`. */
  readonly designFile?: (asset: string, values: LinkValues) => LinkedDesignInfo | { readonly error: ErrorBase };
}

/** What a builder reads of a mesh asset (BuildContext.meshFile): the unit and up axis the import took (the file's own
 *  where the values name none), each mesh the weld left (its place in the file, its name in the file, empty where the
 *  file names none, and what it came in as), the import's warnings, and the body names the design uses outside the
 *  builder's own step. */
export interface MeshFileInfo {
  readonly format: MeshFormat;
  readonly unit: MeshUnit;
  readonly up: "y" | "z";
  readonly meshes: readonly { readonly index: number; readonly name: string; readonly kind: MeshKind; readonly triangles: number }[];
  readonly warnings: readonly string[];
  readonly taken: ReadonlySet<string>;
}

/** What a builder reads of a STEP asset (BuildContext.stepFile): how many solids and surface bodies the kernel made of
 *  it, the STEP entity each body came from (solids first, null where unknown), the names its text holds, and the body
 *  names the design uses outside the builder's own step. */
export interface StepFileInfo {
  readonly solids: number;
  readonly shells: number;
  readonly entities: readonly (number | null)[];
  readonly text: StepText;
  readonly taken: ReadonlySet<string>;
  /** How the file comes in as components (src/ops/stepAssembly.ts): null when it places no product in another, `{error}`
   *  when its tree cannot be followed (then flat). */
  readonly plan: StepPlan | { readonly error: string } | null;
}

/** A builder's refusal of the values it was given, as the call's error (a builder of NuoCAD's own throws it: the values
 *  are wrong, not the builder). */
export class BuildRefused extends Error {
  constructor(readonly error: ErrorBase) {
    super(error.what);
  }
}

/** An extension: an id in reverse-domain form (`studio.wingwright.wing`), a semantic version, its commands, each
 *  named `<extension id>/<command>` (the extensions plan's recommended grammar, apart from upstream's dotted ids), and
 *  the file formats it reads. It has at least one of either. */
export interface ExtensionDef {
  readonly id: string;
  readonly version: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly commands?: readonly CommandDef<any, any>[];
  /** File formats it brings in, each made into a .glb the design keeps (src/formats/importer.ts). */
  readonly importers?: readonly FileImporter[];
}

const EXTENSION_ID = /^[a-z][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
const COMMAND_NAME = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** What is wrong with an extension's definition, or null. */
export function extensionError(ext: ExtensionDef): string | null {
  if (typeof ext?.id !== "string" || !EXTENSION_ID.test(ext.id)) return `extension id ${JSON.stringify(ext?.id)}: reverse-domain, lower case (studio.wingwright.wing)`;
  if (typeof ext.version !== "string" || !SEMVER.test(ext.version)) return `extension ${ext.id}: version ${JSON.stringify(ext.version)} is no semantic version (1.2.3)`;
  if (ext.commands !== undefined && !Array.isArray(ext.commands)) return `extension ${ext.id}: commands is no list`;
  if (ext.importers !== undefined && !Array.isArray(ext.importers)) return `extension ${ext.id}: importers is no list`;
  const commands = ext.commands ?? [], importers = ext.importers ?? [];
  if (!commands.length && !importers.length) return `extension ${ext.id}: no commands and no importers`;
  for (const x of importers) {
    const bad = importerError(ext.id, x);
    if (bad) return bad;
  }
  for (const def of commands) {
    const name = typeof def?.id === "string" && def.id.startsWith(`${ext.id}/`) ? def.id.slice(ext.id.length + 1) : null;
    if (name === null || !COMMAND_NAME.test(name)) return `extension ${ext.id}: command id ${JSON.stringify(def?.id)} is not ${ext.id}/<name> (a lower-case name)`;
    if (typeof def.summary !== "string" || !def.summary) return `${def.id}: no summary`;
    if (def.params?.kind !== "object" || !def.result) return `${def.id}: params is an object schema and result a schema (defineCommand with the schema builder)`;
    if (def.ownChecks) return `${def.id}: ownChecks is NuoCAD's own`;
    if (def.own) return `${def.id}: own is NuoCAD's own`;
    if (def.component !== undefined) {
      if (def.effects !== "mutating") return `${def.id}: only a step (mutating) takes a component; reads and external commands take none`;
      if (def.component !== "own" && def.component !== "active") return `${def.id}: component ${JSON.stringify(def.component)} must be "own" or "active"`;
    }
    switch (def.effects) {
      case "mutating":
        if (typeof def.build !== "function" || def.read) return `${def.id}: a step (mutating) has a build function and no read`;
        break;
      case "read-only":
        if (typeof def.read !== "function" || def.build) return `${def.id}: a read (read-only) has a read function and no build`;
        break;
      case "external":
        if (def.read || def.build) return `${def.id}: an external command has no implementation in the runtime (the host's handler runs it)`;
        break;
      default:
        return `${def.id}: effects ${JSON.stringify(def.effects)}: an extension adds steps (mutating), reads (read-only) or external commands`;
    }
  }
  const ids = commands.map((d) => d.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  return twice ? `extension ${ext.id}: two commands are named ${twice}` : null;
}

/** Whether an id names an extension's command (`<extension id>/<name>`). */
export function isExtensionCommand(id: string): boolean {
  return id.includes("/");
}

/** A definition, typed by its schemas. */
/**
 * What a step that lands other steps (a `build`: an extension step, file.insert_step) answers: the mutation's OpResult,
 * the keys an agent relies on stated, others allowed (the reply grows with the core). `generated` maps each local name of
 * the builder to the step id it got; `component` is the step's own component (`component: "own"`).
 */
export const BUILDER_RESULT = openObject(
  {
    revision: integer("the design's revision after the step"),
    feature: string("the step's id"),
    created_bodies: array(text(), {}, "the bodies the step and the steps it landed made"),
    changed_bodies: array(text(), {}, "the bodies they changed"),
    removed_bodies: array(text(), {}, "the bodies they removed"),
    warnings: array(string(), {}, "what the steps warned of, and open conflicts elsewhere"),
    generated: optional(openObject({}, "each local name of the builder: the step id it got")),
    component: optional(text(MAX_ID_CHARS, "the step's own component (component: own)")),
  },
  "the mutation's reply (OpResult); other keys may be present",
);

/** A definition as the registry takes it. A builder step that declares an empty result (`object({})`, the reply it
 *  never has) answers BUILDER_RESULT instead, so describe_command states what it returns. */
export function defineCommand<P, R>(def: CommandDef<P, R>): CommandDef<P, R> {
  if (def.runs === "step" || def.expressions) textsBySchema(def.id, def.params as unknown as ObjectSchema<unknown>);
  const json = def.result?.kind === "object" ? def.result.json() : null;
  const empty = json !== null && json["additionalProperties"] === false && Object.keys((json["properties"] as object | undefined) ?? {}).length === 0;
  return def.build && empty ? { ...def, result: BUILDER_RESULT as unknown as Schema<R> } : def;
}

/** Any definition, as the registry holds them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyCommandDef = CommandDef<any, any>;

/** The sketches on the path in path order, with their names (a sketch's name is a param of its sketch.create). */
export function sketchesOnPath(doc: Pick<ReadContext, "state" | "folded">): { id: string; name: string | null }[] {
  return doc.folded.steps.filter((s) => s.command === "sketch.create" && doc.state.sketches.has(s.stepId)).map((s) => ({ id: s.stepId, name: typeof s.params["name"] === "string" ? s.params["name"] : null }));
}

/** A sketch by its step id or its name (case matched exactly, as sketch.edit takes it), or null; absent means the open
 *  sketch. When two components hold sketches of the same name, the active component's wins. The one rule for a sketch
 *  reference: the typed mutations (DesignOps.sketchByKey) resolve through it too. */
export function sketchOf(doc: Pick<ReadContext, "state" | "folded"> & { readonly activeComponent?: string }, key: string | undefined | null): string | null {
  if (key == null) return doc.state.openSketch;
  if (doc.state.sketches.has(key)) return key;
  const named = sketchesOnPath(doc).filter((s) => s.name === key);
  if (named.length === 1) return named[0]!.id;
  if (named.length > 1 && doc.activeComponent !== undefined) {
    const local = named.filter((s) => (doc.state.sketches.get(s.id)?.component ?? ROOT_COMPONENT) === doc.activeComponent);
    if (local.length === 1) return local[0]!.id;
  }
  return null;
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
