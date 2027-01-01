// sketch.replace: gives a sketch a copy of another one's contents, and looks at every later feature before it lets that
// stay (rebinding.ts). src/sketch/replace.ts swaps the contents; this names the source, carries the expressions of its
// dimensions along, and refuses a swap that leaves a feature without what it names, or with something else.

import type { FoldedStep } from "../../log/document.js";
import { clipOf, middleOf, type SketchClip } from "../../sketch/replace.js";
import { isAngle, isDimension } from "../../sketch/model.js";
import type { Meta, OpResult } from "../cadops.js";
import { badParams, disabled, fail, ok, type Result } from "../errors.js";
import { sketchOf, sketchesOnPath } from "../registry.js";
import { REPLACE_BREAKING } from "../commands/sketchAgentEdits.js";
import { sketchDecision } from "../sketchops.js";
import { withContext, type AgentHost } from "./host.js";
import { harmOf, impactOf, type Side } from "./impact.js";
import { namedOf, rebindingOf, reboundIn } from "./rebinding.js";

const ID = "sketch.replace";

export interface ReplaceValue { readonly dimension: string; readonly length?: number | string; readonly angle?: number | string }
export interface ReplaceParams {
  readonly sketch?: string;
  readonly from: string;
  readonly map?: readonly { readonly id: string; readonly from: string }[];
  readonly match?: string;
  readonly values?: readonly ReplaceValue[];
  readonly breaking?: "refuse" | "keep";
}

const nameOf = (side: Side, sketch: string): string => sketchesOnPath(side).find((s) => s.id === sketch)?.name ?? `sketch ${sketch}`;

/** The contents of the sketch `from` as it is now, to put into `target`; `ids`: those an earlier run of the step gave. */
export function clipFrom(side: Side, from: unknown, target: string, at: (pointer: string) => { id: string; pointer: string }, ids?: Readonly<Record<string, string>>): Result<SketchClip> {
  const { id, pointer } = at("/from"), sk = typeof from === "string" ? side.state.sketches.get(from) : undefined;
  if (!sk) return fail(badParams(id, pointer, `a sketch of the design, by step id or name (${sketchesOnPath(side).filter((s) => s.id !== target).slice(0, 8).map((s) => s.name ?? s.id).join(", ") || "there is no other"})`, from));
  if (from === target) return fail(badParams(id, pointer, "another sketch than the one to replace", from));
  const clip = clipOf(from as string, nameOf(side, from as string), sk.model);
  if ("error" in clip) return fail(badParams(id, pointer, `a sketch that can be copied: ${clip.error}`, from));
  return ok(ids ? { ...clip, ids } : clip);
}

/** The expressions the driving dimensions of `sketch` follow, by constraint id: as its steps hold them, where they still
 *  come to the value the dimension has. */
function expressionsOf(h: AgentHost, sketch: string): ReplaceValue[] {
  const model = h.now().state.sketches.get(sketch)!.model, stored = h.stored(), texts = new Map<string, string>();
  for (const s of stored.steps) {
    if (s.params["sketch"] !== sketch || stored.retracted.has(s.stepId)) continue;
    const value = s.params["value"];
    const set = (id: unknown, text: unknown) => { if (typeof id === "string") typeof text === "string" ? texts.set(id, text) : texts.delete(id); };
    if (s.command === "sketch.dimension") set(sketchDecision(s)?.primary, value);
    else if (s.command === "sketch.toggle_driven") value !== undefined && set(s.params["constraint"], value);
    else if (s.command === ID) {
      texts.clear();
      const ids = sketchDecision(s)?.replaced?.ids ?? {};
      for (const v of (s.params["values"] ?? []) as ReplaceValue[]) set(ids[v.dimension], v.length ?? v.angle);
    }
  }
  return [...texts].flatMap(([id, text]): ReplaceValue[] => {
    const k = model.constraints.find((c) => c.id === id);
    if (!k || k.driven || !isDimension(k.kind)) return [];
    const angle = isAngle(k.kind), now = angle ? (k.kind.value * 180) / Math.PI : k.kind.value;
    const own = k.scaled !== undefined && k.scaled !== 1 ? `(${text}) * ${k.scaled}` : text;
    const r = h.read("expr.evaluate", { expression: own, kind: angle ? "angle" : "length" }), is = r.ok ? (r.value as { ok: boolean; value?: number }) : null;
    if (!is?.ok || is.value === undefined || Math.abs(Math.abs(is.value) - Math.abs(now)) > 1e-6) return [];
    return [angle ? { dimension: id, angle: own } : { dimension: id, length: own }];
  });
}

/** The values a replacement records: those given, then the source's expressions for the dimensions none was given for. */
const withExpressions = (h: AgentHost, from: string, given: readonly ReplaceValue[]): { values?: ReplaceValue[] } => {
  const has = new Set(given.map((v) => v.dimension)), all = [...given, ...expressionsOf(h, from).filter((v) => !has.has(v.dimension))];
  return all.length ? { values: all } : {};
};

export function replaceSketch(h: AgentHost, p: ReplaceParams, meta: Meta, edit: (params: Record<string, unknown>, meta: Meta) => Result<OpResult>): Result<OpResult> {
  const list = (v: unknown) => v === undefined || (Array.isArray(v) && v.every((x) => x !== null && typeof x === "object"));
  // What has another shape than it should the edit refuses: it reads the expressions first.
  if (p === null || typeof p !== "object" || typeof p.from !== "string" || !list(p.map) || !list(p.values) || (p.breaking !== undefined && !REPLACE_BREAKING.includes(p.breaking))) return edit(p as never, meta);
  const before = h.now(), doc = { ...before, activeComponent: h.activeComponent() };
  const target = sketchOf(doc, p.sketch);
  // No sketch to replace: the edit says so.
  if (target === null) return edit({ ...p }, meta);
  const from = sketchOf(doc, p.from) ?? p.from;
  const clip = clipFrom(before, from, target, (pointer) => ({ id: ID, pointer }));
  if (!clip.ok) return clip;
  const { breaking, ...rest } = p;
  return checked(h, before, target, clip.value, p.map ?? [], breaking ?? "refuse", ID, meta, (next) => edit({ ...rest, from, ...withExpressions(h, from, p.values ?? []) }, next));
}

/** An amend of such a step: the source is read as it is now, and what the amend does not name stays as it was given. */
export function amendReplace(h: AgentHost, step: FoldedStep, p: Record<string, unknown>, meta: Meta, amend: (params: Record<string, unknown>, meta: Meta) => Result<OpResult>): Result<OpResult> {
  const before = h.now(), target = String(step.params["sketch"]), { breaking, ...rest } = p;
  if (breaking !== undefined && breaking !== null && !REPLACE_BREAKING.includes(breaking as never)) return fail(badParams("amend", "/params/breaking", REPLACE_BREAKING.map((x) => `"${x}"`).join(" or "), breaking));
  const from = p["from"] === undefined ? step.params["from"] : typeof p["from"] === "string" ? (sketchOf({ ...before, activeComponent: h.activeComponent() }, p["from"]) ?? p["from"]) : p["from"];
  const clip = clipFrom(before, from, target, (pointer) => ({ id: "amend", pointer: `/params${pointer}` }));
  if (!clip.ok) return clip;
  const stored = h.stored().steps.find((s) => s.stepId === step.stepId)?.params ?? step.params, other = from !== step.params["from"];
  // Another source has other dimensions and other curves: what was said of the first one's is of no use.
  const held = (key: "values" | "map") => (key in rest ? rest[key] : other ? undefined : stored[key]) ?? [];
  // A value of a wrong shape is the amend's own refusal to word.
  const given = Array.isArray(held("values")) && (held("values") as unknown[]).every((v) => v !== null && typeof v === "object") ? (held("values") as ReplaceValue[]) : null;
  const has = new Set(clip.value.model.constraints.map((k) => k.id)), kept = given && !("values" in rest) ? given.filter((v) => has.has(v.dimension)) : given;
  const values = kept ? { values: null, ...withExpressions(h, from as string, kept) } : {};
  const map = Array.isArray(held("map")) ? (held("map") as { id: string; from: string }[]) : [];
  return checked(h, before, target, clip.value, map, (breaking as "refuse" | "keep" | undefined) ?? "refuse", "amend", meta, (next) => amend({ ...rest, ...(p["from"] === undefined ? {} : { from }), ...values, ...(other && !("map" in rest) ? { map: null } : {}) }, next));
}

/** The design as it is once the sketch being edited is finished: what was built from it stays as it was until then. Only for
 *  a sketch that was opened again; the finish is tried and taken back. */
function onceFinished(h: AgentHost, target: string, meta: Meta): Side {
  const now = h.now();
  if (now.state.openSketch !== target || !now.folded.steps.some((s) => s.command === "sketch.edit" && s.params["sketch"] === target && !now.folded.retracted.has(s.stepId))) return now;
  let then = now;
  h.unit(meta, (next) => {
    const r = h.execute("sketch.finish", {}, next());
    if (r.ok) then = h.now();
    return fail(disabled(ID, "only a look at the finished sketch", "sketch.finish"));
  });
  return then;
}

/** Runs the change and looks at what it did to the features after the sketch; it goes back where it is refused. */
function checked(h: AgentHost, started: Side, target: string, clip: SketchClip, map: readonly { readonly id: string }[], breaking: "refuse" | "keep", id: string, meta: Meta, run: (meta: Meta) => Result<OpResult>): Result<OpResult> {
  return h.unit(meta, (next) => {
    const before = h.now().state.openSketch === target ? onceFinished(h, target, next()) : started;
    const r = run(next());
    if (!r.ok) return r;
    const now = onceFinished(h, target, next()), impact = impactOf(before, now, h.replayer());
    const references = rebindingOf(before, now, target, new Set(map.map((m) => m.id)), h.replayer());
    if (breaking === "refuse" && (harmOf(impact) || reboundIn(references))) {
      const said = [
        ...references.changed.filter((c) => c.change !== "moved").map((c) => `${c.feature} ${c.change === "lost" ? "would lose" : "would get something else for"} ${c.reference}`),
        ...impact.features.breaking.map((b) => `${b.name} would fail (${b.error})`), ...impact.features.other_steps_breaking.map((s) => `${s.command} ${s.step} would fail (${s.error})`),
        ...impact.joints.flatMap((j) => (j.after === "open" || j.after === "broken" ? [`joint ${j.name} would be ${j.after}`] : [])), ...impact.requirements.filter((q) => q.after && q.after !== "pass" && q.after !== "inert" && q.after !== q.before).map((q) => `requirement ${q.step} would be ${q.after}`),
      ];
      const unmatched = unmatchedOf(before, now, target, clip, r.value as unknown as { ids?: Record<string, string> });
      const some = [...new Set(said)], words = `${some.slice(0, 4).join("; ")}${some.length > 4 ? ` and ${some.length - 4} more` : ""}`;
      return fail(withContext(badParams(id, id === "amend" ? "/params/breaking" : "/breaking", `"keep" to land it all the same, or \`map\` must say which curve of ${clip.name} stands for which of this sketch's: ${words}`, breaking), { references, impact, unmatched }));
    }
    return ok({ ...r.value, operationId: meta.operationId, references, impact } as unknown as OpResult);
  });
}

/** The curves and points later features name that nothing stands for, each with the source's of its kind that are nearest. */
function unmatchedOf(before: Side, after: Side, target: string, clip: SketchClip, answer: { readonly ids?: Readonly<Record<string, string>> }) {
  const old = before.state.sketches.get(target)!.model, now = after.state.sketches.get(target)?.model;
  const left = new Set([...(now?.curves ?? []), ...(now?.points ?? [])].map((x) => x.id)), ids = answer.ids ?? {};
  const kept = new Set([...old.curves, ...old.points].map((x) => x.id));
  const wasAt = new Map(old.points.map((p) => [p.id, p.pos])), isAt = new Map(clip.model.points.map((p) => [p.id, p.pos]));
  // A curve of the source that stands for an old one already is taken.
  const free = (id: string) => ids[id] === undefined || !kept.has(ids[id]!);
  return [...namedOf(before, target)].filter(([id]) => !left.has(id)).slice(0, 20).map(([id, steps]) => {
    const c = old.curves.find((x) => x.id === id), at = c ? middleOf(c, wasAt) : wasAt.get(id)!;
    const pool = c ? clip.model.curves.filter((x) => x.type === c.type && free(x.id)).map((x) => ({ from: x.id, at: middleOf(x, isAt) })) : clip.model.points.filter((x) => x.id !== "origin" && free(x.id)).map((x) => ({ from: x.id, at: x.pos }));
    const near = pool.map((x) => ({ from: x.from, at: [x.at[0], x.at[1]], distance_mm: Math.sqrt((x.at[0] - at[0]) ** 2 + (x.at[1] - at[1]) ** 2) })).sort((a, b) => a.distance_mm - b.distance_mm).slice(0, 5);
    return { id, type: c?.type ?? "point", at: [at[0], at[1]], used_by: steps.slice(0, 20), candidates: near };
  });
}
