// solid.chamfer's params (upstream ChamferParams and chamfer, crates/engine/src/cmd/features.rs at 0b976da3): the size of a
// flat bevel on a solid's edges, checked and turned into what the kernel takes. The edges are a fillet's (edgeRefs.ts).

import type { EntityRef } from "../log/document.js";
import { MIN_LENGTH_MM, type ChamferSize } from "../kernel/types.js";
import type { Expr } from "./cadops.js";

export interface SolidChamferParams {
  edges: EntityRef[] | { all: string };
  /** How far back from the edge the bevel starts, in mm: on both faces, or on the first with `distance2` or `angle`. */
  distance: Expr;
  /** The distance along the second face, in mm. */
  distance2?: Expr;
  /** The bevel's angle to the first face, in degrees: more than 0, less than 180. */
  angle?: Expr;
  /** Measure `distance` along the other face than the one that faces up most. An equal chamfer has no first face. */
  flip?: boolean;
  /** Upstream's switch for following a tangent chain, which NuoCAD always does: true or absent. */
  tangent_chain?: true;
  /** How the bevels close a corner where every edge meeting it is chamfered: `mitre` (the default; `miter` is an alias) runs
   *  them on until they meet in a point, `chamfer` cuts the corner off flat. Equal chamfers only for `chamfer`. */
  corner?: "mitre" | "miter" | "chamfer";
}

/** What a chamfer step records in `decided` since 2026-12-25: a corner it does not set is a mitre, as upstream's default.
 *  A step without it was made when every corner was cut flat, and stays so. */
export const MITRED = { corner: "mitre" } as const;

/** Upstream CHAMFER_CORNER_EQUAL_ONLY, for a live call and an edit. */
const CORNER_EQUAL_ONLY = "\"mitre\", or absent: a chamfered corner is built for equal-distance chamfers only, and a chamfer of two distances or an angle meets at its corners in a mitre";

/** The kernel's size for a chamfer's params (its expressions already numbers) and what its step recorded, or what is wrong
 *  with them. */
export function chamferSize(p: Readonly<Record<string, unknown>>, decided?: Readonly<Record<string, unknown>>): { ok: true; size: ChamferSize } | { ok: false; pointer: string; expected: string; value: unknown } {
  const bad = (key: string, expected: string) => ({ ok: false as const, pointer: `/${key}`, expected, value: p[key] });
  const { distance, distance2, angle, flip, tangent_chain: chain, corner } = p;
  const length = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= MIN_LENGTH_MM;
  if (!length(distance)) return bad("distance", `a number of at least ${MIN_LENGTH_MM} mm`);
  if (distance2 !== undefined && !length(distance2)) return bad("distance2", `a number of at least ${MIN_LENGTH_MM} mm`);
  if (angle !== undefined && !(typeof angle === "number" && angle > 0 && angle < 180)) return bad("angle", "the bevel's angle to the first face in degrees, more than 0 and less than 180");
  if (distance2 !== undefined && angle !== undefined) return bad("angle", "`distance2` or `angle`, not both");
  if (flip !== undefined && typeof flip !== "boolean") return bad("flip", "true or false");
  if (chain !== undefined && chain !== true) return bad("tangent_chain", "true, or absent: a chamfer always follows the edges that run smoothly on from a picked one (stopping at the picked edge is not ported)");
  if (corner !== undefined && corner !== "mitre" && corner !== "miter" && corner !== "chamfer") return bad("corner", "\"mitre\" or \"chamfer\"");
  if (corner === "chamfer" && (distance2 !== undefined || angle !== undefined)) return bad("corner", CORNER_EQUAL_ONLY);
  const meets = corner ?? decided?.["corner"] ?? "chamfer";
  return { ok: true, size: { distance, distance2: distance2 ?? null, angle: angle === undefined ? null : (angle * Math.PI) / 180, flip: flip === true, corner: meets === "chamfer" ? "chamfer" : "mitre" } };
}
