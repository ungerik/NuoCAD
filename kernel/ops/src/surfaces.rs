//! The surface under each face. Translated from `surfaceOf` and what it calls in src/kernel/replicad.ts.

use crate::fault::{Explain, Result};
use crate::parts::{edges_of, faces_of};
use nuocad_kernel_api::{FaceSurface, Radians, Vec3};
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, sub, unit};
use nuocad_kernel_occt::{Kind, Range, Shape, Surface};
use std::f64::consts::PI;

pub fn face_surfaces(shape: &Shape) -> Result<Vec<FaceSurface>> {
    let read = || -> Result<Vec<FaceSurface>> { faces_of(shape)?.iter().map(surface_of).collect() };
    read().explain("faceSurfaces", || "body faces".into())
}

fn surface_of(f: &Shape) -> Result<FaceSurface> {
    match f.surface()? {
        Surface::Plane => Ok(FaceSurface::Plane { origin: f.center()?, normal: unit(f.normal()?) }),
        Surface::Cylinder => cylinder(f),
        other => {
            let (marks, sizes) = marks_of(f, other)?;
            Ok(FaceSurface::Other { kind_of: other.name().into(), marks, sizes })
        }
    }
}

/// A cylinder by its axis, radius and side, how far the face reaches along the axis and round it, and its boundary.
fn cylinder(f: &Shape) -> Result<FaceSurface> {
    let c = f.cylinder()?;
    let (origin, axis, x_dir) = (c.origin, unit(c.axis), unit(c.x));
    let y_dir = cross(axis, x_dir);
    // Which side the material is on: the outward normal points away from the axis on a convex wall.
    let p = f.face_point(0.5, 0.5)?;
    let n = f.normal_near(p)?;
    let radial = sub(p, along(origin, axis, dot(sub(p, origin), axis)));
    let angle_of = |q: Vec3| {
        let d = sub(q, origin);
        dot(d, y_dir).atan2(dot(d, x_dir))
    };
    // How far round: the angle of the face's middle, and of its two ends either side of it.
    let r = f.range()?;
    let full_turn = r.u[1] - r.u[0] >= 2.0 * PI - 1e-9;
    let mid = angle_of(p);
    let angles = if full_turn {
        [mid - PI, mid + PI]
    } else {
        let from_mid = |q: Vec3| {
            let d = ((angle_of(q) - mid) % (2.0 * PI) + 2.0 * PI) % (2.0 * PI);
            if d > PI { d - 2.0 * PI } else { d }
        };
        let (d0, d1) = (from_mid(f.face_point(0.0, 0.5)?), from_mid(f.face_point(1.0, 0.5)?));
        [mid + d0.min(d1), mid + d0.max(d1)]
    };
    let (rectangular, holes) = wall_boundary(f)?;
    Ok(FaceSurface::Cylinder {
        origin,
        axis,
        radius: c.radius,
        convex: dot(n, radial) > 0.0,
        along: [c.along[0].min(c.along[1]), c.along[0].max(c.along[1])],
        x_dir,
        angles: angles.map(Radians),
        full_turn,
        rectangular,
        holes,
    })
}

/// Whether a cylinder's face is a rectangle in angle and height: one loop of two circles round the axis and two lines along
/// it, or one line, its seam. And each of its holes as points along the hole's edges.
fn wall_boundary(f: &Shape) -> Result<(bool, Vec<Vec<Vec3>>)> {
    let outer = f.outer_wire()?;
    let (mut circles, mut lines, mut all) = (0, 0, 0);
    for e in edges_of(&outer)? {
        let c = e.curve()?;
        circles += usize::from(c.is_circle());
        lines += usize::from(c.is_line());
        all += 1;
    }
    let steps: [f64; 17] = std::array::from_fn(|i| i as f64 / 16.0);
    let mut holes = Vec::new();
    for w in f.distinct(Kind::Wire)?.iter().filter(|w| !w.is_same(&outer)) {
        let mut points = Vec::new();
        for e in edges_of(w)? {
            points.extend(e.points_at(&steps)?);
        }
        holes.push(points);
    }
    Ok((circles == 2 && (lines == 1 || lines == 2) && circles + lines == all, holes))
}

/// The circle a surface round an axis has at `v`: its centre, its radius, and the way from the centre to where its turn
/// starts. Read from three points a third of a turn apart.
pub fn circle_at(f: &Shape, r: &Range, v: f64) -> Result<(Vec3, f64, Vec3)> {
    let mut p = [[0.0; 3]; 3];
    for (k, p) in p.iter_mut().enumerate() {
        *p = f.surface_point([r.u[0] + (k as f64 * 2.0 * PI) / 3.0, v])?;
    }
    let center = std::array::from_fn(|i| (p[0][i] + p[1][i] + p[2][i]) / 3.0);
    Ok((center, dist(p[0], center), sub(p[0], center)))
}

/// What tells the surface a face is cut from: two faces on one surface have the same, read at places that hang on the
/// surface alone.
fn marks_of(f: &Shape, kind: Surface) -> Result<(Vec<Vec3>, Vec<f64>)> {
    let r = f.whole_range()?;
    // A sphere's equator, a cone's circles at two heights, a torus's outer circle and one off its plane. A cone's second
    // circle can lie past its tip: its radius is negative then, so the two still tell which way the cone opens. Where the
    // first circle is the tip itself, the face tells which side of it counts.
    let heights: &[f64] = match kind {
        Surface::Sphere => &[0.0],
        Surface::Cone => &[0.0, 10.0],
        Surface::Torus => &[0.0, 1.0],
        _ => &[],
    };
    if !heights.is_empty() {
        let circles = heights.iter().map(|v| circle_at(f, &r, *v)).collect::<Result<Vec<_>>>()?;
        let past = kind == Surface::Cone && if circles[0].1 > 1e-7 { dot(circles[0].2, circles[1].2) < 0.0 } else { r.v[0] + r.v[1] < 0.0 };
        let size = |(i, c): (usize, &(Vec3, f64, Vec3))| if i == 1 && past { -c.1 } else { c.1 };
        return Ok((circles.iter().map(|c| c.0).collect(), circles.iter().enumerate().map(size).collect()));
    }
    // A direction without an end (an extruded curve's length) is read from its own zero, in mm.
    let at = |t: f64, [first, last]: [f64; 2]| if first.abs() < 1e50 && last.abs() < 1e50 { first + (last - first) * t } else { t * 10.0 };
    let places = [(0.1, 0.3), (0.45, 0.8), (0.7, 0.15), (0.9, 0.6)];
    Ok((places.iter().map(|(s, t)| Ok(f.surface_point([at(*s, r.u), at(*t, r.v)])?)).collect::<Result<_>>()?, Vec::new()))
}
