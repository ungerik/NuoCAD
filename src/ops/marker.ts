// The history marker (upstream crates/doc's Document::marker, at ca999a7d371d45aae4e5380d6d927442a1d949fd, MIT OR
// Apache-2.0, taken under MIT; see NOTICE and ATTRIBUTION.md): the place the history is rolled back to. Upstream keeps an
// index in the document; NuoCAD's is state of the open design, never saved (docs/plans/2027-01-01-agent-command-interfaces.md,
// "Rolling the history back in the app"), and is held as the feature it stands before, so that it stays there when others
// come and go. These functions say what is rolled back and where in the log a step made meanwhile stands.

import { isFoldOp, type Folded, type FoldedStep } from "../log/document.js";
import { bodiesOwner } from "../log/stepOrder.js";
import { isMetadataCommand } from "./metadata.js";
import { isParameterCommand } from "./parameters.js";
import { isFeature, usedBy } from "./timeline.js";

export type { RolledBack } from "./rolledBack.js";

/** Commands whose steps say something of what is there and build nothing. They stay in force behind the marker, as long as
 *  what they speak of is in front of it. */
const SAYS = /^(appearance|material)\.|^assembly\.intended_contact\.|^inspect\.section\.|^(body\.mass|component\.(rename|metadata\.set|physical_override))$/;
const says = (command: string): boolean => SAYS.test(command) || isMetadataCommand(command);

/** The sketch a step draws in or edits, for a step that is no feature of its own. */
function editOf(s: FoldedStep): string | undefined {
  const sketch = s.command.startsWith("sketch.") && !isFeature(s) ? s.params["sketch"] : undefined;
  return typeof sketch === "string" ? sketch : undefined;
}

/** Where the first step of the feature `anchor` stands in `folded`: its own, or one it generated. -1: it is not there. */
export function slotOf(folded: Folded, anchor: string): number {
  return folded.steps.findIndex((s) => s.stepId === anchor || bodiesOwner(s) === anchor);
}

/** `folded` rolled back to just before the feature `anchor`: what comes after is left out as if suppressed, and is in
 *  `rolledBack`. The design itself where `anchor` is no step of it. */
export function rolledBackTo(folded: Folded, anchor: string): Folded {
  const slot = slotOf(folded, anchor);
  if (slot < 0) return folded;
  const ids = new Set(folded.steps.map((s) => s.stepId)), place = new Map(folded.steps.map((s, i) => [s.stepId, i]));
  const back = new Set<string>();
  const usesBack = (s: FoldedStep) => [...usedBy(s, ids)].some((x) => back.has(x));
  for (const [i, s] of folded.steps.entries()) {
    const owner = bodiesOwner(s), sketch = editOf(s);
    let off: boolean;
    // A step that another generated, and a sketch's edit, go with that one wherever they stand in the log.
    if (owner !== undefined && place.has(owner)) off = back.has(owner) || place.get(owner)! >= slot;
    else if (i < slot || isParameterCommand(s.command)) off = false;
    else if (sketch !== undefined && place.has(sketch)) off = place.get(sketch)! >= slot || usesBack(s);
    else off = says(s.command) ? usesBack(s) : true;
    if (off) back.add(s.stepId);
  }
  // A requirement has no place among the steps: it waits while a step it names is not there.
  for (const r of folded.requirements ?? []) if (!folded.retracted.has(r.stepId) && [...usedBy({ ...r, command: "" }, ids)].some((x) => back.has(x))) back.add(r.stepId);
  const rolled = [...back].filter((s) => !folded.retracted.has(s) || folded.suppressed?.has(s));
  return { ...folded, retracted: new Set([...folded.retracted, ...rolled]), suppressed: new Set([...(folded.suppressed ?? []), ...rolled]), rolledBack: new Map(rolled.map((s) => [s, folded.suppressed?.has(s) === true])) };
}

/** The step that `step`, made while `folded` is rolled back to `anchor`, goes before; undefined: the end of the log. */
export function landsBefore(folded: Folded, anchor: string, step: FoldedStep): string | undefined {
  const slot = slotOf(folded, anchor);
  if (slot < 0 || isFoldOp(step.command) || isParameterCommand(step.command)) return undefined;
  let at = slot;
  const sketch = editOf(step);
  if (sketch !== undefined) {
    // Behind what was drawn in the sketch before, which stays in force wherever it stands (rolledBackTo).
    for (let i = slot; i < folded.steps.length; i++) if (!folded.retracted.has(folded.steps[i]!.stepId) && editOf(folded.steps[i]!) === sketch) at = i + 1;
  } else if (says(step.command)) {
    // Behind the last one said of the same thing, which would say otherwise after it, and behind what it uses.
    const ids = new Set(folded.steps.map((s) => s.stepId)), family = step.command.split(".")[0], uses = usedBy(step, ids);
    for (let i = slot; i < folded.steps.length; i++) {
      const s = folded.steps[i]!;
      if (folded.retracted.has(s.stepId) || !says(s.command)) continue;
      const other = usedBy(s, ids), same = s.command.split(".")[0] === family && (uses.size === 0 ? other.size === 0 : [...uses].some((x) => other.has(x)));
      if (same || uses.has(s.stepId)) at = i + 1;
    }
  }
  return folded.steps[at]?.stepId;
}

/** Commands about the whole history: they run on the complete design, and the marker stays among the features left. */
export const WHOLE_HISTORY: ReadonlySet<string> = new Set([
  "retract", "timeline.delete", "timeline.suppress", "timeline.reorder_many", "timeline.move_to_group", "timeline.rename", "solid.convert_blend", "timeline.use_rebuilt", "file.revert_saved",
  "component.apply_link_update", "component.set_link_parameters", "component.link_mode",
  // Reads.
  "timeline.dependents", "timeline.roll_to", "timeline.results", "timeline.compare_saved", "timeline.export_script", "component.links", "file.package",
]);

/** Commands that copy, move or take away a component with its history: refused while a part of it is rolled back. */
export const NEEDS_END: ReadonlySet<string> = new Set([
  "component.delete", "component.paste_new", "component.mirror", "component.mirror.body", "component.extract", "component.edit_in_place", "component.replace_with_link", "component.break_link",
]);
