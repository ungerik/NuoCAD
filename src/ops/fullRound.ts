// solid.fillet with `type: "full_round"` (upstream #36400, crates/engine/src/cmd/features.rs and
// crates/doc/src/eval_full_round.rs at 0b976da3): the end between two parallel sides made one half round, its radius half
// the distance between them. Upstream picks the three faces by points on them; NuoCAD names them by reference.

import type { EntityRef } from "../log/document.js";
import type { Expr } from "./cadops.js";
import { parseFaceRef } from "./sketchplane.js";

/** What solid.fillet takes: edges and their radius, or the three faces of a full round. */
export type SolidFilletParams =
  | { type?: "constant"; edges: EntityRef[] | { all: string }; radius: Expr; faces?: undefined }
  | { type: "full_round"; faces: EntityRef[]; edges?: undefined; radius?: undefined };

/** The keys solid.fillet takes. */
export const FILLET_KEYS = ["type", "edges", "radius", "faces"] as const;

/** Whether a step's or a call's params make a full round of a solid.fillet. */
export function isFullRound(command: string, params: unknown): boolean {
  return command === "solid.fillet" && params !== null && typeof params === "object" && (params as Record<string, unknown>)["type"] === "full_round";
}

/** Which param of a full round is wrong, and what it should be; null when none is. */
export function fullRoundError(p: Readonly<Record<string, unknown>>): { pointer: string; expected: string; value: unknown } | null {
  const extra = Object.keys(p).find((k) => k !== "type" && k !== "faces" && p[k] !== undefined);
  if (extra !== undefined) return { pointer: `/${extra}`, expected: `absent: a full round takes three faces and sets its own radius. Omit \`${extra}\``, value: p[extra] };
  const faces = p["faces"];
  if (Array.isArray(faces) && faces.length === 3 && faces.every((f) => parseFaceRef(f))) return null;
  return { pointer: "/faces", expected: "three faces {step, role} or {step, index}: a full round takes three flat faces in order: a side, the end to round and the parallel side", value: faces };
}
