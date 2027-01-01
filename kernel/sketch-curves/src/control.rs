//! A control spline with knots and weights of its own: whether they fit its points, and its points with their weights.
//! Ported from solidcraft's solidcore/crates/solidcore-kernel/src/curve/fit_projection.rs at
//! ca999a7d371d45aae4e5380d6d927442a1d949fd (MIT OR Apache-2.0, see NOTICE and ATTRIBUTION.md). Without them the solver has
//! no curve at all where NuoCAD draws one with weights.

use upstream::api::record::Vec2;
use upstream::curves::CurveRefused;

const MAX_DEGREE: usize = 9;
/// How much larger one weight of a spline may be than another.
const MAX_WEIGHT_RATIO: f64 = 1e12;

fn refused<T>(why: &str) -> Result<T, CurveRefused> {
    Err(CurveRefused(why.into()))
}

/// Whether `n` control points of `degree` with clamped `knots` and positive `weights` (none: all 1) make a spline of at most
/// `limit` points.
pub fn check_control(n: usize, degree: usize, knots: &[f64], weights: &[f64], limit: usize) -> Result<(), CurveRefused> {
    if !(1..=MAX_DEGREE).contains(&degree) || n <= degree || n > limit {
        return refused("a clamped spline needs more controls than its degree and a bounded control count");
    }
    if knots.len() != n + degree + 1 || knots.iter().any(|k| !k.is_finite()) || knots.windows(2).any(|w| w[1] < w[0]) {
        return refused("invalid clamped knot count or order");
    }
    let (lo, hi) = (knots[degree], knots[n]);
    let span = hi - lo;
    if !(span.is_finite() && span > 0.0) || knots[..=degree].iter().any(|k| *k != lo) || knots[n..].iter().any(|k| *k != hi) {
        return refused("the spline knots must clamp a finite nonempty domain");
    }
    let mut run = 0;
    for i in degree + 1..n {
        run = if knots[i - 1] == knots[i] { run + 1 } else { 1 };
        if knots[i] == lo || knots[i] == hi || run > degree {
            return refused("an interior knot repeats too often");
        }
    }
    if weights.is_empty() {
        return Ok(());
    }
    if weights.len() != n || weights.iter().any(|w| !w.is_finite() || *w <= 0.0) {
        return refused("one finite positive weight is needed per control");
    }
    let (min, max) = weights.iter().fold((f64::INFINITY, 0.0_f64), |(a, b), w| (a.min(*w), b.max(*w)));
    if max / min > MAX_WEIGHT_RATIO { refused("the control weights differ too much") } else { Ok(()) }
}

/// The points with their weights as homogeneous points. The largest weight becomes 1, which leaves the curve as it is.
pub fn homogeneous_controls(points: &[Vec2], weights: &[f64]) -> Result<Vec<[f64; 4]>, CurveRefused> {
    let fits = weights.is_empty() || weights.len() == points.len();
    if !fits || points.iter().any(|p| !(p.x.is_finite() && p.y.is_finite())) || weights.iter().any(|w| !w.is_finite() || *w <= 0.0) {
        return refused("invalid points or weights");
    }
    let max = weights.iter().copied().reduce(f64::max).unwrap_or(1.0);
    let weight = |i: usize| weights.get(i).map_or(1.0, |w| w / max);
    Ok(points.iter().enumerate().map(|(i, p)| [p.x * weight(i), p.y * weight(i), 0.0, weight(i)]).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knots_and_weights_that_fit_their_points_are_taken() {
        let knots = [0.0, 0.0, 0.0, 1.0, 1.0, 2.0, 2.0, 2.0];
        let check = |n, degree, knots: &[f64], weights: &[f64]| check_control(n, degree, knots, weights, 500).is_ok();
        assert!(check(5, 2, &knots, &[1.0, 0.5, 1.0, 0.5, 1.0]) && check(5, 2, &knots, &[]));
        assert!(!check(5, 2, &knots, &[1.0; 4]), "a weight too few");
        assert!(!check(5, 2, &knots, &[1.0, 0.0, 1.0, 1.0, 1.0]), "no weight");
        assert!(!check(5, 2, &knots, &[1.0, 1e-13, 1.0, 1.0, 1.0]), "weights too far apart");
        assert!(!check(5, 2, &knots[1..], &[]), "a knot too few");
        assert!(!check(5, 2, &[0.0, 0.0, 0.0, 1.0, 0.5, 2.0, 2.0, 2.0], &[]), "knots that go back");
        assert!(!check(5, 2, &[0.0, 0.0, 0.5, 1.0, 1.0, 2.0, 2.0, 2.0], &[]), "an end that is not clamped");
        assert!(!check(6, 2, &[0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 2.0, 2.0, 2.0], &[]), "a knot that breaks the curve");
        assert!(!check(2, 2, &[0.0, 0.0, 0.0, 1.0, 1.0], &[]) && !check(3, 0, &[0.0, 1.0, 2.0, 3.0], &[]), "the degree");
        assert!(check_control(5, 2, &knots, &[], 4).is_err(), "too many points");
    }

    #[test]
    fn the_largest_weight_of_homogeneous_points_is_one() {
        let points = [Vec2::new(1.0, 2.0), Vec2::new(3.0, 4.0)];
        assert_eq!(homogeneous_controls(&points, &[2.0, 4.0]).unwrap(), [[0.5, 1.0, 0.0, 0.5], [3.0, 4.0, 0.0, 1.0]]);
        assert_eq!(homogeneous_controls(&points, &[]).unwrap(), [[1.0, 2.0, 0.0, 1.0], [3.0, 4.0, 0.0, 1.0]]);
        assert!(homogeneous_controls(&points, &[1.0]).is_err() && homogeneous_controls(&points, &[1.0, -1.0]).is_err());
        assert!(homogeneous_controls(&[Vec2::new(f64::NAN, 0.0)], &[]).is_err());
    }
}
