//! Volumes, areas, boxes, distances and triangles.

use crate::{Result, Shape, Vec3, done, ffi};
use std::ptr::{NonNull, null_mut};

/// How a volume is integrated.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Integration {
    FixedOrder,
    /// To a relative error.
    GaussKronrod(f64),
    /// The same for the volume alone; the centre is left at zero.
    GaussKronrodVolume(f64),
    /// OCCT's adaptive integration to a relative error, for the walls of a helical sweep.
    Adaptive(f64),
}

/// How two shapes lie to each other.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gap {
    /// None where OCCT finds no nearest points.
    pub distance: Option<f64>,
    /// Whether one lies inside the other.
    pub inner: bool,
    pub done: bool,
}

// SAFETY, for every block below: the handles are valid, and each output has the size the header names.
impl Shape {
    /// The volume and its centre.
    pub fn volume_by(&self, how: Integration) -> Result<(f64, Vec3)> {
        let (method, accuracy) = match how {
            Integration::FixedOrder => (ffi::NK_BY_FIXED_ORDER, 0.0),
            Integration::GaussKronrod(e) => (ffi::NK_BY_GAUSS_KRONROD, e),
            Integration::GaussKronrodVolume(e) => (ffi::NK_BY_GAUSS_KRONROD_VOLUME, e),
            Integration::Adaptive(e) => (ffi::NK_BY_ADAPTIVE, e),
        };
        let (mut volume, mut center) = (0.0, [0.0; 3]);
        done(unsafe { ffi::nk_volume(self.raw(), method, accuracy, &raw mut volume, center.as_mut_ptr()) })?;
        Ok((volume, center))
    }

    pub fn area(&self) -> Result<f64> {
        let mut out = 0.0;
        done(unsafe { ffi::nk_area(self.raw(), &raw mut out) })?;
        Ok(out)
    }

    /// The same by OCCT's adaptive integration, to a relative error.
    pub fn area_within(&self, accuracy: f64) -> Result<f64> {
        let mut out = 0.0;
        done(unsafe { ffi::nk_area_within(self.raw(), accuracy, &raw mut out) })?;
        Ok(out)
    }

    /// The corners of the tight box round it.
    pub fn bounds(&self) -> Result<[Vec3; 2]> {
        let mut out = [[0.0; 3]; 2];
        let [low, high] = &mut out;
        done(unsafe { ffi::nk_bounds(self.raw(), low.as_mut_ptr(), high.as_mut_ptr()) })?;
        Ok(out)
    }

    pub fn gap_to(&self, other: &Self) -> Result<Gap> {
        let (mut is_done, mut solutions, mut distance, mut inner) = (0, 0, 0.0, 0);
        done(unsafe {
            ffi::nk_distance(self.raw(), other.raw(), &raw mut is_done, &raw mut solutions, &raw mut distance, &raw mut inner, null_mut(), null_mut())
        })?;
        Ok(Gap { distance: (solutions > 0).then_some(distance), inner: inner != 0, done: is_done != 0 })
    }

    /// How far apart two shapes lie; infinite where OCCT finds no answer.
    pub fn distance(&self, other: &Self) -> Result<f64> {
        Ok(self.gap_to(other)?.distance.unwrap_or(f64::INFINITY))
    }

    /// How far a point is; infinite where OCCT finds no answer.
    pub fn point_distance(&self, p: Vec3) -> Result<f64> {
        let (mut is_done, mut distance) = (0, 0.0);
        done(unsafe { ffi::nk_point_distance(self.raw(), p.as_ptr(), &raw mut is_done, &raw mut distance) })?;
        Ok(if is_done != 0 { distance } else { f64::INFINITY })
    }

    /// Whether a point lies inside one solid. OCCT finds none in a compound.
    pub fn holds(&self, p: Vec3) -> Result<bool> {
        let mut out = 0;
        done(unsafe { ffi::nk_point_inside(self.raw(), p.as_ptr(), &raw mut out) })?;
        Ok(out != 0)
    }

    /// The point of it nearest to `p`.
    pub fn nearest(&self, p: Vec3) -> Result<Option<Vec3>> {
        let (mut is_done, mut out) = (0, [0.0; 3]);
        done(unsafe { ffi::nk_nearest(self.raw(), p.as_ptr(), &raw mut is_done, out.as_mut_ptr()) })?;
        Ok((is_done != 0).then_some(out))
    }

    /// The share from 0 to 1 at which a point lies on an edge; none when it is `within` or more off it.
    pub fn place_of(&self, p: Vec3, within: f64) -> Result<Option<f64>> {
        let (mut on, mut out) = (0, 0.0);
        done(unsafe { ffi::nk_edge_place(self.raw(), p.as_ptr(), within, &raw mut on, &raw mut out) })?;
        Ok((on != 0).then_some(out))
    }

    /// Up to `most` of its places nearest to `other`, and how many there are; none where OCCT finds no answer.
    pub fn nearest_places(&self, other: &Self, most: usize) -> Result<Option<(Vec<Vec3>, usize)>> {
        let (mut is_done, mut count, mut out) = (0, 0, vec![[0.0; 3]; most]);
        done(unsafe { ffi::nk_nearest_places(self.raw(), other.raw(), most as u32, &raw mut is_done, &raw mut count, out.as_mut_ptr().cast()) })?;
        out.truncate(count as usize);
        Ok((is_done != 0).then_some((out, count as usize)))
    }
}

/// A quick box with room to spare round a shape.
pub struct QuickBox(NonNull<ffi::nk_box>);

impl QuickBox {
    pub fn of(shape: &Shape, gap: f64) -> Result<Self> {
        let mut out = null_mut();
        // SAFETY: as above.
        done(unsafe { ffi::nk_box_of(shape.raw(), gap, &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a box when it says it did")))
    }
    pub fn is_apart(&self, other: &Self) -> bool {
        // SAFETY: both are valid.
        unsafe { ffi::nk_box_apart(self.0.as_ptr(), other.0.as_ptr()) != 0 }
    }
}
impl Drop for QuickBox {
    fn drop(&mut self) {
        // SAFETY: this is its only owner.
        unsafe { ffi::nk_box_free(self.0.as_ptr()) }
    }
}

/// The triangles of a shape's faces, in the order of its distinct faces.
pub struct Mesh(NonNull<ffi::nk_mesh>);

/// The numbers of a mesh, as they lie in it.
pub struct Triangles<'a> {
    pub points: &'a [f32],
    /// Empty for `Mesh::closed`.
    pub normals: &'a [f32],
    pub indices: &'a [u32],
    /// Per face its start and count in `indices`.
    pub faces: &'a [u32],
    /// Edges as pairs of points, and per edge its start and count in points.
    pub lines: &'a [f32],
    pub edges: &'a [u32],
}

impl Mesh {
    /// `lines`: with the edges.
    pub fn of(shape: &Shape, tolerance: f64, angle: f64, lines: bool) -> Result<Self> {
        Self::made(shape, tolerance, angle, if lines { ffi::NK_MESH_LINES } else { 0 })
    }

    /// With each face as often as the shape holds it: only so do the triangles of two solids that share a face close.
    /// Without normals.
    pub fn closed(shape: &Shape, tolerance: f64, angle: f64) -> Result<Self> {
        Self::made(shape, tolerance, angle, ffi::NK_MESH_REPEATED)
    }

    fn made(shape: &Shape, tolerance: f64, angle: f64, how: i32) -> Result<Self> {
        let mut out = null_mut();
        // SAFETY: as above.
        done(unsafe { ffi::nk_mesh_new(shape.raw(), tolerance, angle, how, &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a mesh when it says it did")))
    }

    pub fn read(&self) -> Triangles<'_> {
        fn slice<T>(mesh: &Mesh, get: unsafe extern "C" fn(*const ffi::nk_mesh, *mut u32) -> *const T) -> &[T] {
            let mut count = 0;
            // SAFETY: the array has `count` items and lives as long as the mesh. An empty one can have no address.
            unsafe {
                let at = get(mesh.0.as_ptr(), &raw mut count);
                if count == 0 { &[] } else { std::slice::from_raw_parts(at, count as usize) }
            }
        }
        Triangles {
            points: slice(self, ffi::nk_mesh_points),
            normals: slice(self, ffi::nk_mesh_normals),
            indices: slice(self, ffi::nk_mesh_triangles),
            faces: slice(self, ffi::nk_mesh_faces),
            lines: slice(self, ffi::nk_mesh_lines),
            edges: slice(self, ffi::nk_mesh_edges),
        }
    }
}
impl Drop for Mesh {
    fn drop(&mut self) {
        // SAFETY: this is its only owner.
        unsafe { ffi::nk_mesh_free(self.0.as_ptr()) }
    }
}
