//! Faces put together and taken apart. Translated from `stitch`, `unstitch`, `reverseFaces`, `shellOf`, `closedShellsSolid`,
//! `sheetOf` and `sewnSeams` of src/kernel/replicad.ts.

use super::topology::{Placed, carried_topology, face_points, made_role, open_middles, traces_of};
use super::{Groups, Op, Source, distinct, faces_text, picked_faces};
use crate::fault::{Explain, Result};
use crate::parts::{Places, free_edges, open_edge_count, size_of, solid_count, together};
use crate::{MODELLING_RANGE_MM, trace};
use nuocad_kernel_api::{FacePick, Topology};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_occt::{Kind, Shape, Shapes, compound, sewn, shell, solid_of_shell};

/// Faces put together as they lie: those joined through edges they share one shell, several shells a compound. The faces
/// keep their own direction and edges: nothing is sewn.
pub fn shell_of(faces: &[Shape]) -> Result<Shape> {
    let mut groups = Groups::new(faces.len());
    let (mut seen, mut holder, mut places) = (Shapes::new(), Vec::new(), Places::default());
    for (k, face) in faces.iter().enumerate() {
        for edge in face.explore(Kind::Edge)? {
            if let Some(at) = places.find(&seen, &edge) {
                groups.join(k, holder[at]);
            } else {
                places.add(&edge, seen.len());
                seen.push(edge);
                holder.push(k);
            }
        }
    }
    let of = groups.roots();
    let shells =
        distinct(&of).into_iter().map(|root| Ok(shell(faces.iter().zip(&of).filter(|(_, r)| **r == root).map(|(f, _)| f))?)).collect::<Result<Vec<_>>>()?;
    if let [one] = &shells[..] { Ok(one.clone()) } else { Ok(compound(&shells)?) }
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
        return Err(Op { name: "stitch", input: "stitch" }.not_built("the result holds no face"));
    }
    together(&pieces)
}

/// Sewn faces as a surface body: one shell as it is, several a compound of shells.
pub fn sheet_of(sewn: &Shape) -> Result<Shape> {
    let mut pieces = sewn.explore(Kind::Shell)?;
    // A face that sewing left on its own comes back loose, outside every shell: it stays, a sheet of its own.
    let loose = sewn.explore_outside(Kind::Face, Kind::Shell)?;
    if pieces.is_empty() {
        return shell_of(&loose);
    }
    for face in loose {
        pieces.push(shell_of(&[face])?);
    }
    together(&pieces)
}

/// How many edges of a stitch's result a face of one part shares with a face of another.
fn sewn_seams(sewn: &Shape, parts: &[Vec<Placed>]) -> Result<usize> {
    let made: Vec<Placed> = parts.iter().enumerate().flat_map(|(k, faces)| faces.iter().map(move |f| Placed { at: f.at, role: k.to_string() })).collect();
    let (mut seen, mut of, mut places) = (Shapes::new(), Vec::<Vec<Option<&str>>>::new(), Places::default());
    for face in sewn.explore(Kind::Face)? {
        let part = made_role(&made, face_points(&face)?);
        for edge in face.explore(Kind::Edge)? {
            let at = places.find(&seen, &edge).unwrap_or_else(|| {
                places.add(&edge, seen.len());
                seen.push(edge);
                of.push(Vec::new());
                seen.len() - 1
            });
            if !of[at].contains(&part) {
                of[at].push(part);
            }
        }
    }
    Ok(of.iter().filter(|parts| parts.len() > 1).count())
}

pub struct Stitched {
    pub shape: Shape,
    pub topology: Topology,
    pub open: usize,
    pub seams: Option<usize>,
}

pub fn stitch(parts: &[Source], tolerance: f64, stays_surface: bool, count_seams: bool) -> Result<Stitched> {
    let summary = format!("{} bodies, tolerance {}", parts.len(), number(tolerance));
    let op = Op { name: "stitch", input: &summary };
    if parts.is_empty() {
        return Err(op.refused("nothing to stitch"));
    }
    if !(tolerance.is_finite() && (0.0..=MODELLING_RANGE_MM).contains(&tolerance)) {
        return Err(op.refused("the tolerance must be a finite length of 0 or more"));
    }
    let sew = || -> Result<_> {
        let mut size = f64::NEG_INFINITY;
        for p in parts {
            size = size.max(size_of(p.shape)?);
        }
        // Upstream: a tolerance that is not positive is the bodies' working tolerance.
        let tol = if tolerance > 0.0 { tolerance } else { size * 1e-6 + 1e-6 };
        let traces = parts.iter().map(|p| traces_of(*p)).collect::<Result<Vec<_>>>()?;
        let sewn = trace::stage("sew", || sewn(&parts.iter().map(|p| p.shape).collect::<Vec<_>>(), tol))?;
        let mut out = closed_shells_solid(&sewn)?;
        if stays_surface && solid_count(&out)? > 0 {
            // The solid's shells without the solid, facing out as the solid's do.
            out = sheet_of(&out)?;
        }
        Ok((tol, traces, out))
    };
    let (tol, traces, shape) = sew().explain("stitch", || summary.clone())?;
    let names = || -> Result<Stitched> {
        let (faces, edges): (Vec<_>, Vec<_>) = traces.into_iter().map(|t| (t.faces, t.edges)).unzip();
        let topology = carried_topology(&shape, &faces.concat(), &edges.concat(), (tol * 2.0).max(1e-5))?;
        let seams = if count_seams { Some(sewn_seams(&shape, &faces)?) } else { None };
        Ok(Stitched { open: open_edge_count(&shape)?, topology, seams, shape: shape.clone() })
    };
    names().explain("stitch", || format!("topology of the {summary} result"))
}

/// A body and its named parts.
pub type Named = (Shape, Topology);

pub fn unstitch(source: Source, faces: &FacePick) -> Result<(Named, Option<Named>)> {
    let summary = faces_text(faces);
    let op = Op { name: "unstitch", input: &summary };
    let apart = || -> Result<_> {
        let all = source.shape.explore(Kind::Face)?;
        if all.len() < 2 {
            return Err(op.refused("the body has one face: nothing to unstitch"));
        }
        let chosen = picked_faces(all.len(), faces, op)?;
        let traces = traces_of(source)?;
        if traces.faces.len() < all.len() {
            return Err(op.refused("two parts of the body share a face, and a face on two surfaces has no one name: separate the parts first"));
        }
        // Only an edge that is open in the body already keeps its name. One that this opens is named `open:<face>` on each
        // side, so that no name is on both bodies: a pick of an edge of the rest would land on the body that was taken out.
        let open = open_middles(source.shape)?;
        let carried: Vec<_> = traces.edges.iter().filter(|e| !open.at(e.at).is_empty()).cloned().collect();
        let of = |list: &[usize]| list.iter().map(|k| traces.faces[*k].clone()).collect::<Vec<_>>();
        // A copy of each face, so that the sheets share no edge: each has an open boundary of its own.
        let sheets = chosen.iter().map(|k| shell_of(&[all[*k].copied()?])).collect::<Result<Vec<_>>>()?;
        let taken = together(&sheets)?;
        let names = carried_topology(&taken, &of(&chosen), &carried, 1e-6)?;
        let left: Vec<usize> = (0..all.len()).filter(|k| !chosen.contains(k)).collect();
        if left.is_empty() {
            return Ok(((taken, names), None));
        }
        let rest = shell_of(&left.iter().map(|k| all[*k].clone()).collect::<Vec<_>>())?;
        let rest_names = carried_topology(&rest, &of(&left), &carried, 1e-6)?;
        Ok(((taken, names), Some((rest, rest_names))))
    };
    apart().explain("unstitch", || summary.clone())
}

pub fn reverse_faces(source: Source, faces: &FacePick) -> Result<Named> {
    let summary = faces_text(faces);
    let op = Op { name: "reverseFaces", input: &summary };
    let turned = || -> Result<Named> {
        if solid_count(source.shape)? > 0 {
            return Err(op.refused("a solid's faces face out: unstitch it into surfaces first"));
        }
        let mut all = source.shape.explore(Kind::Face)?;
        for k in picked_faces(all.len(), faces, op)? {
            all[k] = all[k].reversed()?;
        }
        let shape = shell_of(&all)?;
        let traces = traces_of(source)?;
        let topology = carried_topology(&shape, &traces.faces, &traces.edges, 1e-6)?;
        Ok((shape, topology))
    };
    turned().explain("reverseFaces", || summary.clone())
}
