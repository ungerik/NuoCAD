//! `loftProfiles`: a solid through sections. Translated from `loftProfiles` and `loftWallsCross` of src/kernel/replicad.ts.

use super::is_solid;
use super::pipe::{faces_by_point, on_plane};
use crate::boolean::merged;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::names::{named_topology, seams_named};
use crate::trace;
use crate::wires::{in_space, loop_wire};
use nuocad_kernel_api::{Frame, LoftProfiles, LoftSection, Profile, ProfileLoop, ProfileSegment, Topology, Vec3};
use nuocad_kernel_geom::crossing::{self, Rows};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{dot, scale, sub};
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
        let shape = whole.copied()?;
        if !is_solid(&shape, "the loft is a valid solid")? {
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

/// The walls of a smooth loft as `crossing` reads them.
fn walls_cross(shape: &Shape) -> Result<bool> {
    let mut walls: Vec<(f64, Rows)> = Vec::new();
    for f in shape.explore(Kind::Face)? {
        // Any other is a cap.
        if f.surface()? == Surface::Spline {
            let r = f.range()?;
            let points = f.surface_points(&crossing::places(r.u, r.v))?;
            walls.push((r.u[0], points.chunks(crossing::POINTS).map(<[Vec3]>::to_vec).collect()));
        }
    }
    walls.sort_by(|a, b| a.0.total_cmp(&b.0));
    Ok(crossing::walls_cross(&walls.into_iter().map(|w| w.1).collect::<Vec<_>>()))
}
