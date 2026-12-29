//! How the pieces of a path in space are read.

use nuocad_kernel_api::{SpacePiece, Vec3};

/// The readings of a piece that the twist and the mitres ask for. They are src/kernel/spacePath.ts's, which follows
/// solidcore and so has its translation in the crate `geom-solidcore`. This crate may not use that one, for the licence: the
/// caller hands them in (`space_path::READS`).
#[derive(Clone, Copy)]
pub struct Reads {
    pub start: fn(&SpacePiece) -> Vec3,
    pub end: fn(&SpacePiece) -> Vec3,
    /// The unit tangent at a place from 0 to 1.
    pub tangent: fn(&SpacePiece, f64) -> Vec3,
    pub length: fn(&SpacePiece) -> f64,
    /// The parts before and after a place from 0 to 1.
    pub split: fn(&SpacePiece, f64) -> [SpacePiece; 2],
}
