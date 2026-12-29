//! Picked faces of a body moved along their normals, as a surface body of their own. Translated from
//! src/kernel/replicad.ts: `offsetFaces`, `offsetShell` and `carriedTopology`.

use crate::collapse::{Verb, collapses};
use crate::fault::{Explain, Result, missing, not_built, refused};
use crate::names::{by_role, corners_by_face, face, face_edge_points, number_duplicates};
use crate::parts::{edges_of, faces_of, free_edges, together};
use crate::skins::{FacePoints, Placed, closed_shells_solid, copied, face_points, made_at, nearest, shell_of, smooth_chain};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, inferred, trace};
use nuocad_kernel_api::{EdgeInfo, FaceInfo, FaceOrigin, History, OffsetFaces, Topology};
use nuocad_kernel_geom::js::{compare, number};
use nuocad_kernel_geom::points::PointCells;
use nuocad_kernel_geom::vec3::dist;
use nuocad_kernel_occt::{Code, Join, Kind, Offset, OffsetWay, Shape, Shapes};

/// The offset of a shell along its faces' normals: neighbours stay joined, the gaps across a sharp edge closed where the
/// faces meet.
pub fn offset_shell(shell: &Shape, distance: f64, tolerance: f64, operation: &str) -> Result<Offset> {
    trace::stage("offset", || Offset::new(shell, distance, OffsetWay { tolerance, all_faces: false, join: Join::Sharp }, &[])).map_err(|e| {
        if e.code != Code::NotBuilt {
            return e.into();
        }
        not_built(operation, format!("the offset of the surface by {} mm failed", number(distance)), format!("offset {}", number(distance)))
    })
}

pub fn offset_faces(shape: &Shape, request: &OffsetFaces) -> Result<((Shape, Topology), History)> {
    let OffsetFaces { source, faces, distance, tolerance, chain, .. } = request;
    let list = faces.iter().map(u32::to_string).collect::<Vec<_>>().join(", ");
    let summary = format!("faces {list}, distance {}{}", number(*distance), if *chain { ", chain" } else { "" });
    let range = number(MODELLING_RANGE_MM);
    if !(distance.is_finite() && distance.abs() <= MODELLING_RANGE_MM) {
        return Err(refused("offsetFaces", format!("the distance must be finite and within ±{range} mm"), summary));
    }
    if !(tolerance.is_finite() && *tolerance > 0.0 && *tolerance <= MODELLING_RANGE_MM) {
        return Err(refused("offsetFaces", "the tolerance must be a length above 0", summary));
    }
    if faces.is_empty() {
        return Err(refused("offsetFaces", "no face to offset", summary));
    }
    let made = || -> Result<((Shape, Topology), History)> {
        let all = shape.explore(Kind::Face)?;
        let mut chosen = Vec::new();
        for k in faces.iter().map(|k| *k as usize) {
            if k >= all.len() {
                return Err(missing("offsetFaces", format!("the body has no face {k} (it has {})", all.len()), &summary));
            }
            if !chosen.contains(&k) {
                chosen.push(k);
            }
        }
        if *chain {
            chosen = smooth_chain(shape, &chosen)?;
        }
        offset(shape, &source.topology, &all, &chosen, request, &summary)
    };
    made().explain("offsetFaces", || summary.clone())
}

fn offset(shape: &Shape, names: &Topology, all: &[Shape], chosen: &[usize], request: &OffsetFaces, summary: &str) -> Result<((Shape, Topology), History)> {
    let OffsetFaces { distance, tolerance, solid, .. } = *request;
    let mut trace = Vec::new();
    for (k, f) in faces_of(shape)?.iter().enumerate() {
        let role = names.faces.iter().rev().find(|x| x.index as usize == k).map_or_else(|| format!("face:{k}"), |x| x.role.clone());
        trace.push(Placed { at: face_points(f)?, role, from: Some(k as u32) });
    }
    let base = shell_of(&chosen.iter().map(|k| all[*k].clone()).collect::<Vec<_>>())?;
    let mut made: Vec<Placed> = Vec::new();
    let out = if distance.abs() < MIN_LENGTH_MM {
        // An offset of 0 copies the faces.
        made.extend(chosen.iter().map(|k| trace[*k].clone()));
        let copy = copied(&base)?;
        if solid { closed_shells_solid(&copy)? } else { copy }
    } else {
        let roles: Vec<FaceInfo> = chosen.iter().enumerate().map(|(i, k)| face(i, &*trace[*k].role, trace[*k].at.center, [0.0, 0.0, 1.0])).collect();
        if let Some(why) = collapses(&base, distance, false, &roles, Verb::Offsetting)? {
            return Err(not_built("offsetFaces", why, summary));
        }
        let mut results = Shapes::new();
        for shell in base.explore(Kind::Shell)? {
            let mut moved = offset_shell(&shell, distance, tolerance.min(1e-3), "offsetFaces")?;
            for f in shell.explore(Kind::Face)? {
                let source = made_at(&trace, face_points(&f)?);
                let (role, from) = source.map_or_else(|| ("face".into(), None), |s| (s.role.clone(), s.from));
                for image in moved.images(&f, Kind::Face)? {
                    made.push(Placed { at: face_points(&image)?, role: role.clone(), from });
                }
            }
            results.push(moved.shape()?);
        }
        let whole = together(&results)?;
        if solid { closed_shells_solid(&whole)? } else { whole }
    };
    trace::built(&out);
    let (topology, origins) = trace::stage("name the parts", || carried_topology(&out, &made, tolerance.max(1e-5)))?;
    Ok(((out, topology), inferred(origins)))
}

/// A topology for what an offset made: each face by the one noted at the same place, else `face:<k>`; each edge by the two
/// faces that share it, a seam `seam:<face>`, an open edge `open:<face>`; corners by the faces that meet there. With it,
/// which face each one named comes from.
fn carried_topology(shape: &Shape, faces: &[Placed], tol: f64) -> Result<(Topology, Vec<FaceOrigin>)> {
    let (mut raw, mut origins) = (Vec::new(), Vec::new());
    for (k, f) in faces_of(shape)?.iter().enumerate() {
        let FacePoints { center, mid } = face_points(f)?;
        let best = nearest(faces, |m| {
            // A turned face keeps its centre; its middle may move in its parameters.
            let off = dist(m.at.center, center);
            off + dist(m.at.mid, mid).min(if off < tol { 0.0 } else { f64::INFINITY })
        });
        let known = best.filter(|(_, d)| *d < tol * 2.0).map(|(m, _)| m);
        if let Some(from) = known.and_then(|m| m.from) {
            origins.push(FaceOrigin { face: k as u32, input: 0, from });
        }
        let role = known.map_or_else(|| format!("face:{k}"), |m| m.role.clone());
        raw.push(face(k, role, center, f.normal()?));
    }
    number_duplicates(&mut raw);
    let mut free = PointCells::new();
    for e in free_edges(shape)? {
        free.add(e.middle()?, ());
    }
    let named = edges_by_owner(shape, raw, |k, owners, midpoint| match owners {
        [a, b] => format!("{a}|{b}"),
        [a] if !free.at(midpoint).is_empty() => format!("open:{a}"),
        [a] => format!("seam:{a}"),
        _ => format!("edge:{k}"),
    })?;
    Ok((named.numbered(number_duplicates)?, origins))
}

/// A shape's faces with their names, and its edges with names that are not numbered yet.
pub struct Named {
    faces: Vec<FaceInfo>,
    edges: Vec<EdgeInfo>,
    corners: Vec<nuocad_kernel_api::VertexInfo>,
}

/// Names each edge from the names of the faces that hold it, in the order of their names; a face that holds two edges with
/// one middle counts twice.
pub fn edges_by_owner(shape: &Shape, faces: Vec<FaceInfo>, name: impl Fn(usize, &[&str], nuocad_kernel_api::Vec3) -> String) -> Result<Named> {
    let face_edges = face_edge_points(shape)?;
    let mut holders = PointCells::new();
    for (f, es) in face_edges.iter().enumerate() {
        es.iter().for_each(|e| holders.add(e.mid, f));
    }
    let mut edges = Vec::new();
    for (k, e) in edges_of(shape)?.iter().enumerate() {
        let midpoint = e.middle()?;
        let mut owners: Vec<&str> = holders.at(midpoint).into_iter().map(|f| faces[f].role.as_str()).collect();
        owners.sort_by(|a, b| compare(a, b));
        edges.push(EdgeInfo { index: k as u32, role: name(k, &owners, midpoint), of: None, midpoint });
    }
    let corners = corners_by_face(shape, &face_edges, &faces)?;
    Ok(Named { faces, edges, corners })
}

impl Named {
    /// The topology, the edges that share a name numbered by `number`.
    pub fn numbered(mut self, number: impl FnOnce(&mut [EdgeInfo])) -> Result<Topology> {
        number(&mut self.edges);
        by_role(&mut self.edges, |e, k| e.index = k);
        Ok(Topology { faces: self.faces, edges: self.edges, vertices: Some(self.corners) })
    }
}
