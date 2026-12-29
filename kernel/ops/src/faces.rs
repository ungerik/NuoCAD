//! What is read off a body's faces. Translated from src/kernel/replicad.ts: `faceInside`, `facesAmong`, `faceNormal`,
//! `faceNearest`, `smoothFaces`, `faceGeometry`, `faceDescriptors`, `facesAt`, `faceSlab`, and what they call.

use crate::edges::known_curve;
use crate::fault::{Explain, Result, refused};
use crate::fillet::places::edge_owners;
use crate::names::{face, face_mids, named_topology};
use crate::overlay::ON_FACE_MM;
use crate::parts::{edges_of, faces_of, first_holding, inside_point, normal_near, size_of};
use crate::surfaces::circle_at;
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM};
use nuocad_kernel_api::{Axis, FaceAmong, FaceDescriptor, FaceGeometry, NearestPoint, Plane, SurfaceKind, Topology, Vec3};
use nuocad_kernel_geom::js::{json_numbers, number};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::{dist, dot, length, scale, sub, unit};
use nuocad_kernel_occt::{Code, Kind, Shape, Shapes, Surface, face_on, prism};
use std::f64::consts::PI;

/// The first face that holds a point.
fn face_at(shape: &Shape, at: Vec3) -> Result<Option<Shape>> {
    let faces = faces_of(shape)?;
    Ok(first_holding(&faces, at)?.and_then(|k| faces.into_iter().nth(k)))
}

pub fn face_inside(shape: &Shape, index: u32) -> Result<Option<Vec3>> {
    let read = || faces_of(shape)?.get(index as usize).map(inside_point).transpose();
    read().explain("faceInside", || format!("face {index}"))
}

pub fn face_normal(shape: &Shape, index: u32, at: Vec3) -> Result<Option<Vec3>> {
    let read = || faces_of(shape)?.get(index as usize).map(|f| normal_near(f, at)).transpose();
    read().explain("faceNormal", || format!("face {index}"))
}

pub fn face_nearest(shape: &Shape, index: u32, at: Vec3) -> Result<Option<NearestPoint>> {
    let read = || -> Result<Option<NearestPoint>> {
        let faces = shape.explore(Kind::Face)?;
        let Some(f) = faces.get(index as usize) else { return Ok(None) };
        f.nearest(at)?.map(|at| Ok(NearestPoint { at, normal: normal_near(f, at)? })).transpose()
    };
    read().explain("faceNearest", || format!("face {index}"))
}

/// The faces that the smooth chain of one runs over: each neighbour that meets a face of the chain tangent along an edge
/// they share (their normals at the edge's middle within 1e-3 rad) joins it.
pub fn smooth_faces(shape: &Shape, index: u32) -> Result<Vec<u32>> {
    let read = || -> Result<Vec<u32>> {
        let faces = faces_of(shape)?;
        if index as usize >= faces.len() {
            return Err(refused("smoothFaces", format!("the body has no face {index}"), format!("face {index}")));
        }
        let mids = face_mids(shape)?;
        let mut out = vec![index as usize];
        let mut i = 0;
        while i < out.len() {
            let a = out[i];
            for b in 0..faces.len() {
                if out.contains(&b) {
                    continue;
                }
                let Some(shared) = mids[a].iter().find(|m| mids[b].iter().any(|q| dist(**m, *q) < EPS)) else { continue };
                if dot(normal_near(&faces[a], *shared)?, normal_near(&faces[b], *shared)?) > 1e-3_f64.cos() {
                    out.push(b);
                }
            }
            i += 1;
        }
        Ok(out.into_iter().map(|k| k as u32).collect())
    };
    read().explain("smoothFaces", || format!("face {index}"))
}

pub fn face_geometry(shape: &Shape, at: Vec3) -> Result<Option<FaceGeometry>> {
    let read = || -> Result<Option<FaceGeometry>> {
        let Some(f) = face_at(shape, at)? else { return Ok(None) };
        let plane = if f.is_plane()? { Some(Plane { origin: inside_point(&f)?, normal: f.normal()? }) } else { None };
        let outer = f.outer_wire()?;
        let inner = f.distinct(Kind::Wire)?.into_iter().filter(|w| !w.is_same(&outer)).collect::<Shapes>();
        let of = |w: &Shape| edges_of(w)?.iter().filter_map(|e| known_curve(e).transpose()).collect::<Result<Vec<_>>>();
        let loops = std::iter::once(&outer).chain(&inner).map(of).collect::<Result<_>>()?;
        Ok(Some(FaceGeometry { plane, loops }))
    };
    read().explain("faceGeometry", || format!("face at {}", json_numbers(&at)))
}

pub fn face_descriptors(shape: &Shape) -> Result<Vec<FaceDescriptor>> {
    let read = || -> Result<Vec<FaceDescriptor>> { faces_of(shape)?.iter().map(described).collect() };
    read().explain("faceDescriptors", || "body faces".into())
}

/// A face's surface type, its area, and the axis and radius of a cylinder, cone or torus (a sphere's radius alone).
fn described(f: &Shape) -> Result<FaceDescriptor> {
    let kind = match f.surface()? {
        Surface::Plane => SurfaceKind::Plane,
        Surface::Cylinder => SurfaceKind::Cylinder,
        Surface::Cone => SurfaceKind::Cone,
        Surface::Sphere => SurfaceKind::Sphere,
        Surface::Torus => SurfaceKind::Torus,
        Surface::Spline => SurfaceKind::BSpline,
        _ => SurfaceKind::Other,
    };
    let (axis, radius) = match kind {
        SurfaceKind::Cylinder => {
            let c = f.cylinder()?;
            (Some(Axis { origin: c.origin, direction: unit(c.axis) }), Some(c.radius))
        }
        SurfaceKind::Sphere => (None, Some(f.sphere_radius()?)),
        SurfaceKind::Cone | SurfaceKind::Torus => {
            // The circles at two places along a cone (its reference radius is the one at 0), or outermost and on top of a
            // torus's tube, where its radius is the major one.
            let is_cone = kind == SurfaceKind::Cone;
            let range = f.whole_range()?;
            let (first, along) = (circle_at(f, &range, 0.0)?, circle_at(f, &range, if is_cone { 10.0 } else { PI / 2.0 })?);
            let axis = Axis { origin: first.0, direction: unit(sub(along.0, first.0)) };
            (Some(axis), Some(if is_cone { first.1 } else { along.1 }))
        }
        SurfaceKind::Plane | SurfaceKind::BSpline | SurfaceKind::Other => (None, None),
    };
    Ok(FaceDescriptor { kind, area: f.area()?, axis, radius })
}

/// The places of the faces that lie nearer to a point than `within`: a ten-thousandth of the body's size where it is left out.
pub fn faces_at(shape: &Shape, at: Vec3, within: Option<f64>) -> Result<Vec<u32>> {
    let read = || -> Result<Vec<u32>> {
        let tolerance = match within {
            Some(given) => given,
            None => {
                // 1 for an empty or broken box.
                let size = size_of(shape)?;
                ((if size.is_finite() && size > 0.0 { size } else { 1.0 }) * 1e-4).max(1e-5)
            }
        };
        let mut out = Vec::new();
        for (k, f) in faces_of(shape)?.iter().enumerate() {
            if f.point_distance(at)? < tolerance {
                out.push(k as u32);
            }
        }
        Ok(out)
    };
    read().explain("facesAt", || format!("faces at {}", json_numbers(&at)))
}

pub fn faces_among(shape: &Shape, indices: &[u32]) -> Result<Vec<FaceAmong>> {
    let summary = || format!("faces {}", indices.iter().map(u32::to_string).collect::<Vec<_>>().join(", "));
    let read = || -> Result<Vec<FaceAmong>> {
        // Today's adapter counts a face that two solids share twice here, and once where it reads the faces themselves.
        let (all, faces) = (shape.explore(Kind::Face)?, faces_of(shape)?);
        if indices.iter().any(|k| *k as usize >= all.len()) {
            return Err(refused("facesAmong", format!("the body has {} faces", all.len()), summary()));
        }
        let mut beside: Vec<Vec<u32>> = vec![Vec::new(); all.len()];
        for x in edge_owners(&all)? {
            for a in &x.faces {
                beside[*a].extend(x.faces.iter().filter(|b| *b != a).map(|b| *b as u32));
            }
        }
        for near in &mut beside {
            near.sort_unstable();
            near.dedup();
        }
        let picked = |k: u32| faces.get(k as usize).ok_or_else(|| refused("facesAmong", format!("the body has no face {k}"), summary()));
        let inside = indices.iter().map(|k| inside_point(picked(*k)?)).collect::<Result<Vec<_>>>()?;
        let mut out = Vec::new();
        for (i, k) in indices.iter().enumerate() {
            let f = picked(*k)?;
            let from = f.surface_point([0.0, 0.0])?;
            let axis = |to: Vec3| -> Vec3 {
                let d = sub(to, from);
                if length(d) > MIN_LENGTH_MM { unit(d) } else { [0.0; 3] }
            };
            let axes = [axis(f.surface_point([1.0, 0.0])?), axis(f.surface_point([0.0, 1.0])?)];
            out.push(FaceAmong {
                inside: inside[i],
                area: f.area()?,
                round: round_it(f, &all[*k as usize], i, &inside)?,
                beside: beside[*k as usize].clone(),
                axes,
            });
        }
        Ok(out)
    };
    read().explain("facesAmong", summary)
}

/// Which of some points, but for the `own`th, lie in the holes of a face, whose outlines are those of `outlined`.
fn round_it(f: &Shape, outlined: &Shape, own: usize, points: &[Vec3]) -> Result<Vec<u32>> {
    let others = |on: &dyn Fn(Vec3) -> Result<bool>| -> Result<Vec<u32>> {
        let mut out = Vec::new();
        for (j, p) in points.iter().enumerate() {
            if j != own && on(*p)? {
                out.push(j as u32);
            }
        }
        Ok(out)
    };
    if f.surface()? == Surface::Torus {
        // The two halves of a ring slit round about, or a piece of it and the rest, lie in no hole of one another.
        let [min, max] = f.bounds()?;
        return others(&|p| Ok((0..3).all(|d| p[d] >= min[d] - ON_FACE_MM && p[d] <= max[d] + ON_FACE_MM)));
    }
    if outlined.explore(Kind::Wire)?.len() < 2 {
        return Ok(Vec::new());
    }
    match face_on(outlined, Some(&outlined.outer_wire()?)) {
        Ok(whole) => others(&|p| Ok(whole.point_distance(p)? <= ON_FACE_MM)),
        Err(e) if e.code == Code::NotBuilt => Ok(Vec::new()),
        Err(e) => Err(e.into()),
    }
}

pub fn face_slab(shape: &Shape, at: Vec3, from: f64, to: f64) -> Result<(Shape, Topology)> {
    let summary = || format!("face at {}, {} to {} mm", json_numbers(&at), number(from), number(to));
    let refuse = |detail: String| refused("faceSlab", detail, summary());
    if [from, to].iter().chain(&at).any(|x| !x.is_finite() || x.abs() > MODELLING_RANGE_MM) {
        return Err(refuse(format!("the offsets and the point must be finite and within ±{} mm", number(MODELLING_RANGE_MM))));
    }
    if !(to - from >= MIN_LENGTH_MM) {
        return Err(refuse(format!("the slab must be at least {} mm thick", number(MIN_LENGTH_MM))));
    }
    let build = || -> Result<(Shape, Vec3)> {
        let Some(f) = face_at(shape, at)? else { return Err(refuse("no face of the body holds the point".into())) };
        if !f.is_plane()? {
            return Err(refuse(format!("the face is {}, not flat", f.surface()?.name().to_lowercase())));
        }
        let normal = unit(f.normal()?);
        // The face moved off itself by `from`, then swept to `to`: a prism of its outline with its holes.
        let moved = f.translated(scale(normal, from))?;
        Ok((prism(&moved, scale(normal, to - from))?, normal))
    };
    let (made, normal) = build().explain("faceSlab", summary)?;
    let name = || -> Result<Topology> {
        let (mut raw, mut walls) = (Vec::new(), 0);
        for (k, f) in faces_of(&made)?.iter().enumerate() {
            let n = f.normal()?;
            let along = dot(n, normal);
            let role = if along > 1.0 - 1e-6 {
                "top".to_owned()
            } else if along < -1.0 + 1e-6 {
                "bottom".to_owned()
            } else {
                walls += 1;
                format!("wall:{}", walls - 1)
            };
            raw.push(face(k, role, f.center()?, n));
        }
        named_topology(&made, raw)
    };
    let topology = name().explain("faceSlab", || format!("topology of the slab, {}", summary()))?;
    Ok((made, topology))
}
