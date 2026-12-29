//! A triangle mesh as a design holds it: every point once, in millimetres, and triangles that face outward by the right
//! hand. Translated from src/mesh/trimesh.ts, whose weld and measures follow solidcraft (crates/kernel-solidcore
//! src/meshbody.rs weld_mesh and src/measure.rs at b01cd9515700, MIT OR Apache-2.0; see ATTRIBUTION.md). How the triangles of
//! a mesh are turned to agree is in the crate `geom-solidcore`.

use crate::js::hypot;
use crate::mesh::edge_defects;
use nuocad_kernel_api::Vec3;
use std::collections::HashMap;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TriMesh {
    pub positions: Vec<f64>,
    pub indices: Vec<u32>,
}

/// An undirected side: the triangles that have it, and which way they run it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Side {
    pub a: u32,
    pub b: u32,
    pub uses: u32,
    /// How many run it from the lower point to the higher.
    pub forward: u32,
    /// The first two of them.
    pub triangles: [Option<u32>; 2],
}

impl TriMesh {
    pub fn triangles(&self) -> &[[u32; 3]] {
        self.indices.as_chunks().0
    }
    pub fn point(&self, v: u32) -> Vec3 {
        let at = 3 * v as usize;
        [self.positions[at], self.positions[at + 1], self.positions[at + 2]]
    }

    /// Whether it encloses a volume: it is closed, and its triangles agree on what is outside.
    pub fn is_closed(&self) -> bool {
        !self.indices.is_empty() && edge_defects(&self.indices) == (0, 0)
    }

    /// Its sides in the order the triangles name them.
    pub fn sides(&self) -> Vec<Side> {
        let mut found: HashMap<(u32, u32), usize> = HashMap::with_capacity(self.indices.len() / 2);
        let mut sides: Vec<Side> = Vec::with_capacity(self.indices.len() / 2);
        for (t, corners) in self.triangles().iter().enumerate() {
            for k in 0..3 {
                let (p, q) = (corners[k], corners[(k + 1) % 3]);
                let (a, b) = (p.min(q), p.max(q));
                let at = *found.entry((a, b)).or_insert_with(|| {
                    sides.push(Side { a, b, uses: 0, forward: 0, triangles: [None; 2] });
                    sides.len() - 1
                });
                let side = &mut sides[at];
                if let Some(free) = side.triangles.get_mut(side.uses as usize) {
                    *free = Some(t as u32);
                }
                side.uses += 1;
                side.forward += u32::from(p == a);
            }
        }
        sides
    }

    /// The volume a closed one encloses, summed over tetrahedra from its first point, which keeps the terms small.
    pub fn signed_volume(&self) -> f64 {
        let o = if self.positions.is_empty() { [0.0; 3] } else { self.point(0) };
        let mut six = 0.0;
        for t in self.triangles() {
            let [a, b, c] = t.map(|v| {
                let p = self.point(v);
                [p[0] - o[0], p[1] - o[1], p[2] - o[2]]
            });
            six += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
        }
        six / 6.0
    }

    pub fn area(&self) -> f64 {
        let mut area = 0.0;
        for t in self.triangles() {
            let n = self.twice_area(*t);
            area += hypot(&n) / 2.0;
        }
        area
    }

    /// The normal of a triangle, as long as twice its area.
    pub fn twice_area(&self, t: [u32; 3]) -> Vec3 {
        let [a, b, c] = t.map(|v| self.point(v));
        let (u, w) = ([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
        [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]
    }
}

/// A mesh of triangles whose points were given more than once: those with equal coordinates become one, a triangle that
/// collapses is dropped, and the points stand in the order they are first used in.
pub fn weld_equal(positions: &[f64], triangles: &[[u32; 3]]) -> TriMesh {
    let mut first: HashMap<[u64; 3], u32> = HashMap::with_capacity(positions.len() / 3);
    let points = positions.as_chunks::<3>().0;
    // Zero has two forms, which are equal.
    let one_of: Vec<u32> = points.iter().enumerate().map(|(v, p)| *first.entry(p.map(|x| (x + 0.0).to_bits())).or_insert(v as u32)).collect();
    let mut out = TriMesh::default();
    let mut renumbered: Vec<Option<u32>> = vec![None; points.len()];
    for t in triangles {
        let [a, b, c] = t.map(|v| one_of[v as usize]);
        if a == b || b == c || c == a {
            continue;
        }
        for v in [a, b, c] {
            let used = *renumbered[v as usize].get_or_insert_with(|| {
                out.positions.extend(points[v as usize]);
                (out.positions.len() / 3 - 1) as u32
            });
            out.indices.push(used);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_points_become_one_and_the_rest_keep_their_order() {
        // A square of two triangles, each with points of its own, one point written with a negative zero, one unused.
        let points = [9.0, 9.0, 9.0, 1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 0.0, -0.0, 1.0, 0.0, 0.0, -0.0, 0.0];
        let m = weld_equal(&points, &[[1, 2, 3], [4, 5, 6], [2, 4, 5]]);
        assert_eq!(m.positions, [1.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0]);
        assert_eq!(m.indices, [0, 1, 2, 1, 3, 2]);
        assert!(!m.is_closed());
        assert_eq!(m.area(), 1.0);
    }

    #[test]
    fn a_side_knows_its_triangles() {
        let m = TriMesh { positions: vec![0.0; 15], indices: vec![0, 1, 2, 1, 0, 3, 0, 1, 4] };
        assert_eq!(m.sides()[0], Side { a: 0, b: 1, uses: 3, forward: 2, triangles: [Some(0), Some(1)] });
        assert_eq!(m.sides().len(), 7);
    }
}
