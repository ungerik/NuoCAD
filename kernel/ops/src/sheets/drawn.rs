//! Sheets from a sketch's open and closed curves. Translated from `extrudeSheet`, `revolveSheet`, `sweepSheet`, `loftSheet`,
//! `extentSpan`, `facingOut`, `facesOut` and `sheetFacesOut` of src/kernel/replicad.ts.

use super::Op;
use super::drawn_names::{lofted_names, revolved_names, swept_names, wall_names};
use super::join::{Named, closed_shells_solid};
use crate::extrude::extent_text;
use crate::fault::{Explain, Result};
use crate::names::unnumbered;
use crate::parts::{faces_of, together};
use crate::sweeps::pipe::{Drawn, DrawnWire, chain_closed, check_sweep, faces_by_point, mitred_or_carried, nearest_face, on_plane, spine_of, swept_sheet};
use crate::sweeps::turn::{Turn, farthest_from, revolve_turn, span_text};
use crate::wires::{chain_wire, in_space};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{
    Direction, Extent, ExtrudeSheet, Frame, LoftSheet, PlacedChain, ProfileSegment, RevolveSheet, SegmentChain, SheetOptions, SweepSheet, SweepSheetOptions,
    Vec2, Vec3,
};
use nuocad_kernel_geom::js::{hypot, json_numbers, number};
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{along, cross, dot, length, scale};
use nuocad_kernel_occt::{Kind, Loft, Shape, prism};

/// The curves of all chains, checked: at least one in each chain, none too short to make a face.
fn curves_of(chains: &[SegmentChain], verb: &str, makes: &str, op: Op) -> Result<Vec<ProfileSegment>> {
    if chains.is_empty() || chains.iter().any(Vec::is_empty) {
        return Err(op.refused(format!("no curves to {verb}")));
    }
    let segments = chains.concat();
    // A curve below OCCT's tolerance collapses its wall: the sheet would come out without it.
    if let Some(tiny) = segments.iter().find(|s| profile::curve_length(s) < MIN_LENGTH_MM) {
        return Err(op.refused(format!("curve {} is shorter than {} mm, so it would {makes}", tiny.curve_id(), number(MIN_LENGTH_MM))));
    }
    Ok(segments)
}

/// A direction of a frame's plane in space.
fn turned_out(frame: &Frame, v: Vec2) -> Vec3 {
    along(scale(frame.x_dir, v[0]), frame.y_dir, v[1])
}

/// A sheet as the body: `solid`: each shell that closes a solid; else a copy with parts of its own.
fn finished(sheets: &[Shape], solid: bool) -> Result<Shape> {
    let whole = together(sheets)?;
    if solid { closed_shells_solid(&whole) } else { Ok(whole.transformed(&[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0])?) }
}

/// Where along the normal an extent starts and how far it runs.
fn span_of(extent: &Extent) -> (f64, f64) {
    match extent {
        Extent::Symmetric { distance } => (-distance / 2.0, *distance),
        Extent::Span { low, high, .. } => (*low, high - low),
        Extent::Distance { distance, direction } => (if *direction == Direction::Negative { -distance } else { 0.0 }, *distance),
    }
}

pub fn extrude_sheet(ExtrudeSheet { chains, frame, extent }: &ExtrudeSheet) -> Result<Named> {
    let summary = format!("{} chain(s), {} curves", chains.len(), chains.iter().map(Vec::len).sum::<usize>());
    let op = Op { name: "extrudeSheet", input: &summary };
    let segments = curves_of(chains, "extrude", "grow no wall", op)?;
    let (start, height) = span_of(extent);
    let given = extent_text(extent);
    let of_extent = Op { input: &given, ..op };
    if !(height >= MIN_LENGTH_MM) {
        return Err(of_extent.refused(format!("extent must be at least {} mm", number(MIN_LENGTH_MM))));
    }
    // OCCT does not return on an infinite or a far too long prism, nor on a zero direction.
    let origin = along(frame.origin, frame.normal, start);
    let mut numbers = vec![height];
    numbers.extend(origin);
    numbers.extend(segments.iter().flat_map(profile::drawn_numbers));
    if !numbers.iter().all(|x| x.is_finite()) {
        return Err(of_extent.refused("extent, origin and curves must be finite"));
    }
    if numbers.iter().any(|x| x.abs() > MODELLING_RANGE_MM) {
        return Err(of_extent.refused(format!("extent, origin and curves must lie within ±{} mm", number(MODELLING_RANGE_MM))));
    }
    if !(length(frame.normal) > 0.5) {
        return Err(Op { input: &json_numbers(&frame.normal), ..op }.refused("the frame's normal must be a unit vector"));
    }
    let base = Frame { origin, ..*frame };
    // One prism per chain, each turned to face the way upstream's walls face; several chains make one body.
    let grown = |chain: &SegmentChain| -> Result<Shape> {
        let wire = chain_wire("extrudeSheet", chain, |p| in_space(&base, p), frame.normal, &summary)?;
        let sheet = trace::stage("extrude", || prism(&wire, scale(frame.normal, height)))?;
        if walls_face_out(&sheet, chain, &base)? { Ok(sheet) } else { Ok(sheet.reversed()?) }
    };
    let shape = chains.iter().map(grown).collect::<Result<Vec<_>>>().and_then(|sheets| together(&sheets));
    let shape = shape.explain("extrudeSheet", || format!("{summary}, extent {given}"))?;
    trace::built(&shape);
    let topology = wall_names(&shape, &segments, &base, height).explain("extrudeSheet", || format!("topology of {summary}"))?;
    if let Some(missing) = segments.iter().find(|s| !topology.faces.iter().any(|f| unnumbered(&f.role).strip_prefix("side:") == Some(s.curve_id()))) {
        let roles = topology.faces.iter().map(|f| f.role.as_str()).collect::<Vec<_>>().join(", ");
        return Err(op.not_built(format!("the sheet has faces [{roles}], none grown from curve {} (a curve below tolerance?)", missing.curve_id())));
    }
    Ok((shape, topology))
}

/// Whether an extruded chain's walls face the way upstream's do: the curve's direction crossed with the frame's normal (out
/// of a profile traced counter-clockwise). OCCT's prism faces one wire one way and a full circle the other, so the first
/// face is read, and the whole shell turned when it faces wrong.
fn walls_face_out(sheet: &Shape, chain: &[ProfileSegment], base: &Frame) -> Result<bool> {
    let faces = faces_of(sheet)?;
    let (p, n) = middle_of(&faces[0])?;
    let q = on_plane(base, p);
    let t = profile::tangent(&chain[profile::wall(chain, q, [dot(n, base.x_dir), dot(n, base.y_dir)])], q);
    Ok(dot(n, cross(turned_out(base, t), base.normal)) >= 0.0)
}

/// The middle of a face's parameters and its normal there.
fn middle_of(face: &Shape) -> Result<(Vec3, Vec3)> {
    let p = face.face_point(0.5, 0.5)?;
    Ok((p, face.normal_near(p)?))
}

pub fn revolve_sheet(RevolveSheet { chains, frame, axis, span, options }: &RevolveSheet) -> Result<Named> {
    let summary = format!("{} chain(s), {} curves, {}", chains.len(), chains.iter().map(Vec::len).sum::<usize>(), span_text(span));
    let op = Op { name: "revolve", input: &summary };
    let segments = curves_of(chains, "revolve", "turn no face", op)?;
    let build = || -> Result<Named> {
        let (mut sheets, mut turns) = (Vec::new(), Vec::new());
        for chain in chains {
            // Each chain turns toward the sketch normal from its point farthest from the axis (upstream revolved_sheet).
            let all: Vec<&ProfileSegment> = chain.iter().collect();
            let turn = revolve_turn(&all, frame, axis, span, &summary, || farthest_from(chain, axis), "the curves cross the revolve axis")?;
            let (start, end) = chain_span(chain);
            let closes = hypot(&[end[0] - start[0], end[1] - start[1]]) <= 1e-6;
            if closes && chain.iter().flat_map(profile::samples).any(|q| turn.side(q).abs() < 1e-7) {
                return Err(op.unsupported("not supported yet: a closed curve touching the revolve axis"));
            }
            let wire = chain_wire("extrudeSheet", chain, |p| in_space(frame, p), frame.normal, &summary)?;
            let sheet = turn.of(&wire)?;
            sheets.push(if options.faced && !turned_faces_out(&sheet, &turn, &all, frame)? { sheet.reversed()? } else { sheet });
            turns.push(turn);
        }
        let shape = finished(&sheets, options.solid)?;
        trace::built(&shape);
        let topology = revolved_names(&shape, &turns, chains, &segments, frame)?;
        Ok((shape, topology))
    };
    build().explain("revolve", || summary.clone())
}

/// Where a chain starts and where it ends; a circle at its point along x.
fn chain_span(chain: &[ProfileSegment]) -> (Vec2, Vec2) {
    let of = |s: &ProfileSegment| match s {
        ProfileSegment::Circle { center, r, .. } => ([center[0] + r, center[1]], [center[0] + r, center[1]]),
        _ => s.ends().unwrap_or_default(),
    };
    (chain.first().map(of).unwrap_or_default().0, chain.last().map(of).unwrap_or_default().1)
}

/// Whether a turned chain's faces face as an extruded sheet's would, turned round with the face: read on its first face.
fn turned_faces_out(sheet: &Shape, turn: &Turn, chain: &[&ProfileSegment], frame: &Frame) -> Result<bool> {
    let faces = faces_of(sheet)?;
    let (p, n) = middle_of(&faces[0])?;
    let q = turn.back(p, frame);
    let want = cross(turned_out(frame, profile::tangent(profile::nearest(chain, q), q)), frame.normal);
    Ok(dot(n, rotated(want, turn.axis, turn.angle_of(p))) >= 0.0)
}

/// `v` turned by `angle` about the unit direction `k` (Rodrigues).
fn rotated(v: Vec3, k: Vec3, angle: f64) -> Vec3 {
    let (s, c) = angle.sin_cos();
    along(along(scale(v, c), cross(k, v), s), k, dot(k, v) * (1.0 - c))
}

pub fn sweep_sheet(SweepSheet { chains, frame, path, options }: &SweepSheet) -> Result<Named> {
    let curves = chains.iter().map(Vec::len).sum::<usize>();
    let summary = format!("{} chain(s), {curves} curves, along a {}-piece path", chains.len(), path.segments.len());
    let op = Op { name: "sweep", input: &summary };
    let SweepSheetOptions { orientation, scale, faced, solid } = options;
    let build = |mitred: bool| -> Result<Named> {
        let segments = curves_of(chains, "sweep", "sweep no face", op)?;
        check_sweep(&segments.iter().collect::<Vec<_>>(), path, orientation, *scale, &summary)?;
        let made = || -> Result<Named> {
            let spine = spine_of(path)?;
            let (mut known, mut drawn, mut sheets) = (Vec::new(), Vec::new(), Vec::new());
            for chain in chains {
                let wire = chain_wire("extrudeSheet", chain, |p| in_space(frame, p), frame.normal, &summary)?;
                let of = DrawnWire { wire: &wire, segments: &chain.iter().collect::<Vec<_>>(), frame };
                let Drawn { shape, faces, rims } = swept_sheet(&spine, &of, orientation, *scale, mitred, &summary)?;
                sheets.push(if *faced && !faces_out(&shape, chain, frame)? { shape.reversed()? } else { shape });
                known.extend(faces);
                drawn.extend(rims);
            }
            let shape = finished(&sheets, *solid)?;
            trace::built(&shape);
            if !trace::check("the swept sheet is valid", trace::stage("check", || shape.is_valid())?) {
                return Err(op.not_built("the sweep crosses itself: the path bends tighter than the curves reach, or runs across itself"));
            }
            let topology = swept_names(&shape, faces_by_point(&shape, &known)?, &drawn, frame, chains, &segments)?;
            Ok((shape, topology))
        };
        made().explain("sweep", || summary.clone())
    };
    mitred_or_carried(build)
}

/// Whether a swept or lofted sheet faces as an extruded one would where its curves lie, read on the face through the first
/// curve's middle.
fn faces_out(sheet: &Shape, chain: &[ProfileSegment], frame: &Frame) -> Result<bool> {
    let first = &chain[0];
    let q = match first {
        ProfileSegment::Circle { center, r, .. } => [center[0] + r, center[1]],
        ProfileSegment::Arc { mid, .. } => *mid,
        ProfileSegment::Line { from, to, .. } => [(from[0] + to[0]) / 2.0, (from[1] + to[1]) / 2.0],
        ProfileSegment::Bezier { from, .. } => *from,
    };
    let p = in_space(frame, q);
    let want = cross(turned_out(frame, profile::tangent(first, q)), frame.normal);
    let faces = faces_of(sheet)?;
    let at = nearest_face(&faces, p, 1e-5)?.unwrap_or(0);
    Ok(dot(faces[at].normal_near(p)?, want) >= 0.0)
}

pub fn loft_sheet(LoftSheet { sections, options }: &LoftSheet) -> Result<Named> {
    let summary = format!("{} sections", sections.len());
    let op = Op { name: "loft", input: &summary };
    let [first, .., last] = &sections[..] else { return Err(op.refused("a loft needs two or more sections")) };
    let closed = chain_closed(&first.chain);
    if sections.iter().any(|s| chain_closed(&s.chain) != closed) {
        return Err(op.refused("the sections must be all open or all closed"));
    }
    lofted(sections, [first, last], closed, *options, op).explain("loft", || summary.clone())
}

fn lofted(sections: &[PlacedChain], [first, last]: [&PlacedChain; 2], closed: bool, options: SheetOptions, op: Op) -> Result<Named> {
    let wire = |s: &PlacedChain| chain_wire("extrudeSheet", &s.chain, |p| in_space(&s.frame, p), s.frame.normal, op.input);
    let wires = sections.iter().map(wire).collect::<Result<Vec<_>>>()?;
    let loft = trace::stage("loft", || Loft::new(&wires, false, sections.len() == 2))?;
    let loft = loft.ok_or_else(|| op.not_built("the kernel could not loft through the sections"))?;
    let mut sheet = loft.shape()?;
    if options.faced && !faces_out(&sheet, &first.chain, &first.frame)? {
        sheet = sheet.reversed()?;
    }
    let pieces: Vec<&ProfileSegment> = first.chain.iter().collect();
    let mut known = Vec::new();
    for e in wires[0].explore(Kind::Edge)? {
        let piece = profile::nearest(&pieces, on_plane(&first.frame, e.middle()?));
        if let Some(wall) = loft.wall_of(&e)? {
            known.push((wall, format!("side:{}", piece.curve_id())));
        }
    }
    let shape = finished(&[sheet], options.solid)?;
    trace::built(&shape);
    let topology = lofted_names(&shape, faces_by_point(&shape, &known)?, [&first.frame, &last.frame], closed)?;
    Ok((shape, topology))
}
