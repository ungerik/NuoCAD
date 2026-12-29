//! Where points and bodies lie to a body. Translated from src/kernel/replicad.ts: `holds`, `where`, `distance`,
//! `signedDistances`, and what they call.

use crate::faces::faces_at;
use crate::fault::{Explain, Result, not_built, refused};
use crate::fillet::places::{EDGE_SLACK_MOST_MM, SolidSides};
use crate::parts::{faces_of, inside_any, point_text};
use nuocad_kernel_api::{BodyDistance, Place, PointToSkin, Vec3};
use nuocad_kernel_geom::js::json_numbers;
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::dist;
use nuocad_kernel_occt::{Kind, QuickBox, Shape, compound, vertex};

pub fn holds(shape: &Shape, at: Vec3) -> Result<bool> {
    if !faces_at(shape, at, Some(1e-5))?.is_empty() {
        return Ok(true);
    }
    let read = || inside_any(&mut shape.explore(Kind::Solid)?, at);
    read().explain("holds", || format!("a point at {}", json_numbers(&at)))
}

pub fn places(shape: &Shape, points: &[Vec3]) -> Result<Vec<Place>> {
    let read = || -> Result<Vec<Place>> {
        let (solids, shells) = (shape.explore(Kind::Solid)?, shape.explore(Kind::Shell)?);
        if solids.is_empty() {
            return Err(refused("where", "a surface body has no inside", "1 body"));
        }
        let any = |parts: &[Shape], p: Vec3| -> Result<bool> {
            for x in parts {
                if x.point_distance(p)? <= EPS {
                    return Ok(true);
                }
            }
            Ok(false)
        };
        points
            .iter()
            .map(|p| {
                Ok(if any(&shells, *p)? {
                    Place::On
                } else if any(&solids, *p)? {
                    Place::In
                } else {
                    Place::Out
                })
            })
            .collect()
    };
    read().explain("where", || "1 body".into())
}

/// One of two bodies: with `faces`, those alone.
#[derive(Clone, Copy)]
pub struct Side<'a> {
    pub shape: &'a Shape,
    pub faces: Option<&'a [u32]>,
}

/// The shortest distance between two bodies, the first moved by `shift`.
pub fn distance(a: Side, b: Side, shift: Option<Vec3>) -> Result<BodyDistance> {
    let summary = || {
        let faces = |of: Side, which: &str| of.faces.map_or_else(String::new, |f| format!(", {} face(s) of the {which}", f.len()));
        let moved = shift.map_or_else(String::new, |s| format!(", the first moved by {}", json_numbers(&s)));
        format!("two bodies{}{}{moved}", faces(a, "first"), faces(b, "second"))
    };
    let picked = |of: Side, which: &str, by: Option<Vec3>| -> Result<Shape> {
        // Of a body with picked faces only those are copied and moved: a caller may ask at each step of a long way.
        let moved = |shape: &Shape| Ok(by.map_or_else(|| Ok(shape.clone()), |by| shape.translated(by))?);
        let Some(list) = of.faces else { return moved(of.shape) };
        if list.is_empty() {
            return Err(refused("distance", format!("no face of the {which} body to measure from"), summary()));
        }
        let all = faces_of(of.shape)?;
        if let Some(bad) = list.iter().find(|k| **k as usize >= all.len()) {
            return Err(refused("distance", format!("the {which} body has no face {bad}"), summary()));
        }
        moved(&compound(list.iter().map(|k| &all[*k as usize]))?)
    };
    let one = |x: &Shape, y: &Shape, whole: bool| -> Result<BodyDistance> {
        let found = x.nearest_pair(y)?.ok_or_else(|| not_built("distance", "the kernel could not measure the distance between the bodies", summary()))?;
        let inner = whole && found.inner;
        Ok(BodyDistance { distance: if inner { 0.0 } else { found.distance }, from: found.from, to: found.to, inner })
    };
    let measure = || -> Result<BodyDistance> {
        let (x, y) = (picked(a, "first", shift)?, picked(b, "second", None)?);
        if a.faces.is_some() || b.faces.is_some() {
            return one(&x, &y, false);
        }
        // OCCT tells one solid inside another only between two solids: a body a boolean left as a compound would read the gap
        // to its nearest wall instead. So solid by solid, the nearest pair counting; a side without a solid (a sheet) as it is.
        let solids = |s: Shape| -> Result<Vec<Shape>> {
            let own = s.explore(Kind::Solid)?;
            Ok(if own.is_empty() { vec![s] } else { own })
        };
        let (xs, ys) = (solids(x)?, solids(y)?);
        let mut best: Option<BodyDistance> = None;
        for sx in &xs {
            for sy in &ys {
                let found = one(sx, sy, true)?;
                if found.inner {
                    // Nothing is nearer than 0, but a pair before it may have been at 0 already.
                    return Ok(best.filter(|b| b.distance <= found.distance).unwrap_or(found));
                }
                if best.is_none_or(|b| found.distance < b.distance) {
                    best = Some(found);
                }
            }
        }
        best.ok_or_else(|| not_built("distance", "the kernel could not measure the distance between the bodies", summary()))
    };
    measure().explain("distance", summary)
}

pub fn signed_distances(shape: &Shape, points: &[Vec3]) -> Result<Vec<PointToSkin>> {
    let summary = || format!("{} point(s) and a body", points.len());
    let read = || -> Result<Vec<PointToSkin>> {
        if shape.explore(Kind::Solid)?.is_empty() {
            return Err(refused("signedDistances", "the body is not a closed solid, so it has no inside", summary()));
        }
        let (shells, sides, faces) = (shape.explore(Kind::Shell)?, SolidSides::of(shape)?, faces_of(shape)?);
        // The boxes tell most faces apart, and measuring to each takes long on a body of many.
        let boxes = faces.iter().map(|f| Ok(QuickBox::of(f, 0.0)?)).collect::<Result<Vec<_>>>()?;
        let one = |p: Vec3| -> Result<PointToSkin> {
            // The skin alone: inside the material the distance to the solid itself is 0.
            let mut closest: Option<Vec3> = None;
            for shell in &shells {
                if let Some(foot) = shell.nearest(p)?
                    && closest.is_none_or(|c| dist(foot, p) < dist(c, p))
                {
                    closest = Some(foot);
                }
            }
            let face = closest.map(|c| face_holding(&faces, &boxes, c)).transpose()?.flatten();
            let (Some(closest), Some(face)) = (closest, face) else {
                return Err(not_built("signedDistances", format!("the kernel could not measure the distance from {}", point_text(p)), summary()));
            };
            let off = dist(closest, p);
            let deep = sides.depth_at(p, off)?;
            Ok(PointToSkin { distance: if deep == 0.0 { 0.0 } else { -deep.signum() * off }, closest, face: face as u32 })
        };
        points.iter().map(|p| one(*p)).collect()
    };
    read().explain("signedDistances", summary)
}

/// The place of the face that holds a point of the skin, within the tolerance of its edges.
fn face_holding(faces: &[Shape], boxes: &[QuickBox], p: Vec3) -> Result<Option<usize>> {
    let here = QuickBox::of(&vertex(p)?, EDGE_SLACK_MOST_MM)?;
    let (mut best, mut least) = (None, EDGE_SLACK_MOST_MM);
    for (k, f) in faces.iter().enumerate() {
        if here.is_apart(&boxes[k]) {
            continue;
        }
        let d = f.point_distance(p)?;
        if d < least {
            (best, least) = (Some(k), d);
        }
        if d <= EPS {
            break;
        }
    }
    Ok(best)
}
