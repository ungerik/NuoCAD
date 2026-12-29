//! Bevels, drafts and offsets, and what walls between two skins are made of.

use crate::build::{Image, image};
use crate::shape::{list, raws};
use crate::{Kind, Result, Shape, Shapes, Vec3, done, ffi};
use std::ptr::{NonNull, null, null_mut};

// SAFETY, for every block below: the handles are valid, each list goes with its length, each output has the size the
// header names, and what is handed out is taken once.

/// A bevel on edges, with its record. OCCT works on a copy of the shape.
pub struct Chamfer(NonNull<ffi::nk_chamfer>);

/// How far a bevel goes along the second face.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Second {
    Distance(f64),
    /// By its angle to the first face, in radians.
    Angle(f64),
}

impl Chamfer {
    pub fn new(shape: &Shape) -> Result<Self> {
        let mut out = null_mut();
        done(unsafe { ffi::nk_chamfer_new(shape.raw(), &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a chamfer when it says it did")))
    }
    /// Adds an edge, and those that run smoothly on from it, with the same distance along both faces.
    pub fn add(&mut self, edge: &Shape, distance: f64) -> Result<()> {
        done(unsafe { ffi::nk_chamfer_add(self.0.as_ptr(), edge.raw(), distance) })
    }
    /// The same with `distance` along `face`, one of the edge's.
    pub fn add_along(&mut self, edge: &Shape, face: &Shape, distance: f64, second: Second) -> Result<()> {
        let (second, angle) = match second {
            Second::Distance(x) => (x, 0),
            Second::Angle(x) => (x, 1),
        };
        done(unsafe { ffi::nk_chamfer_add_along(self.0.as_ptr(), edge.raw(), face.raw(), distance, second, angle) })
    }
    /// Whether an edge is in one of its chains.
    pub fn takes(&self, edge: &Shape) -> Result<bool> {
        let mut out = 0;
        done(unsafe { ffi::nk_chamfer_takes(self.0.as_ptr(), edge.raw(), &raw mut out) })?;
        Ok(out != 0)
    }
    /// The edges of the shape it bevels, those that run on from one another together.
    pub fn chains(&self) -> Result<Vec<Shapes>> {
        let count = unsafe { ffi::nk_chamfer_chains(self.0.as_ptr()) };
        (0..count).map(|c| list(|out| unsafe { ffi::nk_chamfer_edges(self.0.as_ptr(), c, out) })).collect()
    }
    /// Builds it.
    pub fn shape(&mut self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_chamfer_shape(self.0.as_ptr(), out) })
    }
    pub fn image(&mut self, face: &Shape) -> Result<Image> {
        image(|gone, out| unsafe { ffi::nk_chamfer_image(self.0.as_ptr(), face.raw(), gone, out) })
    }
    /// The faces the bevel of an edge or a corner made.
    pub fn made_at(&mut self, part: &Shape) -> Result<Shapes> {
        list(|out| unsafe { ffi::nk_chamfer_made(self.0.as_ptr(), part.raw(), out) })
    }
}
impl Drop for Chamfer {
    fn drop(&mut self) {
        unsafe { ffi::nk_chamfer_free(self.0.as_ptr()) }
    }
}

/// A copy of a shape on the same surfaces and curves, for an operation of several steps that write into what they are given.
pub struct Working(NonNull<ffi::nk_working>);

impl Working {
    pub fn of(shape: &Shape) -> Result<Self> {
        let mut out = null_mut();
        done(unsafe { ffi::nk_working_new(shape.raw(), &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a copy when it says it did")))
    }
    pub fn shape(&self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_working_shape(self.0.as_ptr(), out) })
    }
    /// What was made from the copy, with the original in place of each part that is still like it but for rounding.
    pub fn restored(&mut self, made: &Shape) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_working_restored(self.0.as_ptr(), made.raw(), out) })
    }
}
impl Drop for Working {
    fn drop(&mut self) {
        unsafe { ffi::nk_working_free(self.0.as_ptr()) }
    }
}

/// A face whose points and normals are read at many places.
pub struct Normals(NonNull<ffi::nk_normals>);

impl Normals {
    pub fn of(face: &Shape) -> Result<Self> {
        let mut out = null_mut();
        done(unsafe { ffi::nk_normals_new(face.raw(), &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a reader when it says it did")))
    }
    /// What `Shape::surface_normal` answers.
    pub fn at(&self, uv: [f64; 2]) -> Result<(Vec3, Vec3)> {
        let (mut at, mut normal) = ([0.0; 3], [0.0; 3]);
        done(unsafe { ffi::nk_normals_at(self.0.as_ptr(), uv[0], uv[1], at.as_mut_ptr(), normal.as_mut_ptr()) })?;
        Ok((at, normal))
    }
}
impl Drop for Normals {
    fn drop(&mut self) {
        unsafe { ffi::nk_normals_free(self.0.as_ptr()) }
    }
}

/// A solid with faces leaned by `angle` radians, each along its own pull, about the lines where they meet the plane through
/// `origin` square to `normal`; and per part what became of it.
pub fn draft_faces(solid: &Shape, faces: &[(&Shape, Vec3)], origin: Vec3, normal: Vec3, angle: f64, parts: &[&Shape]) -> Result<(Shape, Shapes)> {
    let raw = raws(faces.iter().map(|(f, _)| *f));
    let pulls: Vec<Vec3> = faces.iter().map(|(_, p)| *p).collect();
    let parts = raws(parts.iter().copied());
    let mut now = null_mut();
    let shape = Shape::made(|out| unsafe {
        ffi::nk_draft_faces(
            solid.raw(),
            raw.as_ptr(),
            pulls.as_ptr().cast(),
            raw.len() as u32,
            origin.as_ptr(),
            normal.as_ptr(),
            angle,
            parts.as_ptr(),
            parts.len() as u32,
            out,
            &raw mut now,
        )
    })?;
    let now = list(|out| {
        unsafe { *out = now };
        ffi::NK_OK
    })?;
    Ok((shape, now))
}

/// How the faces of an offset meet where they grow apart.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Join {
    /// Run on until they cross.
    Sharp,
    /// With a round between them.
    Round,
}

/// How an offset is built.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OffsetWay {
    pub tolerance: f64,
    /// Every face is crossed with every other, not only with its neighbours.
    pub all_faces: bool,
    pub join: Join,
}

/// A shell or solid offset along its faces' normals, with its record. OCCT works on a copy.
pub struct Offset(NonNull<ffi::nk_offset>);

impl Offset {
    /// `opened`: none for the offset of the shape, else a solid's walls, open at these faces of it.
    pub fn new(shape: &Shape, distance: f64, way: OffsetWay, opened: &[&Shape]) -> Result<Self> {
        let raw = raws(opened.iter().copied());
        let arcs = i32::from(way.join == Join::Round);
        let mut out = null_mut();
        done(unsafe {
            ffi::nk_offset_new(shape.raw(), distance, way.tolerance, i32::from(way.all_faces), arcs, raw.as_ptr(), raw.len() as u32, &raw mut out)
        })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out an offset when it says it did")))
    }
    pub fn shape(&self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_offset_shape(self.0.as_ptr(), out) })
    }
    /// The parts of one kind that were made of or from a part of the shape.
    pub fn images(&mut self, part: &Shape, kind: Kind) -> Result<Shapes> {
        list(|out| unsafe { ffi::nk_offset_images(self.0.as_ptr(), part.raw(), kind as i32, out) })
    }
}
impl Drop for Offset {
    fn drop(&mut self) {
        unsafe { ffi::nk_offset_free(self.0.as_ptr()) }
    }
}

/// A face in the plane of a wire, less a hole. OCCT may change the wires' edges: give it none of a body that is kept.
pub fn face_in_plane(outer: &Shape, hole: Option<&Shape>) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_face_in_plane(outer.raw(), hole.map_or(null(), Shape::raw), out) })
}

/// Straight lines from one edge to another. OCCT may change the edges: give it none of a body that is kept.
pub fn ruled(a: &Shape, b: &Shape) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_ruled(a.raw(), b.raw(), out) })
}

/// Shapes sewn where their edges lie together.
pub fn sewn<'a>(shapes: impl IntoIterator<Item = &'a Shape>, tolerance: f64) -> Result<Shape> {
    let raw = raws(shapes);
    Shape::made(|out| unsafe { ffi::nk_sewn(raw.as_ptr(), raw.len() as u32, tolerance, out) })
}

/// The solid between two closed shells that both face outward.
pub fn hollow_solid(outer: &Shape, inner: &Shape) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_hollow_solid(outer.raw(), inner.raw(), out) })
}

/// A solid cut up by faces: every piece.
pub fn split(solid: &Shape, tools: &[&Shape]) -> Result<Shape> {
    let raw = raws(tools.iter().copied());
    Shape::made(|out| unsafe { ffi::nk_split(solid.raw(), raw.as_ptr(), raw.len() as u32, out) })
}

/// Shapes with every part split where another crosses it.
pub fn general_fuse(shapes: &[&Shape]) -> Result<Shape> {
    let raw = raws(shapes.iter().copied());
    Shape::made(|out| unsafe { ffi::nk_general_fuse(raw.as_ptr(), raw.len() as u32, out) })
}

/// A shape whose edges and faces that lie side by side on one curve or surface are joined, but for the parts to keep.
pub fn unified(shape: &Shape, keep: &[&Shape], linear: f64, angular: f64) -> Result<Shape> {
    let raw = raws(keep.iter().copied());
    Shape::made(|out| unsafe { ffi::nk_unified(shape.raw(), raw.as_ptr(), raw.len() as u32, linear, angular, out) })
}

impl Shape {
    /// A face on this one's surface between parameters.
    pub fn face_between(&self, u: [f64; 2], v: [f64; 2]) -> Result<Self> {
        let range = [u[0], u[1], v[0], v[1]];
        Self::made(|out| unsafe { ffi::nk_face_between(self.raw(), range.as_ptr(), out) })
    }
    /// How far a point is from the whole surface a face lies on; infinite where OCCT finds no nearest point.
    pub fn surface_distance(&self, p: Vec3) -> Result<f64> {
        let (mut is_done, mut out) = (0, 0.0);
        done(unsafe { ffi::nk_surface_distance(self.raw(), p.as_ptr(), &raw mut is_done, &raw mut out) })?;
        Ok(if is_done != 0 { out } else { f64::INFINITY })
    }
    fn joints(&self) -> Result<[bool; 2]> {
        let (mut kinked, mut periodic) = (0, 0);
        done(unsafe { ffi::nk_surface_joints(self.raw(), &raw mut kinked, &raw mut periodic) })?;
        Ok([kinked != 0, periodic != 0])
    }
    /// Whether a face's surface has a crease of its own.
    pub fn is_kinked(&self) -> Result<bool> {
        Ok(self.joints()?[0])
    }
    /// Whether a face's surface closes on itself either way.
    pub fn is_periodic(&self) -> Result<bool> {
        Ok(self.joints()?[1])
    }
    /// Whether it is one shell, and not a group of them.
    pub fn is_shell(&self) -> bool {
        unsafe { ffi::nk_shape_kind(self.raw()) == ffi::NK_SHELL }
    }
}
