// Move Occurrence (step A1 of docs/plans/2026-11-18-extensions-mesh-assemblies.md): the fields of the dialog that moves a
// placed component, and the occurrence.move call they make. Upstream's Move/Copy of an occurrence drags a gizmo
// (ui-egui dialogs_assembly.rs); NuoCAD's dialog takes typed values: a translation and a turn about one axis through
// the placement's origin, in the parent's frame or in world axes, as occurrence.move takes them.

import type { OpCall } from "../../runtime/protocol";

export interface MoveOccurrenceState {
  readonly kind: "moveOccurrence";
  /** The occurrence id, and its name for the title. */
  readonly occurrence: string;
  readonly name: string;
  readonly space: "local" | "world";
  /** As typed, in mm. */
  readonly x: string;
  readonly y: string;
  readonly z: string;
  readonly axis: "X" | "Y" | "Z";
  /** As typed, in degrees. */
  readonly angle: string;
  /** Where the placement's own origin stands in its parent (the turn is about it): from occurrence.properties. */
  readonly origin: readonly [number, number, number];
  readonly grounded: boolean;
  readonly path?: readonly string[];
}

export function newMoveOccurrence(occurrence: string, name: string, origin: readonly [number, number, number], grounded: boolean, path?: readonly string[]): MoveOccurrenceState {
  return { kind: "moveOccurrence", occurrence, name, space: "local", x: "0", y: "0", z: "0", axis: "Z", angle: "0", origin, grounded, ...(path ? { path } : {}) };
}

/** The occurrence.move call the fields make, or why they make none. */
export function moveOccurrenceCall(d: MoveOccurrenceState): OpCall | string {
  const read = (label: string, text: string): number | string => {
    const v = Number(text.trim().replace(/\s*(mm|deg|°)$/i, ""));
    return text.trim() !== "" && Number.isFinite(v) ? v : `${label} must be a number`;
  };
  const values = [read("X", d.x), read("Y", d.y), read("Z", d.z), read("Angle", d.angle)];
  const bad = values.find((v): v is string => typeof v === "string");
  if (bad) return bad;
  const [x, y, z, angle] = values as number[];
  const translate = x !== 0 || y !== 0 || z !== 0;
  const turn = angle !== 0;
  if (!translate && !turn) return "type a distance or an angle";
  const axis = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] }[d.axis];
  const params: Record<string, unknown> = {
    occurrence: d.occurrence,
    ...(d.path ? { path: [...d.path] } : {}),
    ...(d.space === "world" ? { space: "world" } : {}),
    ...(translate ? { translate: [x, y, z] } : {}),
    // About the placement's own origin in the parent's frame (local); world turns are about the world's origin.
    ...(turn ? { axis, angle: `${angle} deg`, ...(d.space === "local" ? { origin: [...d.origin] } : {}) } : {}),
    ...(d.grounded ? { move_grounded: true } : {}),
  };
  return { op: "execute", id: "occurrence.move", params };
}
