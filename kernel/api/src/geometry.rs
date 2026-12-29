//! Places, profiles and named parts.

use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

pub type Vec2 = [f64; 2];
pub type Vec3 = [f64; 3];

/// An angle in degrees.
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Degrees(pub f64);

/// An angle in radians.
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Radians(pub f64);

/// A point of a plane and the way it faces.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Plane {
    pub origin: Vec3,
    pub normal: Vec3,
}

/// A point of an axis and the way it runs.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Axis {
    pub origin: Vec3,
    pub direction: Vec3,
}

/// An axis in a frame's plane, in the frame's coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PlanarAxis {
    pub origin: Vec2,
    pub direction: Vec2,
}

/// A plane with its axes: `xDir`, `yDir` and `normal` are unit vectors square to each other.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Frame {
    pub origin: Vec3,
    pub x_dir: Vec3,
    pub y_dir: Vec3,
    pub normal: Vec3,
}

/// A piece of a profile's outline in the frame's coordinates; `curveId` names the sketch curve it came from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum ProfileSegment {
    Line {
        from: Vec2,
        to: Vec2,
        curve_id: String,
    },
    /// `ccw`: it runs counter-clockwise from `from` to `to`; `mid` is a point on it halfway.
    Arc {
        from: Vec2,
        to: Vec2,
        center: Vec2,
        mid: Vec2,
        ccw: bool,
        curve_id: String,
    },
    /// `cw`: it runs clockwise. An extrude turns its holes by their loop and does not read it.
    Circle {
        center: Vec2,
        r: f64,
        curve_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        cw: Option<bool>,
    },
    /// Bézier pieces end to end, each its control points, rational with `weights` per piece: one curve, one wall.
    Bezier {
        from: Vec2,
        to: Vec2,
        pieces: Vec<Vec<Vec2>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        weights: Option<Vec<Vec<f64>>>,
        curve_id: String,
    },
}

impl ProfileSegment {
    pub fn curve_id(&self) -> &str {
        match self {
            Self::Line { curve_id, .. } | Self::Arc { curve_id, .. } | Self::Circle { curve_id, .. } | Self::Bezier { curve_id, .. } => curve_id,
        }
    }

    /// Its two ends; a circle has none.
    pub fn ends(&self) -> Option<(Vec2, Vec2)> {
        match self {
            Self::Line { from, to, .. } | Self::Arc { from, to, .. } | Self::Bezier { from, to, .. } => Some((*from, *to)),
            Self::Circle { .. } => None,
        }
    }
}

/// A closed loop: its segments end to end, or a circle alone.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ProfileLoop {
    pub segments: Vec<ProfileSegment>,
}

/// A closed region: an outer loop and the loops of its holes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Profile {
    pub outer: ProfileLoop,
    pub holes: Vec<ProfileLoop>,
    /// Enclosed area in mm², the holes taken away.
    pub area: f64,
}

/// Curves end to end: closed where the last ends at the first's start, as a circle alone does.
pub type SegmentChain = Vec<ProfileSegment>;

/// A path on a frame's plane, open or closed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PlanarPath {
    pub frame: Frame,
    pub segments: SegmentChain,
}

/// A path in space: pieces end to end, open or closed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SpacePath {
    pub pieces: Vec<SpacePiece>,
}

/// A piece of a path in space, with the id of the curve it came from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SpacePiece {
    Line {
        from: Vec3,
        to: Vec3,
        curve_id: String,
    },
    /// Counter-clockwise about `x` × `y`, unit vectors square to each other, from the angle `start` to `end`.
    Arc {
        center: Vec3,
        x: Vec3,
        y: Vec3,
        radius: f64,
        start: Degrees,
        end: Degrees,
        curve_id: String,
    },
    /// One piece by its 2 to 10 control points, rational with `weights`.
    Bezier {
        points: Vec<Vec3>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        weights: Option<Vec<f64>>,
        curve_id: String,
    },
}

/// A curve in space: exact for a line, a circle and an arc, points along any other.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum EdgeCurve {
    Line {
        a: Vec3,
        b: Vec3,
    },
    /// Counter-clockwise about `normal`.
    Circle {
        center: Vec3,
        normal: Vec3,
        r: f64,
    },
    /// Counter-clockwise about `normal` from `a` to `b`; `mid` lies on it halfway.
    Arc {
        center: Vec3,
        normal: Vec3,
        a: Vec3,
        b: Vec3,
        mid: Vec3,
    },
    Other {
        /// The kernel's word for its type.
        #[serde(rename = "type")]
        #[cfg_attr(feature = "ts", ts(rename = "type"))]
        kind_of: String,
        points: Vec<Vec3>,
    },
}

/// How far a profile is extruded along its frame's normal.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum Extent {
    Distance {
        distance: f64,
        direction: Direction,
    },
    /// `distance` in all, half to each side.
    Symmetric {
        distance: f64,
    },
    /// From `low` to `high`. `taper`: how far the walls lean outward below the plane and above it. `firstBelow`: the
    /// side below is the one the caller calls the first.
    Span {
        low: f64,
        high: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional))]
        taper: Option<[Degrees; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "ts", ts(optional, type = "true"))]
        first_below: Option<bool>,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum Direction {
    Positive,
    Negative,
}

/// A basic solid by its sizes: a box's along the frame's x, y and normal.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum PrimitiveSolid {
    Box { size: Vec3 },
    Cylinder { radius: f64, height: f64 },
    Sphere { radius: f64 },
    Torus { major: f64, minor: f64 },
}

/// A face of a body with its name.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FaceInfo {
    /// Its place in the body's order of faces.
    pub index: u32,
    pub role: String,
    /// The name it had before this operation numbered it among others of that name, or before a fillet named a piece
    /// after the faces it ends at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub of: Option<String>,
    /// The other faces a boolean merged into this one, by their names before it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub also: Option<Vec<String>>,
    /// Another face of this name was of more than one of the bodies this one is made of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional, type = "true"))]
    pub mixed: Option<bool>,
    pub center: Vec3,
    pub normal: Vec3,
}

/// An edge of a body, named by the faces it joins.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct EdgeInfo {
    pub index: u32,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub of: Option<String>,
    pub midpoint: Vec3,
}

/// A corner of a body, named by the faces that meet there.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct VertexInfo {
    pub index: u32,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub of: Option<String>,
    pub point: Vec3,
}

/// The named parts of a body, each list in the order the API defines: faces as the body holds them, edges and corners by
/// name.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Topology {
    pub faces: Vec<FaceInfo>,
    pub edges: Vec<EdgeInfo>,
    /// Left out of names recorded before corners had any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub vertices: Option<Vec<VertexInfo>>,
}
