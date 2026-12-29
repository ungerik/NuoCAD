//! `loftProfiles`: a solid through sections. Translated from `loftProfiles` and `loftWallsCross` of src/kernel/replicad.ts.

use super::pipe::{faces_by_point, on_plane};
use crate::boolean::merged;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::names::{named_topology, seams_named};
use crate::parts::solid_count;
use crate::trace;
use crate::wires::{in_space, loop_wire};
use nuocad_kernel_api::{Frame, LoftProfiles, LoftSection, Profile, ProfileLoop, ProfileSegment, Topology, Vec3};
use nuocad_kernel_geom::js::sort_by;
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{BooleanKind, Kind, Loft, Shape, Surface, vertex};

/// A loft through one loop of each section.
struct Through<'a> {
    loft: Loft,
    shape: Shape,
    /// The first section that is a profile: its wire, the loop and its frame.
    first: Option<(Shape, &'a ProfileLoop, &'a Frame)>,
}

/// The loft and its faces, and whether its walls pass through each other: OCCT takes such a one for a valid body.
pub fn loft_profiles(LoftProfiles { sections }: &LoftProfiles) -> Result<(Shape, Topology, bool)> {
    let summary = format!("{} sections", sections.len());
    let no = |why: &str| -> Fault { refused("loft", why, summary.clone()) };
    let profiles: Vec<&Profile> = sections.iter().filter_map(|s| if let LoftSection::Profile { profile, .. } = s { Some(profile) } else { None }).collect();
    let Some(holes) = profiles.first().map(|p| p.holes.len()).filter(|_| sections.len() >= 2) else {
        return Err(no("a loft needs two or more sections, one of them a profile"));
    };
    if profiles.iter().any(|p| p.holes.len() != holes) {
        return Err(no("every section needs the same number of holes"));
    }
    if holes > 0 && profiles.len() != sections.len() {
        return Err(no("a loft to a point takes sections without holes"));
    }
    // As upstream: ruled between two sections, smooth through three or more.
    let ruled = sections.len() == 2;
    let twisted = || not_built("loft", "the loft twists or crosses itself between the sections", summary.clone());
    let build = || -> Result<(Shape, Topology, bool)> {
        let mut known = Vec::new();
        let outer = through(sections, |p| &p.outer, false, ruled, &summary)?;
        named_walls(&outer, &mut known)?;
        for f in outer.shape.explore(Kind::Face)? {
            if !f.is_plane()? {
                continue;
            }
            let c = f.center()?;
            let on = |s: &LoftSection| matches!(s, LoftSection::Profile { frame, .. } if dot(sub(c, frame.origin), frame.normal).abs() < 1e-7);
            match sections.iter().position(on) {
                Some(0) => known.push((f, "start".into())),
                Some(k) if k + 1 == sections.len() => known.push((f, "end".into())),
                _ => {}
            }
        }
        let mut crosses = !ruled && walls_cross(&outer.shape)?;
        let mut whole = outer.shape;
        for k in 0..holes {
            let hole = through(sections, |p| &p.holes[k], true, ruled, &summary)?;
            named_walls(&hole, &mut known)?;
            crosses = crosses || (!ruled && walls_cross(&hole.shape)?);
            whole = merged(BooleanKind::Cut, &whole, &hole.shape, twisted)?;
        }
        // A copy with topology of its own.
        let shape = whole.transformed(&[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0])?;
        trace::built(&shape);
        if !trace::check("the loft is a valid solid", solid_count(&shape)? != 0 && trace::stage("check", || shape.is_valid())?) {
            return Err(twisted());
        }
        let topology = seams_named(&shape, named_topology(&shape, faces_by_point(&shape, &known)?)?)?;
        Ok((shape, topology, crosses))
    };
    build().explain("loft", || summary.clone())
}

fn through<'a>(sections: &'a [LoftSection], pick: impl Fn(&'a Profile) -> &'a ProfileLoop, reversed: bool, ruled: bool, summary: &str) -> Result<Through<'a>> {
    let mut first = None;
    let mut rings = Vec::new();
    for s in sections {
        rings.push(match s {
            LoftSection::Point { point } => vertex(*point)?,
            LoftSection::Profile { frame, profile } => {
                let l = pick(profile);
                let wire = loop_wire(l, |q| in_space(frame, q), if reversed { scale(frame.normal, -1.0) } else { frame.normal })?;
                first.get_or_insert_with(|| (wire.clone(), l, frame));
                wire
            }
        });
    }
    let loft = trace::stage("loft", || Loft::new(&rings, true, ruled))?;
    let loft = loft.ok_or_else(|| not_built("loft", "the kernel could not loft through the sections", summary))?;
    Ok(Through { shape: loft.shape()?, loft, first })
}

/// Each wall by the curve of the first profile section it rises from, by the builder's own record.
fn named_walls(made: &Through, known: &mut Vec<(Shape, String)>) -> Result<()> {
    let Some((wire, section, frame)) = &made.first else { return Ok(()) };
    let segments: Vec<&ProfileSegment> = section.segments.iter().collect();
    for e in wire.explore(Kind::Edge)? {
        let piece = profile::nearest(&segments, on_plane(frame, e.middle()?));
        if let Some(wall) = made.loft.wall_of(&e)? {
            known.push((wall, format!("side:{}", piece.curve_id())));
        }
    }
    Ok(())
}

/// How near two points are the same (mm).
const NEAR: f64 = 1e-6;
/// Where the outline is read along the loft, and at how many points a wall is there.
const STATIONS: usize = 33;
const POINTS: usize = 9;

/// A wall that is straight at a station: its ends, the unit direction and the length.
type Straight = (Vec3, Vec3, Vec3, f64);

fn far(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}
/// How far `p` lies off the line through `a` along the unit direction `d`, as an offset.
fn off(p: Vec3, a: Vec3, d: Vec3) -> Vec3 {
    let w = sub(p, a);
    along(w, d, -dot(w, d))
}

/// Whether the flat walls of a smooth loft pass through each other between its sections (upstream refuse_crossing_walls). The
/// walls are patches of one spline surface, u along the outline and v from the first section to the last, so the outline at
/// `STATIONS` of v is read as each wall's points in order. Two straight walls that cross there away from their ends are two
/// parts of the outline with a point in common, so a loft whose walls stay apart is never found. That misses walls standing
/// side by side, which change places without crossing at a station: a wall that always runs along one line and turns end for
/// end between two stations, with the walls beside it leaving it to the same side, has passed them through each other (to
/// opposite sides it is a step, which may).
fn walls_cross(shape: &Shape) -> Result<bool> {
    let mut walls: Vec<(f64, Vec<Vec<Vec3>>)> = Vec::new();
    for f in shape.explore(Kind::Face)? {
        // Any other is a cap.
        if f.surface()? != Surface::Spline {
            continue;
        }
        let ([u0, u1], [v0, v1]) = (f.range()?.u, f.range()?.v);
        let mut rows = Vec::new();
        for k in 0..STATIONS {
            let v = v0 + ((v1 - v0) * k as f64) / (STATIONS - 1) as f64;
            let at = |i: usize| f.surface_point([u0 + ((u1 - u0) * i as f64) / (POINTS - 1) as f64, v]);
            rows.push((0..POINTS).map(at).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?);
        }
        walls.push((u0, rows));
    }
    sort_by(&mut walls, |a, b| a.0.total_cmp(&b.0));
    let walls: Vec<Vec<Vec<Vec3>>> = walls.into_iter().map(|w| w.1).collect();
    let n = walls.len();
    let straight = |row: &Vec<Vec3>| -> Option<Straight> {
        let (a, b) = (row[0], row[POINTS - 1]);
        let long = dist(a, b);
        if long <= NEAR {
            return None;
        }
        let d = unit_or_zero(sub(b, a));
        row.iter().all(|p| far(off(*p, a, d)) <= NEAR).then_some((a, b, d, long))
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
                    return Ok(true);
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
        if !rows.iter().all(|row| row.iter().all(|p| far(off(*p, rows[0][0], d)) <= flat)) {
            return false;
        }
        let same_side = |k: usize| -> bool {
            let (before, after) = (&walls[(i + n - 1) % n][k], &walls[(i + 1) % n][k]);
            if dist(before[POINTS - 1], rows[k][0]) > NEAR || dist(after[0], rows[k][POINTS - 1]) > NEAR {
                return false;
            }
            let from_end = before.iter().rev().map(|p| off(*p, before[POINTS - 1], d)).find(|w| far(*w) > NEAR);
            let from_start = after.iter().map(|p| off(*p, after[0], d)).find(|w| far(*w) > NEAR);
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
    Ok((0..n).any(turns_over))
}
