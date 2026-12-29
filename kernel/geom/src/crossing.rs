//! Whether the walls of a smooth loft pass through each other. Translated from `loftWallsCross` of src/kernel/replicad.ts.

use crate::vec3::{along, cross, dist, dot, len3, sub, unit_or_zero};
use nuocad_kernel_api::Vec3;

/// How near two points are the same (mm).
const NEAR: f64 = 1e-6;
/// Where the outline is read along the loft, and at how many points a wall is there.
const STATIONS: usize = 33;
pub const POINTS: usize = 9;

/// A wall that is straight at a station: its ends, the unit direction and the length.
type Straight = (Vec3, Vec3, Vec3, f64);

/// How far `p` lies off the line through `a` along the unit direction `d`, as an offset.
fn off(p: Vec3, a: Vec3, d: Vec3) -> Vec3 {
    let w = sub(p, a);
    along(w, d, -dot(w, d))
}

/// A wall's points: a row for each station, along the outline.
pub type Rows = Vec<Vec<Vec3>>;

/// The parameters of a wall's points, row by row, for a wall over these ranges.
pub fn places([u0, u1]: [f64; 2], [v0, v1]: [f64; 2]) -> Vec<[f64; 2]> {
    let v = |k: usize| v0 + ((v1 - v0) * k as f64) / (STATIONS - 1) as f64;
    let u = |i: usize| u0 + ((u1 - u0) * i as f64) / (POINTS - 1) as f64;
    (0..STATIONS).flat_map(|k| (0..POINTS).map(move |i| [u(i), v(k)])).collect()
}

/// Whether the flat walls of a smooth loft pass through each other between its sections (upstream refuse_crossing_walls). The
/// walls are patches of one spline surface, u along the outline and v from the first section to the last, so the outline at
/// `STATIONS` of v is read as each wall's points in order. Two straight walls that cross there away from their ends are two
/// parts of the outline with a point in common, so a loft whose walls stay apart is never found. That misses walls standing
/// side by side, which change places without crossing at a station: a wall that always runs along one line and turns end for
/// end between two stations, with the walls beside it leaving it to the same side, has passed them through each other (to
/// opposite sides it is a step, which may).
pub fn walls_cross(walls: &[Rows]) -> bool {
    let n = walls.len();
    let straight = |row: &Vec<Vec3>| -> Option<Straight> {
        let (a, b) = (row[0], row[POINTS - 1]);
        let long = dist(a, b);
        if long <= NEAR {
            return None;
        }
        let d = unit_or_zero(sub(b, a));
        row.iter().all(|p| len3(off(*p, a, d)) <= NEAR).then_some((a, b, d, long))
    };
    let segments: Vec<Vec<Option<Straight>>> = walls.iter().map(|rows| rows.iter().map(straight).collect()).collect();
    let meet = |(a, _, d, n): Straight, (b, _, e, m): Straight| {
        let x = cross(d, e);
        let apart = dot(x, x);
        if apart <= 1e-18 {
            return false;
        }
        let gap = sub(a, b);
        let (s, t) = (dot(cross(e, gap), x) / apart, dot(cross(d, gap), x) / apart);
        s > NEAR && s < n - NEAR && t > NEAR && t < m - NEAR && dist(along(a, d, s), along(b, e, t)) <= NEAR
    };
    // Every pair for an outline of few walls; for a long one (lettering) those with one wall between them, where they cross
    // first, round the seam too (the last wall but one with the first, the last with the second).
    let long = n > 64;
    for k in 0..STATIONS {
        for i in 0..n {
            for j in i + 2..if long { i + 3 } else { n } {
                if let (Some(a), Some(b)) = (segments[i][k], segments[j % n][k])
                    && meet(a, b)
                {
                    return true;
                }
            }
        }
    }
    let turns_over = |i: usize| -> bool {
        let rows = &walls[i];
        // The first of equals.
        let longest = segments[i].iter().flatten().copied().reduce(|best, s| if s.3 > best.3 { s } else { best });
        let Some((_, _, d, long)) = longest else { return false };
        let flat = 1e-8 * long.max(1.0);
        if !rows.iter().all(|row| row.iter().all(|p| len3(off(*p, row[0], d)) <= flat)) {
            return false;
        }
        let same_side = |k: usize| -> bool {
            let (before, after) = (&walls[(i + n - 1) % n][k], &walls[(i + 1) % n][k]);
            if dist(before[POINTS - 1], rows[k][0]) > NEAR || dist(after[0], rows[k][POINTS - 1]) > NEAR {
                return false;
            }
            let from_end = before.iter().rev().map(|p| off(*p, before[POINTS - 1], d)).find(|w| len3(*w) > NEAR);
            let from_start = after.iter().map(|p| off(*p, after[0], d)).find(|w| len3(*w) > NEAR);
            matches!((from_end, from_start), (Some(p), Some(q)) if dot(p, q) > 0.0)
        };
        let mut last: Option<(usize, bool)> = None;
        for (k, row) in rows.iter().enumerate() {
            let width = dot(sub(row[POINTS - 1], row[0]), d);
            if width.abs() <= NEAR {
                continue;
            }
            let forward = width > 0.0;
            if let Some((before, way)) = last
                && way != forward
                && same_side(before)
                && same_side(k)
            {
                return true;
            }
            last = Some((k, forward));
        }
        false
    };
    (0..n).any(turns_over)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The four walls of a loft whose outline has these corners at a height from 0 to 1.
    fn walls(corners: impl Fn(f64) -> [Vec3; 4]) -> Vec<Rows> {
        let wall = |w: usize| -> Rows {
            let row = |k: usize| {
                let c = corners(k as f64 / (STATIONS - 1) as f64);
                (0..POINTS).map(|i| along(c[w], sub(c[(w + 1) % 4], c[w]), i as f64 / (POINTS - 1) as f64)).collect()
            };
            (0..STATIONS).map(row).collect()
        };
        (0..4).map(wall).collect()
    }

    #[test]
    fn a_narrowing_square_stays_apart_and_one_drawn_through_itself_crosses() {
        let scaled = |s: f64, h: f64| [[-s, -s, h], [s, -s, h], [s, s, h], [-s, s, h]];
        assert!(!walls_cross(&walls(|h| scaled(2.0 - h, h))));
        // Two corners change places on the way up: two opposite sides cross.
        assert!(walls_cross(&walls(|h| [[-1.0, -1.0, h], [1.0, -1.0, h], [1.0 - 2.0 * h, 1.0, h], [2.0 * h - 1.0, 1.0, h]])));
    }

    #[test]
    fn a_wall_is_read_from_corner_to_corner_of_its_ranges() {
        let at = places([1.0, 3.0], [0.0, 8.0]);
        assert_eq!((at.len(), at[0], at[POINTS - 1], at[STATIONS * POINTS - 1]), (STATIONS * POINTS, [1.0, 0.0], [3.0, 0.0], [3.0, 8.0]));
    }
}
