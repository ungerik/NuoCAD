// The GeometryKernel seam (plan §7). The pilot slice exposes the operations the ported commands need (extrude, fillet,
// boolean, and the reads); the full seam (revolve, loft, sweep, shell, draft, …) is authored with D3. No kernel
// type leaks through this interface: a Body is opaque to everything above the kernel adapter.

import type { Frame, Vec2, Vec3 } from "../geom/types.js";
import type { FairOptions, FairReport } from "./fair.js";
import type { Failure } from "./generated/api.js";
import type { TessellationPaint } from "../mesh/paint.js";

export type { Frame, Vec2, Vec3 };

/** Lengths and rectangle sides below this are refused at every layer: OCCT never returns on an extrusion of ~1e-162 mm. */
export const MIN_LENGTH_MM = 1e-6;
/** The least size of a basic solid (mm): faces, edges and corners are matched by points within MIN_LENGTH_MM, so those of
 *  a solid must lie well further apart than that to be told from one another. */
export const MIN_SOLID_MM = 1e-5;

/** Whether a torus's tube stays off its axis, by MIN_SOLID_MM at the least (1 and 0.99999 do, though their difference comes
 *  out a little short of it). */
export const clearsAxis = (major: number, minor: number): boolean => major - minor >= MIN_SOLID_MM - 1e-10;

/** A shell's thinnest walls: below them the check of what OCCT built cannot tell a wall's two sides apart. */
export const MIN_SHELL_MM = 1e-3;

/** A profile boundary piece in sketch coordinates; `curveId` names the sketch curve it came from. */
export type ProfileSegment =
  | { readonly kind: "line"; readonly from: Vec2; readonly to: Vec2; readonly curveId: string }
  /** `ccw`: the arc runs counter-clockwise from `from` to `to`; `mid` is a point on it halfway. */
  | { readonly kind: "arc"; readonly from: Vec2; readonly to: Vec2; readonly center: Vec2; readonly mid: Vec2; readonly ccw: boolean; readonly curveId: string }
  /** `cw`: run clockwise (a surface extrude's hole); extrude ignores it, its holes are turned by their loop. */
  | { readonly kind: "circle"; readonly center: Vec2; readonly r: number; readonly curveId: string; readonly cw?: boolean }
  /** A free-form piece (a spline's, between two cuts or whole): Bézier pieces end to end from `from` to `to`, each its
   *  control points, rational with `weights` per piece; one curve, one wall. A closed curve on its own has `from` = `to`. */
  | { readonly kind: "bezier"; readonly from: Vec2; readonly to: Vec2; readonly pieces: readonly (readonly Vec2[])[]; readonly weights?: readonly (readonly number[])[]; readonly curveId: string };

/** A closed loop: its segments end to end (a circle alone). */
export interface ProfileLoop {
  readonly segments: readonly ProfileSegment[];
}

/** A closed region of a sketch: an outer loop and the loops of its holes. */
export interface Profile {
  readonly outer: ProfileLoop;
  readonly holes: readonly ProfileLoop[];
  /** Enclosed area in mm² (holes subtracted). */
  readonly area: number;
}

/** `symmetric`: `distance` is the total thickness, split evenly about the sketch plane (upstream's total_distance).
 *  `span`: from `low` to `high` mm along the frame's normal (the profile stays the section on the frame's plane, at 0),
 *  the walls of the part above the plane drafted by `taper[1]` degrees and those below it by `taper[0]` (upstream's taper
 *  and taper2 sign rule: positive leans outward, so the end away from the plane is larger; a hole's wall leans into the
 *  hole, as the material round it does). A taper needs `low` ≤ 0 ≤ `high`: each side is drafted from the plane.
 *  `firstBelow`: the extrude's first side is the one below the plane; a refusal names the side by it. */
export type Extent =
  | { readonly type: "distance"; readonly distance: number; readonly direction: "positive" | "negative" }
  | { readonly type: "symmetric"; readonly distance: number }
  | { readonly type: "span"; readonly low: number; readonly high: number; readonly taper?: readonly [below: number, above: number]; readonly firstBelow?: true };

/** The largest taper a side takes, in degrees: upstream's |taper| < 90° − 1e-3 rad (crates/kernel extrude_tapered_between). */
export const MAX_TAPER_DEG = 90 - (1e-3 * 180) / Math.PI;

/** Opaque kernel body. Only the kernel adapter knows what is inside. */
export interface Body {
  readonly __brand: "Body";
}

export interface FaceInfo {
  readonly index: number;
  readonly role: string;
  /** The name the face had before this step numbered it among others of that name (`top` of `top#2`): a freed number is given
   *  again, so `side#2` need not be the `side#2` of the step before. For each piece a fillet names after the faces it ends
   *  at, the name without them (`bottom` of `bottom@side:l2+side:l3`). Absent where the step gave it neither. A face a step
   *  cut apart had that name on the body before, so its pieces are found (src/view/names.ts). */
  readonly of?: string;
  /** The other faces a boolean merged into this one, as they were named before it: side by side on one surface, they are
   *  one face from then on, under the name of the first. */
  readonly also?: readonly string[];
  /** The face is of a body made of several, and one there with this name was of more than one of them: it may hold no part
   *  of the one it is named after. */
  readonly mixed?: true;
  readonly center: Vec3;
  readonly normal: Vec3;
}

export interface EdgeInfo {
  readonly index: number;
  readonly role: string;
  /** As FaceInfo.of. */
  readonly of?: string;
  readonly midpoint: Vec3;
}

/** A corner of a body. An extrude names it by the faces that meet there, sorted and joined with `|` (owner decision
 *  2026-11-19, following the edge rule): the corner of `side:l1`, `side:l2` and `top` is `side:l1|side:l2|top`. */
export interface VertexInfo {
  readonly index: number;
  readonly role: string;
  /** As FaceInfo.of. */
  readonly of?: string;
  readonly point: Vec3;
}

export interface Topology {
  readonly faces: readonly FaceInfo[];
  readonly edges: readonly EdgeInfo[];
  /** Absent in topologies recorded before vertices were named. */
  readonly vertices?: readonly VertexInfo[];
}

/** A body edge (or a section or outline curve) in world coordinates: exact for lines, circles and arcs, any other curve as
 *  points along it with the kernel's name for its type. */
export type EdgeCurve =
  | { readonly kind: "line"; readonly a: Vec3; readonly b: Vec3 }
  /** `normal` follows the edge's own direction (counter-clockwise about it). */
  | { readonly kind: "circle"; readonly center: Vec3; readonly normal: Vec3; readonly r: number }
  /** Counter-clockwise about `normal` from `a` to `b`; `mid` lies on it halfway. */
  | { readonly kind: "arc"; readonly center: Vec3; readonly normal: Vec3; readonly a: Vec3; readonly b: Vec3; readonly mid: Vec3 }
  | { readonly kind: "other"; readonly type: string; readonly points: readonly Vec3[] };

/** A face of a body: its plane when it is flat (a point on it and its outward normal), and its boundary loops, the outer
 *  one first. */
export interface FaceGeometry {
  readonly plane: { readonly origin: Vec3; readonly normal: Vec3 } | null;
  readonly loops: readonly (readonly EdgeCurve[])[];
}

/** One edge of a body as the select-by-rule commands read it. `faces`: the faces it bounds, by index (one for an open edge,
 *  or a seam its face uses twice). `turn` and `convex` only between two faces: how far their outward normals turn across the
 *  edge, in degrees, at its sharpest point, and whether the material's corner there points outward (null where the faces
 *  fold back or run on and it cannot be told). */
export interface EdgeFacts {
  readonly faces: readonly number[];
  /** The ends of an exactly straight edge. */
  readonly line: readonly [Vec3, Vec3] | null;
  readonly turn: number | null;
  readonly convex: boolean | null;
}

/** How a body's edges and faces hang together, in the body's own order (the order `topology(body)` indexes). A face's
 *  loops list its edges in the order they run round it, the outer loop first; a seam stands twice in its loop. A point
 *  (a sphere's pole, a cone's tip) is in none. */
export interface EdgeTopology {
  readonly edges: readonly EdgeFacts[];
  readonly faces: readonly { readonly flat: boolean; readonly loops: readonly (readonly number[])[] }[];
}

/** A body's measures. A surface body (open edges, or a closed shell that is not a solid: `closed` false) encloses no
 *  volume: its `volume_mm3` and `center_of_mass` are null, as upstream's measure leaves them out for a body that is not
 *  closed (inspect.rs measure_sheet). A stitch that closes makes a solid, so `closed` reads the solid, not the shell. */
export interface Measures {
  readonly closed: boolean;
  readonly volume_mm3: number | null;
  readonly area_mm2: number;
  readonly center_of_mass: Vec3 | null;
  readonly bbox: { readonly min: Vec3; readonly max: Vec3 };
  readonly faces: number;
  readonly edges: number;
}

/** One region of a body's section: its area with the holes taken away, the length of its outer loop and its holes, its
 *  centre of area in the body's coordinates, and how many holes it has. */
export interface SectionRegion {
  readonly area_mm2: number;
  readonly perimeter_mm: number;
  readonly centroid: Vec3;
  readonly holes: number;
}

/** What a tessellation is made for (decision 13 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
 *  - `display`: triangles with normals per vertex, edge lines and per-face ranges, for drawing and picking. Each face
 *    has vertices of its own, so a sharp edge stays sharp in the shading.
 *  - `print`: a closed triangle mesh for 3D print output, checked before it is returned: every point once, shared by
 *    the faces that meet there, every triangle facing out, none collapsed. */
export type TessellationPurpose = "display" | "print";

/** What every tessellation carries. `faces[k]` follows the body's own face order (the order `topology(body)`
 *  indexes); `center` is computed as the topology computes it, so a caller can map a picked triangle to a role. */
interface TessellationBase {
  /** xyz per vertex. */
  readonly positions: Float32Array;
  /** Three vertex indices per triangle, counter-clockwise seen from outside. */
  readonly indices: Uint32Array;
  /** Per face: the range of `indices` (start, count) its triangles occupy. */
  readonly faces: readonly { readonly start: number; readonly count: number; readonly center: Vec3 }[];
}

/** A body's triangles for drawing and picking. `edges[k]` follows the body's own edge order (the order
 *  `topology(body)` indexes); `midpoint` is computed as the topology computes it. */
export interface DisplayTessellation extends TessellationBase {
  readonly purpose: "display";
  /** xyz per vertex. */
  readonly normals: Float32Array;
  /** Edge polylines as segment pairs (xyz, xyz), ready for line-segment rendering. */
  readonly lines: Float32Array;
  /** Per edge: the range of points in `lines` (start, count) its segments occupy. */
  readonly edges: readonly { readonly start: number; readonly count: number; readonly midpoint: Vec3 }[];
  /** A mesh body's materials, as its file gave them (src/mesh/paint.ts): shown while the design gives the body no look. */
  readonly paint?: TessellationPaint;
}

/** A body's triangles as one closed mesh for print output. It has no normals or edge lines, so the type keeps it out
 *  of what the viewport draws. */
export interface PrintTessellation extends TessellationBase {
  readonly purpose: "print";
}

/** A body's triangles, made for one purpose; `purpose` tells the two apart. */
export type Tessellation = DisplayTessellation | PrintTessellation;

/** The tessellation `tessellate` returns for `P`. */
export type TessellationFor<P extends TessellationPurpose> = Extract<Tessellation, { readonly purpose: P }>;

/** A boolean's operation (upstream `Operation` without `new`): `join` the union, `cut` the target less the tools,
 *  `intersect` the volume the target shares with the tools (taken as one body). */
export type BooleanOperation = "join" | "cut" | "intersect";

/** A naming rule as data: the role of what was replaced (or a curve's id), between two texts (`nameBy`). A kernel in a
 *  module of its own cannot call a function of its caller, and a recorded call can be read again. */
export interface NameRule {
  readonly before: string;
  readonly after: string;
}

/** The name `rule` gives. */
export const nameBy = (rule: NameRule, replaced: string): string => rule.before + replaced + rule.after;

/** The rule that names `<by>(<replaced>)`. */
export const namedAs = (by: string): NameRule => ({ before: `${by}(`, after: ")" });

/** How a fillet names its faces: the input body's topology, and the role of a face it made from what that face
 *  replaced (an edge's or a corner's role). */
export interface FilletNames {
  readonly topology: Topology;
  readonly blend: NameRule;
}

/** Something a user should hear of a result that was built all the same: `cornerFlat`, a chamfered corner that was to run
 *  to a point stayed flat; `unchecked`, a check of what was built could not be made. What a caller acts on is a field of
 *  the result, never a notice. */
export interface Notice {
  readonly code: "cornerFlat" | "unchecked";
  /** The sentence a user reads. */
  readonly detail: string;
}

/** The size of a chamfer of a solid's edges (upstream solid.chamfer): `distance` back from the edge along both faces, or
 *  along the first face with `distance2` along the second or the bevel at `angle` (radians) to the first. The first face is
 *  the one that faces up most (+Z), the other with `flip` (chamferSides.ts firstFaces). */
export interface ChamferSize {
  readonly distance: number;
  readonly distance2: number | null;
  readonly angle: number | null;
  readonly flip: boolean;
  /** Where all three edges at a corner are chamfered (upstream's `corner`): `mitre` runs the bevels on until they meet in a
   *  point, `chamfer` cuts the corner off flat through the ends of the bevels, as OCCT builds it. */
  readonly corner: "mitre" | "chamfer";
}

/** How a solid is hollowed out (upstream solid.shell): walls `thickness` thick, into the body, out of it, or half to each
 *  side; `tangentChain` also opens every face an opened one runs smoothly into. */
export interface ShellOptions {
  readonly thickness: number;
  readonly direction: "inside" | "outside" | "both";
  readonly tangentChain: boolean;
}

/** How a shell names its faces: the input body's topology, and from the role of a face the role of its wall's inner side
 *  and of the side of the opening cut through it. */
export interface ShellNames {
  readonly topology: Topology;
  readonly inner: NameRule;
  readonly opening: NameRule;
}

/** A boolean's operand: a body and the role of each of its faces, by face index (the body's own face order, the order
 *  its Topology indexes). The caller names the faces; the kernel only carries the names over to the result. */
export interface RoledBody {
  readonly body: Body;
  readonly faceRoles: readonly string[];
}

/** What a boolean leaves: the body (null when nothing is left: a cut that takes the whole target, an empty
 *  intersection) with its topology, and how many solids it holds. */
export interface BooleanResult {
  readonly body: Body | null;
  /** Each face named by the operand face it came from (the target's before the tools', when coplanar faces of both were
   *  merged into one); a role two faces would share (a face cut in two) is numbered `#2`, `#3`… in position order. Edges
   *  and corners are named by their faces as an extrude's are. Empty when `body` is null. */
  readonly topology: Topology;
  /** Solids in the result: a join of bodies that do not meet, or a cut through the middle, leaves more than one. */
  readonly pieces: number;
}

/** The surface a face lies on, as far as a command needs it: a plane (a point on the face and its outward normal), a
 *  cylinder (a point on its axis, the axis, the radius, whether the face bulges out of the material, how far along the
 *  axis from that point the face reaches, and how far round it: `angles` in radians about `axis` from `xDir`, a unit
 *  direction square to the axis, counter-clockwise seen from the axis's tip, from the face's middle half a turn either way
 *  for a face that goes all the way round (`fullTurn`); `rectangular` for a face whose outer loop is bounded by two
 *  circles round the axis and two lines along it, or by its two rims and its seam (upstream emboss.rs rectangular_wall,
 *  which also asks for no holes); `holes`, points along each inner loop (an emboss's footprint on the wall)), or any other
 *  surface by the kernel's name for its type, with what tells the whole surface the face is cut from: `marks`, points of
 *  it or of its axis, and `sizes`, its radii. They are the same for every piece of a sphere, a cone, a torus or a free-form
 *  surface; the kernel may start another closed surface elsewhere on a piece, whose marks then differ. */
/** What a face is, for matching a face of one read of a STEP file to a face of another (component.apply_link_update,
 *  extensions plan decision 55): its surface type, its area, and the axis and radius of a surface of revolution (a
 *  cylinder's, a cone's reference radius, a sphere's, a torus's major radius); its centroid and normal are its
 *  topology's `center` and `normal`. */
export interface FaceDescriptor {
  readonly type: "plane" | "cylinder" | "cone" | "sphere" | "torus" | "bspline" | "other";
  readonly area: number;
  /** A surface of revolution's axis direction (unit, either sense) and a point on it; absent for a plane, a sphere, a
   *  B-spline and any other surface. */
  readonly axis?: { readonly origin: Vec3; readonly direction: Vec3 };
  readonly radius?: number;
}

export type FaceSurface =
  | { readonly kind: "plane"; readonly origin: Vec3; readonly normal: Vec3 }
  | {
      readonly kind: "cylinder";
      readonly origin: Vec3;
      readonly axis: Vec3;
      readonly radius: number;
      readonly convex: boolean;
      readonly along: readonly [number, number];
      readonly xDir: Vec3;
      readonly angles: readonly [number, number];
      readonly fullTurn: boolean;
      readonly rectangular: boolean;
      readonly holes: readonly (readonly Vec3[])[];
    }
  | { readonly kind: "other"; readonly type: string; readonly marks: readonly Vec3[]; readonly sizes: readonly number[] };

/** A cylinder's wall as a wrap reads it: its axis through `origin` and its `radius`. */
export interface CylinderAxis {
  readonly origin: Vec3;
  readonly axis: Vec3;
  readonly radius: number;
}

/** A path on a frame's plane: pieces end to end in the frame's coordinates (a sketch's curves), each piece starting where
 *  the one before it ends. Open, or closed when the last piece ends where the first starts (a circle alone is closed). */
export interface PlanarPath {
  readonly frame: Frame;
  readonly segments: readonly ProfileSegment[];
}

/** A piece of a path in space, in world coordinates, with the id of the curve it came from (upstream PathSpan):
 *  - `line` from `from` to `to`;
 *  - `arc` on the circle about `center` of `radius` in the plane of the unit axes `x` and `y`, from angle `start` to
 *    `end` (degrees, `start` < `end` ≤ `start` + 360) counter-clockwise about x × y;
 *  - `bezier`: one (rational with `weights`) Bézier piece of 2 to 10 points. */
export type SpacePiece =
  | { readonly kind: "line"; readonly from: Vec3; readonly to: Vec3; readonly curveId: string }
  | { readonly kind: "arc"; readonly center: Vec3; readonly x: Vec3; readonly y: Vec3; readonly radius: number; readonly start: number; readonly end: number; readonly curveId: string }
  | { readonly kind: "bezier"; readonly points: readonly Vec3[]; readonly weights?: readonly number[]; readonly curveId: string };

/** An edge through a point: its midpoint, its curve in both forms, whether it ends at the point, and the unit direction it
 *  runs in there where the point is an end or the midpoint. */
export interface EdgeAt {
  readonly mid: Vec3;
  readonly curve: EdgeCurve;
  readonly pieces: readonly SpacePiece[];
  readonly ends: boolean;
  readonly dir?: Vec3;
}

/** The two ends of an edge, and the unit direction its curve runs at each. */
export interface EdgeEnds {
  readonly mid: Vec3;
  readonly start: Vec3;
  readonly startDir: Vec3;
  readonly end: Vec3;
  readonly endDir: Vec3;
}

/** A path in space: pieces end to end, each starting where the one before it ends (within the kernel's tolerance).
 *  Closed when the last piece ends where the first starts. */
export interface SpacePath {
  readonly pieces: readonly SpacePiece[];
}

/** How a swept profile turns along its path (upstream SweepOrientation): `perpendicular` keeps it square to the path
 *  without twisting it (a rotation-minimising frame), `parallel` only moves it, and `direction` keeps it square to the
 *  path turned so that the direction's projection stays fixed. */
export type SweepOrientation = "perpendicular" | "parallel" | { readonly direction: Vec3 };

/** A closed region to sweep, on a frame's plane: its outer loop and its holes, in the frame's coordinates. `wallRole`
 *  names the wall a section piece grows, from its curve's id (default `side:<curveId>`). */
export interface SweepSection {
  readonly frame: Frame;
  readonly outer: ProfileLoop;
  readonly holes: readonly ProfileLoop[];
  readonly wallRole?: NameRule;
}

/** An axis in a frame's plane, in the frame's coordinates: a point on it and its direction. */
export interface PlanarAxis {
  readonly origin: Vec2;
  readonly direction: Vec2;
}

/** A body with the roles of its faces and edges, as a surface tool takes it: the tool carries the roles over to what it
 *  makes (a face keeps its role through a stitch, an unstitch, a reverse or an offset; an edge its role while it stays
 *  where it was). */
export interface NamedBody {
  readonly body: Body;
  readonly topology: Topology;
}

/** How a patch meets the faces beside its loop across one edge (upstream's continuity words): `g0` touching, `g1` along
 *  their tangent planes, `g2` their curvature too. OCCT's filling builds up to `g2`; `g3` and `g4` are refused. */
export type PatchContinuity = "g0" | "g1" | "g2";

/** A loop of edges a patch fills: a point on each edge (its midpoint) with how the patch meets the face beside it. */
export interface PatchEdge {
  readonly at: Vec3;
  readonly continuity: PatchContinuity;
}

/** What a trim cuts a surface with (upstream SplitTool): a plane; a whole bounded sheet (another body as it is); a face's
 *  surface, extended past the face (its periodic directions whole, its unbounded ones well past both bodies); or sketch
 *  chains swept along `along` through the surface (the sketch's normal by default). */
export type TrimTool =
  | { readonly kind: "plane"; readonly origin: Vec3; readonly normal: Vec3 }
  | { readonly kind: "sheet"; readonly body: Body; readonly sides?: boolean }
  | { readonly kind: "surface"; readonly body: Body; readonly face: number }
  | { readonly kind: "curves"; readonly chains: readonly SegmentChain[]; readonly frame: Frame; readonly along: Vec3 };

/** What a trim keeps (upstream TrimKeep): with one point, the side of the cut it lies on (for a plane, and for a body that
 *  closes, a solid or a closed surface, given with `sides`, every piece on that side, connected or not, the point anywhere
 *  on it; for any other tool the piece it lies on); with several, the pieces they lie on. */
export type TrimKeep = { readonly side: Vec3 } | { readonly regions: readonly Vec3[] };

/** What a body is split by (upstream split_body): a plane; a face's surface, extended past the face; faces of a body as
 *  they are (`"all"`: the whole sheet or solid); or one chain of sketch curves swept along the sketch's normal through the
 *  body, an open chain with `extend` going on along the tangents at its ends. */
export type SplitTool =
  | { readonly kind: "plane"; readonly origin: Vec3; readonly normal: Vec3 }
  | { readonly kind: "surface"; readonly body: Body; readonly face: number }
  | { readonly kind: "faces"; readonly body: Body; readonly faces: readonly number[] | "all" }
  | { readonly kind: "curves"; readonly chain: SegmentChain; readonly frame: Frame; readonly extend: boolean };

/** One cut of a split. */
export interface SplitCut {
  readonly tool: SplitTool;
  /** The role of a face the cut leaves on both sides of it: one for all, one per face of the tool body it lies on (by that
   *  body's face order), or from the id of the sketch curve it lies along. */
  readonly role: string | readonly string[] | NameRule;
  /** What a split is refused with when it goes through no piece the cuts before it left; null: it may miss (one of several
   *  planes). */
  readonly refusal: string | null;
}

/** One connected piece of a split body, with its faces' roles: on which side of each cut it lies (`key`: `+` or `-` per
 *  cut), its volume (a surface's area) and its centre. `+` is in front of a plane, behind a face or inside a solid, and to
 *  the right of a chain of curves, as upstream orders the pieces. Its body may share faces with the other pieces:
 *  joinLumps makes one of it that does not. */
export interface SplitLump extends RoledBody {
  readonly key: string;
  readonly size: number;
  readonly center: Vec3;
}

/** The edges of a split surface body that have names, by their midpoints (those the cuts opened, then the body's own), and
 *  how near an edge's midpoint must be to one of them to be it. None for a solid, whose edges are named by their faces. */
export interface SplitEdges {
  readonly named: readonly { readonly at: Vec3; readonly role: string }[];
  readonly within: number;
}

/** What the cuts of a split left (GeometryKernel.split): how many connected pieces the body was in before, the pieces there
 *  are now, and what joinLumps needs to name a surface piece's edges. The pieces are bodies as any other: they take the
 *  kernel's memory until nothing holds them any more, also once joinLumps has copied them (docs/kernel-api.md, "Bodies"). */
export interface SplitLumps {
  readonly had: number;
  readonly lumps: readonly SplitLump[];
  readonly edges: SplitEdges;
}

/** How an extension continues a surface past an edge (upstream ExtendMode): `natural` the surface itself, `tangent` along
 *  its tangent plane (G1), `curvature` keeping its curvature too (G2), `law` a ruled strip off the edges at an angle. */
export type ExtendMode = "natural" | "tangent" | "curvature" | "law";

/** What a stitch does beside sewing (GeometryKernel.stitch). */
export interface StitchOptions {
  readonly staysSurface?: boolean;
  readonly countSeams?: boolean;
}

/** How far an extension goes (upstream ExtendLimit): a distance across the surface, up to a tool (a plane, a face's
 *  surface, a whole body), or back to the surface's own bounds. */
export type ExtendLimit = { readonly distance: number } | { readonly upTo: TrimTool } | { readonly bounds: true };

export interface ExtendOptions {
  /** A law strip's angle to the surface, radians (0: tangent to it). */
  readonly angle: number;
  readonly neighbours: boolean;
  readonly solid: boolean;
}

/** How a ruled surface's rulings leave its edges (upstream RuledMode): along the normal of the face beside each edge,
 *  continuing that face (square to the edge, away from it), at `angle` radians from `reference` (else the face's normal)
 *  turned away from the face, or along a fixed `direction`. */
export type RuledMode =
  | { readonly kind: "normal" }
  | { readonly kind: "tangent" }
  | { readonly kind: "angle"; readonly angle: number; readonly reference: Vec3 | null }
  | { readonly kind: "direction"; readonly direction: Vec3 };

export interface RuledOptions {
  /** How far each ruling reaches (mm, above 0). */
  readonly distance: number;
  readonly mode: RuledMode;
  /** The face the directions come from, by index on the body, where it borders an edge; else the face beside the most
   *  picked edges, carried on to the faces meeting it smoothly. */
  readonly face: number | null;
  /** The rulings turned round (the other side). */
  readonly flip: boolean;
  /** A result whose shells close becomes a solid (upstream stays_surface false). */
  readonly solid: boolean;
}

/** One side of a blend (upstream surface_blend's from and to): a chain of a body's edges, each given by its midpoint, how
 *  the blend meets the faces beside them, and a point its stations start from (the chain's end nearer it). */
export interface BlendSide {
  readonly source: NamedBody;
  readonly edges: readonly Vec3[];
  readonly continuity: PatchContinuity;
  readonly seam: Vec3 | null;
}

/** One side of a surface fillet or chamfer (upstream surface_fillet's a and b): a body, and a point on it that picks
 *  what is kept: on a surface, the side of the other the point lies on; on a solid, the face the point lies on (the
 *  solid itself never changes). */
export interface CornerSide {
  readonly source: NamedBody;
  /** The body's name, for refusals. */
  readonly name: string;
  readonly keep: Vec3;
}

/** What a surface corner builds along the seam: an exact rolling-ball round, or a flat bevel (`distance` along the
 *  reference surface, `distance2` or `angle` (radians) for the other side; the reference is the surface whose normal at
 *  the seam's middle points most up, +Z, or most down with `flip`). */
export type CornerShape =
  | { readonly kind: "fillet"; readonly radius: number }
  | { readonly kind: "chamfer"; readonly distance: number; readonly distance2: number | null; readonly angle: number | null; readonly flip: boolean };

/** What a surface corner keeps (upstream FilletTrim): both cut back and sewn to the round, the first only, or neither. */
export type CornerTrim = "both" | "first" | "none";

/** One curve of a boundary surface's network (upstream NetworkCurve): a chain of a sketch's curves on its frame, or a
 *  point a side collapses to. `label` names it in the result's edge roles and in refusals (`u1`, `v2`…). */
export type NetworkCurve =
  | { readonly frame: Frame; readonly chain: SegmentChain; readonly label: string }
  | { readonly point: Vec3; readonly label: string };

/** A refusal, or an operation that did not build. `operation`, `detail` and `inputSummary` make the sentence a user
 *  reads. `failure` is what the kernel module says beside it, its kind and its debug record; today's adapter has none, and
 *  nothing in NuoCAD's behaviour depends on it. */
export class KernelFailure extends Error {
  constructor(
    readonly operation: string,
    readonly detail: string,
    readonly inputSummary: string,
    readonly failure?: Failure,
  ) {
    super(`${operation}: ${detail}`);
  }
}

/** A chain of profile segments end to end, each from the previous one's `to`: closed when its last `to` is its first
 *  `from` (a circle alone is one), else open. */
export type SegmentChain = readonly ProfileSegment[];

/** Where a revolve runs: `start` degrees round from the sketch plane, then `sweep` degrees (negative: the other way); or
 *  from the sketch plane until it reaches a point (upstream To Object: the point's angle round the axis from the profile)
 *  or the first half of a plane through the axis that it meets. */
export type RevolveSpan =
  | { readonly start: number; readonly sweep: number }
  | { readonly toPoint: Vec3 }
  | { readonly toPlane: { readonly origin: Vec3; readonly normal: Vec3 } };

/** How a sweep carries its profile along the path (upstream SweepOrientation): square to the path and turning with it,
 *  parallel as drawn (moving without turning), or square to it with its turn about the path fixed by a direction; `scale`
 *  the profile's scale at the path's end, linear along it (1 by default). */
export interface SweepOptions {
  readonly orientation: "perpendicular" | "parallel" | Vec3;
  readonly scale?: number;
}

/** A section of a loft: a profile on a frame, or a point it closes at (an apex, first or last). */
export type LoftSection = { readonly frame: Frame; readonly profile: Profile } | { readonly point: Vec3 };

/** The shortest distance between two bodies (or chosen faces of each), with a closest point on each: `from` on the first,
 *  `to` on the second. `inner`: one solid lies inside the other (OCCT's inner solution), so they overlap at distance 0. */
export interface BodyDistance {
  readonly distance: number;
  readonly from: Vec3;
  readonly to: Vec3;
  readonly inner: boolean;
}

/** Where a point lies to a closed solid's skin (signedDistances): `distance` is negative inside the material, and `face` is
 *  the index of a face that holds `closest`. */
export interface PointToSkin {
  readonly distance: number;
  readonly closest: Vec3;
  readonly face: number;
}

/** A body a STEP file holds, as the kernel read it: a solid, or a shell that lies in no solid (a surface body). Its faces
 *  are named `f1`, `f2`… in the order the file's shape gives them, its edges and corners by their faces as an extrude's
 *  are; the file is fixed (a design asset, by its hash), so the numbering does not move. `valid`: OCCT's checker finds the
 *  shape sound (an unsound one still comes in, with a warning). */
export interface StepShape {
  readonly body: Body;
  readonly topology: Topology;
  readonly solid: boolean;
  readonly valid: boolean;
  /** The number (`#n`) of the STEP entity it came from (a solid's, a surface model's), when the reader tells; its name
   *  in the file's text is the body's own name. */
  readonly entity: number | null;
  /** Where the file places it (an assembly's part placed in its product's frame and on up the tree), as a row-major 3×4
   *  matrix in mm, before `up`; null where the file places it as it is. */
  readonly location: readonly number[] | null;
}

/** Where a STEP read leaves the bodies (readStep): `file`, placed where the file places them (an assembly's parts where
 *  its tree puts them); `part`, each in its own product's frame (its placement taken off, `up` not applied), for an
 *  import that places the parts itself. */
export type StepFrame = "file" | "part";

/** One product of a STEP assembly (writeStepAssembly): its own bodies, each a named solid or surface model, and the
 *  products placed in it, each by index into the list, a rigid row-major 3×4 matrix in mm and the instance's name. */
export interface StepProduct {
  readonly name: string;
  readonly bodies: readonly StepBody[];
  readonly children: readonly { readonly product: number; readonly placement: readonly number[]; readonly name: string }[];
}

/** What a STEP file holds: its bodies in the reader's order (the solids, then the shells that lie in no solid), and how
 *  many faces, edges and points lie in neither, which no body holds. */
export interface StepRead {
  readonly shapes: readonly StepShape[];
  readonly leftOut: number;
}

/** A colour as a STEP export writes it: `#rrggbb` (sRGB) and an opacity from 0 (clear) to 1. */
export interface StepLook {
  readonly color: string;
  readonly opacity: number;
}

/** A body a STEP export writes: its name, its look (absent: none) and its faces' own looks by face index. */
export interface StepBody {
  readonly name: string;
  readonly body: Body;
  readonly look?: StepLook | null;
  readonly faces?: readonly (readonly [number, StepLook])[];
}

/** Which way up a STEP file is: `z`, as NuoCAD is (its axes kept), or `y` (turned a quarter turn about X, Y becoming Z). */
export type StepUp = "z" | "y";

/** Why a fillet or chamfer refuses a body without a solid; `resolve` looks for it in the step's error. */
export const OPEN_BODY = "the body is a surface body (open edges), not a solid: thicken it first";

/** A basic solid by its sizes in mm (GeometryKernel.primitive): a box's along the frame's x, y and normal. */
export type PrimitiveSolid =
  | { readonly kind: "box"; readonly size: Vec3 }
  | { readonly kind: "cylinder"; readonly radius: number; readonly height: number }
  | { readonly kind: "sphere"; readonly radius: number }
  | { readonly kind: "torus"; readonly major: number; readonly minor: number };

/** One of several faces of a body asked of together (GeometryKernel.facesAmong). */
export interface FaceAmong {
  /** A point on it (faceInside). */
  readonly inside: Vec3;
  readonly area: number;
  /** Which of the others, by their place in what was asked, lie in its holes: on its surface, within its outer boundary, as
   *  the disc in a round groove is wherever in the face the groove is. Not told of a hole that crosses the seam of a round
   *  wall. Of a torus's face: which lie in its box. */
  readonly round: readonly number[];
  /** The body's faces it shares an edge with, by index. */
  readonly beside: readonly number[];
  /** The unit directions its surface's two parameters run in at one place of them, wherever the face's edges are: they turn
   *  with the body, also where its shape doesn't show a turn (a ball). [0, 0, 0] where one has none (a cone at its tip). */
  readonly axes: readonly [Vec3, Vec3];
}

/** What picked faces of a body close in: a pocket, hole or boss as solids of its own (GeometryKernel.faceSetTool). */
export interface FaceSetTool {
  /** One solid for each pocket, hole or boss the faces belong to. The faces it has from the body keep their roles; a face
   *  that closes it where it opens on the body's face `r` is `mouth(r)`. */
  readonly tools: readonly RoledBody[];
  /** Whether it is material of the body (a boss), which a copy is joined to, not space, which a copy is cut from. */
  readonly joins: boolean;
  /** The faces of the body that were not picked and that the solids need to close, by index. */
  readonly added: readonly number[];
}

/** Why picked faces are nothing to copy: they do not close with their neighbours (`open`), hold no volume (`empty`), or
 *  are partly a recess and partly raised (`mixed`). */
export type FaceSetRefusal = "open" | "empty" | "mixed";

export interface GeometryKernel {
  /** Extrude closed profiles on a frame into one body. Faces and edges of the result carry roles derived from the
   *  profiles' curve ids (`top`, `bottom`, `side:<curveId>`, edges `<faceRole>|<faceRole>`; a second cap or a
   *  wall split in two takes `#2`, `#3`… in position order: a two-sided taper whose sides lean differently has two walls
   *  per curve). A tapered side is a real draft (OCCT BRepOffsetAPI_DraftAngle on the straight prism, its neutral plane
   *  the frame's), not a scaled profile; a taper that closes the profile before the far end is a KernelFailure. */
  extrude(profiles: readonly Profile[], frame: Frame, extent: Extent): { body: Body; topology: Topology };
  /** Constant-radius fillet on the edges whose midpoints are given (every edge when `edgeMidpoints` is "all"). Faces of
   *  the input keep their roles (`names.topology`, the body's topology), a round takes `names.blend` of the role of the
   *  edge it replaced and a corner patch of the corner's (upstream `F<feature>:blend(<edge>)`); a face the
   *  history does not explain is numbered `face:<k>`. Without `names`, the body's own topology (topology) and `blend(…)`.
   *  Midpoint `i` is of an edge of `namedOn[i]`, the body as an earlier step made it (default: `body`): what is left of
   *  such an edge now is rounded, every piece of it. A hole or pocket the round runs over stays, open on the round; one that
   *  lies wholly in the material the round takes goes with it. A KernelFailure for a surface body, when a given edge is
   *  gone or takes no fillet (a seam, faces that meet smoothly), and, naming the edge, when the round does not fit: it would
   *  drop a boss or fill a hole, or runs into another part of the body or another round. A round OCCT gives up on fails
   *  with OCCT's own error, which names no edge. */
  fillet(body: Body, edgeMidpoints: readonly Vec3[] | "all", radius: number, names?: FilletNames, namedOn?: readonly Body[]): { body: Body; topology: Topology };
  /** The end faces[1] of a solid made one half round between its parallel sides faces[0] and faces[2] (indices; upstream
   *  full_round), and the round's radius, half the distance between them. The end is flat with four straight edges, and may
   *  slope between the sides; its two other neighbours are flat and square to the edges taken away. The round takes
   *  `names.blend` of the end's role, every other face keeps its role; a hole the round runs over stays, open on it. A
   *  KernelFailure for other faces, a surface body, and where the round would not take the whole end or leave both sides. */
  fullRound(body: Body, faces: readonly [number, number, number], names?: FilletNames): { body: Body; topology: Topology; radius: number };
  /** A flat bevel on the edges whose midpoints are given and on each one's whole tangent chain (every edge that takes one
   *  when `edgeMidpoints` is "all"). Faces are named as a fillet's are, each edge of a chain giving its bevel its own
   *  name. Midpoint `i` is of an edge of `namedOn[i]`, the body as an earlier step made it (default: `body`): what is left
   *  of such an edge now is chamfered, every piece of it. `size.corner` says how three bevels meet at a corner; one asked
   *  to run to a point stays flat, with the notice `cornerFlat`, where the kernel cannot build the point. A
   *  KernelFailure for a surface body, and when a given edge is gone or takes no chamfer (a seam, faces that meet
   *  smoothly) or the size does not fit. */
  chamfer(body: Body, edgeMidpoints: readonly Vec3[] | "all", size: ChamferSize, names?: FilletNames, namedOn?: readonly Body[]): { body: Body; topology: Topology; notices?: readonly Notice[] };
  /** The body hollowed out, the faces in `open` (indices) left open; none leaves a closed cavity. The walls' faces meet at
   *  their intersections, sharp. The outer side of a wall keeps the role of the body's face, also where the walls grew
   *  outward, its inner side takes `names.inner` of that role, and the rim round an opening the opened face's own role, numbered
   *  where it falls apart; the opening has a side of its own, `names.opening` of the role, only where the opened face runs
   *  smoothly into a wall. Every wall is checked to be `thickness` thick: a KernelFailure says why it cannot be (a round of
   *  just that radius, a body too thin), and refuses a surface body, a modeled thread, and opening every face. A body
   *  in several pieces is hollowed in the pieces with an opened face, in all when none is opened; `pieces` counts the
   *  result's, which a cavity can cut apart. */
  shell(body: Body, open: readonly number[], options: ShellOptions, names?: ShellNames): { body: Body; topology: Topology; pieces: number };
  /** The target joined with, cut by, or intersected with the tools (OCCT BRepAlgoAPI_Fuse, _Cut, _Common; an intersect's
   *  tools are joined first and act as one body), coplanar and tangent faces left by the operation merged. Every operand
   *  must be a closed solid. Faces keep the roles of the operand faces they came from (BooleanResult). A KernelFailure
   *  when the operation fails or leaves an invalid shape. */
  boolean(operation: BooleanOperation, target: RoledBody, tools: readonly RoledBody[]): BooleanResult;
  /** The pockets, holes or bosses that `faces` (indices) of a solid are the walls of, each closed where it opens on the
   *  faces round it: on such a face's own surface where the opening is a hole in the face, else (a slot that runs out at
   *  the side of a plate) by the surfaces beside it, extended. Faces on one surface side by side count as one. Where the
   *  picked faces do not close, they grow over the faces beside them to the openings (`added`). `roles`: the body's face
   *  roles, by index. */
  faceSetTool(body: Body, faces: readonly number[], roles: readonly string[]): FaceSetTool | FaceSetRefusal;
  /** The separate solids of a body, each a body of its own (what a cut left in several pieces, upstream Body::lumps); a
   *  mesh body is one. Empty for a surface body. */
  lumps(body: Body): Body[];
  /** The body's triangles within `tolerance` mm of its surface, in doubles, but with corners rounded to
   *  single precision (about 0.0005 mm at 10 m from the origin): what a rib's rays are cast at. */
  triangles(body: Body, tolerance: number): { readonly positions: Float64Array; readonly indices: Uint32Array };
  /** Where each of `points` lies against a solid's exact faces: in its material, on its skin (within the kernel's
   *  tolerance), or outside. A mesh body and a surface body are refused. */
  where(body: Body, points: readonly Vec3[]): ("in" | "on" | "out")[];
  /** The body with some of its flat, cylindrical and conical faces tilted `degrees` about where each meets the `neutral`
   *  plane, leaning in along `pull` and out against it (positive): a face's own `pull` is the direction in it that stays
   *  square to the line it turns about. Every face keeps its role. A KernelFailure when a face cannot be tilted so. */
  draftFaces(body: Body, topology: Topology, faces: readonly { readonly index: number; readonly pull: Vec3 }[], neutral: { readonly origin: Vec3; readonly normal: Vec3 }, degrees: number): { body: Body; topology: Topology };
  /** Whether two bodies touch or overlap (their distance is within the kernel's tolerance, or one lies inside the
   *  other). */
  meets(a: Body, b: Body): boolean;
  /** A copy of `body` moved by `m`, a row-major 3×4 matrix (geom/placement.ts): a rigid placement, or a reflection, whose
   *  result is a valid body the right way out (an occurrence's place in the world, an opposite-hand mirror). Faces keep
   *  their order, so a topology read of the copy names the same faces. */
  transform(body: Body, m: readonly number[]): Body;
  /** The shortest distance between `a` and `b` on their exact faces and edges (OCCT BRepExtrema_DistShapeShape), or between
   *  only the faces of each listed by index (`aFaces`, `bFaces`: the body's own face order); a list that is absent means
   *  the whole body. `shift` measures `a` moved by that vector (the closest points then lie on the moved `a`), without
   *  keeping the moved copy. A KernelFailure when the kernel cannot measure it or a face index is not on the body. */
  distance(a: Body, b: Body, aFaces?: readonly number[], bFaces?: readonly number[], shift?: Vec3): BodyDistance;
  /** Where each of `points` lies to the skin of `body`, a closed solid: how far off it, negative inside the material and 0
   *  on the skin (within 1e-6 mm), with the closest point of the skin and the index of a face there (the body's own face
   *  order). A KernelFailure for a surface body, and when the kernel cannot measure it. */
  signedDistances(body: Body, points: readonly Vec3[]): PointToSkin[];
  /** How many bytes the kernel's memory takes now; it never shrinks, and what was freed in it is used again. OCCT's ends
   *  at 4 GB, and the kernel with it. */
  memoryBytes(): number;
  /** Whether face `i` of `a` and face `j` of `b` have an area in common: "same" where they face the same way there,
   *  "opposite" where they do not (a ball's outside and the wall of a hollow of its size), null for faces that only meet.
   *  A KernelFailure when the kernel can't tell. */
  facesShare(a: Body, i: number, b: Body, j: number): "same" | "opposite" | null;
  /** Whether one and the same part of face `i` of `a` lies on face `j` of `b` and, for each of `between`, on one of its
   *  `faces`. A KernelFailure when the kernel can't tell. */
  faceStays(a: Body, i: number, b: Body, j: number, between: readonly { readonly body: Body; readonly faces: readonly number[] }[]): boolean;
  /** Chains of sketch segments, open or closed, swept straight along the frame's normal into a surface body: walls only,
   *  no caps (upstream extrude_sheet). Each face faces the curve's direction crossed with the frame's normal, so out of a
   *  profile traced counter-clockwise. Roles: `side:<curveId>` per wall; an edge two walls share `<roleA>|<roleB>`, a
   *  circle's wall's seam `seam:<role>`, an open edge its wall's role with `bottom` (the start plane), `top` (the far plane) or `end` (a chain's end), sorted
   *  and joined with `|`; `#2`, `#3`… in position order where a role repeats. */
  extrudeSheet(chains: readonly SegmentChain[], frame: Frame, extent: Extent): { body: Body; topology: Topology };
  /** A surface body grown into a solid along its faces' normals by `thickness` (negative: against them), or half each way
   *  when `symmetric` (upstream thicken). `roles` is the surface's topology, which names the result: the skin a face R
   *  becomes on the side its normal points to keeps R, the skin on the other side is `opposite:R`, and the wall on an
   *  open edge E is `wall:E`; edges are named by their two faces, a seam `seam:<face role>`. Refused for a body that is closed already, and when the result would not close (an offset
   *  that reaches a face's radius of curvature collapses it). */
  thicken(body: Body, thickness: number, symmetric: boolean, roles: Topology): { body: Body; topology: Topology };
  /** Surface bodies sewn along edges that coincide within `tolerance` mm (upstream stitch; 0: the bodies' size × 1e-6 +
   *  1e-6): one body, a solid when its shells close (OCCT BRepBuilderAPI_Sewing, then a solid made of each closed shell and
   *  turned outward). Faces keep their roles (`parts`' topologies, already told apart by the caller); an edge sewn between
   *  two faces is named by them, an edge left open keeps its role. `open` counts the result's open edges.
   *  `staysSurface`: a result whose shells close stays a surface body, its faces turned outward. `countSeams`: `seams`
   *  counts the edges a face of one part shares with a face of another (upstream sewn_seams), else it is null. Counting
   *  open edges misses a seam where one edge is longer: the stitch splits the longer one where the shorter ends. */
  stitch(parts: readonly NamedBody[], tolerance: number, options?: StitchOptions): { body: Body; topology: Topology; open: number; seams: number | null };
  /** A body's faces taken apart (upstream unstitch): the faces listed (by index; every face for "all") taken out into
   *  one surface body, each face a sheet of its own in it (owner, 2026-12-20: one body per step, where upstream makes one
   *  per face), and the faces left one surface body (null when none is left). A solid comes apart into surfaces. Faces
   *  and edges keep their roles, but only an edge already open in the source keeps its name: an edge the cut opens is
   *  named `open:<face>` on each side, so the two bodies never share an edge's role. */
  unstitch(source: NamedBody, faces: readonly number[] | "all"): { taken: { body: Body; topology: Topology }; rest: { body: Body; topology: Topology } | null };
  /** A surface body with the listed faces turned over (upstream reverse_faces): their normals point the other way. A
   *  solid is refused (its faces face out). Roles are kept. */
  reverseFaces(source: NamedBody, faces: readonly number[] | "all"): { body: Body; topology: Topology };
  /** The listed faces of a body offset by `distance` mm along their normals into a new surface body (upstream
   *  offset_surface; 0 copies them): each face its exact offset, neighbours joined where their offsets meet within
   *  `tolerance` mm. `chain`: each listed face's smooth chain of faces (neighbours meeting it tangent) with it. An offset
   *  that would fold a curved face over (past its radius of curvature) is refused. Each face keeps the role of the face it
   *  is the offset of; edges are named by their faces, an open one `open:<face>`. `solid`: a result whose shells close
   *  becomes a solid (upstream stays_surface false); otherwise it stays a surface. */
  offsetFaces(source: NamedBody, faces: readonly number[], distance: number, tolerance: number, chain: boolean, solid: boolean): { body: Body; topology: Topology };
  /** Sketch regions filled with their plane (upstream patch_region): one flat face per region, all in one body (owner,
   *  2026-12-20: one body per step, where upstream makes one per region), each `patch` (`patch#2`… in position order),
   *  their edges named `patch|side:<curveId>` after the sketch curve each lies on. */
  patchRegions(profiles: readonly Profile[], frame: Frame): { body: Body; topology: Topology };
  /** A closed loop of edges filled with one face (upstream patch_edges): the loop's edges are found on `sources` (the
   *  named body first, then the other surface bodies the loop may run across) by a point on each; the face is the plane
   *  where the loop lies in one, else a smooth surface (OCCT BRepOffsetAPI_MakeFilling) meeting each face beside the loop
   *  as `edges` ask, through `points`, with `crown` (−0.9…3: the middle made fuller by crown × the loop's size, in one
   *  smooth rise of the loop's own shape, level along it). A loop of fewer than three corners, and a crowned one, is a
   *  height field over the loop's plane where it has one (heightFill.ts). `asSaved` is the fill before upstream #37997,
   *  for a step recorded then: a crown of 16 s(1−s) t(1−t) over the loop's box, a loop of few corners left to OCCT
   *  unless it is one edge, and a fill that runs wild kept. The face is `patch`; its edges `patch|<role of the edge
   *  filled>`. */
  patchEdges(sources: readonly NamedBody[], edges: readonly PatchEdge[], points: readonly Vec3[], crown: number, asSaved?: boolean): { body: Body; topology: Topology };
  /** A surface body cut by `tool` and only what `keep` picks kept (upstream trim_keep). The cut must cross the body; a
   *  point to keep must lie on it, off the cut. Each piece keeps the role of the face it was cut from (`#2`… for a
   *  second piece of one face, in position order); an edge along the cut is `trim:<face>`, the others keep their roles.
   *  A solid is refused (Trim cuts sheets). */
  trim(source: NamedBody, tool: TrimTool, keep: TrimKeep): { body: Body; topology: Topology };
  /** A solid or surface body cut apart by `cuts`, one after another (upstream split_body), into its connected pieces.
   *  `sides`, when given, are the keys (SplitLump.key) there may be: a cut that would make only another one is not made
   *  there. Faces keep their roles, those along a cut take `cut.role`. */
  split(source: NamedBody, cuts: readonly SplitCut[], sides?: readonly string[]): SplitLumps;
  /** Pieces of one split made one body, whose faces and edges are named as any body's are. It shares no face or edge with
   *  them, the body they were cut from or another such body. `edges`: the split's. */
  joinLumps(lumps: readonly RoledBody[], edges: SplitEdges): { body: Body; topology: Topology };
  /** Face `face` of a body with holes taken away (upstream untrim): the inner loops with an edge through a point of
   *  `holes` (each point on one), or every one; `outer` also gives the face its surface's whole span back (a free-form
   *  surface's own bounds, an analytic surface's span of the face). `inPlace`: the face replaced in the body (a surface
   *  body only), else the face alone as a new surface body. The face keeps its role; a new boundary edge is
   *  `untrim:<face>`. Refused when there is nothing to take away. */
  untrim(source: NamedBody, face: number, holes: readonly Vec3[] | "all", outer: boolean, inPlace: boolean): { body: Body; topology: Topology };
  /** A surface body grown past open edges (upstream extend_surface), each given by its midpoint: in `natural`, `tangent`
   *  and `curvature` mode each edge's face continued across it, `limit` far (a distance across the surface, up to a
   *  tool, or the surface's bounds); in `law` mode a ruled strip off the edges at `angle` radians to the surface
   *  (positive toward the side its normal points to). `neighbours` (a planar face's straight edges): the edges beside a
   *  moved edge lengthened to meet it, else the extension's sides square to it. Faces keep their roles (an extended face
   *  grows under its own role); a strip of its own is `extend:<edge>`. `solid`: a result whose shells close becomes a
   *  solid (upstream stays_surface false). `meets`, for an extension by a distance outside `law` mode: that it runs back
   *  through the face it extends ("own"), that this could not be read ("unread"), or that it runs through another face
   *  of the body ("other"). */
  extend(source: NamedBody, edges: readonly Vec3[], mode: ExtendMode, limit: ExtendLimit, options: ExtendOptions): { body: Body; topology: Topology; meets?: "own" | "unread" | "other" };
  /** A strip hanging off a chain of the body's edges (upstream ruled_surface), each edge given by its midpoint, open or
   *  closed: one strip per edge, ruled by straight lines `distance` long in the direction `mode` sets. A straight edge
   *  with one ruling all along is a plane, mitred at a sharp corner of the chain (its far edge extended or cut back to
   *  meet its neighbour's); an arc whose rulings keep their angle to its axis a cylinder, cone or plane ring; any other
   *  edge the ruled surface to a far curve fitted through the rulings' ends. Strips are named `ruled(<edge>)`. */
  ruled(source: NamedBody, edges: readonly Vec3[], options: RuledOptions): { body: Body; topology: Topology };
  /** A surface spanning two open chains of edges (upstream surface_blend): a sheet bounded by both chains and the two
   *  straight lines that join their ends (start to start, unless a seam says otherwise, the pairing that does not twist),
   *  meeting the faces beside each chain as its continuity asks. A loop in one plane met at g0, or at g1 and up along faces
   *  in that plane, is that plane exactly. The face is `blend`; the chain edges `blend|<face beside>`. */
  blend(from: BlendSide, to: BlendSide): { body: Body; topology: Topology };
  /** A boundary patch through a loop of one sketch's curves (upstream surface.boundary's loop): two curves are the sides
   *  of a bridge (the straight lines joining their ends close it), three or four run round the loop end to end. The patch
   *  is the loop's flat face in the sketch's plane, facing along its normal; with `crown` (two curves only) its middle
   *  bows along the normal, leaving each curve along the plane as its continuity asks (g0: touching it only). The face is `boundary`, its edges on the curves
   *  `boundary|side:<curve>`. */
  boundaryLoop(frame: Frame, sides: readonly { readonly chain: SegmentChain; readonly label: string; readonly continuity: PatchContinuity }[], crown: number): { body: Body; topology: Topology };
  /** A surface through a network of curves (upstream boundary_surface): `u` alone lofted through; with `v`, crossing
   *  every u-curve, the surface through all of them (two each way a Coons patch on the four, more a surface also passing
   *  through the inner ones), between the outer curves, however far a curve runs past the ones it crosses. A pair that
   *  misses by more than 0.01 mm is refused, by name. `off`: why the surface does not run along an outer curve, or null. */
  boundaryNetwork(u: readonly NetworkCurve[], v: readonly NetworkCurve[]): { body: Body; topology: Topology; off: string | null };
  /** A round or bevel where two bodies meet (upstream surface_fillet and surface_chamfer): each surface is cut where the
   *  other meets it, the kept pieces (CornerSide.keep) are sewn, and every seam between them rounded or bevelled. What
   *  comes back follows `trim`: both, one body of both surfaces and the rounds; first, or with a solid on either side,
   *  the surface cut back and sewn to the rounds; none, the rounds alone (rounds that do not meet, pieces of one body). A round is
   *  `blend(<a's face>|<b's face>)`, a bevel `chamfer(…)`. Not both solids; a seam where the ball or bevel does not fit
   *  is refused, named by a point on it. */
  surfaceCorner(a: CornerSide, b: CornerSide, shape: CornerShape, trim: CornerTrim): { body: Body; topology: Topology };
  /** Face `face` of surface body `source` rebuilt (upstream match_surface) so its side running along the chain of
   *  `target`'s edges (`edges`, their middles) lies on that chain and meets the target's face there at `order` (g1 or g2), while
   *  the side opposite keeps its edges and meets the face it was at g1. Of the bridges between the two (each end's crown
   *  tried), the one that strays least from the original surface is kept. The body becomes that one face, named as the
   *  face was, turned to face the way the target does at the seam, its holes and the cuts into its other two sides where
   *  they were. `asSaved` is the match before upstream #34649 and #35139, for the steps recorded with it: the side of
   *  least mean distance moves, and the holes and cuts are lost. */
  matchSurface(source: NamedBody, face: number, target: NamedBody, edges: readonly Vec3[], order: PatchContinuity, asSaved?: boolean): { body: Body; topology: Topology };
  /** The B-spline faces `faces` (indices in face order, or every face) faired in place (upstream fair_faces): each face's
   *  interior control points move to lower its thin-plate energy while its boundary rows (and with keepEdges the rows
   *  next to them) stay bit for bit, no control point further than the tolerance. The body keeps every face, edge and
   *  vertex and their names; only the surfaces under the faces change. A face that is not a B-spline is refused by
   *  index; one whose held rows are its whole net is left as it is. */
  fairFaces(source: NamedBody, faces: readonly number[] | "all", options: FairOptions): { body: Body; topology: Topology; report: FairReport };
  /** How many edges bound a face on one side only (upstream open_edge_count): a body with any is a surface body. A
   *  face's periodic seam is used twice and is not open. */
  openEdges(body: Body): number;
  measure(body: Body): Measures;
  /** Faces and edges of any body, roles unknown (`face:<k>`, `edge:<k>`), for inspection. */
  topology(body: Body): Topology;
  /** The body's triangles for `purpose`, within `tolerance` mm of the exact surface. A `print` tessellation that is
   *  not closed, is empty, or whose weld gap (src/kernel/tessellation.ts weldGap) passes `tolerance` is refused (a
   *  KernelFailure), never returned. */
  tessellate<P extends TessellationPurpose>(body: Body, purpose: P, tolerance?: number): TessellationFor<P>;
  /** The edge of `body` that passes through `at` (a point an edge's topology reported), as a curve; null when none does. */
  edgeCurve(body: Body, at: Vec3): EdgeCurve | null;
  /** The exact curve of the edge of `body` through `at`, as pieces end to end the way the edge's own curve runs: a line, an
   *  arc or whole circle, or the Bézier pieces of anything else. Null when no edge passes there. */
  edgePieces(body: Body, at: Vec3): SpacePiece[] | null;
  /** Every edge of `body` through `at`, each as edgeCurve and edgePieces give one, with its midpoint and whether it ends at
   *  `at`. */
  edgesAt(body: Body, at: Vec3): EdgeAt[];
  /** Both ends of every edge of `body` that has a curve, with the way it runs there (as edgePieces has it) and its
   *  midpoint, by which edgePieces finds it again. */
  edgeEnds(body: Body): EdgeEnds[];
  /** The point of face `index` of `body`, as it is trimmed, nearest `at`, and which way the face faces there, out of a
   *  solid; null when the body has no such face. */
  faceNearest(body: Body, index: number, at: Vec3): { readonly at: Vec3; readonly normal: Vec3 } | null;
  /** Face `index` of `body` and every face joined to it across smooth edges, one after another. */
  smoothFaces(body: Body, index: number): number[];
  /** A point on face `index` of `body` itself (its centre may lie in a hole), by which faceGeometry and section find
   *  it again; null when the body has no such face. Asked for only where a face is read, never for every face. */
  faceInside(body: Body, index: number): Vec3 | null;
  /** How the faces `indices` of `body` lie to one another, in their order. */
  facesAmong(body: Body, indices: readonly number[]): FaceAmong[];
  /** The face of `body` that holds `at` (a face's reported centre), as a plane and loops; null when none does. */
  faceGeometry(body: Body, at: Vec3): FaceGeometry | null;
  /** The surface of each face of `body`, in face order (the order its Topology indexes). */
  faceSurfaces(body: Body): FaceSurface[];
  /** How the body's edges and faces hang together (EdgeTopology). A mesh body has neither: both lists are empty. */
  edgeTopology(body: Body): EdgeTopology;
  /** Each face of `body`, in face order, as matching faces across two reads of a file needs it (FaceDescriptor). */
  faceDescriptors(body: Body): FaceDescriptor[];
  /** The faces of `body` that hold `at`, within the body's size × 1e-4 (at least 1e-5 mm) of the trimmed face, by index
   *  in face order (upstream Body::faces_within at Body::size() * 1e-4): two where `at` is on the edge between them.
   *  `within` (mm) instead of that distance. */
  facesAt(body: Body, at: Vec3, within?: number): number[];
  /** Whether `at` is in a solid of `body` or on one of its faces (within 1e-5 mm); of a surface body, on a face. */
  holds(body: Body, at: Vec3): boolean;
  /** Which way face `index` of `body` faces at the point of it nearest to `at`, out of a solid; null when the body has no
   *  such face. */
  faceNormal(body: Body, index: number, at: Vec3): Vec3 | null;
  /** The flat face of `body` that holds `at`, swept along its outward normal from `from` to `to` mm off it (`from` < `to`)
   *  into a solid slab: caps `top` (at `to`) and `bottom` (at `from`), walls `wall:<k>`. A curved face, or none at `at`,
   *  is a KernelFailure. */
  faceSlab(body: Body, at: Vec3, from: number, to: number): { body: Body; topology: Topology };
  /** Profiles on `frame`, a plane tangent to the wall of `wall`, wrapped round that wall as upstream's cylinder emboss lays
   *  them (emboss.rs emboss_cylinder): a sketch point `x` mm across the axis from the line the plane touches lands
   *  `x / wall.radius` radians round the axis from it, at its own height along the axis, so lengths along the wall are
   *  kept. The solid fills the wrapped profiles from radius `from` to radius `to` (0 < `from` < `to`), its side walls
   *  running straight out from the axis: faces `outer` (at `to`), `inner` (at `from`) and `side:<curveId>` for the wall
   *  each profile curve grows. Profiles that reach a whole turn round are a KernelFailure. */
  wrap(profiles: readonly Profile[], frame: Frame, wall: CylinderAxis, from: number, to: number): { body: Body; topology: Topology };
  /** A closed section swept along a path into a solid, its y axis held on `binormal` (OCCT BRepOffsetAPI_MakePipeShell in
   *  binormal mode): along a path in a plane square to `binormal` the section stays upright, as a tool held square to a
   *  face does. The section is in its own coordinates at the path's start: x along the path's tangent × binormal (the
   *  right-hand side, seen from the binormal's tip), y along the binormal. Faces: `side:<curveId>` for the face each section
   *  piece sweeps (`#2`, `#3`… along a path of several pieces), `start` and `end` for the caps of an open path. A sweep
   *  that crosses itself (a path bending tighter than the section is wide) is a KernelFailure, never an invalid body. */
  sweep(section: ProfileLoop, path: PlanarPath, binormal: Vec3): { body: Body; topology: Topology };
  /** A region swept along a path in space into a solid (upstream sweep_with, here OCCT BRepOffsetAPI_MakePipeShell): the
   *  section is used where it lies, so the body passes through it and covers the whole path (a section part-way along
   *  is carried back to the start); it turns by `orientation`, and every corner of the path is a mitre: the walls run on
   *  and meet in the plane that halves the corner, and stretches of the path that pass through each other are joined.
   *  Faces: the section's `wallRole` of the curve per wall (`#2`, `#3`… along a path of several pieces), `start` and `end` for
   *  the caps of an open path (a closed path has none), and `mitre` for a part of a corner's plane that no other stretch
   *  covers. A sweep that crosses itself, or sweeps no volume, is a
   *  KernelFailure, never an invalid body. `twist` (degrees, within 1440 either way): the section turns that much about
   *  the path over its length, evenly along it, right-handed about the way the path leaves the section; the walls are then
   *  the exact surfaces of the motion to 1e-6 mm, with the roles they have without the twist (one for each piece of the
   *  path, also where the plain sweep has one flat wall over several). Refused along a path with corners (but for
   *  orientation parallel), and where the twisted sweep would cross itself or, round a closed path, not
   *  come back to its first section. `asSaved`: as sweeps were built before upstream's corners were ported, for the steps
   *  recorded then: OCCT's own mitres, which it calls valid with a wrong volume where a stretch is shorter than they take
   *  or stretches cross, and none where a corner lies at a curve. */
  sweepPath(section: SweepSection, path: SpacePath, orientation: SweepOrientation, twist?: number, asSaved?: boolean): { body: Body; topology: Topology };
  /** A closed section on `frame` carried by a screw motion into a solid (upstream sweep_helix): it turns `turns` times
   *  counter-clockwise about `axis`'s direction while it moves `pitch` mm along it a turn (a negative pitch moves the other
   *  way, a left-handed helix). The walls are the exact screw surfaces of the section's curves to 2e-8 of their radius. The
   *  section stays off the axis and clear of its own next turn: one that reaches the axis, folds over itself or runs into
   *  the turn before is a KernelFailure. Faces: `side:<curveId>` for the walls of each section piece, the first turn's first,
   *  `#2`, `#3`… after it: one wall a turn, but one for each Bézier piece of a spline a turn; `start` and `end` for the
   *  caps. */
  screwSweep(section: ProfileLoop, frame: Frame, axis: { readonly origin: Vec3; readonly direction: Vec3 }, pitch: number, turns: number): { body: Body; topology: Topology };
  /** A basic solid on `frame` (OCCT BRepPrimAPI): a box from the frame's origin along its three axes, a cylinder along its
   *  normal, a sphere and a torus about its origin. Faces (upstream lineage.rs): a box's `+x`, `-x`, `+y`, `-y`, `+z` and
   *  `-z` by the frame's axes, a cylinder's `side`, `bottom` and `top`, a sphere's and a torus's `side`; the seams of a
   *  round face `seam:side` (a torus's second, round the tube, `seam:side#2`). */
  primitive(solid: PrimitiveSolid, frame: Frame): { body: Body; topology: Topology };
  /** A closed section on a frame's plane turned `angle` degrees (0 < angle ≤ 360, counter-clockwise about the axis's
   *  direction) about an axis in that plane into a solid (OCCT BRepPrimAPI_MakeRevol). The section lies on one side of the
   *  axis; a piece on the axis grows no face. Faces: `side:<curveId>` for the face each section piece turns, `start` and
   *  `end` for the caps of a turn short of 360. */
  revolve(section: ProfileLoop, frame: Frame, axis: PlanarAxis, angle: number): { body: Body; topology: Topology };
  /** Profiles on `frame` turned about an axis in its plane into a solid (upstream solid.revolve, the sketch_normal
   *  convention): the turn's positive sense carries the first profile's centre toward +frame.normal, it starts `span.start`
   *  degrees round from the sketch plane and runs `span.sweep` degrees (a negative sweep turns the other way; 0 < |sweep|
   *  ≤ 360). The profiles lie on one side of the axis (a piece may lie on it). Faces: `side:<curveId>` for the face each
   *  profile piece turns, `start` and `end` for the caps of a turn short of 360. */
  revolveProfiles(profiles: readonly Profile[], frame: Frame, axis: PlanarAxis, span: RevolveSpan): { body: Body; topology: Topology };
  /** Chains of sketch curves on `frame` turned about an axis in its plane into a surface body (upstream surface.revolve):
   *  each chain turns toward +frame.normal from its point farthest from the axis, `span` as revolveProfiles. `faced`: each
   *  face faces as Surface Extrude's would (the curve's direction crossed with the sketch normal); otherwise along OCCT's
   *  own normal. `solid`: a turn whose shells close becomes a solid. Faces `side:<curveId>`; an open edge `<face>|start`,
   *  `<face>|end` (the turn's ends) or `<face>|rim` (the circle a chain's end turns). */
  revolveSheet(chains: readonly SegmentChain[], frame: Frame, axis: PlanarAxis, span: RevolveSpan, options: { faced: boolean; solid: boolean }): { body: Body; topology: Topology };
  /** Chains of sketch curves on `frame` swept along `path` into a surface body (upstream surface.sweep), carried along
   *  the path as `options` says, sharp corners mitred; `faced` and `solid` as revolveSheet's. Faces `side:<curveId>`; open edges `<face>|start`, `|end`,
   *  `|rim`; a closed chain's seams `seam:<face>`. */
  sweepSheet(chains: readonly SegmentChain[], frame: Frame, path: PlanarPath, options: SweepOptions & { faced: boolean; solid: boolean }): { body: Body; topology: Topology };
  /** A solid lofted through profiles in order (upstream solid.loft): ruled between two sections, smooth through three
   *  or more, closing at a point section; each hole lofted through its sections and cut. Faces `side:<curveId>` (by
   *  the first section's curves), `start`, `end`. `crosses`: a smooth loft's flat walls pass through each other between
   *  the sections, which OCCT builds as a wrong body it calls valid (upstream refuse_crossing_walls). */
  loftProfiles(sections: readonly LoftSection[]): { body: Body; topology: Topology; crosses: boolean };
  /** A surface lofted through chains of curves (upstream surface.loft), ruled between two, smooth through more; all
   *  open or all closed; `faced` and `solid` as revolveSheet's. Faces `side:<curveId>` by the first section's curves;
   *  open edges `<face>|start`, `|end`, `|rim`; a closed loft's seam `seam:<face>`. */
  loftSheet(sections: readonly { readonly frame: Frame; readonly chain: SegmentChain }[], options: { faced: boolean; solid: boolean }): { body: Body; topology: Topology };
  /** Where the plane of `frame` cuts `body` (only the face holding `faceAt`, when given): the section's curves. */
  section(body: Body, frame: Frame, faceAt?: Vec3): EdgeCurve[];
  /** The separate regions where a plane cuts a solid body, from its exact faces: largest first, none where it misses. A
   *  plane within 1e-6 mm of a flat face, on either side, measures that face. */
  sectionRegions(body: Body, plane: { readonly origin: Vec3; readonly normal: Vec3 }): SectionRegion[];
  /** The body's outline seen along the frame's normal: its visible edges and the rims of its curved faces, laid onto the
   *  frame's plane. */
  silhouette(body: Body, frame: Frame): EdgeCurve[];
  /** The bodies a STEP file holds (OCCT STEPControl_Reader, lengths in mm whatever unit the file is in), turned `up`. A
   *  file OCCT cannot read, or one with no face in it, is a KernelFailure. */
  readStep(bytes: Uint8Array, up: StepUp, frame?: StepFrame): StepRead;
  /** STEP text (AP242, mm) of `bodies` as named solids (or surface models) of one product named `product` (OCCT
   *  STEPCAFControl_Writer), the flat structure of upstream's step_export_bodies. The header is OCCT's: the caller writes
   *  its own (src/ops/step.ts). */
  writeStep(product: string, bodies: readonly StepBody[]): string;
  /** STEP text (AP242, mm) of an assembly (OCCT STEPCAFControl_Writer with XCAF components): `products[root]` and the
   *  products placed in it, each product written once however often it is placed, each placement a
   *  NEXT_ASSEMBLY_USAGE_OCCURRENCE named after its instance. A product with bodies and children holds its bodies as a
   *  part of its own name placed where it stands. A product with neither is left out. The header is OCCT's. */
  writeStepAssembly(products: readonly StepProduct[], root: number): string;
  /** A closed mesh body rebuilt as a solid (mesh.convert, decision 44): its coplanar triangles joined into flat faces,
   *  sewn within `tolerance` mm, voids kept. A KernelFailure for a body that is no closed mesh, or a solid OCCT cannot
   *  make of it. */
  meshToSolid(body: Body, tolerance: number): { body: Body; topology: Topology };
}
