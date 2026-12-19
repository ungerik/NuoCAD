// component.list (upstream crates/engine/src/cmd/component.rs `list` and crates/engine/src/schema/component.rs
// ListResult at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): lists the design (root) and every component as a tree with its bodies, features, sketches,
// construction planes and child components, and which component is active. Occurrences, active_path and pending_moves
// wait for step A1 (occurrences).

import { ROOT_COMPONENT } from "../../log/document.js";
import { defineCommand } from "../registry.js";
import { FEATURE_COMMANDS, featureNamesOf } from "../replay.js";
import { array, flag, integer, nullable, object, optional, string, union, type Infer } from "../schema.js";

const namesOrCount = union([array(string()), integer()], "names, or their count when compact is true");

const componentNode = object({
  id: string("the component id (`\"root\"` for the design, or its component.create step id)"),
  name: string("the component's name"),
  parent: nullable(string(), "the parent component's id; null for the design"),
  bodies: namesOrCount,
  features: namesOrCount,
  sketches: namesOrCount,
  construction: namesOrCount,
  children: array(string(), {}, "direct child component ids in creation order"),
});

export const componentListParams = object({
  compact: optional(flag("counts of bodies, features, sketches and construction planes instead of their names (default false)")),
  bodies: optional(flag("with compact: body names instead of their count (default false)")),
});

export const componentListResult = object({
  active: string("the active component id"),
  components: array(componentNode, {}, "the design (root) and its components"),
});

export type ComponentListParams = Infer<typeof componentListParams>;
export type ComponentListResult = Infer<typeof componentListResult>;
export type ComponentListNode = Infer<typeof componentNode>;

export const componentList = defineCommand({
  id: "component.list",
  effects: "read-only",
  summary: "Lists the design and its components as a tree, with each component's bodies, features, sketches and children, and which component is active.",
  params: componentListParams,
  result: componentListResult,
  supported: [
    "compact: counts instead of names for bodies, features, sketches and construction",
    "bodies: with compact, keeps body names while counting the rest",
  ],
  rejected: [
    "occurrences, active_path and pending_moves (placements wait for step A1)",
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
    const retractedByRes = new Set(state.steps.filter((r) => r.status === "retracted").map((r) => r.stepId));
    const namesById = featureNamesOf(folded, state.deletedSteps, retractedByRes);
    for (const s of folded.steps) {
      if (folded.retracted.has(s.stepId) || state.deletedSteps.has(s.stepId) || retractedByRes.has(s.stepId)) continue;
      if (!FEATURE_COMMANDS.has(s.command)) continue;
      const comp = state.stepComponent.get(s.stepId) ?? s.component ?? ROOT_COMPONENT;
      const label = namesById.get(s.stepId) ?? s.stepId;
      if (s.command === "sketch.create") {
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

    const node = (id: string, name: string, parent: string | null): ComponentListNode => {
      const bodies = bodiesOf.get(id) ?? [];
      const features = featuresOf.get(id) ?? [];
      const sketches = sketchesOf.get(id) ?? [];
      return {
        id,
        name,
        parent,
        bodies: bodyNames ? bodies : bodies.length,
        features: compact ? features.length : features,
        sketches: compact ? sketches.length : sketches,
        construction: compact ? 0 : [],
        children: childrenOf.get(id) ?? [],
      };
    };

    const components: ComponentListNode[] = [node(ROOT_COMPONENT, state.rootName, null)];
    for (const c of state.components.values()) {
      components.push(node(c.id, c.name, c.parent));
    }

    return { ok: true, value: { active: doc.activeComponent, components } };
  },
});
