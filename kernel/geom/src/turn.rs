//! Which side of an axis a sketch lies on, how far it reaches past it, and angles round it. Translated from `atAngle`,
//! `farthestAcross` and `pastAxis` of src/kernel/replicad.ts, which are NuoCAD's own.

use crate::js::{hypot, rounded};
use crate::profile::{bezier_at, distance};
use nuocad_kernel_api::{ProfileSegment, Vec2};
use std::f64::consts::PI;

/// A whole turn, in radians.
pub const FULL: f64 = 2.0 * PI;

/// Which side of an axis a sketch point lies on, and how far; 0 on it. `d`: the axis's unit direction.
pub fn side_of(origin: Vec2, d: Vec2, q: Vec2) -> f64 {
    d[0] * (q[1] - origin[1]) - d[1] * (q[0] - origin[0])
}

/// Whether an angle in [0, 2π) lies at `target` round the circle.
pub fn at_angle(a: f64, target: f64) -> bool {
    let t = ((target % FULL) + FULL) % FULL;
    let d = (a - t).abs();
    d.min(FULL - d) < 1e-6
}

/// The point of a segment farthest to one side of a line: `side` is how far a point lies across it, `n` the unit direction
/// across, `sign` which way.
fn farthest_across(s: &ProfileSegment, side: &impl Fn(Vec2) -> f64, n: Vec2, sign: f64) -> Vec2 {
    // The first of equals.
    let best = |points: &[Vec2]| points.iter().copied().reduce(|a, q| if sign * side(q) > sign * side(a) { q } else { a }).unwrap_or_default();
    let reach = |center: &Vec2, r: f64| [center[0] + sign * r * n[0], center[1] + sign * r * n[1]];
    match s {
        ProfileSegment::Line { from, to, .. } => best(&[*from, *to]),
        ProfileSegment::Circle { center, r, .. } => reach(center, *r),
        ProfileSegment::Arc { from, to, center, .. } => {
            let r = hypot(&[from[0] - center[0], from[1] - center[1]]);
            let far = reach(center, r);
            if distance(s, far) < 1e-9 * r.max(1.0) { far } else { best(&[*from, *to]) }
        }
        ProfileSegment::Bezier { pieces, weights, .. } => {
            const STEPS: u32 = 32;
            let of_piece = |(k, points): (usize, &Vec<Vec2>)| {
                let w = weights.as_ref().and_then(|w| w.get(k)).map(Vec::as_slice);
                let at = |t: f64| bezier_at(points, w, t);
                let off = |t: f64| sign * side(at(t));
                let place = |i: u32| f64::from(i) / f64::from(STEPS);
                let mut i = 0;
                for j in 1..=STEPS {
                    if off(place(j)) > off(place(i)) {
                        i = j;
                    }
                }
                let (mut a, mut b) = (place(i.saturating_sub(1)), place((i + 1).min(STEPS)));
                for _ in 0..60 {
                    let (u, v) = (a + (b - a) / 3.0, b - (b - a) / 3.0);
                    if off(u) < off(v) { a = u } else { b = v }
                }
                best(&[at(place(i)), at((a + b) / 2.0)])
            };
            best(&pieces.iter().enumerate().map(of_piece).collect::<Vec<_>>())
        }
    }
}

/// How far a profile reaches past the axis and near which point of the sketch: on the side it reaches less far, as moving it
/// that far clears the axis.
pub fn past_axis(segments: &[&ProfileSegment], side: &impl Fn(Vec2) -> f64, n: Vec2) -> String {
    let reach = |sign: f64| {
        let far = segments.iter().map(|s| farthest_across(s, side, n, sign));
        let near = far.reduce(|a, q| if sign * side(q) > sign * side(a) { q } else { a }).unwrap_or_default();
        (side(near).abs(), near)
    };
    let (a, b) = (reach(1.0), reach(-1.0));
    let (past, near) = if b.0 < a.0 { b } else { a };
    let show = |x: f64| rounded(x, 8);
    let place = near.map(|x| if x.abs() < 5e-7 { "0".into() } else { show(x) }).join(", ");
    format!("it reaches {} mm past it, near ({place})", if past < 1e-6 { "under 0.000001".into() } else { show(past) })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How far a segment reaches past the y axis, moved so that most of it lies on the right.
    fn past(s: &ProfileSegment) -> String {
        let side = |q: Vec2| side_of([0.0; 2], [0.0, 1.0], q);
        past_axis(&[s], &side, [-1.0, 0.0])
    }

    #[test]
    fn a_curve_that_crosses_the_axis_says_how_far_and_where() {
        assert_eq!(past(&ProfileSegment::Line { from: [-1.5, 4.0], to: [9.0, 0.0], curve_id: "l".into() }), "it reaches 1.5 mm past it, near (-1.5, 4)");
        assert_eq!(past(&ProfileSegment::Circle { center: [3.0, 2.0], r: 4.0, curve_id: "c".into(), cw: None }), "it reaches 1 mm past it, near (-1, 2)");
        // The arc's middle lies farther out than its ends.
        let arc = ProfileSegment::Arc { from: [3.0, -4.0], to: [3.0, 4.0], center: [3.0, 0.0], mid: [-1.0, 0.0], ccw: false, curve_id: "a".into() };
        assert_eq!(past(&arc), "it reaches 1 mm past it, near (-1, 0)");
        // A parabola with its top at x = -1.
        let curve = ProfileSegment::Bezier {
            from: [2.0, 0.0],
            to: [2.0, 6.0],
            pieces: vec![vec![[2.0, 0.0], [-4.0, 3.0], [2.0, 6.0]]],
            weights: None,
            curve_id: "b".into(),
        };
        assert_eq!(past(&curve), "it reaches 1 mm past it, near (-1, 3)");
    }

    #[test]
    fn an_angle_is_found_round_the_circle() {
        assert!(at_angle(0.0, FULL) && at_angle(FULL - 1e-9, 0.0) && at_angle(1.5 * PI, -PI / 2.0));
        assert!(!at_angle(0.1, 0.0));
    }
}
