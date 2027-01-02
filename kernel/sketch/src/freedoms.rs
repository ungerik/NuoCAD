//! What the constraints of a solved sketch leave free.

use crate::fault::Fault;
use crate::solidcraft_adapter::{SolidcraftSketch, own_radius, shape_radius_mut};
use crate::solve::solve;
use crate::trace;
use nuocad_kernel_api::{Determined, FreePoint, Sketch, SketchFreedoms, SketchShape, SolveSketch, Vec2};
use solidcraft_sketch as up;
use std::collections::HashSet;
use up::{Analysis, ConstraintKind, Hold};

/// How far a step off the pose goes, of the largest coordinate.
const NEARBY_STEP: f64 = 1e-4;

pub fn determined(sketch: &Sketch) -> Result<Determined, Fault> {
    let mut of = trace::stage("read", || exact(sketch))?;
    let report = trace::stage("solve", || {
        trace::solve("the freedoms where it stands", || up::solve_with(&mut of.sketch, &Hold::default(), None, Analysis::Freedom, None))
    });
    if let Some(n) = report.oversized {
        return Err(Fault::oversized(n));
    }
    let mut points = HashSet::new();
    for p in &sketch.points {
        if p.fixed || report.point_determined.get(of.point(&p.id)?) == Some(&true) {
            points.insert(p.id.as_str());
        }
    }
    let held = |ids: &[&String]| ids.iter().all(|id| points.contains(id.as_str()));
    let built_on_determined = |shape: &SketchShape| match shape {
        SketchShape::Line { start, end } => held(&[start, end]),
        SketchShape::Arc { center, start, end } => held(&[center, start, end]),
        SketchShape::Spline { points: on, handles, .. } => held(&on.iter().chain(handles.iter().flatten()).collect::<Vec<_>>()),
        SketchShape::Circle { .. } | SketchShape::Ellipse { .. } => false,
    };
    let curves = sketch.curves.iter().enumerate().filter(|(i, c)| report.curve_determined.get(*i) == Some(&true) || built_on_determined(&c.shape));
    Ok(Determined {
        curves: curves.map(|(_, c)| c.id.clone()).collect(),
        points: sketch.points.iter().filter(|p| points.contains(p.id.as_str())).map(|p| p.id.clone()).collect(),
    })
}

/// A coordinate is free when holding it takes a degree of freedom away. At a turning point (a point held on a circle, at its
/// top) a freedom reads as held, so each is read a short step along the freedoms too: free at either pose is free.
pub fn freedoms(sketch: &Sketch, known: Option<&Determined>) -> Result<SketchFreedoms, Fault> {
    let known_points: HashSet<&String> = known.iter().flat_map(|k| &k.points).collect();
    let known_curves: HashSet<&String> = known.iter().flat_map(|k| &k.curves).collect();
    let open: Vec<&str> = sketch.points.iter().filter(|p| !p.fixed && !known_points.contains(&p.id)).map(|p| p.id.as_str()).collect();
    let round = sketch.curves.iter().filter(|c| matches!(c.shape, SketchShape::Circle { .. } | SketchShape::Ellipse { .. }) && !known_curves.contains(&c.id));
    let here = trace::stage("here", || Pose::of(sketch))?;
    let here = here.ok_or_else(|| Fault::not_built("the sketch does not solve, so nothing says what is free in it", []))?;
    let mut out = SketchFreedoms::default();
    if here.dof == 0 {
        return Ok(out);
    }
    let near = trace::stage("nearby", || nearby(sketch));
    let there = near.as_ref().map(|near| trace::stage("there", || Pose::of(near))).transpose()?.flatten();
    let poses: Vec<Pose> = [Some(here), there].into_iter().flatten().collect();
    let poses: Vec<&Pose> = poses.iter().filter(|p| p.dof == poses[0].dof).collect();
    // The second pose is asked only where the first reads as held.
    let free = |at: &dyn Fn(&Pose) -> Result<bool, Fault>| poses.iter().try_fold(false, |free, pose| Ok::<_, Fault>(free || at(pose)?));
    trace::stage("probes", || {
        for id in open {
            let (x, y) = (
                free(&|p| p.moves(id, |p, q| ConstraintKind::VerticalPoints { p, q }))?,
                free(&|p| p.moves(id, |p, q| ConstraintKind::HorizontalPoints { p, q }))?,
            );
            if x || y {
                out.points.push(FreePoint { point: id.to_owned(), x, y });
            }
        }
        for c in round {
            if free(&|p| p.grows(&c.id))? {
                out.radii.push(c.id.clone());
            }
        }
        Ok(out)
    })
}

/// The sketch with the places named where its free-form curves touch: upstream's own measure of them is less exact than the
/// solution, and what it reads off while it solves again from there can be off, or nothing. The places come after the sketch's own
/// points and take no freedom away or add one.
fn exact(sketch: &Sketch) -> Result<SolidcraftSketch<'_>, Fault> {
    let mut of = SolidcraftSketch::of(sketch)?;
    if let Some(named) = of.touching(true)? {
        of.sketch = named;
    }
    Ok(of)
}

/// The sketch a short step along its freedoms, solved back onto its constraints.
fn nearby(sketch: &Sketch) -> Option<Sketch> {
    let step = NEARBY_STEP * sketch.points.iter().flat_map(|p| p.pos).fold(1.0, |m: f64, x| m.max(x.abs()));
    // Weights no simple relation ties together, so that the step mixes every freedom.
    let mut k = 0_u32;
    let mut off = || {
        k += 1;
        let side = if k.is_multiple_of(2) { -1.0 } else { 1.0 };
        step * side * (1.0 + 0.5 * (f64::from(k) * 0.618_033_988_749_895).fract())
    };
    // The copies of an offset stay: they are constants of the solve, and no constraint brings them back.
    let copies: HashSet<&String> = sketch.offsets.iter().flat_map(|o| o.copies.iter().flatten()).collect();
    let mut still: HashSet<&String> = HashSet::new();
    for c in sketch.curves.iter().filter(|c| copies.contains(&c.id)) {
        match &c.shape {
            SketchShape::Line { start, end } => still.extend([start, end]),
            SketchShape::Arc { center, start, end } => still.extend([center, start, end]),
            _ => {}
        }
    }
    let mut near = sketch.clone();
    for p in near.points.iter_mut().filter(|p| !p.fixed) {
        let by: Vec2 = [off(), off()];
        if !still.contains(&p.id) {
            p.pos = [p.pos[0] + by[0], p.pos[1] + by[1]];
        }
    }
    for c in &mut near.curves {
        if let Some(r) = shape_radius_mut(&mut c.shape) {
            *r += off();
        }
    }
    let solved = solve(&SolveSketch { sketch: near.clone(), ..SolveSketch::default() }).ok()?;
    for (p, at) in near.points.iter_mut().zip(solved.points) {
        p.pos = at;
    }
    for (c, at) in near.curves.iter_mut().zip(solved.radii) {
        if let Some((r, at)) = shape_radius_mut(&mut c.shape).zip(at) {
            *r = at;
        }
    }
    Some(near)
}

/// A sketch where it stands, and how many degrees of freedom its constraints leave there.
struct Pose<'a> {
    of: SolidcraftSketch<'a>,
    dof: usize,
}

impl<'a> Pose<'a> {
    /// None where the sketch does not solve; a fault where it is more than the solver takes.
    fn of(sketch: &'a Sketch) -> Result<Option<Self>, Fault> {
        let of = exact(sketch)?;
        Ok(degrees("the degrees of freedom", of.sketch.clone())?.map(|dof| Self { of, dof }))
    }

    /// Whether the point moves against one that is fixed where it stands, when `held` ties the two (new, own).
    fn moves(&self, id: &str, held: impl Fn(usize, usize) -> ConstraintKind) -> Result<bool, Fault> {
        let q = self.of.point(id)?;
        let mut sketch = self.of.sketch.clone();
        sketch.points.push(up::SPoint { id: "#probe".into(), fixed: true, ..self.of.sketch.points[q].clone() });
        self.freer(id, sketch, held(self.of.sketch.points.len(), q))
    }

    /// Whether the circle's or the ellipse's own radius changes.
    fn grows(&self, id: &str) -> Result<bool, Fault> {
        let c = self.of.curve(id)?;
        let value = own_radius(&self.of.sketch.curves[c].kind).ok_or_else(|| Fault::input("only a circle or an ellipse has a radius of its own"))?;
        self.freer(id, self.of.sketch.clone(), ConstraintKind::Radius { c, value })
    }

    /// Whether the constraint takes a degree of freedom away.
    fn freer(&self, what: &str, mut sketch: up::Sketch, kind: ConstraintKind) -> Result<bool, Fault> {
        sketch.constraints.push(SolidcraftSketch::probe(kind)?);
        Ok(degrees(what, sketch)?.is_some_and(|with| with < self.dof))
    }
}

fn degrees(what: &str, mut sketch: up::Sketch) -> Result<Option<usize>, Fault> {
    let report = trace::solve(what, || up::solve_with(&mut sketch, &Hold::default(), None, Analysis::Freedom, None));
    match report.oversized {
        Some(n) => Err(Fault::oversized(n)),
        None => Ok(report.ok().then_some(report.dof)),
    }
}
