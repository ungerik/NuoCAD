//! What is measured on a body's exact edges and faces.

use crate::*;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum CurveKind {
    Line,
    Circle,
    Ellipse,
    Hyperbola,
    Parabola,
    Spline,
    Other,
}

/// An edge: what curve it runs along and where.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct EdgeShape {
    /// Its place in the body's order of edges, which counts one without length (a cone's tip) that is left out here.
    pub index: u32,
    pub kind: CurveKind,
    pub length: f64,
    /// Whether it ends where it starts.
    pub closed: bool,
    pub start: Vec3,
    pub end: Vec3,
    /// The point that names it to every other question.
    pub mid: Vec3,
    /// A circle's or an ellipse's.
    pub axis: Option<Axis>,
    /// A circle's, or an ellipse's larger one.
    pub radius: Option<f64>,
    /// An ellipse's smaller one.
    pub minor: Option<f64>,
    /// How far its curve may lie from the faces' surfaces.
    pub tolerance: f64,
    /// The faces it bounds.
    pub faces: Vec<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum FormKind {
    Plane,
    Cylinder,
    Cone,
    Sphere,
    Torus,
    Bezier,
    Spline,
    Revolution,
    Extrusion,
    Offset,
    /// Triangles without a surface, or one the kernel has no word for.
    Other,
}

/// A face as the kernel holds it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceForm {
    pub kind: FormKind,
    /// Whether the face looks the other way than its surface does.
    pub reversed: bool,
    pub area: f64,
    pub tolerance: f64,
    /// The range of the surface's parameters that it takes up: along u, along v.
    pub domain: [[f64; 2]; 2],
    /// A point on the face itself, off its boundary, and which way the face looks there.
    pub at: Vec3,
    pub normal: Vec3,
    pub loops: u32,
    /// How many edges bound it, a seam once.
    pub edges: u32,
    /// Edges it uses twice: where its surface closes on itself.
    pub seams: u32,
    pub vertices: u32,
    pub curves: Vec<CurveCount>,
    /// A cylinder's, a cone's (from its tip, toward where it widens) or a torus's.
    pub axis: Option<Axis>,
    /// A ball's.
    pub center: Option<Vec3>,
    /// A cylinder's, a ball's, a torus's larger one.
    pub radius: Option<f64>,
    /// A torus's tube.
    pub minor: Option<f64>,
    /// Between a cone's axis and its side.
    pub half_angle: Option<Degrees>,
    pub net: Option<SurfaceNet>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct CurveCount {
    pub kind: CurveKind,
    pub count: u32,
}

/// What a B-spline surface is made of, along u and along v.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SurfaceNet {
    pub degree: [u32; 2],
    pub poles: [u32; 2],
    /// Distinct ones.
    pub knots: [u32; 2],
    pub rational: bool,
    pub periodic: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SampleFaces {
    pub body: BodyId,
    pub faces: FacePick,
    /// How many places to ask along each side of a face's parameters, 2 to 64.
    pub across: u32,
}

/// A place on a face, and how the face bends there. A bend is 1 over its radius, positive where the face is hollow as seen
/// from outside and negative where it bulges.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceSample {
    pub at: Vec3,
    pub normal: Vec3,
    /// The two principal bends, the larger number first.
    pub bends: [f64; 2],
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Tightest {
    pub body: BodyId,
    pub faces: Vec<u32>,
    /// By their middles.
    pub edges: Vec<Vec3>,
}

/// Per face and per edge that was asked for, in their order; null for one that does not bend.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct TightestBends {
    pub faces: Vec<Option<TightestBend>>,
    pub edges: Vec<Option<TightestBend>>,
}

/// The smallest radius something bends with, and a place where it does.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct TightestBend {
    pub radius: f64,
    pub at: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Seams {
    pub body: BodyId,
    /// By their middles.
    pub edges: Vec<Vec3>,
    /// How many places along each, its ends included, 3 to 257.
    pub samples: u32,
}

/// How two faces meet along the edge they share.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Seam {
    pub faces: [u32; 2],
    pub length: f64,
    pub stations: Vec<SeamStation>,
}

/// One place along a seam. The bends are those of each face in the plane square to the edge, as 1 over their radius.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SeamStation {
    pub at: Vec3,
    /// From 0 to 1 along the edge.
    pub share: f64,
    /// How far the two faces' own points there lie apart.
    pub gap: f64,
    /// Between their normals.
    pub angle: Degrees,
    /// Null where a face has no normal or no bend of its own there.
    pub bends: Option<[f64; 2]>,
    /// How fast each bend changes on the way across the seam, per mm, and how fast that change does.
    pub changes: Option<[f64; 2]>,
    pub rates: Option<[f64; 2]>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Rays {
    pub body: BodyId,
    pub rays: Vec<Ray>,
    /// Faces nearer than this to a ray's start are passed: the one it starts on.
    pub least: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Ray {
    pub from: Vec3,
    pub way: Vec3,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct RayHit {
    pub at: Vec3,
    pub distance: f64,
    pub face: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Crossings {
    pub a: PickedFaces,
    pub b: PickedFaces,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ProjectOnto {
    pub pieces: Vec<SpacePiece>,
    pub onto: PickedFaces,
    /// The way the curves go until they meet the faces; each point by the shortest way, square to the faces, where it is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub along: Option<Vec3>,
}
