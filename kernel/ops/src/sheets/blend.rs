//! A sheet between two open chains of edges. Translated from `blendSurface` of src/kernel/replicad.ts.

use super::edges::{Beside, edge_beside, edge_chain, name_of_two, point_word};
use super::fill::{holds, only_face, planar_fill};
use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points};
use super::{Op, Source};
use crate::fault::{Explain, Result};
use crate::parts::size_of;
use crate::trace;
use nuocad_kernel_api::{NamedPoint, PatchContinuity, Vec3};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_geom::vec3::{add, along, cross, dist, dot, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Filling, Shape, line};

/// One end of a blend.
#[derive(Clone, Copy)]
pub struct End<'a> {
    pub source: Source<'a>,
    pub edges: &'a [Vec3],
    pub continuity: PatchContinuity,
    /// The end of the chain nearer to this point is its start.
    pub seam: Option<Vec3>,
}

/// How near two ends of the chains are one point.
const TOL: f64 = 1e-6;

/// A chain found on its body, from its start to its end.
struct Side {
    /// As they were picked.
    found: Vec<Beside>,
    /// Their places in `found`, along the chain.
    order: Vec<usize>,
    start: Vec3,
    end: Vec3,
    continuity: PatchContinuity,
}

impl Side {
    fn turn(&mut self) {
        std::mem::swap(&mut self.start, &mut self.end);
        self.order.reverse();
    }
    fn middle(&self) -> Vec3 {
        scale(self.found.iter().fold([0.0; 3], |m, f| add(m, f.mid)), 1.0 / self.found.len() as f64)
    }
    fn ordered(&self) -> impl DoubleEndedIterator<Item = &Beside> {
        self.order.iter().map(|k| &self.found[*k])
    }
}

pub const fn continuity_word(c: PatchContinuity) -> &'static str {
    match c {
        PatchContinuity::G0 => "g0",
        PatchContinuity::G1 => "g1",
        PatchContinuity::G2 => "g2",
    }
}

/// `bulge` makes each end fuller: the cubic's tangent at that end is the gap × (1 + bulge). `name` names the failures, for a
/// match builds its surface here.
pub fn blend(from: End, to: End, bulge: [f64; 2], name: &'static str) -> Result<Named> {
    let bulging = if bulge == [0.0; 2] { String::new() } else { format!(", bulge {}/{}", number(bulge[0]), number(bulge[1])) };
    let summary = format!("{} + {} edges, {}/{}{bulging}", from.edges.len(), to.edges.len(), continuity_word(from.continuity), continuity_word(to.continuity));
    blended(from, to, bulge, Op { name, input: &summary }).explain(name, || summary.clone())
}

fn side_of(side: End, word: &str, other: &[Vec3], op: Op) -> Result<Side> {
    if side.edges.is_empty() {
        return Err(op.refused(format!("`{word}` names no edge")));
    }
    // The other chain's middle: where a solid's edge has two faces beside it, the blend leaves the one whose surface runs on
    // across the edge toward it (two box tops facing each other leave their tops).
    let toward = scale(other.iter().fold([0.0; 3], |m, p| add(m, *p)), 1.0 / other.len().max(1) as f64);
    let mut found = Vec::new();
    for at in side.edges {
        found.push(edge_beside(side.source, *at, toward)?.ok_or_else(|| op.refused(format!("no edge of the `{word}` body at {}", point_word(*at))))?);
    }
    for (i, f) in found.iter().enumerate() {
        if found[..i].iter().any(|g| g.edge.is_same(&f.edge)) {
            return Err(op.refused(format!("the `{word}` edge at {} is picked twice", point_word(side.edges[i]))));
        }
    }
    let size = size_of(side.source.shape)?;
    let chain = edge_chain(&found.iter().map(|f| f.ends).collect::<Vec<_>>(), (size * 1e-6).max(1e-5));
    let chain = chain.ok_or_else(|| op.refused(format!("the `{word}` edges do not make one chain: pick edges that meet end to end")))?;
    if chain.closed {
        return Err(op.unsupported(format!("not supported yet: a closed `{word}` chain (a blend between two loops); blend open chains")));
    }
    let ((first, ahead), (last, on)) = (chain.order[0], chain.order[chain.order.len() - 1]);
    let (start, end) = (found[first].ends[usize::from(!ahead)], found[last].ends[usize::from(on)]);
    let mut out = Side { order: chain.order.iter().map(|x| x.0).collect(), start, end, continuity: side.continuity, found };
    if side.seam.is_some_and(|s| dist(out.end, s) < dist(out.start, s)) {
        out.turn();
    }
    Ok(out)
}

fn blended(from: End, to: End, bulge: [f64; 2], op: Op) -> Result<Named> {
    let a = side_of(from, "from", to.edges, op)?;
    let mut b = side_of(to, "to", from.edges, op)?;
    // Start to start: as the seams say, else the pairing whose joining lines are shorter (the blend does not twist).
    let seamed = from.seam.is_some() && to.seam.is_some();
    if !seamed && dist(a.start, b.start) + dist(a.end, b.end) > dist(a.start, b.end) + dist(a.end, b.start) {
        b.turn();
    }
    let joined = |p: Vec3, q: Vec3| if dist(p, q) <= TOL { Ok(None) } else { line(p, q).map(Some) };
    let (over, back) = (joined(a.end, b.end)?, joined(b.start, a.start)?);
    if over.is_none() && back.is_none() {
        return Err(op.refused("the two chains run along each other: nothing to span"));
    }
    let span = dist(a.start, a.end).max(dist(b.start, b.end)).max(dist(a.start, b.start));
    let face = trace::stage("fill", || spanned(&a, &b, [over.as_ref(), back.as_ref()], bulge, span, op))?;
    let shape = shell_of(std::slice::from_ref(&face))?;
    // Seams at opposite ends cross the joining lines: the fill folds onto itself.
    if !trace::check("the blend does not fold onto itself", shape.area()? > span * span * 1e-6) {
        return Err(op.refused("the blend folds onto itself: its joining lines cross (pick seams at the chains' matching ends)"));
    }
    let made = [Placed { at: face_points(&face)?, role: "blend".into() }];
    let named: Vec<_> = a.found.iter().chain(&b.found).map(|f| NamedPoint { at: f.mid, role: name_of_two("blend", &f.role) }).collect();
    let topology = carried_topology(&shape, &made, &named, 1e-3)?;
    Ok((shape, topology))
}

fn spanned(a: &Side, b: &Side, lines: [Option<&Shape>; 2], [bulge_a, bulge_b]: [f64; 2], span: f64, op: Op) -> Result<Shape> {
    // Round the loop: `from` start to end, across, `to` end to start, back.
    let mut round: Vec<Shape> = a.ordered().map(|f| f.edge.clone()).collect();
    round.extend(lines[0].cloned());
    round.extend(b.ordered().rev().map(|f| f.edge.clone()));
    round.extend(lines[1].cloned());
    // A loop in one plane is that plane exactly when every face it meets above g0 lies in the plane too.
    if let Some(flat) = planar_fill(&round, false)? {
        let n = unit_or_zero(flat.normal()?);
        let mut fits = true;
        for side in [a, b].into_iter().filter(|s| s.continuity != PatchContinuity::G0) {
            for f in &side.found {
                fits = fits && f.face.is_plane()? && dot(unit_or_zero(f.face.normal()?), n).abs() > 1.0 - 1e-9;
            }
        }
        trace::tried("the loop's plane", if fits { "taken" } else { "a face beside it leaves it" });
        if fits {
            return only_face(&flat, op);
        }
    }
    let mut fill = Filling::new()?;
    // OCCT's filling holds each chain's tangent plane but not which way across it the blend leaves: it passes through points
    // of the cubic (Hermite) blend between stations paired along both chains, leaving each chain along the face beside it
    // continued across the edge (g0: straight toward the other chain), as long as the gap.
    let eps = (span * 1e-4).max(1e-4);
    let (at_a, at_b) = (Stations::along(a, b.middle(), eps)?, Stations::along(b, a.middle(), eps)?);
    for s in 1..=5 {
        let s = f64::from(s) / 6.0;
        let ((pa, out_a), (pb, out_b)) = (at_a.at(s)?, at_b.at(s)?);
        let gap = dist(pa, pb);
        if gap <= TOL {
            continue;
        }
        let across = unit_or_zero(sub(pb, pa));
        let ta = scale(if a.continuity == PatchContinuity::G0 { across } else { out_a }, gap * (1.0 + bulge_a));
        let tb = scale(if b.continuity == PatchContinuity::G0 { scale(across, -1.0) } else { out_b }, gap * (1.0 + bulge_b));
        for t in [0.25_f64, 0.5, 0.75] {
            let (t2, t3) = (t * t, t * t * t);
            let (h00, h10, h01, h11) = (2.0 * t3 - 3.0 * t2 + 1.0, t3 - 2.0 * t2 + t, -2.0 * t3 + 3.0 * t2, t3 - t2);
            // Leaving a along ta, arriving at b against tb, which leaves b toward a.
            fill.point(along(along(along(scale(pa, h00), ta, h10), pb, h01), tb, -h11))?;
        }
    }
    for side in [a, b] {
        for f in &side.found {
            fill.edge(&f.edge, if holds(side.continuity, op)? { Some(&f.face) } else { None }, true)?;
        }
    }
    for l in lines.into_iter().flatten() {
        fill.edge(l, None, true)?;
    }
    let made = fill.shape()?.ok_or_else(|| op.not_built("OCCT's filling could not span the two chains"))?;
    only_face(&made, op)
}

/// Points along a chain by their share of its length, each with the way the face beside it goes on across the chain.
struct Stations<'a> {
    /// Each edge, whether it runs along the chain, and its length.
    edges: Vec<(&'a Beside, bool, f64)>,
    total: f64,
    toward: Vec3,
    eps: f64,
}

impl<'a> Stations<'a> {
    fn along(side: &'a Side, toward: Vec3, eps: f64) -> Result<Self> {
        let (mut running, mut edges) = (side.start, Vec::new());
        for f in side.ordered() {
            let forward = dist(f.ends[0], running) <= dist(f.ends[1], running);
            running = f.ends[usize::from(forward)];
            edges.push((f, forward, f.edge.length()?));
        }
        Ok(Self { total: edges.iter().fold(0.0, |m, x| m + x.2), edges, toward, eps })
    }
    fn at(&self, s: f64) -> Result<(Vec3, Vec3)> {
        let (mut left, mut k) = (s * self.total, 0);
        while k + 1 < self.edges.len() && left > self.edges[k].2 {
            left -= self.edges[k].2;
            k += 1;
        }
        let (f, forward, length) = self.edges[k];
        let u = (left / length).clamp(0.0, 1.0);
        let share = if forward { u } else { 1.0 - u };
        let p = f.edge.point_at(share)?;
        let t = scale(unit_or_zero(f.edge.tangent_at(share)?), if forward { 1.0 } else { -1.0 });
        let mut out = unit_or_zero(cross(t, unit_or_zero(f.face.normal_near(p)?)));
        // Off the face beside, away from it; on a seam the face lies both ways, and the side toward the other chain is the
        // one the surface continues on.
        let on_face = |step: f64| -> Result<bool> { Ok(f.face.point_distance(along(p, out, step))? < self.eps * 0.5) };
        let ahead = on_face(self.eps)?;
        let behind = ahead && on_face(-self.eps)?;
        if if behind { dot(out, sub(self.toward, p)) < 0.0 } else { ahead } {
            out = scale(out, -1.0);
        }
        Ok((p, out))
    }
}
