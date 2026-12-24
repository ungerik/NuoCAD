// A sketch.dimension amended: what it records, and which side of its reference the point stands on from then on.
//
// A value alone keeps the step's record with the new value. Anything else is decided afresh, as the typed call decides it,
// and keeps the record when it still measures the same. Either way a distance stays on the side it stands on in the sketch
// now, and only a negative value turns it over (upstream's value edits read the sign from there too). The solver may take a
// point past zero, so the amend is tried on a copy of the design (PilotCadOps.trial) from each place the free side can start
// at (DimensionStart) until one keeps the side, and is refused when none does.

import { canonical } from "../util/json.js";
import type { Decided, FoldedStep } from "../log/document.js";
import type { Vec2 } from "../kernel/types.js";
import { isAngle, isDimension, pointById, type DimensionKind, type SketchConstraint, type SketchModel } from "../sketch/model.js";
import { endsOf, flipsWhenNegative, runBetween } from "../sketch/negativeDimension.js";
import { sketchRefused, type ErrorBase } from "./errors.js";
import { decidedDimensionIsAngle } from "./exprFields.js";
import { applySketchEdit, DIMENSION_STARTS, dimensionReading, madeMiddles, primaryOf, sketchDecision, startFlags, startOf, type DimensionStart, type SketchDecision } from "./sketchops.js";

/** What a trial run comes to (PilotCadOps.trial): the refusal, or what the replay decided and the sketch as it stands then. */
export type Tried = { error: ErrorBase } | { decided: Decided | undefined; model?: SketchModel | undefined };

/** An amend that can land: the params it records and the decision, or undefined for one that decides afresh. */
interface Amended {
  readonly params: Record<string, unknown>;
  readonly decided: Decided | undefined;
}

/** What the design says of the step, and how to try an amend of it. */
interface Amending {
  /** The step's sketch as it stands. */
  readonly now: SketchModel | undefined;
  /** The step's record with the amend's value, when that is all it changes. */
  readonly kept: Decided | undefined;
  /** Whether the step fails now. */
  readonly fails: boolean;
  /** Whether its value is written as an expression. */
  readonly expression: boolean;
  /** Runs the amend on a copy of the design: replaying `decided`, or deciding afresh with the free side at `start`. */
  readonly tryOut: (params: Record<string, unknown>, decided?: Decided, start?: DimensionStart) => Tried;
}

/** What an amend of `step` with the params `sent` records, or why it is refused. */
export function amendDimension(step: FoldedStep, sent: Record<string, unknown>, { now, kept, fails, expression, tryOut }: Amending): Amended | { error: ErrorBase } {
  // At zero a distance shows no side: the sketch it leaves at the size it had does.
  const held = sizeHeld(step, now), sized = held?.atZero ? valueEdited(sketchDecision(step)!, held.size) : null;
  const shown = sized && tryOut(signedAsDecided({ value: held!.size }, { sketch: sized }), { ...step.decided, sketch: sized });
  const before = [now, shown && !("error" in shown) ? shown.model : undefined].filter((m) => m !== undefined);
  // A record that is kept, with the amend's value. Where the solver leaves a point off the side that asks for, the other
  // places it can start from are tried, and it is refused when it ends on the other side from there too.
  const keep = (record: Decided): Amended | { error: ErrorBase } => {
    const recorded = withSideAt(record, held?.size), first = startOf(sketchDecision({ decided: recorded })), value = sent["value"];
    const run = (start: DimensionStart) => {
      const decided = start === first ? recorded : startedFrom(recorded, start), params = signedAsDecided(sent, decided), tried = tryOut(params, decided);
      return "error" in tried ? tried : { ...tried, decided, params };
    };
    const asked = run(first);
    if ("error" in asked) return asked;
    if (typeof value !== "number" || !held || (wayKept(step, sent, before, asked) ?? 1) > 0) return asked;
    for (const start of DIMENSION_STARTS.filter((x) => x !== first)) {
      const tried = run(start);
      if (!("error" in tried) && (wayKept(step, sent, before, tried) ?? 0) > 0) return tried;
    }
    return onOtherSide(step, sent, before, asked) ? { error: otherSideOnly(value < 0) } : asked;
  };
  // A step that fails has nothing to keep: decided afresh the amend may mend it, such as one whose point an earlier step has
  // joined to another since.
  if (kept) {
    const amended = keep(kept);
    if (!("error" in amended) || !fails) return amended;
  }
  // With type auto the text's place says which way it measures, the recorded one as long as it says so either where the
  // points were drawn or where they stand.
  const ways = waysToMeasure(step, sent, now);
  let typed = ways && ways.now === ways.recorded ? { ...sent, type: ways.now } : sent, read = tryOut(typed);
  const drawn = "error" in read ? undefined : wayOf(primaryOf(sketchDecision(read)));
  if (ways?.now && drawn && drawn !== ways.recorded && drawn !== ways.now) read = tryOut((typed = { ...sent, type: ways.now }));
  // Decided afresh it may find no solution where its record still stands: as a reference it says what it measures.
  const measured = "error" in read && sent["driven"] !== true ? tryOut({ ...typed, driven: true }) : read;
  const same = "error" in measured ? null : sameDimension(step, sent, measured.decided, measured !== read);
  if (same) {
    // As the value alone, and refused as it is.
    const amended = keep(same);
    if (!("error" in amended) || !fails) return amended;
  }
  const tryAt = (start: DimensionStart | undefined, params: Record<string, unknown>) => tryOut(params, undefined, start);
  // One that fails holds no point on a side: without a value it is mended on the side it records.
  const start = startOf(sketchDecision(step)), mended = !fails || "value" in sent ? undefined : !("error" in read) && startOfTried(read) === start ? read : tryAt(start, typed);
  const tried = mended && !("error" in mended) ? mended : onKeptSide(step, typed, before, read, tryAt);
  if ("error" in tried) return tried;
  const decided = !("value" in sent) && expression ? withSignLeft(step, tried.decided) : tried.decided;
  // The value it keeps may be one of another kind, such as an angle's for what is a length now.
  const params = signedAsDecided(sent, decided), stood = tryOut(params, decided);
  return "error" in stood ? stood : { params, decided };
}

/**
 * A dimension's decision with another value (mm, or degrees). A negative distance flips (upstream #17503) from the side the
 * point is on now, as upstream's value edits do: the dimension keeps the magnitude, a positive value keeps the side, a
 * negative one turns it over (a flipped step flips back). Null for a negative value of a kind that does not flip. A step
 * saved before 2026-12-24 that was flipped or made a line's middle goes on by the rules of then (SketchDecision.flipAnew):
 * the rules since could put it on the other side.
 */
export function valueEdited(d: SketchDecision, value: number): SketchDecision | null {
  const k = primaryOf(d);
  if (!k || !isDimension(k.kind)) return null;
  const v = isAngle(k.kind) ? (value * Math.PI) / 180 : value;
  if (v < 0 && !flipsWhenNegative(k.kind)) return null;
  const { flip: was, flipAnew, sideAt, ...rest } = d;
  void sideAt;
  const flip = (was === true) !== v < 0;
  const older = was === true || madeMiddles(d.points.map((q) => q.id), d.constraints).length > 0;
  const anew = flipAnew ?? (older ? false : flip ? true : undefined);
  return { ...rest, ...(flip ? { flip: true as const } : {}), ...(anew === undefined ? {} : { flipAnew: anew }), constraints: d.constraints.map((c) => (c === k ? { ...c, kind: { ...c.kind, value: Math.abs(v) } as SketchConstraint["kind"] } : c)) };
}

/**
 * The trial run of a dimension amend that measures something else from now on, on the side the dimension stands on in the
 * sketch `before` it (a negative value turns it over from there; standing). `read` is the trial that took the value's sign
 * from where the step drew its points, as a new dimension does; a step before this one, its own flip or a later step may
 * have turned them since, and the solver may take a point past zero to the other side. So where that ends on the other side
 * it is tried from the other places the free side can start from (`tryAt`), and the first that keeps the side counts. The
 * amend is refused when none does. `read` stays where nothing says the side: a kind without sides, a reference, its ends in
 * one place, or a step that holds nothing (it fails, or a later step took the dimension).
 */
function onKeptSide(step: FoldedStep, params: Record<string, unknown>, before: readonly SketchModel[], read: Tried, tryAt: (start: DimensionStart | undefined, params: Record<string, unknown>) => Tried): Tried {
  const was = primaryOf(sketchDecision(step)), value = "value" in params ? params["value"] : step.params["value"];
  if (!before[0] || !was || was.driven) return read;
  const turned = typeof params["value"] === "number" && params["value"] < 0;
  const along = (t: Tried) => wayKept(step, params, before, t) ?? 0;
  const stands = "error" in read ? undefined : standing(step, read, before);
  if (stands === null) return read;
  if (stands?.was === 0) {
    // Neither side now, nor at another size: the one the step has, when that is at zero too.
    const own = before[0].constraints.find((c) => c.id === was.id)?.kind, d = sketchDecision(step), start = startOf(turned ? { flip: !d?.flip, placed: d?.placed } : d);
    return own && isDimension(own) && own.kind === stands.kind && own.value <= NO_LENGTH && start !== startOfTried(read) ? tryAt(start, params) : read;
  }
  if (stands?.now === 0) {
    // To zero: the side it is on at its present size, unless a later step holds it at zero whatever its size.
    const sized = { ...params, value: stands.was }, first = tryAt(undefined, sized);
    if (!("error" in first) && !standing(step, first, before)?.now) return read;
    const start = startOfTried(onKeptSide(step, sized, before, first, tryAt)), tried = start === startOfTried(read) ? read : tryAt(start, params);
    return "error" in tried || !tried.decided ? tried : { ...tried, decided: withSideAt(tried.decided, stands.was) };
  }
  if (along(read) > 0) return read;
  let past = onOtherSide(step, params, before, read);
  const first = "error" in read ? (typeof value === "number" && value < 0 ? "across" : "drawn") : startOfTried(read);
  for (const start of DIMENSION_STARTS.filter((x) => x !== first)) {
    const tried = tryAt(start, params), way = along(tried);
    if (way > 0) return tried;
    past ||= "error" in read && way < 0;
  }
  return past ? { error: otherSideOnly(turned) } : read;
}

/** The size of the distance a step holds in the sketch `m`, when it is of a kind that has sides: at zero the size it had
 *  before, if its step says it. */
function sizeHeld(step: FoldedStep, m: SketchModel | undefined): { size: number; atZero: boolean } | undefined {
  const d = sketchDecision(step), was = primaryOf(d)?.kind, held = m?.constraints.find((c) => c.id === d?.primary && !c.driven)?.kind;
  if (!d || !was || !held || !flipsWhenNegative(held)) return undefined;
  const size = [held.value, d.sideAt, flipsWhenNegative(was) ? was.value : 0].find((v) => v !== undefined && v > NO_LENGTH);
  return size === undefined ? undefined : { size, atZero: held.value <= NO_LENGTH };
}

/** The decision of a distance at zero with the size it had (SketchDecision.sideAt); any other as it is. */
function withSideAt(decided: Decided, size: number | undefined): Decided {
  const d = sketchDecision({ decided }), k = primaryOf(d);
  return size !== undefined && k && !k.driven && flipsWhenNegative(k.kind) && k.kind.value <= NO_LENGTH ? { ...decided, sketch: { ...d, sideAt: size } } : decided;
}

/** How far a tried dimension amend runs the way it asks for (standing `along`): the way the dimension runs in the sketch
 *  `before` it, or back from there for a negative value. Undefined where nothing says a side. */
function wayKept(step: FoldedStep, params: Record<string, unknown>, before: readonly SketchModel[], tried: Tried): number | undefined {
  const s = "error" in tried ? null : standing(step, tried, before);
  return s && s.was && s.now ? s.along * (typeof params["value"] === "number" && params["value"] < 0 ? -1 : 1) : undefined;
}

/** Whether a tried dimension amend ends on the other side than it asks for (wayKept). Only for one that has a value, and
 *  holds it in the sketch `before` it and still. A straight distance that runs more across the way it ran than back is on
 *  neither side. */
function onOtherSide(step: FoldedStep, params: Record<string, unknown>, before: readonly SketchModel[], tried: Tried): boolean {
  if ("error" in tried) return false;
  const value = "value" in params ? params["value"] : step.params["value"];
  const holds = (m: SketchModel | undefined, d: SketchDecision | undefined) => m?.constraints.some((c) => c.id === d?.primary && !c.driven) ?? false;
  return (value ?? null) !== null && holds(before[0], sketchDecision(step)) && holds(tried.model, sketchDecision(tried)) && (wayKept(step, params, before, tried) ?? 0) < -Math.SQRT1_2;
}

/** The refusal of a dimension amend that holds on the other side only than the one it asks for. */
function otherSideOnly(turned: boolean): ErrorBase {
  return sketchRefused("sketch.dimension", turned ? "the solver finds no place for it on the other side of where it stands now; a positive value keeps the side it is on" : "the solver finds no place for it on the side it stands on now; a negative value takes the other side");
}

/** Where a tried dimension's free side starts from. */
function startOfTried(tried: Tried): DimensionStart {
  return startOf("error" in tried ? undefined : sketchDecision(tried));
}

/** A distance's decision with its free side started from another place. */
function startedFrom(decided: Decided, start: DimensionStart): Decided {
  const { flip, placed, flipAnew, ...sketch } = decided["sketch"] as SketchDecision, to = startFlags(start);
  void flip, void placed;
  const anew = flipAnew ?? (to.flip ? true : undefined);
  return { ...decided, sketch: { ...sketch, ...(to.flip ? { flip: true } : {}), ...(to.placed ? { placed: true } : {}), ...(anew === undefined ? {} : { flipAnew: anew }) } };
}

/** A distance (mm) up to this has no direction to tell a side by. */
const NO_LENGTH = 1e-6;

/** How a tried dimension runs in the sketch it leaves and between the same places `before`, in the first of those sketches
 *  where they are apart: its kind, how far each is, and how far they go the same way (1 the same, -1 turned over, 0 when
 *  one has no length). Null for one without sides, for a reference, and for one whose ends a later step took. */
function standing(step: FoldedStep, { decided, model: m }: { decided: Decided | undefined; model?: SketchModel | undefined }, before: readonly SketchModel[]): { kind: string; was: number; now: number; along: number } | null {
  const d = sketchDecision({ decided }), own = primaryOf(d);
  if (!m || !d || !own || own.driven) return null;
  // Its ends by the names they have by now, if a later step has not taken the dimension.
  const k = m.constraints.find((c) => c.id === own.id) ?? own, ids = isDimension(k.kind) ? endsOf(m, k.kind) : null;
  if (!ids || !ids.every((id) => m.points.some((q) => q.id === id))) return null;
  const made = d.points.map((q) => q.id), last = sketchDecision(step), had = madeMiddles(last?.points.map((q) => q.id) ?? [], last?.constraints ?? []);
  const middles = new Map([...madeMiddles(made, d.constraints), ...madeMiddles(made, m.constraints)].map(({ point, line }) => [point, line]));
  // A middle whose line a later step broke or cut stays where it was. One the amend moves to another line has the id of the
  // old one, and is measured from what is left of its own.
  const loose = madeMiddles(made, d.constraints).flatMap(({ point, line }) => (!madeMiddles([point], m.constraints).length && had.some((h) => h.point === point && h.line === line) ? [point] : []));
  const at = (sketch: SketchModel, id: string): Vec2 => {
    const line = loose.includes(id) ? undefined : m.curves.find((c) => c.id === middles.get(id));
    if (line?.type === "line") return ((a, b): Vec2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])(at(sketch, line.start), at(sketch, line.end));
    // What the run made is where it made it: the id may be one its last run gave to something else.
    return ((made.includes(id) && !loose.includes(id) ? undefined : sketch.points.find((q) => q.id === id)) ?? pointById(m, id)).pos;
  };
  const run = (ends: readonly Vec2[]) => runBetween(k.kind.kind as DimensionKind["kind"], ends), length = (v: Vec2) => (Math.hypot(...v) > NO_LENGTH ? Math.hypot(...v) : 0);
  const runs = before.map((sketch) => run(ids.map((id) => at(sketch, id)))), was = runs.find((v) => length(v) > 0) ?? runs[0]!, now = run(ids.map((id) => pointById(m, id).pos));
  const [l0, l1] = [length(was), length(now)];
  return { kind: k.kind.kind, was: l0, now: l1, along: l0 && l1 ? (was[0] * now[0] + was[1] * now[1]) / (l0 * l1) : 0 };
}

/** The step's params with the amend's: a key sent as null goes. */
function amendedParams(step: FoldedStep, params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries({ ...step.params, ...params }).filter(([, v]) => v !== null));
}

/** The keys that mean false when they are left out. */
const FALSE_WHEN_ABSENT: readonly string[] = ["driven", "scale_sketch", "scale_about_origin"];

/** The keys of a sketch.dimension amend, but its value, that say something else than the step does. */
export function dimensionChanges(step: FoldedStep, params: Record<string, unknown>): string[] {
  const merged = amendedParams(step, params);
  const meaning = (v: unknown, key: string) => canonical(v ?? (FALSE_WHEN_ABSENT.includes(key) ? false : null));
  return Object.keys(params).filter((key) => key !== "value" && (key === "type" || key === "orientation" ? dimensionReading(merged) !== dimensionReading(step.params) : meaning(params[key], key) !== meaning(step.params[key], key)));
}

/** The keys of a dimension that name nothing it measures. */
const NAMES_NOTHING: readonly string[] = ["text_at", "if_redundant"];

/** Which way a dimension measures between two ends, as the type that says so; undefined for a kind that has one way only. */
function wayOf(c: SketchConstraint | undefined): "horizontal" | "vertical" | "distance" | undefined {
  const k = c?.kind;
  switch (k?.kind) {
    case "point_circle_distance": case "circle_distance": return k.axis ?? "distance";
    case "distance_x": return "horizontal";
    case "distance_y": return "vertical";
    case "distance": case "length": return "distance";
    default: return undefined;
  }
}

/**
 * The way a dimension of type auto measures, for an amend that names nothing else to measure, and the one its text's place
 * says in the sketch `m` as it stands (the step reads it where it drew the points). Null for another amend, type or kind.
 */
function waysToMeasure(step: FoldedStep, params: Record<string, unknown>, m: SketchModel | undefined): { recorded: string; now: string | undefined } | null {
  const was = primaryOf(sketchDecision(step)), recorded = wayOf(was), changes = dimensionChanges(step, params);
  const { value: _size, ...at } = amendedParams(step, params);
  if (!was || !recorded || dimensionReading(at) !== "auto" || !changes.every((key) => NAMES_NOTHING.includes(key))) return null;
  if (!changes.includes("text_at")) return { recorded, now: recorded };
  // Two middles read the text's place by a rule of their own, so they stay named.
  const named = at["entities"] as unknown[], middles = named.every((e) => typeof e === "string" && e.startsWith("mid:"));
  const { a, b, point, curve } = was.kind as Partial<Record<"a" | "b" | "point" | "curve", string>>;
  const ends = middles ? named : [a, b, point, curve].filter((id) => id !== undefined);
  try {
    const drawn = structuredClone(m!), edit = applySketchEdit("sketch.dimension", { ...at, entities: ends, driven: true }, drawn);
    return { recorded, now: wayOf(drawn.constraints.find((c) => c.id === edit.constraint)) };
  } catch {
    return { recorded, now: undefined };
  }
}

/** What a dimension's decision measures, without its value and side: its kind, between which points and curves, a line's
 *  middle it made by its line and linked geometry by its source. With `anyReading` both angles two lines make are one. Null
 *  for another decision. */
function measuredBy(d: SketchDecision | undefined, anyReading = false): string | null {
  const kind = primaryOf(d)?.kind;
  if (!d || !kind || !isDimension(kind)) return null;
  const between = "a" in kind && (flipsWhenNegative(kind) || (anyReading && kind.kind === "angle")) ? { kind: kind.kind, between: [kind.a, kind.b].sort() } : { ...kind, value: null };
  const ids = (xs: readonly { readonly id: string }[]) => xs.map((x) => x.id).sort();
  const middles = madeMiddles(ids(d.points), d.constraints).map(({ point, line }) => [point, line]).sort();
  return canonical([between, ids(d.points), ids(d.curves), middles, d.links ?? []]);
}

/**
 * The decision of an amend that, decided afresh as `decided`, still measures what the step recorded: the record with the
 * amend's value and text, as a value edit keeps it, so nothing else moves. Null when it measures something else, is or
 * becomes a reference (unless it was only tried `asReference`), has no value or scales the drawing otherwise.
 */
function sameDimension(step: FoldedStep, params: Record<string, unknown>, decided: Decided | undefined, asReference: boolean): Decided | null {
  const was = sketchDecision(step), now = sketchDecision({ decided }), value = params["value"];
  const k = primaryOf(now), own = primaryOf(was), at: Record<string, unknown> = { ...step.params, ...params }, changes = dimensionChanges(step, params);
  if (!was || !now || !k || !own || k.driven !== asReference || own.driven) return null;
  if (changes.every((key) => NAMES_NOTHING.includes(key))) {
    if (wayOf(k) !== wayOf(own)) return null;
  } else {
    // A value may be nearer to the other angle of the two lines: which one it is stays, unless `reading` says it.
    const anyReading = !changes.includes("reading");
    if (measuredBy(was, anyReading) !== measuredBy(now, anyReading)) return null;
    // A line is measured from its start, as that point is, and is held parallel too, which a reference does not say: naming
    // the one for the other is a change.
    const held = (d: SketchDecision) => canonical(d.constraints.filter((c) => c.kind.kind === "parallel").map((c) => c.kind));
    if (changes.includes("entities") && (asReference || held(was) !== held(now))) return null;
  }
  const scaling = (p: Record<string, unknown>) => (p["scale_sketch"] === true ? [p["scale_about_origin"] === true] : []);
  if ((at["value"] ?? null) === null || canonical(scaling(at)) !== canonical(scaling(step.params))) return null;
  const edited = typeof value === "number" ? valueEdited(was, value) : was;
  if (!edited) return null;
  // An expression left as it is may come to another number by now.
  const size = typeof value === "number" || asReference || isAngle(k.kind as DimensionKind) !== isAngle(own.kind as DimensionKind) ? {} : { value: (k.kind as DimensionKind).value };
  const asAmended = ({ textAt: _was, ...c }: SketchConstraint): SketchConstraint => ({ ...c, kind: { ...c.kind, ...size } as SketchConstraint["kind"], ...(k.textAt ? { textAt: k.textAt } : {}) });
  return { ...decided, sketch: { ...edited, constraints: edited.constraints.map((c) => (c.id === edited.primary ? asAmended(c) : c)) } };
}

/** A sketch.dimension's decision, saying of an angle that its expression keeps its sign (SketchDecision.signedAngle). */
export function withSignedAngle(decided: Decided | undefined): Decided | undefined {
  return decidedDimensionIsAngle(decided) ? { ...decided, sketch: { ...sketchDecision({ decided }), signedAngle: true } } : decided;
}

/** The decision of a dimension amend that leaves its expression, which keeps its sign then (withSignedAngle). The angle of a
 *  step saved before 2026-12-24 that still measures the same goes on standing by the expression's magnitude, or the amend
 *  would turn a line it does not name. */
function withSignLeft(step: FoldedStep, decided: Decided | undefined): Decided | undefined {
  const was = sketchDecision(step), now = sketchDecision({ decided });
  return was && !was.signedAngle && now && measuredBy(was) === measuredBy(now) ? decided : withSignedAngle(decided);
}

/** An amended dimension's params with a value sent signed as the side it was decided on (negative when flipped), so a later
 *  amend of another key, decided afresh from the params, puts the point where this one left it. */
function signedAsDecided(params: Record<string, unknown>, decided: Decided | undefined): Record<string, unknown> {
  const v = params["value"], d = sketchDecision({ decided }), k = primaryOf(d);
  if (typeof v !== "number" || v === 0 || !d || !k || k.driven || !isDimension(k.kind) || isAngle(k.kind)) return params;
  return { ...params, value: d.flip ? -Math.abs(v) : Math.abs(v) };
}
