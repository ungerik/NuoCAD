// The section in the viewport's status item, opened. Adapted from solidcraft crates/ui-egui/src/viewport_details.rs and
// viewport_status.rs at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0, taken under MIT; see NOTICE and
// ATTRIBUTION.md): what its card shows of a plane, and the command one change of it is. Pure: no DOM, no store.

import type { Vec3 } from "../../kernel/types";
import { add, dot, scale, sub } from "../../geom/vec3";
import type { SavedSection, SectionPlane, SectionState } from "../../ops/section";
import { NAMED_FRAMES } from "../../ops/sketchplane";
import { savedOf, sectionCoordinates } from "./dialog";

/** The origin planes by the axis they are across: X is YZ, Y is XZ, Z is XY. */
const ACROSS = ["YZ", "XZ", "XY"] as const;
export const CARD_AXES = ["X", "Y", "Z"] as const;
type Axis = 0 | 1 | 2;

/** Which origin plane a plane with the normal `n` is nearest, and the X and Y Angle that turn that one into it, in degrees
 *  to a hundredth (upstream section_turn). */
export function sectionTurn(n: Vec3): { readonly axis: Axis; readonly x: number; readonly y: number } {
  const axis = [0, 1, 2].reduce((a, b) => (Math.abs(n[b]!) >= Math.abs(n[a]!) ? b : a), 0) as Axis;
  const { xDir, yDir, normal } = NAMED_FRAMES[ACROSS[axis]]!;
  const s = Math.sign(dot(normal, n)), deg = (r: number) => Math.round((r * 18000) / Math.PI) / 100 + 0;
  return { axis, x: deg(Math.atan2(-s * dot(yDir, n), s * dot(normal, n))), y: deg(Math.asin(Math.max(-1, Math.min(1, s * dot(xDir, n))))) };
}

/** The normal of the origin plane across `axis`, turned by X Angle and Y Angle (upstream turned_normal). */
function turnedNormal(axis: Axis, xDeg: number, yDeg: number): Vec3 {
  const { xDir, yDir, normal } = NAMED_FRAMES[ACROSS[axis]]!, a = (xDeg * Math.PI) / 180, b = (yDeg * Math.PI) / 180;
  return add(add(scale(xDir, Math.sin(b)), scale(yDir, -Math.sin(a) * Math.cos(b))), scale(normal, Math.cos(a) * Math.cos(b)));
}

/** What the card shows of a plane of the section on show. */
export interface SectionCard {
  readonly axis: Axis;
  readonly distance: number;
  readonly x: number;
  readonly y: number;
  readonly flip: boolean;
  /** A slice's thickness; null for a plain cut. */
  readonly thickness: number | null;
}

export function sectionCard(c: Pick<SectionPlane, "origin" | "normal" | "slice">): SectionCard {
  const { normal, distance } = sectionCoordinates(c);
  return { ...sectionTurn(normal), distance, flip: dot(c.normal, normal) < 0, thickness: c.slice ?? null };
}

/** One change of the card. */
export type CardEdit = Partial<Omit<SectionCard, "thickness"> & { readonly thickness: number; readonly hatch: boolean }>;

/** The params of the `inspect.section` that `edit` is: the plane `c` moves, a saved section keeps it where the edit leaves
 *  it, beside its other planes, and a slice stays one. An angle turns it at the same distance from the origin; another axis keeps the distance. */
export function cardParams(section: SectionState, saved: readonly SavedSection[], c: SectionPlane, edit: CardEdit): Record<string, unknown> {
  const { normal: n, distance } = sectionCoordinates(c), was = sectionCard(c), name = savedOf(saved, c, section)?.name;
  let plane: { readonly origin: Vec3; readonly normal: Vec3 };
  if (edit.x !== undefined || edit.y !== undefined) {
    const to = turnedNormal(was.axis, edit.x ?? was.x, edit.y ?? was.y);
    // Turned the way the plane faced before, so the distance keeps its sign.
    const normal = scale(to, dot(to, n) < 0 ? -1 : 1);
    plane = { origin: scale(normal, distance), normal };
  } else {
    // The parallel plane through the origin, by the point that keeps the cut where it was in its own plane.
    const through = sub(c.origin, scale(n, distance));
    const normal = edit.axis === undefined ? n : ([0, 1, 2].map((k) => (k === edit.axis ? 1 : 0)) as unknown as Vec3);
    const base = edit.axis === undefined ? through : sub(through, scale(normal, dot(through, normal)));
    plane = { origin: add(base, scale(normal, edit.distance ?? distance)), normal };
  }
  return {
    plane,
    flip: edit.flip ?? was.flip,
    hatch: edit.hatch ?? section.hatch,
    replace: c.id,
    ...(name !== undefined ? { save: name } : {}),
    ...(c.slice !== undefined ? { slice: Math.max(0, edit.thickness ?? c.slice) } : {}),
  };
}

/** What the status item says of the section on show: its first plane's axis and distance, and how it is turned. */
export function sectionSetting(c: Pick<SectionPlane, "origin" | "normal">): string {
  // Turned at all, both angles are said, to a tenth (upstream section_setting).
  const { axis, distance, x, y } = sectionCard(c), deg = (v: number) => Math.round(v * 10) / 10 + 0;
  return `${CARD_AXES[axis]} · ${distance.toFixed(1)} mm${x || y ? ` · ${deg(x)}° / ${deg(y)}°` : ""}`;
}
