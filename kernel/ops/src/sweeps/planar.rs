//! `sweep`: a section along a path on a plane, a direction kept.

use super::pipe::{in_range, too_short};
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::names::{faces_named, named_topology};
use crate::parts::{Places, edges_of, faces_of};
use crate::wires::{PathWire, in_space, loop_wire, path_wire};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{ProfileSegment, Sweep, Topology, Vec2, Vec3};
use nuocad_kernel_geom::js::{json_numbers, number};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{along, cross, dot, length, sub, unit_or_zero};
use nuocad_kernel_occt::{Carried, Pipe, Shape};

pub fn sweep(Sweep { section, path, binormal }: &Sweep) -> Result<(Shape, Topology)> {
    let summary = format!("a {}-piece section along a {}-piece path", section.segments.len(), path.segments.len());
    let no = |why: String| -> Fault { refused("sweep", why, summary.clone()) };
    if path.segments.is_empty() || section.segments.is_empty() {
        return Err(no("the path and the section need at least one piece each".into()));
    }
    let pieces = || path.segments.iter().chain(&section.segments);
    if !in_range(binormal.iter().chain(&path.frame.origin).copied().chain(pieces().flat_map(profile::numbers))) {
        return Err(no(format!("the path, the section and the binormal must be finite and within ±{} mm", number(MODELLING_RANGE_MM))));
    }
    if !(length(*binormal) > 0.5) {
        return Err(refused("sweep", "the binormal must be a unit vector", json_numbers(binormal)));
    }
    if let Some(tiny) = too_short(pieces()) {
        return Err(no(format!("piece {} is shorter than {} mm", tiny.curve_id(), number(MIN_LENGTH_MM))));
    }
    let build = || -> Result<(Shape, Vec<String>)> {
        // The section stands at the path's start, square to its tangent there.
        let PathWire { wire: spine, start, tangent } = path_wire(&path.segments, |p| in_space(&path.frame, p), path.frame.normal)?;
        let b = unit_or_zero(*binormal);
        let b = unit_or_zero(along(b, tangent, -dot(b, tangent)));
        if !(length(b) > 0.5) {
            return Err(no("the binormal runs along the path's tangent at its start".into()));
        }
        let x = unit_or_zero(cross(tangent, b));
        let outline = loop_wire(section, |q| along(along(start, x, q[0]), b, q[1]), tangent)?;
        let made = trace::stage("sweep", || Pipe::new(&spine, &outline, Carried::Toward(*binormal), false, 1.0))?;
        let mut made = made.ok_or_else(|| not_built("sweep", "the kernel could not sweep the section along the path", summary.clone()))?;
        if !made.close()? {
            return Err(not_built("sweep", "the sweep does not close into a solid", summary.clone()));
        }
        let shape = made.shape()?;
        trace::built(&shape);
        if !trace::check("the sweep is a valid shape", trace::stage("check", || shape.is_valid())?) {
            let why = "the sweep crosses itself: the path bends tighter than the section is wide, or runs across itself";
            return Err(not_built("sweep", why, summary.clone()));
        }
        let local = |p: Vec3| -> Vec2 { [dot(sub(p, start), x), dot(sub(p, start), b)] };
        let roles = pipe_roles(&made, &shape, &outline, &section.segments, local, |id| format!("side:{id}"), true)?;
        Ok((shape, roles))
    };
    let (shape, roles) = build().explain("sweep", || summary.clone())?;
    let topology = faces_named(&shape, |k, _| Ok(roles[k].clone())).and_then(|faces| named_topology(&shape, faces));
    let topology = topology.explain("sweep", || format!("topology of {summary}"))?;
    Ok((shape, topology))
}

/// The names of a swept solid's faces, in their order: each wall by the section piece it grew from, by the builder's own
/// record; the caps by what the builder closed its ends with, for an open path. `local`: a point of the section's plane in
/// its coordinates.
pub fn pipe_roles(
    made: &Pipe,
    shape: &Shape,
    outline: &Shape,
    segments: &[ProfileSegment],
    local: impl Fn(Vec3) -> Vec2,
    wall: impl Fn(&str) -> String,
    capped: bool,
) -> Result<Vec<String>> {
    let faces = faces_of(shape)?;
    let places = Places::of(&faces);
    let mut roles: Vec<Option<String>> = vec![None; faces.len()];
    let mut name = |f: &Shape, role: String| {
        if let Some(k) = places.find(&faces, f) {
            roles[k].get_or_insert(role);
        }
    };
    let segments: Vec<&ProfileSegment> = segments.iter().collect();
    for e in edges_of(outline)? {
        let piece = profile::nearest(&segments, local(e.middle()?));
        for f in made.made_by(&e)? {
            name(&f, wall(piece.curve_id()));
        }
    }
    if capped {
        for (cap, role) in made.ends()?.into_iter().zip(["start", "end"]) {
            if let Some(cap) = cap {
                name(&cap, role.into());
            }
        }
    }
    Ok(roles.into_iter().enumerate().map(|(k, r)| r.unwrap_or_else(|| format!("face:{k}"))).collect())
}
