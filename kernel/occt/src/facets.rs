//! Flat faces made one body, and faces that have triangles alone.

use crate::shape::raws;
use crate::{Result, Shape, Vec3, done, ffi};

// SAFETY, for every block below: the handles are valid, each list goes with its length, and each output has the size the
// header names.

/// A flat face on a plane, inside `outer` less the holes, whichever way each wire runs.
pub fn facet(origin: Vec3, normal: Vec3, outer: &Shape, holes: &[Shape]) -> Result<Shape> {
    let raw = raws(holes);
    Shape::made(|out| unsafe { ffi::nk_facet(origin.as_ptr(), normal.as_ptr(), outer.raw(), raw.as_ptr(), raw.len() as u32, out) })
}

/// Shapes sewn where their edges lie within `tolerance`.
pub fn sewn(shapes: &[&Shape], tolerance: f64) -> Result<Shape> {
    let raw = raws(shapes.iter().copied());
    Shape::made(|out| unsafe { ffi::nk_sewn(raw.as_ptr(), raw.len() as u32, tolerance, out) })
}

/// One face of these triangles without a surface, in a solid or in a shell: what a STEP file calls tessellated. Every
/// triangle names three of the points.
pub fn tessellated(points: &[Vec3], triangles: &[[u32; 3]], solid: bool) -> Result<Shape> {
    let [of, count] = [points.len(), triangles.len()].map(|n| n as u32);
    Shape::made(|out| unsafe { ffi::nk_tessellated(points.as_ptr().cast(), of, triangles.as_ptr().cast(), count, i32::from(solid), out) })
}

impl Shape {
    /// A face's own triangles and their points, as they lie in the body; none where it has none.
    pub fn face_mesh(&self) -> Result<Option<(Vec<Vec3>, Vec<[u32; 3]>)>> {
        let (mut has, mut points, mut triangles) = (0, 0, 0);
        done(unsafe { ffi::nk_face_mesh_size(self.raw(), &raw mut has, &raw mut points, &raw mut triangles) })?;
        if has == 0 {
            return Ok(None);
        }
        let mut out = (vec![[0.0; 3]; points as usize], vec![[0; 3]; triangles as usize]);
        done(unsafe { ffi::nk_face_mesh(self.raw(), out.0.as_mut_ptr().cast(), out.1.as_mut_ptr().cast()) })?;
        Ok(Some(out))
    }
}
