//! Flat regions made surfaces. Translated from `patchRegions` and `loopWire` of src/kernel/replicad.ts.

use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points};
use super::Op;
use crate::extrude::{bezier_edge, world};
use crate::fault::{Explain, Result, refused};
use crate::parts::{edges_of, together};
use nuocad_kernel_api::{Frame, NamedPoint, Profile, ProfileLoop, ProfileSegment, Vec2, Vec3};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{dot, scale, sub};
use nuocad_kernel_occt::{Shape, arc, circle, flat_face, line, wire};

/// One edge for a segment that is no circle, from where the one before it ends to where the next begins.
fn segment_edge(s: &ProfileSegment, at: impl Fn(Vec2) -> Vec3, from: Vec2, to: Vec2) -> Result<Shape> {
    Ok(match s {
        ProfileSegment::Arc { mid, .. } => arc(at(from), at(*mid), at(to))?,
        ProfileSegment::Bezier { pieces, weights, .. } => bezier_edge(pieces, weights.as_deref(), at, from, to)?,
        _ => line(at(from), at(to))?,
    })
}

/// A closed loop as one wire, each piece one edge (a circle alone about `normal`); it closes exactly at its start.
fn loop_wire(l: &ProfileLoop, frame: &Frame, normal: Vec3) -> Result<Shape> {
    let at = |p: Vec2| world(frame, frame.origin, p);
    if let [ProfileSegment::Circle { center, r, .. }] = l.segments[..] {
        return Ok(wire(&[circle(at(center), normal, r)?])?);
    }
    let alone = || refused("loop", "a circle is a loop on its own", format!("{} pieces", l.segments.len()));
    let (first, _) = l.segments.first().and_then(ProfileSegment::ends).ok_or_else(alone)?;
    let mut from = first;
    let mut edges = Vec::new();
    for (i, s) in l.segments.iter().enumerate() {
        let (_, end) = s.ends().ok_or_else(alone)?;
        let to = if i + 1 == l.segments.len() { first } else { end };
        edges.push(segment_edge(s, at, from, to)?);
        from = to;
    }
    Ok(wire(&edges)?)
}

/// The segment nearest to `q`, the first of equals.
pub fn nearest_segment<'a>(segments: &[&'a ProfileSegment], q: Vec2) -> &'a ProfileSegment {
    let (mut best, mut least) = (segments[0], f64::INFINITY);
    for s in segments {
        let d = profile::distance(s, q);
        if d < least {
            (best, least) = (s, d);
        }
    }
    best
}

pub fn patch_regions(profiles: &[Profile], frame: &Frame) -> Result<Named> {
    let segments: Vec<&ProfileSegment> = profiles.iter().flat_map(|p| std::iter::once(&p.outer).chain(&p.holes)).flat_map(|l| &l.segments).collect();
    let summary = format!("{} regions, {} curves", profiles.len(), segments.len());
    if profiles.is_empty() {
        return Err(Op { name: "patchRegions", input: &summary }.refused("no region to patch"));
    }
    let patch = || -> Result<Named> {
        let (mut sheets, mut made) = (Vec::new(), Vec::new());
        for p in profiles {
            let holes = p.holes.iter().map(|h| loop_wire(h, frame, scale(frame.normal, -1.0))).collect::<Result<Vec<_>>>()?;
            let mut face = flat_face(&loop_wire(&p.outer, frame, frame.normal)?, &holes)?;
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
            let curve = nearest_segment(&segments, [dot(d, frame.x_dir), dot(d, frame.y_dir)]).curve_id();
            named.push(NamedPoint { at, role: format!("patch|side:{curve}") });
        }
        let topology = carried_topology(&shape, &made, &named, 1e-6)?;
        Ok((shape, topology))
    };
    patch().explain("patchRegions", || summary.clone())
}
