//! Closed polygons as lists of points, the last joined to the first (src/geom/polygon.ts).

use nuocad_kernel_api::Vec2;

/// Whether `p` lies in the polygon (even-odd rule).
pub fn inside_polygon(p: Vec2, polygon: &[Vec2]) -> bool {
    let mut hit = false;
    for (i, a) in polygon.iter().enumerate() {
        let b = polygon[(i + polygon.len() - 1) % polygon.len()];
        if (a[1] > p[1]) != (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0] {
            hit = !hit;
        }
    }
    hit
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_corner_an_l_leaves_out_is_outside() {
        let l = [[0.0, 0.0], [4.0, 0.0], [4.0, 1.0], [1.0, 1.0], [1.0, 4.0], [0.0, 4.0]];
        assert!(inside_polygon([0.5, 3.0], &l) && inside_polygon([3.0, 0.5], &l));
        assert!(!inside_polygon([3.0, 3.0], &l) && !inside_polygon([-1.0, 0.5], &l));
    }
}
