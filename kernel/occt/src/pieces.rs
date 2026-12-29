//! What single questions about a body need.

use crate::{Result, Shape, Vec3, done, ffi};
use std::ptr::null_mut;

/// A Bézier piece of a curve: its control points, with their weights where it is rational.
#[derive(Clone, Debug, PartialEq)]
pub struct Bezier {
    pub points: Vec<Vec3>,
    pub weights: Option<Vec<f64>>,
}

/// Where two shapes are nearest.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Nearest {
    pub distance: f64,
    pub from: Vec3,
    pub to: Vec3,
    /// Whether one lies inside the other. OCCT tells it of two solids alone.
    pub inner: bool,
}

// SAFETY, for every block below: the handles are valid, and each output has the size the header names.
impl Shape {
    /// An edge's curve between its ends as Bézier pieces, one for each span of its spline.
    pub fn beziers(&self) -> Result<Vec<Bezier>> {
        let (mut pieces, mut degree, mut rational) = (0, 0, 0);
        done(unsafe { ffi::nk_edge_beziers(self.raw(), &raw mut pieces, &raw mut degree, &raw mut rational, null_mut(), null_mut()) })?;
        let each = degree as usize + 1;
        let (mut poles, mut weights) = (vec![[0.0; 3]; pieces as usize * each], vec![0.0; pieces as usize * each]);
        done(unsafe {
            ffi::nk_edge_beziers(self.raw(), &raw mut pieces, &raw mut degree, &raw mut rational, poles.as_mut_ptr().cast(), weights.as_mut_ptr())
        })?;
        let piece = |(p, w): (&[Vec3], &[f64])| Bezier { points: p.to_vec(), weights: (rational != 0).then(|| w.to_vec()) };
        Ok(poles.chunks(each).zip(weights.chunks(each)).map(piece).collect())
    }

    /// Whether a part runs in its body the way it was made.
    pub fn is_forward(&self) -> Result<bool> {
        let mut out = 0;
        done(unsafe { ffi::nk_is_forward(self.raw(), &raw mut out) })?;
        Ok(out != 0)
    }

    pub fn sphere_radius(&self) -> Result<f64> {
        let mut out = 0.0;
        done(unsafe { ffi::nk_sphere_radius(self.raw(), &raw mut out) })?;
        Ok(out)
    }

    /// Where it is nearest to another shape; none where OCCT finds no answer.
    pub fn nearest_pair(&self, other: &Self) -> Result<Option<Nearest>> {
        let (mut is_done, mut solutions, mut inner) = (0, 0, 0);
        let mut out = Nearest { distance: 0.0, from: [0.0; 3], to: [0.0; 3], inner: false };
        done(unsafe {
            ffi::nk_nearest_pair(
                self.raw(),
                other.raw(),
                &raw mut is_done,
                &raw mut solutions,
                &raw mut out.distance,
                &raw mut inner,
                out.from.as_mut_ptr(),
                out.to.as_mut_ptr(),
            )
        })?;
        out.inner = inner != 0;
        Ok((is_done != 0 && solutions > 0).then_some(out))
    }
}
