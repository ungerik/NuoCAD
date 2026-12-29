//! Why something was not done.

use crate::StageTime;
use serde::Serialize;
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

/// A failure as a value: the sentence NuoCAD shows, and apart from it what a developer or an agent needs.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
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
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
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
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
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

/// What the kernel says is at fault, with what it names: the parts of bodies, or the constraints of a sketch.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Alert {
    /// The kernel's own word for it.
    pub code: String,
    /// The parts of the inputs. One that the operation made on the way is in none and is not listed.
    pub parts: Vec<PartAt>,
    /// The constraints of the request's sketch, by their ids. Empty for a request about bodies.
    pub constraints: Vec<String>,
}

/// A part of an input body.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PartAt {
    /// The input body, counted from 0 in the order of the request; one it names twice counts once.
    pub input: u32,
    pub kind: PartKind,
    /// Its place among the input's distinct parts of that kind. For a face that is the topology's order.
    pub index: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub enum PartKind {
    Face,
    Edge,
    Corner,
}

/// For developers and agents. No sentence depends on it.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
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
    /// What each body it was given has, in the order of the request.
    pub given: Vec<PartCount>,
    /// The same of the last body it had built when it failed; null where it had built none.
    pub built: Option<PartCount>,
    /// What OCCT wrote to its messenger.
    pub messages: Vec<String>,
    pub memory_bytes: f64,
    /// How many bodies the session holds. None where the instance has ended and cannot be asked.
    pub live_bodies: Option<u32>,
    pub build: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct FailedCall {
    pub function: String,
    pub step: String,
    pub exception: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Panic {
    pub message: String,
    pub place: String,
}

/// How many distinct faces and edges a body has.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct PartCount {
    pub faces: u32,
    pub edges: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Tried {
    pub what: String,
    pub outcome: String,
}

/// What this module was built from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct BuildInfo {
    /// A hash over everything the module was built from.
    pub id: String,
    pub occt: String,
    pub kernel: String,
    pub rust: String,
    pub emscripten: String,
    pub flags: String,
}
