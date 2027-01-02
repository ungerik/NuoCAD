// Component tree model, resolution and parameter validation (docs/plans/2026-11-18-extensions-mesh-assemblies.md,
// "Components (C1)", upstream solidcraft crates/doc/src/document.rs, crates/doc/src/component_removal.rs,
// crates/engine/src/cmd/component.rs, component_move_features.rs and component_transfer.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// A component is a definition built in its own frame; its placements are occurrences (occurrences.ts, step A1);
// cross-component references are A2; linked designs are A3. A component's id is the stepId of the `component.create` entry that made
// it; the design itself is `"root"`, left out of `op` entries in the log so logs written before C1 read as all-root.

import type { Frame } from "../kernel/types.js";
import { IDENTITY_FRAME } from "../geom/frame.js";
import { MAX_ID_CHARS, ROOT_COMPONENT } from "../log/document.js";
import { clip, preview, type ErrorBase } from "./errors.js";
import { columnMajorProblem, MAX_PLACEMENT_DEPTH, rigidPlacement } from "../geom/placement.js";
import { mirrorSpecOf, placedBomType } from "./occurrences.js";
import { BOM_QUANTITY, BOM_TYPES } from "./metadata.js";
import { amount, COMPONENT_METADATA_KEYS, componentMetadataParamsError } from "./partprops.js";

export { ROOT_COMPONENT };

/** Default name of the root component (the design itself), matching upstream `Document::new("Untitled")`. */
export const DEFAULT_ROOT_NAME = "Untitled";
/** Maximum components in a design (upstream `document.rs:8899`). */
export const MAX_COMPONENTS = 10_000;
/** Maximum component nesting depth (upstream `component.rs:655`). */
export const MAX_COMPONENT_DEPTH = MAX_PLACEMENT_DEPTH;
/** Maximum component name length after trimming (upstream `component.rs:883`). */
export const MAX_COMPONENT_NAME = 128;
/** Maximum features or bodies in one move/from_bodies call (upstream `component_move_features.rs:23`, `component_transfer.rs:39`). */
export const MAX_MOVE_ITEMS = 1000;

/** A created (non-root) component in the design tree. */
export interface ComponentState {
  readonly id: string;
  name: string;
  readonly parent: string;
  readonly frame: Frame;
  /** Its part properties (partprops.ts): part number, description, revision, material, finish, bom_type, bom_quantity,
   *  virtual and other tools' keys, as the steps on the path leave them, keys sorted. */
  metadata: Record<string, unknown>;
  /** Its free properties, `{name: text}`, sorted. */
  properties: Record<string, string>;
}

/** Public view of a component in `State` and snapshots. */
export interface ComponentView {
  readonly id: string;
  readonly name: string;
  readonly parent: string;
  /** Its part properties (step L5), when it has any. */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** Its free properties, when it has any. */
  readonly properties?: Readonly<Record<string, string>>;
}

/** A component as `State` and snapshots show it: its part properties and free properties only when it has any, so a
 *  state without them reads as before L5. */
export function componentView(c: Readonly<ComponentState>): ComponentView {
  return {
    id: c.id,
    name: c.name,
    parent: c.parent,
    ...(Object.keys(c.metadata).length ? { metadata: structuredClone(c.metadata) } : {}),
    ...(Object.keys(c.properties).length ? { properties: { ...c.properties } } : {}),
  };
}

/** The mutating component commands C1 ports, with the keys each accepts. */
export const COMPONENT_KEYS = {
  "component.create": ["name", "parent", "parent_path", "activate", "grounded", "bom_quantity", "virtual", "transform", "mirror", "bom_type"],
  "component.activate": ["component", "occurrence", "path"],
  "component.activate.parent": [],
  "component.rename": ["component", "name"],
  "component.delete": ["component"],
  "component.from_bodies": ["bodies"],
  "component.move_features": ["features", "component", "keep_coordinates", "to_parts"],
  "component.move_bodies": ["bodies", "component", "component_path", "from_path"],
  "component.metadata.set": COMPONENT_METADATA_KEYS,
} as const;
export type ComponentCommand = keyof typeof COMPONENT_KEYS;

export function isComponentCommand(id: string): id is ComponentCommand {
  return Object.hasOwn(COMPONENT_KEYS, id);
}

/** Component commands that replay executes as log entries (activate and from_bodies do not land as ops of their own). */
export type LoggedComponentCommand = "component.create" | "component.rename" | "component.delete" | "component.move_features" | "component.move_bodies" | "component.metadata.set";

const LOGGED: ReadonlySet<string> = new Set(["component.create", "component.rename", "component.delete", "component.move_features", "component.move_bodies", "component.metadata.set"]);

export function isLoggedComponentCommand(id: string): id is LoggedComponentCommand {
  return LOGGED.has(id);
}

/** Control characters (Unicode C0, DEL, C1) rejected in component names. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Validates a component name (`name`): 1..128 trimmed characters, no control characters. Returns the trimmed name or error. */
export function parseComponentName(value: unknown): { readonly name: string } | { readonly error: string } {
  if (typeof value !== "string" || value.length > MAX_ID_CHARS) return { error: `\`name\` must be 1…${MAX_COMPONENT_NAME} characters` };
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > MAX_COMPONENT_NAME) return { error: `\`name\` must be 1…${MAX_COMPONENT_NAME} characters` };
  if (CONTROL.test(trimmed)) return { error: "`name` must not contain line breaks or other control characters" };
  return { name: trimmed };
}

/** Next unused default component name (`Component1`, `Component2`, …; upstream `document.rs:8909-8913`). */
export function freshComponentName(components: ReadonlyMap<string, Readonly<ComponentState>>, also: readonly string[] = []): string {
  const taken = new Set([...[...components.values()].map((c) => c.name), ...also]);
  for (let k = components.size + 1; ; k++) {
    const name = `Component${k}`;
    if (!taken.has(name)) return name;
  }
}

/** A component reference key as a string (`0` is accepted for root, matching upstream). */
export function componentRefKey(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isInteger(value) && value === 0) return "0";
  return null;
}

/** Component commands that cannot be amended (undo or retract instead). */
export const NON_AMENDABLE_COMPONENT_COMMANDS: ReadonlySet<string> = new Set(["component.delete", "component.move_features", "component.move_bodies", "component.metadata.set"]);

/** Resolve a component id or name (`0`, `"0"`, `"root"` case-insensitive, step id, or unique name; upstream `Document::resolve_component`). */
export function resolveComponent(
  tree: { readonly components: ReadonlyMap<string, Readonly<ComponentState>>; readonly rootName: string },
  value: unknown,
  keyName = "component",
): { readonly id: string } | { readonly error: string } {
  const key = componentRefKey(value);
  if (key === null || key === "") return { error: `\`${keyName}\` must be a component id or name` };
  if (key === "0" || key.toLowerCase() === ROOT_COMPONENT) return { id: ROOT_COMPONENT };
  if (tree.components.has(key)) return { id: key };
  const matches = [...tree.components.values()].filter((c) => c.name === key);
  const matchesRoot = key === tree.rootName;
  if (matches.length === 0) {
    if (matchesRoot) return { id: ROOT_COMPONENT };
    return { error: `no component \`${clip(key)}\`` };
  }
  if (matches.length > 1 || matchesRoot) {
    const ids = [...(matchesRoot ? [ROOT_COMPONENT] : []), ...matches.map((c) => c.id)].sort().join(", ");
    return { error: `ambiguous component \`${clip(key)}\`; matching IDs: ${ids}; use a component ID` };
  }
  return { id: matches[0]!.id };
}

/** Nesting depth of `id` (0 for root, 1 for direct child, etc.). */
export function componentDepth(components: ReadonlyMap<string, Readonly<ComponentState>>, id: string): number {
  let depth = 0;
  let cur = id;
  while (cur !== ROOT_COMPONENT && depth <= MAX_COMPONENT_DEPTH) {
    const c = components.get(cur);
    if (!c) break;
    depth++;
    cur = c.parent;
  }
  return depth;
}

/** Set of `root` and every descendant component under it (upstream `Document::components_within`). */
export function componentsWithin(components: ReadonlyMap<string, Readonly<ComponentState>>, root: string): Set<string> {
  const children = new Map<string, string[]>();
  for (const c of components.values()) {
    const list = children.get(c.parent);
    if (list) list.push(c.id);
    else children.set(c.parent, [c.id]);
  }
  const inside = new Set<string>();
  const todo = [root];
  while (todo.length) {
    const id = todo.pop()!;
    if (inside.has(id)) continue;
    inside.add(id);
    for (const child of children.get(id) ?? []) todo.push(child);
  }
  return inside;
}

/** The frame a component's steps build in: its own, which is the identity (a component is a definition; where it shows in
 *  the world is its occurrences', occurrences.ts componentInstances). */
export function componentFrame(components: ReadonlyMap<string, Readonly<ComponentState>>, id: string): Frame {
  if (id === ROOT_COMPONENT) return IDENTITY_FRAME;
  return components.get(id)?.frame ?? IDENTITY_FRAME;
}

/** BadParams refusal for a component command, with upstream wording (inputs clipped per docs/cad-api.md §3). */
export function componentRefused(id: string, pointer: string, reason: string, got?: unknown): ErrorBase {
  const safeReason = clip(reason);
  return {
    code: "BadParams",
    what: `${id}: ${safeReason}`,
    fix: "change the arguments (component.list lists the design's components)",
    recovery: "fix the arguments and retry; nothing was changed",
    sideEffects: "none",
    context: { id, pointer, reason: safeReason, ...(got !== undefined ? { got: preview(got) } : {}) },
  };
}

function componentKeyError(id: string, key: string, value: unknown, required: boolean): ErrorBase | null {
  if (value === undefined) return required ? componentRefused(id, `/${key}`, `\`${key}\` must be a component id or name`, value) : null;
  const k = componentRefKey(value);
  if (k === null || k === "" || k.length > MAX_ID_CHARS) return componentRefused(id, `/${key}`, `\`${key}\` must be a component id or name (at most ${MAX_ID_CHARS} characters)`, value);
  return null;
}

/** Stateless parameter validation for component commands (shared by live calls and `loadedParamsError`). */
export function componentParamsError(id: ComponentCommand, p: Readonly<Record<string, unknown>>): ErrorBase | null {
  switch (id) {
    case "component.create": {
      if (p["name"] !== undefined) {
        if (typeof p["name"] !== "string" || p["name"].length > MAX_ID_CHARS) return componentRefused(id, "/name", `\`name\` must be 1…${MAX_COMPONENT_NAME} characters`, p["name"]);
        const trimmed = p["name"].trim();
        if (trimmed.length > 0) {
          const checked = parseComponentName(p["name"]);
          if ("error" in checked) return componentRefused(id, "/name", checked.error, p["name"]);
        } else if (CONTROL.test(p["name"])) {
          return componentRefused(id, "/name", "`name` must not contain line breaks or other control characters", p["name"]);
        }
      }
      const parentErr = componentKeyError(id, "parent", p["parent"], false);
      if (parentErr) return parentErr;
      if (p["activate"] !== undefined && typeof p["activate"] !== "boolean") {
        return componentRefused(id, "/activate", "`activate` must be true or false", p["activate"]);
      }
      if (p["parent_path"] !== undefined && !(Array.isArray(p["parent_path"]) && p["parent_path"].length > 0 && p["parent_path"].length <= MAX_COMPONENT_DEPTH && p["parent_path"].every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS))) {
        return componentRefused(id, "/parent_path", "`parent_path` must list occurrence ids from the design down to a placement of the parent", p["parent_path"]);
      }
      if (p["grounded"] !== undefined && typeof p["grounded"] !== "boolean") return componentRefused(id, "/grounded", "`grounded` must be true or false", p["grounded"]);
      if (p["transform"] !== undefined && !rigidPlacement(p["transform"], 1e-6)) return componentRefused(id, "/transform", columnMajorProblem(p["transform"], 1e-6) ? `\`transform\` ${columnMajorProblem(p["transform"], 1e-6)}` : "`transform` must be a rigid placement in the parent: 12 numbers (row-major 3×4, flat or as three rows) or 16 (4×4 ending [0, 0, 0, 1]), a rotation (no scale or mirror) and a translation within 1e9 mm", p["transform"]);
      if (p["mirror"] !== undefined && !mirrorSpecOf(p)) return componentRefused(id, "/mirror", "`mirror` must be {of, plane: {origin, normal}, axis: 0|1|2} (what component.mirror records)", p["mirror"]);
      if (p["transform"] !== undefined && p["mirror"] !== undefined) return componentRefused(id, "/transform", "a mirrored component's placement follows its source: not with `transform`", p["transform"]);
      if (p["bom_quantity"] !== undefined && p["bom_quantity"] !== null) {
        if (typeof p["bom_quantity"] !== "string") return componentRefused(id, "/bom_quantity", `\`${BOM_QUANTITY}\` is an expression, as text`, p["bom_quantity"]);
        const a = amount(p["bom_quantity"]);
        if ("error" in a) return componentRefused(id, "/bom_quantity", `\`${BOM_QUANTITY}\`: ${a.error}`, p["bom_quantity"]);
      }
      if (p["bom_type"] !== undefined && !placedBomType(p)) return componentRefused(id, "/bom_type", `\`bom_type\` is one of ${BOM_TYPES.join(", ")}`, p["bom_type"]);
      if (p["virtual"] !== undefined && typeof p["virtual"] !== "boolean") return componentRefused(id, "/virtual", "`virtual` must be true or false", p["virtual"]);
      if (p["virtual"] === true && p["activate"] === true) return componentRefused(id, "/activate", "a virtual component can't be the active component", p["activate"]);
      return null;
    }
    case "component.activate": {
      const compErr = componentKeyError(id, "component", p["component"], true);
      if (compErr) return compErr;
      if (p["occurrence"] !== undefined && !(typeof p["occurrence"] === "string" && p["occurrence"].length > 0 && p["occurrence"].length <= MAX_ID_CHARS)) return componentRefused(id, "/occurrence", "`occurrence` must be an occurrence id or name", p["occurrence"]);
      if (p["path"] !== undefined && !(Array.isArray(p["path"]) && p["path"].length > 0 && p["path"].length <= MAX_COMPONENT_DEPTH && p["path"].every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS))) {
        return componentRefused(id, "/path", "`path` must list occurrence ids from the design down", p["path"]);
      }
      return null;
    }
    case "component.activate.parent":
      return null;
    case "component.rename": {
      const compErr = componentKeyError(id, "component", p["component"], true);
      if (compErr) return compErr;
      const checked = parseComponentName(p["name"]);
      if ("error" in checked) return componentRefused(id, "/name", checked.error, p["name"]);
      return null;
    }
    case "component.delete":
      return componentKeyError(id, "component", p["component"], true);
    case "component.from_bodies":
      return bodyListError(id, p["bodies"]);
    case "component.move_bodies": {
      const bErr = bodyListError(id, p["bodies"]);
      if (bErr) return bErr;
      const compErr = componentKeyError(id, "component", p["component"], true);
      if (compErr) return compErr;
      for (const k of ["component_path", "from_path"]) {
        if (p[k] !== undefined && !(Array.isArray(p[k]) && p[k].length <= MAX_PLACEMENT_DEPTH && p[k].every((x) => typeof x === "string" && x.length > 0 && x.length <= MAX_ID_CHARS))) return componentRefused(id, `/${k}`, `\`${k}\` must list occurrence ids from the design down`, p[k]);
      }
      return null;
    }
    case "component.metadata.set":
      return componentMetadataParamsError(p);
    case "component.move_features": {
      const features = p["features"];
      for (const k of ["keep_coordinates", "to_parts"]) if (p[k] !== undefined && typeof p[k] !== "boolean") return componentRefused(id, `/${k}`, `\`${k}\` must be true or false`, p[k]);
      if (p["to_parts"] === true) {
        for (const k of ["component", "keep_coordinates"]) if (p[k] !== undefined) return componentRefused(id, `/${k}`, `\`to_parts\` finds each sketch's component itself: leave \`${k}\` out`, p[k]);
        if (features === undefined) return null;
      }
      if (!Array.isArray(features) || features.some((x) => typeof x !== "string" || !x.trim() || x.length > MAX_ID_CHARS)) {
        return componentRefused(id, "/features", `\`features\` must be an array of feature ids or names (at most ${MAX_ID_CHARS} characters each)`, features);
      }
      if (features.length === 0 || features.length > MAX_MOVE_ITEMS || new Set(features).size !== features.length) {
        return componentRefused(id, "/features", `\`features\` must list 1…${MAX_MOVE_ITEMS} distinct features`, features.length);
      }
      return componentKeyError(id, "component", p["component"], false);
    }
  }
}

function bodyListError(id: string, bodies: unknown): ErrorBase | null {
  if (!Array.isArray(bodies) || bodies.some((b) => typeof b !== "string" || b.length > MAX_ID_CHARS)) {
    return componentRefused(id, "/bodies", `bodies must be an array of body names (at most ${MAX_ID_CHARS} characters each)`, bodies);
  }
  const names = bodies as string[];
  if (names.length === 0 || names.length > MAX_MOVE_ITEMS || new Set(names).size !== names.length || names.some((n) => !n.trim())) {
    return componentRefused(id, "/bodies", `bodies must list 1..${MAX_MOVE_ITEMS} distinct existing definition bodies`, bodies);
  }
  return null;
}
