//! Flat regions made surfaces. Translated from `patchRegions` of src/kernel/replicad.ts.

use super::Op;
use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points};
use crate::fault::{Explain, Result};
use crate::parts::{edges_of, together};
use crate::wires::{in_space, loop_wire};
use nuocad_kernel_api::{Frame, NamedPoint, Profile, ProfileSegment};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{dot, scale, sub};
use nuocad_kernel_occt::flat_face;

pub fn patch_regions(profiles: &[Profile], frame: &Frame) -> Result<Named> {
    let segments: Vec<&ProfileSegment> = profiles.iter().flat_map(|p| std::iter::once(&p.outer).chain(&p.holes)).flat_map(|l| &l.segments).collect();
    let summary = format!("{} regions, {} curves", profiles.len(), segments.len());
    if profiles.is_empty() {
        return Err(Op { name: "patchRegions", input: &summary }.refused("no region to patch"));
    }
    let patch = || -> Result<Named> {
        let at = |p| in_space(frame, p);
        let (mut sheets, mut made) = (Vec::new(), Vec::new());
        for p in profiles {
            let holes = p.holes.iter().map(|h| loop_wire(h, at, scale(frame.normal, -1.0))).collect::<Result<Vec<_>>>()?;
            let mut face = flat_face(&loop_wire(&p.outer, at, frame.normal)?, &holes)?;
            // The patch faces along the sketch's normal, as the region's cap does on an extrude's top.
            if dot(face.normal()?, frame.normal) < 0.0 {
                face = face.reversed()?;
            }
            made.push(Placed { at: face_points(&face)?, role: "patch".into() });
            sheets.push(shell_of(&[face])?);
        }
        let shape = together(&sheets)?;
        let mut named = Vec::new();
        for e in edges_of(&shape)? {
            let at = e.middle()?;
            let d = sub(at, frame.origin);
            let curve = profile::nearest(&segments, [dot(d, frame.x_dir), dot(d, frame.y_dir)]).curve_id();
            named.push(NamedPoint { at, role: format!("patch|side:{curve}") });
        }
        let topology = carried_topology(&shape, &made, &named, 1e-6)?;
        Ok((shape, topology))
    };
    patch().explain("patchRegions", || summary.clone())
}
