//! Whether bodies and faces meet. Translated from src/kernel/replicad.ts: `meets`, `facesShare`, `faceStays`, `onBoth`,
//! `orByPoint` and `pointOnAll`.

use crate::MIN_LENGTH_MM;
use crate::boolean::word;
use crate::fault::{Explain, Fault, Result, missing, not_built};
use crate::parts::{Inside, boxes_apart, edges_of, faces_of, inside_point, strict_inside_point, thin_inside_point};
use nuocad_kernel_api::{Facing, Vec3};
use nuocad_kernel_geom::js::sort_by;
use nuocad_kernel_geom::vec3::dot;
use nuocad_kernel_occt::{Boolean, BooleanKind, Code, Kind, Shape, Shapes, Surface};
use std::f64::consts::PI;

pub fn meets(a: &Shape, b: &Shape) -> Result<bool> {
    let touch = |p: &Shape, q: &Shape| -> Result<bool> {
        // The boxes tell most apart.
        if boxes_apart(p, q, MIN_LENGTH_MM)? {
            return Ok(false);
        }
        let gap = p.gap_to(q)?;
        match gap.distance {
            _ if gap.done && gap.inner => Ok(true),
            Some(d) if gap.done => Ok(d <= MIN_LENGTH_MM),
            _ => Err(not_built("meets", "the kernel could not measure the distance between the bodies", "two bodies")),
        }
    };
    let find = || -> Result<bool> {
        // OCCT tells one solid inside another only between two solids, not in a compound a boolean left: the solids are
        // searched pair by pair, the whole shapes only when one of them has none.
        let (xs, ys) = (a.explore(Kind::Solid)?, b.explore(Kind::Solid)?);
        if xs.is_empty() || ys.is_empty() {
            return touch(a, b);
        }
        for x in &xs {
            for y in &ys {
                if touch(x, y)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    };
    find().explain("meets", || "two bodies".into())
}

/// How two faces that lie on one another in part look at each other; none where they share nothing.
pub fn faces_share(a: &Shape, i: u32, b: &Shape, j: u32) -> Result<Option<Facing>> {
    let summary = format!("face {i} of one body and face {j} of another");
    let find = || -> Result<Option<Facing>> {
        let (ours, theirs) = (faces_of(a)?, faces_of(b)?);
        let (Some(f), Some(g)) = (ours.get(i as usize), theirs.get(j as usize)) else { return Err(missing("facesShare", "no such face", &*summary)) };
        // Flat faces whose boxes lie apart have no part in common.
        if f.is_plane()? && boxes_apart(f, g, MIN_LENGTH_MM)? {
            return Ok(None);
        }
        let facing = |at: Vec3| -> Result<Facing> { Ok(if dot(f.normal_near(at)?, g.normal_near(at)?) < 0.0 { Facing::Opposite } else { Facing::Same }) };
        or_by_point(f, &[vec![g]], || on_both(f, g, &summary, &mut |parts| Ok(Some(facing(inside_point(&parts[0])?)?))), facing)
    };
    find().explain("facesShare", || summary.clone())
}

/// Whether a part of a face lies on some of the given faces of every body of `on`.
pub fn face_stays(a: &Shape, i: u32, on: &[(&Shape, &[u32])]) -> Result<bool> {
    let summary = format!("face {i} of one body on faces of {} others", on.len());
    let find = || -> Result<bool> {
        let none = || missing("faceStays", "no such face", &*summary);
        let ours = faces_of(a)?;
        let f = ours.get(i as usize).ok_or_else(none)?;
        let bodies = on.iter().map(|(b, _)| faces_of(b)).collect::<Result<Vec<_>>>()?;
        let kept = on
            .iter()
            .zip(&bodies)
            .map(|((_, picked), all)| picked.iter().map(|k| all.get(*k as usize).ok_or_else(none)).collect())
            .collect::<Result<Vec<Vec<&Shape>>>>()?;
        Ok(or_by_point(f, &kept, || stays(f, &kept, &summary), |_| Ok(()))?.is_some())
    };
    find().explain("faceStays", || summary.clone())
}

/// Whether a part of `part` lies on the faces of every body that is left.
fn stays(part: &Shape, kept: &[Vec<&Shape>], summary: &str) -> Result<Option<()>> {
    let [now, later @ ..] = kept else { return Ok(Some(())) };
    for g in now {
        let found = on_both(part, g, summary, &mut |parts| {
            for p in parts {
                if stays(p, later, summary)?.is_some() {
                    return Ok(Some(()));
                }
            }
            Ok(None)
        })?;
        if found.is_some() {
            return Ok(found);
        }
    }
    Ok(None)
}

/// The faces a boolean of two faces leaves.
fn face_boolean(kind: BooleanKind, f: &Shape, g: &Shape) -> Result<Shapes> {
    let made = Boolean::new(kind, &[f], &[g], 0.0, false).map_err(|e| match e.code {
        Code::NotBuilt => Fault::Plain(format!("the {} of two faces did not build (OCCT reported errors)", word(kind))),
        _ => e.into(),
    })?;
    faces_of(&made.shape()?)
}

/// How near a curved face a point counts as on it, and how far inside another a point must be to tell the two apart (mm).
pub const ON_FACE_MM: f64 = 2e-7;
const INSIDE_FACE_MM: f64 = 1e-6;

type Read<'a, R> = &'a mut dyn FnMut(&[Shape]) -> Result<Option<R>>;

/// What `read` makes of the parts of `f` that lie on `g`, none when none do or it makes nothing of them.
fn on_both<R>(f: &Shape, g: &Shape, summary: &str, read: Read<R>) -> Result<Option<R>> {
    let faces = face_boolean(BooleanKind::Common, f, g)?;
    let common = if faces.is_empty() { None } else { read(&faces)? };
    // Flat faces are told by that alone. Of two closed faces (a torus's, a cone's) the kernel can miss that parts lie on one
    // another. It still cuts the one along the other's edges, so a part of the cut lies on the other face with all its
    // edges, or off it: an edge clearly off it tells, else a point inside the part.
    if common.is_some() || f.is_plane()? || g.is_plane()? {
        return Ok(common);
    }
    let apart = f.distance(g)?;
    if apart > ON_FACE_MM && apart < f64::INFINITY {
        return Ok(None);
    }
    let mut unsure = false;
    let mut on = Shapes::new();
    'parts: for x in face_boolean(BooleanKind::Cut, f, g)? {
        for e in edges_of(&x)? {
            // An edge can run beside its surface by the kernel's tolerance for it, never by this much.
            let off = g.point_distance(e.middle()?)?;
            if off > 0.01 && off < f64::INFINITY {
                continue 'parts;
            }
        }
        let mut at = None;
        for off in [None, Some(INSIDE_FACE_MM)] {
            if at.is_none() {
                at = strict_inside_point(&x, off)?;
            }
            if at.is_none() {
                at = thin_inside_point(&x, off)?;
            }
        }
        let off = if let Some(p) = at { g.point_distance(p)? } else { f64::INFINITY };
        unsure |= off == f64::INFINITY;
        if off <= ON_FACE_MM {
            on.push(x);
        }
    }
    let found = if on.is_empty() { None } else { read(&on)? };
    if found.is_none() && unsure {
        return Err(not_built("facesShare", "the kernel finds no point inside a part of the face, or not where it lies", summary));
    }
    Ok(found)
}

/// The points of a curved face tried at most, and the spans of either direction, the widest first.
const MAX_FACE_POINTS: usize = 600;
const MAX_FACE_SPANS: usize = 60;

/// Where a span of a parameter starts and how wide it is.
type Span = (f64, f64);

/// A point inside curved face `f` that lies on a face of each of `on`. The points tried lie between the corners of all
/// these faces in the surface's own parameters, so a part bounded along those is not missed.
fn point_on_all(f: &Shape, on: &[Vec<&Shape>]) -> Result<Option<Vec3>> {
    let turn = 2.0 * PI;
    let r = f.range()?;
    let (mut us, mut vs) = (r.u.to_vec(), r.v.to_vec());
    // An angle is found within one turn; the face's own range can start anywhere.
    let add = |to: &mut Vec<f64>, x: f64, [low, high]: [f64; 2], angle: bool| {
        let all = [x - turn, x, x + turn];
        to.extend(if angle { &all[..] } else { &all[1..2] }.iter().filter(|y| **y > low && **y < high));
    };
    let (round, torus) = (f.surface()?.is_analytic(), f.surface()? == Surface::Torus);
    for face in std::iter::once(&f).chain(on.iter().flatten()) {
        for e in edges_of(face)? {
            for p in e.points_at(&[0.0, 0.5, 1.0])? {
                let [u, v] = f.parameters(p)?;
                add(&mut us, u, r.u, round);
                add(&mut vs, v, r.v, torus);
            }
        }
    }
    let spans = |xs: &mut Vec<f64>| -> Vec<Span> {
        xs.sort_by(f64::total_cmp);
        let mut out: Vec<Span> = xs.windows(2).map(|w| (w[0], w[1] - w[0])).filter(|s| s.1 > 1e-6).collect();
        sort_by(&mut out, |a, b| b.1.total_cmp(&a.1));
        out.truncate(MAX_FACE_SPANS);
        out
    };
    let (across, along) = (spans(&mut us), spans(&mut vs));
    let mut cells: Vec<(Span, Span)> = across.iter().flat_map(|u| along.iter().map(|v| (*u, *v))).collect();
    cells.sort_by(|a, b| (b.0.1 * b.1.1).total_cmp(&(a.0.1 * a.1.1)));
    cells.truncate(MAX_FACE_POINTS);
    let inside = Inside::of(f, Some(INSIDE_FACE_MM));
    'cells: for (u, v) in cells {
        // Off the middle, where a slanted edge likes to pass.
        let p = f.surface_point([u.0 + 0.44 * u.1, v.0 + 0.56 * v.1])?;
        for faces in on {
            let mut near = false;
            for g in faces {
                near = near || g.point_distance(p)? <= ON_FACE_MM;
            }
            if !near {
                continue 'cells;
            }
        }
        if inside.holds(p)? {
            return Ok(Some(p));
        }
    }
    Ok(None)
}

/// What `read` answers of face `f` and those of `on`. For a curved face it answers nothing of (none, or a failure), the
/// kernel's booleans can have missed a part that lies on them all: a point on them shows one, and `at` answers for it.
fn or_by_point<R>(f: &Shape, on: &[Vec<&Shape>], read: impl FnOnce() -> Result<Option<R>>, at: impl FnOnce(Vec3) -> Result<R>) -> Result<Option<R>> {
    let failed = match read() {
        Ok(None) if !f.is_plane()? => None,
        Err(e) if !e.is_final() && !f.is_plane()? => Some(e),
        other => return other,
    };
    match (point_on_all(f, on)?, failed) {
        (Some(p), _) => Ok(Some(at(p)?)),
        (None, Some(e)) => Err(e),
        (None, None) => Ok(None),
    }
}
