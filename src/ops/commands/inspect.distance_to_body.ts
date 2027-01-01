// inspect.distance_to_body (upstream crates/engine/src/cmd/inspect.rs distance_to_body at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6, #33131; behaviour re-implemented from reading, see ATTRIBUTION.md): how far
// 1 to 256 points lie from the skin of a closed exact body, negative inside its material, with the closest point of the
// skin and the face there. Its parameters, limits, refusals and result fields are upstream's.
//
// Where NuoCAD differs:
// - `face` is a reference {step, role}, as every reply here names a face, where upstream gives one persistent name. It is
//   null where the design has no name that leads back to that face alone; upstream refuses the whole call then.
// - A body that names none is UnresolvedReference listing the bodies (upstream: "no body `n`").
// - A body's name may be as long as a further place's world name gets (inspect.compare.ts); upstream takes 512 bytes.
// - Points lie within the modelling range of every NuoCAD coordinate; upstream takes them up to 1e9 mm.
// - Of several faces that meet at the closest point (an edge, a corner), the first in the body's face order is named.

import { KernelFailure, type PointToSkin } from "../../kernel/types.js";
import { isMeshBody } from "../../kernel/meshbody.js";
import { badParams, fail, kernelFailed, ok, unresolvedReference } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, nullable, number, object, point3, string, text, type Infer } from "../schema.js";
import { worldState } from "../worldBodies.js";
import { MAX_WORLD_NAME } from "./inspect.compare.js";

const ID = "inspect.distance_to_body";
/** Upstream's limit (DISTANCE_TO_BODY_CONTRACT). */
export const MAX_POINTS = 256;

const params = object({
  body: text(MAX_WORLD_NAME, "a closed exact body, by name (a further place of a component's body by its world name, \"Block (Bracket:2)\")"),
  points: array(point3("[x, y, z] in the design's space, in mm"), { min: 1, max: MAX_POINTS }, "the points to measure from"),
});

const result = object({
  body: string("the body measured to"),
  results: array(
    object({
      distance_mm: number("how far the point is from the body's skin: negative inside the material, 0 on the skin, positive outside (in a hole or a cavity too)"),
      closest: point3("the point of the skin closest to it"),
      face: nullable(object({ step: string(), role: string() }), "the face at the closest point; null when no name leads to it alone"),
    }),
    {},
    "one entry a point, in the order given",
  ),
});

export type DistanceToBodyParams = Infer<typeof params>;
export type DistanceToBodyResult = Infer<typeof result>;

export const inspectDistanceToBody = defineCommand({
  id: ID,
  effects: "read-only",
  summary: "How far 1 to 256 points lie from a solid's skin, negative inside its material, with the closest point of the skin and the face there: checks a wall's thickness at a spot or how far a point stands clear.",
  params,
  result,
  supported: ["body (a closed exact body by name; a further place of a component's body by its world name, \"Block (Bracket:2)\")", "points (1 to 256 [x, y, z] in mm, in the design's space)"],
  rejected: ["mesh bodies and open surface bodies (no exact inside)"],
  read: (p, doc) => {
    const world = worldState(doc.state, doc.replayer);
    const b = world.bodies.get(p.body);
    if (!b) return fail({ ...unresolvedReference(p.body, p.body, [...world.bodies.keys()], "bodies"), context: { pointer: "/body", ref: p.body, candidates: [...world.bodies.keys()] } });
    if (isMeshBody(b.body) || !doc.replayer.measure(b.body).closed) return fail(badParams(ID, "/body", "a closed exact body: signed distance requires a closed exact body with faces", p.body));
    let found: readonly PointToSkin[];
    try {
      found = doc.replayer.signedDistances(b.body, p.points);
    } catch (e) {
      if (!(e instanceof KernelFailure)) throw e;
      return fail(kernelFailed(ID, `could not measure an exact distance to ${p.body}: ${e.detail}`, "move the point it names a little, or leave it out", e));
    }
    const names = new Map([...new Set(found.map((f) => f.face))].map((k) => [k, doc.replayer.facesNamed(world, p.body, [k])[0] ?? null]));
    return ok({ body: p.body, results: found.map((f) => ({ distance_mm: f.distance, closest: f.closest, face: names.get(f.face) ?? null })) });
  },
});
