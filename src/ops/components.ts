// Component tree model, resolution and parameter validation (docs/plans/2026-11-18-extensions-mesh-assemblies.md,
// "Components (C1)", adapted from solidcraft crates/doc/src/document.rs, crates/doc/src/component_removal.rs,
// crates/engine/src/cmd/component.rs, component_move_features.rs and component_transfer.rs at
// b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md).
//
// Every component sits once at its parent's origin in C1 (placements and multiple occurrences are A1; cross-component
// references are A2; linked designs are A3). A component's id is the stepId of the `component.create` entry that made
// it; the design itself is `"root"`, left out of `op` entries in the log so logs written before C1 read as all-root.

import type { Frame } from "../kernel/types.js";
import { IDENTITY_FRAME } from "../geom/frame.js";
import { ROOT_COMPONENT } from "../log/document.js";
import type { ErrorBase } from "./errors.js";

export { ROOT_COMPONENT };

/** Default name of the root component (the design itself), matching upstream `Document::new("Untitled")`. */
export const DEFAULT_ROOT_NAME = "Untitled";
/** Maximum components in a design (upstream `document.rs:8899`). */
export const MAX_COMPONENTS = 10_000;
/** Maximum component nesting depth (upstream `component.rs:655`). */
export const MAX_COMPONENT_DEPTH = 64;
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
}

/** Public view of a component in `State` and snapshots. */
export interface ComponentView {
  readonly id: string;
  readonly name: string;
  readonly parent: string;
}

/** The mutating component commands C1 ports, with the keys each accepts. */
export const COMPONENT_KEYS = {
  "component.create": ["name", "parent", "parent_path", "activate", "grounded", "bom_quantity", "virtual"],
  "component.activate": ["component", "occurrence", "path"],
  "component.activate.parent": [],
  "component.rename": ["component", "name"],
  "component.delete": ["component"],
  "component.from_bodies": ["bodies"],
  "component.move_features": ["features", "component"],
  "component.move_bodies": ["bodies", "component", "component_path", "from_path"],
} as const;
export type ComponentCommand = keyof typeof COMPONENT_KEYS;

export function isComponentCommand(id: string): id is ComponentCommand {
  return Object.hasOwn(COMPONENT_KEYS, id);
}

/** Component commands that replay executes as log entries (activate and from_bodies do not land as ops of their own). */
export type LoggedComponentCommand = "component.create" | "component.rename" | "component.delete" | "component.move_features" | "component.move_bodies";

const LOGGED: ReadonlySet<string> = new Set(["component.create", "component.rename", "component.delete", "component.move_features", "component.move_bodies"]);

export function isLoggedComponentCommand(id: string): id is LoggedComponentCommand {
  return LOGGED.has(id);
}

/** Control characters (Unicode C0, DEL, C1) rejected in component names. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Validates a component name (`name`): 1..128 trimmed characters, no control characters. Returns the trimmed name or error. */
export function parseComponentName(value: unknown): { readonly name: string } | { readonly error: string } {
  if (typeof value !== "string") return { error: `\`name\` must be 1…${MAX_COMPONENT_NAME} characters` };
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > MAX_COMPONENT_NAME) return { error: `\`name\` must be 1…${MAX_COMPONENT_NAME} characters` };
  if (CONTROL.test(trimmed)) return { error: "`name` must not contain line breaks or other control characters" };
  return { name: trimmed };
}

/** Next unused default component name (`Component1`, `Component2`, …; upstream `document.rs:8909-8913`). */
export function freshComponentName(components: ReadonlyMap<string, Readonly<ComponentState>>): string {
  const taken = new Set([...components.values()].map((c) => c.name));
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

/** Resolve a component id or name (`0`, `"0"`, `"root"` case-insensitive, step id, or unique name; upstream `Document::resolve_component`). */
export function resolveComponent(
  components: ReadonlyMap<string, Readonly<ComponentState>>,
  rootName: string,
  value: unknown,
  keyName = "component",
): { readonly id: string } | { readonly error: string } {
  const kk = componentRefKey(value);
  if (kk === null || kk === "") return { error: `\`${keyName}\` must be a component id or name` };
  if (kk === "0" || kk.toLowerCase() === ROOT_COMPONENT) return { id: ROOT_COMPONENT };
  if (components.has(kk)) return { id: kk };
  const matches = [...components.values()].filter((c) => c.name === kk);
  if (matches.length === 0) {
    if (kk === rootName) return { id: ROOT_COMPONENT };
    return { error: `no component \`${kk}\`` };
  }
  if (matches.length > 1) {
    const ids = matches.map((c) => c.id).sort().join(", ");
    return { error: `ambiguous component \`${kk}\`; matching IDs: ${ids}; use a component ID` };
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

/** World frame of component `id` (identity in C1; composed with parent placements from A1 on). */
export function componentFrame(components: ReadonlyMap<string, Readonly<ComponentState>>, id: string): Frame {
  if (id === ROOT_COMPONENT) return IDENTITY_FRAME;
  return components.get(id)?.frame ?? IDENTITY_FRAME;
}

/** BadParams refusal for a component command, with upstream wording. */
export function componentRefused(id: string, pointer: string, reason: string, got?: unknown): ErrorBase {
  return {
    code: "BadParams",
    what: `${id}: ${reason}`,
    fix: "change the arguments (component.list lists the design's components)",
    recovery: "fix the arguments and retry; nothing was changed",
    sideEffects: "none",
    context: { id, pointer, reason, ...(got !== undefined ? { got: typeof got === "string" ? [...got].slice(0, 64).join("") : got } : {}) },
  };
}

/** Stateless parameter validation for component commands (shared by live calls and `loadedParamsError`). */
export function componentParamsError(id: ComponentCommand, p: Readonly<Record<string, unknown>>): ErrorBase | null {
  switch (id) {
    case "component.create": {
      if (p["name"] !== undefined) {
        if (typeof p["name"] !== "string") return componentRefused(id, "/name", `\`name\` must be 1…${MAX_COMPONENT_NAME} characters`, p["name"]);
        const trimmed = p["name"].trim();
        if (trimmed.length > 0) {
          const checked = parseComponentName(p["name"]);
          if ("error" in checked) return componentRefused(id, "/name", checked.error, p["name"]);
        } else if (CONTROL.test(p["name"])) {
          return componentRefused(id, "/name", "`name` must not contain line breaks or other control characters", p["name"]);
        }
      }
      if (p["parent"] !== undefined && componentRefKey(p["parent"]) === null) {
        return componentRefused(id, "/parent", "`parent` must be a component id or name", p["parent"]);
      }
      if (p["activate"] !== undefined && typeof p["activate"] !== "boolean") {
        return componentRefused(id, "/activate", "`activate` must be true or false", p["activate"]);
      }
      if (p["parent_path"] !== undefined) return componentRefused(id, "/parent_path", "`parent_path` is not ported yet: placements wait for occurrences (step A1)", p["parent_path"]);
      if (p["grounded"] !== undefined) return componentRefused(id, "/grounded", "`grounded` is not ported yet: grounding waits for occurrences (step A1)", p["grounded"]);
      if (p["bom_quantity"] !== undefined) return componentRefused(id, "/bom_quantity", "`bom_quantity` is not ported yet: BOM properties wait for step L5", p["bom_quantity"]);
      if (p["virtual"] !== undefined) return componentRefused(id, "/virtual", "`virtual` is not ported yet: virtual BOM components wait for step L5", p["virtual"]);
      return null;
    }
    case "component.activate": {
      if (p["component"] === undefined || componentRefKey(p["component"]) === null || componentRefKey(p["component"]) === "") {
        return componentRefused(id, "/component", "`component` must be a component id or name", p["component"]);
      }
      if (p["occurrence"] !== undefined) return componentRefused(id, "/occurrence", "`occurrence` is not ported yet: placements wait for occurrences (step A1)", p["occurrence"]);
      if (p["path"] !== undefined) return componentRefused(id, "/path", "`path` is not ported yet: placement paths wait for occurrences (step A1)", p["path"]);
      return null;
    }
    case "component.activate.parent":
      return null;
    case "component.rename": {
      if (p["component"] === undefined || componentRefKey(p["component"]) === null || componentRefKey(p["component"]) === "") {
        return componentRefused(id, "/component", "`component` must be a component id or name", p["component"]);
      }
      const checked = parseComponentName(p["name"]);
      if ("error" in checked) return componentRefused(id, "/name", checked.error, p["name"]);
      return null;
    }
    case "component.delete": {
      if (p["component"] === undefined || componentRefKey(p["component"]) === null || componentRefKey(p["component"]) === "") {
        return componentRefused(id, "/component", "`component` must be a component id or name", p["component"]);
      }
      return null;
    }
    case "component.from_bodies":
      return bodyListError(id, p["bodies"]);
    case "component.move_bodies": {
      const bErr = bodyListError(id, p["bodies"]);
      if (bErr) return bErr;
      if (p["component"] === undefined || componentRefKey(p["component"]) === null || componentRefKey(p["component"]) === "") {
        return componentRefused(id, "/component", "`component` must be a component id or name", p["component"]);
      }
      if (p["component_path"] !== undefined) return componentRefused(id, "/component_path", "`component_path` is not ported yet: placements wait for occurrences (step A1)", p["component_path"]);
      if (p["from_path"] !== undefined) return componentRefused(id, "/from_path", "`from_path` is not ported yet: placements wait for occurrences (step A1)", p["from_path"]);
      return null;
    }
    case "component.move_features": {
      const features = p["features"];
      if (!Array.isArray(features) || features.some((x) => typeof x !== "string" || !x.trim())) {
        return componentRefused(id, "/features", "`features` must be an array of feature ids or names", features);
      }
      if (features.length === 0 || features.length > MAX_MOVE_ITEMS) {
        return componentRefused(id, "/features", `\`features\` must list 1…${MAX_MOVE_ITEMS} features`, features.length);
      }
      if (p["component"] !== undefined && (componentRefKey(p["component"]) === null || componentRefKey(p["component"]) === "")) {
        return componentRefused(id, "/component", "`component` must be a component id or name", p["component"]);
      }
      return null;
    }
  }
}

function bodyListError(id: string, bodies: unknown): ErrorBase | null {
  if (!Array.isArray(bodies) || bodies.some((b) => typeof b !== "string")) {
    return componentRefused(id, "/bodies", "bodies must be an array of body names", bodies);
  }
  const names = bodies as string[];
  if (names.length === 0 || names.length > MAX_MOVE_ITEMS || new Set(names).size !== names.length || names.some((n) => !n.trim())) {
    return componentRefused(id, "/bodies", `bodies must list 1..${MAX_MOVE_ITEMS} distinct existing definition bodies`, bodies);
  }
  return null;
}
