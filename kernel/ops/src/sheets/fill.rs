//! Loops of edges filled with one face. Translated from `patchEdges`, `faceFillOrder`, `planarFill`, `rimOf`, `heightFace`,
//! `inPieces` and `crownPoints` of src/kernel/replicad.ts.

use super::edges::{Beside, chained_edges, closed_loop, digits, edge_with_face, name_of_two, point_word};
use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points};
use super::{Op, Source};
use crate::fault::{Explain, Result, unsupported};
use crate::trace;
use nuocad_kernel_api::{NamedPoint, PatchContinuity, PatchEdge, Vec3};
use nuocad_kernel_geom::js::{hypot, number};
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, sub, unit_or_zero};
use nuocad_kernel_geom_solidcore::height::{DEGREE, RimPoint, Rise, height_fill, rim_corners};
use nuocad_kernel_occt::{Filling, Kind, Shape, Splitter, compound, planar_loop_face, spline_loop_face, vertex};
use std::f64::consts::PI;

/// Refuses a side held against the face beside it with its curvature. OCCT's filling reads the order as a whole number up to
/// 2 and throws on GeomAbs_G2, whose value is 3; GeomAbs_C1, whose value is 2, leaves the seam up to 0.02 mm off the edge.
pub fn holds(continuity: PatchContinuity, op: Op) -> Result<bool> {
    match continuity {
        PatchContinuity::G0 => Ok(false),
        PatchContinuity::G1 => Ok(true),
        PatchContinuity::G2 => Err(op.unsupported(
            "not supported yet: g2 against a face (this OCCT build's filling holds the tangent plane along a face's edge, not its curvature): use g1",
        )),
    }
}

/// The plane a loop of edges lies in, filled: one flat face, or none when the loop is not planar. `valid` also takes away
/// a face OCCT's checker finds broken (a boundary patch's loop that still does not close); a blend reads a folded loop's
/// face itself, by its area.
pub fn planar_fill(edges: &[Shape], valid: bool) -> Result<Option<Shape>> {
    // End to end: MakeWire skips an edge that does not meet the wire so far, and the next one that does sets it done again,
    // so a side of several edges given against the loop would leave a hole in it.
    match planar_loop_face(&chained_edges(edges)?)? {
        Some(face) if !valid || face.is_valid()? => Ok(Some(face)),
        _ => Ok(None),
    }
}

/// The one face of a fill.
pub fn only_face(filled: &Shape, op: Op) -> Result<Shape> {
    let mut faces = filled.explore(Kind::Face)?;
    match (faces.pop(), faces.len()) {
        (Some(face), 0) => Ok(face),
        (_, n) => Err(op.not_built(format!("the fill made {} faces, not one", if n == 0 { 0 } else { n + 1 }))),
    }
}

/// Points round a loop of edges given end to end, dense enough to fill between, with the normals of the faces beside it where
/// they are to be met.
fn rim_of(chain: &[Side]) -> Result<Vec<RimPoint>> {
    let count = 32.max(192_usize.div_ceil(chain.len()));
    let shared = |p: Vec3, ends: &[Vec3; 2]| dist(p, ends[0]).min(dist(p, ends[1]));
    let [a, b] = chain[0].at.ends;
    let mut end = if chain.len() > 1 && shared(b, &chain[1].at.ends) >= shared(a, &chain[1].at.ends) { b } else { a };
    let mut out = Vec::new();
    for (side, Side { at: b, continuity }) in chain.iter().enumerate() {
        let forward = dist(b.ends[0], end) <= dist(b.ends[1], end);
        end = b.ends[usize::from(forward)];
        let places: Vec<f64> = (0..count).map(|k| k as f64 / count as f64).map(|s| if forward { s } else { 1.0 - s }).collect();
        for at in b.edge.points_at(&places)? {
            let normal = if *continuity == PatchContinuity::G0 { None } else { Some(b.face.normal_near(at)?) };
            out.push(RimPoint { at, normal, side });
        }
    }
    Ok(out)
}

/// The corners of the points' box.
fn box_of(points: &[Vec3]) -> [Vec3; 2] {
    let of = |least: f64, pick: fn(f64, f64) -> f64| std::array::from_fn(|k| points.iter().map(|p| p[k]).fold(least, pick));
    [of(f64::INFINITY, f64::min), of(f64::NEG_INFINITY, f64::max)]
}

/// The furthest off its loop, and off the faces beside it (rad), a height field may lie.
const FIELD_GAP_MM: f64 = 1e-3;
const FIELD_LEAN: f64 = (0.5 * PI) / 180.0;

/// The loop of a chain's edges filled by a height field over its plane and trimmed to the edges; none where none meets them
/// closely.
fn height_face(chain: &[Side], rim: &[RimPoint], points: &[Vec3], crown: f64) -> Result<Option<Shape>> {
    if chain.iter().any(|s| s.continuity == PatchContinuity::G2) {
        return Ok(None);
    }
    let Some(fill) = height_fill(rim, points, crown).filter(|f| !(f.gap > FIELD_GAP_MM || f.lean > FIELD_LEAN)) else { return Ok(None) };
    let edges: Vec<_> = chain.iter().map(|s| &s.at.edge).collect();
    for reversed in [false, true] {
        let Some(face) = spline_loop_face(&fill.poles, &fill.knots, DEGREE, &edges, reversed)? else { return Ok(None) };
        if face.is_valid()? {
            return Ok(Some(face));
        }
        trace::tried(if reversed { "the height field inside its loop turned over" } else { "the height field inside its loop" }, "not a sound face");
    }
    Ok(None)
}

/// A side of a loop to fill, cut into pieces of equal length in its parameter, each on its own piece of the face beside it.
/// OCCT's filling builds its first surface from the sides and runs wild on fewer than four.
fn in_pieces(side: &Side, count: usize, op: Op) -> Result<Vec<Side>> {
    let at: Vec<f64> = (1..count).map(|k| k as f64 / count as f64).collect();
    let cutters = side.at.edge.points_at(&at)?.into_iter().map(vertex).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    let made = op.or_not_built(Splitter::new(&[&side.at.face], &[&compound(&cutters)?], 0.0), "OCCT could not cut the surface")?;
    let (faces, mut images) = (made.shape()?.explore(Kind::Face)?, made.image(&side.at.edge)?);
    // An edge that was not cut comes back as its own image. Today's adapter counts it as none, and so refuses a loop of four
    // or more edges that run smoothly on, whose sides need no cut.
    images.retain(|m| !m.is_same(&side.at.edge));
    match &faces[..] {
        [face] if images.len() == count => {
            Ok(images.into_iter().map(|edge| Side { at: Beside { edge, face: face.clone(), ..side.at.clone() }, continuity: side.continuity }).collect())
        }
        _ => {
            let input = format!("{}: {} pieces", op.input, images.len());
            Err(Op { name: op.name, input: &input }.not_built("the loop's edge could not be cut into sides to fill between"))
        }
    }
}

/// Points a crowned fill passes through: on a 5 × 5 grid over the loop's box in the plane square to the plain fill's normal
/// (`s`, `t` the box's coordinates from 0 to 1, `size` its diagonal), the plain fill's point there moved along that normal by
/// crown × size × 16 s(1−s) t(1−t), which is nothing on the box's boundary. A point outside the loop is left out. With
/// `rise`, the loop's own, the move is crown × size × that instead.
pub fn crown_points(plain: &Shape, rim: &[Vec3], crown: f64, rise: Option<&Rise>) -> Result<Vec<Vec3>> {
    // The way up is the loop's normal turned so that its largest component is positive, whichever way the fill faces.
    let m = unit_or_zero(plain.normal()?);
    let largest = m.iter().fold(0.0, |a: f64, x| if x.abs() > a.abs() { *x } else { a });
    let n = if largest < 0.0 { m.map(|x| -x) } else { m };
    let c: Vec3 = std::array::from_fn(|i| rim.iter().fold(0.0, |s, p| s + p[i]) / rim.len() as f64);
    let helper = if n[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    let a = unit_or_zero(cross(n, helper));
    let b = cross(n, a);
    let span = |way: Vec3| rim.iter().map(|p| dot(sub(*p, c), way)).fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], x| [lo.min(x), hi.max(x)]);
    let ([a0, a1], [b0, b1]) = (span(a), span(b));
    let size = hypot(&[a1 - a0, b1 - b0]);
    let range = plain.range()?;
    let mut out = Vec::new();
    for i in 1..=5 {
        for j in 1..=5 {
            let (s, t) = (f64::from(i) / 6.0, f64::from(j) / 6.0);
            let on_plane = along(along(c, a, a0 + s * (a1 - a0)), b, b0 + t * (b1 - b0));
            let [u, v] = plain.parameters(on_plane)?;
            let q = plain.face_point((u - range.u[0]) / (range.u[1] - range.u[0]), (v - range.v[0]) / (range.v[1] - range.v[0]))?;
            if plain.point_distance(q)? < 1e-6 {
                // Multiplied in this order: OCCT's filling turns a last digit of a point into another approximation, and a
                // step recorded before keeps the digits of its shape.
                out.push(along(q, n, rise.map_or(crown * size * 16.0 * s * (1.0 - s) * t * (1.0 - t), |r| crown * size * r.at(q))));
            }
        }
    }
    if out.is_empty() {
        return Err(unsupported("patchEdges", "not supported yet: crowning a patch whose loop the fill cannot keep clear", format!("crown {}", number(crown))));
    }
    Ok(out)
}

/// One side of a loop that is filled.
struct Side {
    at: Beside,
    continuity: PatchContinuity,
}

/// What a loop is filled with.
#[derive(Clone, Copy)]
pub struct PatchBy<'a> {
    pub points: &'a [Vec3],
    pub crown: f64,
    /// Built as before upstream's change of the crown.
    pub as_saved: bool,
}

pub fn patch_edges(sources: &[Source], edges: &[PatchEdge], by: PatchBy) -> Result<Named> {
    let summary = format!("{} edges, {} points, crown {}", edges.len(), by.points.len(), number(by.crown));
    let op = Op { name: "patchEdges", input: &summary };
    if edges.is_empty() {
        return Err(op.refused("no edge to patch"));
    }
    if !(-0.9..=3.0).contains(&by.crown) {
        return Err(op.refused("the crown must be between -0.9 and 3"));
    }
    patched(sources, edges, by, op).explain("patchEdges", || summary.clone())
}

fn patched(sources: &[Source], edges: &[PatchEdge], by: PatchBy, op: Op) -> Result<Named> {
    // Each picked edge on the source it lies on, with the face beside it, for its name and to be tangent to.
    let mut found: Vec<Side> = Vec::new();
    for pick in edges {
        let mut hit = None;
        for s in sources {
            hit = edge_with_face(*s, pick.at)?;
            if hit.is_some() {
                break;
            }
        }
        let at = hit.ok_or_else(|| op.refused(format!("no edge of the bodies at {}", point_word(pick.at))))?;
        found.push(Side { at, continuity: pick.continuity });
    }
    for (i, f) in found.iter().enumerate() {
        if found[..i].iter().any(|g| g.at.edge.is_same(&f.at.edge)) {
            return Err(op.refused(format!("the edge at {} is picked twice", point_word(edges[i].at))));
        }
    }
    let named: Vec<_> = found.iter().map(|f| NamedPoint { at: f.at.mid, role: name_of_two("patch", &f.at.role) }).collect();
    let order = closed_loop(&found.iter().map(|f| f.at.ends).collect::<Vec<_>>());
    let order = order.ok_or_else(|| op.refused("the edges do not form one closed loop: pick every edge round the opening, end to end"))?;
    let face = trace::stage("fill", || filled(&found, &order, by, op))?;
    let shape = shell_of(std::slice::from_ref(&face))?;
    let made = [Placed { at: face_points(&face)?, role: "patch".into() }];
    let topology = carried_topology(&shape, &made, &named, 1e-3)?;
    Ok((shape, topology))
}

fn filled(found: &[Side], order: &[usize], PatchBy { points, crown, as_saved }: PatchBy, op: Op) -> Result<Shape> {
    // A loop in one plane, met at g0 with no points, is that plane exactly, whatever the crown.
    if found.iter().all(|f| f.continuity == PatchContinuity::G0) && points.is_empty() {
        let flat = planar_fill(&order.iter().map(|i| found[*i].at.edge.clone()).collect::<Vec<_>>(), false)?;
        trace::tried("the loop's plane", if flat.is_some() { "taken" } else { "it lies in none" });
        if let Some(flat) = flat {
            return only_face(&flat, op);
        }
    }
    // A rim of one edge has no sides to span between, and a crown is one rise of the loop's own shape: both are a height
    // field over the loop's plane, where the loop has one.
    let chain: Vec<Side> = order.iter().map(|i| Side { at: found[*i].at.clone(), continuity: found[*i].continuity }).collect();
    let rim = if as_saved && found.len() > 1 { Vec::new() } else { rim_of(&chain)? };
    let ring = found.len() == 1 || (!as_saved && rim_corners(&rim) < 3);
    if ring || (crown != 0.0 && !as_saved) {
        let field = height_face(&chain, &rim, points, crown)?;
        trace::tried("a height field over the loop's plane", if field.is_some() { "taken" } else { "none meets the loop closely" });
        if let Some(field) = field {
            return only_face(&field, op);
        }
    }
    let mut cut = Vec::new();
    if ring {
        for f in found {
            cut.extend(in_pieces(f, 4_usize.div_ceil(found.len()), op)?);
        }
    }
    let sides = if ring { &cut } else { found };
    // The crowned fill passes through the plain one's points moved by the bump instead of `points`.
    let fill = |through: &[Vec3]| -> Result<Shape> {
        let mut made = Filling::new()?;
        for Side { at, continuity } in sides {
            made.edge(&at.edge, if holds(*continuity, op)? { Some(&at.face) } else { None }, true)?;
        }
        for p in through {
            made.point(*p)?;
        }
        made.shape()?.ok_or_else(|| op.not_built("OCCT's filling could not span the loop"))
    };
    let plain = fill(points)?;
    // OCCT's filling says nothing when it runs wild between its sides and points: no fill reaches far past its loop, and a
    // crowned one no further past the plain one than the crown lifts it.
    let samples: Vec<Vec3> = chain.iter().flat_map(|f| f.at.samples.iter().copied()).collect();
    let [low, high] = box_of(&samples);
    let size = dist(low, high);
    let tame = |face: &Shape, within: &[Vec3], past: f64| -> Result<Vec<Vec3>> {
        if as_saved {
            return Ok(Vec::new());
        }
        let (reach, room) = (face.bounds()?, box_of(within));
        let far = (0..3).map(|k| (room[0][k] - reach[0][k]).max(reach[1][k] - room[1][k])).fold(f64::NEG_INFINITY, f64::max);
        if !trace::check("the fill ends near its loop", far <= past || far.is_nan()) {
            let far = digits(far, 3);
            return Err(
                op.not_built(format!("the fill runs {far} mm past where it should end: patch the opening in parts, or change the continuity or the crown"))
            );
        }
        Ok(reach.to_vec())
    };
    let plain_reach = tame(&plain, &[&samples[..], points].concat(), 0.5 * size)?;
    if crown == 0.0 {
        return only_face(&plain, op);
    }
    let rise = if as_saved { None } else { Rise::of(&rim.iter().map(|r| r.at).collect::<Vec<_>>()) };
    let all: Vec<Vec3> = found.iter().flat_map(|f| f.at.samples.iter().copied()).collect();
    let crowned = fill(&crown_points(&plain, &all, crown, rise.as_ref())?)?;
    tame(&crowned, &[&samples[..], &plain_reach].concat(), (1.1 * crown.abs() + 0.02) * size)?;
    only_face(&crowned, op)
}
