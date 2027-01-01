// Requests and answers as NuoCAD's kernel module has them, bodies as ids: what the checks of the module's interface compare
// its types and schemas with.

import type { BodyId, Request } from "../../src/kernel/generated/api.js";
import { isMeshBody } from "../../src/kernel/meshbody.js";
import type { Body } from "../../src/kernel/types.js";
import type { Call } from "./every.js";

/** Bodies as ids, which are given as a session numbers its own; a mesh body as its triangles. */
export type Wired = (value: unknown) => unknown;

export function wired(): Wired {
  const ids = new WeakMap<Body, BodyId>();
  let serial = 0;
  const wire: Wired = (x) => {
    if (typeof x !== "object" || x === null || ArrayBuffer.isView(x)) return x;
    if ((x as Partial<Body>).__brand === "Body") {
      const body = x as Body;
      if (isMeshBody(body)) return { positions: body.mesh.positions, indices: body.mesh.indices };
      if (!ids.has(body)) ids.set(body, { session: 1, serial: ++serial });
      return ids.get(body);
    }
    if (Array.isArray(x)) return x.map(wire);
    return Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).map(([k, v]) => [k, wire(v)]));
  };
  return wire;
}

export const requestOf = (wire: Wired, { request }: Call): Request => wire(request) as Request;

/** What the module answered. A STEP file, the only text any operation gives, crosses as bytes. */
export const answerOf = (wire: Wired, { answer }: Call): unknown => (typeof answer === "string" && answer.startsWith("ISO-10303") ? new TextEncoder().encode(answer) : wire(answer));
