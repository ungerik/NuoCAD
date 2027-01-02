//! Where a plane cuts a body, and how a body looks from a side.

use crate::*;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Section {
    pub body: BodyId,
    pub frame: Frame,
    /// Only the face that holds this point is cut.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub face_at: Option<Vec3>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SectionPieces {
    pub body: BodyId,
    pub plane: Plane,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SectionRegions {
    pub body: BodyId,
    pub plane: Plane,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Silhouette {
    pub body: BodyId,
    pub frame: Frame,
}

/// One region of a section, its holes taken away.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SectionRegion {
    pub area_mm2: f64,
    /// Of the outer loop and the holes.
    pub perimeter_mm: f64,
    pub centroid: Vec3,
    pub holes: u32,
}
