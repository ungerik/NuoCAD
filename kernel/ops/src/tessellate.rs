//! A body's triangles. Translated from `tessellate` of src/kernel/replicad.ts.

use crate::body::Body;
use crate::fault::{Explain, Result, not_built, refused};
use crate::parts::{edges_of, faces_of, open_edge_count};
use nuocad_kernel_api::{Doubles, EdgeRange, ExactTriangles, FaceRange, Floats, Indices, Purpose, Tessellation};
use nuocad_kernel_geom::js::{number, to_precision};
use nuocad_kernel_geom::mesh::{edge_defects, weld_gap, weld_within};
use nuocad_kernel_occt::{Mesh, Shape};

/// How far the triangles of a round face may turn from one to the next (radians).
pub const ANGLE: f64 = 0.3;

pub fn tessellate(body: &Body, purpose: Purpose, tolerance: f64) -> Result<Tessellation> {
    let word = if purpose == Purpose::Display { "display" } else { "print" };
    let input = || format!("{word}, tolerance {}", number(tolerance));
    if !(tolerance > 0.0 && tolerance.is_finite()) {
        return Err(refused("tessellate", format!("the tolerance must be a positive number of mm, not {}", number(tolerance)), input()));
    }
    match purpose {
        Purpose::Display => display(body, tolerance),
        Purpose::Print => print(body, tolerance),
    }
    .explain("tessellate", input)
}

/// The triangles of a body, each face as often as the body holds it. Their corners are answered as doubles and are rounded
/// to single precision before, as today's adapter does too: OCCT's mesh passes through floats in both.
pub fn triangles(shape: &Shape, tolerance: f64) -> Result<ExactTriangles> {
    let made = Mesh::closed(shape, tolerance, ANGLE).explain("tessellate", || format!("triangles, tolerance {}", number(tolerance)))?;
    let m = made.read();
    Ok(ExactTriangles { positions: Doubles(m.points.iter().map(|x| f64::from(*x)).collect()), indices: Indices(m.indices.to_vec()) })
}

fn ranges(body: &Body, mesh: &[u32]) -> Result<Vec<FaceRange>> {
    faces_of(&body.shape)?.iter().zip(mesh.as_chunks::<2>().0).map(|(f, r)| Ok(FaceRange { start: r[0], count: r[1], center: f.center()? })).collect()
}

fn display(body: &Body, tolerance: f64) -> Result<Tessellation> {
    let made = Mesh::of(&body.shape, tolerance, ANGLE, true)?;
    let m = made.read();
    let edge = |(e, r): (&Shape, &[u32; 2])| Ok(EdgeRange { start: r[0], count: r[1], midpoint: e.middle()? });
    Ok(Tessellation::Display {
        positions: Floats(m.points.to_vec()),
        normals: Floats(m.normals.to_vec()),
        indices: Indices(m.indices.to_vec()),
        faces: ranges(body, m.faces)?,
        lines: Floats(m.lines.to_vec()),
        edges: edges_of(&body.shape)?.iter().zip(m.edges.as_chunks::<2>().0).map(edge).collect::<Result<_>>()?,
    })
}

fn print(body: &Body, tolerance: f64) -> Result<Tessellation> {
    let input = || format!("print, tolerance {}", number(tolerance));
    // Checked before meshing, so the reason names the body's kind rather than the mesh's holes.
    let open = open_edge_count(&body.shape)?;
    if open > 0 {
        let why = format!("the body is a surface body ({open} open edges): it encloses no volume, so it has no closed print mesh; Thicken makes a solid of it");
        return Err(refused("tessellate", why, input()));
    }
    let made = Mesh::of(&body.shape, tolerance, ANGLE, false)?;
    let m = made.read();
    let gap = weld_gap(m.points, tolerance);
    let welded = weld_within(m.points, m.indices, &ranges(body, m.faces)?, gap);
    // Points closer than the gap become one: past the tolerance, features smaller than the gap would vanish unseen.
    if gap > tolerance {
        let why = format!(
            "the body lies too far from the origin to print within {} mm: its weld gap is {} mm; move it nearer the origin or ask for a coarser tolerance",
            number(tolerance),
            to_precision(gap, 3)
        );
        return Err(refused("tessellate", why, input()));
    }
    // No triangles count no open edge, yet enclose nothing.
    if welded.indices.is_empty() {
        return Err(not_built("tessellate", "the print mesh is empty: welding left no triangles", input()));
    }
    let (open, over) = edge_defects(&welded.indices);
    if open > 0 || over > 0 {
        return Err(not_built("tessellate", format!("the print mesh is not closed: {open} open edges, {over} edges run twice the same way"), input()));
    }
    Ok(Tessellation::Print { positions: Floats(welded.positions), indices: Indices(welded.indices), faces: welded.faces })
}
