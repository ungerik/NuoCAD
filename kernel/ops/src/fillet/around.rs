//! The fillet built round the holes, pockets and bosses that OCCT's dropped.

use super::features::{CAP, Feature, dropped_features};
use super::flaw::{Flaw, round_flaw, sound_round};
use super::places::{SKIN_TOLERANCE_MM, SolidSides, bulges, extreme_point, outline_points, same};
use super::{Ask, Attempt, Rounded, is_told};
use crate::boolean::{Operand, run};
use crate::fault::Result;
use crate::names::{face, face_mids, number_duplicates_by, with_names};
use crate::parts::{corners_of, edges_of, faces_of, solid_count};
use crate::screws::is_screw;
use crate::trace;
use nuocad_kernel_api::{FaceInfo, FilletNames, Topology, Vec3};
use nuocad_kernel_geom::js::compare;
use nuocad_kernel_geom::points::FacesByPoint;
use nuocad_kernel_occt::{BooleanKind, Shape, Shapes};
use std::cmp::Ordering;
use std::collections::HashMap;

/// The mark of a face the round made, which tells it from the body's whatever its name.
const MARK: &str = "\0round:";

impl Ask<'_> {
    /// The fillet built round the features OCCT dropped: the body without them is rounded and each hole and pocket cut out
    /// of it again, so it opens on the round. `plain`, OCCT's own answer, when none of them is left: they lie wholly in the
    /// material the round takes away or puts on. Otherwise no, or the feature in the way: a boss that would stand on the
    /// round, or an opening the round covers.
    pub(super) fn around(&self, picked: &[Shape], plain: Rounded, flaw: Flaw) -> Result<Attempt> {
        let of_input: HashMap<u32, &str> = self.names.topology.faces.iter().map(|f| (f.index, f.role.as_str())).collect();
        let roles: Vec<String> = (0..plain.images.len()).map(|k| of_input.get(&(k as u32)).map_or_else(|| format!("face:{k}"), |r| (*r).to_owned())).collect();
        let Some(features) = dropped_features(&self.body.shape, &plain, &roles)?.filter(|f| !f.is_empty()) else { return Ok(Attempt::No) };
        let taken: Vec<bool> = (0..roles.len()).map(|k| features.iter().any(|x| x.faces.contains(&k))).collect();
        let (cavities, mut bosses): (Vec<Feature>, Vec<Feature>) = features.into_iter().partition(|x| x.cavity);
        // A boss whose hole reaches below its foot is no solid that can be taken off; the round still drops it.
        let stuck = |mut bosses: Vec<Feature>| if bosses.is_empty() { Attempt::No } else { Attempt::InTheWay(bosses.swap_remove(0)) };

        // The body without the features: every other face must still have its name.
        let mut bare: Option<(crate::body::Body, Vec<String>)> = None;
        for kind in [BooleanKind::Fuse, BooleanKind::Cut] {
            let tools = if kind == BooleanKind::Fuse { &cavities } else { &bosses };
            if tools.is_empty() {
                continue;
            }
            let tools: Vec<Operand> = tools.iter().map(operand).collect();
            let target = bare.as_ref().map_or(Operand { body: self.body, roles: &roles }, |(body, roles)| Operand { body, roles });
            let made = match run(kind, &[target], &tools, true) {
                Ok(made) => made,
                // Refused as wrong: these features do not come off (as such a boss does not).
                Err(e) if is_told(&e) => return Ok(stuck(bosses)),
                Err(e) => return Err(e),
            };
            let Some(named) = made.roles.into_iter().collect::<Option<Vec<String>>>() else { return Ok(stuck(bosses)) };
            bare = Some((made.body, named));
        }
        let Some((bare, bare_roles)) = bare else { return Ok(Attempt::No) };
        if bare_roles.iter().any(|r| r == CAP) || roles.iter().zip(&taken).any(|(r, taken)| !taken && !bare_roles.contains(r)) {
            return Ok(stuck(bosses));
        }

        // Rounded, its faces named as the fillet's always are.
        let Some(again) = again(&bare.shape, picked)? else { return Ok(Attempt::No) };
        let names = self.names_without(&bare.shape, &bare_roles)?;
        let rounded = trace::stage("round again", || self.rounded(&bare, &again, &names))?;
        if round_flaw(&bare, &rounded)?.is_some() {
            return Ok(Attempt::No);
        }
        for k in 0..bosses.len() {
            let boss = &bosses[k];
            let left = run(BooleanKind::Cut, &[operand(boss)], &[Operand { body: &rounded.body, roles: &[] }], true)?;
            if solid_count(&left.body.shape)? > 0 || reaches(boss, &rounded.body.shape, -1.0, |_| true)? {
                return Ok(Attempt::InTheWay(bosses.swap_remove(k)));
            }
        }
        let as_plain = |plain: Rounded| Ok(Attempt::Fits(Box::new(plain)));
        if cavities.is_empty() {
            return if flaw == Flaw::Lost { as_plain(plain) } else { Ok(Attempt::No) };
        }

        // The cavities again.
        let is_made = |k: u32| rounded.made.contains(&(k as usize));
        let marked: Vec<String> = rounded.topology.faces.iter().map(|f| if is_made(f.index) { format!("{MARK}{}", f.role) } else { f.role.clone() }).collect();
        let capped: Vec<Vec<String>> =
            cavities.iter().enumerate().map(|(i, x)| x.roles.iter().map(|r| if r == CAP { format!("{CAP}{i}") } else { r.clone() }).collect()).collect();
        let tools: Vec<Operand> = cavities.iter().zip(&capped).map(|(x, roles)| Operand { body: &x.body, roles }).collect();
        let cut = trace::stage("cut the holes again", || run(BooleanKind::Cut, &[Operand { body: &rounded.body, roles: &marked }], &tools, true))?;
        for (i, x) in cavities.iter().enumerate() {
            if cut.roles.contains(&Some(format!("{CAP}{i}"))) {
                let Feature { roles, faces, cavity, .. } = x;
                return Ok(Attempt::InTheWay(Feature {
                    body: crate::body::Body::of(x.body.shape.clone()),
                    roles: roles.clone(),
                    faces: faces.clone(),
                    cavity: *cavity,
                }));
            }
        }
        let Some(cut_roles) = cut.roles.into_iter().collect::<Option<Vec<String>>>() else { return Ok(Attempt::No) };
        if marked.iter().any(|r| !cut_roles.contains(r)) {
            return Ok(Attempt::No);
        }
        // A face of a cavity that is not there lies outside the round: or OCCT's cut missed it, as it does where the round
        // only just opens a dimple.
        for x in &cavities {
            if reaches(x, &cut.body.shape, 1.0, |role| !cut_roles.iter().any(|r| r == role))? {
                return Ok(Attempt::No);
            }
        }
        if flaw == Flaw::Lost && !cavities.iter().any(|x| x.roles.iter().any(|r| cut_roles.contains(r))) {
            return as_plain(plain);
        }
        let faces = faces_of(&cut.body.shape)?;
        let made: Vec<usize> = (0..faces.len()).filter(|k| cut_roles[*k].starts_with(MARK)).collect();
        let walls: Vec<&str> = distinct(cavities.iter().flat_map(|x| &x.roles).map(String::as_str).filter(|r| *r != CAP));
        let raw = named_pieces(&cut.body.shape, &faces, &cut_roles, &made, &walls)?;
        let images = roles.iter().map(|role| (0..faces.len()).filter(|k| cut_roles[*k] == *role).collect()).collect();
        let out = Rounded { topology: with_names(&cut.body.shape, raw)?, body: cut.body, faces, images, made, chain: plain.chain, from: HashMap::new() };
        Ok(if sound_round(self.body, &out)? { Attempt::Fits(Box::new(out)) } else { Attempt::No })
    }

    /// The names of the body without its features.
    fn names_without(&self, bare: &Shape, roles: &[String]) -> Result<FilletNames> {
        let own = &self.names.topology;
        let like = |first: &FaceInfo| roles.iter().enumerate().map(|(k, role)| FaceInfo { index: k as u32, role: role.clone(), ..first.clone() }).collect();
        let faces = own.faces.first().map(like).unwrap_or_default();
        // A corner patch is named after the nearest corner: not one of a hole that is not there.
        let corners = corners_of(bare)?;
        let vertices = own.vertices.as_ref().map(|all| all.iter().filter(|v| corners.iter().any(|p| same(*p, v.point))).cloned().collect());
        Ok(FilletNames { topology: Topology { faces, edges: own.edges.clone(), vertices }, blend: self.names.blend.clone() })
    }
}

fn operand(x: &Feature) -> Operand<'_> {
    Operand { body: &x.body, roles: &x.roles }
}

fn distinct<'a>(all: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut out = Vec::new();
    for x in all {
        if !out.contains(&x) {
            out.push(x);
        }
    }
    out
}

/// The edges of a shape that have the middles of the picked ones; none when one is not there.
fn again(shape: &Shape, picked: &[Shape]) -> Result<Option<Shapes>> {
    let edges = edges_of(shape)?;
    let mids = edges.iter().map(Shape::middle).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    let mut out = Shapes::new();
    for e in picked {
        let mid = e.middle()?;
        let Some(k) = mids.iter().position(|m| same(*m, mid)) else { return Ok(None) };
        out.push(edges[k].clone());
    }
    Ok(Some(out))
}

/// Whether a feature has a place inside a solid (`side` 1) or outside it (−1): OCCT's cut misses some that only just have
/// one, and a ball that stands well out of the round now and then. Asked of the faces whose role `of` takes.
fn reaches(x: &Feature, solid: &Shape, side: f64, of: impl Fn(&str) -> bool) -> Result<bool> {
    let sides = SolidSides::of(solid)?;
    let past = |p: Vec3| -> Result<f64> { Ok(side * sides.depth(p)?) };
    for (face, role) in faces_of(&x.body.shape)?.iter().zip(&x.roles) {
        if role == CAP || !of(role) {
            continue;
        }
        for p in outline_points(face)? {
            if past(p)? > SKIN_TOLERANCE_MM {
                return Ok(true);
            }
        }
        // Each such question of a helical wall takes the kernel a quarter of a second.
        if is_screw(face)? {
            continue;
        }
        let far = match extreme_point(face, &past)? {
            Some(most) => past(most)? > SKIN_TOLERANCE_MM,
            None => bulges(face)?,
        };
        if far {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The names of the faces after the cavities were cut again, numbered.
///
/// A cavity can leave a round in pieces: what is left of it among the cavity's walls alone, on the top of an island in a
/// pocket. The round can leave a face of a cavity in pieces too, as the floor of a pocket that goes round a corner. Each is
/// named after all the faces it ends at besides. That is told from the piece itself, not from the others there are, so it
/// never takes the name of one that goes. Of the round's other pieces, those that rounding alone tells apart lie level.
fn named_pieces(shape: &Shape, faces: &[Shape], roles: &[String], made: &[usize], walls: &[&str]) -> Result<Vec<FaceInfo>> {
    let is_made = |k: usize| made.contains(&k);
    let mut raw = Vec::new();
    for (k, f) in faces.iter().enumerate() {
        let role = roles[k].strip_prefix(MARK).unwrap_or(&roles[k]);
        let role = if is_made(k) && role.starts_with("face:") { format!("face:{k}") } else { role.to_owned() };
        raw.push(face(k, role, f.center()?, f.normal()?));
    }
    let mids = face_mids(shape)?;
    let at_mids = FacesByPoint::new(mids.iter().enumerate().flat_map(|(f, all)| all.iter().map(move |p| (f, *p))));
    let beside = |k: usize| -> Vec<usize> {
        let mut out: Vec<usize> = mids[k].iter().flat_map(|p| at_mids.at(*p)).filter(|j| *j != k).collect();
        out.sort_unstable();
        out.dedup();
        out
    };
    let joined = |mut ends: Vec<&str>| {
        ends.sort_by(|a, b| compare(a, b));
        ends.join("+")
    };
    let mut pieces: Vec<Option<String>> = vec![None; faces.len()];
    let mut left = made.to_vec();
    while let Some(first) = left.first().copied() {
        let (mut piece, mut ends, mut at) = (vec![first], Vec::<&str>::new(), 0);
        while at < piece.len() {
            for j in beside(piece[at]) {
                if is_made(j) {
                    if !piece.contains(&j) {
                        piece.push(j);
                    }
                } else if !ends.contains(&roles[j].as_str()) {
                    ends.push(&roles[j]);
                }
            }
            at += 1;
        }
        left.retain(|k| !piece.contains(k));
        if ends.iter().all(|r| walls.contains(r)) {
            let ends = joined(ends);
            piece.into_iter().for_each(|k| pieces[k] = Some(ends.clone()));
        }
    }
    for role in walls {
        let all: Vec<usize> = (0..faces.len()).filter(|k| roles[*k] == *role).collect();
        if all.len() > 1 {
            for k in all {
                let around = beside(k);
                let ends = distinct(around.iter().filter(|j| !is_made(**j)).map(|j| roles[*j].as_str()).filter(|r| r != role));
                pieces[k] = Some(joined(ends));
            }
        }
    }
    // Pieces that end at the same faces, as those along one curved wall do, cannot be told apart: a number, which no
    // reference takes, stands for the faces.
    let named: Vec<(usize, String, bool)> =
        pieces.into_iter().enumerate().filter_map(|(k, ends)| ends.map(|e| (k, format!("{}@{e}", raw[k].role), !e.is_empty()))).collect();
    for (k, role, ends) in &named {
        let own = std::mem::take(&mut raw[*k].role);
        let alone = named.iter().filter(|x| x.1 == *role).count() == 1;
        raw[*k].role = if *ends && alone { role.clone() } else { format!("{own}@face:{k}") };
        raw[*k].of = Some(own);
    }
    let level = |a: f64, b: f64| if (a - b).abs() < SKIN_TOLERANCE_MM { Ordering::Equal } else { a.total_cmp(&b) };
    number_duplicates_by(&mut raw, |a, b| (0..3).fold(Ordering::Equal, |o, i| o.then_with(|| level(a.center[i], b.center[i]))));
    Ok(raw)
}
