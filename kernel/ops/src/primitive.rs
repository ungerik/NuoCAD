//! Basic solids. Translated from `primitive` of src/kernel/replicad.ts.

use crate::MODELLING_RANGE_MM;
use crate::fault::{Explain, Result, not_built, refused};
use crate::names::primitive_topology;
use crate::parts::solid_count;
use nuocad_kernel_api::{Frame, PrimitiveSolid, Topology};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_occt::{Shape, Solid};

/// The least size of a basic solid (mm).
const MIN_SOLID_MM: f64 = 1e-5;

pub fn primitive(solid: &PrimitiveSolid, frame: &Frame) -> Result<(Shape, Topology)> {
    let (kind, sizes, what) = match *solid {
        PrimitiveSolid::Box { size } => ("box", size.to_vec(), Solid::Box(size)),
        PrimitiveSolid::Cylinder { radius, height } => ("cylinder", vec![radius, height], Solid::Cylinder { radius, height }),
        PrimitiveSolid::Sphere { radius } => ("sphere", vec![radius], Solid::Sphere { radius }),
        PrimitiveSolid::Torus { major, minor } => ("torus", vec![major, minor], Solid::Torus { major, minor }),
    };
    let summary = format!("{kind} {}", sizes.iter().map(|x| number(*x)).collect::<Vec<_>>().join(" × "));
    if !sizes.iter().chain(&frame.origin).all(|x| x.is_finite() && x.abs() <= MODELLING_RANGE_MM) {
        return Err(refused(kind, format!("the sizes and the place must be finite and within ±{} mm", number(MODELLING_RANGE_MM)), summary));
    }
    if !sizes.iter().all(|x| *x >= MIN_SOLID_MM) {
        return Err(refused(kind, format!("each size must be at least {} mm", number(MIN_SOLID_MM)), summary));
    }
    // 1 and 0.99999 clear the axis, though their difference comes out a little short.
    if let PrimitiveSolid::Torus { major, minor } = *solid
        && !(major - minor >= MIN_SOLID_MM - 1e-10)
    {
        return Err(refused(kind, "major must be more than minor: a tube that reaches the axis crosses itself", summary));
    }
    let build = || -> Result<(Shape, Topology)> {
        let shape = nuocad_kernel_occt::primitive(what, frame.origin, frame.normal, frame.x_dir)?;
        if solid_count(&shape)? != 1 || !shape.is_valid()? {
            return Err(not_built(kind, "the kernel did not build a valid solid", summary.clone()));
        }
        let topology = primitive_topology(&shape, solid, frame)?;
        Ok((shape, topology))
    };
    build().explain(kind, || summary.clone())
}
