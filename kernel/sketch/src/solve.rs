//! Solving a sketch: as it stands, from the state it was last solved in, with something held, or with something dragged.

use crate::fault::Fault;
use crate::solidcraft_adapter::{SolidcraftSketch, distance, own_radius, own_radius_mut, shape_radius_mut};
use crate::trace;
use nuocad_kernel_api::{GrabbedLine, Sketch, SketchConstraintKind, SketchDrag, SolveSketch, SolvedSketch, SolvedState, Vec2};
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
    let mut of = trace::stage("read", || SolidcraftSketch::of(&request.sketch))?;
    let elsewhere = of.held_elsewhere(&request.hold);
    if !elsewhere.is_empty() {
        return Err(Fault::not_built("a point is held away from where a Fix puts it", [(CONFLICT, elsewhere)]));
    }
    let hold = of.hold(&request.hold, &request.hold_radii)?;
    let drawn = of.sketch.clone();
    let drag = drag.map(|drag| Drag::of(&of, drag)).transpose()?;
    let report = named_first(&mut of, |sketch| match &drag {
        Some(drag) => trace::stage("drag", || drag.solve(sketch, &hold)),
        None if held => trace::stage("solve", || trace::solve("with what is held", || up::solve_with(sketch, &hold, None, Analysis::Full, None))),
        None => trace::stage("solve", || as_it_stands(sketch)),
    })?;
    // A drag that went nowhere is refused: solving the sketch as it was would say that it went there.
    let refused = drag.is_some() && !moved(&drawn, &of.sketch);
    let report = if refused { report } else { once_more(&mut of, report, &hold, &drawn)? };
    answer(&mut of, &report, Vec::new(), &hold)
}

/// Solves the sketch by `way` with the places named where its free-form curves touch each other
/// ([`SolidcraftSketch::touching_freely`]), and as it is where there are none, or where that does not solve.
fn named_first(of: &mut SolidcraftSketch, way: impl Fn(&mut up::Sketch) -> SolveReport) -> Result<SolveReport, Fault> {
    if let Some(mut there) = of.touching_freely()? {
        let report = way(&mut there);
        if report.keeps_orientation() && !there.curves.iter().any(|c| c.reversed) {
            of.take(&there);
            return Ok(report);
        }
    }
    Ok(way(&mut of.sketch))
}

/// The solve after an edit, for a sketch whose geometry is taken for its last solved state: each value is measured on it.
fn as_it_stands(sketch: &mut up::Sketch) -> SolveReport {
    after_edit("as it stands", sketch, &up::DrivingValues::new())
}

/// The unknowns (two for a point, one for a radius) from which a sketch that did not solve is solved again without upstream's
/// allowance for the work of one edit.
const LARGE: usize = 200;

/// Solves `sketch` with its values changed from `old`. Upstream allows such a solve 256e9 operations, which it cuts to what
/// a `usize` holds: 4.3e9 in WebAssembly, spent after two iterations on a group of 1,200 unknowns, whatever it asks for. So a
/// large sketch that fails is solved once more as a move is, which counts none, and that is taken where it turns nothing over.
fn after_edit(what: &str, sketch: &mut up::Sketch, old: &up::DrivingValues) -> SolveReport {
    let drawn = sketch.clone();
    let report = trace::solve(what, || up::solve_after_edit_with_analysis(sketch, old, None, Analysis::Full));
    let radii = drawn.curves.iter().filter(|c| own_radius(&c.kind).is_some()).count();
    let unknowns = 2 * drawn.points.iter().filter(|p| !p.fixed).count() + radii;
    if report.keeps_orientation() || report.oversized.is_some() || unknowns < LARGE {
        return report;
    }
    let mut again = drawn.clone();
    let stored: Vec<_> = drawn.points.iter().map(|p| p.pos).collect();
    let unbounded = trace::solve("again, with no allowance", || up::solve_with(&mut again, &Hold::default(), Some(&stored), Analysis::Full, None));
    if !unbounded.keeps_orientation() || !up::flips_from_stored(&again, &drawn).is_empty() {
        return report;
    }
    *sketch = again;
    unbounded
}

/// Solves from the state the sketch was last solved in: its geometry starts there and its values go from that state's to
/// their own. What a solve keeps where it is (projected and fixed points, a linked circle's radius) starts where it is now;
/// where such a thing moved since, its way is walked if one jump does not do.
fn from_solved(sketch: &Sketch, solved: &SolvedState) -> Result<SolvedSketch, Fault> {
    let placed = trace::stage("read", || at_solved(sketch, solved));
    let mut of = trace::stage("read", || SolidcraftSketch::of(&placed))?;
    let old = of.old_values(solved);
    let was = of.as_solved(solved);
    if !moved(&of.sketch, &was) {
        let report = named_first(&mut of, |sketch| trace::stage("solve", || after_edit("from the last solved state", sketch, &old)))?;
        let report = once_more(&mut of, report, &Hold::default(), &was)?;
        return answer(&mut of, &report, Vec::new(), &Hold::default());
    }
    let start = of.sketch.clone();
    let stored: Vec<_> = was.points.iter().map(|p| p.pos).collect();
    let jump = || up::solve_after_edit_with_analysis(&mut of.sketch, &old, Some(&stored), Analysis::Full);
    let report = trace::stage("solve", || trace::solve("from the last solved state, with what moved since", jump));
    if report.keeps_orientation() && up::flips_from_stored(&of.sketch, &was).is_empty() {
        return answer(&mut of, &report, Vec::new(), &Hold::default());
    }
    // Upstream's walk moves the points it takes for fixed; one that a Fix holds is one of them here.
    let mut walk = start.clone();
    for &p in &of.fixed {
        walk.points[p].fixed = true;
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
            if let Some((r, at)) = own_radius_mut(&mut c.kind).zip(own_radius(&d.kind)) {
                *r = at;
            }
        }
        let report =
            trace::stage("solve", || trace::solve("where the walk arrived", || up::solve_with(&mut there, &Hold::default(), None, Analysis::Full, None)));
        if report.keeps_orientation() {
            of.sketch = there;
            return answer(&mut of, &report, Vec::new(), &Hold::default());
        }
    }
    let flipped = if report.ok() { up::side_flips_from_stored(&of.sketch, &was) } else { Vec::new() };
    let report = once_more(&mut of, report, &Hold::default(), &was)?;
    answer(&mut of, &report, flipped, &Hold::default())
}

/// Whether a point or a radius of one is elsewhere in the other.
fn moved(a: &up::Sketch, b: &up::Sketch) -> bool {
    a.points.iter().zip(&b.points).any(|(p, q)| p.pos != q.pos) || a.curves.iter().zip(&b.curves).any(|(c, d)| own_radius(&c.kind) != own_radius(&d.kind))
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
        if let Some((r, &at)) = shape_radius_mut(&mut c.shape).zip(solved.radii.get(&c.id)) {
            *r = at;
        }
    }
    placed
}

/// Brings the curves that are tangent somewhere along them from where upstream has them to where they touch
/// ([`SolidcraftSketch::touching`]), with `hold` in place. Where that does not solve, the touching points are kept in their
/// places ([`by_keeping`]), and where that does not either, or turns a part over, the solution stays as it is.
fn touch(of: &mut SolidcraftSketch, hold: &Hold) -> Result<(), Fault> {
    let Some(mut there) = of.touching(false)? else { return Ok(()) };
    let report = trace::stage("touch", || trace::solve("onto one another", || up::solve_with(&mut there, hold, None, Analysis::StatusOnly, None)));
    if report.keeps_orientation() && !there.curves.iter().any(|c| c.reversed) {
        of.take(&there);
    } else {
        let solved = of.sketch.clone();
        trace::stage("touch", || by_keeping(of, hold))?;
        if !up::side_flips_from_stored(&of.sketch, &solved).is_empty() {
            of.sketch = solved;
        }
    }
    Ok(())
}

/// The report of a sketch that did not solve, or of the first way that solves it after all: [`by_touching`], [`by_keeping`]. One
/// that puts a part on the other side of where `was` has it does not count, nor is a sketch past upstream's size tried again.
fn once_more(of: &mut SolidcraftSketch, report: SolveReport, hold: &Hold, was: &up::Sketch) -> Result<SolveReport, Fault> {
    if report.ok() || report.oversized.is_some() {
        return Ok(report);
    }
    let before = of.sketch.clone();
    for way in [by_touching, by_keeping] {
        if let Some(solved) = trace::stage("touch", || way(of, hold))? {
            if up::side_flips_from_stored(&of.sketch, was).is_empty() {
                return Ok(solved);
            }
            of.sketch = before.clone();
        }
    }
    Ok(report)
}

/// Solves a sketch that did not solve once more with the places named where its curves touch: upstream finds no way to some of
/// them by itself. None where that does not solve either, or no such curves are in it.
fn by_touching(of: &mut SolidcraftSketch, hold: &Hold) -> Result<Option<SolveReport>, Fault> {
    let Some(mut there) = of.touching(true)? else { return Ok(None) };
    let report = trace::solve("with the touching places named", || up::solve_with(&mut there, hold, None, Analysis::Full, None));
    if !report.keeps_orientation() || there.curves.iter().any(|c| c.reversed) {
        return Ok(None);
    }
    of.take(&there);
    Ok(Some(report))
}

/// How much of an open spline is left out at either end where [`by_keeping`] puts a point on it.
const INSETS: [f64; 3] = [0.05, 0.25, 0.5];

/// Solves a sketch that did not solve once more with the points kept in their places where a curve ends on a spline that it is
/// tangent to. Upstream slides such a point along the spline rather than move anything else; at the spline's open end its signed
/// distance changes its sign from one side of the tangent to the other, and the iteration goes to and fro there. Of the places
/// tried, the one that moves the sketch least is taken. None where none solves, or there is no such point.
fn by_keeping(of: &mut SolidcraftSketch, hold: &Hold) -> Result<Option<SolveReport>, Fault> {
    let drawn = of.sketch.clone();
    if let Some(named) = of.touching(true)? {
        of.sketch = named;
    }
    let contacts: Vec<_> =
        of.contacts().into_iter().filter(|(p, _)| !of.sketch.points[*p].fixed && !of.fixed.contains(p) && !hold.points.contains(p)).collect();
    let mut best: Option<(f64, up::Sketch)> = None;
    for inset in INSETS {
        let (mut there, mut kept) = (of.sketch.clone(), hold.clone());
        for &(p, c) in &contacts {
            if let Some(at) = of.inside(p, c, inset) {
                there.points[p].pos = at.into();
                kept.points.push(p);
            }
        }
        if kept == *hold {
            break;
        }
        let report = trace::solve("with the touching points kept in place", || up::solve_with(&mut there, &kept, None, Analysis::StatusOnly, None));
        if !report.keeps_orientation() || there.curves.iter().any(|c| c.reversed) {
            continue;
        }
        let far = drawn.points.iter().zip(&there.points).map(|(p, q)| (q.pos.x - p.pos.x).hypot(q.pos.y - p.pos.y)).fold(0.0, f64::max);
        if best.as_ref().is_none_or(|(least, _)| far < *least) {
            best = Some((far, there));
        }
    }
    of.sketch = drawn;
    let Some((_, mut there)) = best else { return Ok(None) };
    // Solved already: this says what stays free once the points may move again.
    let report = trace::solve("with the touching points let go", || up::solve_with(&mut there, hold, None, Analysis::Full, None));
    if !report.keeps_orientation() || there.curves.iter().any(|c| c.reversed) {
        return Ok(None);
    }
    of.take(&there);
    Ok(Some(report))
}

/// What a report says, in the API's names. `flipped`: the numbers of constraints that turned over beside the report's own.
/// `hold`: what the solve held.
fn answer(of: &mut SolidcraftSketch, report: &SolveReport, flipped: Vec<String>, hold: &Hold) -> Result<SolvedSketch, Fault> {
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
    touch(of, hold)?;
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
    fn of(of: &SolidcraftSketch, drag: &SketchDrag) -> Result<Self, Fault> {
        let points = drag.points.iter().map(|(p, at)| Ok((of.point(p)?, *at))).collect::<Result<Vec<_>, Fault>>()?;
        let radii = drag.radii.iter().map(|(c, r)| Ok((of.curve(c)?, *r))).collect::<Result<_, Fault>>()?;
        let grabbed = drag.grabbed.as_ref().map(|GrabbedLine { line, spot }| {
            let line = of.curve(line)?;
            let CurveKind::Line { a, b } = of.sketch.curves[line].kind else { return Err(Fault::input("what is grabbed at a spot is not a line")) };
            let to = |p: usize| points.iter().find(|(q, _)| *q == p).map(|(_, at)| *at);
            let ends = to(a).zip(to(b)).ok_or_else(|| Fault::input("a line grabbed at a spot goes with both its ends"))?;
            Ok(Grabbed { line, spot: *spot, to: on_line(ends.0, ends.1, *spot) })
        });
        Ok(Self { points, radii, fixed: of.fixed.clone(), grabbed: grabbed.transpose()? })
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
                && let Some(r) = own_radius_mut(&mut there.curves[c].kind)
            {
                *r = radius;
            }
            hold.radii.push(c);
        }
        let report = trace::solve("put where it is dragged", || up::solve_with(&mut there, &hold, Some(&before), Analysis::StatusOnly, None));
        // An arc that upstream turned round is no answer here (SolidcraftSketch::turned_arcs).
        if report.ok() && !there.curves.iter().any(|c| c.reversed) {
            *sketch = there;
        } else if !self.radii.is_empty() || !self.walk(sketch, held) {
            // Where only a turned arc speaks against it, that is what the answer has to say.
            if report.ok() {
                *sketch = there;
            }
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
            if let Some(value) = own_radius(&sketch.curves[c].kind) {
                sketch.constraints.extend(SolidcraftSketch::probe(ConstraintKind::Radius { c, value }).ok());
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
