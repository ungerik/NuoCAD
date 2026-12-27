// Bodies in what a GeometryKernel method takes and gives: found wherever they stand and exchanged for others, which the
// pairs of tests/kernel-gate/pair.ts and an adapter with bodies of its own need.

import type { Body } from "../../src/kernel/types.js";

const isBody = (x: unknown): x is Body => typeof x === "object" && x !== null && (x as Partial<Body>).__brand === "Body";

/** Every body in `value`, by the path it stands at (`body`, `shapes.0.body`). */
export function bodiesIn(value: unknown, path = ""): { readonly path: string; readonly body: Body }[] {
  if (isBody(value)) return [{ path, body: value }];
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return [];
  return Object.entries(value).flatMap(([k, v]) => bodiesIn(v, path ? `${path}.${k}` : k));
}

/** `value` with every body exchanged for `other(body)`; what holds none is handed on as it is, and nothing is changed in
 *  place. */
export function exchangeBodies<T>(value: T, other: (body: Body) => Body): T {
  if (isBody(value)) return other(value) as T;
  if (typeof value !== "object" || value === null || ArrayBuffer.isView(value)) return value;
  if (Array.isArray(value)) {
    const out = value.map((v) => exchangeBodies<unknown>(v, other));
    return (out.some((v, i) => v !== value[i]) ? out : value) as T;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) return value;
  const entries = Object.entries(value).map(([k, v]) => [k, exchangeBodies<unknown>(v, other)] as const);
  return entries.some(([k, v]) => v !== (value as Record<string, unknown>)[k]) ? (Object.fromEntries(entries) as T) : value;
}
