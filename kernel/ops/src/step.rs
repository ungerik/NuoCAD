//! Reading STEP files. Translated from `readStep` of src/kernel/replicad.ts.

use crate::fault::{Explain, Fault, Result, not_built, refused, unsupported};
use crate::mesh_solid::triangulated;
use crate::names::{faces_named, named_topology};
use crate::parts::{faces_of, open_edge_count};
use crate::trace;
use nuocad_kernel_api::{FailureKind, StepFrame, StepUp, Topology};
use nuocad_kernel_geom::js::to_fixed;
use nuocad_kernel_geom::trimesh::TriMesh;
use nuocad_kernel_occt::{Kind, Shape, Step, solid_from_shell};

/// A body of a file.
pub struct Read {
    pub body: Source,
    pub topology: Topology,
    pub solid: bool,
    pub valid: bool,
    pub entity: Option<u32>,
    pub location: Option<Vec<f64>>,
}

pub enum Source {
    Exact(Shape),
    /// The triangles of a tessellated one, which has no surfaces.
    Mesh(TriMesh),
}

/// The bodies of a file, and how many faces and edges lie in none.
pub fn read_step(bytes: &[u8], up: StepUp, frame: StepFrame) -> Result<(Vec<Read>, usize)> {
    let axis = if up == StepUp::Z { 'z' } else { 'y' };
    let part = if frame == StepFrame::Part { ", each in its part's frame" } else { "" };
    let summary = format!("STEP file of {} bytes, {axis} up{part}", bytes.len());
    if bytes.is_empty() {
        return Err(refused("readStep", "the file is empty", summary));
    }
    read(bytes, up, frame, &summary).explain("readStep", || summary.clone()).map_err(|e| match e {
        Fault::Told(mut t) if matches!(t.kind, FailureKind::OutOfMemory) => {
            let mib = to_fixed(bytes.len() as f64 / f64::from(1 << 20), 1);
            t.detail = format!("the file ({mib} MiB) needs more memory than the kernel has left ({}); split it, or import it into a new design", t.detail);
            Fault::Told(t)
        }
        other => other,
    })
}

fn read(bytes: &[u8], up: StepUp, frame: StepFrame, summary: &str) -> Result<(Vec<Read>, usize)> {
    let Some((mut file, whole)) = trace::stage("read", || Step::read(bytes))? else {
        return Err(refused("readStep", "OCCT could not read the file as STEP (ISO 10303-21)", summary));
    };
    let Some(whole) = whole else { return Err(refused("readStep", "the file holds no shape OCCT can read", summary)) };
    let solids = whole.explore(Kind::Solid)?;
    let shells = whole.explore_outside(Kind::Shell, Kind::Solid)?;
    let left_out = whole.explore_outside(Kind::Face, Kind::Shell)?.len() + whole.explore_outside(Kind::Edge, Kind::Face)?.len();
    let entities = trace::stage("find the entities", || file.entities(&solids, &shells))?;
    let mut out = Vec::new();
    trace::stage("name", || -> Result<()> {
        // `shell`: the body is a solid made of it.
        let mut add = |at: &Shape, shell: bool, solid: bool, entity: Option<u32>| -> Result<()> {
            // Where the file places it: the place the explorer composed down the file's tree.
            let location = at.location()?;
            // In its part's frame: the same shape with that place taken off.
            let own = if frame == StepFrame::Part && location.is_some() { at.unplaced()? } else { at.clone() };
            let mut shape = if shell { solid_from_shell(&own)? } else { own };
            let location = location.map(|m| m.to_vec());
            if let Some(mut mesh) = triangulated(&shape)? {
                if up == StepUp::Y && frame == StepFrame::File {
                    for p in mesh.positions.as_chunks_mut::<3>().0 {
                        *p = [p[0], 0.0 - p[2], p[1]];
                    }
                }
                let topology = Topology { vertices: Some(Vec::new()), ..Topology::default() };
                let solid = mesh.is_closed();
                out.push(Read { body: Source::Mesh(mesh), topology, solid, valid: true, entity, location });
                return Ok(());
            }
            for f in faces_of(&shape)? {
                if f.is_bare()? {
                    return Err(unsupported("readStep", "not supported yet: a body with faces that are triangles alone beside faces with surfaces", summary));
                }
            }
            if up == StepUp::Y && frame == StepFrame::File {
                shape = shape.turned_y_up()?;
            }
            let faces = faces_named(&shape, |k, _| Ok(format!("f{}", k + 1)))?;
            let topology = named_topology(&shape, faces)?;
            let valid = shape.is_valid()?;
            out.push(Read { body: Source::Exact(shape), topology, solid, valid, entity, location });
            Ok(())
        };
        for (solid, entity) in solids.iter().zip(&entities) {
            add(solid, false, true, *entity)?;
        }
        // A shell that closes is a solid the file did not say was one: made one, so it has a volume, and numbered with the
        // solids, before the open ones, which are surface bodies.
        let closed = shells.iter().map(|s| Ok(open_edge_count(s)? == 0)).collect::<Result<Vec<bool>>>()?;
        for wanted in [true, false] {
            for ((shell, closes), entity) in shells.iter().zip(&closed).zip(&entities[solids.len()..]) {
                if *closes == wanted {
                    add(shell, wanted, wanted, *entity)?;
                }
            }
        }
        Ok(())
    })?;
    if out.is_empty() {
        let only = if left_out > 0 { format!(", only {left_out} loose faces and edges") } else { String::new() };
        return Err(not_built("readStep", format!("the file holds no solid or shell{only}"), summary));
    }
    Ok((out, left_out))
}
