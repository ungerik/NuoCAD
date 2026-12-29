//! A surface body's face rebuilt to meet another body's edges. Translated from `matchSurfaceShapes`, `surfaceFoot`,
//! `faceCuts` and `cutAgain` of src/kernel/replicad.ts.

use super::blend::{End, blend};
use super::cut::split_by;
use super::edges::{Beside, edge_chain, edge_with_face, point_word};
use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points, nearest, traces_of};
use super::{Op, Source};
use crate::fault::{Explain, Fault, Result};
use crate::parts::{edges_of, size_of, solid_count};
use crate::trace;
use nuocad_kernel_api::{NamedPoint, PatchContinuity, Vec3};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_geom::vec3::{along, dist, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_geom_solidcore::side::{NoSide, SIDE_SAMPLES, SideSamples, match_side};
use nuocad_kernel_occt::{Foot, Kind, Range, Shape, compound, wire};
use std::f64::consts::PI;

/// The crowns a match tries at each end: the bridge's free knob.
const CROWNS: [f64; 5] = [-0.5, 0.0, 0.5, 1.0, 2.0];
/// Samples each way of the grid a rebuilt face is compared with the original on.
const GRID: usize = 7;
/// Two faces of the target part company at the chain when their normals differ by more than this.
const SUPPLY_DEG: f64 = 0.05;
/// How far a side cut is run past the side it starts at.
const SIDE_CUT_PAST_MM: f64 = 0.01;

/// The four sides of a face's range of parameters: least and most u, least and most v.
const SIDES: [usize; 4] = [0, 1, 2, 3];

/// The face that is rebuilt, on its own surface.
struct Own<'a> {
    face: &'a Shape,
    range: Range,
}

impl Own<'_> {
    fn point(&self, u: f64, v: f64) -> Result<Vec3> {
        Ok(self.face.surface_point([u, v])?)
    }
    /// The parameter a side lies at.
    const fn fixed(&self, side: usize) -> f64 {
        match side {
            0 => self.range.u[0],
            1 => self.range.u[1],
            2 => self.range.v[0],
            _ => self.range.v[1],
        }
    }
    /// The point of a side at a share of its length.
    fn on_side(&self, side: usize, t: f64) -> Result<Vec3> {
        let across = |[lo, hi]: [f64; 2]| lo + (hi - lo) * t;
        if side < 2 { self.point(self.fixed(side), across(self.range.v)) } else { self.point(across(self.range.u), self.fixed(side)) }
    }
}

/// How far a point lies from the lines between the samples of edges.
fn chain_distance(chain: &[Beside], p: Vec3) -> f64 {
    let mut least = f64::INFINITY;
    for w in chain.iter().flat_map(|c| c.samples.windows(2)) {
        let d = sub(w[1], w[0]);
        let len2 = dot(d, d);
        let t = if len2 > 1e-24 { (dot(sub(p, w[0]), d) / len2).clamp(0.0, 1.0) } else { 0.0 };
        least = least.min(dist(p, along(w[0], d, t)));
    }
    least
}

/// `as_saved`: built as before upstream's changes, on the side nearest the picked edges and without the face's cuts.
pub fn match_surface(source: Source, face: usize, target: Source, edges: &[Vec3], order: PatchContinuity, as_saved: bool) -> Result<Named> {
    let word = match order {
        PatchContinuity::G0 => "g0",
        PatchContinuity::G1 => "g1",
        PatchContinuity::G2 => "g2",
    };
    let summary = format!("face {face}, {} target edge(s), {word}", edges.len());
    let op = Op { name: "match", input: &summary };
    let made = || -> Result<Named> {
        if solid_count(source.shape)? > 0 {
            return Err(op.refused("match rebuilds a surface body: this one is closed"));
        }
        if order == PatchContinuity::G0 {
            return Err(op.refused(format!("a match holds g1 or g2 (got {word})")));
        }
        let faces = source.shape.explore(Kind::Face)?;
        let own = faces.get(face).ok_or_else(|| op.refused(format!("the body has no face {face}")))?;
        matched(source, &Own { face: own, range: own.range()? }, source.role(face), target, edges, (order, word), as_saved, op)
    };
    made().explain("match", || summary.clone())
}

#[expect(clippy::too_many_arguments, reason = "a match is what each of them says")]
fn matched(
    source: Source,
    own: &Own,
    role: String,
    target: Source,
    edges: &[Vec3],
    (order, word): (PatchContinuity, &str),
    as_saved: bool,
    op: Op,
) -> Result<Named> {
    let size = size_of(source.shape)?.max(size_of(target.shape)?);
    let near_by = (size * 1e-6).max(1e-6);
    let mut chain = Vec::new();
    for at in edges {
        chain.push(edge_with_face(target, *at)?.ok_or_else(|| op.refused(format!("no edge of the target at {}", point_word(*at))))?);
    }
    let near = if as_saved { nearest_side(own, &chain)? } else { side_along(own, &chain, size, op)? };
    let far = near ^ 1;
    let kept = far_middles(own, far, near_by)?;
    if kept.is_empty() {
        return Err(op.refused("the face has no edges along the boundary a match would keep"));
    }
    let far_mid = own.on_side(far, 0.5)?;
    // No picked edge is no chain at all: today's code ends there with an error of the language.
    let chain_mid = chain.get(chain.len() / 2).ok_or_else(|| op.refused("no target edge picked"))?.mid;
    if chain_distance(&chain, far_mid) <= near_by || dist(far_mid, chain_mid) <= near_by {
        return Err(op.refused("the far boundary sits on the picked chain: there is nothing to match"));
    }
    supplies(target, &chain, unit_or_zero(sub(far_mid, chain_mid)), word, op)?;
    let near_end = End { source: target, edges, continuity: order, seam: None };
    let far_end = End { source, edges: &kept, continuity: PatchContinuity::G1, seam: None };
    let mut out = trace::stage("fill", || best_crown(near_end, far_end, own.face, op))?;
    let mut named = Vec::new();
    if !as_saved {
        let (_, periods) = own.face.surface_bounds()?;
        // The sides a point drops onto within a reach.
        let sides_at = |p: Vec3, reach: f64| -> Result<Vec<usize>> {
            let Some(foot) = own.face.foot(p)? else { return Ok(Vec::new()) };
            // A closed direction's parameter counted from where the face starts.
            let from = |x: f64, lo: f64, period: Option<f64>| period.map_or(x, |t| lo + (((x - lo) % t) + t) % t);
            let u = from(foot.uv[0], own.range.u[0] - 1e-9, periods[0]);
            let v = from(foot.uv[1], own.range.v[0] - 1e-9, periods[1]);
            let q = own.point(u, v)?;
            let mut on = Vec::new();
            for side in SIDES {
                let at = if side < 2 { own.point(own.fixed(side), v)? } else { own.point(u, own.fixed(side))? };
                if dist(q, at) <= reach {
                    on.push(side);
                }
            }
            Ok(on)
        };
        let cuts = face_cuts(own.face, &kept, sides_at, [near, far], size * 1e-6 + 1e-9)?;
        if !cuts.holes.is_empty() || !cuts.sides.is_empty() {
            let seam: Vec<Vec3> = chain.iter().map(|c| c.mid).collect();
            let whole = first_face(&out)?;
            let cut = trace::stage("cut again", || Again { kept: &kept, tol: (size * 1e-6).max(1e-5), op }.cut(&whole, &cuts, &seam, source, &mut named))?;
            out = shell_of(&[cut])?;
        }
    }
    // The rebuilt face takes the target's own sense at the seam.
    let made = first_face(&out)?;
    if dot(made.normal_near(chain[0].mid)?, chain[0].face.normal_near(chain[0].mid)?) < 0.0 {
        out = shell_of(&[made.reversed()?])?;
    }
    // The face is the body's face, rebuilt; the far side's edges keep their names, the seam's are new.
    named.extend(traces_of(source)?.edges);
    let topology = carried_topology(&out, &[Placed { at: face_points(&first_face(&out)?)?, role }], &named, 1e-3)?;
    Ok((out, topology))
}

fn first_face(sheet: &Shape) -> Result<Shape> {
    let first = sheet.explore(Kind::Face)?.into_iter().next();
    first.ok_or_else(|| Fault::Plain("the surface has no face".into()))
}

/// The side whose points lie nearest the chain on average.
fn nearest_side(own: &Own, chain: &[Beside]) -> Result<usize> {
    let (mut best, mut least) = (0, f64::INFINITY);
    for side in SIDES {
        let mut sum = 0.0;
        for k in 0..SIDE_SAMPLES {
            sum += chain_distance(chain, own.on_side(side, k as f64 / (SIDE_SAMPLES - 1) as f64)?);
        }
        if side == 0 || sum / (SIDE_SAMPLES as f64) < least {
            (best, least) = (side, sum / SIDE_SAMPLES as f64);
        }
    }
    Ok(best)
}

/// The side that runs along the chain.
fn side_along(own: &Own, chain: &[Beside], size: f64, op: Op) -> Result<usize> {
    let ends = edge_chain(&chain.iter().map(|c| c.ends).collect::<Vec<_>>(), (size * 1e-6).max(1e-5));
    let ends = ends.ok_or_else(|| op.refused("the picked target edges do not make one chain: pick edges that meet end to end"))?;
    let mut line = Vec::new();
    for (k, forward) in ends.order {
        let samples = chain[k].samples.iter().copied();
        if forward { line.extend(samples) } else { line.extend(samples.rev()) }
    }
    const H: f64 = 1e-4;
    let mut sides = Vec::new();
    for side in SIDES {
        let (mut points, mut tangents) = (Vec::new(), Vec::new());
        for k in 0..SIDE_SAMPLES {
            let t = k as f64 / (SIDE_SAMPLES - 1) as f64;
            let (before, after) = ((t - H).max(0.0), (t + H).min(1.0));
            points.push(own.on_side(side, t)?);
            tangents.push(scale(sub(own.on_side(side, after)?, own.on_side(side, before)?), 1.0 / (after - before)));
        }
        sides.push(SideSamples { points, tangents });
    }
    match_side(&sides, &line).map_err(|why| {
        op.refused(match why {
            NoSide::NoLength => "the picked chain has no length",
            NoSide::NotAligned => "no side of the face runs along the picked target edges: pick target edges aligned with the side to move",
            NoSide::Tie => "the picked target edges sit equally close to more than one side of the face: pick edges nearer the side to move",
        })
    })
}

/// The middles of the face's edges that lie on the surface at a side's parameter.
fn far_middles(own: &Own, side: usize, near_by: f64) -> Result<Vec<Vec3>> {
    let axis = side / 2;
    let [lo, hi] = if axis == 0 { own.range.v } else { own.range.u };
    let band = (hi - lo).max(1e-12) * 1e-3;
    let mut out: Vec<Vec3> = Vec::new();
    for edge in own.face.explore(Kind::Edge)? {
        let mid = edge.middle()?;
        let Some(foot) = own.face.foot(mid)?.filter(|f| f.distance <= near_by) else { continue };
        if (foot.uv[axis] - own.fixed(side)).abs() <= band && !out.iter().any(|m| dist(*m, mid) < 1e-9) {
            out.push(mid);
        }
    }
    Ok(out)
}

/// Refuses an order the target itself does not hold: its faces beside the chain whose tangent plane holds the direction the
/// match leaves in must agree there. A seam between two of its own faces that turn is g0.
fn supplies(target: Source, chain: &[Beside], leave: Vec3, word: &str, op: Op) -> Result<()> {
    let faces = target.shape.explore(Kind::Face)?;
    for c in chain {
        let mut beside: Vec<(Vec3, f64)> = Vec::new();
        for f in &faces {
            if !f.explore(Kind::Edge)?.iter().any(|e| e.is_same(&c.edge)) {
                continue;
            }
            let n = unit_or_zero(f.normal_near(c.mid)?);
            let score = length(sub(leave, scale(n, dot(leave, n))));
            if score >= 0.2 {
                beside.push((n, score));
            }
        }
        if beside.is_empty() {
            return Err(op.refused(
                "no face of the target holds the picked edges in the direction the match leaves in: pick the chain of a face the surface can continue",
            ));
        }
        let top = beside.iter().map(|b| b.1).fold(f64::NEG_INFINITY, f64::max);
        beside.retain(|b| b.1 >= 0.5 * top);
        if beside.iter().any(|b| dot(b.0, beside[0].0).abs().min(1.0).acos() * 180.0 / PI > SUPPLY_DEG) {
            return Err(
                op.refused(format!("the target's own surfaces part company at the picked edges: they hold only g0 there, so a seam cannot hold {word}"))
            );
        }
    }
    Ok(())
}

/// The bridge whose surface strays least from the original one, over the crowns at both ends.
fn best_crown(near: End, far: End, original: &Shape, op: Op) -> Result<Shape> {
    let mut best: Option<(f64, Shape)> = None;
    let mut last = None;
    for a in CROWNS {
        for b in CROWNS {
            trace::in_time()?;
            let what = || format!("crowns {} and {}", number(a), number(b));
            match blend(near, far, [a, b], op.name) {
                Err(e) if e.is_final() => return Err(e),
                Err(e) => {
                    trace::tried(what(), "not built");
                    last = Some(e);
                }
                Ok((made, _)) => {
                    let d = stray(&made, original, op)?;
                    trace::tried(what(), format!("strays {} mm", number(d)));
                    if best.as_ref().is_none_or(|x| d < x.0) {
                        best = Some((d, made));
                    }
                }
            }
        }
    }
    best.map(|x| x.1).ok_or_else(|| last.unwrap_or_else(|| op.not_built("no crown built a surface")))
}

/// The mean distance (root of the mean square) of a grid of a sheet's face from the surface of another.
fn stray(made: &Shape, original: &Shape, op: Op) -> Result<f64> {
    let face = first_face(made)?;
    let share = |k: usize| k as f64 / (GRID - 1) as f64;
    let Range { u, v } = face.range()?;
    let mut points = Vec::new();
    for i in 0..GRID {
        for j in 0..GRID {
            points.push(face.surface_point([u[0] + (u[1] - u[0]) * share(i), v[0] + (v[1] - v[0]) * share(j)])?);
        }
    }
    let far: Vec<f64> = original.feet(&points, None)?.into_iter().flatten().map(|f| f.distance).filter(|d| d.is_finite()).collect();
    if far.is_empty() {
        return Err(op.not_built("the original surface cannot be sampled"));
    }
    Ok((far.iter().fold(0.0, |s, d| s + d * d) / far.len() as f64).sqrt())
}

/// An edge of a face's loop, its ends in the order the loop runs.
#[derive(Clone)]
struct LoopEdge {
    edge: Shape,
    mid: Vec3,
    start: Vec3,
    end: Vec3,
}

/// What is cut out of a face: its holes, and the cuts into its sides between two corners (a notch), each as its edges.
#[derive(Default)]
struct FaceCuts {
    holes: Vec<Vec<LoopEdge>>,
    sides: Vec<Vec<LoopEdge>>,
}

/// The holes of a face and the cuts a match carries over: of the loop that holds the edges at `kept`, each run of edges whose
/// middles lie on no side of the face's range and whose two ends lie on one side, clear of `ends` (the side that moves and
/// the side opposite). Any other run belongs to the boundary the match replaces.
fn face_cuts(face: &Shape, kept: &[Vec3], sides_at: impl Fn(Vec3, f64) -> Result<Vec<usize>>, ends: [usize; 2], tol: f64) -> Result<FaceCuts> {
    let mut out = FaceCuts::default();
    for wire in face.explore(Kind::Wire)? {
        let found = wire.explore(Kind::Edge)?.into_iter().map(|e| Ok((e.middle()?, e.ends()?, e))).collect::<Result<Vec<_>>>()?;
        let chain = edge_chain(&found.iter().map(|f| f.1).collect::<Vec<_>>(), tol.max(1e-5));
        let followed = chain.is_some();
        let order = chain.map_or_else(|| (0..found.len()).map(|k| (k, true)).collect(), |c| c.order);
        let ring: Vec<LoopEdge> = order
            .into_iter()
            .map(|(k, forward)| {
                let (mid, [a, b], edge) = &found[k];
                let (start, end) = if forward { (*a, *b) } else { (*b, *a) };
                LoopEdge { edge: edge.clone(), mid: *mid, start, end }
            })
            .collect();
        if !ring.iter().any(|e| kept.iter().any(|m| dist(*m, e.mid) < 1e-9)) {
            out.holes.push(ring);
            continue;
        }
        // A loop that cannot be followed (a seam run twice) has no cut to tell.
        if !followed {
            continue;
        }
        let is_side = ring.iter().map(|e| Ok(!sides_at(e.mid, 2.0 * tol)?.is_empty())).collect::<Result<Vec<_>>>()?;
        let Some(first) = is_side.iter().position(|x| *x) else { continue };
        let mut run: Vec<LoopEdge> = Vec::new();
        for k in 1..=ring.len() {
            let i = (first + k) % ring.len();
            if !is_side[i] {
                run.push(ring[i].clone());
                continue;
            }
            let done = std::mem::take(&mut run);
            if let (Some(a), Some(z)) = (done.first(), done.last()) {
                let (a, z) = (sides_at(a.start, 2.0 * tol)?, sides_at(z.end, 2.0 * tol)?);
                if !ends.iter().any(|s| a.contains(s) || z.contains(s)) && a.iter().any(|s| z.contains(s)) {
                    out.sides.push(done);
                }
            }
        }
    }
    Ok(out)
}

/// The kinds of cuts, as refusals call them.
#[derive(Clone, Copy, PartialEq, Eq)]
enum What {
    Hole,
    Side,
}

/// Cuts a rebuilt face again as the face it was.
struct Again<'a> {
    /// The middles of the edges that stayed.
    kept: &'a [Vec3],
    tol: f64,
    op: Op<'a>,
}

impl Again<'_> {
    fn refuse(&self, what: What, why: &str) -> Fault {
        let what = if what == What::Hole { "a hole of the face" } else { "a trim along a side of the face" };
        self.op.refused(format!("{what} does not fit on the matched surface: {why}. Remove it with Untrim before the match, or cut it again after it"))
    }

    /// The face, rebuilt between the edges at `kept` and those at `seam`, cut again along the cuts of the face it was: every
    /// edge dropped square onto it, and the part along `kept` left. A hole that comes out no hole, or a side cut whose side no
    /// longer runs through its ends, is refused with the reason. The cut edges' names go into `named`.
    fn cut(&self, face: &Shape, cuts: &FaceCuts, seam: &[Vec3], source: Source, named: &mut Vec<NamedPoint>) -> Result<Shape> {
        // The rebuilt sides: its edges on neither the kept chain nor the target's.
        let mut lateral = Vec::new();
        for e in edges_of(face)? {
            if !self.touches_one(&e, self.kept.iter().chain(seam))? {
                lateral.push(e);
            }
        }
        for run in &cuts.sides {
            let (Some(first), Some(last)) = (run.first(), run.last()) else { continue };
            let mut runs_through = false;
            for e in &lateral {
                runs_through = runs_through || (e.point_distance(first.start)? <= self.tol && e.point_distance(last.end)? <= self.tol);
            }
            if !runs_through {
                return Err(self.refuse(What::Side, "the rebuilt side no longer runs through its ends"));
            }
        }
        let roles = traces_of(source)?.edges;
        let mut out = face.clone();
        let both = [
            (What::Hole, &cuts.holes, "dropped onto it, it crosses the surface's boundary or another hole"),
            (What::Side, &cuts.sides, "dropped onto it, it runs into a hole of the face or another trim"),
        ];
        for (what, loops, why) in both {
            if loops.is_empty() {
                continue;
            }
            let mut wires = Vec::new();
            for l in loops {
                let past = match (what, &l[..]) {
                    (What::Side, [first, .., last]) => vec![first.start, last.end],
                    (What::Side, [only]) => vec![only.start, only.end],
                    _ => Vec::new(),
                };
                // Edges of the cut's own, still joined to each other: a wire moves the corners of the edges it is given onto those
                // of one drawn anew, and one that is cut as it is would take a corner of the source along.
                let own = compound(&l.iter().map(|e| e.edge.clone()).collect::<Vec<_>>())?.copied()?.explore(Kind::Edge)?;
                let edges = l.iter().zip(own).map(|(e, edge)| LoopEdge { edge, ..e.clone() });
                let edges = edges.map(|e| self.dropped(face, &e, what, &past, &roles, named)).collect::<Result<Vec<_>>>()?;
                let round = wire(&edges).map_err(|e| {
                    if e.code == nuocad_kernel_occt::Code::NotBuilt { self.refuse(what, "dropped onto it, its edges do not meet") } else { e.into() }
                });
                wires.push(round?);
            }
            let want = out.explore(Kind::Wire)?.len() + if what == What::Hole { loops.len() } else { 0 };
            let cut = split_by(&out, &compound(&wires)?, self.op, self.tol)?;
            let mut left = Vec::new();
            for f in &cut.faces {
                let mut holds = true;
                for m in self.kept {
                    holds = holds && f.point_distance(*m)? <= self.tol;
                }
                if holds {
                    left.push(f);
                }
            }
            // Every loop cuts a piece off, so there is one piece more than there are loops.
            match left[..] {
                [one] if cut.faces.len() > loops.len() && one.explore(Kind::Wire)?.len() == want => out = one.clone(),
                _ => return Err(self.refuse(what, why)),
            }
        }
        Ok(out)
    }

    fn touches_one<'p>(&self, edge: &Shape, points: impl Iterator<Item = &'p Vec3>) -> Result<bool> {
        for p in points {
            if edge.point_distance(*p)? <= self.tol {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// An edge dropped square onto the surface of `face`. `past`: the ends of a side cut, run a little beyond the side they
    /// start or stop at, which the rebuilt surface holds only to its own accuracy (the surface itself goes on beyond).
    fn dropped(&self, face: &Shape, e: &LoopEdge, what: What, past: &[Vec3], roles: &[NamedPoint], named: &mut Vec<NamedPoint>) -> Result<Shape> {
        const LAST: usize = 64;
        let points = e.edge.points_at(&std::array::from_fn::<_, { LAST + 1 }, _>(|k| k as f64 / LAST as f64))?;
        let feet = face.feet(&points, None)?;
        let role = nearest(roles, |r| dist(r.at, e.mid)).filter(|(_, d)| *d < 1e-6).map(|(r, _)| r.role.clone());
        if let (Some(role), Some(middle)) = (role.filter(|r| !r.is_empty()), feet[LAST / 2]) {
            named.push(NamedPoint { at: middle.at, role });
        }
        // An edge that lies on the rebuilt surface already is cut as it is.
        if feet.iter().zip(&points).all(|(f, p)| f.is_some_and(|f| dist(f.at, *p) <= 1e-7)) {
            return Ok(e.edge.clone());
        }
        let feet: Vec<Foot> = feet.into_iter().collect::<Option<_>>().ok_or_else(|| self.refuse(what, "it lands beyond the surface"))?;
        let step = |i: usize, j: usize| -> [f64; 2] {
            let k = SIDE_CUT_PAST_MM / dist(feet[i].at, feet[j].at).max(SIDE_CUT_PAST_MM);
            std::array::from_fn(|a| feet[i].uv[a] + (feet[i].uv[a] - feet[j].uv[a]) * k)
        };
        let ends_at = |p: Vec3| past.iter().any(|q| dist(*q, p) < 1e-9);
        let mut drawn: Vec<[f64; 2]> = feet.iter().map(|f| f.uv).collect();
        if ends_at(points[LAST]) {
            drawn.push(step(LAST, LAST - 1));
        }
        if ends_at(points[0]) {
            drawn.insert(0, step(0, 1));
        }
        face.drawn_edge(&drawn)?.ok_or_else(|| self.refuse(what, "it could not be dropped onto it"))
    }
}
