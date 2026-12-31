//! Whether a boolean's result is the solid the operation names. OCCT can answer a valid, closed solid that is a wrong
//! one, with no error: two profiles twisted about one axis in opposite hands meet along edges that lie on each other,
//! and the walls of a bar and of the same bar twisted by a fraction of a degree nearly do. There (measured 2026-12-23)
//! an intersection came back empty and a cut left the target whole. The volume alone can't tell: a cut may leave
//! anything from nothing to all of its target.
//!
//! So the bodies are looked through along lines spread evenly over them: on each line the result has to be solid just
//! where the operands say. Pure arithmetic on triangles, which lie a little off the bodies and now and then have a
//! fault: a stretch where they disagree is a doubt, for the caller to settle on the bodies themselves.

use crate::js::hypot;
use crate::vec3::{cross, dot, unit};
use nuocad_kernel_api::Vec3;
use std::collections::HashMap;

/// What the boolean was.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Joined {
    Fuse,
    Cut,
    Common,
}

/// A closed solid's triangles: points as x, y, z after each other, and three of their numbers a triangle.
#[derive(Clone, Debug, Default)]
pub struct Triangles {
    pub points: Vec<f32>,
    pub corners: Vec<u32>,
}

impl Triangles {
    fn point(&self, k: usize) -> Vec3 {
        std::array::from_fn(|i| f64::from(self.points[3 * k + i]))
    }
    fn each(&self) -> impl Iterator<Item = [usize; 3]> {
        self.corners.as_chunks::<3>().0.iter().map(|t| t.map(|i| i as usize))
    }
}

/// The lines the bodies are looked through along.
const LINES: usize = 900;
/// The share of the box over all bodies below which a body needs lines of its own.
const SMALL: f64 = 0.1;

/// Along no axis and in no plane a design is likely to have a wall in.
fn way() -> Vec3 {
    unit([0.3713, 0.5897, 0.7172])
}

/// Where a line goes through a solid's wall, and whether into it or out of it.
#[derive(Clone, Copy)]
struct Crossing {
    h: f64,
    into: bool,
}

/// The directions a body is looked at along: across the lines by `u` and `v`, and along them.
struct View {
    u: Vec3,
    v: Vec3,
    way: Vec3,
}

/// The box round some bodies as the lines see them.
#[derive(Clone, Copy)]
struct Bounds {
    a: [f64; 2],
    b: [f64; 2],
    h: [f64; 2],
}

impl Bounds {
    fn of(bodies: &[&Triangles], view: &View) -> Self {
        const NONE: [f64; 2] = [f64::INFINITY, f64::NEG_INFINITY];
        let mut out = Self { a: NONE, b: NONE, h: NONE };
        for m in bodies {
            for k in 0..m.points.len() / 3 {
                let p = m.point(k);
                for (range, along) in [(&mut out.a, view.u), (&mut out.b, view.v), (&mut out.h, view.way)] {
                    let x = dot(p, along);
                    *range = [range[0].min(x), range[1].max(x)];
                }
            }
        }
        out
    }
    fn across(&self) -> f64 {
        (self.a[1] - self.a[0]).max(0.0) * (self.b[1] - self.b[0]).max(0.0)
    }
}

type Line = [f64; 2];

/// Where line after line goes through a solid's walls, in order, or none for a line that met an edge so closely that its
/// crossings don't pair up.
fn crossings(m: &Triangles, view: &View, lines: &[Line], cell: f64) -> Vec<Option<Vec<Crossing>>> {
    let seen: Vec<Vec3> = (0..m.points.len() / 3).map(|i| m.point(i)).map(|p| [dot(p, view.u), dot(p, view.v), dot(p, view.way)]).collect();
    let of = |x: f64| (x / cell).floor();
    let mut grid: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
    let (mut gx, mut gy) = ([f64::INFINITY, f64::NEG_INFINITY], [f64::INFINITY, f64::NEG_INFINITY]);
    for (k, [x, y]) in lines.iter().enumerate() {
        let (i, j) = (of(*x), of(*y));
        gx = [gx[0].min(i), gx[1].max(i)];
        gy = [gy[0].min(j), gy[1].max(j)];
        grid.entry((i as i64, j as i64)).or_default().push(k);
    }
    let mut hits: Vec<Vec<Crossing>> = vec![Vec::new(); lines.len()];
    for t in m.each() {
        let [i, j, k] = t.map(|c| seen[c]);
        let area = (j[0] - i[0]) * (k[1] - i[1]) - (j[1] - i[1]) * (k[0] - i[0]);
        if area == 0.0 {
            continue;
        }
        // Only the cells that hold lines: a wall of a large body reaches far past the lines over a small one.
        let span =
            |at: usize, g: [f64; 2]| -> (i64, i64) { (g[0].max(of(i[at].min(j[at]).min(k[at]))) as i64, g[1].min(of(i[at].max(j[at]).max(k[at]))) as i64) };
        let ((x0, x1), (y0, y1)) = (span(0, gx), span(1, gy));
        for x in x0..=x1 {
            for y in y0..=y1 {
                for l in grid.get(&(x, y)).into_iter().flatten() {
                    let [x, y] = lines[*l];
                    let q = ((x - i[0]) * (k[1] - i[1]) - (y - i[1]) * (k[0] - i[0])) / area;
                    let r = ((j[0] - i[0]) * (y - i[1]) - (j[1] - i[1]) * (x - i[0])) / area;
                    if q >= 0.0 && r >= 0.0 && q + r <= 1.0 {
                        hits[*l].push(Crossing { h: i[2] + q * (j[2] - i[2]) + r * (k[2] - i[2]), into: area < 0.0 });
                    }
                }
            }
        }
    }
    let paired = |mut c: Vec<Crossing>| {
        (2 * c.iter().filter(|x| x.into).count() == c.len()).then(|| {
            c.sort_by(|p, q| p.h.total_cmp(&q.h));
            c
        })
    };
    hits.into_iter().map(paired).collect()
}

/// The volume a solid's triangles hold; what is inside out counts against the rest.
pub fn held_volume(m: &Triangles) -> f64 {
    m.each().map(|t| t.map(|c| m.point(c))).fold(0.0, |six, [a, b, c]| six + dot(a, cross(b, c))) / 6.0
}

/// Lines spread evenly over what the bodies cover of the box, so that a long thin one that lies across it, or a ring, is
/// met by as many as a stout one.
fn lines_over(bodies: &[&Triangles], bounds: &Bounds, view: &View) -> Vec<Line> {
    const N: usize = 64;
    let ([a0, a1], [b0, b1]) = (bounds.a, bounds.b);
    let (w, d) = ((a1 - a0) / N as f64, (b1 - b0) / N as f64);
    let margin = hypot(&[w, d]) / 2.0;
    let cell = |x: f64| x.floor().min(N as f64 - 1.0).max(0.0) as usize;
    let mut covered = vec![false; N * N];
    for m in bodies {
        for t in m.each() {
            let p = t.map(|c| m.point(c)).map(|c| [dot(c, view.u), dot(c, view.v)]);
            let turn = if (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]) < 0.0 { -1.0 } else { 1.0 };
            let (xs, ys) = (p.map(|c| cell((c[0] - a0) / w)), p.map(|c| cell((c[1] - b0) / d)));
            let range = |of: [usize; 3]| of[0].min(of[1]).min(of[2])..=of[0].max(of[1]).max(of[2]);
            for i in range(xs) {
                for j in range(ys) {
                    if covered[i * N + j] {
                        continue;
                    }
                    let (x, y) = (a0 + (i as f64 + 0.5) * w, b0 + (j as f64 + 0.5) * d);
                    // A cell counts unless it lies wholly beyond one of the triangle's sides.
                    let beyond = (0..3).any(|k| {
                        let (s, e) = (p[k], p[(k + 1) % 3]);
                        let l = hypot(&[e[0] - s[0], e[1] - s[1]]);
                        l > 0.0 && (turn * ((e[0] - s[0]) * (y - s[1]) - (e[1] - s[1]) * (x - s[0]))) / l < -margin
                    });
                    covered[i * N + j] = !beyond;
                }
            }
        }
    }
    let mut lines = Vec::new();
    // The plane-filling sequence of the plastic number: even over any part of the box, and in no row that meets a grid.
    for i in 0..N * N * LINES {
        if lines.len() == LINES {
            break;
        }
        let (x, y) = ((0.5 + i as f64 * 0.7548776662466927) % 1.0, (0.5 + i as f64 * 0.5698402909980532) % 1.0);
        if covered[cell(x * N as f64) * N + cell(y * N as f64)] {
            lines.push([a0 + (a1 - a0) * x, b0 + (b1 - b0) * y]);
        }
    }
    lines
}

/// A stretch of a line on which the result looks solid and should not be, or the other way round: its middle and length, and
/// whether the result's own walls cross there, so that it is inside out or lies there twice.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Doubt {
    pub at: Vec3,
    pub length: f64,
    pub crossed: bool,
}

/// The doubts of some lines, and the length of the lines that lies in what they are to be seen as a share of: a body (its
/// place among the targets and then the tools), or without one the smaller of the target and the tools together.
#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub of: Option<usize>,
    pub doubts: Vec<Doubt>,
    pub within: f64,
}

/// How often a place on a line is inside: once or not at all in a sound solid, less than that where it is inside out.
fn times(c: &[Crossing], h: f64) -> i32 {
    c.iter().take_while(|x| x.h < h).map(|x| if x.into { 1 } else { -1 }).sum()
}

/// Where the result looks wrong, along lines over all the bodies, and for a body much smaller than all of them along lines
/// of its own as well. `within` is 0 where no line met them: nothing is known. Stretches no longer than `least` are left out.
pub fn boolean_doubts(kind: Joined, targets: &[Triangles], tools: &[Triangles], made: &Triangles, least: f64) -> Vec<Look> {
    let way = way();
    let u = unit(cross(way, [1.0, 0.0, 0.0]));
    let view = View { u, v: cross(way, u), way };
    let all: Vec<&Triangles> = targets.iter().chain(tools).collect();
    let whole = Bounds::of(&all, &view);
    let boxes: Vec<Bounds> = all.iter().map(|m| Bounds::of(&[*m], &view)).collect();
    let few = SMALL * whole.across();
    let side = |of: &[Bounds]| of.iter().fold(0.0, |sum, b| sum + b.across());
    // The lines over a box, for the body `own` or without one for the smaller side.
    let look = |bounds: Bounds, own: Option<usize>| -> Look {
        let ([a0, a1], [b0, b1], [h0, h1]) = (bounds.a, bounds.b, bounds.h);
        let cell = (a1 - a0).max(b1 - b0) / 40.0;
        if !(cell > 0.0) {
            return Look { of: own, doubts: Vec::new(), within: 0.0 };
        }
        let lines = lines_over(own.map_or(&all[..], |k| &all[k..=k]), &bounds, &view);
        let beside = |o: &Bounds| o.a[0] > a1 || o.a[1] < a0 || o.b[0] > b1 || o.b[1] < b0;
        let seen: Vec<_> =
            all.iter().zip(&boxes).map(|(m, o)| if beside(o) { vec![Some(Vec::new()); lines.len()] } else { crossings(m, &view, &lines, cell) }).collect();
        let last = crossings(made, &view, &lines, cell);
        let mut doubts = Vec::new();
        let (mut target, mut tool, mut body) = (0.0, 0.0, 0.0);
        for (l, [x, y]) in lines.iter().enumerate() {
            let (Some(at), Some(z)) = (seen.iter().map(|s| s[l].as_deref()).collect::<Option<Vec<_>>>(), &last[l]) else { continue };
            let (xs, ys) = at.split_at(targets.len());
            let mut stops = vec![h0, h1];
            stops.extend(at.iter().copied().flatten().chain(z).map(|c| c.h).filter(|h| *h > h0 && *h < h1));
            stops.sort_by(f64::total_cmp);
            let (mut run, mut crossed) = (0.0, false);
            let mut end = |h: f64, run: &mut f64, crossed: bool| {
                if *run > least {
                    let along = h - *run / 2.0;
                    doubts.push(Doubt { crossed, at: std::array::from_fn(|k| x * view.u[k] + y * view.v[k] + along * view.way[k]), length: *run });
                }
                *run = 0.0;
            };
            for stretch in stops.windows(2) {
                let [low, high] = [stretch[0], stretch[1]];
                if !(high > low) {
                    continue;
                }
                let mid = (low + high) / 2.0;
                let (a, t) = (xs.iter().any(|c| times(c, mid) > 0), ys.iter().any(|c| times(c, mid) > 0));
                let there = times(z, mid);
                target += if a { high - low } else { 0.0 };
                tool += if t { high - low } else { 0.0 };
                if own.is_some_and(|k| times(at[k], mid) > 0) {
                    body += high - low;
                }
                let solid = match kind {
                    Joined::Fuse => a || t,
                    Joined::Cut => a && !t,
                    Joined::Common => a && t,
                };
                if there == i32::from(solid) {
                    end(low, &mut run, crossed);
                    continue;
                }
                let twice = !(0..=1).contains(&there);
                if run != 0.0 && crossed != twice {
                    end(low, &mut run, crossed);
                }
                crossed = twice;
                run += high - low;
            }
            end(h1, &mut run, crossed);
        }
        Look { of: own, doubts, within: if own.is_some() { body } else { target.min(tool) } }
    };
    // Over all of them only while enough of the lines meet the smaller side for what they see to mean something.
    let (ours, theirs) = boxes.split_at(targets.len());
    let mut looks = if side(ours).min(side(theirs)) < few { Vec::new() } else { vec![look(whole, None)] };
    for (i, b) in boxes.iter().enumerate() {
        if b.across() < few {
            looks.push(look(*b, Some(i)));
        }
    }
    looks
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::slice::from_ref;

    fn block(a: [f32; 3], b: [f32; 3], out: bool) -> Triangles {
        let mut points = Vec::new();
        for z in [a[2], b[2]] {
            for y in [a[1], b[1]] {
                for x in [a[0], b[0]] {
                    points.extend([x, y, z]);
                }
            }
        }
        const CORNERS: [[u32; 3]; 12] =
            [[0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]];
        Triangles { points, corners: CORNERS.iter().flat_map(|[i, j, k]| if out { [*i, *j, *k] } else { [*i, *k, *j] }).collect() }
    }

    fn near(a: f64, b: f64) {
        assert!((a - b).abs() <= 1e-9 * b.abs().max(1.0), "{a} is not {b}");
    }

    /// Numbers of the TypeScript that this file was translated from, which NuoCAD no longer has.
    #[test]
    fn finds_the_recorded_doubts() {
        let big = block([0.0; 3], [10.0; 3], true);
        let half = block([5.0, 0.0, 0.0], [15.0, 10.0, 10.0], true);
        let pin = block([4.0, 4.0, 5.0], [4.5, 4.5, 12.0], true);
        assert_eq!(held_volume(&big), 1000.0);
        assert_eq!(held_volume(&block([0.0; 3], [1.0, 2.0, 3.0], false)), -6.0);

        let right = boolean_doubts(Joined::Cut, from_ref(&big), from_ref(&half), &block([0.0; 3], [5.0, 10.0, 10.0], true), 0.01);
        assert_eq!((right.len(), right[0].of, right[0].doubts.len()), (1, None, 0));
        near(right[0].within, 3781.8141008832217);

        let cases = [
            // A cut that left its target whole, an intersection that came out empty, and a join that is inside out.
            (Joined::Cut, &half, big.clone(), None, 389, 1898.2984677954328, 3781.8141008832217, false, 13.466103016080686),
            (Joined::Common, &pin, Triangles::default(), Some(1), 571, 281.16971241286325, 393.31662925645264, false, 0.847882660653001),
            (Joined::Fuse, &half, block([0.0; 3], [15.0, 10.0, 10.0], false), None, 883, 5669.624565849753, 3781.8141008832217, true, 13.943011851284886),
        ];
        for (kind, tool, made, of, count, sum, within, crossed, first) in cases {
            let looks = boolean_doubts(kind, from_ref(&big), from_ref(tool), &made, 0.01);
            assert_eq!((looks.len(), looks[0].of, looks[0].doubts.len()), (1, of, count), "{kind:?}");
            near(looks[0].doubts.iter().map(|d| d.length).sum(), sum);
            near(looks[0].within, within);
            assert_eq!(looks[0].doubts[0].crossed, crossed);
            near(looks[0].doubts[0].length, first);
        }
    }

    /// A box from `x` to `x + w`, 10 mm deep and high.
    fn bar(x: f32, w: f32) -> Triangles {
        let points = (0..8).flat_map(|i| [x + if i & 1 != 0 { w } else { 0.0 }, if i & 2 != 0 { 10.0 } else { 0.0 }, if i & 4 != 0 { 10.0 } else { 0.0 }]);
        const QUADS: [[u32; 4]; 6] = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
        Triangles { points: points.collect(), corners: QUADS.iter().flat_map(|[a, b, c, d]| [*a, *b, *c, *a, *c, *d]).collect() }
    }
    /// One corner at `at` in x and y, `w` wide and `d` high.
    fn cube(at: f32, w: f32, d: f32) -> Triangles {
        let Triangles { points, corners } = bar(0.0, 10.0);
        Triangles { points: points.iter().enumerate().map(|(i, x)| if i % 3 == 2 { x / 10.0 * d } else { at + x / 10.0 * w }).collect(), corners }
    }
    /// The worst share of the bodies in doubt; 1 where no line met them.
    fn worst(kind: Joined, target: &Triangles, tool: &Triangles, made: &Triangles, least: f64) -> f64 {
        let share = |l: &Look| if l.within > 0.0 { l.doubts.iter().map(|d| d.length).sum::<f64>() / l.within } else { 1.0 };
        boolean_doubts(kind, from_ref(target), from_ref(tool), made, least).iter().map(share).fold(f64::MIN, f64::max)
    }
    fn about(a: f64, b: f64) {
        assert!((a - b).abs() < 0.05, "{a} is not about {b}");
    }

    #[test]
    fn nothing_for_the_right_result_and_the_wrong_share_for_a_wrong_one() {
        let (a, b, none) = (bar(0.0, 10.0), bar(6.0, 10.0), Triangles::default());
        assert_eq!(worst(Joined::Common, &a, &b, &bar(6.0, 4.0), 0.1), 0.0);
        assert_eq!(worst(Joined::Cut, &a, &b, &bar(0.0, 6.0), 0.1), 0.0);
        assert_eq!(worst(Joined::Fuse, &a, &b, &bar(0.0, 16.0), 0.1), 0.0);
        // What the smaller side has in the other, here four tenths, by the lines that meet it.
        about(worst(Joined::Common, &a, &b, &none, 0.1), 0.4);
        about(worst(Joined::Common, &a, &b, &bar(6.0, 2.0), 0.1), 0.2);
        about(worst(Joined::Cut, &a, &b, &a, 0.1), 0.4);
        about(worst(Joined::Fuse, &a, &b, &a, 0.1), 0.6);
        // A stretch too short to ask about.
        assert_eq!(worst(Joined::Common, &a, &b, &bar(6.01, 3.99), 0.1), 0.0);
    }

    #[test]
    fn a_small_tool_in_a_large_body_is_seen() {
        let (plate, pin, none) = (cube(0.0, 1000.0, 10.0), cube(300.0, 2.0, 10.0), Triangles::default());
        about(worst(Joined::Cut, &plate, &pin, &plate, 0.01), 1.0);
        about(worst(Joined::Common, &plate, &pin, &none, 0.01), 1.0);
        assert_eq!(worst(Joined::Common, &plate, &pin, &pin, 0.01), 0.0);
        // Over a long bar lying across the lines, too, and with nothing to go by a result is not taken for right.
        let long = cube(0.0, 1.0, 2000.0);
        about(worst(Joined::Cut, &long, &long, &long, 0.01), 1.0);
        assert_eq!(worst(Joined::Common, &none, &none, &none, 0.01), 1.0);
    }

    #[test]
    fn each_place_lies_in_what_is_wrong() {
        let looks = boolean_doubts(Joined::Common, &[bar(0.0, 10.0)], &[bar(6.0, 10.0)], &Triangles::default(), 0.1);
        assert!(looks[0].doubts.len() > 50);
        for Doubt { at: [x, y, z], .. } in &looks[0].doubts {
            assert!((6.0..10.0).contains(x) && (0.0..10.0).contains(y) && (0.0..10.0).contains(z), "{x}, {y}, {z}");
        }
    }
}
