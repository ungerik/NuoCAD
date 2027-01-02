//! Faces of a finished body moved, split or taken away, and bodies resized and repaired.

use crate::body::Body;
use crate::boolean::{Operand, boolean};
use crate::extended::{centre_of, extended_face, reach_past};
use crate::fault::{Explain, Result, missing, not_built, refused};
use crate::inspection::{picked, sample_normals};
use crate::names::{faces_named, named_topology, topology_by_roles, unnumbered};
use crate::parts::{Places, edges_of, faces_of, free_edges, inside_point, normal_near, size_of, solid_count, together};
use crate::sheets::fill::planar_fill;
use crate::sheets::join::{closed_shells_solid, shell_of};
use crate::sheets::split::{With, tool_shape};
use crate::sheets::topology::{Placed, carried_topology, face_points, traces_of};
use crate::sheets::{Op, Source};
use crate::trace;
use crate::wires::space_edge;
use nuocad_kernel_api::*;
use nuocad_kernel_geom::js::number;
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, length, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Filling, Kind, Rooms, Shape, Shapes, Splitter, Surface, crossing, plane_face, prism, revolved, sewn, wire};
use std::collections::BTreeSet;

/// A shape with the names of its parts, and where its faces came from.
pub type Edited = ((Shape, Topology), Vec<FaceOrigin>);

pub fn scaled(shape: &Shape, about: Vec3, factors: Vec3) -> Result<Shape> {
    let summary = || format!("by {}", factors.map(number).join(" × "));
    if !factors.iter().all(|f| f.is_finite() && *f > 0.0) {
        return Err(refused("scale", "every factor must be above 0", summary()));
    }
    let made = || -> Result<Shape> {
        let out = trace::stage("scale", || shape.scaled(about, factors))?;
        if !out.is_valid()? {
            return Err(not_built("scale", "the scaled body is not sound", summary()));
        }
        Ok(out)
    };
    made().explain("scale", summary)
}

/// Each face of what was made under the name of the face it came from, `face:<k>` for one that came from none.
fn carried(shape: &Shape, topology: &Topology, origins: &[FaceOrigin]) -> Result<Topology> {
    let role = |k: usize, _: &Shape| {
        let from = origins.iter().find(|o| o.face as usize == k).and_then(|o| topology.faces.iter().find(|f| f.index == o.from));
        Ok(from.map_or_else(|| format!("face:{k}"), |f| f.role.clone()))
    };
    named_topology(shape, faces_named(shape, role)?)
}

fn origins_of(after: &[Shape], images: impl IntoIterator<Item = (usize, Shapes)>) -> Vec<FaceOrigin> {
    let places = Places::of(after);
    let mut out = Vec::new();
    for (from, now) in images {
        for face in now {
            if let Some(at) = places.find(after, &face) {
                out.push(FaceOrigin { face: at as u32, input: 0, from: from as u32 });
            }
        }
    }
    out.sort_by_key(|o| (o.face, o.from));
    out
}

/// A solid without some of its faces: the ones round them grow until they close the gap.
pub fn remove_faces(shape: &Shape, topology: &Topology, pick: &[u32]) -> Result<Edited> {
    const OP: &str = "removeFaces";
    let summary = || format!("{} faces", pick.len());
    let made = || -> Result<Edited> {
        if solid_count(shape)? != 1 {
            return Err(refused(OP, "faces are taken away from one closed solid", summary()));
        }
        let faces = faces_of(shape)?;
        let gone = picked(OP, &faces, pick)?;
        if gone.is_empty() || gone.len() == faces.len() {
            return Err(refused(OP, "pick some of the body's faces, not none and not all", summary()));
        }
        const OPEN: &str =
            "the faces round the picked ones do not close the gap: pick every face of the feature, and every round of a chain that runs on smoothly";
        let parts: Vec<&Shape> = faces.iter().collect();
        let told = |e: nuocad_kernel_occt::Error| {
            let fault = crate::fault::Fault::from(e);
            if fault.is_final() { fault } else { not_built(OP, OPEN, summary()) }
        };
        let (out, now) = trace::stage("close the gap", || shape.without_faces(&gone, &parts)).map_err(told)?;
        let after = faces_of(&out)?;
        // OCCT leaves a feature that it can't take away in place, with a warning.
        let places = Places::of(&after);
        let left = pick.iter().any(|k| now[*k as usize].iter().any(|f| places.find(&after, f).is_some()));
        if !trace::check("every picked face is gone", !left) || !trace::check("one sound solid is left", solid_count(&out)? == 1 && out.is_valid()?) {
            return Err(not_built(OP, OPEN, summary()));
        }
        let out = out.explore(Kind::Solid)?.remove(0);
        let after = faces_of(&out)?;
        let origins = origins_of(&after, now.into_iter().enumerate());
        let names = carried(&out, topology, &origins)?;
        Ok(((out, names), origins))
    };
    made().explain(OP, summary)
}

/// Faces that run into one another with less than this between their normals (radians) are one smooth surface to the eye.
const SMOOTH: f64 = 1e-3;

/// Faces of a solid moved, one after another: each finds itself by its name in what the one before it made.
pub fn move_faces(body: &Body, topology: &Topology, pick: &[u32], by: &FaceMove) -> Result<Edited> {
    const OP: &str = "moveFaces";
    let what = match by {
        FaceMove::Offset { distance } => format!("offset by {}", number(*distance)),
        FaceMove::Motion { .. } => "moved".into(),
        FaceMove::Onto { .. } => "onto a plane".into(),
    };
    let summary = || format!("{} faces {what}", pick.len());
    let made = || -> Result<Edited> {
        if solid_count(&body.shape)? != 1 {
            return Err(refused(OP, "faces are moved on one closed solid", summary()));
        }
        match by {
            FaceMove::Offset { distance } if !(distance.is_finite() && distance.abs() >= crate::MIN_LENGTH_MM) => {
                return Err(refused(OP, "the distance must not be zero", summary()));
            }
            FaceMove::Motion { matrix } if matrix.len() != 12 => return Err(refused(OP, "a motion has three rows of four numbers", summary())),
            FaceMove::Onto { plane } if !(length(plane.normal) > 1e-9) => return Err(refused(OP, "the plane's normal must not be zero", summary())),
            _ => {}
        }
        let roles: Vec<String> = pick
            .iter()
            .map(|k| {
                topology.faces.iter().find(|f| f.index == *k).map(|f| f.role.clone()).ok_or_else(|| missing(OP, format!("the body has no face {k}"), summary()))
            })
            .collect::<Result<_>>()?;
        if roles.is_empty() {
            return Err(refused(OP, "no face to move", summary()));
        }
        let (mut now, mut names) = (Body::of(body.shape.clone()), topology.clone());
        for role in &roles {
            let at = names.faces.iter().find(|f| f.role == *role).map(|f| f.index as usize);
            let at = at.ok_or_else(|| not_built(OP, format!("\u{ab}{role}\u{bb} is gone once the faces before it were moved"), summary()))?;
            (now, names) = one_moved(&now, &names, at, role, by)?;
        }
        // By name: a face keeps the one it had through every step.
        let mut origins = Vec::new();
        for f in &names.faces {
            let own = f.of.as_deref().unwrap_or(&f.role);
            let from = topology.faces.iter().find(|x| x.role == f.role).or_else(|| topology.faces.iter().find(|x| x.role == own));
            if let Some(from) = from {
                origins.push(FaceOrigin { face: f.index, input: 0, from: from.index });
            }
        }
        origins.sort_by_key(|o| (o.face, o.from));
        Ok(((now.shape, names), origins))
    };
    made().explain(OP, summary)
}

/// The faces that share an edge with one, each with an edge they share.
fn neighbours(faces: &[Shape], of: usize) -> Result<Vec<(usize, Shape)>> {
    let own = faces[of].distinct(Kind::Edge)?;
    let places = Places::of(&own);
    let mut out = Vec::new();
    for (k, f) in faces.iter().enumerate() {
        if k == of {
            continue;
        }
        for e in f.distinct(Kind::Edge)? {
            if let Some(at) = places.find(&own, &e)
                && !e.is_degenerated()?
            {
                out.push((k, own[at].clone()));
                break;
            }
        }
    }
    Ok(out)
}

fn one_moved(body: &Body, topology: &Topology, at: usize, role: &str, by: &FaceMove) -> Result<(Body, Topology)> {
    const OP: &str = "moveFaces";
    let fail = |detail: String| not_built(OP, detail, format!("\u{ab}{role}\u{bb}"));
    let faces = faces_of(&body.shape)?;
    let face = &faces[at];
    let name_of = |k: usize| topology.faces.iter().find(|f| f.index as usize == k).map_or_else(|| format!("face:{k}"), |f| f.role.clone());
    let round = neighbours(&faces, at)?;
    for (k, edge) in &round {
        let p = edge.middle()?;
        let (a, b) = (normal_near(face, p)?, normal_near(&faces[*k], p)?);
        if dot(a, b) > SMOOTH.cos() {
            return Err(refused(
                OP,
                format!(
                    "\u{ab}{role}\u{bb} runs smoothly into \u{ab}{}\u{bb}, which cannot follow it: take the round away first, move the face, and round the edge again",
                    name_of(*k)
                ),
                format!("\u{ab}{role}\u{bb}"),
            ));
        }
    }
    let gone = || fail(format!("\u{ab}{role}\u{bb} has no surface left there: the distance is larger than its radius"));
    let unextended = |detail: &str| fail(detail.to_owned());
    let reach = reach_past(&body.shape, centre_of(face)?)?;
    let target = match by {
        FaceMove::Offset { distance } => extended_face(&face.offset_face(*distance)?.ok_or_else(gone)?, reach, unextended)?,
        FaceMove::Motion { matrix } => {
            let m: [f64; 12] = matrix[..].try_into().map_err(|_| fail("a motion has three rows of four numbers".into()))?;
            extended_face(&face.transformed(&m)?, reach, unextended)?
        }
        FaceMove::Onto { plane } => {
            if !face.is_plane()? {
                return Err(refused(OP, format!("\u{ab}{role}\u{bb} is not flat, and only a flat face is put onto a plane"), format!("\u{ab}{role}\u{bb}")));
            }
            plane_face(plane.origin, unit_or_zero(plane.normal), reach_past(&body.shape, plane.origin)?)?
        }
    };
    // A face slid along itself, a flat one in its plane or a cylinder along its axis, is where it was, however far it went.
    let past = dist(centre_of(face)?, centre_of(&target)?) + size_of(face)?;
    if same_surface(face, &extended_face(&target, past, unextended)?)? {
        return Ok((Body::of(body.shape.clone()), topology.clone()));
    }
    // The faces round it on their whole surfaces, where they can meet the face in its new place.
    let grown = round.iter().map(|(k, _)| extended_face(&faces[*k], reach, unextended)).collect::<Result<Vec<_>>>()?;
    // OCCT may lose a room that an edge of the face runs beside: then the face too goes in on its whole surface, and the
    // pieces that lie on it are its own.
    let mut found = None;
    for whole in [false, true] {
        let wide = if whole { extended_face(face, reach, unextended)? } else { face.clone() };
        let walls: Vec<&Shape> = [&wide, &target].into_iter().chain(&grown).collect();
        let rooms = trace::stage("find the rooms", || Rooms::between(&walls))?;
        let mut old = rooms.image(&wide)?;
        if whole {
            let mut own = Shapes::new();
            for piece in old {
                if face.point_distance(inside_point(&piece)?)? < 1e-6 {
                    own.push(piece);
                }
            }
            old = own;
        }
        let met = !old.is_empty();
        found = Some((rooms, old));
        if met {
            break;
        }
    }
    let (rooms, old) = found.expect("one way is tried at least");
    let mut owner: Vec<(Shape, String)> = Vec::new();
    for s in rooms.image(&target)? {
        owner.push((s, role.to_owned()));
    }
    let new = rooms.image(&target)?;
    for (wall, (k, _)) in grown.iter().zip(&round) {
        for s in rooms.image(wall)? {
            owner.push((s, name_of(*k)));
        }
    }
    let list: Vec<Shape> = owner.iter().map(|(s, _)| s.clone()).collect();
    let owners = Places::of(&list);
    let (old_at, new_at) = (Places::of(&old), Places::of(&new));
    // Which way the moved face looks: as the face did, its surface being the same one moved.
    let turned = match by {
        FaceMove::Onto { plane } => dot(plane.normal, normal_near(face, centre_of(face)?)?) < 0.0,
        _ => face.is_reversed()?,
    };
    // A room between the face's old place and its new one is added where it lies outside the body, and taken where inside. The
    // moved face looks out of what is added and into what is taken; any other room that touches both is none of the two: what a
    // hole and the same hole moved a little have in common.
    let (mut add, mut take, mut covered) = (Vec::new(), Vec::new(), BTreeSet::new());
    for room in rooms.shape()?.explore(Kind::Solid)? {
        let walls = faces_of(&room)?;
        let (mut touched, mut outside, mut between) = (Vec::new(), None, Vec::new());
        for f in &walls {
            let p = inside_point(f)?;
            if let Some(k) = old_at.find(&old, f) {
                touched.push(k);
                // Out of the room at the old face is into the body for a room outside it.
                outside = Some(dot(normal_near(f, p)?, normal_near(face, p)?) < 0.0);
            } else if new_at.find(&new, f).is_some() {
                let looks_out = dot(normal_near(f, p)?, normal_near(&target, p)?) * if turned { -1.0 } else { 1.0 } > 0.0;
                between.push(looks_out);
            }
        }
        let Some(outside) = outside else { continue };
        if between.is_empty() || between.iter().any(|out| *out != outside) {
            continue;
        }
        covered.extend(touched);
        let roles = walls.iter().map(|f| owners.find(&list, f).map_or_else(|| role.to_owned(), |k| owner[k].1.clone())).collect::<Vec<_>>();
        if outside { &mut add } else { &mut take }.push((Body::of(room), roles));
    }
    // A piece of the old face that lies on the new surface stays where it is.
    for (k, piece) in old.iter().enumerate() {
        if !covered.contains(&k) && target.point_distance(inside_point(piece)?)? < 1e-6 {
            covered.insert(k);
        }
    }
    if add.is_empty() && take.is_empty() {
        return Err(fail(format!("the faces round \u{ab}{role}\u{bb} do not reach its new place: they meet before it, or run past it")));
    }
    if covered.len() < old.len() {
        return Err(fail(format!("the faces round \u{ab}{role}\u{bb} meet before they reach its new place: move it less far")));
    }
    let solids = solid_count(&body.shape)?;
    let (mut now, mut names) = (Body::of(body.shape.clone()), topology.clone());
    for (operation, rooms) in [(BooleanOperation::Join, &add), (BooleanOperation::Cut, &take)] {
        if rooms.is_empty() {
            continue;
        }
        let own = crate::names::face_roles(&names, faces_of(&now.shape)?.len());
        let tools: Vec<Operand> = rooms.iter().map(|(body, roles)| Operand { body, roles }).collect();
        let made = boolean(operation, Operand { body: &now, roles: &own }, &tools)?;
        let made_body = made.body.ok_or_else(|| fail(format!("nothing is left of the body once \u{ab}{role}\u{bb} is moved that far")))?;
        (now, names) = (made_body, renumbered(made.topology));
    }
    // What is left of the body has the face in its new place, and nowhere else.
    let after = faces_of(&now.shape)?;
    for f in names.faces.iter().filter(|f| unnumbered(&f.role) == unnumbered(role)) {
        let p = inside_point(&after[f.index as usize])?;
        if target.point_distance(p)? > 1e-4 && face.point_distance(p)? < 1e-6 {
            return Err(fail(format!("a part of \u{ab}{role}\u{bb} would stay behind: a face beside it does not run on to its new place")));
        }
    }
    if solid_count(&now.shape)? != solids {
        return Err(fail(format!("the body falls into pieces when \u{ab}{role}\u{bb} is moved that far")));
    }
    Ok((now, names))
}

/// Whether all of `face` lies on `target`, a whole surface: a point inside it with its normal, its corners and the middles of
/// its edges. One point alone is on a surface that only crosses the face, too.
fn same_surface(face: &Shape, target: &Shape) -> Result<bool> {
    let inside = inside_point(face)?;
    if target.point_distance(inside)? >= 1e-6 || length(cross(normal_near(face, inside)?, normal_near(target, inside)?)) >= 1e-6 {
        return Ok(false);
    }
    for edge in face.distinct(Kind::Edge)? {
        if !edge.is_degenerated()? && target.point_distance(edge.middle()?)? >= 1e-6 {
            return Ok(false);
        }
    }
    for corner in face.distinct(Kind::Vertex)? {
        if target.point_distance(corner.point()?)? >= 1e-6 {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Without the notes of which faces of several bodies were merged: the rooms are no bodies of anyone's.
fn renumbered(mut t: Topology) -> Topology {
    for f in &mut t.faces {
        f.also = None;
        f.mixed = None;
    }
    t
}

/// Faces cut in pieces where tools cross them; the body keeps its shape, and each piece the name of its face, numbered.
pub fn split_faces(shape: &Shape, topology: &Topology, pick: &[u32], tools: &[With], laid: Option<&LaidCurves>) -> Result<Edited> {
    let input = format!("{} faces by {} tools", pick.len(), tools.len() + usize::from(laid.is_some()));
    let op = Op::new("splitFaces", &input);
    let made = || -> Result<Edited> {
        let faces = faces_of(shape)?;
        let chosen = picked("splitFaces", &faces, pick)?;
        if chosen.is_empty() || (tools.is_empty() && laid.is_none()) {
            return Err(refused("splitFaces", "pick a face to split and a tool to split it with", &input));
        }
        let mut cuts = Shapes::new();
        for (face, k) in chosen.iter().zip(pick) {
            let border = together(&edges_of(face)?)?;
            let before = cuts.len();
            let mut met = Shapes::new();
            for tool in tools {
                if let Some(all) = crossing(face, &tool_shape(*tool, shape, op)?, false)? {
                    met.extend(edges_of(&all)?);
                }
            }
            for piece in laid.iter().flat_map(|l| &l.pieces) {
                met.extend(face.with_wire_laid_on(&wire(&[space_edge(piece)?])?, laid.and_then(|l| l.along))?);
            }
            for e in met {
                // A cut along the face's own border parts nothing.
                if e.length()? > 1e-6 && border.point_distance(e.middle()?)? > 1e-5 {
                    cuts.push(e);
                }
            }
            if cuts.len() == before {
                let role = topology.faces.iter().find(|f| f.index == *k).map_or_else(|| format!("face:{k}"), |f| f.role.clone());
                return Err(refused("splitFaces", format!("the tool does not cross \u{ab}{role}\u{bb}"), &input));
            }
        }
        // Each cut is a tool of its own: those of one tool are not cut where they cross each other.
        let made = op.or_not_built(trace::stage("cut", || Splitter::new(&[shape], &cuts.iter().collect::<Vec<_>>(), 0.0)), "the cut could not be made")?;
        let result = made.shape()?;
        let out = if solid_count(shape)? > 0 { together(&result.explore(Kind::Solid)?)? } else { shell_of(&result.explore(Kind::Face)?)? };
        let after = faces_of(&out)?;
        let images = faces.iter().enumerate().map(|(k, f)| Ok((k, made.image(f)?))).collect::<Result<Vec<_>>>()?;
        let origins = origins_of(&after, images);
        for k in pick {
            if origins.iter().filter(|o| o.from == *k).count() < 2 {
                let role = topology.faces.iter().find(|f| f.index == *k).map_or_else(|| format!("face:{k}"), |f| f.role.clone());
                return Err(refused("splitFaces", format!("the cut ends inside \u{ab}{role}\u{bb}: it has to run from border to border, or round"), &input));
            }
        }
        if !trace::check("the body is as sound as it was", !shape.is_valid()? || out.is_valid()?) {
            return Err(not_built("splitFaces", "the body came out faulty", &input));
        }
        let mut roles = vec![String::new(); after.len()];
        for (k, role) in roles.iter_mut().enumerate() {
            let from = origins.iter().find(|o| o.face as usize == k).and_then(|o| topology.faces.iter().find(|f| f.index == o.from));
            *role = from.map_or_else(|| format!("face:{k}"), |f| f.role.clone());
        }
        let names = topology_by_roles(&out, &roles)?;
        Ok(((out, names), origins))
    };
    made().explain("splitFaces", || input.clone())
}

/// How every point of a body moves.
#[derive(Clone, Copy)]
enum Carry {
    Slide(Vec3),
    /// About a point and a unit axis, by an angle above 0 in radians.
    Turn(Vec3, Vec3, f64),
}

impl Carry {
    fn way(&self, p: Vec3) -> Vec3 {
        match self {
            Self::Slide(d) => *d,
            Self::Turn(origin, axis, _) => cross(*axis, sub(p, *origin)),
        }
    }
}

/// What cuts a face into parts that lead and parts that trail on the way: the places where it runs along with the motion.
/// None where it has none that are known for its surface.
fn parting(face: &Shape, by: Carry, reach: f64) -> Result<Vec<Shape>> {
    let plane = |p: Vec3, n: Vec3| -> Result<Option<Shape>> { Ok(if length(n) > 1e-9 { Some(plane_face(p, unit_or_zero(n), reach)?) } else { None }) };
    let kind = face.surface()?;
    if kind == Surface::Plane {
        return Ok(match by {
            Carry::Slide(_) => Vec::new(),
            Carry::Turn(origin, axis, _) => plane(origin, cross(face.normal()?, axis))?.into_iter().collect(),
        });
    }
    if !matches!(kind, Surface::Cylinder | Surface::Cone | Surface::Sphere | Surface::Torus) {
        return Ok(Vec::new());
    }
    let s = face.face_sizes()?;
    let parallel = |a: Vec3, b: Vec3| length(cross(unit_or_zero(a), unit_or_zero(b))) < 1e-9;
    // Where a surface of revolution turns about an axis of the way its own runs, each of its points moves as one that slides
    // the way its own axis goes.
    let slides = match by {
        Carry::Slide(d) => Some(d),
        Carry::Turn(_, axis, _) if kind == Surface::Sphere || parallel(axis, s.axis) => Some(by.way(s.origin)),
        Carry::Turn(..) => None,
    };
    let Some(d) = slides else { return Ok(Vec::new()) };
    let (up, across) = (dot(d, s.axis), sub(d, scale(s.axis, dot(d, s.axis))));
    Ok(match kind {
        Surface::Sphere => plane(s.origin, d)?.into_iter().collect(),
        Surface::Cylinder => plane(s.origin, across)?.into_iter().collect(),
        Surface::Cone => {
            let cos = up * s.sizes[0].tan() / length(across).max(1e-300);
            if cos.abs() >= 1.0 { Vec::new() } else { plane(s.origin, sub(unit_or_zero(across), scale(s.axis, s.sizes[0].tan() * cos)))?.into_iter().collect() }
        }
        _ if length(across) < 1e-9 * length(d) => plane(s.origin, s.axis)?.into_iter().collect(),
        // A whole ring also parts along its top and its bottom circle, where OCCT joins nothing to it soundly; the round of a
        // rim ends there.
        _ if up.abs() < 1e-9 * length(d) => plane(s.origin, across)?.into_iter().collect(),
        _ => Vec::new(),
    })
}

/// Everything a solid passes through as it slides or turns: where it starts, and what each part of it that leads sweeps.
pub fn carry_body(body: &Body, topology: &Topology, by: &BodyMotion) -> Result<Edited> {
    const OP: &str = "carryBody";
    let summary = || match by {
        BodyMotion::Slide { along } => format!("a slide of {} mm", number(length(*along))),
        BodyMotion::Turn { angle, .. } => format!("a turn of {}°", number(angle.0)),
    };
    let made = || -> Result<Edited> {
        if solid_count(&body.shape)? != 1 {
            return Err(refused(OP, "the body that is carried must be one closed solid", summary()));
        }
        let carry = match by {
            BodyMotion::Slide { along } if length(*along) >= crate::MIN_LENGTH_MM => Carry::Slide(*along),
            BodyMotion::Slide { .. } => return Err(refused(OP, "the way must not be zero", summary())),
            BodyMotion::Turn { axis, angle } => {
                if !(length(axis.direction) > 1e-9) || !(angle.0.abs() > 1e-6 && angle.0.abs() <= 360.0 + 1e-9) {
                    return Err(refused(OP, "a turn needs an axis and an angle of more than 0 and at most 360°", summary()));
                }
                let way = scale(unit_or_zero(axis.direction), angle.0.signum());
                Carry::Turn(axis.origin, way, (angle.0.abs().min(360.0)).to_radians())
            }
        };
        // What is drawn out of a face shares its edges, and joining the two may change them.
        let start = body.shape.copied()?;
        let own = faces_of(&start)?;
        let role_of = |k: usize| topology.faces.iter().find(|f| f.index as usize == k).map_or_else(|| format!("face:{k}"), |f| f.role.clone());
        let mut swept: Vec<(Body, Vec<String>)> = Vec::new();
        for (k, face) in own.iter().enumerate() {
            let cutters = parting(face, carry, reach_past(&start, centre_of(face)?)?)?;
            let parts = if cutters.is_empty() {
                vec![face.clone()]
            } else {
                Splitter::new(&[face], &cutters.iter().collect::<Vec<_>>(), 0.0)?.shape()?.explore(Kind::Face)?
            };
            for part in parts {
                let (mut leads, mut trails) = (false, false);
                for (p, n) in sample_normals(&part, 9)? {
                    let way = carry.way(p);
                    let out = dot(unit_or_zero(way), n);
                    leads |= out > 1e-6;
                    trails |= out < -1e-6;
                }
                if leads && trails {
                    return Err(refused(
                        OP,
                        format!(
                            "\u{ab}{}\u{bb} leads on one side and trails on the other, and where the two part is not known for its surface yet",
                            role_of(k)
                        ),
                        summary(),
                    ));
                }
                if !leads {
                    continue;
                }
                let (solid, last) = match carry {
                    Carry::Slide(d) => (prism(&part, d)?, along(inside_point(&part)?, d, 1.0)),
                    Carry::Turn(origin, axis, angle) => {
                        let p = inside_point(&part)?;
                        (revolved(&part, origin, axis, angle)?.shape, turned_point(p, origin, axis, angle))
                    }
                };
                // The direction a face is drawn out in does not turn the solid out the right way.
                let solid = if crate::measure::volume_of(&solid)?.0 < 0.0 { solid.reversed()? } else { solid };
                let first = inside_point(&part)?;
                let role = role_of(k);
                let roles = faces_of(&solid)?
                    .iter()
                    .map(|f| {
                        Ok(if f.point_distance(first)? < 1e-6 {
                            role.clone()
                        } else if f.point_distance(last)? < 1e-6 {
                            format!("end:{role}")
                        } else {
                            format!("swept:{role}")
                        })
                    })
                    .collect::<Result<Vec<_>>>()?;
                swept.push((Body::of(solid), roles));
            }
        }
        let roles = crate::names::face_roles(topology, own.len());
        // One after another: the parts touch along whole walls, which OCCT takes in more surely when it has them one at a time.
        let (mut now, mut names) = (Body::of(start), roles);
        let mut told = topology.clone();
        for (part, roles) in &swept {
            let made = boolean(BooleanOperation::Join, Operand { body: &now, roles: &names }, &[Operand { body: part, roles }])?;
            now = made.body.ok_or_else(|| not_built(OP, "the swept parts do not join", summary()))?;
            told = renumbered(made.topology);
            names = crate::names::face_roles(&told, faces_of(&now.shape)?.len());
        }
        if solid_count(&now.shape)? != 1 {
            return Err(not_built(OP, "the swept parts do not join into one solid", summary()));
        }
        Ok(((now.shape, told), Vec::new()))
    };
    made().explain(OP, summary)
}

fn turned_point(p: Vec3, origin: Vec3, axis: Vec3, angle: f64) -> Vec3 {
    let d = sub(p, origin);
    let (sin, cos) = angle.sin_cos();
    let up = scale(axis, dot(d, axis) * (1.0 - cos));
    along(along(along(origin, d, cos), cross(axis, d), sin), up, 1.0)
}

fn soundness(shape: &Shape) -> Result<Soundness> {
    let open = free_edges(shape)?.len();
    let mut tolerance = 0.0_f64;
    for e in edges_of(shape)? {
        tolerance = tolerance.max(e.tolerance()?);
    }
    let closed = open == 0 && solid_count(shape)? > 0;
    let volume = if closed { Some(crate::measure::volume_of(shape)?.0) } else { None };
    Ok(Soundness { valid: shape.is_valid()?, closed, faces: faces_of(shape)?.len() as u32, open: open as u32, tolerance, volume })
}

/// Open edges in groups that hang together by their ends.
fn loops_of(edges: Shapes, near: f64) -> Result<Vec<Shapes>> {
    let mut left = edges.into_iter().map(|e| Ok((e.ends()?, e))).collect::<Result<Vec<_>>>()?;
    let mut out = Vec::new();
    while let Some((ends, first)) = left.pop() {
        let (mut corners, mut group) = (ends.to_vec(), vec![first]);
        while let Some(k) = left.iter().position(|(ends, _)| ends.iter().any(|p| corners.iter().any(|q| dist(*p, *q) <= near))) {
            let (ends, e) = left.remove(k);
            corners.extend(ends);
            group.push(e);
        }
        out.push(group);
    }
    Ok(out)
}

/// A face over a loop of open edges: flat where the loop is, else tangent to the faces beside it, else only through the edges.
fn patch_over(edges: &[Shape], faces: &[Shape]) -> Result<Option<Shape>> {
    if let Some(flat) = planar_fill(edges, true).or_else(|e| if e.is_final() { Err(e) } else { Ok(None) })? {
        return Ok(Some(flat));
    }
    for tangent in [true, false] {
        let mut filling = Filling::new()?;
        for e in edges {
            let mut beside = None;
            if tangent {
                for f in faces {
                    if f.explore(Kind::Edge)?.iter().any(|x| x.is_same(e)) {
                        beside = Some(f);
                        break;
                    }
                }
            }
            filling.edge(e, beside, true)?;
        }
        match filling.shape() {
            Ok(Some(made)) if made.is_valid()? => return Ok(made.explore(Kind::Face)?.pop()),
            Ok(_) => {}
            Err(e) => {
                let fault = crate::fault::Fault::from(e);
                if fault.is_final() {
                    return Err(fault);
                }
            }
        }
    }
    Ok(None)
}

pub fn repair(source: Source, gap: f64, patch_holes: bool) -> Result<((Shape, Topology), RepairReport)> {
    let summary = || format!("gap {}{}", number(gap), if patch_holes { ", holes patched" } else { "" });
    if !(gap > 0.0 && gap <= 1.0) {
        return Err(refused("repair", "the gap must be above 0 and 1 mm at most", summary()));
    }
    let made = || -> Result<_> {
        let before = soundness(source.shape)?;
        if before.valid && before.closed {
            return Err(refused("repair", "there is nothing to repair: the body is closed and sound", summary()));
        }
        let own = faces_of(source.shape)?;
        let sound = source.shape.valid_parts(&own.iter().collect::<Vec<_>>())?;
        let faulty = sound.iter().enumerate().filter(|(_, ok)| !**ok).map(|(k, _)| k as u32).collect();
        let traces = traces_of(source)?;
        let fixed = trace::stage("repair the parts", || source.shape.fixed(1e-6, gap))?;
        let sew = |shapes: &[&Shape]| -> Result<Shape> {
            let faces = shapes.iter().map(|s| s.explore(Kind::Face)).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?.concat();
            closed_shells_solid(&trace::stage("sew", || sewn(&faces.iter().collect::<Vec<_>>(), gap))?)
        };
        let mut out = if soundness(&fixed)?.closed { fixed } else { sew(&[&fixed])? };
        let (mut placed, mut patched) = (traces.faces.clone(), 0);
        if patch_holes {
            let faces = faces_of(&out)?;
            let mut patches = Shapes::new();
            for hole in loops_of(free_edges(&out)?, gap)? {
                if let Some(patch) = patch_over(&hole, &faces)? {
                    placed.push(Placed { at: face_points(&patch)?, role: "patch".into() });
                    patches.push(patch);
                }
            }
            if !patches.is_empty() {
                patched = patches.len() as u32;
                out = sew(&std::iter::once(&out).chain(&patches).collect::<Vec<_>>())?;
            }
        }
        let after = soundness(&out)?;
        let holes = loops_of(free_edges(&out)?, gap)?.iter().map(|l| l.iter().map(|e| Ok(e.middle()?)).collect()).collect::<Result<Vec<Vec<Vec3>>>>()?;
        let better = after.open < before.open || (after.valid && !before.valid) || (after.closed && !before.closed);
        if !trace::check("the repair helped", better && (after.valid || !before.valid)) {
            let why = if after.open > 0 {
                format!("{} open edges are further apart than the gap: a larger gap, or patching the holes, may close them", after.open)
            } else {
                "the faulty parts could not be made anew".into()
            };
            return Err(not_built("repair", format!("nothing could be repaired: {why}"), summary()));
        }
        let names = carried_topology(&out, &placed, &traces.edges, (gap * 2.0).max(1e-5))?;
        Ok(((out, names), RepairReport { before, after, faulty, patched, holes }))
    };
    made().explain("repair", summary)
}
