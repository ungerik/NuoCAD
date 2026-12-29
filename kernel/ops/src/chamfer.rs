//! A flat bevel on a solid's edges. Translated from src/kernel/replicad.ts: `chamferedShape`. The corners where three bevels
//! meet are in `corners`, and which face the first distance runs along in the crate nuocad-kernel-geom-solidcore.

mod corners;

use crate::MIN_LENGTH_MM;
use crate::body::Body;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::fillet::flaw::new_face_crosses;
use crate::fillet::named::named_places;
use crate::fillet::places::{Owned, Skin, same};
use crate::fillet::{OPEN_BODY, blend_names};
use crate::names::{face, named_topology};
use crate::parts::{Places, faces_of, normal_near, point_text, solid_count};
use crate::{recorded, trace};
use corners::{FlatCorner, flat_corners, mitred};
use nuocad_kernel_api::{All, ChamferCorner, ChamferSize, EdgePick, FaceOrigin, FilletNames, History, Known, NoticeCode, Topology, Vec3};
use nuocad_kernel_geom::js::{compare, number, rounded, sort_by};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom_solidcore::chamfer_sides::{ChainEdge, FirstFace, first_faces};
use nuocad_kernel_occt::{Chamfer, Image, Kind, Second, Shape, Shapes};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::rc::Rc;

/// The most chains tried one by one to name the one a chamfer does not fit.
const MAX_CHAINS_TRIED: usize = 50;

fn degrees(radians: f64) -> f64 {
    radians * 180.0 / PI
}

/// Bevels on the edges at the given points, each with its tangent chain, the faces named from OCCT's record. The point `i`
/// is the middle of an edge of `named_on[i]`, the body as an earlier step made it (none: of `body` itself).
pub fn chamfer(
    body: &Body,
    edges: &EdgePick,
    size: ChamferSize,
    names: Option<FilletNames>,
    named_on: Option<&[Option<Rc<Body>>]>,
) -> Result<((Shape, Topology), History)> {
    let (distance, angle) = (size.distance, size.angle.map(|a| a.0));
    let count = match edges {
        EdgePick::All(All::All) => "all".to_owned(),
        EdgePick::At(at) => at.len().to_string(),
    };
    let second = size.distance2.map_or_else(String::new, |d| format!(" and {}", number(d)));
    let slope = angle.map_or_else(String::new, |a| format!(" at {}°", number(degrees(a))));
    let summary = format!("distance {}{second}{slope} on {count} edges", number(distance));
    if std::iter::once(distance).chain(size.distance2).any(|d| !d.is_finite() || !(d >= MIN_LENGTH_MM)) {
        return Err(refused("chamfer", format!("a distance must be finite and at least {} mm", number(MIN_LENGTH_MM)), summary));
    }
    if angle.is_some_and(|a| !(a > 0.0 && a < PI)) {
        return Err(refused("chamfer", "the angle must be more than 0° and less than 180°", summary));
    }
    let second = match (size.distance2, angle) {
        (Some(_), Some(_)) => return Err(refused("chamfer", "the second side is set by a distance or an angle, not both", summary)),
        (Some(d), None) => Some(Second::Distance(d)),
        (None, Some(a)) => Some(Second::Angle(a)),
        (None, None) => None,
    };
    let made = || -> Result<_> {
        if solid_count(&body.shape)? == 0 {
            return Err(refused("chamfer", OPEN_BODY, &summary));
        }
        let names = blend_names(names, &body.shape)?;
        let ask = Ask::of(body, &names, size, second, &summary)?;
        let picked = match edges {
            EdgePick::All(All::All) => {
                // In the order of their names: the body's own order moves when an earlier step is amended.
                let mut all: Vec<(usize, String)> = (0..ask.skin.owners.len()).map(|k| (k, ask.edge_text(k))).collect();
                sort_by(&mut all, |a, b| compare(&a.1, &b.1));
                all.into_iter().map(|x| x.0).collect()
            }
            EdgePick::At(at) => named_places("chamfer", &ask.skin, at, named_on.unwrap_or_default())?,
        };
        ask.made(&picked, matches!(edges, EdgePick::All(_)))
    };
    made().explain("chamfer", || summary.clone())
}

/// What was asked for, with the body's parts.
struct Ask<'a> {
    body: &'a Body,
    skin: Skin,
    /// The middle of each edge of the skin.
    mids: Vec<Vec3>,
    names: &'a FilletNames,
    roles: HashMap<u32, &'a str>,
    size: ChamferSize,
    /// None for the same distance along both faces.
    second: Option<Second>,
    summary: &'a str,
}

/// What OCCT's chamfer left, and what became of the input's faces.
struct Beveled {
    builder: Chamfer,
    body: Body,
    faces: Shapes,
    places: Places,
    /// Per face of the input, the faces of the result it became.
    images: Vec<Vec<usize>>,
}

impl Beveled {
    fn at(&self, images: &[Shape]) -> Vec<usize> {
        images.iter().filter_map(|x| self.places.find(&self.faces, x)).collect()
    }
    /// The one of some faces that lies beside another, none where it is not one.
    fn one_beside(&self, some: &[usize], beside: usize) -> Result<Option<usize>> {
        let mut found = Vec::new();
        for k in some {
            if self.faces[*k].distance(&self.faces[beside])? < EPS {
                found.push(*k);
            }
        }
        Ok(if let [one] = found[..] { Some(one) } else { None })
    }
}

impl<'a> Ask<'a> {
    fn of(body: &'a Body, names: &'a FilletNames, size: ChamferSize, second: Option<Second>, summary: &'a str) -> Result<Self> {
        let skin = Skin::of(&body.shape)?;
        let mids = skin.owners.iter().map(|x| Ok(x.edge.middle()?)).collect::<Result<_>>()?;
        let roles = names.topology.faces.iter().map(|f| (f.index, f.role.as_str())).collect();
        Ok(Self { body, skin, mids, names, roles, size, second, summary })
    }

    fn role_of(&self, k: usize) -> String {
        self.roles.get(&(k as u32)).map_or_else(|| format!("face:{k}"), |r| (*r).to_owned())
    }
    fn edge_role(&self, k: usize) -> Option<&str> {
        self.names.topology.edges.iter().find(|x| same(x.midpoint, self.mids[k])).map(|x| x.role.as_str())
    }
    fn edge_text(&self, k: usize) -> String {
        self.edge_role(k).map_or_else(|| format!("the edge at {} mm", point_text(self.mids[k])), str::to_owned)
    }
    fn corner_role(&self, at: Vec3) -> Option<&str> {
        self.names.topology.vertices.iter().flatten().find(|x| same(x.point, at)).map(|x| x.role.as_str())
    }

    fn made(&self, picked: &[usize], all: bool) -> Result<((Shape, Topology), History)> {
        let chains = trace::stage("find the chains", || self.chains(picked, all))?;
        let sides = self.second.map(|second| Ok::<_, Fault>((second, self.sides(&chains, picked)?))).transpose()?;
        let every: Vec<usize> = (0..chains.len()).collect();
        let Some(mut made) = self.tried(&chains, sides.as_ref(), &every)? else {
            return Err(self.does_not_fit(&chains, sides.as_ref(), picked)?);
        };
        let mut roles: Vec<Option<String>> = vec![None; made.faces.len()];
        let mut claim = |at: &[usize], role: &dyn Fn() -> String| {
            for k in at {
                roles[*k].get_or_insert_with(role);
            }
        };
        // A face of the input keeps its role, trimmed or as it was.
        let mut origins = Vec::new();
        for (k, now) in made.images.iter().enumerate() {
            claim(now, &|| self.role_of(k));
            origins.extend(now.iter().map(|face| FaceOrigin { face: *face as u32, input: 0, from: k as u32 }));
        }
        // A bevel is named after the edge it replaced, picked or of its chain, and the patch where bevels meet after its
        // corner.
        for k in chains.iter().flatten() {
            if let Some(role) = self.edge_role(*k) {
                let bevel = made.builder.made_at(&self.skin.owners[*k].edge)?;
                claim(&made.at(&bevel), &|| self.names.blend.name(role));
            }
        }
        for k in chains.iter().flatten() {
            for v in self.skin.owners[*k].edge.explore(Kind::Vertex)? {
                if let Some(role) = self.corner_role(v.point()?) {
                    let patch = made.builder.made_at(&v)?;
                    claim(&made.at(&patch), &|| self.names.blend.name(role));
                }
            }
        }
        let mut roles: Vec<String> = roles.into_iter().enumerate().map(|(k, r)| r.unwrap_or_else(|| format!("face:{k}"))).collect();
        let mut history = recorded(origins);
        if self.size.corner == ChamferCorner::Mitre {
            let cut = self.cut_corners(&chains, &mut made)?;
            if !cut.is_empty() {
                let (pointed, flat) = trace::stage("run the corners to a point", || mitred(&made.body, &made.faces, &cut))?;
                if let Some(pointed) = pointed {
                    roles = pointed.from.iter().map(|k| roles[*k].clone()).collect();
                    // The faces of the pointed body are matched by where they lie.
                    let before = std::mem::take(&mut history.faces);
                    let follow = |(face, k): (usize, &usize)| {
                        let of = before.iter().filter(move |o| o.face as usize == *k);
                        of.map(move |o| FaceOrigin { face: face as u32, ..*o }).collect::<Vec<_>>()
                    };
                    let faces = pointed.from.iter().enumerate().flat_map(follow).collect();
                    history = History { generated: Known::Inferred, modified: Known::Inferred, deleted: Known::Inferred, faces };
                    made.body = pointed.body;
                }
                if !flat.is_empty() {
                    trace::notice(NoticeCode::CornerFlat, flat_corners(&flat));
                }
            }
        }
        let mut raw = Vec::new();
        for (k, f) in faces_of(&made.body.shape)?.iter().enumerate() {
            raw.push(face(k, roles[k].as_str(), f.center()?, f.normal()?));
        }
        let topology = named_topology(&made.body.shape, raw)?;
        Ok(((made.body.shape, topology), history))
    }

    /// The edges that are chamfered, as places in the skin: each picked one with the edges that run smoothly on from it. An
    /// equal chamfer finds them. OCCT leaves out an edge it cannot chamfer without a word (or throws when it is the first),
    /// so each is looked up after.
    fn chains(&self, picked: &[usize], all: bool) -> Result<Vec<Vec<usize>>> {
        let owners = &self.skin.owners;
        let mut finder = Chamfer::new(&self.body.shape)?;
        let mut any = false;
        for k in picked {
            let Owned { edge, faces } = &owners[*k];
            if faces.len() == 2
                && let Err(e) = finder.add(edge, self.size.distance).map_err(Fault::from)
                && e.is_final()
            {
                return Err(e);
            }
            if finder.takes(edge)? {
                any = true;
            } else if !all {
                let what = if faces.len() == 2 { "an edge its two faces meet smoothly along" } else { "a seam of one face, not an edge between two" };
                return Err(refused("chamfer", format!("{} takes no chamfer: it is {what}", self.edge_text(*k)), self.summary));
            }
        }
        if !any {
            return Err(refused("chamfer", "no edge to chamfer", self.summary));
        }
        let edges: Shapes = owners.iter().map(|x| x.edge.clone()).collect();
        let places = Places::of(&edges);
        Ok(finder.chains()?.iter().map(|chain| chain.iter().filter_map(|e| places.find(&edges, e)).collect()).collect())
    }

    /// Which face the first distance is along, once per chain: OCCT carries it round the chain.
    fn sides(&self, chains: &[Vec<usize>], picked: &[usize]) -> Result<Vec<FirstFace>> {
        let edge = |k: &usize| -> Result<ChainEdge> {
            let [a, b] = self.skin.owners[*k].faces[..] else { return Err(Fault::Plain("a chain runs along an edge of one face".into())) };
            let up = |f: usize| -> Result<f64> { Ok(normal_near(&self.skin.faces[f], self.mids[*k])?[2]) };
            Ok(ChainEdge { faces: [a, b], up: [up(a)?, up(b)?], picked: picked.contains(k) })
        };
        let of = chains.iter().map(|chain| chain.iter().map(edge).collect::<Result<Vec<_>>>()).collect::<Result<Vec<_>>>()?;
        let names: Vec<String> = (0..self.skin.faces.len()).map(|k| self.role_of(k)).collect();
        Ok(first_faces(&of, self.size.flip, |k| names[k].as_str()))
    }

    /// The chamfer of some chains; none where it does not build or is not the part.
    fn tried(&self, chains: &[Vec<usize>], sides: Option<&(Second, Vec<FirstFace>)>, which: &[usize]) -> Result<Option<Beveled>> {
        let what = format!("bevels along {} of {} chain(s)", which.len(), chains.len());
        trace::in_time()?;
        match trace::stage("chamfer", || self.build(chains, sides, which)) {
            Ok(made) => {
                trace::tried(what, if made.is_some() { "sound" } else { "unsound" });
                Ok(made)
            }
            Err(e) if e.is_final() => Err(e),
            Err(_) => {
                trace::tried(what, "not built");
                Ok(None)
            }
        }
    }

    fn build(&self, chains: &[Vec<usize>], sides: Option<&(Second, Vec<FirstFace>)>, which: &[usize]) -> Result<Option<Beveled>> {
        let mut builder = Chamfer::new(&self.body.shape)?;
        let edge = |c: usize, at: usize| &self.skin.owners[chains[c][at]].edge;
        for c in which {
            match sides {
                None => builder.add(edge(*c, 0), self.size.distance)?,
                Some((second, first)) => builder.add_along(edge(*c, first[*c].edge), &self.skin.faces[first[*c].face], self.size.distance, *second)?,
            }
        }
        let body = Body::of(builder.shape()?);
        // An oversized chamfer can come back "done" with faces that cross each other, or without the hole or boss whose
        // outline on a face beside the edge it ran over whole, or with its bevel through a hole from another side.
        if !body.is_valid()? || solid_count(&body.shape)? != solid_count(&self.body.shape)? {
            return Ok(None);
        }
        let faces = faces_of(&body.shape)?;
        let mut made = Beveled { builder, places: Places::of(&faces), body, faces, images: Vec::new() };
        // A chamfer only trims faces: every one of the input is still there, and no bevel runs into one of them.
        for f in &self.skin.faces {
            let now = match made.builder.image(f)? {
                Image::Gone => return Ok(None),
                Image::Same => made.at(std::slice::from_ref(f)),
                Image::Changed(now) => made.at(&now),
            };
            if now.is_empty() {
                return Ok(None);
            }
            made.images.push(now);
        }
        let mut is_old = vec![false; made.faces.len()];
        made.images.iter().flatten().for_each(|k| is_old[*k] = true);
        let new: Vec<usize> = (0..made.faces.len()).filter(|k| !is_old[*k]).collect();
        Ok((!new_face_crosses(&made.faces, &new, false)?).then_some(made))
    }

    /// Why the chamfer of all chains is not the part: the first chain that does not fit alone.
    fn does_not_fit(&self, chains: &[Vec<usize>], sides: Option<&(Second, Vec<FirstFace>)>, picked: &[usize]) -> Result<Fault> {
        let mut bad = (chains.len() == 1).then_some(0);
        if bad.is_none() {
            for c in 0..chains.len().min(MAX_CHAINS_TRIED) {
                if self.tried(chains, sides, &[c])?.is_none() {
                    bad = Some(c);
                    break;
                }
            }
        }
        let distance = number(self.size.distance);
        let amount = match self.second {
            None => format!("{distance} mm"),
            Some(Second::Distance(d)) => format!("{distance} × {} mm", number(d)),
            Some(Second::Angle(a)) => format!("{distance} mm at {}°", rounded(degrees(a), 6)),
        };
        let detail = if let Some(c) = bad {
            let edge = self.edge_text(chains[c].iter().copied().find(|k| picked.contains(k)).unwrap_or(chains[c][0]));
            let less = if matches!(self.second, Some(Second::Angle(_))) { " or its angle less steep" } else { "" };
            format!(
                "a chamfer of {amount} does not fit at {edge}: it needs more room than the faces beside the edge have, or runs into another part of the body; make it smaller{less}"
            )
        } else if chains.len() > MAX_CHAINS_TRIED {
            format!(
                "the chamfers of {amount} do not fit: one of them needs more room than the faces beside it have or runs into another part of the body, or they run into each other; make them smaller or chamfer fewer edges"
            )
        } else {
            format!("the chamfers of {amount} do not fit together: they run into each other; make them smaller or chamfer fewer edges")
        };
        Ok(not_built("chamfer", detail, self.summary))
    }

    /// The corners where all three edges are chamfered, each cut off by a flat patch. Four edges or more close with the flat
    /// cut whatever is asked.
    fn cut_corners(&self, chains: &[Vec<usize>], made: &mut Beveled) -> Result<Vec<FlatCorner>> {
        let mut is_chained = vec![false; self.skin.owners.len()];
        chains.iter().flatten().for_each(|k| is_chained[*k] = true);
        let (mut vertices, mut meet, mut places) = (Shapes::new(), Vec::<Vec<usize>>::new(), Places::default());
        for (k, owner) in self.skin.owners.iter().enumerate() {
            for v in owner.edge.explore(Kind::Vertex)? {
                if let Some(at) = places.find(&vertices, &v) {
                    if !meet[at].contains(&k) {
                        meet[at].push(k);
                    }
                } else {
                    places.add(&v, vertices.len());
                    vertices.push(v);
                    meet.push(vec![k]);
                }
            }
        }
        let mut cut = Vec::new();
        for (vertex, edges) in vertices.iter().zip(&meet) {
            let [a, b, c] = edges[..] else { continue };
            if !edges.iter().all(|k| is_chained[*k]) {
                continue;
            }
            let patch = made.builder.made_at(vertex)?;
            let [patch] = made.at(&patch)[..] else { continue };
            let mut bevels = [None; 3];
            for (bevel, k) in bevels.iter_mut().zip([a, b, c]) {
                let faces = made.builder.made_at(&self.skin.owners[k].edge)?;
                *bevel = made.one_beside(&made.at(&faces), patch)?;
            }
            let faces = |k: usize| &self.skin.owners[k].faces;
            let mut sides = [None; 3];
            for (side, (x, y)) in sides.iter_mut().zip([(c, a), (a, b), (b, c)]) {
                if let Some(f) = faces(x).iter().find(|f| faces(y).contains(f)) {
                    *side = made.one_beside(&made.images[*f], patch)?;
                }
            }
            let point = vertex.point()?;
            let at = self.corner_role(point).map_or_else(|| format!("at {} mm", point_text(point)), str::to_owned);
            cut.push(FlatCorner { at, patch, bevels, sides });
        }
        Ok(cut)
    }
}
