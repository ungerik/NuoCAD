//! Shapes and lists of shapes.

use crate::{Result, Vec3, done, ffi};
use std::alloc::{Layout, handle_alloc_error};
use std::cell::OnceCell;
use std::ffi::c_int;
use std::ptr::{NonNull, null_mut};

/// The kinds of parts a shape has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
pub enum Kind {
    Solid = ffi::NK_SOLID,
    Shell = ffi::NK_SHELL,
    Face = ffi::NK_FACE,
    Wire = ffi::NK_WIRE,
    Edge = ffi::NK_EDGE,
    Vertex = ffi::NK_VERTEX,
}

/// A handle to a shape. Two handles can name the same part of a body. A shape does not change, but for the edges given to
/// `wire`, `face_in_plane` and `ruled`, which are to be one's own or those of a `Working` copy.
pub struct Shape {
    at: NonNull<ffi::nk_shape>,
    /// What a face is asked for again and again.
    pub(crate) surface: OnceCell<crate::Surface>,
    pub(crate) range: OnceCell<crate::Range>,
}

impl Drop for Shape {
    fn drop(&mut self) {
        // SAFETY: this handle is its only owner.
        unsafe { ffi::nk_shape_free(self.at.as_ptr()) }
    }
}

impl Clone for Shape {
    fn clone(&self) -> Self {
        // SAFETY: the handle is valid; a clone that finds no memory ends the program as any small allocation does.
        let at = NonNull::new(unsafe { ffi::nk_shape_clone(self.raw()) }).unwrap_or_else(|| handle_alloc_error(Layout::new::<[usize; 4]>()));
        Self { at, surface: self.surface.clone(), range: self.range.clone() }
    }
}

pub type Shapes = Vec<Shape>;

impl Shape {
    /// What a call of the shim that hands out one shape gave.
    pub(crate) fn made(call: impl FnOnce(*mut *mut ffi::nk_shape) -> c_int) -> Result<Self> {
        let mut out = null_mut();
        done(call(&raw mut out))?;
        Ok(Self::own(NonNull::new(out).expect("the shim hands out a shape when it says it did")))
    }

    pub(crate) fn own(at: NonNull<ffi::nk_shape>) -> Self {
        Self { at, surface: OnceCell::new(), range: OnceCell::new() }
    }

    pub(crate) fn raw(&self) -> *const ffi::nk_shape {
        self.at.as_ptr()
    }

    /// Whether two are the same part of a body, whichever way each runs.
    pub fn is_same(&self, other: &Self) -> bool {
        // SAFETY: both handles are valid.
        unsafe { ffi::nk_shape_same(self.raw(), other.raw()) != 0 }
    }

    /// Equal for the same part. For finding parts again within one call, never for an order: it comes from an address.
    pub fn hash(&self) -> u32 {
        // SAFETY: the handle is valid.
        unsafe { ffi::nk_shape_hash(self.raw()) }
    }

    /// The parts of one kind in the order OCCT explores them, one that is met twice listed twice.
    pub fn explore(&self, kind: Kind) -> Result<Shapes> {
        // SAFETY: the handle is valid and the list is written on success.
        list(|out| unsafe { ffi::nk_explore(self.raw(), kind as c_int, 0, out) })
    }

    /// The same, each part once.
    pub fn distinct(&self, kind: Kind) -> Result<Shapes> {
        // SAFETY: as above.
        list(|out| unsafe { ffi::nk_explore(self.raw(), kind as c_int, 1, out) })
    }

    /// The parts of one kind that lie in no part of another.
    pub fn explore_outside(&self, kind: Kind, avoid: Kind) -> Result<Shapes> {
        // SAFETY: as above.
        list(|out| unsafe { ffi::nk_explore_outside(self.raw(), kind as c_int, avoid as c_int, out) })
    }

    /// Whether it is a group of shapes, and none of the kinds above.
    pub fn is_compound(&self) -> bool {
        // SAFETY: the handle is valid.
        unsafe { ffi::nk_shape_kind(self.raw()) == ffi::NK_COMPOUND }
    }

    /// What it is made of directly.
    pub fn children(&self) -> Result<Shapes> {
        // SAFETY: as above.
        list(|out| unsafe { ffi::nk_children(self.raw(), out) })
    }

    /// A copy that shares nothing with it, its parts in the same order, moved by a matrix of three rows of four.
    pub fn transformed(&self, matrix: &[f64; 12]) -> Result<Self> {
        // SAFETY: the matrix has the twelve numbers the shim reads.
        Self::made(|out| unsafe { ffi::nk_transform(self.raw(), matrix.as_ptr(), out) })
    }

    /// The same, moved without turning. A matrix that only moves rounds otherwise, which can change where the wall round a
    /// hole starts: at 0 or a whole turn before it.
    pub fn translated(&self, by: Vec3) -> Result<Self> {
        // SAFETY: the vector has the three numbers the shim reads.
        Self::made(|out| unsafe { ffi::nk_translate(self.raw(), by.as_ptr(), out) })
    }

    /// Turned a quarter turn about X: what pointed along Y points along Z.
    pub fn turned_y_up(&self) -> Result<Self> {
        // SAFETY: the handle is valid.
        Self::made(|out| unsafe { ffi::nk_turn_y_up(self.raw(), out) })
    }

    /// Whether OCCT's checker finds nothing wrong, geometry included.
    pub fn is_valid(&self) -> Result<bool> {
        let mut out = 0;
        // SAFETY: the handle is valid.
        done(unsafe { ffi::nk_valid(self.raw(), &raw mut out) })?;
        Ok(out != 0)
    }

    /// Per part of it, whether the checker finds nothing wrong with that part.
    pub fn valid_parts(&self, parts: &[&Self]) -> Result<Vec<bool>> {
        let mut out = vec![0; parts.len()];
        let raw = raws(parts.iter().copied());
        // SAFETY: `out` has a place per part.
        done(unsafe { ffi::nk_valid_parts(self.raw(), raw.as_ptr(), raw.len() as u32, out.as_mut_ptr()) })?;
        Ok(out.into_iter().map(|x| x != 0).collect())
    }

    /// Where it is placed, as three rows of four; none where it has no place of its own.
    pub fn location(&self) -> Result<Option<[f64; 12]>> {
        let (mut placed, mut out) = (0, [0.0; 12]);
        // SAFETY: `out` has the twelve places the shim writes.
        done(unsafe { ffi::nk_location(self.raw(), &raw mut placed, out.as_mut_ptr()) })?;
        Ok((placed != 0).then_some(out))
    }

    /// The same shape without its place.
    pub fn unplaced(&self) -> Result<Self> {
        // SAFETY: the handle is valid.
        Self::made(|out| unsafe { ffi::nk_unplaced(self.raw(), out) })
    }
}

/// What a call of the shim that hands out a list gave.
pub(crate) fn list(call: impl FnOnce(*mut *mut ffi::nk_shapes) -> c_int) -> Result<Shapes> {
    let mut out = null_mut();
    done(call(&raw mut out))?;
    // SAFETY: the list is ours; each of its shapes is taken out once, and the list freed after.
    unsafe {
        let taken = (0..ffi::nk_shapes_count(out)).filter_map(|i| NonNull::new(ffi::nk_shapes_take(out, i))).map(Shape::own).collect();
        ffi::nk_shapes_free(out);
        Ok(taken)
    }
}

/// The handles as the shim takes a list.
pub(crate) fn raws<'a>(shapes: impl IntoIterator<Item = &'a Shape>) -> Vec<*const ffi::nk_shape> {
    shapes.into_iter().map(Shape::raw).collect()
}

/// Shapes in one compound.
pub fn compound<'a>(shapes: impl IntoIterator<Item = &'a Shape>) -> Result<Shape> {
    let raw = raws(shapes);
    // SAFETY: the list and its handles are valid.
    Shape::made(|out| unsafe { ffi::nk_compound(raw.as_ptr(), raw.len() as u32, out) })
}

/// Faces in one shell, as they lie: nothing is sewn.
pub fn shell<'a>(faces: impl IntoIterator<Item = &'a Shape>) -> Result<Shape> {
    let raw = raws(faces);
    // SAFETY: as above.
    Shape::made(|out| unsafe { ffi::nk_shell(raw.as_ptr(), raw.len() as u32, out) })
}

/// A solid of a closed shell, turned outward.
pub fn solid_of_shell(shell: &Shape) -> Result<Shape> {
    // SAFETY: the handle is valid.
    Shape::made(|out| unsafe { ffi::nk_solid_of_shell(shell.raw(), out) })
}

/// A solid of a shell, as OCCT's repair of files makes it.
pub fn solid_from_shell(shell: &Shape) -> Result<Shape> {
    // SAFETY: the handle is valid.
    Shape::made(|out| unsafe { ffi::nk_solid_from_shell(shell.raw(), out) })
}

pub fn vertex(at: Vec3) -> Result<Shape> {
    // SAFETY: the point has three numbers.
    Shape::made(|out| unsafe { ffi::nk_vertex(at.as_ptr(), out) })
}
