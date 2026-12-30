// doc.recovery_list, doc.recover and doc.recovery_discard (upstream solidcraft 0b976da3, crates/engine/src/cmd/file.rs): the
// designs the app kept because it closed before they were saved. Only the app keeps any (src/ui/autosave.ts), so only its
// tab has handlers for them (src/ui/agent/recovery.ts): nuocad-mcp lists none of the three. All are file-io commands, the
// list too (read-only upstream), as the runtime, which answers the reads, does not hold the copies.

import { defineCommand } from "../registry.js";
import { array, flag, integer, nullable, object, optional, string, text } from "../schema.js";

const id = (description: string) => text(100, description);

export const docRecoveryList = defineCommand({
  id: "doc.recovery_list",
  effects: "file-io",
  summary: "List the designs with unsaved changes that the app kept when it crashed or was closed, the newest first. Changes nothing.",
  params: object({}),
  result: object({
    designs: array(
      object({
        id: string("its id, for doc.recover and doc.recovery_discard"),
        name: string(),
        path: nullable(string("where it was last saved; null when it never was")),
        saved_at: integer("when its last changes were kept, in seconds since 1970"),
        features: integer("how many steps it has"),
      }),
    ),
  }),
  supported: ["the designs kept by tabs and windows that are gone"],
  rejected: ["dir (the app keeps them in the browser's storage)", "the design of a tab that is open"],
});

export const docRecover = defineCommand({
  id: "doc.recover",
  effects: "file-io",
  summary: "Open a design of doc.recovery_list with its unsaved changes, replacing the one open. It stays unsaved until the user saves it.",
  params: object({ id: id("from doc.recovery_list") }),
  result: object({ name: string(), revision: integer("the revision of the design opened"), warnings: array(string()) }),
  supported: ["the design goes from doc.recovery_list once it is open"],
  rejected: ["dir", "discard (always: the app keeps a new copy of the open design)", "linked_bodies"],
});

export const docRecoveryDiscard = defineCommand({
  id: "doc.recovery_discard",
  effects: "file-io",
  summary: "Delete kept unsaved changes for good. The app asks the user first.",
  params: object({ id: optional(id("from doc.recovery_list")), all: optional(flag("true: every design of doc.recovery_list, instead of `id`")) }),
  result: object({ discarded: integer("how many designs") }),
  supported: ["id", "all: true"],
  rejected: ["dir"],
});
