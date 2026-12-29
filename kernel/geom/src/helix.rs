//! The helical sweep's geometry (src/kernel/helix.ts): a closed section carried by a screw motion, as the control nets of
//! its walls.
//!
//! OCCT's own pipe along a helix follows a fitted path and leaves the walls a few µm off, and its booleans fail on them.
//! Here every wall is the tensor product of the section curve and one B-spline of the screw motion: a point (x, y, z) of the
//! section at turn angle t is (x·cos t − y·sin t, x·sin t + y·cos t, z + pitch·t/2π), so any curve of the section, in any
//! plane, gives its wall by its own control points. The motion is quintic, with the value, the first and the second
//! derivative of cos and sin exact at `SPANS_PER_TURN` knots a turn (within 2e-8 of the radius).
//!
//! What the sweep refuses follows solidcraft crates/kernel/src/modelling.rs (sweep_helix) and
//! crates/kernel/src/stub/ops.rs (require_unfolded_screw_section) at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR
//! Apache-2.0): the rules, not the Rust.

use crate::js::{Extreme, hypot, sort_by};
use crate::profile::bezier_at;
use crate::vec3::{add, along, cross, dot, length, scale, sub};
use nuocad_kernel_api::{ProfileLoop, ProfileSegment, Vec2, Vec3};
use std::collections::HashMap;
use std::f64::consts::PI;

/// Knots a turn of the motion's B-spline.
const SPANS_PER_TURN: f64 = 12.0;
pub(crate) const TAU: f64 = 2.0 * PI;

/// One curve of a section as a B-spline, clamped at both ends; polynomial without weights.
#[derive(Clone, Debug, PartialEq)]
pub struct SectionCurve {
    pub curve_id: String,
    pub poles: Vec<Vec2>,
    pub weights: Option<Vec<f64>>,
    pub knots: Vec<f64>,
    pub repeats: Vec<i32>,
    pub degree: usize,
}

impl SectionCurve {
    pub(crate) fn spans(&self) -> usize {
        self.knots.len() - 1
    }
    /// The point at `t` in 0 to 1 of a span: its poles are a Bézier piece's.
    pub(crate) fn at(&self, span: usize, t: f64) -> Vec2 {
        let range = span * self.degree..(span + 1) * self.degree + 1;
        bezier_at(&self.poles[range.clone()], self.weights.as_deref().map(|w| &w[range]), t)
    }
}

/// How a wall runs along a motion: its B-spline's knots, with how often each counts, and its degree.
#[derive(Clone, Debug, PartialEq)]
pub struct Along {
    pub knots: Vec<f64>,
    pub repeats: Vec<i32>,
    pub degree: usize,
}

impl Along {
    /// Quintic, with two derivatives at every inner knot.
    pub(crate) fn quintic(knots: Vec<f64>) -> Self {
        let n = knots.len() - 1;
        Self { repeats: (0..=n).map(|i| if i == 0 || i == n { 6 } else { 3 }).collect(), knots, degree: 5 }
    }
}

/// A B-spline of the screw motion over one stretch of turn angle: the poles of cos t, sin t and t.
#[derive(Clone, Debug, PartialEq)]
pub struct ScrewMotion {
    pub cos: Vec<f64>,
    pub sin: Vec<f64>,
    pub angle: Vec<f64>,
    pub along: Along,
}

/// A wall's control net, `poles[i][j]` by section pole and motion pole.
#[derive(Clone, Debug, PartialEq)]
pub struct ScrewWall<'a> {
    /// `side:<curve id>`, numbered `#2`, `#3`… after the curve's first wall: turn by turn, and within a turn piece by piece
    /// for a curve of several Bézier pieces.
    pub role: String,
    pub poles: Vec<Vec<Vec3>>,
    pub curve: &'a SectionCurve,
    pub motion: Along,
}

/// The axes of a screw motion: `k` along the axis, `x` and `y` square to it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ScrewFrame {
    pub origin: Vec3,
    pub x: Vec3,
    pub y: Vec3,
    pub k: Vec3,
}

/// A frame of the axis through `origin` along `direction`; none when it has no direction.
pub fn screw_frame(origin: Vec3, direction: Vec3) -> Option<ScrewFrame> {
    let len = length(direction);
    if !(len > 1e-12) {
        return None;
    }
    let k = direction.map(|d| d / len);
    let seed = if k[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let x0 = along(seed, k, -dot(seed, k));
    let l = length(x0);
    let x = x0.map(|d| d / l);
    Some(ScrewFrame { origin, x, y: cross(k, x), k })
}

impl ScrewFrame {
    /// `p` in the frame's coordinates (toScrew).
    pub fn coordinates(&self, p: Vec3) -> Vec3 {
        let d = sub(p, self.origin);
        [dot(d, self.x), dot(d, self.y), dot(d, self.k)]
    }
    /// The point of the screw motion at turn angle `t` (radians) from the frame's coordinates `q`, in space (screwPoint).
    pub fn point(&self, q: Vec3, pitch: f64, t: f64) -> Vec3 {
        self.moved(q, pitch, t.cos(), t.sin(), t)
    }
    fn moved(&self, q: Vec3, pitch: f64, c: f64, s: f64, t: f64) -> Vec3 {
        along(along(along(self.origin, self.x, q[0] * c - q[1] * s), self.y, q[0] * s + q[1] * c), self.k, q[2] + (pitch * t) / TAU)
    }
}

/// A section's curves as B-splines: a line, an arc or a circle exactly (rational quadratics), a Bézier curve piece by piece.
pub fn section_curves(section: &ProfileLoop) -> Vec<SectionCurve> {
    let clamped = |curve_id: &str, poles: Vec<Vec2>, weights: Option<Vec<f64>>, degree: usize, spans: usize, join: i32| SectionCurve {
        curve_id: curve_id.to_owned(),
        poles,
        weights,
        knots: (0..=spans).map(|i| i as f64).collect(),
        repeats: (0..=spans).map(|i| if i == 0 || i == spans { degree as i32 + 1 } else { join }).collect(),
        degree,
    };
    let arc = |curve_id: &str, c: Vec2, r: f64, from: f64, sweep: f64| {
        let n = (sweep.abs() / (PI / 2.0) - 1e-9).ceil().most(1.0);
        let half = sweep / n / 2.0;
        let (mut poles, mut weights) = (Vec::new(), Vec::new());
        for i in 0..=2 * n as usize {
            let (a, mid) = (from + i as f64 * half, i % 2 == 1);
            let l = if mid { r / half.cos() } else { r };
            poles.push([c[0] + l * a.cos(), c[1] + l * a.sin()]);
            weights.push(if mid { half.cos() } else { 1.0 });
        }
        clamped(curve_id, poles, Some(weights), 2, n as usize, 2)
    };
    let one = |s: &ProfileSegment| match s {
        ProfileSegment::Line { from, to, curve_id } => vec![clamped(curve_id, vec![*from, *to], None, 1, 1, 1)],
        ProfileSegment::Circle { center, r, curve_id, .. } => vec![arc(curve_id, *center, *r, 0.0, TAU)],
        ProfileSegment::Arc { from, to, center, ccw, curve_id, .. } => {
            let angle = |p: &Vec2| (p[1] - center[1]).atan2(p[0] - center[0]);
            let (a, b) = (angle(from), angle(to));
            let turn = ((if *ccw { b - a } else { a - b }) % TAU + TAU) % TAU;
            let mut made = arc(curve_id, *center, hypot(&[from[0] - center[0], from[1] - center[1]]), a, if *ccw { turn } else { -turn });
            if let [first, .., last] = &mut made.poles[..] {
                (*first, *last) = (*from, *to);
            }
            vec![made]
        }
        ProfileSegment::Bezier { pieces, weights, curve_id, .. } => {
            let weights = |k: usize| weights.as_ref().and_then(|w| w.get(k)).cloned();
            pieces.iter().enumerate().map(|(k, p)| clamped(curve_id, p.clone(), weights(k), p.len().saturating_sub(1), 1, 1)).collect()
        }
    };
    section.segments.iter().flat_map(one).collect()
}

/// Points along a section curve, its start first and its end left out.
fn sampled(c: &SectionCurve, per_span: usize) -> Vec<Vec2> {
    if c.degree == 1 {
        return vec![c.poles[0]];
    }
    (0..c.spans()).flat_map(|span| (0..per_span).map(move |i| c.at(span, i as f64 / per_span as f64))).collect()
}

/// How far a chord of `section_polygon` may lie from its curve: well under `TURN_GAP_MM`, so that turns that overlap by less
/// than a coarse chord cuts off are still seen to.
const CHORD_MM: f64 = 1e-5;
/// The most chords a piece of a section is cut into: enough for `CHORD_MM` on a circle of 45 m radius.
const MAX_CHORDS: f64 = 40_000.0;

/// The section as a polygon, its curves in short chords, for the checks that need no exact curve.
pub fn section_polygon(curves: &[SectionCurve]) -> Vec<Vec2> {
    let one = |c: &SectionCurve| {
        // A Bézier piece in n chords lies within d (d - 1) / 8 n² of the greatest second difference of its poles.
        let bend = c.poles.windows(3).fold(0.0, |most: f64, p| most.most(hypot(&[p[2][0] - 2.0 * p[1][0] + p[0][0], p[2][1] - 2.0 * p[1][1] + p[0][1]])));
        let d = c.degree as f64;
        let chords = ((d * (d - 1.0) * bend) / 8.0 / CHORD_MM).sqrt().ceil().clamp(16.0, MAX_CHORDS);
        sampled(c, chords as usize)
    };
    curves.iter().flat_map(one).collect()
}

/// A value of a motion at a knot with its first and second derivative.
pub type Jet = [f64; 3];

/// The poles of the quintic B-spline that has `jets` at `knots`, three times each inside and six times at the ends.
pub fn quintic_poles(knots: &[f64], jets: &[Jet]) -> Vec<f64> {
    let n = knots.len() - 1;
    let flat: Vec<f64> = knots.iter().enumerate().flat_map(|(i, k)| std::iter::repeat_n(*k, if i == 0 || i == n { 6 } else { 3 })).collect();
    // Each span as a quintic Bézier that has f, f' and f'' at both of its ends; read as one B-spline by blossoming.
    let spans: Vec<[f64; 6]> = (0..n)
        .map(|i| {
            let (h, a, b) = (knots[i + 1] - knots[i], jets[i], jets[i + 1]);
            let (c1, c4) = (a[0] + (a[1] * h) / 5.0, b[0] - (b[1] * h) / 5.0);
            [a[0], c1, 2.0 * c1 - a[0] + (a[2] * h * h) / 20.0, 2.0 * c4 - b[0] + (b[2] * h * h) / 20.0, c4, b[0]]
        })
        .collect();
    (0..flat.len() - 6)
        .map(|i| {
            let us = &flat[i + 1..i + 6];
            let mut span = 0;
            while span < n - 1 && !(us[2] <= knots[span + 1]) {
                span += 1;
            }
            let (a, b) = (knots[span], knots[span + 1]);
            let mut p = spans[span];
            for (k, u) in us.iter().enumerate() {
                for j in 0..5 - k {
                    p[j] += ((p[j + 1] - p[j]) * (u - a)) / (b - a);
                }
            }
            p[0]
        })
        .collect()
}

/// The motion from turn angle `t0` to `t1` (radians), `t0 < t1`. Always two spans or more: by its inner knots the kernel
/// tells a screw wall from other surfaces when it measures a body.
pub fn screw_motion(t0: f64, t1: f64) -> ScrewMotion {
    let n = (((t1 - t0) / TAU) * SPANS_PER_TURN - 1e-9).ceil().max(2.0) as usize;
    let knots: Vec<f64> = (0..=n).map(|i| if i == n { t1 } else { t0 + ((t1 - t0) * i as f64) / n as f64 }).collect();
    let poles = |f: fn(f64) -> Jet| quintic_poles(&knots, &knots.iter().map(|t| f(*t)).collect::<Vec<_>>());
    let (cos, sin) = (poles(|t| [t.cos(), -t.sin(), -t.cos()]), poles(|t| [t.sin(), t.cos(), -t.sin()]));
    ScrewMotion { cos, sin, angle: poles(|t| [t, 1.0, 0.0]), along: Along::quintic(knots) }
}

/// The walls of `curves`, points of the section placed in space by `place`, over `turns` turns, a wall per curve and turn:
/// OCCT's booleans lose a wall that runs over itself for several turns, and return an empty body without an error.
pub fn screw_walls<'a>(f: &ScrewFrame, curves: &'a [SectionCurve], place: impl Fn(Vec2) -> Vec3, pitch: f64, turns: f64) -> Vec<ScrewWall<'a>> {
    let mut count: HashMap<&str, usize> = HashMap::new();
    let mut out = Vec::new();
    let whole = (turns - 1e-6).ceil().max(1.0) as usize;
    for k in 0..whole {
        let motion = screw_motion(k as f64 * TAU, (if k + 1 == whole { turns } else { (k + 1) as f64 }) * TAU);
        for curve in curves {
            let seen = count.entry(&curve.curve_id).or_default();
            *seen += 1;
            let wall = |p: &Vec2| {
                let q = f.coordinates(place(*p));
                (0..motion.cos.len()).map(|j| f.moved(q, pitch, motion.cos[j], motion.sin[j], motion.angle[j])).collect()
            };
            let role = if *seen > 1 { format!("side:{}#{seen}", curve.curve_id) } else { format!("side:{}", curve.curve_id) };
            out.push(ScrewWall { role, poles: curve.poles.iter().map(wall).collect(), curve, motion: motion.along.clone() });
        }
    }
    out
}

/// A section's outline carried round the axis to one half-plane by the motion: at each of its points the distance from the
/// axis, the height there, and the angle it was carried back by.
type TracePoint = [f64; 3];

/// The outline's trace, `at` its points in the screw's frame. A straight piece of the outline is a curve there, so a side is
/// split until its trace lies within `CHORD_MM` of the chords.
fn traced(at: &[Vec3], pitch: f64) -> Vec<TracePoint> {
    let start = at[0][1].atan2(at[0][0]);
    let carried = |q: Vec3, near: f64| -> TracePoint {
        let mut a = q[1].atan2(q[0]);
        while a - near > PI {
            a -= TAU;
        }
        while near - a > PI {
            a += TAU;
        }
        [hypot(&[q[0], q[1]]), q[2] - (pitch * (a - start)) / TAU, a]
    };
    fn side(carried: &impl Fn(Vec3, f64) -> TracePoint, out: &mut Vec<TracePoint>, (p, from): (Vec3, TracePoint), (q, to): (Vec3, TracePoint), depth: usize) {
        let m = scale(add(p, q), 0.5);
        let mid = carried(m, from[2]);
        if depth < 12 && hypot(&[mid[0] - (from[0] + to[0]) / 2.0, mid[1] - (from[1] + to[1]) / 2.0]) > CHORD_MM {
            side(carried, out, (p, from), (m, mid), depth + 1);
            side(carried, out, (m, mid), (q, to), depth + 1);
        } else {
            out.push(from);
        }
    }
    let mut out = Vec::new();
    let mut from = carried(at[0], start);
    for (i, p) in at.iter().enumerate() {
        let q = at[(i + 1) % at.len()];
        let to = carried(q, from[2]);
        side(&carried, &mut out, (*p, from), (q, to), 0);
        from = to;
    }
    out
}

/// How much further round the axis, at the most, the outline lies where a turn meets the one before it than where the one
/// before does, over the places where the trace and itself moved by `pitch` cross or come within `tol`; none when they clear
/// each other. Two outlines of one shape and size hold neither the other, so they meet on their sides.
fn turns_meet(trace: &[TracePoint], pitch: f64, tol: f64) -> Option<f64> {
    type Side = [TracePoint; 2];
    let (mut z0, mut z1) = (f64::INFINITY, f64::NEG_INFINITY);
    for [_, z, _] in trace {
        (z0, z1) = (z0.least(*z), z1.most(*z));
    }
    // Only what lies in the heights both share can meet, sorted into bands of height.
    let (lo, hi) = (z0.most(z0 + pitch) - tol, z1.least(z1 + pitch) + tol);
    if !(lo <= hi) {
        return None;
    }
    let sides = |by: f64| -> Vec<Side> {
        let all = trace.iter().enumerate().map(|(i, p)| [*p, trace[(i + 1) % trace.len()]].map(|p| [p[0], p[1] + by, p[2]]));
        all.filter(|[p, q]| p[1].most(q[1]) >= lo && p[1].least(q[1]) <= hi).collect()
    };
    let (own, next) = (sides(0.0), sides(pitch));
    let bands = next.len().clamp(1, 20_000);
    let band = |z: f64| ((((z - lo) / (hi - lo)) * bands as f64).floor().max(0.0) as usize).min(bands - 1);
    let mut sorted: Vec<Vec<Side>> = vec![Vec::new(); bands];
    for s in &next {
        for list in &mut sorted[band(s[0][1].least(s[1][1]))..=band(s[0][1].most(s[1][1]))] {
            list.push(*s);
        }
    }
    let cross = |p: TracePoint, q: TracePoint, r: TracePoint| (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    // Where on p–q (0 to 1) `r` lies nearest, and how far off.
    let foot = |p: TracePoint, q: TracePoint, r: TracePoint| {
        let (x, y) = (q[0] - p[0], q[1] - p[1]);
        let l2 = x * x + y * y;
        let t = if l2 > 0.0 { (((r[0] - p[0]) * x + (r[1] - p[1]) * y) / l2).clamp(0.0, 1.0) } else { 0.0 };
        (t, hypot(&[p[0] + x * t - r[0], p[1] + y * t - r[1]]))
    };
    let angle = |[p, q]: Side, t: f64| p[2] + (q[2] - p[2]) * t;
    let mut most: Option<f64> = None;
    let mut met = |a: Side, t: f64, b: Side, u: f64| most = Some(most.unwrap_or(f64::NEG_INFINITY).most(angle(b, u) - angle(a, t)));
    for a in &own {
        let [p, q] = *a;
        let (x0, x1, y0, y1) = (p[0].least(q[0]) - tol, p[0].most(q[0]) + tol, p[1].least(q[1]) - tol, p[1].most(q[1]) + tol);
        for list in &sorted[band(y0)..=band(y1)] {
            for b in list {
                let [r, s] = *b;
                if (r[0] < x0 && s[0] < x0) || (r[0] > x1 && s[0] > x1) || (r[1] < y0 && s[1] < y0) || (r[1] > y1 && s[1] > y1) {
                    continue;
                }
                let (cr, cs, cp, cq) = (cross(p, q, r), cross(p, q, s), cross(r, s, p), cross(r, s, q));
                if (cr > 0.0) != (cs > 0.0) && (cp > 0.0) != (cq > 0.0) {
                    met(*a, cp / (cp - cq), *b, cr / (cr - cs));
                }
                let ((t, dr), (u, dp)) = (foot(p, q, r), foot(r, s, p));
                if dr <= tol {
                    met(*a, t, *b, 0.0);
                }
                if dp <= tol {
                    met(*a, 0.0, *b, u);
                }
            }
        }
    }
    most
}

/// Whether the section, at the start of the sweep and where the motion has taken it after `angle`, shares a point: both are
/// flat, so on the line their planes meet in.
fn ends_meet(at: &[Vec3], n: Vec3, pitch: f64, angle: f64, tol: f64) -> bool {
    let (c, s) = (angle.cos(), angle.sin());
    let turn = |q: Vec3| [q[0] * c - q[1] * s, q[0] * s + q[1] * c, q[2]];
    let end: Vec<Vec3> = at.iter().map(|q| along(turn(*q), [0.0, 0.0, 1.0], (pitch * angle) / TAU)).collect();
    let m = turn(n);
    let line = cross(n, m);
    let l = length(line);
    if l < 1e-12 * dot(n, n) {
        return false;
    }
    let (d, size) = (scale(line, 1.0 / l), length(n));
    // Where the outline `own` crosses the plane through `o` square to `v`, along the line, as spans that lie inside it.
    let spans = |own: &[Vec3], o: Vec3, v: Vec3| {
        let off: Vec<f64> = own.iter().map(|q| dot(sub(*q, o), v) / size).collect();
        let (mut cuts, mut out) = (Vec::new(), Vec::new());
        for (i, q) in own.iter().enumerate() {
            let j = (i + 1) % own.len();
            if (off[i] > 0.0) != (off[j] > 0.0) {
                cuts.push(dot(along(*q, sub(own[j], *q), off[i] / (off[i] - off[j])), d));
            }
            if off[i].abs() <= tol {
                out.push([dot(*q, d); 2]);
            }
        }
        sort_by(&mut cuts, f64::total_cmp);
        out.extend(cuts.as_chunks::<2>().0);
        out
    };
    let (a, b) = (spans(at, end[0], m), spans(&end, at[0], n));
    a.iter().any(|[p, q]| b.iter().any(|[r, t]| *p <= t + tol && *r <= q + tol))
}

/// Turns nearer than this count as touching.
const TURN_GAP_MM: f64 = 1e-4;

/// The volume (mm³) a section sweeps, or why it sweeps no solid. The section must stay off the axis, cross the motion on one
/// side throughout (a plane that holds the direction of motion folds the sweep over itself), and clear its own next turn:
/// its trace on a half-plane through the axis, moved one pitch along it, may not even touch itself.
pub fn screw_check(f: &ScrewFrame, polygon: &[Vec2], place: impl Fn(Vec2) -> Vec3, normal: Vec3, pitch: f64, turns: f64) -> Result<f64, String> {
    let n = [dot(normal, f.x), dot(normal, f.y), dot(normal, f.k)];
    let at: Vec<Vec3> = polygon.iter().map(|p| f.coordinates(place(*p))).collect();
    // How fast the motion leaves the section's plane, per radian: affine over the plane.
    let speeds: Vec<f64> = at.iter().map(|q| n[1] * q[0] - n[0] * q[1] + (pitch / TAU) * n[2]).collect();
    let out = |q: &Vec3| hypot(&[q[0], q[1]]);
    let size = at.iter().fold(pitch.abs(), |m, q| m.most(out(q)));
    if at.iter().any(|q| out(q) < 1e-6) {
        return Err("the section reaches the axis".into());
    }
    if !(speeds.iter().all(|v| *v > 1e-9 * size) || speeds.iter().all(|v| *v < -1e-9 * size)) {
        return Err("the section's plane holds the direction of the screw motion somewhere on it (or the section crosses the axis), so the sweep folds over itself; draw it in a plane that holds the axis, or in one square to it, clear of the axis".into());
    }
    // Turns meet where the trace meets itself one pitch on. The point of the later turn lies `most` radians further back in
    // the section there, at the most, so it comes round after a turn less that angle. A sweep that stops short of it still
    // meets itself if its two ends do: the angles at which its turns meet are one span, which then holds its last.
    if let Some(most) = turns_meet(&traced(&at, pitch), pitch, TURN_GAP_MM)
        && (turns * TAU >= TAU - most - 1e-9 || ends_meet(&at, n, pitch, turns * TAU, TURN_GAP_MM))
    {
        return Err("the sweep runs into itself: each turn overlaps or touches the one before; use a larger pitch or a smaller section".into());
    }
    // ∫ speed dA over the polygon (the speed is affine: exact per triangle by its mean), times the turn.
    let (a, u) = (polygon[0], speeds[0]);
    let mut volume = 0.0;
    for i in 1..polygon.len().saturating_sub(1) {
        let (b, v, c, w) = (polygon[i], speeds[i], polygon[i + 1], speeds[i + 1]);
        volume += (((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2.0) * ((u + v + w) / 3.0);
    }
    Ok(volume.abs() * turns * TAU)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn square(at: f64, side: f64) -> ProfileLoop {
        let p = [[at, 0.0], [at + side, 0.0], [at + side, side], [at, side]];
        ProfileLoop { segments: (0..4).map(|i| ProfileSegment::Line { from: p[i], to: p[(i + 1) % 4], curve_id: format!("l{i}") }).collect() }
    }
    /// The plane of x and z.
    fn upright(p: Vec2) -> Vec3 {
        [p[0], 0.0, p[1]]
    }

    #[test]
    fn a_square_on_its_way_round_sweeps_its_area_by_its_centres_way() {
        let f = screw_frame([0.0; 3], [0.0, 0.0, 2.0]).unwrap();
        let curves = section_curves(&square(10.0, 2.0));
        let check = |pitch, turns| screw_check(&f, &section_polygon(&curves), upright, [0.0, -1.0, 0.0], pitch, turns);
        let volume = check(5.0, 2.0).unwrap();
        assert!((volume - 4.0 * TAU * 11.0 * 2.0).abs() < 1e-9);
        assert!(check(1.5, 2.0).unwrap_err().starts_with("the sweep runs into itself"));
        // Too short to come round to itself.
        assert!(check(1.5, 0.5).is_ok());
    }

    #[test]
    fn walls_start_on_the_section_and_end_a_pitch_a_turn_further() {
        let f = screw_frame([0.0; 3], [0.0, 0.0, 1.0]).unwrap();
        let curves = section_curves(&square(10.0, 2.0));
        let walls = screw_walls(&f, &curves, upright, 5.0, 1.5);
        let roles: Vec<&str> = walls.iter().map(|w| w.role.as_str()).collect();
        assert_eq!(roles, ["side:l0", "side:l1", "side:l2", "side:l3", "side:l0#2", "side:l1#2", "side:l2#2", "side:l3#2"]);
        assert_eq!(walls[0].poles[0][0], [10.0, 0.0, 0.0]);
        let end = walls[4].poles[0].last().unwrap();
        assert!((end[0] + 10.0).abs() < 1e-12 && end[1].abs() < 1e-12 && (end[2] - 7.5).abs() < 1e-12);
        assert_eq!(walls[0].motion.repeats.iter().sum::<i32>() as usize, walls[0].poles[0].len() + 6);
    }
}
