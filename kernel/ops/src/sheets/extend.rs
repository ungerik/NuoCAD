//! Surface bodies grown past their open edges. Translated from `extend`, `edgeUV`, `uvSide`, `extendFace`, `partsBeyond`,
//! `paramStep`, `grownFace`, `mergedFaces`, `keptPieceWith`, `maxDistanceFrom`, `facingWith`, `quadFace`, `stepForLength`,
//! `taylorStrip`, `lawStrip` and `planarGrown` of src/kernel/replicad.ts.

use super::cut::{Tool, cutter_of, extended_face, pick_tolerance, split_by};
use super::edges::closed_loop;
use super::extend_meets::{Grew, extension_meets};
use super::join::{Named, closed_shells_solid, sheet_of};
use super::topology::{Placed, Traces, carried_topology, face_points, traces_of};
use super::{Op, Source, distinct};
use crate::extended::{centre_of, reach_past};
use crate::fault::{Explain, Fault, Result};
use crate::parts::{edges_of, free_edges, inside_point, normal_near, point_text, size_of, solid_count};
use crate::sweeps::pipe::nearest_face;
use crate::trace;
use nuocad_kernel_api::{ExtendMode, ExtendOptions, ExtensionMeets, Vec3};
use nuocad_kernel_geom::js::{number, sort_by};
use nuocad_kernel_geom::vec3::{add, along, cross, dist, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Derivatives, Kind, Range, Shape, Shapes, Surface, Working, face_over, flat_face, grid_face, line, sewn, wire};
use std::f64::consts::PI;

/// Upstream's limit on an extension's distance (mm).
const MAX_EXTENSION_MM: f64 = 1_000_000.0;

/// How far an extension goes.
#[derive(Clone, Copy)]
pub enum Limit<'a> {
    Distance(f64),
    UpTo(Tool<'a>),
    /// Back to the surface's own bounds.
    Bounds,
}

/// An open edge to extend past, the face that holds it and its name.
struct Pick {
    edge: Shape,
    face: usize,
    role: String,
}

/// A face of its own beside the faces it continues, with its name.
struct Strip {
    face: Shape,
    role: String,
}

/// A side of a face's box of parameters, and of a list of the four numbers that bound it: u from, u to, v from, v to.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Side(usize);

impl Side {
    /// 0 along u, 1 along v.
    fn axis(self) -> usize {
        self.0 / 2
    }
    fn sign(self) -> f64 {
        if self.0 % 2 == 0 { -1.0 } else { 1.0 }
    }
    fn other(self) -> usize {
        self.0 ^ 1
    }
    /// The derivatives across the side, the first and the second.
    fn across(self, d: &Derivatives) -> [Vec3; 2] {
        if self.axis() == 0 { [d.du, d.duu] } else { [d.dv, d.dvv] }
    }
}

fn numbers(r: Range) -> [f64; 4] {
    [r.u[0], r.u[1], r.v[0], r.v[1]]
}
fn range([a, b, c, d]: [f64; 4]) -> Range {
    Range { u: [a, b], v: [c, d] }
}

/// What a face grew into: itself, bigger, and strips that continue it; `beyond`: the parts of its surface past what it was
/// that could turn back on it, none where they cannot be drawn.
struct Grown {
    face: Option<Shape>,
    strips: Vec<Strip>,
    beyond: Option<Shapes>,
}

struct Extension<'a> {
    op: Op<'a>,
    tol: f64,
    limit: Limit<'a>,
    options: ExtendOptions,
    /// What it stops at; none for a distance or the bounds.
    cutter: Option<Shape>,
    /// How far it goes before it is cut: the distance, or far enough to cross the tool.
    reach: f64,
    /// The faces being extended: a face of the body it goes up to stops it only where its surface, extended, passes these by.
    bases: Shapes,
}

pub fn extend(source: Source, edges: &[Vec3], mode: ExtendMode, limit: Limit, options: ExtendOptions) -> Result<(Named, Option<ExtensionMeets>)> {
    let way = match mode {
        ExtendMode::Natural => "natural",
        ExtendMode::Tangent => "tangent",
        ExtendMode::Curvature => "curvature",
        ExtendMode::Law => "law",
    };
    let how = match limit {
        Limit::Distance(d) => format!("{} mm", number(d)),
        Limit::UpTo(tool) => format!("up to a {}", tool.kind()),
        Limit::Bounds => "to the surface's bounds".into(),
    };
    let summary = format!("{} edge(s), {way}, {how}", edges.len());
    let op = Op { name: "extend", input: &summary };
    if edges.is_empty() {
        return Err(op.refused("no edge to extend"));
    }
    if matches!(limit, Limit::Bounds) && mode != ExtendMode::Natural {
        return Err(op.refused("only a natural extension goes back to the surface's bounds"));
    }
    if let Limit::Distance(d) = limit {
        if !(d > 0.0) {
            return Err(op.refused("the extension distance must be positive"));
        }
        if !(d <= MAX_EXTENSION_MM) {
            return Err(op.refused(format!("the extension distance must be at most {} mm", number(MAX_EXTENSION_MM))));
        }
    }
    if mode == ExtendMode::Law && !(options.angle.0.abs() <= PI / 2.0) {
        return Err(op.refused("a law strip's angle must lie between -90 and 90 deg"));
    }
    if solid_count(source.shape)? > 0 {
        return Err(op.refused("a solid has no open edge to extend: Extend grows a surface body"));
    }
    extended(source, edges, mode, limit, options, op).explain("extend", || summary.clone())
}

fn extended(source: Source, edges: &[Vec3], mode: ExtendMode, limit: Limit, options: ExtendOptions, op: Op) -> Result<(Named, Option<ExtensionMeets>)> {
    // Joining a strip to its face changes the face's edges.
    let mut working = Working::of(source.shape)?;
    let own = working.shape()?;
    let source = Source { shape: &own, ..source };
    let shape = source.shape;
    let tol = pick_tolerance(size_of(shape)?);
    let faces = shape.explore(Kind::Face)?;
    let traces = traces_of(source)?;
    let picks = picked(shape, &faces, edges, &traces, tol, op)?;
    let grow = distinct(&picks.iter().map(|p| p.face).collect::<Vec<_>>());
    let cutter = if let Limit::UpTo(tool) = limit { Some(cutter_of(tool, shape, op)?) } else { None };
    // A face grows as one face, cut where it meets what it goes up to: what already meets a face being extended would cut the
    // face itself (upstream cuts only the extension; a law strip is cut alone and goes on).
    if let (Some(cutter), Limit::UpTo(tool), true) = (&cutter, limit, mode != ExtendMode::Law) {
        let word = match tool {
            Tool::Plane { .. } => "plane",
            Tool::Sheet { .. } => "body",
            Tool::Surface { .. } => "face's surface",
            Tool::Curves { .. } => "sweep of the sketch curves",
        };
        for k in &grow {
            if cutter.distance(&faces[*k])? <= tol {
                return Err(op.unsupported(format!(
                    "not supported yet: the {word} it extends up to already meets the surface it extends (extend up to something past its edges, or as a law strip)"
                )));
            }
        }
    }
    let reach = match limit {
        Limit::Distance(d) => d,
        Limit::UpTo(Tool::Plane { origin, .. }) => reach_past(shape, origin)?,
        Limit::UpTo(_) => reach_past(shape, centre_of(shape)?)?,
        Limit::Bounds => 0.0,
    };
    let work = Extension { op, tol, limit, options, cutter, reach, bases: grow.iter().map(|k| faces[*k].clone()).collect() };
    let mut replaced: Vec<Option<Shape>> = vec![None; faces.len()];
    let (mut strips, mut grew) = (Vec::new(), Vec::new());
    trace::stage("grow", || -> Result<()> {
        if mode == ExtendMode::Law {
            for p in &picks {
                strips.push(Strip { face: work.law_strip(&faces[p.face], &p.edge, options.angle.0)?, role: format!("extend:{}", p.role) });
            }
            return Ok(());
        }
        for &k in &grow {
            let mine: Vec<&Pick> = picks.iter().filter(|p| p.face == k).collect();
            let grown = work.face(&faces[k], &mine, mode)?;
            grew.push(Grew { face: k, strips: grown.strips.iter().map(|s| s.face.clone()).collect(), beyond: grown.beyond });
            replaced[k] = grown.face;
            strips.extend(grown.strips);
        }
        Ok(())
    })?;
    let now: Shapes = faces.iter().zip(&replaced).map(|(f, new)| new.as_ref().unwrap_or(f).clone()).collect();
    let sew_tol = (tol * 0.1).max(1e-6);
    let sewn = trace::stage("sew", || sewn(&now.iter().chain(strips.iter().map(|s| &s.face)).collect::<Vec<_>>(), sew_tol))?;
    let out = working.restored(&if options.solid { closed_shells_solid(&sewn)? } else { sheet_of(&sewn)? })?;
    trace::built(&out);
    let mut placed = Vec::new();
    for (k, f) in now.iter().enumerate() {
        placed.push(Placed { at: face_points(f)?, role: traces.role(k, k) });
    }
    for s in &strips {
        placed.push(Placed { at: face_points(&s.face)?, role: s.role.clone() });
    }
    let topology = carried_topology(&out, &placed, &traces.edges, tol.max(sew_tol * 4.0))?;
    let meets = if matches!(limit, Limit::Distance(_)) { trace::stage("crossings", || extension_meets(&faces, &replaced, &grew, tol))? } else { None };
    Ok(((out, topology), meets))
}

/// The open edges at the points, each with its face and its name.
fn picked(shape: &Shape, faces: &[Shape], edges: &[Vec3], traces: &Traces, tol: f64, op: Op) -> Result<Vec<Pick>> {
    let (free, all) = (free_edges(shape)?, edges_of(shape)?);
    let mut picks: Vec<Pick> = Vec::new();
    for &p in edges {
        // An edge whose middle the point is goes before others that only touch it there (a wall that meets this one in a T).
        let mut near = Vec::new();
        for e in &free {
            let d = e.point_distance(p)?;
            if d <= tol {
                near.push((e, e.middle()?, d));
            }
        }
        sort_by(&mut near, |a, b| a.2.total_cmp(&b.2));
        let Some((edge, mid, _)) = near.iter().find(|(_, mid, _)| dist(*mid, p) <= tol).or(near.first()) else {
            for e in &all {
                if e.point_distance(p)? <= tol {
                    let why = "joins two faces: only an open edge (on the surface's boundary) extends";
                    return Err(op.refused(format!("the edge at {} {why}", point_text(p))));
                }
            }
            return Err(op.refused(format!("no edge at {}", point_text(p))));
        };
        if picks.iter().any(|x| x.edge.is_same(edge)) {
            return Err(op.refused(format!("the edge at {} is picked twice", point_text(p))));
        }
        let mut face = None;
        for (k, f) in faces.iter().enumerate() {
            if f.explore(Kind::Edge)?.iter().any(|x| x.is_same(edge)) {
                face = Some(k);
                break;
            }
        }
        let face = face.ok_or_else(|| op.not_built(format!("no face holds the edge at {}", point_text(p))))?;
        // The last of equals.
        let (mut role, mut least) = ("edge", tol);
        for t in &traces.edges {
            let d = dist(t.at, *mid);
            if d <= least {
                (role, least) = (&t.role, d);
            }
        }
        picks.push(Pick { edge: (*edge).clone(), face, role: role.into() });
    }
    Ok(picks)
}

/// Where along its face an edge lies in the face's parameters, a periodic one brought into the face's box.
fn edge_parameters(face: &Shape, edge: &Shape, count: usize) -> Result<Vec<[f64; 2]>> {
    let (_, periods) = face.surface_bounds()?;
    let used = face.range()?;
    let wrap = |mut x: f64, period: Option<f64>, low: f64| {
        let Some(p) = period else { return x };
        while x < low - 1e-7 * p {
            x += p;
        }
        while x > low + p + 1e-7 * p {
            x -= p;
        }
        x
    };
    let shares: Vec<f64> = (0..count).map(|i| i as f64 / (count - 1) as f64).collect();
    let place = |p: Vec3| -> Result<[f64; 2]> {
        let [u, v] = face.parameters(p)?;
        Ok([wrap(u, periods[0], used.u[0]), wrap(v, periods[1], used.v[0])])
    };
    edge.points_at(&shares)?.into_iter().map(place).collect()
}

fn closes(edge: &Shape, within: f64) -> Result<bool> {
    let ends = edge.points_at(&[0.0, 1.0])?;
    Ok(dist(ends[0], ends[1]) <= within)
}

/// Which side of its face's box of parameters an edge runs along, end to end; none for a trimmed edge. One along part of a
/// side (a trapezoid's short one) is a trimmed edge, as upstream reads it: grown as a side it would grow the whole side.
fn side_of(face: &Shape, edge: &Shape) -> Result<Option<Side>> {
    let used = face.range()?;
    let at = edge_parameters(face, edge, 9)?;
    let near = [used.u, used.v].map(|[a, b]| 1e-6 * (b - a).max(1.0));
    // A closed edge (a cylinder's rim) runs round the period, whose samples the box brings back to its start.
    let ends = edge.points_at(&[0.0, 1.0])?;
    let closed = dist(ends[0], ends[1]) < 1e-6;
    let spans = |axis: usize| {
        let [low, high] = [used.u, used.v][axis];
        let least = at.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
        let most = at.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
        closed || (least - low < near[axis] && high - most < near[axis])
    };
    let bounds = numbers(used);
    Ok((0..4).map(Side).find(|s| at.iter().all(|p| (p[s.axis()] - bounds[s.0]).abs() < near[s.axis()]) && spans(1 - s.axis())))
}

/// The parameter step whose run across the surface, along `d1 + h·d2` from the edge, is `reach` long.
fn step_for(d1: Vec3, d2: Vec3, reach: f64) -> f64 {
    let run = |h: f64| {
        const N: u32 = 64;
        let mut sum = 0.0;
        for i in 0..=N {
            let x = (h * f64::from(i)) / f64::from(N);
            let w = if i == 0 || i == N { 1.0 } else { f64::from(2 + 2 * (i % 2)) };
            sum += w * length(along(d1, d2, x));
        }
        (sum * h) / f64::from(3 * N)
    };
    let mut high = reach / length(d1).max(1e-12);
    while run(high) < reach {
        high *= 2.0;
    }
    let mut low = 0.0;
    for _ in 0..80 {
        let mid = (low + high) / 2.0;
        if run(mid) < reach { low = mid } else { high = mid }
    }
    (low + high) / 2.0
}

/// How far a face reaches from a point: the greatest distance to its corners and the middles of its edges.
fn reach_from(face: &Shape, p: Vec3) -> Result<f64> {
    let mut far: f64 = 0.0;
    for e in face.explore(Kind::Edge)? {
        far = e.points_at(&[0.0, 0.5, 1.0])?.into_iter().fold(far, |far, q| far.max(dist(q, p)));
    }
    Ok(far)
}

/// A strip turned, where need be, to face along `way` at `p`.
fn facing(strip: Shape, p: Vec3, way: Vec3) -> Result<Shape> {
    if dot(normal_near(&strip, p)?, way) >= 0.0 { Ok(strip) } else { Ok(strip.reversed()?) }
}

fn outline_wire(corners: &[Vec3]) -> Result<Shape> {
    let lines = (0..corners.len()).map(|i| line(corners[i], corners[(i + 1) % corners.len()])).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    Ok(wire(&lines)?)
}

impl Extension<'_> {
    /// Faces of one surface sewn and merged into one face.
    fn merged(&self, parts: &[Shape]) -> Result<Shape> {
        let merged = sewn(&parts.iter().collect::<Vec<_>>(), (self.tol * 0.1).max(1e-6))?.merged()?;
        let mut faces = merged.explore(Kind::Face)?;
        match (faces.pop(), faces.len()) {
            (Some(face), 0) => Ok(face),
            (last, n) => Err(self.op.not_built(format!("the extension did not merge with its face ({} faces)", n + usize::from(last.is_some())))),
        }
    }

    /// A face grown past its picked edges (natural, tangent or curvature): the face itself made bigger where its surface goes
    /// on (an analytic surface, or a free-form one inside its own bounds), else strips of their own that continue it.
    fn face(&self, face: &Shape, picks: &[&Pick], mode: ExtendMode) -> Result<Grown> {
        let op = self.op;
        let surface = face.surface()?;
        let (flat, free) = (surface == Surface::Plane, matches!(surface, Surface::Spline | Surface::Bezier));
        let sides = picks.iter().map(|p| side_of(face, &p.edge)).collect::<Result<Vec<_>>>()?;
        let Some(sides) = sides.into_iter().collect::<Option<Vec<_>>>() else {
            if flat {
                return self.planar(face, picks);
            }
            return Err(op.unsupported(if matches!(self.limit, Limit::Bounds) {
                "not supported yet: taking a trimmed edge (one not along its surface's parameter lines) back to its surface's bounds".to_owned()
            } else {
                let way = match mode {
                    ExtendMode::Natural => "natural",
                    ExtendMode::Tangent => "tangent",
                    _ => "curvature",
                };
                format!(
                    "not supported yet: extending a trimmed edge of a curved face (one not along its surface's parameter lines) in mode {way}; mode law builds a strip off any edge"
                )
            }));
        };
        let (own, periods) = face.surface_bounds()?;
        let (own, used) = (numbers(own), numbers(face.range()?));
        let mut grow = [0.0_f64; 4];
        let mut strips = Vec::new();
        for (pick, side) in picks.iter().zip(sides) {
            let k = side.0;
            let mut strip = |order: usize| -> Result<()> {
                strips.push(Strip { face: self.taylor_strip(face, pick, side, order)?, role: format!("extend:{}", pick.role) });
                Ok(())
            };
            if matches!(self.limit, Limit::Bounds) {
                if !free {
                    return Err(op.refused("the edge lies at its surface's bounds already (an analytic surface's bounds are its face's span)"));
                }
                let left = (own[k] - used[k]).abs();
                if left < 1e-9 {
                    return Err(op.refused("the edge lies at its surface's bounds already"));
                }
                grow[k] = left;
                continue;
            }
            if !(mode == ExtendMode::Natural || flat) {
                strip(if mode == ExtendMode::Tangent { 1 } else { 2 })?;
                continue;
            }
            // How far in the parameter the reach is across the surface, measured at the edge's middle: exact for the analytic
            // surfaces OCCT parameterises by length or angle.
            let d = face.derivatives(edge_parameters(face, &pick.edge, 3)?[1])?;
            let mut step = self.reach / length(side.across(&d)[0]).max(1e-12);
            if let Some(period) = periods[side.axis()] {
                let span = used[side.axis() * 2 + 1] - used[side.axis() * 2];
                let room = period - span - grow[side.other()];
                if matches!(self.limit, Limit::Distance(_)) && step >= room {
                    return Err(op.refused(format!("cannot be extended {} mm: the surface would run round onto itself", number(self.reach))));
                }
                step = step.min(room * (1.0 - 1e-6));
            } else if free && step > (own[k] - used[k]).abs() + 1e-12 {
                // Past a free-form surface's own bounds: its end span continued as a strip of its own.
                strip(3)?;
                continue;
            }
            grow[k] = grow[k].max(step);
        }
        if !grow.iter().any(|x| *x > 0.0) {
            return Ok(Grown { face: None, strips, beyond: Some(Vec::new()) });
        }
        let grown = self.grown(face, used, grow)?;
        // A plane, cylinder, cone, sphere or torus never passes through itself (upstream runs_back_through_nothing).
        let beyond = if matches!(self.limit, Limit::Distance(_)) && !surface.is_analytic() { parts_beyond(face, used, grow)? } else { Some(Vec::new()) };
        let grown = if self.cutter.is_some() { self.kept(&grown, inside_point(face)?, picks.iter().map(|p| &p.edge))? } else { grown };
        Ok(Grown { face: Some(grown), strips, beyond })
    }

    /// The face's own surface over a box bigger on each side: remade over it when the face's boundary is its box's (four
    /// sides, no hole), else the face with a strip of the same surface added on each growing side, merged into one face.
    fn grown(&self, face: &Shape, used: [f64; 4], grow: [f64; 4]) -> Result<Shape> {
        let turned = face.is_reversed()?;
        let make = |r: [f64; 4]| -> Result<Shape> {
            let made = self.op.or_not_built(face_over(face, range(r)), "OCCT could not continue the surface")?;
            if turned { Ok(made.reversed()?) } else { Ok(made) }
        };
        let wide = [used[0] - grow[0], used[1] + grow[1], used[2] - grow[2], used[3] + grow[3]];
        let mut boxed = face.explore(Kind::Wire)?.len() == 1;
        for e in edges_of(face)? {
            boxed = boxed && side_of(face, &e)?.is_some();
        }
        if boxed {
            return make(wide);
        }
        let mut parts = vec![face.clone()];
        for side in (0..4).map(Side).filter(|s| grow[s.0] != 0.0) {
            // From the grown bound to the old one, over the box's span the other way.
            let mut r = used;
            (r[side.0], r[side.other()]) = (wide[side.0], used[side.0]);
            parts.push(make(r)?);
        }
        self.merged(&parts)
    }

    /// The piece of a grown face, cut by the tool it goes up to, that holds `inside`. Up to a whole body that stops only part
    /// of the extension, it stops on the surface of the body's face that it meets first, extended (upstream #31077).
    fn kept<'e>(&self, grown: &Shape, inside: Vec3, edges: impl Iterator<Item = &'e Shape>) -> Result<Shape> {
        let op = self.op;
        let never = || op.refused("the extension never meets what it goes up to");
        let cut_once = |cutter: &Shape| -> Result<Option<Shape>> {
            let cut = split_by(grown, cutter, op, 0.0)?;
            if cut.faces.len() < 2 {
                return Ok(None);
            }
            let k = nearest_face(&cut.faces, inside, self.tol)?.ok_or_else(|| op.not_built("the extension lost its face where it was cut"))?;
            let piece: Shapes = cut.faces.iter().zip(&cut.pieces).filter(|(_, p)| **p == cut.pieces[k]).map(|(f, _)| f.clone()).collect();
            if let [one] = &piece[..] { Ok(Some(one.clone())) } else { self.merged(&piece).map(Some) }
        };
        let first = cut_once(self.cutter.as_ref().ok_or_else(never)?)?;
        let Limit::UpTo(Tool::Sheet { body, .. }) = self.limit else { return first.ok_or_else(never) };
        let edges: Vec<&Shape> = edges.collect();
        // Does the body stop all of it? The kept piece reaches no farther than the body where it does.
        if let Some(first) = first {
            let mut far = f64::NEG_INFINITY;
            for e in &edges {
                far = far.max(reach_from(&first, e.middle()?)?);
            }
            if far < self.reach * 0.75 {
                return Ok(first);
            }
        }
        // It stops part of it, or only slits it: the face of the body the extension meets first (nearest the picked edges)
        // stops it, its surface extended. One whose surface cuts the surface itself (a side the extension runs along) is left
        // out (upstream stopping_faces).
        let mut met = Vec::new();
        for (k, f) in body.explore(Kind::Face)?.iter().enumerate() {
            if f.distance(grown)? <= self.tol {
                let mut d = f64::INFINITY;
                for e in &edges {
                    d = d.min(f.distance(e)?);
                }
                met.push((k, d));
            }
        }
        if met.is_empty() {
            return Err(never());
        }
        sort_by(&mut met, |a, b| a.1.total_cmp(&b.1));
        'faces: for (k, _) in met {
            let surface = extended_face(body, k, self.reach, op)?;
            for b in &self.bases {
                if surface.distance(b)? <= self.tol {
                    continue 'faces;
                }
            }
            if let Some(piece) = cut_once(&surface)? {
                return Ok(piece);
            }
        }
        Err(op.refused("the surface of each face of the body it extends up to that the extension meets first, extended, cuts the surface itself: extend up to a face that passes it by instead"))
    }

    fn kept_strip(&self, strip: Shape, near: Vec3, edge: &Shape) -> Result<Shape> {
        if self.cutter.is_some() { self.kept(&strip, near, std::iter::once(edge)) } else { Ok(strip) }
    }

    /// The face's surface continued past an edge along a side of its box of parameters as a strip of its own: each point of
    /// the edge carried on along the surface's parameter line by its Taylor series to `order` (1 the tangent, G1; more the
    /// curvature too, G2), so far that the run across the strip's middle is the reach.
    fn taylor_strip(&self, face: &Shape, pick: &Pick, side: Side, order: usize) -> Result<Shape> {
        const COLUMNS: usize = 17;
        let used = numbers(face.range()?);
        let other = 1 - side.axis();
        // A closed edge (a cylinder's rim) runs the face's whole box: its first and last samples are one point and one
        // parameter, so the samples' extremes would leave out the last of the spans between them.
        let [low, high] = if closes(&pick.edge, self.tol)? {
            [used[other * 2], used[other * 2 + 1]]
        } else {
            let mut at: Vec<f64> = edge_parameters(face, &pick.edge, COLUMNS)?.into_iter().map(|p| p[other]).collect();
            at.sort_by(f64::total_cmp);
            [at[0], at[at.len() - 1]]
        };
        // The point at a place along the side, and the first and second steps out.
        let at = |w: f64| -> Result<[Vec3; 3]> {
            let d = face.derivatives(if side.axis() == 0 { [used[side.0], w] } else { [w, used[side.0]] })?;
            let [first, second] = side.across(&d);
            Ok([d.at, scale(first, side.sign()), if order >= 2 { second } else { [0.0; 3] }])
        };
        let carried = |[p, first, second]: [Vec3; 3], x: f64| along(along(p, first, x), second, x.powi(2) / 2.0);
        let mid = at((low + high) / 2.0)?;
        let h = step_for(mid[1], mid[2], self.reach);
        let columns = (0..COLUMNS).map(|j| at(low + ((high - low) * j as f64) / (COLUMNS - 1) as f64)).collect::<Result<Vec<_>>>()?;
        let shares = [0.0, 1.0 / 6.0, 2.0 / 6.0, 3.0 / 6.0, 4.0 / 6.0, 5.0 / 6.0, 1.0];
        let rows: Vec<Vec<Vec3>> = shares.iter().map(|t| columns.iter().map(|d| carried(*d, t * h)).collect()).collect();
        let strip = facing(grid_face(&rows)?, mid[0], normal_near(face, mid[0])?)?;
        self.kept_strip(strip, carried(mid, h * 1e-3), &pick.edge)
    }

    /// A ruled strip off an edge (upstream law extension): each point of the edge carried straight on, square to the edge, at
    /// `angle` to the face's tangent plane (positive toward the side its normal points to; ±90°: square to the face).
    fn law_strip(&self, face: &Shape, edge: &Shape, angle: f64) -> Result<Shape> {
        const COUNT: usize = 17;
        const M: usize = COUNT / 2;
        let shares: [f64; COUNT] = std::array::from_fn(|i| i as f64 / (COUNT - 1) as f64);
        let points = edge.points_at(&shares)?;
        let tangents = shares.iter().map(|t| Ok(unit_or_zero(edge.tangent_at(*t)?))).collect::<Result<Vec<_>>>()?;
        let normals = points.iter().map(|p| normal_near(face, *p)).collect::<Result<Vec<_>>>()?;
        // Which way is out: a step off the edge's middle that stays on the face (off it by no more than the surface bends)
        // points in.
        let side = unit_or_zero(cross(normals[M], tangents[M]));
        let step = self.tol * 50.0;
        let out = if face.point_distance(along(points[M], side, step))? < step / 2.0 { -1.0 } else { 1.0 };
        let (sa, ca) = angle.sin_cos();
        let dirs: Vec<Vec3> = normals.iter().zip(&tangents).map(|(n, t)| unit_or_zero(along(scale(unit_or_zero(cross(*n, *t)), out * ca), *n, sa))).collect();
        // Off a straight edge of a plane the strip is a plane too: built flat it measures exactly.
        let straight = face.is_plane()?
            && tangents.iter().all(|t| dot(*t, tangents[0]) > 1.0 - 1e-12)
            && points.iter().all(|p| length(cross(sub(*p, points[0]), tangents[0])) <= self.tol * 1e-3);
        let made = if straight {
            let (a, b) = (points[0], points[COUNT - 1]);
            flat_face(&outline_wire(&[a, b, along(b, dirs[0], self.reach), along(a, dirs[0], self.reach)])?, &[])?
        } else {
            let row = |t: f64| points.iter().zip(&dirs).map(|(p, d)| along(*p, *d, t * self.reach)).collect();
            grid_face(&[0.0, 1.0 / 3.0, 2.0 / 3.0, 1.0].map(row))?
        };
        // The face's normal turned with the strip: at ±90° the strip stands square to it, and only the turned one says which
        // way the strip faces.
        let strip = facing(made, points[M], along(scale(normals[M], ca), side, -out * sa))?;
        self.kept_strip(strip, along(points[M], dirs[M], self.reach * 1e-3), edge)
    }

    /// A planar face grown past trimmed edges: with `neighbours` and straight edges all round, the picked edges moved out and
    /// the edges beside them lengthened (or shortened) to meet them, the face remade on the new outline with its holes;
    /// otherwise a strip with sides square to each picked edge, merged into the face.
    fn planar(&self, face: &Shape, picks: &[&Pick]) -> Result<Grown> {
        let op = self.op;
        if matches!(self.limit, Limit::Bounds) {
            return Err(op.refused("a plane has no bounds of its own to go back to: give a distance"));
        }
        let n = unit_or_zero(face.normal()?);
        let outer = face.outer_wire()?;
        let around = outer.explore(Kind::Edge)?;
        let is_line = |e: &Shape| -> Result<bool> { Ok(e.curve()?.is_line()) };
        let mut straight = self.options.neighbours;
        for e in &around {
            straight = straight && is_line(e)?;
        }
        let outward = |a: Vec3, b: Vec3| -> Result<Vec3> {
            let c = unit_or_zero(cross(unit_or_zero(sub(b, a)), n));
            let m = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0];
            Ok(if face.point_distance(along(m, c, self.tol * 50.0))? < self.tol { scale(c, -1.0) } else { c })
        };
        let places: Option<Vec<usize>> = picks.iter().map(|p| around.iter().position(|e| e.is_same(&p.edge))).collect();
        if let (true, Some(places)) = (straight, places) {
            let ends = around.iter().map(|e| Ok(e.ends()?)).collect::<Result<Vec<_>>>()?;
            let outline = self.moved_outline(&ends, &places, outward)?;
            let mut holes = face.explore(Kind::Wire)?;
            holes.retain(|w| !w.is_same(&outer));
            let made = op.or_not_built(flat_face(&outline_wire(&outline)?, &holes), "OCCT could not make the grown face")?;
            let inside = inside_point(face)?;
            let grown = facing(made, inside, normal_near(face, inside)?)?;
            let grown = if self.cutter.is_some() { self.kept(&grown, inside, picks.iter().map(|p| &p.edge))? } else { grown };
            return Ok(Grown { face: Some(grown), strips: Vec::new(), beyond: Some(Vec::new()) });
        }
        // Sides square to each picked edge: a rectangle off a straight edge (merged into the face), a law strip off a curve.
        let (mut parts, mut strips) = (vec![face.clone()], Vec::new());
        for p in picks {
            if !is_line(&p.edge)? {
                strips.push(Strip { face: self.law_strip(face, &p.edge, 0.0)?, role: format!("extend:{}", p.role) });
                continue;
            }
            let [a, b] = p.edge.ends()?;
            let off = scale(outward(a, b)?, self.reach);
            let made = flat_face(&outline_wire(&[a, b, add(b, off), add(a, off)])?, &[])?;
            let at = along(a, off, 0.5);
            let rectangle = facing(made, at, normal_near(face, at)?)?;
            let near = along(along(a, sub(b, a), 0.5), unit_or_zero(off), self.tol * 10.0);
            parts.push(self.kept_strip(rectangle, near, &p.edge)?);
        }
        let grown = if parts.len() > 1 { Some(self.merged(&parts)?) } else { None };
        Ok(Grown { face: grown, strips, beyond: Some(Vec::new()) })
    }

    /// The corners of an outline of straight edges with the edges at `moved` shifted out by the reach.
    fn moved_outline(&self, ends: &[[Vec3; 2]], moved: &[usize], outward: impl Fn(Vec3, Vec3) -> Result<Vec3>) -> Result<Vec<Vec3>> {
        let order = closed_loop(ends).ok_or_else(|| self.op.refused("the face's outline is not one closed loop"))?;
        let (first, last) = (ends[order[0]], ends[order[order.len() - 1]]);
        let mut at = if last.iter().any(|p| dist(first[0], *p) < 1e-4) { first[0] } else { first[1] };
        let mut corners = Vec::new();
        for k in &order {
            corners.push(at);
            at = if dist(ends[*k][0], at) < 1e-4 { ends[*k][1] } else { ends[*k][0] };
        }
        let count = order.len();
        let mut lines = Vec::new();
        for (i, k) in order.iter().enumerate() {
            let (a, b) = (corners[i], corners[(i + 1) % count]);
            let a_out = add(a, scale(outward(a, b)?, if moved.contains(k) { self.reach } else { 0.0 }));
            lines.push((a_out, unit_or_zero(sub(b, a))));
        }
        // p.a + s·p.d = q.a + t·q.d, in the plane.
        let meet = |(pa, pd): (Vec3, Vec3), (qa, qd): (Vec3, Vec3)| {
            let c = cross(pd, qd);
            let cc = dot(c, c);
            if cc < 1e-18 { qa } else { along(pa, pd, dot(cross(sub(qa, pa), qd), c) / cc) }
        };
        Ok((0..count).map(|i| meet(lines[(i + count - 1) % count], lines[i])).collect())
    }
}

/// The parts of a surface between a face's box and that box grown, each drawn through points of it (OCCT meets no face with a
/// surface past the end of the curve it was extruded from); none when one cannot be drawn.
fn parts_beyond(face: &Shape, used: [f64; 4], grow: [f64; 4]) -> Result<Option<Shapes>> {
    let [u1, u2, v1, v2] = [used[0] - grow[0], used[1] + grow[1], used[2] - grow[2], used[3] + grow[3]];
    let spans = [[u1, used[0], v1, v2], [used[1], u2, v1, v2], [u1, u2, v1, used[2]], [u1, u2, used[3], v2]];
    let drawn = |[a, b, c, d]: [f64; 4]| -> Result<Shape> {
        let at = |k: usize, low: f64, high: f64| low + ((high - low) * k as f64) / 16.0;
        let row = |i: usize| (0..17).map(|j| Ok(face.derivatives([at(i, a, b), at(j, c, d)])?.at)).collect::<Result<Vec<_>>>();
        Ok(grid_face(&(0..17).map(row).collect::<Result<Vec<_>>>()?)?)
    };
    readable(spans.into_iter().filter(|[a, b, c, d]| b - a > 1e-9 && d - c > 1e-9).map(drawn).collect())
}

/// What a check that must not end the work reads, or none where OCCT refuses it.
pub fn readable<T>(read: Result<T>) -> Result<Option<T>> {
    match read {
        Ok(x) => Ok(Some(x)),
        Err(e) if Fault::is_final(&e) => Err(e),
        Err(_) => Ok(None),
    }
}
