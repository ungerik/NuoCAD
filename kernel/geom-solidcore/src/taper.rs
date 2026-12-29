// SPDX-License-Identifier: Apache-2.0
//! Where a taper closes a profile. Translated from NuoCAD's src/kernel/taperclose.ts, which follows solidcraft (the
//! closings of solidcore-kernel primitive_creation/p2/taper_walls.rs, Apache-2.0, see NOTICE and ATTRIBUTION.md, and the
//! wording of crates/kernel-solidcore/src/smlib_sweeps.rs WallClosing) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6.
//! Upstream reads the closing off the walls it builds; OCCT's draft fails without saying where, so NuoCAD reads it off
//! the profile, and the kernel tries what it then says builds.

use nuocad_kernel_api::{Extent, Profile, ProfileLoop, ProfileSegment, Vec2};
use nuocad_kernel_geom::js::{hypot, rounded};
use std::f64::consts::PI;

/// What a taper that the kernel cannot build says (upstream's words).
pub const TAPER_CLOSES: &str = "the taper closes the profile before the far end";
/// What to do about it, where nothing was tried that builds.
pub const TAPER_HINT: &str = "; use a smaller taper or a shorter distance";
/// How far below the closing to try what is said to build: upstream's share, then lower ones, because OCCT leaves out the
/// tip of a cone well before it closes.
pub const BELOW: [f64; 4] = [0.998, 0.97, 0.94, 0.9];

/// The part of a profile that a taper closes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    /// Between two parallel lines.
    Strip,
    /// A slot or a hole of the profile, not the profile itself.
    Gap,
    Arc,
    /// A side between two others.
    Side,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Closing {
    pub part: Part,
    /// How wide a strip or a gap is, or an arc's radius (mm).
    pub size: f64,
    /// How far across the profile the walls have moved where it closes (mm).
    pub offset: f64,
}

fn rad(deg: f64) -> f64 {
    deg * PI / 180.0
}
/// At most four decimals, rounded down: what is said to build must not lie past what was tried.
fn down(x: f64) -> f64 {
    (x * 1e4).floor() / 1e4
}
fn short(x: f64) -> String {
    rounded(x, 4)
}

/// How deep the walls that lean `deg` degrees have moved `offset` mm across.
pub fn closing_depth(offset: f64, deg: f64) -> f64 {
    offset / rad(deg.abs()).tan()
}
/// The distance `share` of the way to where a taper of `deg` closes at `offset`; 0 when it is too short to say.
pub fn distance_below(offset: f64, deg: f64, share: f64) -> f64 {
    down(closing_depth(offset, deg) * share)
}
/// `share` of the taper that closes the profile at `offset` just at `reach` mm; 0 when it is too small to say.
pub fn taper_below(offset: f64, reach: f64, share: f64) -> f64 {
    down((offset / reach.abs()).atan() * 180.0 / PI * share)
}

/// What the refusal of a closing adds (upstream's WallClosing Display), with the distance and the taper that were built.
pub fn closing_words(c: &Closing, deg: f64, distance: Option<f64>, taper: Option<f64>) -> String {
    let (depth, size) = (short(closing_depth(c.offset, deg)), short(c.size));
    let place = match c.part {
        Part::Strip => format!("the profile is {size} mm wide there, which closes {depth} mm from the start"),
        Part::Gap => format!("the gap in the profile is {size} mm wide there, which closes {depth} mm from the start"),
        Part::Arc => format!("the arc there has a radius of {size} mm, which closes {depth} mm from the start"),
        Part::Side => format!("it closes {depth} mm from the start"),
    };
    let builds = match (distance, taper) {
        (Some(d), Some(t)) => format!("; a distance of {} mm builds, and so does a taper within {}° of straight", short(d), short(t)),
        (Some(d), None) => format!("; a distance of {} mm builds", short(d)),
        (None, Some(t)) => format!("; a taper within {}° of straight builds", short(t)),
        (None, None) => String::new(),
    };
    place + &builds
}

/// What is wrong with a tapered extrude that built past where its profile closes, or none: OCCT runs the cone of a circle on
/// through its tip and lets it widen again.
pub fn built_past_closing(profiles: &[Profile], extent: &Extent) -> Option<String> {
    let Extent::Span { low, high, taper: Some([below, above]), .. } = extent else { return None };
    [(*high, above.0), (*low, below.0)].into_iter().find_map(|(reach, deg)| {
        let c = if deg == 0.0 { None } else { first_closing(profiles, deg < 0.0) }?;
        (closing_depth(c.offset, deg) < reach.abs() * (1.0 - 1e-9)).then(|| format!("{TAPER_CLOSES}: {}{TAPER_HINT}", closing_words(&c, deg, None, None)))
    })
}

/// The closing a taper reaches first in profiles of lines, arcs and circles, or none where it can't be read off them:
/// `inward` (a negative taper) the profile narrows, else its holes and slots do. Each profile is drafted on its own.
pub fn first_closing(profiles: &[Profile], inward: bool) -> Option<Closing> {
    let mut first: Option<Closing> = None;
    let mut take = |part: Part, size: f64, offset: f64| {
        if offset > 0.0 && offset.is_finite() && first.is_none_or(|f| offset < f.offset * (1.0 - 1e-9)) {
            first = Some(Closing { part, size, offset });
        }
    };
    for p in profiles {
        let loops: Vec<&ProfileLoop> = std::iter::once(&p.outer).chain(&p.holes).collect();
        let outlines: Vec<Vec<Vec2>> = loops.iter().map(|l| outline(l)).collect();
        // Whether a point lies in what the taper narrows.
        let narrows = |q: Vec2| within(&outlines, q) == inward;
        let lines: Vec<(Vec2, Vec2)> = loops
            .iter()
            .flat_map(|l| &l.segments)
            .filter_map(|s| if let ProfileSegment::Line { from, to, .. } = s { Some((*from, *to)) } else { None })
            .collect();
        // Strips first: where a side closes with them, their width says more.
        for (i, a) in lines.iter().enumerate() {
            let d = unit(sub(a.1, a.0));
            for b in &lines[i + 1..] {
                let e = unit(sub(b.1, b.0));
                if cross(d, e).abs() > 1e-9 {
                    continue;
                }
                let gap = cross(d, sub(b.0, a.0));
                let at = |q: Vec2| dot(sub(q, a.0), d);
                let low = at(b.0).min(at(b.1)).max(0.0);
                let high = at(a.1).min(at(b.0).max(at(b.1)));
                if high - low < 1e-9 || gap.abs() < 1e-9 {
                    continue;
                }
                // Both lines must move into the strip: beside each of them, and halfway, it is what narrows.
                let mid = (low + high) / 2.0;
                let across = |k: f64| [a.0[0] + d[0] * mid - d[1] * gap * k, a.0[1] + d[1] * mid + d[0] * gap * k];
                if [1e-3, 0.5, 1.0 - 1e-3].iter().all(|k| narrows(across(*k))) {
                    take(if inward { Part::Strip } else { Part::Gap }, gap.abs(), gap.abs() / 2.0);
                }
            }
        }
        for l in &loops {
            let all = &l.segments;
            for (i, s) in all.iter().enumerate() {
                match s {
                    ProfileSegment::Circle { center, r, .. } => {
                        if narrows(*center) {
                            take(Part::Arc, *r, *r);
                        }
                    }
                    ProfileSegment::Arc { mid, center, .. } => {
                        let r = hypot(&sub(*mid, *center));
                        // A hair from the arc toward its centre: the arc shrinks when that is what narrows.
                        let k = (1e-3 * r).min(1e-3) / r;
                        if narrows([mid[0] + (center[0] - mid[0]) * k, mid[1] + (center[1] - mid[1]) * k]) {
                            take(Part::Arc, r, r);
                        }
                    }
                    ProfileSegment::Line { from, to, .. } if all.len() > 1 => {
                        let (before, after) = (&all[(i + all.len() - 1) % all.len()], &all[(i + 1) % all.len()]);
                        let d = sub(*to, *from);
                        let (length, u) = (hypot(&d), unit(d));
                        let k = (1e-3 * length).min(1e-3);
                        // Which side of the line narrows: left (1) or right (-1).
                        let mid = [(from[0] + to[0]) / 2.0, (from[1] + to[1]) / 2.0];
                        let side = if narrows([mid[0] - u[1] * k, mid[1] + u[0] * k]) { 1.0 } else { -1.0 };
                        if let (Some(a), Some(b)) = (shortens(before, true, u, side), shortens(after, false, u, side))
                            && a + b > 1e-9
                        {
                            take(Part::Side, length, length / (a + b));
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    first
}

/// How much a line running along `u` loses at its corner with `next` per mm its wall moves to `side`: the tangent of half
/// the turn there; none at a corner with an arc that does not run on smoothly (the loss is not even).
fn shortens(next: &ProfileSegment, at_end: bool, u: Vec2, side: f64) -> Option<f64> {
    let t = direction(next, at_end)?;
    let (from, to) = if at_end { (t, u) } else { (u, t) };
    let turn = cross(from, to).atan2(dot(from, to));
    if !matches!(next, ProfileSegment::Line { .. }) && turn.abs() > 1e-6 {
        return None;
    }
    Some((turn * side / 2.0).tan())
}

/// The way a segment runs at its start or its end.
fn direction(s: &ProfileSegment, at_end: bool) -> Option<Vec2> {
    match s {
        ProfileSegment::Line { from, to, .. } => Some(unit(sub(*to, *from))),
        ProfileSegment::Arc { from, to, center, ccw, .. } => {
            let r = unit(sub(if at_end { *to } else { *from }, *center));
            Some(if *ccw { [-r[1], r[0]] } else { [r[1], -r[0]] })
        }
        _ => None,
    }
}

/// A loop as a polygon, its arcs in steps of at most 3 degrees.
fn outline(l: &ProfileLoop) -> Vec<Vec2> {
    let steps = |center: &Vec2, r: f64, start: f64, sweep: f64| -> Vec<Vec2> {
        let n = (sweep.abs() / rad(3.0)).ceil();
        (0..n as usize).map(|i| start + sweep * i as f64 / n).map(|a| [center[0] + r * a.cos(), center[1] + r * a.sin()]).collect()
    };
    l.segments
        .iter()
        .flat_map(|s| match s {
            ProfileSegment::Line { from, .. } | ProfileSegment::Bezier { from, .. } => vec![*from],
            ProfileSegment::Circle { center, r, .. } => steps(center, *r, 0.0, 2.0 * PI),
            ProfileSegment::Arc { from, to, center, ccw, .. } => {
                let start = (from[1] - center[1]).atan2(from[0] - center[0]);
                let end = (to[1] - center[1]).atan2(to[0] - center[0]);
                let mut sweep = (if *ccw { end - start } else { start - end }) % (2.0 * PI);
                if sweep <= 0.0 {
                    sweep += 2.0 * PI;
                }
                steps(center, hypot(&sub(*from, *center)), start, if *ccw { sweep } else { -sweep })
            }
        })
        .collect()
}

/// Whether a point lies in the first polygon and in none of the others (even-odd).
fn within(polygons: &[Vec<Vec2>], q: Vec2) -> bool {
    let mut inside = false;
    for poly in polygons {
        for (i, a) in poly.iter().enumerate() {
            let b = poly[(i + 1) % poly.len()];
            if (a[1] > q[1]) != (b[1] > q[1]) && q[0] < a[0] + (q[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]) {
                inside = !inside;
            }
        }
    }
    inside
}

fn sub(a: Vec2, b: Vec2) -> Vec2 {
    [a[0] - b[0], a[1] - b[1]]
}
fn dot(a: Vec2, b: Vec2) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn cross(a: Vec2, b: Vec2) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn unit(a: Vec2) -> Vec2 {
    let l = hypot(&a);
    [a[0] / l, a[1] / l]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rectangle(w: f64, h: f64) -> Profile {
        let p = [[0.0, 0.0], [w, 0.0], [w, h], [0.0, h]];
        let segments = (0..4).map(|i| ProfileSegment::Line { from: p[i], to: p[(i + 1) % 4], curve_id: format!("l{i}") }).collect();
        Profile { outer: ProfileLoop { segments }, holes: vec![], area: w * h }
    }

    #[test]
    fn a_strip_closes_at_half_its_width() {
        let c = first_closing(&[rectangle(40.0, 10.0)], true).unwrap();
        assert_eq!((c.part, c.size, c.offset), (Part::Strip, 10.0, 5.0));
        assert_eq!(
            closing_words(&c, -45.0, Some(distance_below(c.offset, -45.0, BELOW[0])), None),
            "the profile is 10 mm wide there, which closes 5 mm from the start; a distance of 4.99 mm builds"
        );
        // Leaning outward nothing of a plain rectangle narrows.
        assert_eq!(first_closing(&[rectangle(40.0, 10.0)], false), None);
    }
}
