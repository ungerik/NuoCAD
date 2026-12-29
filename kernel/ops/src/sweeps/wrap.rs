//! `wrap`: a flat sketch laid round a cylindrical wall and raised or sunk into a solid. Translated from `wrap` and
//! `wrapTopology` of src/kernel/replicad.ts.

use super::walls::or_not_built;
use crate::boolean::merged_fuse;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::limits::{in_range, incomplete_curve, too_short};
use crate::names::{faces_named, named_topology};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{CylinderAxis, ProfileSegment, Topology, Wrap};
use nuocad_kernel_geom::js::{hypot, number};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{dot, scale, sub};
use nuocad_kernel_geom::wrap::{Laid, WallCurve, laid, wall_loop};
use nuocad_kernel_occt::{CurveOn, Integration, Loft, Shape, cylinder, holed_face_on, sewn_shells, solid_from_shell, wire_on};
use std::f64::consts::PI;

/// A curve's pieces with their joins once.
fn joined(c: WallCurve) -> CurveOn {
    let mut on = CurveOn { pieces: c.pieces.len(), degree: c.degree, ..CurveOn::default() };
    for (k, (points, weights)) in c.pieces.into_iter().enumerate() {
        let skip = usize::from(k > 0);
        on.poles.extend(&points[skip..]);
        on.weights.extend(&weights[skip..]);
    }
    on
}

pub fn wrap(Wrap { profiles, frame, wall, from, to }: &Wrap) -> Result<(Shape, Topology)> {
    let (from, to) = (*from, *to);
    let loops = || profiles.iter().flat_map(|p| std::iter::once(&p.outer).chain(&p.holes));
    let segments: Vec<&ProfileSegment> = loops().flat_map(|l| &l.segments).collect();
    let summary = format!(
        "{} profile(s), {} curves, radius {} to {} mm round a wall of radius {} mm",
        profiles.len(),
        segments.len(),
        number(from),
        number(to),
        number(wall.radius)
    );
    let no = |why: String| -> Fault { refused("wrap", why, summary.clone()) };
    if profiles.is_empty() {
        return Err(no("no profile to wrap".into()));
    }
    let placed = [wall.origin, wall.axis, frame.origin, frame.x_dir, frame.y_dir, frame.normal].into_iter().flatten();
    if !in_range([from, to, wall.radius].into_iter().chain(placed).chain(segments.iter().flat_map(|s| profile::numbers(s)))) {
        return Err(no(format!("the profiles, the frame and the wall must be finite and within ±{} mm", number(MODELLING_RANGE_MM))));
    }
    let least = number(MIN_LENGTH_MM);
    if !(wall.radius >= MIN_LENGTH_MM && from > 0.0 && to - from >= MIN_LENGTH_MM) {
        return Err(no(format!("the radii must run outward from above 0 by at least {least} mm, on a wall of at least {least} mm radius")));
    }
    if let Some(tiny) = too_short(segments.iter().copied()) {
        return Err(no(format!("profile side {} is shorter than {least} mm", tiny.curve_id())));
    }
    if let Some(why) = incomplete_curve(segments.iter().copied()) {
        return Err(no(why));
    }
    if loops().any(|l| l.segments.is_empty()) {
        return Err(no("every loop needs at least one curve".into()));
    }
    let map = laid(frame, wall);
    // The outline of each profile first, turned so that the face on the wall is its inside.
    let placed: Vec<Vec<Vec<CurveOn>>> = profiles
        .iter()
        .map(|p| {
            let on = |l, hole| wall_loop(l, &map, hole).into_iter().map(joined).collect();
            std::iter::once(on(&p.outer, false)).chain(p.holes.iter().map(|h| on(h, true))).collect()
        })
        .collect();
    for p in &placed {
        let us = || p[0].iter().flat_map(|c| &c.poles).map(|q| q[0]);
        if us().fold(f64::NEG_INFINITY, f64::max) - us().fold(f64::INFINITY, f64::min) >= 2.0 * PI - 1e-9 {
            return Err(no("a profile reaches a whole turn round the wall".into()));
        }
    }
    let invalid = || not_built("wrap", "the wrapped profiles do not make a valid solid", summary.clone());
    let shape = solid(&placed, wall, &map, [from, to], &summary, &invalid).explain("wrap", || summary.clone())?;
    trace::built(&shape);
    let sound = trace::check("the wrapped profiles are a valid shape", trace::stage("check", || shape.is_valid())?)
        && trace::check("the wrap has a volume", shape.volume_by(Integration::FixedOrder)?.0 > 0.0);
    if !sound {
        return Err(invalid());
    }
    let topology = topology_of(&shape, &segments, &map, wall, [from, to]).explain("wrap", || format!("topology of {summary}"))?;
    Ok((shape, topology))
}

/// Each profile's face on either radius and the walls between, sewn into a solid, and the solids joined.
fn solid(placed: &[Vec<Vec<CurveOn>>], wall: &CylinderAxis, map: &Laid, radii: [f64; 2], summary: &str, invalid: &impl Fn() -> Fault) -> Result<Shape> {
    let gave_up = |why: &str| not_built("wrap", why, summary);
    let surfaces = [cylinder(wall.origin, wall.axis, map.radial, radii[0])?, cylinder(wall.origin, wall.axis, map.radial, radii[1])?];
    let mut parts = Vec::new();
    for loops in placed {
        let mut wires: Vec<Vec<Shape>> = Vec::new();
        for on in &surfaces {
            let open = |curves: &Vec<CurveOn>| {
                wire_on(on, curves).map_err(|e| or_not_built(e, || not_built("wrap", "a wrapped loop did not close", format!("{} curves", curves.len()))))
            };
            wires.push(loops.iter().map(open).collect::<Result<_>>()?);
        }
        for (on, wires) in surfaces.iter().zip(&wires) {
            let face = holed_face_on(on, &wires[0], &wires[1..].iter().collect::<Vec<_>>());
            parts.push(face.map_err(|e| or_not_built(e, || gave_up("a wrapped profile did not make a face on the wall")))?);
        }
        // The side walls: each loop's curve on the one radius joined straight out to the same curve on the other.
        for (inner, outer) in wires[0].iter().zip(&wires[1]) {
            let walls = Loft::new(&[inner.clone(), outer.clone()], false, true)?;
            parts.push(walls.ok_or_else(|| gave_up("the side walls of a wrapped profile did not build"))?.shape()?);
        }
    }
    let (shells, closed) = trace::stage("sew", || sewn_shells(&parts, (wall.radius * 1e-9).max(1e-7)))?;
    if !trace::check("the wrapped profiles close", closed) {
        return Err(gave_up("the wrapped profiles did not close into solids"));
    }
    if shells.len() != placed.len() {
        return Err(gave_up(&format!("the wrapped profiles made {} closed shells, not {}", shells.len(), placed.len())));
    }
    let mut whole: Option<Shape> = None;
    for shell in &shells {
        let piece = solid_from_shell(shell)?;
        whole = Some(match whole {
            None => piece,
            Some(so_far) => merged_fuse(&so_far, &piece, invalid)?,
        });
    }
    whole.ok_or_else(invalid)
}

/// `outer` and `inner` on the two radii, and `side:<curveId>` for the wall over a curve: the curve nearest the point of the
/// sketch that the wall's middle unwraps to.
fn topology_of(shape: &Shape, segments: &[&ProfileSegment], map: &Laid, wall: &CylinderAxis, [from, to]: [f64; 2]) -> Result<Topology> {
    let faces = faces_named(shape, |_, face| {
        let w = sub(face.face_point(0.5, 0.5)?, wall.origin);
        let rho = hypot(&sub(w, scale(map.axis, dot(w, map.axis))));
        let on = |r: f64| (rho - r).abs() <= 1e-6 * r.max(1.0);
        if on(to) {
            return Ok("outer".into());
        }
        if on(from) {
            return Ok("inner".into());
        }
        let q = map.back(w);
        Ok(format!("side:{}", profile::nearest(segments, q).curve_id()))
    })?;
    named_topology(shape, faces)
}
