//! Shapes as bytes, and STEP files.

use crate::shape::{list, raws};
use crate::{Result, Shape, Shapes, done, ffi};
use std::ffi::c_int;
use std::ptr::{NonNull, null_mut};

// SAFETY, for every block below: the handles are valid, the shim reads the bytes only during the call, and what is handed
// out is taken once.

/// Shapes in OCCT's binary format, without triangles. What they share, those read back share again.
pub fn write_shapes<'a>(shapes: impl IntoIterator<Item = &'a Shape>) -> Result<Vec<u8>> {
    let raw = raws(shapes);
    bytes(|out| unsafe { ffi::nk_write(raw.as_ptr(), raw.len() as u32, out) })
}

/// What a call of the shim that hands out bytes gave.
pub(crate) fn bytes(call: impl FnOnce(*mut *mut ffi::nk_bytes) -> c_int) -> Result<Vec<u8>> {
    let mut out = null_mut();
    done(call(&raw mut out))?;
    unsafe {
        let mut length = 0;
        let at = ffi::nk_bytes_data(out, &raw mut length);
        let bytes = std::slice::from_raw_parts(at, length as usize).to_vec();
        ffi::nk_bytes_free(out);
        Ok(bytes)
    }
}

pub fn read_shapes(bytes: &[u8]) -> Result<Shapes> {
    list(|out| unsafe { ffi::nk_read(bytes.as_ptr(), bytes.len() as u32, out) })
}

/// A STEP file that was read.
pub struct Step(NonNull<ffi::nk_step>);

impl Step {
    /// The file and all its shapes in one, none where it holds no shape; none at all where the bytes are no STEP file.
    pub fn read(bytes: &[u8]) -> Result<Option<(Self, Option<Shape>)>> {
        let (mut readable, mut whole, mut out) = (0, null_mut(), null_mut());
        done(unsafe { ffi::nk_step_read(bytes.as_ptr(), bytes.len() as u32, &raw mut readable, &raw mut whole, &raw mut out) })?;
        Ok(NonNull::new(out).filter(|_| readable != 0).map(|step| (Self(step), NonNull::new(whole).map(Shape::own))))
    }

    /// Per solid and then per shell the number of the entity it came from.
    pub fn entities(&mut self, solids: &[Shape], shells: &[Shape]) -> Result<Vec<Option<u32>>> {
        let (a, b) = (raws(solids), raws(shells));
        let mut out = vec![0; a.len() + b.len()];
        done(unsafe { ffi::nk_step_entities(self.0.as_ptr(), a.as_ptr(), a.len() as u32, b.as_ptr(), b.len() as u32, out.as_mut_ptr()) })?;
        Ok(out.into_iter().map(|n| (n != 0).then_some(n)).collect())
    }
}
impl Drop for Step {
    fn drop(&mut self) {
        unsafe { ffi::nk_step_free(self.0.as_ptr()) }
    }
}
