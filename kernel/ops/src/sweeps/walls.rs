//! Solids sewn from walls that are B-splines and flat caps, for coils and twisted sweeps. Translated from src/kernel/replicad.ts:
//! `motionFace`, `movedCap` and `sewnSolid`.

use crate::fault::{Fault, Result, not_built};
use crate::parts::faces_of;
use crate::trace;
use crate::wires::{loop_wire, space_edge};
use nuocad_kernel_api::{Degrees, ProfileLoop, ProfileSegment, SpacePiece, Vec2, Vec3};
use nuocad_kernel_geom::helix::{Along, SectionCurve};
use nuocad_kernel_geom::vec3::{sub, unit_or_zero};
use nuocad_kernel_occt::{Code, Error, Knots, Shape, closed_solid, planar_face, spline_face, wire};

/// How far apart the edges of a helical sweep's walls and caps may lie to be sewn: ten times the motion's own error on a
/// section 50 mm off the axis.
const SEW_MM: f64 = 1e-5;

/// A sentence for what OCCT built nothing of; any other failure stays what it is.
pub fn or_not_built(e: Error, told: impl FnOnce() -> Fault) -> Fault {
    if e.code == Code::NotBuilt { told() } else { e.into() }
}

/// The wall that a section curve sweeps, from its net of poles.
pub fn motion_face(operation: &str, role: &str, poles: &[Vec<Vec3>], curve: &SectionCurve, motion: &Along) -> Result<Shape> {
    let u = Knots { values: &curve.knots, repeats: &curve.repeats, degree: curve.degree };
    let v = Knots { values: &motion.knots, repeats: &motion.repeats, degree: motion.degree };
    spline_face(poles, curve.weights.as_deref(), u, v).map_err(|e| {
        let size = format!("{} × {} poles", poles.len(), poles.first().map_or(0, Vec::len));
        or_not_built(e, || not_built(operation, format!("the kernel could not make the wall {role}"), size))
    })
}

/// The flat face over a section carried to `at`.
pub fn moved_cap(operation: &str, section: &ProfileLoop, at: impl Fn(Vec2) -> Vec3, normal: Vec3, role: &str, summary: &str) -> Result<Shape> {
    let outline = if let [ProfileSegment::Circle { center: [x, y], r, curve_id, .. }, ..] = &section.segments[..] {
        // Its seam where the wall's is: at the section's x direction.
        let (center, px, py) = (at([*x, *y]), at([x + r, *y]), at([*x, y + r]));
        wire(&[space_edge(&SpacePiece::Arc {
            center,
            x: unit_or_zero(sub(px, center)),
            y: unit_or_zero(sub(py, center)),
            radius: *r,
            start: Degrees(0.0),
            end: Degrees(360.0),
            curve_id: curve_id.clone(),
        })?])?
    } else {
        loop_wire(section, at, normal)?
    };
    planar_face(&outline).map_err(|e| or_not_built(e, || not_built(operation, format!("the kernel could not close the {role} of the sweep"), summary)))
}

/// The volume a sewn solid should have, and how far off it may be.
pub struct Expected {
    pub volume: f64,
    pub within: f64,
}

/// Faces sewn into one solid, and its faces' names in their order. A solid that is open, invalid or off the volume expected
/// of it is refused: OCCT reports none of these itself.
pub fn sewn_solid(
    operation: &str,
    summary: &str,
    expected: &Expected,
    measure: impl Fn(&Shape) -> Result<f64>,
    walls: &[(Shape, String)],
) -> Result<(Shape, Vec<String>)> {
    let faces: Vec<&Shape> = walls.iter().map(|w| &w.0).collect();
    let sewn = trace::stage("sew", || closed_solid(&faces, SEW_MM))?;
    let Some((solid, now)) = sewn.filter(|_| trace::check("the walls close into one solid", true)) else {
        trace::check("the walls close into one solid", false);
        return Err(not_built(operation, "the walls of the sweep do not close into one solid", summary));
    };
    trace::built(&solid);
    let valid = trace::check("the sweep is a valid shape", trace::stage("check", || solid.is_valid())?);
    let sound = valid && {
        let volume = trace::stage("compare", || measure(&solid))?;
        trace::check("the sweep has the volume its section turns", (volume - expected.volume).abs() <= expected.within)
    };
    if !sound {
        return Err(not_built(operation, "the kernel's sweep is not the solid the section turns", summary));
    }
    let name = |(k, f): (usize, &Shape)| now.iter().position(|n| n.is_same(f)).map_or_else(|| format!("face:{k}"), |at| walls[at].1.clone());
    let roles = faces_of(&solid)?.iter().enumerate().map(name).collect();
    Ok((solid, roles))
}
