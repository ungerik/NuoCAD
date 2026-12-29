//! A face's holes and bounds taken away. Translated from `untrim` of src/kernel/replicad.ts.

use super::cut::pick_tolerance;
use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points, traces_of};
use super::{ByPart, Op, Source, json_points};
use crate::fault::{Explain, Result};
use crate::parts::{edges_of, point_text, size_of, solid_count};
use nuocad_kernel_api::{EdgePick, NamedPoint};
use nuocad_kernel_occt::{Kind, Outline, Shape, Surface, Working, repaired_face};

pub fn untrim(source: Source, face: usize, holes: &EdgePick, outer: bool, in_place: bool) -> Result<Named> {
    let picked = match holes {
        EdgePick::All(_) => "all".into(),
        EdgePick::At(points) => json_points(points),
    };
    let summary = format!("face {face}, holes {picked}{}{}", if outer { ", outer" } else { "" }, if in_place { ", in place" } else { "" });
    untrimmed(source, face, holes, outer, in_place, Op { name: "untrim", input: &summary }).explain("untrim", || summary.clone())
}

fn untrimmed(source: Source, face: usize, holes: &EdgePick, outer: bool, in_place: bool, op: Op) -> Result<Named> {
    if in_place && solid_count(source.shape)? > 0 {
        return Err(op.refused("a solid's face is copied out: in place untrims a surface body's face"));
    }
    // Repairing the face adds curves to the edges it keeps where they lack them, as those of a placed body do.
    let mut working = Working::of(source.shape)?;
    let own = working.shape()?;
    let source = Source { shape: &own, ..source };
    let mut all = source.shape.explore(Kind::Face)?;
    let picked = all.get(face).ok_or_else(|| op.refused(format!("the body has no face {face} (it has {})", all.len())))?;
    let f = picked.forward()?;
    let outline = f.outer_wire()?;
    let inner: Vec<Shape> = f.explore(Kind::Wire)?.into_iter().filter(|w| !w.is_same(&outline)).collect();
    let tol = pick_tolerance(size_of(source.shape)?);
    let mut removed = vec![matches!(holes, EdgePick::All(_)); inner.len()];
    if let EdgePick::At(points) = holes {
        for &p in points {
            let mut found = None;
            for (k, w) in inner.iter().enumerate() {
                if w.point_distance(p)? < tol {
                    found = Some(k);
                    break;
                }
            }
            removed[found.ok_or_else(|| op.refused(format!("{} lies on no hole of the face", point_text(p))))?] = true;
        }
    }
    if !outer && !removed.contains(&true) {
        return Err(op.refused("nothing to untrim: the face has no holes (pick holes to remove or restore the outer boundary)"));
    }
    let left: Vec<&Shape> = inner.iter().zip(&removed).filter(|(_, gone)| !**gone).map(|(w, _)| w).collect();
    let bounds = if !outer {
        Outline::Wire(&outline)
    } else if matches!(f.surface()?, Surface::Spline | Surface::Bezier) {
        // Upstream: a free-form surface's own bounds, an analytic surface's span of the face.
        Outline::Box(f.surface_bounds()?.0)
    } else {
        Outline::Box(f.range()?)
    };
    let mut made = op.or_not_built(repaired_face(&f, bounds, &left), "OCCT could not build the untrimmed face")?;
    if picked.is_reversed()? {
        made = made.reversed()?;
    }
    let mut traces = traces_of(source)?;
    let role = traces.role(face, face);
    let mut known = ByPart::new();
    edges_of(source.shape)?.into_iter().for_each(|e| known.add(e, ()));
    for e in made.explore(Kind::Edge)? {
        if known.get(&e).is_none() {
            traces.edges.push(NamedPoint { at: e.middle()?, role: format!("untrim:{role}") });
        }
    }
    let placed = Placed { at: face_points(&made)?, role };
    // The face alone has edges of its own, by a copy; in place it keeps those it shares with its neighbours.
    let (out, faces) = if in_place {
        let mut faces = Vec::new();
        for (k, g) in all.iter().enumerate() {
            faces.push(if k == face { placed.clone() } else { Placed { at: face_points(g)?, role: traces.role(k, k) } });
        }
        all[face] = made;
        (working.restored(&shell_of(&all)?)?, faces)
    } else {
        (shell_of(&[made])?.copied()?, vec![placed])
    };
    let topology = carried_topology(&out, &faces, &traces.edges, tol)?;
    Ok((out, topology))
}
