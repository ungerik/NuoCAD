//! What callers ask of NuoCAD's kernel and what it answers. Types only: `Session::run` (crate `nuocad-kernel`) takes a
//! [`Request`] and answers [`Done`] or a [`Failure`]. TypeScript gets the same types, generated from these, and each request
//! and answer has a JSON Schema. docs/kernel-api.md says what the types do not.
//!
//! The requests of the sketch solver ([`SketchRequest`]) are answered by a file of their own (crate `nuocad-kernel-sketch`),
//! in the same envelope, and have schemas of their own.
//!
//! Lengths are millimetres, and a field without a word of its own is one. An angle's type is [`Degrees`] or [`Radians`];
//! in the sketch solver's requests its field says which it is.

mod answer;
mod buffer;
mod edits;
mod exchange;
mod failure;
mod geometry;
mod inspection;
pub mod json;
mod reproduction;
mod request;
mod rounds;
mod sections;
mod sketch;
mod solids;
mod surfaces;
mod sweeps;

pub use answer::*;
pub use buffer::*;
pub use edits::*;
pub use exchange::*;
pub use failure::*;
pub use geometry::*;
pub use inspection::*;
pub use reproduction::*;
pub use request::*;
pub use rounds::*;
pub use sections::*;
pub use sketch::*;
pub use solids::*;
pub use surfaces::*;
pub use sweeps::*;
