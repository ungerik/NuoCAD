//! Whether walls are what a shell is. Translated from src/kernel/replicad.ts: `shellFaces` and `checkedShell`.

use super::source::{Joint, Source, face_triangles, faces_apart, mesh_tolerance};
use super::ways::Wanted;
use super::{SHELL_TOL, slack};
use crate::fault::Result;
use crate::parts::{inside_any, normal_near, open_edge_count, spread_points};
use crate::trace;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::shell_samples::{Side, measure_triangles, solid_behind_walls};
use nuocad_kernel_geom::vec3::{along, dot};
use nuocad_kernel_occt::{Integration, Kind, Shape, Shapes};

/// What a face of one side's walls is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    /// A face of the body the wall stands on.
    Wall,
    /// What is left of an opened face or, on walls grown outward, their end beside it.
    Rim,
    /// The wall's far side.
    Offset,
    /// The side of an opening cut straight out where the opened face runs smoothly into a wall.
    Opening,
}

/// The same with the face of the source it goes with.
#[derive(Clone, Copy)]
pub struct Explained {
    pub part: Part,
    pub face: usize,
}

/// The first of some faces for which something holds.
fn first(some: &[usize], mut is: impl FnMut(usize) -> Result<bool>) -> Result<Option<usize>> {
    for k in some {
        if is(*k)? {
            return Ok(Some(*k));
        }
    }
    Ok(None)
}
/// All of them.
fn every(some: &[usize], mut is: impl FnMut(usize) -> Result<bool>) -> Result<Vec<usize>> {
    let mut out = Vec::new();
    for k in some {
        if is(*k)? {
            out.push(*k);
        }
    }
    Ok(out)
}

/// The nearest to `q` of the faces, the first of two as near.
fn nearest_of(src: &Source, some: &[usize], q: Vec3) -> Result<Option<usize>> {
    if some.len() < 2 {
        return Ok(some.first().copied());
    }
    let mut best: Option<(f64, usize)> = None;
    for k in some {
        let d = src.faces[*k].point_distance(q)?;
        if best.is_none_or(|b| (d, *k) < b) {
            best = Some((d, *k));
        }
    }
    Ok(best.map(|b| b.1))
}

/// What a face of a solid's walls is, read from where it lies; none when it is nothing a shell has.
fn explained(want: &Wanted, face: &Shape, smooth: &[usize]) -> Result<Option<Explained>> {
    let Wanted { src, t, side, .. } = *want;
    let s = side.sign();
    let Some(p) = spread_points(face, 1)?.first().copied() else { return Ok(None) };
    let n = normal_near(face, p)?;
    // The far side of a wall stands off it by the thickness, the wall's material between them.
    let foot = along(p, n, -t);
    let facing = |k: usize, q: Vec3| -> Result<f64> { Ok(dot(n, src.normal(k, q)?)) };
    let on = |k: usize, q: Vec3| -> Result<bool> { Ok(src.faces[k].point_distance(q)? < SHELL_TOL) };
    let on_surface = |k: usize, q: Vec3| -> Result<bool> { Ok(src.faces[k].surface_distance(q)? < SHELL_TOL) };
    let is = |part: Part, face: usize| Ok(Some(Explained { part, face }));
    if let Some(k) = first(&src.walls, |k| Ok(on(k, p)? && -s * facing(k, p)? > 1.0 - SHELL_TOL))? {
        return is(Part::Wall, k);
    }
    if let Some(k) = first(&src.open, |k| Ok(on(k, p)? && facing(k, p)? > 1.0 - SHELL_TOL))? {
        return is(Part::Rim, k);
    }
    if let Some(k) = first(&src.walls, |k| Ok(on(k, foot)? && s * facing(k, foot)? > 1.0 - SHELL_TOL))? {
        return is(Part::Offset, k);
    }
    // Past the edges of the face it goes with, on the surface that face is part of.
    if side == Side::Outward
        && let Some(k) = nearest_of(src, &every(&src.open, |k| Ok(facing(k, p)? > 1.0 - SHELL_TOL && on_surface(k, p)?))?, p)?
    {
        return is(Part::Rim, k);
    }
    let past = every(&src.walls, |k| Ok(on_surface(k, foot)? && (src.faces[k].surface_distance(p)? - t).abs() < SHELL_TOL))?;
    if let Some(k) = nearest_of(src, &past, foot)? {
        return is(Part::Offset, k);
    }
    // An opening has a side of its own only where the opened face runs smoothly into a wall.
    if side == Side::Inward
        && let Some(k) = nearest_of(src, &every(&src.open, |k| Ok(smooth.contains(&k) && facing(k, p)?.abs() < SHELL_TOL))?, p)?
    {
        return is(Part::Opening, k);
    }
    Ok(None)
}

/// A shell of one side of a solid's walls when it is what a shell is, each face explained; what is wrong with it when it is
/// not. Checked against what the word means, not against how OCCT made it: every face of the body that stays is there
/// whole, the other side of the walls is nowhere nearer to them than the thickness, and what lies deeper than the thickness
/// is gone. OCCT answers walls that cross or bulge, with success. `smooth`: the opened faces that run smoothly into a wall;
/// `inset`: the cavity's distance from the walls was checked before it was opened.
pub fn checked(want: &Wanted, made: &Shape, smooth: &[usize], inset: bool) -> Result<std::result::Result<Vec<Explained>, &'static str>> {
    let Wanted { src, t, side, .. } = *want;
    let inward = side == Side::Inward;
    let mut solids = made.explore(Kind::Solid)?;
    if solids.is_empty() || !made.is_valid()? {
        return Ok(Err("no valid solid"));
    }
    // The fixed-order integral: the adaptive one can run forever on a face an offset left without an area.
    let (volume, _) = made.volume_by(Integration::FixedOrder)?;
    if !(volume > 0.0) || (inward && !(volume < src.volume * (1.0 - 1e-9))) {
        return Ok(Err("no material taken away"));
    }
    let faces = made.explore(Kind::Face)?;
    let areas = faces.iter().map(Shape::area).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    if areas.iter().any(|a| !(*a > SHELL_TOL * SHELL_TOL)) {
        return Ok(Err("a face without an area"));
    }
    // Walls that touch along a line share an edge four faces meet at: such a body encloses no volume.
    if open_edge_count(made)? > 0 {
        return Ok(Err("an open edge"));
    }
    let mut said = Vec::new();
    for f in &faces {
        trace::in_time()?;
        let Some(x) = explained(want, f, smooth)? else { return Ok(Err("a face that no shell has")) };
        said.push(x);
    }
    // The walls whole: neither a hole's lost nor one cut short.
    let mut left = vec![0.0; src.faces.len()];
    for (x, area) in said.iter().zip(&areas) {
        if matches!(x.part, Part::Wall | Part::Rim) {
            left[x.face] += area;
        }
    }
    let near = |a: f64, b: f64| (a - b).abs() <= 1e-4 * b + SHELL_TOL;
    if !src.walls.iter().all(|k| near(left[*k], src.areas[*k])) {
        return Ok(Err("a wall is not whole"));
    }
    // An opened face that is still whole was not opened. A flat one's area is exact, and a slit in it may be tiny.
    if inward {
        for k in &src.open {
            let (left, area) = (left[*k], src.areas[*k]);
            if if src.faces[*k].is_plane()? { area - left < 1e-9 * area + SHELL_TOL * SHELL_TOL } else { near(left, area) } {
                return Ok(Err("a face is not opened"));
            }
        }
    }
    let that_are = |part: Part| faces.iter().zip(&said).filter(|(_, x)| x.part == part).map(|(f, _)| f.clone()).collect::<Shapes>();
    let others = that_are(Part::Offset);
    if others.is_empty() {
        return Ok(Err("no far side"));
    }
    // An opening cut straight out beside a round it runs into comes nearer to it than that, down to nothing at its end.
    if !(inset && !smooth.is_empty()) && faces_apart(&others, &src.some(&src.walls))? < t - slack(t) {
        return Ok(Err("a wall is too thin"));
    }
    // It comes nearer to no other wall: beside one that leans, straight out would cut into it.
    let straight = that_are(Part::Opening);
    let mut rounds = smooth.to_vec();
    let mut i = 0;
    while i < rounds.len() {
        for [a, b] in &src.pairs {
            for (from, to) in [(a, b), (b, a)] {
                if *from == rounds[i] && !rounds.contains(to) {
                    rounds.push(*to);
                }
            }
        }
        i += 1;
    }
    let beside = src.some(&src.walls.iter().copied().filter(|k| !rounds.contains(k)).collect::<Vec<_>>());
    if !straight.is_empty() && !beside.is_empty() && faces_apart(&straight, &beside)? < t - slack(t) {
        return Ok(Err("an opening cuts into a wall"));
    }
    let mut own = [src.solid.clone()];
    let step = (SHELL_TOL * 10.0).max(1e-3 * t);
    // Whether the shell holds a point it should not: deeper than the walls are thick.
    let left_solid = |q: Vec3, own: &mut [Shape], solids: &mut [Shape]| -> Result<bool> {
        trace::in_time()?;
        Ok(inside_any(own, q)? == inward && src.wall_shape.point_distance(q)? > t + step / 2.0 && inside_any(solids, q)? && !may_be_thicker(src, q, t, step)?)
    };
    for k in 0..src.faces.len() {
        let opened = src.is_open(k);
        for x in src.samples(k)? {
            let q = along(x.at, x.normal, side.sign() * if opened { step } else { t + step });
            if if opened && !inward { inside_any(&mut solids, q)? } else { left_solid(q, &mut own, &mut solids)? } {
                return Ok(Err("material deeper than the walls are thick"));
            }
        }
    }
    // Every face as large as its triangles, and the body as they enclose it: OCCT can cut a face along the wrong edges and
    // call it valid, and its area and the body's volume are then another shape's.
    let fine = mesh_tolerance(t, src.size);
    let meshed = face_triangles(made, fine)?;
    let told: Vec<(f64, f64)> = meshed.iter().map(|f| measure_triangles(f)).collect();
    for ((f, area), (drawn, _)) in faces.iter().zip(&areas).zip(&told) {
        // Triangles cut the corners of a round outline, by their tolerance along its length, and flatten a bent face.
        let mut outline = 0.0;
        for e in f.explore(Kind::Edge)? {
            outline += e.length()?;
        }
        let off = outline * fine + area * if f.is_plane()? { 1e-6 } else { 0.03 } + SHELL_TOL;
        if (drawn - area).abs() > off {
            return Ok(Err("a face is not as large as its triangles"));
        }
    }
    let enclosed = told.iter().fold(0.0, |sum, m| sum + m.1);
    let skin = areas.iter().fold(0.0, |sum, a| sum + a);
    if (enclosed - volume).abs() > skin * fine + 1e-4 * volume {
        return Ok(Err("the body is not what its triangles enclose"));
    }
    // The same all over the walls: a room OCCT left solid is a sound body in itself, and may lie between those points.
    let flat = src.first_wall(|k| Ok(!src.faces[k].is_plane()?))?.is_none();
    let more = if flat { t * 0.01 } else { 5.0 * fine };
    for q in solid_behind_walls(&src.triangles(t)?, &src.walls, &meshed, side, t, more) {
        if left_solid(q, &mut own, &mut solids)? {
            return Ok(Err("a room was left solid"));
        }
    }
    Ok(Ok(said))
}

/// Where two walls turn away from each other, their far sides meet sharp, farther from the edge between them than the
/// thickness; beside an opened face that leans, a wall's far side runs on past the wall's own edge. Only there, right
/// beside that edge, may the walls be thicker.
fn may_be_thicker(src: &Source, at: Vec3, t: f64, step: f64) -> Result<bool> {
    for Joint { edge, faces: [a, b] } in &src.joints {
        let walls: Vec<usize> = [*a, *b].into_iter().filter(|k| src.walls.contains(k)).collect();
        if walls.is_empty() {
            continue;
        }
        let far = edge.point_distance(at)?;
        if far > 10.0 * t {
            continue;
        }
        let mid = edge.middle()?;
        let turn = dot(src.normal(*a, mid)?, src.normal(*b, mid)?);
        let corner = if walls.len() == 2 { 2.0 / 0.0_f64.max((1.0 + turn) / 2.0).sqrt() } else { 1.5 / 0.0_f64.max(1.0 - turn * turn).sqrt() };
        if !(far <= corner * t) {
            continue;
        }
        let mut beside = true;
        for k in walls {
            let d = src.faces[k].surface_distance(at)?;
            beside &= d < t + step / 2.0 || d.is_infinite();
        }
        if beside {
            return Ok(true);
        }
    }
    Ok(false)
}
