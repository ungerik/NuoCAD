//! Solving a sketch: as it stands, from the state it was last solved in, with something held, or with something dragged.

use crate::fault::Fault;
use crate::trace;
use crate::upstream::{Upstream, distance};
use nuocad_kernel_api::{GrabbedLine, Sketch, SketchConstraintKind, SketchDrag, SketchShape, SolveSketch, SolvedSketch, SolvedState, Vec2};
use solidcraft_sketch as up;
use std::collections::HashSet;
use up::{Analysis, ConstraintKind, CurveKind, Hold, SolveReport};

pub const CONFLICT: &str = "conflict";
pub const TURNED_OVER: &str = "turnedOver";

pub fn solve(request: &SolveSketch) -> Result<SolvedSketch, Fault> {
    let held = !request.hold.is_empty() || !request.hold_radii.is_empty();
    let drag = request.toward.as_ref().filter(|t| !t.points.is_empty() || !t.radii.is_empty());
    match &request.solved {
        Some(solved) if !held && drag.is_none() => return from_solved(&request.sketch, solved),
        _ => {}
    }
    let mut of = trace::stage("read", || Upstream::of(&request.sketch))?;
    let elsewhere = of.held_elsewhere(&request.hold);
    if !elsewhere.is_empty() {
        return Err(Fault::not_built("a point is held away from where a Fix puts it", [(CONFLICT, elsewhere)]));
    }
    let hold = of.hold(&request.hold, &request.hold_radii)?;
    let report = match drag {
        Some(drag) => {
            let drag = Drag::of(&of, drag)?;
            trace::stage("drag", || drag.solve(&mut of.sketch, &hold))
        }
        None if held => trace::stage("solve", || trace::solve("with what is held", || up::solve_with(&mut of.sketch, &hold, None, Analysis::Full, None))),
        None => trace::stage("solve", || as_it_stands(&mut of.sketch)),
    };
    answer(&of, &report, Vec::new())
}

/// The solve after an edit, for a sketch whose geometry is taken for its last solved state: each value is measured on it.
fn as_it_stands(sketch: &mut up::Sketch) -> SolveReport {
    trace::solve("as it stands", || up::solve_after_edit_with_analysis(sketch, &up::DrivingValues::new(), None, Analysis::Full))
}

/// Solves from the state the sketch was last solved in: its geometry starts there and its values go from that state's to
/// their own. What a solve keeps where it is (projected and fixed points, a linked circle's radius) starts where it is now;
/// where such a thing moved since, its way is walked if one jump does not do.
fn from_solved(sketch: &Sketch, solved: &SolvedState) -> Result<SolvedSketch, Fault> {
    let placed = trace::stage("read", || at_solved(sketch, solved));
    let mut of = trace::stage("read", || Upstream::of(&placed))?;
    let old = of.old_values(solved);
    let was = of.as_solved(solved);
    let apart = |(a, b): (&up::SPoint, &up::SPoint)| a.pos != b.pos;
    let radius = |c: &up::Curve| if let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = c.kind { Some(r) } else { None };
    let moved =
        of.sketch.points.iter().zip(was.points.iter()).any(apart) || of.sketch.curves.iter().zip(was.curves.iter()).any(|(a, b)| radius(a) != radius(b));
    if !moved {
        let report = trace::stage("solve", || {
            trace::solve("from the last solved state", || up::solve_after_edit_with_analysis(&mut of.sketch, &old, None, Analysis::Full))
        });
        return answer(&of, &report, Vec::new());
    }
    let start = of.sketch.clone();
    let stored: Vec<_> = was.points.iter().map(|p| p.pos).collect();
    let jump = || up::solve_after_edit_with_analysis(&mut of.sketch, &old, Some(&stored), Analysis::Full);
    let report = trace::stage("solve", || trace::solve("from the last solved state, with what moved since", jump));
    if report.keeps_orientation() && up::flips_from_stored(&of.sketch, &was).is_empty() {
        return answer(&of, &report, Vec::new());
    }
    // Upstream's walk moves the points it takes for fixed; one that a Fix holds is one of them here.
    let mut walk = start.clone();
    for i in 0..walk.points.len() {
        walk.points[i].fixed |= of.is_fixed(i);
    }
    let walked = trace::stage("walk", || {
        let way = || up::solve_after_link_move(&mut walk, &was, &old, Analysis::StatusOnly).is_some();
        trace::attempt("walking what moved from there to here", way, |&there| if there { "arrived" } else { "did not arrive" }.to_owned())
    });
    if walked {
        let mut there = start;
        for (p, q) in there.points.iter_mut().zip(walk.points.iter()) {
            p.pos = q.pos;
        }
        for (c, d) in there.curves.iter_mut().zip(walk.curves.iter()) {
            if let (CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. }, Some(at)) = (&mut c.kind, radius(d)) {
                *r = at;
            }
        }
        let report =
            trace::stage("solve", || trace::solve("where the walk arrived", || up::solve_with(&mut there, &Hold::default(), None, Analysis::Full, None)));
        if report.keeps_orientation() {
            of.sketch = there;
            return answer(&of, &report, Vec::new());
        }
    }
    let flipped = if report.ok() { up::side_flips_from_stored(&of.sketch, &was) } else { Vec::new() };
    answer(&of, &report, flipped)
}

/// `sketch` with everything a solve may move where `solved` has it.
fn at_solved(sketch: &Sketch, solved: &SolvedState) -> Sketch {
    let mut placed = sketch.clone();
    let fixed: HashSet<&str> =
        sketch.constraints.iter().filter_map(|c| if let SketchConstraintKind::Fix { point, .. } = &c.kind { Some(point.as_str()) } else { None }).collect();
    for p in placed.points.iter_mut().filter(|p| !p.fixed && !fixed.contains(p.id.as_str())) {
        p.pos = solved.points.get(&p.id).copied().unwrap_or(p.pos);
    }
    for c in placed.curves.iter_mut().filter(|c| c.linked != Some(true)) {
        if let (SketchShape::Circle { r, .. } | SketchShape::Ellipse { r, .. }, Some(&at)) = (&mut c.shape, solved.radii.get(&c.id)) {
            *r = at;
        }
    }
    placed
}

/// What a report says, in the API's names. `flipped`: the numbers of constraints that turned over beside the report's own.
fn answer(of: &Upstream, report: &SolveReport, flipped: Vec<String>) -> Result<SolvedSketch, Fault> {
    if let Some(n) = report.oversized {
        return Err(Fault::oversized(n));
    }
    let turned: Vec<String> = report.folded.iter().cloned().chain(flipped).chain(of.turned_arcs()).collect();
    if !report.ok() {
        let conflict: Vec<String> = report.failing.iter().filter(|c| !turned.contains(c)).cloned().collect();
        let alerts = [(CONFLICT, of.names(&conflict, false)), (TURNED_OVER, of.names(&turned, false))];
        return Err(Fault::not_built("the constraints of the sketch cannot all hold", alerts));
    }
    if !turned.is_empty() {
        return Err(Fault::not_built("the sketch solves only with a part of it turned over", [(TURNED_OVER, of.names(&turned, false))]));
    }
    let (points, radii) = (of.positions(), of.radii());
    if !points.iter().flatten().chain(radii.iter().flatten()).all(|x| x.is_finite()) {
        return Err(Fault::not_built("the sketch solver answered a position that is no number", []));
    }
    let dof = u32::try_from(report.dof).unwrap_or(u32::MAX);
    Ok(SolvedSketch { points, radii, dof, redundant: of.names(&report.redundant, true) })
}

/// A drag in upstream's numbers.
struct Drag {
    points: Vec<(usize, Vec2)>,
    radii: Vec<(usize, f64)>,
    /// Points a Fix holds: upstream's Fix holds a point where it is, so none of them is put anywhere.
    fixed: HashSet<usize>,
    grabbed: Option<Grabbed>,
}

struct Grabbed {
    line: usize,
    spot: Vec2,
    to: Vec2,
}

/// Where the spot of a line from `a` to `b` is.
fn on_line(a: Vec2, b: Vec2, [along, across]: Vec2) -> Vec2 {
    let d = [b[0] - a[0], b[1] - a[1]];
    [a[0] + d[0] * along - d[1] * across, a[1] + d[1] * along + d[0] * across]
}

impl Drag {
    fn of(of: &Upstream, drag: &SketchDrag) -> Result<Self, Fault> {
        let points = drag.points.iter().map(|(p, at)| Ok((of.point(p)?, *at))).collect::<Result<Vec<_>, Fault>>()?;
        let radii = drag.radii.iter().map(|(c, r)| Ok((of.curve(c)?, *r))).collect::<Result<_, Fault>>()?;
        let grabbed = drag.grabbed.as_ref().map(|GrabbedLine { line, spot }| {
            let line = of.curve(line)?;
            let CurveKind::Line { a, b } = of.sketch.curves[line].kind else { return Err(Fault::input("what is grabbed at a spot is not a line")) };
            let to = |p: usize| points.iter().find(|(q, _)| *q == p).map(|(_, at)| *at);
            let ends = to(a).zip(to(b)).ok_or_else(|| Fault::input("a line grabbed at a spot goes with both its ends"))?;
            Ok(Grabbed { line, spot: *spot, to: on_line(ends.0, ends.1, *spot) })
        });
        let fixed = (0..of.sketch.points.len()).filter(|&p| of.is_fixed(p)).collect();
        Ok(Self { points, radii, fixed, grabbed: grabbed.transpose()? })
    }

    /// Upstream's drag: what is dragged is put where it goes and held there while the rest solves; where that has no
    /// solution, a point or a line walks as near as the constraints let it. The freedoms are those beside `held`.
    fn solve(&self, sketch: &mut up::Sketch, held: &Hold) -> SolveReport {
        let before: Vec<_> = sketch.points.iter().map(|p| p.pos).collect();
        let mut there = sketch.clone();
        let mut hold = held.clone();
        for &(p, at) in &self.points {
            if !there.points[p].fixed && !self.fixed.contains(&p) && !held.points.contains(&p) {
                there.points[p].pos = at.into();
            }
            hold.points.push(p);
        }
        for &(c, radius) in &self.radii {
            // A linked curve's radius is its source's.
            if there.curves[c].link.is_none()
                && !held.radii.contains(&c)
                && let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = &mut there.curves[c].kind
            {
                *r = radius;
            }
            hold.radii.push(c);
        }
        let report = trace::solve("put where it is dragged", || up::solve_with(&mut there, &hold, Some(&before), Analysis::StatusOnly, None));
        // An arc that upstream turned round is no answer here (Upstream::turned_arcs).
        if report.ok() && !there.curves.iter().any(|c| c.reversed) {
            *sketch = there;
        } else if !self.radii.is_empty() || !self.walk(sketch, held) {
            return report;
        }
        trace::solve("where the drag ended", || up::solve_with(sketch, held, None, Analysis::Full, None))
    }

    /// Goes toward the targets as near as the constraints let it; false where nothing moved.
    fn walk(&self, sketch: &mut up::Sketch, held: &Hold) -> bool {
        // Upstream's walk takes no Hold: what is held is fixed while it walks.
        let kept: Vec<_> = sketch.points.iter().map(|p| p.fixed).collect();
        let constraints = sketch.constraints.len();
        for &p in &held.points {
            sketch.points[p].fixed = true;
        }
        for &c in &held.radii {
            if let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = sketch.curves[c].kind {
                sketch.constraints.extend(Upstream::probe(&ConstraintKind::Radius { c, value: r }).ok());
            }
        }
        let at = |sketch: &up::Sketch, p: usize| -> Vec2 { [sketch.points[p].pos.x, sketch.points[p].pos.y] };
        let line_of = |sketch: &up::Sketch, p, q| sketch.curves.iter().position(|c| matches!(c.kind, CurveKind::Line { a, b } if (a, b) == (p, q)));
        // Of a line with one end held, the other end alone goes toward its place.
        let loose: Vec<_> = self.points.iter().copied().filter(|(p, _)| !held.points.contains(p)).collect();
        let to_spot = |sketch: &mut up::Sketch, line: usize, spot: Vec2, to: Vec2| {
            let CurveKind::Line { a, b } = sketch.curves[line].kind else { return false };
            let step = distance(on_line(at(sketch, a), at(sketch, b), spot), to);
            up::move_line_towards(sketch, line, spot.into(), to.into(), step, None, up::fillets_kept)
        };
        let way = || match (&self.grabbed, &loose[..]) {
            (Some(g), [_, _]) => to_spot(sketch, g.line, g.spot, g.to),
            (_, &[(p, to)]) => {
                let step = distance(at(sketch, p), to);
                up::move_point_towards(sketch, p, to.into(), step, None, up::fillets_kept)
            }
            (None, &[(p, to_p), (q, to_q)]) => {
                let middle = [0.5, 0.0];
                line_of(sketch, p, q).is_some_and(|line| to_spot(sketch, line, middle, on_line(to_p, to_q, middle)))
            }
            _ => false,
        };
        let walked = trace::attempt("as near as the constraints let it", way, |&moved| if moved { "moved" } else { "did not move" }.to_owned());
        sketch.constraints.truncate(constraints);
        for (p, fixed) in sketch.points.iter_mut().zip(kept) {
            p.fixed = fixed;
        }
        walked
    }
}
