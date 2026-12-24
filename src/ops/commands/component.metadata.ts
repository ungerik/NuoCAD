// component.metadata (upstream crates/engine/src/cmd/bom.rs `read` and crates/engine/src/schema/bom.rs
// ComponentMetadataResult at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): a component's part properties as the steps on the path leave them (src/ops/partprops.ts), or for the
// root the design's own (document.metadata.set's). The Part Properties window opens from it.
//
// NuoCAD differs from upstream: no `name_split` (drawings are not ported), and the component is the id NuoCAD gives it
// (its component.create step id, or "root").

import { ROOT_COMPONENT } from "../../log/document.js";
import { resolveComponent } from "../components.js";
import { bomTypeOf } from "../bom.js";
import { BOM_QUANTITY, FINISH, MATERIAL } from "../metadata.js";
import { bomTexts, isVirtual, partText } from "../partprops.js";
import { defineCommand } from "../registry.js";
import { flag, nullable, object, optional, string, union, integer, type Infer, type Schema } from "../schema.js";

/** A JSON object of any keys. */
const anyObject = (description: string): Schema<Record<string, unknown>> => ({
  kind: "object",
  optional: false,
  description,
  check: (v, at) => (v !== null && typeof v === "object" && !Array.isArray(v) ? null : { pointer: at, expected: "an object", got: v }),
  json: () => ({ type: "object", "x-kind": "object", description }),
});

const text = (what: string) => nullable(string(), `${what}, or null when it has none`);

export const componentMetadataResult = object({
  component: string("the component's id (\"root\": the design)"),
  name: string("the component's name (the design's for the root)"),
  part_number: text("the part number"),
  description: text("the description"),
  revision: text("the revision"),
  material: text("its static material: what its bill of materials rows say it is made of"),
  finish: text("its finish"),
  bom_type: optional(string("components only: normal, phantom, reference, purchased or inseparable")),
  bom_quantity: optional(nullable(string(), "components only: what one placement means in a bill of materials (pieces or a length), or null: one piece")),
  virtual: optional(flag("components only: a component with no geometry, listed in a bill of materials with its quantity")),
  metadata: anyObject("the metadata object as saved, other tools' keys too"),
  properties: anyObject("its free properties, {name: text} (none for the design)"),
});

export type ComponentMetadataResult = Infer<typeof componentMetadataResult>;

export const componentMetadata = defineCommand({
  id: "component.metadata",
  effects: "read-only",
  summary: "A component's part properties (part number, description, revision, material, finish, bill of materials type and quantity, virtual) and free properties; for the root, the design's own.",
  params: object({
    component: union([string(), integer()], "a component id or name (0 or \"root\": the design's own properties)", "a component id or name (0 or \"root\": the design's own properties)"),
  }),
  result: componentMetadataResult,
  supported: ["component: id or name, or 0/\"root\" for the design"],
  rejected: ["name_split (drawings are not ported)"],
  read: (p, doc) => {
    const resolved = resolveComponent(doc.state, p.component, "component");
    if ("error" in resolved) {
      return { ok: false, error: { code: "BadParams", what: `component.metadata: ${resolved.error}`, recovery: "name a component component.list lists", sideEffects: "none", context: { pointer: "/component" } } };
    }
    const root = resolved.id === ROOT_COMPONENT;
    const c = root ? undefined : doc.state.components.get(resolved.id);
    const m = root ? doc.state.metadata : (c?.metadata ?? {});
    const value: ComponentMetadataResult = {
      component: resolved.id,
      name: root ? doc.state.rootName : (c?.name ?? ""),
      ...bomTexts(m),
      material: partText(m, MATERIAL),
      finish: partText(m, FINISH),
      ...(root ? {} : { bom_type: bomTypeOf(m), bom_quantity: partText(m, BOM_QUANTITY), virtual: isVirtual(m) }),
      metadata: structuredClone(m) as Record<string, unknown>,
      properties: root ? {} : { ...(c?.properties ?? {}) },
    };
    return { ok: true, value };
  },
});
