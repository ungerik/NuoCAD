//! Whether an extension runs through the body it extends. Translated from `extensionMeets`, `facesCross`, `middleExtent` and
//! `normalWithin` of src/kernel/replicad.ts.

use super::extend::readable;
use crate::fault::Result;
use crate::parts::{boxes_apart, edges_of};
use nuocad_kernel_api::{ExtensionMeets, Vec3};
use nuocad_kernel_geom::vec3::{cross, dot, length, unit_or_zero};
use nuocad_kernel_occt::{Kind, Shape, Shapes, crossing};
use std::f64::consts::PI;

/// An extended face, by its place, with the strips and the parts of its surface that continue it and could turn back on it;
/// none where those parts could not be drawn.
pub struct Grew {
    pub face: usize,
    pub strips: Shapes,
    pub beyond: Option<Shapes>,
}

/// Whether an extension runs back through a face it extends (upstream runs_back_through_nothing), through another face, or in
/// a way that could not be read. `was`: the body's faces before; `replaced`: those that grew, as they are now.
pub fn extension_meets(was: &[Shape], replaced: &[Option<Shape>], grew: &[Grew], tol: f64) -> Result<Option<ExtensionMeets>> {
    let mut unread = false;
    for g in grew {
        let Some(beyond) = &g.beyond else {
            unread = true;
            continue;
        };
        for piece in g.strips.iter().chain(beyond) {
            match readable(faces_cross(piece, &was[g.face], tol, None))?.flatten() {
                Some(true) => return Ok(Some(ExtensionMeets::Own)),
                Some(false) => {}
                None => unread = true,
            }
        }
    }
    if unread {
        return Ok(Some(ExtensionMeets::Unread));
    }
    // The extended faces as they are now, and the strips, against every other face, past what they were.
    for g in grew {
        for (j, old) in was.iter().enumerate().filter(|(j, _)| *j != g.face) {
            let now = replaced[j].as_ref().unwrap_or(old);
            for part in replaced[g.face].iter().chain(&g.strips) {
                if readable(faces_cross(part, now, tol, Some([&was[g.face], old])))?.flatten() == Some(true) {
                    return Ok(Some(ExtensionMeets::Other));
                }
            }
        }
    }
    Ok(None)
}

/// Whether two faces pass through each other: some point of the curves where they meet lies on both, clear of every edge of
/// `b` (and with `past`, of `a`, and off the first of `past` or the second), with their normals there more than 1° apart.
/// None when OCCT cannot tell where they meet.
fn faces_cross(a: &Shape, b: &Shape, tol: f64, past: Option<[&Shape; 2]>) -> Result<Option<bool>> {
    if boxes_apart(a, b, tol)? {
        return Ok(Some(false));
    }
    let Some(lines) = crossing(a, b)? else { return Ok(None) };
    let mut edges = Vec::new();
    for f in std::iter::once(b).chain(past.map(|_| a)) {
        let clear = (100.0 * tol).max(1e-3 * middle_extent(f)?);
        edges.extend(edges_of(f)?.into_iter().map(|e| (e, clear)));
    }
    // Upstream CROSSING_COS: nearer parallel than 1° they touch, as a continuation does along the edge it leaves.
    let least = (PI / 180.0).cos();
    for line in lines.explore(Kind::Edge)? {
        'points: for p in line.points_at(&std::array::from_fn::<_, 7, _>(|k| (k + 1) as f64 / 8.0))? {
            for (e, clear) in &edges {
                if e.point_distance(p)? <= *clear {
                    continue 'points;
                }
            }
            // What met before the extension is not its doing.
            if let Some([one, two]) = past
                && one.point_distance(p)? <= 100.0 * tol
                && two.point_distance(p)? <= 100.0 * tol
            {
                continue;
            }
            if let (Some(n), Some(m)) = (normal_within(a, p)?, normal_within(b, p)?)
                && dot(n, m).abs() < least
            {
                return Ok(Some(true));
            }
        }
    }
    Ok(Some(false))
}

/// The middle one of the three sides of a shape's box: how wide a face is, however flat.
fn middle_extent(shape: &Shape) -> Result<f64> {
    let [low, high] = shape.bounds()?;
    let mut sides: [f64; 3] = std::array::from_fn(|k| high[k] - low[k]);
    sides.sort_by(f64::total_cmp);
    Ok(sides[1])
}

/// A face's unit normal at the point of its own span nearest `p`: the surface may pass through `p` again outside it.
fn normal_within(face: &Shape, p: Vec3) -> Result<Option<Vec3>> {
    let Some(foot) = face.feet(&[p], Some(face.range()?))?[0] else { return Ok(None) };
    let d = face.derivatives(foot.uv)?;
    let n = cross(d.du, d.dv);
    Ok((length(n) > 0.0).then(|| unit_or_zero(n)))
}
