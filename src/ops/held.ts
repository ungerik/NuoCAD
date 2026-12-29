// Which bodies a design still has, so that the kernel can free the others (docs/kernel-api.md, "Who holds a body").
//
// A body is held where some object can still reach it: a memo entry, a state, a file that was read, a kept comparison. This
// walks from the design to every one, in place of counting at each of those places, where one forgotten hold would free a
// body that a later step reads. What an object does not list, the walk is told: a replayer's bodies that are kept beside
// their source (Replayer.keptBeside). It can't see into a closure or another WeakMap, so no body may be kept in one alone.

import type { Body } from "../kernel/types.js";
import { Replayer } from "./replay.js";

const isBody = (x: object): x is Body => (x as Partial<Body>).__brand === "Body";
/** A body's names and measures, by far the most of what a design keeps, and no body among them. */
const isTopology = (x: object): boolean => "faces" in x && "edges" in x && "vertices" in x && Object.keys(x).length === 3;

/** Every body that `roots` reach. `skip`: objects that hold the bodies of others too, a kernel above all. */
export function heldBodies(roots: readonly unknown[], skip: readonly unknown[] = []): Set<Body> {
  const seen = new Set<unknown>(skip), held = new Set<Body>(), replayers: Replayer[] = [], waiting: object[] = [];
  const visit = (x: unknown): void => {
    if (typeof x !== "object" || x === null || seen.has(x)) return;
    seen.add(x);
    if (isBody(x)) held.add(x);
    if (!ArrayBuffer.isView(x) && !isTopology(x)) waiting.push(x);
  };
  const walk = (): void => {
    for (let x = waiting.pop(); x; x = waiting.pop()) {
      if (x instanceof Replayer) replayers.push(x);
      if (Array.isArray(x)) {
        // A list of numbers or texts, as a polyline is, says so with its first.
        if (typeof x[0] === "object" || typeof x.at(-1) === "object") x.forEach(visit);
      } else if (x instanceof Map) for (const [k, v] of x) visit(k), visit(v);
      else if (x instanceof Set) x.forEach(visit);
      else for (const k of Object.keys(x)) visit((x as Record<string, unknown>)[k]);
    }
  };
  roots.forEach(visit);
  walk();
  // What is kept beside a body can be the source of another: a placed copy of a mirror image. A set gives what is added
  // while it is read, too.
  for (const body of held) {
    for (const r of replayers) for (const x of r.keptBeside(body)) visit(x);
    walk();
  }
  return held;
}
