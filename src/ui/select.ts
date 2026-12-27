// The select commands in the app (upstream crates/engine/src/cmd/edit.rs select_*, at solidcraft 0b976da3): the rules of
// src/view/selectRules.ts on the user's own selection, for a menu, the command search and a key, and for an agent through
// the `view` tool (agent/view.ts). While a dialog is open its picks are the selection a rule starts from, and what the
// rule finds goes into the dialog's active input, as the same things clicked would (viewport/take.ts).

import type { EdgesResult } from "../ops/commands/inspect.edges";
import { SelectRefused, type SelectRule } from "../view/selectNames";
import { runSelect, selKey } from "../view/selectRules";
import { label } from "./commands";
import { useStore, type Sel } from "./store";
import { heldPicks, listOf } from "./viewport/dialogPicks";
import { clearInput, pickOfSel, takeItems, type Item } from "./viewport/take";

const itemOf = (sel: Sel): Item | null => {
  if (sel.kind === "excurve") return { kind: "curve", sketch: sel.sketch, curve: sel.id };
  if (sel.kind === "expoint") return { kind: "point", sketch: sel.sketch, point: sel.id };
  if (sel.kind === "region") {
    const sketch = useStore.getState().snapshot?.sketches.find((k) => k.stepId === sel.sketch);
    return sketch?.profiles[sel.index] ? { kind: "region", sketch, index: sel.index } : null;
  }
  if (sel.kind === "skpoint" || sel.kind === "skcurve" || sel.kind === "skcons" || sel.kind === "skmid") return { kind: "sketch", sel };
  const pick = pickOfSel(sel);
  return pick && { kind: "model", pick };
};

/** Runs a rule on the user's selection, or on the open dialog's picks; answers what the command answers. Throws
 *  SelectRefused, the selection and the dialog as they were. */
export async function runOnSelection(id: SelectRule, params: Readonly<Record<string, unknown>>): Promise<Record<string, unknown> & { selected: number }> {
  const s = useStore.getState(), { snapshot, dialog } = s;
  if (!snapshot) throw new SelectRefused("the CAD runtime is starting");
  const edges = async (body: string): Promise<EdgesResult> => {
    const r = await s.read("inspect.edges", { body });
    if (!r.ok) throw new SelectRefused(r.error.what);
    return r.value as EdgesResult;
  };
  const had = dialog ? heldPicks() : s.selection;
  const r = await runSelect(id, params, { scene: { snapshot, meshes: s.meshes, hiddenBodies: s.hiddenBodies }, selection: had, edges });
  const now = useStore.getState();
  // What was read is of a design, a selection or a dialog that is gone.
  if (now.snapshot !== snapshot || now.dialog !== dialog || (!dialog && now.selection !== had)) throw new SelectRefused("the design or the selection changed meanwhile: try again");
  if (!dialog) {
    useStore.setState({ selection: [...r.selection] });
    return { selected: r.selection.length, ...r.reply };
  }
  if (!r.selection.length && params["add"] !== true) {
    if (!clearInput()) throw new SelectRefused("the open dialog's active input holds no list to clear");
    return { selected: 0, ...r.reply };
  }
  // What only adds joins the input as it is: it may hold what the design shows no more, as an edge its own fillet rounds.
  const list = listOf(dialog), rows = list === null ? 0 : ((dialog as unknown as Record<string, readonly unknown[] | undefined>)[list]?.length ?? 0);
  const keys = new Set(had.map(selKey)), fresh = r.selection.filter((x) => !keys.has(selKey(x)));
  const joins = params["add"] === true || (rows > 0 && rows === had.length && r.selection.length - fresh.length === had.length);
  if (joins && !fresh.length) return { selected: had.length, ...r.reply };
  const taken = takeItems((joins ? fresh : r.selection).flatMap((x) => itemOf(x) ?? []), joins);
  if (!taken) throw new SelectRefused("the open dialog's active input takes none of what this selects: click the input meant for it first, or close the dialog");
  return { selected: taken + (joins ? had.length : 0), ...r.reply };
}

/** The same for a person: the refusal, and what a rule left out, go to the status line. */
export async function selectBy(id: SelectRule, params: Readonly<Record<string, unknown>> = {}): Promise<void> {
  try {
    await runOnSelection(id, params);
  } catch (e) {
    if (!(e instanceof SelectRefused)) throw e;
    useStore.getState().say(`${label(id)}: ${e.message}`, true);
  }
}
