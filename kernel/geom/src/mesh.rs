//! Triangle meshes: points joined that lie together, and the edges that keep a mesh from being closed.

use nuocad_kernel_api::FaceRange;
use std::collections::HashMap;

/// The gap within which two points of a tessellation made at `tolerance` are one: a thousandth of it, and no less than
/// four steps of a 32-bit number at the largest coordinate.
pub fn weld_gap(positions: &[f32], tolerance: f64) -> f64 {
    let largest = positions.iter().fold(0.0_f64, |m, x| m.max(f64::from(*x).abs()));
    (tolerance * 1e-3).max(largest * 2.0_f64.powi(-21))
}

pub struct Welded {
    pub positions: Vec<f32>,
    pub indices: Vec<u32>,
    pub faces: Vec<FaceRange>,
}

/// One point per cluster of points closer than `gap` on every axis. A triangle that collapses is dropped, and the ranges
/// of the faces shrink with it.
pub fn weld_within(positions: &[f32], indices: &[u32], faces: &[FaceRange], gap: f64) -> Welded {
    let (points, vertex_of) = weld_points(positions, gap);
    let mut out = Vec::with_capacity(indices.len());
    // Per triangle, how many indices were kept before it.
    let mut kept_before = Vec::with_capacity(indices.len() / 3 + 1);
    kept_before.push(0);
    for t in indices.as_chunks::<3>().0 {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| vertex_of[i as usize]);
        if a != b && b != c && c != a {
            out.extend([a, b, c]);
        }
        kept_before.push(out.len() as u32);
    }
    let faces = faces
        .iter()
        .map(|f| {
            let start = kept_before[(f.start / 3) as usize];
            FaceRange { start, count: kept_before[((f.start + f.count) / 3) as usize] - start, center: f.center }
        })
        .collect();
    Welded { positions: points, indices: out, faces }
}

/// Cells are this many gaps wide, so a point looks into a neighbour cell only a quarter of the time.
const CELLS_PER_GAP: f64 = 8.0;

fn weld_points(positions: &[f32], gap: f64) -> (Vec<f32>, Vec<u32>) {
    let mut welded: Vec<[f64; 3]> = Vec::new();
    let mut vertex_of = Vec::with_capacity(positions.len() / 3);
    let size = gap * CELLS_PER_GAP;
    // Points per cell, looked up from the latest.
    let mut cells: HashMap<[i64; 3], Vec<u32>> = HashMap::new();
    let find = |cells: &HashMap<[i64; 3], Vec<u32>>, welded: &[[f64; 3]], p: &[f64; 3], c: [i64; 3]| {
        cells.get(&c).and_then(|list| list.iter().rev().copied().find(|w| (0..3).all(|k| (welded[*w as usize][k] - p[k]).abs() <= gap)))
    };
    for point in positions.as_chunks::<3>().0 {
        let p = [point[0], point[1], point[2]].map(f64::from);
        let c = p.map(|x| (x / size).floor() as i64);
        let side: [i64; 3] = std::array::from_fn(|k| {
            let into = p[k] - c[k] as f64 * size;
            if into <= gap {
                -1
            } else if into >= size - gap {
                1
            } else {
                0
            }
        });
        let mut found = find(&cells, &welded, &p, c);
        for i in 1..8 {
            if found.is_some() {
                break;
            }
            // Which axes to step along; one that needs no look is not stepped.
            let step: [i64; 3] = std::array::from_fn(|k| if i & (1 << k) != 0 { side[k] } else { 0 });
            if (0..3).any(|k| i & (1 << k) != 0 && side[k] == 0) {
                continue;
            }
            found = find(&cells, &welded, &p, std::array::from_fn(|k| c[k] + step[k]));
        }
        vertex_of.push(found.unwrap_or_else(|| {
            let w = welded.len() as u32;
            welded.push(p);
            cells.entry(c).or_default().push(w);
            w
        }));
    }
    (welded.iter().flatten().map(|x| *x as f32).collect(), vertex_of)
}

/// How many edges no triangle runs the other way (`open`), and how many two triangles run the same way (`over_shared`).
/// The mesh is closed, every triangle facing the same side, when both are 0.
pub fn edge_defects(indices: &[u32]) -> (u32, u32) {
    let mut runs: HashMap<(u32, u32), u32> = HashMap::with_capacity(indices.len());
    for t in indices.as_chunks::<3>().0 {
        for edge in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *runs.entry(edge).or_default() += 1;
        }
    }
    let open = runs.keys().filter(|(a, b)| !runs.contains_key(&(*b, *a))).count();
    (open as u32, runs.values().filter(|n| **n > 1).count() as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tetrahedron, each face with points of its own.
    fn tetrahedron(shift: f32) -> (Vec<f32>, Vec<u32>, Vec<FaceRange>) {
        let p = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let faces = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
        let points = faces.iter().enumerate().flat_map(|(f, t)| t.iter().flat_map(move |i: &usize| p[*i].map(|x| x + shift * f as f32))).collect();
        let ranges = (0..4).map(|f| FaceRange { start: 3 * f, count: 3, center: [0.0; 3] }).collect();
        (points, (0..12).collect(), ranges)
    }

    #[test]
    fn faces_that_meet_make_a_closed_mesh() {
        let (points, indices, faces) = tetrahedron(1e-6);
        let m = weld_within(&points, &indices, &faces, 1e-5);
        assert_eq!(m.positions.len(), 12);
        assert_eq!(edge_defects(&m.indices), (0, 0));
        assert_eq!(m.faces[3], FaceRange { start: 9, count: 3, center: [0.0; 3] });
        assert_eq!(edge_defects(&m.indices[3..]), (3, 0));
    }

    #[test]
    fn points_join_across_the_border_of_a_cell() {
        // At negative coordinates too, where a cell's number is rounded down.
        for sign in [1.0_f32, -1.0] {
            let gap = weld_gap(&[1000.0 * sign, 0.0, 0.0], 0.01);
            assert_eq!(gap, 1000.0 * 2.0_f64.powi(-21));
            let border = f64::from(sign) * gap * CELLS_PER_GAP * 5.0;
            // Two points a little under a gap apart on the two sides of the border, and one two gaps off.
            let (below, above, apart) = (border - 0.45 * gap, border + 0.45 * gap, border + 2.45 * gap);
            for order in [[below, above, apart], [above, below, apart]] {
                let points: Vec<f32> = order.iter().flat_map(|x| [*x as f32, 0.0, 0.0]).collect();
                let cell = |i: usize| (f64::from(points[3 * i]) / (gap * CELLS_PER_GAP)).floor();
                assert_ne!(cell(0), cell(1));
                let (_, vertex_of) = weld_points(&points, gap);
                assert_eq!(vertex_of, [0, 0, 1]);
            }
        }
    }

    #[test]
    fn a_triangle_that_collapses_is_dropped() {
        let points = [0.0, 0.0, 0.0, 1e-7, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 0.0];
        let faces = [FaceRange { start: 0, count: 3, center: [0.0; 3] }, FaceRange { start: 3, count: 3, center: [0.0; 3] }];
        let m = weld_within(&points, &[0, 1, 2, 0, 3, 2], &faces, 1e-5);
        assert_eq!((m.indices.len(), m.faces[0].count, m.faces[1].start), (3, 0, 0));
    }
}
