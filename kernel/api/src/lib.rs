//! What callers ask of NuoCAD's kernel and what it answers. Types only. TypeScript gets the same types, generated from
//! these.
//!
//! One envelope ([`Done`], [`Failure`]) serves every request. The requests of the sketch solver ([`SketchRequest`]) are
//! answered by a file of their own (crate `nuocad-kernel-sketch`).
//!
//! Lengths are millimetres. An angle's field says whether it is in degrees or radians.

mod answer;
mod failure;
mod geometry;
mod sketch;

pub use answer::*;
pub use failure::*;
pub use geometry::*;
pub use sketch::*;
