//! Sections moved through space: along a path, about an axis, from one to the next, and round a cylinder.

use crate::shape::{list, raws};
use crate::{Error, Result, Shape, Shapes, Vec3, done, ffi};
use std::ptr::{NonNull, null, null_mut};

// SAFETY, for every block below: the handles are valid, each list goes with its length, and what is handed out is taken
// once.

/// How a section is carried along its path.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Carried {
    /// It turns with the path, without twisting about it.
    Turning,
    /// It only moves, held to two directions.
    Fixed { normal: Vec3, x: Vec3 },
    /// Square to the path, a direction's projection kept.
    Toward(Vec3),
}

/// A wire swept along another, with the record of what its parts drew.
pub struct Pipe(NonNull<ffi::nk_pipe>);

impl Pipe {
    /// `mitred`: the walls run on to the plane that halves a corner, else the section is carried round it as it is. `scale`:
    /// its size at the far end, 1 for the same. None where OCCT gave up.
    pub fn new(spine: &Shape, wire: &Shape, carried: Carried, mitred: bool, scale: f64) -> Result<Option<Self>> {
        let (how, direction, x) = match carried {
            Carried::Turning => (ffi::NK_PIPE_TURNING, [0.0; 3], [0.0; 3]),
            Carried::Fixed { normal, x } => (ffi::NK_PIPE_FIXED, normal, x),
            Carried::Toward(d) => (ffi::NK_PIPE_TOWARD, d, [0.0; 3]),
        };
        let mut out = null_mut();
        done(unsafe { ffi::nk_pipe_new(spine.raw(), wire.raw(), how, direction.as_ptr(), x.as_ptr(), i32::from(mitred), scale, &raw mut out) })?;
        Ok(NonNull::new(out).map(Self))
    }
    /// Closes its ends into a solid, and says whether that worked.
    pub fn close(&mut self) -> Result<bool> {
        let mut closed = 0;
        done(unsafe { ffi::nk_pipe_close(self.0.as_ptr(), &raw mut closed) })?;
        Ok(closed != 0)
    }
    pub fn shape(&self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_pipe_shape(self.0.as_ptr(), out) })
    }
    /// What an edge or a corner of the wire drew along the path.
    pub fn made_by(&self, part: &Shape) -> Result<Shapes> {
        list(|out| unsafe { ffi::nk_pipe_made(self.0.as_ptr(), part.raw(), out) })
    }
    /// What closes it where the path starts and where it ends.
    pub fn ends(&self) -> Result<[Option<Shape>; 2]> {
        let (mut first, mut last) = (null_mut(), null_mut());
        done(unsafe { ffi::nk_pipe_ends(self.0.as_ptr(), &raw mut first, &raw mut last) })?;
        Ok([first, last].map(|x| NonNull::new(x).map(Shape::own)))
    }
}
impl Drop for Pipe {
    fn drop(&mut self) {
        unsafe { ffi::nk_pipe_free(self.0.as_ptr()) }
    }
}

/// A copy turned by `angle` radians about an axis.
pub fn turned(shape: &Shape, origin: Vec3, axis: Vec3, angle: f64) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_turned(shape.raw(), origin.as_ptr(), axis.as_ptr(), angle, out) })
}

/// What a shape sweeps as it turns by an angle about an axis.
pub struct Revolved {
    pub shape: Shape,
    /// The shape itself where the turn starts and where it ends.
    pub ends: [Option<Shape>; 2],
}
pub fn revolved(shape: &Shape, origin: Vec3, axis: Vec3, angle: f64) -> Result<Revolved> {
    let (mut first, mut last) = (null_mut(), null_mut());
    let made = Shape::made(|out| unsafe { ffi::nk_revolved(shape.raw(), origin.as_ptr(), axis.as_ptr(), angle, out, &raw mut first, &raw mut last) })?;
    Ok(Revolved { shape: made, ends: [first, last].map(|x| NonNull::new(x).map(Shape::own)) })
}

/// Walls from each section to the next, with the record of which edge each rises from.
pub struct Loft(NonNull<ffi::nk_loft>);

impl Loft {
    /// Through wires, and a vertex at either end: straight from one to the next (`ruled`) or smooth through all. None where
    /// OCCT gave up.
    pub fn new(sections: &[Shape], solid: bool, ruled: bool) -> Result<Option<Self>> {
        let raw = raws(sections);
        let mut out = null_mut();
        done(unsafe { ffi::nk_loft_new(raw.as_ptr(), raw.len() as u32, i32::from(solid), i32::from(ruled), &raw mut out) })?;
        Ok(NonNull::new(out).map(Self))
    }
    pub fn shape(&self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_loft_shape(self.0.as_ptr(), out) })
    }
    /// The wall that rises from an edge of the first wire.
    pub fn wall_of(&self, edge: &Shape) -> Result<Option<Shape>> {
        let mut out = null_mut();
        done(unsafe { ffi::nk_loft_wall(self.0.as_ptr(), edge.raw(), &raw mut out) })?;
        Ok(NonNull::new(out).map(Shape::own))
    }
}
impl Drop for Loft {
    fn drop(&mut self) {
        unsafe { ffi::nk_loft_free(self.0.as_ptr()) }
    }
}

/// One direction of a B-spline surface.
#[derive(Clone, Copy)]
pub struct Knots<'a> {
    pub values: &'a [f64],
    pub repeats: &'a [i32],
    pub degree: usize,
}
impl Knots<'_> {
    fn fit(&self) -> bool {
        !self.values.is_empty() && self.values.len() == self.repeats.len()
    }
}
/// A face over a whole B-spline surface, from its rows of poles with a weight for each row.
pub fn spline_face(poles: &[Vec<Vec3>], weights: Option<&[f64]>, u: Knots, v: Knots) -> Result<Shape> {
    let flat: Vec<Vec3> = poles.concat();
    let columns = poles.first().map_or(0, Vec::len);
    assert!(poles.iter().all(|row| row.len() == columns) && u.fit() && v.fit(), "rows of one length, and a repeat for each knot");
    if weights.is_some_and(|w| w.len() != poles.len()) {
        return Err(Error::not_built("nk_spline_face", "a surface needs a weight for each row of its poles"));
    }
    Shape::made(|out| unsafe {
        ffi::nk_spline_face(
            flat.as_ptr().cast(),
            weights.map_or(null(), <[f64]>::as_ptr),
            poles.len() as u32,
            columns as u32,
            u.values.as_ptr(),
            u.repeats.as_ptr(),
            u.values.len() as u32,
            u.degree as i32,
            v.values.as_ptr(),
            v.repeats.as_ptr(),
            v.values.len() as u32,
            v.degree as i32,
            out,
        )
    })
}
/// The flat face inside a wire, which has to lie in one plane.
pub fn planar_face(wire: &Shape) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_planar_face(wire.raw(), out) })
}

/// An endless cylinder, for wires and faces on it.
pub fn cylinder(origin: Vec3, axis: Vec3, x: Vec3, radius: f64) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_cylinder(origin.as_ptr(), axis.as_ptr(), x.as_ptr(), radius, out) })
}
/// A curve in the parameters of a surface: Bézier pieces of one degree end to end, with their joins once in the poles.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CurveOn {
    pub poles: Vec<[f64; 2]>,
    pub weights: Vec<f64>,
    pub pieces: usize,
    pub degree: usize,
}
/// Curves in the parameters of a face's surface as one wire on it.
pub fn wire_on(face: &Shape, curves: &[CurveOn]) -> Result<Shape> {
    let poles: Vec<[f64; 2]> = curves.iter().flat_map(|c| &c.poles).copied().collect();
    let weights: Vec<f64> = curves.iter().flat_map(|c| &c.weights).copied().collect();
    assert!(curves.iter().all(|c| c.poles.len() == c.pieces * c.degree + 1 && c.weights.len() == c.poles.len()), "poles that fit the pieces");
    let (pieces, degrees): (Vec<u32>, Vec<i32>) = curves.iter().map(|c| (c.pieces as u32, c.degree as i32)).unzip();
    Shape::made(|out| unsafe {
        ffi::nk_wire_on(face.raw(), poles.as_ptr().cast(), weights.as_ptr(), pieces.as_ptr(), degrees.as_ptr(), curves.len() as u32, out)
    })
}
/// The shells that faces make when sewn, and whether no edge is left free.
pub fn sewn_shells(shapes: &[Shape], tolerance: f64) -> Result<(Shapes, bool)> {
    let raw = raws(shapes);
    let mut closed = 0;
    let shells = list(|out| unsafe { ffi::nk_sewn_shells(raw.as_ptr(), raw.len() as u32, tolerance, &raw mut closed, out) })?;
    Ok((shells, closed != 0))
}
