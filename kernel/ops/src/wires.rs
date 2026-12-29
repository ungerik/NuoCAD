//! Loops, paths and chains of curves as wires. Translated from src/kernel/replicad.ts: `bezierEdge`, `sheetEdges`,
//! `bsplineEdge`, `segmentEdge`, `spaceEdge`, `loopWire`, `pathWire` and `chainWire`.

use crate::fault::{Fault, Result, refused};
use crate::limits::incomplete_curve;
use nuocad_kernel_api::{ProfileLoop, ProfileSegment, SpacePiece, Vec2, Vec3};
pub use nuocad_kernel_geom::frame::in_space;
use nuocad_kernel_geom::js::hypot;
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::profile::elevate;
use nuocad_kernel_geom::vec3::{cross, unit_or_zero};
use nuocad_kernel_occt::{Shape, arc, circle, circle_arc, line, smooth_spline, spline, wire};
use std::f64::consts::PI;

/// How far a sheet's free-form curve may move when its joins are made smooth: rounding only.
const SMOOTH_JOIN_MM: f64 = 1e-9;

/// A free-form segment's Bézier pieces as one B-spline whose inner knots have the degree's multiplicity. Pieces of a lower
/// degree are raised to the highest one. Its first and last poles are where the wire's neighbours meet it.
struct Joined {
    poles: Vec<Vec3>,
    /// Empty for a polynomial curve.
    weights: Vec<f64>,
    knots: Vec<(f64, i32)>,
    degree: usize,
}

fn joined(pieces: &[Vec<Vec2>], weights: Option<&[Vec<f64>]>, at: impl Fn(Vec2) -> Vec3, from: Vec2, to: Vec2) -> Joined {
    let degree = pieces.iter().map(|p| p.len().saturating_sub(1)).max().unwrap_or(0);
    let (mut poles, mut all) = (Vec::new(), Vec::new());
    for (k, piece) in pieces.iter().enumerate() {
        let (p, w) = elevate(piece, weights.and_then(|w| w.get(k)).map(Vec::as_slice), degree);
        let skip = usize::from(k > 0);
        poles.extend(p.into_iter().skip(skip));
        all.extend(w.into_iter().skip(skip));
    }
    if let [first, .., last] = &mut poles[..] {
        (*first, *last) = (from, to);
    }
    let n = pieces.len();
    let knots = (0..=n).map(|i| (i as f64, if i == 0 || i == n { degree as i32 + 1 } else { degree as i32 })).collect();
    Joined { poles: poles.into_iter().map(at).collect(), weights: if weights.is_some() { all } else { Vec::new() }, knots, degree }
}

/// A free-form segment as one edge, which grows one wall.
pub fn bezier_edge(pieces: &[Vec<Vec2>], weights: Option<&[Vec<f64>]>, at: impl Fn(Vec2) -> Vec3, from: Vec2, to: Vec2) -> Result<Shape> {
    let c = joined(pieces, weights, at, from, to);
    Ok(spline(&c.poles, &c.weights, &c.knots, c.degree)?)
}

/// The edges a sheet grows from a free-form segment. OCCT's offset refuses a face that has a corner inside, which a B-spline
/// joined from Bézier pieces has by its knots however smoothly the pieces meet. So the joins are made smooth where the curve
/// allows it exactly: one edge, one wall. Where it does not (an ellipse's quarters meet smoothly but not in their weights),
/// each piece is an edge of its own, and the walls meet tangent to each other, which the offset takes.
fn sheet_edges(pieces: &[Vec<Vec2>], weights: Option<&[Vec<f64>]>, at: impl Fn(Vec2) -> Vec3, from: Vec2, to: Vec2) -> Result<Vec<Shape>> {
    if let [_] = pieces {
        return Ok(vec![bezier_edge(pieces, weights, at, from, to)?]);
    }
    let c = joined(pieces, weights, &at, from, to);
    if let Some(smooth) = smooth_spline(&c.poles, &c.weights, &c.knots, c.degree, SMOOTH_JOIN_MM)? {
        return Ok(vec![smooth]);
    }
    let mut start = from;
    let mut edges = Vec::new();
    for (k, piece) in pieces.iter().enumerate() {
        let end = if k + 1 == pieces.len() { to } else { piece.last().copied().unwrap_or(to) };
        edges.push(bezier_edge(std::slice::from_ref(piece), weights.and_then(|w| w.get(k..=k)), &at, start, end)?);
        start = end;
    }
    Ok(edges)
}

/// One edge for a segment that is no circle, from `from` to `to`, where its neighbours meet it; none for a circle.
fn segment_edge(s: &ProfileSegment, at: impl Fn(Vec2) -> Vec3, from: Vec2, to: Vec2) -> Result<Option<Shape>> {
    Ok(Some(match s {
        ProfileSegment::Circle { .. } => return Ok(None),
        ProfileSegment::Arc { mid, .. } => arc(at(from), at(*mid), at(to))?,
        ProfileSegment::Bezier { pieces, weights, .. } => bezier_edge(pieces, weights.as_deref(), at, from, to)?,
        ProfileSegment::Line { .. } => line(at(from), at(to))?,
    }))
}

/// One edge for a piece of a path in space: a line, an arc of its exact circle, a Bézier piece as a B-spline of one span.
pub fn space_edge(p: &SpacePiece) -> Result<Shape> {
    Ok(match p {
        SpacePiece::Line { from, to, .. } => line(*from, *to)?,
        SpacePiece::Arc { center, x, y, radius, start, end, .. } => {
            circle_arc(*center, cross(*x, *y), *x, *radius, [start.0 * PI / 180.0, end.0 * PI / 180.0])?
        }
        SpacePiece::Bezier { points, weights, .. } => {
            let degree = points.len().saturating_sub(1);
            let repeats = degree as i32 + 1;
            spline(points, weights.as_deref().unwrap_or_default(), &[(0.0, repeats), (1.0, repeats)], degree)?
        }
    })
}

/// A full circle in the plane of `x` and `y` as one wire, whose seam lies along `x`.
pub fn circle_wire(center: Vec3, x: Vec3, y: Vec3, radius: f64) -> Result<Shape> {
    Ok(wire(&[circle_arc(center, cross(x, y), x, radius, [0.0, 360.0 * PI / 180.0])?])?)
}

/// A closed loop as one wire, each piece one edge, a circle alone about `normal`. It closes exactly at its start.
pub fn loop_wire(l: &ProfileLoop, at: impl Fn(Vec2) -> Vec3, normal: Vec3) -> Result<Shape> {
    closed_wire(l, at, normal, || refused("loop", "a circle is a loop on its own", format!("{} pieces", l.segments.len())))
}

/// The same with the refusal of a circle among other pieces as the operation says it.
pub fn closed_wire(l: &ProfileLoop, at: impl Fn(Vec2) -> Vec3, normal: Vec3, alone: impl Fn() -> Fault) -> Result<Shape> {
    if let [ProfileSegment::Circle { center, r, .. }] = l.segments[..] {
        return Ok(wire(&[circle(at(center), normal, r)?])?);
    }
    let (first, _) = l.segments.first().and_then(ProfileSegment::ends).ok_or_else(&alone)?;
    Ok(wire(&edges_of(&l.segments, at, first, true, alone)?)?)
}

/// The edges of segments that run on from `first`, each from where the one before it ends; `closed`: back to `first`.
fn edges_of(segments: &[ProfileSegment], at: impl Fn(Vec2) -> Vec3, first: Vec2, closed: bool, alone: impl Fn() -> Fault) -> Result<Vec<Shape>> {
    if let Some(why) = incomplete_curve(segments) {
        return Err(Fault::Plain(why));
    }
    let mut from = first;
    let mut edges = Vec::new();
    for (i, s) in segments.iter().enumerate() {
        let (_, end) = s.ends().ok_or_else(&alone)?;
        let to = if closed && i + 1 == segments.len() { first } else { end };
        edges.push(segment_edge(s, &at, from, to)?.ok_or_else(&alone)?);
        from = to;
    }
    Ok(edges)
}

/// A path as a wire, with its start and the unit tangent there.
pub struct PathWire {
    pub wire: Shape,
    pub start: Vec3,
    pub tangent: Vec3,
}

/// A path on a plane as one wire, a circle alone about `normal`. A path whose end lies on its start closes there exactly.
pub fn path_wire(segments: &[ProfileSegment], at: impl Fn(Vec2) -> Vec3, normal: Vec3) -> Result<PathWire> {
    let edges = if let [ProfileSegment::Circle { center, r, .. }] = segments {
        vec![circle(at(*center), normal, *r)?]
    } else {
        let alone = || refused("sweep", "a circle is a path on its own", format!("{} pieces", segments.len()));
        let (first, _) = segments.first().and_then(ProfileSegment::ends).ok_or_else(alone)?;
        let closed = segments.last().and_then(ProfileSegment::ends).is_some_and(|(_, end)| apart(end, first) < EPS);
        edges_of(segments, at, first, closed, alone)?
    };
    let (start, tangent) = (edges[0].ends()?[0], unit_or_zero(edges[0].tangent_at(0.0)?));
    Ok(PathWire { wire: wire(&edges)?, start, tangent })
}

fn apart(a: Vec2, b: Vec2) -> f64 {
    hypot(&[a[0] - b[0], a[1] - b[1]])
}

/// Where a chain's segment starts and ends; a circle at its point along x.
fn chain_ends(s: &ProfileSegment) -> (Vec2, Vec2) {
    s.ends().unwrap_or_else(|| match s {
        ProfileSegment::Circle { center, r, .. } => ([center[0] + r, center[1]], [center[0] + r, center[1]]),
        _ => ([0.0; 2], [0.0; 2]),
    })
}

/// A chain of curves as one wire, a circle alone one full circle about `axis`, or against it when it runs clockwise. Pieces
/// meet at one point, and a chain whose end comes back to its start closes there exactly. `operation` and `summary` are for
/// the refusal of an empty one.
#[allow(dead_code, reason = "for the sheets")]
pub fn chain_wire(operation: &str, chain: &[ProfileSegment], at: impl Fn(Vec2) -> Vec3, axis: Vec3, summary: &str) -> Result<Shape> {
    let (Some(only), Some(last)) = (chain.first(), chain.last()) else { return Err(refused(operation, "an empty chain", summary)) };
    if let [ProfileSegment::Circle { center, r, cw, .. }] = chain {
        return Ok(wire(&[circle(at(*center), if *cw == Some(true) { axis.map(|x| -x) } else { axis }, *r)?])?);
    }
    if let Some(why) = incomplete_curve(chain) {
        return Err(refused(operation, why, summary));
    }
    let (start, end) = (chain_ends(only).0, chain_ends(last).1);
    let closed = apart(end, start) < EPS;
    let mut from = start;
    let mut edges = Vec::new();
    for (i, s) in chain.iter().enumerate() {
        let to = if closed && i + 1 == chain.len() { start } else { chain_ends(s).1 };
        match s {
            // A circle inside a chain (another curve, picked before it, ends at its point along x) runs round from that point
            // and back as two half arcs. Picked first, it closes at once and is a chain of its own.
            ProfileSegment::Circle { center: [cx, cy], r, cw, .. } => {
                let up = if *cw == Some(true) { -r } else { *r };
                let far = [cx - r, *cy];
                edges.push(arc(at(from), at([*cx, cy + up]), at(far))?);
                edges.push(arc(at(far), at([*cx, cy - up]), at(to))?);
            }
            // An arc whose ends meet turns once round: two half arcs, since three points two of which are one make no arc.
            ProfileSegment::Arc { center, ccw, .. } if apart(to, from) < EPS => {
                let r = apart(from, *center);
                let a0 = (from[1] - center[1]).atan2(from[0] - center[0]);
                let turned = |t: f64| {
                    let a = a0 + if *ccw { t } else { -t };
                    at([center[0] + r * a.cos(), center[1] + r * a.sin()])
                };
                edges.push(arc(at(from), turned(PI / 2.0), turned(PI))?);
                edges.push(arc(turned(PI), turned(3.0 * PI / 2.0), at(to))?);
            }
            ProfileSegment::Bezier { pieces, weights, .. } => edges.extend(sheet_edges(pieces, weights.as_deref(), &at, from, to)?),
            _ => edges.extend(segment_edge(s, &at, from, to)?),
        }
        from = to;
    }
    Ok(wire(&edges)?)
}
