//! `revolve` and `revolveProfiles`: sections turned about an axis in their plane.

use super::pipe::in_range;
use super::turn::{outline_middle, revolve_turn, span_text, turned_face_point, turned_faces};
use crate::boolean::merged_fuse;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::names::{faces_named, named_topology, seams_named};
use crate::parts::{solid_count, strict_inside_point};
use crate::wires::{in_space, loop_wire};
use crate::{IDENTITY, MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{ProfileSegment, Revolve, RevolveProfiles, Topology, Vec2, Vec3};
use nuocad_kernel_geom::js::{hypot, number};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{along, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Revolved, Shape, flat_face, revolved};
use std::f64::consts::PI;

pub fn revolve(Revolve { section, frame, axis, angle }: &Revolve) -> Result<(Shape, Topology)> {
    let angle = angle.0;
    let segments = &section.segments;
    let summary = format!("a {}-piece section turned {}°", segments.len(), number(angle));
    let no = |why: String| -> Fault { refused("revolve", why, summary.clone()) };
    if segments.is_empty() {
        return Err(no("the section needs at least one piece".into()));
    }
    let drawn: Vec<f64> = segments.iter().flat_map(profile::numbers).collect();
    let placed = std::iter::once(angle).chain(frame.origin).chain(axis.origin).chain(axis.direction);
    if !in_range(placed.chain(drawn.iter().copied())) {
        return Err(no(format!("the section, the axis and the angle must be finite and within ±{} mm", number(MODELLING_RANGE_MM))));
    }
    if !(angle > 0.0 && angle <= 360.0) {
        return Err(no("the angle must be more than 0 and at most 360 degrees".into()));
    }
    let len = hypot(&axis.direction);
    if !(len > 0.0) {
        return Err(no("the axis needs a direction".into()));
    }
    let ahead = [axis.direction[0] / len, axis.direction[1] / len];
    // Every point of the section on one side of the axis (a piece may lie on it).
    let side_of = |q: Vec2| (q[0] - axis.origin[0]) * -ahead[1] + (q[1] - axis.origin[1]) * ahead[0];
    let sides: Vec<f64> = segments.iter().flat_map(profile::samples).map(side_of).collect();
    let tol = 1e-9 * drawn.iter().fold(1.0, |most: f64, x| most.max(x.abs()));
    let side = if sides.iter().any(|x| *x > tol) { 1.0 } else { -1.0 };
    if sides.iter().any(|d| d * side < -tol) {
        return Err(no("the section crosses the axis: it must lie on one side of it".into()));
    }
    let axis_at = in_space(frame, axis.origin);
    let axis_dir = unit_or_zero(along(scale(frame.x_dir, ahead[0]), frame.y_dir, ahead[1]));
    let build = || -> Result<(Shape, Vec<String>)> {
        let face = flat_face(&loop_wire(section, |p| in_space(frame, p), frame.normal)?, &[])?;
        let Revolved { shape, ends } = trace::stage("turn", || revolved(&face, axis_at, axis_dir, (angle * PI) / 180.0))?;
        trace::built(&shape);
        if !trace::check("the turned section is a valid solid", solid_count(&shape)? != 0 && trace::stage("check", || shape.is_valid())?) {
            return Err(not_built("revolve", "the turned section is not a valid solid", summary.clone()));
        }
        // A face turned from a section piece: one of its points turned back into the section's plane lies on that piece.
        let across = [-ahead[1] * side, ahead[0] * side];
        let back = |p: Vec3| -> Vec2 {
            let d = sub(p, axis_at);
            let a = dot(d, axis_dir);
            let r = length(along(d, axis_dir, -a));
            [axis.origin[0] + ahead[0] * a + across[0] * r, axis.origin[1] + ahead[1] * a + across[1] * r]
        };
        let all: Vec<&ProfileSegment> = segments.iter().collect();
        let off_axis: Vec<&ProfileSegment> = segments.iter().filter(|s| profile::samples(s).iter().any(|q| side_of(*q).abs() > tol)).collect();
        let candidates = if off_axis.is_empty() { all } else { off_axis };
        let mut roles = Vec::new();
        for f in crate::parts::faces_of(&shape)? {
            let cap = if angle < 360.0 { ends.iter().position(|c| c.as_ref().is_some_and(|c| c.is_same(&f))) } else { None };
            roles.push(match cap {
                Some(k) => ["start", "end"][k].to_owned(),
                None => {
                    let q = match strict_inside_point(&f, None)? {
                        Some(p) => back(p),
                        None => turned_face_point(&f, back)?,
                    };
                    format!("side:{}", profile::nearest(&candidates, q).curve_id())
                }
            });
        }
        Ok((shape, roles))
    };
    let (shape, roles) = build().explain("revolve", || summary.clone())?;
    let topology = faces_named(&shape, |k, _| Ok(roles[k].clone())).and_then(|faces| named_topology(&shape, faces));
    let topology = topology.explain("revolve", || format!("topology of {summary}"))?;
    Ok((shape, topology))
}

pub fn revolve_profiles(RevolveProfiles { profiles, frame, axis, span }: &RevolveProfiles) -> Result<(Shape, Topology)> {
    let segments: Vec<&ProfileSegment> = profiles.iter().flat_map(|p| std::iter::once(&p.outer).chain(&p.holes)).flat_map(|l| &l.segments).collect();
    let summary = format!("{} profile(s), {} curves, {}", profiles.len(), segments.len(), span_text(span));
    let Some(first) = profiles.first() else { return Err(refused("revolve", "no profile to revolve", summary)) };
    let turn = revolve_turn(&segments, frame, axis, span, &summary, || outline_middle(&first.outer), "the profile crosses the revolve axis")?;
    let invalid = || not_built("revolve", "the turned profile is not a valid solid", summary.clone());
    let build = || -> Result<(Shape, Topology)> {
        let mut whole: Option<Shape> = None;
        for p in profiles {
            let at = |q: Vec2| in_space(frame, q);
            let outer = loop_wire(&p.outer, at, frame.normal)?;
            let holes = p.holes.iter().map(|h| loop_wire(h, at, scale(frame.normal, -1.0))).collect::<Result<Vec<_>>>()?;
            let solid = turn.of(&flat_face(&outer, &holes)?)?;
            whole = Some(match whole {
                None => solid,
                Some(so_far) => merged_fuse(&so_far, &solid, invalid)?,
            });
        }
        // A copy with topology of its own.
        let shape = whole.ok_or_else(invalid)?.transformed(&IDENTITY)?;
        trace::built(&shape);
        if !trace::check("the turned profile is a valid solid", solid_count(&shape)? != 0 && trace::stage("check", || shape.is_valid())?) {
            return Err(invalid());
        }
        let topology = seams_named(&shape, named_topology(&shape, turned_faces(&shape, &turn, &segments, frame)?)?)?;
        Ok((shape, topology))
    };
    build().explain("revolve", || summary.clone())
}
