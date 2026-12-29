//! Where a plane cuts a body, and how a body looks from a side.

use crate::shape::list;
use crate::{Result, Shape, Shapes, Vec3, done, ffi};

/// The numbers of a spline edge.
#[derive(Clone, Debug, PartialEq)]
pub struct EdgeSpline {
    pub degree: usize,
    pub knots: Vec<f64>,
    /// The range of the parameter that the edge takes up.
    pub range: [f64; 2],
}

// SAFETY, for every block below: the handles are valid, and each output has the size the header names.
impl Shape {
    /// Of an edge whose curve is a spline.
    pub fn edge_spline(&self) -> Result<EdgeSpline> {
        let mut out = EdgeSpline { degree: 0, knots: vec![0.0; self.curve()?.knots as usize], range: [0.0; 2] };
        let mut degree = 0;
        done(unsafe { ffi::nk_edge_spline(self.raw(), &raw mut degree, out.range.as_mut_ptr(), out.knots.as_mut_ptr()) })?;
        out.degree = degree as usize;
        Ok(out)
    }

    /// The points of an edge at parameters of its curve.
    pub fn values(&self, parameters: &[f64]) -> Result<Vec<Vec3>> {
        let mut out = vec![[0.0; 3]; parameters.len()];
        done(unsafe { ffi::nk_edge_values(self.raw(), parameters.as_ptr(), parameters.len() as u32, out.as_mut_ptr().cast()) })?;
        Ok(out)
    }

    /// The curves in which a plane cuts it, in one compound.
    pub fn section(&self, origin: Vec3, normal: Vec3) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_section(self.raw(), origin.as_ptr(), normal.as_ptr(), out) })
    }

    /// A face's area and its centre, integrated at fixed order.
    pub fn area_and_center(&self) -> Result<(f64, Vec3)> {
        let (mut area, mut center) = (0.0, [0.0; 3]);
        done(unsafe { ffi::nk_face_area(self.raw(), &raw mut area, center.as_mut_ptr()) })?;
        Ok((area, center))
    }

    /// The edges seen when it is looked at against `normal`, drawn on the plane of x and y through `origin`; and which way
    /// the drawing's y runs.
    pub fn outline(&self, origin: Vec3, normal: Vec3, x: Vec3) -> Result<(Shapes, Vec3)> {
        let mut y = [0.0; 3];
        let edges = list(|out| unsafe { ffi::nk_outline(self.raw(), origin.as_ptr(), normal.as_ptr(), x.as_ptr(), y.as_mut_ptr(), out) })?;
        Ok((edges, y))
    }
}

/// A square face of a plane round `origin`, `reach` to each side.
pub fn plane_face(origin: Vec3, normal: Vec3, reach: f64) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_plane_face(origin.as_ptr(), normal.as_ptr(), reach, out) })
}
