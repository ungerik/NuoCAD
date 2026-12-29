//! The turn a revolve makes, of profiles as of open curves. Translated from src/kernel/replicad.ts: `farthestAcross`,
//! `pastAxis`, `revolveTurn`, `spanText`, `sweepTo`, `profileCentre`, `farthestFrom`, `revolvedShape`, `turnAngle`,
//! `turnedBack`, `atAngle` and `revolvedFaces`.

use crate::fault::{Fault, Result, refused, unsupported};
use crate::names::faces_named;
use crate::parts::{edges_of, point_text, strict_inside_point};
use crate::wires::in_space;
use crate::{MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{FaceInfo, Frame, PlanarAxis, ProfileLoop, ProfileSegment, RevolveSpan, Vec2, Vec3};
use nuocad_kernel_geom::js::{hypot, number, rounded};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{along, cross, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Shape, revolved, turned};
use std::f64::consts::PI;

const FULL: f64 = 2.0 * PI;

/// Where a turn runs: round `axis` through `at`, from `start` radians past the sketch's half-plane that `radial` points
/// into, `sweep` radians far.
#[derive(Clone, Copy, Debug)]
pub struct Turn {
    pub at: Vec3,
    pub axis: Vec3,
    pub radial: Vec3,
    pub start: f64,
    pub sweep: f64,
    /// The axis in the sketch.
    origin: Vec2,
    along: Vec2,
}

/// Which side of an axis a sketch point lies on, and how far; 0 on it. `d`: the axis's unit direction.
fn side_of(origin: Vec2, d: Vec2, q: Vec2) -> f64 {
    d[0] * (q[1] - origin[1]) - d[1] * (q[0] - origin[0])
}

impl Turn {
    pub fn side(&self, q: Vec2) -> f64 {
        side_of(self.origin, self.along, q)
    }
    pub fn is_full(&self) -> bool {
        (self.sweep - FULL).abs() < 1e-9
    }

    /// A shape turned to the turn's start and revolved through its sweep.
    pub fn of(&self, shape: &Shape) -> Result<Shape> {
        let moved = if self.start.abs() > 1e-12 { Some(turned(shape, self.at, self.axis, self.start)?) } else { None };
        let sweep = if self.is_full() { FULL } else { self.sweep };
        Ok(trace::stage("turn", || revolved(moved.as_ref().unwrap_or(shape), self.at, self.axis, sweep))?.shape)
    }

    /// How far round the turn a point lies from the sketch's half-plane, in [0, 2π).
    pub fn angle_of(&self, p: Vec3) -> f64 {
        let d = sub(p, self.at);
        let flat = along(d, self.axis, -dot(d, self.axis));
        let a = dot(cross(self.radial, flat), self.axis).atan2(dot(self.radial, flat));
        if a < 0.0 { a + FULL } else { a }
    }

    /// A point turned back about the axis into the sketch, in its coordinates.
    pub fn back(&self, p: Vec3, frame: &Frame) -> Vec2 {
        let d = sub(p, self.at);
        let up = dot(d, self.axis);
        let r = length(along(d, self.axis, -up));
        let q = along(along(self.at, self.axis, up), self.radial, r);
        let e = sub(q, frame.origin);
        [dot(e, frame.x_dir), dot(e, frame.y_dir)]
    }
}

/// Whether an angle in [0, 2π) lies at `target` round the circle.
pub fn at_angle(a: f64, target: f64) -> bool {
    let t = ((target % FULL) + FULL) % FULL;
    let d = (a - t).abs();
    d.min(FULL - d) < 1e-6
}

pub fn span_text(span: &RevolveSpan) -> String {
    match span {
        RevolveSpan::Turn { start, sweep } => format!("from {}° through {}°", number(start.0), number(sweep.0)),
        RevolveSpan::ToPoint { to_point } => format!("to {}", point_text(*to_point)),
        RevolveSpan::ToPlane { .. } => "to a plane".into(),
    }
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
            if profile::distance(s, far) < 1e-9 * r.max(1.0) { far } else { best(&[*from, *to]) }
        }
        ProfileSegment::Bezier { pieces, weights, .. } => {
            const STEPS: u32 = 32;
            let of_piece = |(k, points): (usize, &Vec<Vec2>)| {
                let w = weights.as_ref().and_then(|w| w.get(k)).map(Vec::as_slice);
                let at = |t: f64| profile::bezier_at(points, w, t);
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
fn past_axis(segments: &[&ProfileSegment], side: &impl Fn(Vec2) -> f64, n: Vec2) -> String {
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

/// The turn a revolve of `segments` makes, checked: finite, an angle in range, the segments on one side of the axis.
/// `centre` gives the point whose side fixes the sense.
pub fn revolve_turn(
    segments: &[&ProfileSegment],
    frame: &Frame,
    axis: &PlanarAxis,
    span: &RevolveSpan,
    summary: &str,
    centre: impl FnOnce() -> Vec2,
    crossing: &str,
) -> Result<Turn> {
    let no = |why: &str| -> Fault { refused("revolve", why, summary) };
    let mut all = match span {
        RevolveSpan::ToPoint { to_point } => to_point.to_vec(),
        RevolveSpan::ToPlane { to_plane } => [to_plane.origin, to_plane.normal].concat(),
        RevolveSpan::Turn { start, sweep } => vec![start.0, sweep.0],
    };
    all.extend(frame.origin);
    all.extend(axis.origin);
    all.extend(axis.direction);
    let drawn: Vec<f64> = segments.iter().flat_map(|s| profile::numbers(s)).collect();
    if !all.iter().chain(&drawn).all(|x| x.is_finite() && x.abs() <= MODELLING_RANGE_MM) {
        return Err(no(&format!("the profile, the axis and the angles must be finite and within ±{} mm", number(MODELLING_RANGE_MM))));
    }
    if let RevolveSpan::Turn { start, sweep } = span {
        if !(sweep.0.abs() > 1e-6 && sweep.0.abs() <= 360.0 + 1e-9) {
            return Err(no("the size of the revolve angle must be more than 0 and at most 360°; a negative angle turns the other way"));
        }
        if !(start.0.abs() <= 360.0 + 1e-9) {
            return Err(no("the revolve's start must be at most a full turn"));
        }
    }
    let len = hypot(&axis.direction);
    if !(len > 0.0) {
        return Err(no("revolve axis has no direction"));
    }
    let d = [axis.direction[0] / len, axis.direction[1] / len];
    let side = |q: Vec2| side_of(axis.origin, d, q);
    let sides: Vec<f64> = segments.iter().flat_map(|s| profile::samples(s)).map(side).collect();
    let tol = 1e-7 * drawn.iter().fold(1.0, |most: f64, x| most.max(x.abs()));
    if sides.iter().any(|x| *x > tol) && sides.iter().any(|x| *x < -tol) {
        return Err(no(&format!("{crossing}: {}", past_axis(segments, &side, [-d[1], d[0]]))));
    }
    let Some(off) = sides.iter().find(|x| x.abs() > tol) else { return Err(no("the profile lies on the revolve axis")) };
    let at_centre = side(centre());
    let sign = if at_centre == 0.0 { off.signum() } else { at_centre.signum() };
    let in_world = |v: Vec2| along(scale(frame.x_dir, v[0]), frame.y_dir, v[1]);
    let ahead = unit_or_zero(in_world(d));
    // Toward the profile, square to the axis in the sketch plane: d turned a quarter, to the profile's side.
    let radial = unit_or_zero(in_world([-d[1] * sign, d[0] * sign]));
    let k = if dot(cross(ahead, radial), frame.normal) < 0.0 { scale(ahead, -1.0) } else { ahead };
    let at = in_space(frame, axis.origin);
    let (start, sweep) = match span {
        RevolveSpan::Turn { start, sweep } => ((start.0 * PI) / 180.0, (sweep.0 * PI) / 180.0),
        _ => (0.0, sweep_to(span, at, k, radial, summary)?),
    };
    // A negative sweep turns the other way: the same span run from its far end.
    let (start, sweep) = if sweep < 0.0 { (start + sweep, -sweep) } else { (start, sweep) };
    Ok(Turn { at, axis: k, radial, start, sweep, origin: axis.origin, along: d })
}

/// How far a revolve turns to reach its target: a point's angle round the axis from the profile (a full turn where that is
/// none), or the first half of a plane through the axis that the profile meets.
fn sweep_to(span: &RevolveSpan, at: Vec3, k: Vec3, radial: Vec3, summary: &str) -> Result<f64> {
    let angle_of = |v: Vec3| {
        let a = dot(cross(radial, v), k).atan2(dot(radial, v));
        if a <= 1e-9 { a + FULL } else { a }
    };
    match span {
        RevolveSpan::ToPoint { to_point } => {
            let v = sub(*to_point, at);
            let flat = along(v, k, -dot(v, k));
            if length(flat) < 1e-9 {
                return Err(refused("revolve", "the revolve target lies on the axis; pick a point away from the axis", summary));
            }
            Ok(angle_of(flat))
        }
        RevolveSpan::ToPlane { to_plane } => {
            let n = unit_or_zero(to_plane.normal);
            if !(dot(n, k).abs() < 1e-9 && dot(sub(at, to_plane.origin), n).abs() < 1e-6 * length(at).max(1.0)) {
                let why =
                    "not supported yet: turning to a plane that does not hold the axis (the solid ending in it); pick a plane through the axis or a point";
                return Err(unsupported("revolve", why, summary));
            }
            let w = cross(n, k);
            Ok(angle_of(w).min(angle_of(scale(w, -1.0))))
        }
        RevolveSpan::Turn { sweep, .. } => Ok((sweep.0 * PI) / 180.0),
    }
}

/// The mean of the samples of an outline. Its side of the axis fixes a solid revolve's sense, and a twisted sweep starts where
/// its path crosses the profile's plane nearest to it.
pub fn outline_middle(outline: &ProfileLoop) -> Vec2 {
    let all: Vec<Vec2> = outline.segments.iter().flat_map(profile::samples).collect();
    let mean = |k: usize| all.iter().fold(0.0, |sum, q| sum + q[k]) / all.len() as f64;
    [mean(0), mean(1)]
}

/// The sample of a chain farthest from the axis: the point whose side fixes a sheet's sense.
#[allow(dead_code, reason = "for the sheets")]
pub fn farthest_from(chain: &[ProfileSegment], axis: &PlanarAxis) -> Vec2 {
    let len = Some(hypot(&axis.direction)).filter(|l| *l > 0.0).unwrap_or(1.0);
    let d = [axis.direction[0] / len, axis.direction[1] / len];
    let (mut best, mut far) = ([0.0; 2], -1.0);
    for q in chain.iter().flat_map(profile::samples) {
        let h = side_of(axis.origin, d, q).abs();
        if h > far {
            (far, best) = (h, q);
        }
    }
    best
}

/// A point in the section's plane for a face whose samples all missed it (a narrow flat ring): the mean of its edges'
/// middles and ends turned back, which lies in the middle of what drew it however narrow it is.
pub fn turned_face_point(f: &Shape, back: impl Fn(Vec3) -> Vec2) -> Result<Vec2> {
    let mut points: Vec<Vec2> = Vec::new();
    for e in edges_of(f)? {
        let [from, to] = e.ends()?;
        for q in [e.middle()?, from, to].map(&back) {
            if !points.iter().any(|p| hypot(&[p[0] - q[0], p[1] - q[1]]) < 1e-6) {
                points.push(q);
            }
        }
    }
    if points.is_empty() {
        return Ok(back(f.center()?));
    }
    let mean = |k: usize| points.iter().fold(0.0, |sum, p| sum + p[k]) / points.len() as f64;
    Ok([mean(0), mean(1)])
}

/// A turned solid's faces named: a flat one in the half-plane where the turn starts or ends is `start` or `end`, any other
/// the profile piece it turned from.
pub fn turned_faces(shape: &Shape, turn: &Turn, segments: &[&ProfileSegment], frame: &Frame) -> Result<Vec<FaceInfo>> {
    let off_axis: Vec<&ProfileSegment> = segments.iter().copied().filter(|s| profile::samples(s).iter().any(|q| turn.side(*q).abs() > 1e-7)).collect();
    let candidates = if off_axis.is_empty() { segments } else { &off_axis };
    faces_named(shape, |_, f| {
        let inside = strict_inside_point(f, None)?;
        if let Some(p) = inside
            && !turn.is_full()
            && f.is_plane()?
            && dot(f.normal()?, turn.axis).abs() < 1e-6
        {
            let a = turn.angle_of(p);
            if at_angle(a, turn.start) {
                return Ok("start".into());
            }
            if at_angle(a, turn.start + turn.sweep) {
                return Ok("end".into());
            }
        }
        let q = match inside {
            Some(p) => turn.back(p, frame),
            None => turned_face_point(f, |p| turn.back(p, frame))?,
        };
        Ok(format!("side:{}", profile::nearest(candidates, q).curve_id()))
    })
}
