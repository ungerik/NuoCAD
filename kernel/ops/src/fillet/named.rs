//! Which edges of a body are the ones a reference names, that was read from the body as an earlier step made it.

use super::places::{Owned, Skin, same};
use crate::body::Body;
use crate::fault::{Result, missing};
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::js::json_numbers;
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, scale, unit};
use nuocad_kernel_occt::{Shape, Shapes};
use std::rc::Rc;

/// The middle of the stretch two edges run along together, and which way they run there: one is what a later step left of
/// the other, or grew it into. However short, the stretch ends where one of the edges does. None for edges that only cross,
/// touch or end on each other.
fn shared_stretch(a: &Shape, b: &Shape) -> Result<Option<(Vec3, Vec3)>> {
    if a.distance(b)? >= EPS {
        return Ok(None);
    }
    let mut shared = Vec::new();
    for (e, other) in [(a, b), (b, a)] {
        for end in [0.0, 1.0] {
            let p = e.point_at(end)?;
            if other.point_distance(p)? < EPS {
                shared.push((e, other, end, p));
            }
        }
    }
    let closed = a.curve()?.closed && b.curve()?.closed;
    if !closed && !shared.iter().any(|x| !same(x.3, shared[0].3)) {
        return Ok(None);
    }
    for (e, other, end, p) in &shared {
        let inward = |part: f64| (end - part).abs();
        let on = |part: f64| -> Result<bool> { Ok(other.point_distance(e.point_at(inward(part))?)? < EPS) };
        // How far from this end the edge stays on the other one: all of it, or up to where it leaves (found by halving).
        let mut off: Option<f64> = None;
        for part in [1.0, 0.75, 0.5, 0.25] {
            if !on(part)? {
                off = Some(part);
            }
        }
        let mut far = 1.0;
        if let Some(mut away) = off {
            let (mut near, long) = (0.0, e.length()?);
            while (away - near) * long > EPS / 10.0 {
                let half = (near + away) / 2.0;
                if on(half)? { near = half } else { away = half }
            }
            far = near;
        }
        let stop = e.point_at(inward(far))?;
        let whole = closed && far == 1.0;
        if !whole && !shared.iter().any(|x| !same(x.3, *p) && dist(x.3, stop) < 10.0 * EPS) {
            continue;
        }
        if !on(far / 2.0)? {
            continue;
        }
        let at = inward(far / 2.0);
        return Ok(Some((e.point_at(at)?, unit(e.tangent_at(at)?))));
    }
    Ok(None)
}

struct Corner<'a> {
    edge: &'a Shape,
    beside: Vec<&'a Shape>,
    mid: Vec3,
}

fn corners(skin: &Skin) -> Result<Vec<Corner<'_>>> {
    let corner = |x: &'_ Owned| -> Result<(Vec3, Vec<usize>)> { Ok((x.edge.middle()?, x.faces.clone())) };
    let mut out = Vec::new();
    for x in &skin.owners {
        let (mid, faces) = corner(x)?;
        out.push(Corner { edge: &x.edge, beside: faces.into_iter().map(|f| &skin.faces[f]).collect(), mid });
    }
    Ok(out)
}

/// Whether edge `b` is edge `a` or a piece of it, or the longer edge it is part of now: they run along each other, and the
/// two faces beside each lie the same way there. A corner a later step built on the old edge's line is another edge.
fn same_corner(a: &Corner, b: &Corner) -> Result<bool> {
    if a.beside.len() != b.beside.len() {
        return Ok(false);
    }
    let Some((at, way)) = shared_stretch(a.edge, b.edge)? else { return Ok(false) };
    // Each face by its normal and by the way it runs from the edge (the side of the edge a point just off it is on).
    let lay = |face: &&Shape| -> Result<[Vec3; 2]> {
        let normal = unit(face.normal_near(at)?);
        let side = unit(cross(normal, way));
        let off = |k: f64| face.point_distance(along(at, side, k));
        Ok([normal, if off(1e-3)? <= off(-1e-3)? { side } else { scale(side, -1.0) }])
    };
    let of = |c: &Corner| c.beside.iter().map(lay).collect::<Result<Vec<_>>>();
    let (xs, ys) = (of(a)?, of(b)?);
    let alike = |x: &[Vec3; 2], y: &[Vec3; 2]| dot(x[0], y[0]) > 0.0 && dot(x[1], y[1]) > 0.0;
    Ok(xs.iter().zip(&ys).all(|(x, y)| alike(x, y)) || xs.iter().zip(ys.iter().rev()).all(|(x, y)| alike(x, y)))
}

/// The edges that are now what each named edge was: midpoint `i` is of an edge of `named_on[i]`, the body as an earlier step
/// made it (none: of the body itself). The edge as it was, else every piece a later step left of it, or the longer edge it
/// is part of now. A place on the old edge is not enough: another edge may cross it there, or run on along it in the corner
/// of a new block.
pub fn named_edges(operation: &str, shape: &Shape, midpoints: &[Vec3], named_on: &[Option<Rc<Body>>]) -> Result<Shapes> {
    let skin = Skin::of(shape)?;
    Ok(named_places(operation, &skin, midpoints, named_on)?.into_iter().map(|k| skin.owners[k].edge.clone()).collect())
}

/// The same as places in the skin's `owners`.
pub fn named_places(operation: &str, skin: &Skin, midpoints: &[Vec3], named_on: &[Option<Rc<Body>>]) -> Result<Vec<usize>> {
    let now = corners(skin)?;
    let mut earlier: Vec<(*const Body, Skin)> = Vec::new();
    for body in named_on.iter().flatten() {
        if !earlier.iter().any(|x| x.0 == Rc::as_ptr(body)) {
            earlier.push((Rc::as_ptr(body), Skin::of(&body.shape)?));
        }
    }
    let before = earlier.iter().map(|(body, skin)| Ok((*body, corners(skin)?))).collect::<Result<Vec<_>>>()?;
    let mut picked: Vec<usize> = Vec::new();
    for (i, m) in midpoints.iter().enumerate() {
        let whole = now.iter().position(|x| same(x.mid, *m));
        let body = named_on.get(i).and_then(Option::as_ref).map(Rc::as_ptr);
        let was = before.iter().find(|x| Some(x.0) == body).and_then(|x| x.1.iter().find(|x| same(x.mid, *m)));
        let at = match (whole, was) {
            (Some(k), None) => vec![k],
            (Some(k), Some(was)) if (was.edge.length()? - now[k].edge.length()?).abs() < EPS && same_corner(was, &now[k])? => vec![k],
            (_, Some(was)) => {
                let mut pieces = Vec::new();
                for (k, x) in now.iter().enumerate() {
                    if same_corner(was, x)? {
                        pieces.push(k);
                    }
                }
                pieces
            }
            (None, None) => Vec::new(),
        };
        if at.is_empty() {
            let detail = format!("reference {} of {} names an edge the body no longer has (cut away by an earlier fillet or chamfer?)", i + 1, midpoints.len());
            return Err(missing(operation, detail, format!("edge at {}", json_numbers(m))));
        }
        for k in at {
            if !picked.contains(&k) {
                picked.push(k);
            }
        }
    }
    Ok(picked)
}
