//! Solids from sections that are moved: sweeps, turns, lofts and wraps.

use crate::*;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Sweep {
    /// In coordinates at the path's start: x along the path's tangent × `binormal`, y along `binormal`.
    pub section: ProfileLoop,
    pub path: PlanarPath,
    pub binormal: Vec3,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SweepPath {
    /// Used where it lies.
    pub section: SweepSection,
    pub path: SpacePath,
    pub orientation: SweepOrientation,
    /// How far the section turns about the path over its length, evenly along it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub twist: Option<Degrees>,
}

/// A sweep to look at before it is built.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct CheckSweep {
    pub section: SweepSection,
    pub path: SpacePath,
    pub orientation: SweepOrientation,
}

/// What a sweep does to itself. Of a path with corners each run between them is looked at by itself: runs that meet or
/// cross are joined.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SweepFlaws {
    /// Where the path bends too tightly for the section, which folds back through itself there: the worst place.
    pub bend: Option<TightBend>,
    /// Whether its walls cross where the path comes back past them. Not looked at where it folds.
    pub into_itself: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct TightBend {
    pub at: Vec3,
    /// The path's radius of curvature there.
    pub radius: f64,
    /// How far the section reaches towards the inside of the bend, square to the path.
    pub reach: f64,
    /// The most it may reach: `radius` for a section square to the path, less for a tilted one.
    pub allowed: f64,
}

/// A closed region to sweep, in its frame's coordinates.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SweepSection {
    pub frame: Frame,
    pub outer: ProfileLoop,
    pub holes: Vec<ProfileLoop>,
    /// The name of the wall a curve grows, from the curve's id; `side:<curve id>` where it is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub wall_role: Option<NameRule>,
}

/// How a section turns along its path.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum SweepOrientation {
    /// Square to the path, without twisting about it.
    Perpendicular,
    /// It only moves.
    Parallel,
    /// Square to the path, this direction's projection kept.
    Direction(Vec3),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ScrewSweep {
    pub section: ProfileLoop,
    pub frame: Frame,
    pub axis: Axis,
    /// How far it moves along the axis in one turn; negative for a left-handed screw.
    pub pitch: f64,
    /// Counter-clockwise about the axis.
    pub turns: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Revolve {
    pub section: ProfileLoop,
    pub frame: Frame,
    pub axis: PlanarAxis,
    /// Above 0 and at most 360, counter-clockwise about the axis.
    pub angle: Degrees,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct RevolveProfiles {
    pub profiles: Vec<Profile>,
    pub frame: Frame,
    pub axis: PlanarAxis,
    pub span: RevolveSpan,
}

/// Where a turn runs. Its positive sense carries what is turned toward the frame's normal.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum RevolveSpan {
    /// From `start` round from the frame's plane, `sweep` far.
    Turn { start: Degrees, sweep: Degrees },
    /// From the frame's plane until it reaches a point.
    ToPoint { to_point: Vec3 },
    /// Until it meets the first half of a plane through the axis.
    ToPlane { to_plane: Plane },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct LoftProfiles {
    /// Ruled between two, smooth through more.
    pub sections: Vec<LoftSection>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum LoftSection {
    Profile {
        frame: Frame,
        profile: Profile,
    },
    /// The first or the last: the loft closes there.
    Point {
        point: Vec3,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Wrap {
    pub profiles: Vec<Profile>,
    /// A plane that touches the wall. Lengths across its line of contact become lengths along the wall.
    pub frame: Frame,
    pub wall: CylinderAxis,
    /// The radii between which the solid lies.
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct CylinderAxis {
    pub origin: Vec3,
    pub axis: Vec3,
    pub radius: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Lofted {
    pub body: BodyId,
    pub topology: Topology,
    /// Flat walls of a smooth loft pass through each other, which OCCT takes for a valid body.
    pub crosses: bool,
}
