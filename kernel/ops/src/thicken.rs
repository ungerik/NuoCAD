//! A surface body grown into a solid. Translated from src/kernel/replicad.ts: `thicken`, `overlapError`, `selfCrossError`,
//! `wallBetween`, `thickShell`, `hollowSolid`, `thickTopology` and `numberRepeats`.

use crate::boolean::{UNRESOLVED, merged};
use crate::collapse::{Verb, collapses};
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::measure::volume_of;
use crate::names::{Named, face};
use crate::offset::{edges_by_owner, offset_shell};
use crate::parts::{Places, faces_of, free_edges, open_edge_count, solid_count, together};
use crate::skins::{Placed, face_points, made_at, nearest, role_at};
use crate::{MIN_LENGTH_MM, MODELLING_RANGE_MM, inferred, trace};
use nuocad_kernel_api::{FaceOrigin, History, Topology, Vec3};
use nuocad_kernel_geom::js::{number, significant, sort_by, to_precision};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::{by_place, dist};
use nuocad_kernel_occt::{BooleanKind, Code, Kind, Shape, Shapes, Working, face_in_plane, general_fuse, hollow_solid, line, ruled, sewn, solid_of_shell, wire};
use std::collections::HashMap;
use std::slice::from_ref;

/// How exactly a skin is offset, and how near its walls must meet it to be sewn to it.
const OFFSET_TOL: f64 = 1e-7;
const SEW_TOL: f64 = 1e-6;

pub fn thicken(shape: &Shape, names: &Topology, thickness: f64, symmetric: bool) -> Result<((Shape, Topology), History)> {
    let summary = format!("thickness {}{}", number(thickness), if symmetric { ", symmetric" } else { "" });
    if !(thickness.is_finite() && thickness.abs() >= MIN_LENGTH_MM && thickness.abs() <= MODELLING_RANGE_MM) {
        let detail = format!("the thickness must be finite, at least {} mm either way and within ±{} mm", number(MIN_LENGTH_MM), number(MODELLING_RANGE_MM));
        return Err(refused("thicken", detail, summary));
    }
    let fails = |detail: String| not_built("thicken", detail, &summary);
    let made = || -> Result<((Shape, Topology), History)> {
        if open_edge_count(shape)? == 0 && solid_count(shape)? > 0 {
            return Err(refused("thicken", "the body is a solid: Thicken makes a solid of a surface body", &summary));
        }
        if let Some(why) = collapses(shape, thickness, symmetric, &names.faces, Verb::Thickening)? {
            return Err(fails(why));
        }
        // The walls are made from the surface's own edges, and OCCT writes into those.
        let mut working = Working::of(shape)?;
        let shape = working.shape()?;
        let faces = faces_of(&shape)?;
        let source = Source { names, places: Places::of(&faces), faces };
        // Each shell on its own (a profile's outer loop and its hole are two): each closes into a solid of its own.
        let (mut solids, mut placed) = (Shapes::new(), Vec::new());
        for shell in shape.explore(Kind::Shell)? {
            solids.push(thick_shell(&shell, thickness, symmetric, &source, &mut placed)?);
        }
        for solid in &solids {
            if let Some(why) = crosses_itself(solid)? {
                return Err(fails(why));
            }
        }
        if let Some(why) = overlap(&solids)? {
            return Err(fails(why));
        }
        let out = working.restored(&together(&solids)?)?;
        trace::built(&out);
        let (open, volume) = (open_edge_count(&out)?, volume_of(&out)?.0);
        if !trace::check("the thickened body closes", open == 0 && volume > 0.0) {
            return Err(fails(format!(
                "the thickened body does not close ({open} open edges, volume {} mm³): its offset faces meet or cross each other; thicken by less",
                to_precision(volume, 6)
            )));
        }
        let (topology, origins) =
            trace::stage("name the parts", || topology(&out, &placed)).explain("thicken", || format!("topology of the {summary} result"))?;
        Ok(((out, topology), inferred(origins)))
    };
    made().explain("thicken", || summary.clone())
}

/// The surface that is thickened.
struct Source<'a> {
    names: &'a Topology,
    faces: Shapes,
    places: Places,
}

impl Source<'_> {
    fn edge_role(&self, e: &Shape) -> Result<String> {
        let at = e.middle()?;
        Ok(nearest(&self.names.edges, |x| dist(x.midpoint, at)).filter(|(_, d)| *d < 1e-4).map_or("edge", |(x, _)| x.role.as_str()).to_owned())
    }
}

/// A face or an open edge of the skin that is offset, and what of the surface it is.
struct Part {
    shape: Shape,
    role: String,
    from: Option<u32>,
}

/// One shell made a solid: the shell (or, symmetric, its offset by half the thickness back), its offset by the thickness,
/// and a wall from each open edge to that edge's offset, sewn and closed. Each face is noted in `made` with its name, by
/// which it is found again: sewing keeps faces.
fn thick_shell(shell: &Shape, thickness: f64, symmetric: bool, source: &Source, made: &mut Vec<Placed>) -> Result<Shape> {
    let given = format!("thickness {}", number(thickness));
    let lost = |role: &str, given: &str| not_built("thicken", format!("the offset lost open edge {role}"), given);
    let mut base = shell.clone();
    let (mut faces, mut edges) = (Vec::new(), Vec::new());
    for f in shell.explore(Kind::Face)? {
        let role = role_at(&source.names.faces, f.center()?).unwrap_or("face").to_owned();
        let from = source.places.find(&source.faces, &f).map(|k| k as u32);
        faces.push(Part { shape: f, role, from });
    }
    for e in free_edges(shell)? {
        edges.push(Part { role: source.edge_role(&e)?, shape: e, from: None });
    }
    if symmetric {
        let mut back = offset_shell(shell, -thickness / 2.0, OFFSET_TOL, "thicken")?;
        base = back.shape()?;
        let mut moved = Vec::new();
        for Part { shape, role, from } in faces {
            moved.extend(back.images(&shape, Kind::Face)?.into_iter().map(|shape| Part { shape, role: role.clone(), from }));
        }
        faces = moved;
        for e in &mut edges {
            let image = back.images(&e.shape, Kind::Edge)?.into_iter().next();
            e.shape = image.ok_or_else(|| lost(&e.role, &format!("{given}, symmetric")))?;
        }
    }
    let mut offset = offset_shell(&base, thickness, OFFSET_TOL, "thicken")?;
    // The skin on the side the normals point to keeps the face's name: the offset when it runs along them.
    let name = |role: &str, is_front: bool| if is_front { role.to_owned() } else { format!("opposite:{role}") };
    for Part { shape, role, from } in &faces {
        made.push(Placed { at: face_points(shape)?, role: name(role, thickness < 0.0), from: *from });
        for f in offset.images(shape, Kind::Face)? {
            made.push(Placed { at: face_points(&f)?, role: name(role, thickness > 0.0), from: *from });
        }
    }
    let skin = offset.shape()?;
    if edges.is_empty() {
        return between_skins(&base, &skin, &given);
    }
    let mut pieces = vec![base, skin];
    for Part { shape, role, .. } in &edges {
        let image = offset.images(shape, Kind::Edge)?.into_iter().next().ok_or_else(|| lost(role, &given))?;
        let wall = wall_between(shape, &image)?;
        for f in wall.explore(Kind::Face)? {
            made.push(Placed { at: face_points(&f)?, role: format!("wall:{role}"), from: None });
        }
        pieces.push(wall);
    }
    let closed = trace::stage("sew", || sewn(&pieces.iter().collect::<Vec<_>>(), SEW_TOL))?;
    if !closed.is_shell() {
        return Err(not_built("thicken", "the skins and walls did not sew into one closed shell (the offset faces meet or cross?)", given));
    }
    // Sewing leaves the shell facing either way.
    Ok(solid_of_shell(&closed)?)
}

/// The solid between two closed skins, one inside the other.
fn between_skins(a: &Shape, b: &Shape, given: &str) -> Result<Shape> {
    let outward = |skin: &Shape| -> Result<(Shape, f64)> {
        let [shell] = &skin.explore(Kind::Shell)?[..] else {
            return Err(not_built("thicken", "the offset skin did not come out as one closed shell (its faces meet or cross?)", given));
        };
        let solid = solid_of_shell(shell)?;
        let shell = solid.explore(Kind::Shell)?.into_iter().next().ok_or_else(|| Fault::Plain("a solid has no shell".into()))?;
        Ok((shell, volume_of(&solid)?.0))
    };
    let (a, b) = (outward(a)?, outward(b)?);
    let (outer, inner) = if b.1 > a.1 { (b, a) } else { (a, b) };
    Ok(hollow_solid(&outer.0, &inner.0)?)
}

/// The wall from an open edge to its offset. A plane where the two lie in one, as every wall of an extruded sheet does: a
/// free-form wall would send the body's measures to the slow adaptive integration, seconds for a circle's wall. Else
/// straight lines between them.
fn wall_between(edge: &Shape, image: &Shape) -> Result<Shape> {
    match flat_wall(edge, image) {
        Ok(Some(wall)) => Ok(wall),
        Err(e) if e.is_final() => Err(e),
        _ => Ok(ruled(edge, image)?),
    }
}

fn flat_wall(a: &Shape, b: &Shape) -> Result<Option<Shape>> {
    Ok(match (a.curve()?.closed, b.curve()?.closed) {
        (true, true) => {
            // They bound a ring: the longer is its outline, the other its hole.
            let (outer, inner) = if a.length()? >= b.length()? { (a, b) } else { (b, a) };
            Some(face_in_plane(&wire(from_ref(outer))?, Some(&wire(from_ref(inner))?))?)
        }
        (false, false) => {
            // Each end joined to the offset's end nearest it.
            let ([p0, p1], [q0, q1]): ([Vec3; 2], [Vec3; 2]) = (a.ends()?, b.ends()?);
            let (qa, qb) = if dist(p0, q0) + dist(p1, q1) <= dist(p0, q1) + dist(p1, q0) { (q0, q1) } else { (q1, q0) };
            Some(face_in_plane(&wire(&[a.clone(), line(p1, qb)?, b.clone(), line(qa, p0)?])?, None)?)
        }
        _ => None,
    })
}

/// Why a thickened solid cuts through itself, or none. Two walls of one open chain grown into each other (a hooked line
/// thickened toward its hook) sew into a closed shell whose faces cross, and its volume counts the shared part twice. OCCT
/// splits a face only where another crosses it: faces that just share an edge stay whole.
fn crosses_itself(solid: &Shape) -> Result<Option<String>> {
    let faces = solid.explore(Kind::Face)?;
    let fused = trace::stage("check", || general_fuse(&faces.iter().collect::<Vec<_>>())).map_err(|e| match e.code {
        Code::NotBuilt => not_built("thicken", "the check that the thickened walls do not cross each other failed", "general fuse of its faces"),
        _ => e.into(),
    })?;
    let after = fused.explore(Kind::Face)?.len();
    if trace::check("the thickened walls do not cross", after <= faces.len()) {
        return Ok(None);
    }
    Ok(Some(format!(
        "the thickened walls run into each other ({} more faces where they cross or touch): a wall grows into another part of the same surface; thicken by less, or the other way",
        after - faces.len()
    )))
}

/// Why the solids made of a surface's shells cannot be one body, or none: two of them overlap (a profile's outer wall
/// thickened inward into the wall of its hole), and together they would count the shared material twice.
fn overlap(solids: &[Shape]) -> Result<Option<String>> {
    // Boxes first: shells far apart (a rib pattern's) need no boolean.
    let boxes = solids.iter().map(Shape::bounds).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    let apart = |a: &[Vec3; 2], b: &[Vec3; 2]| (0..3).any(|k| a[1][k] < b[0][k] - EPS || b[1][k] < a[0][k] - EPS);
    for i in 0..solids.len() {
        for j in i + 1..solids.len() {
            if apart(&boxes[i], &boxes[j]) {
                continue;
            }
            let invalid = || not_built("thicken", UNRESOLVED, format!("shells {} and {}", i + 1, j + 1));
            let shared = volume_of(&merged(BooleanKind::Common, &solids[i], &solids[j], invalid)?)?.0;
            if shared > EPS {
                return Ok(Some(format!(
                    "the thickened walls of the surface's shells {} and {} overlap by {} mm³ (a profile's outline and its hole grown into each other); thicken by less, or the other way",
                    i + 1,
                    j + 1,
                    number(significant(shared, 6))
                )));
            }
        }
    }
    Ok(None)
}

/// Parts that share a name numbered `#2`, `#3`… after the first, by where they lie.
fn number_repeats<T: Named>(items: &mut [T]) {
    let mut groups: Vec<Vec<usize>> = Vec::new();
    let mut group_of: HashMap<&str, usize> = HashMap::new();
    for (k, item) in items.iter().enumerate() {
        let g = *group_of.entry(item.role()).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[g].push(k);
    }
    for mut group in groups {
        sort_by(&mut group, |a, b| by_place(&items[*a].place(), &items[*b].place()));
        for (n, k) in group.into_iter().enumerate().skip(1) {
            let role = format!("{}#{}", items[k].role(), n + 1);
            items[k].number(role);
        }
    }
}

/// The names of a thickened body: each face by the one noted at its place, edges by the two faces that share them, corners
/// by the faces that meet there. With them, which face of the surface each one comes from.
fn topology(shape: &Shape, made: &[Placed]) -> Result<(Topology, Vec<FaceOrigin>)> {
    let (mut faces, mut origins) = (Vec::new(), Vec::new());
    for (k, f) in faces_of(shape)?.iter().enumerate() {
        let at = face_points(f)?;
        let known = made_at(made, at);
        if let Some(from) = known.and_then(|m| m.from) {
            origins.push(FaceOrigin { face: k as u32, input: 0, from });
        }
        let role = known.map_or_else(|| format!("face:{k}"), |m| m.role.clone());
        faces.push(face(k, role, at.center, f.normal()?));
    }
    number_repeats(&mut faces);
    // A closed body has no open edge: an edge of one face is that face's seam.
    let name = |k: usize, owners: &[&str], _: Vec3| match owners {
        [a, b] => format!("{a}|{b}"),
        [a] => format!("seam:{a}"),
        _ => format!("edge:{k}"),
    };
    Ok((edges_by_owner(shape, faces, name, number_repeats)?, origins))
}
