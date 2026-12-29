//! A sweep round the sharp corners of its path (src/kernel/mitre.ts): the smooth runs between the corners with the
//! section's place on each, the plane that halves each corner, what a mitre cuts away, and whether the kernel's own mitres
//! are enough.
//!
//! The construction is solidcraft's, crates/kernel-solidcore/src/smlib_sweeps.rs (smooth_runs, cornered, mitre_of,
//! corner_mitre_lead, mitre_cutter) at 0b976da3bc2406ccde5b057f049805e1a13a8ab6 (MIT OR Apache-2.0): each run is swept on
//! its own, straight on past its corners, and cut back to the planes that halve them, where the next run, cut the same way,
//! meets it face to face. So a stretch shorter than its mitres take keeps what lies between their planes and no more, and
//! runs that pass through each other are joined into one solid.

use crate::frame::in_space;
use crate::js::{Extreme, hypot, rounded};
use crate::path::Reads;
use crate::twist::{CORNER_TURN, apart, at_path_start, carried_frame, centre_of, outline_points, tangent_of, turn_between, turned_frame, turns_onto_itself};
use crate::vec3::{add, along, cross, dot, len3, scale, sub, unit_or_nan as unit};
use nuocad_kernel_api::{Frame, ProfileLoop, ProfileSegment, SpacePiece, SweepOrientation, Vec2, Vec3};
use std::f64::consts::PI;

/// The plane that halves a corner of the path.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mitre {
    pub at: Vec3,
    /// Halfway between the directions into the corner and out of it, along the path.
    pub normal: Vec3,
    /// What the path turns about there.
    pub axis: Vec3,
}

/// A stretch of a path without corners.
#[derive(Clone, Debug, PartialEq)]
pub struct PathRun {
    pub pieces: Vec<SpacePiece>,
    /// The section's frame where each piece starts, and where the last one ends.
    pub poses: Vec<Frame>,
}

/// A path with corners.
#[derive(Clone, Debug, PartialEq)]
pub struct MitredPath {
    pub runs: Vec<PathRun>,
    /// Where each run starts, and where the last one ends: none at an open path's ends, and where a closed one is parted
    /// without a corner.
    pub mitres: Vec<Option<Mitre>>,
    pub closed: bool,
}

/// A box that cuts one end of a run back to its mitre, and how far the run is swept on past the corner for it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MitreCut {
    pub lead: f64,
    pub frame: Frame,
    pub size: Vec3,
}

/// The most two directions may differ by for the path to turn a corner (upstream mitre_of): past it the path runs back.
const TURNS_BACK: f64 = PI - 1e-3;
/// How far apart the ends of a closed path may lie, in mm (the kernel's own tolerance).
const CLOSED_MM: f64 = 1e-6;
/// How much of a stretch must be left between its mitres for the kernel's own mitres to be trusted, in mm.
const LEFT_MM: f64 = 1e-6;
/// The parts a curved piece is read in, where the section's way is taken for straight: this many a turn.
const PARTS_PER_TURN: f64 = 36.0;

/// Whether a section with this orientation turns with the path as one kept square to it does: also toward a direction
/// square to the plane the path lies in.
fn turns_with_path(read: &Reads, pieces: &[SpacePiece], orientation: &SweepOrientation) -> bool {
    let SweepOrientation::Direction(d) = orientation else { return *orientation == SweepOrientation::Perpendicular };
    let d = unit(*d);
    let places = |p: &SpacePiece| if matches!(p, SpacePiece::Line { .. }) { 1 } else { 33 };
    pieces.iter().all(|p| (0..places(p)).all(|i| dot(tangent_of(read, p, f64::from(i) / 32.0), d).abs() < 1e-6))
}

/// Where a piece of a path ends, with the way it runs there and the way the next one leaves (the first one's after the
/// last), and the turn between them in radians: 0 at the end of an open path.
struct Joint {
    into: Vec3,
    out: Vec3,
    at: Vec3,
    turn: f64,
}

fn joints_of(read: &Reads, pieces: &[SpacePiece]) -> (Vec<Joint>, bool) {
    let last = pieces.len() - 1;
    let closed = len3(sub((read.end)(&pieces[last]), (read.start)(&pieces[0]))) < CLOSED_MM;
    let joint = |(i, p): (usize, &SpacePiece)| {
        let (into, out) = (tangent_of(read, p, 1.0), tangent_of(read, &pieces[(i + 1) % pieces.len()], 0.0));
        Joint { into, out, at: (read.end)(p), turn: if i < last || closed { turn_between(into, out) } else { 0.0 } }
    };
    (pieces.iter().enumerate().map(joint).collect(), closed)
}

/// Whether a path turns a corner, also where a closed one starts.
pub fn has_corner(read: &Reads, pieces: &[SpacePiece]) -> bool {
    joints_of(read, pieces).0.iter().any(|j| j.turn > CORNER_TURN)
}

/// The runs of a path with corners and the section on `frame` (its outline first in `loops`) at each of their pieces, or why
/// there is no sweep. None for a path without corners and for a section that does not turn with the path.
pub fn mitred_path(
    read: &Reads,
    pieces: &[SpacePiece],
    orientation: &SweepOrientation,
    frame: &Frame,
    loops: &[&ProfileLoop],
) -> Result<Option<MitredPath>, String> {
    let (joints, closed) = joints_of(read, pieces);
    let is_corner = |i: usize| joints[i].turn > CORNER_TURN;
    if !(0..joints.len()).any(is_corner) || !turns_with_path(read, pieces, orientation) {
        return Ok(None);
    }
    if let Some(back) = joints.iter().find(|j| j.turn > TURNS_BACK) {
        return Err(format!("the path turns back on itself at a corner, at ({})", back.at.map(|x| rounded(x, 3)).join(", ")));
    }
    let first = at_path_start(read, pieces, &SweepOrientation::Perpendicular, frame, centre_of(loops[0], frame))?;
    let mitre = |i: usize| {
        let j = &joints[i];
        is_corner(i).then(|| Mitre { at: j.at, normal: unit(add(j.into, j.out)), axis: unit(cross(j.into, j.out)) })
    };
    let (mut runs, mut mitres): (Vec<PathRun>, Vec<Option<Mitre>>) = (Vec::new(), Vec::new());
    let mut pose = first;
    for (i, p) in pieces.iter().enumerate() {
        if i == 0 || is_corner(i - 1) {
            runs.push(PathRun { pieces: Vec::new(), poses: vec![pose] });
            mitres.push(if i > 0 {
                mitre(i - 1)
            } else if closed {
                mitre(pieces.len() - 1)
            } else {
                None
            });
        }
        let end = carried_frame(read, p, &pose, 0.0, 1.0);
        if let Some(run) = runs.last_mut() {
            run.pieces.push(p.clone());
            run.poses.push(end);
        }
        pose = if i + 1 < joints.len() { turned_frame(&end, joints[i].at, joints[i].into, joints[i].out) } else { end };
    }
    mitres.push(if closed { mitres[0] } else { None });
    if closed && mitres[0].is_none() {
        // A closed path that starts inside a run: that run whole, so that both its mitres cut all of it. Not where the
        // section comes back turned, which leaves a step at the start as upstream does.
        let count = runs.len();
        let end = runs[count - 1].poses[runs[count - 1].poses.len() - 1];
        let lands = |q: &Vec2| len3(sub(in_space(&first, *q), in_space(&end, *q))) < CLOSED_MM;
        if loops.iter().all(|l| turns_onto_itself(pieces, &first, l)) || loops.iter().all(|l| outline_points(l).iter().all(lands)) {
            let (head, last) = (runs.remove(0), runs.pop());
            let cut = mitres[count - 1];
            // A path with one corner, inside it, has two runs here, which this makes one.
            let mut whole = last.unwrap_or(PathRun { pieces: Vec::new(), poses: vec![first] });
            whole.pieces.extend(head.pieces);
            whole.poses.pop();
            whole.poses.extend(head.poses);
            runs.insert(0, whole);
            mitres = std::iter::once(cut).chain(mitres[1..count - 1].iter().copied()).chain([cut]).collect();
        }
    }
    if let [one] = &runs[..] {
        // One run round to its own corner: in two, so that no solid has to meet itself.
        return Ok(Some(MitredPath { runs: halved(read, one).into(), mitres: vec![mitres[0], None, mitres[1]], closed }));
    }
    Ok(Some(MitredPath { runs, mitres, closed }))
}

/// A run as two that meet half-way along it, or at a joint of its pieces next to there. Half-way is as far from the corner
/// as a run gets: what mitres one end also cuts a part of the run that lies beside that end, past the corner's plane.
fn halved(read: &Reads, PathRun { pieces, poses }: &PathRun) -> [PathRun; 2] {
    let lengths: Vec<f64> = pieces.iter().map(read.length).collect();
    let long: f64 = lengths.iter().copied().reduce(|a, b| a + b).unwrap_or(0.0);
    let joint = 0.01 * long;
    let (mut k, mut left) = (0, long / 2.0);
    while left > lengths[k] {
        left -= lengths[k];
        k += 1;
    }
    if lengths[k] - left < joint {
        (k, left) = (k + 1, 0.0);
    }
    let run = |pieces: Vec<SpacePiece>, poses: Vec<Frame>| PathRun { pieces, poses };
    if left < joint {
        return [run(pieces[..k].to_vec(), poses[..=k].to_vec()), run(pieces[k..].to_vec(), poses[k..].to_vec())];
    }
    let t = left / lengths[k];
    let middle = carried_frame(read, &pieces[k], &poses[k], 0.0, t);
    let [before, after] = (read.split)(&pieces[k], t);
    [
        run([&pieces[..k], &[before]].concat(), [&poses[..=k], &[middle]].concat()),
        run([&[after], &pieces[k + 1..]].concat(), [&[middle], &poses[k + 1..]].concat()),
    ]
}

/// The least value over a loop of one that is linear in its plane: exact for lines and for a circle.
fn least_over(section: &ProfileLoop, points: &[Vec2], value: impl Fn(Vec2) -> f64) -> f64 {
    if let ProfileSegment::Circle { center: [x, y], r, .. } = &section.segments[0] {
        let middle = value([*x, *y]);
        return middle - hypot(&[value([x + r, *y]) - middle, value([*x, y + r]) - middle]);
    }
    points.iter().fold(f64::INFINITY, |least, q| least.least(value(*q)))
}

/// A part of a sweep, the hull of its points; a curve's bulge between them is `slack`.
struct Part {
    run: usize,
    hull: Vec<Vec3>,
    middle: Vec3,
    reach: f64,
    slack: f64,
    first: bool,
    last: bool,
}

impl Part {
    fn new(run: usize, hull: Vec<Vec3>, slack: f64) -> Self {
        let middle = scale(hull.iter().copied().reduce(add).unwrap_or_default(), 1.0 / hull.len() as f64);
        let reach = hull.iter().fold(f64::NEG_INFINITY, |most, p| most.most(len3(sub(*p, middle))));
        Self { run, middle, reach, hull, slack, first: false, last: false }
    }
}

/// Whether the kernel's own mitres (OCCT's BRepBuilderAPI_RightCorner) make the right solid of an outline round this path:
/// every corner lies between two lines, each line keeps some length between its ends for all of the outline, and no two runs
/// come near each other but where they meet. OCCT says nothing where one of these fails: a wall with less than nothing left
/// runs backwards, and its solid passes through itself. Where a curve is only read in parts, a near miss counts as one that
/// fails.
pub fn mitres_hold(read: &Reads, path: &MitredPath, outline: &ProfileLoop) -> bool {
    let points = outline_points(outline);
    let straight = outline.segments.iter().all(|s| matches!(s, ProfileSegment::Line { .. } | ProfileSegment::Circle { .. }));
    let size = points.iter().fold(f64::NEG_INFINITY, |most, q| most.most(hypot(&[q[0] - points[0][0], q[1] - points[0][1]])));
    let is_line = |p: &SpacePiece| matches!(p, SpacePiece::Line { .. });
    let mut parts: Vec<Part> = Vec::new();
    for (r, run) in path.runs.iter().enumerate() {
        let (entry, exit, last) = (path.mitres[r], path.mitres[r + 1], run.pieces.len() - 1);
        if (entry.is_some() && !is_line(&run.pieces[0])) || (exit.is_some() && !is_line(&run.pieces[last])) {
            return false;
        }
        let from = parts.len();
        for (i, piece) in run.pieces.iter().enumerate() {
            let pose = run.poses[i];
            if is_line(piece) {
                let (t, long) = (tangent_of(read, piece, 0.0), (read.length)(piece));
                let until = |m: Option<Mitre>, open: f64, q: Vec2| m.map_or(open, |m| dot(sub(m.at, in_space(&pose, q)), m.normal) / dot(t, m.normal));
                let start = |q: Vec2| until(entry.filter(|_| i == 0), 0.0, q);
                let end = |q: Vec2| until(exit.filter(|_| i == last), long, q);
                if !(least_over(outline, &points, |q| end(q) - start(q)) > if straight { LEFT_MM } else { 1e-3 * size }) {
                    return false;
                }
                let hull = points.iter().flat_map(|q| [along(in_space(&pose, *q), t, start(*q)), along(in_space(&pose, *q), t, end(*q))]).collect();
                parts.push(Part::new(r, hull, 0.0));
                continue;
            }
            let way = |k: usize| tangent_of(read, piece, k as f64 / 32.0);
            let turn = (0..32).fold(0.0, |turn, k| turn + turn_between(way(k), way(k + 1)));
            let n = ((turn / (2.0 * PI)) * PARTS_PER_TURN).ceil().most(1.0);
            let mut at = pose;
            for k in 0..n as usize {
                let next = carried_frame(read, piece, &at, k as f64 / n, (k + 1) as f64 / n);
                let hull = points.iter().flat_map(|q| [in_space(&at, *q), in_space(&next, *q)]).collect();
                let wide = points.iter().fold(f64::NEG_INFINITY, |most, q| most.most(len3(sub(in_space(&at, *q), in_space(&next, *q)))));
                parts.push(Part::new(r, hull, wide * (turn / n / 2.0).tan()));
                at = next;
            }
        }
        if let [first, ..] = &mut parts[from..] {
            first.first = true;
        }
        if let [.., last] = &mut parts[from..] {
            last.last = true;
        }
    }
    let n = path.runs.len();
    let clear = |a: &Part, b: &Part| {
        // Within one run `runs_into_itself` looks; beside a corner the mitre's plane lies between the two.
        if a.run == b.run || (a.last && b.first && b.run == a.run + 1) || (path.closed && a.first && b.last && a.run == 0 && b.run == n - 1) {
            return true;
        }
        let gap = LEFT_MM + a.slack + b.slack;
        len3(sub(a.middle, b.middle)) > a.reach + b.reach + gap || apart(&a.hull, &b.hull, gap)
    };
    parts.iter().enumerate().all(|(i, a)| parts[i + 1..].iter().all(|b| clear(a, b)))
}

/// Which end of a run a mitre cuts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunEnd {
    Start,
    End,
}

/// What cuts a run back to the mitre at its start or its end (upstream corner_mitre_lead and mitre_cutter): the box beyond
/// the mitre's plane round the section, from where the run is swept on to, back to where its inside crosses the plane, and
/// little larger, so a path that curls back behind the corner is left alone.
pub fn mitre_cut(read: &Reads, run: &PathRun, mitre: &Mitre, end: RunEnd, outline: &ProfileLoop) -> MitreCut {
    let points = outline_points(outline);
    let (last, forward) = (run.pieces.len() - 1, end == RunEnd::End);
    let (pose, piece) = if forward { (run.poses[last + 1], &run.pieces[last]) } else { (run.poses[0], &run.pieces[0]) };
    let way = if forward { tangent_of(read, piece, 1.0) } else { scale(tangent_of(read, piece, 0.0), -1.0) };
    let n = if forward { mitre.normal } else { scale(mitre.normal, -1.0) };
    let u = mitre.axis;
    let v = cross(n, u);
    let slope = dot(way, n).most(1e-6);
    // How far the section on a frame reaches from a point, back and forth along a direction.
    let span = |f: &Frame, from: Vec3, along: Vec3| -> [f64; 2] {
        let value = |q: Vec2| dot(sub(in_space(f, q), from), along);
        [least_over(outline, &points, value), -least_over(outline, &points, |q| -value(q))]
    };
    let ([n0, n1], [u0, u1], [v0, v1]) = (span(&pose, mitre.at, n), span(&pose, mitre.at, u), span(&pose, mitre.at, v));
    let (behind, ahead) = ((-n0).most(0.0), n1.most(0.0));
    let lead = (behind / slope) * 1.1 + (ahead + behind).most(u1 - u0).most(v1 - v0) * 1e-3 + 1e-6;
    let back = ahead / slope;
    // Along a line the section only moves; along an arc it turns as well, at most this far each way.
    let [mut turn_u, mut turn_v, mut turn_n] = [0.0; 3];
    if let SpacePiece::Arc { center, x, y, radius, start, end, .. } = piece
        && back > 0.0
    {
        let k = cross(*x, *y);
        let angle = ((back / radius) * 1.1).least(((end.0 - start.0).abs() * PI) / 180.0);
        let far = |from: Vec3, along: Vec3| {
            let [a, b] = span(&pose, from, along);
            a.abs().most(b.abs())
        };
        let moved = |w: Vec3| {
            (if angle >= PI { 2.0 } else { 1.0 - angle.cos() }) * far(*center, along(w, k, -dot(w, k)))
                + (if angle >= PI / 2.0 { 1.0 } else { angle.sin() }) * far(mitre.at, cross(w, k))
        };
        (turn_u, turn_v, turn_n) = (moved(u), moved(v), moved(n));
    }
    let dv = dot(way, v);
    let (low, high) = (v0 + (-back * dv).least(lead * dv), v1 + (-back * dv).most(lead * dv));
    let (mut box_u, mut box_v, mut box_n) = ([u0, u1], [low, high], ahead + lead * slope);
    if matches!(piece, SpacePiece::Bezier { .. }) && back > 0.0 {
        // Upstream leaves out how a section turns along a spline; here it is carried back to where its inside crosses.
        let part = (back / (read.length)(piece)).least(1.0);
        let (mut at, mut w) = (pose, if forward { 1.0 } else { 0.0 });
        for i in 1..=8 {
            let step = (part * f64::from(i)) / 8.0;
            let next = if forward { 1.0 - step } else { step };
            at = carried_frame(read, piece, &at, w, next);
            let ([a, b], [c, d]) = (span(&at, mitre.at, u), span(&at, mitre.at, v));
            box_u = [box_u[0].least(a), box_u[1].most(b)];
            box_v = [box_v[0].least(c), box_v[1].most(d)];
            box_n = box_n.most(span(&at, mitre.at, n)[1]);
            w = next;
        }
    }
    let pad_u = 0.05 * (box_u[1] - box_u[0]) + turn_u + 1e-3;
    let pad_v = 0.05 * (box_v[1] - box_v[0]) + 0.05 * (lead + back) + turn_v + 1e-3;
    MitreCut {
        lead,
        frame: Frame { origin: along(along(mitre.at, u, box_u[0] - pad_u), v, box_v[0] - pad_v), x_dir: u, y_dir: v, normal: n },
        size: [box_u[1] - box_u[0] + 2.0 * pad_u, box_v[1] - box_v[0] + 2.0 * pad_v, 1.05 * box_n + turn_n + 1e-3],
    }
}
