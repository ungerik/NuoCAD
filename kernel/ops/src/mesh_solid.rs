//! Meshes: a closed one made a solid of flat faces, and the triangles of a STEP file's body. Translated from
//! src/kernel/replicad.ts: `meshToSolid`, `facetedSolid`, `meshShape` and `triangulatedMesh`.

use crate::boolean::merged;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::names::imported_topology;
use crate::parts::open_edge_count;
use crate::trace;
use nuocad_kernel_api::{Mesh, Topology};
use nuocad_kernel_geom::facets::{Facet, planar_facets};
use nuocad_kernel_geom::js::{number, sort_by, to_fixed};
use nuocad_kernel_geom::mesh::edge_defects;
use nuocad_kernel_geom::trimesh::{TriMesh, weld_equal};
use nuocad_kernel_geom_solidcore::winding::oriented;
use nuocad_kernel_occt::{BooleanKind, Integration, Kind, Shape, facet, line, sewn, solid_from_shell, tessellated, wire};
use std::cmp::Ordering;

const OP: &str = "meshToSolid";
/// Each flat face is one of OCCT's, sewn with every other.
const MAX_CONVERT_TRIANGLES: usize = 200_000;
const MAX_TOLERANCE_MM: f64 = 10.0;

/// A request's mesh, which has whole points and triangles that name them.
pub fn mesh_of(operation: &str, given: Mesh, summary: &str) -> Result<TriMesh> {
    let mesh = TriMesh { positions: given.positions.0, indices: given.indices.0 };
    let points = mesh.positions.len() / 3;
    if !mesh.positions.len().is_multiple_of(3) || !mesh.indices.len().is_multiple_of(3) || mesh.indices.iter().any(|v| *v as usize >= points) {
        return Err(refused(operation, "the mesh is broken: a triangle names a point that it has not", summary));
    }
    Ok(mesh)
}

/// A closed mesh rebuilt as a solid: neighbouring triangles within `tolerance` mm of one plane are one flat face.
pub fn mesh_to_solid(mesh: Mesh, tolerance: f64) -> Result<(Shape, Topology)> {
    let triangles = mesh.indices.0.len() / 3;
    let summary = format!("a mesh of {triangles} triangles, tolerance {} mm", number(tolerance));
    let refuse = |why: String| Err(refused(OP, why, &summary));
    if !(tolerance > 0.0 && tolerance <= MAX_TOLERANCE_MM) {
        return refuse(format!("the tolerance must be more than 0 and at most 10 mm, not {}", number(tolerance)));
    }
    let mesh = mesh_of(OP, mesh, &summary)?;
    if !mesh.is_closed() {
        let (open, over_shared) = edge_defects(&mesh.indices);
        return refuse(format!("the mesh is not closed ({open} open edges, {over_shared} edges run twice the same way): only a closed mesh encloses a solid"));
    }
    if triangles > MAX_CONVERT_TRIANGLES {
        return refuse(format!("the mesh has {triangles} triangles, more than the {MAX_CONVERT_TRIANGLES} a conversion takes"));
    }
    converted(&mesh, tolerance, &summary).explain(OP, || summary.clone())
}

fn converted(mesh: &TriMesh, tolerance: f64, summary: &str) -> Result<(Shape, Topology)> {
    let fail = |why: String| Err(not_built(OP, why, summary));
    let shape = faceted_solid(mesh, tolerance, summary)?;
    trace::built(&shape);
    let open = open_edge_count(&shape)?;
    let volume = shape.volume_by(Integration::FixedOrder)?.0;
    if !trace::check("the faces close", open == 0) {
        return fail(format!("the flat faces did not close into a solid: {open} edges stayed open after sewing within {} mm", number(tolerance)));
    }
    if !trace::check("the solid is valid", trace::stage("check", || shape.is_valid())? && volume > 0.0) {
        return fail("the flat faces do not make a valid solid".into());
    }
    // The solid holds what the mesh encloses, each face moved at most the tolerance: anything more lost or gained is a shell
    // that went (a void in no solid, shells that cross).
    let enclosed = mesh.signed_volume();
    if !trace::check("the solid's volume is the mesh's", (volume - enclosed).abs() <= mesh.area() * tolerance + 1e-9 * enclosed) {
        let [volume, enclosed] = [volume, enclosed].map(|v| to_fixed(v, 3));
        return fail(format!(
            "the solid's volume ({volume} mm³) is not the mesh's ({enclosed} mm³): a shell of the mesh faces inward outside every other, or shells cross"
        ));
    }
    // The same mesh and tolerance always give the faces in the same order.
    let topology = imported_topology(&shape)?;
    Ok((shape, topology))
}

/// The flat faces of a mesh sewn, each closed shell made a solid that faces out. A shell that faces out of its material is
/// a piece of the body; one that faces into itself, the skin of a void, is cut from it.
fn faceted_solid(mesh: &TriMesh, tolerance: f64, summary: &str) -> Result<Shape> {
    let facets = trace::stage("find the flat faces", || Ok::<_, Fault>(planar_facets(mesh, tolerance)))?;
    let faces = trace::stage("build the faces", || facets.iter().map(|f| flat(f, summary)).collect::<Result<Vec<_>>>())?;
    let whole = trace::stage("sew", || sewn(&faces.iter().collect::<Vec<_>>(), tolerance))?;
    let shells = whole.explore(Kind::Shell)?;
    if shells.is_empty() {
        return Err(not_built(OP, "the flat faces did not sew into a shell", summary));
    }
    let mut parts = Vec::new();
    for shell in &shells {
        let facing = shell.volume_by(Integration::FixedOrder)?.0;
        parts.push((solid_from_shell(shell)?, facing));
    }
    // Largest first: a shell inside another is smaller than it, so a void is cut before the solid inside it is added.
    sort_by(&mut parts, |a, b| b.1.abs().partial_cmp(&a.1.abs()).unwrap_or(Ordering::Equal));
    let mut parts = parts.into_iter();
    let Some((mut solid, _)) = parts.next().filter(|(_, facing)| *facing > 0.0) else {
        return Err(not_built(OP, "the largest shell of the mesh faces inward: there is no outer skin to make a solid of", summary));
    };
    trace::stage("join the shells", || -> Result<()> {
        for (part, facing) in parts {
            trace::in_time()?;
            let kind = if facing > 0.0 { BooleanKind::Fuse } else { BooleanKind::Cut };
            solid = merged(kind, &solid, &part, || not_built(OP, "the shells of the mesh do not join into a valid solid", summary))?;
        }
        Ok(())
    })?;
    // Each shell of the mesh is one of the solid. One that went is geometry lost without a word: a shell that faces inward
    // inside no other, which a cut leaves as it was, or shells that cross, which a join makes one.
    let count = solid.explore(Kind::Shell)?.len();
    if !trace::check("every shell of the mesh is one of the solid", count == shells.len()) {
        let of = shells.len();
        return Err(not_built(OP, format!("the solid has {count} of the mesh's {of} shells: a shell faces inward inside no other, or shells cross"), summary));
    }
    Ok(solid)
}

fn flat(f: &Facet, summary: &str) -> Result<Shape> {
    trace::in_time()?;
    let mut wires = Vec::new();
    for corners in &f.loops {
        let edges = (0..corners.len()).map(|i| line(corners[i], corners[(i + 1) % corners.len()])).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
        wires.push(wire(&edges)?);
    }
    // Triangles of no area that lie back to back have no side to anything else.
    let Some((outside, holes)) = wires.split_first() else {
        return Err(not_built(OP, "some triangles of the mesh enclose nothing: they have no area and lie on each other", summary));
    };
    Ok(facet(f.origin, f.normal, outside, holes)?)
}

/// A mesh as OCCT holds the triangles of a STEP file: one face without a surface, in a solid where the mesh is closed.
pub fn mesh_shape(mesh: &TriMesh) -> Result<Shape> {
    if mesh.indices.is_empty() {
        return Err(refused("meshShape", "the mesh has no triangles", "mesh of 0 triangles"));
    }
    let summary = || format!("mesh of {} triangles", mesh.triangles().len());
    // A file says 0 for both forms of zero.
    let positions: Vec<f64> = mesh.positions.iter().map(|x| x + 0.0).collect();
    tessellated(positions.as_chunks().0, mesh.triangles(), mesh.is_closed()).explain("meshShape", summary)
}

/// The triangles of a body whose faces have no surfaces, as one mesh: only equal points are joined, and the sheets turned
/// as most of their triangles face; and whether it is closed. None where a face has a surface, or no triangles. A file can
/// name points that are not there, and OCCT hands them on.
pub fn triangulated(shape: &Shape, summary: &str) -> Result<Option<(TriMesh, bool)>> {
    let (mut points, mut triangles) = (Vec::new(), Vec::new());
    let faces = shape.explore(Kind::Face)?;
    for f in &faces {
        if !f.is_bare()? {
            return Ok(None);
        }
        let Some((own, corners)) = f.face_mesh()? else { return Ok(None) };
        if corners.as_flattened().iter().any(|v| *v as usize >= own.len()) {
            return Err(refused("readStep", "the file is broken: a triangle names a point that its face has not", summary));
        }
        let base = (points.len() / 3) as u32;
        points.extend(own.into_iter().flatten());
        triangles.extend(corners.into_iter().map(|t| t.map(|v| base + v)));
    }
    Ok((!faces.is_empty()).then(|| oriented(weld_equal(&points, &triangles))))
}
