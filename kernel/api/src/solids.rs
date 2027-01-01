//! Solids from sizes and profiles, booleans, and what is read off a body.

use crate::*;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Primitive {
    pub solid: PrimitiveSolid,
    pub frame: Frame,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Extrude {
    pub profiles: Vec<Profile>,
    pub frame: Frame,
    pub extent: Extent,
}

/// A tapered extrude to look at without building it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct CheckTaper {
    pub profiles: Vec<Profile>,
    pub extent: Extent,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Boolean {
    pub operation: BooleanOperation,
    pub target: RoledBody,
    pub tools: Vec<RoledBody>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum BooleanOperation {
    Join,
    Cut,
    /// What the target shares with the tools, taken as one body.
    Intersect,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Transform {
    pub body: BodyId,
    /// Three rows of four: a rigid placement or a reflection.
    pub matrix: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceSet {
    pub body: BodyId,
    pub faces: Vec<u32>,
    /// The names of all the body's faces, in its order.
    pub roles: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceSlab {
    pub body: BodyId,
    /// A point on the face.
    pub at: Vec3,
    /// How far off the face the slab begins and ends, along its outward normal.
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Tessellate {
    pub body: BodyId,
    pub purpose: Purpose,
    /// How far the triangles may lie from the exact surface.
    pub tolerance: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum Purpose {
    Display,
    Print,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Triangles {
    pub body: BodyId,
    pub tolerance: f64,
}

/// A question about the part of a body at a point.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct AtPoint {
    pub body: BodyId,
    pub at: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct AtPoints {
    pub body: BodyId,
    pub points: Vec<Vec3>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FacesAt {
    pub body: BodyId,
    pub at: Vec3,
    /// How near a face must be; a ten-thousandth of the body's size where it is left out, 1e-5 mm at least.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub within: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct OfTheseFaces {
    pub body: BodyId,
    pub faces: Vec<u32>,
}

/// A question about one face.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct OfFace {
    pub body: BodyId,
    pub face: u32,
}

/// A question about a face near a place.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct NearFace {
    pub body: BodyId,
    pub face: u32,
    pub at: Vec3,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Meets {
    pub a: BodyId,
    pub b: BodyId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Distance {
    pub a: BodyId,
    pub b: BodyId,
    /// Only these faces of `a`; the whole body where it is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub a_faces: Option<Vec<u32>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub b_faces: Option<Vec<u32>>,
    /// Measures `a` as if it were moved by this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub shift: Option<Vec3>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FacesShare {
    pub a: BodyId,
    pub face: u32,
    pub b: BodyId,
    pub other: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceStays {
    pub a: BodyId,
    pub face: u32,
    pub b: BodyId,
    pub other: u32,
    pub between: Vec<PickedFaces>,
}

/// What a boolean leaves: no body where nothing is left.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct BooleanResult {
    pub body: Option<BodyId>,
    /// Each face under the name of the operand's face it came from.
    pub topology: Topology,
    /// The solids in it.
    pub pieces: u32,
}

/// The solids that picked faces close in, or why they close in none.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum FaceSetAnswer {
    Tool(FaceSetTool),
    Refusal(FaceSetRefusal),
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceSetTool {
    /// One solid for each pocket, hole or boss. A face that closes it where it opens on the body's face `r` is `mouth(r)`.
    pub tools: Vec<RoledBody>,
    /// Whether it is material of the body, which a copy is joined to, and not space, which a copy is cut from.
    pub joins: bool,
    /// The faces that were not picked and that the solids need to close.
    pub added: Vec<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum FaceSetRefusal {
    /// They do not close with their neighbours.
    Open,
    /// They hold no volume.
    Empty,
    /// They are partly a recess and partly raised.
    Mixed,
}

/// A body's triangles.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "purpose", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum Tessellation {
    /// Each face has points of its own, so that a sharp edge stays sharp in the shading.
    Display {
        /// x, y and z per point.
        positions: Floats,
        normals: Floats,
        /// Three points per triangle, counter-clockwise seen from outside.
        indices: Indices,
        faces: Vec<FaceRange>,
        /// Edges as pairs of points.
        lines: Floats,
        edges: Vec<EdgeRange>,
    },
    /// One closed mesh: every point once, every triangle facing out.
    Print { positions: Floats, indices: Indices, faces: Vec<FaceRange> },
}

/// The indices of one face's triangles, in the body's order of faces.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceRange {
    pub start: u32,
    pub count: u32,
    pub center: Vec3,
}

/// The points of one edge in `lines`, in the body's order of edges.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct EdgeRange {
    pub start: u32,
    pub count: u32,
    pub midpoint: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ExactTriangles {
    pub positions: Doubles,
    pub indices: Indices,
}

/// A body's measures. A surface body encloses nothing: its volume and centre are null.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Measures {
    pub closed: bool,
    pub volume_mm3: Option<f64>,
    pub area_mm2: f64,
    pub center_of_mass: Option<Vec3>,
    pub bbox: Bounds,
    pub faces: u32,
    pub edges: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Bounds {
    pub min: Vec3,
    pub max: Vec3,
}

/// The surface a face lies on.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum FaceSurface {
    Plane {
        origin: Vec3,
        normal: Vec3,
    },
    Cylinder {
        origin: Vec3,
        axis: Vec3,
        radius: f64,
        /// Whether it bulges out of the material.
        convex: bool,
        /// From where to where along the axis the face reaches, from `origin`.
        along: [f64; 2],
        x_dir: Vec3,
        /// From where to where it reaches round the axis, from `xDir`.
        angles: [Radians; 2],
        full_turn: bool,
        /// Whether it is a rectangle in angle and height.
        rectangular: bool,
        /// Points along each of its holes.
        holes: Vec<Vec<Vec3>>,
    },
    /// Any other: points and radii that every face on the same surface has in common.
    Other {
        #[serde(rename = "type")]
        #[cfg_attr(feature = "ts", ts(rename = "type"))]
        kind_of: String,
        marks: Vec<Vec3>,
        sizes: Vec<f64>,
    },
}

/// What tells a face again in another read of the same file.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceDescriptor {
    #[serde(rename = "type")]
    #[cfg_attr(feature = "ts", ts(rename = "type"))]
    pub kind: SurfaceKind,
    pub area: f64,
    /// Of a surface of revolution. Its direction has no sense of its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub axis: Option<Axis>,
    /// A cylinder's, a cone's where it is measured, a sphere's, a torus's larger one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub radius: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SurfaceKind {
    Plane,
    Cylinder,
    Cone,
    Sphere,
    Torus,
    BSpline,
    Other,
}

/// An edge through a point.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct EdgeAt {
    /// Its midpoint.
    pub mid: Vec3,
    pub curve: EdgeCurve,
    pub pieces: Vec<SpacePiece>,
    /// Whether it ends at the point.
    pub ends: bool,
    /// The way it runs there, where the point is an end or the midpoint.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub dir: Option<Vec3>,
}

/// The two ends of an edge and the way its curve runs at each.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct EdgeEnds {
    pub mid: Vec3,
    pub start: Vec3,
    pub start_dir: Vec3,
    pub end: Vec3,
    pub end_dir: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct EdgeTopology {
    pub edges: Vec<EdgeFacts>,
    pub faces: Vec<FaceLoops>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct EdgeFacts {
    /// The faces it bounds: one for an open edge, or for a seam its face uses twice.
    pub faces: Vec<u32>,
    /// The ends of an exactly straight edge.
    pub line: Option<[Vec3; 2]>,
    /// How far the two faces' outward normals turn across it at its sharpest point; null where it has not two faces.
    pub turn: Option<Degrees>,
    /// Whether the material's corner there points outward; null where that cannot be told.
    pub convex: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceLoops {
    pub flat: bool,
    /// The edges of each loop in the order they run round the face, the outer loop first. A seam stands in its loop twice.
    pub loops: Vec<Vec<u32>>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceGeometry {
    /// Its plane with the outward normal, where it is flat.
    pub plane: Option<Plane>,
    /// The outer loop first.
    pub loops: Vec<Vec<EdgeCurve>>,
}

/// One of several faces asked of together.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceAmong {
    /// A point on it.
    pub inside: Vec3,
    pub area: f64,
    /// Which of the others, by their place in the request, lie in its holes.
    pub round: Vec<u32>,
    /// The body's faces it shares an edge with.
    pub beside: Vec<u32>,
    /// The ways its surface's two parameters run at one place of them; zeros where one has none.
    pub axes: [Vec3; 2],
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct NearestPoint {
    pub at: Vec3,
    pub normal: Vec3,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum Place {
    In,
    /// On its skin, within the kernel's tolerance.
    On,
    Out,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct BodyDistance {
    pub distance: f64,
    /// The closest point on the first body, and on the second.
    pub from: Vec3,
    pub to: Vec3,
    /// One solid lies inside the other: they overlap, at distance 0.
    pub inner: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PointToSkin {
    /// Negative inside the material.
    pub distance: f64,
    pub closest: Vec3,
    /// A face that holds `closest`.
    pub face: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum Facing {
    Same,
    Opposite,
}
