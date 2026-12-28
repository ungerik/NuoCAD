//! Why something was not done.

use crate::StageTime;
use serde::Serialize;
#[cfg(feature = "ts")]
use ts_rs::TS;

/// A failure as a value: the sentence NuoCAD shows, and apart from it what a developer or an agent needs.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Failure {
    /// What failed: the request's `op`, or a basic solid's kind.
    pub operation: String,
    pub kind: FailureKind,
    /// The sentence a user reads.
    pub detail: String,
    /// What it was given, in short.
    pub input: String,
    pub debug: DebugRecord,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum FailureKind {
    /// NuoCAD does not do it, or not with this input.
    Refused { refusal: Refusal },
    /// The kernel gave up, or what it made is not the part.
    NotBuilt { alerts: Vec<Alert> },
    /// The deadline passed.
    Stopped { stage: String, after_ms: f64 },
    /// The instance trapped and takes no more calls. Written by the client, which outlives it.
    Crashed { retried: bool },
    /// The C++ side could not allocate. The instance is still usable.
    OutOfMemory,
    /// A fault in the kernel's own code, caught. With `unusable` the session was half changed, and the client takes the
    /// instance for dead.
    Internal { unusable: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub enum Refusal {
    /// A value that no such operation takes.
    Input,
    /// Not supported yet.
    Unsupported,
    /// A body or a part of one that is not there.
    Missing,
    /// The request cannot be read.
    Request,
    /// The file that answers is being loaded again after it crashed. The same request can be asked again.
    Restarting,
}

/// What the kernel says is at fault, with the parts it names.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Alert {
    pub code: String,
    pub parts: Vec<String>,
}

/// For developers and agents. No sentence depends on it.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct DebugRecord {
    /// The call into the C++ side that failed.
    pub call: Option<FailedCall>,
    /// The panic that was caught.
    pub panic: Option<Panic>,
    pub stages: Vec<StageTime>,
    /// Every way that was tried, with what came of it.
    pub attempts: Vec<Tried>,
    /// Every check, with its result.
    pub checks: Vec<Tried>,
    /// What OCCT wrote to its messenger.
    pub messages: Vec<String>,
    pub memory_bytes: f64,
    /// How many bodies the session holds. None where the instance has ended and cannot be asked.
    pub live_bodies: Option<u32>,
    pub build: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct FailedCall {
    pub function: String,
    pub step: String,
    pub exception: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Panic {
    pub message: String,
    pub place: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct Tried {
    pub what: String,
    pub outcome: String,
}

/// What this module was built from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS))]
pub struct BuildInfo {
    /// A hash over everything the module was built from.
    pub id: String,
    pub occt: String,
    pub kernel: String,
    pub rust: String,
    pub emscripten: String,
    pub flags: String,
}
