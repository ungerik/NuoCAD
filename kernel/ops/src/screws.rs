//! The walls of helical and twisted sweeps, and what a boolean of bodies with them must not be asked. Translated from
//! src/kernel/replicad.ts: `screwSurface`, `hasScrewWall`, and what `windings` reads off a body; the arithmetic of it is in
//! kernel/geom/src/windings.rs. What each limit was measured on is written in the TypeScript.

use crate::fault::Result;
use crate::parts::faces_of;
use nuocad_kernel_geom::windings::{self, Wall, Winding};
use nuocad_kernel_occt::{Kind, Result as Occt, Shape, Surface};

/// How near two surfaces count as one in a boolean on a helical sweep (mm): a helical wall lies this close to the cylinder
/// it stands for, and with no tolerance OCCT loses a groove whose inner wall lies on its bore.
pub const SCREW_FUZZY_MM: f64 = 1e-5;
pub const WOUND_AGAINST: &str = "two bodies of the same reach twisted about one axis in opposite hands cross at too many edges for the kernel; make one of the two about 1% larger or smaller";
/// The steps the angle a wall takes up is summed in.
const WALL_STEPS: usize = 32;

/// Whether a face lies on the wall of a helical or twisted sweep: a B-spline whose second direction is the screw motion's
/// own (degree 5, every inner knot three times). OCCT's own sweeps, lofts and fits make none such.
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

/// Whether a shape has such a wall.
pub fn has_screws(shape: &Shape) -> Result<bool> {
    for f in faces_of(shape)? {
        if is_screw(&f)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// How the walls of a shape turn that are those of helical sweeps or of twisted sweeps along a straight path.
fn windings(shape: &Shape) -> Result<Vec<Winding>> {
    let mut walls = Vec::new();
    for f in faces_of(shape)? {
        if is_screw(&f)? {
            walls.push(read_wall(&f)?);
        }
    }
    let mut ends = Vec::new();
    if !walls.is_empty() {
        for v in shape.explore(Kind::Vertex)? {
            ends.push(v.point()?);
        }
    }
    Ok(walls.iter().filter_map(|w| Winding::of(w, &ends)).collect())
}

fn read_wall(wall: &Shape) -> Result<Wall> {
    let (whole, left) = (wall.whole_range()?, wall.range()?);
    // Two steps a span: a span turns by 30 degrees at the most.
    let n = 2 * (wall.spline()?.knots[1] as usize - 1);
    let ([u0, u1], [v0, v1]) = (whole.u, whole.v);
    let (du, dv) = ((u1 - u0) / WALL_STEPS as f64, (v1 - v0) / n as f64);
    let side = |u: f64| (0..=n).map(|i| wall.surface_point([u, v0 + i as f64 * dv])).collect::<Occt<Vec<_>>>();
    let outline = (0..=WALL_STEPS).map(|i| wall.surface_point([u0 + i as f64 * du, v0])).collect::<Occt<_>>()?;
    Ok(Wall { sides: [side(u0)?, side(u1)?], outline, left: [wall.surface_point([u0, left.v[0]])?, wall.surface_point([u0, left.v[1]])?] })
}

/// Whether the walls of any two of the shapes turn against each other further than the kernel's boolean gets through.
pub fn wound_against(shapes: &[&Shape]) -> Result<bool> {
    Ok(windings::wound_against(&shapes.iter().map(|s| windings(s)).collect::<Result<Vec<_>>>()?))
}
