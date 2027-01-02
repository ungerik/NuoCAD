// The history marker: timeline.rollback, timeline.step_back, timeline.step_forward, timeline.roll_to_start and
// timeline.roll_to_end (upstream crates/engine/src/cmd/timeline.rs and its schema at ca999a7d371d45aae4e5380d6d927442a1d949fd,
// MIT OR Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md). The marker is the session's, never the log's
// (src/ops/marker.ts); cadops.ts moves it. timeline.roll_to (history.ts) looks at an earlier place without moving it.

import { MAX_ID_CHARS } from "../../log/document.js";
import { badParams } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, count, flag, integer, literal, object, openObject, optional, string, text, union } from "../schema.js";

const result = openObject({
  revision: integer("the design's revision, which the marker does not change"),
  position: integer("where the marker stands now: how many features are in front of it, and so the place a new one gets"),
  feature_count: integer("how many features the timeline has, those behind the marker too"),
  at_end: flag("whether the whole design is there again"),
  marker_moved: flag("false: it stood there already, and there is nothing to undo"),
  failing: array(object({ feature: string("its step id"), name: string("its name in the timeline"), error: string("why it is not built") }), {}, "the features that came back and are not built, which may be by what was put in before them"),
});
const supported = ["one undo step for each move", "the same marker for the app and every agent; a saved file always holds the complete design"];
const rejected = ["while a sketch is being edited"];

export const timelineRollback = defineCommand({
  id: "timeline.rollback",
  effects: "mutating",
  runs: "session",
  summary: "Rolls the history back to an earlier place, for everyone at this design: the features behind it are left out, and new ones go in there.",
  params: object({
    position: optional(union([count(0, 1_000_000), literal("end")], "a place from 0 on, or \"end\"", "how many features stay in front of the marker, 0 for none; \"end\" (or more than there are) for all")),
    feature: optional(text(MAX_ID_CHARS, "the marker goes to just after this feature, by its step id or its name")),
  }),
  result,
  supported: ["position, \"end\" or feature", ...supported],
  rejected,
  check: (p) => ((p.position === undefined) === (p.feature === undefined) ? badParams("timeline.rollback", "/position", "exactly one of `position` and `feature`", p.position) : null),
});

const move = (id: string, summary: string) => defineCommand({ id, effects: "mutating", runs: "session", summary, params: object({}), result, supported, rejected });

export const timelineStepBack = move("timeline.step_back", "Moves the history marker one feature back, so that the last feature shown is left out.");
export const timelineStepForward = move("timeline.step_forward", "Moves the history marker one feature forward, which builds that feature again.");
export const timelineRollToStart = move("timeline.roll_to_start", "Rolls the history back to before its first feature.");
export const timelineRollToEnd = move("timeline.roll_to_end", "Rolls the history forward to its end: the complete design again.");
