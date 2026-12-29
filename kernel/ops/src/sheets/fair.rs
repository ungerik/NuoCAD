//! The control points inside free-form faces moved to the shape that bends least. Translated from `fairFaceShapes` of
//! src/kernel/replicad.ts.

use super::join::Named;
use super::{Op, Source, faces_text, picked_faces};
use crate::fault::{Explain, Result};
use crate::names::face;
use crate::parts::faces_of;
use crate::trace;
use nuocad_kernel_api::{FacePick, FairOptions, FairReport, Topology};
use nuocad_kernel_geom::fair::{ControlNet, combined_report, fair_net, options_error};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_occt::{Kind, Shape, Surface};

pub fn fair_faces(source: Source, faces: &FacePick, options: &FairOptions) -> Result<(Named, FairReport)> {
    let summary = format!(
        "{}, strength {}, {} step(s), tolerance {}{}",
        faces_text(faces),
        number(options.strength),
        options.iterations,
        number(options.tolerance),
        if options.keep_edges { ", edges kept" } else { "" }
    );
    let op = Op { name: "fair", input: &summary };
    if let Some(bad) = options_error(options) {
        return Err(op.refused(bad));
    }
    faired(source, faces, options, op).explain("fair", || summary.clone())
}

/// The control points of a face that can be faired, in its surface's own place: fairing is unchanged by a rigid motion.
fn net_of(f: &Shape, name: &str, op: Op) -> Result<ControlNet> {
    let spline = if f.surface()? == Surface::Spline { Some(f.spline()?).filter(|s| !s.trimmed) } else { None };
    let spline = spline.ok_or_else(|| {
        op.refused(format!("{name} is not a B-spline face: a plane, cylinder, cone, sphere, torus or revolution has no control points to fair"))
    })?;
    if spline.periodic {
        return Err(op.refused(format!("{name} is a periodic B-spline: fairing one is not supported yet")));
    }
    let flat = |knots: Vec<(f64, i32)>| knots.into_iter().flat_map(|(x, repeats)| std::iter::repeat_n(x, repeats as usize)).collect();
    let (count, points) = f.poles()?;
    Ok(ControlNet { degree: spline.degree.map(|d| d as usize), knots: f.knots()?.map(flat), count, points })
}

/// A copy of the body, so the source's surfaces are never touched, which keeps its order of faces and edges. A rational
/// surface keeps its weights. The edges keep their curves: the boundary rows are held, so an edge on the surface's own
/// boundary stays on it exactly, and a trimming edge inside the face stays within the movement, its tolerance raised to
/// match.
fn faired(source: Source, faces: &FacePick, options: &FairOptions, op: Op) -> Result<(Named, FairReport)> {
    let mut shape = source.shape.copied()?;
    let all = shape.explore(Kind::Face)?;
    let chosen = picked_faces(all.len(), faces, op)?;
    if chosen.is_empty() {
        return Err(op.refused("the body has no faces to fair"));
    }
    let (mut reports, mut moved) = (Vec::new(), Vec::new());
    for k in chosen {
        trace::in_time()?;
        let name = format!("face `{}`", source.role(k));
        let net = net_of(&all[k], &name, op)?;
        let made = trace::stage("fair", || fair_net(&net, options)).map_err(|why| op.refused(format!("{name}: {why}")))?;
        reports.push(made.report);
        if made.moved && made.points != net.points {
            moved.push((k, made.points));
        }
    }
    if !moved.is_empty() {
        shape = shape.with_poles(&moved)?;
        if !trace::check("the faired faces are a valid shape", shape.is_valid()?) {
            return Err(op.not_built("the faired faces no longer meet their edges (OCCT rejects the result)"));
        }
    }
    let mut named = Vec::new();
    for (k, f) in faces_of(&shape)?.iter().enumerate() {
        named.push(face(k, source.role(k), f.center()?, f.normal()?));
    }
    let topology = Topology { faces: named, edges: source.topology.edges.clone(), vertices: source.topology.vertices.clone() };
    Ok(((shape, topology), combined_report(&reports)))
}
