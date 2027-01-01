//! A sketch of the API in the form of upstream's solver, and what the solver says of it in the API's names.
//!
//! What differs between the two forms, and what is done about it:
//! - Upstream names points and curves by index, the API by id.
//! - Upstream's Fix holds a point where it is, the API's at a place: the point is put there first. A second Fix of a
//!   point, or one of a point that is fixed anyway, ties it to a fixed point instead, so that two places are a conflict.
//! - `RadiusGap` is upstream's nested distance of two circles, which for circles about one centre is the gap of the radii.
//!   For circles whose centres may part, a helper circle about the first one's centre, equal to the second, stands in for it.
//! - An offset's arc shares its source's centre in upstream's sketch and has its own in the API's: the copy's centre is
//!   read as the source's.
//! - Upstream holds the radii of circles and ellipses only; an arc's is held by a radius of its own.
//! - Upstream measures where two free-form curves (splines and ellipses) touch on polylines of them, which leaves up to some
//!   0.01 mm between them, and takes an open curve's end that lies on the other curve for a touch, whatever its direction.
//!   [`SolidcraftSketch::touching`] gives such a place a point of its own, for which it takes the curves themselves.
//! - Upstream's Concentric knows no centre of an ellipse: where one is named, the two centres are held together.

use crate::fault::Fault;
use crate::touch::{Course, Touch};
use nuocad_kernel_api::{Sketch, SketchAxis, SketchConstraintKind as Kind, SketchCurve, SketchShape as Shape, SolvedState, TwoCircles, Vec2};
use serde_json::json;
use solidcraft_sketch as up;
use std::collections::{HashMap, HashSet};
use up::{ConstraintKind, CurveKind};

/// How near (mm) a held point has to be to where its Fix puts it.
const SAME_PLACE: f64 = 1e-6;

/// How far (mm) two curves held tangent may stay from touching before their place is solved exactly: a tenth of what NuoCAD
/// lets a solution miss.
const TOUCHES: f64 = 1e-7;

/// How near to where two curves touch a point that the constraints hold on both is taken for that place: in mm, and as a share
/// of the size of the smaller one, whichever is less.
const THERE: f64 = 0.1;
const THERE_OF_SIZE: f64 = 0.01;

/// What stands behind a constraint of upstream's sketch.
#[derive(Clone, Copy)]
enum Behind {
    /// The API's own, by index.
    Own(usize),
    /// A helper of the API's constraint of that index.
    Helper(usize),
    /// A hold for this solve only.
    Hold,
}

/// A sketch in upstream's form. Its constraints are numbered, and only `behind` knows what each number stands for: no
/// report can name anything else than a constraint of the API's sketch.
pub struct SolidcraftSketch<'a> {
    pub sketch: up::Sketch,
    of: &'a Sketch,
    points: HashMap<&'a str, usize>,
    curves: HashMap<&'a str, usize>,
    behind: Vec<Behind>,
    /// Points that a Fix holds, by index.
    pub fixed: HashSet<usize>,
}

pub fn distance(a: Vec2, b: Vec2) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

fn curve(id: &str, linked: bool, kind: CurveKind) -> Result<up::Curve, Fault> {
    // Read once from the least that upstream's saved form needs, so that a field it gains does not matter here.
    let plain: up::Curve = serde_json::from_value(json!({ "id": id, "type": "line", "a": 0, "b": 0 })).map_err(Fault::unread)?;
    Ok(up::Curve { kind, link: linked.then(|| "linked".to_owned()), ..plain })
}

fn constraint(id: &str, kind: ConstraintKind) -> Result<up::Constraint, Fault> {
    // As for a curve.
    let plain: up::Constraint = serde_json::from_value(json!({ "id": id, "type": "fix", "p": 0 })).map_err(Fault::unread)?;
    Ok(up::Constraint { kind, ..plain })
}

/// The radius that a curve has as a number of its own: a circle's or an ellipse's.
pub fn own_radius(kind: &CurveKind) -> Option<f64> {
    if let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = kind { Some(*r) } else { None }
}

pub fn own_radius_mut(kind: &mut CurveKind) -> Option<&mut f64> {
    if let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = kind { Some(r) } else { None }
}

/// The same of a curve of the API.
pub fn shape_radius_mut(shape: &mut Shape) -> Option<&mut f64> {
    if let Shape::Circle { r, .. } | Shape::Ellipse { r, .. } = shape { Some(r) } else { None }
}

/// Upstream's knots and weights of a control spline of Bézier pieces of `degree`, end to end, over `n` points.
fn rational(id: &str, n: usize, fits: bool, degree: u8, weights: &[f64]) -> Result<up::Nurbs, Fault> {
    let d = usize::from(degree);
    if !fits || d == 0 || n <= d || !(n - 1).is_multiple_of(d) || weights.len() != n || !weights.iter().all(|w| w.is_finite() && *w > 0.0) {
        return Err(Fault::input(&format!("the weights of {id} fit no Bézier pieces of its degree")));
    }
    let pieces = (n - 1) / d;
    let knots = (0..=pieces).flat_map(|k| std::iter::repeat_n(k as f64, if k == 0 || k == pieces { d + 1 } else { d })).collect();
    Ok(up::Nurbs { knots, weights: weights.to_vec() })
}

fn axis(a: Option<SketchAxis>) -> up::LinearAxis {
    match a {
        None => up::LinearAxis::Aligned,
        Some(SketchAxis::Horizontal) => up::LinearAxis::Horizontal,
        Some(SketchAxis::Vertical) => up::LinearAxis::Vertical,
    }
}

impl<'a> SolidcraftSketch<'a> {
    /// `sketch` as it stands.
    pub fn of(sketch: &'a Sketch) -> Result<Self, Fault> {
        let points: HashMap<_, _> = sketch.points.iter().enumerate().map(|(i, p)| (p.id.as_str(), i)).collect();
        let curves: HashMap<_, _> = sketch.curves.iter().enumerate().map(|(i, c)| (c.id.as_str(), i)).collect();
        if points.len() != sketch.points.len() || curves.len() != sketch.curves.len() {
            return Err(Fault::input("two points or two curves of the sketch have one id"));
        }
        let mut out = Self { sketch: up::Sketch::new(), of: sketch, points, curves, behind: Vec::new(), fixed: HashSet::new() };
        out.share_centres()?;
        out.sketch.points = sketch.points.iter().map(|p| point(&p.id, p.pos, p.fixed)).collect::<Vec<_>>().into();
        for c in &sketch.curves {
            let kind = match &c.shape {
                Shape::Line { start, end } => CurveKind::Line { a: out.point(start)?, b: out.point(end)? },
                Shape::Circle { center, r } => CurveKind::Circle { c: out.point(center)?, r: *r },
                Shape::Arc { center, start, end } => CurveKind::Arc { c: out.point(center)?, a: out.point(start)?, b: out.point(end)? },
                Shape::Ellipse { center, major, r } => CurveKind::Ellipse { c: out.point(center)?, m: out.point(major)?, r: *r },
                Shape::Spline { points, control, degree, periodic, weights, handles } => {
                    let pts = points.iter().map(|p| out.point(p)).collect::<Result<Vec<_>, _>>()?;
                    let nurbs = weights.as_deref().map(|w| rational(&c.id, pts.len(), *control && !*periodic, *degree, w)).transpose()?;
                    CurveKind::Spline {
                        pts,
                        control: *control,
                        degree: *degree,
                        periodic: *periodic,
                        nurbs,
                        handles: out.handles(&c.id, points, *control, *periodic, handles.as_deref())?,
                    }
                }
            };
            out.sketch.curves.push(curve(&c.id, c.linked == Some(true), kind)?);
        }
        out.offsets()?;
        out.groups()?;
        for i in 0..sketch.constraints.len() {
            out.constrain(i)?;
        }
        out.hold_ends_on_own_points()?;
        out.pin_copies();
        Ok(out)
    }

    /// The tangent handles of the fit spline `id` through `points`, one for each (upstream `add_spline_handles`).
    fn handles(&self, id: &str, points: &[String], control: bool, periodic: bool, handles: Option<&[String]>) -> Result<Vec<usize>, Fault> {
        let Some(handles) = handles else { return Ok(Vec::new()) };
        let needs = if periodic { points.len().saturating_sub(1) } else { points.len() };
        let apart: HashSet<_> = handles.iter().chain(points.iter().take(needs)).collect();
        if control || handles.len() != needs || apart.len() != 2 * needs {
            return Err(Fault::input(&format!("the tangent handles of {id} are not one of its own for each fit point")));
        }
        handles.iter().map(|h| self.point(h)).collect()
    }

    /// Reads the centre of an offset's arc as its source's, which may be a copy's itself.
    fn share_centres(&mut self) -> Result<(), Fault> {
        let centre = |id: &str| match self.curves.get(id).map(|&i| &self.of.curves[i].shape) {
            Some(Shape::Arc { center, .. }) => Some(center.as_str()),
            _ => None,
        };
        let mut shared = HashMap::new();
        for offset in &self.of.offsets {
            for (source, copy) in offset.sources.iter().zip(&offset.copies) {
                if let Some((source, copy)) = centre(&source.curve).zip(copy.as_deref().and_then(centre)) {
                    shared.insert(copy, source);
                }
            }
        }
        let own = self.points.clone();
        for &id in shared.keys() {
            let mut at = id;
            // A chain of copies ends at a centre that is no copy's; one written in a circle ends after as many steps.
            for _ in 0..shared.len() {
                at = shared.get(at).copied().unwrap_or(at);
            }
            let i = *own.get(at).ok_or_else(|| Fault::missing("point", at))?;
            self.points.insert(id, i);
        }
        Ok(())
    }

    pub fn point(&self, id: &str) -> Result<usize, Fault> {
        self.points.get(id).copied().ok_or_else(|| Fault::missing("point", id))
    }

    pub fn curve(&self, id: &str) -> Result<usize, Fault> {
        self.curves.get(id).copied().ok_or_else(|| Fault::missing("curve", id))
    }

    fn line(&self, id: &str) -> Result<usize, Fault> {
        let i = self.curve(id)?;
        if matches!(self.of.curves[i].shape, Shape::Line { .. }) { Ok(i) } else { Err(Fault::input(&format!("{id} is not a line"))) }
    }

    /// A curve with a radius.
    fn round(&self, id: &str) -> Result<usize, Fault> {
        let i = self.curve(id)?;
        let straight = matches!(self.of.curves[i].shape, Shape::Line { .. } | Shape::Spline { .. });
        if straight { Err(Fault::input(&format!("{id} is not a circle or an arc"))) } else { Ok(i) }
    }

    fn arc(&self, id: &str) -> Result<usize, Fault> {
        let i = self.curve(id)?;
        if matches!(self.of.curves[i].shape, Shape::Arc { .. }) { Ok(i) } else { Err(Fault::input(&format!("{id} is not an arc"))) }
    }

    /// Two curves of the kind that `one` finds.
    fn two(&self, a: &str, b: &str, one: fn(&Self, &str) -> Result<usize, Fault>) -> Result<(usize, usize), Fault> {
        if a == b { Err(Fault::input(&format!("{a} is named twice"))) } else { Ok((one(self, a)?, one(self, b)?)) }
    }

    /// An ellipse has two radii: only another one's can be the same.
    fn same_kind(&self, a: usize, b: usize) -> Result<(), Fault> {
        let [a, b] = [a, b].map(|i| &self.of.curves[i]);
        let ellipse = |c: &SketchCurve| matches!(c.shape, Shape::Ellipse { .. });
        if ellipse(a) == ellipse(b) { Ok(()) } else { Err(Fault::input(&format!("{} and {} are an ellipse and a curve that is none", a.id, b.id))) }
    }

    /// Whether two curves end at one point, or at points that Coincident constraints join.
    fn meet(&self, a: usize, b: usize) -> bool {
        let ends = |i: usize| match &self.of.curves[i].shape {
            Shape::Line { start, end } | Shape::Arc { start, end, .. } => vec![start.as_str(), end.as_str()],
            Shape::Spline { points, periodic: false, .. } => points.first().into_iter().chain(points.last()).map(String::as_str).collect(),
            _ => Vec::new(),
        };
        let other = ends(b);
        ends(a).into_iter().any(|end| {
            let mut joined = HashSet::from([end]);
            let mut next = vec![end];
            while let Some(p) = next.pop() {
                for c in &self.of.constraints {
                    if let Kind::Coincident { a, b } = &c.kind
                        && (a == p || b == p)
                    {
                        let q = if a == p { b } else { a };
                        if joined.insert(q) {
                            next.push(q);
                        }
                    }
                }
            }
            other.iter().any(|q| joined.contains(q))
        })
    }

    fn position(&self, i: usize) -> Vec2 {
        let p = self.sketch.points[i].pos;
        [p.x, p.y]
    }

    fn radius(&self, i: usize) -> f64 {
        match self.sketch.curves[i].kind {
            CurveKind::Arc { c, a, .. } => distance(self.position(c), self.position(a)),
            ref kind => own_radius(kind).unwrap_or(0.0),
        }
    }

    fn centre(&self, i: usize) -> Option<usize> {
        match self.sketch.curves[i].kind {
            CurveKind::Circle { c, .. } | CurveKind::Ellipse { c, .. } | CurveKind::Arc { c, .. } => Some(c),
            _ => None,
        }
    }

    /// Adds a constraint under a number of its own.
    fn push(&mut self, behind: Behind, kind: ConstraintKind) -> Result<(), Fault> {
        self.sketch.constraints.push(constraint(&self.behind.len().to_string(), kind)?);
        self.behind.push(behind);
        Ok(())
    }

    fn constrain(&mut self, i: usize) -> Result<(), Fault> {
        let of = self.of;
        let c = &of.constraints[i];
        let kind = match &c.kind {
            Kind::Horizontal { curve } => ConstraintKind::Horizontal { l: self.line(curve)? },
            Kind::Vertical { curve } => ConstraintKind::Vertical { l: self.line(curve)? },
            Kind::HorizontalPoints { a, b } => ConstraintKind::HorizontalPoints { p: self.point(a)?, q: self.point(b)? },
            Kind::VerticalPoints { a, b } => ConstraintKind::VerticalPoints { p: self.point(a)?, q: self.point(b)? },
            Kind::Coincident { a, b } => ConstraintKind::Coincident { p: self.point(a)?, q: self.point(b)? },
            Kind::PointOnCurve { point, curve } => ConstraintKind::PointOnCurve { p: self.point(point)?, c: self.curve(curve)? },
            Kind::PointAlong { point, curve, at } => {
                if !(0.0..=1.0).contains(at) {
                    return Err(Fault::input(&format!("{at} is no share of the length of {curve}")));
                }
                ConstraintKind::PointAlong { p: self.point(point)?, c: self.curve(curve)?, at: *at }
            }
            Kind::Midpoint { point, curve } => ConstraintKind::Midpoint { p: self.point(point)?, l: self.line(curve)? },
            Kind::Parallel { a, b } => {
                let (a, b) = self.two(a, b, Self::line)?;
                ConstraintKind::Parallel { a, b }
            }
            Kind::Perpendicular { a, b } => {
                let (a, b) = self.two(a, b, Self::line)?;
                ConstraintKind::Perpendicular { a, b }
            }
            Kind::Collinear { a, b } => {
                let (a, b) = self.two(a, b, Self::line)?;
                ConstraintKind::Collinear { a, b }
            }
            Kind::Tangent { a, b } => {
                let (i, j) = self.two(a, b, Self::curve)?;
                if self.line(a).is_ok() && self.line(b).is_ok() {
                    return Err(Fault::input(&format!("{a} and {b} are two lines: Tangent needs a curve that bends")));
                }
                ConstraintKind::Tangent { a: i, b: j }
            }
            Kind::Equal { a, b } => {
                let (a, b) = self.two(a, b, if self.line(a).is_ok() { Self::line } else { Self::round })?;
                self.same_kind(a, b)?;
                ConstraintKind::Equal { a, b }
            }
            Kind::Concentric { a, b } => {
                let (a, b) = self.two(a, b, Self::round)?;
                let ellipse = [a, b].iter().any(|&c| matches!(self.sketch.curves[c].kind, CurveKind::Ellipse { .. }));
                match (self.centre(a), self.centre(b)) {
                    (Some(p), Some(q)) if ellipse => ConstraintKind::Coincident { p, q },
                    _ => ConstraintKind::Concentric { a, b },
                }
            }
            Kind::Smooth { a, b } => {
                let (i, j) = self.two(a, b, Self::curve)?;
                if !self.meet(i, j) {
                    return Err(Fault::input(&format!("{a} and {b} share no end to be smooth at")));
                }
                if matches!((&of.curves[i].shape, &of.curves[j].shape), (Shape::Line { .. }, Shape::Arc { .. }) | (Shape::Arc { .. }, Shape::Line { .. })) {
                    return Err(Fault::input(&format!("{a} and {b} are a line and an arc: they have no curvature in common")));
                }
                ConstraintKind::Smooth { a: i, b: j }
            }
            Kind::Symmetric { a, b, curve } => ConstraintKind::Symmetric { p: self.point(a)?, q: self.point(b)?, l: self.line(curve)? },
            Kind::Fix { point, at } => return self.fix(i, point, *at),
            Kind::Distance { a, b, value } => ConstraintKind::Distance { p: self.point(a)?, q: self.point(b)?, value: *value },
            Kind::DistanceX { a, b, value } => ConstraintKind::DistanceX { p: self.point(a)?, q: self.point(b)?, value: *value },
            Kind::DistanceY { a, b, value } => ConstraintKind::DistanceY { p: self.point(a)?, q: self.point(b)?, value: *value },
            Kind::PointLineDistance { point, curve, value } => ConstraintKind::PointLineDistance { p: self.point(point)?, l: self.line(curve)?, value: *value },
            Kind::Length { curve, value } => ConstraintKind::Length { l: self.line(curve)?, value: *value },
            Kind::LineAngle { curve, value } => ConstraintKind::LineAngle { l: self.line(curve)?, value: *value },
            Kind::Radius { curve, value } => ConstraintKind::Radius { c: self.round(curve)?, value: *value },
            Kind::Diameter { curve, value } => ConstraintKind::Diameter { c: self.round(curve)?, value: *value },
            Kind::ArcLength { curve, value } => ConstraintKind::ArcLength { c: self.arc(curve)?, value: *value },
            Kind::LineCircleDistance { a, b, value, inside, far } => {
                let (inside, far) = (*inside == Some(true), *far == Some(true));
                ConstraintKind::LineCircleDistance { l: self.line(a)?, c: self.round(b)?, value: *value, inside, far }
            }
            Kind::PointCircleDistance { point, curve, value, inside, far, axis: along } => {
                let (inside, far) = (*inside == Some(true), *far == Some(true));
                ConstraintKind::PointCircleDistance { p: self.point(point)?, c: self.round(curve)?, value: *value, inside, far, axis: axis(*along) }
            }
            Kind::CircleDistance { a, b, value, circles, axis: along } => {
                let lie = match circles {
                    None => up::TwoCircles::Apart,
                    Some(TwoCircles::Crossing) => up::TwoCircles::Crossing,
                    Some(TwoCircles::Nested) => up::TwoCircles::Nested,
                    Some(TwoCircles::Overall) => up::TwoCircles::Overall,
                    Some(TwoCircles::FarA) => up::TwoCircles::FarA,
                    Some(TwoCircles::FarB) => up::TwoCircles::FarB,
                };
                let (a, b) = self.two(a, b, Self::round)?;
                ConstraintKind::CircleCircleDistance { a, b, value: *value, circles: lie, axis: axis(*along) }
            }
            Kind::Angle { a, b, value, flip } => {
                let (a, b) = self.two(a, b, Self::line)?;
                ConstraintKind::Angle { a, b, value: *value, flip: *flip == Some(true) }
            }
            Kind::PatternPoint { p, q, center, angle, offset, directions } => {
                let along = |k: usize| match directions.get(k) {
                    Some(Some((line, by))) => self.line(line).map(|l| Some((l, (*by).into()))),
                    _ => Ok(None),
                };
                let center = center.as_deref().map(|c| self.point(c)).transpose()?;
                ConstraintKind::PatternPoint {
                    p: self.point(p)?,
                    q: self.point(q)?,
                    center,
                    angle: *angle,
                    offset: (*offset).into(),
                    directions: [along(0)?, along(1)?],
                }
            }
            Kind::PatternRadius { a, b } => {
                let (a, b) = self.two(a, b, Self::round)?;
                self.same_kind(a, b)?;
                ConstraintKind::PatternRadius { a, b }
            }
            Kind::RadiusGap { a, b, value } => return self.radius_gap(i, a, b, *value),
        };
        self.push(Behind::Own(i), kind)
    }

    fn fix(&mut self, i: usize, id: &str, at: Vec2) -> Result<(), Fault> {
        let p = self.point(id)?;
        if !self.sketch.points[p].fixed && self.fixed.insert(p) {
            self.sketch.points[p].pos = at.into();
            return self.push(Behind::Own(i), ConstraintKind::Fix { p });
        }
        let q = self.sketch.points.len();
        self.sketch.points.push(point(&format!("#fix.{i}"), at, true));
        self.push(Behind::Own(i), ConstraintKind::Coincident { p, q })
    }

    fn radius_gap(&mut self, i: usize, a: &str, b: &str, value: f64) -> Result<(), Fault> {
        let (first, second) = self.two(a, b, Self::round)?;
        let ellipse = |i: usize| matches!(self.sketch.curves[i].kind, CurveKind::Ellipse { .. });
        // Upstream reads a distance of zero between circles as one lying on the other.
        if value == 0.0 && !ellipse(first) && !ellipse(second) {
            return self.push(Behind::Own(i), ConstraintKind::Equal { a: first, b: second });
        }
        let about_one = self.of.constraints.iter().any(|c| matches!(&c.kind, Kind::Concentric { a: x, b: y } if (x == a && y == b) || (x == b && y == a)));
        // Of two equal circles neither is the inner one, and the solve finds no way: a helper starts as the outer one.
        let (r, alike) = (self.radius(second), self.radius(second) == self.radius(first));
        let mut stands = second;
        if let Some((c, d)) = self.centre(first).zip(self.centre(second))
            && (alike || (c != d && !about_one))
        {
            stands = self.sketch.curves.len();
            self.sketch.curves.push(curve(&format!("#gap.{i}"), false, CurveKind::Circle { c, r: if alike { r + value } else { r } })?);
            self.push(Behind::Helper(i), ConstraintKind::Equal { a: second, b: stands })?;
        }
        self.push(
            Behind::Own(i),
            ConstraintKind::CircleCircleDistance { a: first, b: stands, value, circles: up::TwoCircles::Nested, axis: up::LinearAxis::Aligned },
        )
    }

    fn offsets(&mut self) -> Result<(), Fault> {
        for (i, o) in self.of.offsets.iter().enumerate() {
            for s in &o.sources {
                self.curve(&s.curve)?;
            }
            // Of a rounded outline's copy upstream only has to know that it is one: whoever asks keeps its corners.
            let topology = (o.rounded == Some(true)).then(|| up::OffsetTopology { version: 1, id: format!("offset{i}"), roles: Vec::new() });
            self.sketch.offsets.push(up::OffsetChain {
                sources: o.sources.iter().map(|s| (s.curve.clone(), s.forward)).collect(),
                outputs: o.copies.iter().flatten().cloned().collect(),
                distance: o.distance,
                closed: o.closed,
                free_ends: false,
                topology,
                left_out: Vec::new(),
            });
        }
        Ok(())
    }

    /// Upstream's groups, which hold their members' places and radii in the frame of an axis.
    fn groups(&mut self) -> Result<(), Fault> {
        for (i, g) in self.of.groups.iter().enumerate() {
            let axis = self.line(&g.axis)?;
            let CurveKind::Line { a, b } = self.sketch.curves[axis].kind else { continue };
            // Upstream leaves out what it cannot hold, which would be a group that does not hold together.
            let length = g.length.unwrap_or_else(|| distance(self.position(a), self.position(b)));
            if a == b || !(length.is_finite() && length > 0.0) {
                return Err(Fault::input(&format!("the axis {} of a group has no length", g.axis)));
            }
            for (p, at) in &g.points {
                if [a, b].contains(&self.point(p)?) || !at.iter().all(|x| x.is_finite()) {
                    return Err(Fault::input(&format!("{p} has no place in the group about {}", g.axis)));
                }
            }
            for (c, r) in &g.radii {
                let c = self.curve(c)?;
                if own_radius(&self.sketch.curves[c].kind).is_none() || !r.is_finite() {
                    return Err(Fault::input(&format!("{} has no radius to share in the group about {}", self.of.curves[c].id, g.axis)));
                }
            }
            // Upstream drops a group without curves before it solves, and a point or a radius that is on none of them.
            let held: HashSet<usize> = g.points.iter().filter_map(|(p, _)| self.point(p).ok()).chain([a, b]).collect();
            let sized: HashSet<&str> = g.radii.iter().map(|(c, _)| c.as_str()).collect();
            let curves = self.sketch.curves.iter().enumerate();
            let members: Vec<&str> = curves
                .filter(|(n, c)| *n != axis && (sized.contains(c.id.as_str()) || c.kind.point_ids().iter().all(|p| held.contains(p))))
                .map(|(_, c)| c.id.as_str())
                .collect();
            let loose: Vec<&str> = g.points.iter().map(|(p, _)| p.as_str()).collect();
            let group = serde_json::from_value(json!({
                "id": format!("#group.{i}"), "curves": members, "axis": g.axis, "scale": if g.length.is_some() { "fixed" } else { "free" },
                "length": length, "points": g.points, "radii": g.radii, "loose": loose,
            }));
            self.sketch.groups.push(group.map_err(Fault::unread)?);
        }
        Ok(())
    }

    /// Names the end of a curve as held on the curve it is tangent to where it is one of that curve's own points: a fit point
    /// between a spline's ends, or the end of an ellipse's major axis. Upstream holds a tangent at an end that a constraint puts
    /// on the other curve, and looks at no such points.
    fn hold_ends_on_own_points(&mut self) -> Result<(), Fault> {
        for n in 0..self.sketch.constraints.len() {
            let (ConstraintKind::Tangent { a, b }, Behind::Own(i)) = (&self.sketch.constraints[n].kind, self.behind[n]) else { continue };
            let (a, b) = (*a, *b);
            if self.tangent_at_a_point(a, b) {
                continue;
            }
            let end = |(ending, on): (usize, usize)| {
                let (p, q) = self.sketch.curves[ending].kind.ends()?;
                self.joined(&[p, q], &self.own_points(on)).map(|p| ConstraintKind::PointOnCurve { p, c: on })
            };
            if let Some(held) = [(a, b), (b, a)].into_iter().find_map(end) {
                self.push(Behind::Helper(i), held)?;
            }
        }
        Ok(())
    }

    /// The points that define curve `c` and lie on it away from any end.
    fn own_points(&self, c: usize) -> Vec<usize> {
        match &self.sketch.curves[c].kind {
            CurveKind::Spline { pts, control: false, .. } => pts.clone(),
            CurveKind::Ellipse { m, .. } => vec![*m],
            _ => Vec::new(),
        }
    }

    /// The points of the copies an offset holds in place are constants of a solve; those of an offset the solve reads are
    /// not.
    fn pin_copies(&mut self) {
        let sketch = &mut self.sketch;
        if sketch.offsets.is_empty() {
            return;
        }
        let mut pinned = vec![false; sketch.points.len()];
        sketch.mark_offset_pinned_points(&mut pinned);
        let copies: Vec<usize> = sketch
            .curves
            .iter()
            .filter(|c| sketch.offsets.iter().any(|o| o.owns_output(&c.id)))
            .filter_map(|c| c.kind.ends())
            .flat_map(|(a, b)| [a, b])
            .collect();
        for p in copies {
            sketch.points[p].fixed = pinned[p];
        }
    }

    /// The Fix constraints of held points that do not lie where they are fixed: the two cannot both hold.
    pub fn held_elsewhere(&self, hold: &[String]) -> Vec<String> {
        let away = |id: &str, at: Vec2| self.of.points.iter().any(|p| p.id == id && !(distance(p.pos, at) <= SAME_PLACE));
        self.of
            .constraints
            .iter()
            .filter(|c| matches!(&c.kind, Kind::Fix { point, at } if hold.contains(point) && away(point, *at)))
            .map(|c| c.id.clone())
            .collect()
    }

    /// The points and radii held for one solve. An arc's radius takes a constraint of its own.
    pub fn hold(&mut self, points: &[String], radii: &[String]) -> Result<up::Hold, Fault> {
        let points = points.iter().map(|p| self.point(p)).collect::<Result<_, _>>()?;
        let radii = radii.iter().map(|c| self.curve(c)).collect::<Result<Vec<_>, _>>()?;
        for &c in &radii {
            if matches!(self.sketch.curves[c].kind, CurveKind::Arc { .. }) {
                self.push(Behind::Hold, ConstraintKind::Radius { c, value: self.radius(c) })?;
            }
        }
        Ok(up::Hold { points, radii })
    }

    /// A constraint to add for a while; `sketch.constraints.truncate` takes it away again.
    pub fn probe(kind: ConstraintKind) -> Result<up::Constraint, Fault> {
        constraint("#probe", kind)
    }

    /// The values `solved` was solved for, by the numbers of this sketch's constraints.
    pub fn old_values(&self, solved: &SolvedState) -> up::DrivingValues {
        let own = self.behind.iter().enumerate().filter_map(|(n, b)| if let Behind::Own(i) = b { Some((n, *i)) } else { None });
        own.filter_map(|(n, i)| Some((n.to_string(), *solved.values.get(&self.of.constraints[i].id)?))).collect()
    }

    /// This sketch where `solved` has it, the points and radii too that a solve keeps as they are.
    pub fn as_solved(&self, solved: &SolvedState) -> up::Sketch {
        let mut was = self.sketch.clone();
        for (i, p) in self.of.points.iter().enumerate() {
            if let Some(&at) = solved.points.get(&p.id)
                && self.points.get(p.id.as_str()) == Some(&i)
            {
                was.points[i].pos = at.into();
            }
        }
        for (i, c) in self.of.curves.iter().enumerate() {
            if let Some(&at) = solved.radii.get(&c.id)
                && let Some(r) = own_radius_mut(&mut was.curves[i].kind)
            {
                *r = at;
            }
        }
        was
    }

    /// The API's constraints behind upstream's numbers, each once: those that do not hold (a helper stands for its own
    /// constraint), or `own` ones only.
    pub fn names(&self, numbers: &[String], own: bool) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for n in numbers {
            let i = match n.parse::<usize>().ok().and_then(|n| self.behind.get(n)) {
                Some(Behind::Own(i)) => *i,
                Some(Behind::Helper(i)) if !own => *i,
                _ => continue,
            };
            let id = &self.of.constraints[i].id;
            if !out.contains(id) {
                out.push(id.clone());
            }
        }
        out
    }

    /// The numbers of the tangents of every arc that the solve turned round: where a corner comes out mirrored, upstream runs
    /// its fillet the other way, from what was its end to what was its start. The API's arc goes from its start to its end,
    /// so the same points would be the rest of the circle.
    pub fn turned_arcs(&self) -> Vec<String> {
        let turned = |c: &usize| self.sketch.curves.get(*c).is_some_and(|c| c.reversed);
        let held = |k: &&up::Constraint| matches!(&k.kind, ConstraintKind::Tangent { a, b } | ConstraintKind::Smooth { a, b } if turned(a) || turned(b));
        self.sketch.constraints.iter().filter(held).map(|k| k.id.clone()).collect()
    }

    /// The curve as it runs now.
    fn course(&self, c: usize) -> Option<Course> {
        let at = |p: &usize| self.position(*p);
        Some(match &self.sketch.curves[c].kind {
            CurveKind::Line { a, b } => Course::Line(at(a), at(b)),
            CurveKind::Circle { c: centre, .. } | CurveKind::Arc { c: centre, .. } => Course::Round(at(centre), self.radius(c)),
            CurveKind::Ellipse { c, m, r } => {
                let (c, m) = (at(c), at(m));
                let (u, major) = ([m[0] - c[0], m[1] - c[1]], distance(c, m));
                if !(major > 0.0) {
                    return None;
                }
                Course::Ellipse(c, u, [-u[1] / major * r, u[0] / major * r])
            }
            CurveKind::Spline { pts, degree, nurbs: Some(nurbs), .. } => {
                let (d, places): (usize, Vec<Vec2>) = (usize::from(*degree), pts.iter().map(at).collect());
                let piece = |i: usize| {
                    (i + d < places.len()).then(|| places[i..=i + d].iter().zip(&nurbs.weights[i..=i + d]).map(|(p, w)| [p[0] * w, p[1] * w, *w]).collect())
                };
                Course::Rational((0..places.len()).step_by(d).filter_map(piece).collect())
            }
            CurveKind::Spline { pts, control, degree, periodic, handles, .. } => {
                let places: Vec<_> = pts.iter().map(|&p| self.sketch.points[p].pos).collect();
                let towards: Vec<_> = handles.iter().map(|&p| self.sketch.points[p].pos).collect();
                let pieces: Vec<Vec<_>> = if *control {
                    up::bspline_beziers(&places, usize::from(*degree))
                } else {
                    up::fit_beziers_with_handles(&places, &towards, *periodic).ok()?.into_iter().map(Vec::from).collect()
                };
                let pieces: Vec<Vec<Vec2>> = pieces.into_iter().map(|piece| piece.into_iter().map(|p| [p.x, p.y]).collect()).collect();
                if pieces.is_empty() {
                    return None;
                }
                Course::Pieces { pieces, closed: *periodic }
            }
            CurveKind::Conic { .. } => return None,
        })
    }

    fn freeform(&self, c: usize) -> bool {
        matches!(self.sketch.curves[c].kind, CurveKind::Ellipse { .. } | CurveKind::Spline { .. })
    }

    /// The points that lie on curve `c`: its ends, and those held on it. `own`: of a free-form curve too what upstream does not
    /// look at, which are the points held on it and the end of an ellipse's major axis.
    fn lying_on(&self, c: usize, own: bool) -> Vec<usize> {
        let (mut out, major): (Vec<usize>, _) = match &self.sketch.curves[c].kind {
            CurveKind::Line { a, b } | CurveKind::Arc { a, b, .. } => (vec![*a, *b], None),
            CurveKind::Spline { pts, periodic: false, .. } => (pts.first().into_iter().chain(pts.last()).copied().collect(), None),
            CurveKind::Ellipse { m, .. } => (Vec::new(), Some(*m)),
            _ => (Vec::new(), None),
        };
        if own || !self.freeform(c) {
            out.extend(self.sketch.constraints.iter().filter_map(|k| match k.kind {
                ConstraintKind::PointOnCurve { p, c: on } | ConstraintKind::Midpoint { p, l: on } if on == c => Some(p),
                _ => None,
            }));
            out.extend(major);
        }
        out
    }

    /// A point of `from` that is one of `to`, itself or through Coincident constraints.
    fn joined(&self, from: &[usize], to: &[usize]) -> Option<usize> {
        from.iter().copied().find(|&start| {
            let mut joined = vec![start];
            let mut next = 0;
            while let Some(&p) = joined.get(next) {
                if to.contains(&p) {
                    return true;
                }
                for k in &self.sketch.constraints {
                    if let ConstraintKind::Coincident { p: x, q: y } = k.kind
                        && (x == p || y == p)
                    {
                        let other = if x == p { y } else { x };
                        if !joined.contains(&other) {
                            joined.push(other);
                        }
                    }
                }
                next += 1;
            }
            false
        })
    }

    /// Whether upstream holds the tangent of `a` and `b` at a point that they meet in: an end of one that is held on the other,
    /// or is one of its ends, or is joined to a point on it.
    fn tangent_at_a_point(&self, a: usize, b: usize) -> bool {
        let ends = |c: usize| self.sketch.curves[c].kind.ends().map(|(p, q)| [p, q]);
        let held = |ends: Option<[usize; 2]>, on: usize| {
            self.sketch.constraints.iter().any(|k| matches!(k.kind, ConstraintKind::PointOnCurve { p, c } if c == on && ends.is_some_and(|e| e.contains(&p))))
        };
        held(ends(a), b) || held(ends(b), a) || self.joined(&self.lying_on(a, false), &self.lying_on(b, false)).is_some()
    }

    /// The tangents whose touching place upstream looks for itself, one of the two curves being free-form: by the index of the
    /// constraint, the free-form curve, the other one, and where they come nearest to touching.
    fn touches(&self) -> Vec<(usize, usize, usize, Touch)> {
        let found = |(i, k): (usize, &up::Constraint)| {
            let ConstraintKind::Tangent { a, b } = k.kind else { return None };
            let (f, other) = if self.freeform(a) { (a, b) } else { (b, a) };
            if !self.freeform(f) || self.tangent_at_a_point(a, b) {
                return None;
            }
            Some((i, f, other, self.course(f)?.touch(&self.course(other)?)?))
        };
        self.sketch.constraints.iter().enumerate().filter_map(found).collect()
    }

    /// This sketch with a point where such curves touch ([`Self::touches`]), and a line of a set length from there that is
    /// tangent to both, in place of the Tangent: upstream takes the curves themselves for a point on them and for the
    /// direction there. Where the constraints hold a point on both curves at that place, it is that one. None where every pair
    /// touches already, and where there is none. `anyway`: also where they touch already. The last constraint of each place has
    /// the Tangent's number, so that a report names the Tangent.
    pub fn touching(&self, anyway: bool) -> Result<Option<up::Sketch>, Fault> {
        let touches = self.touches();
        let mut out = self.sketch.clone();
        let mut apart = anyway && !touches.is_empty();
        let mut helpers = Vec::new();
        for (tangent, f, other, touch) in &touches {
            let (f, other, at) = (*f, *other, touch.at);
            let straight = matches!(self.sketch.curves[other].kind, CurveKind::Line { .. });
            // A line through a point of an ellipse touches it there or nowhere; other curves can meet in one place and touch in
            // another.
            let only = straight && matches!(self.sketch.curves[f].kind, CurveKind::Ellipse { .. });
            let size = |c: usize| self.course(c).map_or(0.0, |course| course.size());
            let there = THERE.min(THERE_OF_SIZE * size(f).min(size(other)));
            let contact = self.joined(&self.lying_on(other, true), &self.lying_on(f, true)).filter(|&p| only || distance(self.position(p), at) <= there);
            apart |= touch.miss.max(contact.map_or(0.0, |p| distance(self.position(p), at))) > TOUCHES;
            let value = touch_line(self.course(f).as_ref());
            let p = contact.unwrap_or(out.points.len());
            if contact.is_none() {
                out.points.push(point(&format!("#touch.{p}"), at, false));
            }
            let (q, stub) = (out.points.len(), out.curves.len());
            out.points.push(point(&format!("#touch.{q}"), [at[0] + touch.along[0] * value, at[1] + touch.along[1] * value], false));
            out.curves.push(curve(&format!("#touch.{stub}"), false, CurveKind::Line { a: p, b: q })?);
            let mut own = vec![ConstraintKind::Length { l: stub, value }];
            for c in [f, other] {
                let held = |k: &up::Constraint| matches!(k.kind, ConstraintKind::PointOnCurve { p: on, c: of } if (on, of) == (p, c));
                if !self.sketch.curves[c].kind.ends().is_some_and(|(a, b)| a == p || b == p) && !self.sketch.constraints.iter().any(held) {
                    own.push(ConstraintKind::PointOnCurve { p, c });
                }
                own.push(if straight && c == other { ConstraintKind::PointOnCurve { p: q, c } } else { ConstraintKind::Tangent { a: stub, b: c } });
            }
            let last = own.len() - 1;
            for (i, kind) in own.into_iter().enumerate() {
                let id = if i == last { self.sketch.constraints[*tangent].id.clone() } else { format!("#touch.{tangent}.{i}") };
                helpers.push(constraint(&id, kind)?);
            }
        }
        if !apart {
            return Ok(None);
        }
        let mut i = 0;
        out.constraints.retain(|_| {
            i += 1;
            !touches.iter().any(|t| t.0 == i - 1)
        });
        out.constraints.extend(helpers);
        Ok(Some(out))
    }

    /// [`Self::touching`] where a Tangent of two free-form curves is in the sketch, else None. Upstream would compare polylines of the
    /// two for every coordinate it tries: ten times as long for splines of ten points, more for longer ones.
    pub fn touching_freely(&self) -> Result<Option<up::Sketch>, Fault> {
        let freely = |k: &up::Constraint| matches!(k.kind, ConstraintKind::Tangent { a, b } if self.freeform(a) && self.freeform(b));
        if self.sketch.constraints.iter().any(freely) { self.touching(true) } else { Ok(None) }
    }

    /// The points in which a line or curve ends on an open spline that it is tangent to there, with the spline.
    pub fn contacts(&self) -> Vec<(usize, usize)> {
        let mut out: Vec<(usize, usize)> = Vec::new();
        for k in &self.sketch.constraints {
            let ConstraintKind::Tangent { a, b } = k.kind else { continue };
            for (ending, on) in [(a, b), (b, a)] {
                let (Some((s, e)), CurveKind::Spline { periodic: false, .. }) = (self.sketch.curves[ending].kind.ends(), &self.sketch.curves[on].kind) else {
                    continue;
                };
                let held: Vec<usize> = self
                    .sketch
                    .constraints
                    .iter()
                    .filter_map(|k| if let ConstraintKind::PointOnCurve { p, c } = k.kind { (c == on).then_some(p) } else { None })
                    .collect();
                // One of the spline's own points stays what the spline runs through.
                if let Some(p) = self.joined(&held, &[s, e])
                    && self.joined(&[p], &self.own_points(on)).is_none()
                    && !out.iter().any(|&(q, _)| q == p)
                {
                    out.push((p, on));
                }
            }
        }
        out
    }

    /// The place on spline `c` nearest to point `p`, away from the spline's ends by the share `inset` of it.
    pub fn inside(&self, p: usize, c: usize, inset: f64) -> Option<Vec2> {
        self.course(c)?.inside(self.position(p), inset)
    }

    /// Takes the places and radii of a sketch that [`SolidcraftSketch::touching`] gave.
    pub fn take(&mut self, touching: &up::Sketch) {
        for (p, q) in self.sketch.points.iter_mut().zip(touching.points.iter()) {
            p.pos = q.pos;
        }
        for (c, d) in self.sketch.curves.iter_mut().zip(&touching.curves) {
            if let Some((r, at)) = own_radius_mut(&mut c.kind).zip(own_radius(&d.kind)) {
                *r = at;
            }
        }
    }

    /// Where the API's points are now. A copied arc's own centre, which is not in the solve, stays.
    pub fn positions(&self) -> Vec<Vec2> {
        let at = |(i, p): (usize, &nuocad_kernel_api::SketchPoint)| if self.points.get(p.id.as_str()) == Some(&i) { self.position(i) } else { p.pos };
        self.of.points.iter().enumerate().map(at).collect()
    }

    /// The radii of the API's circles and ellipses.
    pub fn radii(&self) -> Vec<Option<f64>> {
        self.sketch.curves.iter().take(self.of.curves.len()).map(|c| own_radius(&c.kind)).collect()
    }
}

/// The length of the line that shows the direction at a touching place.
fn touch_line(of: Option<&Course>) -> f64 {
    of.map_or(1.0, Course::size).max(1.0)
}

fn point(id: &str, at: Vec2, fixed: bool) -> up::SPoint {
    up::SPoint { id: id.to_owned(), pos: at.into(), fixed, link: None, exprs: None, construction: false }
}
