// SPDX-License-Identifier: Apache-2.0
//! Which side of a face a surface match moves: the one that runs along the picked target edges, not the one that happens to
//! pass closest. Translated from NuoCAD's src/kernel/matchSide.ts, which follows solidcraft (SurfaceEval::match_side of
//! solidcore-kernel/src/eval/surface.rs, #35139, Apache-2.0, see NOTICE and ATTRIBUTION.md) at
//! 0b976da3bc2406ccde5b057f049805e1a13a8ab6.

use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::vec3::{along, dot, length, sub};

/// Points read along each side of the face, both ends included.
pub const SIDE_SAMPLES: usize = 17;
/// Starting points tried round a closed target.
const CLOSED_SHIFTS: usize = 16;
/// The least a side must run along the target (the mean cosine between the two): below it the match would twist.
const MIN_ALIGNMENT: f64 = 0.5;
/// Two sides within this of each other tie.
const TIE: f64 = 1e-2;
const NO_LENGTH: f64 = 1e-9;

/// One side of the face: points evenly spaced in its parameter, with the surface's derivative along it.
#[derive(Clone, Debug)]
pub struct SideSamples {
    pub points: Vec<Vec3>,
    pub tangents: Vec<Vec3>,
}

/// Why no side can be told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoSide {
    NoLength,
    NotAligned,
    Tie,
}

fn unit(a: Vec3) -> Option<Vec3> {
    let l = length(a);
    (l > 0.0 && l.is_finite()).then(|| a.map(|x| x / l))
}

struct Segment {
    from: Vec3,
    dir: Vec3,
    start: f64,
    end: f64,
}

/// The target as a polyline, by the fraction of its length.
struct Target {
    segments: Vec<Segment>,
    total: f64,
}

impl Target {
    fn of(points: &[Vec3]) -> Self {
        let (mut segments, mut total) = (Vec::new(), 0.0);
        for w in points.windows(2) {
            let d = sub(w[1], w[0]);
            let l = length(d);
            if l > NO_LENGTH {
                segments.push(Segment { from: w[0], dir: d.map(|x| x / l), start: total, end: total + l });
                total += l;
            }
        }
        Self { segments, total }
    }
    /// The point there, and which way the target runs.
    fn at(&self, fraction: f64) -> (Vec3, Vec3) {
        let s = fraction.clamp(0.0, 1.0) * self.total;
        let seg = self.segments.iter().find(|x| x.end >= s).unwrap_or(&self.segments[self.segments.len() - 1]);
        (along(seg.from, seg.dir, (s - seg.start).max(0.0).min(seg.end - seg.start)), seg.dir)
    }
}

struct Candidate {
    side: usize,
    score: f64,
    near: f64,
}

/// The place of the side of `sides` that moves onto `target`, the picked chain as a polyline. Each side is paired with the
/// target by the fraction of their lengths, both ways round (and from every start round a closed target). A side runs along
/// the target when the paired tangents, the two chords, or its tangents against the nearest target segments agree to
/// `MIN_ALIGNMENT`; of those the least paired distance over alignment moves. Sides within `TIE` of the best are told apart
/// by their mean distance to the target, and tie when that is within `TIE` too.
pub fn match_side(sides: &[SideSamples], target: &[Vec3]) -> Result<usize, NoSide> {
    let target = Target::of(target);
    let (Some(head), Some(tail)) = (target.segments.first(), target.segments.last()) else { return Err(NoSide::NoLength) };
    let (first, last) = (head.from, along(tail.from, tail.dir, tail.end - tail.start));
    let chord = sub(last, first);
    let closed = length(chord) <= 1e-6 * target.total;
    let target_chord = if closed { None } else { unit(chord) };
    let mut candidates: Vec<Candidate> = Vec::new();
    for (side, SideSamples { points, tangents }) in sides.iter().enumerate() {
        let (Some(&start), Some(&end)) = (points.first(), points.last()) else { continue };
        let mut run = vec![0.0];
        for w in points.windows(2) {
            run.push(run[run.len() - 1] + length(sub(w[1], w[0])));
        }
        let (side_length, count) = (run[run.len() - 1], points.len() as f64);
        let units: Vec<Option<Vec3>> = tangents.iter().map(|t| unit(*t)).collect();
        let with_tangent = units.iter().flatten().count() as f64;
        // A side that is one point (a cone's tip) runs along nothing.
        if !(side_length > NO_LENGTH) || with_tangent == 0.0 {
            continue;
        }
        let own = sub(end, start);
        let side_chord = if length(own) > 1e-6 * side_length { unit(own) } else { None };
        let tangent = |k: usize| units.get(k).copied().flatten();

        let (mut near, mut near_alignment) = (0.0, 0.0);
        for (k, p) in points.iter().enumerate() {
            let (mut best, mut dir) = (f64::INFINITY, [0.0; 3]);
            for s in &target.segments {
                let d = length(sub(*p, along(s.from, s.dir, dot(sub(*p, s.from), s.dir).max(0.0).min(s.end - s.start))));
                if d < best {
                    (best, dir) = (d, s.dir);
                }
            }
            near += best / count;
            if let Some(t) = tangent(k) {
                near_alignment += dot(t, dir).abs() / with_tangent;
            }
        }

        let mut score = f64::INFINITY;
        for way in [1.0, -1.0] {
            for shift in 0..if closed { CLOSED_SHIFTS } else { 1 } {
                let (mut distance, mut alignment) = (0.0, 0.0);
                for (k, p) in points.iter().enumerate() {
                    let f = run[k] / side_length;
                    let g = if way > 0.0 { f } else { 1.0 - f };
                    let (q, dir) = target.at(if closed { (g + shift as f64 / CLOSED_SHIFTS as f64) % 1.0 } else { g });
                    distance += length(sub(*p, q)) / count;
                    if let Some(t) = tangent(k) {
                        alignment += (way * dot(t, dir)) / with_tangent;
                    }
                }
                if !closed {
                    if let (Some(a), Some(b)) = (side_chord, target_chord) {
                        alignment = f64::max(alignment, way * dot(a, b));
                    }
                    let (a, z) = if way > 0.0 { (first, last) } else { (last, first) };
                    distance = 0.5 * distance + 0.25 * (length(sub(start, a)) + length(sub(end, z)));
                }
                alignment = f64::max(alignment, near_alignment);
                if alignment >= MIN_ALIGNMENT {
                    score = f64::min(score, distance / alignment);
                }
            }
        }
        if score.is_finite() {
            candidates.push(Candidate { side, score, near });
        }
    }
    let best = candidates.iter().map(|c| c.score).fold(f64::INFINITY, f64::min);
    candidates.retain(|c| c.score - best <= TIE * c.score.max(NO_LENGTH));
    candidates.sort_by(|a, b| a.near.total_cmp(&b.near));
    match &candidates[..] {
        [] => Err(NoSide::NotAligned),
        [a, b, ..] if b.near - a.near <= TIE * b.near.max(NO_LENGTH) => Err(NoSide::Tie),
        [a, ..] => Ok(a.side),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::PI;

    fn samples(at: impl Fn(f64) -> Vec3, tangent: Vec3) -> SideSamples {
        SideSamples { points: (0..17).map(|k| at(f64::from(k) / 16.0)).collect(), tangents: vec![tangent; 17] }
    }
    /// The sides of the plate [0, x] × [0, y]: x = 0, x, y = 0, y.
    fn plate(x: f64, y: f64) -> [SideSamples; 4] {
        [
            samples(|t| [0.0, y * t, 0.0], [0.0, 1.0, 0.0]),
            samples(|t| [x, y * t, 0.0], [0.0, 1.0, 0.0]),
            samples(|t| [x * t, 0.0, 0.0], [1.0, 0.0, 0.0]),
            samples(|t| [x * t, y, 0.0], [1.0, 0.0, 0.0]),
        ]
    }

    #[test]
    fn the_side_that_runs_along_the_target_moves() {
        let square = plate(20.0, 20.0);
        for (x, side) in [(14.0, 1), (12.0, 1), (8.0, 0), (6.0, 0)] {
            assert_eq!(match_side(&square, &[[x, -5.0, 3.0], [x, 25.0, 3.0]]), Ok(side));
        }
        assert_eq!(match_side(&square, &[[10.0, -5.0, 3.0], [10.0, 25.0, 3.0]]), Err(NoSide::Tie));
        assert_eq!(match_side(&square, &[[-5.0, -5.0, 3.0], [25.0, 25.0, 3.0]]), Err(NoSide::Tie));
        assert_eq!(match_side(&square, &[[12.0, 10.0, 0.0], [12.0, 10.0, 10.0]]), Err(NoSide::NotAligned));
        assert_eq!(match_side(&square, &[[1.0, 2.0, 3.0], [1.0, 2.0, 3.0]]), Err(NoSide::NoLength));
        // A slender face: its length along the target does not widen the tie.
        assert_eq!(match_side(&plate(20.0, 3000.0), &[[20.0, 0.0, 0.0], [20.0, 3000.0, 0.0]]), Ok(1));
        // A strip beside a target three times as long, told by the distance to it, not by its overhang.
        assert_eq!(match_side(&plate(100.0, 2.0), &[[-100.0, -1.0, 3.0], [200.0, -1.0, 3.0]]), Ok(2));
    }

    #[test]
    fn curved_targets_are_followed() {
        let square = plate(20.0, 20.0);
        let along_x = |at: &dyn Fn(f64, f64) -> Vec3| -> Vec<Vec3> {
            (0..33).map(|k| PI * f64::from(k) / 32.0).map(|a| at(10.0 - 10.0 * a.cos(), 10.0 * a.sin())).collect()
        };
        for target in [along_x(&|x, h| [x, 0.0, h]), along_x(&|x, h| [x, h, 0.0]), along_x(&|x, h| [x, h, 5.0]), along_x(&|x, h| [x, 0.0, h + 5.0])] {
            assert_eq!(match_side(&square, &target), Ok(2));
        }
        let wave: Vec<Vec3> = (0..33).map(|k| f64::from(k) / 32.0).map(|t| [20.0 * t, 6.0 * (2.0 * PI * t).sin(), 0.0]).collect();
        assert_eq!(match_side(&square, &wave), Ok(2));
    }

    /// A closed target has no first point: a quarter of a wall's rim runs along part of the ring over it.
    #[test]
    fn a_closed_target_is_tried_from_every_start() {
        let arc = |r: f64, z: f64, sweep: f64, n: u32| -> Vec<Vec3> {
            (0..n).map(|k| sweep * f64::from(k) / f64::from(n - 1)).map(|a| [r * a.cos(), r * a.sin(), z]).collect()
        };
        let rim = |z: f64| {
            let points = arc(10.0, z, PI / 2.0, 17);
            SideSamples { tangents: points.iter().map(|p| [-p[1], p[0], 0.0]).collect(), points }
        };
        let up = |a: f64| samples(|t| [10.0 * a.cos(), 10.0 * a.sin(), 20.0 * t], [0.0, 0.0, 1.0]);
        assert_eq!(match_side(&[up(0.0), up(PI / 2.0), rim(0.0), rim(20.0)], &arc(12.0, 25.0, 2.0 * PI, 65)), Ok(3));
    }
}
