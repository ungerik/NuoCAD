// Where an independent body came from, as the step that holds it records it: a file of its own, as the published schemas
// (../own-commands.ts) read it without the kernel.

import { badParams, type ErrorBase } from "../errors.js";
import { integer, object, oneOf, optional, string, type Infer } from "../schema.js";

/** Where a body's shape came from, as the file.import_body that holds it records it. */
export const provenanceShape = object({
  kind: oneOf(["snapshot", "saved_result", "design"], "snapshot: body.remove_history took it from a body; saved_result: timeline.use_rebuilt took it from what a file was saved with; design: component.paste_from_design took it from another design"),
  body: string("the body's name then"),
  maker: string("the step that made that body"),
  step: string("the step that had last built it"),
  revision: integer("the design's revision the shape is of"),
  file: optional(string("another design's: the SHA-256 of its history, as component.links gives a linked design's `content`")),
  history: optional(string("the fingerprint of the design's history then, SHA-256")),
  replaced: optional(string("the step that took the rebuilt body away for this one")),
});
export type Provenance = Infer<typeof provenanceShape>;

export function provenanceError(id: string, given: unknown): ErrorBase | null {
  if (given === undefined) return null;
  const f = provenanceShape.check(given, "/provenance");
  return f ? badParams(id, f.pointer, f.expected, f.got) : null;
}
