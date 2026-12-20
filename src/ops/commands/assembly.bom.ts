// assembly.bom (upstream crates/engine/src/cmd/bom.rs `bom` and `request` at b01cd9515700fedc2f2bc2051b472dc93859d65e, MIT
// OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the rows of a bill of materials view of the design, or
// of one component (src/ops/bom.ts). Where NuoCAD differs from upstream is listed in bom.ts's header.

import { ROOT_COMPONENT } from "../../log/document.js";
import { bomCsv, bomList, GROUPS, rowsJson, VIEWS, type Group, type View } from "../bom.js";
import { resolveComponent } from "../components.js";
import type { ErrorBase } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, flag, integer, literal, nullable, object, oneOf, optional, string, union, type Infer, type Schema } from "../schema.js";

/** Any JSON value (a row's fields vary with the view). */
const rowSchema: Schema<Record<string, unknown>> = {
  kind: "object",
  optional: false,
  description: "a row: item, part_number, description, revision, bom_type, count, each (under another row), definition, material, finish, components and properties (at the top), quantity with quantity_unit (pieces or mm) or quantity_unknown (mixed or invalid), static ([\"material\"]: typed in), children (nested views)",
  check: (v, at) => (v !== null && typeof v === "object" && !Array.isArray(v) ? null : { pointer: at, expected: "an object", got: v }),
  json: () => ({ type: "object", "x-kind": "object" }),
};

export const assemblyBomParams = object({
  component: optional(nullable(union([string(), integer()], "a component id or name"), "the assembly listed: a component id or name (default: the design)")),
  levels: optional(oneOf(VIEWS, "flat (default: every part at any depth, counted through its subassemblies) | top (the direct children, a subassembly as one row) | all (as top, each subassembly's own rows listed after it: items 1.1, 1.1.1)")),
  group_by: optional(union([oneOf(GROUPS), array(oneOf(GROUPS), { min: 1, max: 1 })], "[\"part_number\"] or [\"definition\"]", "[\"part_number\"] (default; a component without a part number gets a row of its own) or [\"definition\"]")),
  group_children: optional(flag("a component with a part number is one row, the parts inside it listed under it as children")),
  show_purchased_contents: optional(flag("in all levels, a purchased part's contents listed under it too")),
  show_suppressed_parts: optional(flag("accepted; NuoCAD has no configurations that switch a part off, so it changes nothing")),
  mass: optional(literal(false, "refused unless false: bodies have no physical material in NuoCAD yet (material.* is not ported)")),
  format: optional(oneOf(["csv", "json"] as const, "csv or json: also answer the file's text as `text` (the app saves it)")),
  path: optional(literal(null, "refused unless null: NuoCAD's core writes no files; give `format` and the text comes back as `text`")),
});

export const assemblyBomResult = object({
  component: string("the assembly listed: \"root\" (the design) or a component id"),
  levels: string("the view"),
  group_by: array(string(), {}, "what rows gather by"),
  group_children: flag(),
  show_purchased_contents: flag(),
  show_suppressed_parts: flag(),
  mass: flag("always false"),
  rows: array(rowSchema, {}, "sorted by part number, rows without one after them by name"),
  total_occurrences: integer("every placement listed, children included"),
  numbered: flag("always false: item numbers are positional (assembly.bom.renumber is not ported)"),
  format: optional(string("the file format asked for")),
  text: optional(string("the file's text: CSV columns item, part_number, description, revision, count, definition, material, quantity, finish; or JSON {rows, total_occurrences}")),
});

export type AssemblyBomParams = Infer<typeof assemblyBomParams>;
export type AssemblyBomResult = Infer<typeof assemblyBomResult>;

function refused(pointer: string, reason: string): { ok: false; error: ErrorBase } {
  return { ok: false, error: { code: "BadParams", what: `assembly.bom: ${reason}`, recovery: "fix the arguments and retry", sideEffects: "none", context: { pointer, reason } } };
}

export const assemblyBom = defineCommand({
  id: "assembly.bom",
  effects: "read-only",
  summary: "A bill of materials of the design or of one component: rows by part number (or definition), with counts, descriptions, revisions, bill of materials types, quantities and static materials; as JSON, or as CSV text.",
  params: assemblyBomParams,
  result: assemblyBomResult,
  supported: [
    "component (default the design)",
    "levels flat|top|all",
    "group_by part_number|definition",
    "group_children",
    "show_purchased_contents",
    "bom types normal, phantom, reference, purchased, inseparable (component.metadata.set)",
    "bom_quantity as pieces or a length",
    "format csv|json, the file's text answered as `text`",
  ],
  rejected: [
    "mass (bodies have no physical material until material.* is ported)",
    "path (NuoCAD's core writes no files: the text comes back as `text`)",
    "occurrence bom types (occurrence.bom_type is not ported with A1)",
  ],
  read: (p, doc) => {
    let source: string = ROOT_COMPONENT;
    if (p.component !== undefined && p.component !== null) {
      const r = resolveComponent(doc.state, p.component, "component");
      if ("error" in r) return refused("/component", r.error);
      source = r.id;
    }
    const view: View = p.levels ?? "flat";
    const group: Group = p.group_by === undefined ? "part_number" : Array.isArray(p.group_by) ? p.group_by[0]! : p.group_by;
    const request = { source, view, group, fold: p.group_children === true, purchasedContents: p.show_purchased_contents === true };
    let list;
    try {
      list = bomList({ components: doc.state.components, bodies: doc.state.bodies, metadata: doc.state.metadata, rootName: doc.state.rootName, occurrences: doc.state.occurrences }, request);
    } catch (e) {
      return refused("/", e instanceof Error ? e.message : String(e));
    }
    const rows = rowsJson(list, view);
    const value: AssemblyBomResult = {
      component: source,
      levels: view,
      group_by: [group],
      group_children: request.fold,
      show_purchased_contents: request.purchasedContents,
      show_suppressed_parts: p.show_suppressed_parts === true,
      mass: false,
      rows,
      total_occurrences: list.totalOccurrences,
      numbered: false,
    };
    if (p.format === "csv") return { ok: true, value: { ...value, format: "csv", text: bomCsv(list) } };
    if (p.format === "json") return { ok: true, value: { ...value, format: "json", text: JSON.stringify({ rows, total_occurrences: list.totalOccurrences }, null, 2) } };
    return { ok: true, value };
  },
});
