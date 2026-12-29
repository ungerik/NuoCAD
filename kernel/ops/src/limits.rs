//! What an operation takes at all, asked before anything is built: the checks that the operations of
//! src/kernel/replicad.ts begin with, and one of its own (`incomplete_curve`).

use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM};
use nuocad_kernel_api::ProfileSegment;
use nuocad_kernel_geom::profile;

/// A piece too short to grow a wall: a circle by its radius, any other by its chord.
pub fn too_short<'a>(segments: impl IntoIterator<Item = &'a ProfileSegment>) -> Option<&'a ProfileSegment> {
    let size = |s: &ProfileSegment| if let ProfileSegment::Circle { r, .. } = s { *r } else { profile::chord_length(s) };
    segments.into_iter().find(|s| size(s) < MIN_LENGTH_MM)
}

/// Why the first free-form piece that lacks points or weights cannot be built: each of its Bézier pieces needs points, and
/// one that has weights needs one for each point. The arithmetic of sections reads both without asking.
pub fn incomplete_curve<'a>(segments: impl IntoIterator<Item = &'a ProfileSegment>) -> Option<String> {
    segments.into_iter().find_map(|s| {
        let ProfileSegment::Bezier { pieces, weights, curve_id, .. } = s else { return None };
        if pieces.is_empty() || pieces.iter().any(Vec::is_empty) {
            return Some(format!("piece {curve_id} has a part without points"));
        }
        let short = weights.iter().flatten().zip(pieces).any(|(own, points)| own.len() < points.len());
        short.then(|| format!("piece {curve_id} has fewer weights than points"))
    })
}

/// Whether numbers are finite and within the modelling range.
pub fn in_range(numbers: impl IntoIterator<Item = f64>) -> bool {
    numbers.into_iter().all(|x| x.is_finite() && x.abs() <= MODELLING_RANGE_MM)
}
