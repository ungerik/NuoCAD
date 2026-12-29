//! Building shapes.

use crate::shape::{list, raws};
use crate::{Result, Shape, Shapes, Vec3, done, ffi};
use std::ptr::{NonNull, null, null_mut};

// SAFETY, for every block below: the handles are valid, each list goes with its length, and what is handed out is taken
// once.

pub fn line(a: Vec3, b: Vec3) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_line(a.as_ptr(), b.as_ptr(), out) })
}
/// The arc through three points.
pub fn arc(a: Vec3, mid: Vec3, b: Vec3) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_arc(a.as_ptr(), mid.as_ptr(), b.as_ptr(), out) })
}
pub fn circle(center: Vec3, normal: Vec3, radius: f64) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_circle(center.as_ptr(), normal.as_ptr(), radius, out) })
}
/// The part of a circle from one angle to another, in radians from `x` about `normal`.
pub fn circle_arc(center: Vec3, normal: Vec3, x: Vec3, radius: f64, [from, to]: [f64; 2]) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_circle_arc(center.as_ptr(), normal.as_ptr(), x.as_ptr(), radius, from, to, out) })
}
/// A B-spline edge; `weights` empty for a polynomial one.
pub fn spline(poles: &[Vec3], weights: &[f64], knots: &[(f64, i32)], degree: usize) -> Result<Shape> {
    let (values, repeats): (Vec<f64>, Vec<i32>) = knots.iter().copied().unzip();
    let (weight_count, weights) = (weights.len() as u32, if weights.is_empty() { null() } else { weights.as_ptr() });
    Shape::made(|out| unsafe {
        ffi::nk_spline_edge(
            poles.as_ptr().cast(),
            weights,
            weight_count,
            poles.len() as u32,
            values.as_ptr(),
            repeats.as_ptr(),
            values.len() as u32,
            degree as i32,
            out,
        )
    })
}
/// The same with one repeat less at each inner knot, given with as many as the degree, so that the curve is smooth there;
/// none where that would move it by more than `within`.
pub fn smooth_spline(poles: &[Vec3], weights: &[f64], knots: &[(f64, i32)], degree: usize, within: f64) -> Result<Option<Shape>> {
    let (values, repeats): (Vec<f64>, Vec<i32>) = knots.iter().copied().unzip();
    let (weight_count, weights) = (weights.len() as u32, if weights.is_empty() { null() } else { weights.as_ptr() });
    let (count, mut out) = (values.len() as u32, null_mut());
    done(unsafe {
        ffi::nk_smooth_spline_edge(
            poles.as_ptr().cast(),
            weights,
            weight_count,
            poles.len() as u32,
            values.as_ptr(),
            repeats.as_ptr(),
            count,
            degree as i32,
            within,
            &raw mut out,
        )
    })?;
    Ok(NonNull::new(out).map(Shape::own))
}
/// Edges joined into a wire. OCCT may change the edges: give it none of a body that is kept.
pub fn wire(edges: &[Shape]) -> Result<Shape> {
    let raw = raws(edges);
    Shape::made(|out| unsafe { ffi::nk_wire(raw.as_ptr(), raw.len() as u32, out) })
}
/// A flat face inside a wire, less the holes.
pub fn flat_face(outer: &Shape, holes: &[Shape]) -> Result<Shape> {
    let raw = raws(holes);
    Shape::made(|out| unsafe { ffi::nk_flat_face(outer.raw(), raw.as_ptr(), raw.len() as u32, out) })
}
/// A face on another's surface: inside `wire`, or all of the surface.
pub fn face_on(face: &Shape, wire: Option<&Shape>) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_face_on(face.raw(), wire.map_or(null(), Shape::raw), out) })
}
pub fn prism(face: &Shape, along: Vec3) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_prism(face.raw(), along.as_ptr(), out) })
}
/// A prism's walls leaned by `angle` radians about the plane through `origin` square to `normal`.
pub fn draft(prism: &Shape, walls: &[&Shape], origin: Vec3, normal: Vec3, angle: f64) -> Result<Shape> {
    let raw = raws(walls.iter().copied());
    Shape::made(|out| unsafe { ffi::nk_draft(prism.raw(), raw.as_ptr(), raw.len() as u32, origin.as_ptr(), normal.as_ptr(), angle, out) })
}

/// A basic solid by its sizes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Solid {
    Box([f64; 3]),
    Cylinder { radius: f64, height: f64 },
    Sphere { radius: f64 },
    Torus { major: f64, minor: f64 },
}
pub fn primitive(what: Solid, origin: Vec3, normal: Vec3, x: Vec3) -> Result<Shape> {
    let (kind, sizes) = match what {
        Solid::Box(s) => (ffi::NK_MAKE_BOX, s),
        Solid::Cylinder { radius, height } => (ffi::NK_MAKE_CYLINDER, [radius, height, 0.0]),
        Solid::Sphere { radius } => (ffi::NK_MAKE_SPHERE, [radius, 0.0, 0.0]),
        Solid::Torus { major, minor } => (ffi::NK_MAKE_TORUS, [major, minor, 0.0]),
    };
    Shape::made(|out| unsafe { ffi::nk_primitive(kind, origin.as_ptr(), normal.as_ptr(), x.as_ptr(), sizes.as_ptr(), out) })
}

/// Faces sewn into one closed solid turned outward, and what became of each; none when they do not close.
pub fn closed_solid(faces: &[&Shape], tolerance: f64) -> Result<Option<(Shape, Shapes)>> {
    let raw = raws(faces.iter().copied());
    let (mut closed, mut solid) = (0, null_mut());
    let mut now = null_mut();
    done(unsafe { ffi::nk_closed_solid(raw.as_ptr(), raw.len() as u32, tolerance, &raw mut closed, &raw mut solid, &raw mut now) })?;
    let Some(solid) = NonNull::new(solid).filter(|_| closed != 0) else { return Ok(None) };
    let solid = Shape::own(solid);
    let now = list(|out| {
        // SAFETY: `out` is the place `list` gives.
        unsafe { *out = now };
        ffi::NK_OK
    })?;
    Ok(Some((solid, now)))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BooleanKind {
    Fuse,
    Cut,
    Common,
}

/// What became of an input's part.
pub enum Image {
    Gone,
    Same,
    /// The parts it was changed into.
    Changed(Shapes),
}

pub(crate) fn image(call: impl FnOnce(*mut i32, *mut *mut ffi::nk_shapes) -> i32) -> Result<Image> {
    let mut gone = 0;
    let made = list(|out| call(&raw mut gone, out))?;
    Ok(if gone != 0 {
        Image::Gone
    } else if made.is_empty() {
        Image::Same
    } else {
        Image::Changed(made)
    })
}

/// A boolean that was built, with its record of what became of the inputs' parts. OCCT works on copies of the inputs, so an
/// image is never `Same`: it is the part in the result.
pub struct Boolean(NonNull<ffi::nk_boolean>);

impl Boolean {
    pub fn new(kind: BooleanKind, args: &[&Shape], tools: &[&Shape], fuzzy: f64, history: bool) -> Result<Self> {
        let kind = match kind {
            BooleanKind::Fuse => ffi::NK_FUSE,
            BooleanKind::Cut => ffi::NK_CUT,
            BooleanKind::Common => ffi::NK_COMMON,
        };
        let (a, t) = (raws(args.iter().copied()), raws(tools.iter().copied()));
        let mut out = null_mut();
        done(unsafe { ffi::nk_boolean_new(kind, a.as_ptr(), a.len() as u32, t.as_ptr(), t.len() as u32, fuzzy, i32::from(history), &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a boolean when it says it did")))
    }
    /// Joins the edges, and with `faces` the faces, that lie side by side on one curve or surface.
    pub fn simplify(&mut self, faces: bool, angle: f64) -> Result<()> {
        done(unsafe { ffi::nk_boolean_simplify(self.0.as_ptr(), i32::from(faces), angle) })
    }
    /// Takes out the edges that lie inside a face of the result and bound nothing.
    pub fn drop_internals(&mut self) -> Result<()> {
        done(unsafe { ffi::nk_boolean_drop_internals(self.0.as_ptr()) })
    }
    pub fn shape(&self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_boolean_shape(self.0.as_ptr(), out) })
    }
    /// What became of a face of input `input`, the arguments counted before the tools.
    pub fn image(&mut self, input: usize, face: &Shape) -> Result<Image> {
        image(|gone, out| unsafe { ffi::nk_boolean_image(self.0.as_ptr(), input as u32, face.raw(), gone, out) })
    }
}
impl Drop for Boolean {
    fn drop(&mut self) {
        unsafe { ffi::nk_boolean_free(self.0.as_ptr()) }
    }
}

/// A round on edges, with its record. OCCT works on a copy of the shape, for it changes numbers stored in it.
pub struct Fillet(NonNull<ffi::nk_fillet>);

impl Fillet {
    pub fn new(shape: &Shape, edges: &[&Shape], radius: f64) -> Result<Self> {
        let raw = raws(edges.iter().copied());
        let mut out = null_mut();
        done(unsafe { ffi::nk_fillet_new(shape.raw(), raw.as_ptr(), raw.len() as u32, radius, &raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a fillet when it says it did")))
    }
    /// Whether OCCT takes the edge; it leaves out one it cannot round without a word.
    pub fn takes(&self, edge: &Shape) -> Result<bool> {
        let mut out = 0;
        done(unsafe { ffi::nk_fillet_takes(self.0.as_ptr(), edge.raw(), &raw mut out) })?;
        Ok(out != 0)
    }
    /// Every edge that is rounded: the given ones and those that run smoothly on from them.
    pub fn edges(&self) -> Result<Shapes> {
        list(|out| unsafe { ffi::nk_fillet_edges(self.0.as_ptr(), out) })
    }
    /// Builds it.
    pub fn shape(&mut self) -> Result<Shape> {
        Shape::made(|out| unsafe { ffi::nk_fillet_shape(self.0.as_ptr(), out) })
    }
    pub fn image(&mut self, face: &Shape) -> Result<Image> {
        image(|gone, out| unsafe { ffi::nk_fillet_image(self.0.as_ptr(), face.raw(), gone, out) })
    }
    /// The faces the round of an edge or a corner made.
    pub fn made_at(&mut self, part: &Shape) -> Result<Shapes> {
        list(|out| unsafe { ffi::nk_fillet_made(self.0.as_ptr(), part.raw(), out) })
    }
}
impl Drop for Fillet {
    fn drop(&mut self) {
        unsafe { ffi::nk_fillet_free(self.0.as_ptr()) }
    }
}
