//! What an operation takes at all, asked before anything is built.

use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM};
use nuocad_kernel_api::ProfileSegment;
use nuocad_kernel_geom::profile;

/// A piece too short to grow a wall: a circle by its radius, any other by its chord.
pub fn too_short<'a>(segments: impl IntoIterator<Item = &'a ProfileSegment>) -> Option<&'a ProfileSegment> {
    let size = |s: &ProfileSegment| if let ProfileSegment::Circle { r, .. } = s { *r } else { profile::chord_length(s) };
    segments.into_iter().find(|s| size(s) < MIN_LENGTH_MM)
}

/// Whether numbers are finite and within the modelling range.
pub fn in_range(numbers: impl IntoIterator<Item = f64>) -> bool {
    numbers.into_iter().all(|x| x.is_finite() && x.abs() <= MODELLING_RANGE_MM)
}
