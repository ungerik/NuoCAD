//! The parts of a shape, and points on its faces. Translated from src/kernel/replicad.ts, whose functions of the same
//! names these are.

use crate::fault::Result;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::js;
use nuocad_kernel_geom::points::{EPS, PointCells};
use nuocad_kernel_geom::vec3::{along, cross, dist, unit};
use nuocad_kernel_occt::{Kind, QuickBox, Shape, Shapes, compound};
use std::cell::OnceCell;
use std::collections::HashMap;

/// Shapes told apart as parts of a body.
#[derive(Default)]
pub struct Places(HashMap<u32, Vec<usize>>);

impl Places {
    /// The place in `list` of the same part as `shape`.
    pub fn find(&self, list: &[Shape], shape: &Shape) -> Option<usize> {
        self.0.get(&shape.hash())?.iter().copied().find(|k| list[*k].is_same(shape))
    }
    pub fn add(&mut self, shape: &Shape, at: usize) {
        self.0.entry(shape.hash()).or_default().push(at);
    }
    pub fn of(list: &[Shape]) -> Self {
        let mut out = Self::default();
        for (k, s) in list.iter().enumerate() {
            if out.find(list, s).is_none() {
                out.add(s, k);
            }
        }
        out
    }
}

pub fn faces_of(shape: &Shape) -> Result<Shapes> {
    Ok(shape.distinct(Kind::Face)?)
}
pub fn edges_of(shape: &Shape) -> Result<Shapes> {
    Ok(shape.distinct(Kind::Edge)?)
}
pub fn solid_count(shape: &Shape) -> Result<usize> {
    Ok(shape.explore(Kind::Solid)?.len())
}

/// The edges that bound a face on one side only. A periodic face's seam is used twice by its face; a degenerated edge (a
/// sphere's pole) bounds nothing.
pub fn free_edges(shape: &Shape) -> Result<Shapes> {
    let (mut seen, mut counts, mut places) = (Shapes::new(), Vec::new(), Places::default());
    for face in shape.explore(Kind::Face)? {
        for edge in face.explore(Kind::Edge)? {
            if edge.is_degenerated()? {
                continue;
            }
            if let Some(k) = places.find(&seen, &edge) {
                counts[k] += 1;
            } else {
                places.add(&edge, seen.len());
                seen.push(edge);
                counts.push(1);
            }
        }
    }
    Ok(seen.into_iter().zip(counts).filter(|(_, n)| *n == 1).map(|(e, _)| e).collect())
}
pub fn open_edge_count(shape: &Shape) -> Result<usize> {
    Ok(free_edges(shape)?.len())
}

/// The diagonal of a shape's box.
pub fn size_of(shape: &Shape) -> Result<f64> {
    let [low, high] = shape.bounds()?;
    Ok(dist(low, high))
}

/// Whether two shapes' boxes lie more than `gap` apart.
pub fn boxes_apart(a: &Shape, b: &Shape, gap: f64) -> Result<bool> {
    Ok(QuickBox::of(a, gap)?.is_apart(&QuickBox::of(b, 0.0)?))
}

/// The distinct corners of a shape: its edges' ends.
pub fn corners_of(shape: &Shape) -> Result<Vec<Vec3>> {
    let (mut out, mut found) = (Vec::new(), PointCells::new());
    for e in edges_of(shape)? {
        for p in e.ends()? {
            if found.at(p).is_empty() {
                out.push(p);
                found.add(p, ());
            }
        }
    }
    Ok(out)
}

/// `[x, y, z]` with at most six decimals.
pub fn point_text(p: Vec3) -> String {
    format!("[{}]", p.map(|x| js::rounded(x, 6)).join(", "))
}

/// Shapes as one: a compound, or the one there is.
pub fn together(shapes: &[Shape]) -> Result<Shape> {
    if let [one] = shapes { Ok(one.clone()) } else { Ok(compound(shapes)?) }
}

/// How near a wall OCCT takes a point for one on it (0.001 mm), and a little more.
pub const ON_WALL_MM: f64 = 1.2e-3;
/// Whether a point lies too near a wall of one of some shapes to say on which side of it: near it, and not on it.
pub fn by_a_wall<'a>(shapes: impl IntoIterator<Item = &'a Shape>, p: Vec3) -> Result<bool> {
    for x in shapes {
        let far = x.point_distance(p)?;
        if far > 0.0 && far <= ON_WALL_MM {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The place of the first of some shapes that holds a point.
pub fn first_holding<'a>(shapes: impl IntoIterator<Item = &'a Shape>, p: Vec3) -> Result<Option<usize>> {
    for (k, x) in shapes.into_iter().enumerate() {
        if x.point_distance(p)? < EPS {
            return Ok(Some(k));
        }
    }
    Ok(None)
}

/// Whether a point lies inside one of some solids. The one that holds it moves to the front, since the next point is
/// likely in it as well.
pub fn inside_any(solids: &mut [Shape], p: Vec3) -> Result<bool> {
    if solids.is_empty() {
        return Ok(false);
    }
    let v = nuocad_kernel_occt::vertex(p)?;
    for k in 0..solids.len() {
        // The boxes tell most apart.
        if !boxes_apart(&v, &solids[k], 0.0)? && solids[k].holds(p)? {
            solids[..=k].rotate_right(1);
            return Ok(true);
        }
    }
    Ok(false)
}

/// Where a face is sampled, in shares of the range of its parameters.
pub const FACE_SAMPLES: [(f64, f64); 13] = [
    (0.5, 0.5),
    (0.25, 0.25),
    (0.75, 0.75),
    (0.25, 0.75),
    (0.75, 0.25),
    (0.1, 0.1),
    (0.9, 0.9),
    (0.1, 0.9),
    (0.9, 0.1),
    (0.5, 0.05),
    (0.05, 0.5),
    (0.5, 0.95),
    (0.95, 0.5),
];

/// Tells whether points lie on a face, off its boundary: by a share of its size, or by a given distance.
pub struct Inside<'a> {
    face: &'a Shape,
    edges: OnceCell<Shapes>,
    margin: OnceCell<f64>,
}

impl<'a> Inside<'a> {
    pub fn of(face: &'a Shape, off: Option<f64>) -> Self {
        Self { face, edges: OnceCell::new(), margin: off.map_or_else(OnceCell::new, OnceCell::from) }
    }
    pub fn margin(&self) -> Result<f64> {
        if let Some(known) = self.margin.get() {
            return Ok(*known);
        }
        let found = (size_of(self.face)? * 1e-4).max(1e-6);
        Ok(*self.margin.get_or_init(|| found))
    }
    pub fn holds(&self, p: Vec3) -> Result<bool> {
        if !(self.face.point_distance(p)? < 1e-6) {
            return Ok(false);
        }
        if self.edges.get().is_none() {
            let _ = self.edges.set(self.face.explore(Kind::Edge)?);
        }
        let off = self.margin()?;
        for e in self.edges.get().into_iter().flatten() {
            if !(e.point_distance(p)? > off) {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

/// A point on a face, off its boundary, or none when every sample misses (a narrow flat ring).
pub fn strict_inside_point(f: &Shape, off: Option<f64>) -> Result<Option<Vec3>> {
    let inside = Inside::of(f, off);
    for (u, v) in FACE_SAMPLES {
        let p = f.face_point(u, v)?;
        if inside.holds(p)? {
            return Ok(Some(p));
        }
    }
    Ok(None)
}

/// A point on a face too thin for `strict_inside_point`: its centre where that is on it, else a step in from the middle of
/// one of its edges, halved until it lands on the face.
pub fn thin_inside_point(f: &Shape, off: Option<f64>) -> Result<Option<Vec3>> {
    let flat = f.is_plane()?;
    // A step along a curved face leaves it: its foot on the surface counts.
    let onto = |p: Vec3| -> Result<Vec3> { if flat { Ok(p) } else { Ok(f.surface_point(f.parameters(p)?)?) } };
    let inside = Inside::of(f, off);
    let center = f.center()?;
    if inside.holds(center)? {
        return Ok(Some(center));
    }
    let mut starts = Vec::new();
    for e in edges_of(f)? {
        starts.push((e.middle()?, e.tangent_at(0.5)?, e.length()?));
    }
    js::sort_by(&mut starts, |x, y| y.2.total_cmp(&x.2));
    for (at, tangent, length) in starts.into_iter().take(8) {
        let inward = unit(cross(f.normal_near(at)?, tangent));
        let mut step = length / 2.0;
        while step > inside.margin()? {
            for side in [step, -step] {
                let p = onto(along(at, inward, side))?;
                if inside.holds(p)? {
                    return Ok(Some(p));
                }
            }
            step /= 2.0;
        }
    }
    Ok(None)
}

/// A point on a face, however narrow it is.
pub fn inside_point(f: &Shape) -> Result<Vec3> {
    if let Some(p) = strict_inside_point(f, None)? {
        return Ok(p);
    }
    let center = f.center()?;
    if f.point_distance(center)? < EPS {
        return Ok(center);
    }
    if let Some(p) = spread_points(f, 1)?.first() {
        return Ok(*p);
    }
    Ok(if f.is_plane()? { thin_inside_point(f, None)? } else { None }.unwrap_or(center))
}

/// How far a point may lie from the face it is a point of.
const ON_IT: f64 = 1e-4 / 10.0;
/// The shares each side of a face's range is tried at.
const GRID: [f64; 5] = [0.5, 0.17, 0.83, 0.34, 0.66];

/// Points of a face off its boundary, up to `most`, spread over it: from a grid of its parameters, or, on a face a grid
/// misses, a little in from the middles of its edges.
pub fn spread_points(face: &Shape, most: usize) -> Result<Vec<Vec3>> {
    let edges = face.explore(Kind::Edge)?;
    let margin = (size_of(face)? * 1e-4).max(1e-6);
    let outline = together(&edges)?;
    let mut out = Vec::new();
    let fits = |p: Vec3, off: f64| -> Result<bool> { Ok(face.point_distance(p)? < ON_IT && outline.point_distance(p)? > off) };
    for i in GRID {
        for j in GRID {
            if out.len() < most {
                let p = face.face_point(i, j)?;
                if fits(p, margin)? {
                    out.push(p);
                }
            }
        }
    }
    if !out.is_empty() {
        return Ok(out);
    }
    // A band is about as wide as twice its area over its outline.
    let mut around = 0.0;
    for e in &edges {
        around += e.length()?;
    }
    let width = 2.0 * face.area()? / around;
    let steps = [100.0 * margin, 10.0 * margin, 2.0 * margin, 0.2 * margin, width / 4.0, width / 40.0];
    for e in &edges {
        if e.is_degenerated()? {
            continue;
        }
        let mid = e.middle()?;
        let across = unit(cross(e.tangent_at(0.5)?, normal_near(face, mid)?));
        for step in steps {
            for side in [1.0, -1.0] {
                if out.len() < most {
                    let p = along(mid, across, side * step);
                    if fits(p, margin.min(step / 2.0))? {
                        out.push(p);
                    }
                }
            }
        }
    }
    Ok(out)
}

/// The unit normal at the point of a face's surface nearest `at`; zero at the tip of a cone, which has none. A cone's comes
/// from OCCT with the length of its radius.
pub fn normal_near(face: &Shape, at: Vec3) -> Result<Vec3> {
    Ok(unit(face.normal_near(at)?))
}
