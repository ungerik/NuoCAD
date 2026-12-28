//! Whether two edges or faces that meet only touch.

use super::places::{LIE_TOLERANCE_MM, parameter_lines, point_on_face, same, told};
use crate::fault::{Fault, Result};
use crate::parts::normal_near;
use crate::trace;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::js::sort_by;
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::{along, cross, dot, length, scale, sub, unit};
use nuocad_kernel_occt::{Kind, Shape, Shapes};

/// The sine of the angle under which two curves that meet can count as running the same way there.
const TOUCH_SINE: f64 = 0.01;
/// How far two curves that touch may overlap (mm). A true touch measures below 1e-12; this leaves room for a design whose
/// numbers are rounded.
const TOUCH_DEPTH_MM: f64 = EPS;
/// The shortest way from a point where two curves meet at which their distance still tells an overlap (mm).
const OVERLAP_STEP_MM: f64 = 0.01;
/// How far on, in parts of the edge, two curves that touch are looked at to have parted.
const PART_STEPS: [f64; 5] = [0.02, 0.04, 0.08, 0.16, 0.32];
/// Two places nearer to each other are one to OCCT (Precision::Confusion).
const SAME_POINT_MM: f64 = 1e-7;

/// Where on an edge a point lies, from 0 at its start to 1 at its end, none off the edge.
fn edge_parameter(edge: &Shape, p: Vec3) -> Result<Option<f64>> {
    let [start, end] = edge.ends()?;
    Ok(if same(start, p) {
        Some(0.0)
    } else if same(end, p) {
        Some(1.0)
    } else {
        edge.place_of(p, EPS)?
    })
}

/// The place `t` of an edge, a closed edge running on past its start; none past an end.
fn on_edge(closed: bool, t: f64) -> Option<f64> {
    if closed { Some(t - t.floor()) } else { (0.0..=1.0).contains(&t).then_some(t) }
}

/// Whether two faces that meet do so only where they touch, and neither runs through the other between those places: the wall
/// of a bore that is wider in its middle than at its ends.
pub fn only_touch(a: &Shape, b: &Shape) -> Result<bool> {
    if touch_points(a, b, false)?.is_none() {
        return Ok(false);
    }
    for (x, y) in [(a, b), (b, a)] {
        if reaches_past(x, y, 1.0)? && reaches_past(x, y, -1.0)? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Into how many parts each range of a face's parameters is cut to look for the places nearest to passing another face, and
/// each span of a spline surface at least.
const REACH_GRID: usize = 12;
const REACH_SPAN: usize = 4;
/// How many of these places are followed uphill, and one more for each span of the surface.
const REACH_STARTS: usize = 4;

/// Whether a place on `face` lies in front of `other` (`sign` 1) or behind it (−1), straight over it, by more than two faces
/// that touch may overlap.
fn reaches_past(face: &Shape, other: &Shape, sign: f64) -> Result<bool> {
    let over = |u: f64, v: f64| -> Result<f64> {
        if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
            return Ok(f64::NEG_INFINITY);
        }
        trace::in_time()?;
        let p = face.face_point(u, v)?;
        let foot = other.nearest(p)?.ok_or_else(|| Fault::Plain("the kernel could not tell how two faces of the rounded body lie to each other".into()))?;
        let n = normal_near(other, foot)?;
        let off = sub(p, foot);
        Ok(if length(cross(off, n)) < LIE_TOLERANCE_MM { sign * dot(off, n) } else { f64::NEG_INFINITY })
    };
    let past = |value: f64, u: f64, v: f64| -> Result<bool> { Ok(value > TOUCH_DEPTH_MM && point_on_face(face, u, v)?.is_some()) };
    let [us, vs] = parameter_lines(face, REACH_GRID, REACH_SPAN)?;
    let size = us.len();
    let mut grid = Vec::with_capacity(size * vs.len());
    for v in &vs {
        for u in &us {
            let here = over(*u, *v)?;
            if past(here, *u, *v)? {
                return Ok(true);
            }
            grid.push(here);
        }
    }
    let is_top = |k: usize| {
        let (i, j) = (k % size, k / size);
        (j.saturating_sub(1)..=(j + 1).min(vs.len() - 1)).all(|j| (i.saturating_sub(1)..=(i + 1).min(size - 1)).all(|i| grid[j * size + i] <= grid[k]))
    };
    let mut tops: Vec<usize> = (0..grid.len()).filter(|k| grid[*k] > f64::NEG_INFINITY && is_top(*k)).collect();
    sort_by(&mut tops, |a, b| grid[*b].total_cmp(&grid[*a]));
    let gap = |lines: &[f64], i: usize| {
        let next = lines.get(i + 1).copied().unwrap_or(0.0);
        let before = if i > 0 { lines[i - 1] } else { 1.0 };
        (next - lines[i]).max(lines[i] - before)
    };
    let most = (REACH_STARTS + size.max(vs.len())).saturating_sub(REACH_GRID + 1);
    for k in tops.into_iter().take(most) {
        let (i, j) = (k % size, k / size);
        let (mut u, mut v, mut best) = (us[i], vs[j], grid[k]);
        let mut step = 0.5;
        while step > 1e-4 {
            let (du, dv) = (step * gap(&us, i), step * gap(&vs, j));
            // A few steps of each size: more only where the last ones went uphill.
            for _ in 0..8 {
                let mut moved = false;
                for (a, b) in [(du, 0.0), (-du, 0.0), (0.0, dv), (0.0, -dv)] {
                    let here = over(u + a, v + b)?;
                    if here <= best {
                        continue;
                    }
                    (u, v, best, moved) = (u + a, v + b, here, true);
                    if past(best, u, v)? {
                        return Ok(true);
                    }
                }
                if !moved {
                    break;
                }
            }
            step /= 2.0;
        }
    }
    Ok(false)
}

/// An edge and a place on it, from 0 to 1.
struct EdgePlace<'a> {
    edge: &'a Shape,
    closed: bool,
    t: f64,
}

/// How deep the curves of two edges overlap that meet at `at` of the first, running nearly the same way there. From how far
/// the first is off the second a short way before and after that point: by the angle between them once to the one side and
/// once to the other, by their curvature both times to the same. Two large curves cross at a tiny angle and still overlap by
/// much.
fn overlap_depth(at: &EdgePlace, other: &Shape) -> Result<f64> {
    let theirs = other.curve()?.closed;
    let off = |t: f64| -> Result<Option<Vec3>> {
        let Some(t) = on_edge(at.closed, t) else { return Ok(None) };
        let p = at.edge.point_at(t)?;
        let Some(foot) = other.nearest(p)? else { return Ok(None) };
        // Past the end of the other edge its nearest point is that end, and says nothing.
        Ok(match edge_parameter(other, foot)? {
            Some(along) if theirs || (along > 0.0 && along < 1.0) => Some(sub(p, foot)),
            _ => None,
        })
    };
    let t = at.t;
    let long = at.edge.length()?;
    // A short way on the shorter of the two, so that neither turns far on it.
    let mut step = 0.02 * 1.0_f64.min(other.length()? / long);
    let (mut before, mut after) = (off(t - step)?, off(t + step)?);
    // Near an end of either edge both sides are there only a shorter way off.
    while (before.is_none() || after.is_none()) && step * long > 2.0 * OVERLAP_STEP_MM {
        step /= 2.0;
        (before, after) = (off(t - step)?, off(t + step)?);
    }
    let depth = |angle: f64, curve: f64| angle.powi(2) / (4.0 * curve.abs().max(1e-12));
    let signed = |v: Vec3, to: Vec3| {
        let d = dot(to, v);
        length(v) * if d == 0.0 { 0.0 } else { d.signum() }
    };
    if let (Some(before), Some(after)) = (before, after) {
        let (a, b) = (signed(before, before), signed(after, before));
        return Ok(depth((a - b) / 2.0, (a + b) / 2.0));
    }
    // At the very end there is only one side: the same from one step and two steps that way.
    for way in [step, -step] {
        let (Some(one), Some(two)) = (off(t + way)?, off(t + 2.0 * way)?) else { continue };
        let (a, b) = (signed(one, one), signed(two, one));
        return Ok(depth((4.0 * a - b) / 2.0, (b - 2.0 * a) / 2.0));
    }
    // Too short to tell, or both end here: no touch that is known to be one.
    Ok(f64::INFINITY)
}

/// Whether a corner, where the edges `ends` of one shape end, only touches the edge `on` of `other`: none of them runs on
/// along that edge, nor, where `other` is a face, over it.
fn corner_touches(ends: &[EdgePlace], on: &EdgePlace, p: Vec3, other: &Shape, is_face: bool) -> Result<bool> {
    let u = unit(on.edge.tangent_at(on.t)?);
    let mut ways = Vec::new();
    for x in ends {
        ways.push(scale(unit(x.edge.tangent_at(x.t)?), if x.t == 0.0 { 1.0 } else { -1.0 }));
    }
    if ways.iter().any(|d| length(cross(*d, u)) <= TOUCH_SINE) {
        return Ok(false);
    }
    if !is_face {
        return Ok(true);
    }
    let n = normal_near(other, p)?;
    let side = unit(cross(n, u));
    let off = |k: f64| -> Result<f64> { told(other.point_distance(along(p, side, k))?) };
    let onto = if off(1e-3)? <= off(-1e-3)? { 1.0 } else { -1.0 };
    Ok(ways.iter().all(|d| dot(*d, n).abs() > TOUCH_SINE || onto * dot(*d, side) < 0.0))
}

/// For how many places two shapes meet at there is room at first.
const MEETINGS: usize = 64;

/// At how many points two edges or faces that meet touch, or none when they meet in another way: they touch where an edge of
/// one meets an edge of the other at a single point, both running the same way there, or where a corner of one lies on an
/// edge of the other. With `ends`, for edges, corners the two share are passed over.
pub fn touch_points(a: &Shape, b: &Shape, ends: bool) -> Result<Option<usize>> {
    let Some((mut places, count)) = a.nearest_places(b, MEETINGS)? else { return Ok(None) };
    if count > places.len() {
        let Some((all, _)) = a.nearest_places(b, count)? else { return Ok(None) };
        places = all;
    }
    let (ours, theirs) = (a.explore(Kind::Edge)?, b.explore(Kind::Edge)?);
    let mut corners = Shapes::new();
    if ends {
        let others = b.explore(Kind::Vertex)?;
        corners.extend(a.explore(Kind::Vertex)?.into_iter().filter(|v| others.iter().any(|w| w.is_same(v))));
    }
    let mut points = 0;
    'places: for p in places {
        trace::in_time()?;
        for v in &corners {
            if told(v.point_distance(p)?)? < EPS {
                continue 'places;
            }
        }
        let xs = through(&ours, p)?;
        let ys = through(&theirs, p)?;
        if !touch_at(&xs, &ys)? && !corner_at(&xs, &ys, p, b, !ends)? && !corner_at(&ys, &xs, p, a, !ends)? {
            return Ok(None);
        }
        points += 1;
    }
    Ok(Some(points))
}

fn through(edges: &[Shape], p: Vec3) -> Result<Vec<EdgePlace<'_>>> {
    let mut out = Vec::new();
    for edge in edges {
        if let Some(t) = edge_parameter(edge, p)? {
            out.push(EdgePlace { edge, closed: edge.curve()?.closed, t });
        }
    }
    Ok(out)
}

/// Whether some edges touch where they all pass: at a point, not along a stretch. To either side they part, two curves of
/// nearly the same radius only farther on.
fn touch_at(xs: &[EdgePlace], ys: &[EdgePlace]) -> Result<bool> {
    for x in xs {
        for y in ys {
            let (u, v) = (unit(x.edge.tangent_at(x.t)?), unit(y.edge.tangent_at(y.t)?));
            if length(cross(u, v)) > TOUCH_SINE || overlap_depth(x, y.edge)? > TOUCH_DEPTH_MM {
                continue;
            }
            let mut parted = true;
            for way in [-1.0, 1.0] {
                if !parted || on_edge(x.closed, x.t + way * PART_STEPS[0]).is_none() {
                    continue;
                }
                parted = false;
                for step in PART_STEPS {
                    if let Some(t) = on_edge(x.closed, x.t + way * step)
                        && told(y.edge.point_distance(x.edge.point_at(t)?)?)? >= SAME_POINT_MM
                    {
                        parted = true;
                        break;
                    }
                }
            }
            if parted {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn corner_at(ends: &[EdgePlace], on: &[EdgePlace], p: Vec3, other: &Shape, is_face: bool) -> Result<bool> {
    let is_end = |x: &EdgePlace| !x.closed && (x.t == 0.0 || x.t == 1.0);
    let [on] = on else { return Ok(false) };
    if ends.is_empty() || !ends.iter().all(is_end) || is_end(on) {
        return Ok(false);
    }
    corner_touches(ends, on, p, other, is_face)
}
