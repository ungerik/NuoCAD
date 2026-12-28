//! What is answered.

use crate::{BodyId, Bytes, Floats, Indices, Topology, Vec3};
use serde::Serialize;
#[cfg(feature = "ts")]
use ts_rs::TS;

/// What an operation made, where it came from and what it took.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Done<T> {
    pub value: T,
    pub history: History,
    /// What was built with a reservation.
    pub notices: Vec<Notice>,
    pub spent: Spent,
}

/// The value of an answer; which one belongs to which request, `Answers` says.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Response {
    Built(Built),
    Boolean(BooleanResult),
    Tessellation(Tessellation),
    Measures(Measures),
    Topology(Topology),
    Surfaces(Vec<FaceSurface>),
    Meets(bool),
    Body(BodyId),
    Share(Option<Facing>),
    Step(StepRead),
    Bytes(Bytes),
}

/// By `op`, the type of the answer's value. For TypeScript, whose client picks the type by the request.
#[cfg(feature = "ts")]
#[derive(TS)]
#[ts(rename_all = "camelCase")]
#[allow(dead_code)]
pub struct Answers {
    primitive: Built,
    extrude: Built,
    boolean: BooleanResult,
    fillet: Built,
    tessellate: Tessellation,
    measure: Measures,
    topology: Topology,
    face_surfaces: Vec<FaceSurface>,
    meets: bool,
    transform: BodyId,
    faces_share: Option<Facing>,
    face_stays: bool,
    read_step: StepRead,
    write_body: Bytes,
    read_body: BodyId,
    fail: bool,
}

/// A new body and its named parts.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Built {
    pub body: BodyId,
    pub topology: Topology,
}

/// What a boolean leaves: no body where nothing is left.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct BooleanResult {
    pub body: Option<BodyId>,
    /// Each face under the name of the operand's face it came from.
    pub topology: Topology,
    /// The solids in it.
    pub pieces: u32,
}

/// A body's triangles.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "purpose", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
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
#[cfg_attr(feature = "ts", derive(TS))]
pub struct FaceRange {
    pub start: u32,
    pub count: u32,
    pub center: Vec3,
}

/// The points of one edge in `lines`, in the body's order of edges.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct EdgeRange {
    pub start: u32,
    pub count: u32,
    pub midpoint: Vec3,
}

/// A body's measures. A surface body encloses nothing: its volume and centre are null.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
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
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Bounds {
    pub min: Vec3,
    pub max: Vec3,
}

/// The surface a face lies on.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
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
        /// From where to where it reaches round the axis, in radians from `xDir`.
        angles: [f64; 2],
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum Facing {
    Same,
    Opposite,
}

/// The bodies of a STEP file: its solids, then the shells that lie in none.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct StepRead {
    pub shapes: Vec<StepShape>,
    /// Faces and edges that lie in no body.
    pub left_out: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct StepShape {
    pub body: BodyId,
    pub topology: Topology,
    pub solid: bool,
    /// Whether the checker finds nothing wrong with it.
    pub valid: bool,
    /// The number (`#n`) of the entity it came from.
    pub entity: Option<u32>,
    /// Where the file places it, as three rows of four; null where it is left as it is.
    pub location: Option<Vec<f64>>,
}

/// How much is known of where parts came from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum Known {
    /// The kernel's own record.
    Exact,
    /// Read off the geometry.
    Inferred,
    #[default]
    Unknown,
}

/// Where the parts of what was made came from.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct History {
    pub generated: Known,
    pub modified: Known,
    pub deleted: Known,
    /// The faces that came from a face of an input. One that is not listed is new.
    pub faces: Vec<FaceOrigin>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct FaceOrigin {
    /// The face of what was made.
    pub face: u32,
    /// The input body, counted from 0 in the order of the request.
    pub input: u32,
    /// The input's face.
    pub from: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Notice {
    pub code: String,
    pub detail: String,
}

/// What an operation took.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Spent {
    pub ms: f64,
    pub stages: Vec<StageTime>,
    /// How often the kernel looked at the deadline; 0 where it could not have stopped. Null without a deadline.
    pub asked: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct StageTime {
    pub stage: String,
    pub ms: f64,
}
