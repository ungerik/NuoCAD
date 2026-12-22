// References to a step's edges as params name them: an edge reference and a fillet's edge list.

import type { EntityRef } from "../log/document.js";

/** An edge reference: exactly `{step, role}` or `{step, index}` (a non-negative integer); any other key is refused. */
export function isEdgeRef(r: unknown): r is EntityRef {
  if (r === null || typeof r !== "object" || Array.isArray(r)) return false;
  const o = r as Record<string, unknown>;
  if (typeof o["step"] !== "string" || Object.keys(o).some((k) => k !== "step" && k !== "role" && k !== "index")) return false;
  if (o["role"] !== undefined) return typeof o["role"] === "string" && o["index"] === undefined;
  return Number.isInteger(o["index"]) && (o["index"] as number) >= 0;
}

/** The commands that replace a solid's edges with a face each: their `edges` are parseFilletEdges's, their index picks are
 *  recorded, and they follow their body alike. */
export const EDGE_BLENDS: ReadonlySet<string> = new Set(["solid.fillet", "solid.chamfer"]);

/** Fillet or chamfer edges: a non-empty list of edge references, or `{all: <step>}` (one reference naming the body's step); null otherwise. */
export function parseFilletEdges(edges: unknown): { refs: EntityRef[]; all: boolean } | null {
  if (Array.isArray(edges)) return edges.length > 0 && edges.every(isEdgeRef) ? { refs: edges as EntityRef[], all: false } : null;
  if (edges !== null && typeof edges === "object" && Object.keys(edges).length === 1 && typeof (edges as { all?: unknown }).all === "string") return { refs: [{ step: (edges as { all: string }).all }], all: true };
  return null;
}
