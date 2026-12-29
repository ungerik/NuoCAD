//! Strips of straight lines off a chain of edges. Translated from `ruledSurface`, `rulingAt`, `rulingCircle` and `lineMeet`
//! of src/kernel/replicad.ts.

use super::edges::{circle_of, edge_chain, point_word};
use super::join::{Named, closed_shells_solid, shell_of};
use super::topology::{Placed, carried_topology, face_points};
use super::{Op, Source};
use crate::fault::{Explain, Result};
use crate::parts::size_of;
use crate::trace;
use nuocad_kernel_api::{NamedPoint, RuledMode, RuledOptions, Vec3};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_geom::vec3::{add, along, cross, dist, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Kind, Shape, arc, circle, line, lofted, near_edge, planar_loop_face, sewn};
use std::collections::HashMap;
use std::f64::consts::PI;

/// The unit ruling where the edge runs along `t` (unit, in the chain's direction), the face's normal is `n` and `out` (unit)
/// points away from the face, square to the edge.
fn ruling_at(options: &RuledOptions, t: Vec3, n: Vec3, out: Vec3, op: Op) -> Result<Vec3> {
    let mut dir = match options.mode {
        RuledMode::Normal => n,
        RuledMode::Tangent => out,
        RuledMode::Direction { direction } => unit_or_zero(direction),
        RuledMode::Angle { angle, reference } => {
            let r0 = reference.map_or(n, unit_or_zero);
            let r = unit_or_zero(sub(r0, scale(t, dot(r0, t))));
            if length(r) < 0.5 {
                return Err(op.refused("the reference direction runs along an edge"));
            }
            let mut w = cross(t, r);
            if dot(w, add(out, n)) < 0.0 {
                w = scale(w, -1.0);
            }
            along(scale(r, angle.0.cos()), w, angle.0.sin())
        }
    };
    if options.flip {
        dir = scale(dir, -1.0);
    }
    if length(cross(dir, t)) < 1e-6 {
        return Err(op.refused("the strip would run along an edge: pick another direction"));
    }
    Ok(dir)
}

/// Where two lines (a point and a direction each) meet; none when they are parallel or pass apart by more than `tol`.
fn line_meet(a: Vec3, da: Vec3, b: Vec3, db: Vec3, tol: f64) -> Option<Vec3> {
    let w = sub(a, b);
    let (aa, bb, ab, aw, bw) = (dot(da, da), dot(db, db), dot(da, db), dot(da, w), dot(db, w));
    let den = aa * bb - ab * ab;
    if den < 1e-12 * aa * bb {
        return None;
    }
    let (s, u) = ((ab * bw - bb * aw) / den, (aa * bw - ab * aw) / den);
    let (p, q) = (along(a, da, s), along(b, db, u));
    (dist(p, q) <= tol).then(|| scale(add(p, q), 0.5))
}

/// A picked edge with the faces beside it, in the direction of the chain.
struct Strip {
    edge: Shape,
    beside: Vec<usize>,
    at: Vec3,
    forward: bool,
}

impl Strip {
    fn share(&self, u: f64) -> f64 {
        if self.forward { u } else { 1.0 - u }
    }
    fn point(&self, u: f64) -> Result<Vec3> {
        Ok(self.edge.point_at(self.share(u))?)
    }
    fn tangent(&self, u: f64) -> Result<Vec3> {
        Ok(scale(unit_or_zero(self.edge.tangent_at(self.share(u))?), if self.forward { 1.0 } else { -1.0 }))
    }
}

#[derive(Clone, Copy)]
struct Ruling {
    p: Vec3,
    r: Vec3,
    t: Vec3,
}

/// A straight edge with one ruling all along makes a flat strip, its far edge a line; an arc whose rulings' ends lie on a
/// circle about its axis an exact one, its far edge that circle; any other has a far curve of its own.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Far {
    Line,
    Arc,
    Free,
}

struct Plan {
    far: Far,
    samples: Vec<Ruling>,
    start: Vec3,
    end: Vec3,
}

impl Plan {
    fn first(&self) -> Ruling {
        self.samples[0]
    }
    fn last(&self) -> Ruling {
        self.samples[self.samples.len() - 1]
    }
}

pub fn ruled(source: Source, at: &[Vec3], options: &RuledOptions) -> Result<Named> {
    let kind = match options.mode {
        RuledMode::Normal => "normal",
        RuledMode::Tangent => "tangent",
        RuledMode::Angle { .. } => "angle",
        RuledMode::Direction { .. } => "direction",
    };
    let summary = format!("{} edges, distance {}, {kind}{}", at.len(), number(options.distance), if options.flip { ", flipped" } else { "" });
    ruled_surface(source, at, options, Op { name: "ruled", input: &summary }).explain("ruled", || summary.clone())
}

fn ruled_surface(source: Source, at: &[Vec3], options: &RuledOptions, op: Op) -> Result<Named> {
    let d = options.distance;
    if !(d > 0.0 && d < 1e6) {
        return Err(op.refused("the distance must be positive and finite"));
    }
    if at.is_empty() {
        return Err(op.refused("pick the edges of a chain"));
    }
    if matches!(options.mode, RuledMode::Angle { angle, .. } if !(angle.0.abs() <= 2.0 * PI)) {
        return Err(op.refused("the angle must be finite, a full turn at most"));
    }
    let size = size_of(source.shape)?;
    let tol = (size * 1e-6).max(1e-6);
    let faces = source.shape.explore(Kind::Face)?;
    let mut strips = strips_of(&faces, at, tol, op)?;
    let closed = ordered(&mut strips, tol, op)?;
    let sides = sides_of(&strips, &faces, closed, options.face.map(|k| k as usize), size, op)?;
    let mut plans = strips.iter().zip(&sides).map(|(s, side)| planned(s, &faces[side.0], side.1, options, tol, op)).collect::<Result<Vec<_>>>()?;
    mitre(&mut plans, closed, tol, op)?;
    for (s, p) in strips.iter().zip(&plans) {
        if p.far == Far::Line && dot(sub(p.end, p.start), p.first().t) <= tol {
            return Err(op.refused(format!("the strip on the edge at {} is cut back to nothing by its corners", point_word(s.at))));
        }
    }
    // The strips, each on its own, then sewn along the side edges they share.
    let role = |p: Vec3| source.topology.edges.iter().find(|e| dist(e.midpoint, p) <= tol.max(1e-5)).map_or("edge", |e| &e.role);
    let (mut pieces, mut made, mut named) = (Vec::new(), Vec::new(), Vec::new());
    for (s, p) in strips.iter().zip(&plans) {
        let piece = trace::stage("rule", || strip_of(s, p, d, op))?;
        for f in piece.explore(Kind::Face)? {
            made.push(Placed { at: face_points(&f)?, role: format!("ruled({})", role(s.at)) });
        }
        named.push(NamedPoint { at: s.at, role: role(s.at).into() });
        pieces.push(piece);
    }
    let sewn = trace::stage("sew", || sewn(&pieces.iter().collect::<Vec<_>>(), tol.max(1e-6) * 10.0))?;
    let out = if options.solid { closed_shells_solid(&sewn)? } else { shell_of(&sewn.explore(Kind::Face)?)? };
    if !trace::check("the strips are a valid shape", out.is_valid()?) {
        return Err(op.not_built("the strips make no valid surface (do they cross?)"));
    }
    let topology = carried_topology(&out, &made, &named, (tol * 10.0).max(1e-5))?;
    Ok((out, topology))
}

/// Each picked edge with the faces beside it.
fn strips_of(faces: &[Shape], at: &[Vec3], tol: f64, op: Op) -> Result<Vec<Strip>> {
    let edges =
        faces.iter().map(|f| f.explore(Kind::Edge)?.into_iter().map(|e| Ok((e.middle()?, e))).collect::<Result<Vec<_>>>()).collect::<Result<Vec<_>>>()?;
    let mut out: Vec<Strip> = Vec::new();
    for &p in at {
        let (mut edge, mut beside): (Option<&Shape>, _) = (None, Vec::new());
        for (k, own) in edges.iter().enumerate() {
            let Some((_, e)) = own.iter().find(|(mid, _)| dist(*mid, p) <= tol) else { continue };
            if edge.is_none_or(|x| x.is_same(e)) {
                edge.get_or_insert(e);
                beside.push(k);
            }
        }
        let edge = edge.ok_or_else(|| op.refused(format!("no edge of the body at {}", point_word(p))))?.clone();
        out.push(Strip { edge, beside, at: p, forward: true });
    }
    for (i, s) in out.iter().enumerate() {
        if out[..i].iter().any(|o| o.edge.is_same(&s.edge)) {
            return Err(op.refused(format!("the edge at {} is picked twice", point_word(s.at))));
        }
    }
    Ok(out)
}

/// Puts the strips in the order of their chain. Whether it closes.
fn ordered(strips: &mut Vec<Strip>, tol: f64, op: Op) -> Result<bool> {
    let ends = strips.iter().map(|s| Ok(s.edge.ends()?)).collect::<Result<Vec<_>>>()?;
    let chain = edge_chain(&ends, tol.max(1e-5)).ok_or_else(|| op.refused("the edges do not make one chain: pick edges that meet end to end"))?;
    let mut had: Vec<Option<Strip>> = std::mem::take(strips).into_iter().map(Some).collect();
    strips.extend(chain.order.iter().filter_map(|(k, forward)| had[*k].take().map(|s| Strip { forward: *forward, ..s })));
    Ok(chain.closed)
}

fn normal_at(face: &Shape, p: Vec3) -> Result<Vec3> {
    Ok(unit_or_zero(face.normal_near(p)?))
}

/// The face each edge takes its directions from: the picked face where it borders the edge; with none beside the chain, the
/// face beside the most edges; carried on to an edge without one from a neighbour across the corner they share, as the face
/// whose normal there is nearest the neighbour's. With it 1, or -1 where the way square to the edge points into the face.
fn sides_of(strips: &[Strip], faces: &[Shape], closed: bool, picked: Option<usize>, size: f64, op: Op) -> Result<Vec<(usize, f64)>> {
    let n = strips.len();
    let mut chosen: Vec<Option<usize>> = strips.iter().map(|s| picked.filter(|k| s.beside.contains(k))).collect();
    if chosen.iter().all(Option::is_none) {
        let mut count: HashMap<usize, usize> = HashMap::new();
        strips.iter().flat_map(|s| &s.beside).for_each(|k| *count.entry(*k).or_default() += 1);
        chosen = strips.iter().map(|s| s.beside.iter().copied().max_by_key(|k| (count[k], std::cmp::Reverse(*k)))).collect();
    }
    for _ in 0..n {
        let mut changed = false;
        for j in 0..n {
            if chosen[j].is_some() {
                continue;
            }
            let before = if j > 0 { Some(j - 1) } else { closed.then_some(n - 1) };
            let after = if j + 1 < n { Some(j + 1) } else { closed.then_some(0) };
            for (k, u) in [(before, 0.0), (after, 1.0)] {
                let Some(face) = k.and_then(|k| chosen[k]) else { continue };
                let p = strips[j].point(u)?;
                let want = normal_at(&faces[face], p)?;
                let (mut best, mut most) = (None, f64::NEG_INFINITY);
                for f in &strips[j].beside {
                    let like = dot(normal_at(&faces[*f], p)?, want);
                    if best.is_none() || like > most {
                        (best, most) = (Some(*f), like);
                    }
                }
                if best.is_some() {
                    (chosen[j], changed) = (best, true);
                    break;
                }
            }
        }
        if !changed {
            break;
        }
    }
    let eps = (size * 1e-4).max(1e-4);
    let mut out = Vec::new();
    for (s, f) in strips.iter().zip(chosen) {
        let f = f.ok_or_else(|| op.refused(format!("the edge at {} has no face beside it", point_word(s.at))))?;
        let (p, t) = (s.point(0.5)?, s.tangent(0.5)?);
        let b = unit_or_zero(cross(t, normal_at(&faces[f], p)?));
        let inside = faces[f].point_distance(along(p, b, eps))? < eps * 0.5;
        out.push((f, if inside { -1.0 } else { 1.0 }));
    }
    Ok(out)
}

/// The rulings along a strip and what they make of it.
fn planned(s: &Strip, face: &Shape, sign: f64, options: &RuledOptions, tol: f64, op: Op) -> Result<Plan> {
    let ruling = |u: f64| -> Result<Ruling> {
        let (p, t) = (s.point(u)?, s.tangent(u)?);
        let n = normal_at(face, p)?;
        let out = scale(unit_or_zero(cross(t, n)), sign);
        Ok(Ruling { p, r: ruling_at(options, t, n, out, op)?, t })
    };
    let line = s.edge.curve()?.is_line();
    let count = if line { 2 } else { 16 };
    let samples = (0..=count).map(|i| ruling(f64::from(i) / f64::from(count))).collect::<Result<Vec<_>>>()?;
    let end = |x: &Ruling| along(x.p, unit_or_zero(x.r), options.distance);
    let constant = samples.iter().all(|x| dist(unit_or_zero(x.r), unit_or_zero(samples[0].r)) < 1e-9);
    let mut far = if line && constant { Far::Line } else { Far::Free };
    if let Some((center, axis)) = circle_of(&s.edge)? {
        let place = |x: &Ruling| {
            let from = sub(end(x), center);
            let height = dot(from, axis);
            (height, length(sub(from, scale(axis, height))))
        };
        let (h0, r0) = place(&samples[0]);
        let level = samples.iter().map(place).all(|(h, r)| (h - h0).abs() < tol * 10.0 && (r - r0).abs() < tol * 10.0);
        if level && r0 > tol * 10.0 {
            far = Far::Arc;
        }
    }
    let (start, end) = (end(&samples[0]), end(&samples[samples.len() - 1]));
    Ok(Plan { far, samples, start, end })
}

/// Where neighbours' rulings agree they share the side edge; a sharp corner between flat strips is mitred: their far edges
/// extended or cut back to meet.
fn mitre(plans: &mut [Plan], closed: bool, tol: f64, op: Op) -> Result<()> {
    let n = plans.len();
    let corners = if n == 1 { 0 } else { n - usize::from(!closed) };
    for j in 0..corners {
        let (a, b) = (&plans[j], &plans[(j + 1) % n]);
        if dist(unit_or_zero(a.last().r), unit_or_zero(b.first().r)) < 1e-7 {
            continue;
        }
        let at = point_word(a.last().p);
        if a.far != Far::Line || b.far != Far::Line {
            return Err(
                op.unsupported(format!("not supported yet: mitring the corner at {at}, where a curved edge's strip meets another with a different ruling"))
            );
        }
        let meet = line_meet(a.end, a.first().t, b.start, b.first().t, (tol * 100.0).max(1e-5));
        let meet = meet.ok_or_else(|| op.refused(format!("the strips' far edges do not meet at the corner at {at}")))?;
        plans[j].end = meet;
        plans[(j + 1) % n].start = meet;
    }
    Ok(())
}

/// One strip as a face: between the edge itself, in its own direction, and its far curve.
fn strip_of(s: &Strip, plan: &Plan, d: f64, op: Op) -> Result<Shape> {
    if plan.far == Far::Line {
        let corners = [plan.first().p, plan.last().p, plan.end, plan.start];
        let sides = (0..4).map(|i| line(corners[i], corners[(i + 1) % 4])).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
        let flat = planar_loop_face(&sides.iter().collect::<Vec<_>>())?;
        return flat.ok_or_else(|| op.not_built(format!("the strip on the edge at {} is not flat", point_word(s.at))));
    }
    let mut ends: Vec<Vec3> = plan.samples.iter().map(|x| along(x.p, unit_or_zero(x.r), d)).collect();
    if !s.forward {
        ends.reverse();
    }
    let last = ends[ends.len() - 1];
    let far = match (plan.far, circle_of(&s.edge)?) {
        (Far::Arc, Some((center, axis))) if s.edge.curve()?.closed => {
            let center = along(center, axis, dot(sub(ends[0], center), axis));
            // Running the way the edge does: `ends` a quarter round says which.
            let turn = if dot(cross(sub(ends[0], center), sub(ends[ends.len() / 4], center)), axis) >= 0.0 { axis } else { scale(axis, -1.0) };
            circle(center, turn, dist(center, ends[0]))?
        }
        (Far::Arc, _) => arc(ends[0], ends[ends.len() / 2], last)?,
        _ => near_edge(&ends, (d * 1e-7).max(1e-6))?,
    };
    lofted(&[&s.edge.forward()?, &far], true)?.ok_or_else(|| op.not_built(format!("OCCT could not rule the strip on the edge at {}", point_word(s.at))))
}
