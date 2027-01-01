// edit.checkpoint and edit.restore_checkpoint (upstream crates/engine/src/cmd/edit.rs `checkpoint`, `restore_checkpoint`
// and crates/engine/src/schema/edit.rs CheckpointResult at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR Apache-2.0,
// taken under MIT; see NOTICE and ATTRIBUTION.md): a place to go back to after trying something, for as long as the
// session lasts. Upstream copies the design; NuoCAD remembers where its log's head stood, so going back is one more move
// of the head, and edit.redo brings back what came after. cadops.ts runs both.

import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, count, flag, integer, literal, openObject, object, optional } from "../schema.js";

export const editCheckpoint = defineCommand({
  id: "edit.checkpoint",
  effects: "mutating",
  runs: "session",
  summary: "Remembers the design, a sketch being edited, the active component and the undo history as they are, to go back to with edit.restore_checkpoint.",
  params: object({
    internal: optional(flag("true: a temporary one, which pushes out none of the user's 16")),
    held: optional(flag("true: one a tool goes back to itself: no other pushes it out, so forget it at the end")),
  }),
  result: openObject({
    revision: integer("the design's revision, which a checkpoint does not change"),
    checkpoint: integer("its id, for edit.restore_checkpoint"),
    held: optional(literal(true)),
    dropped: optional(array(integer(), {}, "the older checkpoints it pushed out")),
  }),
  supported: ["the latest 16 a user made, the latest 16 internal ones, and up to 64 held ones"],
  rejected: ["a checkpoint that outlives the session: it is gone when the design is opened again"],
});

export const editRestoreCheckpoint = defineCommand({
  id: "edit.restore_checkpoint",
  effects: "mutating",
  runs: "session",
  summary: "Goes back to a checkpoint, its undo history included; edit.redo brings back what was done since.",
  params: object({
    checkpoint: count(1, Number.MAX_SAFE_INTEGER, "its id, from edit.checkpoint"),
    forget: optional(flag("true: drop it without going back")),
    keep: optional(flag("true: it and the later ones stay, to go back to again; default: they are used up")),
  }),
  result: openObject({
    revision: integer("the design's revision after it"),
    checkpoint: integer("its id"),
    went_back: flag("false: it was only forgotten"),
  }),
  supported: ["keep, forget", "the call's own expected_revision refuses it when the design moved since"],
  rejected: [],
  check: (p) => (p.forget && p.keep ? badParams("edit.restore_checkpoint", "/keep", "absent with `forget`: that one drops the checkpoint and this one keeps it", true) : null),
});
