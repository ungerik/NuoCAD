//! What is answered.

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
