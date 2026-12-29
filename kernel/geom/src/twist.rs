//! A sweep whose profile turns about its path (src/kernel/twist.ts, all but `foldingBend`): the motion that carries the
//! section, as B-splines, the control nets of its walls, and the checks that no wrong solid comes out.
//!
//! The laws are solidcraft's, crates/kernel-solidcore/src/sweep_path.rs (controlled_stations) and smlib_sweeps.rs
//! (sweep_controlled, at_path_start) at b01cd9515700fedc2f2bc2051b472dc93859d65e (MIT OR Apache-2.0): the twist grows with
//! the length run along the path, right-handed about the way the path leaves the profile, and comes before the turn the
//! orientation gives. Upstream skins its walls through stations; here a point of the section with the coordinates c about
//! the path's start is P + c0·E0 + c1·E1 + c2·E2 all along the path, with P the path's point and E the turned frame, so a
//! wall is the tensor product of its section curve and one quintic B-spline of P and E, which has the value and two
//! derivatives exact at every knot (as helix.rs does for a coil).

use crate::helix::{Along, Jet, SectionCurve, TAU, quintic_poles, section_curves, section_polygon};
use crate::js::{Extreme, hypot, number, rounded, to_precision};
use crate::path::Reads;
use crate::polygon::inside_polygon;
use crate::vec3::{add, along, cross, dot, len3, scale, sub, unit_or_nan as unit};
use nuocad_kernel_api::{Frame, ProfileLoop, ProfileSegment, SpacePiece, SweepOrientation, Vec2, Vec3};
use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::rc::Rc;

/// Most twist of a sweep, in degrees: four turns (upstream SweepOptions::MAX_TWIST).
pub const MAX_TWIST_DEG: f64 = 1440.0;
/// Most walls times turns of a twisted sweep that goes through a boolean (with a body, for its holes, or to join its
/// profiles): as many as a coil's, since OCCT's boolean takes about 45 ms for each. One loop swept to a body of its own may
/// have twice as many.
const MAX_TOOL_WALLS: f64 = 400.0;

/// Why profiles of these loops (the curves of each) cannot be swept with this twist along `pieces` pieces of path, or none.
pub fn twist_walls_error(loops: &[usize], pieces: usize, twist_deg: f64, operation: &str) -> Option<String> {
    if twist_deg == 0.0 {
        return None;
    }
    let alone = operation == "new" && loops.len() == 1;
    let curves: usize = loops.iter().sum();
    let turns = (twist_deg.abs() / 360.0).most(1.0);
    let most = if alone { 2.0 * MAX_TOOL_WALLS } else { MAX_TOOL_WALLS };
    let walls = curves * pieces;
    if walls as f64 * turns <= most {
        return None;
    }
    let over = if turns > 1.0 { format!(" over {} turns", rounded(turns, 2)) } else { String::new() };
    let what = if alone { "" } else { " for one with holes, of several profiles, or joined to, cut from or intersected with a body" };
    Some(format!(
        "a twisted sweep of {curves} profile curves along {pieces} path curves has {walls} walls{over}, more than the kernel can work with in reasonable time ({} walls times turns{what}): use a simpler profile, fewer path curves or less twist",
        number(most)
    ))
}

/// Spans a turn of the section starts with, of the path's bends and the twist together.
const SPANS_PER_TURN: f64 = 12.0;
/// The fewest spans along one piece of the path. With five or fewer, OCCT's search for where a wall meets a cylinder that
/// runs close beside it (a drill's flute, 0.015 mm outside its rod) takes 4 to 25 s a wall; with six, half a second.
const MIN_SPANS: f64 = 8.0;
/// How far the motion's B-spline may be from the motion (mm): a tenth of what the walls are sewn within.
const MOTION_MM: f64 = 1e-6;
/// The most spans the motion takes along one piece of the path.
const MAX_SPANS: f64 = 4096.0;
/// Stations a span: where the motion is compared with its B-spline and the volume is summed (Simpson: an even number).
const STATIONS: usize = 4;
/// How far the sections of two pieces of the path may be apart where the pieces meet (mm).
const JOINT_MM: f64 = 5e-6;
/// Parts of the sweep nearer each other than this count as touching (mm).
const CLEAR_MM: f64 = 1e-3;
/// How many pairs of stretches the search for a sweep that meets itself looks at before it gives up.
const MAX_PAIRS: usize = 60_000;

/// A vector with its derivatives by the piece's parameter, 0 to 1 along it.
pub type VecJet = [Vec3; 3];

/// The motion at one point of the path: the path's point and the turned frame, each with two derivatives.
#[derive(Clone, Copy, Debug)]
pub struct State {
    pub p: VecJet,
    pub e: [VecJet; 3],
}

/// The motion along one piece of the path: `states` at every `STATIONS`-th part of a span.
#[derive(Clone, Debug)]
pub struct PieceMotion {
    pub spans: usize,
    pub states: Vec<State>,
    /// The path's point and the frame without the twist, at places spread over the piece: where an untwisted wall lies.
    plain: Vec<(Vec3, [Vec3; 3])>,
}

/// A twisted sweep's motion along its whole path.
#[derive(Clone, Debug)]
pub struct TwistMotion {
    pub pieces: Vec<PieceMotion>,
    /// The path's point at its start, and there its direction and two axes square to it.
    pub start: (Vec3, [Vec3; 3]),
    pub closed: bool,
}

/// One wall of a twisted sweep: the control net `poles[i][j]` by section pole and motion pole.
#[derive(Clone, Debug)]
pub struct TwistWall {
    pub curve: SectionCurve,
    pub poles: Vec<Vec<Vec3>>,
    pub motion: Along,
    /// The centroid of the same wall in a sweep without the twist, near enough: the walls of one curve are told apart by it.
    pub center: Vec3,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    Start,
    End,
}

/// One loop of the section carried along the path.
#[derive(Clone, Debug)]
pub struct TwistedLoop {
    pub walls: Vec<TwistWall>,
    pub volume: f64,
    place: Place,
    ends: [State; 2],
}

impl TwistedLoop {
    /// Where the motion takes a point of the section at the path's start or at its end.
    pub fn at(&self, p: Vec2, end: End) -> Vec3 {
        carry(&self.ends[usize::from(end == End::End)], self.place.of(p))
    }
}

/// `a`, `b` and `c` by the three numbers of `k`, summed.
pub fn combine([a, b, c]: [Vec3; 3], k: Vec3) -> Vec3 {
    along(along(scale(a, k[0]), b, k[1]), c, k[2])
}

/// A piece's point with its first three derivatives by the parameter (0 to 1).
#[derive(Clone, Copy, Debug)]
pub struct Jets {
    pub p: Vec3,
    pub d1: Vec3,
    pub d2: Vec3,
    pub d3: Vec3,
}

pub fn curve_jets(piece: &SpacePiece, w: f64) -> Jets {
    let zero = [0.0; 3];
    match piece {
        SpacePiece::Line { from, to, .. } => Jets { p: along(*from, sub(*to, *from), w), d1: sub(*to, *from), d2: zero, d3: zero },
        SpacePiece::Arc { center, x, y, radius, start, end, .. } => {
            let k = ((end.0 - start.0) * PI) / 180.0;
            let a = (start.0 * PI) / 180.0 + k * w;
            let out = along(scale(*x, radius * a.cos()), *y, radius * a.sin());
            let on = along(scale(*x, -radius * a.sin()), *y, radius * a.cos());
            Jets { p: add(*center, out), d1: scale(on, k), d2: scale(out, -k * k), d3: scale(on, -k * k * k) }
        }
        SpacePiece::Bezier { points, weights, .. } => {
            // The homogeneous curve's derivatives from the differences of its poles, then the quotient rule; seen from its
            // first pole, since far from the origin the quotient loses a small curve's digits.
            let from = points.first().copied().unwrap_or(zero);
            let weight = |i: usize| weights.as_ref().and_then(|w| w.get(i)).copied().unwrap_or(1.0);
            let mut net: Vec<[f64; 4]> = points
                .iter()
                .enumerate()
                .map(|(i, q)| {
                    let h = weight(i);
                    [(q[0] - from[0]) * h, (q[1] - from[1]) * h, (q[2] - from[2]) * h, h]
                })
                .collect();
            let mut h = [[0.0; 4]; 4];
            let mut f = 1.0;
            for (k, h) in h.iter_mut().enumerate() {
                let mut c = net.clone();
                for left in (1..c.len()).rev() {
                    for j in 0..left {
                        c[j] = std::array::from_fn(|m| c[j][m] * (1.0 - w) + c[j + 1][m] * w);
                    }
                }
                *h = c.first().copied().unwrap_or_default().map(|v| v * f);
                f *= (points.len() as f64 - 1.0 - k as f64).most(0.0);
                net = net.windows(2).map(|n| std::array::from_fn(|m| n[1][m] - n[0][m])).collect();
            }
            let at = |k: usize| [h[k][0], h[k][1], h[k][2]];
            let weight = h.map(|x| x[3]);
            let over = 1.0 / weight[0];
            let p = scale(at(0), over);
            let d1 = scale(along(at(1), p, -weight[1]), over);
            let d2 = scale(along(along(at(2), d1, -2.0 * weight[1]), p, -weight[2]), over);
            let d3 = scale(along(along(along(at(3), d2, -3.0 * weight[1]), d1, -3.0 * weight[2]), p, -weight[3]), over);
            Jets { p: add(p, from), d1, d2, d3 }
        }
    }
}

/// `v` over its length, with two derivatives, and the length with one.
fn unit_jet([v, v1, v2]: VecJet) -> (VecJet, f64, f64) {
    let l = len3(v);
    let u = scale(v, 1.0 / l);
    let l1 = dot(u, v1);
    let u1 = scale(along(v1, u, -l1), 1.0 / l);
    let l2 = dot(u1, v1) + dot(u, v2);
    ([u, u1, scale(along(along(v2, u, -l2), u1, -2.0 * l1), 1.0 / l)], l, l1)
}

/// `v` turned by `angle` radians about the unit `k`.
fn turned(v: Vec3, k: Vec3, angle: f64) -> Vec3 {
    along(along(scale(v, angle.cos()), cross(k, v), angle.sin()), k, dot(k, v) * (1.0 - angle.cos()))
}

const GAUSS: [(f64, f64); 4] = [
    (0.1834346424956498, 0.362683783378362),
    (0.525532409916329, 0.3137066458778873),
    (0.7966664774136267, 0.2223810344533745),
    (0.9602898564975363, 0.1012285362903763),
];

/// The length of a piece between two of its parameters, halved until two halves add up to it: a heavy weight makes a curve
/// run through most of its length in a small part of its parameter.
fn length_between(piece: &SpacePiece, a: f64, b: f64) -> f64 {
    let speed = |w: f64| len3(curve_jets(piece, w).d1);
    if !matches!(piece, SpacePiece::Bezier { .. }) {
        return speed(a) * (b - a);
    }
    let by = |from: f64, to: f64| {
        let (m, h) = ((from + to) / 2.0, (to - from) / 2.0);
        h * GAUSS.iter().fold(0.0, |sum, (x, w)| sum + w * (speed(m - h * x) + speed(m + h * x)))
    };
    fn halved(by: &impl Fn(f64, f64) -> f64, from: f64, to: f64, whole: f64, depth: usize) -> f64 {
        let m = (from + to) / 2.0;
        let (left, right) = (by(from, m), by(m, to));
        if depth == 0 || (left + right - whole).abs() <= 1e-11 * whole {
            left + right
        } else {
            halved(by, from, m, left, depth - 1) + halved(by, m, to, right, depth - 1)
        }
    }
    halved(&by, a, b, by(a, b), 14)
}

/// The axis across the path carried from `a` to `b` along a piece without turning about it (a rotation-minimising frame).
fn carried(piece: &SpacePiece, r: Vec3, a: f64, b: f64) -> Vec3 {
    match piece {
        SpacePiece::Line { .. } => r,
        SpacePiece::Arc { x, y, start, end, .. } => turned(r, unit(cross(*x, *y)), ((end.0 - start.0) * PI * (b - a)) / 180.0),
        SpacePiece::Bezier { .. } => {
            // r' = −(r · t') t, by Runge–Kutta.
            let slope = |q: Vec3, w: f64| {
                let c = curve_jets(piece, w);
                let (u, ..) = unit_jet([c.d1, c.d2, c.d3]);
                scale(u[0], -dot(q, u[1]))
            };
            let steps = 8;
            let h = (b - a) / f64::from(steps);
            let mut q = r;
            for i in 0..steps {
                let w = a + h * f64::from(i);
                let k1 = slope(q, w);
                let k2 = slope(along(q, k1, h / 2.0), w + h / 2.0);
                let k3 = slope(along(q, k2, h / 2.0), w + h / 2.0);
                let k4 = slope(along(q, k3, h), w + h);
                q = along(along(along(along(q, k1, h / 6.0), k2, h / 3.0), k3, h / 3.0), k4, h / 6.0);
            }
            let t = unit(curve_jets(piece, b).d1);
            unit(along(q, t, -dot(q, t)))
        }
    }
}

/// The turn at a joint of a path, in radians, above which it is a corner (upstream smooth_runs).
pub const CORNER_TURN: f64 = 1e-3;

/// The way a piece runs at a parameter; where a Bézier piece's first two points coincide, the way it leaves them.
pub fn tangent_of(read: &Reads, piece: &SpacePiece, w: f64) -> Vec3 {
    let d1 = curve_jets(piece, w).d1;
    if len3(d1) > 1e-9 { unit(d1) } else { (read.tangent)(piece, w) }
}

/// The angle between two unit vectors, in radians.
pub fn turn_between(a: Vec3, b: Vec3) -> f64 {
    len3(cross(a, b)).atan2(dot(a, b))
}

/// A frame moved rigidly, with `at` to `to` and each vector as `by` takes it.
fn moved_frame(f: &Frame, at: Vec3, to: Vec3, by: impl Fn(Vec3) -> Vec3) -> Frame {
    Frame { origin: add(to, by(sub(f.origin, at))), x_dir: by(f.x_dir), y_dir: by(f.y_dir), normal: by(f.normal) }
}

/// A frame turned about `at` as the unit `a` turns to the unit `b` the shorter way: a section carried round a corner.
pub fn turned_frame(f: &Frame, at: Vec3, a: Vec3, b: Vec3) -> Frame {
    let k = cross(a, b);
    let s = len3(k);
    if s < 1e-12 { *f } else { moved_frame(f, at, at, |v| turned(v, scale(k, 1.0 / s), s.atan2(dot(a, b)))) }
}

/// The coordinate axis a direction is not along.
fn seed(t: Vec3) -> Vec3 {
    if t[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] }
}

/// The coordinates of `v` along three vectors.
fn parts(v: Vec3, e: &[Vec3; 3]) -> Vec3 {
    e.map(|x| dot(v, x))
}

/// A frame carried with the path from `a` to `b` along a piece, turning with it and not about it.
pub fn carried_frame(read: &Reads, piece: &SpacePiece, f: &Frame, a: f64, b: f64) -> Frame {
    let (from, to) = (curve_jets(piece, a).p, curve_jets(piece, b).p);
    match piece {
        SpacePiece::Line { .. } => moved_frame(f, from, to, |v| v),
        SpacePiece::Arc { .. } => moved_frame(f, from, to, |v| carried(piece, v, a, b)),
        SpacePiece::Bezier { .. } => {
            let t = tangent_of(read, piece, a);
            let r = unit(along(seed(t), t, -dot(seed(t), t)));
            let mut q = r;
            let steps = 64.0;
            for i in 0..64 {
                let i = f64::from(i);
                q = carried(piece, q, a + ((b - a) * i) / steps, a + ((b - a) * (i + 1.0)) / steps);
            }
            let u = tangent_of(read, piece, b);
            let (e, g) = ([t, r, cross(t, r)], [u, q, cross(u, q)]);
            moved_frame(f, from, to, |v| combine(g, parts(v, &e)))
        }
    }
}

/// The Bézier poles of a span's quintic, given by the jets at its ends, `h` wide.
fn quintic_net(a: &VecJet, b: &VecJet, h: f64) -> [Vec3; 6] {
    let (p1, p4) = (along(a[0], a[1], h / 5.0), along(b[0], b[1], -h / 5.0));
    let p2 = along(along(scale(p1, 2.0), a[0], -1.0), a[2], (h * h) / 20.0);
    let p3 = along(along(scale(p4, 2.0), b[0], -1.0), b[2], (h * h) / 20.0);
    [a[0], p1, p2, p3, p4, b[0]]
}

/// The value of such a span's quintic at `x` in 0 to 1 of its width.
fn quintic_at(a: &VecJet, b: &VecJet, h: f64, x: f64) -> Vec3 {
    let mut q = quintic_net(a, b, h);
    for left in (1..6).rev() {
        for i in 0..left {
            q[i] = along(scale(q[i], 1.0 - x), q[i + 1], x);
        }
    }
    q[0]
}

/// The motion of a section that keeps `orientation` along the path and turns `twist` degrees about it over its length, or
/// why there is none. `reach`: how far the section reaches from the path's start, for the motion's accuracy.
pub fn twist_motion(read: &Reads, pieces: &[SpacePiece], orientation: &SweepOrientation, twist: f64, reach: f64) -> Result<TwistMotion, String> {
    let (first, last) = (&pieces[0], &pieces[pieces.len() - 1]);
    if pieces.iter().any(|p| [0.0, 0.5, 1.0].iter().any(|w| !(len3(curve_jets(p, *w).d1) > 1e-9))) {
        return Err("the path stands still at a point, where it has no direction to twist about".into());
    }
    let total = pieces.iter().fold(0.0, |sum, p| sum + length_between(p, 0.0, 1.0));
    let angle = (twist * PI) / 180.0;
    let parallel = *orientation == SweepOrientation::Parallel;
    let d = if let SweepOrientation::Direction(d) = orientation { Some(unit(*d)) } else { None };
    let t0 = unit(curve_jets(first, 0.0).d1);
    let r0 = {
        let toward = d.unwrap_or(seed(t0));
        unit(along(toward, t0, -dot(toward, t0)))
    };
    let closed = len3(sub(curve_jets(last, 1.0).p, curve_jets(first, 0.0).p)) < JOINT_MM;
    let corner = |a: Vec3, b: Vec3, at: Vec3| -> Result<(), String> {
        let bend = turn_between(a, b);
        if parallel || bend * reach.most(1e-3) <= JOINT_MM {
            return Ok(());
        }
        let degrees = to_precision((bend * 180.0) / PI, 3);
        Err(format!(
            "a twist along a path with corners is not ported yet, and this path turns by {} deg at ({}): round the corner with an arc tangent to both sides, or keep the profile as drawn (orientation parallel)",
            degrees.parse().map_or(degrees, number),
            at.map(|x| rounded(x, 3)).join(", ")
        ))
    };
    let mut out = Vec::new();
    let (mut r, mut run, mut before): (Vec3, f64, Option<Vec3>) = (r0, 0.0, None);
    for piece in pieces {
        let (length, here) = (length_between(piece, 0.0, 1.0), curve_jets(piece, 0.0));
        let tangent = unit(here.d1);
        if let Some(before) = before {
            corner(before, tangent, here.p)?;
        }
        if !parallel {
            r = unit(along(r, tangent, -dot(r, tangent)));
        }
        let mut turn = angle.abs() * (length / total);
        if !parallel && !matches!(piece, SpacePiece::Line { .. }) {
            for i in 0..64 {
                turn += turn_between((read.tangent)(piece, f64::from(i) / 64.0), (read.tangent)(piece, f64::from(i + 1) / 64.0));
            }
        }
        let mut spans = ((turn / TAU) * SPANS_PER_TURN - 1e-9).ceil().most(MIN_SPANS);
        let made = loop {
            // Refused as well where a direction along the path is not a number.
            if spans.is_nan() || spans > MAX_SPANS {
                return Err("the path bends too sharply for the twist to follow it".into());
            }
            let made = piece_motion(piece, spans as usize, &Course { parallel, d, t0, angle, total }, r, run);
            if motion_error(&made.0, reach) <= MOTION_MM {
                break made;
            }
            spans *= 2.0;
        };
        out.push(made.0);
        r = made.1;
        run += length;
        before = Some(unit(curve_jets(piece, 1.0).d1));
    }
    if closed && let Some(before) = before {
        corner(before, t0, curve_jets(first, 0.0).p)?;
    }
    Ok(TwistMotion { pieces: out, start: (curve_jets(first, 0.0).p, [t0, r0, cross(t0, r0)]), closed })
}

/// What the motion along every piece shares: how the section is held, and `angle` radians of twist over a length `total`.
struct Course {
    parallel: bool,
    d: Option<Vec3>,
    t0: Vec3,
    angle: f64,
    total: f64,
}

/// The motion along a piece in so many spans, and the axis across the path where it ends. It starts with `r`, after a length
/// `run` of the path.
fn piece_motion(piece: &SpacePiece, spans: usize, course: &Course, r: Vec3, run: f64) -> (PieceMotion, Vec3) {
    let Course { parallel, d, t0, angle, total } = *course;
    let n = spans * STATIONS;
    let every = (n / 32).max(1);
    let (mut states, mut plain) = (Vec::with_capacity(n + 1), Vec::new());
    let (mut at, mut s) = (r, run);
    for i in 0..=n {
        let w = i as f64 / n as f64;
        let c = curve_jets(piece, w);
        if i > 0 {
            let from = (i - 1) as f64 / n as f64;
            s += length_between(piece, from, w);
            if !parallel {
                at = carried(piece, at, from, w);
            }
        }
        let (own, l, l1) = unit_jet([c.d1, c.d2, c.d3]);
        let t = if parallel { [t0, [0.0; 3], [0.0; 3]] } else { own };
        // How fast the frame turns about the path, beside the twist: only toward a direction.
        let (mut axis, mut spin, mut spin1) = (at, 0.0, 0.0);
        if let Some(d) = d {
            let k = parts(d, &t);
            let across = [
                along(d, t[0], -k[0]),
                scale(along(scale(t[1], k[0]), t[0], k[1]), -1.0),
                scale(along(along(scale(t[2], k[0]), t[1], 2.0 * k[1]), t[0], k[2]), -1.0),
            ];
            let (a, ..) = unit_jet(across);
            let b = cross(t[0], a[0]);
            axis = a[0];
            spin = dot(a[1], b);
            spin1 = dot(a[2], b) + dot(a[1], add(cross(t[1], a[0]), cross(t[0], a[1])));
        }
        let b = cross(t[0], axis);
        let (theta, w1, w2) = ((angle * s) / total, (angle * l) / total + spin, (angle * l1) / total + spin1);
        let (e1, e2) = (along(scale(axis, theta.cos()), b, theta.sin()), along(scale(axis, -theta.sin()), b, theta.cos()));
        let (d1, d2) = (along(scale(t[0], -dot(e1, t[1])), e2, w1), along(scale(t[0], -dot(e2, t[1])), e1, -w1));
        let second = |e: Vec3, de: Vec3, other: Vec3, dother: Vec3, sign: f64| {
            along(along(along(scale(t[0], -(dot(de, t[1]) + dot(e, t[2]))), t[1], -dot(e, t[1])), other, sign * w2), dother, sign * w1)
        };
        states.push(State { p: [c.p, c.d1, c.d2], e: [t, [e1, d1, second(e1, d1, e2, d2, 1.0)], [e2, d2, second(e2, d2, e1, d1, -1.0)]] });
        if i % every == 0 || i == n {
            plain.push((c.p, [t[0], axis, b]));
        }
    }
    (PieceMotion { spans, states, plain }, at)
}

/// The furthest a motion's B-spline is from it at the stations between the knots, for a point `reach` off the path.
fn motion_error(m: &PieceMotion, reach: f64) -> f64 {
    let mut worst: f64 = 0.0;
    let h = 1.0 / m.spans as f64;
    for k in 0..m.spans {
        let (a, b) = (&m.states[k * STATIONS], &m.states[(k + 1) * STATIONS]);
        for i in 1..STATIONS {
            let s = &m.states[k * STATIONS + i];
            let off = |x: &VecJet, y: &VecJet, z: Vec3| len3(sub(quintic_at(x, y, h, i as f64 / STATIONS as f64), z));
            worst = worst.most(
                off(&a.p, &b.p, s.p[0]) + reach * (off(&a.e[0], &b.e[0], s.e[0][0]) + off(&a.e[1], &b.e[1], s.e[1][0]) + off(&a.e[2], &b.e[2], s.e[2][0])),
            );
        }
    }
    worst
}

/// The plane of a section, seen from the frame of the motion's start.
#[derive(Clone, Copy, Debug)]
struct Place {
    frame: Frame,
    start: (Vec3, [Vec3; 3]),
}

impl Place {
    fn new(m: &TwistMotion, frame: &Frame) -> Self {
        Self { frame: *frame, start: m.start }
    }
    /// A point of the plane in the start's frame (toStart).
    fn of(&self, p: Vec2) -> Vec3 {
        parts(sub(in_plane(&self.frame, p), self.start.0), &self.start.1)
    }
    /// The plane's normal in the start's frame, on the side the path leaves to (sectionNormal).
    fn normal(&self) -> Vec3 {
        let n = unit(self.frame.normal);
        let e = &self.start.1;
        let k = if dot(n, e[0]) < 0.0 { -1.0 } else { 1.0 };
        e.map(|e| k * dot(n, e))
    }
}

/// A point of a frame's plane in space.
pub(crate) fn in_plane(f: &Frame, p: Vec2) -> Vec3 {
    along(along(f.origin, f.x_dir, p[0]), f.y_dir, p[1])
}

fn carry(s: &State, c: Vec3) -> Vec3 {
    add(s.p[0], combine([s.e[0][0], s.e[1][0], s.e[2][0]], c))
}
fn speed_at(s: &State, c: Vec3) -> Vec3 {
    add(s.p[1], combine([s.e[0][1], s.e[1][1], s.e[2][1]], c))
}
fn normal_at(s: &State, n: Vec3) -> Vec3 {
    combine([s.e[0][0], s.e[1][0], s.e[2][0]], n)
}

/// The area of a loop and the area times its centroid, from its curves (the polygons of n and 2n chords, extrapolated).
fn area_of(curves: &[SectionCurve]) -> (f64, Vec2) {
    let by = |n: usize| -> [f64; 3] {
        let mut points = Vec::new();
        for c in curves {
            let n = if c.degree == 1 { 1 } else { n };
            points.extend((0..c.spans()).flat_map(|span| (0..n).map(move |i| c.at(span, i as f64 / n as f64))));
        }
        let o = points[0];
        let [mut a, mut mx, mut my] = [0.0; 3];
        for w in points[1..].windows(2) {
            let (u, v) = ([w[0][0] - o[0], w[0][1] - o[1]], [w[1][0] - o[0], w[1][1] - o[1]]);
            let k = (u[0] * v[1] - u[1] * v[0]) / 2.0;
            a += k;
            mx += (k * (u[0] + v[0])) / 3.0;
            my += (k * (u[1] + v[1])) / 3.0;
        }
        [a, mx + a * o[0], my + a * o[1]]
    };
    let (one, two) = (by(32), by(64));
    let [a, x, y] = std::array::from_fn(|i| (4.0 * two[i] - one[i]) / 3.0);
    (a, [x, y])
}

/// How far a section reaches from a point, by its curves' poles.
pub fn section_reach<'a>(loops: impl IntoIterator<Item = &'a ProfileLoop>, frame: &Frame, from: Vec3) -> f64 {
    let poles = loops.into_iter().flat_map(section_curves).flat_map(|c| c.poles);
    poles.fold(0.0, |most, p| most.most(len3(sub(in_plane(frame, p), from))))
}

/// One loop of the section on `frame`, carried along the path, or why it sweeps no solid.
pub fn twisted_loop(m: &TwistMotion, frame: &Frame, section: &ProfileLoop) -> Result<TwistedLoop, String> {
    let curves = section_curves(section);
    let place = Place::new(m, frame);
    let mut walls = Vec::new();
    for piece in &m.pieces {
        let n = piece.spans;
        let knots: Vec<f64> = (0..=n).map(|i| i as f64 / n as f64).collect();
        let vectors = |of: fn(&State) -> &VecJet| -> Vec<Vec3> {
            let axis = |k: usize| {
                let jets: Vec<Jet> = (0..=n).map(|i| of(&piece.states[i * STATIONS]).map(|v| v[k])).collect();
                quintic_poles(&knots, &jets)
            };
            let (x, y, z) = (axis(0), axis(1), axis(2));
            (0..x.len()).map(|i| [x[i], y[i], z[i]]).collect()
        };
        let (p, e) = (vectors(|s| &s.p), [vectors(|s| &s.e[0]), vectors(|s| &s.e[1]), vectors(|s| &s.e[2])]);
        let motion = Along::quintic(knots);
        for curve in &curves {
            let row = |q: &Vec2| {
                let c = place.of(*q);
                p.iter().enumerate().map(|(j, v)| add(*v, combine([e[0][j], e[1][j], e[2][j]], c))).collect()
            };
            let center = plain_center(piece, &points_along(curve).into_iter().map(|q| place.of(q)).collect::<Vec<_>>());
            walls.push(TwistWall { poles: curve.poles.iter().map(row).collect(), curve: curve.clone(), motion: motion.clone(), center });
        }
    }
    let (area, moment) = area_of(&curves);
    let (centroid, normal) = (place.of([moment[0] / area, moment[1] / area]), place.normal());
    // ∫ over the section of how fast it leaves its own plane: the speed is affine over it, so the area times the centroid's.
    let mut volume = 0.0;
    for piece in &m.pieces {
        let n = piece.states.len() - 1;
        for (i, s) in piece.states.iter().enumerate() {
            let weight = if i == 0 || i == n {
                1.0
            } else if i % 2 == 1 {
                4.0
            } else {
                2.0
            };
            volume += (weight * dot(normal_at(s, normal), speed_at(s, centroid))) / (3.0 * n as f64);
        }
    }
    let ends = [m.pieces[0].states[0], m.pieces[m.pieces.len() - 1].states[m.pieces[m.pieces.len() - 1].states.len() - 1]];
    let made = TwistedLoop { walls, volume: area.abs() * volume, place, ends };
    if m.closed && !closes(&curves, |p| made.at(p, End::Start), |p| made.at(p, End::End)) {
        return Err("a sweep along a closed path must return to its starting profile, side for side; adjust the twist, and draw the sides that meet with the same pieces".into());
    }
    Ok(made)
}

/// Points along a section curve, its ends among them.
fn points_along(c: &SectionCurve) -> Vec<Vec2> {
    let spans = c.spans();
    let n = 16_usize.div_ceil(spans).max(1);
    let at = |i: usize| {
        let span = (i / n).min(spans - 1);
        c.at(span, i as f64 / n as f64 - span as f64)
    };
    (0..=spans * n).map(at).collect()
}

/// The centroid of the wall `points` leave along a piece without the twist, summed over small quadrangles.
fn plain_center(piece: &PieceMotion, points: &[Vec3]) -> Vec3 {
    let rows: Vec<Vec<Vec3>> = piece.plain.iter().map(|(p, e)| points.iter().map(|c| add(*p, combine(*e, *c))).collect()).collect();
    let (mut sum, mut area) = ([0.0; 3], 0.0);
    for w in rows.windows(2) {
        for j in 0..points.len() - 1 {
            let (a, b, c, d) = (w[0][j], w[0][j + 1], w[1][j + 1], w[1][j]);
            let part = len3(cross(sub(c, a), sub(d, b)));
            sum = along(sum, add(add(a, b), add(c, d)), part / 4.0);
            area += part;
        }
    }
    if area > 0.0 { scale(sum, 1.0 / area) } else { rows[0][0] }
}

/// Whether, round a closed path, the last section lands on the first (upstream closing_offset), whichever of its curves
/// meets which.
fn closes(curves: &[SectionCurve], first: impl Fn(Vec2) -> Vec3, last: impl Fn(Vec2) -> Vec3) -> bool {
    let weight = |c: &SectionCurve, i: usize| c.weights.as_ref().map_or(1.0, |w| w[i]);
    let same = |a: &SectionCurve, b: &SectionCurve| {
        a.poles.len() == b.poles.len()
            && (0..a.poles.len()).all(|i| len3(sub(last(a.poles[i]), first(b.poles[i]))) <= JOINT_MM && (weight(a, i) - weight(b, i)).abs() <= 1e-9)
    };
    let n = curves.len();
    (0..n).any(|k| curves.iter().enumerate().all(|(i, c)| same(c, &curves[(i + k) % n])))
}

/// The convex hull of points in a plane.
fn hull(points: &[Vec2]) -> Vec<Vec2> {
    let mut p = points.to_vec();
    // -0 and 0 are one place: adding 0 makes them one number.
    p.sort_by(|a, b| (a[0] + 0.0).total_cmp(&(b[0] + 0.0)).then((a[1] + 0.0).total_cmp(&(b[1] + 0.0))));
    let half = |from: &mut dyn Iterator<Item = &Vec2>| {
        let mut out: Vec<Vec2> = Vec::new();
        for q in from {
            while let [.., a, b] = out[..] {
                if (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 0.0 {
                    out.pop();
                } else {
                    break;
                }
            }
            out.push(*q);
        }
        out.pop();
        out
    };
    let mut all = half(&mut p.iter());
    all.extend(half(&mut p.iter().rev()));
    all
}

/// The hull of a section, in few corners and with no part of the section outside it.
fn outer_hull(section: &ProfileLoop) -> Vec<Vec2> {
    let outline: Vec<Vec<Vec2>> = section_curves(section).iter().map(|c| section_polygon(std::slice::from_ref(c))).collect();
    let all = hull(&outline.concat());
    let n = all.len();
    let away = |p: Vec2, a: Vec2, b: Vec2| {
        let l = hypot(&[b[0] - a[0], b[1] - a[1]]);
        if l > 0.0 { ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])).abs() / l } else { 0.0 }
    };
    // Sharp corners stay; of the others as many as make 256, and the hull is widened by what the rest reach past it.
    let step = n.div_ceil(256).max(1);
    let sharp = |i: usize| {
        let (a, p, b) = (all[(i + n - 1) % n], all[i], all[(i + 1) % n]);
        let (x, y) = ([p[0] - a[0], p[1] - a[1]], [b[0] - p[0], b[1] - p[1]]);
        (x[0] * y[1] - x[1] * y[0]).atan2(x[0] * y[0] + x[1] * y[1]) > TAU / 128.0
    };
    let kept: Vec<usize> = (0..n).filter(|i| i % step == 0 || sharp(*i)).collect();
    let mut missed: f64 = 0.0;
    for (k, from) in kept.iter().enumerate() {
        let to = kept.get(k + 1).copied().unwrap_or(n);
        for i in from + 1..to {
            missed = missed.most(away(all[i], all[*from], all[to % n]));
        }
    }
    // A curve bulges past the chord between two points along it a quarter as far as past the chord over both.
    let bulge = outline.iter().flat_map(|c| c.windows(3)).fold(0.0, |most: f64, w| most.most(away(w[1], w[0], w[2]))) / 4.0;
    widened(&kept.iter().map(|i| all[*i]).collect::<Vec<_>>(), missed + if bulge > 1e-12 { 1.1 * bulge } else { 0.0 })
}

/// What the i-th pole of a quintic and the j-th of a quartic add to the (i + j)-th of their product.
fn product(i: usize, j: usize) -> f64 {
    let choose = |n: usize, k: usize| (0..k).fold(1.0, |c, i| (c * (n - i) as f64) / (i + 1) as f64);
    (choose(5, i) * choose(4, j)) / choose(9, i + j)
}

/// Whether every one of `corners` leaves the section's plane all along a span: its speed along the section's normal is a
/// polynomial, which is positive where all its Bézier coefficients are, halved until they tell.
fn leaves_its_plane(a: &State, b: &State, h: f64, normal: Vec3, corners: &[Vec3]) -> bool {
    let nets = [quintic_net(&a.p, &b.p, h), quintic_net(&a.e[0], &b.e[0], h), quintic_net(&a.e[1], &b.e[1], h), quintic_net(&a.e[2], &b.e[2], h)];
    let n: [Vec3; 6] = std::array::from_fn(|i| combine([nets[1][i], nets[2][i], nets[3][i]], normal));
    // A corner's speed is the path's and so much of each axis's, and so is its part along the normal.
    let along = nets.map(|net| {
        let mut out = [0.0; 10];
        for j in 0..5 {
            let d = scale(sub(net[j + 1], net[j]), 5.0 / h);
            for i in 0..6 {
                out[i + j] += product(i, j) * dot(n[i], d);
            }
        }
        out
    });
    let slow = 1e-9 * len3(a.p[1]).most(len3(b.p[1]));
    fn positive(c: [f64; 10], slow: f64, depth: usize) -> bool {
        if !(c[0] > slow && c[9] > slow) {
            return false;
        }
        if c.iter().all(|x| *x > 0.0) {
            return true;
        }
        if depth == 0 {
            return false;
        }
        let (mut low, mut high, mut q) = ([0.0; 10], [0.0; 10], c);
        for k in 0..10 {
            (low[k], high[9 - k]) = (q[0], q[9 - k]);
            for i in 0..9 - k {
                q[i] = (q[i] + q[i + 1]) / 2.0;
            }
        }
        positive(low, slow, depth - 1) && positive(high, slow, depth - 1)
    }
    corners.iter().all(|c| positive(std::array::from_fn(|i| along[0][i] + c[0] * along[1][i] + c[1] * along[2][i] + c[2] * along[3][i]), slow, 12))
}

/// A hull (counter-clockwise) with every side moved out by `by`.
fn widened(points: &[Vec2], by: f64) -> Vec<Vec2> {
    if !(by > 0.0) || points.len() < 3 {
        return points.to_vec();
    }
    let n = points.len();
    let out = |i: usize| {
        let (p, q) = (points[i], points[(i + 1) % n]);
        let l = hypot(&[q[0] - p[0], q[1] - p[1]]);
        [(q[1] - p[1]) / l, -(q[0] - p[0]) / l]
    };
    let moved = |(i, p): (usize, &Vec2)| {
        let (a, b) = (out((i + n - 1) % n), out(i));
        let k = by / (1.0 + a[0] * b[0] + a[1] * b[1]).most(0.1);
        [p[0] + k * (a[0] + b[0]), p[1] + k * (a[1] + b[1])]
    };
    points.iter().enumerate().map(moved).collect()
}

/// The corners of a polygon of at most 16 sides round a hull, at most a fiftieth wider than it.
fn round_hull(points: &[Vec2]) -> Vec<Vec2> {
    const N: usize = 16;
    let angle = |i: usize| (i as f64 * TAU) / N as f64;
    let reach: [f64; N] = std::array::from_fn(|i| {
        let (c, s) = (angle(i).cos(), angle(i).sin());
        points.iter().fold(f64::NEG_INFINITY, |most, p| most.most(p[0] * c + p[1] * s))
    });
    let side = TAU / N as f64;
    let corner = |i: usize| {
        // Where the sides at the angles a and a + 2π/n meet.
        let (a, h) = (angle(i), reach[i]);
        let k = (reach[(i + 1) % N] - h * side.cos()) / side.sin();
        [h * a.cos() - k * a.sin(), h * a.sin() + k * a.cos()]
    };
    (0..N).map(corner).collect()
}

/// The section as the search for a crossing sees it at one place, each part worked out when it is first asked for: the
/// corners of its hull, which way each moves, and the corners of a coarse outline round it.
struct Slice {
    normal: Vec3,
    p: Vec3,
    e: [Vec3; 3],
    /// Where on the motion: the states at both ends of the span, how wide it is, and the place from 0 to 1 in it.
    span: (State, State, f64, f64),
    at: OnceCell<Vec<Vec3>>,
    speed: OnceCell<Vec<Vec3>>,
    round: Vec<Vec3>,
}

/// The search for two stretches of a sweep that touch. Places run from 0 to the number of pieces, one a piece; past the end
/// of a closed path they run on from its start.
struct Search<'a> {
    m: &'a TwistMotion,
    normal: Vec3,
    corners: Vec<Vec3>,
    coarse: Vec<Vec3>,
    slices: RefCell<HashMap<u64, Rc<Slice>>>,
    spreads: RefCell<HashMap<[u64; 2], f64>>,
    pairs: usize,
}

impl Search<'_> {
    fn total(&self) -> f64 {
        self.m.pieces.len() as f64
    }

    fn slice(&self, x: f64) -> Rc<Slice> {
        let total = self.total();
        let w = if x > total { x - total } else { x };
        if let Some(seen) = self.slices.borrow().get(&w.to_bits()) {
            return seen.clone();
        }
        let k = (total - 1.0).least(w.floor());
        let piece = &self.m.pieces[k as usize];
        let f = (w - k) * piece.spans as f64;
        let i = (piece.spans - 1).min(f as usize);
        let (a, b, h, u) = (piece.states[i * STATIONS], piece.states[(i + 1) * STATIONS], 1.0 / piece.spans as f64, f - i as f64);
        let p = quintic_at(&a.p, &b.p, h, u);
        let e = std::array::from_fn(|j| quintic_at(&a.e[j], &b.e[j], h, u));
        let made = Rc::new(Slice {
            normal: unit(combine(e, self.normal)),
            p,
            e,
            span: (a, b, h, u),
            at: OnceCell::new(),
            speed: OnceCell::new(),
            round: self.coarse.iter().map(|c| add(p, combine(e, *c))).collect(),
        });
        self.slices.borrow_mut().insert(w.to_bits(), made.clone());
        made
    }

    fn at<'s>(&self, s: &'s Slice) -> &'s [Vec3] {
        s.at.get_or_init(|| self.corners.iter().map(|c| add(s.p, combine(s.e, *c))).collect())
    }

    fn speed<'s>(&self, s: &'s Slice) -> &'s [Vec3] {
        s.speed.get_or_init(|| {
            let (a, b, h, u) = &s.span;
            let e = 1e-4;
            let (lo, hi) = ((u - e).most(0.0), (u + e).least(1.0));
            let rate = |a: &VecJet, b: &VecJet| scale(sub(quintic_at(a, b, *h, hi), quintic_at(a, b, *h, lo)), 1.0 / ((hi - lo) * h));
            let (dp, de) = (rate(&a.p, &b.p), std::array::from_fn(|j| rate(&a.e[j], &b.e[j])));
            self.corners.iter().map(|c| unit(add(dp, combine(de, *c)))).collect()
        })
    }

    fn inside(&self, a: f64, b: f64) -> Vec<Rc<Slice>> {
        let n = ((b - a) * 8.0).ceil().max(4.0) as usize;
        (0..=n).map(|i| self.slice(if i == n { b } else { a + ((b - a) * i as f64) / n as f64 })).collect()
    }

    /// The sections at every station of the motion between `a` and `b`: it was made fine enough to follow the path there, so
    /// a bend that lies between the few of `inside` shows at these.
    fn stations(&self, a: f64, b: f64) -> Vec<Rc<Slice>> {
        let mut out = Vec::new();
        let mut k = a.floor();
        while k < b {
            let at = if k >= self.total() { k - self.total() } else { k };
            let n = (self.m.pieces[at as usize].spans * STATIONS) as f64;
            let last = ((b - k) * n).floor().least(n);
            let mut i = ((a - k) * n).ceil().most(0.0);
            while i <= last {
                out.push(self.slice(k + i / n));
                i += 1.0;
            }
            k += 1.0;
        }
        out
    }

    /// Whether every section from `a` to `b` lies ahead of those before it.
    fn ahead(&self, a: f64, b: f64) -> bool {
        self.in_order(&self.inside(a, b), a, b) && self.in_order(&self.stations(a, b), a, b)
    }
    fn in_order(&self, all: &[Rc<Slice>], a: f64, b: f64) -> bool {
        let mid = self.slice((a + b) / 2.0).normal;
        let tilt = all.iter().fold(0.0, |most: f64, s| most.most(dot(s.normal, mid).least(1.0).acos()));
        if !(tilt < PI / 3.0) {
            return false;
        }
        // A little more than the tilt seen, for the sections between those looked at.
        let least = (1.5 * tilt).sin() + 1e-12;
        all.iter().all(|s| self.speed(s).iter().all(|v| dot(*v, mid) > least))
    }

    /// How far the sections from `a` to `b` are from the middle one, at the most: by the coarse outline, since no point of a
    /// section moves further than the furthest corner of an outline round it.
    fn spread(&self, a: f64, b: f64) -> f64 {
        let key = [a.to_bits(), b.to_bits()];
        if let Some(seen) = self.spreads.borrow().get(&key) {
            return *seen;
        }
        let mid = self.slice((a + b) / 2.0);
        let all = self.inside(a, b).into_iter().chain(self.stations(a, b));
        let far = all.fold(0.0, |far: f64, s| s.round.iter().zip(&mid.round).fold(far, |f, (q, m)| f.most(len3(sub(*q, *m)))));
        let most = 1.1 * far;
        self.spreads.borrow_mut().insert(key, most);
        most
    }

    /// Whether the stretches from `a` to `b` and from `c` to `d` are clear of each other.
    fn pair(&mut self, a: f64, b: f64, c: f64, d: f64) -> bool {
        if self.ahead(a, d) || (self.m.closed && self.ahead(c, self.total() + b)) {
            return true;
        }
        let (near, far) = (self.spread(a, b), self.spread(c, d));
        let (one, other) = (self.slice((a + b) / 2.0), self.slice((c + d) / 2.0));
        if apart(self.at(&one), self.at(&other), near + far) {
            return true;
        }
        if near + far < CLEAR_MM {
            return false;
        }
        self.pairs += 1;
        if self.pairs > MAX_PAIRS {
            return false;
        }
        if near >= far {
            let x = (a + b) / 2.0;
            return self.pair(a, x, c, d) && self.pair(x, b, c, d);
        }
        let x = (c + d) / 2.0;
        self.pair(a, b, c, x) && self.pair(a, b, x, d)
    }

    /// Whether the stretch from `a` to `b` is clear of itself.
    fn alone(&mut self, a: f64, b: f64) -> bool {
        if self.ahead(a, b) {
            return true;
        }
        if self.spread(a, b) < CLEAR_MM {
            return false;
        }
        let x = (a + b) / 2.0;
        self.alone(a, x) && self.alone(x, b) && self.pair(a, x, x, b)
    }
}

/// Why the sweep of `outer` crosses itself, or none. The section must leave its own plane everywhere on it all the way (a
/// path that bends tighter than the section reaches folds it), and no two stretches of the sweep may touch: a stretch is
/// clear of itself while every point of it moves ahead of all the sections before it, and two stretches are clear of each
/// other when the hulls of their middle sections are further apart than the sections of each move from its middle.
pub fn twist_crosses(m: &TwistMotion, frame: &Frame, outer: &ProfileLoop) -> Option<&'static str> {
    let around = outer_hull(outer);
    let place = Place::new(m, frame);
    let placed = |points: &[Vec2]| points.iter().map(|p| place.of(*p)).collect::<Vec<_>>();
    let (corners, coarse, normal) = (placed(&around), placed(&round_hull(&around)), place.normal());
    for piece in &m.pieces {
        for k in 0..piece.spans {
            if !leaves_its_plane(&piece.states[k * STATIONS], &piece.states[(k + 1) * STATIONS], 1.0 / piece.spans as f64, normal, &corners) {
                return Some(
                    "the sweep crosses itself: the path bends, or the twist turns, more tightly than the profile reaches from the path; use a smaller profile, a gentler bend or less twist",
                );
            }
        }
    }
    let mut search = Search { m, normal, corners, coarse, slices: RefCell::default(), spreads: RefCell::default(), pairs: 0 };
    if search.alone(0.0, search.total()) {
        return None;
    }
    Some(if search.pairs > MAX_PAIRS {
        "the sweep passes so close to itself that the kernel cannot tell in reasonable time whether it touches; use a smaller profile or a path that keeps further from itself"
    } else {
        "the sweep crosses itself: two stretches of it run into or touch each other; use a smaller profile, less twist or a path that keeps clear of itself"
    })
}

/// Whether the hulls of two sets of points are more than `gap` apart (Gilbert's distance algorithm; false when it does not
/// settle it, so the caller looks closer).
pub fn apart(a: &[Vec3], b: &[Vec3], gap: f64) -> bool {
    // The first of equals.
    let furthest = |of: &[Vec3], way: Vec3| of.iter().copied().reduce(|best, q| if dot(q, way) > dot(best, way) { q } else { best }).unwrap_or_default();
    let mut z = sub(b[0], a[0]);
    for _ in 0..40 {
        let l = len3(z);
        if l <= gap {
            return false;
        }
        let u = scale(z, 1.0 / l);
        let p = sub(furthest(b, scale(u, -1.0)), furthest(a, u));
        if dot(p, u) > gap {
            return true;
        }
        let d = sub(p, z);
        let dd = dot(d, d);
        if !(dd > 0.0) {
            return false;
        }
        z = along(z, d, (-dot(z, d) / dd).clamp(0.0, 1.0));
    }
    false
}

/// Whether a loop is one circle about the path's direction where it starts: a twist turns it onto itself.
pub fn turns_onto_itself(pieces: &[SpacePiece], frame: &Frame, section: &ProfileLoop) -> bool {
    let [ProfileSegment::Circle { center, r, .. }] = &section.segments[..] else { return false };
    let at = curve_jets(&pieces[0], 0.0);
    let t = unit(at.d1);
    let c = sub(in_plane(frame, *center), at.p);
    len3(cross(c, t)) <= 1e-9 * (1.0 + r) && len3(cross(unit(frame.normal), t)) < 1e-6
}

/// The section's frame where the sweep starts, or why there is none. A profile drawn part-way along the path is the section
/// there as the plain sweep carries it, so it is taken back along the path untwisted, and the twist runs from the path's
/// start (upstream at_path_start). `centre`: the middle of the profile, which picks between the places the path crosses its
/// plane.
pub fn at_path_start(read: &Reads, pieces: &[SpacePiece], orientation: &SweepOrientation, frame: &Frame, centre: Vec3) -> Result<Frame, String> {
    let n = unit(frame.normal);
    let height = |q: Vec3| dot(sub(q, frame.origin), n);
    let total = pieces.iter().fold(0.0, |s, p| s + length_between(p, 0.0, 1.0));
    if height(curve_jets(&pieces[0], 0.0).p).abs() <= (total * 1e-9).most(1e-9) {
        return Ok(*frame);
    }
    let point = |k: usize, w: f64| curve_jets(&pieces[k], w).p;
    let away = |k: usize, w: f64| len3(sub(point(k, w), centre));
    // Each a piece, the place on it and how far that is.
    let (mut best, mut nearest): (Option<(usize, f64, f64)>, _) = (None, (0, 0.0, f64::INFINITY));
    for k in 0..pieces.len() {
        for i in 0..32 {
            let (mut lo, mut hi) = (f64::from(i) / 32.0, f64::from(i + 1) / 32.0);
            let (a, b) = (height(point(k, lo)), height(point(k, hi)));
            for w in [lo, hi] {
                let far = away(k, w);
                if far < nearest.2 {
                    nearest = (k, w, far);
                }
            }
            if a * b > 0.0 || (a == 0.0 && i > 0) {
                continue;
            }
            for _ in 0..60 {
                let mid = (lo + hi) / 2.0;
                if (height(point(k, mid)) < 0.0) == (a < b) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            let w = (lo + hi) / 2.0;
            let far = away(k, w);
            if best.is_none_or(|b| far < b.2) {
                best = Some((k, w, far));
            }
        }
    }
    let (at, w) = if let Some((k, w, _)) = best {
        (k, w)
    } else {
        // No crossing: the point of the path nearest the profile.
        let (k, w, _) = nearest;
        let (mut lo, mut hi) = ((w - 1.0 / 32.0).most(0.0), (w + 1.0 / 32.0).least(1.0));
        for _ in 0..60 {
            let (a, b) = (lo + (hi - lo) / 3.0, hi - (hi - lo) / 3.0);
            if away(k, a) < away(k, b) {
                hi = b;
            } else {
                lo = a;
            }
        }
        (k, (lo + hi) / 2.0)
    };
    // The untwisted frame along the path up to there.
    let cut = &pieces[..=at];
    let tangent = |p: &SpacePiece, w: f64| tangent_of(read, p, w);
    if *orientation == SweepOrientation::Perpendicular && cut.windows(2).any(|p| turn_between(tangent(&p[0], 1.0), tangent(&p[1], 0.0)) > CORNER_TURN) {
        // Round corners a section turns as the path does.
        let mut f = *frame;
        for (i, p) in cut.iter().enumerate().rev() {
            f = carried_frame(read, p, &f, if i == at { w } else { 1.0 }, 0.0);
            if i > 0 {
                f = turned_frame(&f, (read.start)(p), tangent(p, 0.0), tangent(&cut[i - 1], 1.0));
            }
        }
        return Ok(f);
    }
    let plain = twist_motion(read, cut, orientation, 0.0, 0.0)?;
    let (piece, start) = (&cut[at], plain.start);
    let there = curve_jets(piece, w);
    let t = if *orientation == SweepOrientation::Parallel { start.1[0] } else { unit(there.d1) };
    let r = match orientation {
        SweepOrientation::Parallel => start.1[1],
        SweepOrientation::Direction(d) => {
            let d = unit(*d);
            unit(along(d, t, -dot(d, t)))
        }
        SweepOrientation::Perpendicular => {
            let from = plain.pieces[at].states[0].e[1][0];
            (0..64).map(f64::from).fold(from, |r, i| carried(piece, r, (w * i) / 64.0, (w * (i + 1.0)) / 64.0))
        }
    };
    let e = [t, r, cross(t, r)];
    let back = |v: Vec3| combine(start.1, parts(v, &e));
    Ok(Frame { origin: add(start.0, back(sub(frame.origin, there.p))), x_dir: back(frame.x_dir), y_dir: back(frame.y_dir), normal: back(frame.normal) })
}

/// The middle of a loop's area, in space.
pub fn centre_of(section: &ProfileLoop, frame: &Frame) -> Vec3 {
    let (area, moment) = area_of(&section_curves(section));
    in_plane(frame, [moment[0] / area, moment[1] / area])
}

/// A loop's outline as points: enough on a curve to miss less than a thousandth of its size.
pub fn outline_points(section: &ProfileLoop) -> Vec<Vec2> {
    let one = |c: &SectionCurve| {
        let all = section_polygon(std::slice::from_ref(c));
        let step = (all.len() / 48).max(1);
        all.into_iter().step_by(step)
    };
    section_curves(section).iter().flat_map(one).collect()
}

/// Whether a path comes within `near` of itself after turning by a right angle or more on the way: a sweep that no bend
/// folds meets itself nowhere else. Read at places along the path, the way between two of them counted as near.
fn comes_back(pieces: &[SpacePiece], near: f64) -> bool {
    struct Spot {
        p: Vec3,
        step: f64,
        turned: f64,
    }
    let mut at: Vec<Spot> = Vec::new();
    let (mut turning, mut before) = (0.0, None);
    for piece in pieces {
        let n = if matches!(piece, SpacePiece::Line { .. }) { 1 } else { 16 };
        for i in 0..=n {
            let Jets { p, d1, .. } = curve_jets(piece, f64::from(i) / f64::from(n));
            let t = unit(d1);
            if let Some(before) = before {
                turning += turn_between(before, t);
            }
            // The arc between two places is a little longer than its chord.
            let step = at.last().map_or(0.0, |from| 1.1 * len3(sub(p, from.p)));
            at.push(Spot { p, step, turned: turning });
            before = Some(t);
        }
    }
    let meet = |a: &Spot, b: &Spot| b.turned - a.turned > PI / 2.0 - 0.2 && len3(sub(a.p, b.p)) <= near + a.step + b.step;
    at.iter().enumerate().any(|(i, a)| at[i + 1..].iter().any(|b| meet(a, b)))
}

/// The most sections `runs_into_itself` looks for in the rest of the sweep.
const MEETING_SECTIONS: usize = 256;

/// Whether a sweep runs into itself: a point on the outline of one of its sections lies inside another section, by more than
/// a hundredth of the section's reach, so the place is swept twice (upstream sweep_clearance.rs, which looks at the end
/// sections of a path that comes back). Only an overlap found says so: parts that touch decide nothing, nor does a path with
/// corners, whose runs are asked about one by one (`mitred_path`).
pub fn runs_into_itself(read: &Reads, pieces: &[SpacePiece], orientation: &SweepOrientation, frame: &Frame, loops: &[&ProfileLoop]) -> bool {
    if *orientation == SweepOrientation::Parallel || matches!(pieces, [SpacePiece::Line { .. }]) {
        return false;
    }
    let Ok(start) = at_path_start(read, pieces, orientation, frame, centre_of(loops[0], frame)) else { return false };
    let reach = section_reach(loops.iter().copied(), &start, (read.start)(&pieces[0]));
    if !comes_back(pieces, 2.0 * reach) {
        return false;
    }
    let Ok(m) = twist_motion(read, pieces, orientation, 0.0, reach) else { return false };
    let place = Place::new(&m, &start);
    let outlines: Vec<Vec<Vec2>> = loops.iter().map(|l| outline_points(l)).collect();
    let points: Vec<Vec3> = outlines.iter().flatten().map(|q| place.of(*q)).collect();
    let normal = place.normal();
    // Long straight pieces have few stations: the way from one to the next counts as reach.
    let states: Vec<&State> = m.pieces.iter().enumerate().flat_map(|(i, p)| p.states.iter().skip(usize::from(i > 0))).collect();
    let steps: Vec<f64> = (0..states.len()).map(|i| if i > 0 { len3(sub(states[i].p[0], states[i - 1].p[0])) } else { 0.0 }).collect();
    let normals: Vec<Vec3> = states.iter().map(|s| normal_at(s, normal)).collect();
    let margin = CLEAR_MM.most(0.01 * reach);
    // Where a point of the world lies in the section at a station, in the section's own sketch.
    let in_section = |s: &State, w: Vec3| -> Vec2 {
        let d = sub(w, s.p[0]);
        let at = sub(add(m.start.0, combine(m.start.1, s.e.map(|e| dot(d, e[0])))), start.origin);
        [dot(at, start.x_dir), dot(at, start.y_dir)]
    };
    let off = |q: Vec2, a: Vec2, b: Vec2| {
        let (x, y) = (b[0] - a[0], b[1] - a[1]);
        let l = x * x + y * y;
        let u = if l > 0.0 { (((q[0] - a[0]) * x + (q[1] - a[1]) * y) / l).clamp(0.0, 1.0) } else { 0.0 };
        hypot(&[q[0] - a[0] - u * x, q[1] - a[1] - u * y])
    };
    let within = |q: Vec2| {
        inside_polygon(q, &outlines[0])
            && !outlines[1..].iter().any(|h| inside_polygon(q, h))
            && outlines.iter().all(|o| o.iter().enumerate().all(|(i, a)| off(q, *a, o[(i + 1) % o.len()]) > margin))
    };
    let every = states.len().div_ceil(MEETING_SECTIONS).max(1);
    for here in states.iter().enumerate().filter(|(k, _)| k % every == 0 || *k == states.len() - 1).map(|(_, s)| s) {
        let world: Vec<Vec3> = points.iter().map(|c| carry(here, *c)).collect();
        for i in 1..states.len() {
            if len3(sub(states[i].p[0], here.p[0])) > 2.0 * reach + steps[i] {
                continue;
            }
            let (a, b) = (states[i - 1], states[i]);
            for w in &world {
                let f = dot(sub(*w, a.p[0]), normals[i - 1]) - dot(points[0], normal);
                let g = dot(sub(*w, b.p[0]), normals[i]) - dot(points[0], normal);
                if f == g || f * g > 0.0 {
                    continue;
                }
                let (p, q, u) = (in_section(a, *w), in_section(b, *w), f / (f - g));
                if within([p[0] + u * (q[0] - p[0]), p[1] + u * (q[1] - p[1])]) {
                    return true;
                }
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hull_keeps_its_corner_where_a_zero_has_a_sign() {
        let corners = [[0.0, 1.0], [10.0, 0.0], [10.0, 10.0], [0.0, 5.0]];
        for left in [0.0, -0.0] {
            assert_eq!(hull(&[[left, 5.0], [0.0, 1.0], [0.0, 3.0], [10.0, 0.0], [10.0, 10.0]]), corners);
        }
    }

    /// As the TypeScript does: its `unit` answers NaN where the direction runs along the path, and no limit holds for that.
    #[test]
    fn a_vector_without_a_direction_is_not_a_number() {
        assert!(unit([0.0; 3]).iter().all(|x| x.is_nan()));
        assert!(0.0.most(f64::NAN).is_nan() && f64::NAN.least(1.0).is_nan());
    }
}
