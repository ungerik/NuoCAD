// component.list (upstream crates/engine/src/cmd/component.rs `list` and crates/engine/src/schema/component.rs
// ListResult at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): lists the design (root) and every component as a tree with its bodies, features, sketches,
// construction geometry and child components, and which component is active; with step A1 (occurrences) where each
// component is placed and the active placement. pending_moves is always empty: every move is captured (Capture Position
// is not ported).

import { ROOT_COMPONENT } from "../../log/document.js";
import { defineCommand } from "../registry.js";
import { isConstructCommand } from "../construct.js";
import { FEATURE_COMMANDS, featureNamesOf } from "../replay.js";
import { isIdentityMat } from "../../geom/placement.js";
import { occurrenceName } from "../occurrences.js";
import { array, flag, integer, nullable, number, object, optional, string, union, type Infer } from "../schema.js";

const namesOrCount = union([array(string()), integer()], "names, or their count when compact is true");

const placementEntry = object({
  id: string("the occurrence id (the step that placed it)"),
  name: string("the occurrence name, `<component>:<n>`"),
  parent: string("the component it sits in (`\"root\"` for the design)"),
  grounded: flag("whether it is grounded"),
  transform: optional(array(number(), { min: 12, max: 12 }, "its placement in its parent, row-major 3×4; left out when it is the identity")),
});

const componentNode = object({
  id: string("the component id (`\"root\"` for the design, or its component.create step id)"),
  name: string("the component's name"),
  parent: nullable(string(), "the parent component's id; null for the design"),
  bodies: namesOrCount,
  features: namesOrCount,
  sketches: namesOrCount,
  construction: namesOrCount,
  children: array(string(), {}, "direct child component ids in creation order"),
  occurrences: array(placementEntry, {}, "where it is placed (empty for the design)"),
});

export const componentListParams = object({
  compact: optional(flag("counts of bodies, features, sketches and construction geometry instead of their names (default false)")),
  bodies: optional(flag("with compact: body names instead of their count (default false)")),
});

export const componentListResult = object({
  active: string("the active component id"),
  active_path: array(string(), {}, "the active placement, occurrence ids from the design down; empty when none was chosen (component.activate `occurrence`/`path`)"),
  pending_moves: array(string(), {}, "occurrences with a move not captured yet: always empty (every move is captured)"),
  components: array(componentNode, {}, "the design (root) and its components"),
});

export type ComponentListParams = Infer<typeof componentListParams>;
export type ComponentListResult = Infer<typeof componentListResult>;
export type ComponentListNode = Infer<typeof componentNode>;

export const componentList = defineCommand({
  id: "component.list",
  effects: "read-only",
  summary: "Lists the design and its components as a tree, with each component's bodies, features, sketches, children and placements, and which component and placement are active.",
  params: componentListParams,
  result: componentListResult,
  supported: [
    "compact: counts instead of names for bodies, features, sketches and construction",
    "bodies: with compact, keeps body names while counting the rest",
  ],
  rejected: [
    "pending_moves holds nothing: Capture Position is not ported, every move is captured",
    "link (linked designs wait for step A3)",
  ],
  read: (p, doc) => {
    const compact = p.compact === true;
    const bodyNames = !compact || p.bodies === true;
    const { state, folded } = doc;

    const bodiesOf = new Map<string, string[]>();
    for (const [name, b] of state.bodies) {
      const list = bodiesOf.get(b.component);
      if (list) list.push(name);
      else bodiesOf.set(b.component, [name]);
    }

    const sketchesOf = new Map<string, string[]>();
    const featuresOf = new Map<string, string[]>();
    const datumsOf = new Map<string, string[]>();
    const retractedByRes = new Set(state.steps.filter((r) => r.status === "retracted").map((r) => r.stepId));
    const namesById = featureNamesOf(folded, state.deletedSteps, retractedByRes);
    for (const s of folded.steps) {
      if (folded.retracted.has(s.stepId) || state.deletedSteps.has(s.stepId) || retractedByRes.has(s.stepId)) continue;
      if (!FEATURE_COMMANDS.has(s.command)) continue;
      const comp = state.stepComponent.get(s.stepId) ?? s.component ?? ROOT_COMPONENT;
      const label = namesById.get(s.stepId) ?? s.stepId;
      if (isConstructCommand(s.command)) {
        datumsOf.set(comp, [...(datumsOf.get(comp) ?? []), label]);
      } else if (s.command === "sketch.create") {
        if (!state.sketches.has(s.stepId)) continue;
        const list = sketchesOf.get(comp);
        if (list) list.push(label);
        else sketchesOf.set(comp, [label]);
      } else {
        const list = featuresOf.get(comp);
        if (list) list.push(label);
        else featuresOf.set(comp, [label]);
      }
    }

    const childrenOf = new Map<string, string[]>();
    for (const c of state.components.values()) {
      const list = childrenOf.get(c.parent);
      if (list) list.push(c.id);
      else childrenOf.set(c.parent, [c.id]);
    }

    const placementsOf = new Map<string, Infer<typeof placementEntry>[]>();
    for (const o of state.occurrences.values()) {
      const list = placementsOf.get(o.component) ?? [];
      const compName = state.components.get(o.component)?.name ?? o.component;
      list.push({ id: o.id, name: occurrenceName(compName, o.number), parent: o.parent, grounded: o.grounded, ...(isIdentityMat(o.transform) ? {} : { transform: [...o.transform] }) });
      placementsOf.set(o.component, list);
    }

    const node = (id: string, name: string, parent: string | null): ComponentListNode => {
      const bodies = bodiesOf.get(id) ?? [];
      const features = featuresOf.get(id) ?? [];
      const sketches = sketchesOf.get(id) ?? [];
      const construction = datumsOf.get(id) ?? [];
      return {
        id,
        name,
        parent,
        bodies: bodyNames ? bodies : bodies.length,
        features: compact ? features.length : features,
        sketches: compact ? sketches.length : sketches,
        construction: compact ? construction.length : construction,
        children: childrenOf.get(id) ?? [],
        occurrences: placementsOf.get(id) ?? [],
      };
    };

    const components: ComponentListNode[] = [node(ROOT_COMPONENT, state.rootName, null)];
    for (const c of state.components.values()) {
      components.push(node(c.id, c.name, c.parent));
    }

    return { ok: true, value: { active: doc.activeComponent, active_path: [...(doc.activePath ?? [])], components, pending_moves: [] } };
  },
});
