//! Bevels.

use crate::build::{Image, image};
use crate::shape::list;
use crate::{Result, Shape, Shapes, done, ffi};
use std::ptr::{NonNull, null_mut};

// SAFETY, for every block below: the handles are valid, each output has the size the header names, and what is handed out
// is taken once.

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
