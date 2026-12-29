//! Bézier curves in space, rational with weights (src/geom/bezier.ts).

use nuocad_kernel_api::Vec3;

type Homogeneous = [f64; 4];

fn homogeneous(points: &[Vec3], weights: Option<&[f64]>) -> Vec<Homogeneous> {
    let weight = |i: usize| weights.and_then(|w| w.get(i)).copied().unwrap_or(1.0);
    points.iter().enumerate().map(|(i, p)| [p[0] * weight(i), p[1] * weight(i), p[2] * weight(i), weight(i)]).collect()
}

/// One round of de Casteljau, in place: the last point drops out.
fn step(h: &mut Vec<Homogeneous>, t: f64) {
    for i in 0..h.len() - 1 {
        h[i] = std::array::from_fn(|k| h[i][k] * (1.0 - t) + h[i + 1][k] * t);
    }
    h.pop();
}

fn point([x, y, z, w]: Homogeneous) -> Vec3 {
    [x / w, y / w, z / w]
}

/// The point at `t` in 0 to 1.
pub fn bezier_point(points: &[Vec3], weights: Option<&[f64]>, t: f64) -> Vec3 {
    let mut h = homogeneous(points, weights);
    while h.len() > 1 {
        step(&mut h, t);
    }
    point(h[0])
}

/// The control points of a piece, with its weights where it is rational.
pub type Net = (Vec<Vec3>, Option<Vec<f64>>);

/// The parts before and after `t` in 0 to 1.
pub fn split_rational_bezier(points: &[Vec3], weights: Option<&[f64]>, t: f64) -> [Net; 2] {
    let mut h = homogeneous(points, weights);
    let (mut left, mut right) = (vec![h[0]], vec![h[h.len() - 1]]);
    while h.len() > 1 {
        step(&mut h, t);
        left.push(h[0]);
        right.push(h[h.len() - 1]);
    }
    right.reverse();
    [left, right].map(|h| (h.iter().copied().map(point).collect(), weights.map(|_| h.iter().map(|q| q[3]).collect())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quarter_circle_splits_at_its_middle() {
        let half = std::f64::consts::FRAC_1_SQRT_2;
        let (points, weights) = ([[1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]], [1.0, half, 1.0]);
        let middle = bezier_point(&points, Some(&weights), 0.5);
        assert!((middle[0] - half).abs() < 1e-15 && (middle[1] - half).abs() < 1e-15);
        let [(left, w), (right, _)] = split_rational_bezier(&points, Some(&weights), 0.5);
        assert_eq!((left[0], left[2], right[0], right[2]), (points[0], middle, middle, points[2]));
        // Still on the circle.
        let p = bezier_point(&left, w.as_deref(), 0.3);
        assert!((p[0].hypot(p[1]) - 1.0).abs() < 1e-15);
    }
}
