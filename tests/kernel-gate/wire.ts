// Calls of a GeometryKernel as the requests and answers they are to NuoCAD's kernel module, bodies as ids: what the checks
// of the module's interface compare its types and schemas with.

import { isMeshBody, meshBody } from "../../src/kernel/meshbody.js";
import type { Answers, BodyId, Notice, Request } from "../../src/kernel/generated/api.js";
import { REQUESTS, type Bodies, type Method } from "../../src/kernel/requests.js";
import type { Body } from "../../src/kernel/types.js";
import type { Call } from "./every.js";

/** Bodies with ids, as a session numbers its own. */
export function numbered(): Bodies {
  const ids = new WeakMap<Body, BodyId>(), bodies = new Map<number, Body>();
  const id = (body: Body): BodyId => {
    if (isMeshBody(body)) throw new Error("a mesh body has no id");
    let is = ids.get(body);
    if (!is) {
      is = { session: 1, serial: bodies.size + 1 };
      ids.set(body, is);
      bodies.set(is.serial, body);
    }
    return is;
  };
  return {
    id,
    body: ({ serial }) => bodies.get(serial)!,
    mesh: (body) => (isMeshBody(body) ? body.mesh : null),
    meshBody,
  };
}

export const requestOf = (b: Bodies, { method, args }: Call): Request =>
  (REQUESTS[method].request as (b: Bodies, ...args: readonly unknown[]) => Request)(b, ...args);

/** What the module would answer for the result a call had. */
export function answerOf(b: Bodies, { result }: Call): Answers[Method] {
  const wired = (x: unknown): unknown => {
    if (typeof x !== "object" || x === null || ArrayBuffer.isView(x)) return x;
    if ((x as Partial<Body>).__brand === "Body") return b.mesh(x as Body) ?? b.id(x as Body);
    if (Array.isArray(x)) return x.map(wired);
    return Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).map(([k, v]) => [k, wired(v)]));
  };
  // A STEP file, the only text any method gives, crosses as bytes.
  return (typeof result === "string" && result.startsWith("ISO-10303") ? new TextEncoder().encode(result) : wired(result)) as Answers[Method];
}

/** The answer as the caller gets it. */
export const resultOf = (b: Bodies, method: Method, answer: unknown): unknown =>
  (REQUESTS[method].answer as (b: Bodies, answer: unknown, notices: readonly Notice[]) => unknown)(b, answer, []);
