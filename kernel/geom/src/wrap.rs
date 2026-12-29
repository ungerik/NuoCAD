//! A flat sketch laid round a cylindrical wall: where its curves lie in the wall's angle and height. Translated from `wrapMap`,
//! `curvePieces` and `wallLoop` of src/kernel/replicad.ts, which are NuoCAD's own.

use crate::js::hypot;
use crate::profile::{bezier_at, elevate};
use crate::vec3::{cross, dot, scale, sub, unit};
use nuocad_kernel_api::{CylinderAxis, Frame, ProfileLoop, ProfileSegment, Vec2, Vec3};
use std::f64::consts::PI;

/// How a sketch lies on a wall: the direction from the axis to the line the sketch's plane touches (`radial`), and the affine
/// map from sketch coordinates to the wall's (u, v), u the angle round the axis from `radial` towards axis × radial (arc length
/// over the radius), v the height along the axis from the wall's origin.
pub struct Laid {
    pub axis: Vec3,
    pub radial: Vec3,
    pub tangent: Vec3,
    /// u = m[0] x + m[1] y + m[2], v = m[3] x + m[4] y + m[5].
    pub m: [f64; 6],
}

pub fn laid(frame: &Frame, wall: &CylinderAxis) -> Laid {
    let axis = unit(wall.axis);
    let off = sub(frame.origin, wall.origin);
    let radial = scale(unit(frame.normal), if dot(off, frame.normal) < 0.0 { -1.0 } else { 1.0 });
    let tangent = cross(axis, radial);
    let r = wall.radius;
    let m =
        [dot(frame.x_dir, tangent) / r, dot(frame.y_dir, tangent) / r, dot(off, tangent) / r, dot(frame.x_dir, axis), dot(frame.y_dir, axis), dot(off, axis)];
    Laid { axis, radial, tangent, m }
}

impl Laid {
    /// The point of the sketch that a point of the wall, given from the wall's origin, unwraps to: the angle round from the
    /// line the sketch touches, and the height.
    pub fn back(&self, w: Vec3) -> Vec2 {
        let [a, b, c, d, e, f] = self.m;
        let det = a * e - b * d;
        let h = dot(w, self.axis);
        let across = sub(w, scale(self.axis, h));
        let u = dot(across, self.tangent).atan2(dot(across, self.radial));
        [(e * (u - c) - b * (h - f)) / det, (a * (h - f) - d * (u - c)) / det]
    }
}

/// A Bézier piece with its weights.
pub type Piece = (Vec<Vec2>, Vec<f64>);
/// A sketch curve as rational Bézier pieces of one degree, end to end.
pub struct WallCurve {
    pub degree: usize,
    pub pieces: Vec<Piece>,
}

/// A line is one piece, an arc or a circle quarter turns at most, a free-form segment its own pieces raised to one degree.
fn curve_pieces(s: &ProfileSegment, from: Vec2, to: Vec2) -> WallCurve {
    let (c, circle, ccw) = match s {
        ProfileSegment::Line { .. } => return WallCurve { degree: 1, pieces: vec![(vec![from, to], vec![1.0, 1.0])] },
        ProfileSegment::Bezier { pieces, weights, .. } => {
            let degree = pieces.iter().map(|p| p.len() - 1).max().unwrap_or(1);
            let weight = |k: usize| weights.as_ref().and_then(|w| w.get(k)).map(Vec::as_slice);
            let mut pieces: Vec<Piece> = pieces.iter().enumerate().map(|(k, p)| elevate(p, weight(k), degree)).collect();
            if let Some(p) = pieces.first_mut().and_then(|p| p.0.first_mut()) {
                *p = from;
            }
            if let Some(p) = pieces.last_mut().and_then(|p| p.0.last_mut()) {
                *p = to;
            }
            return WallCurve { degree, pieces };
        }
        ProfileSegment::Circle { center, r, .. } => (*center, Some(*r), true),
        ProfileSegment::Arc { center, ccw, .. } => (*center, None, *ccw),
    };
    let r = circle.unwrap_or_else(|| hypot(&[from[0] - c[0], from[1] - c[1]]));
    let a0 = (from[1] - c[1]).atan2(from[0] - c[0]);
    let sweep = if circle.is_some() {
        2.0 * PI
    } else {
        let a1 = (to[1] - c[1]).atan2(to[0] - c[0]);
        // A whole turn for none.
        let turn = |x: f64| Some((x % (2.0 * PI) + 2.0 * PI) % (2.0 * PI)).filter(|x| *x != 0.0).unwrap_or(2.0 * PI);
        if ccw { turn(a1 - a0) } else { -turn(a0 - a1) }
    };
    let n = (sweep.abs() / (PI / 2.0) - 1e-9).ceil().max(1.0) as usize;
    let half = sweep / (2 * n) as f64;
    let at = |a: f64, rr: f64| [c[0] + rr * a.cos(), c[1] + rr * a.sin()];
    let piece = |k: usize| {
        let t0 = a0 + (sweep * k as f64) / n as f64;
        let start = if k == 0 { from } else { at(t0, r) };
        let end = if k + 1 == n { to } else { at(t0 + 2.0 * half, r) };
        (vec![start, at(t0 + half, r / half.cos()), end], vec![1.0, half.cos(), 1.0])
    };
    WallCurve { degree: 2, pieces: (0..n).map(piece).collect() }
}

/// A loop's curves in the wall's (u, v), counter-clockwise there for an outline and clockwise for a hole.
pub fn wall_loop(section: &ProfileLoop, map: &Laid, hole: bool) -> Vec<WallCurve> {
    let start = match &section.segments[0] {
        ProfileSegment::Circle { center, r, .. } => [center[0] + r, center[1]],
        ProfileSegment::Line { from, .. } | ProfileSegment::Arc { from, .. } | ProfileSegment::Bezier { from, .. } => *from,
    };
    let last = section.segments.len() - 1;
    let mut from = start;
    let [a, b, cu, d, e, f] = map.m;
    let mut curves = Vec::new();
    for (i, s) in section.segments.iter().enumerate() {
        let to = match s.ends() {
            None => from,
            Some(_) if i == last => start,
            Some((_, to)) => to,
        };
        let mut c = curve_pieces(s, from, to);
        for p in c.pieces.iter_mut().flat_map(|q| &mut q.0) {
            *p = [a * p[0] + b * p[1] + cu, d * p[0] + e * p[1] + f];
        }
        curves.push(c);
        from = to;
    }
    // The loop's turning in (u, v), from points along each piece.
    let mut area = 0.0;
    let mut before: Option<Vec2> = None;
    for (points, weights) in curves.iter().flat_map(|c| &c.pieces) {
        for i in 0..=8 {
            let p = bezier_at(points, Some(weights), f64::from(i) / 8.0);
            if let Some(q) = before {
                area += q[0] * p[1] - p[0] * q[1];
            }
            before = Some(p);
        }
    }
    if (area > 0.0) == hole {
        curves.reverse();
        for c in &mut curves {
            c.pieces.reverse();
            for (points, weights) in &mut c.pieces {
                points.reverse();
                weights.reverse();
            }
        }
    }
    curves
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frame::in_space;

    /// A wall of radius 20 about y, and a sketch whose plane touches it on top, 3 mm to the side of its line.
    fn on_top() -> (Laid, Frame) {
        let frame = Frame { origin: [3.0, 0.0, 20.0], x_dir: [1.0, 0.0, 0.0], y_dir: [0.0, 1.0, 0.0], normal: [0.0, 0.0, 1.0] };
        (laid(&frame, &CylinderAxis { origin: [0.0; 3], axis: [0.0, 1.0, 0.0], radius: 20.0 }), frame)
    }
    fn near(a: &[f64], b: &[f64]) {
        assert!(a.len() == b.len() && a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-12), "{a:?} is not {b:?}");
    }
    fn line(from: Vec2, to: Vec2) -> ProfileSegment {
        ProfileSegment::Line { from, to, curve_id: "l".into() }
    }

    #[test]
    fn a_sketch_is_laid_down_true_to_length_and_read_back() {
        let (map, frame) = on_top();
        near(&map.radial, &[0.0, 0.0, 1.0]);
        // 5 mm along the wall from the line it touches, 7 mm along its axis.
        let q = [2.0, 7.0];
        let [a, b, c, d, e, f] = map.m;
        let (u, v) = (a * q[0] + b * q[1] + c, d * q[0] + e * q[1] + f);
        near(&[u.abs(), v], &[5.0 / 20.0, 7.0]);
        let p = in_space(&Frame { origin: [0.0; 3], x_dir: map.tangent, y_dir: map.radial, ..frame }, [20.0 * u.sin(), 20.0 * u.cos()]);
        near(&map.back([p[0], 7.0, p[2]]), &q);
        // A plane on the other side touches the wall there.
        let below = laid(&Frame { origin: [0.0, 0.0, -20.0], ..frame }, &CylinderAxis { origin: [0.0; 3], axis: [0.0, 1.0, 0.0], radius: 20.0 });
        near(&below.radial, &[0.0, 0.0, -1.0]);
    }

    #[test]
    fn an_arc_is_cut_at_quarter_turns_and_stays_on_its_circle() {
        let arc = ProfileSegment::Arc { from: [5.0, 0.0], to: [0.0, -5.0], center: [0.0; 2], mid: [-3.5, 3.5], ccw: true, curve_id: "a".into() };
        let c = curve_pieces(&arc, [5.0, 0.0], [0.0, -5.0]);
        assert_eq!((c.degree, c.pieces.len()), (2, 3));
        for (points, weights) in &c.pieces {
            let p = bezier_at(points, Some(weights), 0.3);
            near(&[hypot(&p)], &[5.0]);
        }
        let circle = ProfileSegment::Circle { center: [1.0, 1.0], r: 2.0, curve_id: "c".into(), cw: None };
        assert_eq!(curve_pieces(&circle, [3.0, 1.0], [3.0, 1.0]).pieces.len(), 4);
    }

    #[test]
    fn an_outline_runs_counter_clockwise_on_the_wall_and_a_hole_against_it() {
        let (map, _) = on_top();
        let corners = [[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]];
        let square = |clockwise: bool| {
            let c: Vec<Vec2> = if clockwise { corners.iter().rev().copied().collect() } else { corners.to_vec() };
            ProfileLoop { segments: (0..4).map(|i| line(c[i], c[(i + 1) % 4])).collect() }
        };
        let turning = |curves: &[WallCurve]| {
            let ends: Vec<Vec2> = curves.iter().map(|c| c.pieces[0].0[0]).collect();
            (0..4).map(|i| ends[i][0] * ends[(i + 1) % 4][1] - ends[(i + 1) % 4][0] * ends[i][1]).sum::<f64>()
        };
        for clockwise in [false, true] {
            assert!(turning(&wall_loop(&square(clockwise), &map, false)) > 0.0);
            assert!(turning(&wall_loop(&square(clockwise), &map, true)) < 0.0);
        }
    }
}
