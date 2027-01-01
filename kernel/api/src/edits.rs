//! Faces of a finished body moved, split or taken away, and bodies resized and repaired.

use crate::*;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Scale {
    pub body: BodyId,
    /// The point that stays where it is.
    pub about: Vec3,
    /// Along x, y and z, each above 0. Three that are the same keep every surface's kind.
    pub factors: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct MoveFaces {
    pub source: NamedBody,
    pub faces: Vec<u32>,
    pub by: FaceMove,
}

/// Where a face goes. The faces round it grow or shrink on their own surfaces to meet it there.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum FaceMove {
    /// Along its normal, out of the material where `distance` is positive.
    Offset { distance: f64 },
    /// By a rigid motion, three rows of four.
    Motion { matrix: Vec<f64> },
    /// Onto a plane: flat faces only.
    Onto { plane: Plane },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SplitFaces {
    pub source: NamedBody,
    pub faces: Vec<u32>,
    pub tools: Vec<SplitTool>,
    /// Curves that are laid onto the faces first and then cut them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub laid: Option<LaidCurves>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct LaidCurves {
    pub pieces: Vec<SpacePiece>,
    /// As in `projectOnto`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub along: Option<Vec3>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct CarryBody {
    pub source: NamedBody,
    pub by: BodyMotion,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum BodyMotion {
    Slide {
        along: Vec3,
    },
    /// Right-handed about the axis, a whole turn at most.
    Turn {
        axis: Axis,
        angle: Degrees,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Repair {
    pub source: NamedBody,
    /// Open edges that lie this near to one another are sewn.
    pub gap: f64,
    /// Whether loops of open edges that are left are closed with a face.
    pub patch_holes: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Repaired {
    pub body: BodyId,
    pub topology: Topology,
    pub report: RepairReport,
}

/// What a repair found and what it left.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct RepairReport {
    pub before: Soundness,
    pub after: Soundness,
    /// Faces that the kernel's checker found a fault in, by their number before.
    pub faulty: Vec<u32>,
    /// How many holes were closed with a face.
    pub patched: u32,
    /// The loops of open edges that are left, each by the middles of its edges.
    pub holes: Vec<Vec<Vec3>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Soundness {
    /// Whether the kernel's checker finds nothing wrong.
    pub valid: bool,
    pub closed: bool,
    pub faces: u32,
    /// Edges that bound a face on one side only.
    pub open: u32,
    /// The largest tolerance of an edge.
    pub tolerance: f64,
    pub volume: Option<f64>,
}
