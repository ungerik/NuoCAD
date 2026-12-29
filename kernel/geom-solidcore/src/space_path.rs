//! The pieces of a path in space (src/kernel/spacePath.ts): their ends, points and tangents along them, and their parts.
//!
//! Adapted from solidcraft solidcore/crates/cad-geom/src/path.rs (PathSpan) at b01cd9515700fedc2f2bc2051b472dc93859d65e
//! (Apache-2.0), by way of the TypeScript; see ATTRIBUTION.md. SPDX-License-Identifier: Apache-2.0

use nuocad_kernel_api::{Degrees, SpacePiece, Vec3};
use nuocad_kernel_geom::bezier::{bezier_point, split_rational_bezier};
use nuocad_kernel_geom::path::Reads;
use nuocad_kernel_geom::vec3::{add, dist3, len3, scale, sub, unit3};
use std::f64::consts::PI;

const DEG_TO_RAD: f64 = PI / 180.0;

/// These functions, as the crate `geom` takes them.
pub const READS: Reads = Reads { start: piece_start, end: piece_end, tangent: piece_tangent, length: piece_length, split: split_piece };

/// The angle of an arc at `t`, in degrees.
fn degrees_at(start: Degrees, end: Degrees, t: f64) -> f64 {
    start.0 + (end.0 - start.0) * t
}

/// The point at `t` in 0 to 1 along a piece: a Bézier piece by its parameter, an arc by its angle.
pub fn piece_point(p: &SpacePiece, t: f64) -> Vec3 {
    match p {
        SpacePiece::Line { from, to, .. } => add(scale(*from, 1.0 - t), scale(*to, t)),
        SpacePiece::Arc { center, x, y, radius, start, end, .. } => {
            let a = degrees_at(*start, *end, t) * DEG_TO_RAD;
            add(*center, add(scale(*x, radius * a.cos()), scale(*y, radius * a.sin())))
        }
        SpacePiece::Bezier { points, weights, .. } => bezier_point(points, weights.as_deref(), t),
    }
}

pub fn piece_start(p: &SpacePiece) -> Vec3 {
    match p {
        SpacePiece::Line { from, .. } => *from,
        SpacePiece::Bezier { points, .. } => points[0],
        SpacePiece::Arc { .. } => piece_point(p, 0.0),
    }
}

pub fn piece_end(p: &SpacePiece) -> Vec3 {
    match p {
        SpacePiece::Line { to, .. } => *to,
        SpacePiece::Bezier { points, .. } => points[points.len() - 1],
        SpacePiece::Arc { .. } => piece_point(p, 1.0),
    }
}

/// The unit tangent at `t` along a piece, the way it runs; zero where it has none. A Bézier piece whose first two points
/// coincide has the way to a place a little further on there.
pub fn piece_tangent(p: &SpacePiece, t: f64) -> Vec3 {
    match p {
        SpacePiece::Line { from, to, .. } => unit3(sub(*to, *from)),
        SpacePiece::Arc { x, y, start, end, .. } => {
            let a = degrees_at(*start, *end, t) * DEG_TO_RAD;
            unit3(add(scale(*x, -a.sin()), scale(*y, a.cos())))
        }
        SpacePiece::Bezier { points, weights, .. } => {
            // A difference quotient over the curve itself: exact enough for a direction, and the same for rational pieces.
            let at = |t: f64| bezier_point(points, weights.as_deref(), t);
            let h = 1e-6;
            let d = unit3(sub(at((t + h).min(1.0)), at((t - h).max(0.0))));
            if len3(d) > 0.0 {
                d
            } else if t < 0.5 {
                unit3(sub(at(1e-3), piece_start(p)))
            } else {
                unit3(sub(piece_end(p), at(1.0 - 1e-3)))
            }
        }
    }
}

/// A piece split at `t` into the part before and the part after, each exactly on the curve.
pub fn split_piece(p: &SpacePiece, t: f64) -> [SpacePiece; 2] {
    let (mut before, mut after) = (p.clone(), p.clone());
    match (p, &mut before, &mut after) {
        (SpacePiece::Line { .. }, SpacePiece::Line { to, .. }, SpacePiece::Line { from, .. }) => {
            let at = piece_point(p, t);
            (*to, *from) = (at, at);
        }
        (SpacePiece::Arc { start, end, .. }, SpacePiece::Arc { end: to, .. }, SpacePiece::Arc { start: from, .. }) => {
            let at = Degrees(degrees_at(*start, *end, t));
            (*to, *from) = (at, at);
        }
        (
            SpacePiece::Bezier { points, weights, .. },
            SpacePiece::Bezier { points: p0, weights: w0, .. },
            SpacePiece::Bezier { points: p1, weights: w1, .. },
        ) => {
            [(*p0, *w0), (*p1, *w1)] = split_rational_bezier(points, weights.as_deref(), t);
        }
        _ => {}
    }
    [before, after]
}

/// Every number a piece holds, for a check of their range.
pub fn piece_numbers(p: &SpacePiece) -> Vec<f64> {
    match p {
        SpacePiece::Line { from, to, .. } => [*from, *to].concat(),
        SpacePiece::Arc { center, x, y, radius, start, end, .. } => {
            let mut all = [*center, *x, *y].concat();
            all.extend([*radius, start.0, end.0]);
            all
        }
        SpacePiece::Bezier { points, weights, .. } => points.iter().flatten().chain(weights.iter().flatten()).copied().collect(),
    }
}

/// The piece's length along its curve (a Bézier piece's by 64 chords).
pub fn piece_length(p: &SpacePiece) -> f64 {
    match p {
        SpacePiece::Line { from, to, .. } => dist3(*from, *to),
        SpacePiece::Arc { radius, start, end, .. } => radius * (end.0 - start.0) * DEG_TO_RAD,
        SpacePiece::Bezier { .. } => {
            let at = |i: u32| match i {
                0 => piece_start(p),
                64 => piece_end(p),
                _ => piece_point(p, f64::from(i) / 64.0),
            };
            (1..=64).fold(0.0, |sum, i| sum + dist3(at(i - 1), at(i)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_arc_reads_and_splits_by_its_angle() {
        let arc = SpacePiece::Arc {
            center: [1.0, 0.0, 0.0],
            x: [1.0, 0.0, 0.0],
            y: [0.0, 1.0, 0.0],
            radius: 2.0,
            start: Degrees(0.0),
            end: Degrees(90.0),
            curve_id: "a".into(),
        };
        assert_eq!(piece_start(&arc), [3.0, 0.0, 0.0]);
        assert_eq!(piece_tangent(&arc, 0.0), [0.0, 1.0, 0.0]);
        assert!((piece_length(&arc) - PI).abs() < 1e-15);
        let [before, after] = split_piece(&arc, 1.0 / 3.0);
        assert_eq!(piece_end(&before), piece_start(&after));
        assert!((piece_length(&after) / piece_length(&before) - 2.0).abs() < 1e-14);
    }

    #[test]
    fn a_curve_that_starts_on_its_second_point_still_has_a_way() {
        let p = SpacePiece::Bezier { points: vec![[0.0; 3], [0.0; 3], [0.0, 0.0, 5.0]], weights: None, curve_id: "b".into() };
        assert_eq!(piece_tangent(&p, 0.0), [0.0, 0.0, 1.0]);
    }
}
