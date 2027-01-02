//! Exact measuring of edges and faces.

use crate::shape::list;
use crate::{Result, Shape, Shapes, Vec3, done, ffi};
use std::ptr::null;

// SAFETY, for every block below: the handles are valid, each list goes with its length, and each output has the size the
// header names.

/// What curve an edge runs along: its kind as GeomAbs_CurveType numbers it, and of a circle or an ellipse its place.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Conic {
    pub kind: i32,
    pub center: Vec3,
    pub axis: Vec3,
    /// The larger one and the smaller one.
    pub radii: [f64; 2],
}

/// An edge at a place: the point and the first two derivatives.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CurveBend {
    pub at: Vec3,
    pub first: Vec3,
    pub second: Vec3,
}

/// A surface at a place, with every first and second derivative.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SurfaceBend {
    pub at: Vec3,
    pub du: Vec3,
    pub dv: Vec3,
    pub duu: Vec3,
    pub dvv: Vec3,
    pub duv: Vec3,
}

/// Where a ray meets a body.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Struck {
    pub face: usize,
    pub at: Vec3,
    pub distance: f64,
}

/// What `nk_face_sizes` tells of a cylinder, a cone, a ball or a torus.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sizes {
    pub origin: Vec3,
    pub axis: Vec3,
    pub sizes: [f64; 2],
}

impl Shape {
    pub fn conic(&self) -> Result<Conic> {
        let mut c = Conic { kind: 0, center: [0.0; 3], axis: [0.0; 3], radii: [0.0; 2] };
        done(unsafe { ffi::nk_edge_conic(self.raw(), &raw mut c.kind, c.center.as_mut_ptr(), c.axis.as_mut_ptr(), c.radii.as_mut_ptr()) })?;
        Ok(c)
    }
    /// An edge at shares from 0 to 1 of its parameter's range.
    pub fn curve_bends(&self, at: &[f64]) -> Result<Vec<CurveBend>> {
        let mut out = vec![[[0.0; 3]; 3]; at.len()];
        done(unsafe { ffi::nk_edge_bends(self.raw(), at.as_ptr(), at.len() as u32, out.as_mut_ptr().cast()) })?;
        Ok(out.into_iter().map(|[at, first, second]| CurveBend { at, first, second }).collect())
    }
    pub fn face_sizes(&self) -> Result<Sizes> {
        let mut s = Sizes { origin: [0.0; 3], axis: [0.0; 3], sizes: [0.0; 2] };
        done(unsafe { ffi::nk_face_sizes(self.raw(), s.origin.as_mut_ptr(), s.axis.as_mut_ptr(), s.sizes.as_mut_ptr()) })?;
        Ok(s)
    }
    pub fn face_tolerance(&self) -> Result<f64> {
        let mut out = 0.0;
        done(unsafe { ffi::nk_face_tolerance(self.raw(), &raw mut out) })?;
        Ok(out)
    }
    /// A face's surface at pairs of its parameters, not turned as the face is.
    pub fn surface_bends(&self, uv: &[[f64; 2]]) -> Result<Vec<SurfaceBend>> {
        let mut out = vec![[[0.0; 3]; 6]; uv.len()];
        done(unsafe { ffi::nk_face_bends(self.raw(), uv.as_ptr().cast(), uv.len() as u32, out.as_mut_ptr().cast()) })?;
        Ok(out.into_iter().map(|[at, du, dv, duu, dvv, duv]| SurfaceBend { at, du, dv, duu, dvv, duv }).collect())
    }
    /// Where rays, a start and a way each, first meet the shape's distinct faces further off than `least`.
    pub fn struck(&self, rays: &[[Vec3; 2]], least: f64) -> Result<Vec<Option<Struck>>> {
        let (mut faces, mut out) = (vec![0; rays.len()], vec![[0.0; 4]; rays.len()]);
        done(unsafe { ffi::nk_rays(self.raw(), rays.as_ptr().cast(), rays.len() as u32, least, faces.as_mut_ptr(), out.as_mut_ptr().cast()) })?;
        let one = |(face, [x, y, z, distance]): (i32, [f64; 4])| usize::try_from(face).ok().map(|face| Struck { face, at: [x, y, z], distance });
        Ok(faces.into_iter().zip(out).map(one).collect())
    }
    /// A wire's edges laid onto it: along a direction, both ways, or square to its faces.
    pub fn with_wire_laid_on(&self, wire: &Self, along: Option<Vec3>) -> Result<Shapes> {
        let along = along.as_ref().map_or(null(), |a| a.as_ptr());
        list(|out| unsafe { ffi::nk_projected(wire.raw(), self.raw(), along, out) })
    }
}
