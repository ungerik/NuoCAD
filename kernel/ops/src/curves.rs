//! What curve an edge runs along. Translated from `curveOf` and `splinePoints` of src/kernel/replicad.ts.

use crate::fault::{Fault, Result};
use nuocad_kernel_api::EdgeCurve;
use nuocad_kernel_geom::curve::{arc_by, circle_by, named_curve, spline_places};
use nuocad_kernel_geom::vec3::{dot, sub};
use nuocad_kernel_occt::Shape;

/// How many stretches a curve is read in that the kernel does not name exactly.
const OTHER_SAMPLES: usize = 32;

/// A line by its ends, a circle by three of its points, an arc by its ends and its middle, also where a spline runs along
/// one; any other curve by points along it.
pub fn curve_of(e: &Shape) -> Result<EdgeCurve> {
    let c = e.curve()?;
    if c.is_line() {
        let [a, b] = e.ends()?;
        return Ok(EdgeCurve::Line { a, b });
    }
    if c.is_circle() {
        if c.closed {
            let p = e.points_at(&[0.0, 1.0 / 3.0, 2.0 / 3.0])?;
            return Ok(circle_by([p[0], p[1], p[2]]));
        }
        let ([a, b], p) = (e.ends()?, e.points_at(&[0.25, 0.5])?);
        return Ok(arc_by(a, p[0], p[1], b));
    }
    if c.is_spline()
        && let Some(named) = named_curve(&spline_points(e)?)
    {
        return Ok(named);
    }
    let kind_of = c.name().ok_or_else(|| Fault::Plain("unknown type".into()))?.into();
    let steps: Vec<f64> = (0..=OTHER_SAMPLES).map(|i| i as f64 / OTHER_SAMPLES as f64).collect();
    Ok(EdgeCurve::Other { kind_of, points: e.points_at(&steps)? })
}

/// Points along a spline edge, the way it runs.
fn spline_points(e: &Shape) -> Result<Vec<[f64; 3]>> {
    let s = e.edge_spline()?;
    let mut points = e.values(&spline_places(&s.knots, s.degree, s.range[0], s.range[1]))?;
    let start = e.points_at(&[0.0, 0.01])?;
    if dot(sub(start[1], start[0]), sub(points[1], points[0])) < 0.0 {
        points.reverse();
    }
    Ok(points)
}
