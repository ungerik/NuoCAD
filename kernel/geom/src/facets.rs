//! The flat faces of a closed mesh: neighbouring triangles that lie in one plane, within a tolerance, joined into one face
//! with its boundary loops. Translated from src/mesh/facets.ts, which does what solidcraft's standard conversion of a mesh
//! does (crates/kernel-api/src/mesh_fit.rs at b01cd9515700, MIT OR Apache-2.0; see ATTRIBUTION.md).
//!
//! A face grows from its first triangle across sides shared by exactly two triangles while every corner of the next one
//! lies within the tolerance of the first triangle's plane, so a gently curved surface does not creep into one face.

use crate::js::hypot;
use crate::trimesh::TriMesh;
use crate::vec3::sub;
use nuocad_kernel_api::Vec3;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, PartialEq)]
pub struct Facet {
    /// A point of the plane, the face's area-weighted centre, and the plane's outward normal.
    pub origin: Vec3,
    pub normal: Vec3,
    /// The outer loop first, then the holes: closed lists of corners, the outer counter-clockwise seen from outside, a hole
    /// clockwise.
    pub loops: Vec<Vec<Vec3>>,
}

pub fn planar_facets(mesh: &TriMesh, tolerance: f64) -> Vec<Facet> {
    let triangles = mesh.triangles();
    let neighbours = Neighbours::of(triangles);
    let normals: Vec<Option<Vec3>> = triangles
        .iter()
        .map(|t| {
            let n = mesh.twice_area(*t);
            let length = hypot(&n);
            (length > 0.0).then(|| n.map(|x| x / length))
        })
        .collect();
    let mut region_of: Vec<Option<usize>> = vec![None; triangles.len()];
    let mut regions: Vec<Vec<usize>> = Vec::new();
    // A triangle of no area has no normal to start a plane with: it comes last, and joins a neighbouring face whose plane
    // holds its corners.
    let (sound, flat): (Vec<usize>, Vec<usize>) = (0..triangles.len()).partition(|t| normals[*t].is_some());
    for seed in sound.into_iter().chain(flat) {
        if region_of[seed].is_some() {
            continue;
        }
        let r = regions.len();
        let mut members = vec![seed];
        region_of[seed] = Some(r);
        let normal = normals[seed].unwrap_or([0.0; 3]);
        let at = mesh.point(triangles[seed][0]);
        let off = |v: u32| {
            let p = mesh.point(v);
            (normal[0] * (p[0] - at[0]) + normal[1] * (p[1] - at[1]) + normal[2] * (p[2] - at[2])).abs()
        };
        let mut i = 0;
        while i < members.len() {
            let t = members[i];
            i += 1;
            for k in 0..3 {
                let Some(u) = neighbours.across(triangles[t], k).filter(|u| region_of[*u].is_none()) else { continue };
                if normals[u].is_some_and(|n| n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2] <= 0.0) {
                    continue;
                }
                if triangles[u].iter().any(|v| off(*v) > tolerance) {
                    continue;
                }
                region_of[u] = Some(r);
                members.push(u);
            }
        }
        regions.push(members);
    }
    // The faces that meet at each point: one of two faces on a straight run may be dropped from both loops.
    let mut faces_at: Vec<HashSet<usize>> = vec![HashSet::new(); mesh.positions.len() / 3];
    for (t, r) in triangles.iter().zip(&region_of) {
        for v in t {
            faces_at[*v as usize].extend(*r);
        }
    }
    let facet = |(r, members): (usize, &Vec<usize>)| {
        let (mut sum, mut centre, mut area) = ([0.0; 3], [0.0; 3], 0.0);
        for t in members {
            let [a, b, c] = triangles[*t].map(|v| mesh.point(v));
            let n = mesh.twice_area(triangles[*t]).map(|x| x / 2.0);
            let s = hypot(&n);
            area += s;
            for k in 0..3 {
                sum[k] += n[k];
                centre[k] += (s * (a[k] + b[k] + c[k])) / 3.0;
            }
        }
        let length = hypot(&sum);
        let normal = if length > 0.0 { sum.map(|x| x / length) } else { sum };
        let origin = if area > 0.0 { centre.map(|x| x / area) } else { mesh.point(triangles[members[0]][0]) };
        let outside = |t: usize, k: usize| neighbours.across(triangles[t], k).is_none_or(|u| region_of[u] != Some(r));
        let sides = members.iter().flat_map(|t| (0..3).filter(|k| outside(*t, *k)).map(|k| (triangles[*t][k], triangles[*t][(k + 1) % 3])));
        let mut loops: Vec<Vec<Vec3>> = rings(sides).iter().map(|ring| simplified(ring, mesh, &faces_at)).collect();
        // The outer loop has the largest area round the normal.
        let mut outer = (0, f64::NEG_INFINITY);
        for (k, l) in loops.iter().enumerate() {
            let own = loop_area(l, normal);
            if own > outer.1 {
                outer = (k, own);
            }
        }
        if !loops.is_empty() {
            loops[..=outer.0].rotate_right(1);
        }
        Facet { origin, normal, loops }
    };
    regions.iter().enumerate().map(facet).collect()
}

/// By each directed side the triangle that runs it: in a closed mesh the neighbour runs its reverse.
struct Neighbours(HashMap<(u32, u32), usize>);

impl Neighbours {
    fn of(triangles: &[[u32; 3]]) -> Self {
        Self(triangles.iter().enumerate().flat_map(|(t, c)| (0..3).map(move |k| ((c[k], c[(k + 1) % 3]), t))).collect())
    }
    /// The one beyond side `k` of a triangle.
    fn across(&self, t: [u32; 3], k: usize) -> Option<usize> {
        self.0.get(&(t[(k + 1) % 3], t[k])).copied()
    }
}

/// Directed sides chained head to tail. Where several leave a point, the last one is taken first.
fn rings(sides: impl Iterator<Item = (u32, u32)>) -> Vec<Vec<u32>> {
    // By where they start, in the order the starts come up.
    let mut starts: Vec<(u32, Vec<u32>)> = Vec::new();
    let mut place: HashMap<u32, usize> = HashMap::new();
    for (a, b) in sides {
        let at = *place.entry(a).or_insert_with(|| {
            starts.push((a, Vec::new()));
            starts.len() - 1
        });
        starts[at].1.push(b);
    }
    let mut out = Vec::new();
    for first in 0..starts.len() {
        while !starts[first].1.is_empty() {
            let start = starts[first].0;
            let mut ring = Vec::new();
            let mut v = start;
            while let Some(next) = place.get(&v).and_then(|at| starts[*at].1.pop()) {
                ring.push(v);
                v = next;
                if v == start {
                    break;
                }
            }
            out.push(ring);
        }
    }
    out
}

/// The corners of a loop without those on a straight run between the same two faces, which both faces drop alike: their
/// shared edges still match when they are sewn.
fn simplified(ring: &[u32], mesh: &TriMesh, faces_at: &[HashSet<usize>]) -> Vec<Vec3> {
    let n = ring.len();
    let turns = |i: usize| {
        if faces_at[ring[i] as usize].len() > 2 {
            return true;
        }
        let [a, b, c] = [ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n]].map(|v| mesh.point(v));
        let (u, w) = (sub(b, a), sub(c, b));
        let sine = hypot(&[u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]);
        let onward = u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
        !(onward > 0.0 && sine <= 1e-9 * hypot(&u) * hypot(&w))
    };
    let keep: Vec<u32> = (0..n).filter(|i| turns(*i)).map(|i| ring[i]).collect();
    if keep.len() >= 3 { &keep } else { ring }.iter().map(|v| mesh.point(*v)).collect()
}

fn loop_area(points: &[Vec3], normal: Vec3) -> f64 {
    let (mut x, mut y, mut z) = (0.0, 0.0, 0.0);
    for (i, a) in points.iter().enumerate() {
        let b = points[(i + 1) % points.len()];
        x += (a[1] - b[1]) * (a[2] + b[2]);
        y += (a[2] - b[2]) * (a[0] + b[0]);
        z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    (x * normal[0] + y * normal[1] + z * normal[2]) / 2.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sides_are_chained_into_rings() {
        // Two triangles that touch at point 1: the ring that starts there takes the last side first.
        assert_eq!(rings([(1, 2), (2, 3), (3, 1), (1, 4), (4, 5), (5, 1)].into_iter()), [vec![1, 4, 5], vec![1, 2, 3]]);
        assert_eq!(rings([(7, 8), (8, 9)].into_iter()), [vec![7, 8]], "one that does not close ends where nothing leaves");
    }
}
