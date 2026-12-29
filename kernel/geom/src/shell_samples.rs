//! What a shell's cavity must be, worked out from the body (src/kernel/shellSamples.ts): whether there is room for one at
//! all (`has_room`), and the material a shell should have hollowed out and did not (`solid_behind_walls`): points a wall's
//! thickness behind the walls, many enough that a room OCCT left solid holds some. Worked out on triangles, in plain
//! arithmetic: asking OCCT for as many distances takes seconds. What it answers are suspects, which the caller confirms on
//! the shapes themselves.

use crate::js::hypot;
use crate::vec3::{along, cross, dot, length, sub};
use nuocad_kernel_api::Vec3;

/// Three corners, wound so that the normal points out of the solid.
pub type Triangle = [Vec3; 3];
pub type FaceTriangles = Vec<Triangle>;

/// The most points taken on the walls together, about.
const MOST_SAMPLES: f64 = 3000.0;
/// The most suspects answered: each costs the caller some exact distances.
const MOST_SUSPECTS: usize = 400;
/// A direction no face or edge of a drawn part runs along, for the ray that counts crossings.
const RAY: Vec3 = [0.5377, 0.2718, 0.7981];

/// The area of a face's triangles, and what they add to the volume the solid's faces enclose.
pub fn measure_triangles(face: &[Triangle]) -> (f64, f64) {
    let (mut area, mut volume) = (0.0, 0.0);
    for [a, b, c] in face {
        let n = cross(sub(*b, *a), sub(*c, *a));
        area += length(n) / 2.0;
        volume += dot(*a, n) / 6.0;
    }
    (area, volume)
}

/// The square of the distance from a point to a triangle (Ericson, Real-Time Collision Detection, 5.1.5).
fn squared_distance([a, b, c]: &Triangle, p: Vec3) -> f64 {
    let (ab, ac, ap) = (sub(*b, *a), sub(*c, *a), sub(p, *a));
    let to = |v: f64, w: f64| -> f64 {
        let off: Vec3 = std::array::from_fn(|i| ap[i] - v * ab[i] - w * ac[i]);
        dot(off, off)
    };
    let (d1, d2) = (dot(ab, ap), dot(ac, ap));
    if d1 <= 0.0 && d2 <= 0.0 {
        return to(0.0, 0.0);
    }
    let (ab2, ac2, bc) = (dot(ab, ab), dot(ac, ac), dot(ab, ac));
    let (d3, d4) = (d1 - ab2, d2 - bc);
    if d3 >= 0.0 && d4 <= d3 {
        return to(1.0, 0.0);
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return to(d1 / (d1 - d3), 0.0);
    }
    let (d5, d6) = (d1 - bc, d2 - ac2);
    if d6 >= 0.0 && d5 <= d6 {
        return to(0.0, 1.0);
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return to(0.0, d2 / (d2 - d6));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0 {
        let w = (d4 - d3) / (d4 - d3 + (d5 - d6));
        return to(1.0 - w, w);
    }
    let sum = va + vb + vc;
    if sum > 0.0 { to(vb / sum, vc / sum) } else { to(0.0, 0.0).min(to(1.0, 0.0)).min(to(0.0, 1.0)) }
}

/// The least and the greatest coordinates of some triangles.
fn box_of<'a>(triangles: impl IntoIterator<Item = &'a Triangle>) -> (Vec3, Vec3) {
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in triangles.into_iter().flatten() {
        for i in 0..3 {
            low[i] = low[i].min(p[i]);
            high[i] = high[i].max(p[i]);
        }
    }
    (low, high)
}

/// Faces with their boxes, so that most are passed over without a look at their triangles.
struct Faces<'a>(Vec<(&'a [Triangle], Vec3, Vec3)>);

impl<'a> Faces<'a> {
    fn of(faces: impl IntoIterator<Item = &'a FaceTriangles>) -> Self {
        let boxed = |f: &'a FaceTriangles| {
            let (low, high) = box_of(f);
            (f.as_slice(), low, high)
        };
        Self(faces.into_iter().map(boxed).collect())
    }

    /// The square of the distance from a point to a box.
    fn off_box(p: Vec3, low: Vec3, high: Vec3) -> f64 {
        let off: Vec3 = std::array::from_fn(|i| 0.0_f64.max(low[i] - p[i]).max(p[i] - high[i]));
        dot(off, off)
    }

    /// Whether some triangle lies nearer to the point than `reach`.
    fn within(&self, p: Vec3, reach: f64) -> bool {
        let most = reach * reach;
        self.0.iter().any(|(f, low, high)| Self::off_box(p, *low, *high) < most && f.iter().any(|t| squared_distance(t, p) < most))
    }

    /// How far the point lies from the nearest triangle.
    fn distance(&self, p: Vec3) -> f64 {
        let mut near: Vec<(&[Triangle], f64)> = self.0.iter().map(|(f, low, high)| (*f, Self::off_box(p, *low, *high))).collect();
        near.sort_by(|a, b| a.1.total_cmp(&b.1));
        let mut least = f64::INFINITY;
        for (f, d) in near {
            if d >= least {
                break;
            }
            least = f.iter().fold(least, |m, t| m.min(squared_distance(t, p)));
        }
        least.sqrt()
    }

    /// Whether the point lies inside the solid the faces close: a ray from it crosses them an odd number of times.
    fn holds(&self, p: Vec3) -> bool {
        let mut crossings = 0;
        for (f, _, high) in &self.0 {
            if (0..3).any(|i| p[i] > high[i]) {
                continue; // the ray only climbs
            }
            for [a, b, c] in *f {
                let (e1, e2) = (sub(*b, *a), sub(*c, *a));
                let h = cross(RAY, e2);
                let det = dot(e1, h);
                if det == 0.0 {
                    continue;
                }
                let s = sub(p, *a);
                let u = dot(s, h) / det;
                if !(0.0..=1.0).contains(&u) {
                    continue;
                }
                let q = cross(s, e1);
                let v = dot(RAY, q) / det;
                if v < 0.0 || u + v > 1.0 {
                    continue;
                }
                if dot(e2, q) / det > 0.0 {
                    crossings += 1;
                }
            }
        }
        crossings % 2 == 1
    }
}

/// Points spread evenly over some of a body's faces, each with the normal there: half a thickness apart, or as near as the
/// budget goes on a large body.
fn spread_over(body: &[FaceTriangles], walls: &[usize], t: f64) -> Vec<(Vec3, Vec3)> {
    let mut triangles = Vec::new();
    for [a, b, c] in walls.iter().flat_map(|k| &body[*k]) {
        let (ab, ac) = (sub(*b, *a), sub(*c, *a));
        let n = cross(ab, ac);
        let twice = length(n);
        if twice > 0.0 {
            triangles.push((*a, ab, ac, n.map(|x| x / twice), twice / 2.0));
        }
    }
    let area = triangles.iter().fold(0.0, |s, x| s + x.4);
    let each = ((t * t) / 4.0).max(area / MOST_SAMPLES);
    let (mut out, mut owed, mut n) = (Vec::new(), 0.5, 0.0);
    for (a, ab, ac, normal, own) in triangles {
        owed += own / each;
        while owed >= 1.0 {
            // The R2 sequence (Roberts, 2018), folded into the triangle: even without a grid's lines, and the same every run.
            n += 1.0;
            let (mut u, mut v) = ((0.5 + n * 0.7548776662466927) % 1.0, (0.5 + n * 0.5698402909980532) % 1.0);
            if u + v > 1.0 {
                (u, v) = (1.0 - u, 1.0 - v);
            }
            out.push((std::array::from_fn(|i| a[i] + u * ab[i] + v * ac[i]), normal));
            owed -= 1.0;
        }
    }
    out
}

/// Which side of the body its walls grow to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Inward,
    Outward,
}

impl Side {
    pub fn sign(self) -> f64 {
        if self == Side::Inward { -1.0 } else { 1.0 }
    }
}

/// Points deeper behind the walls than `t` that the shell still holds: `more` than `t` behind points spread over the walls
/// by area, to the side the walls grow, nowhere nearer to a wall than `t` and half of `more`, and inside the shell.
pub fn solid_behind_walls(body: &[FaceTriangles], walls: &[usize], shell: &[FaceTriangles], side: Side, t: f64, more: f64) -> Vec<Vec3> {
    let (whole, wall_faces, made) = (Faces::of(body), Faces::of(walls.iter().map(|k| &body[*k])), Faces::of(shell));
    let out: Vec<Vec3> = spread_over(body, walls, t)
        .into_iter()
        .map(|(at, normal)| along(at, normal, side.sign() * (t + more)))
        .filter(|q| !wall_faces.within(*q, t + more / 2.0) && made.holds(*q) && whole.holds(*q) == (side == Side::Inward))
        .collect();
    // Spread over the walls, not the first of them.
    let every = out.len().div_ceil(MOST_SUSPECTS).max(1);
    out.into_iter().step_by(every).collect()
}

/// The most cells `has_room` cuts a box into, and the most points it has the caller measure.
const MOST_CELLS: usize = 10000;
const MOST_MEASURED: usize = 200;

/// A part of the body's box.
#[derive(Clone, Copy)]
struct Cell {
    at: Vec3,
    half: Vec3,
    depth: f64,
    inside: bool,
    reach: f64,
}

/// Whether walls of `t` leave a cavity inside the solid: a point deeper than `t` behind all of `walls`, which `measured`
/// confirms on the shapes themselves, as the triangles lie up to `off` from them. True is certain. False may miss a cavity
/// thinner than `step`, or one so small beside the body that neither search comes upon it.
pub fn has_room<E>(body: &[FaceTriangles], walls: &[usize], t: f64, step: f64, off: f64, mut measured: impl FnMut(Vec3) -> Result<bool, E>) -> Result<bool, E> {
    let (whole, wall_faces) = (Faces::of(body), Faces::of(walls.iter().map(|k| &body[*k])));
    // A cavity's skin lies `t` behind the walls, and a flat one is all skin: look right behind it first.
    let behind: Vec<Vec3> = spread_over(body, walls, t)
        .into_iter()
        .map(|(at, normal)| along(at, normal, -t - step))
        .filter(|q| !wall_faces.within(*q, t - off) && whole.holds(*q))
        .collect();
    let every = (2 * behind.len()).div_ceil(MOST_MEASURED).max(1);
    for q in behind.into_iter().step_by(every) {
        if measured(q)? {
            return Ok(true);
        }
    }
    // Then anywhere: the box in cells, the one that may reach deepest halved first, until none can reach `t`.
    let (low, high) = box_of(body.iter().flatten());
    let search = |cells: &mut Heap, at: Vec3, half: Vec3| {
        let (r, inside) = (hypot(&half), whole.holds(at));
        if !inside && !whole.within(at, r) {
            return;
        }
        let depth = wall_faces.distance(at);
        if depth + r >= t - off {
            cells.push(Cell { at, half, depth, inside, reach: depth + r });
        }
    };
    let mut cells = Heap::default();
    search(&mut cells, std::array::from_fn(|i| (low[i] + high[i]) / 2.0), std::array::from_fn(|i| (high[i] - low[i]) / 2.0));
    let mut asked = 0;
    for _ in 0..MOST_CELLS {
        let Some(cell) = cells.pop() else { return Ok(false) };
        if cell.inside && cell.depth >= t - off {
            asked += 1;
            if asked <= MOST_MEASURED / 2 && measured(cell.at)? {
                return Ok(true);
            }
        }
        let axis = (1..3).fold(0, |a, i| if cell.half[i] > cell.half[a] { i } else { a });
        let mut half = cell.half;
        half[axis] /= 2.0;
        for s in [-1.0, 1.0] {
            let mut at = cell.at;
            at[axis] += s * half[axis];
            search(&mut cells, at, half);
        }
    }
    Ok(false)
}

/// The cells still to look at, the one that reaches deepest first. Of two alike the one the TypeScript takes, whose heap
/// this is: which cells are measured hangs on it.
#[derive(Default)]
struct Heap(Vec<Cell>);

impl Heap {
    fn push(&mut self, x: Cell) {
        let a = &mut self.0;
        a.push(x);
        let mut i = a.len() - 1;
        while i > 0 && a[(i - 1) / 2].reach < x.reach {
            a[i] = a[(i - 1) / 2];
            i = (i - 1) / 2;
        }
        a[i] = x;
    }

    fn pop(&mut self) -> Option<Cell> {
        let a = &mut self.0;
        let x = a.pop()?;
        let Some(top) = a.first().copied() else { return Some(x) };
        let (mut i, mut c) = (0, 1);
        while c < a.len() {
            if c + 1 < a.len() && a[c + 1].reach > a[c].reach {
                c += 1;
            }
            if a[c].reach <= x.reach {
                break;
            }
            a[i] = a[c];
            (i, c) = (c, 2 * c + 1);
        }
        a[i] = x;
        Some(top)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::convert::Infallible;

    /// The six sides of a box, in the order −X, +X, −Y, +Y, −Z, +Z, wound out of it.
    fn cuboid(low: Vec3, high: Vec3) -> Vec<FaceTriangles> {
        let at = |x: usize, y: usize, z: usize| [[low, high][x][0], [low, high][y][1], [low, high][z][2]];
        let quad = |[a, b, c, d]: [Vec3; 4]| vec![[a, b, c], [a, c, d]];
        vec![
            quad([at(0, 0, 0), at(0, 0, 1), at(0, 1, 1), at(0, 1, 0)]),
            quad([at(1, 0, 0), at(1, 1, 0), at(1, 1, 1), at(1, 0, 1)]),
            quad([at(0, 0, 0), at(1, 0, 0), at(1, 0, 1), at(0, 0, 1)]),
            quad([at(0, 1, 0), at(0, 1, 1), at(1, 1, 1), at(1, 1, 0)]),
            quad([at(0, 0, 0), at(0, 1, 0), at(1, 1, 0), at(1, 0, 0)]),
            quad([at(0, 0, 1), at(1, 0, 1), at(1, 1, 1), at(0, 1, 1)]),
        ]
    }

    fn turned(faces: Vec<FaceTriangles>) -> Vec<FaceTriangles> {
        faces.into_iter().map(|f| f.into_iter().map(|[a, b, c]| [a, c, b]).collect()).collect()
    }

    const OPEN_TOP: [usize; 5] = [0, 1, 2, 3, 4];

    #[test]
    fn measures_a_box() {
        let sums = cuboid([1.0, 2.0, 3.0], [11.0, 22.0, 33.0]).iter().map(|f| measure_triangles(f)).fold((0.0, 0.0), |s, x| (s.0 + x.0, s.1 + x.1));
        assert_eq!(sums.0, 2200.0);
        assert!((sums.1 - 6000.0).abs() < 1e-9);
    }

    #[test]
    fn distances_to_a_triangle_are_those_to_its_corners_sides_and_inside() {
        let t = [[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [0.0, 4.0, 0.0]];
        for (p, d) in [
            ([-3.0, -4.0, 0.0], 25.0),
            ([7.0, 0.0, 4.0], 25.0),
            ([0.0, 9.0, 0.0], 25.0),
            ([2.0, -3.0, 0.0], 9.0),
            ([-2.0, 2.0, 0.0], 4.0),
            ([4.0, 4.0, 0.0], 8.0),
            ([1.0, 1.0, 5.0], 25.0),
        ] {
            assert!((squared_distance(&t, p) - d).abs() < 1e-12, "{p:?}");
        }
    }

    #[test]
    fn a_shell_left_solid_holds_points_behind_its_walls_and_a_hollow_one_none() {
        let body = cuboid([0.0; 3], [20.0, 20.0, 10.0]);
        let suspects = solid_behind_walls(&body, &OPEN_TOP, &body, Side::Inward, 2.0, 0.1);
        assert!(!suspects.is_empty() && suspects.len() <= MOST_SUSPECTS);
        assert!(suspects.iter().all(|q| (2.0..=18.0).contains(&q[0]) && (2.0..=18.0).contains(&q[1]) && q[2] >= 2.0));
        let hollow: Vec<FaceTriangles> = body.iter().cloned().chain(turned(cuboid([2.0, 2.0, 2.0], [18.0, 18.0, 9.0]))).collect();
        assert!(solid_behind_walls(&body, &[0, 1, 2, 3, 4, 5], &hollow, Side::Inward, 2.0, 0.1).iter().all(|q| q[2] > 7.9));
    }

    #[test]
    fn there_is_room_until_the_walls_meet() {
        let body = cuboid([0.0; 3], [20.0, 20.0, 10.0]);
        let all = [0, 1, 2, 3, 4, 5];
        // Exact here: the triangles of a box are the box.
        let deep = |t: f64| move |q: Vec3| Ok::<bool, Infallible>((0..3).all(|i| q[i] > t && q[i] < [20.0, 20.0, 10.0][i] - t));
        assert_eq!(has_room(&body, &all, 4.9, 1e-3, 1e-3, deep(4.9)), Ok(true));
        assert_eq!(has_room(&body, &all, 5.1, 1e-3, 1e-3, deep(5.1)), Ok(false));
        assert_eq!(has_room(&body, &all, 1.0, 1e-3, 1e-3, |_| Err("stopped")), Err("stopped"));
    }

    #[test]
    fn the_heap_gives_the_greatest_first() {
        let mut heap = Heap::default();
        for reach in [3.0, 9.0, 1.0, 9.0, 4.0, 7.0, 2.0] {
            heap.push(Cell { at: [0.0; 3], half: [0.0; 3], depth: 0.0, inside: false, reach });
        }
        let got: Vec<f64> = std::iter::from_fn(|| heap.pop()).map(|c| c.reach).collect();
        assert_eq!(got, [9.0, 9.0, 7.0, 4.0, 3.0, 2.0, 1.0]);
    }
}
