//! Fairing a B-spline control net: its interior control points moved to the least-bending shape while the boundary rows
//! stay exactly where the design put them. Ported from solidcraft's crates/kernel-solidcore/src/fair.rs at
//! b01cd9515700fedc2f2bc2051b472dc93859d65e.
//!
//! The fairness energy is the thin-plate energy of the geometry the net describes, in its own parameters:
//! `E = ∫∫ ‖S_uu‖² + 2‖S_uv‖² + ‖S_vv‖² du dv` (a curve, a net one row deep: `∫‖C″‖² dt`). It is quadratic in the
//! control points, `E(P) = Pᵀ·G·P`, with `G` the tensor product of one-direction Gram matrices of the basis functions'
//! derivatives, each integrated span by span with Gauss–Legendre. Upstream takes four points (exact up to degree 3);
//! here a span takes max(4, degree + 1), exact at any degree.
//!
//! One step is the exact minimiser over the interior (the Newton step `G_ff·d = −(G·P)_f`, `G_ff` factorised once by
//! banded Cholesky), a fraction `strength` of it applied. Two guarantees are built in: the held control points are
//! bit-identical to the input, and no control point leaves the ball of radius `tolerance` about where it started, so by
//! the convex-hull property the faired surface is within `tolerance` of the input at the same parameters. A step that
//! does not lower the energy is halved, and the run stops when even a hair of one will not.

use crate::js::number;
use crate::vec3::{dist, dot, sub};
use nuocad_kernel_api::{FairOptions, FairReport, Vec3};
use std::f64::consts::PI;

/// Most fairing steps one run takes.
pub const MAX_FAIR_ITERATIONS: u32 = 1000;
/// Most control points one run accepts (a 128 × 128 net).
pub const MAX_FAIR_POINTS: usize = 1 << 14;
/// Most entries of the banded system (2²¹ doubles).
const MAX_FAIR_BAND: usize = 1 << 21;
/// The highest degree a fairing takes.
pub const MAX_FAIR_DEGREE: usize = 16;
/// Most knots one direction takes.
const MAX_KNOTS: usize = 1 << 16;
/// The thin-plate energy's terms: order in u, order in v, weight.
const SURFACE_ENERGY: [(usize, usize, f64); 3] = [(2, 0, 1.0), (1, 1, 2.0), (0, 2, 1.0)];
/// Four-point Gauss–Legendre nodes and weights on [−1, 1], exact to degree 7.
const GAUSS4: [(f64, f64); 4] = [
    (-0.8611363115940526, 0.3478548451374538),
    (-0.3399810435848563, 0.6521451548625462),
    (0.3399810435848563, 0.6521451548625462),
    (0.8611363115940526, 0.3478548451374538),
];
const MAX_HALVINGS: usize = 40;
/// A step smaller than this fraction of the net's size is rounding, not fairing.
const MIN_STEP: f64 = 1e-12;
/// Steps are clamped this far inside the tolerance, so that rounding cannot push a control point past it.
const TOLERANCE_SLACK: f64 = 1.0 - 1e-12;

/// The Gauss–Legendre rule that integrates a Gram entry of `degree` exactly: four points up to a cubic, and degree + 1
/// above it, as OCCT's fillings are of degree 8, whose products four points leave short of rank. Nodes by Newton's method on
/// the Legendre polynomial.
fn gauss_rule(degree: usize) -> Vec<(f64, f64)> {
    let n = (degree + 1).max(4);
    if n == 4 {
        return GAUSS4.to_vec();
    }
    let count = n as f64;
    let mut rule: Vec<(f64, f64)> = (1..=n)
        .map(|i| {
            let mut x = ((PI * (i as f64 - 0.25)) / (count + 0.5)).cos();
            let mut dp = 1.0;
            for _ in 0..100 {
                let (mut p0, mut p1) = (1.0, x);
                for k in 2..=n {
                    let k = k as f64;
                    (p0, p1) = (p1, ((2.0 * k - 1.0) * x * p1 - (k - 1.0) * p0) / k);
                }
                dp = (count * (x * p1 - p0)) / (x * x - 1.0);
                let dx = p1 / dp;
                x -= dx;
                if dx.abs() < 1e-16 {
                    break;
                }
            }
            (x, 2.0 / ((1.0 - x * x) * dp * dp))
        })
        .collect();
    rule.sort_by(|a, b| a.0.total_cmp(&b.0));
    rule
}

/// A B-spline control net: `points[j * count[0] + i]` is control point (i, j), i along u; `knots` the flat knot vectors.
#[derive(Clone, Debug)]
pub struct ControlNet {
    pub degree: [usize; 2],
    pub knots: [Vec<f64>; 2],
    pub count: [usize; 2],
    pub points: Vec<Vec3>,
}

/// What a fairing came to. `moved`: its held layers are not the whole of the net.
#[derive(Clone, Debug)]
pub struct Fair {
    pub points: Vec<Vec3>,
    pub report: FairReport,
    pub moved: bool,
}

/// Why a net or its options cannot be faired.
type Why = String;

/// What is wrong with the options.
pub fn options_error(o: &FairOptions) -> Option<Why> {
    if !(o.strength > 0.0 && o.strength <= 1.0) {
        return Some(format!("the fairing strength {} must be greater than 0 and at most 1", number(o.strength)));
    }
    if !(1..=MAX_FAIR_ITERATIONS).contains(&o.iterations) {
        return Some(format!("{} fairing iterations (1 to {MAX_FAIR_ITERATIONS})", o.iterations));
    }
    if !(o.tolerance.is_finite() && o.tolerance > 0.0) {
        return Some(format!("the fairing tolerance {} must be a positive number of mm", number(o.tolerance)));
    }
    None
}

/// One basis function of degree `local.len() − 2` on its local knots and its derivatives up to order 2 at `u` (Cox–de Boor
/// with 0/0 = 0, derivatives by NURBS Book eq. 2.9).
pub fn local_basis(local: &[f64], u: f64) -> [f64; 3] {
    let Some(p) = local.len().checked_sub(2) else { return [0.0; 3] };
    // Per order the functions of one degree on local[lo .. lo + q + 1], raised degree by degree.
    let mut n: Vec<f64> = (0..=p).map(|lo| if local[lo] <= u && u < local[lo + 1] { 1.0 } else { 0.0 }).collect();
    let mut d = [vec![0.0; p + 1], vec![0.0; p + 1]];
    for q in 1..=p {
        let slope = |prev: &[f64], lo: usize| {
            let (a, b, c, d) = (local[lo], local[lo + q], local[lo + 1], local[lo + q + 1]);
            q as f64 * (if b > a { prev[lo] / (b - a) } else { 0.0 } - if d > c { prev[lo + 1] / (d - c) } else { 0.0 })
        };
        let last = p + 1 - q;
        let second: Vec<f64> = (0..last).map(|lo| slope(&d[0], lo)).collect();
        let first: Vec<f64> = (0..last).map(|lo| slope(&n, lo)).collect();
        n = (0..last)
            .map(|lo| {
                let (a, b, c, d) = (local[lo], local[lo + q], local[lo + 1], local[lo + q + 1]);
                let left = if b > a { ((u - a) / (b - a)) * n[lo] } else { 0.0 };
                let right = if d > c { ((d - u) / (d - c)) * n[lo + 1] } else { 0.0 };
                left + right
            })
            .collect();
        d = [first, second];
    }
    [n[0], d[0][0], d[1][0]]
}

/// The Gram matrices of one direction for orders 0, 1 and 2, banded: `g[r][row * (degree + 1) + off]` is
/// `∫ N_row^(r) N_(row+off)^(r) dt`.
struct Gram {
    degree: usize,
    count: usize,
    g: [Vec<f64>; 3],
}

impl Gram {
    fn new(degree: usize, knots: &[f64], count: usize) -> Result<Self, Why> {
        let mut g = [0; 3].map(|_| vec![0.0; count * (degree + 1)]);
        let rule = gauss_rule(degree);
        for s in degree..count {
            let (a, b) = (knots[s], knots[s + 1]);
            if !(b > a) {
                continue;
            }
            for (x, w) in &rule {
                let t = 0.5 * (a + b) + 0.5 * (b - a) * x;
                let first = s - degree;
                let live: Vec<[f64; 3]> = (first..=s).map(|i| local_basis(&knots[i..i + degree + 2], t)).collect();
                let weight = 0.5 * (b - a) * w;
                for i in 0..live.len() {
                    for k in i..live.len() {
                        for (r, g) in g.iter_mut().enumerate() {
                            g[(first + i) * (degree + 1) + (k - i)] += weight * live[i][r] * live[k][r];
                        }
                    }
                }
            }
        }
        if g.iter().flatten().any(|v| !v.is_finite()) {
            return Err(NOT_FINITE.into());
        }
        Ok(Self { degree, count, g })
    }
    fn at(&self, r: usize, i: usize, k: usize) -> f64 {
        let (row, off) = (i.min(k), i.abs_diff(k));
        if off > self.degree || row >= self.count { 0.0 } else { self.g[r][row * (self.degree + 1) + off] }
    }
}

const NOT_FINITE: &str = "the fairness energy of this net is not a finite number";

/// A symmetric banded matrix, upper band: row r holds columns r ..= r + bw.
struct Band {
    n: usize,
    bw: usize,
    a: Vec<f64>,
    scale: f64,
}

impl Band {
    fn new(n: usize, bw: usize) -> Result<Self, Why> {
        let len = (bw + 1) * n;
        if len > MAX_FAIR_BAND {
            return Err(format!("a fairing system of {n} unknowns {bw} apart is too large"));
        }
        Ok(Self { n, bw, a: vec![0.0; len], scale: 1.0 })
    }
    fn index(&self, r: usize, s: usize) -> usize {
        r * (self.bw + 1) + (s - r)
    }
    /// A = Uᵀ·U in place, scaled by the largest diagonal first.
    fn factorise(mut self) -> Result<Self, Why> {
        let (n, bw) = (self.n, self.bw);
        let scale = (0..n).map(|r| self.a[self.index(r, r)].abs()).fold(0.0, f64::max);
        if !(scale > 0.0) || !scale.is_finite() {
            return Err("the fairness energy does not depend on any interior control point: nothing to fair".into());
        }
        self.scale = scale;
        self.a.iter_mut().for_each(|x| *x /= scale);
        for r in 0..n {
            let mut d = self.a[self.index(r, r)];
            for k in r.saturating_sub(bw)..r {
                let x = self.a[self.index(k, r)];
                d -= x * x;
            }
            if !(d > 0.0) {
                return Err("the fairing equations are singular (an interior control point that does not move the geometry)".into());
            }
            let d = d.sqrt();
            let at = self.index(r, r);
            self.a[at] = d;
            for s in r + 1..(r + bw + 1).min(n) {
                let at = self.index(r, s);
                let mut v = self.a[at];
                for k in s.saturating_sub(bw)..r {
                    v -= self.a[self.index(k, r)] * self.a[self.index(k, s)];
                }
                self.a[at] = v / d;
            }
        }
        Ok(self)
    }
    /// Solves A·x = b in place.
    fn solve(&self, b: &mut [f64]) -> Result<(), Why> {
        let (n, bw) = (self.n, self.bw);
        b.iter_mut().for_each(|x| *x /= self.scale);
        for r in 0..n {
            let mut v = b[r];
            for k in r.saturating_sub(bw)..r {
                v -= self.a[self.index(k, r)] * b[k];
            }
            b[r] = v / self.a[self.index(r, r)];
        }
        for r in (0..n).rev() {
            let mut v = b[r];
            for s in r + 1..(r + bw + 1).min(n) {
                v -= self.a[self.index(r, s)] * b[s];
            }
            b[r] = v / self.a[self.index(r, r)];
        }
        if b.iter().any(|x| !x.is_finite()) { Err("the fairing step is not a finite number".into()) } else { Ok(()) }
    }
}

/// The control points of one direction that a run may move, [lo, hi).
fn free_span(count: usize, keep: usize) -> Result<[usize; 2], Why> {
    if count == 1 {
        return Ok([0, 1]);
    }
    if count <= 2 * keep {
        return Err(format!("fairing a net {count} control points across one direction and holding {keep} at each edge leaves nothing to move"));
    }
    Ok([keep, count - keep])
}

/// Which control points a run may move, and where each sits in the banded system.
struct Interior {
    points: Vec<usize>,
    slot: Vec<Option<usize>>,
    cols: usize,
    rows: usize,
}

struct Net<'a> {
    net: &'a ControlNet,
    gram: [Gram; 2],
    terms: Vec<(usize, usize, f64)>,
}

/// The rows or columns that the one at `i` shares a span with.
fn beside(i: usize, degree: usize, count: usize) -> std::ops::RangeInclusive<usize> {
    i.saturating_sub(degree)..=(i + degree).min(count - 1)
}

impl<'a> Net<'a> {
    fn new(net: &'a ControlNet) -> Result<Self, Why> {
        let ControlNet { degree, knots, count, points } = net;
        if count[0] * count[1] != points.len() {
            return Err("the surface's control net is not rectangular".into());
        }
        if points.len() > MAX_FAIR_POINTS {
            return Err(format!("fairing {} × {} control points is too many (at most {MAX_FAIR_POINTS} in all)", count[0], count[1]));
        }
        for d in 0..2 {
            let (p, c, kn) = (degree[d], count[d], &knots[d]);
            if p > MAX_FAIR_DEGREE {
                return Err(format!("fairing a spline of degree {p} (at most {MAX_FAIR_DEGREE})"));
            }
            if c <= p {
                return Err(format!("{c} control points is too few across one direction of a spline of degree {p}"));
            }
            if kn.len() != c + p + 1 {
                return Err(format!("{} knots across one direction, expected {} for {c} control points of degree {p}", kn.len(), c + p + 1));
            }
            if kn.len() > MAX_KNOTS {
                return Err(format!("fairing: {} knots (at most {MAX_KNOTS})", kn.len()));
            }
            if kn.iter().any(|k| !k.is_finite()) {
                return Err("fairing: a knot is not a finite number".into());
            }
            if kn.windows(2).any(|w| w[1] < w[0]) {
                return Err("fairing: knots must not decrease".into());
            }
            if !(kn[p] < kn[c]) {
                return Err("the fairing's parameter range is empty".into());
            }
        }
        let terms: Vec<_> = SURFACE_ENERGY.into_iter().filter(|(ru, rv, _)| *ru <= degree[0] && *rv <= degree[1]).collect();
        if terms.is_empty() {
            return Err(format!("a net of degree {} × {} does not bend: there is nothing to fair", degree[0], degree[1]));
        }
        Ok(Self { net, gram: [Gram::new(degree[0], &knots[0], count[0])?, Gram::new(degree[1], &knots[1], count[1])?], terms })
    }

    fn index(&self, i: usize, j: usize) -> usize {
        j * self.net.count[0] + i
    }

    /// The energy Pᵀ·G·P of `ctrl` and, in `grad`, G·P.
    fn energy_gradient(&self, ctrl: &[Vec3], grad: &mut [Vec3]) -> f64 {
        let ([cu, cv], [pu, pv]) = (self.net.count, self.net.degree);
        let mut energy = 0.0;
        for j in 0..cv {
            for i in 0..cu {
                let mut acc = [0.0; 3];
                for (ru, rv, w) in &self.terms {
                    for l in beside(j, pv, cv) {
                        for k in beside(i, pu, cu) {
                            let a = w * self.gram[0].at(*ru, i, k) * self.gram[1].at(*rv, j, l);
                            if a != 0.0 {
                                let p = ctrl[self.index(k, l)];
                                (0..3).for_each(|c| acc[c] += a * p[c]);
                            }
                        }
                    }
                }
                let at = self.index(i, j);
                energy += dot(ctrl[at], acc);
                grad[at] = acc;
            }
        }
        energy
    }

    /// G over the interior, banded and factorised.
    fn system(&self, interior: &Interior) -> Result<Band, Why> {
        let ([cu, cv], [pu, pv]) = (self.net.count, self.net.degree);
        let rows = if cv > 1 { interior.rows.saturating_sub(1).min(pv) } else { 0 };
        let mut band = Band::new(interior.points.len(), pu + rows * interior.cols)?;
        for (r, at) in interior.points.iter().enumerate() {
            let (i, j) = (at % cu, at / cu);
            for (ru, rv, w) in &self.terms {
                for l in beside(j, pv, cv) {
                    for k in beside(i, pu, cu) {
                        let Some(s) = interior.slot[self.index(k, l)].filter(|s| (r..=r + band.bw).contains(s)) else { continue };
                        let at = band.index(r, s);
                        band.a[at] += w * self.gram[0].at(*ru, i, k) * self.gram[1].at(*rv, j, l);
                    }
                }
            }
        }
        band.factorise()
    }

    fn interior(&self, keep: usize) -> Result<Interior, Why> {
        let [cu, cv] = self.net.count;
        let ([i0, i1], [j0, j1]) = (free_span(cu, keep)?, free_span(cv, keep)?);
        let (mut points, mut slot) = (Vec::new(), vec![None; cu * cv]);
        for j in j0..j1 {
            for i in i0..i1 {
                slot[self.index(i, j)] = Some(points.len());
                points.push(self.index(i, j));
            }
        }
        if points.len() < 2 {
            return Err(format!("fairing needs at least two interior control points; this {cu} × {cv} net has {}", points.len()));
        }
        Ok(Interior { points, slot, cols: i1 - i0, rows: j1 - j0 })
    }

    fn unmoved(&self) -> Result<FairReport, Why> {
        let energy = self.energy_gradient(&self.net.points, &mut vec![[0.0; 3]; self.net.points.len()]);
        if !energy.is_finite() {
            return Err(NOT_FINITE.into());
        }
        let e = energy.max(0.0);
        Ok(FairReport { energy_before: e, energy_after: e, steps: 0, movement: 0.0, energy_trace: Vec::new() })
    }

    fn fair(&self, opts: &FairOptions) -> Result<(Vec<Vec3>, FairReport), Why> {
        let ctrl = &self.net.points;
        if ctrl.iter().flatten().any(|x| !x.is_finite()) {
            return Err("a control point is not a finite number".into());
        }
        let interior = self.interior(if opts.keep_edges { 2 } else { 1 })?;
        let system = self.system(&interior)?;
        let mut current = ctrl.clone();
        let mut grad = vec![[0.0; 3]; ctrl.len()];
        let before = self.energy_gradient(ctrl, &mut grad);
        if !before.is_finite() {
            return Err(NOT_FINITE.into());
        }
        let energy_before = before.max(0.0);
        // The farthest interior control point from the first one: a step far below this is rounding.
        let size = interior.points.iter().map(|at| dist(ctrl[interior.points[0]], ctrl[*at])).fold(0.0, f64::max);
        let mut step = vec![[0.0; 3]; interior.points.len()];
        let mut b = vec![0.0; interior.points.len()];
        let mut trace = Vec::new();
        for _ in 0..opts.iterations {
            let now = self.energy_gradient(&current, &mut grad);
            if !now.is_finite() {
                break;
            }
            for c in 0..3 {
                interior.points.iter().zip(&mut b).for_each(|(at, b)| *b = -grad[*at][c]);
                system.solve(&mut b)?;
                step.iter_mut().zip(&b).for_each(|(d, v)| d[c] = *v);
            }
            if step.iter().all(|d| *d == [0.0; 3]) {
                break;
            }
            let mut s = opts.strength.min(limit(&interior, ctrl, &current, &step, opts.tolerance));
            if !(s > 0.0) {
                break;
            }
            let longest = step.iter().flatten().fold(0.0, |m: f64, x| m.max(x.abs()));
            if s * longest <= MIN_STEP * size {
                break;
            }
            let mut taken = false;
            for _ in 0..MAX_HALVINGS {
                let mut candidate = current.clone();
                for (at, d) in interior.points.iter().zip(&step) {
                    let p = current[*at];
                    candidate[*at] = [p[0] + s * d[0], p[1] + s * d[1], p[2] + s * d[2]];
                }
                let e = self.energy_gradient(&candidate, &mut grad);
                if e < now {
                    current = candidate;
                    trace.push(e.max(0.0));
                    taken = true;
                    break;
                }
                s *= 0.5;
                if s <= MIN_STEP {
                    break;
                }
            }
            if !taken {
                break;
            }
        }
        let movement = interior.points.iter().map(|at| dist(ctrl[*at], current[*at])).fold(0.0, f64::max);
        let energy_after = trace.last().copied().unwrap_or(energy_before);
        Ok((current, FairReport { energy_before, energy_after, steps: trace.len() as u32, movement, energy_trace: trace }))
    }
}

/// The largest fraction s ≤ 1 of the step `d` that keeps every interior point within `tolerance` of `input`:
/// ‖Δ + s·d‖ ≤ tol, the positive root of a quadratic in s.
fn limit(interior: &Interior, input: &[Vec3], current: &[Vec3], d: &[Vec3], tolerance: f64) -> f64 {
    let mut s = 1.0_f64;
    for (at, dv) in interior.points.iter().zip(d) {
        let a = dot(*dv, *dv);
        if a <= 0.0 {
            continue;
        }
        let delta = sub(current[*at], input[*at]);
        let b = 2.0 * dot(delta, *dv);
        let c = dot(delta, delta) - tolerance * tolerance;
        let disc = b * b - 4.0 * a * c;
        let root = if disc >= 0.0 { (-b + disc.sqrt()) / (2.0 * a) } else { 0.0 };
        // A root that is no number stops the run rather than leaking into a control point.
        s = s.min(if root.is_nan() { 0.0 } else { root.max(0.0) });
    }
    (s * TOLERANCE_SLACK).clamp(0.0, 1.0)
}

/// Fairs a control net: the interior moves, the held layers stay bit-identical. A net whose held layers are the whole of it
/// comes back unmoved.
pub fn fair_net(net: &ControlNet, opts: &FairOptions) -> Result<Fair, Why> {
    if let Some(bad) = options_error(opts) {
        return Err(bad);
    }
    let n = Net::new(net)?;
    let keep = if opts.keep_edges { 2 } else { 1 };
    if net.count.iter().any(|c| *c > 1 && *c <= 2 * keep) {
        return Ok(Fair { points: net.points.clone(), report: n.unmoved()?, moved: false });
    }
    let (points, report) = n.fair(opts)?;
    Ok(Fair { points, report, moved: true })
}

/// Several faces' reports as one: energies summed, the longest run, the largest movement, the trace summed step by step (a
/// face that stopped early keeps its last energy).
pub fn combined_report(reports: &[FairReport]) -> FairReport {
    let longest = reports.iter().map(|r| r.energy_trace.len()).max().unwrap_or(0);
    FairReport {
        energy_before: reports.iter().fold(0.0, |s, r| s + r.energy_before),
        energy_after: reports.iter().fold(0.0, |s, r| s + r.energy_after),
        steps: reports.iter().map(|r| r.steps).max().unwrap_or(0),
        movement: reports.iter().map(|r| r.movement).fold(0.0, f64::max),
        energy_trace: (0..longest).map(|k| reports.iter().fold(0.0, |s, r| s + r.energy_trace.get(k).unwrap_or(&r.energy_after))).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn numbers(v: &Value) -> Vec<f64> {
        v.as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect()
    }
    fn points(v: &Value) -> Vec<Vec3> {
        v.as_array().unwrap().iter().map(|p| numbers(p).try_into().unwrap()).collect()
    }
    fn pair(v: &Value) -> [usize; 2] {
        [0, 1].map(|k| v[k].as_u64().unwrap() as usize)
    }
    fn options(strength: f64, iterations: u32, keep_edges: bool, tolerance: f64) -> FairOptions {
        FairOptions { strength, iterations, keep_edges, tolerance }
    }
    fn curve(degree: usize, knots: &[f64], points: Vec<Vec3>) -> ControlNet {
        ControlNet { degree: [degree, 0], knots: [knots.to_vec(), vec![0.0, 1.0]], count: [points.len(), 1], points }
    }

    /// Numbers of the TypeScript that this file was translated from, which NuoCAD no longer has.
    #[test]
    fn fairs_the_recorded_nets() {
        let cases: Value = serde_json::from_str(include_str!("../vectors/fair.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let (name, net, o, want) = (&case["name"], &case["net"], &case["options"], &case["fair"]);
            let given = ControlNet {
                degree: pair(&net["degree"]),
                knots: [numbers(&net["knots"][0]), numbers(&net["knots"][1])],
                count: pair(&net["count"]),
                points: points(&net["points"]),
            };
            let iterations = o["iterations"].as_u64().unwrap() as u32;
            let o = options(o["strength"].as_f64().unwrap(), iterations, o["keepEdges"].as_bool().unwrap(), o["tolerance"].as_f64().unwrap());
            let got = fair_net(&given, &o).unwrap();
            assert_eq!(got.moved, want["moved"].as_bool().unwrap(), "{name}");
            for (a, b) in got.points.iter().zip(points(&want["points"])) {
                assert!(dist(*a, b) < 1e-9, "{name}: {a:?} {b:?}");
            }
            let report = &want["report"];
            assert_eq!(u64::from(got.report.steps), report["steps"].as_u64().unwrap(), "{name}");
            let near = |a: f64, b: f64| assert!((a - b).abs() <= 1e-9 * (1.0 + got.report.energy_before), "{name}: {a} {b}");
            near(got.report.energy_before, report["energyBefore"].as_f64().unwrap());
            near(got.report.energy_after, report["energyAfter"].as_f64().unwrap());
            near(got.report.movement, report["movement"].as_f64().unwrap());
            let trace = numbers(&report["energyTrace"]);
            assert_eq!(got.report.energy_trace.len(), trace.len(), "{name}");
            got.report.energy_trace.iter().zip(trace).for_each(|(a, b)| near(*a, b));
        }
    }

    #[test]
    fn a_bumped_line_comes_back_and_its_ends_stay() {
        let knots = [0.0, 0.0, 0.0, 0.0, 1.0, 3.0, 5.0, 9.0, 9.0, 9.0, 9.0];
        let line: Vec<Vec3> = (0..7).map(|i| (knots[i + 1] + knots[i + 2] + knots[i + 3]) / 3.0).map(|t| [4.0 * t, 5.0 - 2.5 * t, 3.0 * t]).collect();
        let mut rough = line.clone();
        rough[2][2] += 3.0;
        rough[4][0] -= 1.25;
        let got = fair_net(&curve(3, &knots, rough.clone()), &options(1.0, 8, false, 100.0)).unwrap();
        assert_eq!([got.points[0], got.points[6]], [rough[0], rough[6]]);
        got.points.iter().zip(&line).for_each(|(a, b)| assert!(dist(*a, *b) < 1e-6));
        assert!(got.report.energy_after < 1e-9 * got.report.energy_before);
    }

    #[test]
    fn a_fair_curve_stays_where_it_is() {
        let knots = [0.0, 0.0, 0.0, 0.0, 1.0, 2.0, 3.0, 4.0, 4.0, 4.0, 4.0];
        let line: Vec<Vec3> = (0..7).map(|i| (knots[i + 1] + knots[i + 2] + knots[i + 3]) / 3.0).map(|t| [1.0 + 5.0 * t, 2.0 - t, 3.0 + 0.5 * t]).collect();
        let got = fair_net(&curve(3, &knots, line), &options(1.0, 20, false, 10.0)).unwrap();
        assert!(got.report.energy_after <= got.report.energy_before && got.report.movement < 1e-9);
    }

    #[test]
    fn hostile_inputs_are_refused() {
        let knots = [0.0, 0.0, 0.0, 0.0, 1.0, 2.0, 3.0, 3.0, 3.0, 3.0];
        let ctrl: Vec<Vec3> = (0..6).map(|i| [f64::from(i), f64::from(i % 2), 0.0]).collect();
        let refused = |net: ControlNet, o: FairOptions, word: &str| {
            let why = fair_net(&net, &o).unwrap_err();
            assert!(why.contains(word), "{why}");
        };
        let ok = options(1.0, 4, false, 10.0);
        for bad in [0.0, -0.5, 1.5, f64::NAN, f64::INFINITY] {
            refused(curve(3, &knots, ctrl.clone()), options(bad, 4, false, 10.0), "strength");
        }
        for bad in [0, 1001] {
            refused(curve(3, &knots, ctrl.clone()), options(1.0, bad, false, 10.0), "iterations");
        }
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            refused(curve(3, &knots, ctrl.clone()), options(1.0, 4, false, bad), "tolerance");
        }
        let mut off = ctrl.clone();
        off[2][0] = f64::NAN;
        refused(curve(3, &knots, off), ok, "finite");
        refused(curve(3, &knots[..9], ctrl.clone()), ok, "knots");
        refused(curve(3, &[0.0, 0.0, 0.0, 0.0, 2.0, 1.0, 3.0, 4.0, 4.0, 4.0], ctrl.clone()), ok, "decrease");
        refused(curve(17, &[[0.0; 18], [1.0; 18]].concat(), vec![[0.0; 3]; 18]), ok, "degree 17");
        refused(curve(3, &[0.0, 0.0, 0.0, 0.0, 0.5, 0.5, 0.5, 1.0, 1.0, 1.0], ctrl), ok, "singular");
        refused(curve(2, &[0.0, 0.0, 0.0, 1.0, 1.0, 1.0], vec![[0.0; 3], [5.0, 2.0, 0.0], [10.0, 0.0, 1.0]]), ok, "at least two interior");
        // A net of 129 × 129 points of degree 1.
        let wide: Vec<f64> = [0.0].into_iter().chain((0..129).map(|i| f64::from(i) / 128.0)).chain([1.0]).collect();
        refused(ControlNet { degree: [1, 1], knots: [wide.clone(), wide], count: [129, 129], points: vec![[0.0; 3]; 129 * 129] }, ok, "too many");
    }

    #[test]
    fn several_reports_are_summed() {
        let report = |energy_before, energy_after, steps, movement, energy_trace| FairReport { energy_before, energy_after, steps, movement, energy_trace };
        let sum = combined_report(&[report(10.0, 2.0, 2, 0.5, vec![5.0, 2.0]), report(4.0, 1.0, 1, 0.25, vec![1.0])]);
        assert_eq!(sum, report(14.0, 3.0, 2, 0.5, vec![6.0, 3.0]));
    }
}
