//! Surfaces through curves and points, and a surface's own points.

use crate::shape::raws;
use crate::{Error, Range, Result, Shape, Vec3, done, ffi};
use std::ffi::c_int;
use std::ptr::{NonNull, null, null_mut};

// SAFETY, for every block below: the handles are valid, each list goes with its length, each output has the size the
// header names, and what is handed out is taken once.

/// What a call gave that says whether OCCT did it.
fn if_done(call: impl FnOnce(*mut c_int, *mut *mut ffi::nk_shape) -> c_int) -> Result<Option<Shape>> {
    let (mut is_done, mut out) = (0, null_mut());
    done(call(&raw mut is_done, &raw mut out))?;
    Ok(if is_done == 0 { None } else { NonNull::new(out).map(Shape::own) })
}

/// A surface through edges and points, which count in the order they are added. OCCT works on copies.
pub struct Filling(NonNull<ffi::nk_filling>);

impl Filling {
    pub fn new() -> Result<Self> {
        let mut out = null_mut();
        done(unsafe { ffi::nk_filling_new(&raw mut out) })?;
        Ok(Self(NonNull::new(out).expect("the shim hands out a filling when it says it did")))
    }
    /// An edge it runs along, tangent to `support` where there is one. `bound`: one of the loop's.
    pub fn edge(&mut self, edge: &Shape, support: Option<&Shape>, bound: bool) -> Result<()> {
        done(unsafe { ffi::nk_filling_edge(self.0.as_ptr(), edge.raw(), support.map_or(null(), Shape::raw), i32::from(bound)) })
    }
    pub fn point(&mut self, at: Vec3) -> Result<()> {
        done(unsafe { ffi::nk_filling_point(self.0.as_ptr(), at.as_ptr()) })
    }
    /// None where OCCT cannot span the edges.
    pub fn shape(self) -> Result<Option<Shape>> {
        if_done(|is_done, out| unsafe { ffi::nk_filling_shape(self.0.as_ptr(), is_done, out) })
    }
}
impl Drop for Filling {
    fn drop(&mut self) {
        unsafe { ffi::nk_filling_free(self.0.as_ptr()) }
    }
}

/// The face in the plane of a loop of edges, each added to the one before; none where they make no flat loop.
pub fn planar_loop_face(edges: &[&Shape]) -> Result<Option<Shape>> {
    let raw = raws(edges.iter().copied());
    if_done(|is_done, out| unsafe { ffi::nk_planar_loop_face(raw.as_ptr(), raw.len() as u32, is_done, out) })
}

/// Rows of points one after another, with how many rows and how many in each; `function`: what they are for.
fn grid(rows: &[Vec<Vec3>], function: &str) -> Result<(Vec<Vec3>, u32, u32)> {
    let columns = rows.first().map_or(0, Vec::len);
    if rows.iter().any(|r| r.len() != columns) {
        return Err(Error::not_built(function, "the rows of a grid of points must be of one length"));
    }
    Ok((rows.concat(), rows.len() as u32, columns as u32))
}

/// A face on a polynomial B-spline surface of rows of poles along u, whose inner knots count once, inside the curves of a
/// loop of edges; none where the loop bounds none that OCCT's checker accepts.
pub fn spline_loop_face(poles: &[Vec<Vec3>], knots: &[Vec<f64>; 2], degree: usize, edges: &[&Shape]) -> Result<Option<Shape>> {
    let raw = raws(edges.iter().copied());
    let (flat, rows, columns) = grid(poles, "nk_spline_loop_face")?;
    let [u, v] = knots;
    if_done(|is_done, out| unsafe {
        ffi::nk_spline_loop_face(
            flat.as_ptr().cast(),
            rows,
            columns,
            u.as_ptr(),
            u.len() as u32,
            v.as_ptr(),
            v.len() as u32,
            degree as c_int,
            raw.as_ptr(),
            raw.len() as u32,
            is_done,
            out,
        )
    })
}

/// The whole cubic surface through a grid of points.
pub fn grid_face(rows: &[Vec<Vec3>]) -> Result<Shape> {
    let (flat, rows, columns) = grid(rows, "nk_grid_face")?;
    Shape::made(|out| unsafe { ffi::nk_grid_face(flat.as_ptr().cast(), rows, columns, out) })
}

/// An edge near points within `tolerance`, of degree 3 to 5.
pub fn near_edge(points: &[Vec3], tolerance: f64) -> Result<Shape> {
    Shape::made(|out| unsafe { ffi::nk_near_edge(points.as_ptr().cast(), points.len() as u32, tolerance, out) })
}

/// Faces through sections, each an edge, a wire or a vertex; `straight`: lines from one to the next. None where OCCT cannot.
pub fn lofted(sections: &[&Shape], straight: bool) -> Result<Option<Shape>> {
    let raw = raws(sections.iter().copied());
    if_done(|is_done, out| unsafe { ffi::nk_lofted(raw.as_ptr(), raw.len() as u32, i32::from(straight), is_done, out) })
}

/// The curves in which two faces meet; none where OCCT cannot tell. Where the surfaces meet in no line, circle or other
/// curve it knows, it gives the straight runs between the points it found, or with `smooth` a curve fitted to them.
pub fn crossing(a: &Shape, b: &Shape, smooth: bool) -> Result<Option<Shape>> {
    if_done(|is_done, out| unsafe { ffi::nk_crossing(a.raw(), b.raw(), i32::from(smooth), is_done, out) })
}

/// The point of a surface nearest to one off it.
#[derive(Clone, Copy, Debug)]
pub struct Foot {
    pub uv: [f64; 2],
    pub at: Vec3,
    pub distance: f64,
}

/// A surface at a place of its parameters: the point, the first derivatives and the second along each direction.
#[derive(Clone, Copy, Debug)]
pub struct Derivatives {
    pub at: Vec3,
    pub du: Vec3,
    pub dv: Vec3,
    pub duu: Vec3,
    pub dvv: Vec3,
}

impl Shape {
    /// Faces of one surface joined into one. OCCT changes the faces and edges it is given: none of them may be a body's (`Working`).
    pub fn merged(&self) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_merged(self.raw(), out) })
    }

    /// The points of a face's whole surface, or of the part of it over a range, nearest to these.
    pub fn feet(&self, points: &[Vec3], within: Option<Range>) -> Result<Vec<Option<Foot>>> {
        let (mut found, mut out) = (vec![0; points.len()], vec![[0.0; 6]; points.len()]);
        let range = within.map(|r| [r.u[0], r.u[1], r.v[0], r.v[1]]);
        let range = range.as_ref().map_or(null(), |r| r.as_ptr());
        done(unsafe { ffi::nk_feet(self.raw(), points.as_ptr().cast(), points.len() as u32, range, found.as_mut_ptr(), out.as_mut_ptr().cast()) })?;
        let foot = |[u, v, x, y, z, distance]: [f64; 6]| Foot { uv: [u, v], at: [x, y, z], distance };
        Ok(found.into_iter().zip(out).map(|(is, o)| (is != 0).then(|| foot(o))).collect())
    }
    pub fn foot(&self, p: Vec3) -> Result<Option<Foot>> {
        Ok(self.feet(&[p], None)?[0])
    }

    /// A face's surface at parameters, not turned as the face is.
    pub fn derivatives(&self, uv: [f64; 2]) -> Result<Derivatives> {
        let mut out = [[0.0; 3]; 5];
        done(unsafe { ffi::nk_derivatives(self.raw(), uv[0], uv[1], out.as_mut_ptr().cast()) })?;
        let [at, du, dv, duu, dvv] = out;
        Ok(Derivatives { at, du, dv, duu, dvv })
    }

    /// An edge on a face's surface near points of its parameters; none where OCCT makes none.
    pub fn drawn_edge(&self, uv: &[[f64; 2]]) -> Result<Option<Self>> {
        if_done(|is_done, out| unsafe { ffi::nk_drawn_edge(self.raw(), uv.as_ptr().cast(), uv.len() as u32, is_done, out) })
    }

    /// The parameters an edge starts and ends at.
    pub fn edge_range(&self) -> Result<[f64; 2]> {
        let mut out = [0.0; 2];
        done(unsafe { ffi::nk_edge_range(self.raw(), out.as_mut_ptr()) })?;
        Ok(out)
    }
    /// The part of an edge's curve between two parameters.
    pub fn edge_between(&self, from: f64, to: f64) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_edge_between(self.raw(), from, to, out) })
    }

    /// How many poles a B-spline face has each way, and the poles, those along u first, in the surface's own place.
    pub fn poles(&self) -> Result<([usize; 2], Vec<Vec3>)> {
        let mut counts = [0; 2];
        done(unsafe { ffi::nk_pole_counts(self.raw(), counts.as_mut_ptr()) })?;
        let counts = counts.map(|n| n as usize);
        let mut out = vec![[0.0; 3]; counts[0] * counts[1]];
        done(unsafe { ffi::nk_poles(self.raw(), out.as_mut_ptr().cast()) })?;
        Ok((counts, out))
    }
    /// A copy whose B-spline faces of these numbers have these poles instead.
    pub fn with_poles(&self, faces: &[(usize, Vec<Vec3>)]) -> Result<Self> {
        let numbers: Vec<u32> = faces.iter().map(|(k, _)| *k as u32).collect();
        let counts: Vec<u32> = faces.iter().map(|(_, p)| p.len() as u32).collect();
        let poles: Vec<Vec3> = faces.iter().flat_map(|(_, p)| p.iter().copied()).collect();
        Self::made(|out| unsafe { ffi::nk_with_poles(self.raw(), numbers.as_ptr(), counts.as_ptr(), numbers.len() as u32, poles.as_ptr().cast(), out) })
    }
}
