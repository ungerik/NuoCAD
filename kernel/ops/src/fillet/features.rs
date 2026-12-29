//! The holes, pockets and bosses of a body that OCCT's fillet dropped, each as a solid of its own.

use super::Rounded;
use super::places::edge_owners;
use crate::body::Body;
use crate::fault::Result;
use crate::parts::{Places, faces_of, normal_near, strict_inside_point};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::dot;
use nuocad_kernel_occt::{Code, Kind, Shape, Shapes, closed_solid, face_on};
use std::collections::HashMap;

/// The role of a cap while a fillet is built. No step can give a face this one.
pub const CAP: &str = "\0cap";

/// A hole, pocket or boss of a body as a solid of its own: the faces that stand inside an opening of another face, and a cap
/// on each such opening.
pub struct Feature {
    pub body: Body,
    /// Per face of it its role, `CAP` for a cap.
    pub roles: Vec<String>,
    /// The body's faces it is made of.
    pub faces: Vec<usize>,
    /// Whether it is a cavity (a hole or pocket), not a boss.
    pub cavity: bool,
}

/// A wire of a face that is not its outer one.
pub struct Opening {
    pub face: usize,
    pub wire: Shape,
    pub edges: Vec<usize>,
}

pub fn push_new(list: &mut Vec<usize>, k: usize) {
    if !list.contains(&k) {
        list.push(k);
    }
}

/// The holes, pockets and bosses of `shape` whose opening on a face OCCT's fillet dropped, or none when one of them does not
/// stand clear of the rounded edges (or of the faces beside them).
pub fn dropped_features(shape: &Shape, rounded: &Rounded, roles: &[String]) -> Result<Option<Vec<Feature>>> {
    let faces = shape.explore(Kind::Face)?;
    let owners = edge_owners(&faces)?;
    let list: Shapes = owners.iter().map(|x| x.edge.clone()).collect();
    let places = Places::of(&list);
    let edges_of = |of: &Shape| -> Result<Vec<usize>> { Ok(of.explore(Kind::Edge)?.iter().filter_map(|e| places.find(&list, e)).collect()) };

    let (mut openings, mut opening_at) = (Vec::<Opening>::new(), HashMap::new());
    for (face, f) in faces.iter().enumerate() {
        let wires = f.explore(Kind::Wire)?;
        if wires.len() < 2 {
            continue;
        }
        let outer = f.outer_wire()?;
        for wire in wires.into_iter().filter(|w| !w.is_same(&outer)) {
            let edges = edges_of(&wire)?;
            for e in &edges {
                opening_at.insert(*e, openings.len());
            }
            openings.push(Opening { face, wire, edges });
        }
    }
    let rounds: Vec<usize> = rounded.chain.edges.iter().filter_map(|e| places.find(&list, e)).collect();
    let is_beside = |k: usize| rounds.iter().any(|e| owners[*e].faces.contains(&k));

    // The edges that are still on what became of a face, looked up once for a face: it can have hundreds of openings.
    let mut finders: HashMap<usize, (Shapes, Places)> = HashMap::new();
    let mut dropped = Vec::new();
    for (at, Opening { face, edges, .. }) in openings.iter().enumerate() {
        if edges.iter().any(|k| rounds.contains(k)) {
            continue;
        }
        let images: Vec<&Shape> = rounded.images[*face].iter().map(|k| &rounded.faces[*k]).collect();
        if images.iter().any(|f| f.is_same(&faces[*face])) {
            continue;
        }
        if !finders.contains_key(face) {
            let mut left = Shapes::new();
            for f in images {
                left.extend(f.explore(Kind::Edge)?);
            }
            finders.insert(*face, (left.clone(), Places::of(&left)));
        }
        let (left, places) = &finders[face];
        if !edges.iter().any(|k| places.find(left, &owners[*k].edge).is_some()) {
            dropped.push(at);
        }
    }

    let mut features: Vec<Feature> = Vec::new();
    for from in dropped {
        let mut own = Vec::new();
        for k in &openings[from].edges {
            owners[*k].faces.iter().filter(|f| **f != openings[from].face).for_each(|f| push_new(&mut own, *f));
        }
        if features.iter().any(|x| own.iter().any(|f| x.faces.contains(f))) {
            continue;
        }
        // From the opening's walls on over every edge that is not an opening of the face beyond it.
        let (mut mouths, mut at) = (vec![from], 0);
        while at < own.len() {
            for k in edges_of(&faces[own[at]])? {
                for next in &owners[k].faces {
                    match opening_at.get(&k) {
                        Some(o) if openings[*o].face == *next => push_new(&mut mouths, *o),
                        _ => push_new(&mut own, *next),
                    }
                }
            }
            at += 1;
        }
        if own.iter().any(|f| is_beside(*f)) {
            return Ok(None);
        }
        let mouths: Vec<&Opening> = mouths.into_iter().map(|m| &openings[m]).filter(|m| !own.contains(&m.face)).collect();
        let Some(feature) = feature_solid(&faces, own, &mouths, roles, |_| CAP.to_owned())? else { return Ok(None) };
        features.push(feature);
    }
    // A boss on the floor of a pocket that went with it is part of the pocket.
    let is_part = |x: &Feature| features.iter().any(|y| y.faces.len() > x.faces.len() && x.faces.iter().all(|f| y.faces.contains(f)));
    let whole: Vec<bool> = features.iter().map(|x| !is_part(x)).collect();
    Ok(Some(features.into_iter().zip(whole).filter(|x| x.1).map(|x| x.0).collect()))
}

/// The faces `own` of a body closed by a cap on each of the openings they stand in, or none when they do not close. `cap`:
/// the role of the cap on a face.
pub fn feature_solid(faces: &[Shape], own: Vec<usize>, mouths: &[&Opening], roles: &[String], cap: impl Fn(usize) -> String) -> Result<Option<Feature>> {
    let mut parts: Vec<(Shape, String)> = own.iter().map(|k| (faces[*k].clone(), roles[*k].clone())).collect();
    for m in mouths {
        match face_on(&faces[m.face], Some(&m.wire)) {
            Ok(made) => parts.push((made, cap(m.face))),
            Err(e) if e.code == Code::NotBuilt => return Ok(None),
            Err(e) => return Err(e.into()),
        }
    }
    let Some((solid, now)) = closed_solid(&parts.iter().map(|p| &p.0).collect::<Vec<_>>(), 1e-6)? else { return Ok(None) };
    let faced = faces_of(&solid)?;
    let named: Option<Vec<String>> = faced.iter().map(|f| now.iter().position(|p| p.is_same(f)).map(|k| parts[k].1.clone())).collect();
    // A point on one of the faces. Any face will do, so a shallow wall that no sample hits passes the question on.
    let mut found = None;
    for (from, (face, _)) in parts.iter().enumerate().take(own.len()) {
        if let Some(at) = strict_inside_point(face, Some(EPS))? {
            found = Some((from, at));
            break;
        }
    }
    let (Some((from, at)), true, Some(named)) = (found, solid.is_valid()?, named) else { return Ok(None) };
    // Out of the solid is out of a boss's material, and into the material round a cavity.
    let Some(skin) = faced.iter().find(|f| f.is_same(&now[from])) else { return Ok(None) };
    let cavity = dot(normal_near(&parts[from].0, at)?, normal_near(skin, at)?) < 0.0;
    Ok(Some(Feature { body: Body::of(solid), roles: named, faces: own, cavity }))
}
