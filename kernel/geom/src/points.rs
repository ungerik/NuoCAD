//! Points with a value each, found again by place (`PointCells` and `facesByPoint` of src/kernel/replicad.ts).

use crate::vec3::dist;
use nuocad_kernel_api::Vec3;
use std::collections::HashMap;

/// How near two points count as one (mm).
pub const EPS: f64 = 1e-6;
/// A distance that a check may go by. OCCT finds no nearest points now and then, which its binding tells as an infinite
/// distance; taken for one, it would read as clear of everything.
pub fn told(distance: f64) -> Option<f64> {
    distance.is_finite().then_some(distance)
}

/// Much wider than EPS, so a point is nearly always looked up in one cell.
const SIZE: f64 = 1e-2;

#[derive(Default)]
pub struct PointCells<T> {
    cells: HashMap<[i64; 3], Vec<(Vec3, T, usize)>>,
    count: usize,
}

fn cell(x: f64) -> i64 {
    (x / SIZE).floor() as i64
}

impl<T: Copy> PointCells<T> {
    pub fn new() -> Self {
        Self { cells: HashMap::new(), count: 0 }
    }

    pub fn add(&mut self, point: Vec3, value: T) {
        self.cells.entry(point.map(cell)).or_default().push((point, value, self.count));
        self.count += 1;
    }

    /// The values of the points within EPS of `point`, in the order they were added.
    pub fn at(&self, point: Vec3) -> Vec<T> {
        let near = point.map(|v| (cell(v - EPS), cell(v + EPS)));
        let mut found: Vec<(usize, T)> = Vec::new();
        for x in near[0].0..=near[0].1 {
            for y in near[1].0..=near[1].1 {
                for z in near[2].0..=near[2].1 {
                    for (at, value, order) in self.cells.get(&[x, y, z]).into_iter().flatten() {
                        if dist(*at, point) < EPS {
                            found.push((*order, *value));
                        }
                    }
                }
            }
        }
        found.sort_by_key(|(order, _)| *order);
        found.into_iter().map(|(_, value)| value).collect()
    }
}

/// Which faces have one of their points at a place, in the order of the faces.
pub struct FacesByPoint(PointCells<usize>);

impl FacesByPoint {
    pub fn new<'a>(points: impl IntoIterator<Item = (usize, Vec3)> + 'a) -> Self {
        let mut cells = PointCells::new();
        for (face, p) in points {
            cells.add(p, face);
        }
        Self(cells)
    }

    pub fn at(&self, p: Vec3) -> Vec<usize> {
        let mut out: Vec<usize> = Vec::new();
        for face in self.0.at(p) {
            if !out.contains(&face) {
                out.push(face);
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_distance_the_kernel_did_not_find_is_none_to_go_by() {
        assert_eq!(told(f64::INFINITY), None);
        assert_eq!(told(f64::NAN), None);
        assert_eq!(told(0.0), Some(0.0));
    }
}
