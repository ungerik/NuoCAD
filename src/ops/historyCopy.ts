// The steps of one design, or of one component, written again for another place: what component.break_link lands of a linked
// design (decision 64 of docs/plans/2026-11-18-extensions-mesh-assemblies.md) and what component.extract puts in a file of
// its own. Each step keeps what it decided when it landed; its step ids, the component it stands in, the placement paths it
// names, its body names and the parameters its values read are what they are there. Nothing is built here: cadops.ts lands
// the steps and compares the bodies. After solidcraft at ca999a7d371d45aae4e5380d6d927442a1d949fd,
// crates/engine/src/cmd/component_extract.rs (MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).

import { ROOT_COMPONENT, type Decided, type FoldedStep } from "../log/document.js";
import { isRecord } from "../util/json.js";
import { STEP_IDS_IN } from "./pastenew.js";

/** What a copied step's names become. */
export interface CopyMap {
  /** Step ids, a component's among them: to its id there, or to "root" for the component that becomes the design. */
  readonly ids: ReadonlyMap<string, string>;
  /** What the design itself becomes: a component's id, or "root" where the design stays one. */
  readonly root: string;
  /** Body names given otherwise. */
  readonly names: ReadonlyMap<string, string>;
  /** The placements of the copied design, and a path through them as it is there. */
  readonly placements: ReadonlySet<string>;
  readonly path: (path: readonly string[]) => readonly string[];
  /** The params of a step with the parameters its expressions read by their names there; null: unchanged. */
  readonly expressions: ((s: FoldedStep) => Record<string, unknown>) | null;
}

/** What a step that says something of bodies and components (a look, a material, a mass, a part property) says of those
 *  `body` and `component` keep: its record with them alone, null where that is nothing, undefined where it says nothing of
 *  others, or is another step. */
export function narrowedSaying(s: FoldedStep, body: (maker: string) => boolean, component: (id: string) => boolean): Record<string, unknown> | null | undefined {
  const d = s.decided as Record<string, unknown> | undefined;
  const of = (v: unknown): boolean | undefined => (v !== null && typeof v === "object" && typeof (v as { maker?: unknown }).maker === "string" ? body((v as { maker: string }).maker) : typeof v === "string" ? component(v) : undefined);
  if (s.command === "component.metadata.set") return component(String(s.params["component"])) ? (d ?? {}) : null;
  if (!d) return undefined;
  if (s.command === "component.physical_override") return component(String(d["component"])) ? d : null;
  if (s.command !== "appearance.assign" && s.command !== "appearance.paste" && s.command !== "material.assign" && s.command !== "body.mass") return undefined;
  const lists = (["bodies", "faces", "components"] as const).filter((k) => Array.isArray(d[k]));
  if (!lists.some((k) => (d[k] as unknown[]).length)) return undefined;
  const out = { ...d };
  for (const k of lists) out[k] = (d[k] as unknown[]).filter((x) => of(x) !== false);
  return lists.some((k) => (out[k] as unknown[]).length) ? out : null;
}

/** The roles the references of `was` have otherwise in `now`, the same value with its references moved, added to `out`. */
export function rolesChanged(was: unknown, now: unknown, out: Map<string, string>): void {
  if (was === null || now === null || typeof was !== "object" || typeof now !== "object") return;
  const a = was as Record<string, unknown>, b = now as Record<string, unknown>;
  if (typeof a["step"] === "string" && typeof a["role"] === "string" && typeof b["role"] === "string") {
    if (a["role"] !== b["role"]) out.set(a["role"], b["role"]);
    return;
  }
  for (const k of Object.keys(a)) rolesChanged(a[k], b[k], out);
}

/** The params that name a component, where "root" is the design. */
const COMPONENT_PARAMS: ReadonlySet<string> = new Set(["component", "components", "parent"]);
/** The params that name bodies. */
export const BODY_PARAMS: ReadonlySet<string> = new Set(["name", "names", "body_names", "targets", "tools", "bodies", "target", "body", "with", "tool", "tool_bodies", "up_to", "a", "b"]);
/** The steps whose `name` is no body's. */
const OWN_NAMES = /^(sketch|construct|component|occurrence|material|appearance|canvas|parameters|section)\./;

/** Every step id in `text`, whole or inside a role, given by `ids`. */
export function mappedIds(text: string, ids: ReadonlyMap<string, string>): string {
  const whole = ids.get(text);
  if (whole !== undefined) return whole;
  // Most ids are ULIDs; a log written by hand may hold others, which a role names between its marks.
  return text
    .split(/([:|/#~@])/)
    .map((t) => ids.get(t) ?? t.replace(STEP_IDS_IN, (x) => ids.get(x) ?? x))
    .join("");
}

/** The steps of `ids` that the roles of the references in `v` name: the faces of a body that was joined or cut go by the
 *  steps that made them (`<box>:+z|<cut>:-x`). A face of a linked design's body (one of `beside`) goes by that body's step
 *  alone, as what follows is a step of the other design. */
export function namedInRoles(v: unknown, ids: ReadonlySet<string>, beside: ReadonlySet<string>, out: Set<string> = new Set()): Set<string> {
  if (v === null || typeof v !== "object") return out;
  const { step, role } = v as { step?: unknown; role?: unknown };
  if (typeof step === "string" && typeof role === "string")
    for (const part of role.split("|")) {
      const tokens = part.split(/[:/#~@()]/), own = tokens.findIndex((t) => beside.has(t));
      for (const t of own < 0 ? tokens : tokens.slice(0, own + 1)) if (ids.has(t)) out.add(t);
    }
  for (const x of Array.isArray(v) ? v : Object.values(v)) namedInRoles(x, ids, beside, out);
  return out;
}

/** The first of `ids` that `v` names anywhere, whole or inside a role. A role of one of `beside`'s bodies says behind its
 *  first step what the linked design calls the face, whose steps may have the very ids of this design: those don't count. */
export function firstNamed(v: unknown, ids: ReadonlySet<string>, beside?: ReadonlySet<string>): string | undefined {
  if (typeof v === "string" && beside && v.includes(":")) {
    const own = v.split("|").filter((part) => !beside.has(part.slice(0, part.indexOf(":"))));
    return own.length ? firstNamed(own.join("|"), ids) : undefined;
  }
  if (typeof v === "string") return ids.has(v) ? v : (v.split(/[:|/#~@]/).find((t) => ids.has(t)) ?? (v.match(STEP_IDS_IN) ?? []).find((t) => ids.has(t)));
  if (v === null || typeof v !== "object") return undefined;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const hit = firstNamed(x, ids, beside);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/** What is kept by step ids: what component.move_features settled for each sketch, and the files a reference stood on
 *  (sources.ts: an import by its step, one in a linked design by `<the body's step>/<the import's there>`). Any other key is a value's name, which a recipe or a log written by hand may call a step too. */
const BY_STEP: ReadonlySet<string | null> = new Set(["sketch_frames", "imports"]);
/** What a sketch's own step calls its curves and points by, which are no bodies of that name. */
const OPERANDS: ReadonlySet<string | null> = new Set(["a", "b"]);

function mapped(v: unknown, m: CopyMap, key: string | null, top: boolean, names: boolean, sketching = false): unknown {
  if (typeof v === "string") {
    if (v === ROOT_COMPONENT && key !== null && COMPONENT_PARAMS.has(key)) return m.root;
    if (names && key !== null && BODY_PARAMS.has(key) && !(sketching && OPERANDS.has(key)) && m.names.has(v)) return m.names.get(v)!;
    return mappedIds(v, m.ids);
  }
  if (Array.isArray(v)) {
    // A reference's `path` names placements; a pipe's or a sweep's own lists curves.
    if (key === "path" && !top && v.length && v.every((p) => typeof p === "string" && m.placements.has(p))) return m.path(v as string[]);
    return v.map((x) => mapped(x, m, key, false, names, sketching));
  }
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [BY_STEP.has(key) ? (m.ids.get(k) ?? k.replace(/^[^/]+/, (head) => m.ids.get(head) ?? head)) : k, mapped(x, m, k, false, names, sketching)]));
}

/** `s`, which stands in `component` of its design, as the copy of it. */
export function copiedStep(s: FoldedStep, component: string, m: CopyMap): { stepId: string; command: string; params: Record<string, unknown>; intent: string; component?: string; decided?: Decided; owner?: string; local?: string } {
  const source = m.expressions ? m.expressions(s) : s.params;
  const bodies = !OWN_NAMES.test(s.command);
  const sketching = s.command.startsWith("sketch.");
  const params = Object.fromEntries(Object.entries(source).map(([k, v]) => [k, mapped(v, m, k, true, bodies || k !== "name", sketching)]));
  const placing = s.command === "component.create" || s.command === "occurrence.copy";
  if (placing) {
    const parent = typeof params["parent"] === "string" ? params["parent"] : m.root;
    if (parent === ROOT_COMPONENT) delete params["parent"];
    else params["parent"] = parent;
  }
  // Where a linked file lies from the folder of the design the step comes from says nothing in another design.
  const link = params["link"];
  if (isRecord(link) && link["relative"] !== undefined) {
    const { relative: _relative, ...rest } = link;
    void _relative;
    params["link"] = rest;
  }
  const into = component === ROOT_COMPONENT ? m.root : (m.ids.get(component) ?? component);
  return {
    stepId: m.ids.get(s.stepId) ?? s.stepId,
    command: s.command,
    params,
    intent: s.intent,
    ...(into !== ROOT_COMPONENT ? { component: into } : {}),
    ...(s.decided ? { decided: mapped(s.decided, m, null, false, false) as Decided } : {}),
    ...(s.owner !== undefined && m.ids.has(s.owner) ? { owner: m.ids.get(s.owner)! } : {}),
    ...(s.owner !== undefined && m.ids.has(s.owner) && s.local !== undefined ? { local: s.local } : {}),
  };
}
