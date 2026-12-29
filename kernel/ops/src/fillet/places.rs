//! Places along edges and over faces that the checks of a fillet look at, and the skin of the body they are held against.

use crate::fault::{Fault, Result};
use crate::parts::{FACE_SAMPLES, Places, normal_near};
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::points::{self, EPS};
use nuocad_kernel_geom::vec3::{cross, dist, dot, sub, unit};
use nuocad_kernel_occt::{Kind, Shape, Shapes, Surface};
use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::f64::consts::PI;

/// How far a point may lie past a face it is said to be behind (mm): what the kernel's own places are exact to.
pub const LIE_TOLERANCE_MM: f64 = EPS;
/// How exactly a boolean's cut follows a solid's skin, with room to spare: it leaves nothing at all of a rightly taken notch.
pub const SKIN_TOLERANCE_MM: f64 = 1e-5;
/// The most that the kernel's own word for how far an edge lies off its faces is believed.
pub const EDGE_SLACK_MOST_MM: f64 = 1e-2;

/// An edge of a body and the faces it joins.
pub struct Owned {
    pub edge: Shape,
    pub faces: Vec<usize>,
}

/// The edges of some faces, each once, in the order they are met.
pub fn edge_owners(faces: &[Shape]) -> Result<Vec<Owned>> {
    let (mut out, mut edges, mut places) = (Vec::<Owned>::new(), Shapes::new(), Places::default());
    for (k, face) in faces.iter().enumerate() {
        for e in face.explore(Kind::Edge)? {
            if let Some(at) = places.find(&edges, &e) {
                if !out[at].faces.contains(&k) {
                    out[at].faces.push(k);
                }
                continue;
            }
            places.add(&e, out.len());
            edges.push(e.clone());
            out.push(Owned { edge: e, faces: vec![k] });
        }
    }
    Ok(out)
}

/// A flat face's plane: a point of it, and its normal out of the material.
pub type Plane = Option<(Vec3, Vec3)>;

/// The plane of a flat face; none for another one.
pub fn plane_of(face: &Shape) -> Result<Plane> {
    if !face.is_plane()? {
        return Ok(None);
    }
    let at = face.face_point(0.5, 0.5)?;
    Ok(Some((at, normal_near(face, at)?)))
}

/// The faces of a body and which of them each of its edges joins.
pub struct Skin {
    pub faces: Shapes,
    pub owners: Vec<Owned>,
    /// A check asks for the same few planes thousands of times.
    planes: Vec<OnceCell<Plane>>,
}

impl Skin {
    pub fn of(shape: &Shape) -> Result<Self> {
        let faces = shape.explore(Kind::Face)?;
        Ok(Self { owners: edge_owners(&faces)?, planes: faces.iter().map(|_| OnceCell::new()).collect(), faces })
    }

    fn plane(&self, k: usize) -> Result<Plane> {
        if let Some(known) = self.planes[k].get() {
            return Ok(*known);
        }
        let found = plane_of(&self.faces[k])?;
        Ok(*self.planes[k].get_or_init(|| found))
    }

    /// How far a point lies in front of the surface face `k` lies on, negative behind it, where the material is. None where
    /// a curved surface says nothing about it: the nearest point of the surface lies past the face's own stretch of it (the
    /// flat side a rounded corner runs into), or there is no single nearest one (on a cylinder's axis). With `beyond` the
    /// surface counts past that stretch as well.
    pub fn height_over(&self, k: usize, p: Vec3, beyond: bool) -> Result<Option<f64>> {
        height_over(&self.faces[k], self.plane(k)?, p, beyond)
    }
}

/// `Skin::height_over` for a face with its plane, if it is flat.
pub fn height_over(face: &Shape, plane: Plane, p: Vec3, beyond: bool) -> Result<Option<f64>> {
    if let Some((at, normal)) = plane {
        return Ok(Some(dot(sub(p, at), normal)));
    }
    let range = face.range()?;
    let uv = match face.parameters(p).map_err(Fault::from) {
        Err(e) if e.is_final() => return Err(e),
        Err(_) => return Ok(None),
        Ok(uv) => uv,
    };
    let within = |t: f64, [min, max]: [f64; 2]| [t - 2.0 * PI, t, t + 2.0 * PI].iter().any(|x| *x > min - 1e-6 && *x < max + 1e-6);
    if !beyond && !(within(uv[0], range.u) && within(uv[1], range.v)) {
        return Ok(None);
    }
    let (foot, normal) = face.surface_normal(uv)?;
    Ok(Some(dot(sub(p, foot), unit(normal))))
}

/// Whether the material's corner along the edge between two faces is an outer one.
pub fn is_convex(edge: &Shape, a: &Shape, b: &Shape) -> Result<bool> {
    let at = edge.middle()?;
    let side = unit(cross(normal_near(b, at)?, unit(edge.tangent_at(0.5)?)));
    let off = |k: f64| b.point_distance([at[0] + k * side[0], at[1] + k * side[1], at[2] + k * side[2]]);
    // Which way b runs from the edge: behind a at an outer corner.
    Ok(dot(side, normal_near(a, at)?) * if off(1e-3)? <= off(-1e-3)? { 1.0 } else { -1.0 } < 0.0)
}

/// How far, by the kernel's own word, the edges of some faces can lie off the surfaces they join: next to nothing between
/// flat and round faces, 1e-4 mm on a free-form one and now and then 1e-2. A place on such an edge is no more exact.
pub fn edge_slack<'a>(faces: impl IntoIterator<Item = &'a Shape>) -> Result<f64> {
    let mut most = 0.0_f64;
    for f in faces {
        for e in f.explore(Kind::Edge)? {
            most = most.max(e.tolerance()?);
        }
    }
    Ok(most.min(EDGE_SLACK_MOST_MM))
}

/// A distance that a check goes by: none found would read as clear of everything.
pub fn told(distance: f64) -> Result<f64> {
    points::told(distance).ok_or_else(|| Fault::Plain("the kernel could not tell how far two parts of the rounded body are apart".into()))
}

/// Whether a face is made of straight lines.
fn is_ruled(s: Surface) -> bool {
    matches!(s, Surface::Plane | Surface::Cylinder | Surface::Cone | Surface::Extrusion)
}

/// Whether a face can bulge out between its edges, as half a ball does whose only edge lies flat on the body.
pub fn bulges(face: &Shape) -> Result<bool> {
    Ok(!is_ruled(face.surface()?))
}

/// Into how many parts an edge is split to look at the places between them: a straight one, a curved one, and each span of a
/// spline, whose curve can turn in every one of them.
pub const STRAIGHT_PARTS: usize = 4;
const CURVED_PARTS: usize = 24;
const SPAN_PARTS: usize = 12;
/// The most spans of a spline that are looked at one by one. One with more gets as many places as this many spans.
const MOST_SPANS: usize = 40;
/// The most places on an edge or a face that the result is asked about one by one.
pub const MOST_PLACES: usize = 100;
/// The most places along one range of a face's parameters that are looked at.
const MOST_LINES: usize = 4 * MOST_SPANS;

pub fn edge_parts(edge: &Shape) -> Result<usize> {
    let curve = edge.curve()?;
    Ok(if curve.is_line() {
        STRAIGHT_PARTS
    } else if !curve.is_spline() {
        CURVED_PARTS
    } else {
        CURVED_PARTS.max(SPAN_PARTS * (curve.knots as usize).saturating_sub(1).min(MOST_SPANS))
    })
}

fn even(n: usize) -> Vec<f64> {
    let n = n.min(MOST_LINES);
    (0..=n).map(|i| i as f64 / n as f64).collect()
}

/// The places from 0 to 1 along each range of a face's parameters to look at it at: `parts` parts of it, and `per_span`
/// parts of each span of a spline, which can bulge out in every one of them.
pub fn parameter_lines(face: &Shape, parts: usize, per_span: usize) -> Result<[Vec<f64>; 2]> {
    let kind = face.surface()?;
    if kind != Surface::Spline {
        // A spline turned or drawn out: its edges have as many spans.
        let mut spans = 1;
        if !is_ruled(kind) && !matches!(kind, Surface::Sphere | Surface::Torus) {
            for e in face.explore(Kind::Edge)? {
                spans = spans.max(edge_parts(&e)? / SPAN_PARTS);
            }
        }
        let lines = even(parts.max(per_span * spans));
        return Ok([lines.clone(), lines]);
    }
    let range = face.range()?;
    let [us, vs] = face.knots()?;
    let lines = |knots: &[(f64, i32)], [min, max]: [f64; 2]| -> Vec<f64> {
        let mut ends = vec![0.0];
        ends.extend(knots.iter().map(|(k, _)| (k - min) / (max - min)).filter(|t| *t > EPS && *t < 1.0 - EPS));
        ends.push(1.0);
        let spans = ends.len() - 1;
        let each = per_span.max(parts.div_ceil(spans));
        if spans * each > MOST_LINES {
            return even(MOST_LINES);
        }
        let mut out = vec![0.0];
        for w in ends.windows(2) {
            out.extend((0..each).map(|n| w[0] + ((w[1] - w[0]) * (n + 1) as f64) / each as f64));
        }
        out
    };
    Ok([lines(&us, range.u), lines(&vs, range.v)])
}

/// Where a face that bulges out between its edges is looked at first: FACE_SAMPLES, and places in every span of one with
/// several.
pub fn face_places(face: &Shape) -> Result<Vec<(f64, f64)>> {
    let [us, vs] = parameter_lines(face, 4, 2)?;
    let mut out = FACE_SAMPLES.to_vec();
    if us.len() > 5 || vs.len() > 5 {
        out.extend(us.iter().flat_map(|u| vs.iter().map(move |v| (*u, *v))));
    }
    Ok(out)
}

/// A place of a face's surface, if it lies on the face.
pub fn point_on_face(face: &Shape, u: f64, v: f64) -> Result<Option<Vec3>> {
    let p = face.face_point(u, v)?;
    Ok((face.point_distance(p)? < EPS).then_some(p))
}
pub fn points_on_face(face: &Shape, places: &[(f64, f64)]) -> Result<Vec<Vec3>> {
    let mut out = Vec::new();
    for (u, v) in places {
        out.extend(point_on_face(face, *u, *v)?);
    }
    Ok(out)
}

/// Places along an edge, both its ends among them.
pub fn edge_points(edge: &Shape) -> Result<Vec<Vec3>> {
    let parts = edge_parts(edge)?;
    Ok(edge.points_at(&(0..=parts).map(|i| i as f64 / parts as f64).collect::<Vec<_>>())?)
}

/// At most MOST_PLACES of some places, spread evenly over them.
pub fn spread<T: Copy>(places: &[T]) -> Vec<T> {
    places.iter().copied().step_by(places.len().div_ceil(MOST_PLACES).max(1)).collect()
}

/// Places along the edges of a face.
pub fn outline_points(face: &Shape) -> Result<Vec<Vec3>> {
    let mut out = Vec::new();
    for e in face.explore(Kind::Edge)? {
        out.extend(edge_points(&e)?);
    }
    Ok(out)
}

/// What a check reads off a place.
type Value<'a> = &'a dyn Fn(Vec3) -> Result<f64>;

/// The places on a curved edge where `value` is greatest: from every place of `edge_parts` that is no lower than those
/// beside it uphill in ever smaller steps. None on a straight edge, where an end is.
fn extreme_points_on_edge(edge: &Shape, value: Value) -> Result<Vec<Vec3>> {
    let parts = edge_parts(edge)?;
    if parts == STRAIGHT_PARTS {
        return Ok(Vec::new());
    }
    let at = |t: f64| -> Result<(f64, Vec3, f64)> {
        let p = edge.point_at(t)?;
        Ok((t, p, value(p)?))
    };
    let places = (0..=parts).map(|i| at(i as f64 / parts as f64)).collect::<Result<Vec<_>>>()?;
    let mut out = Vec::new();
    for (i, x) in places.iter().enumerate() {
        let beside = |k: Option<usize>| k.and_then(|k| places.get(k)).map_or(f64::NEG_INFINITY, |y| y.2);
        if !(x.2 >= beside(i.checked_sub(1)) && x.2 >= beside(Some(i + 1)) && x.2 > f64::NEG_INFINITY) {
            continue;
        }
        let mut best = *x;
        let mut step = 0.5 / parts as f64;
        while step > 1e-7 {
            for t in [best.0 - step, best.0 + step] {
                if !(0.0..=1.0).contains(&t) {
                    continue;
                }
                let next = at(t)?;
                if next.2 > best.2 {
                    best = next;
                }
            }
            step /= 2.0;
        }
        out.push(best.1);
    }
    Ok(out)
}

/// The place on a face where `value` is greatest, to a hundred-thousandth of the face: from the best sample uphill in ever
/// smaller steps. None when no sample lies on the face.
pub fn extreme_point(face: &Shape, value: Value) -> Result<Option<Vec3>> {
    let mut best: Option<(f64, f64, Vec3, f64)> = None;
    let better = |best: &mut Option<(f64, f64, Vec3, f64)>, u: f64, v: f64| -> Result<bool> {
        if !(0.0..=1.0).contains(&u) || !(0.0..=1.0).contains(&v) {
            return Ok(false);
        }
        let p = face.face_point(u, v)?;
        let here = value(p)?;
        if best.is_some_and(|b| here <= b.3) || point_on_face(face, u, v)?.is_none() {
            return Ok(false);
        }
        *best = Some((u, v, p, here));
        Ok(true)
    };
    for (u, v) in face_places(face)? {
        better(&mut best, u, v)?;
    }
    let mut step = 0.125;
    while step > 1e-5 {
        // A few steps of each size: more only where the last ones went uphill.
        for _ in 0..8 {
            let Some((u, v, ..)) = best else { break };
            let mut moved = false;
            for (du, dv) in [(step, 0.0), (-step, 0.0), (0.0, step), (0.0, -step)] {
                if better(&mut best, u + du, v + dv)? {
                    moved = true;
                    break;
                }
            }
            if !moved {
                break;
            }
        }
        step /= 2.0;
    }
    Ok(best.map(|b| b.2))
}

/// A point as a key.
pub fn key(p: Vec3) -> [u64; 3] {
    // 0 and −0 are one place.
    p.map(|x| (x + 0.0).to_bits())
}

/// The places of some faces and edges of a skin that stand farthest over each of its surfaces `under`, and farthest below
/// it: on a curved edge, or on a face that bulges out between its edges, such a place can lie between those that are looked
/// at. What lies on a surface stands nowhere off it.
pub fn farthest_points(skin: &Skin, some: &[usize], edges: &[&Owned], under: &[usize]) -> Result<Vec<Vec3>> {
    let mut bulging = Vec::new();
    for k in some {
        if bulges(&skin.faces[*k])? {
            bulging.push(*k);
        }
    }
    let mut out = Vec::new();
    for k in under {
        // Most places are asked about for either side.
        let heights: RefCell<HashMap<[u64; 3], Option<f64>>> = RefCell::default();
        for sign in [1.0, -1.0] {
            let height = |p: Vec3| -> Result<f64> {
                let at = key(p);
                let known = heights.borrow().get(&at).copied();
                let found = if let Some(h) = known { h } else { skin.height_over(*k, p, false)? };
                heights.borrow_mut().insert(at, found);
                Ok(found.map_or(f64::NEG_INFINITY, |h| sign * h))
            };
            for e in edges.iter().filter(|e| !e.faces.contains(k)) {
                crate::trace::in_time()?;
                out.extend(extreme_points_on_edge(&e.edge, &height)?);
            }
            for f in bulging.iter().filter(|f| *f != k) {
                crate::trace::in_time()?;
                out.extend(extreme_point(&skin.faces[*f], &height)?);
            }
        }
    }
    Ok(out)
}

/// Each of `points` once: an edge is sampled with either of the faces it joins, a corner with every edge that ends there.
pub fn distinct_points(points: impl IntoIterator<Item = Vec3>) -> Vec<Vec3> {
    let (mut out, mut at) = (Vec::new(), HashMap::new());
    for p in points {
        match at.entry(crate::parts::point_text(p)) {
            std::collections::hash_map::Entry::Occupied(e) => out[*e.get()] = p,
            std::collections::hash_map::Entry::Vacant(e) => {
                e.insert(out.len());
                out.push(p);
            }
        }
    }
    out
}

/// How near a solid's skin OCCT counts a point as on it when it looks for one inside a solid.
const INSIDE_TOLERANCE_MM: f64 = 1e-3;

/// Where points lie to a solid's skin.
pub struct SolidSides<'a> {
    solid: &'a Shape,
    solids: Shapes,
    shells: Shapes,
    faces: OnceCell<Shapes>,
}

impl<'a> SolidSides<'a> {
    pub fn of(solid: &'a Shape) -> Result<Self> {
        Ok(Self { solids: solid.explore(Kind::Solid)?, shells: solid.explore(Kind::Shell)?, faces: OnceCell::new(), solid })
    }

    /// How far a point is off the skin (mm).
    pub fn off_skin(&self, p: Vec3) -> Result<f64> {
        let mut least = f64::INFINITY;
        for x in &self.shells {
            least = least.min(told(x.point_distance(p)?)?);
        }
        Ok(least)
    }

    /// Whether that is farther than its inside is told apart to.
    pub fn clear(&self, p: Vec3) -> Result<bool> {
        Ok(self.off_skin(p)? > 2.0 * INSIDE_TOLERANCE_MM)
    }

    /// For a point that is clear of the skin, whether it lies in the solid.
    pub fn inside(&self, p: Vec3) -> Result<bool> {
        for x in &self.solids {
            if told(x.point_distance(p)?)? < EPS {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// How deep a point lies in the solid, negative outside; told right next to the skin as well.
    pub fn depth(&self, p: Vec3) -> Result<f64> {
        self.depth_at(p, self.off_skin(p)?)
    }

    /// The same for a caller that has measured how far the point is off the skin.
    pub fn depth_at(&self, p: Vec3, off: f64) -> Result<f64> {
        if off > 2.0 * INSIDE_TOLERANCE_MM {
            return Ok(if self.inside(p)? { off } else { -off });
        }
        if off <= EPS {
            return Ok(0.0);
        }
        // Here OCCT counts a point outside as inside: the nearest face tells. Of several that meet nearest to the point, one
        // can lean over it; the one it stands farthest over or under tells.
        if self.faces.get().is_none() {
            let _ = self.faces.set(self.solid.explore(Kind::Face)?);
        }
        let mut over = 0.0_f64;
        for face in self.faces.get().into_iter().flatten() {
            if told(face.point_distance(p)?)? > off + EPS {
                continue;
            }
            let foot = face.nearest(p)?.ok_or_else(|| Fault::Plain("the kernel could not tell on which side of the rounded body a point lies".into()))?;
            let height = dot(sub(p, foot), normal_near(face, foot)?);
            if height.abs() > over.abs() {
                over = height;
            }
        }
        Ok(if over > 0.0 { -off } else { off })
    }
}

/// Whether two places are the same to the kernel.
pub fn same(a: Vec3, b: Vec3) -> bool {
    dist(a, b) < EPS
}
