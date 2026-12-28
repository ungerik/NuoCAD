//! What the constraints of a solved sketch leave free.

use crate::fault::Fault;
use crate::solve::solve;
use crate::trace;
use crate::upstream::Upstream;
use nuocad_kernel_api::{Determined, FreePoint, Sketch, SketchFreedoms, SketchShape, SolveSketch, Vec2};
use solidcraft_sketch as up;
use std::collections::HashSet;
use up::{Analysis, ConstraintKind, CurveKind, Hold};

/// How far a step off the pose goes, of the largest coordinate.
const NEARBY_STEP: f64 = 1e-4;

pub fn determined(sketch: &Sketch) -> Result<Determined, Fault> {
    let mut of = trace::stage("read", || Upstream::of(sketch))?;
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
        SketchShape::Spline { points: on, .. } => held(&on.iter().collect::<Vec<_>>()),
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
    let own_radius = |s: &SketchShape| matches!(s, SketchShape::Circle { .. } | SketchShape::Ellipse { .. });
    let round: Vec<&str> = sketch.curves.iter().filter(|c| own_radius(&c.shape) && !known_curves.contains(&c.id)).map(|c| c.id.as_str()).collect();
    let mut here = trace::stage("here", || Reading::of(sketch, &open, &round))?;
    if here.dof.is_none() {
        return Err(Fault::not_built("the sketch does not solve, so nothing says what is free in it", []));
    }
    if let Some(near) = trace::stage("nearby", || nearby(sketch)) {
        let there = trace::stage("there", || Reading::of(&near, &open, &round))?;
        if there.dof == here.dof {
            for (a, b) in here.points.iter_mut().zip(there.points) {
                *a = [a[0] || b[0], a[1] || b[1]];
            }
            for (a, b) in here.radii.iter_mut().zip(there.radii) {
                *a |= b;
            }
        }
    }
    let points = open.iter().zip(&here.points).filter(|(_, [x, y])| *x || *y);
    Ok(SketchFreedoms {
        points: points.map(|(p, &[x, y])| FreePoint { point: (*p).to_owned(), x, y }).collect(),
        radii: round.iter().zip(&here.radii).filter(|(_, free)| **free).map(|(c, _)| (*c).to_owned()).collect(),
    })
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
        if let SketchShape::Circle { r, .. } | SketchShape::Ellipse { r, .. } = &mut c.shape {
            *r += off();
        }
    }
    let solved = solve(&SolveSketch { sketch: near.clone(), ..SolveSketch::default() }).ok()?;
    for (p, at) in near.points.iter_mut().zip(solved.points) {
        p.pos = at;
    }
    for (c, at) in near.curves.iter_mut().zip(solved.radii) {
        if let (SketchShape::Circle { r, .. } | SketchShape::Ellipse { r, .. }, Some(at)) = (&mut c.shape, at) {
            *r = at;
        }
    }
    Some(near)
}

/// What is free at one pose.
struct Reading {
    /// None where the sketch does not solve.
    dof: Option<usize>,
    points: Vec<[bool; 2]>,
    radii: Vec<bool>,
}

impl Reading {
    fn of(sketch: &Sketch, points: &[&str], radii: &[&str]) -> Result<Self, Fault> {
        let of = Upstream::of(sketch)?;
        let dof = |what: &str, mut sketch: up::Sketch| {
            let report = trace::solve(what, || up::solve_with(&mut sketch, &Hold::default(), None, Analysis::Freedom, None));
            report.ok().then_some(report.dof)
        };
        let base = dof("the degrees of freedom", of.sketch.clone());
        let less = |what: &str, sketch: up::Sketch| dof(what, sketch).zip(base).is_some_and(|(with, base)| with < base);
        let with = |kind: ConstraintKind| -> Result<up::Sketch, Fault> {
            let mut sketch = of.sketch.clone();
            sketch.constraints.push(Upstream::probe(&kind)?);
            Ok(sketch)
        };
        let mut out = Self { dof: base, points: Vec::new(), radii: Vec::new() };
        for id in points {
            let q = of.point(id)?;
            let p = of.sketch.points.len();
            let axis = |kind| -> Result<bool, Fault> {
                let mut sketch = with(kind)?;
                sketch.points.push(up::SPoint { id: "#probe".into(), fixed: true, ..of.sketch.points[q].clone() });
                Ok(less(id, sketch))
            };
            out.points.push([axis(ConstraintKind::VerticalPoints { p, q })?, axis(ConstraintKind::HorizontalPoints { p, q })?]);
        }
        for id in radii {
            let c = of.curve(id)?;
            let (CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. }) = of.sketch.curves[c].kind else {
                return Err(Fault::input("only a circle or an ellipse has a radius of its own"));
            };
            out.radii.push(less(id, with(ConstraintKind::Radius { c, value: r })?));
        }
        Ok(out)
    }
}
