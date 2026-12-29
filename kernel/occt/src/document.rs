//! STEP files with names, colours and assemblies.

use crate::files::bytes;
use crate::{Result, Shape, done, ffi};
use std::ptr::{NonNull, null, null_mut};

/// What a STEP file is written from: products, placed in one another.
pub struct Document(NonNull<ffi::nk_document>);

/// A product or an assembly of a document.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Product(u32);

// SAFETY, for every block below: the handles are valid, each list and text goes with its length and is read only during the
// call, and each output has the size the header names.
impl Document {
    pub fn new() -> Result<Self> {
        let mut out = null_mut();
        done(unsafe { ffi::nk_document_new(&raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a document when it says it did")))
    }

    fn product(&mut self, call: impl FnOnce(*mut ffi::nk_document, *mut u32) -> std::ffi::c_int) -> Result<Product> {
        let mut out = 0;
        done(call(self.0.as_ptr(), &raw mut out))?;
        Ok(Product(out))
    }

    /// A copy on the same surfaces and curves, for a product to take in: OCCT notes in a shape that it is a part of another, and
    /// its writer changes notes in the faces. The faces, edges and corners that two bodies share, their copies in one document
    /// share.
    pub fn copy(&mut self, shape: &Shape) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_document_copy(self.0.as_ptr(), shape.raw(), out) })
    }

    /// A product of a shape: a compound where it has several bodies.
    pub fn part(&mut self, name: &str, shape: &Shape) -> Result<Product> {
        self.product(|at, out| unsafe { ffi::nk_document_part(at, name.as_ptr().cast(), name.len() as u32, shape.raw(), out) })
    }

    /// An empty product that others are placed in.
    pub fn assembly(&mut self, name: &str) -> Result<Product> {
        self.product(|at, out| unsafe { ffi::nk_document_assembly(at, name.as_ptr().cast(), name.len() as u32, out) })
    }

    /// Gives a solid, shell or face of a product a name and a colour: linear RGB, and how far it covers. One that is no part of
    /// the product is left out.
    pub fn mark(&mut self, product: Product, shape: &Shape, name: Option<&str>, color: Option<[f64; 4]>) -> Result<()> {
        let (text, length) = name.map_or((null(), 0), |n| (n.as_ptr().cast(), n.len() as u32));
        let color = color.as_ref().map_or(null(), |c| c.as_ptr());
        done(unsafe { ffi::nk_document_mark(self.0.as_ptr(), product.0, shape.raw(), text, length, color) })
    }

    /// Places a product in an assembly, by a matrix of three rows of four; false where OCCT would not.
    pub fn place(&mut self, assembly: Product, product: Product, matrix: &[f64; 12], name: &str) -> Result<bool> {
        let mut placed = 0;
        done(unsafe {
            ffi::nk_document_place(self.0.as_ptr(), assembly.0, product.0, matrix.as_ptr(), name.as_ptr().cast(), name.len() as u32, &raw mut placed)
        })?;
        Ok(placed != 0)
    }

    /// The file's bytes: AP242, in millimetres.
    pub fn write(&mut self) -> Result<Vec<u8>> {
        bytes(|out| unsafe { ffi::nk_document_write(self.0.as_ptr(), out) })
    }
}
impl Drop for Document {
    fn drop(&mut self) {
        unsafe { ffi::nk_document_free(self.0.as_ptr()) }
    }
}

impl Shape {
    /// A copy with surfaces and curves of its own.
    pub fn copy(&self) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_copy(self.raw(), out) })
    }
}
