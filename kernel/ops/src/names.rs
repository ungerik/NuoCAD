//! The names of a body's faces, edges and corners. Translated from src/kernel/replicad.ts: `numberDuplicateRoles`,
//! `namedTopology`, `vertexRoles`, `seamsNamed` and `primitiveTopology`.

use crate::fault::Result;
use crate::parts::{corners_of, edges_of, faces_of, free_edges};
use nuocad_kernel_api::{EdgeInfo, FaceInfo, Frame, PrimitiveSolid, Topology, Vec3, VertexInfo};
use nuocad_kernel_geom::js::{compare, sort_by};
use nuocad_kernel_geom::points::{EPS, FacesByPoint};
use nuocad_kernel_geom::vec3::{along, by_place, dist, dot, sub};
use nuocad_kernel_occt::{Shape, Surface};
use std::collections::{HashMap, HashSet};

/// A part with a name and a place.
pub trait Named {
    fn role(&self) -> &str;
    fn place(&self) -> Vec3;
    /// Gives it a numbered name and notes the one it had.
    fn number(&mut self, role: String);
}
macro_rules! named {
    ($kind:ty, $place:ident) => {
        impl Named for $kind {
            fn role(&self) -> &str {
                &self.role
            }
            fn place(&self) -> Vec3 {
                self.$place
            }
            fn number(&mut self, role: String) {
                self.of = Some(std::mem::replace(&mut self.role, role));
            }
        }
    };
}
named!(FaceInfo, center);
named!(EdgeInfo, midpoint);
named!(VertexInfo, point);

/// Numbers parts that share a name (`#2`, `#3`…) by where they lie, skipping any `#n` another part already holds: a face
/// split in an earlier boolean may carry `#2` when its unnumbered sibling is split again.
pub fn number_duplicates<T: Named>(items: &mut [T]) {
    number_duplicates_by(items, |a, b| by_place(&a.place(), &b.place()));
}

pub fn number_duplicates_by<T: Named>(items: &mut [T], order: impl Fn(&T, &T) -> std::cmp::Ordering) {
    let mut used: HashSet<String> = HashSet::new();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut group_of: HashMap<&str, usize> = HashMap::new();
    for (k, item) in items.iter().enumerate() {
        used.insert(item.role().to_owned());
        let g = *group_of.entry(item.role()).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[g].push(k);
    }
    for mut group in groups.into_iter().filter(|g| g.len() > 1) {
        sort_by(&mut group, |a, b| order(&items[*a], &items[*b]));
        let mut n = 2;
        for k in group.into_iter().skip(1) {
            let base = items[k].role().to_owned();
            while used.contains(&format!("{base}#{n}")) {
                n += 1;
            }
            let role = format!("{base}#{n}");
            n += 1;
            used.insert(role.clone());
            items[k].number(role);
        }
    }
}

/// A face before its name is numbered.
pub fn face(index: usize, role: impl Into<String>, center: Vec3, normal: Vec3) -> FaceInfo {
    FaceInfo { index: index as u32, role: role.into(), of: None, also: None, mixed: None, center, normal }
}

/// The names of a body's faces, each with where the face lies.
pub fn faces_named(shape: &Shape, mut role: impl FnMut(usize, &Shape) -> Result<String>) -> Result<Vec<FaceInfo>> {
    faces_of(shape)?.iter().enumerate().map(|(k, f)| Ok(face(k, role(k, f)?, f.center()?, f.normal()?))).collect()
}

/// The names of a body's `count` faces in face order, `face:<k>` for one that has none.
pub fn face_roles(topology: &Topology, count: usize) -> Vec<String> {
    let mut roles: Vec<String> = (0..count).map(|k| format!("face:{k}")).collect();
    for f in &topology.faces {
        if let Some(role) = roles.get_mut(f.index as usize) {
            role.clone_from(&f.role);
        }
    }
    roles
}

/// The middle and the ends of an edge.
pub struct EdgePoints {
    pub mid: Vec3,
    pub ends: [Vec3; 2],
}

/// Per face of a shape those of its edges.
pub fn face_edge_points(shape: &Shape) -> Result<Vec<Vec<EdgePoints>>> {
    faces_of(shape)?.iter().map(|f| edges_of(f)?.iter().map(|e| Ok(EdgePoints { mid: e.middle()?, ends: e.ends()? })).collect()).collect()
}

/// Per face of a shape the middles of its edges.
pub fn face_mids(shape: &Shape) -> Result<Vec<Vec<Vec3>>> {
    faces_of(shape)?.iter().map(|f| edges_of(f)?.iter().map(|e| Ok(e.middle()?)).collect()).collect()
}

/// Sorted by name, and numbered anew in that order.
pub fn by_role<T: Named>(items: &mut [T], mut set: impl FnMut(&mut T, u32)) {
    items.sort_by(|a, b| compare(a.role(), b.role()));
    for (k, item) in items.iter_mut().enumerate() {
        set(item, k as u32);
    }
}

/// The topology of a shape from the names of its faces, in face order. A name two faces share is numbered; an edge is named
/// after the two faces that hold it (`<a>|<b>`, `open:<face>` for an open edge of one, `edge:<k>` for a seam), a corner
/// after the faces that meet there.
pub fn named_topology(shape: &Shape, mut faces: Vec<FaceInfo>) -> Result<Topology> {
    number_duplicates(&mut faces);
    with_names(shape, faces)
}

/// The same from the names alone, one for each face.
pub fn topology_by_roles(shape: &Shape, roles: &[String]) -> Result<Topology> {
    named_topology(shape, faces_named(shape, |k, _| Ok(roles[k].clone()))?)
}

/// The same for faces whose names are numbered already.
pub fn with_names(shape: &Shape, faces: Vec<FaceInfo>) -> Result<Topology> {
    let face_edges = face_edge_points(shape)?;
    let role_of: HashMap<u32, &str> = faces.iter().map(|f| (f.index, f.role.as_str())).collect();
    let owners = |at: &[usize]| {
        let mut names: Vec<&str> = at.iter().map(|k| role_of.get(&(*k as u32)).copied().unwrap_or("undefined")).collect();
        names.sort_by(|a, b| compare(a, b));
        names
    };
    let at_mids = FacesByPoint::new(face_edges.iter().enumerate().flat_map(|(f, es)| es.iter().map(move |e| (f, e.mid))));
    // The free edges are looked up only when some edge has one face.
    let mut free: Option<Vec<Vec3>> = None;
    let mut edges = Vec::new();
    for (k, e) in edges_of(shape)?.iter().enumerate() {
        let midpoint = e.middle()?;
        let names = owners(&at_mids.at(midpoint));
        let role = match names[..] {
            [a, b] => format!("{a}|{b}"),
            [a] => {
                if free.is_none() {
                    free = Some(free_edges(shape)?.iter().map(Shape::middle).collect::<nuocad_kernel_occt::Result<_>>()?);
                }
                if free.iter().flatten().any(|m| dist(*m, midpoint) < EPS) { format!("open:{a}") } else { format!("edge:{k}") }
            }
            _ => format!("edge:{k}"),
        };
        edges.push(EdgeInfo { index: k as u32, role, of: None, midpoint });
    }
    number_duplicates(&mut edges);
    by_role(&mut edges, |e, k| e.index = k);
    let vertices = corners_named(shape, &face_edges, |at| owners(at).join("|"))?;
    Ok(Topology { faces, edges, vertices: Some(vertices) })
}

/// The names of a shape's corners, each from the places of the faces that meet there.
fn corners_named(shape: &Shape, face_edges: &[Vec<EdgePoints>], name: impl Fn(&[usize]) -> String) -> Result<Vec<VertexInfo>> {
    let at_ends = FacesByPoint::new(face_edges.iter().enumerate().flat_map(|(f, es)| es.iter().flat_map(move |e| e.ends.map(|p| (f, p)))));
    let mut vertices: Vec<VertexInfo> =
        corners_of(shape)?.into_iter().map(|point| VertexInfo { index: 0, role: name(&at_ends.at(point)), of: None, point }).collect();
    number_duplicates(&mut vertices);
    by_role(&mut vertices, |v, k| v.index = k);
    Ok(vertices)
}

/// The names of a shape's corners after the faces that meet there, by the names of its faces in their order.
pub fn corners_by_face(shape: &Shape, face_edges: &[Vec<EdgePoints>], faces: &[FaceInfo]) -> Result<Vec<VertexInfo>> {
    corners_named(shape, face_edges, |at| {
        let mut names: Vec<&str> = at.iter().map(|f| faces[*f].role.as_str()).collect();
        names.sort_by(|a, b| compare(a, b));
        names.join("|")
    })
}

/// A topology whose edges on one face only (a closed face's seam) are named `seam:<face>`.
pub fn seams_named(shape: &Shape, mut t: Topology) -> Result<Topology> {
    let face_edges = face_edge_points(shape)?;
    for e in &mut t.edges {
        if !e.role.strip_prefix("edge:").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())) {
            continue;
        }
        let mut owners = t.faces.iter().filter(|f| face_edges.get(f.index as usize).is_some_and(|es| es.iter().any(|x| dist(x.mid, e.midpoint) < EPS)));
        if let (Some(one), None) = (owners.next(), owners.next()) {
            e.role = format!("seam:{}", one.role);
        }
    }
    by_role(&mut t.edges, |e, k| e.index = k);
    Ok(t)
}

/// The names of a basic solid, by where its faces look on `frame` and never by position, so that they hold whatever its
/// size and place. The points a sphere's face closes to at its poles are no edges to name.
pub fn primitive_topology(shape: &Shape, solid: &PrimitiveSolid, frame: &Frame) -> Result<Topology> {
    let faces = faces_named(shape, |_, f| {
        let normal = f.normal()?;
        let toward = [dot(normal, frame.x_dir), dot(normal, frame.y_dir), dot(normal, frame.normal)];
        Ok(if f.surface()? != Surface::Plane {
            "side".into()
        } else if matches!(solid, PrimitiveSolid::Box { .. }) {
            let k = toward.iter().position(|a| a.abs() > 0.5).unwrap_or(2);
            format!("{}{}", if toward[k] > 0.0 { '+' } else { '-' }, ["x", "y", "z"][k])
        } else if toward[2] > 0.0 {
            "top".into()
        } else {
            "bottom".into()
        })
    })?;
    let mut t = seams_named(shape, named_topology(shape, faces)?)?;
    let poles: Vec<Vec3> = match solid {
        PrimitiveSolid::Sphere { radius } => [1.0, -1.0].map(|s| along(frame.origin, frame.normal, s * radius)).to_vec(),
        PrimitiveSolid::Torus { .. } => Vec::new(),
        _ => return Ok(t),
    };
    // A torus's seams: the circle about its axis, whose middle lies farthest out, then the one round the tube.
    let out = |e: &EdgeInfo| dist(e.midpoint, frame.origin);
    t.edges.retain(|e| !poles.iter().any(|p| dist(*p, e.midpoint) < EPS));
    t.edges.sort_by(|a, b| out(b).total_cmp(&out(a)));
    let numbered = |base: &str, k: usize| if k > 0 { format!("{base}#{}", k + 1) } else { base.to_owned() };
    for (k, e) in t.edges.iter_mut().enumerate() {
        (e.index, e.role) = (k as u32, numbered("seam:side", k));
    }
    // A sphere's poles by their place on the axis, the lower first: their x and y differ by rounding alone.
    let up = |v: &VertexInfo| dot(sub(v.point, frame.origin), frame.normal);
    if let Some(vertices) = &mut t.vertices {
        vertices.sort_by(|a, b| up(a).total_cmp(&up(b)));
        for (k, v) in vertices.iter_mut().enumerate() {
            (v.index, v.role) = (k as u32, numbered("side", k));
        }
    }
    Ok(t)
}

/// The names of a body from outside: its faces f1, f2… in their order, the rest after them.
pub fn imported_topology(shape: &Shape) -> Result<Topology> {
    named_topology(shape, faces_named(shape, |k, _| Ok(format!("f{}", k + 1)))?)
}

/// A body's parts, numbered.
pub fn plain_topology(shape: &Shape) -> Result<Topology> {
    let faces = faces_named(shape, |k, _| Ok(format!("face:{k}")))?;
    let edge = |(k, e): (usize, &Shape)| Ok(EdgeInfo { index: k as u32, role: format!("edge:{k}"), of: None, midpoint: e.middle()? });
    let edges = edges_of(shape)?.iter().enumerate().map(edge).collect::<Result<_>>()?;
    let vertex = |(k, point)| VertexInfo { index: k as u32, role: format!("vertex:{k}"), of: None, point };
    Ok(Topology { faces, edges, vertices: Some(corners_of(shape)?.into_iter().enumerate().map(vertex).collect()) })
}

/// A name without the `#n` at its end.
pub fn unnumbered(role: &str) -> &str {
    match role.rsplit_once('#') {
        Some((base, n)) if !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()) => base,
        _ => role,
    }
}
