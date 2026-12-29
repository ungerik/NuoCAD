//! Wires carried along a path, and faces named by what drew them: for the sheets as for the solids. Translated from
//! src/kernel/replicad.ts: `chainClosed`, `checkSweepInputs`, `sweepSpine`, `pipeSweep`, `mitredOrTransformed`, `rolesByPoint`
//! and `nearestFace`.

use crate::fault::{Fault, Result, not_built, refused};
use crate::names::faces_named;
use crate::parts::strict_inside_point;
use crate::wires::{in_space, path_wire};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{FaceInfo, Frame, KeptOrientation, PlanarPath, ProfileSegment, SheetOrientation, Vec2, Vec3};
use nuocad_kernel_geom::js::{hypot, number};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{dot, length, sub};
use nuocad_kernel_occt::{Carried, Code, Kind, Pipe, Shape};

/// A piece too short to grow a wall: a circle by its radius, any other by its chord.
pub fn too_short<'a>(segments: impl IntoIterator<Item = &'a ProfileSegment>) -> Option<&'a ProfileSegment> {
    let size = |s: &ProfileSegment| if let ProfileSegment::Circle { r, .. } = s { *r } else { profile::chord_length(s) };
    segments.into_iter().find(|s| size(s) < MIN_LENGTH_MM)
}

/// Whether numbers are finite and within the modelling range.
pub fn in_range(numbers: impl IntoIterator<Item = f64>) -> bool {
    numbers.into_iter().all(|x| x.is_finite() && x.abs() <= MODELLING_RANGE_MM)
}

/// A point of space in the coordinates of a frame's plane.
pub fn on_plane(frame: &Frame, p: Vec3) -> Vec2 {
    let d = sub(p, frame.origin);
    [dot(d, frame.x_dir), dot(d, frame.y_dir)]
}

/// Whether a chain of segments ends where it starts.
#[allow(dead_code, reason = "for the sheets")]
pub fn chain_closed(chain: &[ProfileSegment]) -> bool {
    let (Some(first), Some(last)) = (chain.first(), chain.last()) else { return false };
    let Some((from, _)) = first.ends() else { return chain.len() == 1 };
    let end = match last {
        ProfileSegment::Circle { center, .. } => *center,
        _ => last.ends().map_or(from, |(_, to)| to),
    };
    hypot(&[end[0] - from[0], end[1] - from[1]]) < EPS
}

/// The inputs of a sheet's sweep, checked: finite and within the modelling range, a scale within 0.01…100, a direction.
#[allow(dead_code, reason = "for the sheets")]
pub fn check_sweep(segments: &[&ProfileSegment], path: &PlanarPath, orientation: &SheetOrientation, scale: Option<f64>, summary: &str) -> Result<()> {
    let no = |why: &str| -> Fault { refused("sweep", why, summary) };
    if path.segments.is_empty() {
        return Err(no("the path needs at least one curve"));
    }
    let toward = if let SheetOrientation::Direction(d) = orientation { Some(*d) } else { None };
    let drawn = path.segments.iter().chain(segments.iter().copied()).flat_map(profile::numbers);
    if !in_range(path.frame.origin.into_iter().chain(drawn).chain(toward.into_iter().flatten())) {
        return Err(no(&format!("the path and the profile must be finite and within ±{} mm", number(MODELLING_RANGE_MM))));
    }
    if let Some(tiny) = too_short(&path.segments) {
        return Err(no(&format!("path curve {} is shorter than {} mm", tiny.curve_id(), number(MIN_LENGTH_MM))));
    }
    if toward.is_some_and(|d| !(length(d) > 1e-9)) {
        return Err(no("the orientation direction has no length"));
    }
    if scale.is_some_and(|s| !(0.01..=100.0).contains(&s)) {
        return Err(no("the end scale must be within 0.01…100"));
    }
    Ok(())
}

/// A sheet's path as one wire.
#[allow(dead_code, reason = "for the sheets")]
pub fn spine_of(path: &PlanarPath) -> Result<Shape> {
    Ok(path_wire(&path.segments, |p| in_space(&path.frame, p), path.frame.normal)?.wire)
}

/// A wire drawn on a frame, with the curves it is made of.
#[allow(dead_code, reason = "for the sheets")]
pub struct DrawnWire<'a> {
    pub wire: &'a Shape,
    pub segments: &'a [&'a ProfileSegment],
    pub frame: &'a Frame,
}
/// What a wire of open or closed curves sweeps along a path.
#[allow(dead_code, reason = "for the sheets")]
pub struct Drawn {
    pub shape: Shape,
    /// The faces by the curve each grew from.
    pub faces: Vec<(Shape, String)>,
    /// The middles of the edges its corners drew along the path.
    pub rims: Vec<Vec3>,
}

/// One wire of a frame's curves swept along `spine` into a sheet: square to the path and turning with it, parallel as drawn,
/// or square to it with a direction kept. `mitred`: how it is carried round a corner. `scale`: its size at the path's end.
#[allow(dead_code, reason = "for the sheets")]
pub fn swept_sheet(
    spine: &Shape,
    DrawnWire { wire, segments, frame }: &DrawnWire,
    orientation: &SheetOrientation,
    scale: Option<f64>,
    mitred: bool,
    summary: &str,
) -> Result<Drawn> {
    let carried = match orientation {
        SheetOrientation::Kept(KeptOrientation::Perpendicular) => Carried::Turning,
        SheetOrientation::Kept(KeptOrientation::Parallel) => Carried::Fixed { normal: [0.0, 0.0, 1.0], x: [1.0, 0.0, 0.0] },
        SheetOrientation::Direction(d) => Carried::Toward(*d),
    };
    let scale = scale.filter(|s| (s - 1.0).abs() > 1e-12).unwrap_or(1.0);
    let made = trace::stage("sweep", || Pipe::new(spine, wire, carried, mitred, scale))?;
    let made = made.ok_or_else(|| not_built("sweep", "the kernel could not sweep the profile along the path", summary))?;
    let shape = made.shape()?;
    let mut faces = Vec::new();
    for e in wire.explore(Kind::Edge)? {
        let piece = profile::nearest(segments, on_plane(frame, e.middle()?));
        faces.extend(made.made_by(&e)?.into_iter().map(|f| (f, format!("side:{}", piece.curve_id()))));
    }
    let mut rims = Vec::new();
    for v in wire.explore(Kind::Vertex)? {
        for e in made.made_by(&v)? {
            // What a corner draws is an edge; anything else has no middle to read.
            match e.middle() {
                Ok(at) => rims.push(at),
                Err(e) if matches!(e.code, Code::Stopped | Code::NoMemory) => return Err(e.into()),
                Err(_) => {}
            }
        }
    }
    Ok(Drawn { shape, faces, rims })
}

/// A sweep built with its corners mitred, and where that crosses itself built again with the section carried round each
/// corner as it is: OCCT's mitre fails at a corner into an arc or a spline.
pub fn mitred_or_carried<T>(build: impl Fn(bool) -> Result<T>) -> Result<T> {
    match build(true) {
        Err(Fault::Told(t)) if t.detail.contains("crosses itself") => {
            trace::tried("mitred corners", "the sweep crosses itself");
            build(false)
        }
        other => other,
    }
}

/// The place in `faces` of the one nearest `p` within `within`.
pub fn nearest_face<'a>(faces: impl IntoIterator<Item = &'a Shape>, p: Vec3, within: f64) -> Result<Option<usize>> {
    let (mut best, mut least) = (None, within);
    for (k, f) in faces.into_iter().enumerate() {
        let d = f.point_distance(p)?;
        if d <= least {
            (best, least) = (Some(k), d);
        }
    }
    Ok(best)
}

/// The faces of `shape`, each with the name of the known face it lies on, by a point inside it; else by its number.
pub fn faces_by_point(shape: &Shape, known: &[(Shape, String)]) -> Result<Vec<FaceInfo>> {
    faces_named(shape, |k, f| {
        let p = match strict_inside_point(f, None)? {
            Some(p) => p,
            None => f.center()?,
        };
        Ok(nearest_face(known.iter().map(|n| &n.0), p, 1e-6)?.map_or_else(|| format!("face:{k}"), |at| known[at].1.clone()))
    })
}
