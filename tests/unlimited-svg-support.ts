// The inverse of modelToImage (src/compute/unlimitedSvg.ts), for the tests that write a model's answer.

import type { Affine, PadGeometry } from "../src/compute/unlimitedSvg.js";

/** The map from a picture's pixels to the model's units (its viewBox `vb`, standing for the padded square). */
export function imageToModel(vb: readonly [number, number, number, number], pad: PadGeometry, w: number, h: number): Affine {
  const [vx, vy, vw, vh] = vb;
  const kx = (pad.dw / w) * (vw / pad.side), ky = (pad.dh / h) * (vh / pad.side);
  return [kx, 0, 0, ky, vx + pad.dx * (vw / pad.side), vy + pad.dy * (vh / pad.side)];
}
