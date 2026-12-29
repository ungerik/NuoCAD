//! `screwSweep`: a section turned about an axis as it runs along it.

use super::walls::{Expected, motion_face, moved_cap, sewn_solid};
use crate::fault::{Explain, Fault, Result, refused};
use crate::limits::{in_range, incomplete_curve, too_short};
use crate::names::topology_by_roles;
use crate::wires::in_space;
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{ScrewSweep, Topology, Vec2};
use nuocad_kernel_geom::helix::{screw_check, screw_frame, screw_walls, section_curves, section_polygon};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_geom::profile;
use nuocad_kernel_occt::{Integration, Shape};
use std::f64::consts::PI;

/// Most turns one helical sweep makes: a face per section piece and turn, and what a boolean on it costs, grow with them.
const MAX_TURNS: f64 = 200.0;

pub fn screw_sweep(ScrewSweep { section, frame, axis, pitch, turns }: &ScrewSweep) -> Result<(Shape, Topology)> {
    let (pitch, turns) = (*pitch, *turns);
    let summary = format!("a {}-piece section, pitch {} mm, {} turns", section.segments.len(), number(pitch), number(turns));
    let no = |why: String| -> Fault { refused("coil", why, summary.clone()) };
    if section.segments.is_empty() {
        return Err(no("the section needs at least one piece".into()));
    }
    let placed = [frame.origin, frame.x_dir, frame.y_dir, frame.normal, axis.origin, axis.direction];
    let numbers = placed.into_iter().flatten().chain([pitch, pitch * turns]).chain(section.segments.iter().flat_map(profile::numbers));
    if !in_range(numbers) {
        return Err(no(format!("the section, the axis and the height must be finite and within ±{} mm", number(MODELLING_RANGE_MM))));
    }
    if !(turns > 0.0 && turns <= MAX_TURNS) {
        return Err(no(format!("the turns must be more than 0 and at most {}", number(MAX_TURNS))));
    }
    if let Some(tiny) = too_short(&section.segments) {
        return Err(no(format!("piece {} is shorter than {} mm", tiny.curve_id(), number(MIN_LENGTH_MM))));
    }
    if let Some(why) = incomplete_curve(&section.segments) {
        return Err(no(why));
    }
    let f = screw_frame(axis.origin, axis.direction).ok_or_else(|| no("the axis has no direction".into()))?;
    let place = |p: Vec2| in_space(frame, p);
    let curves = section_curves(section);
    let volume = trace::stage("check the section", || screw_check(&f, &section_polygon(&curves), place, frame.normal, pitch, turns)).map_err(no)?;
    let build = || -> Result<(Shape, Topology)> {
        let mut walls = Vec::new();
        for w in screw_walls(&f, &curves, place, pitch, turns) {
            walls.push((motion_face("coil", &w.role, &w.poles, w.curve, &w.motion)?, w.role));
        }
        for (role, t) in [("start", 0.0), ("end", turns * 2.0 * PI)] {
            let at = |p: Vec2| f.point(f.coordinates(place(p)), pitch, t);
            walls.push((moved_cap("coil", section, at, frame.normal, role, &summary)?, role.into()));
        }
        let expected = Expected { volume, within: 0.01 * volume };
        let (shape, roles) = sewn_solid("coil", &summary, &expected, |s| Ok(s.volume_by(Integration::FixedOrder)?.0), &walls)?;
        let topology = topology_by_roles(&shape, &roles)?;
        Ok((shape, topology))
    };
    build().explain("coil", || summary.clone())
}
