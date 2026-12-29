//! A failure as a file that fails the same way again.

use crate::*;
use serde::Serialize;
#[cfg(feature = "ts")]
use {schemars::JsonSchema, ts_rs::TS};

/// A request that failed, with everything it was given, as one JSON file. The client writes and reads it
/// (src/kernel/client/reproduction.ts). It holds the user's geometry.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct Reproduction {
    /// `nuocad-kernel-reproduction`.
    pub format: String,
    /// 1.
    pub version: u32,
    /// The module it failed on.
    pub build: BuildInfo,
    /// Everything the session was asked before, oldest first, where it was traced: for a failure that depends on it.
    pub before: Vec<SavedCall>,
    /// The bodies that were freed between the last of `before` and the request that failed.
    pub released: Vec<BodyId>,
    /// The request that failed.
    pub request: SavedRequest,
    /// The deadline it had, in ms.
    pub deadline_ms: Option<u32>,
    /// The bodies the request names, where `before` is empty.
    pub bodies: SavedBodies,
    /// Bodies that could not be saved: what the file lacks to fail again.
    pub missing: Vec<BodyId>,
    /// Whether nothing is missing.
    pub complete: bool,
    pub failure: Failure,
}

/// A request that went before, and what came of it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SavedCall {
    /// The bodies that were freed since the request before it.
    pub released: Vec<BodyId>,
    pub request: SavedRequest,
    pub deadline_ms: Option<u32>,
    /// The bodies it made, in the order they stand in its answer.
    pub made: Vec<BodyId>,
    /// Its times; null where it failed.
    pub spent: Option<Spent>,
}

/// A request as the module was given it: the text, and the buffers beside it as base64.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SavedRequest {
    /// A `Request` whose arrays are the places of their buffers.
    #[cfg_attr(feature = "ts", ts(type = "unknown"))]
    #[cfg_attr(feature = "ts", schemars(with = "Request"))]
    pub json: serde_json::Value,
    pub buffers: Vec<String>,
}

/// Bodies in one stream, so that parts they share stay shared.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "ts", derive(TS, JsonSchema))]
pub struct SavedBodies {
    /// The ids the requests call them by, in the stream's order.
    pub ids: Vec<BodyId>,
    /// What `writeBodies` answers, as base64; empty where there is none.
    pub file: String,
}
