//! What is read off a body's edges. Translated from src/kernel/replicad.ts: `edgeCurve`, `edgePieces`, `edgesAt`,
//! `edgeEnds`, `edgeTopology`, and what they call.

use crate::curves::curve_of;
use crate::fault::{Explain, Result};
use crate::parts::{Places, edges_of, normal_near};
use nuocad_kernel_api::{Degrees, EdgeAt, EdgeCurve, EdgeEnds, EdgeFacts, EdgeTopology, FaceLoops, SpacePiece, Vec3};
use nuocad_kernel_geom::js::json_numbers;
use nuocad_kernel_geom::vec3::{cross, dist, dot, length, sub, unit};
use nuocad_kernel_occt::{Kind, Shape};
use std::f64::consts::PI;

/// How near a point must be to an edge to lie on it.
const ON_EDGE_MM: f64 = 1e-6;

/// What is read off the edges through a point, one after the other: nothing of an edge that has none of it.
fn through<T>(shape: &Shape, at: Vec3, read: impl Fn(&Shape) -> Result<Option<T>>) -> Result<impl Iterator<Item = Result<T>>> {
    let one = move |e: Shape| -> Result<Option<T>> { if e.point_distance(at)? < ON_EDGE_MM { read(&e) } else { Ok(None) } };
    Ok(edges_of(shape)?.into_iter().filter_map(move |e| one(e).transpose()))
}

/// What curve an edge runs along; none for the tip of a cone where today's adapter calls it an arc round no number. Where
/// rounding leaves the points of a tip apart, both call it an arc of no size.
pub fn known_curve(e: &Shape) -> Result<Option<EdgeCurve>> {
    let curve = curve_of(e)?;
    let known = match &curve {
        EdgeCurve::Circle { center, .. } | EdgeCurve::Arc { center, .. } => center.iter().all(|x| x.is_finite()),
        EdgeCurve::Line { .. } | EdgeCurve::Other { .. } => true,
    };
    Ok(known.then_some(curve))
}

/// The curve of an edge whose pieces can be read. The pole of a ball is an edge without a curve: today's adapter asks OCCT
/// for it, which ends the whole kernel.
fn curve_in_pieces(e: &Shape) -> Result<Option<EdgeCurve>> {
    let curve = known_curve(e)?;
    Ok(if matches!(curve, Some(EdgeCurve::Other { .. })) && e.is_degenerated()? { None } else { curve })
}

pub fn edge_curve(shape: &Shape, at: Vec3) -> Result<Option<EdgeCurve>> {
    let read = || through(shape, at, known_curve)?.next().transpose();
    read().explain("edgeCurve", || format!("edge at {}", json_numbers(&at)))
}

pub fn edge_pieces(shape: &Shape, at: Vec3) -> Result<Option<Vec<SpacePiece>>> {
    let pieces = |e: &Shape| curve_in_pieces(e)?.map(|curve| pieces_of(e, &curve)).transpose();
    let read = || through(shape, at, pieces)?.next().transpose();
    read().explain("edgePieces", || format!("edge at {}", json_numbers(&at)))
}

/// An edge's exact pieces: a line, circle or arc as `curve_of` reads it, so that an edge is one thing to every reader, and
/// any other curve as the Bézier pieces of its B-spline between the edge's ends.
fn pieces_of(e: &Shape, curve: &EdgeCurve) -> Result<Vec<SpacePiece>> {
    let curve_id = || "edge".to_owned();
    let round = |center: Vec3, normal: Vec3, from: Vec3, to: Option<Vec3>| {
        let x = unit(sub(from, center));
        let y = cross(normal, x);
        let turned = |to: Vec3| {
            let d = sub(to, center);
            (dot(d, y).atan2(dot(d, x)) * 180.0 / PI + 360.0) % 360.0
        };
        vec![SpacePiece::Arc { center, x, y, radius: dist(from, center), start: Degrees(0.0), end: Degrees(to.map_or(360.0, turned)), curve_id: curve_id() }]
    };
    Ok(match *curve {
        EdgeCurve::Line { a, b } => vec![SpacePiece::Line { from: a, to: b, curve_id: curve_id() }],
        EdgeCurve::Circle { center, normal, .. } => round(center, normal, e.point_at(0.0)?, None),
        EdgeCurve::Arc { center, normal, a, b, .. } => round(center, normal, a, Some(b)),
        EdgeCurve::Other { .. } => {
            e.beziers()?.into_iter().map(|p| SpacePiece::Bezier { points: p.points, weights: p.weights, curve_id: curve_id() }).collect()
        }
    })
}

pub fn edges_at(shape: &Shape, at: Vec3) -> Result<Vec<EdgeAt>> {
    let one = |e: &Shape| -> Result<Option<EdgeAt>> {
        let Some(curve) = curve_in_pieces(e)? else { return Ok(None) };
        let mut place = None;
        for t in [0.0, 1.0, 0.5] {
            if dist(e.point_at(t)?, at) <= ON_EDGE_MM {
                place = Some(t);
                break;
            }
        }
        // A curve has no direction in a cusp.
        let dir = place.map(|t| e.tangent_at(t)).transpose()?.filter(|d| length(*d) > 1e-9).map(unit);
        Ok(Some(EdgeAt { mid: e.middle()?, pieces: pieces_of(e, &curve)?, curve, ends: place.is_some_and(|t| t != 0.5), dir }))
    };
    let read = || through(shape, at, one)?.collect();
    Result::explain(read(), "edgesAt", || format!("edges at {}", json_numbers(&at)))
}

pub fn edge_ends(shape: &Shape) -> Result<Vec<EdgeEnds>> {
    let read = || -> Result<Vec<EdgeEnds>> {
        let mut out = Vec::new();
        for e in edges_of(shape)? {
            // The tip of a cone or the pole of a sphere is an edge without a curve.
            if e.is_degenerated()? {
                continue;
            }
            let p = e.points_at(&[0.5, 0.0, 1.0])?;
            let dir = |t: f64| -> Result<Vec3> { Ok(unit(e.tangent_at(t)?)) };
            out.push(EdgeEnds { mid: p[0], start: p[1], start_dir: dir(0.0)?, end: p[2], end_dir: dir(1.0)? });
        }
        Ok(out)
    };
    read().explain("edgeEnds", || "the body's edges".into())
}

/// Points along an edge between two faces that are not both flat where their normals are compared: between flat ones they
/// are the same all along.
const TURN_STATIONS: usize = 9;

/// An edge as an outline runs along it, with the corners where it comes in and goes on.
struct Run {
    edge: usize,
    from: Option<Shape>,
    to: Option<Shape>,
}

pub fn edge_topology(shape: &Shape) -> Result<EdgeTopology> {
    hung(shape).explain("edgeTopology", || "body edges".into())
}

fn hung(shape: &Shape) -> Result<EdgeTopology> {
    let (edges, faces) = (edges_of(shape)?, shape.explore(Kind::Face)?);
    let places = Places::of(&edges);
    // Per edge, the faces it bounds, each with whether the edge runs forward along that face's outline.
    let mut uses: Vec<Vec<(usize, bool)>> = vec![Vec::new(); edges.len()];
    let (mut planes, mut outlines) = (Vec::new(), Vec::new());
    for (k, f) in faces.iter().enumerate() {
        let plane = if f.is_plane()? { Some(unit(f.normal()?)) } else { None };
        planes.push(plane);
        let outer = f.outer_wire()?;
        let (mut first, mut others) = (Vec::new(), Vec::new());
        for w in f.explore(Kind::Wire)? {
            let mut run = Vec::new();
            for e in w.explore(Kind::Edge)? {
                if e.is_degenerated()? {
                    continue;
                }
                let Some(edge) = places.find(&edges, &e) else { continue };
                uses[edge].push((k, e.is_forward()?));
                // The explorer turns an edge's corners with the edge: the forward one is where the outline comes in.
                let (mut from, mut to) = (None, None);
                for v in e.explore(Kind::Vertex)? {
                    if from.is_none() && v.is_forward()? {
                        from = Some(v);
                    } else if to.is_none() {
                        to = Some(v);
                    }
                }
                run.push(Run { edge, from, to });
            }
            let run = in_order(run);
            if !run.is_empty() {
                if w.is_same(&outer) { first.push(run) } else { others.push(run) }
            }
        }
        first.append(&mut others);
        outlines.push(FaceLoops { flat: plane.is_some(), loops: first });
    }
    let facts = edges.iter().zip(&uses).map(|(e, at)| facts_of(e, at, &faces, &planes)).collect::<Result<_>>()?;
    Ok(EdgeTopology { edges: facts, faces: outlines })
}

fn facts_of(e: &Shape, at: &[(usize, bool)], faces: &[Shape], planes: &[Option<Vec3>]) -> Result<EdgeFacts> {
    let mut beside: Vec<usize> = Vec::new();
    for (face, _) in at {
        if !beside.contains(face) {
            beside.push(*face);
        }
    }
    let mut out = EdgeFacts { faces: beside.iter().map(|f| *f as u32).collect(), line: None, turn: None, convex: None };
    if at.is_empty() {
        return Ok(out);
    }
    if e.curve()?.is_line() {
        out.line = Some(e.ends()?);
    }
    let (&[a, b], 2) = (&beside[..], at.len()) else { return Ok(out) };
    let stations: Vec<f64> =
        if planes[a].is_some() && planes[b].is_some() { vec![0.5] } else { (0..TURN_STATIONS).map(|i| (i as f64 + 0.5) / TURN_STATIONS as f64).collect() };
    let (mut turn, mut side) = (-1.0, 0.0);
    let normal = |k: usize, p: Vec3| planes[k].map_or_else(|| normal_near(&faces[k], p), Ok);
    for t in stations {
        let p = e.point_at(t)?;
        let (na, nb) = (normal(a, p)?, normal(b, p)?);
        let angle = length(cross(na, nb)).atan2(dot(na, nb)) * 180.0 / PI;
        if !(angle > turn) {
            continue;
        }
        turn = angle;
        // Seen from outside, a face lies to the left of its outline: `b` facing away from that side is an outer corner.
        let along = unit(e.tangent_at(t)?);
        side = dot(nb, cross(na, along)) * if at[0].1 { 1.0 } else { -1.0 };
    }
    if turn >= 0.0 {
        out.turn = Some(Degrees(turn));
        out.convex = (side.abs() >= 1e-6).then_some(side < 0.0);
    }
    Ok(out)
}

/// The edges of one outline in the order they run round it (the explorer gives them as they were added). Where several go on
/// from a corner, a closed one there comes first (a cylinder wall's rim before its seam).
fn in_order(mut left: Vec<Run>) -> Vec<u32> {
    let meets = |a: &Option<Shape>, b: &Option<Shape>| matches!((a, b), (Some(a), Some(b)) if a.is_same(b));
    let (mut out, mut last, mut end): (Vec<u32>, Option<usize>, Option<Shape>) = (Vec::new(), None, None);
    while !left.is_empty() {
        let on: Vec<usize> = (0..left.len()).filter(|i| meets(&end, &left[*i].from)).collect();
        let closed = on.iter().find(|i| meets(&left[**i].from, &left[**i].to));
        let next = closed.or_else(|| on.iter().find(|i| Some(left[**i].edge) != last)).or(on.first()).copied().unwrap_or(0);
        let e = left.remove(next);
        out.push(e.edge as u32);
        last = Some(e.edge);
        end = e.to.or(e.from);
    }
    out
}
