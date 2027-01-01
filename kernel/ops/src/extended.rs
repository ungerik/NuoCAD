//! A face's surface past the face.

use crate::fault::{Fault, Result};
use crate::parts::size_of;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::vec3::dist;
use nuocad_kernel_occt::{Code, Range, Shape, face_over};

/// The centre of a shape's box.
pub fn centre_of(shape: &Shape) -> Result<Vec3> {
    let [a, b] = shape.bounds()?;
    Ok([(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0])
}

/// How far past a body, and a point it is cut near, a cutting plane or surface has to reach to cross all of it.
pub fn reach_past(shape: &Shape, at: Vec3) -> Result<f64> {
    Ok(4.0 * (size_of(shape)? + dist(centre_of(shape)?, at)) + 10.0)
}

/// A face as its whole surface: a direction that closes one whole turn, one without an end `reach` past the face both ways,
/// any other to its own bounds. `failed`: what to say where OCCT cannot build it.
pub fn extended_face(face: &Shape, reach: f64, failed: impl Fn(&str) -> Fault) -> Result<Shape> {
    let (own, periods) = face.surface_bounds()?;
    let used = face.range()?;
    let span = |period: Option<f64>, own: [f64; 2], used: [f64; 2]| {
        if let Some(period) = period {
            // The seam goes in the middle of what the face leaves free: along the face's own end it would lie on the edge the
            // face shares with its neighbour, and OCCT finds no room between two faces that meet in a seam.
            let from = used[0] - (period - (used[1] - used[0])).max(0.0) / 2.0;
            return [from, from + period];
        }
        let ends = |x: f64| x.is_finite() && x.abs() < 1e50;
        [if ends(own[0]) { own[0] } else { used[0] - reach }, if ends(own[1]) { own[1] } else { used[1] + reach }]
    };
    let range = Range { u: span(periods[0], own.u, used.u), v: span(periods[1], own.v, used.v) };
    face_over(face, range).map_err(|e| if e.code == Code::NotBuilt { failed("the tool face's surface could not be extended") } else { e.into() })
}
