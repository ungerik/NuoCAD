// inspect.edges (NuoCAD's own, no upstream id; docs/plans/2026-12-27-selection-tools.md): how a body's edges and faces
// hang together. The select-by-rule commands (src/view/selectRules.ts) work from it, in the tab and without one: which
// faces an edge lies between, how sharply they turn there and to which side, which edges are straight, and each face's
// outline in order. Upstream's commands ask its kernel the same in the engine (crates/engine/src/cmd/edit.rs).

import { isMeshBody } from "../../kernel/meshbody.js";
import { ok, unresolvedReference, fail } from "../errors.js";
import { defineCommand } from "../registry.js";
import { array, bodyRef, flag, integer, nullable, number, object, point3, string, tuple, type Infer } from "../schema.js";

const params = object({ body: bodyRef("the body, by name") });

const result = object({
  body: string("the body's name"),
  closed: flag("a solid; false for a surface body"),
  mesh: flag("a mesh body: it has no edges or faces a command can name, so both lists are empty"),
  edges: array(
    object({
      faces: array(integer(), {}, "the faces beside it, by index: two, or one for an open edge or a seam its face uses twice"),
      line: nullable(tuple([point3(), point3()]), "the ends of a straight edge, else null"),
      turn_deg: nullable(number(), "how far the faces' normals turn across the edge at its sharpest point, in degrees (0: they run on smoothly); null when it is not between two faces"),
      convex: nullable(flag(), "whether the corner points outward; null when that cannot be told"),
    }),
    {},
    "every edge, by its index (the index a selection and get_state give)",
  ),
  faces: array(
    object({ flat: flag(), loops: array(array(integer()), {}, "the edges round it in order, the outer loop first; a seam stands twice") }),
    {},
    "every face, by its index",
  ),
});

export type EdgesParams = Infer<typeof params>;
export type EdgesResult = Infer<typeof result>;

export const inspectEdges = defineCommand({
  id: "inspect.edges",
  effects: "read-only",
  summary: "How a body's edges and faces hang together: the faces beside each edge, how sharply they turn there and whether outward, which edges are straight, and the loops of edges round each face.",
  params,
  result,
  supported: ["body (one body by name)"],
  rejected: [],
  own: true,
  read: (p, doc) => {
    const at = doc.state.bodies.get(p.body);
    if (!at) return fail({ ...unresolvedReference(p.body, p.body, [...doc.state.bodies.keys()], "bodies"), context: { pointer: "/body", ref: p.body, candidates: [...doc.state.bodies.keys()] } });
    const { edges, faces } = doc.replayer.edgeTopology(at.body);
    return ok({
      body: p.body,
      closed: doc.replayer.measure(at.body).closed,
      mesh: isMeshBody(at.body),
      edges: edges.map((e) => ({ faces: [...e.faces], line: e.line ? [e.line[0], e.line[1]] : null, turn_deg: e.turn, convex: e.convex })),
      faces: faces.map((f) => ({ flat: f.flat, loops: f.loops.map((l) => [...l]) })),
    });
  },
});
