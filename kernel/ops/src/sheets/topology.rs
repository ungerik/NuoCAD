//! The names a surface body's parts keep. Translated from `tracesOf`, `facePoints`, `madeRole`, and
//! `carriedTopology` of src/kernel/replicad.ts.

use super::Source;
use crate::fault::Result;
use crate::names::{by_role, face, face_edge_points, number_duplicates};
use crate::parts::{corners_of, edges_of, faces_of, free_edges};
use nuocad_kernel_api::{EdgeInfo, NamedPoint, Topology, Vec3, VertexInfo};
use nuocad_kernel_geom::js::compare;
use nuocad_kernel_geom::points::{FacesByPoint, PointCells};
use nuocad_kernel_geom::vec3::dist;
use nuocad_kernel_occt::Shape;

/// A face's centre and the point in the middle of its parameters' range: together they tell apart faces whose centres
/// coincide (a cylinder and its offset share their axis's middle). Sewing keeps both.
#[derive(Clone, Copy, Debug)]
pub struct FacePoints {
    pub center: Vec3,
    pub mid: Vec3,
}

pub fn face_points(f: &Shape) -> Result<FacePoints> {
    Ok(FacePoints { center: f.center()?, mid: f.face_point(0.5, 0.5)? })
}

/// Where a face lies, with its name.
#[derive(Clone, Debug)]
pub struct Placed {
    pub at: FacePoints,
    pub role: String,
}

/// Where each face, in their order, and each edge of a named body lies.
pub struct Traces {
    pub faces: Vec<Placed>,
    pub edges: Vec<NamedPoint>,
}

impl Traces {
    pub fn role(&self, face: usize, unknown: usize) -> String {
        self.faces.get(face).map_or_else(|| format!("face:{unknown}"), |f| f.role.clone())
    }
}

pub fn traces_of(part: Source) -> Result<Traces> {
    let faces = faces_of(part.shape)?.iter().enumerate().map(|(k, f)| Ok(Placed { at: face_points(f)?, role: part.role(k) })).collect::<Result<_>>()?;
    let edges = part.topology.edges.iter().map(|e| NamedPoint { at: e.midpoint, role: e.role.clone() }).collect();
    Ok(Traces { faces, edges })
}

/// The first of `list` least far away, with how far.
pub fn nearest<T>(list: &[T], far: impl Fn(&T) -> f64) -> Option<(&T, f64)> {
    let mut best = None;
    let mut least = f64::INFINITY;
    for x in list {
        let d = far(x);
        if d < least {
            (best, least) = (Some(x), d);
        }
    }
    best.map(|x| (x, least))
}

/// The name noted for the face whose points lie nearest those of `at`.
pub fn made_role<'a>(made: &'a [Placed], at: FacePoints) -> Option<&'a str> {
    nearest(made, |m| dist(m.at.center, at.center) + dist(m.at.mid, at.mid)).filter(|(_, d)| *d < 1e-4).map(|(m, _)| m.role.as_str())
}

/// A topology for what a surface operation made: each face by the source face at the same place, else `face:<k>`; each
/// edge by the two faces that share it, a seam `seam:<face>`, an open edge by the source edge at the same place or else
/// `open:<face>`; corners by the faces that meet there.
pub fn carried_topology(shape: &Shape, faces: &[Placed], edges: &[NamedPoint], tol: f64) -> Result<Topology> {
    let mut raw = Vec::new();
    for (k, f) in faces_of(shape)?.iter().enumerate() {
        let FacePoints { center, mid } = face_points(f)?;
        let best = nearest(faces, |m| {
            // A turned face keeps its centre; its middle may move in its parameters.
            let off = dist(m.at.center, center);
            off + dist(m.at.mid, mid).min(if off < tol { 0.0 } else { f64::INFINITY })
        });
        let role = best.filter(|(_, d)| *d < tol * 2.0).map_or_else(|| format!("face:{k}"), |(m, _)| m.role.clone());
        raw.push(face(k, role, center, f.normal()?));
    }
    number_duplicates(&mut raw);
    let face_edges = face_edge_points(shape)?;
    let mut holders = PointCells::new();
    for (f, es) in face_edges.iter().enumerate() {
        es.iter().for_each(|e| holders.add(e.mid, f));
    }
    let free = open_middles(shape)?;
    let mut made = Vec::new();
    for (k, e) in edges_of(shape)?.iter().enumerate() {
        let midpoint = e.middle()?;
        let owners: Vec<&str> = holders.at(midpoint).into_iter().map(|f| raw[f].role.as_str()).collect();
        let role = match owners[..] {
            [a, b] if compare(b, a).is_lt() => format!("{b}|{a}"),
            [a, b] => format!("{a}|{b}"),
            [a] if !free.at(midpoint).is_empty() => {
                nearest(edges, |x| dist(x.at, midpoint)).filter(|(_, d)| *d < tol).map_or_else(|| format!("open:{a}"), |(x, _)| x.role.clone())
            }
            [a] => format!("seam:{a}"),
            _ => format!("edge:{k}"),
        };
        made.push(EdgeInfo { index: k as u32, role, of: None, midpoint });
    }
    number_duplicates(&mut made);
    by_role(&mut made, |e, k| e.index = k);
    let at_ends = FacesByPoint::new(face_edges.iter().enumerate().flat_map(|(f, es)| es.iter().flat_map(move |e| e.ends.map(|p| (f, p)))));
    let mut vertices: Vec<VertexInfo> = corners_of(shape)?
        .into_iter()
        .map(|point| {
            let mut names: Vec<&str> = at_ends.at(point).into_iter().map(|f| raw[f].role.as_str()).collect();
            names.sort_by(|a, b| compare(a, b));
            VertexInfo { index: 0, role: names.join("|"), of: None, point }
        })
        .collect();
    number_duplicates(&mut vertices);
    by_role(&mut vertices, |v, k| v.index = k);
    Ok(Topology { faces: raw, edges: made, vertices: Some(vertices) })
}

/// The middles of a shape's open edges.
pub fn open_middles(shape: &Shape) -> Result<PointCells<()>> {
    let mut out = PointCells::new();
    for e in free_edges(shape)? {
        out.add(e.middle()?, ());
    }
    Ok(out)
}
