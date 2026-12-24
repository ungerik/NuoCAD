// The Interference dialog's logic (ui-egui dialogs_assembly.rs Asm::Interference, at b01cd9515700): Compute runs
// inspect.clearance on the bodies picked (all when none) with the clearance typed and each body's nearest neighbour;
// the result lists the pairs that interfere, those too close, the nearest, those not checked and those intended, and
// the shared volumes show red in the view. A listed pair can be marked intended with why, or a saved one unmarked
// (assembly.intended_contact.add and .remove), and, NuoCAD's own, made a requirement (requirement.clearance) that every
// later change is checked against. Kept apart from the React dialog so the rows and calls are tested without a DOM.

import { MAX_INTENT_CHARS } from "../log/document";
import type { ClearanceResult } from "../ops/commands/inspect.clearance";
import { isUnmet, type RequirementRow, type RequirementVerdict } from "../ops/requirements";
import { askUser } from "./file";
import { useStore, type InterferenceState, type Overlay } from "./store";

/** A mutation's intent built from text the person typed (a requirement's prose may be twice the log's limit on an
 *  intent): cut to fit MAX_INTENT_CHARS, so a long prose never makes the change itself refused. */
export function intentOf(text: string): string {
  return text.length <= MAX_INTENT_CHARS ? text : `${text.slice(0, MAX_INTENT_CHARS - 1)}…`;
}

/** A fresh dialog on `bodies` (the bodies selected when it opened; none: every body). */
export function newInterferenceDialog(bodies: readonly string[]): InterferenceState {
  return { kind: "interference", bodies: [...bodies], clearance: "0", pair: null, reason: "", minimum: "", prose: "" };
}

/** A length typed in mm ("0.5", "0.5 mm"); null when it is not one. */
export function parseMm(text: string): number | null {
  const m = /^\s*(-?\d+(?:\.\d*)?|-?\.\d+)\s*(mm)?\s*$/i.exec(text);
  return m ? Number(m[1]) : null;
}

/** inspect.clearance's params for the dialog's fields, or why there are none (upstream: dialog.clearance_invalid). */
export function interferenceParams(d: InterferenceState): Record<string, unknown> | string {
  const clearance = parseMm(d.clearance);
  if (clearance === null || clearance < 0) return "the clearance must be a length of 0 or more";
  return { clearance, nearest: 1, evidence: true, ...(d.bodies.length ? { bodies: [...d.bodies] } : {}) };
}

/** One row of a results group: the pair (or "body → nearest"), its value, and the text a hover shows. */
export interface ResultRow {
  readonly label: string;
  readonly value: string;
  readonly help: string;
}

export interface ResultGroup {
  readonly key: "near" | "nearest" | "overlaps" | "unchecked" | "intended";
  readonly label: string;
  readonly severity: "warning" | "normal" | "error";
  readonly rows: readonly ResultRow[];
}

const mm = (v: number, power: 1 | 3) => `${Number(v.toFixed(power === 1 ? 3 : 2))} mm${power === 3 ? "³" : ""}`;

/** The result as upstream's dialog lists it (interference_rows): too close, nearest, interferes, not checked, then the
 *  intended pairs with why. */
export function interferenceGroups(r: ClearanceResult): ResultGroup[] {
  const groups: ResultGroup[] = [];
  const pair = (h: { a: string; b: string }) => `${h.a} · ${h.b}`;
  if (r.near.length) groups.push({ key: "near", label: "Too close · Distance", severity: "warning", rows: r.near.map((h) => ({ label: pair(h), value: mm(h.distance_mm, 1), help: mm(h.distance_mm, 1) })) });
  const nearest = Object.entries(r.nearest).flatMap(([body, list]) => (list[0] ? [{ label: `${body} → ${list[0].body}`, value: mm(list[0].distance_mm, 1), help: mm(list[0].distance_mm, 1) }] : []));
  if (nearest.length) groups.push({ key: "nearest", label: "Nearest · Distance", severity: "normal", rows: nearest });
  if (r.overlaps.length) groups.push({ key: "overlaps", label: "Interferes · Volume", severity: "error", rows: r.overlaps.map((h) => ({ label: pair(h), value: mm(h.volume_mm3, 3), help: mm(h.volume_mm3, 3) })) });
  if (r.unchecked.length) groups.push({ key: "unchecked", label: "could not be checked", severity: "warning", rows: r.unchecked.map((h) => ({ label: `${h.a} · ${h.b ?? ""}`, value: "could not be checked", help: h.reason })) });
  if (r.intended?.length) groups.push({ key: "intended", label: "Intended", severity: "normal", rows: r.intended.map((h) => ({ label: pair(h), value: h.reason, help: h.reason })) });
  return groups;
}

/** CSV quoting as upstream's `doc::csv::quoted`: a field with a comma, quote or line break goes in quotes, quotes
 *  doubled. */
function quoted(f: string): string {
  return /[",\r\n]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f;
}

/** The pairs listed as CSV for a spreadsheet (upstream interference_csv, #26225): the overlaps, those too close, the
 *  intended and those not checked, in millimetres. Null when there are none. */
export function interferenceCsv(r: ClearanceResult): string | null {
  const lines = ["result,body_a,body_b,volume_mm3,distance_mm,x_mm,y_mm,z_mm,reason"];
  const n = (v: number | undefined) => (v === undefined ? "" : String(v));
  for (const h of r.overlaps) lines.push(["interferes", h.a, h.b, n(h.volume_mm3), "", n(h.center[0]), n(h.center[1]), n(h.center[2]), ""].map(quoted).join(","));
  for (const h of r.near) lines.push(["too close", h.a, h.b, "", n(h.distance_mm), n(h.from[0]), n(h.from[1]), n(h.from[2]), ""].map(quoted).join(","));
  for (const h of r.intended ?? []) lines.push(["intended", h.a, h.b, n(h.volume_mm3), n(h.distance_mm), "", "", "", h.reason].map(quoted).join(","));
  for (const h of r.unchecked) lines.push(["not checked", h.a, h.b ?? "", "", n(h.distance_mm), "", "", "", h.reason].map(quoted).join(","));
  return lines.length > 1 ? lines.join("\n") + "\n" : null;
}

/** A listed pair as the Pair choice offers it: a clash or near miss can be marked intended; an intended pair carries
 *  why and the saved sides to unmark it by. */
export interface ListedPair {
  readonly a: string;
  readonly b: string;
  readonly label: string;
  readonly intended: { readonly reason: string; readonly saved: { readonly a: string; readonly b: string } | null } | null;
}

/** The most pairs the Pair choice offers (upstream MAX_PAIR_CHOICES). */
export const MAX_PAIR_CHOICES = 200;

/** The pairs the result lists that can be marked intended (overlaps, near) or unmarked (intended), each once, in the
 *  result's order (upstream listed_pairs). */
export function listedPairs(r: ClearanceResult): ListedPair[] {
  const out: ListedPair[] = [];
  const seen = new Set<string>();
  const add = (a: string, b: string, intended: ListedPair["intended"]) => {
    const label = `${a} · ${b}`;
    if (out.length >= MAX_PAIR_CHOICES || seen.has(label)) return;
    seen.add(label);
    out.push({ a, b, label, intended });
  };
  for (const h of r.overlaps) add(h.a, h.b, null);
  for (const h of r.near) add(h.a, h.b, null);
  for (const h of r.intended ?? []) add(h.a, h.b, { reason: h.reason, saved: h.saved ? { a: h.saved.a.body, b: h.saved.b.body } : null });
  return out;
}

/** The pair the dialog has chosen: the one named, else the first. */
export function chosenPair(d: InterferenceState, pairs: readonly ListedPair[]): ListedPair | null {
  return pairs.find((p) => p.label === d.pair) ?? pairs[0] ?? null;
}

/** requirement.clearance's params for the chosen pair (NuoCAD's Make requirement), or what is still missing. The minimum
 *  defaults to the clearance typed. */
export function requirementParams(d: InterferenceState, pair: ListedPair | null): Record<string, unknown> | string {
  if (!pair) return "pick a pair first";
  const min = parseMm(d.minimum.trim() ? d.minimum : d.clearance);
  if (min === null || min < 0) return "the minimum gap must be a length of 0 or more";
  if (!d.prose.trim()) return "say what the requirement is for";
  return { prose: d.prose.trim(), a: pair.a, b: pair.b, min_mm: min };
}

/** What the view draws for a result: each shared volume in red, each near pair's closest points joined. */
export function resultOverlay(r: ClearanceResult, revision: number): Overlay {
  const meshes = [...r.overlaps, ...(r.intended ?? [])].flatMap((h) => (h.evidence_mesh ? [h.evidence_mesh] : []));
  return { revision, meshes, gaps: r.near.map((h) => ({ from: h.from, to: h.to, ok: false })) };
}

/** Runs the dialog's check; answers the result, or why there is none. The overlay is set to the result's. */
export async function runInterference(d: InterferenceState): Promise<{ result: ClearanceResult; revision: number } | { error: string }> {
  const params = interferenceParams(d);
  if (typeof params === "string") return { error: params };
  const s = useStore.getState();
  const r = await s.read("inspect.clearance", params);
  if (!r.ok) return { error: r.error.what.replace(/^inspect\.clearance: /, "") };
  const result = r.value as ClearanceResult;
  const revision = r.revision ?? s.snapshot?.state.revision ?? 0;
  useStore.getState().setOverlay(resultOverlay(result, revision));
  return { result, revision };
}

/** Marks the chosen clash intended with why, or unmarks the chosen intended pair (one undo step each). Answers the
 *  status line's text and whether it is an error. */
export async function markPair(d: InterferenceState, pair: ListedPair): Promise<{ text: string; error: boolean }> {
  const s = useStore.getState();
  if (pair.intended) {
    if (!pair.intended.saved) return { text: "this pair is not saved as intended, so there is nothing to unmark", error: true };
    const r = await s.mutate({ op: "execute", id: "assembly.intended_contact.remove", params: { a: pair.intended.saved.a, b: pair.intended.saved.b } }, intentOf(`${pair.label} is not meant to meet after all`));
    return r.ok ? { text: `Unmarked: ${pair.label}`, error: false } : { text: r.error.what, error: true };
  }
  const reason = d.reason.trim();
  if (!reason) return { text: "say why the pair is meant to meet", error: true };
  const r = await s.mutate({ op: "execute", id: "assembly.intended_contact.add", params: { a: pair.a, b: pair.b, reason } }, intentOf(`${pair.label} is meant to meet: ${reason}`));
  return r.ok ? { text: `Saved as intended: ${pair.label}`, error: false } : { text: r.error.what, error: true };
}

/** Makes the chosen pair a clearance requirement (requirement.clearance). Answers the status line's text. */
export async function makeRequirement(d: InterferenceState, pair: ListedPair | null): Promise<{ text: string; error: boolean }> {
  const params = requirementParams(d, pair);
  if (typeof params === "string") return { text: params, error: true };
  const r = await useStore.getState().mutate({ op: "execute", id: "requirement.clearance", params }, intentOf(`requirement: ${params["prose"] as string}`));
  if (!r.ok) return { text: r.error.what, error: true };
  const v = r.result.requirement;
  return { text: `Requirement made: ${params["prose"] as string} (${v ? statusText(v.status) : "checked on every change"})`, error: v ? v.status !== "pass" : false };
}

/** A requirement's status as the app says it. */
export function statusText(status: RequirementRow["status"]): string {
  return status === "pass" ? "met" : status === "fail" ? "not met" : status === "conflict" ? "names something the design no longer has" : status === "unknown" ? "cannot be checked now" : "not checked (rationale)";
}

/** A requirement's row as its hover reads: status, why, and the margin. */
export function requirementTitle(r: RequirementRow): string {
  const margin = r.margin_mm === null ? "" : ` · margin ${Number(r.margin_mm.toFixed(3))} mm`;
  return `${r.prose}\n${statusText(r.status)}${r.why ? `: ${r.why}` : ""}${margin}`;
}

/** Shows a requirement in the view (its Requirements row clicked): its two bodies lit, the gap between the closest points
 *  (green when it holds, red when not) and, when they overlap, the shared volume in red. */
export async function focusRequirement(step: string): Promise<void> {
  const s = useStore.getState();
  const r = await s.read("requirement.list", {});
  if (!r.ok) return s.say(r.error.what, true);
  const v = (r.value as { requirements: RequirementVerdict[] }).requirements.find((x) => x.step === step);
  if (!v) return;
  const revision = r.revision ?? s.snapshot?.state.revision ?? 0;
  const bodies = [v.a?.body, v.b?.body].filter((b): b is string => typeof b === "string");
  s.select(null);
  for (const body of bodies) useStore.getState().select({ kind: "body", body }, "toggle");
  const gaps = v.from && v.to ? [{ from: v.from, to: v.to, ok: v.status === "pass" }] : [];
  let meshes: Overlay["meshes"] = [];
  if ((v.overlap_mm3 ?? 0) > 0 && bodies.length === 2) {
    const c = await useStore.getState().read("inspect.clearance", { pairs: [bodies], evidence: true });
    if (c.ok) meshes = resultOverlay(c.value as ClearanceResult, revision).meshes;
  }
  useStore.getState().setOverlay({ revision, meshes, gaps });
  useStore.getState().say(`${v.prose}: ${statusText(v.status)}${v.why ? ` (${v.why})` : ""}`, v.status !== "pass" && v.status !== "inert");
}

/** Removes a requirement (its Requirements row's menu): one not met is a weakening, so the person says why first
 *  (the plan's Q2); a cancelled question removes nothing. */
export async function removeRequirement(row: RequirementRow): Promise<void> {
  const s = useStore.getState();
  let weaken: { reason: string } | undefined;
  if (isUnmet(row.status)) {
    const design = s.designs;
    const reason = await askUser(`"${row.prose}" is ${statusText(row.status)}. Removing it weakens the design's limits: say why.`);
    if (reason === null) return;
    if (useStore.getState().designs !== design) return s.say("Remove requirement: another design was opened meanwhile", true);
    if (!reason.trim()) return s.say("Remove requirement: a requirement not met is removed only with why", true);
    weaken = { reason: reason.trim() };
  }
  const r = await s.mutate({ op: "retract", stepId: row.step, ...(weaken ? { weaken } : {}) }, intentOf(`remove the requirement: ${row.prose}`));
  if (r.ok) s.say(`Removed the requirement: ${row.prose}`);
  else s.say(r.error.what, true);
}
