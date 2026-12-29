//! What of a body the kernel cannot give walls, told from the body itself. Translated from src/kernel/replicad.ts:
//! `crowdedHoles`, `wallsTouch`, `isDrilledTip` and `pinchedCone`.

use super::SHELL_TOL;
use super::source::{Joint, Source, has_tip, round_radius};
use crate::fault::Result;
use nuocad_kernel_geom::js::hypot;
use nuocad_kernel_geom::shell_samples::Side;
use nuocad_kernel_geom::vec3::{along, cross, dot, sub, unit};
use nuocad_kernel_occt::Surface;

/// From how many crowded holes on a cavity is not made on its own: one fewer than OCCT was seen to trap on.
pub const CROWD: usize = 3;

/// The round holes with a flat bottom whose walls run into another wall, by the face round each. A cavity between three of
/// them OCCT never finds, and between four its offset traps on one body in four; between through holes or pockets it does.
pub fn crowded_holes(src: &Source, t: f64) -> Result<Vec<usize>> {
    // The faces beside each, in the order their edges are met.
    let mut next: Vec<Vec<usize>> = vec![Vec::new(); src.faces.len()];
    for Joint { faces: [a, b], .. } in &src.joints {
        for (k, m) in [(*a, *b), (*b, *a)] {
            if k != m && !next[k].contains(&m) {
                next[k].push(m);
            }
        }
    }
    // Per hole its bottom.
    let mut holes: Vec<Option<usize>> = vec![None; src.faces.len()];
    for k in &src.walls {
        if src.faces[*k].is_plane()? || round_radius(&src.faces[*k], Side::Outward)?.is_infinite() {
            continue;
        }
        for m in &next[*k] {
            if src.faces[*m].is_plane()? && next[*m].len() == 1 {
                holes[*k] = Some(*m);
                break;
            }
        }
    }
    if holes.iter().flatten().count() < CROWD {
        return Ok(Vec::new());
    }
    // What lies behind a hole's bottom does not count: the cavity goes round the hole.
    let level = |k: usize, m: usize| -> Result<bool> { Ok(src.faces[m].is_plane()? && dot(src.center_normal(k)?, src.center_normal(m)?).abs() > 1.0 - 1e-6) };
    let mut crowded = Vec::new();
    for [a, b] in src.meeting_walls(t, usize::MAX)? {
        for (k, m) in [(a, b), (b, a)] {
            if let Some(bottom) = holes[k]
                && !level(bottom, m)?
                && !crowded.contains(&k)
            {
                crowded.push(k);
            }
        }
    }
    Ok(crowded)
}

/// Two walls whose far sides only just touch: over the whole of the first (`whole`, as of a bore and the cylinder round
/// it), or else only somewhere, as along a line.
pub struct Touching {
    pub walls: [usize; 2],
    pub whole: bool,
}

pub fn walls_touch(src: &Source, t: f64, side: Side) -> Result<Option<Touching>> {
    let mut somewhere = None;
    for k in &src.walls {
        let mut touched = Vec::new();
        for x in src.samples(*k)? {
            let q = along(x.at, x.normal, side.sign() * t);
            touched.push(src.first_wall(|m| Ok(m != *k && (src.faces[m].point_distance(q)? - t).abs() < SHELL_TOL && dot(x.normal, src.normal(m, q)?) < 0.0))?);
        }
        let Some(other) = touched.iter().flatten().next().copied() else { continue };
        if touched.iter().all(|m| *m == Some(other)) {
            return Ok(Some(Touching { walls: [*k, other], whole: true }));
        }
        somewhere.get_or_insert([*k, other]);
    }
    Ok(somewhere.map(|walls| Touching { walls, whole: false }))
}

/// Whether a face is the pointed bottom of a hole, the body all round it: OCCT cannot offset it to either side, and takes
/// minutes to find out. A body's own point, as a solid cone's, it can.
pub fn is_drilled_tip(src: &Source, k: usize) -> Result<bool> {
    if !has_tip(&src.faces[k])? {
        return Ok(false);
    }
    // Seen from the body's side, such a face rises from its tangent plane, and a body's own point falls away from it.
    let [p, others @ ..] = src.samples(k)? else { return Ok(false) };
    Ok(others.iter().map(|q| dot(sub(q.at, p.at), p.normal)).sum::<f64>() > 0.0)
}

/// A cone and a flat face beside it, along its axis, whose walls of `t` into the body would pinch the cavity off: at an end
/// the cone's far side is nearer to its axis than the flat face's, as at the waist of a part turned by less than a full
/// turn. OCCT's offset does not come back from many of these (14 minutes and more).
pub fn pinched_cone(src: &Source, t: f64) -> Result<Option<[usize; 2]>> {
    for k in src.walls.iter().copied() {
        let face = &src.faces[k];
        if face.surface()? != Surface::Cone {
            continue;
        }
        // Its axis, from the normals round it at one height, which meet on it.
        let at = [face.face_point(0.1, 0.5)?, face.face_point(0.5, 0.5)?, face.face_point(0.9, 0.5)?];
        let [n0, n1, n2] = [src.normal(k, at[0])?, src.normal(k, at[1])?, src.normal(k, at[2])?];
        let turn = sub(n1, n0);
        let origin = along(at[0], n0, -dot(sub(at[1], at[0]), turn) / dot(turn, turn));
        let direction = unit(cross(turn, sub(n2, n0)));
        let (mut least, mut flat) = (f64::INFINITY, Vec::new());
        for Joint { edge, faces: [a, b] } in &src.joints {
            if a == b || (*a != k && *b != k) {
                continue;
            }
            let (m, p) = (if *a == k { *b } else { *a }, edge.middle()?);
            let next = src.normal(m, p)?;
            if src.faces[m].is_plane()? && dot(next, direction).abs() < 1e-6 {
                flat.push((m, p, next));
                continue;
            }
            // How far from the axis the far side ends, where it meets its neighbour's.
            let own = src.normal(k, p)?;
            let s = -t / (1.0 + dot(own, next));
            let v = sub(along(along(p, own, s), next, s), origin);
            least = least.min(hypot(&along(v, direction, -dot(v, direction))));
        }
        if let Some((m, ..)) = flat.iter().find(|(_, p, next)| t + dot(sub(origin, *p), *next) > least) {
            return Ok(Some([k, *m]));
        }
    }
    Ok(None)
}
