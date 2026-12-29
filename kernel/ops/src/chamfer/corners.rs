//! The corner where three chamfers meet, run to a point. Translated from src/kernel/replicad.ts: `flatCorners`,
//! `planesMeet`, `polyhedron`, `flatPlug`, `middlePlane`, `curvedPlug`, `plugged` and `mitred`.

use crate::body::Body;
use crate::boolean::UNIFY_ANGLE;
use crate::fault::{Result, if_built};
use crate::fillet::places::{height_over, plane_of};
use crate::measure::volume_of;
use crate::parts::{Places, boxes_apart, edges_of, faces_of, normal_near, solid_count, strict_inside_point};
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::chain::edge_chain;
use nuocad_kernel_geom::js::hypot;
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, sub};
use nuocad_kernel_occt::{
    Boolean, BooleanKind, Kind, Range, Shape, Shapes, Solid, Surface, closed_solid, face_in_plane, face_over, line, primitive, split, unified, wire,
};
use std::collections::HashMap;
use std::f64::consts::PI;

/// What a chamfer says of corners it leaves cut flat though it was asked to run them to a point.
pub fn flat_corners(at: &[String]) -> String {
    let which = if let [one] = at {
        format!("the corner {one} stays")
    } else {
        format!("{} corners ({}{}) stay", at.len(), at[..at.len().min(3)].join(", "), if at.len() > 3 { ", …" } else { "" })
    };
    format!("{which} cut flat: the chamfers cannot be run on to a point there, because a curved side is in the way or another part of the body is")
}

/// One corner of the input where all three edges are chamfered, on the chamfered body as OCCT leaves it: cut off by a flat
/// `patch`. Faces by their index on that body; bevel `i` runs between the sides `i` and `i + 1`.
pub struct FlatCorner {
    pub at: String,
    pub patch: usize,
    pub bevels: [Option<usize>; 3],
    pub sides: [Option<usize>; 3],
}

/// The same with all of its faces found.
#[derive(Clone, Copy)]
struct Known {
    patch: usize,
    bevels: [usize; 3],
    sides: [usize; 3],
}

impl FlatCorner {
    fn known(&self) -> Option<Known> {
        let all = |of: [Option<usize>; 3]| Some([of[0]?, of[1]?, of[2]?]);
        Some(Known { patch: self.patch, bevels: all(self.bevels)?, sides: all(self.sides)? })
    }
}

/// What turns a flat corner into a pointed one: the material between the patch and the point where the bevels meet. An
/// outer corner lacks it (`Fuse`); an inner one, or one of both kinds of edge, has it too much (`Cut`).
struct Plug {
    kind: BooleanKind,
    shape: Shape,
    volume: f64,
}

type Plane = (Vec3, Vec3);

/// The point three planes share, or none when two of them are (nearly) parallel.
fn planes_meet([a, b, c]: [Plane; 3]) -> Option<Vec3> {
    let (bc, ca, ab) = (cross(b.1, c.1), cross(c.1, a.1), cross(a.1, b.1));
    let det = dot(a.1, bc);
    if det.abs() < 1e-9 {
        return None;
    }
    let (da, db, dc) = (dot(a.0, a.1), dot(b.0, b.1), dot(c.0, c.1));
    Some(std::array::from_fn(|k| (da * bc[k] + db * ca[k] + dc * ab[k]) / det))
}

/// A solid with these flat faces, each a loop of points; none when they do not close.
fn polyhedron(loops: &[Vec<Vec3>]) -> Result<Option<Shape>> {
    let mut faces = Shapes::new();
    for points in loops {
        let sides = (0..points.len()).map(|k| line(points[k], points[(k + 1) % points.len()])).collect::<nuocad_kernel_occt::Result<Shapes>>()?;
        let Some(face) = if_built(face_in_plane(&wire(&sides)?, None))? else { return Ok(None) };
        faces.push(face);
    }
    let Some((solid, _)) = closed_solid(&faces.iter().collect::<Vec<_>>(), EPS)? else { return Ok(None) };
    Ok(if solid.is_valid()? { Some(solid) } else { None })
}

/// The plug of a corner between flat faces, from the points where its planes meet: each side with its two bevels (the end
/// of the bevels' rails), and the three bevels. A patch that is not flat (four corners, where outer and inner edges with
/// two distances meet) is taken as the middle plane of its outline, and the plug reaches a little past it.
fn flat_plug(shape: &Shape, faces: &[Shape], corner: Known) -> Result<Option<Plug>> {
    let planes = |of: [usize; 3]| -> Result<Option<[Plane; 3]>> {
        let [a, b, c] = of.map(|k| plane_of(&faces[k]));
        Ok(match (a?, b?, c?) {
            (Some(a), Some(b), Some(c)) => Some([a, b, c]),
            _ => None,
        })
    };
    let (Some(bevels), Some(sides)) = (planes(corner.bevels)?, planes(corner.sides)?) else { return Ok(None) };
    let on = |p: Vec3, plane: &Plane| (dot(plane.1, p) - dot(plane.1, plane.0)).abs() < 10.0 * EPS;
    // Side i lies between the bevels i - 1 and i.
    let rail = |i: usize| planes_meet([sides[i], bevels[(i + 2) % 3], bevels[i]]);
    let (Some(point), Some(r0), Some(r1), Some(r2)) = (planes_meet(bevels), rail(0), rail(1), rail(2)) else { return Ok(None) };
    let rails = [r0, r1, r2];
    let face = &faces[corner.patch];
    let ends = face.explore(Kind::Edge)?.iter().map(Shape::ends).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    let Some(chain) = edge_chain(&ends, EPS).filter(|c| c.closed) else { return Ok(None) };
    let outline: Vec<Vec3> = chain.order.iter().map(|l| ends[l.edge][usize::from(!l.forward)]).collect();
    let flat = plane_of(face)?;
    let Some(patch) = (if flat.is_some() { flat } else { middle_plane(&outline, face)? }) else { return Ok(None) };
    let over = |p: Vec3| dot(patch.1, p) - dot(patch.1, patch.0);
    let warp = if flat.is_some() { 0.0 } else { outline.iter().map(|p| over(*p).abs()).fold(f64::NEG_INFINITY, f64::max) };
    let next = |i: usize| outline[(i + 1) % outline.len()];
    let mut loops = Vec::new();
    for (i, p) in outline.iter().enumerate() {
        let q = next(i);
        let points = if let Some(side) = sides.iter().position(|s| on(*p, s) && on(q, s)) {
            vec![*p, rails[side], q]
        } else {
            let Some(bevel) = bevels.iter().position(|b| on(*p, b) && on(q, b)) else { return Ok(None) };
            let rail_of = |x: Vec3| [bevel, (bevel + 1) % 3].into_iter().find(|k| on(x, &sides[*k]));
            match (rail_of(*p), rail_of(q)) {
                (Some(a), Some(b)) if a != b => vec![*p, rails[a], point, rails[b], q],
                _ => return Ok(None),
            }
        };
        let far = |k: usize| k == 0 || dist(points[k], points[k - 1]) > 10.0 * EPS;
        loops.push((0..points.len()).filter(|k| far(*k)).map(|k| points[k]).collect::<Vec<_>>());
    }
    // Every corner of the plug on one side of the patch, or on it.
    let heights = [point, r0, r1, r2].map(over);
    let outward = heights[0] > 0.0;
    let kind = if outward { BooleanKind::Fuse } else { BooleanKind::Cut };
    let wrong = |h: &f64| if outward { *h < -warp - 10.0 * EPS } else { *h > warp + 10.0 * EPS };
    if heights[0].abs() < warp + 10.0 * EPS || heights.iter().any(wrong) {
        return Ok(None);
    }
    if flat.is_some() {
        loops.insert(0, outline.clone());
        let Some(plug) = polyhedron(&loops)? else { return Ok(None) };
        return Ok(Some(Plug { kind, volume: volume_of(&plug)?.0, shape: plug }));
    }
    // A warped patch is closed over by a low tent on its far side: in the body for what is added, in the open for what goes.
    let wide = outline.iter().map(|p| dist(*p, patch.0)).fold(f64::NEG_INFINITY, f64::max);
    let reach = (if outward { -1.0 } else { 1.0 }) * (4.0 * warp).max(wide / 10.0);
    let top = along(patch.0, patch.1, reach);
    let tent = (0..outline.len()).map(|i| vec![outline[i], next(i), top]);
    let Some(plug) = polyhedron(&tent.chain(loops).collect::<Vec<_>>())? else { return Ok(None) };
    let mut common = Boolean::new(BooleanKind::Common, &[shape], &[&plug], 0.0, false)?;
    common.simplify(true, UNIFY_ANGLE)?;
    let shared = volume_of(&common.shape()?)?.0;
    Ok(Some(Plug { kind, volume: if outward { volume_of(&plug)?.0 - shared } else { shared }, shape: plug }))
}

/// The plane through the middle of a loop that is nearly flat, facing as the face it bounds does.
fn middle_plane(points: &[Vec3], face: &Shape) -> Result<Option<Plane>> {
    let at: Vec3 = std::array::from_fn(|k| points.iter().fold(0.0, |x, p| x + p[k]) / points.len() as f64);
    let mut sum = [0.0; 3];
    for (i, p) in points.iter().enumerate() {
        let c = cross(sub(*p, at), sub(points[(i + 1) % points.len()], at));
        sum = [sum[0] + c[0], sum[1] + c[1], sum[2] + c[2]];
    }
    let size = hypot(&sum);
    if size < EPS * EPS {
        return Ok(None);
    }
    let facing = if dot(normal_near(face, at)?, sum) < 0.0 { -size } else { size };
    Ok(Some((at, sum.map(|x| x / facing))))
}

/// The plug of a corner with a curved side or bevel: a block round the patch cut up by the patch and by the bevels' own
/// surfaces run on, of which it is the one piece that does not reach the outside of the block.
fn curved_plug(faces: &[Shape], corner: Known) -> Result<Option<Plug>> {
    let patch = &faces[corner.patch];
    let [lo, hi] = patch.bounds()?;
    let reach = 2.0 * dist(lo, hi);
    let (from, to) = (lo.map(|x| x - reach), hi.map(|x| x + reach));
    let block = primitive(Solid::Box(sub(to, from)), from, [0.0, 0.0, 1.0], [1.0, 0.0, 0.0])?;
    let mut tools = vec![patch.clone()];
    for k in corner.bevels {
        let f = &faces[k];
        let kind = f.surface()?;
        if !matches!(kind, Surface::Plane | Surface::Cylinder | Surface::Cone) {
            return Ok(None);
        }
        let range = f.range()?;
        let u = if kind == Surface::Plane { [range.u[0] - 2.0 * reach, range.u[1] + 2.0 * reach] } else { [0.0, 2.0 * PI] };
        let Some(grown) = if_built(face_over(f, Range { u, v: [range.v[0] - 2.0 * reach, range.v[1] + 2.0 * reach] }))? else { return Ok(None) };
        tools.push(grown);
    }
    let Some(pieces) = if_built(split(&block, &tools.iter().collect::<Vec<_>>()))? else { return Ok(None) };
    let Some(in_patch) = strict_inside_point(patch, Some(EPS))? else { return Ok(None) };
    let mut inner = Shapes::new();
    for s in pieces.explore(Kind::Solid)? {
        let [a, b] = s.bounds()?;
        if (0..3).all(|k| a[k] > from[k] + 1e-3 && b[k] < to[k] - 1e-3) && s.point_distance(in_patch)? < EPS {
            inner.push(s);
        }
    }
    let [shape] = &inner[..] else { return Ok(None) };
    let (volume, center) = volume_of(shape)?;
    let Some(height) = height_over(patch, plane_of(patch)?, center, true)? else { return Ok(None) };
    if !shape.is_valid()? || !(volume > 0.0) || height.abs() < EPS {
        return Ok(None);
    }
    Ok(Some(Plug { kind: if height > 0.0 { BooleanKind::Fuse } else { BooleanKind::Cut }, shape: shape.clone(), volume }))
}

/// A body whose corners were run to a point, and per face of it the face it was before; none for one that came from nowhere.
struct Plugged {
    body: Body,
    from: Vec<Option<usize>>,
}

/// `shape` with the plugs added or cut away, and the bevels grown by it one face again; the faces that were side by side on
/// one surface before stay so.
fn plugged(shape: &Shape, plugs: &[&Plug]) -> Result<Option<Plugged>> {
    let mut now = shape.clone();
    for kind in [BooleanKind::Fuse, BooleanKind::Cut] {
        let some: Vec<&Shape> = plugs.iter().filter(|p| p.kind == kind).map(|p| &p.shape).collect();
        if some.is_empty() {
            continue;
        }
        let Some(made) = if_built(Boolean::new(kind, &[&now], &some, 0.0, false))? else { return Ok(None) };
        now = made.shape()?;
    }
    // Only what a plug brought or touched merges: every other edge and corner of the body stays as it is.
    let near = |p: Vec3| -> Result<bool> {
        for x in plugs {
            if x.shape.point_distance(p)? < 10.0 * EPS {
                return Ok(true);
            }
        }
        Ok(false)
    };
    let mut keep = Shapes::new();
    for e in edges_of(&now)? {
        if !near(e.middle()?)? {
            keep.push(e);
        }
    }
    for v in now.distinct(Kind::Vertex)? {
        if !near(v.point()?)? {
            keep.push(v);
        }
    }
    let whole = unified(&now, &keep.iter().collect::<Vec<_>>(), EPS, UNIFY_ANGLE)?;
    let mut solids = whole.explore(Kind::Solid)?;
    let made = if solids.len() == 1 && solid_count(shape)? == 1 { solids.remove(0) } else { whole };
    let (before, after) = (faces_of(shape)?, faces_of(&made)?);
    // A face the plugs changed is the one of before whose inside it holds, or, where they cut that place away, the one that
    // holds its inside.
    let places = Places::of(&before);
    let mut from: Vec<Option<usize>> = after.iter().map(|f| places.find(&before, f)).collect();
    let mut taken = vec![false; before.len()];
    from.iter().flatten().for_each(|k| taken[*k] = true);
    let inside = |faces: &[Shape], known: &mut HashMap<usize, Option<Vec3>>, k: usize| -> Result<Option<Vec3>> {
        if let Some(p) = known.get(&k) {
            return Ok(*p);
        }
        let p = strict_inside_point(&faces[k], Some(EPS))?;
        known.insert(k, p);
        Ok(p)
    };
    let (mut of_before, mut of_after) = (HashMap::new(), HashMap::new());
    for old_in_new in [true, false] {
        for j in 0..after.len() {
            if from[j].is_some() {
                continue;
            }
            for b in 0..before.len() {
                if taken[b] {
                    continue;
                }
                let (point, holder) =
                    if old_in_new { (inside(&before, &mut of_before, b)?, &after[j]) } else { (inside(&after, &mut of_after, j)?, &before[b]) };
                if let Some(p) = point
                    && holder.point_distance(p)? < EPS
                {
                    (from[j], taken[b]) = (Some(b), true);
                    break;
                }
            }
        }
    }
    Ok(Some(Plugged { body: Body::of(made), from }))
}

/// A chamfered body with corners run to a point.
pub struct Pointed {
    pub body: Body,
    /// Per face the one it was before.
    pub from: Vec<usize>,
}

/// Whether two shapes come nearer to each other than a corner's point may.
fn is_near(a: &Shape, b: &Shape) -> Result<bool> {
    Ok(!boxes_apart(a, b, 10.0 * EPS)? && a.distance(b)? < 10.0 * EPS)
}

/// A chamfered body with its flat corners run to a point, none when no corner changed; and the corners that stay flat
/// because their point would lie past another part of the body, or on a surface the kernel does not run on.
pub fn mitred(body: &Body, faces: &[Shape], corners: &[FlatCorner]) -> Result<(Option<Pointed>, Vec<String>)> {
    let mut plugs = Vec::new();
    for corner in corners {
        plugs.push(match corner.known() {
            Some(known) => plug(&body.shape, faces, known)?,
            None => None,
        });
    }
    // Two points that run into each other: neither corner has the room.
    let mut is_clear = Vec::new();
    for (i, p) in plugs.iter().enumerate() {
        let mut clear = p.is_some();
        for (j, q) in plugs.iter().enumerate() {
            if let (Some(p), Some(q)) = (p, q)
                && clear
                && i != j
            {
                clear = !is_near(&p.shape, &q.shape)?;
            }
        }
        is_clear.push(clear);
    }
    let all = || corners.iter().map(|c| c.at.clone()).collect();
    let some: Vec<&Plug> = plugs.iter().zip(&is_clear).filter(|(_, clear)| **clear).filter_map(|(p, _)| p.as_ref()).collect();
    if some.is_empty() {
        return Ok((None, all()));
    }
    let Some(made) = plugged(&body.shape, &some)? else { return Ok((None, all())) };
    let before = body.volume()?.0;
    let wanted = some.iter().fold(before, |v, p| v + if p.kind == BooleanKind::Fuse { p.volume } else { -p.volume });
    let from: Vec<usize> = made.from.iter().copied().flatten().collect();
    let fits = made.body.is_valid()?
        && solid_count(&made.body.shape)? == solid_count(&body.shape)?
        && made.from.len() == faces.len() - some.len()
        && from.len() == made.from.len()
        && (made.body.volume()?.0 - wanted).abs() < 1e-9 * before + EPS;
    if !crate::trace::check("the pointed corners are the material they should be", fits) {
        return Ok((None, all()));
    }
    let flat = corners.iter().zip(&is_clear).filter(|(_, clear)| !**clear).map(|(c, _)| c.at.clone()).collect();
    Ok((Some(Pointed { body: made.body, from }), flat))
}

/// The plug of one corner; none where its point has no room between the other faces.
fn plug(shape: &Shape, faces: &[Shape], corner: Known) -> Result<Option<Plug>> {
    let mut found = flat_plug(shape, faces, corner)?;
    if found.is_none() {
        found = curved_plug(faces, corner)?;
    }
    let Some(plug) = found else { return Ok(None) };
    for (k, f) in faces.iter().enumerate() {
        let own = k == corner.patch || corner.bevels.contains(&k) || corner.sides.contains(&k);
        if !own && is_near(f, &plug.shape)? {
            return Ok(None);
        }
    }
    Ok(Some(plug))
}
