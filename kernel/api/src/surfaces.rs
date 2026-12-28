//! Surface bodies: made from curves and edges, sewn, cut and changed.

use crate::*;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ExtrudeSheet {
    pub chains: Vec<SegmentChain>,
    pub frame: Frame,
    pub extent: Extent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SheetOptions {
    /// Each face looks the way the curve's direction crossed with the frame's normal does; else as OCCT leaves it.
    pub faced: bool,
    /// A result that closes becomes a solid.
    pub solid: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct RevolveSheet {
    pub chains: Vec<SegmentChain>,
    pub frame: Frame,
    pub axis: PlanarAxis,
    pub span: RevolveSpan,
    pub options: SheetOptions,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SweepSheet {
    pub chains: Vec<SegmentChain>,
    pub frame: Frame,
    pub path: PlanarPath,
    pub options: SweepSheetOptions,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SweepSheetOptions {
    pub orientation: SheetOrientation,
    /// The curves' scale at the path's end, growing evenly along it; 1 where it is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub scale: Option<f64>,
    /// As in `SheetOptions`.
    pub faced: bool,
    pub solid: bool,
}

/// As `SweepOrientation`, a direction written as it is.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SheetOrientation {
    Kept(KeptOrientation),
    Direction(Vec3),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum KeptOrientation {
    Perpendicular,
    Parallel,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct LoftSheet {
    /// All open or all closed. Ruled between two, smooth through more.
    pub sections: Vec<PlacedChain>,
    pub options: SheetOptions,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PlacedChain {
    pub frame: Frame,
    pub chain: SegmentChain,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Stitch {
    pub parts: Vec<NamedBody>,
    /// How near two edges must be; 0 for one from the bodies' size.
    pub tolerance: f64,
    /// A result that closes stays a surface body.
    #[serde(default)]
    pub stays_surface: bool,
    /// Counts the edges that faces of two parts share.
    #[serde(default)]
    pub count_seams: bool,
}

/// Faces of a body with its names.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct OfFaces {
    pub source: NamedBody,
    pub faces: FacePick,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PatchRegions {
    pub profiles: Vec<Profile>,
    pub frame: Frame,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PatchEdges {
    /// The body the edges are looked for on first, and the others the loop may run across.
    pub sources: Vec<NamedBody>,
    pub edges: Vec<PatchEdge>,
    /// Points the patch passes through.
    pub points: Vec<Vec3>,
    /// How much fuller the middle is, by the loop's size.
    pub crown: f64,
    /// Built as before upstream's change of the crown, for the steps recorded then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub as_saved: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PatchEdge {
    /// Its midpoint.
    pub at: Vec3,
    pub continuity: PatchContinuity,
}

/// How a surface meets the face beside it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum PatchContinuity {
    /// Touching.
    G0,
    /// Along its tangent plane.
    G1,
    /// With its curvature.
    G2,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Trim {
    pub source: NamedBody,
    pub tool: TrimTool,
    pub keep: TrimKeep,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum TrimTool {
    Plane {
        origin: Vec3,
        normal: Vec3,
    },
    /// A body as it is. `sides`: of one that closes, everything on the picked side is kept.
    Sheet {
        body: BodyId,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        sides: Option<bool>,
    },
    /// A face's surface, extended past the face.
    Surface {
        body: BodyId,
        face: u32,
    },
    /// Curves swept along `along` through the surface.
    Curves {
        chains: Vec<SegmentChain>,
        frame: Frame,
        along: Vec3,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum TrimKeep {
    /// The side of the cut the point lies on.
    Side(Vec3),
    /// The pieces the points lie on.
    Regions(Vec<Vec3>),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Split {
    pub source: NamedBody,
    /// One after another.
    pub cuts: Vec<SplitCut>,
    /// The keys (`SplitLump`) there may be: a cut that would make only others is not made there. Any where it is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub sides: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SplitCut {
    pub tool: SplitTool,
    pub role: CutRole,
    /// The sentence a split is refused with whose cut goes through no piece the cuts before it left; null: it may miss.
    pub refusal: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SplitTool {
    Plane {
        origin: Vec3,
        normal: Vec3,
    },
    /// A face's surface, extended past the face.
    Surface {
        body: BodyId,
        face: u32,
    },
    /// Faces of a body as they are.
    Faces {
        body: BodyId,
        faces: FacePick,
    },
    /// Curves swept along the frame's normal; `extend`: an open chain goes on along the tangents at its ends.
    Curves {
        chain: SegmentChain,
        frame: Frame,
        extend: bool,
    },
}

/// The name of a face along a cut.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum CutRole {
    /// One for all.
    One(String),
    /// By the tool body's face it lies on, in that body's order of faces.
    ByFace(Vec<String>),
    /// From the id of the curve it lies along.
    ByCurve(NameRule),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct JoinLumps {
    pub lumps: Vec<RoledBody>,
    /// The split's `edges`.
    pub edges: SplitEdges,
}

/// The names a split gives a surface body's edges.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SplitEdges {
    /// Those the cuts opened, then the body's own.
    pub named: Vec<NamedPoint>,
    /// How near a midpoint has to lie to be the one named, in mm: it goes by the size of the body that was split.
    pub within: f64,
}

/// An edge by its midpoint, with its name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct NamedPoint {
    pub at: Vec3,
    pub role: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Untrim {
    pub source: NamedBody,
    pub face: u32,
    /// The holes to take away, each by a point on it, or every one.
    pub holes: EdgePick,
    /// Also gives the face its surface's whole span.
    pub outer: bool,
    /// Replaces the face in the body; else it is a surface body alone.
    pub in_place: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Extend {
    pub source: NamedBody,
    /// By their midpoints.
    #[serde(deserialize_with = "places")]
    #[cfg_attr(feature = "ts", schemars(with = "Vec<[Option<f64>; 3]>"))]
    pub edges: Vec<Vec3>,
    pub mode: ExtendMode,
    pub limit: ExtendLimit,
    pub options: ExtendOptions,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum ExtendMode {
    /// The surface itself goes on.
    Natural,
    /// Along its tangent plane.
    Tangent,
    /// Keeping its curvature.
    Curvature,
    /// A ruled strip off the edges at an angle.
    Law,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum ExtendLimit {
    /// Across the surface.
    Distance(f64),
    UpTo(TrimTool),
    /// Back to the surface's own bounds.
    Bounds(#[cfg_attr(feature = "ts", ts(type = "true"))] bool),
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ExtendOptions {
    /// Of a `law` strip to the surface.
    pub angle: Radians,
    /// The edges beside a moved one are lengthened to meet it.
    pub neighbours: bool,
    pub solid: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Ruled {
    pub source: NamedBody,
    /// By their midpoints.
    #[serde(deserialize_with = "places")]
    #[cfg_attr(feature = "ts", schemars(with = "Vec<[Option<f64>; 3]>"))]
    pub edges: Vec<Vec3>,
    pub options: RuledOptions,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct RuledOptions {
    pub distance: f64,
    pub mode: RuledMode,
    /// The face the directions come from; null: the one beside the most picked edges.
    pub face: Option<u32>,
    pub flip: bool,
    pub solid: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum RuledMode {
    /// Along the normal of the face beside each edge.
    Normal,
    /// Going on from that face.
    Tangent,
    /// From `reference`, or from the face's normal where it is null.
    Angle {
        angle: Radians,
        reference: Option<Vec3>,
    },
    Direction {
        direction: Vec3,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Blend {
    pub from: BlendSide,
    pub to: BlendSide,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct BlendSide {
    pub source: NamedBody,
    /// By their midpoints.
    #[serde(deserialize_with = "places")]
    #[cfg_attr(feature = "ts", schemars(with = "Vec<[Option<f64>; 3]>"))]
    pub edges: Vec<Vec3>,
    pub continuity: PatchContinuity,
    /// The end of the chain nearer to this point is its start.
    pub seam: Option<Vec3>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct BoundaryLoop {
    pub frame: Frame,
    pub sides: Vec<BoundarySide>,
    /// How far the middle bows along the normal, between two curves.
    pub crown: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct BoundarySide {
    pub chain: SegmentChain,
    /// What refusals call it.
    pub label: String,
    pub continuity: PatchContinuity,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct BoundaryNetwork {
    pub u: Vec<NetworkCurve>,
    /// Each crosses every curve of `u`; none lofts through those alone.
    pub v: Vec<NetworkCurve>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum NetworkCurve {
    Chain {
        frame: Frame,
        chain: SegmentChain,
        label: String,
    },
    /// A side that shrinks to a point.
    Point {
        point: Vec3,
        label: String,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SurfaceCorner {
    pub a: CornerSide,
    pub b: CornerSide,
    pub shape: CornerShape,
    pub trim: CornerTrim,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct CornerSide {
    pub source: NamedBody,
    /// What refusals call the body.
    pub name: String,
    /// A point on what is kept.
    pub keep: Vec3,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum CornerShape {
    Fillet {
        radius: f64,
    },
    /// As `ChamferSize`; the first surface is the one that looks up most at the seam's middle.
    Chamfer {
        distance: f64,
        distance2: Option<f64>,
        angle: Option<Radians>,
        flip: bool,
    },
}

/// Which of the two bodies are cut back and sewn to what is built.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum CornerTrim {
    Both,
    First,
    None,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct MatchSurface {
    pub source: NamedBody,
    pub face: u32,
    pub target: NamedBody,
    /// Edges of the target, by their midpoints.
    #[serde(deserialize_with = "places")]
    #[cfg_attr(feature = "ts", schemars(with = "Vec<[Option<f64>; 3]>"))]
    pub edges: Vec<Vec3>,
    pub order: PatchContinuity,
    /// Built as before upstream's changes, for the steps recorded then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub as_saved: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FairFaces {
    pub source: NamedBody,
    pub faces: FacePick,
    pub options: FairOptions,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FairOptions {
    /// The fraction of each step that is taken, above 0 and at most 1.
    pub strength: f64,
    pub iterations: u32,
    /// Keeps the tangents at the face's edges as well.
    pub keep_edges: bool,
    /// The farthest a control point may move.
    pub tolerance: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Stitched {
    pub body: BodyId,
    pub topology: Topology,
    /// Its open edges.
    pub open: u32,
    /// The edges that faces of two parts share, where they were counted.
    pub seams: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Unstitched {
    pub taken: Built,
    /// What is left of the body; null where nothing is.
    pub rest: Option<Built>,
}

/// What the cuts of a split left.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SplitLumps {
    /// How many connected pieces the body was in before.
    pub had: u32,
    pub lumps: Vec<SplitLump>,
    /// For `joinLumps`, which names the edges of a surface body by them.
    pub edges: SplitEdges,
}

/// One connected piece of a split body.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SplitLump {
    /// The piece alone. It may share faces with the others.
    pub body: BodyId,
    pub face_roles: Vec<String>,
    /// On which side of each cut it lies: `+` or `-` per cut.
    pub key: String,
    /// Its volume, or a surface's area.
    pub size: f64,
    pub center: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Extended {
    pub body: BodyId,
    pub topology: Topology,
    /// What an extension by a distance runs through, where it does.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub meets: Option<ExtensionMeets>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum ExtensionMeets {
    /// The face it extends.
    Own,
    /// It could not be read.
    Unread,
    /// Another face of the body.
    Other,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct NetworkSurface {
    pub body: BodyId,
    pub topology: Topology,
    /// Why it does not run along an outer curve, or null.
    pub off: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Faired {
    pub body: BodyId,
    pub topology: Topology,
    pub report: FairReport,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FairReport {
    pub energy_before: f64,
    pub energy_after: f64,
    pub steps: u32,
    /// The farthest a control point moved.
    pub movement: f64,
    /// The energy after each step.
    pub energy_trace: Vec<f64>,
}
