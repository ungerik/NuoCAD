//! What every answer has beside its value.

use crate::*;
use serde::Serialize;
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

/// What an operation made, where it came from and what it took.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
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
    Lofted(Lofted),
    FullRounded(FullRounded),
    Shelled(Shelled),
    Tessellation(Tessellation),
    Measures(Measures),
    Topology(Topology),
    Surfaces(Vec<FaceSurface>),
    Truth(bool),
    Body(BodyId),
    Bodies(Vec<BodyId>),
    Share(Option<Facing>),
    Step(StepRead),
    Stitched(Stitched),
    Unstitched(Unstitched),
    Split(SplitLumps),
    Extended(Extended),
    Network(NetworkSurface),
    Faired(Faired),
    Bytes(Bytes),
    Curves(Vec<EdgeCurve>),
    Regions(Vec<SectionRegion>),
    Triangles(ExactTriangles),
    Curve(Option<EdgeCurve>),
    Pieces(Option<Vec<SpacePiece>>),
    CurvePieces(Vec<Vec<SpacePiece>>),
    EdgesAt(Vec<EdgeAt>),
    EdgeEnds(Vec<EdgeEnds>),
    EdgeTopology(EdgeTopology),
    FaceGeometry(Option<FaceGeometry>),
    Descriptors(Vec<FaceDescriptor>),
    Places(Vec<u32>),
    FacesAmong(Vec<FaceAmong>),
    Point(Option<Vec3>),
    Nearest(Option<NearestPoint>),
    Where(Vec<Place>),
    Distance(BodyDistance),
    Distances(Vec<PointToSkin>),
    FaceSet(FaceSetAnswer),
    Count(u32),
    Flaws(SweepFlaws),
    Said(Option<String>),
    EdgeShapes(Vec<EdgeShape>),
    FaceForms(Vec<FaceForm>),
    Samples(Vec<Vec<FaceSample>>),
    Nets(Vec<FaceNet>),
    Tightest(TightestBends),
    Seams(Vec<Option<Seam>>),
    Hits(Vec<Option<RayHit>>),
    Curved(Vec<Vec<SpacePiece>>),
    Repaired(Repaired),
    /// For the test of an answer that JSON cannot carry.
    Number(f64),
}

/// A new body and its named parts.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Built {
    pub body: BodyId,
    pub topology: Topology,
}

/// How much is known of where parts came from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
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
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct History {
    pub generated: Known,
    pub modified: Known,
    pub deleted: Known,
    /// The faces that came from a face of an input. One that is not listed is new.
    pub faces: Vec<FaceOrigin>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceOrigin {
    /// The face of what was made.
    pub face: u32,
    /// The input body, counted from 0 in the order of the request.
    pub input: u32,
    /// The input's face.
    pub from: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Notice {
    pub code: NoticeCode,
    /// The sentence a user reads.
    pub detail: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum NoticeCode {
    /// A chamfered corner that was to run to a point stayed flat.
    CornerFlat,
    /// A check of what was built could not be made.
    Unchecked,
}

/// What an operation took.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Spent {
    pub ms: f64,
    pub stages: Vec<StageTime>,
    /// How often the kernel looked at the deadline; 0 where it could not have stopped. Null without a deadline.
    pub asked: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct StageTime {
    pub stage: String,
    pub ms: f64,
}
