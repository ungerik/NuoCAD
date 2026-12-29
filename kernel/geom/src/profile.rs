//! Reading a profile's segments (src/kernel/bezier.ts, and `segmentDistance`, `bezierPolyline`, `segmentLength`, `arcSweep`, `sheetCurveLength`,
//! `elevate`, `segmentCoords`, `chainCoords`, `segmentSamples`, `nearestSegment`, `segmentTangent` and `wallSegment` of src/kernel/replicad.ts).

use crate::js::hypot;
use crate::points::EPS;
use nuocad_kernel_api::{ProfileSegment, Vec2};
use std::f64::consts::PI;

/// A control point as (x·w, y·w, w).
type Homogeneous = [f64; 3];

fn homogeneous(points: &[Vec2], weights: Option<&[f64]>) -> Vec<Homogeneous> {
    let weight = |i: usize| weights.and_then(|w| w.get(i)).copied().unwrap_or(1.0);
    points.iter().enumerate().map(|(i, q)| [q[0] * weight(i), q[1] * weight(i), weight(i)]).collect()
}

/// de Casteljau.
fn homogeneous_at(points: &[Homogeneous], t: f64) -> Homogeneous {
    let mut v = points.to_vec();
    for left in (1..v.len()).rev() {
        for j in 0..left {
            v[j] = std::array::from_fn(|k| v[j][k] * (1.0 - t) + v[j + 1][k] * t);
        }
    }
    v.first().copied().unwrap_or([0.0, 0.0, 1.0])
}

/// The point at `t` of a Bézier piece, rational with `weights`.
pub fn bezier_at(points: &[Vec2], weights: Option<&[f64]>, t: f64) -> Vec2 {
    let [x, y, w] = homogeneous_at(&homogeneous(points, weights), t);
    [x / w, y / w]
}

/// A free-form segment as 16 steps per piece.
fn polyline(pieces: &[Vec<Vec2>], weights: Option<&Vec<Vec<f64>>>) -> Vec<Vec2> {
    let mut out = Vec::new();
    for (k, points) in pieces.iter().enumerate() {
        let h = homogeneous(points, weights.and_then(|w| w.get(k)).map(Vec::as_slice));
        for i in usize::from(k > 0)..=16 {
            let [x, y, w] = homogeneous_at(&h, i as f64 / 16.0);
            out.push([x / w, y / w]);
        }
    }
    out
}

fn line_distance(from: Vec2, to: Vec2, q: Vec2) -> f64 {
    let d = [to[0] - from[0], to[1] - from[1]];
    let len2 = d[0].powi(2) + d[1].powi(2);
    let t = if len2 > 0.0 { (((q[0] - from[0]) * d[0] + (q[1] - from[1]) * d[1]) / len2).clamp(0.0, 1.0) } else { 0.0 };
    hypot(&[q[0] - from[0] - d[0] * t, q[1] - from[1] - d[1] * t])
}

/// How far `q` is from a segment.
pub fn distance(s: &ProfileSegment, q: Vec2) -> f64 {
    let radial = |center: &Vec2, r: f64| (hypot(&[q[0] - center[0], q[1] - center[1]]) - r).abs();
    match s {
        ProfileSegment::Bezier { pieces, weights, .. } => {
            polyline(pieces, weights.as_ref()).windows(2).map(|w| line_distance(w[0], w[1], q)).fold(f64::INFINITY, f64::min)
        }
        ProfileSegment::Line { from, to, .. } => line_distance(*from, *to, q),
        ProfileSegment::Circle { center, r, .. } => radial(center, *r),
        ProfileSegment::Arc { from, to, center, ccw, .. } => {
            let radial = radial(center, hypot(&[from[0] - center[0], from[1] - center[1]]));
            // Off the arc's span: the nearer end.
            let angle = |p: &Vec2| (p[1] - center[1]).atan2(p[0] - center[0]);
            let (a0, a1) = if *ccw { (angle(from), angle(to)) } else { (angle(to), angle(from)) };
            let turn = |a: f64| (a % (2.0 * PI) + 2.0 * PI) % (2.0 * PI);
            if turn(angle(&q) - a0) <= turn(a1 - a0) {
                return radial;
            }
            hypot(&[q[0] - from[0], q[1] - from[1]]).min(hypot(&[q[0] - to[0], q[1] - to[1]]))
        }
    }
}

/// The length of a segment's curve; an arc's chord.
pub fn chord_length(s: &ProfileSegment) -> f64 {
    match s {
        ProfileSegment::Circle { r, .. } => 2.0 * PI * r,
        ProfileSegment::Bezier { pieces, weights, .. } => {
            polyline(pieces, weights.as_ref()).windows(2).fold(0.0, |sum, w| sum + hypot(&[w[1][0] - w[0][0], w[1][1] - w[0][1]]))
        }
        ProfileSegment::Line { from, to, .. } | ProfileSegment::Arc { from, to, .. } => hypot(&[to[0] - from[0], to[1] - from[1]]),
    }
}

/// How far an arc turns, in radians: once round where its ends meet, and not at all where its middle lies there too.
fn arc_sweep(from: Vec2, to: Vec2, center: Vec2, mid: Vec2, ccw: bool) -> f64 {
    let apart = |a: Vec2, b: Vec2| hypot(&[a[0] - b[0], a[1] - b[1]]);
    if apart(to, from) < EPS {
        return if apart(mid, from) < EPS { 0.0 } else { 2.0 * PI };
    }
    let angle = |p: Vec2| (p[1] - center[1]).atan2(p[0] - center[0]);
    let turn = if ccw { angle(to) - angle(from) } else { angle(from) - angle(to) };
    (turn % (2.0 * PI) + 2.0 * PI) % (2.0 * PI)
}

/// The length of a segment's curve.
pub fn curve_length(s: &ProfileSegment) -> f64 {
    match s {
        ProfileSegment::Arc { from, to, center, mid, ccw, .. } => {
            hypot(&[from[0] - center[0], from[1] - center[1]]) * arc_sweep(*from, *to, *center, *mid, *ccw)
        }
        _ => chord_length(s),
    }
}

/// The numbers a segment is drawn by. An arc's centre is left out: a nearly straight arc's lies far off, and its edge is made
/// from its three points.
pub fn drawn_numbers(s: &ProfileSegment) -> Vec<f64> {
    match s {
        ProfileSegment::Circle { center, r, .. } => vec![center[0], center[1], *r],
        ProfileSegment::Arc { from, to, mid, .. } => [*from, *to, *mid].concat(),
        ProfileSegment::Line { from, to, .. } => [*from, *to].concat(),
        ProfileSegment::Bezier { from, to, pieces, weights, .. } => {
            let mut all = [*from, *to].concat();
            all.extend(pieces.iter().flatten().flatten());
            all.extend(weights.iter().flatten().flatten());
            all
        }
    }
}

/// Every number a segment is given by.
pub fn numbers(s: &ProfileSegment) -> Vec<f64> {
    let mut all = drawn_numbers(s);
    if let ProfileSegment::Arc { center, .. } = s {
        all.extend(center);
    }
    all
}

/// Points along a segment: a line's ends, 32 round a circle, an arc's three points and those of its circle's 32 that lie on
/// it, 16 steps per piece of a free-form one.
pub fn samples(s: &ProfileSegment) -> Vec<Vec2> {
    let round =
        |center: &Vec2, r: f64| (0..32).map(|i| f64::from(i) * PI / 16.0).map(|a| [center[0] + r * a.cos(), center[1] + r * a.sin()]).collect::<Vec<_>>();
    match s {
        ProfileSegment::Line { from, to, .. } => vec![*from, *to],
        ProfileSegment::Bezier { pieces, weights, .. } => polyline(pieces, weights.as_ref()),
        ProfileSegment::Circle { center, r, .. } => round(center, *r),
        ProfileSegment::Arc { from, to, center, mid, .. } => {
            let r = hypot(&[from[0] - center[0], from[1] - center[1]]);
            let mut all = vec![*from, *mid, *to];
            all.extend(round(center, r).into_iter().filter(|q| distance(s, *q) < 1e-9 * r.max(1.0)));
            all
        }
    }
}

/// The segment nearest to `q`, the first of equals.
pub fn nearest<'a>(segments: &[&'a ProfileSegment], q: Vec2) -> &'a ProfileSegment {
    let (mut best, mut least) = (segments[0], f64::INFINITY);
    for s in segments {
        let d = distance(s, q);
        if d < least {
            (best, least) = (s, d);
        }
    }
    best
}

/// The direction a segment runs at the point `q` on it or near it.
pub fn tangent(s: &ProfileSegment, q: Vec2) -> Vec2 {
    let round = |center: &Vec2, back: bool| {
        let (r, sign) = ([q[0] - center[0], q[1] - center[1]], if back { -1.0 } else { 1.0 });
        [-r[1] * sign, r[0] * sign]
    };
    match s {
        ProfileSegment::Line { from, to, .. } => [to[0] - from[0], to[1] - from[1]],
        ProfileSegment::Arc { center, ccw, .. } => round(center, !ccw),
        ProfileSegment::Circle { center, cw, .. } => round(center, *cw == Some(true)),
        ProfileSegment::Bezier { pieces, weights, .. } => {
            let points = polyline(pieces, weights.as_ref());
            let (mut best, mut least) = (0, f64::INFINITY);
            for (i, p) in points.iter().enumerate() {
                let d = hypot(&[p[0] - q[0], p[1] - q[1]]);
                if d < least {
                    (best, least) = (i, d);
                }
            }
            let (a, b) = (points[best.saturating_sub(1)], points[(best + 1).min(points.len() - 1)]);
            [b[0] - a[0], b[1] - a[1]]
        }
    }
}

/// The place of the segment that a wall through `q` with the normal `n`, both on the segments' plane, grew from: the
/// nearest, and where curves cross at `q` the one that runs square to `n`.
pub fn wall(segments: &[ProfileSegment], q: Vec2, n: Vec2) -> usize {
    let off: Vec<f64> = segments.iter().map(|s| distance(s, q)).collect();
    let near = off.iter().copied().fold(f64::INFINITY, f64::min);
    let (mut best, mut least) = (0, f64::INFINITY);
    for (i, s) in segments.iter().enumerate().filter(|(i, _)| !(off[*i] > near + EPS)) {
        let t = tangent(s, q);
        let l = hypot(&t);
        let skew = (t[0] * n[0] + t[1] * n[1]).abs() / if l > 0.0 { l } else { 1.0 };
        if skew < least {
            (best, least) = (i, skew);
        }
    }
    best
}

/// The same Bézier piece at a higher degree: its points and their weights.
pub fn elevate(points: &[Vec2], weights: Option<&[f64]>, to: usize) -> (Vec<Vec2>, Vec<f64>) {
    let mut h = homogeneous(points, weights);
    while h.len() < to + 1 {
        let n = h.len();
        h = (0..=n)
            .map(|i| {
                let a = i as f64 / n as f64;
                let before = if i > 0 { h[i - 1] } else { [0.0; 3] };
                let here = h.get(i).copied().unwrap_or([0.0; 3]);
                std::array::from_fn(|c| a * before[c] + (1.0 - a) * here[c])
            })
            .collect();
    }
    (h.iter().map(|x| [x[0] / x[2], x[1] / x[2]]).collect(), h.iter().map(|x| x[2]).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_arc_is_as_long_as_the_way_it_runs() {
        let quarter = |ccw| ProfileSegment::Arc { from: [2.0, 0.0], to: [0.0, 2.0], center: [0.0, 0.0], mid: [0.0; 2], ccw, curve_id: "a".into() };
        assert!((curve_length(&quarter(true)) - PI).abs() < 1e-12);
        assert!((curve_length(&quarter(false)) - 3.0 * PI).abs() < 1e-12);
        let line = ProfileSegment::Line { from: [1.0, 1.0], to: [4.0, 5.0], curve_id: "l".into() };
        assert_eq!(curve_length(&line), 5.0);
        let circle = ProfileSegment::Circle { center: [3.0, 0.0], r: 2.0, curve_id: "c".into(), cw: None };
        assert!((curve_length(&circle) - 4.0 * PI).abs() < 1e-12);
    }

    #[test]
    fn a_tangent_runs_the_way_its_curve_does() {
        let arc = |ccw| ProfileSegment::Arc { from: [2.0, 0.0], to: [0.0, 2.0], center: [0.0, 0.0], mid: [0.0; 2], ccw, curve_id: "a".into() };
        assert_eq!(tangent(&arc(true), [2.0, 0.0]), [0.0, 2.0]);
        assert_eq!(tangent(&arc(false), [2.0, 0.0]), [0.0, -2.0]);
        // Straight, so that its tangent has one direction all along.
        let bezier = ProfileSegment::Bezier {
            from: [0.0; 2],
            to: [9.0, 3.0],
            pieces: vec![vec![[0.0, 0.0], [3.0, 1.0], [6.0, 2.0], [9.0, 3.0]]],
            weights: None,
            curve_id: "b".into(),
        };
        for q in [[0.0, 0.0], [4.5, 1.5], [9.0, 3.0]] {
            let [x, y] = tangent(&bezier, q);
            assert!(x > 0.0 && (y - x / 3.0).abs() < 1e-12);
        }
    }

    #[test]
    fn a_wall_at_a_corner_grew_from_the_curve_square_to_it() {
        let line = |from, to, id: &str| ProfileSegment::Line { from, to, curve_id: id.into() };
        let sides = [line([0.0, 0.0], [5.0, 0.0], "a"), line([5.0, 0.0], [5.0, 5.0], "b")];
        assert_eq!(wall(&sides, [2.0, 0.1], [1.0, 0.0]), 0);
        assert_eq!(wall(&sides, [5.0, 0.0], [0.0, -1.0]), 0);
        assert_eq!(wall(&sides, [5.0, 0.0], [1.0, 0.0]), 1);
    }
}
