//! What a vertex, an edge or a face is.

use crate::{Result, Shape, Vec3, done, ffi};

/// The kind of curve an edge runs along, and whether it closes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Curve {
    /// As GeomAbs_CurveType numbers them.
    pub kind: i32,
    pub closed: bool,
    /// Of a spline, else 0.
    pub knots: u32,
}

impl Curve {
    pub fn is_line(self) -> bool {
        self.kind == ffi::NK_LINE
    }
    pub fn is_circle(self) -> bool {
        self.kind == ffi::NK_CIRCLE
    }
    pub fn is_spline(self) -> bool {
        self.kind == ffi::NK_BSPLINE_CURVE
    }

    /// The name NuoCAD's designs and tests know its kind by; none for a number that OCCT does not have.
    pub fn name(self) -> Option<&'static str> {
        const NAMES: [&str; 9] = ["LINE", "CIRCLE", "ELLIPSE", "HYPERBOLA", "PARABOLA", "BEZIER_CURVE", "BSPLINE_CURVE", "OFFSET_CURVE", "OTHER_CURVE"];
        NAMES.get(usize::try_from(self.kind).ok()?).copied()
    }
}

/// The kinds of surfaces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Surface {
    Plane,
    Cylinder,
    Cone,
    Sphere,
    Torus,
    Bezier,
    Spline,
    Revolution,
    Extrusion,
    Offset,
    Other,
}

impl Surface {
    pub(crate) fn of(kind: i32) -> Self {
        match kind {
            ffi::NK_PLANE => Self::Plane,
            ffi::NK_CYLINDER => Self::Cylinder,
            ffi::NK_CONE => Self::Cone,
            ffi::NK_SPHERE => Self::Sphere,
            ffi::NK_TORUS => Self::Torus,
            ffi::NK_BEZIER_SURFACE => Self::Bezier,
            ffi::NK_BSPLINE_SURFACE => Self::Spline,
            7 => Self::Revolution,
            ffi::NK_EXTRUSION_SURFACE => Self::Extrusion,
            9 => Self::Offset,
            _ => Self::Other,
        }
    }

    /// The name NuoCAD's designs and tests know it by.
    pub fn name(self) -> &'static str {
        match self {
            Self::Plane => "PLANE",
            Self::Cylinder => "CYLINDRE",
            Self::Cone => "CONE",
            Self::Sphere => "SPHERE",
            Self::Torus => "TORUS",
            Self::Bezier => "BEZIER_SURFACE",
            Self::Spline => "BSPLINE_SURFACE",
            Self::Revolution => "REVOLUTION_SURFACE",
            Self::Extrusion => "EXTRUSION_SURFACE",
            Self::Offset => "OFFSET_SURFACE",
            Self::Other => "OTHER_SURFACE",
        }
    }

    /// Whether OCCT's fixed-order integration measures it exactly, unless a spline's edge trims it.
    pub fn is_analytic(self) -> bool {
        matches!(self, Self::Plane | Self::Cylinder | Self::Cone | Self::Sphere | Self::Torus)
    }
}

/// The range of a face's parameters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Range {
    pub u: [f64; 2],
    pub v: [f64; 2],
}

impl Range {
    fn of(r: [f64; 4]) -> Self {
        Self { u: [r[0], r[1]], v: [r[2], r[3]] }
    }
    /// The parameters at shares from 0 to 1 of it.
    pub fn at(&self, u: f64, v: f64) -> [f64; 2] {
        [self.u[0] + u * (self.u[1] - self.u[0]), self.v[0] + v * (self.v[1] - self.v[0])]
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cylinder {
    pub origin: Vec3,
    pub axis: Vec3,
    pub x: Vec3,
    pub radius: f64,
    pub along: [f64; 2],
}

/// A B-spline surface, with its knots each way and how often each counts.
#[derive(Clone, Debug, PartialEq)]
pub struct Spline {
    pub trimmed: bool,
    pub rational: bool,
    pub periodic: bool,
    pub degree: [u32; 2],
    pub knots: [u32; 2],
    pub range: Range,
}

macro_rules! point {
    ($call:expr) => {{
        let mut out = [0.0; 3];
        #[allow(clippy::redundant_closure_call)]
        done($call(out.as_mut_ptr()))?;
        Ok(out)
    }};
}

// SAFETY, for every block below: the handles are valid, and each output has the size the header names.
impl Shape {
    pub fn point(&self) -> Result<Vec3> {
        point!(|out| unsafe { ffi::nk_vertex_point(self.raw(), out) })
    }

    pub fn curve(&self) -> Result<Curve> {
        let (mut kind, mut closed, mut knots) = (0, 0, 0);
        done(unsafe { ffi::nk_edge_curve(self.raw(), &raw mut kind, &raw mut closed, &raw mut knots) })?;
        Ok(Curve { kind, closed: closed != 0, knots })
    }

    /// The points of an edge at shares from 0 to 1 of its parameter's range.
    pub fn points_at(&self, at: &[f64]) -> Result<Vec<Vec3>> {
        let mut out = vec![[0.0; 3]; at.len()];
        done(unsafe { ffi::nk_edge_points(self.raw(), at.as_ptr(), at.len() as u32, out.as_mut_ptr().cast()) })?;
        Ok(out)
    }

    pub fn point_at(&self, at: f64) -> Result<Vec3> {
        Ok(self.points_at(&[at])?[0])
    }

    pub fn middle(&self) -> Result<Vec3> {
        self.point_at(0.5)
    }

    pub fn ends(&self) -> Result<[Vec3; 2]> {
        let mut out = [[0.0; 3]; 2];
        let [a, b] = &mut out;
        done(unsafe { ffi::nk_edge_ends(self.raw(), a.as_mut_ptr(), b.as_mut_ptr()) })?;
        Ok(out)
    }

    /// The curve's derivative at a share from 0 to 1.
    pub fn tangent_at(&self, at: f64) -> Result<Vec3> {
        point!(|out| unsafe { ffi::nk_edge_tangent(self.raw(), at, out) })
    }

    pub fn length(&self) -> Result<f64> {
        let mut out = 0.0;
        done(unsafe { ffi::nk_edge_length(self.raw(), &raw mut out) })?;
        Ok(out)
    }

    pub fn tolerance(&self) -> Result<f64> {
        let mut out = 0.0;
        done(unsafe { ffi::nk_edge_tolerance(self.raw(), &raw mut out) })?;
        Ok(out)
    }

    /// Whether an edge is a point in space (a sphere's pole).
    pub fn is_degenerated(&self) -> Result<bool> {
        let mut out = 0;
        done(unsafe { ffi::nk_edge_degenerated(self.raw(), &raw mut out) })?;
        Ok(out != 0)
    }

    /// Points of the edge in the parameters of a face.
    pub fn points_on(&self, face: &Self, at: &[f64]) -> Result<Vec<[f64; 2]>> {
        let mut out = vec![[0.0; 2]; at.len()];
        done(unsafe { ffi::nk_edge_on_face(self.raw(), face.raw(), at.as_ptr(), at.len() as u32, out.as_mut_ptr().cast()) })?;
        Ok(out)
    }

    pub fn surface(&self) -> Result<Surface> {
        if let Some(known) = self.surface.get() {
            return Ok(*known);
        }
        let mut out = 0;
        done(unsafe { ffi::nk_face_kind(self.raw(), &raw mut out) })?;
        Ok(*self.surface.get_or_init(|| Surface::of(out)))
    }

    pub fn is_plane(&self) -> Result<bool> {
        Ok(self.surface()? == Surface::Plane)
    }

    /// The range of the parameters the face takes up.
    pub fn range(&self) -> Result<Range> {
        if let Some(known) = self.range.get() {
            return Ok(*known);
        }
        let mut out = [0.0; 4];
        done(unsafe { ffi::nk_face_range(self.raw(), out.as_mut_ptr()) })?;
        Ok(*self.range.get_or_init(|| Range::of(out)))
    }

    /// The range of the parameters the face takes up, to its borders' own extremes: [`Face::range`] may be a little wide
    /// where a border is a free curve, as a slanted cut leaves one on a cylinder.
    pub fn exact_range(&self) -> Result<Range> {
        let mut out = [0.0; 4];
        done(unsafe { ffi::nk_face_exact_range(self.raw(), out.as_mut_ptr()) })?;
        Ok(Range::of(out))
    }

    /// The range of the whole surface's parameters.
    pub fn whole_range(&self) -> Result<Range> {
        let mut out = [0.0; 4];
        done(unsafe { ffi::nk_surface_range(self.raw(), out.as_mut_ptr()) })?;
        Ok(Range::of(out))
    }

    pub fn cylinder(&self) -> Result<Cylinder> {
        let mut c = Cylinder { origin: [0.0; 3], axis: [0.0; 3], x: [0.0; 3], radius: 0.0, along: [0.0; 2] };
        done(unsafe {
            ffi::nk_face_cylinder(self.raw(), c.origin.as_mut_ptr(), c.axis.as_mut_ptr(), c.x.as_mut_ptr(), &raw mut c.radius, c.along.as_mut_ptr())
        })?;
        Ok(c)
    }

    pub fn center(&self) -> Result<Vec3> {
        point!(|out| unsafe { ffi::nk_face_center(self.raw(), out) })
    }

    /// The surface's points at parameters.
    pub fn surface_points(&self, at: &[[f64; 2]]) -> Result<Vec<Vec3>> {
        let mut out = vec![[0.0; 3]; at.len()];
        done(unsafe { ffi::nk_face_points(self.raw(), at.as_ptr().cast(), at.len() as u32, out.as_mut_ptr().cast()) })?;
        Ok(out)
    }
    pub fn surface_point(&self, uv: [f64; 2]) -> Result<Vec3> {
        Ok(self.surface_points(&[uv])?[0])
    }

    /// The surface's point at shares from 0 to 1 of the range the face takes up.
    pub fn face_point(&self, u: f64, v: f64) -> Result<Vec3> {
        self.surface_point(self.range()?.at(u, v))
    }

    /// The surface's point at parameters and the normal there, turned as the face is. Its length is OCCT's.
    pub fn surface_normal(&self, uv: [f64; 2]) -> Result<(Vec3, Vec3)> {
        let (mut at, mut normal) = ([0.0; 3], [0.0; 3]);
        done(unsafe { ffi::nk_face_normal(self.raw(), uv[0], uv[1], at.as_mut_ptr(), normal.as_mut_ptr()) })?;
        Ok((at, normal))
    }

    /// The normal in the middle of the face's range.
    pub fn normal(&self) -> Result<Vec3> {
        Ok(self.surface_normal(self.range()?.at(0.5, 0.5))?.1)
    }

    /// The normal at the point of the surface nearest `p`.
    pub fn normal_near(&self, p: Vec3) -> Result<Vec3> {
        Ok(self.surface_normal(self.parameters(p)?)?.1)
    }

    /// The parameters of the point of the whole surface nearest `p`.
    pub fn parameters(&self, p: Vec3) -> Result<[f64; 2]> {
        let mut out = [0.0; 2];
        done(unsafe { ffi::nk_face_parameters(self.raw(), p.as_ptr(), out.as_mut_ptr()) })?;
        Ok(out)
    }

    pub fn spline(&self) -> Result<Spline> {
        let mut s = ffi::nk_spline::default();
        done(unsafe { ffi::nk_face_spline(self.raw(), &raw mut s) })?;
        Ok(Spline {
            trimmed: s.trimmed != 0,
            rational: s.rational != 0,
            periodic: s.periodic != 0,
            degree: [s.u_degree, s.v_degree],
            knots: [s.u_knots, s.v_knots],
            range: Range::of(s.range),
        })
    }

    /// The knots of a B-spline face and how often each counts, first along u, then along v.
    pub fn knots(&self) -> Result<[Vec<(f64, i32)>; 2]> {
        let [u, v] = self.spline()?.knots;
        let n = (u + v) as usize;
        let (mut values, mut repeats) = (vec![0.0; n], vec![0; n]);
        done(unsafe { ffi::nk_face_knots(self.raw(), values.as_mut_ptr(), repeats.as_mut_ptr()) })?;
        let mut along_u: Vec<(f64, i32)> = values.into_iter().zip(repeats).collect();
        let along_v = along_u.split_off(u as usize);
        Ok([along_u, along_v])
    }

    pub fn outer_wire(&self) -> Result<Self> {
        Self::made(|out| unsafe { ffi::nk_outer_wire(self.raw(), out) })
    }

    /// Whether a face holds triangles and no surface.
    pub fn is_bare(&self) -> Result<bool> {
        let mut out = 0;
        done(unsafe { ffi::nk_face_bare(self.raw(), &raw mut out) })?;
        Ok(out != 0)
    }
}
