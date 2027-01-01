// The walls of a rib or a web built by the kernel: each wall's outline (ribOutline.ts) extruded, its sides drafted, a wall
// along the sketch's normal cut back where it comes out past the part, and, for a body of its own, every wall ended on the
// part's faces. solid.rib gives one wall along its whole chain, solid.web one along each curve.
//
// A port of solidcraft crates/doc/src/eval_more.rs (walls_before_fitting, fitted_rib_tool, RibDraft::wall,
// trim_rib_to_next_face) and solidcore/crates/cad-geom/src/extrude.rs (WallSection::draft_plane) at
// 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (crates/: MIT OR Apache-2.0, taken under MIT; solidcore/: Apache-2.0 only,
// rewritten here in TypeScript; see NOTICE and ATTRIBUTION.md).

import { add, cross, dist3, dot, normalize, sub, unit } from "../geom/vec3.js";
import type { Kernel } from "../kernel/kernel.js";
import type { Body, Frame, Profile, RoledBody, Topology, Vec2, Vec3 } from "../kernel/types.js";
import { isMeshBody } from "../kernel/meshbody.js";
import { KernelFailure } from "../kernel/types.js";
import { loopPolyline } from "../sketch/profiles.js";
import type { SketchModel } from "../sketch/model.js";
import { chainAt, ribChain, RibMaterial, wallAlongNormal, wallInPlane, type RibChain, type RibWallShape } from "./ribOutline.js";
import { roleParts } from "./roles.js";

/** What a rib's or a web's step says, in numbers. */
export interface RibSpec {
  /** Each wall by the curves of its chain: one wall for a rib, one per curve for a web. */
  readonly walls: readonly (readonly string[])[];
  readonly direction: "in_plane" | "normal";
  readonly thickness: number;
  /** Absent: to the next face. */
  readonly depth?: number;
  readonly flip: boolean;
  readonly symmetric: boolean;
  readonly extend: boolean;
  readonly wholeCurves: boolean;
  /** Degrees each side leans; 0 for upright sides. */
  readonly draft: number;
  readonly pull?: Vec3;
  /** Whether every face is named by its wall's curve, as a web's are: its walls come and go one by one. */
  readonly byCurve: boolean;
  /** Whether the walls end on the part's faces, as a body of their own does, rather than a little inside it. */
  readonly fitted: boolean;
}

/** A body the walls meet, as the sketch's component sees it. */
export interface RibSupport extends RoledBody {
  readonly name: string;
  /** A closed solid: one that holds a wall up exactly, and cuts a fitted one. */
  readonly solid: boolean;
}

type Tool = { readonly body: Body; readonly topology: Topology };

/** A wall for the next boolean, which numbers the names that repeat itself. */
const roled = (t: Tool): RoledBody => {
  const faceRoles: string[] = [];
  for (const f of t.topology.faces) faceRoles[f.index] = f.of ?? f.role;
  return { body: t.body, faceRoles };
};

/** The walls of `spec` along curves of the sketch `model` lying on `frame`, as one tool. Throws upstream's words when a
 *  wall cannot be built. */
export function buildWalls(kernel: Kernel, spec: RibSpec, model: SketchModel, frame: Frame, supports: readonly RibSupport[]): Tool {
  // Fine enough that a chord of a round face stays well within what a wall runs into it.
  const chord = Math.max(1e-3, Math.min(0.05, spec.thickness * 0.02));
  const material = new RibMaterial(supports.map((s) => ({
    ...kernel.take({ op: "triangles", body: s.body, tolerance: chord }),
    closed: s.solid || (isMeshBody(s.body) && s.body.kind === "body"),
    where: s.solid ? (p: Vec3) => kernel.take({ op: "where", body: s.body, points: [p] })[0]! : null,
  })));
  const solids = supports.filter((s) => s.solid);
  const walls = spec.walls.flatMap((ids): Tool[] => {
    const chain = ribChain(model, ids);
    const options = { thickness: spec.thickness, ...(spec.depth !== undefined ? { depth: spec.depth } : {}), flip: spec.flip, symmetric: spec.symmetric, wholeCurves: spec.wholeCurves };
    const normal = spec.direction === "normal";
    const shape = normal ? wallAlongNormal(chain, frame, material, options) : wallInPlane(chain, frame, material, { ...options, extend: spec.extend });
    const wall = drafted(kernel, spec, shape, frame, normal);
    const pieces = shape.probes.length ? keptPieces(kernel, wall, solids, shape.probes) : [wall];
    return pieces.map((w) => byCurves(spec.fitted ? fitted(kernel, w, solids, ids) : w, chain, model, frame, normal, spec.byCurve || pieces.length > 1));
  });
  return united(kernel, walls);
}

function united(kernel: Kernel, parts: readonly Tool[]): Tool {
  if (parts.length === 1) return parts[0]!;
  const [first, ...rest] = parts.map(roled) as [RoledBody, ...RoledBody[]];
  const made = kernel.take({ op: "boolean", operation: "join", target: first, tools: rest });
  if (!made.body) throw new KernelFailure("boolean", "the rib made no solid", `${parts.length} walls`);
  return { body: made.body, topology: made.topology };
}

/** The walls apart: each piece of `walls` that no other touches, with the names its faces have there. */
export function wallPieces(kernel: Kernel, walls: Tool): Tool[] {
  const lumps = kernel.take({ op: "lumps", body: walls.body });
  return lumps.length < 2 ? [walls] : lumps.map((body) => ({ body, topology: named(kernel.take({ op: "topology", body }), walls.topology) }));
}

/** A wall cut by every solid in turn, so it ends on their faces. */
function fitted(kernel: Kernel, wall: Tool, solids: readonly RibSupport[], ids: readonly string[]): Tool {
  let out = wall;
  for (const s of solids) {
    if (!kernel.take({ op: "meets", a: out.body, b: s.body })) continue;
    const made = kernel.take({ op: "boolean", operation: "cut", target: roled(out), tools: [s] });
    if (!made.body) throw new RangeError(`the wall along \`${ids[0]}\` lies entirely inside the part after trimming to ${s.name}`);
    out = { body: made.body, topology: made.topology };
  }
  return out;
}

/** A piece of a wall with its faces told apart by its curves. A face from the part that cuts across a wall along the
 *  sketch's normal is an end of it, `<step>:-y@<curve> start` or `end`, by the way that curve was drawn; any other, such as
 *  the foot, has the curve it runs along after it, `<step>:+z@<curve>`: of several the one drawn first, so that it stays when
 *  another is added. So have the flat faces of a wall in several pieces. Numbered by where they lie, one would have
 *  another's name after a curve is added or taken out. */
function byCurves(wall: Tool, chain: RibChain, model: SketchModel, frame: Frame, normal: boolean, several: boolean): Tool {
  const { faces, edges, vertices } = wall.topology;
  const on = (v: Vec3): Vec2 => [dot(v, frame.xDir), dot(v, frame.yDir)];
  const drawn = model.curves.map((c) => c.id).filter((id) => chain.pieces.some((s) => s.curveId === id));
  /** The first drawn of the curves whose side meets the face: the side along the curves before the one across from them. */
  const along = (role: string): string | undefined => {
    const beside = edges.flatMap((e) => {
      const parts = roleParts(e.of ?? e.role);
      return parts.includes(role) ? parts : [];
    });
    const meets = (sides: readonly string[]) => drawn.find((id) => sides.some((side) => beside.some((r) => r.replace(/#\d+$/, "") === `side:${id}${side}`)));
    return meets(normal ? [":left", ":right"] : [""]) ?? meets([" left edge", " right edge"]);
  };
  const role = new Map<string, { readonly role: string; readonly of?: string }>(), used = new Map<string, number>();
  // Those that still share a name keep the order of their numbers.
  for (const f of [...faces].sort((a, b) => a.role.length - b.role.length || (a.role < b.role ? -1 : 1))) {
    const name = f.of ?? f.role, flat = name === "top" || name === "bottom";
    if (name.startsWith("side:") || (flat && !several)) continue;
    const near = chainAt(chain, on(sub(f.center, frame.origin))), out = on(f.normal);
    const own = `${name}@${normal && !flat && Math.hypot(...out) > 0.5 ? `${near.curve} ${near.facing(out)}` : (along(f.role) ?? near.curve)}`, n = (used.get(own) ?? 0) + 1;
    used.set(own, n);
    role.set(f.role, n > 1 ? { role: `${own}#${n}`, of: own } : { role: own });
  }
  if (!role.size) return wall;
  const names = (r: string) => roleParts(r).map((x) => role.get(x)?.role ?? x).sort().join("|");
  // An edge or a corner that is numbered itself keeps its number, whatever its faces are called.
  const through = <T extends { readonly role: string; readonly of?: string }>(x: T): T => (x.of !== undefined && x.role.startsWith(x.of) ? { ...x, role: names(x.of) + x.role.slice(x.of.length), of: names(x.of) } : { ...x, role: names(x.role) });
  return {
    body: wall.body,
    topology: {
      faces: faces.map((f) => {
        const own = role.get(f.role), { of: _, ...rest } = f;
        return own ? { ...rest, ...own } : f;
      }),
      edges: edges.map(through),
      ...(vertices ? { vertices: vertices.map(through) } : {}),
    },
  };
}

/** The parts of a wall along the sketch's normal that reach the material from the sketch, where the bodies cut it into
 *  several: what comes out past the part's outer faces goes. The wall as it is when the bodies leave it whole, or when no
 *  part or every part holds one of `probes`. */
function keptPieces(kernel: Kernel, wall: Tool, solids: readonly RibSupport[], probes: readonly Vec3[]): Tool[] {
  if (!solids.length) return [wall];
  let rest: Tool;
  try {
    rest = fitted(kernel, wall, solids, []);
  } catch (e) {
    if (e instanceof RangeError || e instanceof KernelFailure) return [wall];
    throw e;
  }
  const lumps = kernel.take({ op: "lumps", body: rest.body });
  if (lumps.length <= 1) return [wall];
  // A few points at a time: mostly one of the first lies in the piece.
  const holdsOne = (l: Body): boolean => {
    for (let i = 0; i < probes.length; i += 4) if (kernel.take({ op: "where", body: l, points: probes.slice(i, i + 4) }).includes("in")) return true;
    return false;
  };
  const kept = lumps.filter(holdsOne);
  if (!kept.length || kept.length === lumps.length) return [wall];
  return kept.map((body) => ({ body, topology: named(kernel.take({ op: "topology", body }), rest.topology) }));
}

/** A piece's topology with the names its faces had on the body it was part of. */
function named(piece: Topology, whole: Topology): Topology {
  const was = new Map(piece.faces.map((f) => [f.role, whole.faces.find((w) => dist3(w.center, f.center) < 1e-6 && dot(w.normal, f.normal) > 0) ?? f]));
  const names = (r: string) => r.split("|").map((x) => was.get(x)?.role ?? x).sort().join("|");
  return {
    faces: piece.faces.map((f) => {
      const { role, of } = was.get(f.role)!;
      return { ...f, role, ...(of !== undefined ? { of } : {}) };
    }),
    edges: piece.edges.map((e) => ({ ...e, role: names(e.role) })),
    ...(piece.vertices ? { vertices: piece.vertices.map((v) => ({ ...v, role: names(v.role) })) } : {}),
  };
}

const extruded = (kernel: Kernel, s: RibWallShape, frame: Frame): Tool => united(kernel, s.profiles.map((p) => kernel.take({ op: "extrude", profiles: [p], frame, extent: { type: "span", low: s.low, high: s.high } })));

/** The wall with its two sides leaning `spec.draft` degrees about the plane through its neutral point square to the pull. */
function drafted(kernel: Kernel, spec: RibSpec, shape: RibWallShape, frame: Frame, normal: boolean): Tool {
  if (spec.draft === 0) return extruded(kernel, shape, frame);
  const pull = unit(spec.pull ?? shape.narrows);
  if (!normal) return betweenCaps(kernel, spec, shape, frame, pull);
  if (shape.profiles.length > 1 || shape.profiles[0]!.outer.segments.some((s) => s.kind === "bezier")) return betweenBands(kernel, spec, shape, frame, pull);
  const wall = extruded(kernel, shape, frame);
  const tilted = wall.topology.faces.filter((f) => /^side:.*:(left|right)(#\d+)?$/.test(f.role)).map((f) => {
    const surface = kernel.take({ op: "faceSurfaces", body: wall.body })[f.index]!;
    if (surface.kind === "plane") return { index: f.index, pull: within(pull, f.normal) };
    if (surface.kind !== "cylinder" || Math.abs(dot(pull, frame.normal)) < 1 - 1e-9) throw new RangeError("not supported yet: draft: a drafted face is not an extrusion along the pull");
    return { index: f.index, pull };
  });
  try {
    return kernel.take({ op: "draftFaces", source: { body: wall.body, topology: wall.topology }, faces: tilted, neutral: { origin: shape.neutral, normal: pull }, angle: spec.draft });
  } catch (e) {
    // Two stretches of the wall that lean into each other (the legs of a narrow U) are no tilt of its faces: they are
    // built as parts and united. What makes no parts either keeps the first reason.
    if (!(e instanceof KernelFailure) || !shape.partsAt || Math.abs(dot(pull, frame.normal)) < 1 - 1e-9) throw e;
    try {
      return betweenBands(kernel, spec, shape, frame, pull);
    } catch (again) {
      if (again instanceof RangeError || again instanceof KernelFailure) throw e;
      throw again;
    }
  }
}

/** A wall along the sketch's normal with a spline or an ellipse in it, one of several parts, or one whose stretches lean
 *  into each other, drafted along that normal: every side moves in step with the height, so the wall is what straight
 *  lines between its outlines at both ends sweep, one face to a side. Where a free-form side ends at a corner it ends elsewhere along its curve at every height, so there
 *  the walls of the curves are built one by one, with a mitre at the corner, and united. */
function betweenBands(kernel: Kernel, spec: RibSpec, shape: RibWallShape, frame: Frame, pull: Vec3): Tool {
  const up = dot(pull, frame.normal);
  if (Math.abs(up) < 1 - 1e-9) throw new RangeError("not supported yet: draft: a drafted face is not an extrusion along the pull");
  const lean = Math.tan((spec.draft * Math.PI) / 180) * Math.sign(up), ends = [shape.low, shape.high];
  const halves = ends.map((h) => spec.thickness / 2 - h * lean);
  if (!(Math.min(...halves) > 5e-7)) throw new RangeError("the draft is too steep for the wall: its sides would meet before its end; use a smaller angle or a thicker wall");
  const band = shape.profiles.length > 1 ? null : shape.bandAt?.(halves);
  const parts = band && !band.cutFree ? [band.profiles] : shape.partsAt?.(halves);
  if (!parts) throw new RangeError("the draft is too steep for the wall: a drafted side would fold where the curve bends; use a smaller angle");
  return united(kernel, parts.map((profiles) => lofted(kernel, profiles, ends, frame)));
}

/** A wall between its outlines at both ends, its caps named as an extrusion's. */
function lofted(kernel: Kernel, profiles: readonly Profile[], ends: readonly number[], frame: Frame): Tool {
  const { body, topology } = kernel.take({ op: "loftProfiles", sections: profiles.map((profile, i) => ({ profile, frame: { ...frame, origin: add(frame.origin, frame.normal, ends[i]!) } })) });
  const role = (r: string) => (r === "start" ? "bottom" : r === "end" ? "top" : r);
  const names = (r: string) => r.split("|").map(role).sort().join("|");
  return {
    body,
    topology: {
      faces: topology.faces.map((f) => ({ ...f, role: role(f.role) })),
      edges: topology.edges.map((e) => ({ ...e, role: names(e.role) })),
      ...(topology.vertices ? { vertices: topology.vertices.map((v) => ({ ...v, role: names(v.role) })) } : {}),
    },
  };
}

/** The part of `pull` in a flat face of normal `n`: the way the face leans. */
function within(pull: Vec3, n: Vec3): Vec3 {
  const u = unit(n), p = add(pull, u, -dot(pull, u));
  if (Math.hypot(...p) < 1e-3) throw new RangeError("not supported yet: draft: a drafted plane is square to the pull: a top or floor has no side to lean");
  return normalize(p);
}

/**
 * A wall in the sketch's plane drafted: its two flat sides leaning together along the pull, whatever curves its outline
 * has. The outline is extruded wide enough and cut to a wedge, whose two sloping sides become the wall's `top` and
 * `bottom`.
 */
function betweenCaps(kernel: Kernel, spec: RibSpec, shape: RibWallShape, frame: Frame, pull: Vec3): Tool {
  const along = within(pull, frame.normal), across = cross(along, frame.normal), half = spec.thickness / 2;
  const lean = Math.tan((spec.draft * Math.PI) / 180);
  // Each side turns about where its face meets the plane square to the pull, not square to the way it leans.
  const turns = [1, -1].map((s) => (-s * half * dot(pull, frame.normal)) / dot(pull, along)) as [number, number];
  const reach = (d: Vec3) => {
    const at = loopPolyline(shape.profiles[0]!.outer).map((q) => dot(sub(add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1]), shape.neutral), d));
    return [Math.min(...at), Math.max(...at)] as const;
  };
  const [s0, s1] = reach(along), [w0, w1] = reach(across);
  const top = (s: number) => half - (s - turns[0]) * lean, bottom = (s: number) => -half + (s - turns[1]) * lean;
  const thin = Math.min(top(s0) - bottom(s0), top(s1) - bottom(s1));
  if (thin < 1e-6) throw new RangeError("the draft is too steep for the wall: its sides would meet before its end; use a smaller angle or a thicker wall");
  const outline = shape.profiles[0]!;
  // Many short sides, as a curve followed in samples has: OCCT leans the two flat faces themselves, where cutting to a
  // wedge can fail along the sides.
  if (outline.outer.segments.length > 8 && outline.outer.segments.every((x) => x.kind === "line")) {
    const wall = extruded(kernel, shape, frame);
    const caps = wall.topology.faces.filter((f) => f.role === "top" || f.role === "bottom").map((f) => ({ index: f.index, pull: along }));
    return kernel.take({ op: "draftFaces", source: { body: wall.body, topology: wall.topology }, faces: caps, neutral: { origin: shape.neutral, normal: pull }, angle: spec.draft });
  }
  // Past the outline's ends, but not to where the sloping sides would meet.
  const margin = Math.min(1, thin / (4 * Math.abs(lean)));
  const [a, b] = [s0 - margin, s1 + margin], high = Math.max(top(a), top(b)) + 1, low = Math.min(bottom(a), bottom(b)) - 1;
  const wide = kernel.take({ op: "extrude", profiles: [outline], frame, extent: { type: "span", low, high } });
  const corners: [Vec2, string][] = [[[a, bottom(a)], "bottom"], [[b, bottom(b)], "end"], [[b, top(b)], "top"], [[a, top(a)], "start"]];
  const wedge: Profile = { outer: { segments: corners.map(([from, curveId], i) => ({ kind: "line", from, to: corners[(i + 1) % 4]![0], curveId })) }, holes: [], area: 1 };
  const made = kernel.take({ op: "extrude", profiles: [wedge], frame: { origin: shape.neutral, xDir: along, yDir: frame.normal, normal: cross(along, frame.normal) }, extent: { type: "span", low: w0 - 1, high: w1 + 1 } });
  const tool = roled(made);
  const cut = kernel.take({ op: "boolean", operation: "intersect", target: roled(wide), tools: [{ body: tool.body, faceRoles: tool.faceRoles.map((r) => (r === "side:top" ? "top" : r === "side:bottom" ? "bottom" : `wedge ${r}`)) }] });
  if (!cut.body) throw new KernelFailure("draft", "the draft left nothing of the wall", `${spec.draft}°`);
  return { body: cut.body, topology: cut.topology };
}
