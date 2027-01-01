// What the kernel's requests and answers are made of, for everything above it. The requests themselves are in kernel.ts, and what
// each operation promises is said at its entry in operations.ts. No type of OCCT leaks through: a Body is opaque to everything
// above the kernel.

import type { Frame, Vec2, Vec3 } from "../geom/types.js";
import type * as api from "./generated/api.js";
import type { KernelRequest } from "./kernel.js";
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

/** A type of the kernel's interface (src/kernel/generated/api.ts, written from kernel/api) as NuoCAD holds it: a body
 *  where the interface has a body's id, and nothing in it to be changed. */
export type Held<T> = T extends api.BodyId ? Body : T extends string | number | boolean | null | undefined | ArrayBufferView ? T : { readonly [K in keyof T]: Held<T[K]> };

/** A profile boundary piece in sketch coordinates; `curveId` names the sketch curve it came from. An `arc` runs
 *  counter-clockwise from `from` to `to` with `ccw`, and `mid` lies on it halfway. A `circle` with `cw` runs clockwise (a
 *  surface extrude's hole); extrude ignores it, its holes are turned by their loop. A `bezier` is a free-form piece (a
 *  spline's, between two cuts or whole): Bézier pieces end to end from `from` to `to`, each its control points, rational
 *  with `weights` per piece; one curve, one wall. A closed curve on its own has `from` = `to`. */
export type ProfileSegment = Held<api.ProfileSegment>;

/** A closed loop: its segments end to end (a circle alone). */
export type ProfileLoop = Held<api.ProfileLoop>;

/** A closed region of a sketch: an outer loop and the loops of its holes. */
export type Profile = Held<api.Profile>;

/** `symmetric`: `distance` is the total thickness, split evenly about the sketch plane (upstream's total_distance).
 *  `span`: from `low` to `high` mm along the frame's normal (the profile stays the section on the frame's plane, at 0),
 *  the walls of the part above the plane drafted by `taper[1]` degrees and those below it by `taper[0]` (upstream's taper
 *  and taper2 sign rule: positive leans outward, so the end away from the plane is larger; a hole's wall leans into the
 *  hole, as the material round it does). A taper needs `low` ≤ 0 ≤ `high`: each side is drafted from the plane.
 *  `firstBelow`: the extrude's first side is the one below the plane; a refusal names the side by it. */
export type Extent = Held<api.Extent>;

/** The largest taper a side takes, in degrees: upstream's |taper| < 90° − 1e-3 rad (crates/kernel extrude_tapered_between). */
export const MAX_TAPER_DEG = 90 - (1e-3 * 180) / Math.PI;

/** Opaque kernel body. Only the kernel adapter knows what is inside. */
export interface Body {
  readonly __brand: "Body";
}

/** A face of a body with its name, `role`.
 *
 *  `of`: the name the face had before this step numbered it among others of that name (`top` of `top#2`): a freed number is
 *  given again, so `side#2` need not be the `side#2` of the step before. For each piece a fillet names after the faces it
 *  ends at, the name without them (`bottom` of `bottom@side:l2+side:l3`). Absent where the step gave it neither. A face a
 *  step cut apart had that name on the body before, so its pieces are found (src/view/names.ts).
 *
 *  `also`: the other faces a boolean merged into this one, as they were named before it: side by side on one surface, they
 *  are one face from then on, under the name of the first.
 *
 *  `mixed`: the face is of a body made of several, and one there with this name was of more than one of them: it may hold
 *  no part of the one it is named after. */
export type FaceInfo = Held<api.FaceInfo>;

/** An edge of a body, named by the faces it joins; `of` as FaceInfo's. */
export type EdgeInfo = Held<api.EdgeInfo>;

/** The named faces, edges and corners of a body. An extrude names a corner by the faces that meet there, sorted and joined
 *  with `|` (owner decision 2026-11-19, following the edge rule): the corner of `side:l1`, `side:l2` and `top` is
 *  `side:l1|side:l2|top`. */
export type Topology = Held<api.Topology>;

/** A body edge (or a section or outline curve) in world coordinates: exact for lines, circles and arcs, any other curve as
 *  points along it with the kernel's name for its type. The `normal` of a circle follows the edge's own direction
 *  (counter-clockwise about it); an arc runs counter-clockwise about `normal` from `a` to `b`, and `mid` lies on it halfway. */
export type EdgeCurve = Held<api.EdgeCurve>;

/** A face of a body: its plane when it is flat (a point on it and its outward normal), and its boundary loops, the outer
 *  one first. */
export type FaceGeometry = Held<api.FaceGeometry>;

/** How a body's edges and faces hang together, in the body's own order (the order `topology(body)` indexes), as the
 *  select-by-rule commands read it. An edge's `faces` are those it bounds, by index (one for an open edge, or a seam its
 *  face uses twice). Its `turn` and `convex` are known only between two faces: how far their outward normals turn across
 *  the edge, in degrees, at its sharpest point, and whether the material's corner there points outward (null where the
 *  faces fold back or run on and it cannot be told). A face's loops list its edges in the order they run round it, the
 *  outer loop first; a seam stands twice in its loop. A point (a sphere's pole, a cone's tip) is in none. */
export type EdgeTopology = Held<api.EdgeTopology>;

/** A body's measures. A surface body (open edges, or a closed shell that is not a solid: `closed` false) encloses no
 *  volume: its `volume_mm3` and `center_of_mass` are null, as upstream's measure leaves them out for a body that is not
 *  closed (inspect.rs measure_sheet). A stitch that closes makes a solid, so `closed` reads the solid, not the shell. */
export type Measures = Held<api.Measures>;

/** One region of a body's section: its area with the holes taken away, the length of its outer loop and its holes, its
 *  centre of area in the body's coordinates, and how many holes it has. */
export type SectionRegion = Held<api.SectionRegion>;

/** What a tessellation is made for (decision 13 of docs/plans/2026-11-18-extensions-mesh-assemblies.md):
 *  - `display`: triangles with normals per vertex, edge lines and per-face ranges, for drawing and picking. Each face
 *    has vertices of its own, so a sharp edge stays sharp in the shading.
 *  - `print`: a closed triangle mesh for 3D print output, checked before it is returned: every point once, shared by
 *    the faces that meet there, every triangle facing out, none collapsed. */
export type TessellationPurpose = api.Purpose;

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
export type BooleanOperation = Held<api.BooleanOperation>;

/** A naming rule as data: the role of what was replaced (or a curve's id), between two texts. A kernel in a
 *  module of its own cannot call a function of its caller, and a recorded call can be read again. */
export type NameRule = Held<api.NameRule>;

/** The rule that names `<by>(<replaced>)`. */
export const namedAs = (by: string): NameRule => ({ before: `${by}(`, after: ")" });

/** How a fillet names its faces: the input body's topology, and the role of a face it made from what that face
 *  replaced (an edge's or a corner's role). */
export type FilletNames = Held<api.FilletNames>;

/** Something a user should hear of a result that was built all the same: `cornerFlat`, a chamfered corner that was to run
 *  to a point stayed flat; `unchecked`, a check of what was built could not be made. What a caller acts on is a field of
 *  the result, never a notice. */
export type Notice = Held<api.Notice>;

/** The size of a chamfer of a solid's edges (upstream solid.chamfer): `distance` back from the edge along both faces, or
 *  along the first face with `distance2` along the second or the bevel at `angle` (radians) to the first. The first face is
 *  the one that faces up most (+Z), the other with `flip`. `corner`: where all three edges at a corner are chamfered,
 *  `mitre` runs the bevels on until they meet in a point, and `chamfer` cuts the corner off flat through the ends of the
 *  bevels, as OCCT builds it. */
export type ChamferSize = Held<api.ChamferSize>;

/** How a solid is hollowed out (upstream solid.shell): walls `thickness` thick, into the body, out of it, or half to each
 *  side; `tangentChain` also opens every face an opened one runs smoothly into. */
export type ShellOptions = Held<api.ShellOptions>;

/** How a shell names its faces: the input body's topology, and from the role of a face the role of its wall's inner side
 *  and of the side of the opening cut through it. */
export type ShellNames = Held<api.ShellNames>;

/** A boolean's operand: a body and the role of each of its faces, by face index (the body's own face order, the order
 *  its Topology indexes). The caller names the faces; the kernel only carries the names over to the result. */
export type RoledBody = Held<api.RoledBody>;

/** What a boolean leaves: the body (null when nothing is left: a cut that takes the whole target, an empty
 *  intersection) with its topology, and how many solids it holds: a join of bodies that do not meet, or a cut through the
 *  middle, leaves more than one. Each face is named by the operand face it came from (the target's before the tools', when
 *  coplanar faces of both were merged into one); a role two faces would share (a face cut in two) is numbered `#2`, `#3`… in
 *  position order. Edges and corners are named by their faces as an extrude's are. */
export type BooleanResult = Held<api.BooleanResult>;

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
export type FaceDescriptor = Held<api.FaceDescriptor>;

export type FaceSurface = Held<api.FaceSurface>;

/** A cylinder's wall as a wrap reads it: its axis through `origin` and its `radius`. */
export type CylinderAxis = Held<api.CylinderAxis>;

/** A path on a frame's plane: pieces end to end in the frame's coordinates (a sketch's curves), each piece starting where
 *  the one before it ends. Open, or closed when the last piece ends where the first starts (a circle alone is closed). */
export type PlanarPath = Held<api.PlanarPath>;

/** A piece of a path in space, in world coordinates, with the id of the curve it came from (upstream PathSpan):
 *  - `line` from `from` to `to`;
 *  - `arc` on the circle about `center` of `radius` in the plane of the unit axes `x` and `y`, from angle `start` to
 *    `end` (degrees, `start` < `end` ≤ `start` + 360) counter-clockwise about x × y;
 *  - `bezier`: one (rational with `weights`) Bézier piece of 2 to 10 points. */
export type SpacePiece = Held<api.SpacePiece>;

/** An edge through a point: its midpoint, its curve in both forms, whether it ends at the point, and the unit direction it
 *  runs in there where the point is an end or the midpoint. */
export type EdgeAt = Held<api.EdgeAt>;

/** The two ends of an edge, and the unit direction its curve runs at each. */
export type EdgeEnds = Held<api.EdgeEnds>;

/** A path in space: pieces end to end, each starting where the one before it ends (within the kernel's tolerance).
 *  Closed when the last piece ends where the first starts. */
export type SpacePath = Held<api.SpacePath>;

/** How a swept profile turns along its path (upstream SweepOrientation): `perpendicular` keeps it square to the path
 *  without twisting it (a rotation-minimising frame), `parallel` only moves it, and `direction` keeps it square to the
 *  path turned so that the direction's projection stays fixed. */
export type SweepOrientation = Held<api.SweepOrientation>;

/** A closed region to sweep, on a frame's plane: its outer loop and its holes, in the frame's coordinates. `wallRole`
 *  names the wall a section piece grows, from its curve's id (default `side:<curveId>`). */
export type SweepSection = Held<api.SweepSection>;

/** An axis in a frame's plane, in the frame's coordinates: a point on it and its direction. */
export type PlanarAxis = Held<api.PlanarAxis>;

/** A body with the roles of its faces and edges, as a surface tool takes it: the tool carries the roles over to what it
 *  makes (a face keeps its role through a stitch, an unstitch, a reverse or an offset; an edge its role while it stays
 *  where it was). */
export type NamedBody = Held<api.NamedBody>;

/** How a patch meets the faces beside its loop across one edge (upstream's continuity words): `g0` touching, `g1` along
 *  their tangent planes, `g2` their curvature too. OCCT's filling builds up to `g2`; `g3` and `g4` are refused. */
export type PatchContinuity = Held<api.PatchContinuity>;

/** A loop of edges a patch fills: a point on each edge (its midpoint) with how the patch meets the face beside it. */
export type PatchEdge = Held<api.PatchEdge>;

/** What a trim cuts a surface with (upstream SplitTool): a plane; a whole bounded sheet (another body as it is); a face's
 *  surface, extended past the face (its periodic directions whole, its unbounded ones well past both bodies); or sketch
 *  chains swept along `along` through the surface (the sketch's normal by default). */
export type TrimTool = Held<api.TrimTool>;

/** What a trim keeps (upstream TrimKeep): with one point, the side of the cut it lies on (for a plane, and for a body that
 *  closes, a solid or a closed surface, given with `sides`, every piece on that side, connected or not, the point anywhere
 *  on it; for any other tool the piece it lies on); with several, the pieces they lie on. */
export type TrimKeep = Held<api.TrimKeep>;

/** What a body is split by (upstream split_body): a plane; a face's surface, extended past the face; faces of a body as
 *  they are (`"all"`: the whole sheet or solid); or one chain of sketch curves swept along the sketch's normal through the
 *  body, an open chain with `extend` going on along the tangents at its ends. */
export type SplitTool = Held<api.SplitTool>;

/** What a repair found wrong with a body, what it did and what it left. */
export type RepairReport = Held<api.RepairReport>;

/** One cut of a split. `role` names a face the cut leaves on both sides of it: one name for all, one per face of the tool
 *  body it lies on (by that body's face order), or a rule from the id of the sketch curve it lies along. */
export type SplitCut = Held<api.SplitCut>;

/** One connected piece of a split body, with its faces' roles: on which side of each cut it lies (`key`: `+` or `-` per
 *  cut), its volume (a surface's area) and its centre. `+` is in front of a plane, behind a face or inside a solid, and to
 *  the right of a chain of curves, as upstream orders the pieces. Its body may share faces with the other pieces:
 *  joinLumps makes one of it that does not. */
export type SplitLump = Held<api.SplitLump>;

/** The edges of a split surface body that have names, by their midpoints (those the cuts opened, then the body's own), and
 *  how near an edge's midpoint must be to one of them to be it. None for a solid, whose edges are named by their faces. */
export type SplitEdges = Held<api.SplitEdges>;

/** What the cuts of a split left (the kernel's split): how many connected pieces the body was in before, the pieces there
 *  are now, and what joinLumps needs to name a surface piece's edges. The pieces are bodies as any other: they take the
 *  kernel's memory until nothing holds them any more, also once joinLumps has copied them (docs/kernel-api.md, "Bodies"). */
export type SplitLumps = Held<api.SplitLumps>;

/** How an extension continues a surface past an edge (upstream ExtendMode): `natural` the surface itself, `tangent` along
 *  its tangent plane (G1), `curvature` keeping its curvature too (G2), `law` a ruled strip off the edges at an angle. */
export type ExtendMode = Held<api.ExtendMode>;

/** How far an extension goes (upstream ExtendLimit): a distance across the surface, up to a tool (a plane, a face's
 *  surface, a whole body), or back to the surface's own bounds. */
export type ExtendLimit = Held<api.ExtendLimit>;

/** `angle`: a law strip's to the surface, radians (0: tangent to it). */
export type ExtendOptions = Held<api.ExtendOptions>;

/** How a ruled surface's rulings leave its edges (upstream RuledMode): along the normal of the face beside each edge,
 *  continuing that face (square to the edge, away from it), at `angle` radians from `reference` (else the face's normal)
 *  turned away from the face, or along a fixed `direction`. */
export type RuledMode = Held<api.RuledMode>;

/** `distance`: how far each ruling reaches (mm, above 0). `face`: the one the directions come from, by index on the body,
 *  where it borders an edge; else the face beside the most picked edges, carried on to the faces meeting it smoothly.
 *  `flip` turns the rulings round; `solid` makes a solid of a result whose shells close (upstream stays_surface false). */
export type RuledOptions = Held<api.RuledOptions>;

/** One side of a blend (upstream surface_blend's from and to): a chain of a body's edges, each given by its midpoint, how
 *  the blend meets the faces beside them, and a point its stations start from (the chain's end nearer it). */
export type BlendSide = Held<api.BlendSide>;

/** One side of a surface fillet or chamfer (upstream surface_fillet's a and b): a body, and a point on it that picks
 *  what is kept: on a surface, the side of the other the point lies on; on a solid, the face the point lies on (the
 *  solid itself never changes). */
export type CornerSide = Held<api.CornerSide>;

/** What a surface corner builds along the seam: an exact rolling-ball round, or a flat bevel (`distance` along the
 *  reference surface, `distance2` or `angle` (radians) for the other side; the reference is the surface whose normal at
 *  the seam's middle points most up, +Z, or most down with `flip`). */
export type CornerShape = Held<api.CornerShape>;

/** What a surface corner keeps (upstream FilletTrim): both cut back and sewn to the round, the first only, or neither. */
export type CornerTrim = Held<api.CornerTrim>;

/** One curve of a boundary surface's network (upstream NetworkCurve): a chain of a sketch's curves on its frame, or a
 *  point a side collapses to. `label` names it in the result's edge roles and in refusals (`u1`, `v2`…). */
export type NetworkCurve = Held<api.NetworkCurve>;

/** How a face is faired: `strength` is the fraction of each step taken (1 is the exact minimiser), `iterations` the most
 *  steps, `keepEdges` holds the row next to the boundary too, so the edges keep their tangent, and `tolerance` is the
 *  farthest a control point may move (mm). */
export type FairOptions = Held<api.FairOptions>;

/** What a fairing did: the bending energy before, after, and after each step, the steps taken, and the farthest any control
 *  point moved (mm). */
export type FairReport = Held<api.FairReport>;

/** A refusal, or an operation that did not build. `operation`, `detail` and `inputSummary` make the sentence a user
 *  reads. `failure` is what the kernel module says beside it, its kind and its debug record; nothing in NuoCAD's
 *  behaviour depends on it. */
export class KernelFailure extends Error {
  constructor(
    readonly operation: string,
    readonly detail: string,
    readonly inputSummary: string,
    readonly failure?: api.Failure,
    /** What the kernel was asked, as far as it was the kernel that failed. */
    readonly request?: KernelRequest,
  ) {
    super(`${operation}: ${detail}`);
  }

  static of(failure: api.Failure, request?: KernelRequest): KernelFailure {
    return new KernelFailure(failure.operation, failure.detail, failure.input, failure, request);
  }
}

/** A chain of profile segments end to end, each from the previous one's `to`: closed when its last `to` is its first
 *  `from` (a circle alone is one), else open. */
export type SegmentChain = readonly ProfileSegment[];

/** Where a revolve runs: `start` degrees round from the sketch plane, then `sweep` degrees (negative: the other way); or
 *  from the sketch plane until it reaches a point (upstream To Object: the point's angle round the axis from the profile)
 *  or the first half of a plane through the axis that it meets. */
export type RevolveSpan = Held<api.RevolveSpan>;

/** Most twist of a sweep, in degrees: four turns (upstream SweepOptions::MAX_TWIST). */
export const MAX_TWIST_DEG = 1440;

/** How a sweep carries its profile along the path (upstream SweepOrientation): square to the path and turning with it,
 *  parallel as drawn (moving without turning), or square to it with its turn about the path fixed by a direction; `scale`
 *  the profile's scale at the path's end, linear along it (1 by default). */
export type SweepSheetOptions = Held<api.SweepSheetOptions>;

/** A section of a loft: a profile on a frame, or a point it closes at (an apex, first or last). */
export type LoftSection = Held<api.LoftSection>;

/** The shortest distance between two bodies (or chosen faces of each), with a closest point on each: `from` on the first,
 *  `to` on the second. `inner`: one solid lies inside the other (OCCT's inner solution), so they overlap at distance 0. */
export type BodyDistance = Held<api.BodyDistance>;

/** Where a point lies to a closed solid's skin (signedDistances): `distance` is negative inside the material, and `face` is
 *  the index of a face that holds `closest`. */
export type PointToSkin = Held<api.PointToSkin>;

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
export type StepFrame = Held<api.StepFrame>;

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
export type StepLook = Held<api.StepLook>;

/** A body a STEP export writes: its name, its look (absent: none) and its faces' own looks by face index. */
export interface StepBody {
  readonly name: string;
  readonly body: Body;
  readonly look?: StepLook | null;
  readonly faces?: readonly (readonly [number, StepLook])[];
}

/** Which way up a STEP file is: `z`, as NuoCAD is (its axes kept), or `y` (turned a quarter turn about X, Y becoming Z). */
export type StepUp = Held<api.StepUp>;

/** Why a fillet or chamfer refuses a body without a solid; `resolve` looks for it in the step's error. */
export const OPEN_BODY = "the body is a surface body (open edges), not a solid: thicken it first";

/** A basic solid by its sizes in mm (the kernel's primitive): a box's along the frame's x, y and normal. */
export type PrimitiveSolid = Held<api.PrimitiveSolid>;

/** One of several faces of a body asked of together (the kernel's facesAmong). `round`: which of the others, by their
 *  place in what was asked, lie in its holes: on its surface, within its outer boundary, as the disc in a round groove is
 *  wherever in the face the groove is. Not told of a hole that crosses the seam of a round wall. Of a torus's face: which
 *  lie in its box. `axes`: the unit directions its surface's two parameters run in at one place of them, wherever the
 *  face's edges are: they turn with the body, also where its shape doesn't show a turn (a ball). [0, 0, 0] where one has
 *  none (a cone at its tip). */
export type FaceAmong = Held<api.FaceAmong>;

/** What picked faces of a body close in: a pocket, hole or boss as solids of its own (the kernel's faceSetTool). */
export type FaceSetTool = Held<api.FaceSetTool>;

/** Why picked faces are nothing to copy: they do not close with their neighbours (`open`), hold no volume (`empty`), or
 *  are partly a recess and partly raised (`mixed`). */
export type FaceSetRefusal = Held<api.FaceSetRefusal>;


/** A face's surface and borders in a form that bounds can be worked out on (faceNets; src/ops/bounds). */
export type FaceNet = Held<api.FaceNet>;
export type NetPatch = Held<api.NetPatch>;
export type NetPiece = Held<api.NetPiece>;
