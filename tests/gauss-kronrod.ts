// OCCT's own integration through replicad, a measure apart from the kernel under test.

import { getOC } from "replicad";
import type { PilotCadOps } from "../src/ops/cadops.js";
import type { ReplayState } from "../src/ops/replay.js";

/** Body `name`'s volume and centre of mass by OCCT's Gauss–Kronrod integration run to 1e-12, apart from the kernel's
 *  own choice of integration (volumeProperties): the reference a body's measures are checked against. */
export function gaussKronrod(ops: PilotCadOps, name: string): { volume: number; centre: [number, number, number] } {
  const body = (ops as unknown as { state: ReplayState }).state.bodies.get(name)!.body as unknown as { shape: { wrapped: unknown } };
  const o = getOC() as unknown as {
    GProp_GProps: new () => { Mass(): number; CentreOfMass(): { X(): number; Y(): number; Z(): number; delete(): void }; delete(): void };
    BRepGProp: { VolumePropertiesGK(s: unknown, p: unknown, eps: number, onlyClosed: boolean, isUseSpan: boolean, cgFlag: boolean, iFlag: boolean, skipShared: boolean): number };
  };
  const props = new o.GProp_GProps();
  try {
    o.BRepGProp.VolumePropertiesGK(body.shape.wrapped, props, 1e-12, false, true, true, false, false);
    const c = props.CentreOfMass();
    try {
      return { volume: props.Mass(), centre: [c.X(), c.Y(), c.Z()] };
    } finally {
      c.delete();
    }
  } finally {
    props.delete();
  }
}
