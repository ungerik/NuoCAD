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

use crate::fault::Fault;
use nuocad_kernel_api::{Sketch, SketchAxis, SketchConstraintKind as Kind, SketchShape as Shape, SolvedState, TwoCircles, Vec2};
use serde_json::{Value, json};
use solidcraft_sketch as up;
use std::collections::{HashMap, HashSet};
use up::{ConstraintKind, CurveKind};

/// How near (mm) a held point has to be to where its Fix puts it.
const SAME_PLACE: f64 = 1e-6;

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
pub struct Upstream<'a> {
    pub sketch: up::Sketch,
    of: &'a Sketch,
    points: HashMap<&'a str, usize>,
    curves: HashMap<&'a str, usize>,
    behind: Vec<Behind>,
    /// Points that a Fix holds, by index.
    fixed: HashSet<usize>,
}

pub fn distance(a: Vec2, b: Vec2) -> f64 {
    (b[0] - a[0]).hypot(b[1] - a[1])
}

fn curve(id: &str, linked: bool, kind: CurveKind) -> Result<up::Curve, Fault> {
    // Read once from the least that upstream's saved form needs, so that a field it gains does not matter here.
    let plain: up::Curve = serde_json::from_value(json!({ "id": id, "type": "line", "a": 0, "b": 0 })).map_err(Fault::unread)?;
    Ok(up::Curve { kind, link: linked.then(|| "linked".to_owned()), ..plain })
}

fn axis(a: Option<SketchAxis>) -> Value {
    match a {
        None => "aligned",
        Some(SketchAxis::Horizontal) => "horizontal",
        Some(SketchAxis::Vertical) => "vertical",
    }
    .into()
}

impl<'a> Upstream<'a> {
    /// `sketch` as it stands.
    pub fn of(sketch: &'a Sketch) -> Result<Self, Fault> {
        let points: HashMap<_, _> = sketch.points.iter().enumerate().map(|(i, p)| (p.id.as_str(), i)).collect();
        let curves: HashMap<_, _> = sketch.curves.iter().enumerate().map(|(i, c)| (c.id.as_str(), i)).collect();
        if points.len() != sketch.points.len() || curves.len() != sketch.curves.len() {
            return Err(Fault::input("two points or two curves of the sketch have one id"));
        }
        let mut out = Self { sketch: up::Sketch::new(), of: sketch, points, curves, behind: Vec::new(), fixed: HashSet::new() };
        out.share_centres()?;
        let mut at: Vec<_> = sketch.points.iter().map(|p| point(&p.id, p.pos, p.fixed)).collect();
        out.sketch.points = std::mem::take(&mut at).into();
        for c in &sketch.curves {
            let kind = match &c.shape {
                Shape::Line { start, end } => CurveKind::Line { a: out.point(start)?, b: out.point(end)? },
                Shape::Circle { center, r } => CurveKind::Circle { c: out.point(center)?, r: *r },
                Shape::Arc { center, start, end } => CurveKind::Arc { c: out.point(center)?, a: out.point(start)?, b: out.point(end)? },
                Shape::Ellipse { center, major, r } => CurveKind::Ellipse { c: out.point(center)?, m: out.point(major)?, r: *r },
                Shape::Spline { points, control, degree, periodic } => {
                    let pts = points.iter().map(|p| out.point(p)).collect::<Result<_, _>>()?;
                    CurveKind::Spline { pts, control: *control, degree: *degree, periodic: *periodic, nurbs: None, handles: Vec::new() }
                }
            };
            out.sketch.curves.push(curve(&c.id, c.linked == Some(true), kind)?);
        }
        out.offsets()?;
        for i in 0..sketch.constraints.len() {
            out.constrain(i)?;
        }
        out.pin_copies();
        Ok(out)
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

    fn position(&self, i: usize) -> Vec2 {
        let p = self.sketch.points[i].pos;
        [p.x, p.y]
    }

    fn radius(&self, i: usize) -> f64 {
        match self.sketch.curves[i].kind {
            CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } => r,
            CurveKind::Arc { c, a, .. } => distance(self.position(c), self.position(a)),
            _ => 0.0,
        }
    }

    fn centre(&self, i: usize) -> Option<usize> {
        match self.sketch.curves[i].kind {
            CurveKind::Circle { c, .. } | CurveKind::Ellipse { c, .. } | CurveKind::Arc { c, .. } => Some(c),
            _ => None,
        }
    }

    /// Adds a constraint in upstream's saved form, under a number of its own.
    fn push(&mut self, behind: Behind, mut kind: Value) -> Result<(), Fault> {
        kind["id"] = self.behind.len().to_string().into();
        self.sketch.constraints.push(serde_json::from_value(kind).map_err(Fault::unread)?);
        self.behind.push(behind);
        Ok(())
    }

    fn constrain(&mut self, i: usize) -> Result<(), Fault> {
        let of = self.of;
        let c = &of.constraints[i];
        let kind = match &c.kind {
            Kind::Horizontal { curve } => json!({ "type": "horizontal", "l": self.line(curve)? }),
            Kind::Vertical { curve } => json!({ "type": "vertical", "l": self.line(curve)? }),
            Kind::HorizontalPoints { a, b } => json!({ "type": "horizontal_points", "p": self.point(a)?, "q": self.point(b)? }),
            Kind::VerticalPoints { a, b } => json!({ "type": "vertical_points", "p": self.point(a)?, "q": self.point(b)? }),
            Kind::Coincident { a, b } => json!({ "type": "coincident", "p": self.point(a)?, "q": self.point(b)? }),
            Kind::PointOnCurve { point, curve } => json!({ "type": "point_on_curve", "p": self.point(point)?, "c": self.curve(curve)? }),
            Kind::Midpoint { point, curve } => json!({ "type": "midpoint", "p": self.point(point)?, "l": self.curve(curve)? }),
            Kind::Parallel { a, b } => json!({ "type": "parallel", "a": self.curve(a)?, "b": self.curve(b)? }),
            Kind::Perpendicular { a, b } => json!({ "type": "perpendicular", "a": self.curve(a)?, "b": self.curve(b)? }),
            Kind::Collinear { a, b } => json!({ "type": "collinear", "a": self.curve(a)?, "b": self.curve(b)? }),
            Kind::Tangent { a, b } => json!({ "type": "tangent", "a": self.curve(a)?, "b": self.curve(b)? }),
            Kind::Equal { a, b } => json!({ "type": "equal", "a": self.curve(a)?, "b": self.curve(b)? }),
            Kind::Concentric { a, b } => json!({ "type": "concentric", "a": self.curve(a)?, "b": self.curve(b)? }),
            Kind::Smooth { a, b } => json!({ "type": "smooth", "a": self.curve(a)?, "b": self.curve(b)? }),
            Kind::Symmetric { a, b, curve } => json!({ "type": "symmetric", "p": self.point(a)?, "q": self.point(b)?, "l": self.line(curve)? }),
            Kind::Fix { point, at } => return self.fix(i, point, *at),
            Kind::Distance { a, b, value } => json!({ "type": "distance", "p": self.point(a)?, "q": self.point(b)?, "value": value }),
            Kind::DistanceX { a, b, value } => json!({ "type": "distance_x", "p": self.point(a)?, "q": self.point(b)?, "value": value }),
            Kind::DistanceY { a, b, value } => json!({ "type": "distance_y", "p": self.point(a)?, "q": self.point(b)?, "value": value }),
            Kind::PointLineDistance { point, curve, value } => {
                json!({ "type": "point_line_distance", "p": self.point(point)?, "l": self.line(curve)?, "value": value })
            }
            Kind::Length { curve, value } => json!({ "type": "length", "l": self.line(curve)?, "value": value }),
            Kind::LineAngle { curve, value } => json!({ "type": "line_angle", "l": self.line(curve)?, "value": value }),
            Kind::Radius { curve, value } => json!({ "type": "radius", "c": self.curve(curve)?, "value": value }),
            Kind::Diameter { curve, value } => json!({ "type": "diameter", "c": self.curve(curve)?, "value": value }),
            Kind::ArcLength { curve, value } => json!({ "type": "arc_length", "c": self.curve(curve)?, "value": value }),
            Kind::LineCircleDistance { a, b, value, inside, far } => {
                let (inside, far) = (*inside == Some(true), *far == Some(true));
                json!({ "type": "line_circle_distance", "l": self.line(a)?, "c": self.curve(b)?, "value": value, "inside": inside, "far": far })
            }
            Kind::PointCircleDistance { point, curve, value, inside, far, axis: along } => {
                let (inside, far) = (*inside == Some(true), *far == Some(true));
                json!({ "type": "point_circle_distance", "p": self.point(point)?, "c": self.curve(curve)?, "value": value, "inside": inside, "far": far, "axis": axis(*along) })
            }
            Kind::CircleDistance { a, b, value, circles, axis: along } => {
                let lie = match circles {
                    None => "apart",
                    Some(TwoCircles::Crossing) => "crossing",
                    Some(TwoCircles::Nested) => "nested",
                    Some(TwoCircles::Overall) => "overall",
                    Some(TwoCircles::FarA) => "far_a",
                    Some(TwoCircles::FarB) => "far_b",
                };
                json!({ "type": "circle_circle_distance", "a": self.curve(a)?, "b": self.curve(b)?, "value": value, "circles": lie, "axis": axis(*along) })
            }
            Kind::Angle { a, b, value, flip } => {
                json!({ "type": "angle", "a": self.line(a)?, "b": self.line(b)?, "value": value, "flip": *flip == Some(true) })
            }
            Kind::PatternPoint { p, q, center, angle, offset, directions } => {
                let along = |k: usize| match directions.get(k) {
                    Some(Some((line, by))) => self.line(line).map(|l| json!([l, by])),
                    _ => Ok(Value::Null),
                };
                let center = center.as_deref().map(|c| self.point(c)).transpose()?;
                json!({ "type": "pattern_point", "p": self.point(p)?, "q": self.point(q)?, "center": center, "angle": angle, "offset": offset, "directions": [along(0)?, along(1)?] })
            }
            Kind::PatternRadius { a, b } => json!({ "type": "pattern_radius", "a": self.curve(a)?, "b": self.curve(b)? }),
            Kind::RadiusGap { a, b, value } => return self.radius_gap(i, a, b, *value),
        };
        self.push(Behind::Own(i), kind)
    }

    fn fix(&mut self, i: usize, id: &str, at: Vec2) -> Result<(), Fault> {
        let p = self.point(id)?;
        if !self.sketch.points[p].fixed && self.fixed.insert(p) {
            self.sketch.points[p].pos = at.into();
            return self.push(Behind::Own(i), json!({ "type": "fix", "p": p }));
        }
        let q = self.sketch.points.len();
        self.sketch.points.push(point(&format!("#fix.{i}"), at, true));
        self.push(Behind::Own(i), json!({ "type": "coincident", "p": p, "q": q }))
    }

    fn radius_gap(&mut self, i: usize, a: &str, b: &str, value: f64) -> Result<(), Fault> {
        let (first, second) = (self.curve(a)?, self.curve(b)?);
        let ellipse = |i: usize| matches!(self.sketch.curves[i].kind, CurveKind::Ellipse { .. });
        // Upstream reads a distance of zero between circles as one lying on the other.
        if value == 0.0 && !ellipse(first) && !ellipse(second) {
            return self.push(Behind::Own(i), json!({ "type": "equal", "a": first, "b": second }));
        }
        let about_one = self.of.constraints.iter().any(
            |c| matches!(&c.kind, Kind::Concentric { a: x, b: y } if (x, y) == (&a.to_owned(), &b.to_owned()) || (y, x) == (&a.to_owned(), &b.to_owned())),
        );
        // Of two equal circles neither is the inner one, and the solve finds no way: a helper starts as the outer one.
        let (r, alike) = (self.radius(second), self.radius(second) == self.radius(first));
        let mut stands = second;
        if let Some((c, d)) = self.centre(first).zip(self.centre(second))
            && (alike || (c != d && !about_one))
        {
            stands = self.sketch.curves.len();
            self.sketch.curves.push(curve(&format!("#gap.{i}"), false, CurveKind::Circle { c, r: if alike { r + value } else { r } })?);
            self.push(Behind::Helper(i), json!({ "type": "equal", "a": second, "b": stands }))?;
        }
        self.push(Behind::Own(i), json!({ "type": "circle_circle_distance", "a": first, "b": stands, "value": value, "circles": "nested" }))
    }

    fn offsets(&mut self) -> Result<(), Fault> {
        for (i, o) in self.of.offsets.iter().enumerate() {
            for s in &o.sources {
                self.curve(&s.curve)?;
            }
            // Of a rounded outline's copy upstream only has to know that it is one: whoever asks keeps its corners.
            let topology = (o.rounded == Some(true)).then(|| json!({ "version": 1, "id": format!("offset{i}"), "roles": [] }));
            let chain = json!({
                "sources": o.sources.iter().map(|s| json!([s.curve, s.forward])).collect::<Vec<_>>(),
                "outputs": o.copies.iter().flatten().collect::<Vec<_>>(),
                "distance": o.distance,
                "closed": o.closed,
                "topology": topology,
            });
            self.sketch.offsets.push(serde_json::from_value(chain).map_err(Fault::unread)?);
        }
        Ok(())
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
            .flat_map(|c| match c.kind {
                CurveKind::Line { a, b } | CurveKind::Arc { a, b, .. } => vec![a, b],
                _ => Vec::new(),
            })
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
                self.push(Behind::Hold, json!({ "type": "radius", "c": c, "value": self.radius(c) }))?;
            }
        }
        Ok(up::Hold { points, radii })
    }

    /// Whether a Fix holds the point.
    pub fn is_fixed(&self, point: usize) -> bool {
        self.fixed.contains(&point)
    }

    /// Adds a constraint for a while; `sketch.constraints.truncate` takes it away again.
    pub fn probe(kind: &ConstraintKind) -> Result<up::Constraint, Fault> {
        let mut c = serde_json::to_value(kind).map_err(Fault::unread)?;
        c["id"] = "#probe".into();
        serde_json::from_value(c).map_err(Fault::unread)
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
                && let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = &mut was.curves[i].kind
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

    /// Where the API's points are now. A copied arc's own centre, which is not in the solve, stays.
    pub fn positions(&self) -> Vec<Vec2> {
        let at = |(i, p): (usize, &nuocad_kernel_api::SketchPoint)| if self.points.get(p.id.as_str()) == Some(&i) { self.position(i) } else { p.pos };
        self.of.points.iter().enumerate().map(at).collect()
    }

    /// The radii of the API's circles and ellipses.
    pub fn radii(&self) -> Vec<Option<f64>> {
        let of = |c: &up::Curve| if let CurveKind::Circle { r, .. } | CurveKind::Ellipse { r, .. } = c.kind { Some(r) } else { None };
        self.sketch.curves.iter().take(self.of.curves.len()).map(of).collect()
    }
}

fn point(id: &str, at: Vec2, fixed: bool) -> up::SPoint {
    up::SPoint { id: id.to_owned(), pos: at.into(), fixed, link: None, exprs: None, construction: false }
}
