//! STEP files, and solids from meshes.

use crate::*;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct ReadStep {
    pub file: Bytes,
    pub up: StepUp,
    pub frame: StepFrame,
}

/// The axis that points up in a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum StepUp {
    Z,
    Y,
}

/// Where a file's bodies are left: where the file places them, or each in its own part's frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum StepFrame {
    File,
    Part,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct WriteStep {
    pub product: String,
    pub bodies: Vec<StepBody>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct WriteStepAssembly {
    /// Each is written once, however often it is placed.
    pub products: Vec<StepProduct>,
    /// The one the file is of, by its place in `products`.
    pub root: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct StepProduct {
    pub name: String,
    pub bodies: Vec<StepBody>,
    pub children: Vec<PlacedProduct>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PlacedProduct {
    pub product: u32,
    /// Three rows of four.
    pub placement: Vec<f64>,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct StepBody {
    pub name: String,
    pub body: StepSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional = nullable))]
    pub look: Option<StepLook>,
    /// Looks of single faces.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts", ts(optional))]
    pub faces: Option<Vec<(u32, StepLook)>>,
}

/// A body of the session; or a mesh, which a file holds as triangles.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum StepSource {
    Body(BodyId),
    Mesh(Mesh),
}

/// A colour as `#rrggbb` (sRGB), and how far it covers: 0 is clear, 1 is solid.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct StepLook {
    pub color: String,
    pub opacity: f64,
}

/// Triangles. A mesh body is JavaScript's own and has no id: a request that needs one brings it along.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Mesh {
    /// x, y and z per point.
    pub positions: Doubles,
    /// Three points per triangle, counter-clockwise seen from outside.
    pub indices: Indices,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct MeshToSolid {
    pub mesh: Mesh,
    pub tolerance: f64,
}

/// The bodies of a STEP file: its solids, then the shells that lie in none.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct StepRead {
    pub shapes: Vec<StepShape>,
    /// Faces and edges that lie in no body.
    pub left_out: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct StepShape {
    pub body: StepSource,
    pub topology: Topology,
    pub solid: bool,
    /// Whether the checker finds nothing wrong with it.
    pub valid: bool,
    /// The number (`#n`) of the entity it came from.
    pub entity: Option<u32>,
    /// Where the file places it, as three rows of four; null where it is left as it is.
    pub location: Option<Vec<f64>>,
}
