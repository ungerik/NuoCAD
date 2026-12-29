//! Volume, area and the rest of a body's measures. Translated from src/kernel/replicad.ts: `volumeProperties` and what it
//! calls, `surfaceArea` and `measure`; the measurements that chose each integration are written there.

use crate::body::Body;
use crate::fault::{Explain, Result, unsupported};
use crate::parts::{edges_of, faces_of, open_edge_count, solid_count};
use nuocad_kernel_api::{Bounds, Measures, Vec3};
use nuocad_kernel_geom::js::hypot;
use nuocad_kernel_occt::{Integration, Kind, Shape, Surface, compound, vertex};

/// The relative error the adaptive integration runs to on a body with a free-form face.
const MEASURE_EPS: f64 = 1e-9;

/// Whether a face lies on the wall of a helical or twisted sweep: a B-spline whose second direction is the screw motion's
/// own (degree 5, every inner knot three times).
pub fn is_screw(f: &Shape) -> Result<bool> {
    if f.surface()? != Surface::Spline {
        return Ok(false);
    }
    let s = f.spline()?;
    if s.degree[1] != 5 || s.knots[1] < 3 {
        return Ok(false);
    }
    let [_, v] = f.knots()?;
    Ok(v[1..v.len() - 1].iter().all(|(_, repeats)| *repeats == 3))
}

/// Refuses a body with the walls of a helical or twisted sweep. No operation here makes one, and the checks they need are
/// not translated: measured or combined as other bodies are, they come out wrong without a word.
pub fn refuse_screws(operation: &str, faces: &[Shape]) -> Result<()> {
    for f in faces {
        if is_screw(f)? {
            return Err(unsupported(operation, "not supported yet: a body with the walls of a helical or twisted sweep", "a helical body"));
        }
    }
    Ok(())
}

/// The volume and the centre of mass. OCCT's fixed-order integration is exact on analytic faces and on a loft's untrimmed
/// patches, close on a rational spline, and off by about 1e-5 over other free-form walls, which Gauss-Kronrod gets right.
pub fn volume_of(shape: &Shape) -> Result<(f64, Vec3)> {
    let faces = faces_of(shape)?;
    refuse_screws("measure", &faces)?;
    let (mut free, mut patches, mut rational) = (0, Vec::new(), false);
    for (k, f) in faces.iter().enumerate() {
        if f.surface()?.is_analytic() {
            continue;
        }
        free += 1;
        if is_untrimmed_patch(f)? {
            patches.push(k);
        }
        rational |= f.surface()? == Surface::Spline && f.spline()?.rational;
    }
    if patches.len() == free || rational {
        return Ok(shape.volume_by(Integration::FixedOrder)?);
    }
    if patches.is_empty() || shape.explore(Kind::Face)?.len() != faces.len() {
        return whole_by_gauss_kronrod(shape);
    }
    // What some of the faces add is the signed volume between them and a point, and both parts must take it from the same
    // one: OCCT takes it from the mean of a shape's vertices, so each part also holds those of the faces it leaves out.
    let apart = |patch: bool, how: Integration| -> Result<(f64, Vec3)> {
        let (mut own, mut corners) = (Vec::new(), Vec::new());
        for (k, f) in faces.iter().enumerate() {
            if patches.contains(&k) == patch { own.push(f.clone()) } else { corners.extend(f.explore(Kind::Vertex)?) }
        }
        Ok(compound(own.iter().chain(&corners))?.volume_by(how)?)
    };
    let (p, at_p) = apart(true, Integration::FixedOrder)?;
    let (q, at_q) = apart(false, Integration::GaussKronrod(MEASURE_EPS))?;
    let volume = p + q;
    let mean = |k: usize| if volume == 0.0 { 0.0 } else { (at_p[k] * p + at_q[k] * q) / volume };
    Ok((volume, [mean(0), mean(1), mean(2)]))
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
        refuse_screws("measure", &faces)?;
        Ok(Measures {
            closed,
            volume_mm3: props.map(|p| p.0),
            area_mm2: shape.area()?,
            center_of_mass: props.map(|p| p.1),
            bbox: Bounds { min, max },
            faces: faces.len() as u32,
            edges: edges_of(shape)?.len() as u32,
        })
    };
    read().explain("measure", || "body measures".into())
}
