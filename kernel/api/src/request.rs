//! What is asked.

use crate::{Bytes, Extent, Frame, PrimitiveSolid, Profile, Topology, Vec3};
use serde::{Deserialize, Deserializer, Serialize};
#[cfg(feature = "ts")]
use ts_rs::TS;

/// A body of a session. A session gives each id out once, so a late release never frees another body.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct BodyId {
    pub session: u32,
    /// Below 2^53, so that JavaScript's numbers hold it exactly.
    #[cfg_attr(feature = "ts", ts(type = "number"))]
    pub serial: u64,
}

/// One operation, told by its `op`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum Request {
    /// A basic solid on a frame.
    Primitive {
        solid: PrimitiveSolid,
        frame: Frame,
    },
    /// Closed profiles on a frame made solid along its normal, joined where they touch.
    Extrude {
        profiles: Vec<Profile>,
        frame: Frame,
        extent: Extent,
    },
    Boolean {
        operation: BooleanOperation,
        target: RoledBody,
        tools: Vec<RoledBody>,
    },
    /// A round on a body's edges.
    Fillet {
        body: BodyId,
        edges: EdgePick,
        radius: f64,
        /// How the faces are named; the body's own numbered names where it is left out.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        names: Option<FilletNames>,
        /// Per picked edge the earlier body its midpoint was read from, null for the body itself.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        named_on: Option<Vec<Option<BodyId>>>,
    },
    /// A body's triangles, for drawing (with normals and edge lines) or for print (one closed mesh).
    Tessellate {
        body: BodyId,
        purpose: Purpose,
        tolerance: f64,
    },
    Measure {
        body: BodyId,
    },
    /// A body's parts, numbered.
    Topology {
        body: BodyId,
    },
    /// The surface under each face, in the body's order of faces.
    FaceSurfaces {
        body: BodyId,
    },
    /// Whether two bodies touch or overlap.
    Meets {
        a: BodyId,
        b: BodyId,
    },
    /// A copy moved by a matrix of three rows of four.
    Transform {
        body: BodyId,
        matrix: Vec<f64>,
    },
    /// Whether two faces lie on one another in part, and whether they look the same way.
    FacesShare {
        a: BodyId,
        face: u32,
        b: BodyId,
        other: u32,
    },
    /// Whether a part of a face lies on a face of an earlier body and on the given faces of every body between.
    FaceStays {
        a: BodyId,
        face: u32,
        b: BodyId,
        other: u32,
        between: Vec<PickedFaces>,
    },
    /// The bodies of a STEP file.
    ReadStep {
        file: Bytes,
        up: StepUp,
        frame: StepFrame,
    },
    /// A body as bytes that `readBody` takes in any session of the same kernel.
    WriteBody {
        body: BodyId,
    },
    ReadBody {
        file: Bytes,
    },
    /// For the tests of what a failure does.
    Fail {
        how: FailHow,
    },
}

impl Request {
    /// Its `op`.
    pub fn op(&self) -> &'static str {
        match self {
            Self::Primitive { .. } => "primitive",
            Self::Extrude { .. } => "extrude",
            Self::Boolean { .. } => "boolean",
            Self::Fillet { .. } => "fillet",
            Self::Tessellate { .. } => "tessellate",
            Self::Measure { .. } => "measure",
            Self::Topology { .. } => "topology",
            Self::FaceSurfaces { .. } => "faceSurfaces",
            Self::Meets { .. } => "meets",
            Self::Transform { .. } => "transform",
            Self::FacesShare { .. } => "facesShare",
            Self::FaceStays { .. } => "faceStays",
            Self::ReadStep { .. } => "readStep",
            Self::WriteBody { .. } => "writeBody",
            Self::ReadBody { .. } => "readBody",
            Self::Fail { .. } => "fail",
        }
    }
}

/// A body and the name of each of its faces, in its order of faces.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct RoledBody {
    pub body: BodyId,
    pub face_roles: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct PickedFaces {
    pub body: BodyId,
    pub faces: Vec<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum BooleanOperation {
    Join,
    Cut,
    Intersect,
}

/// Edges by their midpoints, or every edge.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum EdgePick {
    All(AllEdges),
    At(#[serde(deserialize_with = "places")] Vec<Vec3>),
}

/// JSON writes a number that is not finite as `null`. A midpoint with one names no edge, and the fillet says so.
fn places<'de, D: Deserializer<'de>>(from: D) -> Result<Vec<Vec3>, D::Error> {
    let given = Vec::<[Option<f64>; 3]>::deserialize(from)?;
    Ok(given.into_iter().map(|p| p.map(|x| x.unwrap_or(f64::NAN))).collect())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum AllEdges {
    All,
}

/// How a fillet names its faces: the names of the body it rounds, and the rule for a face that a round made.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct FilletNames {
    pub topology: Topology,
    pub blend: NameRule,
}

/// A naming rule as data: the name of what was replaced, between two texts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct NameRule {
    pub before: String,
    pub after: String,
}

impl NameRule {
    pub fn name(&self, replaced: &str) -> String {
        format!("{}{replaced}{}", self.before, self.after)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum Purpose {
    Display,
    Print,
}

/// The axis that points up in a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum StepUp {
    Z,
    Y,
}

/// Where a file's bodies are left: where the file places them, or each in its own part's frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum StepFrame {
    File,
    Part,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum FailHow {
    /// A panic in the Rust code.
    Panic,
    /// A panic while the bodies go into the session, which leaves it half changed.
    PanicHalfway,
    /// A trap in the C++ code, which ends the instance.
    Trap,
}

/// How long a request may take, from the start of the call.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Budget {
    /// OCCT is asked to stop then. It looks only at some points of a boolean, a meshing and a STEP read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub deadline_ms: Option<u32>,
}
