//! `sweepPath`: a region along a path in space, round its corners and twisted.

use super::Roled;
use super::pipe::{mitred_or_carried, on_plane};
use super::planar::pipe_roles;
use super::turn::outline_middle;
use super::walls::{Expected, motion_face, moved_cap, sewn_solid};
use crate::body::Body;
use crate::boolean::{Made, Operand, all_named, boolean, run, run_apart};
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::limits::{in_range, incomplete_curve, too_short};
use crate::names::{topology_by_roles, unnumbered};
use crate::parts::solid_count;
use crate::primitive::primitive;
use crate::wires::{circle_wire, in_space, loop_wire, space_edge};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, measure, trace};
use nuocad_kernel_api::{
    BooleanOperation, Frame, PrimitiveSolid, ProfileLoop, ProfileSegment, SpacePiece, SweepOrientation, SweepPath, SweepSection, Topology, Vec3,
};
use nuocad_kernel_geom::js::{json_numbers, number, rounded};
use nuocad_kernel_geom::mitre::{MitredPath, RunEnd, mitre_cut, mitred_path, mitres_hold};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::twist::{End, MAX_TWIST_DEG, TwistMotion, at_path_start, section_reach, turns_onto_itself, twist_crosses, twist_motion, twisted_loop};
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_geom_solidcore::space_path::{READS, piece_end, piece_length, piece_numbers, piece_start, piece_tangent};
use nuocad_kernel_occt::{BooleanKind, Carried, Integration, Pipe, Shape, wire};
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;

const MAX_PIECES: usize = 1000;
/// The least a twist moves a point of the section for it to count (mm): the kernel's own tolerance.
const LEAST_TWIST_MM: f64 = 1e-7;
/// How far a twisted sweep's volume may be from its section's area carried along the path, as a share of it.
const TWIST_VOLUME: f64 = 1e-5;

/// A section on its way along a path, checked.
struct Job<'a> {
    section: &'a SweepSection,
    /// The outline first.
    loops: Vec<&'a ProfileLoop>,
    pieces: &'a [SpacePiece],
    orientation: &'a SweepOrientation,
    summary: String,
}

/// A twist as the kernel builds it.
enum Twist {
    /// Every loop is a circle about the path, which the twist turns onto itself.
    Round,
    Turned(Box<Turned>),
}
struct Turned {
    /// The section's along the path.
    motion: TwistMotion,
    /// The section's at the path's start.
    frame: Frame,
    /// Of each loop's walls.
    names: Vec<Vec<String>>,
}

/// Where the seam of a circle runs along a corner's turn.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SeamAt {
    Inside,
    Outside,
}

/// Where a loop is swept: along these pieces, from this frame.
struct Along<'a> {
    pieces: &'a [SpacePiece],
    closed: bool,
    frame: &'a Frame,
    orientation: &'a SweepOrientation,
    /// The unit direction from a circle's middle to where it starts.
    seam: Option<Vec3>,
}

pub fn sweep_path(SweepPath { section, path, orientation, twist }: &SweepPath) -> Result<(Shape, Topology)> {
    swept(section, &path.pieces, orientation, twist.map_or(0.0, |t| t.0))
}

/// What a sweep is called in a failure.
fn summary_of(section: &SweepSection, pieces: &[SpacePiece]) -> String {
    let holes = if section.holes.is_empty() { String::new() } else { format!(" with {} hole(s)", section.holes.len()) };
    format!("a {}-piece section{holes} along a {}-piece path", section.outer.segments.len(), pieces.len())
}

/// Whether there is a section, a path and a direction to work with; else why not, and of what.
pub(super) fn usable(
    section: &SweepSection,
    loops: &[&ProfileLoop],
    pieces: &[SpacePiece],
    orientation: &SweepOrientation,
) -> std::result::Result<(), (String, String)> {
    let frame = &section.frame;
    let no = |why: String| Err((why, summary_of(section, pieces)));
    if pieces.is_empty() || pieces.len() > MAX_PIECES {
        return no(format!("the path needs 1…{MAX_PIECES} segments"));
    }
    if loops.iter().any(|l| l.segments.is_empty()) {
        return no("every loop of the section needs at least one piece".into());
    }
    let direction = if let SweepOrientation::Direction(d) = orientation { Some(*d) } else { None };
    let segments = || loops.iter().flat_map(|l| &l.segments);
    let placed = [frame.origin, frame.x_dir, frame.y_dir, frame.normal].into_iter().chain(direction).flatten();
    if !in_range(placed.chain(pieces.iter().flat_map(piece_numbers)).chain(segments().flat_map(profile::numbers))) {
        return no(format!("the path and the section must be finite and within ±{} mm", number(MODELLING_RANGE_MM)));
    }
    if let Some(d) = direction
        && !(length(d) > 1e-9)
    {
        return Err(("the sweep orientation direction must be a finite, non-zero vector".into(), json_numbers(&d)));
    }
    let empty = |p: &SpacePiece| matches!(p, SpacePiece::Bezier { points, .. } if points.is_empty());
    if pieces.iter().any(|p| empty(p) || !(piece_length(p) >= MIN_LENGTH_MM)) {
        return no("a path segment has no direction".into());
    }
    if let Some(tiny) = too_short(segments()) {
        return no(format!("piece {} is shorter than {} mm", tiny.curve_id(), number(MIN_LENGTH_MM)));
    }
    Ok(())
}

fn swept(section: &SweepSection, pieces: &[SpacePiece], orientation: &SweepOrientation, twist: f64) -> Result<(Shape, Topology)> {
    let frame = &section.frame;
    let loops: Vec<&ProfileLoop> = std::iter::once(&section.outer).chain(&section.holes).collect();
    let summary = summary_of(section, pieces);
    let no = |why: String| -> Fault { refused("sweep", why, summary.clone()) };
    usable(section, &loops, pieces, orientation).map_err(|(why, input)| refused("sweep", why, input))?;
    let direction = if let SweepOrientation::Direction(d) = orientation { Some(*d) } else { None };
    let n = unit_or_zero(frame.normal);
    let mut tangents: Vec<Vec3> = Vec::new();
    for p in pieces {
        let places = if matches!(p, SpacePiece::Line { .. }) { 1 } else { 17 };
        tangents.extend((0..places).map(|i| piece_tangent(p, f64::from(i) / 16.0)));
    }
    // What a mode cannot follow is refused in upstream's words (sweep_path.rs).
    if *orientation == SweepOrientation::Parallel && tangents.iter().any(|t| dot(*t, n).abs() < ((5.0 * PI) / 180.0).sin()) {
        let why = "kept parallel, the profile would lie along the sweep path: the path must keep crossing the profile's plane (by 5 deg or more)";
        return Err(no(why.into()));
    }
    if let Some(d) = direction.map(unit_or_zero)
        && tangents.iter().any(|t| length(along(*t, d, -dot(*t, d))) < 1e-3)
    {
        return Err(no("the sweep path runs along the orientation direction".into()));
    }
    let start = piece_start(&pieces[0]);
    let far = frame.origin.iter().fold(1.0, |most: f64, x| most.max(x.abs()));
    if *orientation != SweepOrientation::Parallel && dot(piece_tangent(&pieces[0], 0.0), n).abs() < 1e-6 && dot(sub(start, frame.origin), n).abs() < 1e-6 * far
    {
        let why = "the profile lies along the path where the sweep starts (its plane holds the path's direction there), so carried along the path it would sweep no volume: draw the profile across the path";
        return Err(no(why.into()));
    }
    let job = Job { section, loops, pieces, orientation, summary: summary.clone() };
    let turn = job.twist(twist)?;
    // A path with corners reads the section's points before any edge is made of them.
    if let Some(why) = incomplete_curve(job.loops.iter().flat_map(|l| &l.segments)) {
        return Err(no(why));
    }
    // Round corners: OCCT's own mitres where they are right, so that a sweep keeps the faces it had, else upstream's way.
    let round = if turn.is_some() { None } else { mitred_path(&READS, pieces, orientation, frame, &job.loops).map_err(no)? };
    job.build(turn.as_ref(), round.as_ref()).explain("sweep", || summary.clone())
}

impl Job<'_> {
    fn not_built(&self, why: impl Into<String>) -> Fault {
        not_built("sweep", why, self.summary.clone())
    }

    /// The name of the wall a section's curve grows.
    fn wall(&self, curve_id: &str) -> String {
        self.section.wall_role.as_ref().map_or_else(|| format!("side:{curve_id}"), |r| r.name(curve_id))
    }

    fn build(&self, turn: Option<&Twist>, round: Option<&MitredPath>) -> Result<(Shape, Topology)> {
        let start = piece_start(&self.pieces[0]);
        let closed = dist(piece_end(&self.pieces[self.pieces.len() - 1]), start) < EPS;
        // In a twisted sweep a circle about the path is swept without the twist, but square to the path as the twisted loops
        // are: OCCT's sweep toward a direction leans the section where the path runs partly along it, and narrows it.
        let plain =
            if turn.is_some() && matches!(self.orientation, SweepOrientation::Direction(_)) { &SweepOrientation::Perpendicular } else { self.orientation };
        let along = Along { pieces: self.pieces, closed, frame: &self.section.frame, orientation: plain, seam: None };
        let n = unit_or_zero(self.section.frame.normal);
        let one = |(k, l): (usize, &&ProfileLoop)| -> Result<Roled> {
            if let Some(Twist::Turned(t)) = turn
                && !turns_onto_itself(self.pieces, &t.frame, l)
            {
                return self.twist_loop(l, &t.motion, &t.frame, &t.names[k]);
            }
            // At a corner into an arc OCCT's mitre crosses itself; without one a section that does not turn with the path is
            // carried round as it is.
            if round.is_some() { self.sweep_loop(l, &along, n, true) } else { mitred_or_carried(|mitred| self.sweep_loop(l, &along, n, mitred)) }
        };
        let holds = round.is_some_and(|r| trace::check("the kernel's own mitres hold at the path's corners", mitres_hold(&READS, r, &self.section.outer)));
        let mut parts = Vec::new();
        if round.is_none() || holds {
            match self.loops.iter().enumerate().map(one).collect::<Result<Vec<_>>>() {
                Ok(made) => parts = made,
                Err(e) if round.is_none() || !e.is_told() => return Err(e),
                Err(_) => trace::tried("the kernel's own mitres", "did not build"),
            }
        }
        if let Some(round) = round
            && parts.is_empty()
        {
            parts.push(trace::stage("mitre", || self.mitred_solid(round, holds, SeamAt::Inside))?);
        }
        let (whole, holes) = parts.split_first().ok_or_else(|| self.not_built("the kernel could not sweep the section along the path"))?;
        if holes.is_empty() {
            let topology = topology_by_roles(&whole.body.shape, &whole.roles).explain("sweep", || format!("topology of {}", self.summary))?;
            return Ok((whole.body.shape.clone(), topology));
        }
        let tools: Vec<Operand> = holes.iter().map(Roled::operand).collect();
        let cut = boolean(BooleanOperation::Cut, whole.operand(), &tools)?;
        let Some(body) = cut.body.filter(|_| cut.pieces == 1) else {
            return Err(self.not_built("the section's holes do not leave one solid: a hole reaches the outline"));
        };
        if matches!(turn, Some(Twist::Turned(..))) && !trace::check("the holes left what they should", holes_cut_out(&parts, &body)?) {
            return Err(self.not_built("the kernel could not cut the section's holes from the twisted sweep; change the twist or a hole a little"));
        }
        Ok((body.shape, cut.topology))
    }

    /// The sweep's twist, checked. None without one, or with one that no point of the section would show.
    fn twist(&self, twist: f64) -> Result<Option<Twist>> {
        if twist == 0.0 {
            return Ok(None);
        }
        if !(twist.abs() <= MAX_TWIST_DEG) {
            return Err(refused(
                "sweep",
                format!("the sweep twist must be within four turns ({} deg)", number(MAX_TWIST_DEG)),
                format!("{} deg", number(twist)),
            ));
        }
        let no = |why: String| -> Fault { refused("sweep", why, format!("{}, twisted {} deg", self.summary, number(twist))) };
        if let Some(why) = incomplete_curve(self.loops.iter().flat_map(|l| &l.segments)) {
            return Err(no(why));
        }
        let own = &self.section.frame;
        let frame = at_path_start(&READS, self.pieces, self.orientation, own, in_space(own, outline_middle(&self.section.outer))).map_err(no)?;
        let reach = section_reach(self.loops.iter().copied(), &frame, piece_start(&self.pieces[0]));
        if (reach * twist.abs() * PI) / 180.0 < LEAST_TWIST_MM {
            return Ok(None);
        }
        // Every loop a circle about the path: the twist changes nothing.
        let round = self.loops.iter().all(|l| turns_onto_itself(self.pieces, &frame, l));
        let square = round && matches!(self.orientation, SweepOrientation::Direction(_));
        let orientation = if square { &SweepOrientation::Perpendicular } else { self.orientation };
        let motion = twist_motion(&READS, self.pieces, orientation, twist, reach).map_err(no)?;
        if let Some(crosses) = twist_crosses(&motion, &frame, &self.section.outer) {
            return Err(no(crosses.into()));
        }
        if round {
            return Ok(Some(Twist::Round));
        }
        let names = self.twist_names(&motion, &frame)?;
        Ok(Some(Twist::Turned(Box::new(Turned { motion, frame, names }))))
    }

    /// The name of each wall of a twisted sweep, by loop, then piece of the path, then section curve: the one the same wall
    /// has without the twist, so that a twist put on, changed or taken off renames no face. A curve that sweeps one wall
    /// gives it its own; several (a path of several pieces, a spline) take the names of the plain sweep's nearest. Where the
    /// plain sweep has one face over several pieces of the path (the flat sides round a bend in their plane), the twisted one
    /// has a face for each: the nearest keeps the name, and the others get numbers of their own along the path.
    fn twist_names(&self, motion: &TwistMotion, frame: &Frame) -> Result<Vec<Vec<String>>> {
        struct Wall {
            base: String,
            center: Vec3,
            role: Option<String>,
        }
        let mut walls: Vec<Wall> = Vec::new();
        let mut counts = Vec::new();
        for l in &self.loops {
            let made = twisted_loop(motion, frame, l).map_or_else(|_| Vec::new(), |made| made.walls);
            counts.push(made.len());
            walls.extend(made.into_iter().map(|w| Wall { base: self.wall(&w.curve.curve_id), center: w.center, role: None }));
        }
        let mut groups: Vec<Vec<usize>> = Vec::new();
        let mut group_of: HashMap<&str, usize> = HashMap::new();
        for (k, w) in walls.iter().enumerate() {
            let g = *group_of.entry(&w.base).or_insert_with(|| {
                groups.push(Vec::new());
                groups.len() - 1
            });
            groups[g].push(k);
        }
        if groups.iter().any(|g| g.len() > 1) {
            // The plain sweep numbers its walls by its faces' centres, down to rounding where they tie: asked, not guessed.
            let plain = match trace::stage("sweep without the twist", || swept(self.section, self.pieces, self.orientation, 0.0)) {
                Ok((_, topology)) => topology.faces,
                Err(e) if !e.is_told() => return Err(e),
                Err(_) => Vec::new(),
            };
            for group in &groups {
                let base = walls[group[0]].base.clone();
                let faces: Vec<_> = plain.iter().filter(|f| f.role == base || unnumbered(&f.role) == base).collect();
                // The nearest pairs first, along the path where two are as near: a wall the plain sweep has too is its own
                // face's.
                let far = |w: usize, f: usize| (dist(faces[f].center, walls[w].center) * 1e5 + 0.5).floor();
                let mut pairs: Vec<(usize, usize, f64)> =
                    group.iter().flat_map(|w| (0..faces.len()).map(move |f| (*w, f))).map(|(w, f)| (w, f, far(w, f))).collect();
                pairs.sort_by(|a, b| a.2.total_cmp(&b.2));
                let mut used: HashSet<String> = HashSet::new();
                for (w, f, _) in pairs {
                    let role = &faces[f].role;
                    if walls[w].role.is_none() && !used.contains(role) {
                        used.insert(role.clone());
                        walls[w].role = Some(role.clone());
                    }
                }
                let mut next = 1;
                for w in group {
                    while walls[*w].role.is_none() {
                        let name = if next == 1 { base.clone() } else { format!("{base}#{next}") };
                        if used.insert(name.clone()) {
                            walls[*w].role = Some(name);
                        }
                        next += 1;
                    }
                }
            }
        }
        let mut all = walls.into_iter().map(|w| w.role.unwrap_or(w.base));
        Ok(counts.into_iter().map(|n| all.by_ref().take(n).collect()).collect())
    }

    /// One loop of a twisted sweep's section as a solid.
    fn twist_loop(&self, section: &ProfileLoop, motion: &TwistMotion, frame: &Frame, names: &[String]) -> Result<Roled> {
        let made = twisted_loop(motion, frame, section).map_err(|why| refused("sweep", why, self.summary.clone()))?;
        let mut walls = Vec::new();
        for (w, name) in made.walls.iter().zip(names) {
            walls.push((motion_face("sweep", name, &w.poles, &w.curve, &w.motion)?, name.clone()));
        }
        if !motion.closed {
            for (role, end) in [("start", End::Start), ("end", End::End)] {
                walls.push((moved_cap("sweep", section, |p| made.at(p, end), frame.normal, role, &self.summary)?, role.into()));
            }
        }
        let expected = Expected { volume: made.volume, within: TWIST_VOLUME * made.volume };
        let (shape, roles) = sewn_solid("sweep", &self.summary, &expected, |s| Ok(measure::volume_of(s)?.0), &walls)?;
        Ok(Roled { body: Body::of(shape), roles })
    }

    /// One loop swept into a solid by OCCT. `mitred`: how it goes round a corner.
    fn sweep_loop(&self, section: &ProfileLoop, on: &Along, normal: Vec3, mitred: bool) -> Result<Roled> {
        let world = |p| in_space(on.frame, p);
        let spine = wire(&on.pieces.iter().map(space_edge).collect::<Result<Vec<_>>>()?)?;
        let outline = match (on.seam, &section.segments[0]) {
            (Some(x), ProfileSegment::Circle { center, r, .. }) => circle_wire(world(*center), x, cross(normal, x), *r)?,
            _ => loop_wire(section, world, normal)?,
        };
        let carried = match on.orientation {
            SweepOrientation::Perpendicular => Carried::Turning,
            SweepOrientation::Parallel => Carried::Fixed { normal, x: on.frame.x_dir },
            SweepOrientation::Direction(d) => Carried::Toward(unit_or_zero(*d)),
        };
        let made = trace::stage("sweep", || Pipe::new(&spine, &outline, carried, mitred, 1.0))?;
        let mut made = made.ok_or_else(|| self.not_built("the kernel could not sweep the section along the path"))?;
        if !made.close()? {
            return Err(self.not_built("the sweep does not close into a solid"));
        }
        let shape = made.shape()?;
        trace::built(&shape);
        if !trace::check("the sweep is one valid solid", solid_count(&shape)? == 1 && trace::stage("check", || shape.is_valid())?) {
            // OCCT's mitres break down for a section slanted to the path along a path of several corners: said apart from a
            // real crossing. Only a sweep toward a direction ends here, the others go to `mitred_solid`.
            let slanted =
                *on.orientation != SweepOrientation::Parallel && on.pieces.len() > 2 && dot(piece_tangent(&on.pieces[0], 0.0), normal).abs() < 1.0 - 1e-9;
            return Err(self.not_built(if slanted {
                "the kernel could not mitre the corners of this path for a section drawn slanted to it; draw the section square to the path where it starts, or let it turn with the path (orientation perpendicular)"
            } else {
                "the sweep crosses itself: the path bends tighter than the section is wide, or runs across itself"
            }));
        }
        let (volume, _) = shape.volume_by(Integration::FixedOrder)?;
        // No volume against the walls' area too: a section carried flat along the path (or one far off it) closes a shell of
        // real area round nothing. A real solid's volume is far above 1e-9 of its area to the 3/2 (a tube of the thinnest
        // section along the longest path is still 1e-7 of it).
        let least = MIN_LENGTH_MM.powi(3).max(1e-9 * shape.area()?.powf(1.5));
        if !trace::check("the sweep has a volume", volume.abs() > least) {
            let why = "the profile lies in the path's own plane, so carried along the path it would stay in that plane and sweep no volume: draw the profile across the path";
            return Err(self.not_built(why));
        }
        let roles = pipe_roles(&made, &shape, &outline, &section.segments, |p| on_plane(on.frame, p), |id| self.wall(id), !on.closed)?;
        Ok(Roled { body: Body::of(shape), roles })
    }

    /// The section swept round the corners of a path as upstream does (smlib_sweeps.rs cornered): each run on its own, its
    /// holes cut, on past its corners and cut back to the planes that halve them, and the runs joined; where hollow runs pass
    /// through each other, their walls stay. A part of a mitre's plane that no other run covers is the face `mitre`. `apart`:
    /// the runs meet nowhere but at their corners.
    fn mitred_solid(&self, path: &MitredPath, apart: bool, seam_at: SeamAt) -> Result<Roled> {
        let unjoined = "the kernel could not join the sweep's parts at the corners of its path; make the profile narrower or the path's lines longer, or change either a little";
        let joined = |first: &Roled, rest: &[Roled]| -> Result<Roled> {
            if !apart {
                return combined(BooleanKind::Fuse, first, rest);
            }
            Ok(roled(run_apart(BooleanKind::Fuse, &[first.operand()], &rest.iter().map(Roled::operand).collect::<Vec<_>>(), true)?))
        };
        let join = || -> Result<Option<Roled>> {
            let runs = (0..path.runs.len()).map(|i| self.mitred_run(path, i, seam_at)).collect::<Result<Vec<_>>>()?;
            let mut runs = runs.into_iter();
            let Some(first) = runs.next() else { return Ok(None) };
            let rest: Vec<Roled> = runs.collect();
            let whole = if rest.is_empty() { first } else { joined(&first, &rest)? };
            let shape = &whole.body.shape;
            Ok(if trace::check("the parts join into one valid solid", solid_count(shape)? == 1 && whole.body.is_valid()?) { Some(whole) } else { None })
        };
        match join() {
            Ok(Some(whole)) => return Ok(whole),
            Ok(None) => {}
            Err(Fault::Told(t)) if t.operation == "boolean" && !t.is_final() => trace::tried("join the parts", t.detail),
            Err(e) => return Err(e),
        }
        if seam_at == SeamAt::Inside && self.loops.iter().any(|l| matches!(l.segments[0], ProfileSegment::Circle { .. })) {
            return self.mitred_solid(path, apart, SeamAt::Outside);
        }
        Err(self.not_built(unjoined))
    }

    /// One run of a path with corners, its holes cut and its ends cut back to their mitres.
    fn mitred_run(&self, path: &MitredPath, i: usize, seam_at: SeamAt) -> Result<Roled> {
        let run = &path.runs[i];
        let mitres = [path.mitres[i], path.mitres[i + 1]];
        let cuts = [(mitres[0], RunEnd::Start), (mitres[1], RunEnd::End)].map(|(m, end)| m.map(|m| mitre_cut(&READS, run, &m, end, self.loops[0])));
        let (first, last) = (&run.pieces[0], &run.pieces[run.pieces.len() - 1]);
        let [before, after] = cuts.map(|c| c.map_or(0.0, |c| c.lead));
        let (from, to) = (piece_start(first), piece_end(last));
        let (start, end) = (along(from, piece_tangent(first, 0.0), -before), along(to, piece_tangent(last, 1.0), after));
        // No face is named by a lead's curve.
        let line = |from: Vec3, to: Vec3| SpacePiece::Line { from, to, curve_id: String::new() };
        // Lines on one line run on as one; past anything else, also lines that bend too little for a corner, the lead is a
        // line of its own.
        let ahead = unit_or_zero(sub(to, from));
        let straight = run.pieces.iter().all(|p| matches!(p, SpacePiece::Line { .. }) && length(cross(sub(piece_end(p), from), ahead)) < EPS);
        let mut pieces = Vec::new();
        if straight {
            pieces.push(line(start, end));
        } else {
            if before != 0.0 {
                pieces.push(line(start, from));
            }
            pieces.extend(run.pieces.iter().cloned());
            if after != 0.0 {
                pieces.push(line(to, end));
            }
        }
        let pose = run.poses[0];
        let at = Frame { origin: along(pose.origin, piece_tangent(first, 0.0), -before), ..pose };
        // A tube's seam runs along the inside of the turn, where the mitres leave least of it: elsewhere OCCT fails to join
        // tubes that pass through each other, or not, as the path happens to lie in space. Only where the parts will not join so
        // does it run along the outside: a round section a degree or so off square, at a corner of a few degrees into an arc.
        let (inside, there) = match mitres {
            [Some(m), _] => (cross(m.axis, piece_tangent(first, 0.0)), pose),
            [None, Some(m)] => (cross(m.axis, piece_tangent(last, 1.0)), run.poses[run.poses.len() - 1]),
            [None, None] => (pose.x_dir, pose),
        };
        let side = if seam_at == SeamAt::Inside { 1.0 } else { -1.0 };
        let seam = unit_or_zero(along(scale(pose.x_dir, side * dot(inside, there.x_dir)), pose.y_dir, side * dot(inside, there.y_dir)));
        // Only an open path's two ends are caps; every other end of a run lies in what its mitre cuts away.
        let capped = |role: &str| !path.closed && if role == "start" { i == 0 } else { i + 1 == path.runs.len() };
        let on = Along { pieces: &pieces, closed: false, frame: &at, orientation: &SweepOrientation::Perpendicular, seam: Some(seam) };
        let mut solids = Vec::new();
        for l in &self.loops {
            let normal = unit_or_zero(at.normal);
            let mut solid = match self.sweep_loop(l, &on, normal, true) {
                // Lines that bend by less than a corner's turn: OCCT's mitres of them cross, and the section goes on as it is.
                Err(e) if e.is_told() && pieces.len() > 1 => self.sweep_loop(l, &on, normal, false)?,
                other => other?,
            };
            for role in &mut solid.roles {
                if (role == "start" || role == "end") && !capped(role) {
                    *role = "mitre".into();
                }
            }
            solids.push(solid);
        }
        let holes = solids.split_off(1);
        let outer = solids.remove(0);
        let mut part = if holes.is_empty() { outer } else { combined(BooleanKind::Cut, &outer, &holes)? };
        for cut in cuts.into_iter().flatten() {
            let (cutter, topology) = primitive(&PrimitiveSolid::Box { size: cut.size }, &cut.frame)?;
            let cutter = Roled { body: Body::of(cutter), roles: vec!["mitre".into(); topology.faces.len()] };
            part = combined(BooleanKind::Cut, &part, &[cutter])?;
            if solid_count(&part.body.shape)? == 0 {
                let place = from.map(|x| rounded(x, 3)).join(", ");
                return Err(self.not_built(format!(
                    "the corners of the path leave nothing of the sweep along its line at ({place}): the profile lies too far inside the turn; draw it nearer to the path, or that part of the path longer"
                )));
            }
        }
        Ok(part)
    }
}

/// A boolean of a sweep's parts, its faces by the names they had: numbered only once the sweep is whole.
fn combined(kind: BooleanKind, target: &Roled, tools: &[Roled]) -> Result<Roled> {
    Ok(roled(run(kind, &[target.operand()], &tools.iter().map(Roled::operand).collect::<Vec<_>>(), true)?))
}
fn roled(made: Made) -> Roled {
    Roled { body: made.body, roles: all_named(made.roles) }
}

/// Whether a sweep with its holes cut out has the volume that leaves, the outline's solid first of `parts` and the holes'
/// after it.
fn holes_cut_out(parts: &[Roled], made: &Body) -> Result<bool> {
    let volumes = parts.iter().map(|p| Ok(p.body.volume()?.0)).collect::<Result<Vec<f64>>>()?;
    let holes = volumes[1..].iter().fold(0.0, |a, b| a + b);
    Ok((made.volume()?.0 - (volumes[0] - holes)).abs() <= TWIST_VOLUME * volumes[0])
}
