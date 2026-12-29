//! The spline through given points, open (natural) or closed (periodic). Translated from NuoCAD's src/sketch/curves.ts, which
//! is adapted from solidcraft's crates/sketch/src/curves.rs and periodic.rs at 578451de9388ba33580966cf0a486fdaa17e9eee
//! (MIT OR Apache-2.0, see NOTICE and ATTRIBUTION.md), so that the solver bends a curve exactly as NuoCAD draws it.

use upstream::api::record::{Seg2, Vec2};
use upstream::curves::CurveRefused;

/// The most points a spline may have (curves.ts MAX_SPLINE_POINTS).
const MAX_POINTS: usize = 500;
/// How far from the origin a coordinate may be, in mm (model.ts MODEL_RANGE_MM).
const RANGE: f64 = 1e6;
/// The shortest chord between two points of a spline, in mm.
const SHORTEST: f64 = 1e-9;
const ZERO: Vec2 = Vec2::new(0.0, 0.0);

/// One piece of a fit spline: its start, its end, and the derivatives there over the piece.
type Span = (Vec2, Vec2, Vec2, Vec2);

fn refused() -> CurveRefused {
    CurveRefused("periodic fit spline needs 3 distinct cyclic samples, an exact closing point, and regular bounded chords".into())
}

fn dist(a: Vec2, b: Vec2) -> f64 {
    let d = a - b;
    (d.x * d.x + d.y * d.y).sqrt()
}

fn in_range(p: Vec2) -> bool {
    [p.x, p.y].iter().all(|x| x.is_finite() && x.abs() < RANGE)
}

/// The natural cubic spline through `p`, its parameter the length of the chords.
pub fn natural_spans(p: &[Vec2]) -> Result<Vec<Span>, CurveRefused> {
    let h: Vec<f64> = p.windows(2).map(|w| dist(w[0], w[1]).max(SHORTEST)).collect();
    match p {
        [] | [_] => return Ok(Vec::new()),
        [a, b] => return Ok(vec![(*a, *b, *b - *a, *b - *a)]),
        _ => {}
    }
    // The second derivatives at the inner points, by elimination; at both ends the spline is straight.
    let inner = p.len() - 2;
    let mut diagonal: Vec<f64> = (0..inner).map(|i| 2.0 * (h[i] + h[i + 1])).collect();
    let mut right: Vec<Vec2> = (0..inner).map(|i| ((p[i + 2] - p[i + 1]) * (1.0 / h[i + 1]) - (p[i + 1] - p[i]) * (1.0 / h[i])) * 6.0).collect();
    for i in 1..inner {
        let w = h[i] / diagonal[i - 1];
        diagonal[i] -= w * h[i];
        right[i] = right[i] - right[i - 1] * w;
    }
    let mut bend = vec![ZERO; p.len()];
    for i in (0..inner).rev() {
        let next = if i + 1 < inner { bend[i + 2] * h[i + 1] } else { ZERO };
        bend[i + 1] = (right[i] - next) * (1.0 / diagonal[i]);
    }
    let span = |i: usize| {
        let slope = (p[i + 1] - p[i]) * (1.0 / h[i]);
        let start = slope - (bend[i] * 2.0 + bend[i + 1]) * (h[i] / 6.0);
        let end = slope + (bend[i] + bend[i + 1] * 2.0) * (h[i] / 6.0);
        (p[i], p[i + 1], start * h[i], end * h[i])
    };
    Ok((0..h.len()).map(span).collect())
}

/// Whether `p` closes: its last point is its first, no two neighbours are at one place, and three differ.
pub fn check_periodic(p: &[Vec2]) -> Result<(), CurveRefused> {
    let closes = (4..=MAX_POINTS).contains(&p.len()) && p.first() == p.last() && p.iter().all(|q| in_range(*q));
    if !closes || p.windows(2).any(|w| !(dist(w[0], w[1]) > SHORTEST)) {
        return Err(refused());
    }
    let second = p.iter().find(|q| **q != p[0]);
    if p.iter().any(|q| *q != p[0] && Some(q) != second) { Ok(()) } else { Err(refused()) }
}

/// The cubic Bézier pieces of the spline through `p`, which ends on its first point when it is `periodic`.
pub fn fit_beziers(p: &[Vec2], periodic: bool) -> Result<Vec<[Vec2; 4]>, CurveRefused> {
    let spans = if periodic { periodic_spans(p)? } else { natural_spans(p)? };
    let pieces: Vec<_> = spans.iter().map(|(a, b, start, end)| [*a, *a + *start * (1.0 / 3.0), *b - *end * (1.0 / 3.0), *b]).collect();
    if periodic && !pieces.iter().flatten().all(|q| in_range(*q)) { Err(refused()) } else { Ok(pieces) }
}

/// Solves the system of a closed spline without its two corners, for the right side `r`; refused where a pivot vanishes.
fn eliminate(h: &[f64], diagonal: &[f64], mut r: Vec<Vec2>) -> Result<Vec<Vec2>, CurveRefused> {
    let n = h.len();
    let mut d = diagonal.to_vec();
    let vanishes = |d: f64, i: usize| !(d.abs() >= 1e-12 * (h[i] + h[(i + n - 1) % n])) || !d.is_finite();
    for i in 1..n {
        if vanishes(d[i - 1], i - 1) {
            return Err(refused());
        }
        let factor = h[i - 1] / d[i - 1];
        d[i] -= factor * h[i - 1];
        r[i] = r[i] - r[i - 1] * factor;
    }
    for i in (0..n).rev() {
        if vanishes(d[i], i) {
            return Err(refused());
        }
        let next = if i + 1 < n { r[i + 1] * h[i] } else { ZERO };
        r[i] = (r[i] - next) * (1.0 / d[i]);
        if !r[i].is_finite() {
            return Err(refused());
        }
    }
    Ok(r)
}

/// The cubic spline through `p` that goes on over its closing point with the same direction and bend.
fn periodic_spans(p: &[Vec2]) -> Result<Vec<Span>, CurveRefused> {
    check_periodic(p)?;
    let n = p.len() - 1;
    let h: Vec<f64> = p.windows(2).map(|w| dist(w[0], w[1])).collect();
    let before = |i: usize| (i + n - 1) % n;
    let mut diagonal: Vec<f64> = (0..n).map(|i| 2.0 * (h[before(i)] + h[i])).collect();
    let right = (0..n).map(|i| ((p[i + 1] - p[i]) * (1.0 / h[i]) - (p[i] - p[before(i)]) * (1.0 / h[before(i)])) * 6.0).collect();
    // The closed system is an open one and a correction of rank one for its two corners (Sherman and Morrison).
    let corner = h[n - 1];
    let gamma = -diagonal[0];
    diagonal[0] -= gamma;
    diagonal[n - 1] -= corner * corner / gamma;
    let mut bend = eliminate(&h, &diagonal, right)?;
    let mut corners = vec![ZERO; n];
    corners[0] = Vec2::new(gamma, 0.0);
    corners[n - 1] = Vec2::new(corner, 0.0);
    let correction = eliminate(&h, &diagonal, corners)?;
    let denominator = 1.0 + correction[0].x + corner * correction[n - 1].x / gamma;
    if !denominator.is_finite() || denominator.abs() <= 1e-12 {
        return Err(refused());
    }
    let factor = (bend[0] + bend[n - 1] * (corner / gamma)) * (1.0 / denominator);
    for (b, c) in bend.iter_mut().zip(&correction) {
        *b -= factor * c.x;
    }
    let span = |i: usize| {
        let (chord, next, k) = (p[i + 1] - p[i], bend[(i + 1) % n], h[i] * h[i] / 6.0);
        (p[i], p[i + 1], chord - (bend[i] * 2.0 + next) * k, chord + (bend[i] + next * 2.0) * k)
    };
    Ok((0..n).map(span).collect())
}

/// The square of the distance from `q` to the box about the points that `seg` is made with: no point of it is nearer. An
/// arc lies outside its ends' box, so nothing is said of one.
pub fn seg_ctrl_aabb_dist2(seg: &Seg2, q: Vec2) -> f64 {
    let points: &[Vec2] = match seg {
        Seg2::Line { a, b } => &[*a, *b],
        Seg2::Cubic { p0, p1, p2, p3 } => &[*p0, *p1, *p2, *p3],
        _ => return 0.0,
    };
    let outside = |of: fn(&Vec2) -> f64| {
        let (least, most) = points.iter().map(of).fold((f64::INFINITY, f64::NEG_INFINITY), |(l, m), x| (l.min(x), m.max(x)));
        (least - of(&q)).max(of(&q) - most).max(0.0)
    };
    let (x, y) = (outside(|p| p.x), outside(|p| p.y));
    x * x + y * y
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPEN: [(f64, f64); 4] = [(0.0, 0.0), (10.0, 5.0), (25.0, -3.0), (31.0, 12.0)];
    const CLOSED: [(f64, f64); 5] = [(0.0, 0.0), (10.0, 5.0), (25.0, -3.0), (12.0, -9.0), (0.0, 0.0)];

    fn points(p: &[(f64, f64)]) -> Vec<Vec2> {
        p.iter().map(|(x, y)| Vec2::new(*x, *y)).collect()
    }

    /// Compares with what NuoCAD's own fit gives (fitBeziersMode of src/sketch/curves.ts).
    fn same(pieces: &[[Vec2; 4]], expected: &[[(f64, f64); 4]]) {
        assert_eq!(pieces.len(), expected.len());
        for (a, b) in pieces.iter().flatten().zip(expected.iter().flatten()) {
            assert!(dist(*a, Vec2::new(b.0, b.1)) < 1e-12, "{a:?} instead of {b:?}");
        }
    }

    #[test]
    fn an_open_spline_is_the_one_nuocad_draws() {
        let expected = [
            [(0.0, 0.0), (3.2380493172225226, 2.689437007737029), (6.476098634445044, 5.378874015474058), (10.0, 5.0)],
            [(10.0, 5.0), (15.358184439581947, 4.423912123614355), (21.37725881490848, -3.246110838435324), (25.0, -3.0)],
            [(25.0, -3.0), (28.44277500034911, -2.766115160153599), (29.721387500174554, 4.616942419923201), (31.0, 12.0)],
        ];
        same(&fit_beziers(&points(&OPEN), false).unwrap(), &expected);
        // Two points give a straight piece; fewer give none.
        same(&fit_beziers(&points(&[(0.0, 0.0), (3.0, 6.0)]), false).unwrap(), &[[(0.0, 0.0), (1.0, 2.0), (2.0, 4.0), (3.0, 6.0)]]);
        same(&fit_beziers(&points(&[(1.0, 1.0)]), false).unwrap(), &[]);
    }

    #[test]
    fn a_closed_spline_is_the_one_nuocad_draws() {
        let expected = [
            [(0.0, 0.0), (0.601985787978594, 2.7213133414155206), (5.150546246508955, 4.833851624667568), (10.0, 5.0)],
            [(10.0, 5.0), (17.37372160765229, 5.252632961884238), (25.44310851325368, 1.0052124566583274), (25.0, -3.0)],
            [(25.0, -3.0), (24.626803035036435, -6.373289133814084), (18.21533077296114, -9.57476979027054), (12.0, -9.0)],
            [(12.0, -9.0), (5.488537034902485, -8.39784504807289), (-0.8076486860453465, -3.651024971689319), (0.0, 0.0)],
        ];
        same(&fit_beziers(&points(&CLOSED), true).unwrap(), &expected);
    }

    #[test]
    fn a_spline_that_cannot_close_is_refused() {
        let refuses = |p: &[(f64, f64)]| check_periodic(&points(p)).is_err() && fit_beziers(&points(p), true).is_err();
        assert!(!refuses(&CLOSED));
        assert!(refuses(&OPEN), "its last point is not its first");
        assert!(refuses(&[(0.0, 0.0), (1.0, 0.0), (0.0, 0.0)]), "too few points");
        assert!(refuses(&[(0.0, 0.0), (1.0, 0.0), (0.0, 0.0), (1.0, 0.0), (0.0, 0.0)]), "two places");
        assert!(refuses(&[(0.0, 0.0), (1.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 0.0)]), "a chord of no length");
        assert!(refuses(&[(0.0, 0.0), (1e6, 0.0), (1.0, 1.0), (0.0, 0.0)]), "out of range");
        assert!(refuses(&[(0.0, 0.0), (f64::NAN, 0.0), (1.0, 1.0), (0.0, 0.0)]), "no number");
        let many: Vec<_> = (0..=MAX_POINTS).map(|i| if i % MAX_POINTS == 0 { (0.0, 0.0) } else { (i as f64, (i % 7) as f64) }).collect();
        assert!(refuses(&many), "too many points");
        assert!(!refuses(&[&many[..MAX_POINTS - 1], &[(0.0, 0.0)]].concat()));
    }

    #[test]
    fn the_box_about_a_piece_is_no_farther_than_the_piece() {
        let [p0, p1, p2, p3] = [(0.0, 0.0), (1.0, 4.0), (3.0, 4.0), (4.0, 0.0)].map(|(x, y)| Vec2::new(x, y));
        let cubic = Seg2::Cubic { p0, p1, p2, p3 };
        assert_eq!(seg_ctrl_aabb_dist2(&cubic, Vec2::new(2.0, 1.0)), 0.0);
        assert_eq!(seg_ctrl_aabb_dist2(&cubic, Vec2::new(7.0, 8.0)), 25.0);
        assert_eq!(seg_ctrl_aabb_dist2(&Seg2::Line { a: p0, b: p1 }, Vec2::new(-2.0, 1.0)), 4.0);
    }
}
