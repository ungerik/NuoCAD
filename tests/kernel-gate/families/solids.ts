// Solids and what is read off a body: the first of the six families of step KM2 of
// docs/plans/2026-12-27-occt-kernel-module.md, how two adapters' results of its methods are compared.

import type { FAMILIES } from "../../../src/kernel/generated/api.js";
import type { Tessellation } from "../../../src/kernel/types.js";
import { made, type Comparison, type Rules } from "../compare.js";

type Family = (typeof FAMILIES)["solids"][number];

/** What of a curve or a path is no length: directions, angles and weights. */
export const CURVE = { normal: "relative", x: "relative", y: "relative", weights: "relative" } as const;
/** An arc of a path also has its angles, in fields that other results use for places. */
export const PIECE = { ...CURVE, start: "relative", end: "relative" } as const;

const exact = (what: string) => (c: Comparison, a: unknown, b: unknown): void => void c.exact(what, a, b);

export const SOLIDS: Rules<Family> = {
  primitive: made,
  extrude: made,
  boolean: (c, a, b) => {
    c.fields("the result", a, b);
    c.exact("whether anything is left", a.body !== null, b.body !== null);
    c.exact("solids", a.pieces, b.pieces);
    c.topology(a.topology, b.topology);
  },
  lumps: (c, a, b) => void c.exact("separate solids", a.length, b.length),
  transform: () => undefined,
  faceSetTool: (c, a, b) => c.like("the tool", a, b, { added: "exact" }),
  faceSlab: made,
  measure: (c, a, b) => c.measures(a, b),
  topology: (c, a, b) => c.topology(a, b),
  tessellate: (c, a, b, args) => c.mesh(a, b, typeof args[2] === "number" ? args[2] : 0.01),
  triangles: (c, a, b, args) => {
    // One face of a closed mesh: what a print mesh is but for its faces. That one has 32-bit places, so both are read from
    // the first point of today's: far from the origin they would lose what double precision is there for.
    const from = a.positions.slice(0, 3);
    const whole = (m: typeof a): Tessellation => ({ purpose: "print", positions: Float32Array.from(m.positions, (x, i) => x - from[i % 3]!), indices: m.indices, faces: [{ start: 0, count: m.indices.length, center: [0, 0, 0] }] });
    c.exact("points in double precision", a.positions instanceof Float64Array, b.positions instanceof Float64Array);
    c.mesh(whole(a), whole(b), args[1] as number);
  },
  edgeCurve: (c, a, b) => c.like("the curve", a, b, CURVE),
  edgePieces: (c, a, b) => c.like("the pieces", a, b, PIECE),
  edgesAt: (c, a, b) => {
    if (!c.exact("edges there", a.length, b.length)) return;
    a.forEach(({ pieces, ...x }, i) => {
      const { pieces: others, ...y } = b[i]!;
      c.like(`edge ${i}`, x, y, { ...CURVE, dir: "relative" });
      c.like(`edge ${i}, its pieces`, pieces, others, PIECE);
    });
  },
  edgeEnds: (c, a, b) => c.like("the ends", a, b, { startDir: "relative", endDir: "relative" }),
  edgeTopology: (c, a, b) => c.like("how the parts hang together", a, b, { faces: "exact", loops: "exact", turn: "relative" }),
  faceGeometry: (c, a, b) => c.like("the face", a, b, CURVE),
  faceSurfaces: (c, a, b) => c.surfaces(a, b),
  faceDescriptors: (c, a, b) => c.like("the faces", a, b, { area: "relative", direction: "relative" }),
  facesAt: exact("the faces there"),
  facesAmong: (c, a, b) => c.like("the faces", a, b, { area: "relative", round: "exact", beside: "exact", axes: "relative" }),
  faceInside: (c, a, b) => c.like("the point", a, b),
  faceNormal: (c, a, b) => c.like("the normal", a, b, {}, "relative"),
  faceNearest: (c, a, b) => c.like("the point", a, b, { normal: "relative" }),
  smoothFaces: exact("the faces across smooth edges"),
  holds: exact("whether it holds the point"),
  where: exact("where the points lie"),
  meets: exact("whether they meet"),
  distance: (c, a, b) => c.like("the distance", a, b),
  signedDistances: (c, a, b) => c.like("the points", a, b, { face: "exact" }),
  facesShare: exact("what the faces share"),
  faceStays: exact("whether the face stays"),
  openEdges: exact("open edges"),
};
