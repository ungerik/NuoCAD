//! What an operation takes at all, asked before anything is built: the checks that the operations of
//! src/kernel/replicad.ts begin with.

use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM};
use nuocad_kernel_api::ProfileSegment;
use nuocad_kernel_geom::profile;

/// A piece too short to grow a wall: a circle by its radius, any other by its chord.
pub fn too_short<'a>(segments: impl IntoIterator<Item = &'a ProfileSegment>) -> Option<&'a ProfileSegment> {
    let size = |s: &ProfileSegment| if let ProfileSegment::Circle { r, .. } = s { *r } else { profile::chord_length(s) };
    segments.into_iter().find(|s| size(s) < MIN_LENGTH_MM)
}

/// Why a free-form piece whose weights end before its points do cannot be built: one that has them needs one for each point.
pub fn short_of_weights<'a>(segments: impl IntoIterator<Item = &'a ProfileSegment>) -> Option<String> {
    let short = |s: &ProfileSegment| match s {
        ProfileSegment::Bezier { pieces, weights: Some(weights), .. } => pieces.iter().zip(weights).any(|(points, own)| own.len() < points.len()),
        _ => false,
    };
    segments.into_iter().find(|s| short(s)).map(|s| format!("piece {} has fewer weights than points", s.curve_id()))
}

/// Whether numbers are finite and within the modelling range.
pub fn in_range(numbers: impl IntoIterator<Item = f64>) -> bool {
    numbers.into_iter().all(|x| x.is_finite() && x.abs() <= MODELLING_RANGE_MM)
}
