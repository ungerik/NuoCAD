// document.metadata (upstream crates/engine/src/cmd/metadata.rs `read` and crates/engine/src/schema/metadata.rs
// MetadataResult at 0d753a903ace19a2d8c0ddee6f98d845df70b223, MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): the design's metadata object as the property steps on the path leave it (src/ops/metadata.ts), other
// tools' keys too, and each of NuoCAD's design properties, its text or null. The Design Properties window opens from it.

import { DESIGN_KEYS, properties } from "../metadata.js";
import { defineCommand } from "../registry.js";
import { nullable, object, string, type Schema } from "../schema.js";

/** A JSON object of any keys (the metadata as saved): the schema builder's object() names its keys. */
const anyObject = (description: string): Schema<Record<string, unknown>> => ({
  kind: "object",
  optional: false,
  description,
  check: (v, at) => (v !== null && typeof v === "object" && !Array.isArray(v) ? null : { pointer: at, expected: "an object", got: v }),
  json: () => ({ type: "object", "x-kind": "object", description }),
});

export const documentMetadata = defineCommand({
  id: "document.metadata",
  effects: "read-only",
  summary: "The design's properties (project, part number, revision, author, organization, description, material, finish, license), each its text or null, and the metadata object as saved, other tools' keys too.",
  params: object({}),
  result: object({
    metadata: anyObject("the design's metadata object as saved, its keys sorted: NuoCAD's properties and other tools' data under reverse-DNS keys (com.example.tool)"),
    properties: object(Object.fromEntries(DESIGN_KEYS.map((k) => [k.name, nullable(string(), `${k.label}: its text, or null when it has none`)])), "each of NuoCAD's design properties, in the Design Properties window's order"),
  }),
  supported: ["no params: the whole design's properties"],
  rejected: ["a component's part properties (component.metadata: components are not ported)"],
  read: (_p, doc) => {
    const m = doc.state.metadata;
    return { ok: true, value: { metadata: structuredClone(m) as Record<string, unknown>, properties: properties(m) as Record<string, string | null> } };
  },
});
