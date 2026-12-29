//! The walls of helical and twisted sweeps, and what a boolean of bodies with them must not be asked. Translated from
//! src/kernel/replicad.ts: `screwSurface`, `hasScrewWall`, `windings`, `woundAgainst` and `goesRound`; what each limit was
//! measured on is written there.

use crate::fault::Result;
use crate::parts::faces_of;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::js::hypot;
use nuocad_kernel_geom::vec3::{add, along, cross, dist, dot, length, scale, sub};
use nuocad_kernel_occt::{Kind, Shape, Surface};
use std::collections::HashMap;
use std::f64::consts::PI;

/// How near two surfaces count as one in a boolean on a helical sweep (mm): a helical wall lies this close to the cylinder
/// it stands for, and with no tolerance OCCT loses a groove whose inner wall lies on its bore.
pub const SCREW_FUZZY_MM: f64 = 1e-5;
pub const WOUND_AGAINST: &str = "two bodies of the same reach twisted about one axis in opposite hands cross at too many edges for the kernel; make one of the two about 1% larger or smaller";
/// The most two bars of one reach may turn against each other about a shared axis (degrees). Past it OCCT mostly answers a
/// wrong solid, or does not come back.
const MOST_AGAINST_DEG: f64 = 270.0;
/// The steps the angle a wall takes up is summed in.
const WALL_STEPS: usize = 32;

/// Whether a face lies on the wall of a helical or twisted sweep: a B-spline whose second direction is the screw motion's
/// own (degree 5, every inner knot three times). OCCT's own sweeps, lofts and fits make none such.
pub fn is_screw(f: &Shape) -> Result<bool> {
    if f.surface()? != Surface::Spline {
        return Ok(false);
    }
    let s = f.spline()?;
    if s.degree[1] != 5 || s.knots[1] < 3 {
        return Ok(false);
    }
    let [_, v] = f.knots()?;
    Ok(v[1..v.len() - 1].iter().all(|(_, repeats)| *repeats == 3))
}

/// Whether a shape has such a wall.
pub fn has_screws(shape: &Shape) -> Result<bool> {
    for f in faces_of(shape)? {
        if is_screw(&f)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// How a wall turns about a straight path.
struct Winding {
    on: Vec3,
    axis: Vec3,
    /// How far its two corners are from the axis, and where they would be turned back to height 0 (from the axis, square to it).
    reaches: [f64; 2],
    corners: [Vec3; 2],
    /// How far it turns, in radians a mm along the axis, right-handed about it.
    rate: f64,
    /// From where to where along the axis there is any of it.
    from: f64,
    to: f64,
    /// The angle it takes up from one corner to the other seen from the axis (radians, right-handed about it).
    wide: f64,
}

impl Winding {
    fn reach(&self) -> f64 {
        self.reaches[0].max(self.reaches[1])
    }
    /// Whether two turn about one axis.
    fn same(&self, other: &Self) -> bool {
        dot(self.axis, other.axis).abs() > 1.0 - 1e-9 && dist(self.on, other.on) <= 1e-3 * self.reach()
    }
}

/// The windings of a shape's walls of helical sweeps and of twisted sweeps along a straight path.
fn windings(shape: &Shape) -> Result<Vec<Winding>> {
    let mut walls = Vec::new();
    for f in faces_of(shape)? {
        if is_screw(&f)? {
            walls.push(f);
        }
    }
    let mut ends = Vec::new();
    if !walls.is_empty() {
        for v in shape.explore(Kind::Vertex)? {
            ends.push(v.point()?);
        }
    }
    let mut out = Vec::new();
    for wall in &walls {
        out.extend(winding(wall, &ends)?);
    }
    Ok(out)
}

/// `ends`: the corners of the body.
fn winding(wall: &Shape, ends: &[Vec3]) -> Result<Option<Winding>> {
    let (whole, left) = (wall.whole_range()?, wall.range()?);
    // Two steps a span: a span turns by 30 degrees at the most.
    let n = 2 * (wall.spline()?.knots[1] as usize - 1);
    let ([u0, u1], [v0, v1]) = (whole.u, whole.v);
    let dv = (v1 - v0) / n as f64;
    let mut sides = [Vec::with_capacity(n + 1), Vec::with_capacity(n + 1)];
    for (side, u) in sides.iter_mut().zip([u0, u1]) {
        for i in 0..=n {
            side.push(wall.surface_point([u, v0 + i as f64 * dv])?);
        }
    }
    let [a, b] = sides;
    // From one corner to the other, which only turns: its changes are square to the axis.
    let chord: Vec<Vec3> = a.iter().zip(&b).map(|(p, q)| sub(*q, *p)).collect();
    let change: Vec<Vec3> = chord.windows(2).map(|w| sub(w[1], w[0])).collect();
    let across = cross(change[0], change[1]);
    let size = length(across);
    if !(size > 1e-12) {
        return Ok(None);
    }
    let mut axis = scale(across, 1.0 / size);
    if dot(axis, sub(a[n], a[0])) < 0.0 {
        axis = scale(axis, -1.0);
    }
    if change.iter().any(|c| dot(*c, axis).abs() > 1e-6 * (1.0 + length(*c))) {
        return Ok(None);
    }
    let flat = |p: Vec3| along(p, axis, -dot(p, axis));
    let angle = |p: Vec3, q: Vec3| dot(cross(p, q), axis).atan2(dot(p, q));
    // The point the corners turn about, from the step that turns most: along a curve drawn straight the steps differ.
    let steps: Vec<f64> = chord.windows(2).map(|w| angle(flat(w[0]), flat(w[1]))).collect();
    let most = (0..steps.len()).fold(0, |k, i| if steps[i].abs() > steps[k].abs() { i } else { k });
    let (p, q) = (flat(a[most]), flat(a[most + 1]));
    let on = along(scale(add(p, q), 0.5), cross(axis, sub(q, p)), 0.5 / (steps[most] / 2.0).tan());
    let turn = steps.iter().fold(0.0, |sum, t| sum + t);
    let (pa, pb) = (sub(flat(a[0]), on), sub(flat(b[0]), on));
    // Step by step: an arc can take up more than half a turn.
    let du = (u1 - u0) / WALL_STEPS as f64;
    let mut seen = Vec::with_capacity(WALL_STEPS + 1);
    for i in 0..=WALL_STEPS {
        seen.push(sub(flat(wall.surface_point([u0 + i as f64 * du, v0])?), on));
    }
    let (low, high) = (dot(a[0], axis), dot(a[n], axis));
    // A cut leaves the wall's surface whole: what is left of it, and no further than the body's own corners reach.
    let height = |v: f64| -> Result<f64> { Ok(dot(wall.surface_point([u0, v])?, axis)) };
    let heights = || ends.iter().map(|e| dot(*e, axis));
    let from = height(left.v[0])?.max(heights().fold(f64::INFINITY, f64::min));
    let to = height(left.v[1])?.min(heights().fold(f64::NEG_INFINITY, f64::max));
    let rate = turn / (high - low);
    let back = |p: Vec3| along(scale(p, (-rate * low).cos()), cross(axis, p), (-rate * low).sin());
    Ok(Some(Winding {
        on,
        axis,
        reaches: [hypot(&pa), hypot(&pb)],
        corners: [back(pa), back(pb)],
        rate,
        from,
        to,
        wide: seen.windows(2).fold(0.0, |sum, w| sum + angle(w[0], w[1])),
    }))
}

/// A stretch along an axis where two walls turn against each other, and how fast.
struct Against {
    from: f64,
    to: f64,
    rate: f64,
}

/// Whether bodies have walls that go round one axis and turn about it in opposite hands, with corners at the same reach,
/// further than the kernel's boolean gets through: any two of the bodies, over all of the axis they share, since a path in
/// several pieces gives a wall for each.
pub fn wound_against(shapes: &[&Shape]) -> Result<bool> {
    let bodies = shapes.iter().map(|s| windings(s)).collect::<Result<Vec<_>>>()?;
    // By the body and the place in it.
    let mut known: HashMap<(usize, usize), bool> = HashMap::new();
    let mut round = |i: usize, k: usize| {
        *known.entry((i, k)).or_insert_with(|| {
            let x = &bodies[i][k];
            goes_round(k, &bodies[i], |w| x.same(w))
        })
    };
    // By axis, given by its first wall.
    let mut axes: Vec<(&Winding, Vec<Against>)> = Vec::new();
    for i in 0..bodies.len() {
        for j in i + 1..bodies.len() {
            for (kx, x) in bodies[i].iter().enumerate() {
                for (ky, y) in bodies[j].iter().enumerate() {
                    // Seen the other way along the axis a turn keeps its hand.
                    let level = || x.reaches.iter().any(|p| y.reaches.iter().any(|q| (p - q).abs() <= 1e-3 * p));
                    if !(x.rate * y.rate < 0.0) || !x.same(y) || !level() {
                        continue;
                    }
                    let at = axes.iter().position(|(a, _)| x.same(a)).unwrap_or_else(|| {
                        axes.push((x, Vec::new()));
                        axes.len() - 1
                    });
                    let (first, spans) = &mut axes[at];
                    let stretch = |w: &Winding| if dot(w.axis, first.axis) > 0.0 { (w.from, w.to) } else { (-w.to, -w.from) };
                    let ((x0, x1), (y0, y1)) = (stretch(x), stretch(y));
                    let (from, to, rate) = (x0.max(y0), x1.min(y1), x.rate.abs() + y.rate.abs());
                    // An outline of many walls has as many beside each other over one stretch.
                    if !(to > from) || spans.iter().any(|s| s.from <= from + 1e-6 && s.to >= to - 1e-6 && s.rate >= rate * (1.0 - 1e-6)) {
                        continue;
                    }
                    if round(i, kx) && round(j, ky) {
                        spans.push(Against { from, to, rate });
                    }
                }
            }
        }
    }
    Ok(axes.iter().any(|(_, spans)| {
        // At each height the fastest counts.
        let mut stops: Vec<f64> = spans.iter().flat_map(|s| [s.from, s.to]).collect();
        stops.sort_by(f64::total_cmp);
        let fastest = |low: f64, high: f64| spans.iter().filter(|s| s.from < high && s.to > low).fold(0.0, |m: f64, s| m.max(s.rate));
        let turn = stops.windows(2).fold(0.0, |sum, w| sum + (w[1] - w[0]) * fastest(w[0], w[1]));
        turn > MOST_AGAINST_DEG * PI / 180.0
    }))
}

/// Whether the outline a wall belongs to goes round the axis it turns about: a wire's or a flute's beside the axis takes up
/// no angle in all. `about`: whether a wall of the body turns about that axis; those of one outline meet at their corners.
fn goes_round(at: usize, walls: &[Winding], about: impl Fn(&Winding) -> bool) -> bool {
    let x = &walls[at];
    let mut left: Vec<&Winding> =
        walls.iter().enumerate().filter(|(k, w)| *k != at && about(w) && (w.rate / x.rate - 1.0).abs() < 1e-6).map(|(_, w)| w).collect();
    let mut outline = vec![x];
    let mut i = 0;
    while i < outline.len() {
        let w = outline[i];
        for k in (0..left.len()).rev() {
            if left[k].corners.iter().any(|p| w.corners.iter().any(|q| dist(*p, *q) <= 1e-3 * x.reach())) {
                outline.push(left.remove(k));
            }
        }
        i += 1;
    }
    // JavaScript's Math.sign is 0 for 0.
    let sign = |s: f64| if s == 0.0 { 0.0 } else { s.signum() };
    outline.iter().fold(0.0, |sum, w| sum + w.wide * sign(dot(x.axis, w.axis))).abs() > PI
}
