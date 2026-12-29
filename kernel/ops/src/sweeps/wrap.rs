//! `wrap`: a flat sketch laid round a cylindrical wall and raised or sunk into a solid. Translated from `wrap`, `wrapMap`,
//! `curvePieces`, `wallLoop` and `wrapTopology` of src/kernel/replicad.ts.

use super::walls::or_not_built;
use crate::boolean::merged_fuse;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::limits::{in_range, short_of_weights, too_short};
use crate::names::{faces_named, named_topology};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{CylinderAxis, Frame, ProfileLoop, ProfileSegment, Topology, Vec2, Vec3, Wrap};
use nuocad_kernel_geom::js::{hypot, number};
use nuocad_kernel_geom::profile::{self, bezier_at, elevate};
use nuocad_kernel_geom::vec3::{cross, dot, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{CurveOn, Integration, Loft, Shape, cylinder, holed_face_on, sewn_shells, solid_from_shell, wire_on};
use std::f64::consts::PI;

/// How a sketch lies on a wall: the direction from the axis to the line the sketch's plane touches (`radial`), and the affine
/// map from sketch coordinates to the wall's (u, v), u the angle round the axis from `radial` towards axis × radial (arc length
/// over the radius), v the height along the axis from the wall's origin.
struct Laid {
    axis: Vec3,
    radial: Vec3,
    tangent: Vec3,
    /// u = m[0] x + m[1] y + m[2], v = m[3] x + m[4] y + m[5].
    m: [f64; 6],
}

fn laid(frame: &Frame, wall: &CylinderAxis) -> Laid {
    let axis = unit_or_zero(wall.axis);
    let off = sub(frame.origin, wall.origin);
    let radial = scale(unit_or_zero(frame.normal), if dot(off, frame.normal) < 0.0 { -1.0 } else { 1.0 });
    let tangent = cross(axis, radial);
    let r = wall.radius;
    let m =
        [dot(frame.x_dir, tangent) / r, dot(frame.y_dir, tangent) / r, dot(off, tangent) / r, dot(frame.x_dir, axis), dot(frame.y_dir, axis), dot(off, axis)];
    Laid { axis, radial, tangent, m }
}

/// A Bézier piece with its weights.
type Piece = (Vec<Vec2>, Vec<f64>);
/// A sketch curve as rational Bézier pieces of one degree, end to end.
struct WallCurve {
    degree: usize,
    pieces: Vec<Piece>,
}

/// A line is one piece, an arc or a circle quarter turns at most, a free-form segment its own pieces raised to one degree.
fn curve_pieces(s: &ProfileSegment, from: Vec2, to: Vec2) -> WallCurve {
    let (c, circle, ccw) = match s {
        ProfileSegment::Line { .. } => return WallCurve { degree: 1, pieces: vec![(vec![from, to], vec![1.0, 1.0])] },
        ProfileSegment::Bezier { pieces, weights, .. } => {
            let degree = pieces.iter().map(|p| p.len() - 1).max().unwrap_or(1);
            let weight = |k: usize| weights.as_ref().and_then(|w| w.get(k)).map(Vec::as_slice);
            let mut pieces: Vec<Piece> = pieces.iter().enumerate().map(|(k, p)| elevate(p, weight(k), degree)).collect();
            if let Some(p) = pieces.first_mut().and_then(|p| p.0.first_mut()) {
                *p = from;
            }
            if let Some(p) = pieces.last_mut().and_then(|p| p.0.last_mut()) {
                *p = to;
            }
            return WallCurve { degree, pieces };
        }
        ProfileSegment::Circle { center, r, .. } => (*center, Some(*r), true),
        ProfileSegment::Arc { center, ccw, .. } => (*center, None, *ccw),
    };
    let r = circle.unwrap_or_else(|| hypot(&[from[0] - c[0], from[1] - c[1]]));
    let a0 = (from[1] - c[1]).atan2(from[0] - c[0]);
    let sweep = if circle.is_some() {
        2.0 * PI
    } else {
        let a1 = (to[1] - c[1]).atan2(to[0] - c[0]);
        // A whole turn for none.
        let turn = |x: f64| Some((x % (2.0 * PI) + 2.0 * PI) % (2.0 * PI)).filter(|x| *x != 0.0).unwrap_or(2.0 * PI);
        if ccw { turn(a1 - a0) } else { -turn(a0 - a1) }
    };
    let n = (sweep.abs() / (PI / 2.0) - 1e-9).ceil().max(1.0) as usize;
    let half = sweep / (2 * n) as f64;
    let at = |a: f64, rr: f64| [c[0] + rr * a.cos(), c[1] + rr * a.sin()];
    let piece = |k: usize| {
        let t0 = a0 + (sweep * k as f64) / n as f64;
        let start = if k == 0 { from } else { at(t0, r) };
        let end = if k + 1 == n { to } else { at(t0 + 2.0 * half, r) };
        (vec![start, at(t0 + half, r / half.cos()), end], vec![1.0, half.cos(), 1.0])
    };
    WallCurve { degree: 2, pieces: (0..n).map(piece).collect() }
}

/// A loop's curves in the wall's (u, v), counter-clockwise there for an outline and clockwise for a hole.
fn wall_loop(section: &ProfileLoop, map: &Laid, hole: bool) -> Vec<CurveOn> {
    let start = match &section.segments[0] {
        ProfileSegment::Circle { center, r, .. } => [center[0] + r, center[1]],
        ProfileSegment::Line { from, .. } | ProfileSegment::Arc { from, .. } | ProfileSegment::Bezier { from, .. } => *from,
    };
    let last = section.segments.len() - 1;
    let mut from = start;
    let [a, b, cu, d, e, f] = map.m;
    let mut curves = Vec::new();
    for (i, s) in section.segments.iter().enumerate() {
        let to = match s.ends() {
            None => from,
            Some(_) if i == last => start,
            Some((_, to)) => to,
        };
        let mut c = curve_pieces(s, from, to);
        for p in c.pieces.iter_mut().flat_map(|q| &mut q.0) {
            *p = [a * p[0] + b * p[1] + cu, d * p[0] + e * p[1] + f];
        }
        curves.push(c);
        from = to;
    }
    // The loop's turning in (u, v), from points along each piece.
    let mut area = 0.0;
    let mut before: Option<Vec2> = None;
    for (points, weights) in curves.iter().flat_map(|c| &c.pieces) {
        for i in 0..=8 {
            let p = bezier_at(points, Some(weights), f64::from(i) / 8.0);
            if let Some(q) = before {
                area += q[0] * p[1] - p[0] * q[1];
            }
            before = Some(p);
        }
    }
    if (area > 0.0) == hole {
        curves.reverse();
        for c in &mut curves {
            c.pieces.reverse();
            for (points, weights) in &mut c.pieces {
                points.reverse();
                weights.reverse();
            }
        }
    }
    curves.into_iter().map(joined).collect()
}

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
    if let Some(why) = short_of_weights(segments.iter().copied()) {
        return Err(no(why));
    }
    if loops().any(|l| l.segments.is_empty()) {
        return Err(no("every loop needs at least one curve".into()));
    }
    let map = laid(frame, wall);
    // The outline of each profile first, turned so that the face on the wall is its inside.
    let placed: Vec<Vec<Vec<CurveOn>>> =
        profiles.iter().map(|p| std::iter::once(wall_loop(&p.outer, &map, false)).chain(p.holes.iter().map(|h| wall_loop(h, &map, true))).collect()).collect();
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
    let [a, b, c, d, e, f] = map.m;
    let det = a * e - b * d;
    let faces = faces_named(shape, |_, face| {
        let w = sub(face.face_point(0.5, 0.5)?, wall.origin);
        let h = dot(w, map.axis);
        let across = sub(w, scale(map.axis, h));
        let rho = hypot(&across);
        let on = |r: f64| (rho - r).abs() <= 1e-6 * r.max(1.0);
        if on(to) {
            return Ok("outer".into());
        }
        if on(from) {
            return Ok("inner".into());
        }
        // Back to the sketch: the angle round from the line the sketch touches, and the height.
        let u = dot(across, map.tangent).atan2(dot(across, map.radial));
        let q = [(e * (u - c) - b * (h - f)) / det, (a * (h - f) - d * (u - c)) / det];
        Ok(format!("side:{}", profile::nearest(segments, q).curve_id()))
    })?;
    named_topology(shape, faces)
}
