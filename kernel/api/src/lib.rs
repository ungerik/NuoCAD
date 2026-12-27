//! What callers ask of NuoCAD's kernel and what it answers. Types only: `Session::run` (crate `nuocad-kernel`) takes a
//! [`Request`] and answers [`Done`] or a [`Failure`]. TypeScript gets the same types, generated from these.
//!
//! Lengths are millimetres. An angle's field says whether it is in degrees or radians.

mod answer;
mod buffer;
mod failure;
mod geometry;
mod request;

pub use answer::*;
pub use buffer::*;
pub use failure::*;
pub use geometry::*;
pub use request::*;

