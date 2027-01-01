//! Changing a finished body.

use crate::shape::{list, raws};
use crate::{Result, Shape, Shapes, Vec3, done, ffi};
use std::ptr::{NonNull, null_mut};

// SAFETY, for every block below: the handles are valid, each list goes with its length, each output has the size the
// header names, and what is handed out is taken once.

/// Every closed room between faces that cross one another, with the record of what each face became.
pub struct Rooms(NonNull<ffi::nk_rooms>);

impl Rooms {
    pub fn between(faces: &[&Shape]) -> Result<Self> {
        let raw = raws(faces.iter().copied());
        let mut out = null_mut();
        done(unsafe { ffi::nk_rooms_new(raw.as_ptr(), raw.len() as u32, &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out rooms when it says it did")))
    }
    pub fn shape(&self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_rooms_shape(self.0.as_ptr(), out) })
    }
    /// The pieces that one of the faces is in the rooms' walls.
    pub fn image(&self, face: &Shape) -> Result<Shapes> {
        list(|out| unsafe { ffi::nk_rooms_image(self.0.as_ptr(), face.raw(), out) })
    }
}
impl Drop for Rooms {
    fn drop(&mut self) {
        unsafe { ffi::nk_rooms_free(self.0.as_ptr()) }
    }
}

impl Shape {
    /// A copy made larger or smaller about a point, its parts in the same order.
    pub fn scaled(&self, about: Vec3, factors: Vec3) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_scaled(self.raw(), about.as_ptr(), factors.as_ptr(), out) })
    }

    /// A solid without some of its faces, and what each of `parts` became.
    pub fn without_faces(&self, faces: &[&Self], parts: &[&Self]) -> Result<(Self, Vec<Shapes>)> {
        let (raw, all) = (raws(faces.iter().copied()), raws(parts.iter().copied()));
        let (mut now, mut counts) = (null_mut(), vec![0; parts.len()]);
        let shape = Self::made(|out| unsafe {
            ffi::nk_without_faces(self.raw(), raw.as_ptr(), raw.len() as u32, all.as_ptr(), all.len() as u32, out, &raw mut now, counts.as_mut_ptr())
        })?;
        let mut now = list(|out| {
            unsafe { *out = now };
            ffi::NK_OK
        })?
        .into_iter();
        Ok((shape, counts.into_iter().map(|n| now.by_ref().take(n as usize).collect()).collect()))
    }

    /// The same stretch of the surface that lies `distance` along a face's normal; none where there is none.
    pub fn offset_face(&self, distance: f64) -> Result<Option<Self>> {
        let (mut is_done, mut out) = (0, null_mut());
        done(unsafe { ffi::nk_offset_face(self.raw(), distance, &raw mut is_done, &raw mut out) })?;
        Ok(if is_done != 0 { NonNull::new(out).map(Self::own) } else { None })
    }

    /// As OCCT's repair of files makes it: edges that lie on their faces, outlines that close.
    pub fn fixed(&self, precision: f64, most: f64) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_fixed(self.raw(), precision, most, out) })
    }
}
