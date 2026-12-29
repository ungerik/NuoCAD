//! What a curve in space is, told from points along it. Translated from src/kernel/replicad.ts: `circumcenter`,
//! `namedCurve`, `liftCurve` and the exact readings of `curveOf`.

use crate::vec3::{along, cross, dist, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_api::{EdgeCurve, Vec3};
use std::f64::consts::PI;

/// How near the points of a spline have to lie to a line or a circle to be one: the caps of a coil and of a twisted sweep
/// are sewn to their walls within this, and keep the walls' splines as their edges.
const NAMED_CURVE_MM: f64 = 1e-6;
/// A circle past the modelling range is none.
const LARGEST_RADIUS_MM: f64 = 1e7;

/// The centre of the circle through three points.
pub fn circumcenter(a: Vec3, b: Vec3, c: Vec3) -> Vec3 {
    let (ab, ac) = (sub(b, a), sub(c, a));
    let n = cross(ab, ac);
    let n2 = dot(n, n);
    let (t1, t2) = (cross(n, ab), cross(ac, n));
    let (k1, k2) = (dot(ac, ac) / (2.0 * n2), dot(ab, ab) / (2.0 * n2));
    std::array::from_fn(|i| a[i] + t1[i] * k1 + t2[i] * k2)
}

/// A whole circle by its points at no, one and two thirds of the way round.
pub fn circle_by([p0, p1, p2]: [Vec3; 3]) -> EdgeCurve {
    let center = circumcenter(p0, p1, p2);
    EdgeCurve::Circle { center, normal: unit_or_zero(cross(sub(p0, center), sub(p1, center))), r: dist(center, p0) }
}

/// An arc by its ends, its middle and the point a quarter along it.
pub fn arc_by(a: Vec3, quarter: Vec3, mid: Vec3, b: Vec3) -> EdgeCurve {
    let center = circumcenter(a, quarter, mid);
    EdgeCurve::Arc { center, normal: unit_or_zero(cross(sub(a, center), sub(mid, center))), a, b, mid }
}

/// The line, circle or arc a spline runs along, by points in order along it: at least four of them.
pub fn named_curve(points: &[Vec3]) -> Option<EdgeCurve> {
    let (a, b) = (*points.first()?, *points.last()?);
    let way = unit_or_zero(sub(b, a));
    let closed = dist(a, b) < NAMED_CURVE_MM;
    let straight = |(i, p): (usize, &Vec3)| {
        let q = sub(*p, a);
        dist(q, scale(way, dot(q, way))) < NAMED_CURVE_MM && (i == 0 || dot(sub(*p, points[i - 1]), way) > 0.0)
    };
    if !closed && points.iter().enumerate().all(straight) {
        return Some(EdgeCurve::Line { a, b });
    }
    let third = points.len() / 3;
    let (p, q) = (points[third], points[2 * third]);
    // Written so that a number that is none ends it as well.
    let round = length(cross(sub(p, a), sub(q, a))) > 0.0;
    if !round {
        return None;
    }
    let center = circumcenter(a, p, q);
    let r = dist(center, a);
    let x = unit_or_zero(sub(a, center));
    let normal = unit_or_zero(cross(sub(p, a), sub(q, p)));
    let y = cross(normal, x);
    let within = r <= LARGEST_RADIUS_MM;
    if !within {
        return None;
    }
    let mut turned = 0.0;
    for (i, point) in points.iter().enumerate().skip(1) {
        let v = sub(*point, center);
        if dot(v, normal).abs() > NAMED_CURVE_MM || (length(v) - r).abs() > NAMED_CURVE_MM {
            return None;
        }
        let angle = dot(v, y).atan2(dot(v, x));
        let next = if angle < -1e-9 || (closed && i == points.len() - 1) { angle + 2.0 * PI } else { angle };
        let onward = next > turned;
        if !onward {
            return None;
        }
        turned = next;
    }
    if closed {
        return Some(EdgeCurve::Circle { center, normal, r });
    }
    let mid = along(along(center, x, r * (turned / 2.0).cos()), y, r * (turned / 2.0).sin());
    Some(EdgeCurve::Arc { center, normal, a, b, mid })
}

/// A curve of a drawing laid into space: its points mapped by `lift`, and the normal of a circle or an arc turned onto
/// `normal`, against it where the drawing's own points down. `mirrored`: `lift` mirrors, which turns them round.
pub fn lift_curve(c: EdgeCurve, lift: impl Fn(Vec3) -> Vec3, mirrored: bool, normal: Vec3) -> EdgeCurve {
    let turned = |m: Vec3| scale(normal, if (m[2] >= 0.0) == mirrored { -1.0 } else { 1.0 });
    match c {
        EdgeCurve::Line { a, b } => EdgeCurve::Line { a: lift(a), b: lift(b) },
        EdgeCurve::Circle { center, normal, r } => EdgeCurve::Circle { center: lift(center), normal: turned(normal), r },
        EdgeCurve::Arc { center, normal, a, b, mid } => EdgeCurve::Arc { center: lift(center), normal: turned(normal), a: lift(a), b: lift(b), mid: lift(mid) },
        EdgeCurve::Other { kind_of, points } => EdgeCurve::Other { kind_of, points: points.into_iter().map(lift).collect() },
    }
}

/// The parameters at which a spline edge is read, from `first` to `last`: four times its degree in every span between its
/// knots, which is more than a piece of that degree can have on a line or a circle without running along it.
pub fn spline_places(knots: &[f64], degree: usize, first: f64, last: f64) -> Vec<f64> {
    let (Some(low), Some(high)) = (knots.first(), knots.last()) else { return vec![first, last] };
    // A periodic spline's edge can run past its last knot.
    let period = high - low;
    let least = 1e-9 * (last - first);
    let mut inner: Vec<f64> =
        [-period, 0.0, period].iter().flat_map(|d| knots.iter().map(move |k| k + d)).filter(|k| *k > first + least && *k < last - least).collect();
    inner.sort_by(f64::total_cmp);
    let mut stops = vec![first];
    stops.extend(inner.iter().enumerate().filter(|(i, k)| *i == 0 || **k - inner[i - 1] > least).map(|(_, k)| *k));
    stops.push(last);
    let n = 4 * degree;
    let mut out: Vec<f64> = stops.windows(2).flat_map(|s| (0..n).map(move |k| s[0] + ((s[1] - s[0]) * k as f64) / n as f64)).collect();
    out.push(last);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn near(a: Vec3, b: Vec3) -> bool {
        dist(a, b) < 1e-9
    }
    /// Points of a circle of radius 5 round (1, 2, 3), square to z, from the angle `from` to `to`.
    fn round(from: f64, to: f64, n: usize) -> Vec<Vec3> {
        (0..=n).map(|i| from + (to - from) * i as f64 / n as f64).map(|t| [1.0 + 5.0 * t.cos(), 2.0 + 5.0 * t.sin(), 3.0]).collect()
    }

    #[test]
    fn three_points_give_the_circle() {
        let p = round(0.0, 4.0 * PI / 3.0, 2);
        let EdgeCurve::Circle { center, normal, r } = circle_by([p[0], p[1], p[2]]) else { panic!("no circle") };
        assert!(near(center, [1.0, 2.0, 3.0]) && near(normal, [0.0, 0.0, 1.0]) && (r - 5.0).abs() < 1e-9);
        let p = round(PI, 0.0, 4);
        let EdgeCurve::Arc { center, normal, .. } = arc_by(p[0], p[1], p[2], p[4]) else { panic!("no arc") };
        assert!(near(center, [1.0, 2.0, 3.0]) && near(normal, [0.0, 0.0, -1.0]), "it runs clockwise about z");
    }

    #[test]
    fn names_a_line_a_circle_and_an_arc() {
        let line: Vec<Vec3> = (0..=12).map(|i| [f64::from(i), 2.0 * f64::from(i), 0.0]).collect();
        assert_eq!(named_curve(&line), Some(EdgeCurve::Line { a: [0.0; 3], b: [12.0, 24.0, 0.0] }));
        let Some(EdgeCurve::Circle { center, r, .. }) = named_curve(&round(0.0, 2.0 * PI, 24)) else { panic!("no circle") };
        assert!(near(center, [1.0, 2.0, 3.0]) && (r - 5.0).abs() < 1e-9);
        // More than half a turn: its middle is on the far side.
        let Some(EdgeCurve::Arc { mid, normal, .. }) = named_curve(&round(0.0, 1.5 * PI, 24)) else { panic!("no arc") };
        assert!(near(mid, round(0.0, 0.75 * PI, 1)[1]) && near(normal, [0.0, 0.0, 1.0]));
    }

    #[test]
    fn leaves_other_curves_unnamed() {
        let wave: Vec<Vec3> = (0..=12).map(|i| f64::from(i) / 2.0).map(|t| [t, t.sin(), 0.0]).collect();
        assert_eq!(named_curve(&wave), None);
        // Along a line and back.
        let there: Vec<Vec3> = [0.0, 1.0, 2.0, 3.0, 2.0, 1.5].map(|x| [x, 0.0, 0.0]).into();
        assert_eq!(named_curve(&there), None);
        // Off the circle by more than the caps of a coil are.
        let mut off = round(0.0, PI, 12);
        off[5][2] += 2e-6;
        assert_eq!(named_curve(&off), None);
    }

    #[test]
    fn a_drawing_is_laid_into_space() {
        // Drawn from below: the drawing's y runs against the frame's.
        let lift = |p: Vec3| [p[0], 0.0, -p[1]];
        let circle = EdgeCurve::Circle { center: [1.0, 2.0, 0.0], normal: [0.0, 0.0, 1.0], r: 3.0 };
        let normal = [0.0, 1.0, 0.0];
        let lifted = |mirrored| match lift_curve(circle.clone(), lift, mirrored, normal) {
            EdgeCurve::Circle { center, normal, r } => (center, normal, r),
            other => panic!("{other:?}"),
        };
        assert_eq!(lifted(false), ([1.0, 0.0, -2.0], [0.0, 1.0, 0.0], 3.0));
        assert_eq!(lifted(true), ([1.0, 0.0, -2.0], [0.0, -1.0, 0.0], 3.0));
    }

    #[test]
    fn a_spline_is_read_in_every_span() {
        let places = spline_places(&[0.0, 1.0, 1.0 + 1e-12, 4.0], 2, 0.0, 4.0);
        assert_eq!(places.len(), 2 * 8 + 1, "two knots at one place part no span");
        assert_eq!((places[0], places[8], places[16]), (0.0, 1.0, 4.0));
        // An edge of a periodic spline that runs past its last knot.
        let places = spline_places(&[0.0, 1.0, 2.0], 1, 1.5, 3.5);
        assert_eq!(places, [1.5, 1.625, 1.75, 1.875, 2.0, 2.25, 2.5, 2.75, 3.0, 3.125, 3.25, 3.375, 3.5]);
    }
}
