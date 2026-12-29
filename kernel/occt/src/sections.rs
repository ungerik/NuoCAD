//! Where a plane cuts a body, and how a body looks from a side.

use crate::{Result, Shape, Vec3, done, ffi};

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
}
