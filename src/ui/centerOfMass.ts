// The Center of Mass dialog's logic (NuoCAD's own window over inspect.center_of_mass; upstream runs it on the selection
// without one): what the design, or the bodies picked, weigh, every placement counted, and where the centre is, marked in
// the view with a cross. A body nobody gave a material is named, since it weighs as Default.

import type { CenterOfMassResult } from "../ops/commands/inspect.center_of_mass";
import type { Vec3 } from "../kernel/types";
import { useStore, type Overlay, type Sel } from "./store";
import { massText } from "./weights";

export interface CenterOfMassState {
  readonly kind: "centerOfMass";
  /** The bodies picked; none: all of the design. */
  readonly bodies: readonly string[];
}

export function newCenterOfMassDialog(selection: readonly Sel[]): CenterOfMassState {
  return { kind: "centerOfMass", bodies: [...new Set(selection.flatMap((x) => (x.kind === "body" || x.kind === "face" || x.kind === "edge" ? [x.body] : [])))] };
}

export async function readCenterOfMass(bodies: readonly string[]): Promise<{ readonly result: CenterOfMassResult; readonly revision: number } | { readonly error: string }> {
  const r = await useStore.getState().read("inspect.center_of_mass", bodies.length ? { bodies: [...bodies] } : {});
  return r.ok ? { result: r.value as CenterOfMassResult, revision: r.revision ?? 0 } : { error: r.error.what };
}

/** One row per body: how many placements of it count and what they weigh together. */
export function massRows(r: CenterOfMassResult): { readonly name: string; readonly places: number; readonly material: string; readonly mass: string }[] {
  const rows = new Map<string, { places: number; material: string; grams: number }>();
  for (const b of r.bodies) {
    const row = rows.get(b.body) ?? { places: 0, material: b.material, grams: 0 };
    rows.set(b.body, { ...row, places: row.places + 1, grams: row.grams + b.mass_g });
  }
  return [...rows].map(([name, x]) => ({ name, places: x.places, material: x.material, mass: massText(x.grams) }));
}

/** The bodies that do not count, each once with why. */
export function skippedRows(r: CenterOfMassResult): { readonly name: string; readonly reason: string }[] {
  return [...new Map(r.skipped.map((x) => [x.body, { name: x.body, reason: x.reason }])).values()];
}

/** The centre in words; what rounds to nothing is 0.00, not -0.00. */
export function centerText(center: Vec3): string {
  return `${center.map((v) => v.toFixed(2).replace(/^-(0\.00)$/, "$1")).join(", ")} mm`;
}

/** A cross at the centre, as long each way as a sixth of `size` (the bodies' largest side, mm). */
export function centerOverlay(center: Vec3, revision: number, size: number): Overlay {
  const arm = Math.max(size / 6, 1);
  return {
    revision,
    meshes: [],
    gaps: [0, 1, 2].map((i) => {
      const end = (sign: number): [number, number, number] => [center[0] + (i === 0 ? sign * arm : 0), center[1] + (i === 1 ? sign * arm : 0), center[2] + (i === 2 ? sign * arm : 0)];
      return { from: end(-1), to: end(1), ok: true };
    }),
  };
}
