//! Volume, area and the rest of a body's measures. Translated from src/kernel/replicad.ts: `volumeProperties` and what it
//! calls, `surfaceArea` and `measure`; the measurements that chose each integration are written there.

use crate::body::Body;
use crate::fault::{Explain, Result};
use crate::parts::{edges_of, faces_of, open_edge_count, solid_count};
use crate::screws::is_screw;
use nuocad_kernel_api::{Bounds, Measures, Vec3};
use nuocad_kernel_geom::js::hypot;
use nuocad_kernel_occt::{Integration, Kind, Shape, Surface, compound, vertex};

/// The relative error Gauss-Kronrod integration runs to.
const MEASURE_EPS: f64 = 1e-9;
/// The adaptive integration's over the walls of a helical sweep.
const SCREW_MEASURE_EPS: f64 = 1e-7;
/// The same in a body with other rational walls. It also sets how many points OCCT takes across a knot span, where it
/// refines no further: at 1e-7 too few for an arc of 120 degrees of degree 2.
const RATIONAL_MEASURE_EPS: f64 = 1e-9;

/// How a face is integrated.
#[derive(Clone, Copy, PartialEq)]
enum Wall {
    Analytic,
    /// A helical or rational spline: OCCT's adaptive integration, which is right over the analytic faces beside it too.
    Spline,
    /// One polynomial patch with its own four sides, over which fixed order is right to rounding.
    Patch,
    Free,
}

/// What each face is, whether one is rational and not helical, and the relative error of the adaptive integration.
struct Walls {
    of: Vec<Wall>,
    rational: bool,
    within: f64,
}

impl Walls {
    fn of(faces: &[Shape]) -> Result<Self> {
        let (mut of, mut rational) = (Vec::with_capacity(faces.len()), false);
        for f in faces {
            let surface = f.surface()?;
            of.push(if surface.is_analytic() {
                Wall::Analytic
            } else if is_screw(f)? {
                Wall::Spline
            } else if surface == Surface::Spline && f.spline()?.rational {
                rational = true;
                Wall::Spline
            } else if is_untrimmed_patch(f)? {
                Wall::Patch
            } else {
                Wall::Free
            });
        }
        Ok(Self { of, rational, within: if rational { RATIONAL_MEASURE_EPS } else { SCREW_MEASURE_EPS } })
    }

    fn has(&self, wall: Wall) -> bool {
        self.of.contains(&wall)
    }
}

/// The volume and the centre of mass. OCCT's fixed-order integration is exact on a loft's untrimmed patches, and off by
/// about 1e-5 over other free-form walls, which Gauss-Kronrod gets right. Helical and rational walls (a sweep's, a fillet's,
/// those of a STEP file) take the adaptive integration: over a trimmed one fixed order is off by up to 23 % of the volume,
/// and Gauss-Kronrod takes seconds a face. The adaptive one is off by up to 13 % over an extruded spline, so a body with such
/// walls has its other free-form faces integrated apart, as in a body without them.
pub fn volume_of(shape: &Shape) -> Result<(f64, Vec3)> {
    // Each as often as the shape holds it.
    let faces = shape.explore(Kind::Face)?;
    let walls = Walls::of(&faces)?;
    let (adaptive, gauss_kronrod) = (Integration::Adaptive(walls.within), Integration::GaussKronrod(MEASURE_EPS));
    let rest = if walls.has(Wall::Free) { gauss_kronrod } else { Integration::FixedOrder };
    let by_spline = walls.has(Wall::Spline);
    if !by_spline {
        if !walls.has(Wall::Free) {
            return Ok(shape.volume_by(Integration::FixedOrder)?);
        }
        if !walls.has(Wall::Patch) {
            return whole_by_gauss_kronrod(shape);
        }
    } else if !walls.has(Wall::Free) && !walls.has(Wall::Patch) {
        return Ok(shape.volume_by(adaptive)?);
    }
    // What some of the faces add is the signed volume between them and a point, and both parts must take it from the same
    // one: OCCT takes it from the mean of a shape's vertices, so each part also holds those of the faces it leaves out.
    let is_first = |w: &Wall| *w == Wall::Patch || (by_spline && *w == Wall::Free);
    let (how, others) = if by_spline { (rest, adaptive) } else { (Integration::FixedOrder, gauss_kronrod) };
    let apart = |firsts: bool, how: Integration| -> Result<(f64, Vec3)> {
        let (mut own, mut corners) = (Vec::new(), Vec::new());
        for (f, w) in faces.iter().zip(&walls.of) {
            if is_first(w) == firsts { own.push(f.clone()) } else { corners.extend(f.explore(Kind::Vertex)?) }
        }
        Ok(compound(own.iter().chain(&corners))?.volume_by(how)?)
    };
    let (p, at_p) = apart(true, how)?;
    let (q, at_q) = apart(false, others)?;
    let volume = p + q;
    let mean = |k: usize| if volume == 0.0 { 0.0 } else { (at_p[k] * p + at_q[k] * q) / volume };
    Ok((volume, [mean(0), mean(1), mean(2)]))
}

/// The surface area, by fixed order. Helical and rational walls are integrated adaptively, as fixed order is off by up to 9 %
/// over them, and beside a rational one the analytic faces too, of which it gets the trimmed ones wrong by 2e-4.
pub fn area_of(shape: &Shape) -> Result<f64> {
    // Each as often as the shape holds it, as the area of the whole counts it.
    let faces = shape.explore(Kind::Face)?;
    let walls = Walls::of(&faces)?;
    if !walls.has(Wall::Spline) {
        return Ok(shape.area()?);
    }
    let mut sum = 0.0;
    for (f, w) in faces.iter().zip(&walls.of) {
        let adaptive = *w == Wall::Spline || (walls.rational && *w == Wall::Analytic);
        sum += if adaptive { f.area_within(walls.within)? } else { f.area()? };
    }
    Ok(sum)
}

/// The two integrated apart: the volume alone takes milliseconds, and its centre is taken from a point to the side, where no
/// moment is zero. A zero one has no relative error OCCT could reach, and it would search for seconds.
fn whole_by_gauss_kronrod(shape: &Shape) -> Result<(f64, Vec3)> {
    let (volume, _) = shape.volume_by(Integration::GaussKronrodVolume(MEASURE_EPS))?;
    // One more vertex moves the mean of them all by its distance over their number.
    let vertices = shape.explore(Kind::Vertex)?.len();
    let [min, max] = shape.bounds()?;
    let far = 0.25 * (vertices + 1) as f64 * hypot(&[max[0] - min[0], max[1] - min[1], max[2] - min[2]]);
    let toward = [0.68, 0.56, 0.47];
    let aside = vertex(std::array::from_fn(|k| (min[k] + max[k]) / 2.0 + toward[k] * far))?;
    let (_, center) = compound([shape, &aside])?.volume_by(Integration::GaussKronrod(MEASURE_EPS))?;
    Ok((volume, center))
}

/// The highest degree, each way, of a patch fixed order is trusted with.
const PATCH_MAX_DEGREE: u32 = 8;

/// Whether fixed order measures a face to rounding: one polynomial patch, not periodic, of one knot span each way, bounded
/// by its own four sides.
fn is_untrimmed_patch(f: &Shape) -> Result<bool> {
    if f.surface()? != Surface::Spline {
        return Ok(false);
    }
    let s = f.spline()?;
    if s.trimmed || s.rational || s.periodic || s.knots != [2, 2] || s.degree.iter().any(|d| *d > PATCH_MAX_DEGREE) {
        return Ok(false);
    }
    if f.explore(Kind::Wire)?.len() != 1 {
        return Ok(false);
    }
    let ([u1, u2], [v1, v2]) = (s.range.u, s.range.v);
    let tol = 1e-9 * (u2 - u1).max(v2 - v1);
    for e in f.explore(Kind::Edge)? {
        // The sides that every sample of the edge lies on: an edge inside the rectangle has none in common.
        let mut sides = [true; 4];
        for [u, v] in e.points_on(f, &[0.0, 0.25, 0.5, 0.75, 1.0])? {
            for (on, off) in sides.iter_mut().zip([u - u1, u - u2, v - v1, v - v2]) {
                *on &= off.abs() <= tol;
            }
        }
        if sides == [false; 4] {
            return Ok(false);
        }
    }
    Ok(true)
}

pub fn measure(body: &Body) -> Result<Measures> {
    let shape = &body.shape;
    let read = || -> Result<Measures> {
        // A surface body encloses nothing. A shell whose faces close but which is no solid is a surface body too.
        let closed = open_edge_count(shape)? == 0 && solid_count(shape)? > 0;
        let props = if closed { Some(body.volume()?) } else { None };
        let [min, max] = shape.bounds()?;
        let faces = faces_of(shape)?;
        Ok(Measures {
            closed,
            volume_mm3: props.map(|p| p.0),
            area_mm2: area_of(shape)?,
            center_of_mass: props.map(|p| p.1),
            bbox: Bounds { min, max },
            faces: faces.len() as u32,
            edges: edges_of(shape)?.len() as u32,
        })
    };
    read().explain("measure", || "body measures".into())
}
