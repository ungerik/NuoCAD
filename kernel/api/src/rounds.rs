//! Rounds, bevels, walls and offsets.

use crate::*;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Fillet {
    pub body: BodyId,
    pub edges: EdgePick,
    pub radius: f64,
    /// How the faces are named; the body's own numbered names where it is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub names: Option<FilletNames>,
    /// Per picked edge the earlier body its midpoint was read from, null for the body itself.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub named_on: Option<Vec<Option<BodyId>>>,
}

/// How a fillet names its faces: the names of the body it rounds, and the rule for a face that took the place of an edge, a
/// corner or a face.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FilletNames {
    pub topology: Topology,
    pub blend: NameRule,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FullRound {
    pub body: BodyId,
    /// One side, the end between them, the other side.
    pub faces: [u32; 3],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub names: Option<FilletNames>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Chamfer {
    pub body: BodyId,
    pub edges: EdgePick,
    pub size: ChamferSize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub names: Option<FilletNames>,
    /// As a fillet's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub named_on: Option<Vec<Option<BodyId>>>,
}

/// `distance` back from the edge along both faces, or along the first with `distance2` along the second, or with the bevel
/// at `angle` to the first.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ChamferSize {
    pub distance: f64,
    pub distance2: Option<f64>,
    pub angle: Option<Radians>,
    /// The first face is the one that looks up most; with this, the other.
    pub flip: bool,
    /// Where all three edges of a corner are chamfered.
    pub corner: ChamferCorner,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum ChamferCorner {
    /// The bevels run on until they meet in a point. Where that cannot be built the corner stays flat, and a notice
    /// `cornerFlat` says so.
    Mitre,
    /// The corner is cut off flat.
    Chamfer,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Shell {
    pub body: BodyId,
    /// The faces left open; none leaves a closed cavity.
    pub open: Vec<u32>,
    pub options: ShellOptions,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub names: Option<ShellNames>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ShellOptions {
    pub thickness: f64,
    pub direction: ShellDirection,
    /// Opens every face an opened one runs smoothly into as well.
    pub tangent_chain: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum ShellDirection {
    Inside,
    Outside,
    /// Half to each side.
    Both,
}

/// How a shell names its faces: the names of the body it hollows, and from a face's name that of its wall's inner side and
/// of the side of the opening cut through it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ShellNames {
    pub topology: Topology,
    pub inner: NameRule,
    pub opening: NameRule,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct DraftFaces {
    pub source: NamedBody,
    pub faces: Vec<DraftedFace>,
    /// Each face turns about the line where it meets this plane.
    pub neutral: Plane,
    /// Positive leans in along each face's `pull`.
    pub angle: Degrees,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct DraftedFace {
    pub index: u32,
    pub pull: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct OffsetFaces {
    pub source: NamedBody,
    pub faces: Vec<u32>,
    /// 0 copies them.
    pub distance: f64,
    /// How near two offsets must meet to be joined.
    pub tolerance: f64,
    /// Takes each face's smooth chain of faces with it.
    pub chain: bool,
    /// A result that closes becomes a solid.
    pub solid: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Thicken {
    pub source: NamedBody,
    /// Along the faces' normals; negative against them.
    pub thickness: f64,
    /// Half to each side.
    pub symmetric: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FullRounded {
    pub body: BodyId,
    pub topology: Topology,
    pub radius: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Shelled {
    pub body: BodyId,
    pub topology: Topology,
    /// The solids in it, which a cavity can cut apart.
    pub pieces: u32,
}
