//! Whether an offset folds a curved face onto itself. Translated from src/kernel/replicad.ts: `collapseError` and
//! `trimLoopsUV`.

use crate::fault::Result;
use crate::parts::edges_of;
use crate::skins::role_at;
use nuocad_kernel_api::{FaceInfo, Vec3};
use nuocad_kernel_geom::curvature::{Face, Facing, Range, Sample, Trim};
use nuocad_kernel_geom::js::{number, rounded, to_precision};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::{along, dist, dot, sub, unit};
use nuocad_kernel_occt::{Kind, Shape, Surface};

/// Samples per edge of a face's outline.
const TRIM_SAMPLES: usize = 16;

/// What the offset is for, as a failure says it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Verb {
    Thickening,
    Offsetting,
}

/// How tight a face is on each side, and where.
struct Bend {
    front: f64,
    back: f64,
    /// A cylinder's radius is told by OCCT, any other's is sampled.
    exact: bool,
    tightest: Option<(f64, Vec3)>,
}

/// The loops that trim a face, in its parameters: each edge sampled along its curve, and turned to run on from the one
/// before.
fn trim_of(f: &Shape) -> Result<Trim> {
    let outer = f.outer_wire()?;
    let mut wires = vec![outer.clone()];
    wires.extend(f.distinct(Kind::Wire)?.into_iter().filter(|w| !outer.is_same(w)));
    let shares: Vec<f64> = (0..=TRIM_SAMPLES).map(|i| i as f64 / TRIM_SAMPLES as f64).collect();
    let mut loops = Vec::new();
    for w in wires {
        let mut points: Vec<Vec3> = Vec::new();
        for e in edges_of(&w)? {
            let mut run = e.points_at(&shares)?;
            if let Some(last) = points.last()
                && dist(*last, run[0]) > dist(*last, run[TRIM_SAMPLES])
            {
                run.reverse();
            }
            points.extend(run);
        }
        loops.push(points.into_iter().map(|p| Ok(f.parameters(p)?)).collect::<Result<_>>()?);
    }
    Ok(Trim::new(loops))
}

/// How a curved face bends, none where it does not fold. `folds`: from both radii, the side it folds on, on which its
/// tightest point is looked for.
fn bend(f: &Shape, folds: impl Fn(f64, f64) -> Option<Facing>) -> Result<Option<Bend>> {
    if f.surface()? == Surface::Cylinder {
        let c = f.cylinder()?;
        let p = f.face_point(0.5, 0.5)?;
        let out = sub(p, c.origin);
        let radial = unit(along(out, c.axis, -dot(out, c.axis)));
        let (front, back) = if dot(f.normal_near(p)?, radial) > 0.0 { (f64::INFINITY, c.radius) } else { (c.radius, f64::INFINITY) };
        // As tight everywhere.
        return Ok(folds(front, back).map(|_| Bend { front, back, exact: true, tightest: Some((c.radius, p)) }));
    }
    // The surface beyond the face's outline does not count: a fill's or an imported face's range reaches past it. The loops
    // of a face that closes on itself cross its seam, so all of its samples count.
    let trim = if f.is_periodic()? { None } else { Some(trim_of(f)?) };
    let range = f.range()?;
    let face = Face { range: Range { u: range.u, v: range.v }, at: |u, v| f.surface_normal([u, v]), is_on: |u, v| trim.as_ref().is_none_or(|t| t.holds(u, v)) };
    let [front, back]: [Sample; 2] = face.radii()?;
    let Some(side) = folds(front.radius, back.radius) else { return Ok(None) };
    let tightest = face.tightest(if side == Facing::Front { front } else { back }, side)?;
    Ok(Some(Bend { front: front.radius, back: back.radius, exact: false, tightest }))
}

/// Why offsetting `shape` by `distance` folds one of its curved faces, or none. An offset toward a face's centre of
/// curvature by its radius or more folds the face onto itself, and OCCT builds a broken result rather than refuse.
pub fn collapses(shape: &Shape, distance: f64, symmetric: bool, names: &[FaceInfo], verb: Verb) -> Result<Option<String>> {
    for f in shape.explore(Kind::Face)? {
        if f.is_plane()? {
            continue;
        }
        crate::trace::in_time()?;
        let reach = if symmetric { distance.abs() / 2.0 } else { distance.abs() };
        let folds = |front: f64, back: f64| {
            let is_front = if symmetric { front < back } else { distance > 0.0 };
            let (side, r) = if is_front { (Facing::Front, front) } else { (Facing::Back, back) };
            (r.is_finite() && reach >= r - EPS).then_some(side)
        };
        let Some(bend) = bend(&f, folds)? else { continue };
        let r = if symmetric {
            bend.front.min(bend.back)
        } else if distance > 0.0 {
            bend.front
        } else {
            bend.back
        };
        let role = role_at(names, f.center()?).unwrap_or("a curved face");
        let least = bend.tightest.map_or(r, |(least, _)| r.min(least));
        let short = to_precision(least, if bend.exact { 6 } else { 3 }).parse().unwrap_or(least);
        let radius = format!("{}{} mm", if bend.exact { "" } else { "about " }, number(short));
        let at = bend.tightest.map_or_else(String::new, |(_, p)| format!(" at ({})", p.map(|x| rounded(x, 4)).join(", ")));
        let (verb, what, limit) = match verb {
            Verb::Thickening => ("thickening", "wall", "the wall must be thinner"),
            Verb::Offsetting => ("offsetting", "offset", "the distance must be less"),
        };
        return Ok(Some(format!(
            "{verb} by {} mm{} collapses {role}: the {what} reaches the face's radius of curvature ({radius}){at}, so the face's offset would fold there; on that side {limit} than {radius}{}",
            number(distance),
            if symmetric { " (symmetric)" } else { "" },
            if symmetric { " each way" } else { "" },
        )));
    }
    Ok(None)
}
