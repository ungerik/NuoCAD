// The cursor's coordinates in the open sketch (ui-egui tools.rs preview and sketch_cursor_readout.rs, upstream #11070,
// #9480): a sketch tool shows the point it would place, and with no tool running the readout shows where the pointer
// meets the sketch plane, or the exact place of a point of the sketch within 10 px. Both read "x mm, y mm" in the
// sketch's own X and Y with the Length decimals preference (prefs.rs show_mm, length_decimals, default 2), and start
// 26 px right and 10 px down from the pointer, clear of the system arrow (tool_cursor.rs READOUT). Preferences › Sketch
// › "Show the cursor's coordinates in a sketch" (sketch_cursor_coordinates, on by default) turns the idle readout off.
// UI only: it runs no command.
// Upstream read at solidcraft 578451de (ATTRIBUTION.md).

import { create } from "zustand";
import type { SketchView } from "../../ops/cadops";
import type { P2, Projector } from "../../sketch/geom";
import { lengthNumber, prefs, type Prefs } from "../prefs";

/** From the pointer's hot spot to the readout's top-left corner (tool_cursor.rs READOUT). */
export const READOUT = { x: 26, y: 10 } as const;

/** How near (screen px) the idle readout reads a sketch point's exact place: the active sketch's picking reach, 8 px plus
 *  its 2 px priority (sketch_cursor_readout.rs POINT_REACH). */
export const POINT_REACH = 10;

/** The readout's text for sketch point `p`. */
export function readoutText(p: P2, pr: Prefs = prefs()): string {
  return `${lengthNumber(p[0], pr)} mm, ${lengthNumber(p[1], pr)} mm`;
}

/** Where the pointer is over the model with no tool running (screen px), else null. */
export const useIdlePointer = create<{ at: { x: number; y: number } | null }>()(() => ({ at: null }));

/** The sketch coordinates the idle readout shows for the pointer at (x, y): the nearest point of the sketch within
 *  POINT_REACH, else `plane` (where the pointer's ray meets the sketch plane; null when it runs along it). `skipLinked`
 *  (Projected Geometries off, tools.ts hidesLinked): a linked point is not read (sketch_cursor_readout.rs). */
export function idlePoint(sk: SketchView, project: Projector, x: number, y: number, plane: P2 | null, skipLinked = false): P2 | null {
  let best: { at: P2; d: number } | null = null;
  for (const p of sk.points) {
    if (skipLinked && p.link !== undefined) continue;
    const s = project(p.pos);
    const d = s ? Math.hypot(s.x - x, s.y - y) : Infinity;
    if (Number.isFinite(d) && d < POINT_REACH && (!best || d < best.d)) best = { at: p.pos, d };
  }
  if (best) return best.at;
  return plane && Number.isFinite(plane[0]) && Number.isFinite(plane[1]) ? plane : null;
}
