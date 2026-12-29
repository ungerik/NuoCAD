//! Surface bodies: sewing, cutting, and faces on a surface.

use crate::shape::{list, raws};
use crate::{Range, Result, Shape, Shapes, Vec3, done, ffi};
use std::ptr::{NonNull, null, null_mut};

// SAFETY, for every block below: the handles are valid, each list goes with its length, each output has the size the
// header names, and what is handed out is taken once.

impl Shape {
    /// The same part turned over.
    pub fn reversed(&self) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_reversed(self.raw(), out) })
    }
    /// Whether it stands turned over in its body.
    pub fn is_reversed(&self) -> Result<bool> {
        let mut out = 0;
        done(unsafe { ffi::nk_is_reversed(self.raw(), &raw mut out) })?;
        Ok(out != 0)
    }
    /// The same part as OCCT built it, not turned over.
    pub fn forward(&self) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_forward(self.raw(), out) })
    }
    /// A copy with parts, surfaces and curves of its own.
    pub fn copied(&self) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_copied(self.raw(), out) })
    }
    /// The bounds a face's surface itself has, and the period of each direction that has one.
    pub fn surface_bounds(&self) -> Result<(Range, [Option<f64>; 2])> {
        let (mut out, mut periods) = ([0.0; 4], [0.0; 2]);
        done(unsafe { ffi::nk_surface_bounds(self.raw(), out.as_mut_ptr(), periods.as_mut_ptr()) })?;
        Ok((Range { u: [out[0], out[1]], v: [out[2], out[3]] }, periods.map(|p| (p > 0.0).then_some(p))))
    }
}

/// Shapes sewn where their edges lie within `tolerance`.
pub fn sewn(shapes: &[&Shape], tolerance: f64) -> Result<Shape> {
    let raw = raws(shapes.iter().copied());
    Shape::made(|out| unsafe { ffi::nk_sewn(raw.as_ptr(), raw.len() as u32, tolerance, out) })
}

/// A flat square face round a point, `half` to each side.
pub fn plane_face(origin: Vec3, normal: Vec3, half: f64) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_plane_face(origin.as_ptr(), normal.as_ptr(), half, out) })
}

/// What bounds a face on a surface.
#[derive(Clone, Copy)]
pub enum Outline<'a> {
    Wire(&'a Shape),
    /// A range of its parameters.
    Box(Range),
}

fn face_within(face: &Shape, outline: Outline, holes: &[&Shape], fix: bool) -> Result<Shape> {
    let raw = raws(holes.iter().copied());
    let (wire, range) = match outline {
        Outline::Wire(w) => (w.raw(), [0.0; 4]),
        Outline::Box(r) => (null(), [r.u[0], r.u[1], r.v[0], r.v[1]]),
    };
    Shape::made(|out| unsafe { ffi::nk_face_within(face.raw(), wire, range.as_ptr(), raw.as_ptr(), raw.len() as u32, i32::from(fix), out) })
}
/// A face over a range of the parameters of another's surface.
pub fn face_over(face: &Shape, range: Range) -> Result<Shape> {
    face_within(face, Outline::Box(range), &[], false)
}
/// A face on another's surface inside a wire, less the holes.
pub fn holed_face_on(face: &Shape, outer: &Shape, holes: &[&Shape]) -> Result<Shape> {
    face_within(face, Outline::Wire(outer), holes, false)
}
/// A face on another's surface inside an outline, less the holes, looked over by OCCT's repair of faces.
pub fn repaired_face(face: &Shape, outline: Outline, holes: &[&Shape]) -> Result<Shape> {
    face_within(face, outline, holes, true)
}

/// A body's double for recipes that change what they are given: faces, edges and corners of its own on the same surfaces and
/// curves, joined to each other as the body's are.
pub struct Own {
    made: NonNull<ffi::nk_own>,
    pub shape: Shape,
}

impl Own {
    pub fn of(body: &Shape) -> Result<Self> {
        let mut made = null_mut();
        let shape = Shape::made(|out| unsafe { ffi::nk_own_new(body.raw(), &raw mut made, out) })?;
        Ok(Self { made: NonNull::new(made).expect("the shim hands out a double when it says it did"), shape })
    }
    /// A shape made of the double, with the body's own part in place of each that is still as it was.
    pub fn restored(&self, shape: &Shape) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_own_restored(self.made.as_ptr(), shape.raw(), out) })
    }
}
impl Drop for Own {
    fn drop(&mut self) {
        unsafe { ffi::nk_own_free(self.made.as_ptr()) }
    }
}

/// Shapes cut where tools cross them, both sides kept, with the record of what became of the parts. OCCT works on copies.
pub struct Splitter(NonNull<ffi::nk_splitter>);

impl Splitter {
    pub fn new(args: &[&Shape], tools: &[&Shape], fuzzy: f64) -> Result<Self> {
        let (a, t) = (raws(args.iter().copied()), raws(tools.iter().copied()));
        let mut out = null_mut();
        done(unsafe { ffi::nk_splitter_new(a.as_ptr(), a.len() as u32, t.as_ptr(), t.len() as u32, fuzzy, &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a splitter when it says it did")))
    }
    pub fn shape(&self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_splitter_shape(self.0.as_ptr(), out) })
    }
    /// What a face or an edge of an input is in the result: the parts it was cut into, or itself.
    pub fn image(&self, part: &Shape) -> Result<Shapes> {
        list(|out| unsafe { ffi::nk_splitter_image(self.0.as_ptr(), part.raw(), out) })
    }
}
impl Drop for Splitter {
    fn drop(&mut self) {
        unsafe { ffi::nk_splitter_free(self.0.as_ptr()) }
    }
}
