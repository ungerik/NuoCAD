//! Rounds on a solid's edges. Translated from src/kernel/replicad.ts: `filletedShape`, `roundedEdges` and what they call; how
//! each limit was measured is written there. OCCT calls a round done that lost a hole or a boss it runs over, or that runs
//! through one: the checks are in `flaw`, and the way around, a round without the hole and the hole cut again, in `around`.

mod around;
mod features;
pub mod flaw;
pub mod named;
pub mod places;
mod touch;
mod wedges;

use crate::MIN_LENGTH_MM;
use crate::body::Body;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::measure::refuse_screws;
use crate::names::{face, named_topology, plain_topology};
use crate::parts::{Places, edges_of, faces_of, point_text, solid_count};
use crate::trace;
use features::{CAP, Feature};
use flaw::{Flaw, round_flaw};
use nuocad_kernel_api::{All, EdgePick, FaceOrigin, FilletNames, NameRule, Topology, Vec3, VertexInfo};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::dist;
use nuocad_kernel_occt::{Fillet, Image, Shape, Shapes};
use std::collections::HashMap;
use std::rc::Rc;

/// What a fillet and a chamfer say to an open surface: it would come back open, and with a face too many.
pub const OPEN_BODY: &str = "the body is a surface body (open edges), not a solid: thicken it first";

/// The names a request gives, or the body's own numbered ones.
pub fn blend_names(names: Option<FilletNames>, shape: &Shape) -> Result<FilletNames> {
    if let Some(names) = names {
        return Ok(names);
    }
    Ok(FilletNames { topology: plain_topology(shape)?, blend: NameRule { before: "blend(".into(), after: ")".into() } })
}

pub struct Made {
    pub shape: Shape,
    pub topology: Topology,
    pub origins: Vec<FaceOrigin>,
}

pub fn fillet(body: &Body, edges: &EdgePick, radius: f64, names: Option<FilletNames>, named_on: Option<&[Option<Rc<Body>>]>) -> Result<Made> {
    if !(radius >= MIN_LENGTH_MM) || !radius.is_finite() {
        return Err(refused("fillet", format!("radius must be finite and at least {} mm", number(MIN_LENGTH_MM)), format!("radius {}", number(radius))));
    }
    let count = match edges {
        EdgePick::All(All::All) => "all".to_owned(),
        EdgePick::At(at) => at.len().to_string(),
    };
    let summary = format!("radius {} on {count} edges", number(radius));
    let made = || -> Result<Made> {
        if solid_count(&body.shape)? == 0 {
            return Err(refused("fillet", OPEN_BODY, &summary));
        }
        refuse_screws("fillet", &faces_of(&body.shape)?)?;
        // Every referenced edge must still be on the body: an earlier fillet may have rounded it away, and a silent drop
        // would build a different part than the one asked for.
        let (picked, all) = match edges {
            EdgePick::All(All::All) => (edges_of(&body.shape)?, true),
            EdgePick::At(at) => (named::named_edges("fillet", &body.shape, at, named_on.unwrap_or_default())?, false),
        };
        let names = blend_names(names, &body.shape)?;
        if picked.is_empty() {
            return Err(refused("fillet", "no edge to round", &summary));
        }
        let made = Ask { body, all, radius, names: &names, summary: &summary }.fitted(&picked)?;
        let origin =
            |(from, now): (usize, &Vec<usize>)| now.iter().map(move |k| FaceOrigin { face: *k as u32, input: 0, from: from as u32 }).collect::<Vec<_>>();
        let origins = made.images.iter().enumerate().flat_map(origin).collect();
        Ok(Made { shape: made.body.shape, topology: made.topology, origins })
    };
    made().explain("fillet", || summary.clone())
}

/// What OCCT's fillet left, its faces named.
pub struct Rounded {
    pub body: Body,
    pub faces: Shapes,
    pub topology: Topology,
    /// Per face of the input, the faces of the result it became: none when it is gone.
    pub images: Vec<Vec<usize>>,
    /// The faces of the result the round made, in order.
    pub made: Vec<usize>,
    pub chain: Chain,
    /// Per face the round made along an edge, the edges of `chain` it came from; a corner patch has none. Empty where holes
    /// were cut again after the round.
    pub from: HashMap<usize, Vec<usize>>,
}

/// The input's edges that were rounded: the picked ones and those that run smoothly on from them.
pub struct Chain {
    pub edges: Shapes,
    places: Places,
}

impl Chain {
    pub fn of(edges: Shapes) -> Self {
        Self { places: Places::of(&edges), edges }
    }
    pub fn holds(&self, edge: &Shape) -> bool {
        self.places.find(&self.edges, edge).is_some()
    }
}

/// What came of a round that was tried.
enum Attempt {
    Fits(Box<Rounded>),
    InTheWay(Feature),
    No,
}

/// The most halves of the picked edges a fillet tries to name the one that does not fit: enough for one edge among 256.
const MAX_HALVES_TRIED: i32 = 16;

/// What was asked for.
#[derive(Clone, Copy)]
pub struct Ask<'a> {
    pub body: &'a Body,
    /// Whether all edges are to be rounded, those left out that take no round.
    pub all: bool,
    pub radius: f64,
    pub names: &'a FilletNames,
    pub summary: &'a str,
}

/// The search for the edge that does not fit.
struct Search {
    left: i32,
    answer: Attempt,
}

impl Ask<'_> {
    /// OCCT's round of `picked`, and where that is not the part, the round built around what it lost. A failure naming the
    /// edge when neither is.
    fn fitted(&self, picked: &[Shape]) -> Result<Rounded> {
        let mut search = Search { left: MAX_HALVES_TRIED, answer: self.attempt(picked)? };
        if let Attempt::Fits(made) = search.answer {
            return Ok(*made);
        }
        let bad = self.culprit(picked, &mut search)?;
        let amount = format!("{} mm", number(self.radius));
        let Some(bad) = bad else {
            let few = "make them smaller or round fewer edges";
            let detail = if search.left < 0 {
                format!("the rounds of {amount} do not fit: one of them runs into another part of the body, or they run into each other; {few}")
            } else {
                format!("the rounds of {amount} do not fit together: they run into each other; {few}")
            };
            return Err(not_built("fillet", detail, self.summary));
        };
        let place = format!("a round of {amount} does not fit at {}", self.edge_name(bad.middle()?));
        if let Attempt::InTheWay(Feature { cavity, roles, .. }) = &search.answer {
            let what = if *cavity { "hole or pocket" } else { "boss" };
            let role = roles.iter().find(|r| *r != CAP).map_or("undefined", String::as_str);
            return Err(not_built(
                "fillet",
                format!("{place}: it runs over a {what} ({role}), which would be lost; make it smaller, or make the {what} after the fillet"),
                self.summary,
            ));
        }
        Err(not_built(
            "fillet",
            format!("{place}: it needs more room than the faces beside the edge have, or runs into another part of the body; make it smaller"),
            self.summary,
        ))
    }

    fn attempt(&self, edges: &[Shape]) -> Result<Attempt> {
        let what = format!("a round of {} mm on {} edge(s)", number(self.radius), edges.len());
        let build = || trace::in_time().and_then(|()| self.rounded(self.body, edges, self.names));
        let plain = trace::stage("round", build).inspect_err(|_| trace::tried(&*what, "not built"))?;
        let flaw = trace::stage("check", || round_flaw(self.body, &plain))?;
        trace::tried(
            &*what,
            match flaw {
                None => "sound",
                Some(Flaw::Unsound) => "unsound",
                Some(Flaw::Lost) => "a face is lost",
            },
        );
        let Some(flaw) = flaw else { return Ok(Attempt::Fits(Box::new(plain))) };
        match trace::stage("round without the holes", || self.around(edges, plain, flaw)) {
            // The way around did not build: the round is refused for what is wrong with OCCT's.
            Err(e) if !e.is_final() => {
                trace::tried(format!("{what}, its holes cut again"), "not built");
                Ok(Attempt::No)
            }
            other => other,
        }
    }

    /// Which edge does not fit: halves of the picked ones, as long as one of them does not fit either.
    fn culprit<'e>(&self, edges: &'e [Shape], search: &mut Search) -> Result<Option<&'e Shape>> {
        if let [one] = edges {
            return Ok(Some(one));
        }
        let (first, second) = edges.split_at(edges.len().div_ceil(2));
        for half in [first, second] {
            search.left -= 1;
            if search.left < 0 {
                return Ok(None);
            }
            let got = match self.attempt(half) {
                Ok(got) => got,
                Err(e) if e.is_final() => return Err(e),
                // Of all edges, one that takes no round.
                Err(_) if self.all && half.len() == 1 => continue,
                Err(_) => Attempt::No,
            };
            if matches!(got, Attempt::Fits(_)) {
                continue;
            }
            let Some(found) = self.culprit(half, search)? else { continue };
            // What is in the way of all the rounds together need not be at this edge.
            if half.len() == 1 {
                search.answer = got;
            }
            return Ok(Some(found));
        }
        Ok(None)
    }

    /// An edge in a message: its role, or where it is.
    fn edge_name(&self, mid: Vec3) -> String {
        let named = self.names.topology.edges.iter().find(|x| dist(x.midpoint, mid) < EPS);
        named.map_or_else(|| format!("the edge at {} mm", point_text(mid)), |x| x.role.clone())
    }

    /// OCCT's round on `picked` edges of `body`, its result named from OCCT's record and not checked.
    fn rounded(&self, body: &Body, picked: &[Shape], names: &FilletNames) -> Result<Rounded> {
        let mut builder = Fillet::new(&body.shape, &picked.iter().collect::<Vec<_>>(), self.radius)?;
        // OCCT leaves out an edge it cannot round without a word: a picked one is refused by name.
        if !self.all {
            for e in picked {
                if !builder.takes(e)? {
                    let named = Ask { names, ..*self }.edge_name(e.middle()?);
                    return Err(not_built(
                        "fillet",
                        format!("{named} takes no fillet: its faces meet smoothly along it, or it is a seam of one face"),
                        self.summary,
                    ));
                }
            }
        }
        let chain = builder.edges()?;
        let made = builder.shape()?;
        let faces = faces_of(&made)?;
        let places = Places::of(&faces);
        let mut roles: Vec<Option<String>> = vec![None; faces.len()];
        let at = |images: &[Shape]| images.iter().filter_map(|x| places.find(&faces, x)).collect::<Vec<_>>();
        let mut claim = |at: &[usize], role: &str| {
            for k in at {
                roles[*k].get_or_insert_with(|| role.to_owned());
            }
        };
        // A face of the input keeps its role, trimmed or as it was.
        let input_roles: HashMap<u32, &str> = names.topology.faces.iter().map(|f| (f.index, f.role.as_str())).collect();
        let mut images = Vec::new();
        for (k, f) in faces_of(&body.shape)?.iter().enumerate() {
            let now = match builder.image(f)? {
                Image::Gone => Vec::new(),
                Image::Same => at(std::slice::from_ref(f)),
                Image::Changed(now) => at(&now),
            };
            claim(&now, input_roles.get(&(k as u32)).map_or_else(|| format!("face:{k}"), |r| (*r).to_owned()).as_str());
            images.push(now);
        }
        // A round is named after the edge it replaced.
        for e in picked {
            let mid = e.middle()?;
            if let Some(edge) = names.topology.edges.iter().find(|x| dist(x.midpoint, mid) < EPS) {
                claim(&at(&builder.made_at(e)?), &names.blend.name(&edge.role));
            }
        }
        // A corner patch where rounds meet: after the corner it rounds.
        let mut raw = Vec::new();
        for (k, f) in faces.iter().enumerate() {
            let center = f.center()?;
            let role = roles[k].take().unwrap_or_else(|| {
                // Only a face around a corner: anything else the record did not explain stays numbered.
                nearest(names.topology.vertices.as_deref().unwrap_or_default(), center)
                    .filter(|c| dist(c.point, center) <= 2.0 * self.radius)
                    .map_or_else(|| format!("face:{k}"), |c| names.blend.name(&c.role))
            });
            raw.push(face(k, role, center, f.normal()?));
        }
        let mut from: HashMap<usize, Vec<usize>> = HashMap::new();
        for (i, e) in chain.iter().enumerate() {
            for k in at(&builder.made_at(e)?) {
                from.entry(k).or_default().push(i);
            }
        }
        let mut is_kept = vec![false; faces.len()];
        images.iter().flatten().for_each(|k| is_kept[*k] = true);
        let topology = named_topology(&made, raw)?;
        Ok(Rounded { body: Body::of(made), topology, images, made: (0..faces.len()).filter(|k| !is_kept[*k]).collect(), faces, chain: Chain::of(chain), from })
    }
}

/// The corner nearest a point.
fn nearest(corners: &[VertexInfo], p: Vec3) -> Option<&VertexInfo> {
    let mut best: Option<&VertexInfo> = None;
    for c in corners {
        if best.is_none_or(|b| dist(c.point, p) < dist(b.point, p)) {
            best = Some(c);
        }
    }
    best
}

/// A failure with a sentence of its own, which says that a way to build something is closed, not that it broke.
fn is_told(e: &Fault) -> bool {
    matches!(e, Fault::Told(_)) && !e.is_final()
}
