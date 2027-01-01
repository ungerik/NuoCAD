// Requirements in construction (docs/plans/2026-12-16-clearance-requirements.md, NuoCAD's own) and intended contacts
// (upstream assembly.intended_contact.*, #32248, at b01cd9515700fedc2f2bc2051b472dc93859d65e; behaviour re-implemented
// from reading, see ATTRIBUTION.md).
//
// A requirement is an entry of its own (`kind: "requirement"`, the plan's Q1): its stepId lets amend, retract, undo and
// redo work on it as on a step, fold() keeps it apart from the steps, and it builds no geometry. An intended contact is an
// op step of upstream's command, as design properties are (metadata.ts), with no row in the timeline. Each binds its
// bodies by the steps that made them (`decided: {a, b}`), so a rename keeps it (references survive renames; upstream keys
// a side by name and follows renames). Neither ever fails on replay: what has no timeline row must not block an export.
//
// A requirement is evaluated after every replay against the end of the path (evaluateRequirements): pass, fail, conflict
// (a body it names is gone, or a face), unknown (it could not be measured, or a step did not build, so the design is not
// what the log says) or inert (prose only). Never a pass on missing evidence.
//
// Where NuoCAD differs from the plan's first sketch (the plan says so):
// - The contact declaration is upstream's assembly.intended_contact.add, not a `requirement.contact`: upstream shipped
//   the same idea, and its names and shapes win (prefer upstream), with sides bound by step.
// - A conflict is mended by amending the requirement (new bodies or faces) or retracting it; no `resolution` rebinds it.
// - No `suspect` yet: a face that moved is measured where it is.

import { makerStep } from "./roles.js";
import { KernelFailure, type Vec3 } from "../kernel/types.js";
import type { ErrorBase } from "./errors.js";
import type { Folded, FoldedStep, RequirementCheck } from "../log/document.js";
import { GAP_CONTACT_MM, measureGap, measurePair, sliverVolume, type Along, type GapReads, type PairSide } from "./clearance.js";
import { isAppearanceStep } from "./appearance.js";
import { isMaterialStep } from "./materials.js";
import { isMetadataCommand } from "./metadata.js";
import { isParameterCommand } from "./parameters.js";
import type { Replayer, ReplayState } from "./replay.js";
import { sameCopy, worldBodies, worldState, type WorldBody } from "./worldBodies.js";
import { isSectionStep } from "./section.js";
import { isContactCommand, type FaceRef, type RequirementCommand } from "./requirement-params.js";
import { entityRefsIn, recordedPicked, recordedSources, refKey, sourceText, staleSource } from "./sources.js";

/** The command that makes a requirement with this check (requirement.rationale: none). */
export function commandOf(check: string | null | undefined): RequirementCommand {
  return check === "clearance" ? "requirement.clearance" : check === "no_overlap" ? "requirement.no_overlap" : "requirement.rationale";
}

/** The check a requirement command records (none for requirement.rationale). */
export function checkOf(command: RequirementCommand): RequirementCheck | undefined {
  return command === "requirement.clearance" ? "clearance" : command === "requirement.no_overlap" ? "no_overlap" : undefined;
}

/** A pair saved as touching or overlapping by design: its sides by the steps that made the bodies. */
export interface IntendedContact {
  /** The assembly.intended_contact.add step that saved it (the last one, when saved again). */
  readonly step: string;
  readonly a: string;
  readonly b: string;
  /** The names the sides were saved with: a side whose body is gone is still named, so it can be removed. */
  readonly a_name: string;
  readonly b_name: string;
  readonly reason: string;
}

const samePair = (c: { a: string; b: string }, a: string, b: string) => (c.a === a && c.b === b) || (c.a === b && c.b === a);

/** The makers a contact step recorded, or, in a log written without them, the bodies its names give now. */
function makersOf(step: FoldedStep, makerOfName: (name: string) => string | undefined): { a: string; b: string } | null {
  const d = step.decided as { a?: unknown; b?: unknown } | undefined;
  if (typeof d?.a === "string" && typeof d.b === "string") return { a: d.a, b: d.b };
  const a = makerOfName(String(step.params["a"])), b = makerOfName(String(step.params["b"]));
  return a && b ? { a, b } : null;
}

/** An intended-contact step on replay: add (a pair saved again takes the new reason, upstream's `replaced`) or remove. */
export function applyContactStep(step: FoldedStep, contacts: IntendedContact[], makerOfName: (name: string) => string | undefined): void {
  const m = makersOf(step, makerOfName);
  if (!m) return;
  const at = contacts.findIndex((c) => samePair(c, m.a, m.b));
  if (step.command === "assembly.intended_contact.remove") {
    if (at >= 0) contacts.splice(at, 1);
    return;
  }
  const saved: IntendedContact = { step: step.stepId, a: m.a, b: m.b, a_name: String(step.params["a"]), b_name: String(step.params["b"]), reason: String(step.params["reason"]).trim() };
  if (at >= 0) contacts[at] = { ...saved, a: contacts[at]!.a, b: contacts[at]!.b, a_name: contacts[at]!.a_name, b_name: contacts[at]!.b_name };
  else contacts.push(saved);
}

/** The body a maker made, by its name now; null when the design no longer has it. */
export function nameOfMaker(state: Pick<ReplayState, "bodies">, maker: string): string | null {
  for (const [name, b] of state.bodies) if (b.maker === maker) return name;
  return null;
}

/** The reason a saved contact gives the pair of bodies `a` and `b` (by name), and the contact; null: none. */
export function declaredContact(state: Pick<ReplayState, "bodies" | "contacts">, a: string, b: string): IntendedContact | null {
  const ma = state.bodies.get(a)?.maker, mb = state.bodies.get(b)?.maker;
  if (!ma || !mb) return null;
  return state.contacts.find((c) => samePair(c, ma, mb)) ?? null;
}

/** A saved intended contact as upstream lists it (IntendedContactInfo): each side by its body's name now (the name it was
 *  saved with when the body is gone) and whether the design still has it. */
export interface ContactInfo {
  readonly a: { readonly body: string; readonly name: string; readonly found: boolean };
  readonly b: { readonly body: string; readonly name: string; readonly found: boolean };
  readonly reason: string;
}

/** A contact as upstream's list shows it, from the state that holds it. */
export function contactInfo(state: Pick<ReplayState, "bodies">, c: IntendedContact): ContactInfo {
  const side = (maker: string, saved: string) => {
    const now = nameOfMaker(state, maker);
    return { body: now ?? saved, name: now ?? saved, found: now !== null };
  };
  return { a: side(c.a, c.a_name), b: side(c.b, c.b_name), reason: c.reason };
}

export type RequirementStatus = "pass" | "fail" | "conflict" | "unknown" | "inert";

export interface RequirementOperand {
  /** The step that made the body. */
  readonly maker: string;
  /** Its name now; null when the design no longer has it. */
  readonly body: string | null;
}

/** A requirement as the last replay found it. */
export interface RequirementVerdict {
  readonly step: string;
  readonly command: string;
  readonly prose: string;
  readonly source: string | null;
  readonly status: RequirementStatus;
  /** Why it is not a pass, in a sentence; null for a pass or inert. */
  readonly why: string | null;
  readonly a: RequirementOperand | null;
  readonly b: RequirementOperand | null;
  /** What the verdict covers: the limits as folded. */
  readonly min_mm: number | null;
  readonly max_mm: number | null;
  readonly allowances_mm: number;
  readonly measured: "shortest_3d" | "along" | null;
  readonly along: Vec3 | null;
  /** The gap as built, the gap after the allowances, and how far the worst gap is above the minimum (negative: short). */
  readonly nominal_mm: number | null;
  readonly worst_mm: number | null;
  readonly margin_mm: number | null;
  readonly shortest_mm: number | null;
  readonly overlap_mm3: number | null;
  readonly from: Vec3 | null;
  readonly to: Vec3 | null;
  readonly a_side: PairSide | null;
  readonly b_side: PairSide | null;
  /** A face or body that is gone: the roles its step exposes now. */
  readonly candidates?: readonly string[];
}

/** A requirement as get_state lists it and an export's evidence record keeps it: what the verdict covers (the limits as
 *  folded, the measured kind) and what it found. */
export interface RequirementRow {
  readonly step: string;
  readonly command: string;
  readonly prose: string;
  readonly status: RequirementStatus;
  readonly why: string | null;
  readonly a: string | null;
  readonly b: string | null;
  readonly min_mm: number | null;
  readonly max_mm: number | null;
  readonly allowances_mm: number;
  readonly measured: "shortest_3d" | "along" | null;
  readonly nominal_mm: number | null;
  readonly worst_mm: number | null;
  readonly margin_mm: number | null;
}

export function requirementRow(v: RequirementVerdict): RequirementRow {
  return { step: v.step, command: v.command, prose: v.prose, status: v.status, why: v.why, a: v.a?.body ?? null, b: v.b?.body ?? null, min_mm: v.min_mm, max_mm: v.max_mm, allowances_mm: v.allowances_mm, measured: v.measured, nominal_mm: v.nominal_mm, worst_mm: v.worst_mm, margin_mm: v.margin_mm };
}

/** Whether a status is one an export warns about. */
export const isUnmet = (status: RequirementStatus): status is "fail" | "conflict" | "unknown" => status === "fail" || status === "conflict" || status === "unknown";

/** How many requirements stand in each status. */
export function requirementCounts(list: readonly RequirementVerdict[]): Record<RequirementStatus, number> {
  const counts: Record<RequirementStatus, number> = { pass: 0, fail: 0, conflict: 0, unknown: 0, inert: 0 };
  for (const v of list) counts[v.status]++;
  return counts;
}

/** A requirement an export warns about: one that fails, conflicts or is unknown. */
export interface UnmetRequirement {
  readonly step: string;
  readonly prose: string;
  readonly status: "fail" | "conflict" | "unknown";
  readonly why: string;
  readonly margin_mm: number | null;
}

/** The requirements an export warns about (the plan's Q3, revised 2026-12-18): pass and inert never warn. */
export function unmetRequirements(list: readonly RequirementVerdict[]): UnmetRequirement[] {
  return list.filter((v): v is RequirementVerdict & { status: UnmetRequirement["status"] } => v.status === "fail" || v.status === "conflict" || v.status === "unknown").map((v) => ({ step: v.step, prose: v.prose, status: v.status, why: v.why ?? "", margin_mm: v.margin_mm }));
}

/**
 * The export warning (the plan's Q3, revised 2026-12-18: warn and ask, never refuse for good): with a requirement that
 * fails, conflicts or is unknown and no `proceed: true`, nothing is written and the answer lists them, so the caller can
 * ask its user and repeat the call with `proceed: true`. Null when the export may go ahead. `exportGateError` (dxfops.ts)
 * still refuses while a step does not build, before this.
 */
export function requirementsGate(id: string, list: readonly RequirementVerdict[], proceed: boolean): ErrorBase | null {
  const unmet = unmetRequirements(list);
  if (!unmet.length || proceed) return null;
  const n = unmet.length;
  const shown = unmet.slice(0, 10).map((u) => `${u.step} ${u.status} (${u.prose}: ${u.why})`).join("; ") + (n > 10 ? `; and ${n - 10} more` : "");
  return {
    code: "Disabled",
    what: `${id} is not available: requirements_not_met: ${n === 1 ? "1 requirement is" : `${n} requirements are`} not met: ${shown}`,
    fix: "ask the user whether to export anyway; if so, repeat the same call with proceed: true (the export's record then names the requirements it went out with unmet)",
    recovery: "nothing was written; fix the design, or repeat with proceed: true once the user agrees",
    sideEffects: "none",
    context: { id, reason: "requirements_not_met", requirements: unmet, satisfiedBy: "proceed: true" },
  };
}

/** The limits a pass is allowed to miss by (design.md §Units). */
export const LIMIT_EPS_MM = 1e-6;

const EMPTY = { min_mm: null, max_mm: null, allowances_mm: 0, measured: null, along: null, nominal_mm: null, worst_mm: null, margin_mm: null, shortest_mm: null, overlap_mm3: null, from: null, to: null, a_side: null, b_side: null } as const;

/** What tells a body and its place from others, also after the kernel started again: read without the kernel, as a body is
 *  measured when it is built. */
const standing = (rp: Pick<GapReads, "measure">, w: Pick<WorldBody, "own" | "world">) => [rp.measure(w.own), w.world];

/** The bodies as the world shows them, for the requirements; null when the kernel fails on placing one. */
function placedFor(state: Omit<ReplayState, "requirements">, folded: Folded, rp: Pick<Replayer, "placedBody">): ReturnType<typeof worldBodies> | null {
  if (!folded.requirements?.length) return new Map();
  try {
    return worldBodies(state, rp);
  } catch (e) {
    if (!(e instanceof KernelFailure)) throw e;
    return null;
  }
}

/** Each requirement step on the path, evaluated against the design `state` leaves. */
export function evaluateRequirements(state: Omit<ReplayState, "requirements">, folded: Folded, rp: GapReads & Pick<Replayer, "placedBody" | "crashes" | "linkedSources">): RequirementVerdict[] {
  const out: RequirementVerdict[] = [];
  const status = new Map(state.steps.map((s) => [s.stepId, s]));
  // A step that did not build leaves the design other than the log says: nothing measured on it is evidence.
  // Steps that build no geometry (intended contacts, design properties, looks, materials, saved sections) leave the design as the log says when they fail.
  const broken = state.steps.find((s) => s.status !== "ok" && s.status !== "retracted" && !isContactCommand(s.command) && !isMetadataCommand(s.command) && !isParameterCommand(s.command) && !isAppearanceStep(s.command) && !isMaterialStep(s.command) && !isSectionStep(s.command));
  const onPath = new Set(folded.steps.filter((s) => !folded.retracted.has(s.stepId)).map((s) => s.stepId));
  const steps = new Map(folded.steps.map((s) => [s.stepId, s]));
  // The bodies where the world shows them: a moved part is measured where it stands.
  const placed = placedFor(state, folded, rp);
  const world = placed ? worldState(state, rp, placed) : state;
  for (const req of folded.requirements ?? []) {
    if (folded.retracted.has(req.stepId)) continue;
    const step = { stepId: req.stepId, command: commandOf(req.check), params: req.params, decided: req.decided };
    const p = step.params;
    const base = { step: step.stepId, command: step.command, prose: String(p["prose"] ?? ""), source: typeof p["source"] === "string" ? p["source"] : null };
    if (step.command === "requirement.rationale") {
      out.push({ ...base, ...EMPTY, status: "inert", why: null, a: null, b: null });
      continue;
    }
    const d = step.decided as { a?: unknown; b?: unknown } | undefined;
    const makerOf = (k: "a" | "b") => (typeof d?.[k] === "string" ? (d[k] as string) : (state.bodies.get(String(p[k]))?.maker ?? null));
    const operand = (k: "a" | "b"): RequirementOperand | null => {
      const m = makerOf(k);
      return m === null ? null : { maker: m, body: nameOfMaker(state, m) };
    };
    const a = operand("a"), b = operand("b");
    const limits = step.command === "requirement.clearance" ? { min_mm: Number(p["min_mm"]), max_mm: typeof p["max_mm"] === "number" ? p["max_mm"] : null, allowances_mm: allowanceSum(p["allowances"]) } : { min_mm: 0, max_mm: null, allowances_mm: 0 };
    const verdict = (v: Partial<RequirementVerdict> & { status: RequirementStatus; why: string | null }): RequirementVerdict => ({ ...base, ...EMPTY, ...limits, a, b, ...v });
    // A side gone: its maker is off the path, consumed by a boolean, or never built.
    const gone = (k: "a" | "b", o: RequirementOperand | null): RequirementVerdict | null => {
      if (o === null) return verdict({ status: "conflict", why: `${k}: no body named ${JSON.stringify(p[k])}` });
      if (o.body !== null) return null;
      const by = state.consumedBy.get(o.maker), made = makerStep(o.maker);
      if (by) return verdict({ status: "conflict", why: `${k}: step ${by} consumed the body step ${made} made (a Combine or a cut): amend the requirement to name the body now, or retract it` });
      if (!onPath.has(made)) return verdict({ status: "conflict", why: `${k}: step ${made}, which made the body, is no longer in the design: amend the requirement to name another body, or retract it` });
      const st = status.get(made);
      if (st && st.status !== "ok") return verdict({ status: "unknown", why: `${k}: step ${made}, which makes the body, did not build (${st.status})` });
      return verdict({ status: "conflict", why: `${k}: the body step ${made} made is gone` });
    };
    const lost = gone("a", a) ?? gone("b", b);
    if (lost) {
      out.push(lost);
      continue;
    }
    // A face picked on a file its import no longer reads names whatever face holds its role now: measuring it would
    // check another face than the one meant (decision 55). An update of the link moves the faces it matched.
    const stale = staleSource(recordedSources(req), { step: (id) => steps.get(id), inner: (id) => rp.linkedSources(steps.get(id)) });
    if (stale) {
      const same = (r: { step: string; role?: string; index?: number }) => r.step === stale.ref.step && r.role === stale.ref.role && r.index === stale.ref.index;
      const side = (["a_faces", "b_faces", "along"] as const).find((k) => entityRefsIn(p[k]).some(same)) ?? "a_faces";
      out.push(verdict({ status: "conflict", why: `${side}: face ${stale.ref.role ?? stale.ref.index} of step ${stale.ref.step} was picked on ${sourceText(stale.was)}, and the import now reads ${sourceText(stale.now)}: amend the requirement to pick the face again` }));
      continue;
    }
    if (!placed) {
      out.push(verdict({ status: "unknown", why: "OpenCascade could not put the bodies where their components stand" }));
      continue;
    }
    // Between every place of a and every place of b (step A1: a component placed twice holds its bodies twice), within
    // one copy of a component that holds both (sameCopy): the requirement holds when it holds for each pair, and the
    // verdict is the worst pair's.
    const measure = (an: string, bn: string): RequirementVerdict => {
      // Of these two bodies where they stand: with others, or elsewhere, it is measured again.
      const own = () => `requirement ${JSON.stringify([step.stepId, step.command, p, ...[an, bn].map((n) => standing(rp, placed.get(n)!))])}`;
      return rp.crashes.knows(own) ? verdict({ status: "unknown", why: "OpenCascade crashes on measuring it, so NuoCAD no longer does: change the bodies or amend the requirement to have it measured again" }) : rp.crashes.during(own, () => measured(an, bn));
    };
    const measured = (an: string, bn: string): RequirementVerdict => {
      let v: RequirementVerdict;
      if (step.command === "requirement.no_overlap") {
        let pair;
        try {
          const A = world.bodies.get(an)!.body, B = world.bodies.get(bn)!.body;
          // Touching is allowed: a shared sliver below sliverVolume is the boolean's noise at the contact, not an overlap.
          pair = measurePair(rp, A, B, sliverVolume(rp, A, B), GAP_CONTACT_MM);
        } catch (e) {
          if (!(e instanceof KernelFailure)) throw e;
          pair = { overlap: null, distance: null, unchecked: `the pair could not be measured: ${e.detail}` };
        }
        if (pair.unchecked) v = verdict({ status: "unknown", why: pair.unchecked });
        else if (pair.overlap && pair.distance === null) v = verdict({ status: "fail", why: `${an} and ${bn} overlap by ${round(pair.overlap.volume_mm3)} mm³`, overlap_mm3: pair.overlap.volume_mm3, shortest_mm: 0, from: pair.overlap.center as Vec3, to: pair.overlap.center as Vec3 });
        else {
          const dist = pair.distance?.distance ?? 0;
          v = verdict({ status: "pass", why: null, measured: "shortest_3d", nominal_mm: dist, worst_mm: dist, margin_mm: dist, shortest_mm: dist, from: pair.distance?.from ?? null, to: pair.distance?.to ?? null });
        }
      } else {
        const picked = recordedPicked(req), meant = (f: FaceRef) => ({ step: f.step, role: f.role, picked: picked.get(refKey(f))?.among ?? null });
        const operand = (name: string, k: string) => (Array.isArray(p[k]) ? { name, faces: (p[k] as FaceRef[]).map(meant) } : { name });
        const way = p["along"] === undefined || p["along"] === null ? undefined : (p["along"] as Along);
        const along = typeof way === "object" && "normal" in way ? { normal: meant(way.normal) } : way;
        let m;
        try {
          m = measureGap(world as ReplayState, rp, operand(an, "a_faces"), operand(bn, "b_faces"), along);
        } catch (e) {
          if (!(e instanceof KernelFailure)) throw e;
          m = null;
        }
        const seen = m ? { measured: m.measured, along: m.along, shortest_mm: m.shortest_mm, overlap_mm3: m.overlap_mm3, from: m.from, to: m.to, a_side: m.a_side, b_side: m.b_side } : {};
        if (!m) v = verdict({ status: "unknown", why: "the gap could not be measured" });
        else if (m.lost) v = verdict({ ...seen, status: "conflict", why: `${m.lost.side === "along" ? "along" : m.lost.side + "_faces"}: face ${m.lost.ref.role} of step ${m.lost.ref.step} ${m.lost.error}`, candidates: m.lost.candidates });
        else if (m.unknown) v = verdict({ ...seen, status: "unknown", why: m.unknown });
        else if (m.overlap_mm3 !== null) v = verdict({ ...seen, status: "fail", why: `${an} and ${bn} overlap by ${round(m.overlap_mm3)} mm³: no gap at all` });
        else if (m.nominal_mm === null) v = verdict({ ...seen, status: "unknown", why: "no gap was measured" });
        else {
          const worst = m.nominal_mm - limits.allowances_mm;
          const margin = worst - limits.min_mm;
          const measured = { ...seen, nominal_mm: m.nominal_mm, worst_mm: worst, margin_mm: margin };
          if (margin < -LIMIT_EPS_MM) v = verdict({ ...measured, status: "fail", why: `the worst gap is ${round(worst)} mm, ${round(-margin)} mm short of ${limits.min_mm} mm` });
          else if (limits.max_mm !== null && m.nominal_mm > limits.max_mm + LIMIT_EPS_MM) v = verdict({ ...measured, status: "fail", why: `the gap is ${round(m.nominal_mm)} mm, ${round(m.nominal_mm - limits.max_mm)} mm over the ${limits.max_mm} mm the fit allows` });
          else v = verdict({ ...measured, status: "pass", why: null });
        }
      }
      return v;
    };
    const placesOf = (n: string) => [...placed.values()].filter((w) => w.source === n);
    const pairs = placesOf(a!.body!).flatMap((x) => placesOf(b!.body!).filter((y) => y.name !== x.name && sameCopy(state.occurrences, x.path, y.path)).map((y) => [x.name, y.name] as const));
    let v = pairs.length ? worstVerdict(pairs.map(([x, y]) => measure(x, y))) : measure(a!.body!, b!.body!);
    if (broken && (v.status === "pass" || v.status === "fail")) v = { ...v, status: "unknown", why: `step ${broken.stepId} (${broken.command}) did not build, so the design is not what the log describes${v.why ? `; as built: ${v.why}` : ""}` };
    out.push(v);
  }
  return out;
}

const RANK: Readonly<Record<string, number>> = { fail: 0, conflict: 1, unknown: 2, pass: 3 };

/** The worst of a requirement's verdicts over pairs of places: a fail before a conflict, an unknown and a pass, and
 *  among equals the smallest margin. */
function worstVerdict(vs: readonly RequirementVerdict[]): RequirementVerdict {
  const margin = (v: RequirementVerdict) => v.margin_mm ?? (v.overlap_mm3 !== null ? -v.overlap_mm3 : Infinity);
  return vs.reduce((w, v) => ((RANK[v.status] ?? 2) < (RANK[w.status] ?? 2) || ((RANK[v.status] ?? 2) === (RANK[w.status] ?? 2) && margin(v) < margin(w)) ? v : w));
}

function round(x: number): number {
  return Math.round(x * 1e4) / 1e4;
}

export function allowanceSum(v: unknown): number {
  return Array.isArray(v) ? v.reduce((s: number, x) => s + (typeof (x as { mm?: unknown })?.mm === "number" ? (x as { mm: number }).mm : 0), 0) : 0;
}

const canon = (v: unknown) => JSON.stringify(v ?? null);

/**
 * What an amend loosens in a requirement, in words; null when it loosens nothing (docs/plans/2026-12-16-clearance-
 * requirements.md, "Limits are not weakened silently"). Loosening: a lower minimum, a higher or dropped maximum,
 * smaller allowances, other bodies (but in place of a body the design no longer has) or faces, faces named where the whole body was measured, a direction where the
 * shortest gap was measured or another direction; with a maximum, also dropped faces or a dropped direction (the gap can
 * only shrink under it). A tighter limit and new prose or source loosen nothing.
 */
export function loosens(command: string, before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>, beforeMakers: { a?: unknown; b?: unknown } | undefined, afterMakers: { a?: unknown; b?: unknown } | undefined, gone: (maker: string) => boolean = () => false): string | null {
  const why: string[] = [];
  if (command === "requirement.clearance" || command === "requirement.no_overlap") {
    // Naming the body now in place of one the design no longer has mends a conflict; moving off a body it has loosens.
    const moved = (k: "a" | "b") => canon(beforeMakers?.[k]) !== canon(afterMakers?.[k]) && !(typeof beforeMakers?.[k] === "string" && gone(beforeMakers[k] as string));
    if (moved("a") || moved("b")) why.push("other bodies");
  }
  if (command === "requirement.clearance") {
    const n = (v: unknown) => (typeof v === "number" ? v : null);
    if (n(after["min_mm"])! < n(before["min_mm"])!) why.push(`min_mm ${before["min_mm"]} → ${after["min_mm"]}`);
    const maxB = n(before["max_mm"]), maxA = n(after["max_mm"]);
    if (maxB !== null && (maxA === null || maxA > maxB)) why.push(`max_mm ${maxB} → ${maxA ?? "none"}`);
    if (allowanceSum(after["allowances"]) < allowanceSum(before["allowances"])) why.push(`allowances ${allowanceSum(before["allowances"])} → ${allowanceSum(after["allowances"])} mm`);
    for (const k of ["a_faces", "b_faces"]) {
      if (after[k] != null && canon(after[k]) !== canon(before[k])) why.push(`${k} narrowed or changed`);
      // The whole body is never farther than some of its faces: dropped faces can only bring a gap under max_mm.
      else if (after[k] == null && before[k] != null && maxA !== null) why.push(`${k} dropped under max_mm ${maxA}`);
    }
    if (after["along"] != null && canon(after["along"]) !== canon(before["along"])) why.push(before["along"] == null ? "a direction instead of the shortest gap" : "another direction");
    // The shortest gap is never longer than one along a direction: dropping it can only bring a gap under max_mm.
    else if (after["along"] == null && before["along"] != null && maxA !== null) why.push(`the shortest gap instead of a direction under max_mm ${maxA}`);
  }
  return why.length ? why.join(", ") : null;
}
