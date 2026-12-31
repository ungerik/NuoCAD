// SPDX-License-Identifier: Apache-2.0
//! A closed loop filled with one surface that is a height field over the loop's plane, and its crown: one smooth rise
//! of the loop's own shape. Ported in method from solidcraft (solidcore-nurbs `fill.rs` and `loop_dome.rs`, Apache-2.0,
//! see NOTICE and ATTRIBUTION.md) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6.
//!
//! OCCT's filling builds its first surface from the loop's sides and needs three or four of them: on a rim of one edge
//! (a round hole in a curved wall) it leaves the loop by millimetres. A height field
//! `S(u, v) = o + u·a + v·b + h(u, v)·n` has no such start: `h` is a biquintic B-spline over the loop's box, the one
//! that bends least (thin-plate energy inside the loop, a trace of it past the loop) while it passes through the loop's
//! points, and along sides met at g1 has the slope of the faces beside them. All of it is one linear least-squares
//! system, banded and symmetric positive definite.
//!
//! The crown: `H · (φ / max φ)²`, where `φ` solves `Δφ = −1` inside the loop and is nought on it. It is level along the
//! loop, so the fill meets the loop and its neighbours as it did, and has no waves of its own; over a circle of radius
//! R it is `H · (1 − r²/R²)²`.

use nuocad_kernel_api::{Vec2, Vec3};
use nuocad_kernel_geom::js::hypot;
use nuocad_kernel_geom::vec3::{along, cross, dot, length, sub, unit_or_nan as unit};
use std::f64::consts::PI;

/// A point of the loop, in order round it.
#[derive(Clone, Copy, Debug)]
pub struct RimPoint {
    pub at: Vec3,
    /// Of the face beside it, where the fill is to be tangent to that face.
    pub normal: Option<Vec3>,
    /// Counts the loop's edges, so that a corner is seen.
    pub side: usize,
}

/// The fill as a B-spline surface.
#[derive(Clone, Debug)]
pub struct HeightFill {
    pub poles: Vec<Vec<Vec3>>,
    pub knots: [Vec<f64>; 2],
    /// The furthest a point of the loop lies off it (mm).
    pub gap: f64,
    /// The greatest angle to a face it is to be tangent to (rad), away from the corners.
    pub lean: f64,
}

/// Of the fill, both ways.
pub const DEGREE: usize = 5;
const N: usize = DEGREE + 1;
/// Spans tried across the box's shorter side, coarse to fine, and the most along the longer.
const LEVELS: [f64; 4] = [8.0, 16.0, 32.0, 48.0];
const MAX_SPANS: f64 = 96.0;
/// How close to the loop is close enough to stop refining, in parts of the loop's size, and how steep a face beside it a
/// height field may still be tangent to (the cosine of its lean from the plane).
const CLOSE: f64 = 1e-6;
const LEAN_CLOSE: f64 = 2e-4;
const STEEPEST: f64 = 0.1;
/// A step of the loop shorter than this seen along the normal runs along it.
const MIN_STEP_SLOPE: f64 = 0.05;
/// Weights against the bending energy, the loop's size being 1.
const HOLD: f64 = 1e8;
const HOLD_SLOPE: f64 = 1e5;
const PAST: f64 = 1e-3;
const GAUSS4: [(f64, f64); 4] = [
    (-0.8611363115940526, 0.3478548451374538),
    (-0.3399810435848563, 0.6521451548625462),
    (0.3399810435848563, 0.6521451548625462),
    (0.8611363115940526, 0.3478548451374538),
];

/// Derivatives of the height that are added up: order along u, order along v, factor.
type Terms = &'static [(usize, usize, f64)];
const VALUE: Terms = &[(0, 0, 1.0)];
const SLOPE_U: Terms = &[(1, 0, 1.0)];
const SLOPE_V: Terms = &[(0, 1, 1.0)];
const BEND_U: Terms = &[(2, 0, 1.0)];
const BEND_UV: Terms = &[(1, 1, 1.0)];
const BEND_V: Terms = &[(0, 2, 1.0)];
const LAPLACE: Terms = &[(2, 0, 1.0), (0, 2, 1.0)];

/// One equation: the terms of the height at `at` are `value`.
struct Row {
    at: Vec2,
    terms: Terms,
    value: f64,
    weight: f64,
}

fn row(at: Vec2, terms: Terms, value: f64, weight: f64) -> Row {
    Row { at, terms, value, weight }
}

/// The equations of a surface that bends least.
fn bend(at: Vec2, weight: f64) -> [Row; 3] {
    [row(at, BEND_U, 0.0, weight), row(at, BEND_UV, 0.0, 2.0 * weight), row(at, BEND_V, 0.0, weight)]
}

/// The B-splines alive at a place: the first one's number, and their values, first and second derivatives.
struct Alive {
    first: usize,
    d: [[f64; N]; 3],
}

/// Those at `x` on `spans` equal spans of [0, length].
fn basis_at(x: f64, spans: usize, length: f64) -> Alive {
    let step = length / spans as f64;
    let k = (x / step).floor().max(0.0).min((spans - 1) as f64) as usize;
    let knot = |i: usize| i.saturating_sub(DEGREE).min(spans) as f64 * step;
    let s = k + DEGREE;
    // The triangle of values: `n[p][r]` is B-spline s - p + r of degree p (The NURBS Book, A2.2).
    let mut n = [[0.0; N]; N];
    n[0][0] = 1.0;
    for p in 1..=DEGREE {
        for r in 0..p {
            let i = s - p + 1 + r;
            let (lo, hi) = (knot(i), knot(i + p));
            let w = n[p - 1][r] / (hi - lo);
            n[p][r] += (hi - x) * w;
            n[p][r + 1] += (x - lo) * w;
        }
    }
    // A derivative of degree p from those of degree p - 1: p·(B(i)/(k(i+p) − k(i)) − B(i+1)/(k(i+p+1) − k(i+1))).
    let derive = |lower: [f64; N], p: usize| {
        let mut out = [0.0; N];
        for r in 0..p {
            let i = s - p + 1 + r;
            let w = (p as f64 * lower[r]) / (knot(i + p) - knot(i));
            out[r] -= w;
            out[r + 1] += w;
        }
        out
    };
    Alive { first: k, d: [n[DEGREE], derive(n[DEGREE - 1], DEGREE), derive(derive(n[DEGREE - 2], DEGREE - 1), DEGREE)] }
}

/// The B-spline heights over a box `[0, size[0]] × [0, size[1]]`, and the least-squares system on their control values.
struct Grid {
    size: Vec2,
    spans: [usize; 2],
    count: [usize; 2],
}

/// A Gauss point with its weight.
struct Node {
    at: Vec2,
    share: f64,
    within: bool,
}

impl Grid {
    fn new(size: Vec2, spans: [usize; 2]) -> Self {
        Self { size, spans, count: spans.map(|s| s + DEGREE) }
    }

    /// One whose spans are about as long both ways, `level` of them across the shorter side.
    fn over(size: Vec2, level: f64) -> Self {
        let short = size[0].min(size[1]);
        Self::new(size, size.map(|x| ((level * x) / short + 0.5).floor().clamp(4.0, MAX_SPANS) as usize))
    }

    /// Numbered along the shorter count first, for the narrower band.
    fn id(&self, i: usize, j: usize) -> usize {
        if self.count[0] <= self.count[1] { j * self.count[0] + i } else { i * self.count[1] + j }
    }

    /// The control values that meet `rows` best, or none where the system does not tell them.
    fn solve(&self, rows: impl IntoIterator<Item = Row>) -> Option<Vec<f64>> {
        let total = self.count[0] * self.count[1];
        let band = DEGREE * self.count[0].min(self.count[1]) + DEGREE + 1;
        let (mut m, mut rhs) = (vec![0.0; total * band], vec![0.0; total]);
        for row in rows {
            let (u, v) = (basis_at(row.at[0], self.spans[0], self.size[0]), basis_at(row.at[1], self.spans[1], self.size[1]));
            let (mut ids, mut cs) = ([0; N * N], [0.0; N * N]);
            for i in 0..N {
                for j in 0..N {
                    let mut c = 0.0;
                    for (du, dv, f) in row.terms {
                        c += f * u.d[*du][i] * v.d[*dv][j];
                    }
                    (ids[i * N + j], cs[i * N + j]) = (self.id(u.first + i, v.first + j), c);
                }
            }
            for a in 0..N * N {
                let ca = cs[a] * row.weight;
                if ca == 0.0 {
                    continue;
                }
                rhs[ids[a]] += ca * row.value;
                for b in 0..N * N {
                    if ids[a] >= ids[b] {
                        m[ids[a] * band + ids[a] - ids[b]] += ca * cs[b];
                    }
                }
            }
        }
        // Banded Cholesky, `m[i, back]` the factor's entry (i, i - back).
        for i in 0..total {
            for back in (0..=(band - 1).min(i)).rev() {
                let j = i - back;
                let mut sum = m[i * band + back];
                for k in (i + 1).saturating_sub(band)..j {
                    sum -= m[i * band + i - k] * m[j * band + j - k];
                }
                if back > 0 {
                    m[i * band + back] = sum / m[j * band];
                } else if !(sum > 0.0) {
                    return None;
                } else {
                    m[i * band] = sum.sqrt();
                }
            }
        }
        for i in 0..total {
            let mut sum = rhs[i];
            for k in (i + 1).saturating_sub(band)..i {
                sum -= m[i * band + i - k] * rhs[k];
            }
            rhs[i] = sum / m[i * band];
        }
        for i in (0..total).rev() {
            let mut sum = rhs[i];
            for k in i + 1..total.min(i + band) {
                sum -= m[k * band + k - i] * rhs[k];
            }
            rhs[i] = sum / m[i * band];
        }
        rhs.iter().all(|x| x.is_finite()).then_some(rhs)
    }

    fn at(&self, net: &[f64], q: Vec2, [du, dv]: [usize; 2]) -> f64 {
        let (u, v) = (basis_at(q[0], self.spans[0], self.size[0]), basis_at(q[1], self.spans[1], self.size[1]));
        let mut sum = 0.0;
        for i in 0..N {
            for j in 0..N {
                sum += u.d[du][i] * v.d[dv][j] * net[self.id(u.first + i, v.first + j)];
            }
        }
        sum
    }

    /// The knot average of control value `i` along direction `way`: control points there make the plane itself.
    fn greville(&self, way: usize, i: usize) -> f64 {
        let step = self.size[way] / self.spans[way] as f64;
        let mut sum = 0.0;
        for k in 1..=DEGREE {
            sum += (i + k).saturating_sub(DEGREE).min(self.spans[way]) as f64 * step;
        }
        sum / DEGREE as f64
    }

    /// Four Gauss points a span each way.
    fn lattice(&self, outline: &[Vec2]) -> Vec<Node> {
        let (hu, hv) = (self.size[0] / self.spans[0] as f64, self.size[1] / self.spans[1] as f64);
        let mut out = Vec::with_capacity(16 * self.spans[0] * self.spans[1]);
        for i in 0..self.spans[0] {
            for j in 0..self.spans[1] {
                for (x, wx) in GAUSS4 {
                    for (y, wy) in GAUSS4 {
                        let at = [(i as f64 + 0.5 + x / 2.0) * hu, (j as f64 + 0.5 + y / 2.0) * hv];
                        out.push(Node { at, share: (wx * wy * hu * hv) / 4.0, within: inside(at, outline) });
                    }
                }
            }
        }
        out
    }
}

fn inside(q: Vec2, outline: &[Vec2]) -> bool {
    let mut odd = false;
    let Some(mut b) = outline.last() else { return false };
    for a in outline {
        if (a[1] > q[1]) != (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0] {
            odd = !odd;
        }
        b = a;
    }
    odd
}

/// Whether two steps of the loop that are not neighbours cross.
fn crosses_itself(outline: &[Vec2]) -> bool {
    let side = |a: Vec2, b: Vec2, c: Vec2| (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let n = outline.len();
    for i in 0..n {
        for j in i + 2..n {
            if i == 0 && j == n - 1 {
                continue;
            }
            let (a, b, c, d) = (outline[i], outline[i + 1], outline[j], outline[(j + 1) % n]);
            if (side(a, b, c) > 0.0) != (side(a, b, d) > 0.0) && (side(c, d, a) > 0.0) != (side(c, d, b) > 0.0) {
                return true;
            }
        }
    }
    false
}

/// How many corners the loop has: places between two of its sides where it turns by more than 20 degrees.
pub fn rim_corners(rim: &[RimPoint]) -> usize {
    let n = rim.len();
    (0..n)
        .filter(|i| {
            let (before, r, after) = (rim[(i + n - 1) % n], rim[*i], rim[(i + 1) % n]);
            before.side != r.side && dot(unit(sub(r.at, before.at)), unit(sub(after.at, r.at))) < (PI / 9.0).cos()
        })
        .count()
}

/// The plane of a loop: its middle, its normal (turned so that its largest component is positive) and two directions in it.
#[derive(Clone, Copy)]
struct LoopPlane {
    c: Vec3,
    a: Vec3,
    b: Vec3,
    n: Vec3,
}

/// `m` turned so that its largest component, the first of equals, is positive.
pub fn largest_up(m: Vec3) -> Vec3 {
    let largest = m.iter().fold(0.0_f64, |x, y| if y.abs() > x.abs() { *y } else { x });
    if largest < 0.0 { m.map(|x| -x) } else { m }
}

/// Two directions square to `n` and to each other.
pub fn across(n: Vec3) -> [Vec3; 2] {
    let a = unit(cross(n, if n[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] }));
    [a, cross(n, a)]
}

fn loop_plane(points: &[Vec3]) -> Option<LoopPlane> {
    let count = points.len();
    let c = points.iter().fold([0.0; 3], |s, p| along(s, *p, 1.0 / count as f64));
    let mut area = [0.0; 3];
    let mut far = f64::NEG_INFINITY;
    for (i, p) in points.iter().enumerate() {
        area = along(area, cross(sub(*p, c), sub(points[(i + 1) % count], c)), 1.0);
        far = far.max(dot(sub(*p, c), sub(*p, c)));
    }
    if !(length(area) > 1e-12 * far) {
        return None;
    }
    let n = largest_up(unit(area));
    let [a, b] = across(n);
    Some(LoopPlane { c, a, b, n })
}

/// A loop laid on its plane, in units of its own size (its box's diagonal there), over its box with a margin round it.
struct Laid {
    plane: LoopPlane,
    size: f64,
    span: Vec2,
    /// The box's first corner in the plane (mm).
    from: Vec2,
    /// Per point its place in the plane and its height.
    loop_: Vec<(Vec2, f64)>,
    outline: Vec<Vec2>,
}

impl Laid {
    /// None where the loop crosses itself seen along the plane's normal, or runs along the normal.
    fn of(points: &[Vec3]) -> Option<Self> {
        if points.len() < 8 {
            return None;
        }
        let plane = loop_plane(points)?;
        let LoopPlane { c, a, b, .. } = plane;
        let flat: Vec<Vec2> = points.iter().map(|p| [dot(sub(*p, c), a), dot(sub(*p, c), b)]).collect();
        let least = |k: usize| flat.iter().map(|q| q[k]).fold(f64::INFINITY, f64::min);
        let most = |k: usize| flat.iter().map(|q| q[k]).fold(f64::NEG_INFINITY, f64::max);
        let (lo, hi) = ([least(0), least(1)], [most(0), most(1)]);
        let size = hypot(&[hi[0] - lo[0], hi[1] - lo[1]]);
        for i in 0..points.len() {
            let next = (i + 1) % points.len();
            let (p, q) = (flat[i], flat[next]);
            if hypot(&[q[0] - p[0], q[1] - p[1]]) < MIN_STEP_SLOPE * length(sub(points[next], points[i])) {
                return None;
            }
        }
        if crosses_itself(&flat) {
            return None;
        }
        let margin = 0.02 * size;
        let from = lo.map(|x| x - margin);
        let span = [(hi[0] - lo[0] + 2.0 * margin) / size, (hi[1] - lo[1] + 2.0 * margin) / size];
        let mut laid = Self { plane, size, span, from, loop_: Vec::new(), outline: Vec::new() };
        laid.loop_ = points.iter().map(|p| laid.place(*p)).collect();
        laid.outline = laid.loop_.iter().map(|(q, _)| *q).collect();
        Some(laid)
    }

    fn place(&self, p: Vec3) -> (Vec2, f64) {
        let LoopPlane { c, a, b, n } = self.plane;
        let d = sub(p, c);
        ([(dot(d, a) - self.from[0]) / self.size, (dot(d, b) - self.from[1]) / self.size], dot(d, n) / self.size)
    }

    /// The length of the loop's step that starts at point `i`.
    fn share(&self, i: usize) -> f64 {
        let (p, q) = (self.outline[i], self.outline[(i + 1) % self.outline.len()]);
        hypot(&[q[0] - p[0], q[1] - p[1]])
    }

    /// The control values of the rise `(φ / max φ)²`: `φ` solves `Δφ = −1` inside the outline and is nought along it. The
    /// rise and its slope are held at nought along the outline; past it, lightly, so is the rise.
    fn raised(&self, grid: &Grid, lattice: &[Node]) -> Option<Vec<f64>> {
        let mut rows = Vec::with_capacity(4 * lattice.len());
        for x in lattice {
            if x.within {
                rows.push(row(x.at, LAPLACE, -1.0, x.share));
            }
            rows.extend(bend(x.at, 1e-6 * x.share));
        }
        rows.extend(self.outline.iter().enumerate().map(|(i, q)| row(*q, VALUE, 0.0, 1e4 * self.share(i))));
        let phi = grid.solve(rows)?;
        let height = |q: Vec2| grid.at(&phi, q, [0, 0]);
        // The top: from the highest lattice point, closing in.
        let (mut top, mut place) = (f64::NEG_INFINITY, [0.0; 2]);
        for x in lattice.iter().filter(|x| x.within) {
            let h = height(x.at);
            if h > top {
                (top, place) = (h, x.at);
            }
        }
        let mut reach = 1.0 / 32.0;
        while reach > 1e-6 {
            let mut better = (top, place);
            for [x, y] in [[reach, 0.0], [-reach, 0.0], [0.0, reach], [0.0, -reach]] {
                let q = [place[0] + x, place[1] + y];
                if inside(q, &self.outline) {
                    let h = height(q);
                    if h > better.0 {
                        better = (h, q);
                    }
                }
            }
            if better.0 > top { (top, place) = better } else { reach /= 2.0 }
        }
        if !(top > 0.0) {
            return None;
        }
        let mut rows = Vec::with_capacity(4 * lattice.len());
        for x in lattice {
            if x.within {
                let share = (height(x.at) / top).max(0.0);
                rows.push(row(x.at, VALUE, share * share, 1e4 * x.share));
            } else {
                rows.push(row(x.at, VALUE, 0.0, x.share));
            }
            rows.extend(bend(x.at, if x.within { 1e-8 * x.share } else { 1e-5 * x.share }));
        }
        for (i, q) in self.outline.iter().enumerate() {
            rows.push(row(*q, VALUE, 0.0, HOLD * self.share(i)));
            rows.push(row(*q, SLOPE_U, 0.0, HOLD_SLOPE * self.share(i)));
            rows.push(row(*q, SLOPE_V, 0.0, HOLD_SLOPE * self.share(i)));
        }
        grid.solve(rows)
    }
}

/// How far a crown lifts the points of a loop's fill, of 1 at the top: the loop's own rise, nought outside it.
pub struct Rise {
    on: Laid,
    grid: Grid,
    dome: Vec<f64>,
}

impl Rise {
    /// None where the loop can't be laid on its plane.
    pub fn of(points: &[Vec3]) -> Option<Self> {
        let on = Laid::of(points)?;
        let grid = Grid::over(on.span, 16.0);
        let dome = on.raised(&grid, &grid.lattice(&on.outline))?;
        Some(Self { on, grid, dome })
    }
    pub fn at(&self, p: Vec3) -> f64 {
        let (q, _) = self.on.place(p);
        if inside(q, &self.on.outline) { self.grid.at(&self.dome, q, [0, 0]).max(0.0) } else { 0.0 }
    }
}

/// The loop `rim` filled by a height field over its plane that passes through the points `through`, its middle raised by
/// `crown` times the loop's size along the plane's normal. None where no height field can: seen along the normal the loop
/// crosses itself or runs along it, a face to be tangent to stands square to the plane, or a point lies outside the loop.
pub fn height_fill(rim: &[RimPoint], through: &[Vec3], crown: f64) -> Option<HeightFill> {
    let on = Laid::of(&rim.iter().map(|r| r.at).collect::<Vec<_>>())?;
    let LoopPlane { c, a, b, n } = on.plane;
    let count = rim.len();
    let mut slopes: Vec<Option<Vec2>> = Vec::with_capacity(count);
    for (i, r) in rim.iter().enumerate() {
        let Some(normal) = r.normal else {
            slopes.push(None);
            continue;
        };
        let up = dot(normal, n);
        if up.abs() < STEEPEST {
            return None;
        }
        // Beside a corner between two sides the faces disagree: neither slope is asked there.
        let near = [count - 2, count - 1, 1, 2].iter().any(|k| rim[(i + k) % count].side != r.side);
        slopes.push((!near).then(|| [-dot(normal, a) / up, -dot(normal, b) / up]));
    }
    let pass: Vec<(Vec2, f64)> = through.iter().map(|p| on.place(*p)).collect();
    if pass.iter().any(|(q, _)| !inside(*q, &on.outline)) {
        return None;
    }
    struct Best {
        grid: Grid,
        net: Vec<f64>,
        gap: f64,
        lean: f64,
        off: f64,
    }
    let mut best: Option<Best> = None;
    for level in LEVELS {
        let grid = Grid::over(on.span, level);
        let lattice = grid.lattice(&on.outline);
        let mut rows = Vec::with_capacity(3 * lattice.len() + 3 * count);
        for x in &lattice {
            rows.extend(bend(x.at, if x.within { x.share } else { PAST * x.share }));
        }
        for (i, (q, z)) in on.loop_.iter().enumerate() {
            rows.push(row(*q, VALUE, *z, HOLD * on.share(i)));
            if let Some([u, v]) = slopes[i] {
                rows.push(row(*q, SLOPE_U, u, HOLD_SLOPE * on.share(i)));
                rows.push(row(*q, SLOPE_V, v, HOLD_SLOPE * on.share(i)));
            }
        }
        rows.extend(pass.iter().map(|(q, z)| row(*q, VALUE, *z, HOLD)));
        let Some(mut net) = grid.solve(rows) else { continue };
        if crown != 0.0 {
            let Some(dome) = on.raised(&grid, &lattice) else { continue };
            net.iter_mut().zip(dome).for_each(|(x, d)| *x += crown * d);
        }
        let (mut gap, mut lean) = (0.0_f64, 0.0_f64);
        for (i, (q, z)) in on.loop_.iter().enumerate() {
            gap = gap.max((grid.at(&net, *q, [0, 0]) - z).abs());
            let Some([u, v]) = slopes[i] else { continue };
            let (x, y) = (grid.at(&net, *q, [1, 0]), grid.at(&net, *q, [0, 1]));
            let cos = (1.0 + x * u + y * v) / ((1.0 + x * x + y * y) * (1.0 + u * u + v * v)).sqrt();
            lean = lean.max(cos.min(1.0).acos());
        }
        // Finer only while that brings it closer: at least twice.
        let off = (gap / CLOSE).max(lean / LEAN_CLOSE);
        let was = best.as_ref().map_or(f64::INFINITY, |b| b.off);
        if off < was {
            best = Some(Best { grid, net, gap, lean, off });
        }
        if off <= 1.0 || off > was / 2.0 {
            break;
        }
    }
    let Best { grid, net, gap, lean, .. } = best?;
    let ([o0, o1], size) = (on.from, on.size);
    let at = |u: f64, v: f64, h: f64| along(along(along(c, a, o0 + u * size), b, o1 + v * size), n, h * size);
    let pole = |i: usize, j: usize| at(grid.greville(0, i), grid.greville(1, j), net[grid.id(i, j)]);
    Some(HeightFill {
        poles: (0..grid.count[0]).map(|i| (0..grid.count[1]).map(|j| pole(i, j)).collect()).collect(),
        knots: [0, 1].map(|k| (0..=grid.spans[k]).map(|i| (i as f64 * grid.size[k] * size) / grid.spans[k] as f64).collect()),
        gap: gap * size,
        lean,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The square [0, 20]² with heights `z`, 16 points a side.
    fn square(z: impl Fn(f64, f64) -> f64, normal: Option<Vec3>) -> Vec<RimPoint> {
        let corners: [Vec2; 4] = [[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0]];
        (0..64)
            .map(|k| {
                let (side, t) = (k / 16, (k % 16) as f64 / 16.0);
                let (a, b) = (corners[side], corners[(side + 1) % 4]);
                let [x, y] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                RimPoint { at: [x, y, z(x, y)], normal, side }
            })
            .collect()
    }
    /// The surface at the middle of its box.
    fn middle(f: &HeightFill) -> Vec3 {
        let ends = f.knots.each_ref().map(|k| (k.len() - 1, k[k.len() - 1]));
        let (u, v) = (basis_at(ends[0].1 / 2.0, ends[0].0, ends[0].1), basis_at(ends[1].1 / 2.0, ends[1].0, ends[1].1));
        let mut p = [0.0; 3];
        for i in 0..N {
            for j in 0..N {
                p = along(p, f.poles[u.first + i][v.first + j], u.d[0][i] * v.d[0][j]);
            }
        }
        p
    }
    fn close(p: Vec3, q: Vec3, tolerance: f64) {
        assert!(length(sub(p, q)) < tolerance, "{p:?} {q:?}");
    }

    #[test]
    fn a_flat_loop_is_filled_flat_and_a_crown_lifts_its_middle() {
        let rim = square(|_, _| 5.0, None);
        assert_eq!(rim_corners(&rim), 4);
        let flat = height_fill(&rim, &[], 0.0).unwrap();
        assert!(flat.gap < 1e-6);
        close(middle(&flat), [10.0, 10.0, 5.0], 1e-6);
        // The loop's size is the box's diagonal in its plane, whose own directions the box follows.
        let crowned = height_fill(&rim, &[], 0.1).unwrap();
        close(middle(&crowned), [10.0, 10.0, 5.0 + 0.1 * 800.0_f64.sqrt()], 0.02);
        assert!(crowned.gap < 1e-3);
    }

    #[test]
    fn a_place_given_twice_is_no_corner() {
        // From a place to itself there is no way to turn from, which counts no corner, as NaN does not.
        let at = [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 0.0, 0.0], [0.0, 10.0, 0.0]];
        let rim: Vec<RimPoint> = at.iter().enumerate().map(|(side, at)| RimPoint { at: *at, normal: None, side }).collect();
        assert_eq!(rim_corners(&rim), 2);
    }

    #[test]
    fn it_passes_through_points_and_leaves_along_the_faces_beside_it() {
        let through = height_fill(&square(|_, _| 0.0, None), &[[10.0, 10.0, 3.0]], 0.0).unwrap();
        close(middle(&through), [10.0, 10.0, 3.0], 1e-4);
        let up = height_fill(&square(|_, _| 0.0, Some([0.0, 0.0, 1.0])), &[], 0.0).unwrap();
        assert!(up.lean < LEAN_CLOSE);
        // A saddle whose four sides are straight.
        let saddle = height_fill(&square(|x, y| x * y / 100.0, None), &[], 0.0).unwrap();
        let [x, y, z] = middle(&saddle);
        assert!((z - x * y / 100.0).abs() < 0.02, "{z} at {x}, {y}");
    }

    #[test]
    fn what_is_no_height_field_is_none() {
        // Faces square to the plane, a point outside, and a loop that crosses itself.
        assert!(height_fill(&square(|_, _| 0.0, Some([1.0, 0.0, 0.0])), &[], 0.0).is_none());
        assert!(height_fill(&square(|_, _| 0.0, None), &[[30.0, 10.0, 0.0]], 0.0).is_none());
        let eight: Vec<RimPoint> = (0..40)
            .map(|k| 2.0 * PI * f64::from(k) / 40.0)
            .map(|a| RimPoint { at: [10.0 * a.sin() + a.cos(), 5.0 * (2.0 * a).sin(), 0.0], normal: None, side: 0 })
            .collect();
        assert!(height_fill(&eight, &[], 0.0).is_none());
    }

    #[test]
    fn a_rise_is_one_at_the_top_and_nought_past_the_loop() {
        let rise = Rise::of(&square(|_, _| 0.0, None).iter().map(|r| r.at).collect::<Vec<_>>()).unwrap();
        assert!((rise.at([10.0, 10.0, 0.0]) - 1.0).abs() < 1e-3);
        assert!(rise.at([0.0, 10.0, 0.0]).abs() < 1e-3);
        assert_eq!(rise.at([25.0, 10.0, 0.0]), 0.0);
    }
}
