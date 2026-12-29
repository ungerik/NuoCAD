//! Where a path bends more tightly than a section swept along it allows (`foldingBend` of src/kernel/twist.ts).
//!
//! Follows solidcraft solidcore/crates/cad-geom/src/path.rs (folding_bend, #39597) at
//! 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (Apache-2.0), by way of the TypeScript; see ATTRIBUTION.md. SPDX-License-Identifier: Apache-2.0

use crate::space_path::READS;
use nuocad_kernel_api::{Frame, ProfileLoop, ProfileSegment, SpacePiece, SweepOrientation, Vec2, Vec3};
use nuocad_kernel_geom::frame::in_space;
use nuocad_kernel_geom::js::{Extreme, hypot};
use nuocad_kernel_geom::twist::{at_path_start, centre_of, curve_jets, outline_points, section_reach, twist_motion};
use nuocad_kernel_geom::vec3::{along, cross, dot, len3, scale, sub, unit_or_nan as unit};

/// A bend that folds a section.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FoldingBend {
    pub at: Vec3,
    /// The path's radius of curvature there.
    pub radius: f64,
    /// How far the section reaches from the path towards the inside of the bend, square to the path.
    pub reach: f64,
    /// The most it may reach there: `radius` for a section square to the path, less for a tilted one, which folds sooner.
    pub allowed: f64,
}

/// Stations a curved piece of the path is read at (upstream BEND_STATIONS).
const BEND_STATIONS: usize = 256;

/// The least and the most of a value linear in the plane over a circle, from its values at the centre and at the ends of two
/// radii square to each other.
fn circle_span(values: &[f64]) -> [f64; 2] {
    let far = hypot(&[values[1] - values[0], values[2] - values[0]]);
    [values[0] - far, values[0] + far]
}

struct Station {
    p: Vec3,
    /// The curvature, towards the inside of the bend.
    k: Vec3,
    axes: [Vec3; 2],
}

/// The bend of the path at which a section swept along it, turning with it, folds back through itself, the worst of them. A
/// point of the section carried at the offsets a along the path's direction T and o across it moves through the section's
/// plane (normal n) as 1 − κ·(o − a·n⊥/n_T): it turns back where κ times its offset towards the inside of the bend exceeds
/// one. The section folds where that holds for part of it and not for the rest; reaching outwards it never does. Along a
/// path in one plane the offsets stay as they are round corners too; along any other the smooth motion carries them. None
/// when no bend folds it, and for a section kept parallel or turned toward a direction that is not square to the path's
/// plane.
pub fn folding_bend(pieces: &[SpacePiece], orientation: &SweepOrientation, frame: &Frame, loops: &[&ProfileLoop]) -> Option<FoldingBend> {
    if *orientation == SweepOrientation::Parallel {
        return None;
    }
    let count = |p: &SpacePiece| if matches!(p, SpacePiece::Line { .. }) { 0 } else { BEND_STATIONS };
    let all: Vec<_> =
        pieces.iter().flat_map(|p| (0..=count(p)).map(move |i| curve_jets(p, i as f64 / BEND_STATIONS as f64))).filter(|j| len3(j.d1) > 1e-9).collect();
    let bend = |d1: Vec3, d2: Vec3| len3(cross(d1, d2)) / len3(d1).powi(3);
    // The first of equals.
    let bent = *all.iter().reduce(|a, b| if bend(b.d1, b.d2) > bend(a.d1, a.d2) { b } else { a })?;
    if !(bend(bent.d1, bent.d2) > 1e-9) {
        return None;
    }
    let up = unit(cross(bent.d1, bent.d2));
    let flat = all.iter().all(|j| dot(unit(j.d1), up).abs() < 1e-6);
    if let SweepOrientation::Direction(d) = orientation
        && !(flat && len3(cross(unit(*d), up)) < 1e-6)
    {
        return None;
    }
    let start = at_path_start(&READS, pieces, orientation, frame, centre_of(loops[0], frame)).ok()?;
    let (n, from) = (unit(start.normal), curve_jets(&pieces[0], 0.0));
    let t0 = unit(from.d1);
    let (axes, stations): ([Vec3; 2], Vec<Station>) = if flat {
        let station = |j: &nuocad_kernel_geom::twist::Jets| {
            let t = unit(j.d1);
            let across = along(j.d2, t, -dot(j.d2, t));
            Station { p: j.p, k: scale(across, 1.0 / dot(j.d1, j.d1)), axes: [cross(up, t), up] }
        };
        ([cross(up, t0), up], all.iter().map(station).collect())
    } else {
        let m = twist_motion(&READS, pieces, orientation, 0.0, section_reach(loops.iter().copied(), &start, from.p)).ok()?;
        let stations = m.pieces.iter().flat_map(|p| &p.states);
        let stations = stations.map(|s| Station { p: s.p[0], k: scale(s.e[0][1], 1.0 / len3(s.p[1])), axes: [s.e[1][0], s.e[2][0]] });
        ([m.start.1[1], m.start.1[2]], stations.collect())
    };
    let through = dot(n, t0);
    if through.abs() < 1e-6 {
        return None;
    }
    let lean = [dot(n, axes[0]) / through, dot(n, axes[1]) / through];
    // Of a point of the section: how far it lies across the path, and the same with the section's tilt.
    let offsets = |q: Vec2| {
        let d = sub(in_space(&start, q), from.p);
        let (a, o) = (dot(d, t0), [dot(d, axes[0]), dot(d, axes[1])]);
        (o, [o[0] - a * lean[0], o[1] - a * lean[1]])
    };
    // A circle by its centre and two of its radii, exactly: both offsets are linear in the section.
    let round = if let ProfileSegment::Circle { center, r, .. } = &loops[0].segments[0] { Some((*center, *r)) } else { None };
    let points: Vec<_> = match round {
        Some((c, r)) => [[0.0, 0.0], [r, 0.0], [0.0, r]].map(|[x, y]| offsets([c[0] + x, c[1] + y])).to_vec(),
        None => outline_points(loops[0]).into_iter().map(offsets).collect(),
    };
    let span = |values: &[f64]| {
        if round.is_some() {
            return circle_span(values);
        }
        [values.iter().copied().fold(f64::INFINITY, Extreme::least), values.iter().copied().fold(f64::NEG_INFINITY, Extreme::most)]
    };
    // The motion of a path in space is worked out in steps, so a bend that only just folds is let through.
    let slack = if flat { 1e-6 } else { 1e-3 };
    let mut worst: Option<(f64, FoldingBend)> = None;
    for s in &stations {
        let curve = len3(s.k);
        if !(curve > 1e-12) {
            continue;
        }
        let inward = [dot(s.k, s.axes[0]) / curve, dot(s.k, s.axes[1]) / curve];
        let toward = |o: Vec2| o[0] * inward[0] + o[1] * inward[1];
        let [least, most] = span(&points.iter().map(|p| toward(p.1)).collect::<Vec<_>>());
        let [_, reach] = span(&points.iter().map(|p| toward(p.0)).collect::<Vec<_>>());
        let far = curve * most;
        if far > 1.0 + slack && curve * least < 1.0 && worst.is_none_or(|(before, _)| far > before * (1.0 + 1e-9)) {
            worst = Some((far, FoldingBend { at: s.p, radius: 1.0 / curve, reach, allowed: reach / curve / most }));
        }
    }
    worst.map(|w| w.1)
}
