// The document is an append-only log (docs/design.md, "The Document Specification"). Entries are never
// mutated. `revision` counts every append (head moves included) and is what expected_revision checks;
// `head` names the entry the effective design ends at and moves backwards on undo. Entries form a tree
// through `parent` (the head at append time), so the effective path is root→head and entries undone and
// then superseded stay in the log but off the path.

import type { ViewFrame } from "../geom/types.js";
import { listsSteps, placeGeneratedSteps } from "./stepOrder.js";

export type EntityRef = { readonly step: string; readonly index?: number; readonly role?: string };

/** The most occurrence ids a reference's `path` lists (upstream MAX_PLACEMENT_PATH). */
export const MAX_REF_PATH = 64;

/** Whether `v` is a reference's `path` (upstream FaceAnchor.path, LinkPlacement.source, sent as `path` beside the
 *  reference: a sketch plane's `{face, path}`, a projection's `{edge, path}`): 1 to
 *  MAX_REF_PATH occurrence ids, from the design down to an occurrence of the referenced body's component, naming which
 *  of its placements the reference reads. Whether it names a placement is the document's to say. */
export function isRefPath(v: unknown): v is readonly string[] {
  return Array.isArray(v) && v.length > 0 && v.length <= MAX_REF_PATH && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS);
}

/** The root component id (the design itself). Omitted from `op` entries in the log, so logs written before C1 read as
 *  all-root without a migration (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Components (C1)"). */
export const ROOT_COMPONENT = "root" as const;

/** The longest intent and id (operationId, stepId, a name, a command) a call may send, and a log entry may hold: the
 *  live call (cadops.ts) and the loader (file.ts) share them, so a design the app saved always opens again. */
export const MAX_INTENT_CHARS = 1000;
export const MAX_ID_CHARS = 200;

export interface EntryMeta {
  readonly intent: string;
  readonly operationId: string;
  readonly at: string; // ISO timestamp
  /** The change this entry is part of, when one change lands as several entries (a batch, an extension step and the
   *  steps it generated): the operationId of that change. Entries of one unit follow each other on the path, and undo
   *  and redo move over them together. */
  readonly unit?: string;
}

/** What an extension step generated (docs/plans/2026-11-18-extensions-mesh-assemblies.md, "Extension steps in the
 *  log"): the extension step that owns this op, and the local name its builder gave it, stable across rebuilds. */
export interface Owned {
  readonly owner: string;
  readonly local: string;
}

/**
 * What the replay decided for a step when it landed, recorded so later replays apply it rather than decide again from a
 * design an earlier amend or retract has changed: the ids a sketch edit minted and what it tied and inferred
 * (sketchops.ts SketchDecision under `sketch`), the regions an extrude's index picks meant (`profiles`), the edge roles a
 * fillet's index picks meant (`edges`). Opaque to the log; an op or amend without one is decided on every replay.
 */
export type Decided = Readonly<Record<string, unknown>>;

export type Entry =
  /** `component`: the component this step belongs to (the stepId of its `component.create` entry); left out for the root.
   *  `before`: the step it stands in front of, for one made while the history was rolled back (src/ops/marker.ts); left out
   *  for the end, and no more than the end where that step is not on the path. */
  | ({ readonly kind: "op"; readonly stepId: string; readonly command: string; readonly params: Record<string, unknown>; readonly component?: string; readonly before?: string; readonly decided?: Decided } & Partial<Owned> & EntryMeta)
  /** An amend's `decided` replaces the step's; an amend without one clears it (the replay decides again each pass). */
  | ({ readonly kind: "amend"; readonly stepId: string; readonly params: Record<string, unknown>; readonly decided?: Decided } & EntryMeta)
  /** A requirement (design.md §Requirements; src/ops/requirements.ts): design intent with its prose and source in
   *  `params`, and a typed `check` the replay evaluates after the steps (absent: inert rationale). It carries a stepId, so
   *  amend, retract, undo and redo work on it as on a step; it builds no geometry and has no timeline row. `decided`: the
   *  steps that made its bodies, and the loosenings its amends made (`weakened`). */
  | ({ readonly kind: "requirement"; readonly stepId: string; readonly check?: RequirementCheck; readonly params: Record<string, unknown>; readonly decided?: Decided } & EntryMeta)
  /** `weaken`: a requirement retracted while not met, and why (requirements.ts). */
  | ({ readonly kind: "retract"; readonly stepId: string; readonly weaken?: { readonly reason: string; readonly while: string } } & EntryMeta)
  /** `decided`: a rebind by index recorded as the role it meant. */
  | ({ readonly kind: "resolution"; readonly conflictKey: string; readonly choice: ResolutionChoice; readonly decided?: ResolutionChoice; /** A rebind's
       *  reference to an imported body with the file it was picked on (src/ops/sources.ts), so a later change of that
       *  import's file asks again. */ readonly sources?: readonly unknown[];
       /** `moved`: the matching of a changed linked file (component.apply_link_update) rebound the reference to a face it
        *  found moved within tolerance, not an exact one (decision 55), so the timeline can say so. */ readonly match?: "moved" } & EntryMeta)
  /** The head moved to the entry `to`: an undo or a redo, or back to a checkpoint. With `from`, where the head was, the move is
   *  a change of its own (file.revert_saved): the head stays on this entry, which stands on `to`, and an undo goes back to `from`. */
  | ({ readonly kind: "head"; readonly to: number; readonly from?: number } & EntryMeta);

/** The command whose entry is a head move that is a change of its own (`from`). */
export const REVERT_COMMAND = "file.revert_saved";
/** Where a head move that is a change of its own came from; undefined for every other entry. */
export const revertedFrom = (e: Entry): number | undefined => (e.kind === "head" ? e.from : undefined);

/** The checks a requirement entry may carry (design.md §Requirements, the typed form). */
export type RequirementCheck = "clearance" | "no_overlap";
export const REQUIREMENT_CHECKS: readonly RequirementCheck[] = ["clearance", "no_overlap"];

/** A requirement on the path with its amends applied. */
export interface FoldedRequirement {
  readonly stepId: string;
  readonly check: RequirementCheck | null;
  readonly params: Record<string, unknown>;
  readonly intent: string;
  readonly decided?: Decided;
}

export type ResolutionChoice =
  | { readonly rebind: EntityRef; /** In `decided` only: the placement a sketch's face or plane, a mirror's face or an extrude's To face or corner of
       *  another component was picked through (src/ops/frames.ts), as the step's own `decided` holds it for the one the
       *  step was made with. Null, for a sketch: read where the component stands, though the sketch recorded a placement
       *  with the reference it lost. */ readonly placement?: readonly number[] | null;
       /** In `decided` only: how a fillet's or chamfer's edge lay when it was answered with (src/ops/edgePlaces.ts). */ readonly edge_place?: unknown }
  | { readonly retract: true };

export interface LogEntry {
  readonly index: number;
  readonly parent: number; // -1 at the root
  readonly revision: number; // revision after this append
  readonly entry: Entry;
}

/** Folded view of the effective path: the ops in order with amendments applied, retractions and resolutions. */
export interface FoldedStep {
  readonly stepId: string;
  readonly command: string;
  readonly params: Record<string, unknown>;
  readonly intent: string;
  readonly decided?: Decided;
  /** The decision an amend without one replaced: an amended sketch edit keeps the ids it gave. */
  readonly prior?: Decided;
  /** An amend changed the step: what it decides afresh may meet ids later steps recorded. */
  readonly amended?: true;
  /** The component this step belongs to (its `component.create` stepId); left out for the root component. */
  readonly component?: string;
  /** A step an extension step generated: its owner and local name. */
  readonly owner?: string;
  readonly local?: string;
  /** When the step last changed: its op's time, or its latest amend's (component.links reads a linked import's as when
   *  its file was last read). */
  readonly changedAt?: string;
  /** The command the step was made by, where it was converted to another since: its automatic name, and the count that name
   *  goes by, stay those of this one (replay.ts featureNamesOf). */
  readonly namedAs?: string;
}

/** Where a log stood, to put it back there (DocumentLog.rollback). */
export interface LogMark {
  readonly length: number;
  readonly head: number;
  readonly revision: number;
  readonly undone: readonly number[];
}

export interface Folded {
  /** In log order, but for steps an edit gave an import another step takes every body of (placeGeneratedSteps). */
  readonly steps: readonly FoldedStep[];
  /** The requirements on the path, in the order made (amends applied; a retracted one is in `retracted`). Absent: none. */
  readonly requirements?: readonly FoldedRequirement[];
  readonly retracted: ReadonlySet<string>;
  /** The steps among `retracted` that are only suppressed (SUPPRESS_COMMAND): still in the design, left out of what is
   *  built until they are unsuppressed. Absent: none. */
  readonly suppressed?: ReadonlySet<string>;
  /** The steps among `suppressed`, and the requirements, that are left out because the history is rolled back to before them
   *  (src/ops/marker.ts), each with whether it is suppressed besides. Never from the log: a fold has none. */
  readonly rolledBack?: ReadonlyMap<string, boolean>;
  /** The unit the design's lengths are shown in (UNITS_COMMAND). Absent: mm. */
  readonly units?: DesignUnit;
  /** What the timeline calls features that were given a name (RENAME_COMMAND), by step id. Absent: none. */
  readonly labels?: ReadonlyMap<string, string>;
  /** The named groups of the timeline (GROUP_COMMAND), by id, each with the steps in it. Absent: none. */
  readonly groups?: ReadonlyMap<string, TimelineGroup>;
  /** Which way the design faces in the standard views (VIEW_FRAME_COMMAND). Absent: FRONT along -Y, TOP along +Z. */
  readonly viewFrame?: ViewFrame;
  /** The saved views (VIEW_SAVE_COMMAND), by name, in the order of their last save. Absent: none. */
  readonly views?: ReadonlyMap<string, SavedView>;
  /** The joints between placements (JOINT_CREATE_COMMAND), by id, in the order they were made. Absent: none. */
  readonly joints?: ReadonlyMap<string, StoredJoint>;
  /** The poses kept (POSITION_CAPTURE_COMMAND), by component and name (positionKey). Absent: none. */
  readonly positions?: ReadonlyMap<string, StoredPosition>;
  readonly resolutions: ReadonlyMap<string, ResolutionChoice>;
  /** Per conflict key, the sources its latest resolution recorded (src/ops/sources.ts); absent: none recorded. */
  readonly resolutionSources?: ReadonlyMap<string, readonly unknown[]>;
  /** Per conflict key whose latest resolution the matching of a changed linked file wrote to a moved face: `moved`. */
  readonly resolutionMatch?: ReadonlyMap<string, "moved">;
  /** The entries it was folded from, so that a replay can look at the design as it was before one of them: a prefix of
   *  them is that design's own path (foldPath). */
  readonly path?: readonly LogEntry[];
}

/** A named group of the timeline: it says how the history is read, and never what is built. */
export interface TimelineGroup {
  readonly name: string;
  readonly steps: ReadonlySet<string>;
}

/** A camera saved with the design under a name. */
export interface SavedView {
  readonly name: string;
  /** As the view tools take one: mm and degrees. */
  readonly camera: Record<string, unknown>;
  /** What it was made to show, each as a call names it and as it was then (src/ops/agent/looked.ts Print). */
  readonly targets: readonly { readonly ref: Record<string, unknown>; readonly print: unknown }[];
  /** The design's revision after the save. */
  readonly revision: number;
  readonly intent: string;
}

/** One side of a joint: a placement in the joint's component, and the joint's frame on what is placed there. */
export interface JointSide {
  /** Occurrence ids from the joint's component down; empty: the component itself. */
  readonly path: readonly string[];
  /** What the frame stands on, as a call names it, without the body's name: `maker` is the step that made the body. Absent:
   *  the frame is fixed in the part. */
  readonly ref?: Record<string, unknown>;
  readonly maker?: string;
  /** With `ref`: the frame of what it names as it was, and the joint's then; else the joint's. In the coordinates of the
   *  component the path ends at, as placements are written (row-major 3×4). */
  readonly was?: readonly number[];
  readonly at: readonly number[];
}

/** A joint between two placements of one component (src/ops/joints/model.ts). */
export interface StoredJoint {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  /** The component whose placements it joins, by id: it holds wherever that component is placed. */
  readonly component: string;
  readonly a: JointSide;
  readonly b: JointSide;
  /** Per value of its kind from and to, mm or degrees; null: no end. */
  readonly limits?: readonly (readonly [number | null, number | null] | null)[];
}

/** A pose of a component's placements kept under a name. */
export interface StoredPosition {
  readonly name: string;
  readonly component: string;
  /** Where each of its placements stands in it. */
  readonly placements: Readonly<Record<string, readonly number[]>>;
  /** The values its joints have there, by joint id: mm and degrees. */
  readonly joints: Readonly<Record<string, readonly number[]>>;
  /** The design's revision after the capture. */
  readonly revision: number;
  readonly intent: string;
}

/** The ops that say something of other steps, which the fold applies and which are no step themselves: nothing amends or
 *  retracts one, an undo takes it back (src/ops/timeline.ts). Params: `{steps, suppressed}`, every step named. */
export const SUPPRESS_COMMAND = "timeline.suppress";
/** Params: `{steps, before}`: the steps move, in their order, to just before the step `before`, or to the end for null. */
export const REORDER_COMMAND = "timeline.reorder_many";
/** Params: `{units}`: the unit the design's lengths are shown in from here on (DESIGN_UNITS). */
export const UNITS_COMMAND = "document.units";
/** The units a design may be shown in (upstream DESIGN_UNITS). What is stored, and every number of a call, stays mm. */
export const DESIGN_UNITS = ["mm", "cm", "m", "in", "ft"] as const;
export type DesignUnit = (typeof DESIGN_UNITS)[number];
/** Params: `{steps, group, name?}`: the steps go into the group `group` (an id; null: into none), leaving the one they were
 *  in, and `name` names it. A group nothing is left in is gone. The order of the steps stays. */
export const GROUP_COMMAND = "timeline.move_to_group";
/** Params: `{names}`: by step id, what the timeline calls a feature from here on. */
export const RENAME_COMMAND = "timeline.rename";
/** Params: `{steps, to}`: fillets become chamfers (`to: "chamfer"`), chamfers fillets, each under its own id. */
export const CONVERT_BLEND_COMMAND = "solid.convert_blend";
/** Params: `{front, top}`, unit vectors square to each other, or `{reset: true}`. */
export const VIEW_FRAME_COMMAND = "view.frame";
/** Params: `{name, camera, targets}`: saves a view, in place of the one of that name. */
export const VIEW_SAVE_COMMAND = "view.save";
/** Params: `{name}`. */
export const VIEW_DELETE_COMMAND = "view.delete";
/** Params: `{joints: StoredJoint[]}`: each joint takes the place of the one of its id, or is new. */
export const JOINT_CREATE_COMMAND = "joint.create";
/** Params: `{joints: ids}`. */
export const JOINT_DELETE_COMMAND = "joint.delete";
/** Params: `{name, component, placements, joints}`: keeps a pose, in place of the one of that name in that component. */
export const POSITION_CAPTURE_COMMAND = "component.capture_position";
/** Params: `{name, component}`. */
export const POSITION_DELETE_COMMAND = "component.delete_position";
const FOLD_OPS: ReadonlySet<string> = new Set([JOINT_CREATE_COMMAND, JOINT_DELETE_COMMAND, POSITION_CAPTURE_COMMAND, POSITION_DELETE_COMMAND, SUPPRESS_COMMAND, REORDER_COMMAND, UNITS_COMMAND, GROUP_COMMAND, RENAME_COMMAND, CONVERT_BLEND_COMMAND, VIEW_FRAME_COMMAND, VIEW_SAVE_COMMAND, VIEW_DELETE_COMMAND]);
/** What a kept pose goes by: a name is its component's own. */
export const positionKey = (component: string, name: string): string => `${component}\n${name}`;
/** Whether `command` is one the fold applies itself. */
export const isFoldOp = (command: string): boolean => FOLD_OPS.has(command);

/** `steps` with those of `moved` put, in their order, just before the step `before` (null, or a step not there: last). */
export function reordered<T extends { readonly stepId: string }>(steps: readonly T[], moved: ReadonlySet<string>, before: string | null): T[] {
  const block = steps.filter((s) => moved.has(s.stepId)), rest = steps.filter((s) => !moved.has(s.stepId));
  const at = before === null ? -1 : rest.findIndex((s) => s.stepId === before);
  return at < 0 ? [...rest, ...block] : [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

export function conflictKey(ownerStepId: string, ref: EntityRef): string {
  return `${ownerStepId}:${ref.step}:${ref.role ?? `#${ref.index ?? "?"}`}`;
}

/** The roles a construction plane's, axis's and point's step exposes (porting guide §8.3): a conflict about one that is gone
 *  names it. */
export const PLANE_ROLE = "plane";
export const AXIS_ROLE = "axis";
export const POINT_ROLE = "point";

/** Whether a step's params name the construction step `ref`: by its bare step id, as a sketch's `plane`, another plane's
 *  `base` or `axis` or a midplane's `a`, or in an object, as `{plane: id}`, `{axis: id}` or `{construct_point: id}` (src/ops/construct.ts). */
function holdsDatum(params: Readonly<Record<string, unknown>>, ref: EntityRef): boolean {
  if (ref.role !== PLANE_ROLE && ref.role !== AXIS_ROLE && ref.role !== POINT_ROLE) return false;
  const key = ref.role === POINT_ROLE ? "construct_point" : ref.role;
  const holds = (v: unknown): boolean => (Array.isArray(v) ? v.some(holds) : v === ref.step || (v !== null && typeof v === "object" && (v as Record<string, unknown>)[key] === ref.step));
  return Object.values(params).some(holds);
}

/** Whether `params` name `ref` anywhere: an object whose `step` is the ref's and whose `role` (or `index`) is too. */
function holdsRef(v: unknown, ref: EntityRef, depth: number): boolean {
  if (depth > 12 || v === null || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some((x) => holdsRef(x, ref, depth + 1));
  const o = v as Record<string, unknown>;
  if (o["step"] === ref.step && (ref.role !== undefined ? o["role"] === ref.role : o["index"] === ref.index)) return true;
  return Object.values(o).some((x) => holdsRef(x, ref, depth + 1));
}

/** The reference a conflict key of `ownerStepId` names (conflictKey read back), or null for a key of another step or of
 *  another shape. A role may hold colons (an operand's face a boolean qualified); a step id holds none. */
export function refOfConflictKey(key: string, ownerStepId: string): EntityRef | null {
  if (!key.startsWith(`${ownerStepId}:`)) return null;
  const rest = key.slice(ownerStepId.length + 1);
  const colon = rest.indexOf(":");
  if (colon <= 0 || colon === rest.length - 1) return null;
  const step = rest.slice(0, colon);
  const tail = rest.slice(colon + 1);
  if (!tail.startsWith("#")) return { step, role: tail };
  const index = Number(tail.slice(1));
  return Number.isInteger(index) && index >= 0 ? { step, index } : null;
}

export class DocumentLog {
  private readonly entries: LogEntry[] = [];
  private readonly byOperation = new Map<string, LogEntry>();
  private _head = -1;
  private _revision = 0;
  /** Where redo goes, latest last: the head each undo moved off, read from the `head` entries (redoTarget). */
  private undone: number[] = [];

  get revision(): number {
    return this._revision;
  }
  get head(): number {
    return this._head;
  }
  all(): readonly LogEntry[] {
    return this.entries;
  }

  /** A copy that appends independently: a live preview's draft entry never reaches this log. Entries are
   *  immutable, so the copy shares them. */
  clone(): DocumentLog {
    const c = new DocumentLog();
    c.entries.push(...this.entries);
    for (const [k, v] of this.byOperation) c.byOperation.set(k, v);
    c._head = this._head;
    c._revision = this._revision;
    c.undone = [...this.undone];
    return c;
  }

  /** The entry an operationId committed, kept as long as the log (the committed results are not). */
  findOperation(operationId: string): LogEntry | undefined {
    return this.byOperation.get(operationId);
  }

  /** Appends any entry; a `head` entry moves the head, every other entry (also one with `from`) becomes the new head. A `head` entry's target
   *  is an earlier entry or -1 (the empty design): anything else would make `path()` loop or read past the log. */
  append(entry: Entry): LogEntry {
    const index = this.entries.length;
    if (entry.kind === "head" && !(Number.isInteger(entry.to) && entry.to >= -1 && entry.to < index)) {
      throw new RangeError(`a head entry at index ${index} moves to ${String(entry.to)}: it must be an earlier entry or -1`);
    }
    const from = revertedFrom(entry);
    if (from !== undefined && from !== this._head) throw new RangeError(`a head entry at index ${index} says the head was at ${String(from)}, and it is at ${this._head}`);
    const moves = entry.kind === "head" && from === undefined;
    const record: LogEntry = { index, parent: entry.kind === "head" && !moves ? entry.to : this._head, revision: this._revision + 1, entry };
    this.entries.push(record);
    this.byOperation.set(entry.operationId, record);
    // A change of several entries is found by its own operationId too (each entry has one of its own): its last entry.
    if (entry.unit !== undefined) this.byOperation.set(entry.unit, record);
    this._revision = record.revision;
    if (!moves) this.undone = [];
    // A move back along the head's own path is an undo, also where an earlier one came from there (after a checkpoint beside
    // it was gone back to). A move to where an undo came from is a redo, of that undo and those after it. Another move
    // forward, to an entry that builds on the head (a checkpoint's), leaves nothing behind, so as after an edit there is
    // nothing to redo. Any other is a jump to where the design stood, whose origin a redo returns to. The stack read from the
    // entries is so the one the app kept while they were made.
    else if (entry.to === this._head) {
      // Nothing moved.
    } else if (this.buildsOn(this._head, entry.to)) this.undone.push(this._head);
    else if (this.undone.includes(entry.to)) this.undone.length = this.undone.lastIndexOf(entry.to);
    else if (this.buildsOn(entry.to, this._head)) this.undone = [];
    else this.undone.push(this._head);
    this._head = moves ? entry.to : index;
    return record;
  }

  /** The entry a redo moves the head to, or undefined when nothing was undone since the last edit. */
  redoTarget(): number | undefined {
    return this.undone.at(-1);
  }

  /** The entries that redos move the head to, one after the other, until it is at `to`; none where no redo leads there. */
  redosTo(to: number): readonly number[] {
    const at = this.buildsOn(this._head, to) ? -1 : this.undone.lastIndexOf(to);
    return at < 0 ? [] : this.undone.slice(at).reverse();
  }

  /** Whether the entry `index` came after the entry `head` on its own path, or is it. */
  private buildsOn(index: number, head: number): boolean {
    let i = index;
    while (i > head) i = this.entries[i]!.parent;
    return i === head;
  }

  /** How many undos a redo could still take back. */
  get undoneCount(): number {
    return this.undone.length;
  }

  /** The change of several entries that the entry at `index` is part of (EntryMeta.unit). */
  unitAt(index: number): string | undefined {
    return this.entries[index]?.entry.unit;
  }

  /** Entries on the ancestor path root→head, in log order, `head` entries excluded (they are cursor moves). `head`: an
   *  earlier one, for the design as it stood there. */
  path(head = this._head): LogEntry[] {
    const out: LogEntry[] = [];
    let i = head;
    while (i >= 0) {
      const e = this.entries[i]!;
      if (e.entry.kind !== "head") out.push(e);
      // Parents point backwards (append guarantees it); a log built any other way must not hang the replay.
      if (e.parent >= i) throw new RangeError(`log entry ${i} names parent ${e.parent}: a parent comes before its child`);
      i = e.parent;
    }
    return out.reverse();
  }

  /** The change that the entry at `index` is the last of: its first entry (of the whole unit when it is part of one, whose
   *  entries follow each other in the log), and where the head was before it. */
  changeAt(index: number): { readonly first: number; readonly before: number } {
    const unit = this.entries[index]!.entry.unit;
    let first = index;
    while (unit !== undefined && first > 0 && this.entries[first - 1]!.entry.unit === unit) first--;
    const e = this.entries[first]!;
    return { first, before: revertedFrom(e.entry) ?? e.parent };
  }

  /** Where the head was before the change it is on, for undo (`head` entry target). */
  previousOnPath(): number {
    return this._head < 0 ? -1 : this.changeAt(this._head).before;
  }

  /** Where the log stands now. */
  mark(): LogMark {
    return { length: this.entries.length, head: this._head, revision: this._revision, undone: [...this.undone] };
  }

  /** Puts the log back where `mark` found it: the entries appended since are dropped. Only for a change that has not
   *  been published (a batch or an extension step whose later part was refused): entries are otherwise never removed. */
  rollback(mark: LogMark): void {
    for (const e of this.entries.splice(mark.length)) {
      this.byOperation.delete(e.entry.operationId);
      if (e.entry.unit !== undefined && (this.byOperation.get(e.entry.unit)?.index ?? -1) >= mark.length) this.byOperation.delete(e.entry.unit);
    }
    this._head = mark.head;
    this._revision = mark.revision;
    this.undone = [...mark.undone];
  }

  /** Entries appended after `revision`, for the changelog in a Conflict error. */
  since(revision: number): readonly LogEntry[] {
    return this.entries.filter((e) => e.revision > revision);
  }

  /** The design's steps where the log stands, or as they were at the entry `head`. */
  fold(head = this._head): Folded {
    return foldPath(this.path(head));
  }
}

/** The design's steps after the entries of `path`, which begin at the root (DocumentLog.path). */
export function foldPath(path: readonly LogEntry[]): Folded {
  let steps: FoldedStep[] = [];
  const byStep = new Map<string, number>();
  const retracted = new Set<string>();
  const suppressed = new Set<string>();
  let units: DesignUnit = "mm";
  const groups = new Map<string, { name: string; steps: Set<string> }>();
  const labels = new Map<string, string>();
  const views = new Map<string, SavedView>();
  let viewFrame: ViewFrame | null = null;
  const joints = new Map<string, StoredJoint>(), positions = new Map<string, StoredPosition>();
  const resolutions = new Map<string, ResolutionChoice>();
  const resolutionSources = new Map<string, readonly unknown[]>();
  const resolutionMatch = new Map<string, "moved">();
  const requirements: FoldedRequirement[] = [];
  const byRequirement = new Map<string, number>();
  // The generated steps in their places. Also before a step that lists steps is changed or taken out: what stands before
  // it by then stays there, as the steps after it may build on it.
  const place = () => {
    const placed = placeGeneratedSteps(steps, retracted);
    if (placed === steps) return;
    steps = placed;
    steps.forEach((s, i) => byStep.set(s.stepId, i));
  };
  for (const rec of path) {
    const e = rec.entry;
    switch (e.kind) {
      case "op": {
        if (e.command === UNITS_COMMAND) {
          units = DESIGN_UNITS.find((u) => u === e.params["units"]) ?? units;
          break;
        }
        if (e.command === VIEW_FRAME_COMMAND) {
          viewFrame = e.params["reset"] === true ? null : (copy({ front: e.params["front"], top: e.params["top"] }) as unknown as ViewFrame);
          break;
        }
        if (e.command === VIEW_SAVE_COMMAND || e.command === VIEW_DELETE_COMMAND) {
          const { name, camera, targets } = copy(e.params) as { name: string; camera: Record<string, unknown>; targets?: SavedView["targets"] };
          views.delete(name);
          if (e.command === VIEW_SAVE_COMMAND) views.set(name, { name, camera, targets: targets ?? [], revision: rec.revision, intent: e.intent });
          break;
        }
        if (e.command === JOINT_CREATE_COMMAND) {
          for (const j of copy(e.params["joints"]) as unknown as StoredJoint[]) joints.set(j.id, j);
          break;
        }
        if (e.command === JOINT_DELETE_COMMAND) {
          for (const id of e.params["joints"] as string[]) joints.delete(id);
          break;
        }
        if (e.command === POSITION_CAPTURE_COMMAND || e.command === POSITION_DELETE_COMMAND) {
          const p = copy(e.params) as unknown as StoredPosition, key = positionKey(p.component, p.name);
          positions.delete(key);
          if (e.command === POSITION_CAPTURE_COMMAND) positions.set(key, { ...p, revision: rec.revision, intent: e.intent });
          break;
        }
        if (isFoldOp(e.command)) {
          const named = new Set(Array.isArray(e.params["steps"]) ? (e.params["steps"] as unknown[]).filter((x): x is string => typeof x === "string" && byStep.has(x)) : []);
          if (e.command === SUPPRESS_COMMAND) {
            // A step taken out of the design stays out: only one that is suppressed comes back.
            for (const id of named) {
              if (e.params["suppressed"] === true && !retracted.has(id)) retracted.add(id), suppressed.add(id);
              else if (e.params["suppressed"] !== true && suppressed.delete(id)) retracted.delete(id);
            }
          } else if (e.command === CONVERT_BLEND_COMMAND) {
            for (const id of named) steps[byStep.get(id)!] = convertedBlend(steps[byStep.get(id)!]!, e.params["to"], e.at);
          } else if (e.command === RENAME_COMMAND) {
            for (const [step, name] of Object.entries((e.params["names"] ?? {}) as Record<string, unknown>)) if (typeof name === "string" && byStep.has(step)) labels.set(step, name);
          } else if (e.command === GROUP_COMMAND) {
            const { group: to, name } = e.params;
            for (const [id, g] of groups) {
              for (const s of named) g.steps.delete(s);
              if (!g.steps.size && id !== to) groups.delete(id);
            }
            if (typeof to === "string") {
              const g = groups.get(to) ?? { name: to, steps: new Set<string>() };
              if (typeof name === "string") g.name = name;
              for (const s of named) g.steps.add(s);
              if (g.steps.size) groups.set(to, g);
            }
          } else {
            place();
            steps = reordered(steps, named, typeof e.params["before"] === "string" ? e.params["before"] : null);
            steps.forEach((s, i) => byStep.set(s.stepId, i));
          }
          break;
        }
        // A JSON copy: what replay and its results hand out never aliases the log.
        const made: FoldedStep = { stepId: e.stepId, command: e.command, params: copy(e.params), intent: e.intent, ...(e.component !== undefined ? { component: e.component } : {}), ...(e.decided ? { decided: copy(e.decided) } : {}), ...(e.owner !== undefined && e.local !== undefined ? { owner: e.owner, local: e.local } : {}), changedAt: e.at };
        if (e.before !== undefined && byStep.has(e.before)) {
          place();
          steps.splice(byStep.get(e.before)!, 0, made);
          steps.forEach((s, i) => byStep.set(s.stepId, i));
        } else {
          byStep.set(e.stepId, steps.length);
          steps.push(made);
        }
        break;
      }
      case "requirement":
        byRequirement.set(e.stepId, requirements.length);
        requirements.push({ stepId: e.stepId, check: e.check ?? null, params: copy(e.params), intent: e.intent, ...(e.decided ? { decided: copy(e.decided) } : {}) });
        break;
      case "amend": {
        const r = byRequirement.get(e.stepId);
        if (r !== undefined) {
          // The same merge as a step's; an amend's `decided` replaces the requirement's (it carries the makers forward),
          // but for `weakened`: each amend keeps its own loosening, and the requirement gathers them in order.
          const params: Record<string, unknown> = { ...requirements[r]!.params, ...copy(e.params) };
          for (const [k, v] of Object.entries(params)) if (v === null) delete params[k];
          const { decided: was, ...rest } = requirements[r]!;
          const own = Array.isArray(e.decided?.["weakened"]) ? (copy(e.decided["weakened"]) as unknown[]) : [];
          const weakened = [...(Array.isArray(was?.["weakened"]) ? (was["weakened"] as unknown[]) : []), ...own];
          const decided = e.decided ? { ...copy(e.decided), ...(weakened.length ? { weakened } : {}) } : weakened.length ? { weakened } : undefined;
          requirements[r] = { ...rest, params, ...(decided ? { decided } : {}) };
          break;
        }
        if (listsSteps(steps[byStep.get(e.stepId) ?? -1])) place();
        const i = byStep.get(e.stepId);
        if (i !== undefined) {
          // A resolution of a reference the step no longer held when this amend came is history: an amend that picks
          // that reference again picks it anew, on the files the design reads now, and the old rebind does not come
          // back (a linked file's matching rebinds by the reference's key, step A3a).
          for (const key of [...resolutions.keys()]) {
            const ref = key.startsWith(`${e.stepId}:`) ? refOfConflictKey(key, e.stepId) : null;
            // An amend of a blend that named its edges anew (edgePlaces.ts EDGES_NOW) means none of those answered before.
            if (e.decided?.["edges_now"] !== true && (!ref || holdsRef(steps[i]!.params, ref, 0) || holdsDatum(steps[i]!.params, ref))) continue;
            if (!ref) continue;
            resolutions.delete(key);
            resolutionSources.delete(key);
            resolutionMatch.delete(key);
          }
          const { decided, prior, ...s } = steps[i]!;
          // An amend sets keys; a key set to null is removed (an optional param goes back to its default).
          const params: Record<string, unknown> = { ...s.params, ...copy(e.params) };
          for (const [k, v] of Object.entries(params)) if (v === null) delete params[k];
          // A step's decision that holds only the files its references were picked on decides nothing a later amend would
          // keep as `prior`: the earlier prior stays.
          const was = decided && decidesStep(decided) ? decided : prior;
          // An amend that records only those (src/ops/sources.ts) decides nothing else: the step decides again, as after an
          // amend without `decided`.
          const decides = e.decided !== undefined && decidesStep(e.decided);
          // `edges_now` says something of this amend alone: a later one that carries the decision on (a parameter's rename)
          // must not drop the answers given in between.
          const { edges_now: _now, ...own } = e.decided ?? {};
          void _now;
          steps[i] = { ...s, params, amended: true, changedAt: e.at, ...(e.decided ? { decided: copy(own) } : {}), ...(!decides && was ? { prior: was } : {}) };
        }
        break;
      }
      case "retract":
        if (listsSteps(steps[byStep.get(e.stepId) ?? -1])) place();
        retracted.add(e.stepId);
        suppressed.delete(e.stepId);
        break;
      case "resolution": {
        // A log written by hand may carry anything: a choice of another shape leaves the conflict open.
        const choice = isRoleRebind(e.decided) ? e.decided : isResolutionChoice(e.choice) ? e.choice : null;
        if (choice) resolutions.set(e.conflictKey, copy(choice)); // latest on the path wins
        if (choice && Array.isArray(e.sources) && e.sources.length) resolutionSources.set(e.conflictKey, copy(e.sources));
        else if (choice) resolutionSources.delete(e.conflictKey);
        if (choice && e.match === "moved") resolutionMatch.set(e.conflictKey, "moved");
        else if (choice) resolutionMatch.delete(e.conflictKey);
        break;
      }
      case "head":
        break;
    }
  }
  place();
  // What a step made stays when that step alone is taken out of the design: then nothing manages it any more, as the
  // component of a link whose history came in (component.break_link).
  if (retracted.size) steps = steps.map((s) => (s.owner === undefined || !retracted.has(s.owner) || suppressed.has(s.owner) || retracted.has(s.stepId) ? s : free(s)));
  // A step taken out of the design is in no group any more; a suppressed one still is.
  for (const [id, g] of groups) {
    for (const s of g.steps) if (retracted.has(s) && !suppressed.has(s)) g.steps.delete(s);
    if (!g.steps.size) groups.delete(id);
  }
  return { steps, retracted, resolutions, path, ...(labels.size ? { labels } : {}), ...(groups.size ? { groups } : {}), ...(viewFrame ? { viewFrame } : {}), ...(views.size ? { views } : {}), ...(joints.size ? { joints } : {}), ...(positions.size ? { positions } : {}), ...(suppressed.size ? { suppressed } : {}), ...(units !== "mm" ? { units } : {}), ...(resolutionSources.size ? { resolutionSources } : {}), ...(resolutionMatch.size ? { resolutionMatch } : {}), ...(requirements.length ? { requirements } : {}) };
}

/** A fillet as the chamfer of its size along the same edges, a chamfer as the fillet, under the same id; any other step, and
 *  one that is so already, as it is. */
export function convertedBlend(s: FoldedStep, to: unknown, at: string): FoldedStep {
  const as = ({ namedAs: _was, ...made }: FoldedStep): FoldedStep => {
    const first = s.namedAs ?? s.command;
    void _was;
    return first === made.command ? made : { ...made, namedAs: first };
  };
  if (to === "chamfer" && s.command === "solid.fillet") {
    const { type: _type, radius, ...rest } = s.params;
    void _type;
    return as({ ...s, command: "solid.chamfer", params: { ...rest, distance: radius }, amended: true, changedAt: at });
  }
  if (to === "fillet" && s.command === "solid.chamfer") {
    const { corner: _corner, flip: _flip, tangent_chain: _chain, distance, ...rest } = s.params;
    void [_corner, _flip, _chain];
    return as({ ...s, command: "solid.fillet", params: { ...rest, radius: distance }, amended: true, changedAt: at });
  }
  return s;
}

/** What a chamfer says that a fillet has no word for. */
const CHAMFER_ALONE = ["distance2", "angle", "corner", "flip", "tangent_chain"] as const;

/** A step as the command that made it, where it was converted since (`namedAs`): what a log of the design as it stands
 *  writes, with the conversion after it and then `later`, the values only the command it is now takes. A fillet made from a
 *  chamfer and then a full round has no size a chamfer could be written with, so it is written as it is. */
export function firstMade(s: FoldedStep): { readonly step: FoldedStep; readonly converted: boolean; readonly later?: Record<string, unknown> } {
  if (s.namedAs === undefined || (s.command === "solid.fillet" && s.params["radius"] === undefined)) return { step: s, converted: false };
  if (s.command === "solid.fillet") {
    const { type, ...params } = s.params;
    return { step: convertedBlend({ ...s, params }, "chamfer", s.changedAt ?? ""), converted: true, ...(type !== undefined ? { later: { type } } : {}) };
  }
  const own = CHAMFER_ALONE.filter((k) => s.params[k] !== undefined), params = Object.fromEntries(Object.entries(s.params).filter(([k]) => !(own as readonly string[]).includes(k)));
  return { step: convertedBlend({ ...s, params }, "fillet", s.changedAt ?? ""), converted: true, ...(own.length ? { later: Object.fromEntries(own.map((k) => [k, s.params[k]])) } : {}) };
}

/** `s` as a step nothing else made. */
function free(s: FoldedStep): FoldedStep {
  const { owner: _owner, local: _local, ...own } = s;
  void _owner, void _local;
  return own;
}

/** Whether a record holds more than the files a step's references were picked on (`sources`), which are said of a step
 *  that still decides. */
function decidesStep(decided: Decided): boolean {
  return Object.keys(decided).some((k) => k !== "sources");
}

/** A resolution's recorded decision as resolve() writes it: exactly `{rebind: {step, role}}`, with the pick's `placement`
 *  or `edge_place` where it has one. */
function isRoleRebind(c: unknown): c is ResolutionChoice {
  if (c === null || typeof c !== "object") return false;
  const { placement, edge_place: _place, ...choice } = c as { placement?: unknown; edge_place?: unknown };
  void _place;
  return (placement === undefined || placement === null || Array.isArray(placement)) && isResolutionChoice(choice) && "rebind" in choice && typeof choice.rebind.role === "string";
}

/** Exactly `{retract: true}`, or exactly `{rebind: {step, role?, index?}}` with a string role or a non-negative integer index
 *  (neither for an {all} fillet's body): replay reads a choice with a `retract` key as a retract and others by `rebind`. */
function isResolutionChoice(c: unknown): c is ResolutionChoice {
  if (c === null || typeof c !== "object" || Array.isArray(c) || Object.keys(c).length !== 1) return false;
  if ("retract" in c) return (c as { retract?: unknown }).retract === true;
  const r = (c as { rebind?: unknown }).rebind;
  if (r === null || typeof r !== "object" || Array.isArray(r) || Object.keys(r).some((k) => k !== "step" && k !== "role" && k !== "index")) return false;
  const { step, role, index } = r as { step?: unknown; role?: unknown; index?: unknown };
  return typeof step === "string" && (role === undefined || typeof role === "string") && (index === undefined || (Number.isInteger(index) && (index as number) >= 0)) && (role === undefined || index === undefined);
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** ULID-shaped step ids: time-ordered, unique, never reused (design.md "Entity IDs"). */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function mintStepId(now = Date.now(), random: () => number = Math.random): string {
  let t = now;
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  let rand = "";
  for (let i = 0; i < 16; i++) rand += ALPHABET[Math.floor(random() * 32)];
  return time + rand;
}
