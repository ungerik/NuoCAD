//! Surfaces through drawn curves: round a loop of them, or through a network. Translated from `boundaryLoopSurface`,
//! `boundaryNetworkSurface`, `betweenCrossings`, `nearestParameter` and `offOuterCurve` of src/kernel/replicad.ts.

use super::Op;
use super::edges::digits;
use super::fill::{crown_points, holds, only_face, planar_fill};
use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points};
use crate::fault::{Explain, Result, refused};
use crate::parts::{free_edges, size_of};
use crate::trace;
use crate::wires::{chain_wire, in_space};
use nuocad_kernel_api::{BoundarySide, Frame, NamedPoint, NetworkCurve, PatchContinuity, ProfileSegment, Vec3};
use nuocad_kernel_geom::js::{number, rounded, sort_by};
use nuocad_kernel_geom::vec3::{dist, dot, sub, unit_or_zero};
use nuocad_kernel_occt::{Filling, Kind, Shape, compound, line, lofted, vertex};

/// Points along an edge, both ends included.
const QUARTERS: [f64; 5] = [0.0, 0.25, 0.5, 0.75, 1.0];

/// One curve of a loop.
struct Side<'a> {
    label: &'a str,
    continuity: PatchContinuity,
    ends: [Vec3; 2],
    edges: Vec<Shape>,
}

pub fn boundary_loop(frame: &Frame, sides: &[BoundarySide], crown: f64) -> Result<Named> {
    let summary = format!("{} curves, crown {}", sides.len(), number(crown));
    let op = Op { name: "boundary", input: &summary };
    if !(2..=4).contains(&sides.len()) {
        return Err(op.refused("a boundary patch runs through 2 to 4 curves"));
    }
    if !(-0.9..=3.0).contains(&crown) {
        return Err(op.refused("the crown must be between -0.9 and 3"));
    }
    if crown != 0.0 && sides.len() > 2 {
        return Err(op.unsupported("not supported yet: a crown on a patch through three or four curves (it is the flat patch of its sides)"));
    }
    looped(frame, sides, crown, op).explain("boundary", || summary.clone())
}

fn looped(frame: &Frame, sides: &[BoundarySide], crown: f64, op: Op) -> Result<Named> {
    let world = |p| in_space(frame, p);
    let mut curves = Vec::new();
    for s in sides {
        let ends = s.chain.first().and_then(ProfileSegment::ends).zip(s.chain.last().and_then(ProfileSegment::ends));
        let ((from, _), (_, to)) = ends.ok_or_else(|| refused("boundary", "a whole circle is closed: a boundary must be one side of the loop", "boundary"))?;
        let ends = [world(from), world(to)];
        if dist(ends[0], ends[1]) < 1e-9 {
            return Err(op.refused(format!("curve {} is closed: a boundary must be one side of the loop", s.label)));
        }
        let edges = chain_wire("extrudeSheet", &s.chain, world, frame.normal, op.input)?.explore(Kind::Edge)?;
        curves.push(Side { label: &s.label, continuity: s.continuity, ends, edges });
    }
    // The edges round the loop, each with how the surface leaves it.
    let mut round: Vec<(Shape, PatchContinuity)> = Vec::new();
    let edges_of = |c: &Side| c.edges.iter().map(|e| (e.clone(), c.continuity)).collect::<Vec<_>>();
    if let [a, b] = &curves[..] {
        // The two sides of a bridge, joined end to end the way that does not twist.
        let [mut b0, mut b1] = b.ends;
        if dist(a.ends[0], b0) + dist(a.ends[1], b1) > dist(a.ends[0], b1) + dist(a.ends[1], b0) {
            std::mem::swap(&mut b0, &mut b1);
        }
        round.extend(edges_of(a));
        if dist(a.ends[1], b1) > 1e-9 {
            round.push((line(a.ends[1], b1)?, PatchContinuity::G0));
        }
        round.extend(edges_of(b));
        if dist(b0, a.ends[0]) > 1e-9 {
            round.push((line(b0, a.ends[0])?, PatchContinuity::G0));
        }
    } else {
        // Round the loop end to end, in the order given (each may run either way).
        let tol = (curves.iter().map(|c| dist(c.ends[0], c.ends[1])).fold(f64::NEG_INFINITY, f64::max) * 1e-4).max(1e-6);
        for (i, c) in curves.iter().enumerate() {
            let next = &curves[(i + 1) % curves.len()];
            let gap = c.ends.iter().flat_map(|p| next.ends.iter().map(|q| dist(*p, *q))).fold(f64::INFINITY, f64::min);
            if gap > tol {
                let gap = rounded(gap, 4);
                return Err(op.refused(format!("curve {} ends {gap} mm from where {} starts: list the curves in loop order", c.label, next.label)));
            }
        }
        round.extend(curves.iter().flat_map(edges_of));
    }
    let flat = planar_fill(&round.iter().map(|x| x.0.clone()).collect::<Vec<_>>(), true)?;
    let mut face = flat.ok_or_else(|| op.refused("the curves do not close one flat loop: list them in loop order"))?;
    // Facing along the sketch's normal, as a patch of the sketch's regions does.
    if dot(face.normal()?, frame.normal) < 0.0 {
        face = face.reversed()?;
    }
    if crown != 0.0 {
        // Leaving each curve along the sketch's plane (the flat face its support), the middle bowed by the crown.
        let mut fill = Filling::new()?;
        for (edge, continuity) in &round {
            fill.edge(edge, if holds(*continuity, op)? { Some(&face) } else { None }, true)?;
        }
        // Points along each curve: the crown's box is the loop's.
        let mut samples = Vec::new();
        for e in curves.iter().flat_map(|c| &c.edges) {
            samples.extend(e.points_at(&QUARTERS)?);
        }
        for p in crown_points(&face, &samples, crown, None)? {
            fill.point(p)?;
        }
        let bowed = trace::stage("fill", || fill.shape())?.ok_or_else(|| op.not_built("OCCT's filling could not bow the patch"))?;
        face = only_face(&bowed, op)?;
    }
    let shape = shell_of(std::slice::from_ref(&face))?;
    let mut named = Vec::new();
    for c in &curves {
        for e in &c.edges {
            named.push(NamedPoint { at: e.middle()?, role: format!("boundary|side:{}", c.label) });
        }
    }
    let topology = carried_topology(&shape, &[Placed { at: face_points(&face)?, role: "boundary".into() }], &named, 1e-3)?;
    Ok((shape, topology))
}

/// The most a network's crossing curves may miss each other by.
const MISS_MM: f64 = 0.01;
/// The furthest a network's surface may lie off an outer curve, and the same as a share of the network's size, for a small
/// one.
const GAP_MM: f64 = 0.5;
const GAP_SHARE: f64 = 0.05;
/// As many places where two curves come nearest each other as are read.
const MOST_CROSSINGS: usize = 1000;

/// A curve of a network as it is built: a wire of edges, or a point.
struct Curve<'a> {
    label: &'a str,
    of: Of,
    edges: Vec<Shape>,
}

enum Of {
    Wire(Shape),
    Point(Vec3),
}

impl Curve<'_> {
    const fn is_point(&self) -> bool {
        matches!(self.of, Of::Point(_))
    }
    fn distance(&self, other: &Self) -> Result<f64> {
        Ok(match (&self.of, &other.of) {
            (Of::Point(p), Of::Point(q)) => dist(*p, *q),
            (Of::Point(p), Of::Wire(w)) | (Of::Wire(w), Of::Point(p)) => w.point_distance(*p)?,
            (Of::Wire(a), Of::Wire(b)) => a.distance(b)?,
        })
    }
}

fn curve_of<'a>(c: &'a NetworkCurve, op: Op) -> Result<Curve<'a>> {
    Ok(match c {
        NetworkCurve::Point { point, label } => Curve { label, of: Of::Point(*point), edges: Vec::new() },
        NetworkCurve::Chain { frame, chain, label } => {
            let wire = chain_wire("extrudeSheet", chain, |p| in_space(frame, p), frame.normal, op.input)?;
            Curve { label, edges: wire.explore(Kind::Edge)?, of: Of::Wire(wire) }
        }
    })
}

/// A network's surface, and why it does not run along an outer curve, where it does not.
pub fn boundary_network(u: &[NetworkCurve], v: &[NetworkCurve]) -> Result<(Named, Option<String>)> {
    let summary = format!("{} u-curves, {} v-curves", u.len(), v.len());
    let op = Op { name: "boundary", input: &summary };
    if u.len() < 2 {
        return Err(op.refused("a network needs two or more u-curves"));
    }
    if v.len() == 1 {
        return Err(op.refused("a network needs two or more v-curves, or none"));
    }
    network(u, v, op).explain("boundary", || summary.clone())
}

fn network(u: &[NetworkCurve], v: &[NetworkCurve], op: Op) -> Result<(Named, Option<String>)> {
    let mut us = u.iter().map(|c| curve_of(c, op)).collect::<Result<Vec<_>>>()?;
    let mut vs = v.iter().map(|c| curve_of(c, op)).collect::<Result<Vec<_>>>()?;
    // Every u-curve crosses every v-curve (a point lies on it).
    for a in &us {
        for b in &vs {
            let miss = a.distance(b)?;
            if !(miss <= MISS_MM) {
                let miss = if miss.is_finite() { rounded(miss, 4) } else { "an unknown distance".into() };
                let (a, b) = (a.label, b.label);
                return Err(op.refused(format!("{a} and {b} miss each other by {miss} mm (at most {MISS_MM}): every u-curve must cross every v-curve")));
            }
        }
    }
    let filled = if let (Some(v0), Some(v1), Some(u0), Some(u1)) = (vs.first(), vs.last(), us.first(), us.last()) {
        // Between u and v the surface spans the part of each curve between the outer ones it crosses, however far it runs
        // past.
        let cut = us.iter().map(|c| between_crossings(c, [v0, v1])).collect::<Result<Vec<_>>>()?;
        let cut_v = vs.iter().map(|c| between_crossings(c, [u0, u1])).collect::<Result<Vec<_>>>()?;
        us.iter_mut().zip(cut).chain(vs.iter_mut().zip(cut_v)).for_each(|(c, edges)| c.edges = edges);
        trace::stage("fill", || spanned(&us, &vs, op))?
    } else {
        trace::stage("loft", || loft_through(&us, op))?
    };
    let mut named = Vec::new();
    for c in us.iter().chain(&vs) {
        for e in &c.edges {
            named.push(NamedPoint { at: e.middle()?, role: format!("boundary|{}", c.label) });
        }
    }
    let faces = filled.explore(Kind::Face)?;
    if faces.is_empty() {
        return Err(op.not_built("the network made no face"));
    }
    let shape = shell_of(&faces)?.copied()?;
    let made = faces.iter().map(|f| Ok(Placed { at: face_points(f)?, role: "boundary".into() })).collect::<Result<Vec<_>>>()?;
    let topology = carried_topology(&shape, &made, &named, 1e-3)?;
    let off = match (&us[..], &vs[..]) {
        ([u0, .., u1], [v0, .., v1]) => off_outer_curve([u0, u1, v0, v1], &shape)?,
        _ => None,
    };
    trace::check("the surface runs along its outer curves", off.is_none());
    Ok(((shape, topology), off))
}

/// The curves of one direction alone, lofted through; a point first or last is an apex.
fn loft_through(us: &[Curve], op: Op) -> Result<Shape> {
    if let Some(inner) = us[1..us.len() - 1].iter().find(|c| c.is_point()) {
        return Err(op.refused(format!("{} is a point: only the first or last u-curve may be one", inner.label)));
    }
    let sections = us
        .iter()
        .map(|c| match &c.of {
            Of::Point(p) => vertex(*p),
            Of::Wire(w) => Ok(w.clone()),
        })
        .collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    lofted(&sections.iter().collect::<Vec<_>>(), us.len() == 2)?.ok_or_else(|| op.not_built("OCCT could not loft through the u-curves"))
}

/// The four outer curves bound the surface; the inner ones it passes through. A loop in one plane, every curve in it, is that
/// plane exactly.
fn spanned(us: &[Curve], vs: &[Curve], op: Op) -> Result<Shape> {
    let outer = [&us[0], &vs[vs.len() - 1], &us[us.len() - 1], &vs[0]];
    let inner: Vec<&Curve> = us[1..us.len() - 1].iter().chain(&vs[1..vs.len() - 1]).collect();
    if let Some(point) = inner.iter().find(|c| c.is_point()) {
        return Err(op.refused(format!("{} is a point: only an outer curve may collapse to one", point.label)));
    }
    if !outer.iter().any(|c| c.is_point()) {
        let round: Vec<Shape> = outer.iter().flat_map(|c| c.edges.iter().cloned()).collect();
        if let Some(flat) = planar_fill(&round, true)? {
            let (n, center) = (unit_or_zero(flat.normal()?), flat.center()?);
            let mut fits = true;
            for e in inner.iter().flat_map(|c| &c.edges) {
                fits = fits && !e.points_at(&QUARTERS)?.into_iter().any(|q| dot(sub(q, center), n).abs() > 1e-7);
            }
            trace::tried("the loop's plane", if fits { "taken" } else { "an inner curve leaves it" });
            if fits {
                return Ok(flat);
            }
        }
    }
    let mut fill = Filling::new()?;
    for c in outer {
        if let Of::Point(p) = &c.of {
            fill.point(*p)?;
        }
        for e in &c.edges {
            fill.edge(e, None, true)?;
        }
    }
    for e in inner.iter().flat_map(|c| &c.edges) {
        fill.edge(e, None, false)?;
    }
    fill.shape()?.ok_or_else(|| op.not_built("OCCT's filling could not span the network"))
}

/// The parameter in `[t0, t1]` where a distance is least: golden-section search beside the nearest of 256 samples, or the
/// sample itself where that is as near.
fn nearest_parameter(far: impl Fn(&[f64]) -> Result<Vec<f64>>, [t0, t1]: [f64; 2]) -> Result<(f64, f64)> {
    const SAMPLES: usize = 256;
    let at = |i: usize| t0 + ((t1 - t0) * i as f64) / SAMPLES as f64;
    let (mut best, mut least) = (0, f64::INFINITY);
    for (i, d) in far(&(0..=SAMPLES).map(at).collect::<Vec<_>>())?.into_iter().enumerate() {
        if d < least {
            (best, least) = (i, d);
        }
    }
    let g = (5.0_f64.sqrt() - 1.0) / 2.0;
    let (mut lo, mut hi) = (at(best.saturating_sub(1)), at((best + 1).min(SAMPLES)));
    for _ in 0..80 {
        let (x, y) = (hi - g * (hi - lo), lo + g * (hi - lo));
        let d = far(&[x, y])?;
        if d[0] < d[1] { hi = y } else { lo = x }
    }
    let t = (lo + hi) / 2.0;
    let d = far(&[t])?[0];
    Ok(if least <= d { (at(best), least) } else { (t, d) })
}

/// The part of a network curve between its crossings with the outer curves of the other direction: where the curve runs past
/// one, the edge there is cut at the crossing and those beyond it are left out. The edges as they are where it ends on both
/// crossings, and for a closed curve.
fn between_crossings(curve: &Curve, ends: [&Curve; 2]) -> Result<Vec<Shape>> {
    let Of::Wire(wire) = &curve.of else { return Ok(Vec::new()) };
    let edges = &curve.edges;
    let n = edges.len();
    let mut tips = Vec::new();
    for e in edges {
        let range = e.edge_range()?;
        let at = e.values_at(&range)?;
        tips.push((range, [at[0], at[1]]));
    }
    // Whether the curve runs an edge from its last parameter to its first: the end it shares with the edge beside it.
    let near = |p: Vec3, k: usize| dist(p, tips[k].1[0]).min(dist(p, tips[k].1[1]));
    let backwards: Vec<bool> = (0..n)
        .map(|i| {
            let [a, z] = tips[i].1;
            if i + 1 < n { near(a, i + 1) < near(z, i + 1) } else { i > 0 && near(z, i - 1) < near(a, i - 1) }
        })
        .collect();
    let (start, end) = (tips[0].1[usize::from(backwards[0])], tips[n - 1].1[usize::from(!backwards[n - 1])]);
    if dist(start, end) < 1e-6 {
        return Ok(edges.clone());
    }
    // Where each crossing lies along the curve: the number of its edge and the share of it before.
    let mut places = [0.0; 2];
    for (place, c) in places.iter_mut().zip(ends) {
        let mut points = match &c.of {
            Of::Point(p) => vec![*p],
            Of::Wire(w) => wire.nearest_places(w, MOST_CROSSINGS)?.map_or_else(Vec::new, |(points, _)| points),
        };
        // Of several, the one nearest an end of the curve.
        let from_end = |p: &Vec3| dist(*p, start).min(dist(*p, end));
        sort_by(&mut points, |a, b| from_end(a).total_cmp(&from_end(b)));
        let Some(&p) = points.first() else { return Ok(edges.clone()) };
        *place = if dist(p, start) <= 2.0 * MISS_MM {
            0.0
        } else if dist(p, end) <= 2.0 * MISS_MM {
            n as f64
        } else {
            let (mut best, mut least) = (0.0, f64::INFINITY);
            for (i, e) in edges.iter().enumerate() {
                let [t0, t1] = tips[i].0;
                let (t, d) = nearest_parameter(|at| Ok(e.values_at(at)?.into_iter().map(|q| dist(q, p)).collect()), [t0, t1])?;
                if d < least {
                    (best, least) = (i as f64 + if backwards[i] { t1 - t } else { t - t0 } / (t1 - t0), d);
                }
            }
            best
        };
    }
    let (first, last) = (places[0].min(places[1]), places[0].max(places[1]));
    if last - first < 1e-9 || (first == 0.0 && last == n as f64) {
        return Ok(edges.clone());
    }
    let mut out = Vec::new();
    for (i, e) in edges.iter().enumerate() {
        let (mut a, mut z) = ((first - i as f64).clamp(0.0, 1.0), (last - i as f64).clamp(0.0, 1.0));
        // A sliver left beside a joint bounds nothing: the edge it runs on into does.
        if z - a < 1e-6 {
            continue;
        }
        if a == 0.0 && z == 1.0 {
            out.push(e.clone());
            continue;
        }
        if backwards[i] {
            (a, z) = (1.0 - z, 1.0 - a);
        }
        let [t0, t1] = tips[i].0;
        out.push(e.edge_between(t0 + a * (t1 - t0), t0 + z * (t1 - t0))?);
    }
    Ok(out)
}

/// Why a network's surface does not run along one of its outer curves: its open edges lie further off the curve than half a
/// millimetre or that share of its size.
fn off_outer_curve(outer: [&Curve; 4], sheet: &Shape) -> Result<Option<String>> {
    let most = GAP_MM.min(GAP_SHARE * size_of(sheet)?);
    let free = free_edges(sheet)?;
    if free.is_empty() {
        return Ok(None);
    }
    let rim = compound(&free)?;
    for c in outer {
        let mut gap = 0.0_f64;
        for e in &c.edges {
            for p in e.points_at(&QUARTERS)? {
                gap = gap.max(rim.point_distance(p)?);
            }
        }
        if gap > most {
            let lies = if gap.is_finite() { format!("{} mm", digits(gap, 3)) } else { "too far".into() };
            let most = digits(most, 3);
            return Ok(Some(format!("{}: the surface can't be built closely enough along it (it lies {lies} off, at most {most} mm)", c.label)));
        }
    }
    Ok(None)
}
