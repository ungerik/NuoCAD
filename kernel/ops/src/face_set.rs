//! The pocket, hole or boss that picked faces of a solid stand for. Translated from src/kernel/replicad.ts: `pickedTool`,
//! `faceNet`, `withSameSurface`, `joinedFaces`, `openingsRound`, `grownFaces` and `cellFeature`; where it follows upstream
//! is written there.

use crate::body::Body;
use crate::boolean::{Operand, run};
use crate::extended::{centre_of, extended_face, reach_past};
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::fillet::features::{Feature, Opening, feature_solid, push_new};
use crate::fillet::places::{Owned, edge_owners};
use crate::parts::{Places, faces_of, inside_point, normal_near, solid_count};
use crate::trace;
use nuocad_kernel_api::FaceSetRefusal;
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::dot;
use nuocad_kernel_occt::{BooleanKind, Code, Kind, Shape, Shapes, Solid, Splitter, Surface, compound, primitive};
use std::cell::{Cell, OnceCell};
use std::collections::HashMap;

/// The share of a tool's volume by which its overlap with the body may miss what it must be.
const TOOL_VOLUME: f64 = 1e-4;

pub struct Tools {
    /// Each with the roles of its faces.
    pub tools: Vec<(Body, Vec<String>)>,
    /// Whether they are material of the body, not space.
    pub joins: bool,
    /// The faces they need that were not picked.
    pub added: Vec<u32>,
}

pub fn face_set_tool(body: &Body, picked: &[u32], roles: &[String]) -> Result<std::result::Result<Tools, FaceSetRefusal>> {
    picked_tool(body, picked, roles).explain("faceSetTool", || format!("{} faces", picked.len()))
}

/// The faces of a body and what lies beside them.
struct Net {
    faces: Shapes,
    /// Each edge of the body with the faces it is an edge of.
    owners: Vec<Owned>,
    edges: Shapes,
    places: Places,
    read: Vec<OnceCell<Around>>,
}

/// What bounds one face: its edges, and its holes.
struct Around {
    edges: Vec<usize>,
    openings: Vec<Opening>,
}

impl Net {
    fn of(shape: &Shape) -> Result<Self> {
        let faces = shape.explore(Kind::Face)?;
        let owners = edge_owners(&faces)?;
        let edges: Shapes = owners.iter().map(|x| x.edge.clone()).collect();
        Ok(Self { places: Places::of(&edges), edges, owners, read: faces.iter().map(|_| OnceCell::new()).collect(), faces })
    }

    fn edges_in(&self, part: &Shape) -> Result<Vec<usize>> {
        let mut out = Vec::new();
        for e in part.explore(Kind::Edge)? {
            if let Some(k) = self.places.find(&self.edges, &e) {
                push_new(&mut out, k);
            }
        }
        Ok(out)
    }

    fn around(&self, face: usize) -> Result<&Around> {
        if let Some(known) = self.read[face].get() {
            return Ok(known);
        }
        let f = &self.faces[face];
        let (wires, mut openings) = (f.explore(Kind::Wire)?, Vec::new());
        if wires.len() > 1 {
            let outer = f.outer_wire()?;
            for wire in wires.into_iter().filter(|w| !w.is_same(&outer)) {
                openings.push(Opening { face, edges: self.edges_in(&wire)?, wire });
            }
        }
        let made = Around { edges: self.edges_in(f)?, openings };
        Ok(self.read[face].get_or_init(|| made))
    }

    /// The hole in a face that an edge is part of; none for an edge of its outline.
    fn opening(&self, face: usize, edge: usize) -> Result<Option<&Opening>> {
        Ok(self.around(face)?.openings.iter().rfind(|o| o.edges.contains(&edge)))
    }

    /// The faces beside one, each with the edge between, in the order its edges run; itself among them.
    fn beside(&self, face: usize) -> Result<impl Iterator<Item = (usize, usize)>> {
        Ok(self.around(face)?.edges.iter().flat_map(|e| self.owners[*e].faces.iter().map(move |next| (*next, *e))))
    }
}

/// What a solid is found to be that the faces beside some close in with their surfaces.
enum Closed {
    Feature(Feature),
    /// The faces whose surfaces close it from the wrong side, their own material on the far side.
    Behind(Vec<usize>),
    Open,
}

fn picked_tool(body: &Body, picked: &[u32], given: &[String]) -> Result<std::result::Result<Tools, FaceSetRefusal>> {
    let net = Net::of(&body.shape)?;
    if let Some(bad) = picked.iter().find(|k| **k as usize >= net.faces.len()) {
        return Err(refused("faceSetTool", format!("the body has no face {bad}"), format!("{} faces", picked.len())));
    }
    let roles: Vec<String> = (0..net.faces.len()).map(|k| given.get(k).cloned().unwrap_or_else(|| format!("face:{k}"))).collect();
    let cap = |face: usize| format!("mouth({})", roles[face]);
    let chosen = with_same_surface(&body.shape, &net, picked)?;
    let refusal = Cell::new(FaceSetRefusal::Open);
    // What a solid must be to stand for its faces: all of it space beside the body, or all of it the body's material.
    let checked = |x: Option<Feature>| -> Result<Option<Feature>> {
        let Some(x) = x else { return Ok(None) };
        let volume = x.body.volume()?.0.abs();
        if !(volume > (1e-9 * body.volume()?.0.abs()).max(1e-9)) {
            refusal.set(FaceSetRefusal::Empty);
            return Ok(None);
        }
        let shared = || -> Result<f64> {
            let both = run(BooleanKind::Common, &[Operand { body, roles: &roles }], &[Operand { body: &x.body, roles: &x.roles }], true)?.body;
            if solid_count(&both.shape)? == 0 { Ok(0.0) } else { Ok(both.volume()?.0) }
        };
        let shared = match trace::stage("what the solid shares with the body", shared) {
            Err(e) if e.is_final() => return Err(e),
            Err(_) => f64::NAN,
            Ok(v) => v,
        };
        if trace::check("the solid is all space or all material", (shared - if x.cavity { 0.0 } else { volume }).abs() <= TOOL_VOLUME * volume) {
            return Ok(Some(x));
        }
        refusal.set(FaceSetRefusal::Mixed);
        Ok(None)
    };
    let capped = |own: &[usize]| -> Result<Option<Feature>> {
        let Some(mouths) = openings_round(&net, own)? else { return Ok(None) };
        checked(feature_solid(&net.faces, own.to_vec(), &mouths, &roles, cap)?)
    };
    let mut found: Vec<Feature> = Vec::new();
    for part in joined_faces(&net, &chosen)? {
        // As it closes with the surfaces beside it, or the faces that close it from the wrong side.
        let cells = |own: &[usize], flush: bool| -> Result<(Option<Feature>, Option<Vec<usize>>)> {
            Ok(match cell_feature(&net, own, flush, &roles, cap)? {
                Closed::Behind(faces) => (None, Some(faces)),
                Closed::Feature(x) => (checked(Some(x))?, None),
                Closed::Open => (None, None),
            })
        };
        // The picked faces themselves.
        let (mut one, mut behind) = (capped(&part)?, None);
        if one.is_none() && openings_round(&net, &part)?.is_none() {
            (one, behind) = cells(&part, true)?;
        }
        // Then more: the whole pocket, hole or boss they belong to; or, where its opening is no hole in one face (it runs
        // over the seam of a round wall, or out at a side), the faces whose surfaces closed them from the wrong side.
        if one.is_none() {
            let was = refusal.get();
            if let Some(grown) = grown_faces(&net, &part)? {
                one = capped(&grown)?;
            }
            // All of a closed shell with nothing to open on: a hollow inside the body is one to copy, a separate piece of the
            // body is no boss.
            if let Some(x) = &one
                && !x.cavity
                && openings_round(&net, &x.faces)?.is_none_or(|o| o.is_empty())
            {
                one = None;
            }
            let mut own = part;
            while one.is_none()
                && let Some(more) = behind.take()
                && own.len() + more.len() < net.faces.len()
            {
                more.into_iter().for_each(|k| push_new(&mut own, k));
                one = capped(&own)?;
                if one.is_none() {
                    (one, behind) = cells(&own, false)?;
                }
            }
            // The refusal is about the faces that were picked.
            if one.is_none() {
                return Ok(Err(was));
            }
        }
        found.extend(one);
    }
    // Two picked faces of one pocket that do not meet both grew to all of it.
    let is_part = |(k, x): (usize, &Feature)| {
        found
            .iter()
            .enumerate()
            .any(|(m, y)| m != k && (y.faces.len() > x.faces.len() || (y.faces.len() == x.faces.len() && m < k)) && x.faces.iter().all(|f| y.faces.contains(f)))
    };
    let whole: Vec<bool> = found.iter().enumerate().map(|x| !is_part(x)).collect();
    let features: Vec<Feature> = found.into_iter().zip(whole).filter(|x| x.1).map(|x| x.0).collect();
    let Some(cavity) = features.first().map(|x| x.cavity) else { return Ok(Err(refusal.get())) };
    if features.iter().any(|x| x.cavity != cavity) {
        return Ok(Err(FaceSetRefusal::Mixed));
    }
    let mut added = Vec::new();
    features.iter().flat_map(|x| &x.faces).filter(|f| !chosen.contains(f)).for_each(|f| push_new(&mut added, *f));
    added.sort_unstable();
    Ok(Ok(Tools { tools: features.into_iter().map(|x| (x.body, x.roles)).collect(), joins: !cavity, added: added.into_iter().map(|k| k as u32).collect() }))
}

fn not_extended(detail: &str) -> Fault {
    not_built("faceSetTool", detail, "picked faces")
}

/// A face's surface, extended far past it. A cone's ends at its tip.
fn far_surface(face: &Shape, reach: f64) -> Result<Shape> {
    extended_face(face, if face.surface()? == Surface::Cone { 0.0 } else { reach }, not_extended)
}

/// The picked faces with those beside them that lie on the same surface: a round wall a file brings in two halves is one.
fn with_same_surface(shape: &Shape, net: &Net, picked: &[u32]) -> Result<Vec<usize>> {
    let reach = reach_past(shape, centre_of(shape)?)?;
    let mut chosen = Vec::new();
    picked.iter().for_each(|k| push_new(&mut chosen, *k as usize));
    let mut at = 0;
    while at < chosen.len() {
        let k = chosen[at];
        at += 1;
        let own = &net.faces[k];
        let kind = own.surface()?;
        if matches!(kind, Surface::Spline | Surface::Bezier) {
            continue;
        }
        let mut surface = None;
        for (next, _) in net.beside(k)? {
            let other = &net.faces[next];
            if chosen.contains(&next) || other.surface()? != kind {
                continue;
            }
            let surface = match &surface {
                Some(known) => known,
                None => surface.insert(far_surface(own, reach)?),
            };
            let p = inside_point(other)?;
            if !(surface.point_distance(p)? < EPS) {
                continue;
            }
            let there = normal_near(surface, p)?;
            if dot(normal_near(other, p)?, there) * dot(normal_near(own, p)?, there) > 0.99 {
                chosen.push(next);
            }
        }
    }
    Ok(chosen)
}

/// Some faces in groups that hang together over the edges they share.
fn joined_faces(net: &Net, chosen: &[usize]) -> Result<Vec<Vec<usize>>> {
    let (mut left, mut out) = (chosen.to_vec(), Vec::new());
    while !left.is_empty() {
        let mut group = vec![left.remove(0)];
        let mut at = 0;
        while at < group.len() {
            for (next, _) in net.beside(group[at])? {
                if let Some(k) = left.iter().position(|x| *x == next) {
                    group.push(left.remove(k));
                }
            }
            at += 1;
        }
        out.push(group);
    }
    Ok(out)
}

/// The holes in the faces round `own` that `own` stands in, or none when it runs out over some other edge, or fills only part
/// of a hole.
fn openings_round<'a>(net: &'a Net, own: &[usize]) -> Result<Option<Vec<&'a Opening>>> {
    let mut mouths: Vec<&Opening> = Vec::new();
    for f in own {
        for (next, e) in net.beside(*f)? {
            if own.contains(&next) {
                continue;
            }
            let filled = |o: &&Opening| o.edges.iter().all(|k| net.owners[*k].faces.iter().any(|x| own.contains(x)));
            let Some(opening) = net.opening(next, e)?.filter(filled) else { return Ok(None) };
            if !mouths.iter().any(|m| std::ptr::eq(*m, opening)) {
                mouths.push(opening);
            }
        }
    }
    Ok(Some(mouths))
}

/// `own` and every face reached from it without passing out through a hole in a face: the whole pocket, hole or boss it
/// belongs to. None when that is the whole body, or no more than `own`.
fn grown_faces(net: &Net, own: &[usize]) -> Result<Option<Vec<usize>>> {
    let mut all = own.to_vec();
    let mut at = 0;
    while at < all.len() {
        for (next, e) in net.beside(all[at])? {
            if net.opening(next, e)?.is_none() {
                push_new(&mut all, next);
            }
        }
        at += 1;
    }
    Ok((all.len() != own.len() && all.len() != net.faces.len()).then_some(all))
}

/// The cells beside the picked faces on one side of them.
#[derive(Default)]
struct Cells {
    cells: Vec<(Body, Vec<String>)>,
    area: f64,
    behind: Vec<usize>,
    /// How much of a face beside the picked ones the cells take with them, where it closes them from the wrong side.
    over: HashMap<usize, f64>,
}

/// The solid that the faces `own` close in with the surfaces of the faces beside them, extended: a slot that runs out at the
/// sides of a plate, a notch in its corner. `flush`: a face beside them may lose a part to it, as the side of a plate does to a
/// boss level with it.
fn cell_feature(net: &Net, own: &[usize], flush: bool, roles: &[String], cap: impl Fn(usize) -> String) -> Result<Closed> {
    let mut beside = Vec::new();
    for f in own {
        net.beside(*f)?.filter(|(next, _)| !own.contains(next)).for_each(|(next, _)| push_new(&mut beside, next));
    }
    if beside.is_empty() {
        return Ok(Closed::Open);
    }
    let picked = compound(own.iter().map(|f| &net.faces[*f]))?;
    // Room round the faces that the solid must stay within, and surfaces that reach past it on every side.
    let middle = centre_of(&picked)?;
    let half = reach_past(&picked, middle)? / 2.0;
    let surfaces = beside.iter().map(|k| Ok((*k, far_surface(&net.faces[*k], 8.0 * half)?))).collect::<Result<Vec<_>>>()?;
    let room = primitive(Solid::Box([2.0 * half; 3]), middle.map(|x| x - half), [0.0, 0.0, 1.0], [1.0, 0.0, 0.0])?;
    let tools: Vec<&Shape> = own.iter().map(|f| &net.faces[*f]).chain(surfaces.iter().map(|s| &s.1)).collect();
    let split = match trace::stage("split the room round the faces", || Splitter::new(&[&room], &tools, 0.0)) {
        Err(e) if e.code == Code::NotBuilt => return Ok(Closed::Open),
        made => made?.shape()?,
    };

    // The cells beside the picked faces, on their open side (a recess) and on their material side (a boss). A face of a cell
    // lies on a picked face, on a neighbour's surface, or on the room's side, where the cell is open.
    let mut sides = [(true, Cells::default()), (false, Cells::default())];
    for solid in split.explore(Kind::Solid)? {
        trace::in_time()?;
        let Some((areas, cell_roles, outward)) = read_cell(net, &solid, own, &surfaces, roles, &cap)? else { continue };
        for (recess, side) in &mut sides {
            let area = areas[usize::from(!*recess)];
            if !(area > 0.0) {
                continue;
            }
            // Filled, a recess ends where its neighbours' surfaces do, facing as they face; a boss taken off likewise. The other
            // way round is right only (`flush`) on a part of the face itself, of which more is left.
            for x in outward.iter().filter(|x| x.same != *recess) {
                if flush && x.on > 0.0 {
                    *side.over.entry(x.face).or_default() += x.on;
                } else {
                    push_new(&mut side.behind, x.face);
                }
            }
            side.area += area;
            side.cells.push((Body::of(solid.clone()), cell_roles.clone()));
        }
    }
    let mut whole = 0.0;
    for f in own {
        whole += net.faces[*f].area()?;
    }
    let mut wrong = None;
    for (recess, Cells { mut cells, area, mut behind, over }) in sides {
        if cells.is_empty() || (area - whole).abs() > 1e-6 * whole {
            continue;
        }
        for (face, taken) in over {
            if taken > (1.0 - 1e-6) * net.faces[face].area()? {
                push_new(&mut behind, face);
            }
        }
        if !behind.is_empty() {
            wrong.get_or_insert(behind);
            continue;
        }
        let (body, roles) = if cells.len() == 1 {
            cells.remove(0)
        } else {
            let operands: Vec<Operand> = cells.iter().map(|(body, roles)| Operand { body, roles }).collect();
            let made = run(BooleanKind::Fuse, &operands[..1], &operands[1..], true)?;
            (made.body, made.roles.into_iter().enumerate().map(|(k, r)| r.unwrap_or_else(|| format!("face:{k}"))).collect())
        };
        if solid_count(&body.shape)? == 1 && body.is_valid()? {
            return Ok(Closed::Feature(Feature { body, roles, faces: own.to_vec(), cavity: recess }));
        }
    }
    Ok(wrong.map_or(Closed::Open, Closed::Behind))
}

/// A face of a cell that lies on the surface of a face beside the picked ones.
struct Outward {
    face: usize,
    /// Whether it faces as that face does.
    same: bool,
    /// Its area where it lies on the face itself.
    on: f64,
}

/// Of a cell, the area of the picked faces it lies on, on their open side and on their material side; its faces' roles; and
/// those on a neighbour's surface. None for a cell that is open.
type CellFaces = ([f64; 2], Vec<String>, Vec<Outward>);
fn read_cell(
    net: &Net,
    cell: &Shape,
    own: &[usize],
    surfaces: &[(usize, Shape)],
    roles: &[String],
    cap: &impl Fn(usize) -> String,
) -> Result<Option<CellFaces>> {
    let (mut areas, mut names, mut outward) = ([0.0; 2], Vec::new(), Vec::new());
    for f in faces_of(cell)? {
        let at = inside_point(&f)?;
        let out = normal_near(&f, at)?;
        let mut wall = None;
        for k in own {
            if net.faces[*k].point_distance(at)? < EPS {
                wall = Some(*k);
                break;
            }
        }
        if let Some(k) = wall {
            let recess = dot(normal_near(&net.faces[k], at)?, out) < 0.0;
            areas[usize::from(!recess)] += f.area()?;
            names.push(roles[k].clone());
            continue;
        }
        let mut next = None;
        for (k, s) in surfaces {
            if s.point_distance(at)? < EPS {
                next = Some(*k);
                break;
            }
        }
        // A picked face beside an open cell is missing from the area the cells have.
        let Some(face) = next else { return Ok(None) };
        let there = &net.faces[face];
        outward.push(Outward { face, same: dot(normal_near(there, at)?, out) > 0.0, on: if there.point_distance(at)? < EPS { f.area()? } else { 0.0 } });
        names.push(cap(face));
    }
    Ok(Some((areas, names, outward)))
}
