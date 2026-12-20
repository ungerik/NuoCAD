// The sketch pattern dialogs' state and the call they make, ported from ui-egui sketch_modify_ui.rs (Mod::PatternRect,
// Mod::PatternCirc, inputs, start, edit_pattern, commands, alignment) and ui-kit fields.rs (count_row, step_count, #18585):
// the entities to copy and, for a rectangular pattern, up to two direction lines (sketch x and square to it when none is
// picked) or, for a circular one, the centre point; the quantities, the spacings or the total angle, and per direction
// Flip and Center. The dialog never changes the design until OK; its preview is the same call (PatternDialog.tsx).

import type { SketchView } from "../../ops/cadops";
import type { OpCall } from "../../runtime/protocol";
import { ORIGIN } from "../../sketch/model";
import { MAX_PATTERN_INSTANCES, type SketchPattern } from "../../sketch/pattern";
import { parseAngle, parseLength } from "../sketch/snap";
import { unported } from "../unported";

export type PatternCommand = "sketch.pattern.rectangular" | "sketch.pattern.circular";

export interface PatternDialogState {
  readonly kind: "sketchPattern";
  readonly command: PatternCommand;
  /** The seed curves and points, in pick order. */
  readonly entities: readonly string[];
  /** Rectangular: the lines the copies follow (null: sketch x, and square to the first direction). */
  readonly direction: string | null;
  readonly direction2: string | null;
  /** Circular: the point the copies turn about. */
  readonly center: string | null;
  /** The selection input a click in the sketch fills: 0 the entities, 1 the direction or the centre, 2 direction 2. */
  readonly input: 0 | 1 | 2;
  readonly count: string;
  readonly spacing: string;
  readonly count2: string;
  readonly spacing2: string;
  readonly angle: string;
  /** Alignment and reversal as upstream's dialog offers them: Center balances the copies about the original, Flip turns
   *  the direction (and the extra side of an even centred total). Left alignment is right flipped. */
  readonly centered: boolean;
  readonly centered2: boolean;
  readonly flip: boolean;
  readonly flip2: boolean;
  /** The pattern being edited (a glyph's double-click, Edit Pattern), else a new pattern. */
  readonly editing?: string;
}

/** The dialog for a new pattern (sketch_modify_ui.rs start): what is selected becomes its entities. */
export function newPatternDialog(command: PatternCommand, entities: readonly string[]): PatternDialogState {
  return {
    kind: "sketchPattern",
    command,
    entities: [...entities],
    direction: null,
    direction2: null,
    center: null,
    input: entities.length ? 1 : 0,
    count: command === "sketch.pattern.circular" ? "6" : "3",
    spacing: "20 mm",
    count2: "1",
    spacing2: "20 mm",
    angle: "360 deg",
    centered: false,
    centered2: false,
    flip: false,
    flip2: false,
  };
}

/** The dialog for an existing pattern, with its settings (sketch_modify_ui.rs edit_pattern). */
export function editPatternDialog(p: SketchPattern): PatternDialogState {
  const k = p.kind;
  const base = newPatternDialog(k.type === "circular" ? "sketch.pattern.circular" : "sketch.pattern.rectangular", p.entities);
  // Exact values: OK sends every field, so a rounded one would change a pattern nobody edited.
  const len = (v: number) => `${v} mm`;
  if (k.type === "circular") {
    return { ...base, editing: p.id, center: k.center, count: String(k.count), angle: `${k.angle} deg`, centered: k.alignment === "center", flip: k.reversed !== (k.alignment === "left") };
  }
  return {
    ...base,
    editing: p.id,
    direction: k.direction,
    direction2: k.direction2,
    count: String(k.count),
    spacing: len(k.spacing),
    count2: String(k.count2),
    spacing2: len(k.spacing2),
    centered: k.alignment === "center",
    centered2: k.alignment2 === "center",
    flip: k.reversed !== (k.alignment === "left"),
    flip2: k.reversed2 !== (k.alignment2 === "left"),
  };
}

/** A typed count: a whole number within its limits, else why not. */
function whole(label: string, text: string, min: number, max: number): number | string {
  const t = text.trim();
  if (!/^[-+]?\d+$/.test(t)) return /^[-+]?\d*[.,]\d+$/.test(t) ? `${label} must be a whole number` : `${label} must be a whole number ${unported().parameterExpressions}`;
  const n = Number(t);
  return n >= min && n <= max ? n : `${label} must be a whole number from ${min} to ${max}`;
}

/** Up and Down on a focused Quantity field (ui-kit fields.rs step_count, #18585): the count one more or one less, within
 *  its limits; null when the text is not a count or the step would leave them. */
export function stepCount(text: string, delta: 1 | -1, min: number, max: number): string | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t) + delta;
  return n >= min && n <= max ? String(n) : null;
}

/** The most a quantity may be with the other direction's quantity as typed (sketch_modify_ui.rs copies_left). */
export function quantityLimit(other: string): number {
  const n = Number(other.trim());
  return Number.isInteger(n) && n >= 1 ? Math.max(1, Math.floor(MAX_PATTERN_INSTANCES / n)) : MAX_PATTERN_INSTANCES;
}

/** The call the dialog makes, or why it cannot yet (sketch_modify_ui.rs commands). */
export function patternCall(d: PatternDialogState): OpCall | string {
  if (!d.entities.length) return "Select the sketch curves or points to pattern first";
  const edit = d.editing ? { pattern: d.editing } : {};
  if (d.command === "sketch.pattern.circular") {
    if (!d.center) return "Select the centre the pattern turns about";
    const n = whole("Quantity", d.count, 2, MAX_PATTERN_INSTANCES);
    if (typeof n === "string") return n;
    const angle = parseAngle(d.angle);
    if (angle === null) return `Total angle must be a number of degrees ${unported().parameterExpressions}`;
    if (!(Math.abs(angle) > 1e-9 && Math.abs(angle) <= 360)) return "Total angle must be more than 0 and at most 360 degrees";
    return { op: "sketch.edit", command: d.command, params: { ...edit, entities: [...d.entities], center: d.center, count: n, angle, alignment: d.centered ? "center" : "right", reversed: d.flip } };
  }
  const n1 = whole("Quantity", d.count, 1, MAX_PATTERN_INSTANCES);
  if (typeof n1 === "string") return n1;
  const n2 = whole("Quantity 2", d.count2, 1, MAX_PATTERN_INSTANCES);
  if (typeof n2 === "string") return n2;
  const s1 = parseLength(d.spacing), s2 = parseLength(d.spacing2);
  if (s1 === null) return `Spacing must be a length in mm ${unported().parameterExpressions}`;
  if (s2 === null) return `Spacing 2 must be a length in mm ${unported().parameterExpressions}`;
  if (n1 > 1 && Math.abs(s1) <= 1e-9) return "Spacing must be a non-zero number";
  if (n2 > 1 && Math.abs(s2) <= 1e-9) return "Spacing 2 must be a non-zero number";
  if (n1 * n2 > MAX_PATTERN_INSTANCES) return `Quantity and Quantity 2 together must make at most ${MAX_PATTERN_INSTANCES} instances`;
  // One instance is the original alone: a pattern with no copy has no glyph to open it by again.
  if (n1 * n2 < 2) return "Quantity and Quantity 2 together must make at least 2 instances";
  return {
    op: "sketch.edit",
    command: d.command,
    params: {
      ...edit,
      entities: [...d.entities],
      count: n1,
      spacing: s1,
      count2: n2,
      spacing2: s2,
      direction: d.direction,
      direction2: d.direction2,
      alignment: d.centered ? "center" : "right",
      alignment2: d.centered2 ? "center" : "right",
      reversed: d.flip,
      reversed2: d.flip2,
    },
  };
}

/** A click in the open sketch, into the dialog's active input (dialogs.rs selection inputs): an entity toggles in or out of
 *  the entities; a direction takes a line, the centre a point, and a second click on the same one clears it. A string says
 *  why the click does not fit. */
export function pickIntoPattern(d: PatternDialogState, sk: SketchView, hit: { kind: "skpoint" | "skcurve"; id: string }): Partial<PatternDialogState> | string {
  if (d.input === 0) {
    if (hit.id === ORIGIN) return "The sketch origin cannot be copied";
    return { entities: d.entities.includes(hit.id) ? d.entities.filter((x) => x !== hit.id) : [...d.entities, hit.id] };
  }
  if (d.command === "sketch.pattern.circular") {
    if (hit.kind !== "skpoint") return "Center: pick a sketch point (a circle's centre, the origin or a point)";
    return { center: d.center === hit.id ? null : hit.id };
  }
  const line = hit.kind === "skcurve" && sk.curves.some((c) => c.id === hit.id && c.type === "line");
  if (!line) return "Direction: pick a straight sketch line";
  const key = d.input === 1 ? "direction" : "direction2";
  return { [key]: d[key] === hit.id ? null : hit.id };
}
