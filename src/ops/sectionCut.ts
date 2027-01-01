// Where a sketch's plane cuts a body, as pieces on that plane (sketch/sectionFit.ts): a solid's from the kernel, which
// gives each curve exactly, and a mesh body's from its triangles, which the kernel does not cut (kernel/meshbody.ts).

import type { Body, Frame, Vec2, Vec3 } from "../kernel/types.js";
import type { SpacePiece } from "../kernel/generated/api.js";
import { isMeshBody, type MeshBody } from "../kernel/meshbody.js";
import { cross, dot } from "../geom/vec3.js";
import { heightAbove, toLocal } from "../geom/frame.js";
import { len } from "../sketch/curves.js";
import { cosSin } from "../sketch/pattern.js";
import { contoursOf, type SectionContour, type SectionEdge, type SectionPiece } from "../sketch/sectionFit.js";
import { producer, type LinkRef, type LinkWorld } from "./projectedGeometry.js";

/** A body where a sketch reads it: its shape before the step, its name, and the sketch's plane in the coordinates of the
 *  component the body is in. */
export interface SectionSource {
  readonly name: string;
  readonly body: Body;
  readonly mesh: boolean;
  readonly frame: Frame;
}

/** Ends of curves this close meet (mm). The kernel keeps ends together to 1e-7, a cut across a seam to some 1e-6. */
const MEET = 1e-5;

/** The body a reference names, as it stands at its step's place; throws as readLink does. */
export function sectionSource(w: LinkWorld, r: LinkRef): SectionSource {
  if (r.kind !== "body") throw new RangeError("the reference is no body: give {step} of a step that built it");
  const b = producer(w, r.ref, "body"), body = w.current(b.name) ?? b.body;
  return { name: b.name, body, mesh: isMeshBody(body), frame: w.frame };
}

/** The contours in which the plane cuts the body; none where it misses it. */
export function sectionOf(source: SectionSource, pieces: (body: Body, plane: { origin: Vec3; normal: Vec3 }) => readonly (readonly SpacePiece[])[]): SectionContour[] {
  const { body, frame } = source;
  return contoursOf(isMeshBody(body) ? cutMesh(body, frame) : cutSolid(pieces(body, { origin: frame.origin, normal: frame.normal }), frame));
}

function flat(f: Frame, p: SpacePiece): SectionPiece {
  switch (p.kind) {
    case "line": return { kind: "line", a: toLocal(f, p.from), b: toLocal(f, p.to) };
    case "bezier": return { kind: "free", beziers: [{ points: p.points.map((q) => toLocal(f, q)), ...(p.weights ? { weights: p.weights } : {}) }] };
    case "arc": {
      const c = toLocal(f, p.center);
      if (p.end - p.start >= 360 - 1e-9) return { kind: "circle", c, r: p.radius };
      const at = (deg: number): Vec2 => { const [x, y] = cosSin((deg * Math.PI) / 180); return toLocal(f, [0, 1, 2].map((k) => p.center[k]! + p.radius * (x * p.x[k]! + y * p.y[k]!)) as unknown as Vec3); };
      return { kind: "arc", c, a: at(p.start), b: at(p.end), ccw: dot(cross(p.x, p.y), f.normal) > 0 };
    }
  }
}

const endsOf = (p: SectionPiece): [Vec2, Vec2] => (p.kind === "free" ? [p.beziers[0]!.points[0]!, p.beziers.at(-1)!.points.at(-1)!] : p.kind === "line" || p.kind === "arc" ? [p.a, p.b] : [[0, 0], [0, 0]]);

function cutSolid(curves: readonly (readonly SpacePiece[])[], f: Frame): SectionEdge[] {
  // Ends within MEET of one another are one place, found on a grid of cells that wide.
  const grid = new Map<string, { at: Vec2; name: string }[]>();
  let places = 0;
  const place = (p: Vec2): string => {
    const x = Math.floor(p[0] / MEET), y = Math.floor(p[1] / MEET);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const q of grid.get(`${x + i},${y + j}`) ?? []) if (len(q.at[0] - p[0], q.at[1] - p[1]) <= MEET) return q.name;
    const made = { at: p, name: `p${places++}` }, key = `${x},${y}`;
    grid.set(key, [...(grid.get(key) ?? []), made]);
    return made.name;
  };
  return curves.flatMap((curve) => curve.map((p): SectionEdge => {
    const piece = flat(f, p);
    if (piece.kind === "circle") { const own = `c${places++}`; return { from: own, to: own, piece }; }
    const [a, b] = endsOf(piece);
    return { from: place(a), to: place(b), piece };
  }));
}

/** One straight piece for each triangle the plane goes through. Its ends are named by the mesh's edges and corners they
 *  lie on, so triangles that share an edge share the place. */
function cutMesh({ mesh }: MeshBody, f: Frame): SectionEdge[] {
  const { positions, indices } = mesh, n = positions.length / 3, at = (i: number): Vec3 => [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
  const heights = new Float64Array(n);
  let low = 0, high = 0;
  for (let i = 0; i < n; i++) { const h = (heights[i] = heightAbove(f, at(i))); low = Math.min(low, h), high = Math.max(high, h); }
  // A corner on the plane counts to one side for all its triangles, the side that has material (upstream section_segments):
  // so a plane on a flat face cuts that face's border, and the pieces close.
  const on = (high - low) * 1e-9, up = low < -on, above = (i: number) => (Math.abs(heights[i]!) <= on ? up : heights[i]! > 0);
  const crossing = (i: number, j: number): { name: string; at: Vec2 } => {
    const [a, b] = i < j ? [i, j] : [j, i], ha = heights[a]!, hb = heights[b]!;
    for (const [k, h] of [[a, ha], [b, hb]] as const) if (Math.abs(h) <= on) return { name: `v${k}`, at: toLocal(f, at(k)) };
    const p = at(a), q = at(b), t = ha / (ha - hb);
    return { name: `${a},${b}`, at: toLocal(f, [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]) };
  };
  const out: SectionEdge[] = [];
  for (let t = 0; t < indices.length; t += 3) {
    const c = [indices[t]!, indices[t + 1]!, indices[t + 2]!], ends = [0, 1, 2].filter((k) => above(c[k]!) !== above(c[(k + 1) % 3]!)).map((k) => crossing(c[k]!, c[(k + 1) % 3]!));
    if (ends.length === 2 && ends[0]!.name !== ends[1]!.name) out.push({ from: ends[0]!.name, to: ends[1]!.name, piece: { kind: "facets", points: [ends[0]!.at, ends[1]!.at] } });
  }
  return out;
}
