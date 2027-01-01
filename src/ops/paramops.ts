// What cadops.ts needs around the design's parameters (parameters.ts) that reads the log: who reads a name (upstream
// ParamUser over features and dimensions), the replies of the parameters.* commands (upstream
// crates/engine/src/schema/parameters.rs at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT;
// see NOTICE and ATTRIBUTION.md), and the refusal a call gets.
//
// Step P1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md ("Parameters").

import type { Folded } from "../log/document.js";
import type { ErrorBase } from "./errors.js";
import { clip } from "./errors.js";
import { fieldsReading, type SchemaOf } from "./exprFields.js";
import { REGISTRY } from "./commands/index.js";
import type { ObjectSchema } from "./schema.js";
import { findParam, isParameterCommand, isText, reported, type Applied, type Evaluated, type ParamGroup, type ParamTable, type ParamUser } from "./parameters.js";
import { roundReported, valueInUnit } from "./expr.js";
import { sessionRetracted, type ReplayState } from "./replay.js";

/** A registry command's params schema when an extension builds its steps: its values may hold expressions. */
export const extensionSchema: SchemaOf = (command) => {
  const d = REGISTRY.get(command);
  return d?.build ? (d.params as ObjectSchema<unknown>) : undefined;
};

/** The steps on the path whose values read `name` (upstream's feature and dimension users), as the log stores them.
 *  A suppressed step reads them too. `gone`: the steps replay left retracted though the log does not retract them itself (the edits of a deleted sketch or
 *  of a cancelled Edit Sketch session, the steps of a deleted component), which read nothing in the design. */
export function stepUsers(folded: Folded, name: string, sketchName: (id: string) => string, gone?: ReadonlySet<string>): ParamUser[] {
  const out: ParamUser[] = [];
  for (const s of folded.steps) {
    if ((folded.retracted.has(s.stepId) && !folded.suppressed?.has(s.stepId)) || gone?.has(s.stepId) || isParameterCommand(s.command)) continue;
    const fields = fieldsReading(s.command, s.params, name, extensionSchema);
    if (!fields.length) continue;
    if (s.command === "sketch.dimension" || s.command === "sketch.toggle_driven") {
      const sketch = String(s.params["sketch"] ?? "");
      const d = s.decided?.["sketch"] as { primary?: unknown } | undefined;
      const constraint = s.command === "sketch.toggle_driven" ? String(s.params["constraint"] ?? "") : typeof d?.primary === "string" ? d.primary : s.stepId;
      out.push({ type: "dimension", feature: sketch, name: sketchName(sketch), constraint });
      continue;
    }
    const label = typeof s.params["name"] === "string" ? s.params["name"] : `${s.command} ${s.stepId}`;
    for (const input of fields) out.push({ type: "feature", feature: s.stepId, name: label, input });
  }
  return out;
}

/** The steps a replay left retracted (stepUsers' `gone`), without those only left out because they or their sketch are
 *  suppressed: these read their parameters again when they come back. */
export function retractedSteps(state: Pick<ReplayState, "steps" | "deletedSteps">, folded: Folded): Set<string> {
  const off = new Set(state.steps.filter((s) => s.status === "retracted").map((s) => s.stepId)), asleep = folded.suppressed;
  if (asleep) for (const s of folded.steps) if (!state.deletedSteps.has(s.stepId) && (asleep.has(s.stepId) || (typeof s.params["sketch"] === "string" && asleep.has(s.params["sketch"]) && !folded.retracted.has(s.stepId) && !sessionRetracted(folded, s)))) off.delete(s.stepId);
  return off;
}

/** A parameters.* refusal in upstream's words: the call changed nothing. `whole`: a reason not to cut (Outcome). */
export function parameterRefused(id: string, reason: string, whole = false): ErrorBase {
  const said = whole ? reason : clip(reason);
  return { code: "BadParams", what: `${id}: ${said}`, recovery: "change the request (parameters.list shows the parameters); nothing was changed", sideEffects: "none", context: { id, reason: said } };
}

/** A step a parameter change left failing (upstream FailedFeature). */
export interface FailedFeature {
  readonly feature: string;
  readonly error: string;
}

/** A step whose warning a parameter change gave, changed or ended (upstream WarnedFeature): the warning now, null when the
 *  change ended it. */
export interface WarnedFeature {
  readonly feature: string;
  readonly warning: string | null;
}

/** The fields a parameters.* reply adds to the op result (upstream's reply structs; the shapes per command are in
 *  parameterReply). `changed_values` is upstream's batch `changed`, renamed: every result's `changed` is the change
 *  report. */
export interface ParameterReply {
  readonly from?: string;
  readonly to?: string;
  readonly references_updated?: number;
  readonly unit?: string | null;
  readonly value?: number | null;
  readonly display_value?: number | null;
  readonly text?: string;
  readonly expression?: string;
  readonly renamed?: { readonly from: string; readonly to: string; readonly references_updated: number };
  readonly changed_through?: string;
  readonly switched?: readonly never[];
  readonly recomputed?: number;
  readonly restored?: number;
  readonly errors?: readonly FailedFeature[];
  /** Upstream's `warnings` of the reply, renamed: every op result's `warnings` is a list of texts. */
  readonly step_warnings?: readonly WarnedFeature[];
  readonly changed_values?: Readonly<Record<string, number | null>>;
  readonly comment?: string;
  readonly favorite?: boolean;
  readonly order?: readonly string[];
  readonly group?: number | { readonly id: number; readonly name: string; readonly parent?: number; readonly namespace: boolean } | null;
  readonly unassigned?: number;
  readonly constraint?: string;
  readonly imported?: readonly string[];
  /** A value box's definitions (`width = 80`): the parameters the call made before the step that reads them. */
  readonly defined?: readonly string[];
  /** The extension steps a parameter change rebuilt, because their values came to other numbers. */
  readonly regenerated?: readonly string[];
}

/** What changed in the design's steps: how many steps' values came to other numbers, the steps that built before and
 *  fail now, and those whose warning is another one now. */
export interface Rebuilt {
  readonly recomputed: number;
  readonly errors: readonly FailedFeature[];
  readonly warned: readonly WarnedFeature[];
}

function groupReply(g: ParamGroup): { id: number; name: string; parent?: number; namespace: boolean } {
  return { id: g.id, name: g.name, ...(g.parent !== undefined ? { parent: g.parent } : {}), namespace: g.namespace === true };
}

/** The reply fields of a parameters.* call that landed (upstream's per-command reply). */
export function parameterReply(id: string, params: Readonly<Record<string, unknown>>, applied: Applied, table: ParamTable, ev: Evaluated, rebuilt: Rebuilt, referencesUpdated: number): ParameterReply {
  const one = (name: string) => {
    const p = findParam(table, name);
    const v = ev.values.get(name);
    if (p && isText(p)) return { unit: p.unit, text: ev.texts.get(name) ?? "", value: null };
    return { unit: p?.unit ?? null, value: reported(v), display_value: v ? roundReported(p ? valueInUnit(v, p.unit) : v.value) : null };
  };
  const rename = applied.renames[0];
  switch (id) {
    case "parameters.add":
      return { ...one(applied.name!) };
    case "parameters.rename":
      return { from: rename?.[0] ?? String(params["name"]), to: rename?.[1] ?? String(params["new_name"]), references_updated: referencesUpdated };
    case "parameters.delete":
      return {};
    case "parameters.change": {
      if (applied.deleted !== undefined) return {};
      const base = { switched: [] as never[], recomputed: rebuilt.recomputed, restored: 0, errors: rebuilt.errors, ...(rebuilt.warned.length ? { step_warnings: rebuilt.warned } : {}) };
      if (applied.changed !== undefined) return { ...base, changed_values: Object.fromEntries(applied.changed.map((n) => [n, reported(ev.values.get(n))])) };
      const name = applied.name!;
      const p = findParam(table, name);
      return {
        ...base,
        ...(rename ? { renamed: { from: rename[0], to: rename[1], references_updated: referencesUpdated } } : {}),
        ...(applied.changedThrough ? { changed_through: applied.changedThrough } : {}),
        ...(p ? (isText(p) ? { text: ev.texts.get(name) ?? "" } : { expression: p.expression }) : {}),
        value: reported(ev.values.get(name)),
        display_value: one(name).display_value ?? null,
      };
    }
    case "parameters.comment":
      return { comment: typeof params["comment"] === "string" ? params["comment"] : "" };
    case "parameters.favorite":
      return { favorite: table.favorites.includes(applied.name!) };
    case "parameters.move":
      return { order: table.params.map((p) => p.name) };
    case "parameters.group.create":
    case "parameters.group.rename":
      return applied.group ? { group: groupReply(applied.group) } : {};
    case "parameters.group.delete":
      return { group: params["group"] as number, unassigned: applied.unassigned ?? 0 };
    case "parameters.group.assign":
      return { group: (params["group"] ?? null) as number | null };
    case "parameters.name_driven":
      return { constraint: String(params["constraint"]) };
    case "parameters.import":
      return { imported: applied.imported ?? [], errors: rebuilt.errors };
    default:
      return {};
  }
}
