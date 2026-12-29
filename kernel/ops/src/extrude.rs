//! Profiles made solid. Translated from `extrude`, `taperCloses`, `extruded`, `extrudeTopology`, `drafted` and `bezierEdge`
//! of src/kernel/replicad.ts.

use crate::boolean::merged_fuse;
use crate::fault::{Explain, Fault, Result, not_built, refused, unsupported};
use crate::names::{faces_named, named_topology, unnumbered};
use crate::parts::{faces_of, solid_count};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{Degrees, Direction, Extent, Frame, Profile, ProfileLoop, ProfileSegment, Topology, Vec2, Vec3};
use nuocad_kernel_geom::js::{hypot, json_numbers, number};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{along, dot, scale, sub};
use nuocad_kernel_geom_solidcore::taper::{BELOW, TAPER_CLOSES, TAPER_HINT, closing_depth, closing_words, distance_below, first_closing, taper_below};
use nuocad_kernel_occt::{Shape, arc, circle, draft, flat_face, line, prism, spline, wire};
use std::collections::HashSet;
use std::f64::consts::PI;

/// The largest taper a side takes, in degrees.
const MAX_TAPER_DEG: f64 = 90.0 - (1e-3 * 180.0) / PI;

pub fn extrude(profiles: &[Profile], frame: &Frame, extent: &Extent) -> Result<(Shape, Topology)> {
    let failed = match extruded(profiles, frame, extent) {
        Err(Fault::Told(t)) if t.detail.starts_with(TAPER_CLOSES) => t,
        other => return other,
    };
    Err(match taper_closes(profiles, extent, |x| extruded(profiles, frame, x))? {
        Some(why) => not_built("extrude", format!("{TAPER_CLOSES}: {why}"), failed.input),
        None => Fault::Told(failed),
    })
}

/// Where the taper of a refused extrude closes its profile, and a distance and a taper that build, each tried; none when
/// that can't be read off the profile.
fn taper_closes(profiles: &[Profile], extent: &Extent, extruded: impl Fn(&Extent) -> Result<(Shape, Topology)>) -> Result<Option<String>> {
    let Extent::Span { low, high, taper: Some(taper), first_below } = extent else { return Ok(None) };
    let taper = taper.map(|t| t.0);
    let builds = |reach: f64, deg: f64| -> Result<bool> {
        let tried = Extent::Span {
            low: reach.min(0.0),
            high: reach.max(0.0),
            taper: Some((if reach < 0.0 { [deg, 0.0] } else { [0.0, deg] }).map(Degrees)),
            first_below: None,
        };
        match extruded(&tried) {
            Err(e) if e.is_final() => Err(e),
            other => {
                trace::tried(format!("{} mm at {}°", number(reach), number(deg)), if other.is_ok() { "builds" } else { "does not build" });
                Ok(other.is_ok())
            }
        }
    };
    let (below, above) = ((*low, taper[0]), (*high, taper[1]));
    let mut sides = if *first_below == Some(true) { vec![below, above] } else { vec![above, below] };
    sides.retain(|(reach, _)| reach.abs() >= MIN_LENGTH_MM);
    let alike = sides.len() == 2 && (low + high).abs() < 1e-9 && taper[0] == taper[1];
    for (i, &(reach, deg)) in sides.iter().enumerate() {
        let Some(c) = (if deg == 0.0 { None } else { first_closing(profiles, deg < 0.0) }) else { continue };
        if closing_depth(c.offset, deg) >= reach.abs() || builds(reach, deg)? {
            continue;
        }
        let mut distance = None;
        for share in BELOW {
            let d = distance_below(c.offset, deg, share);
            if d >= MIN_LENGTH_MM && builds(reach.signum() * d, deg)? {
                distance = Some(d);
                break;
            }
        }
        // Where the closing read off the profile is not the first one, no distance short of it builds either.
        if distance.is_none() {
            return Ok(None);
        }
        let mut less = None;
        for share in BELOW {
            let t = taper_below(c.offset, reach, share);
            if t > 0.0 && builds(reach, deg.signum() * t)? {
                less = Some(t);
                break;
            }
        }
        let which = match (alike, sides.len(), i) {
            (true, ..) => " (for each side)",
            (_, 2, 0) => " (for the first side only)",
            (_, 2, _) => " (for the second side only)",
            _ => "",
        };
        return Ok(Some(closing_words(&c, deg, distance, less) + which));
    }
    Ok(None)
}

/// An extent as JSON, for what a failure was given.
fn extent_text(extent: &Extent) -> String {
    match extent {
        Extent::Distance { distance, direction } => {
            let direction = if *direction == Direction::Positive { "positive" } else { "negative" };
            format!("{{\"type\":\"distance\",\"distance\":{},\"direction\":\"{direction}\"}}", number(*distance))
        }
        Extent::Symmetric { distance } => format!("{{\"type\":\"symmetric\",\"distance\":{}}}", number(*distance)),
        Extent::Span { low, high, taper, first_below } => {
            let taper = taper.map_or_else(String::new, |t| format!(",\"taper\":{}", json_numbers(&t.map(|t| t.0))));
            let first = if *first_below == Some(true) { ",\"firstBelow\":true" } else { "" };
            format!("{{\"type\":\"span\",\"low\":{},\"high\":{}{taper}{first}}}", number(*low), number(*high))
        }
    }
}

/// The numbers a segment is given by.
fn coords(s: &ProfileSegment, to: &mut Vec<f64>) {
    match s {
        ProfileSegment::Circle { center, r, .. } => to.extend([center[0], center[1], *r]),
        ProfileSegment::Arc { from, to: end, mid, .. } => to.extend([from, end, mid].into_iter().flatten()),
        ProfileSegment::Line { from, to: end, .. } => to.extend([from, end].into_iter().flatten()),
        ProfileSegment::Bezier { from, to: end, pieces, weights, .. } => {
            to.extend([from, end].into_iter().chain(pieces.iter().flatten()).flatten());
            to.extend(weights.iter().flatten().flatten());
        }
    }
}

/// A side of an extrude with a taper: how far it reaches from the plane, and by how many degrees its walls lean out.
type Side = (f64, f64);

fn extruded(profiles: &[Profile], frame: &Frame, extent: &Extent) -> Result<(Shape, Topology)> {
    let segments: Vec<&ProfileSegment> = profiles.iter().flat_map(|p| std::iter::once(&p.outer).chain(&p.holes)).flat_map(|l| &l.segments).collect();
    let summary = format!("{} profile(s), {} curves", profiles.len(), segments.len());
    let given = || extent_text(extent);
    if profiles.is_empty() {
        return Err(refused("extrude", "no profile to extrude", summary));
    }
    for p in profiles {
        let outer = &p.outer.segments;
        if outer.len() < 3 && outer.iter().all(|s| matches!(s, ProfileSegment::Line { .. })) {
            return Err(refused("extrude", "profile needs at least three points", format!("{} points", outer.len())));
        }
    }
    // A side below OCCT's tolerance collapses its wall: the solid would come out without it, or with two faces on one curve.
    let size = |s: &ProfileSegment| if let ProfileSegment::Circle { r, .. } = s { *r } else { profile::chord_length(s) };
    if let Some(tiny) = segments.iter().find(|s| size(s) < MIN_LENGTH_MM) {
        let why = format!(
            "profile side {} is shorter than {} mm, so the extrusion would not have {} walls and two caps",
            tiny.curve_id(),
            number(MIN_LENGTH_MM),
            segments.len()
        );
        return Err(refused("extrude", why, summary));
    }
    // Where the solid runs along the normal, from the plane.
    let (low, high, taper) = match extent {
        Extent::Span { low, high, taper, .. } => (*low, *high, taper.map(|t| t.map(|t| t.0))),
        Extent::Symmetric { distance } => (-distance / 2.0, distance / 2.0, None),
        Extent::Distance { distance, direction: Direction::Negative } => (-distance, 0.0, None),
        Extent::Distance { distance, .. } => (0.0, *distance, None),
    };
    let length = high - low;
    if !(length >= MIN_LENGTH_MM) {
        return Err(refused("extrude", format!("extent must be at least {} mm", number(MIN_LENGTH_MM)), given()));
    }
    // A side shorter than the least length is no side.
    let mut sides: Option<Vec<Side>> = None;
    if let Some(taper) = taper {
        if !taper.iter().all(|t| t.is_finite() && t.abs() < MAX_TAPER_DEG) {
            return Err(refused("extrude", "taper must be between −90° and 90°", given()));
        }
        if taper.iter().any(|t| *t != 0.0) {
            // Each side is drafted from the start plane, so both ends must not lie on one side of it.
            if low > MIN_LENGTH_MM || high < -MIN_LENGTH_MM {
                return Err(unsupported("extrude", "not supported yet: a taper on two sides whose ends lie on one side of the start", given()));
            }
            // OCCT's draft takes planes and cylinders.
            if let Some(free) = segments.iter().find(|s| matches!(s, ProfileSegment::Bezier { .. })) {
                let why = format!(
                    "not supported yet: a taper of a profile with a spline or an ellipse ({}); NuoCAD drafts walls of lines, arcs and circles",
                    free.curve_id()
                );
                return Err(unsupported("extrude", why, summary));
            }
            sides = Some([(low, taper[0]), (high, taper[1])].into_iter().filter(|(reach, _)| reach.abs() >= MIN_LENGTH_MM).collect());
        }
    }
    let origin = along(frame.origin, frame.normal, if sides.is_some() { 0.0 } else { low });
    // OCCT does not return on an infinite extrusion, nor on a prism of 1e308 mm, nor on a zero direction.
    let mut all = vec![length];
    all.extend(origin);
    segments.iter().for_each(|s| coords(s, &mut all));
    if !all.iter().all(|x| x.is_finite()) {
        return Err(refused("extrude", "extent, origin and profile must be finite", given()));
    }
    if all.iter().any(|x| x.abs() > MODELLING_RANGE_MM) {
        return Err(refused("extrude", format!("extent, origin and profile must lie within ±{} mm", number(MODELLING_RANGE_MM)), given()));
    }
    if !(hypot(&frame.normal) > 0.5) {
        return Err(refused("extrude", "the frame's normal must be a unit vector", json_numbers(&frame.normal)));
    }
    let built = solid(profiles, frame, origin, length, sides.as_deref(), &summary, &given());
    let shape = match built {
        Ok(shape) => shape,
        Err(e @ Fault::Told(_)) => return Err(e),
        Err(e) if sides.is_some() && !e.is_final() => {
            // OCCT's draft fails without a word of why when a wall leans past its neighbour.
            let failed = e.told("extrude", format!("{summary}, extent {}", given()));
            return Err(not_built("extrude", format!("{TAPER_CLOSES}{TAPER_HINT} ({})", failed.detail), failed.input));
        }
        Err(e) => return Err(e).explain("extrude", || format!("{summary}, extent {}", given())),
    };
    let lean = if sides.is_some() { taper.unwrap_or_default() } else { [0.0; 2] };
    let from = if sides.is_some() { frame.origin } else { origin };
    let topology = topology_of(&shape, &segments, frame, from, lean).explain("extrude", || format!("topology of {summary}"))?;
    // A profile below OCCT's tolerance collapses: a wall missing, or fewer faces than walls and caps for one simple profile.
    if let [Profile { holes, .. }] = profiles
        && holes.is_empty()
    {
        let roles: HashSet<&str> = topology.faces.iter().map(|f| unnumbered(&f.role)).collect();
        let missing = segments.iter().any(|s| !roles.contains(format!("side:{}", s.curve_id()).as_str()));
        // Two drafted sides that lean differently grow two walls per curve.
        let walls = match sides.as_deref() {
            Some([a, b]) if (a.1 + b.1).abs() > 1e-9 => 2,
            _ => 1,
        };
        if missing || topology.faces.len() != walls * segments.len() + 2 {
            let names: Vec<&str> = topology.faces.iter().map(|f| f.role.as_str()).collect();
            let why = format!("the extrusion has faces [{}], not {} walls and two caps (a profile side below tolerance?)", names.join(", "), segments.len());
            return Err(not_built("extrude", why, format!("{}-curve profile", segments.len())));
        }
    }
    Ok((shape, topology))
}

/// The solid of all profiles, joined where they touch.
fn solid(profiles: &[Profile], frame: &Frame, origin: Vec3, length: f64, sides: Option<&[Side]>, summary: &str, given: &str) -> Result<Shape> {
    let closes = || format!("{TAPER_CLOSES}{TAPER_HINT}");
    let mut solid: Option<Shape> = None;
    for p in profiles {
        let face = || -> Result<Shape> {
            let holes = p.holes.iter().map(|h| loop_wire(h, frame, origin, true, summary)).collect::<Result<Vec<_>>>()?;
            Ok(flat_face(&loop_wire(&p.outer, frame, origin, false, summary)?, &holes)?)
        };
        // Straight: one prism over the whole span. Tapered: each side drafted from the plane on its own, then joined there.
        let pieces = match sides {
            Some(sides) => {
                sides.iter().map(|side| drafted(prism(&face()?, scale(frame.normal, side.0))?, origin, frame.normal, *side)).collect::<Result<Vec<_>>>()?
            }
            None => vec![prism(&face()?, scale(frame.normal, length))?],
        };
        for piece in pieces {
            solid = Some(match solid {
                None => piece,
                Some(so_far) => {
                    let invalid = || {
                        not_built(
                            "extrude",
                            if sides.is_some() { closes() } else { "the extruded profiles do not join into a valid solid".into() },
                            format!("{summary}, extent {given}"),
                        )
                    };
                    merged_fuse(&so_far, &piece, invalid)?
                }
            });
        }
    }
    let Some(shape) = solid else { return Err(refused("extrude", "no profile to extrude", summary)) };
    if sides.is_some() && (solid_count(&shape)? < 1 || !shape.is_valid()?) {
        return Err(not_built("extrude", closes(), given));
    }
    Ok(shape)
}

/// A point of the sketch plane in space.
pub fn world(frame: &Frame, origin: Vec3, p: Vec2) -> Vec3 {
    along(along(origin, frame.x_dir, p[0]), frame.y_dir, p[1])
}

/// A closed loop as one wire: a line, a three-point arc, a whole circle or a B-spline per sketch curve, so that each curve
/// grows exactly one wall. A hole runs the other way round from its outer loop: an outline traced from outside already
/// does, a circle is turned by its axis.
fn loop_wire(l: &ProfileLoop, frame: &Frame, origin: Vec3, hole: bool, summary: &str) -> Result<Shape> {
    let at = |p: Vec2| world(frame, origin, p);
    if let [ProfileSegment::Circle { center, r, .. }] = l.segments[..] {
        return Ok(wire(&[circle(at(center), frame.normal.map(|x| if hole { -x } else { x }), r)?])?);
    }
    let alone = || refused("extrude", "a circle is a loop on its own", summary);
    let (first, _) = l.segments.first().and_then(ProfileSegment::ends).ok_or_else(alone)?;
    let mut from = first;
    let mut edges = Vec::new();
    for (i, s) in l.segments.iter().enumerate() {
        // Consecutive pieces meet at one point, and the loop closes exactly at its start.
        let (_, end) = s.ends().ok_or_else(alone)?;
        let to = if i + 1 == l.segments.len() { first } else { end };
        edges.push(match s {
            ProfileSegment::Arc { mid, .. } => arc(at(from), at(*mid), at(to))?,
            ProfileSegment::Bezier { pieces, weights, .. } => bezier_edge(pieces, weights.as_deref(), at, from, to)?,
            _ => line(at(from), at(to))?,
        });
        from = to;
    }
    Ok(wire(&edges)?)
}

/// A free-form segment as one edge: its Bézier pieces as one B-spline whose inner knots have the degree's multiplicity, so
/// that the curve grows one wall. Its first and last poles are where the wire's neighbours meet it.
fn bezier_edge(pieces: &[Vec<Vec2>], weights: Option<&[Vec<f64>]>, at: impl Fn(Vec2) -> Vec3, from: Vec2, to: Vec2) -> Result<Shape> {
    let degree = pieces.iter().map(|p| p.len().saturating_sub(1)).max().unwrap_or(0);
    let (mut poles, mut all) = (Vec::new(), Vec::new());
    for (k, piece) in pieces.iter().enumerate() {
        let (p, w) = profile::elevate(piece, weights.and_then(|w| w.get(k)), degree);
        let skip = usize::from(k > 0);
        poles.extend(p.into_iter().skip(skip));
        all.extend(w.into_iter().skip(skip));
    }
    if let [first, .., last] = &mut poles[..] {
        (*first, *last) = (from, to);
    }
    let n = pieces.len();
    let knots: Vec<(f64, i32)> = (0..=n).map(|i| (i as f64, if i == 0 || i == n { degree as i32 + 1 } else { degree as i32 })).collect();
    let poles: Vec<Vec3> = poles.into_iter().map(at).collect();
    Ok(spline(&poles, if weights.is_some() { &all } else { &[] }, &knots, degree)?)
}

/// A straight prism with its walls leaned: positive leans each wall outward, so the far end is larger and a hole's far end
/// smaller. OCCT's own angle leans the other way. The caps stay as they are.
fn drafted(prism: Shape, origin: Vec3, normal: Vec3, (reach, deg): Side) -> Result<Shape> {
    if deg == 0.0 {
        return Ok(prism);
    }
    let faces = faces_of(&prism)?;
    let mut walls = Vec::new();
    for f in &faces {
        if !(dot(f.normal()?, normal).abs() > 1.0 - 1e-9) {
            walls.push(f);
        }
    }
    let pull = scale(normal, if reach < 0.0 { -1.0 } else { 1.0 });
    draft(&prism, &walls, origin, pull, (-deg * PI) / 180.0).map_err(|e| match e.code {
        nuocad_kernel_occt::Code::NotBuilt => not_built("extrude", format!("{TAPER_CLOSES}{TAPER_HINT}"), format!("taper {}°", number(deg))),
        _ => e.into(),
    })
}

/// `top` is the cap whose outward normal is the frame's, `bottom` the one that faces against it, `side:<curve>` the wall
/// grown from that curve. A drafted wall lies off its curve by its height times the taper's tangent.
fn topology_of(shape: &Shape, segments: &[&ProfileSegment], frame: &Frame, origin: Vec3, taper: [f64; 2]) -> Result<Topology> {
    let faces = faces_named(shape, |_, f| {
        // Only a flat face is a cap: a cone's normal comes with the length of its radius, not 1.
        if f.is_plane()? {
            let toward = dot(f.normal()?, frame.normal);
            if toward > 1.0 - 1e-6 {
                return Ok("top".into());
            }
            if toward < -1.0 + 1e-6 {
                return Ok("bottom".into());
            }
        }
        let d = sub(f.face_point(0.5, 0.5)?, origin);
        let q = [dot(d, frame.x_dir), dot(d, frame.y_dir)];
        let h = dot(d, frame.normal);
        let off = (h * ((if h < 0.0 { taper[0] } else { taper[1] }) * PI / 180.0).tan()).abs();
        let (mut best, mut least) = (0, f64::INFINITY);
        for (i, s) in segments.iter().enumerate() {
            let d = (profile::distance(s, q) - off).abs();
            if d < least {
                (best, least) = (i, d);
            }
        }
        Ok(format!("side:{}", segments[best].curve_id()))
    })?;
    named_topology(shape, faces)
}
