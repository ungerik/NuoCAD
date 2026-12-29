//! What is wrong with a round that OCCT calls done.

use super::Rounded;
use super::places::{
    MOST_PLACES, Owned, SKIN_TOLERANCE_MM, STRAIGHT_PARTS, Skin, SolidSides, bulges, distinct_points, edge_parts, edge_points, edge_slack, extreme_point,
    face_places, farthest_points, is_convex, outline_points, points_on_face, spread, told,
};
use super::touch::{only_touch, touch_points};
use super::wedges::{Side, Wedges, lie};
use crate::body::Body;
use crate::fault::{Fault, Result};
use crate::parts::{FACE_SAMPLES, Places, free_edges, solid_count, strict_inside_point};
use crate::screws::{SCREW_FUZZY_MM, is_screw};
use crate::trace;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::dist;
use nuocad_kernel_occt::{Boolean, BooleanKind, Code, Kind, QuickBox, Shape, Shapes};

/// Why OCCT's fillet is not the part.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flaw {
    /// It is no closed solid, a round runs through another face, or a part of the body is cut off beside the round.
    Unsound,
    /// It is sound, but a face of the input is gone that the round does not rightly take.
    Lost,
}

pub fn round_flaw(input: &Body, rounded: &Rounded) -> Result<Option<Flaw>> {
    if !trace::check("the rounds are sound", sound_round(input, rounded)?) {
        return Ok(Some(Flaw::Unsound));
    }
    let skin = Skin::of(&input.shape)?;
    if !trace::check("nothing beside the rounds is cut off", !cuts_part_off(&skin, rounded)?) {
        return Ok(Some(Flaw::Unsound));
    }
    let mut left = Vec::new();
    for (k, images) in rounded.images.iter().enumerate() {
        if images.is_empty() && !taken_by_round(&skin, k, rounded)? {
            left.push(k);
        }
    }
    let kept = left.is_empty() || notches_taken(&skin, &left, rounded)?;
    Ok((!trace::check("no face is lost", kept)).then_some(Flaw::Lost))
}

/// Whether a fillet left as many solids as it was given, closed, and no round of it runs through a face.
pub fn sound_round(input: &Body, rounded: &Rounded) -> Result<bool> {
    let Rounded { body, faces, images, made, .. } = rounded;
    if solid_count(&body.shape)? != solid_count(&input.shape)? || !sound_faces(input, &body.shape, faces, images)? {
        return Ok(false);
    }
    for k in made {
        if invented_edge(&faces[*k])? {
            return Ok(false);
        }
    }
    Ok(!new_face_crosses(faces, made, true)?)
}

/// How far an edge may be off the faces it joins: this many mm, or this part of its length where that is more, but never
/// more than the last.
const EDGE_OFF_MM: f64 = 1e-3;
const EDGE_OFF_PART: f64 = 0.05;
const EDGE_OFF_MOST_MM: f64 = 0.1;

/// Whether an edge of `face` does not lie on the faces it joins. Where a round runs on into a boss at a corner of the body
/// and OCCT finds no line in which the two meet, it makes one up and gives it a tolerance of several mm, which every other
/// check then grants it. An edge that is one is exact to 1e-4 mm, in a few free-form cases to 1e-2.
fn invented_edge(face: &Shape) -> Result<bool> {
    for e in face.explore(Kind::Edge)? {
        let off = e.tolerance()?;
        if off > EDGE_OFF_MOST_MM || (off > EDGE_OFF_MM && off > EDGE_OFF_PART * e.length()?) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether a face that was `made` touches a face it shares no corner with, in more than touching: a round that runs into a
/// hole or a pocket behind it, which OCCT leaves crossing. Without `may_touch` any touch counts, and faces whose distance the
/// kernel cannot tell are taken for clear of each other, as a chamfer's check has it.
pub fn new_face_crosses(faces: &[Shape], made: &[usize], may_touch: bool) -> Result<bool> {
    let boxes = faces.iter().map(|f| QuickBox::of(f, 0.0)).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    let mut corners: Vec<Option<Shapes>> = vec![None; faces.len()];
    let mut is_made = vec![false; faces.len()];
    made.iter().for_each(|k| is_made[*k] = true);
    for k in made.iter().copied() {
        for j in 0..faces.len() {
            if j == k || (is_made[j] && j < k) || boxes[k].is_apart(&boxes[j]) {
                continue;
            }
            for x in [k, j] {
                if corners[x].is_none() {
                    corners[x] = Some(faces[x].explore(Kind::Vertex)?);
                }
            }
            if corners[k].iter().flatten().any(|v| corners[j].iter().flatten().any(|w| v.is_same(w))) {
                continue;
            }
            trace::in_time()?;
            let apart = faces[k].distance(&faces[j])?;
            if (if may_touch { told(apart)? } else { apart }) < EPS && !(may_touch && only_touch(&faces[k], &faces[j])?) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Whether a fillet's result is a closed solid whose faces OCCT's checker finds sound, but for two things it calls invalid
/// that are no fault of the fillet: a face that was so before it, and a face whose outline only touches itself (a round that
/// ends just where a hole beside it begins).
fn sound_faces(input: &Body, shape: &Shape, faces: &[Shape], images: &[Vec<usize>]) -> Result<bool> {
    // OCCT's checker calls a solid with a face missing valid.
    if !free_edges(shape)?.is_empty() {
        return Ok(false);
    }
    if shape.is_valid()? {
        return Ok(true);
    }
    let invalid = |of: &Shape, faces: &[Shape]| -> Result<Vec<usize>> {
        let valid = of.valid_parts(&faces.iter().collect::<Vec<_>>())?;
        Ok((0..faces.len()).filter(|k| !valid[*k]).collect())
    };
    let was_valid = input.shape.is_valid()?;
    let before: Vec<usize> = if was_valid {
        Vec::new()
    } else {
        invalid(&input.shape, &input.shape.explore(Kind::Face)?)?.into_iter().flat_map(|k| images[k].iter().copied()).collect()
    };
    let now: Vec<usize> = invalid(shape, faces)?.into_iter().filter(|k| !before.contains(k)).collect();
    if now.is_empty() && was_valid {
        return Ok(false);
    }
    for k in now {
        if !outline_only_touches(&faces[k])? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Whether the edges of a face touch somewhere but at their ends, and cross or overlap nowhere.
fn outline_only_touches(face: &Shape) -> Result<bool> {
    let edges = face.explore(Kind::Edge)?;
    let boxes = edges.iter().map(|e| QuickBox::of(e, 0.0)).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    let mut touches = false;
    for (i, a) in edges.iter().enumerate() {
        for (j, b) in edges.iter().enumerate().skip(i + 1) {
            if a.is_same(b) || boxes[i].is_apart(&boxes[j]) || told(a.distance(b)?)? >= EPS {
                continue;
            }
            match touch_points(a, b, true)? {
                None => return Ok(false),
                // Two edges that only follow each other share a corner and touch nowhere: that is no reason for an invalid
                // face.
                Some(points) => touches |= points > 0,
            }
        }
    }
    Ok(touches)
}

/// Whether face `k` of the input, which is gone, is one the round rightly takes whole: a face beside a rounded edge as wide
/// as the round reaches (the top of a pin rounded by its radius, the floor of a pocket). Then the face lies where the round
/// took material away, or in what it put on where the edge is an inside one.
fn taken_by_round(skin: &Skin, k: usize, rounded: &Rounded) -> Result<bool> {
    let face = &skin.faces[k];
    let mut convex = None;
    for x in skin.owners.iter().filter(|x| x.faces.len() == 2 && x.faces.contains(&k) && rounded.chain.holds(&x.edge)) {
        let other = if x.faces[0] == k { x.faces[1] } else { x.faces[0] };
        let here = is_convex(&x.edge, face, &skin.faces[other])?;
        if convex.is_some_and(|c| c != here) {
            return Ok(false);
        }
        convex = Some(here);
    }
    let Some(convex) = convex else { return Ok(false) };
    let Some(inner) = strict_inside_point(face, Some(EPS))? else { return Ok(false) };
    let sides = SolidSides::of(&rounded.body.shape)?;
    for p in std::iter::once(inner).chain(outline_points(face)?) {
        if sides.clear(p)? && sides.inside(p)? == convex {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Whether a fillet cut off, or filled up, a part of a face that it left the rest of, and that part does not lie in the wedge
/// between the round and the faces it runs between: a boss that stands out over the round and reaches into a notch beside it
/// keeps only what is in the notch. The faces that are gone whole are for `notches_taken` to tell.
fn cuts_part_off(skin: &Skin, rounded: &Rounded) -> Result<bool> {
    let Rounded { body, faces: now, images, chain, .. } = rounded;
    let round_edges: Vec<&Owned> = skin.owners.iter().filter(|x| chain.holds(&x.edge)).collect();
    let is_beside = |k: usize| round_edges.iter().any(|x| x.faces.contains(&k));
    let changed: Vec<usize> =
        (0..skin.faces.len()).filter(|k| !images[*k].is_empty() && !is_beside(*k) && !images[*k].iter().any(|f| now[*f].is_same(&skin.faces[*k]))).collect();
    if changed.is_empty() {
        return Ok(false);
    }
    let left_edges = body.shape.explore(Kind::Edge)?;
    let left_places = Places::of(&left_edges);
    let wedges = Wedges::of(skin, rounded)?;
    struct Looked<'a> {
        of: Vec<usize>,
        bulging: Option<usize>,
        edge: Option<&'a Owned>,
        at: Vec<Vec3>,
    }
    let mut places = Vec::new();
    for x in &skin.owners {
        if x.faces.iter().any(|k| changed.contains(k)) && left_places.find(&left_edges, &x.edge).is_none() {
            places.push(Looked { of: x.faces.clone(), bulging: None, edge: Some(x), at: spread(&edge_points(&x.edge)?) });
        }
    }
    for k in &changed {
        let face = &skin.faces[*k];
        if bulges(face)? {
            places.push(Looked { of: vec![*k], bulging: Some(*k), edge: None, at: points_on_face(face, &spread(&face_places(face)?))? });
        }
    }
    // A place on what is left of its face was not cut off: most are, and which round is nearest to a place, and whether it
    // lies in the wedge there, takes the kernel far longer to tell. Of the hundreds along the edge where two surfaces meet
    // some do: a part between two of them stands out over the surfaces near it, and `farthest_points` looks at all.
    let mut points: Vec<(Vec3, f64)> = Vec::new();
    for Looked { of, bulging, edge, at } in places {
        let cut: Vec<usize> = of.into_iter().filter(|k| changed.contains(k)).collect();
        let left: Vec<&Shape> = cut.iter().flat_map(|k| &images[*k]).map(|f| &now[*f]).collect();
        let slack = edge_slack(cut.iter().map(|k| &skin.faces[*k]).chain(left.iter().copied()))?;
        let look = match edge {
            Some(x) => edge_parts(&x.edge)? > STRAIGHT_PARTS,
            None => true,
        };
        let far = if look { farthest_points(skin, bulging.as_slice(), edge.as_slice(), &wedges.bounds_at(&at)?)? } else { Vec::new() };
        'points: for p in distinct_points(at.into_iter().chain(far)) {
            trace::in_time()?;
            for f in &left {
                if f.point_distance(p)? <= SKIN_TOLERANCE_MM + slack {
                    continue 'points;
                }
            }
            points.push((p, slack));
        }
    }
    // Where the round ends in a groove, a place beside it is straight over no round, or over another one far below.
    let in_wedge = |p: Vec3, side: Side, slack: f64| -> Result<bool> { Ok(wedges.nearest(p, side, slack)? || wedges.over_own(p, side, slack)?) };
    // Asked first for the side the first round is on: the solid itself takes the kernel long to ask where it has a thread.
    let usual = match round_edges.iter().find(|x| x.faces.len() == 2) {
        Some(x) if !is_convex(&x.edge, &skin.faces[x.faces[0]], &skin.faces[x.faces[1]])? => Side::Before,
        _ => Side::Behind,
    };
    let sides = SolidSides::of(&body.shape)?;
    for (p, slack) in points {
        trace::in_time()?;
        if in_wedge(p, usual, slack)? {
            continue;
        }
        let deep = sides.depth(p)?;
        if deep.abs() <= SKIN_TOLERANCE_MM + slack {
            continue;
        }
        let side = if deep < 0.0 { Side::Behind } else { Side::Before };
        if side == usual || !in_wedge(p, side, slack)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether the faces `gone` of the input, none of which the round takes by itself (`taken_by_round`), are notches, slots or
/// holes that lie wholly in the material it takes away; at an inside edge, ribs that lie wholly in what it puts on. That is
/// the wedge between the round and the two faces it runs between. Such a part lies behind every face beside a rounded edge
/// that it ends on (a rib in front), straight over the round, on the round's side of the other faces it ends on, and every
/// face of it lies outside the result (a rib's inside). A boss the round lost lies in front of the face it stood on; a tab on
/// the end of the body, flush with its top, past the round's end.
fn notches_taken(skin: &Skin, gone: &[usize], rounded: &Rounded) -> Result<bool> {
    let mut beside = vec![false; skin.faces.len()];
    for x in skin.owners.iter().filter(|x| rounded.chain.holds(&x.edge)) {
        x.faces.iter().for_each(|k| beside[*k] = true);
    }
    if gone.iter().any(|k| beside[*k]) {
        return Ok(false);
    }
    let sides = SolidSides::of(&rounded.body.shape)?;
    let wedges = Wedges::of(skin, rounded)?;
    let mut helical = false;
    for f in gone.iter().map(|k| &skin.faces[*k]).chain(&rounded.faces) {
        helical = helical || is_screw(f)?;
    }
    let mut left = gone.to_vec();
    while let Some(first) = left.first().copied() {
        // The faces that hang together, and the edges they end at on a face beside a rounded edge.
        let mut part = vec![first];
        let mut next = 0;
        while next < part.len() {
            let from = part[next];
            for x in skin.owners.iter().filter(|x| x.faces.contains(&from)) {
                for f in &x.faces {
                    if left.contains(f) && !part.contains(f) {
                        part.push(*f);
                    }
                }
            }
            next += 1;
        }
        left.retain(|k| !part.contains(k));
        if !(Notch { skin, rounded, beside: &beside, sides: &sides, wedges: &wedges, helical, part }).is_taken()? {
            return Ok(false);
        }
    }
    Ok(true)
}

/// A part of the input whose faces are all gone.
struct Notch<'a> {
    skin: &'a Skin,
    rounded: &'a Rounded,
    /// Per face whether it lies beside a rounded edge.
    beside: &'a [bool],
    sides: &'a SolidSides<'a>,
    wedges: &'a Wedges<'a>,
    /// Whether a face that is gone, or one of the result, is a helical sweep's wall.
    helical: bool,
    part: Vec<usize>,
}

/// What a notch ends on, and how exact its places are.
struct Rim {
    neighbours: Vec<usize>,
    /// Those that are not beside a rounded edge.
    others: Vec<usize>,
    slack: f64,
}

impl Notch<'_> {
    fn past(&self, p: Vec3, side: Side) -> Result<f64> {
        let deep = self.sides.depth(p)?;
        Ok(if side == Side::Before { -deep } else { deep })
    }

    fn is_taken(&self) -> Result<bool> {
        let faces = &self.skin.faces;
        let mut bulging = Vec::new();
        for k in &self.part {
            if bulges(&faces[*k])? {
                bulging.push(*k);
            }
        }
        let mut neighbours = Vec::new();
        for x in &self.skin.owners {
            let [a, b, ..] = x.faces[..] else { continue };
            let (has_a, has_b) = (self.part.contains(&a), self.part.contains(&b));
            let other = if has_a { b } else { a };
            if has_a != has_b && !neighbours.contains(&other) {
                neighbours.push(other);
            }
        }
        let edges: Vec<&Owned> = self.skin.owners.iter().filter(|x| x.faces.iter().any(|k| self.part.contains(k))).collect();
        let fine = bulging.iter().map(|k| face_places(&faces[*k])).collect::<Result<Vec<_>>>()?;
        let along_edges = edges.iter().map(|x| edge_points(&x.edge)).collect::<Result<Vec<_>>>()?;
        let slack = edge_slack(self.part.iter().map(|k| &faces[*k]))?;
        let rim = Rim { others: neighbours.iter().copied().filter(|k| !self.beside[*k]).collect(), neighbours, slack };
        // Where there are hundreds of places to look at, a few of them tell most parts that stay.
        if fine.iter().any(|x| x.len() > FACE_SAMPLES.len()) || along_edges.iter().any(|x| x.len() > MOST_PLACES) {
            let mut few: Vec<Vec3> = along_edges.iter().flat_map(|x| spread(x)).collect();
            for k in &bulging {
                few.extend(points_on_face(&faces[*k], &FACE_SAMPLES)?);
            }
            if self.side(&few, &rim)?.is_none() {
                return Ok(false);
            }
        }
        let mut all: Vec<Vec3> = along_edges.into_iter().flatten().collect();
        for (k, places) in bulging.iter().zip(&fine) {
            let inner = points_on_face(&faces[*k], places)?;
            if inner.is_empty() {
                return Ok(false);
            }
            all.extend(inner);
        }
        all.extend(farthest_points(self.skin, &self.part, &edges, &rim.neighbours)?);
        let Some(side) = self.side(&distinct_points(all), &rim)? else { return Ok(false) };
        for k in &bulging {
            let past = |p: Vec3| self.past(p, side);
            match extreme_point(&faces[*k], &past)? {
                Some(p) if past(p)? <= SKIN_TOLERANCE_MM + slack => {}
                _ => return Ok(false),
            }
        }
        for k in &self.part {
            // What of the face is on the wrong side of the result's skin: none of it may be farther off than the skin is
            // exact.
            let kind = if side == Side::Behind { BooleanKind::Common } else { BooleanKind::Cut };
            let mut at = Vec::new();
            for f in clipped_face(kind, &faces[*k], &self.rounded.body.shape, self.helical)? {
                at.extend(strict_inside_point(&f, None)?);
                at.extend(outline_points(&f)?);
            }
            for p in distinct_points(at) {
                if self.sides.off_skin(p)? > SKIN_TOLERANCE_MM + slack {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    /// The side of the faces beside a rounded edge that the points lie on, none when the round does not take them all.
    fn side(&self, points: &[Vec3], rim: &Rim) -> Result<Option<Side>> {
        let Rim { neighbours, others, slack } = rim;
        // Behind such a face or in front of it with every point: a boss in a notch can stand out of it. A cavity that ends on
        // none lies in the material.
        let mut side = None;
        for k in neighbours.iter().filter(|k| self.beside[**k]) {
            let here = lie(self.skin, points, *k, *slack)?;
            if here.is_none() || side.is_some_and(|s| here != Some(s)) {
                return Ok(None);
            }
            side = here;
        }
        // Where the body's end leans over, the wedge reaches past the round there: a part behind all it ends on is no tab,
        // nor is a cavity that ends on nothing.
        let mut behind_all = side.is_some() || neighbours.is_empty();
        let side = side.unwrap_or(Side::Behind);
        for k in neighbours {
            behind_all = behind_all && lie(self.skin, points, *k, *slack)? == Some(side);
        }
        let mut ran_on: Option<bool> = None;
        for p in points {
            trace::in_time()?;
            let mut within = self.wedges.over(*p, side, others, *slack)?;
            if !within {
                // A rounded edge that ran on along the part ends at it; a tab beside that one is a feature of its own.
                let runs = if let Some(known) = ran_on { known } else { self.ran_on(points)? };
                ran_on = Some(runs);
                within = runs && self.wedges.along(*p, side, *slack)?;
            }
            if !within && behind_all {
                // A point past the stretch of a curved face is behind it or not by what the nearest round runs between.
                let mut known = true;
                for k in neighbours {
                    known = known && self.skin.height_over(*k, *p, false)?.is_some();
                }
                within = known || self.wedges.nearest(*p, side, *slack)?;
            }
            if !within || self.past(*p, side)? > SKIN_TOLERANCE_MM + slack {
                return Ok(None);
            }
        }
        Ok(Some(side))
    }

    fn ran_on(&self, points: &[Vec3]) -> Result<bool> {
        for p in points {
            for e in &self.rounded.chain.edges {
                if let Some(foot) = e.nearest(*p)?
                    && dist(foot, *p) < super::places::LIE_TOLERANCE_MM
                {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}

/// The faces of the part of `face` that lies inside a solid (`Common`) or outside it (`Cut`).
fn clipped_face(kind: BooleanKind, face: &Shape, solid: &Shape, helical: bool) -> Result<Shapes> {
    let fuzzy = if helical { SCREW_FUZZY_MM } else { 0.0 };
    let made = Boolean::new(kind, &[face], &[solid], fuzzy, false).map_err(|e| {
        if e.code == Code::NotBuilt {
            Fault::Plain(format!("the {} of a face did not build (OCCT reported errors)", crate::boolean::word(kind)))
        } else {
            e.into()
        }
    })?;
    Ok(made.shape()?.explore(Kind::Face)?)
}
