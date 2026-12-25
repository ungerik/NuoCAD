// Two states of a design, or two design files, compared body by body and step by step (inspect.compare_designs).
//
// The rows, the pairing by name and then by similarity, and what a row says are adapted from solidcraft
// crates/engine/src/version_compare.rs at 5961549b18a79fff4998c2c76256fa1725186794 (MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md). NuoCAD's log gives what upstream's files don't (docs/plans/2026-12-25-compare-designs.md):
// - A body is known by the step that made it, so it is paired across a rename, whatever its shape became, and two
//   bodies that happen to have one name are not taken for each other when the history says what became of each.
// - A body a later step used up, or one made from another, says so.
// - The steps only one state has, and those whose parameters differ, are listed, and each changed body names the ones it
//   is built from.
// - Surfaces are compared as inspect.compare does (compareBodies.ts), so both commands agree on what is the same.

import { KernelFailure, type Body, type Measures } from "../kernel/types.js";
import type { Folded, FoldedStep } from "../log/document.js";
import { changedSurface } from "../mesh/changedSurface.js";
import type { DesignState } from "./designState.js";
import { applyParameterCall, EMPTY_TABLE, isParameterCommand, readsOf } from "./parameters.js";
import { extensionSchema } from "./paramops.js";
import { stepReads } from "./exprFields.js";
import type { EvidenceMesh, Replayer, ReplayState } from "./replay.js";
import { commandOf as requirementCommand } from "./requirements.js";
import { makerStep } from "./roles.js";
import { worldBodies, type WorldBody } from "./worldBodies.js";

export type Change = "added" | "removed" | "changed" | "not_compared" | "unchanged";
/** The order rows are listed in, upstream's with `not_compared` after the changed ones. */
const ORDER: readonly Change[] = ["added", "removed", "changed", "not_compared", "unchanged"];

export interface StepSaid {
  readonly step: string;
  readonly command: string;
}

export interface BodyRow {
  /** The body's name; "old → new" for one renamed. */
  readonly body: string;
  readonly change: Change;
  readonly volume_a: number | null;
  readonly volume_b: number | null;
  readonly name_a: string | null;
  readonly name_b: string | null;
  readonly matched_by: "step" | "name" | "shape" | null;
  /** How far apart the two surfaces are at most (mm); null where nothing was measured. */
  readonly deviation_mm: number | null;
  /** Its component stands elsewhere. */
  readonly moved: boolean;
  /** An added body: the bodies it was made from. */
  readonly from: readonly string[];
  /** A removed body: the step that used it up, and the bodies that step made or changed. */
  readonly removed_by: StepSaid | null;
  readonly into: readonly string[];
  /** The steps of `steps` it is built from. */
  readonly steps: readonly string[];
}

export interface Piece {
  readonly side: "a" | "b";
  readonly body: string;
  readonly change: "added" | "removed" | "changed";
  readonly mesh: EvidenceMesh;
}

export interface StepListed extends StepSaid {
  readonly name: string | null;
  readonly intent: string;
}
export interface StepChanged extends StepListed {
  /** The params that differ, each value as JSON text, null where it is absent. */
  readonly params: readonly { readonly key: string; readonly a: string | null; readonly b: string | null }[];
  /** A lost reference of the step was given another face, edge or body. */
  readonly rebound: boolean;
}
export interface StepsCompared {
  readonly added: readonly StepListed[];
  readonly removed: readonly StepListed[];
  readonly changed: readonly StepChanged[];
  readonly unlisted: number;
}

export interface DesignsCompared {
  readonly bodies: readonly BodyRow[];
  /** Null when the two share no step: designs with no common history. */
  readonly steps: StepsCompared | null;
  readonly pieces?: readonly Piece[];
  readonly limited: boolean;
  readonly warnings: readonly string[];
}

export interface CompareDesignsOptions {
  readonly tolerance: number;
  readonly evidence: boolean;
  /** Called between two bodies; throws to stop (the time limit). */
  readonly tick: () => void;
}

type Reader = Pick<Replayer, "placedBody" | "measure" | "compareBodies" | "drawnMesh">;

/** Unmatched A × unmatched B pairs scored for similarity, at most. */
const MAX_PAIRS = 1_000_000;
/** The similarity a renamed pair needs to count as the same body. */
const SIMILAR = 0.5;
/** How closely a body is sampled, as inspect.compare does unless told otherwise. */
const SAMPLING = { spacing: 0.5, maxPoints: 400_000, maxRegions: 1, measure: false, evidence: false } as const;
/** The advice of a comparison that names a param of inspect.compare, which this command does not take. */
const OTHER_PARAMS = / \(give [^)]*`(?:max_points|spacing)`[^)]*\)/g;
/** Steps listed of each kind, steps named for one body, and characters of a param's value. */
const MAX_STEPS = 200;
const MAX_BODY_STEPS = 50;
const MAX_VALUE = 200;

interface Side {
  readonly design: DesignState;
  readonly bodies: readonly WorldBody[];
  /** The steps the design is built from (no retracted or deleted one), requirements included. */
  readonly steps: ReadonlyMap<string, FoldedStep>;
  /** Per step id, the call that made it: a step two logs share was made by one call. */
  readonly calls: ReadonlyMap<string, string>;
}

function sideOf(design: DesignState, replayer: Reader): Side {
  const { folded, state } = design;
  const steps = new Map<string, FoldedStep>();
  const listed = [...folded.steps, ...(folded.requirements ?? []).map((r): FoldedStep => ({ stepId: r.stepId, command: requirementCommand(r.check), params: r.params, intent: r.intent }))];
  for (const s of listed) if (!folded.retracted.has(s.stepId) && !state.deletedSteps.has(s.stepId)) steps.set(s.stepId, s);
  const calls = new Map<string, string>();
  for (const { entry: e } of design.entries) if (e.kind === "op" || e.kind === "requirement") calls.set(e.stepId, e.operationId);
  return { design, bodies: [...worldBodies(state, replayer).values()], steps, calls };
}

const ratio = (x: number, y: number) => {
  const m = Math.max(Math.abs(x), Math.abs(y));
  return m > 0 ? Math.min(Math.abs(x), Math.abs(y)) / m : 1;
};
const diagonal = ({ bbox: { min, max } }: Measures) => Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);

/** How alike two bodies are, 0 to 1, from volume, area, box size and centre. */
function similarity(a: Measures, b: Measures): number {
  const [da, db] = [diagonal(a), diagonal(b)], size = Math.max(da, db);
  const centre = (m: Measures) => m.center_of_mass ?? m.bbox.min.map((x, k) => (x + m.bbox.max[k]!) / 2);
  const [ca, cb] = [centre(a), centre(b)];
  const near = size > 0 ? Math.max(0, 1 - Math.hypot(ca[0]! - cb[0]!, ca[1]! - cb[1]!, ca[2]! - cb[2]!) / size) : 1;
  const s = ratio(a.volume_mm3 ?? 0, b.volume_mm3 ?? 0) * ratio(a.area_mm2, b.area_mm2) * ratio(da, db) * near;
  return Number.isFinite(s) ? s : 0;
}

/** The step that used up the body `maker` made, and the bodies left that it made or changed, or that came of those where
 *  later steps used them up too; null while the body is there or was never built. */
function usedUp({ design: { state } }: Side, maker: string): { by: StepSaid; into: string[] } | null {
  const bodies = [...state.bodies], there = new Set(bodies.map(([, b]) => b.maker));
  const goneBy = (m: string): string | null => {
    const last = there.has(m) ? undefined : state.history.get(m)?.at(-1);
    return last && last.body === null ? last.by : null;
  };
  const by = goneBy(maker);
  if (by === null) return null;
  const reached = new Set([maker]), steps = new Set([by]);
  // Steps join the set while it is gone through: those that used up a body an earlier one made or changed.
  for (const step of steps) {
    for (const [m, events] of state.history) {
      if (reached.has(m) || !events.some((e) => e.by === step && e.body !== null)) continue;
      reached.add(m);
      const next = goneBy(m);
      if (next !== null) steps.add(next);
    }
  }
  const command = state.steps.find((s) => s.stepId === by)?.command ?? "";
  return { by: { step: by, command }, into: bodies.filter(([, b]) => reached.has(b.maker)).map(([name]) => name) };
}

/** The bodies the body `maker` made was made from: the one it is a copy of, and those its step changed or used up. */
function madeFrom(state: ReplayState, maker: string): string[] {
  const out = new Set([...state.history].filter(([m, events]) => m !== maker && events.some((e) => e.by === maker)).map(([m]) => m));
  const copied = state.copied.get(maker);
  if (copied !== undefined) out.add(copied);
  return [...out];
}

/** Whether both designs have the step that made a body of maker `maker`, by one call: a pattern's copies share theirs. */
const sharedMaker = (a: Side, b: Side, maker: string): boolean => {
  const step = makerStep(maker);
  return a.calls.has(step) && a.calls.get(step) === b.calls.get(step);
};

interface Pair {
  readonly a: WorldBody;
  readonly b: WorldBody;
  readonly by: "step" | "name" | "shape";
}

/** Which body of `b` each body of `a` is: the one the same step made, then one of the same name, then a similar one. */
function pairUp(a: Side, b: Side, measured: (body: Body) => Measures | null): { pairs: Pair[]; leftA: WorldBody[]; leftB: WorldBody[]; limited: boolean } {
  const pairs: Pair[] = [];
  const leftA = new Set(a.bodies), leftB = new Set(b.bodies);
  const pair = (x: WorldBody, y: WorldBody, by: Pair["by"]) => {
    pairs.push({ a: x, b: y, by });
    leftA.delete(x);
    leftB.delete(y);
  };
  const shared = (maker: string) => sharedMaker(a, b, maker);
  const byKey = (key: (w: WorldBody) => string | null, by: Pair["by"]) => {
    const there = new Map<string, WorldBody>();
    for (const y of leftB) {
      const k = key(y);
      if (k !== null && !there.has(k)) there.set(k, y);
    }
    for (const x of leftA) {
      const k = key(x), y = k === null ? undefined : there.get(k);
      if (y && leftB.has(y)) pair(x, y, by);
    }
  };
  // The same place of it, then its first place: one put into a component, or its first placement deleted.
  byKey((w) => (shared(w.maker) ? JSON.stringify([w.maker, ...w.path]) : null), "step");
  byKey((w) => (shared(w.maker) && w.name === w.source ? w.maker : null), "step");
  // What the other history says became of a body is not guessed at again: used up, or its step is there and the body
  // stands elsewhere or did not build.
  const known = (w: WorldBody, other: Side) => shared(w.maker) && (other.steps.has(makerStep(w.maker)) || usedUp(other, w.maker) !== null);
  const goneA = new Set([...leftA].filter((w) => known(w, b))), goneB = new Set([...leftB].filter((w) => known(w, a)));
  byKey((w) => (goneA.has(w) || goneB.has(w) ? null : w.name), "name");
  const restA = [...leftA].filter((w) => !goneA.has(w)), restB = [...leftB].filter((w) => !goneB.has(w));
  const limited = restA.length * restB.length > MAX_PAIRS;
  if (!limited) {
    const scored: [score: number, i: number, j: number][] = [];
    for (const [i, x] of restA.entries()) {
      for (const [j, y] of restB.entries()) {
        const [mx, my] = [measured(x.body), measured(y.body)], s = mx && my ? similarity(mx, my) : 0;
        if (s >= SIMILAR) scored.push([s, i, j]);
      }
    }
    scored.sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
    for (const [, i, j] of scored) if (leftA.has(restA[i]!) && leftB.has(restB[j]!)) pair(restA[i]!, restB[j]!, "shape");
  }
  return { pairs, leftA: [...leftA], leftB: [...leftB], limited };
}

const json = (v: unknown): string | null => {
  if (v === undefined) return null;
  const text = JSON.stringify(v);
  return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}…` : text;
};
const listed = (s: FoldedStep): StepListed => ({ step: s.stepId, command: s.command, name: typeof s.params["name"] === "string" ? s.params["name"] : null, intent: s.intent });
const reboundOf = (f: Folded, step: string) => JSON.stringify([...f.resolutions].filter(([key]) => key.startsWith(`${step}:`)));

/** The steps that differ, and the ids of all of them; null when the designs share none. */
function compareSteps(a: Side, b: Side): { said: StepsCompared; ids: ReadonlySet<string> } | null {
  const shared = (id: string) => a.calls.get(id) === b.calls.get(id);
  if (a !== b && a.steps.size && b.steps.size && ![...a.calls].some(([id, call]) => b.calls.get(id) === call)) return null;
  const removed = [...a.steps.values()].filter((s) => !b.steps.has(s.stepId) || !shared(s.stepId));
  const added = [...b.steps.values()].filter((s) => !a.steps.has(s.stepId) || !shared(s.stepId));
  const changed: StepChanged[] = [];
  for (const y of b.steps.values()) {
    const x = a.steps.get(y.stepId);
    if (!x || !shared(y.stepId)) continue;
    const keys = [...new Set([...Object.keys(x.params), ...Object.keys(y.params)])].filter((k) => JSON.stringify(x.params[k]) !== JSON.stringify(y.params[k]));
    const rebound = reboundOf(a.design.folded, y.stepId) !== reboundOf(b.design.folded, y.stepId);
    if (keys.length || rebound) changed.push({ ...listed(y), params: keys.map((key) => ({ key, a: json(x.params[key]), b: json(y.params[key]) })), rebound });
  }
  const over = (n: number) => Math.max(0, n - MAX_STEPS);
  return {
    said: { added: added.slice(0, MAX_STEPS).map(listed), removed: removed.slice(0, MAX_STEPS).map(listed), changed: changed.slice(0, MAX_STEPS), unlisted: over(added.length) + over(removed.length) + over(changed.length) },
    ids: new Set([...added, ...removed].map((s) => s.stepId).concat(changed.map((s) => s.step))),
  };
}

/** The steps that define a parameter: those that gave it, or one its definition reads, the value it has at the end. */
function definersOf(side: Side): (name: string) => ReadonlySet<string> {
  let table = EMPTY_TABLE, by = new Map<string, readonly string[]>();
  for (const s of side.steps.values()) {
    if (!isParameterCommand(s.command)) continue;
    const r = applyParameterCall(s.command, s.params, table, "replay");
    if ("error" in r) continue;
    const oldName = new Map(r.renames.map(([from, to]) => [to, from])), was = new Map(table.params.map((p) => [p.name, p]));
    const next = new Map<string, readonly string[]>();
    for (const p of r.table.params) {
      const name = oldName.get(p.name) ?? p.name, before = was.get(name), steps = by.get(name) ?? [];
      next.set(p.name, before === p || (before && before.name === p.name && before.expression === p.expression && before.unit === p.unit && before.built === p.built) ? steps : [...steps, s.stepId]);
    }
    // A named driven dimension has the value its sketch gives it.
    for (const d of r.table.driven) next.set(d.name, by.get(oldName.get(d.name) ?? d.name) ?? [s.stepId, d.sketch]);
    by = next;
    table = r.table;
  }
  const params = new Map(table.params.map((p) => [p.name, p]));
  return (name) => {
    const names = new Set([name]), out = new Set<string>();
    // Names join the set while it is gone through.
    for (const n of names) {
      for (const step of by.get(n) ?? []) out.add(step);
      const p = params.get(n);
      if (p) for (const read of readsOf(p)) names.add(read);
    }
    return out;
  };
}

/** For each step of a design, the ones it is built from: the steps its params and decisions name, the extension step that
 *  generated it, a sketch's edits, the steps that define the parameters its expressions read, and all that built the
 *  bodies it used up or is a piece of. The other bodies it changed (a cut across two) are not behind it. */
function sourcesOf(side: Side): (step: string) => ReadonlySet<string> {
  const edits = new Map<string, string[]>(), definers = definersOf(side);
  const add = (map: Map<string, string[]>, key: string, step: string) => map.set(key, [...(map.get(key) ?? []), step]);
  const texts = (v: unknown, into: string[]): string[] => {
    if (typeof v === "string") into.push(v);
    else if (Array.isArray(v)) for (const x of v) texts(x, into);
    else if (v !== null && typeof v === "object") for (const x of Object.values(v)) texts(x, into);
    return into;
  };
  for (const s of side.steps.values()) {
    if (s.command.startsWith("sketch.") && typeof s.params["sketch"] === "string") add(edits, s.params["sketch"], s.stepId);
  }
  const others = new Map<string, string[]>(), used = new Map<string, string[]>();
  for (const [maker, events] of side.design.state.history) for (const e of events) if (e.by !== maker) add(e.body === null ? used : others, e.by, maker);
  const known = new Map<string, ReadonlySet<string>>();
  return (step) => {
    const have = known.get(step);
    if (have) return have;
    const out = new Set<string>(edits.get(step) ?? []);
    const s = side.steps.get(step);
    // A pattern's copy is named by the pattern's step and its place.
    for (const text of s ? texts([s.params, s.decided], []).map(makerStep) : []) {
      // A split records its further pieces, which are made from it and not it from them.
      if (side.steps.has(text) && !(s!.command === "solid.split_body" && side.steps.get(text)!.command === "solid.split_piece")) out.add(text);
    }
    if (s?.owner !== undefined) out.add(s.owner);
    if (s) for (const name of stepReads(s.command, s.params, extensionSchema)) for (const d of definers(name)) out.add(d);
    for (const maker of others.get(step) ?? []) out.delete(makerStep(maker));
    for (const maker of used.get(step) ?? []) for (const e of side.design.state.history.get(maker)!) out.add(e.by);
    // A piece of a split: what built the body until it was split.
    if (s?.command === "solid.split_piece") {
      const built = side.design.state.history.get(side.design.state.copied.get(step) ?? "") ?? [];
      for (const e of built.slice(0, built.findIndex((e) => e.by === s.params["split"]) + 1)) out.add(e.by);
    }
    known.set(step, out);
    return out;
  };
}

/** The steps among `ids` a body is built from, in the order of its design's steps; with `placed`, also those that place it
 *  (a component's create or placement step holds where it stands). */
function stepsBehind(side: Side, sources: (step: string) => ReadonlySet<string>, { maker, path }: WorldBody, ids: ReadonlySet<string>, placed: boolean): Set<string> {
  const found = new Set<string>();
  const todo = [maker, ...(side.design.state.history.get(maker) ?? []).map((e) => e.by), ...(placed ? path : [])];
  while (todo.length) {
    const step = todo.pop()!;
    if (found.has(step)) continue;
    found.add(step);
    todo.push(...sources(step));
  }
  return new Set([...side.steps.keys()].filter((s) => found.has(s) && ids.has(s)));
}

export function compareDesigns(designA: DesignState, designB: DesignState, replayer: Reader, o: CompareDesignsOptions): DesignsCompared {
  const [a, b] = [sideOf(designA, replayer), sideOf(designB, replayer)];
  const warnings: string[] = [];
  let limited = false;
  for (const [label, { design }] of [["A", a], ["B", b]] as const) {
    warnings.push(...design.warnings.map((w) => `version ${label}: ${w}`));
    const failed = design.state.steps.filter((s) => (s.status === "failed" || s.status === "conflict") && !s.command.startsWith("requirement."));
    if (failed.length) warnings.push(`version ${label}: features that don't rebuild here, so their bodies are left out: ${failed.slice(0, 20).map((s) => `${s.bodyName ?? s.command} (${s.stepId})`).join(", ")}${failed.length > 20 ? `, and ${failed.length - 20} more` : ""}`);
  }
  const measures = new Map<Body, Measures | null>();
  const measured = (body: Body): Measures | null => {
    let m = measures.get(body);
    if (m === undefined) {
      o.tick();
      try {
        m = replayer.measure(body);
      } catch (e) {
        if (!(e instanceof KernelFailure)) throw e;
        m = null;
      }
      measures.set(body, m);
    }
    return m;
  };
  for (const [label, side] of [["A", a], ["B", b]] as const) for (const w of side.bodies) if (!measured(w.body)) warnings.push(`version ${label}: body "${w.name}" can't be measured`);

  const { pairs, leftA, leftB, limited: tooMany } = pairUp(a, b, measured);
  if (tooMany) (limited = true), warnings.push(`${leftA.length} bodies of version A and ${leftB.length} of version B are unmatched, too many to pair by shape`);
  const steps = compareSteps(a, b);
  const [sourcesA, sourcesB] = [sourcesOf(a), sourcesOf(b)];
  const behind = (x: WorldBody | null, y: WorldBody | null, moved = false): string[] =>
    steps ? [...new Set([...(x ? stepsBehind(a, sourcesA, x, steps.ids, moved) : []), ...(y ? stepsBehind(b, sourcesB, y, steps.ids, moved) : [])])].slice(0, MAX_BODY_STEPS) : [];
  const volume = (w: WorldBody) => measured(w.body)?.volume_mm3 ?? null;
  const pieces: Piece[] = [];
  const rows: BodyRow[] = [];
  const blank = { name_a: null, name_b: null, volume_a: null, volume_b: null, matched_by: null, deviation_mm: null, moved: false, from: [], removed_by: null, into: [], steps: [] } as const;

  /** The pieces of a changed body; a body that cannot be meshed has none, and its row stands. */
  const differing = (x: WorldBody, y: WorldBody, name: string, tolerance: number) => {
    const size = Math.max(...[x, y].map((w) => { const m = measured(w.body); return m ? diagonal(m) : 0; }));
    // The meshes follow the surfaces well within the tolerance they are told apart by.
    const chord = Math.max(tolerance / 8, size * 2e-5), apart = Math.max(tolerance, 4 * chord);
    try {
      const [ma, mb] = [replayer.drawnMesh(x.body, chord), replayer.drawnMesh(y.body, chord)];
      for (const [side, w, own, other] of [["a", x, ma, mb], ["b", y, mb, ma]] as const) {
        const s = changedSurface(own, other, apart, size);
        limited ||= s.limited;
        if (s.indices.length) pieces.push({ side, body: w.name, change: "changed", mesh: { positions: s.positions, indices: s.indices } });
      }
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      warnings.push(`body "${name}": what differs can't be drawn: ${e.detail}`);
    }
  };
  for (const { a: x, b: y, by } of pairs) {
    o.tick();
    const name = x.name === y.name ? y.name : `${x.name} → ${y.name}`;
    const row = { ...blank, body: name, name_a: x.name, name_b: y.name, volume_a: volume(x), volume_b: volume(y), matched_by: by };
    // The two states share the steps it is built from, and its place.
    if (x.body === y.body) {
      rows.push({ ...row, change: "unchanged", deviation_mm: 0 });
      continue;
    }
    const moved = x.world.some((v, k) => Math.abs(v - y.world[k]!) > 1e-9);
    try {
      const c = replayer.compareBodies(x.body, y.body, { ...SAMPLING, tolerance: o.tolerance });
      const [mx, my] = [measured(x.body), measured(y.body)];
      const deviation = Math.max(c.aToB.max, c.bToA.max);
      // Surfaces within the tolerance everywhere cannot enclose volumes further apart than this: something narrower than
      // the samples was missed.
      const volumes = mx?.volume_mm3 != null && my?.volume_mm3 != null && Math.abs(mx.volume_mm3 - my.volume_mm3) > c.tolerance * Math.max(mx.area_mm2, my.area_mm2);
      const differs = c.regions.length > 0 || c.unlisted.only_in_a + c.unlisted.only_in_b > 0 || volumes || (mx && my && mx.closed !== my.closed);
      warnings.push(...c.warnings.map((w) => `body "${name}": ${w.replace(/\{a\}/g, "version A").replace(/\{b\}/g, "version B").replace(OTHER_PARAMS, "")}`));
      rows.push({ ...row, change: differs ? "changed" : "unchanged", deviation_mm: deviation, moved: Boolean(differs) && moved, steps: differs ? behind(x, y, moved) : [] });
      if (differs && o.evidence) differing(x, y, name, c.tolerance);
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      rows.push({ ...row, change: "not_compared", steps: behind(x, y, moved) });
      warnings.push(`body "${name}" can't be compared: ${e.detail.replace(OTHER_PARAMS, "")}`);
    }
  }
  const whole = (side: "a" | "b", w: WorldBody, change: "added" | "removed") => {
    if (!o.evidence) return;
    try {
      const m = measured(w.body), t = replayer.drawnMesh(w.body, Math.max(m ? diagonal(m) * 1e-3 : 0, 1e-3));
      pieces.push({ side, body: w.name, change, mesh: { positions: Array.from(t.positions), indices: Array.from(t.indices) } });
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      warnings.push(`version ${side.toUpperCase()}: body "${w.name}" has nothing to draw`);
    }
  };
  const nameIn = (side: Side, maker: string) => side.bodies.find((w) => w.maker === maker)?.name;
  /** The body of B that a piece of A's split is part of, where B does not have that split. */
  const unsplit = (piece: string): string[] => {
    for (let maker = piece, s = a.steps.get(maker); s?.command === "solid.split_piece" && !b.steps.has(s.params["split"] as string); s = a.steps.get(maker)) {
      const source = a.design.state.copied.get(maker);
      if (source === undefined) break;
      const name = nameIn(b, source);
      if (name !== undefined) return [name];
      maker = source;
    }
    return [];
  };
  const sameStep = (maker: string) => sharedMaker(a, b, maker);
  /** One of several places of a body the other design has too: what places it is why it is there. */
  const elsewhere = (w: WorldBody, other: Side) => sameStep(w.maker) && nameIn(other, w.maker) !== undefined;
  for (const x of leftA) {
    o.tick();
    const gone = sameStep(x.maker) ? usedUp(b, x.maker) : null;
    rows.push({ ...blank, body: x.name, change: "removed", name_a: x.name, volume_a: volume(x), removed_by: gone?.by ?? null, into: gone?.into ?? unsplit(x.maker), steps: behind(x, null, elsewhere(x, b)) });
    whole("a", x, "removed");
  }
  for (const y of leftB) {
    o.tick();
    // Version A had used it up in a later step, so it came out of what that step made; or a step of B made it of others.
    const into = sameStep(y.maker) ? (usedUp(a, y.maker)?.into ?? []) : [];
    const from = into.length ? into : madeFrom(b.design.state, y.maker).flatMap((m) => nameIn(a, m) ?? nameIn(b, m) ?? []);
    rows.push({ ...blank, body: y.name, change: "added", name_b: y.name, volume_b: volume(y), from: [...new Set(from)], steps: behind(null, y, elsewhere(y, a)) });
    whole("b", y, "added");
  }
  rows.sort((p, q) => ORDER.indexOf(p.change) - ORDER.indexOf(q.change) || (p.body < q.body ? -1 : p.body > q.body ? 1 : 0));
  return { bodies: rows, steps: steps?.said ?? null, ...(o.evidence ? { pieces } : {}), limited, warnings };
}
