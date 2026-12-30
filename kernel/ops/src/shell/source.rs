//! One solid being shelled, and what is read of its faces. Translated from src/kernel/replicad.ts: `ShellSource`,
//! `faceTriangles`, `facesApart`, `roomBehind`, `meetingWalls` and the readers of a face's kind and roundness.

use super::SHELL_TOL;
use crate::fault::{Fault, Result};
use crate::fillet::places::edge_owners;
use crate::parts::{inside_any, normal_near, size_of, spread_points, together};
use crate::skins::is_smooth;
use crate::trace;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::js::hypot;
use nuocad_kernel_geom::shell_samples::{FaceTriangles, Side, has_room};
use nuocad_kernel_geom::vec3::{dot, sub};
use nuocad_kernel_occt::{Integration, Kind, Mesh, Shape, Shapes, Surface};
use std::cell::{OnceCell, RefCell};
use std::collections::HashSet;
use std::rc::Rc;

/// The most points one face is checked below.
const SAMPLES: usize = 9;

/// A point of a face off its boundary, with the outward normal there.
#[derive(Clone, Copy)]
pub struct Sample {
    pub at: Vec3,
    pub normal: Vec3,
}

/// An edge two faces share.
pub struct Joint {
    pub edge: Shape,
    pub faces: [usize; 2],
}

/// The solid, which of its faces are opened, and what the check reads of them, each worked out once. Faces are places in
/// `faces`.
pub struct Source {
    pub solid: Shape,
    pub faces: Shapes,
    /// The faces' places in the body.
    pub index: Vec<usize>,
    pub open: Vec<usize>,
    pub walls: Vec<usize>,
    pub wall_shape: Shape,
    /// By fixed order, as a shell made of it is measured: what that gets wrong of the walls both have.
    pub volume: f64,
    /// Its bounding box's diagonal.
    pub size: f64,
    pub areas: Vec<f64>,
    pub joints: Vec<Joint>,
    /// The pairs of faces that run smoothly into each other along an edge.
    pub pairs: Vec<[usize; 2]>,
    samples: Vec<OnceCell<Vec<Sample>>>,
    /// The faces' triangles, by the tolerance they were made to.
    triangles: RefCell<Vec<(f64, Rc<Vec<FaceTriangles>>)>>,
}

/// The first of some faces for which something holds.
pub fn first(some: &[usize], mut is: impl FnMut(usize) -> Result<bool>) -> Result<Option<usize>> {
    for k in some {
        if is(*k)? {
            return Ok(Some(*k));
        }
    }
    Ok(None)
}

/// All of them.
pub fn every(some: &[usize], mut is: impl FnMut(usize) -> Result<bool>) -> Result<Vec<usize>> {
    let mut out = Vec::new();
    for k in some {
        if is(*k)? {
            out.push(*k);
        }
    }
    Ok(out)
}

impl Source {
    pub fn of(solid: Shape, faces: Shapes, index: Vec<usize>, open: Vec<usize>, walls: Vec<usize>) -> Result<Self> {
        let mut joints = Vec::new();
        for x in edge_owners(&faces)? {
            if let [a, b] = x.faces[..] {
                joints.push(Joint { edge: x.edge, faces: [a, b] });
            }
        }
        let mut pairs = Vec::new();
        for Joint { edge, faces: [a, b] } in &joints {
            let mid = edge.middle()?;
            if is_smooth(normal_near(&faces[*a], mid)?, normal_near(&faces[*b], mid)?) {
                pairs.push([*a, *b]);
            }
        }
        Ok(Self {
            wall_shape: together(&walls.iter().map(|k| faces[*k].clone()).collect::<Vec<_>>())?,
            volume: solid.volume_by(Integration::FixedOrder)?.0,
            size: size_of(&solid)?,
            areas: faces.iter().map(Shape::area).collect::<nuocad_kernel_occt::Result<_>>()?,
            samples: faces.iter().map(|_| OnceCell::new()).collect(),
            triangles: RefCell::default(),
            solid,
            faces,
            index,
            open,
            walls,
            joints,
            pairs,
        })
    }

    pub fn samples(&self, k: usize) -> Result<&[Sample]> {
        if let Some(known) = self.samples[k].get() {
            return Ok(known);
        }
        let face = &self.faces[k];
        let found = spread_points(face, SAMPLES)?.into_iter().map(|at| Ok(Sample { at, normal: normal_near(face, at)? })).collect::<Result<_>>()?;
        Ok(self.samples[k].get_or_init(|| found))
    }

    /// The faces' triangles, for walls of `t`.
    pub fn triangles(&self, t: f64) -> Result<Rc<Vec<FaceTriangles>>> {
        let tolerance = mesh_tolerance(t, self.size);
        if let Some((_, known)) = self.triangles.borrow().iter().find(|x| x.0 == tolerance) {
            return Ok(known.clone());
        }
        let made = Rc::new(face_triangles(&self.solid, tolerance)?);
        self.triangles.borrow_mut().push((tolerance, made.clone()));
        Ok(made)
    }

    pub fn is_open(&self, k: usize) -> bool {
        self.open.contains(&k)
    }
    pub fn normal(&self, k: usize, near: Vec3) -> Result<Vec3> {
        normal_near(&self.faces[k], near)
    }
    /// Its normal at the point of its surface nearest its centre.
    pub fn center_normal(&self, k: usize) -> Result<Vec3> {
        self.normal(k, self.faces[k].center()?)
    }
    pub fn some(&self, of: &[usize]) -> Shapes {
        of.iter().map(|k| self.faces[*k].clone()).collect()
    }
    pub fn first_wall(&self, is: impl FnMut(usize) -> Result<bool>) -> Result<Option<usize>> {
        first(&self.walls, is)
    }
    pub fn all_flat(&self, some: &[usize]) -> Result<bool> {
        Ok(first(some, |k| Ok(!self.faces[k].is_plane()?))?.is_none())
    }
    pub fn has_free_wall(&self) -> Result<bool> {
        Ok(self.first_wall(|k| is_free(&self.faces[k]))?.is_some())
    }

    /// Whether some point inside the solid lies farther than `t` from all of the faces `from`, each point the triangles
    /// offer measured on the shapes.
    pub fn room_behind(&self, from: &[usize], t: f64) -> Result<bool> {
        let mut own = [self.solid.clone()];
        let flat = self.all_flat(&self.walls)? && self.all_flat(&self.open)?;
        let wall = if from.len() == self.walls.len() { self.wall_shape.clone() } else { together(&self.some(from))? };
        let off = if flat { 0.0 } else { 2.0 * mesh_tolerance(t, self.size) };
        has_room(&self.triangles(t)?, from, t, SHELL_TOL * 10.0, off, |q| {
            trace::in_time()?;
            Ok(wall.point_distance(q)? > t + SHELL_TOL && inside_any(&mut own, q)?)
        })
    }

    /// The pairs of walls without a common edge that lie nearer to each other than two thicknesses, so that their far sides
    /// may meet; no more than `most` of them.
    pub fn meeting_walls(&self, t: f64, most: usize) -> Result<Vec<[usize; 2]>> {
        let beside: HashSet<[usize; 2]> = self.joints.iter().flat_map(|x| [x.faces, [x.faces[1], x.faces[0]]]).collect();
        let boxes = self.walls.iter().map(|k| Ok((*k, self.faces[*k].bounds()?))).collect::<Result<Vec<_>>>()?;
        let mut out = Vec::new();
        for (i, (a, box_a)) in boxes.iter().enumerate() {
            for (b, box_b) in &boxes[i + 1..] {
                if beside.contains(&[*a, *b]) || box_gap(box_a, box_b) >= 2.0 * t {
                    continue;
                }
                if faces_apart(&self.faces[*a..=*a], &self.faces[*b..=*b])? < 2.0 * t {
                    out.push([*a, *b]);
                    if out.len() >= most {
                        return Ok(out);
                    }
                }
            }
        }
        Ok(out)
    }
}

/// How far the triangles a shell of `t` is checked on may lie from its faces, on a body of `size`. Not finer for walls
/// much thinner than the body: the triangles of a round grow without end then, and the check with them (a rounded 40 mm
/// box took 108 s at 0.01 mm).
pub fn mesh_tolerance(t: f64, size: f64) -> f64 {
    (t / 100.0).max(size * 2e-5)
}

/// The triangles of each of a shape's faces, no farther from them than `tolerance`.
pub fn face_triangles(shape: &Shape, tolerance: f64) -> Result<Vec<FaceTriangles>> {
    let mesh = Mesh::of(shape, tolerance, 0.2, false)?;
    let read = mesh.read();
    let corner = |i: u32| -> Vec3 { std::array::from_fn(|k| f64::from(read.points[3 * i as usize + k])) };
    let of_face = |[start, count]: &[u32; 2]| -> FaceTriangles {
        let (start, count) = (*start as usize, *count as usize);
        read.indices[start..start + count].as_chunks::<3>().0.iter().map(|t| t.map(corner)).collect()
    };
    Ok(read.faces.as_chunks::<2>().0.iter().map(of_face).collect())
}

/// How far apart two boxes lie, 0 where they meet: what is in them is at least as far apart.
fn box_gap(a: &[Vec3; 2], b: &[Vec3; 2]) -> f64 {
    let gap: Vec3 = std::array::from_fn(|i| 0.0_f64.max(a[0][i] - b[1][i]).max(b[0][i] - a[1][i]));
    hypot(&gap)
}

/// How far apart two sets of faces lie. OCCT throws on two spheres or cylinders about one centre or axis, which are as far
/// apart everywhere: each pair is then measured on its own, and one it throws on between points of the two.
pub fn faces_apart(a: &[Shape], b: &[Shape]) -> Result<f64> {
    let measured = |x: &Shape, y: &Shape| match x.distance(y).map_err(Fault::from) {
        Ok(d) => Ok(Some(d)),
        Err(e) if e.is_final() => Err(e),
        Err(_) => Ok(None),
    };
    if let Some(whole) = measured(&together(a)?, &together(b)?)? {
        return Ok(whole);
    }
    let between = |x: &Shape, y: &Shape| -> Result<f64> {
        let mut least = f64::INFINITY;
        for (from, to) in [(x, y), (y, x)] {
            for p in spread_points(from, SAMPLES)? {
                least = least.min(to.point_distance(p)?);
            }
        }
        Ok(least)
    };
    if let ([x], [y]) = (a, b) {
        return between(x, y);
    }
    let boxes = |faces: &[Shape]| faces.iter().map(Shape::bounds).collect::<nuocad_kernel_occt::Result<Vec<_>>>();
    let (boxes_a, boxes_b) = (boxes(a)?, boxes(b)?);
    // The pairs whose boxes lie nearest first: most of the others are then farther apart than what is found already.
    let mut pairs: Vec<(&Shape, &Shape, f64)> =
        a.iter().zip(&boxes_a).flat_map(|(x, box_x)| b.iter().zip(&boxes_b).map(move |(y, box_y)| (x, y, box_gap(box_x, box_y)))).collect();
    pairs.sort_by(|p, q| p.2.total_cmp(&q.2));
    let mut least = f64::INFINITY;
    for (x, y, at_least) in pairs {
        if at_least >= least {
            break;
        }
        trace::in_time()?;
        least = least.min(match measured(x, y)? {
            Some(d) => d,
            None => between(x, y)?,
        });
    }
    Ok(least)
}

/// Whether two solids share a point, one wholly inside the other included.
pub fn solids_meet(a: &Shape, b: &Shape) -> Result<bool> {
    let (faces_a, faces_b) = (a.explore(Kind::Face)?, b.explore(Kind::Face)?);
    if faces_apart(&faces_a, &faces_b)? < SHELL_TOL {
        return Ok(true);
    }
    let within = |inner: &[Shape], outer: &Shape| -> Result<bool> {
        let points = inner.first().map(|f| spread_points(f, 1)).transpose()?;
        Ok(if let Some([p, ..]) = points.as_deref() { inside_any(&mut [outer.clone()], *p)? } else { false })
    };
    Ok(within(&faces_a, b)? || within(&faces_b, a)?)
}

/// Whether a face lies on a free-form surface.
pub fn is_free(face: &Shape) -> Result<bool> {
    Ok(matches!(face.surface()?, Surface::Spline | Surface::Bezier))
}

/// The radius of a face that is a round bent toward `side`: a cylinder's, a sphere's, or the small one of a torus (a
/// filleted rim). Infinite for any other face. Read from how its normal turns.
pub fn round_radius(face: &Shape, side: Side) -> Result<f64> {
    let kind = face.surface()?;
    if !matches!(kind, Surface::Cylinder | Surface::Sphere | Surface::Torus) {
        return Ok(f64::INFINITY);
    }
    // Two points of the round's own circle, at most half a turn apart.
    let at = |x: f64| if kind == Surface::Cylinder { face.face_point(x, 0.5) } else { face.face_point(0.5, x) };
    let (p, q) = (at(0.25)?, at(0.75)?);
    let across = sub(q, p);
    let turn = (-side.sign() * dot(sub(normal_near(face, q)?, normal_near(face, p)?), across)) / dot(across, across);
    Ok(if turn > 0.0 { 1.0 / turn } else { f64::INFINITY })
}

/// Whether a face is a cone that runs to its point (a drilled hole's bottom).
pub fn has_tip(face: &Shape) -> Result<bool> {
    if face.surface()? != Surface::Cone {
        return Ok(false);
    }
    for e in face.explore(Kind::Edge)? {
        if e.is_degenerated()? {
            return Ok(true);
        }
    }
    Ok(false)
}
