// inspect.gap (NuoCAD's own, no upstream id; docs/plans/2026-12-16-clearance-requirements.md, R1b): the gap between two
// bodies, or chosen faces of each, as a clearance requirement measures it: the shortest 3D distance, or with `along` how
// far the first travels along a direction before it touches the second (the axial gap above a part, not the one at its
// side). A read, so a person or an agent can try a requirement's measure before writing one.

import { measureGap } from "../clearance.js";
import { badParams, fail, ok, unresolvedReference } from "../errors.js";
import { worldState } from "../worldBodies.js";
import { defineCommand } from "../registry.js";
import { array, bodyRef, nullable, number, object, oneOf, optional, point3, string, text, tuple, union, type Infer } from "../schema.js";

const faceRef = object({ step: text(200, "the step whose topology names the face (get_state lists them)"), role: text(200, "the face's role in that step's topology") });
const faces = (which: string) => optional(nullable(array(faceRef, { min: 1, max: 1000 }, `only these faces of ${which} take part (default: the whole body)`)));

/** A direction: a world axis, a vector, or a flat face's outward normal. */
export const alongSchema = union(
  [
    oneOf(["x", "y", "z", "-x", "-y", "-z"], "a world axis"),
    tuple([number(), number(), number()], "a vector (not zero)"),
    object({ normal: faceRef }, "the outward normal of a flat face of either body, by {step, role}: the direction turns with the part"),
  ],
  'a world axis ("x", "-z", …), a vector [x, y, z] or {normal: {step, role}}',
  "measure how far `a` travels along this direction before it touches `b` (default: the shortest 3D distance)",
);

const params = object({
  a: text(undefined, "the body that moves along the direction, by name (a further place of a component's body by its world name)"),
  b: text(undefined, "the body it moves toward, by name (a further place of a component's body by its world name)"),
  a_faces: faces("a"),
  b_faces: faces("b"),
  along: optional(nullable(alongSchema)),
});

const side = object({
  maker: string("the step that made the body"),
  faces: array(object({ step: string(), role: string() }), {}, "the faces at the point"),
  at: point3(),
});

const result = object({
  measured: oneOf(["shortest_3d", "along"], "what the gap is: the shortest 3D distance, or the travel along `along`"),
  along: nullable(point3("the direction, a unit vector")),
  gap_mm: nullable(number("the gap; null when the bodies overlap, a face is lost or the gap is not known")),
  shortest_mm: nullable(number("the shortest 3D distance between the operands, beside a directional gap")),
  overlap_mm3: nullable(number("the volume the whole bodies share: they overlap, so there is no gap")),
  from: nullable(point3("where a touches b first, on a")),
  to: nullable(point3("where a touches b first, on b")),
  a_side: nullable(side),
  b_side: nullable(side),
  unknown: nullable(string("why the gap is not known (nothing of b ahead of a, an open body, a curved face as a direction)")),
  lost: nullable(object({ side: oneOf(["a", "b", "along"]), ref: object({ step: string(), role: string() }), error: string(), candidates: array(string()) }, "a named face the design no longer has")),
});

export type GapParams = Infer<typeof params>;
export type GapResult = Infer<typeof result>;

export const inspectGap = defineCommand({
  id: "inspect.gap",
  effects: "read-only",
  summary: "The gap between two bodies or chosen faces of each: the shortest 3D distance, or how far the first travels along a direction before it touches the second, with the faces where they meet; none when the bodies overlap.",
  params,
  result,
  supported: ["a, b (bodies by name; a further place of a component's body by its world name, \"Block (Bracket:2)\")", "a_faces, b_faces ({step, role}: only these faces)", "along (a world axis, a vector or a flat face's normal)"],
  check: (p) => (p.a === p.b ? badParams("inspect.gap", "/b", "another body than `a`: a body has no gap to itself", p.b) : null),
  read: (p, doc) => {
    // The bodies where the world shows them (step A1): a further place of a component's body by its world name,
    // "Block (Bracket:2)".
    const world = worldState(doc.state, doc.replayer);
    for (const k of ["a", "b"] as const) if (!world.bodies.has(p[k])) return fail({ ...unresolvedReference(p[k], p[k], [...world.bodies.keys()], "bodies"), context: { pointer: `/${k}`, ref: p[k], candidates: [...world.bodies.keys()] } });
    const m = measureGap(world, doc.replayer, { name: p.a, ...(p.a_faces ? { faces: p.a_faces } : {}) }, { name: p.b, ...(p.b_faces ? { faces: p.b_faces } : {}) }, p.along ?? undefined);
    const { nominal_mm, ...rest } = m;
    return ok({ ...rest, gap_mm: nominal_mm });
  },
});
