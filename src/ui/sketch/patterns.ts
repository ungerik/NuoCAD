// Sketch patterns in the sketcher (ui-egui sketch_tools.rs glyph_constraints, sketch_modify_ui.rs double_click_pattern and
// edit_pattern, sketch_pattern_tree.rs): one glyph per pattern, which a double-click opens in the pattern's dialog.

import type { SketchView } from "../../ops/cadops";
import type { SketchPattern } from "../../sketch/pattern";
import { editPatternDialog, pickIntoPattern } from "../dialogs/pattern";
import { useStore, type Dialog, type Sel } from "../store";

/** Where pattern relation `id`'s glyph goes, and its icon: on the pattern's first relation only, at its centre (circular)
 *  or its first seed point (rectangular); null for every other relation. */
export function patternGlyph(sk: SketchView, id: string): { at: string; icon: string } | null {
  const p = (sk.patterns ?? []).find((x) => x.instances[0]?.constraints[0] === id);
  if (!p) return null;
  const k = sk.constraints.find((c) => c.id === id)?.kind;
  if (p.kind.type === "circular") return { at: p.kind.center, icon: "sketch_circ_pattern" };
  return k?.kind === "pattern_point" ? { at: k.p, icon: "sketch_rect_pattern" } : null;
}

/** The pattern a relation, copy curve or copy point belongs to (a glyph's double-click edits it). */
export function patternOfEntity(sk: SketchView, id: string): SketchPattern | undefined {
  return (sk.patterns ?? []).find((p) => p.instances.some((i) => i.constraints.includes(id) || i.curves.includes(id) || i.points.some(([, q]) => q === id)));
}

/** The pattern dialog's picks, lit in the sketch like a selection. */
export function patternDialogPicks(d: Dialog | null): string[] {
  if (d?.kind !== "sketchPattern") return [];
  return [...d.entities, ...[d.direction, d.direction2, d.center].filter((x): x is string => x !== null)];
}

/** A click in the open sketch while a pattern dialog is open: into its active input (pattern.ts pickIntoPattern). */
export function patternDialogClick(sk: SketchView, hit: Sel | null): void {
  const s = useStore.getState();
  const d = s.dialog;
  if (d?.kind !== "sketchPattern" || !hit || (hit.kind !== "skpoint" && hit.kind !== "skcurve")) return;
  // The edited pattern's own copies are no pick (no seed, direction or centre of their own pattern), and the preview may
  // draw them elsewhere than the committed sketch this click is tested against.
  if (d.editing && patternOfEntity(sk, hit.id)?.id === d.editing) return s.say("A pattern's own copies cannot be picked for it", true);
  const r = pickIntoPattern(d, sk, hit);
  if (typeof r === "string") return s.say(r, true);
  s.patchDialog(r as never);
}

/** Opens the dialog of the pattern entity `id` belongs to (a relation's glyph, a copy curve or point); false when it
 *  belongs to none (sketch_modify_ui.rs double_click_pattern, context_menu.rs ui.editSketchPattern). */
export function editPatternOf(sk: SketchView, id: string): boolean {
  const p = patternOfEntity(sk, id);
  if (!p) return false;
  const s = useStore.getState();
  s.select(null);
  s.openDialog(editPatternDialog(p));
  return true;
}
