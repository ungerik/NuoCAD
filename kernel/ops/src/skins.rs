//! Faces put together into skins and solids, and picks along smooth edges: what walls and offsets are made with.
//! Translated from src/kernel/replicad.ts: `shellOf`, `closedShellsSolid`, `smoothChain`, `facePoints`, `madeRole` and
//! `roleNear`.

use crate::fault::{Result, missing, not_built};
use crate::names::face_mids;
use crate::parts::{Places, faces_of, free_edges, normal_near, together};
use nuocad_kernel_api::{FaceInfo, Vec3};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::{dist, dot};
use nuocad_kernel_occt::{Kind, Shape, Shapes, shell, solid_of_shell};

/// How near two normals are, as the cosine of 1e-3 radians, where faces run smoothly into each other.
pub fn is_smooth(a: Vec3, b: Vec3) -> bool {
    dot(a, b) > 1e-3_f64.cos()
}

/// Faces put together as they lie: those joined through edges they share one shell, several shells a compound. The faces
/// keep their own direction and edges: nothing is sewn.
pub fn shell_of(faces: &[Shape]) -> Result<Shape> {
    let mut group: Vec<usize> = (0..faces.len()).collect();
    fn root(group: &[usize], mut k: usize) -> usize {
        while group[k] != k {
            k = group[k];
        }
        k
    }
    let (mut seen, mut holder, mut places) = (Shapes::new(), Vec::new(), Places::default());
    for (k, face) in faces.iter().enumerate() {
        for edge in face.explore(Kind::Edge)? {
            if let Some(at) = places.find(&seen, &edge) {
                let (own, other) = (root(&group, k), root(&group, holder[at]));
                group[own] = other;
            } else {
                places.add(&edge, seen.len());
                seen.push(edge);
                holder.push(k);
            }
        }
    }
    let of: Vec<usize> = (0..faces.len()).map(|k| root(&group, k)).collect();
    let mut roots = Vec::new();
    for r in &of {
        if !roots.contains(r) {
            roots.push(*r);
        }
    }
    let mut shells = Shapes::new();
    for r in roots {
        shells.push(shell(faces.iter().zip(&of).filter(|(_, own)| **own == r).map(|(f, _)| f))?);
    }
    together(&shells)
}

/// What sewing or an offset made: each shell that closes a solid, each open one left a surface, a face that no shell holds
/// a shell of its own. One piece alone, several a compound.
pub fn closed_shells_solid(shape: &Shape) -> Result<Shape> {
    let mut pieces = shape.explore(Kind::Solid)?;
    // A shell inside a solid is that solid's.
    let mut own = Shapes::new();
    for solid in &pieces {
        own.extend(solid.explore(Kind::Shell)?);
    }
    for shell in shape.explore(Kind::Shell)? {
        if own.iter().any(|s| s.is_same(&shell)) {
            continue;
        }
        pieces.push(if free_edges(&shell)?.is_empty() { solid_of_shell(&shell)? } else { shell });
    }
    for face in shape.explore_outside(Kind::Face, Kind::Shell)? {
        pieces.push(shell_of(&[face])?);
    }
    if pieces.is_empty() {
        return Err(not_built("stitch", "the result holds no face", "stitch"));
    }
    together(&pieces)
}

/// Picked faces, each once; a failure for one the body lacks. `count`: how many it has.
pub fn picked_faces(picks: &[u32], count: usize, operation: &str, summary: &str) -> Result<Vec<usize>> {
    let mut picked = Vec::new();
    for k in picks.iter().map(|k| *k as usize) {
        if k >= count {
            return Err(missing(operation, format!("the body has no face {k} (it has {count})"), summary));
        }
        if !picked.contains(&k) {
            picked.push(k);
        }
    }
    Ok(picked)
}

/// The picked faces and those their smooth chains run over: each neighbour that meets a face of the chain tangent along an
/// edge they share joins it.
pub fn smooth_chain(shape: &Shape, picked: &[usize]) -> Result<Vec<usize>> {
    let faces = faces_of(shape)?;
    let mids = face_mids(shape)?;
    let mut out = picked.to_vec();
    let mut i = 0;
    while i < out.len() {
        let a = out[i];
        for b in 0..faces.len() {
            if out.contains(&b) {
                continue;
            }
            let Some(shared) = mids[a].iter().find(|m| mids[b].iter().any(|q| dist(**m, *q) < EPS)) else { continue };
            if is_smooth(normal_near(&faces[a], *shared)?, normal_near(&faces[b], *shared)?) {
                out.push(b);
            }
        }
        i += 1;
    }
    Ok(out)
}

/// A copy with parts of its own: an offset that fails can leave the shape it was given changed.
pub fn copied(shape: &Shape) -> Result<Shape> {
    Ok(shape.transformed(&[1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0])?)
}

/// A face's centre and the point in the middle of its parameters' range: together they tell apart faces whose centres
/// coincide (a cylinder and its offset share their axis's middle). Sewing keeps both.
#[derive(Clone, Copy, Debug)]
pub struct FacePoints {
    pub center: Vec3,
    pub mid: Vec3,
}

pub fn face_points(f: &Shape) -> Result<FacePoints> {
    Ok(FacePoints { center: f.center()?, mid: f.face_point(0.5, 0.5)? })
}

/// Where a face lies, with its name and the place of the face it comes from in the body the operation was given.
#[derive(Clone, Debug)]
pub struct Placed {
    pub at: FacePoints,
    pub role: String,
    pub from: Option<u32>,
}

/// The first of `list` least far away, with how far.
pub fn nearest<T>(list: &[T], far: impl Fn(&T) -> f64) -> Option<(&T, f64)> {
    let mut best = None;
    let mut least = f64::INFINITY;
    for x in list {
        let d = far(x);
        if d < least {
            (best, least) = (Some(x), d);
        }
    }
    best.map(|x| (x, least))
}

/// How near a face lies to where one was noted, to be taken for it.
const SAME_PLACE: f64 = 1e-4;

/// The face noted whose points lie nearest those of `at`.
pub fn made_at(made: &[Placed], at: FacePoints) -> Option<&Placed> {
    nearest(made, |m| dist(m.at.center, at.center) + dist(m.at.mid, at.mid)).filter(|(_, d)| *d < SAME_PLACE).map(|(m, _)| m)
}

/// The name of the face whose centre lies nearest `center`.
pub fn role_at(faces: &[FaceInfo], center: Vec3) -> Option<&str> {
    nearest(faces, |f| dist(f.center, center)).filter(|(_, d)| *d < SAME_PLACE).map(|(f, _)| f.role.as_str())
}
