//! Where a plane cuts a body, and how a body looks from a side.

use crate::curves::curve_of;
use crate::edges::{curve_in_pieces, pieces_of};
use crate::fault::{Explain, Fault, Result, refused};
use crate::parts::{edges_of, faces_of};
use crate::surfaces::face_surfaces;
use crate::wires::in_space;
use crate::{MIN_LENGTH_MM, trace};
use nuocad_kernel_api::{EdgeCurve, FaceSurface, Frame, Plane, SectionRegion, SpacePiece, Vec3};
use nuocad_kernel_geom::curve::lift_curve;
use nuocad_kernel_geom::js::{self, json_numbers};
use nuocad_kernel_geom::vec3::{along, dist, dot, length, sub, unit_or_zero};
use nuocad_kernel_occt::{Boolean, BooleanKind, Code, Kind, Shape, plane_face};

/// How near a point has to lie to a face to be on it (mm).
const ON_FACE_MM: f64 = 1e-6;
/// The angle (radians) under which the parts of a cut that lie side by side are one region.
const ONE_REGION_ANGLE: f64 = 1e-9;

/// The curves in which the plane of a frame cuts a body, or only the face of it that holds `face_at`.
pub fn section(shape: &Shape, frame: &Frame, face_at: Option<Vec3>) -> Result<Vec<EdgeCurve>> {
    let cut = || -> Result<Vec<EdgeCurve>> {
        let face = face_at.map(|p| trace::stage("find the face", || face_holding(shape, p))).transpose()?;
        if matches!(face, Some(None)) {
            return Ok(Vec::new());
        }
        let made = trace::stage("intersect", || face.flatten().as_ref().unwrap_or(shape).section(frame.origin, frame.normal, false))?;
        trace::stage("read the curves", || edges_of(&made)?.iter().map(curve_of).collect())
    };
    cut().explain("section", || format!("plane through {}", json_numbers(&frame.origin)))
}

/// The curves in which a plane cuts a body, each as its exact pieces.
pub fn section_pieces(shape: &Shape, plane: &Plane) -> Result<Vec<Vec<SpacePiece>>> {
    let cut = || -> Result<Vec<Vec<SpacePiece>>> {
        let made = trace::stage("intersect", || shape.section(plane.origin, plane.normal, true))?;
        trace::stage("read the curves", || {
            let mut out = Vec::new();
            for e in edges_of(&made)? {
                trace::in_time()?;
                if let Some(curve) = curve_in_pieces(&e)? {
                    out.push(pieces_of(&e, &curve)?);
                }
            }
            Ok(out)
        })
    };
    cut().explain("sectionPieces", || format!("plane through {}", json_numbers(&plane.origin)))
}

/// The first face of a body that holds a point.
fn face_holding(shape: &Shape, p: Vec3) -> Result<Option<Shape>> {
    for f in faces_of(shape)? {
        trace::in_time()?;
        if f.point_distance(p)? < ON_FACE_MM {
            return Ok(Some(f));
        }
    }
    Ok(None)
}

/// The regions in which a plane cuts a body, the largest first.
pub fn section_regions(shape: &Shape, plane: &Plane) -> Result<Vec<SectionRegion>> {
    regions(shape, plane).explain("sectionRegions", || format!("plane through {}", json_numbers(&plane.origin)))
}

fn regions(shape: &Shape, plane: &Plane) -> Result<Vec<SectionRegion>> {
    let normal = unit_or_zero(plane.normal);
    // On a flat face the boolean below would find the face or miss it by a rounding: the plane is moved onto it.
    let mut shift: Option<f64> = None;
    for f in trace::stage("read the faces", || face_surfaces(shape))? {
        let FaceSurface::Plane { origin, normal: n } = f else { continue };
        if ((dot(n, normal)).abs() - 1.0).abs() < 1e-12 {
            let d = dot(sub(origin, plane.origin), normal);
            if d.abs() <= MIN_LENGTH_MM && shift.is_none_or(|s| d.abs() < s.abs()) {
                shift = Some(d);
            }
        }
    }
    let origin = along(plane.origin, normal, shift.unwrap_or(0.0));
    if length(normal) <= 0.5 {
        return Err(refused("sectionRegions", "the plane's normal must not be zero", "a section plane"));
    }
    // A plane named by a far point is cut near the body: round its point nearest the middle of the body's box, and far enough
    // to each side to cross all of it.
    let [low, high] = shape.bounds()?;
    let middle: Vec3 = std::array::from_fn(|k| (low[k] + high[k]) / 2.0);
    let foot = along(middle, normal, dot(sub(origin, middle), normal));
    let reach = 4.0 * (dist(low, high) + dist(middle, foot)) + 10.0;
    let cutter = plane_face(foot, normal, reach)?;
    let mut builder = trace::stage("intersect", || Boolean::new(BooleanKind::Common, &[&cutter], &[shape], 0.0, true)).map_err(|e| {
        if e.code == Code::NotBuilt { Fault::Plain("the plane and the body did not intersect (OCCT reported errors)".into()) } else { e.into() }
    })?;
    // Where the plane lies on a face beside more material, the two parts of the cut are one region.
    trace::stage("merge", || builder.simplify(true, ONE_REGION_ANGLE))?;
    let made = builder.shape()?;
    let mut out = trace::stage("measure", || faces_of(&made)?.iter().map(region_of).collect::<Result<Vec<_>>>())?;
    js::sort_by(&mut out, |a, b| b.area_mm2.total_cmp(&a.area_mm2));
    Ok(out)
}

fn region_of(face: &Shape) -> Result<SectionRegion> {
    let (area_mm2, centroid) = face.area_and_center()?;
    let mut perimeter_mm = 0.0;
    for e in edges_of(face)? {
        perimeter_mm += e.length()?;
    }
    let wires = face.explore(Kind::Wire)?.len();
    Ok(SectionRegion { area_mm2, perimeter_mm, centroid, holes: (wires as u32).saturating_sub(1) })
}

/// The edges that are seen when a body is looked at against a frame's normal, laid onto the frame's plane.
pub fn silhouette(shape: &Shape, frame: &Frame) -> Result<Vec<EdgeCurve>> {
    let look = || -> Result<Vec<EdgeCurve>> {
        let (edges, y) = trace::stage("project", || shape.outline(frame.origin, frame.normal, frame.x_dir))?;
        // The drawing is in its own coordinates: x along the frame's, y along the camera's, which can run against the frame's.
        let mirrored = dot(y, frame.y_dir) < 0.0;
        let flip = if mirrored { -1.0 } else { 1.0 };
        let lift = |p: Vec3| in_space(frame, [p[0], flip * p[1]]);
        trace::stage("read the curves", || edges.iter().map(|e| Ok(lift_curve(curve_of(e)?, lift, mirrored, frame.normal))).collect())
    };
    look().explain("silhouette", || format!("along {}", json_numbers(&frame.normal)))
}
