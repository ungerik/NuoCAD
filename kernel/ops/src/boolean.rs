//! Join, cut and intersect. Translated from src/kernel/replicad.ts: `boolean`, `runBoolean`, `mergedBoolean`,
//! `withSeams` and the checks of what OCCT answered (`saidByVolume`, `wrongPlainBoolean`, `misplaced`, `underFaces`); how
//! each limit was measured is written there.

use crate::body::Body;
use crate::fault::{Explain, Fault, Result, not_built, refused};
use crate::lost::lost_material;
use crate::names::{face, named_topology};
use crate::parts::{Places, faces_of, inside_any, normal_near, open_edge_count, solid_count};
use crate::screws::{SCREW_FUZZY_MM, WOUND_AGAINST, has_screws, wound_against};
use crate::trace;
use nuocad_kernel_api::{BooleanOperation, FaceOrigin, Topology, Vec3};
use nuocad_kernel_geom::vec3::along;
use nuocad_kernel_occt::{Boolean, BooleanKind, Code, Image, Kind, Shape, Shapes, clear_alerts, compound, face_on, shell, solid_of_shell};
use std::cell::OnceCell;

/// The angle (radians) under which faces a boolean leaves side by side are merged.
pub const UNIFY_ANGLE: f64 = 1e-3;
pub const WRONG_SOLID: &str = "the kernel answered a wrong solid where the bodies meet; take the last steps in another order, or do this one in two halves";
pub const UNRESOLVED: &str = "the result is not a valid solid (the kernel could not resolve where the bodies meet)";

const LOST_AT_HELIX: &str =
    "the kernel lost part of a body at the helical or twisted faces; make one of the bodies a little larger or smaller, or move it a little sideways";

pub fn word(kind: BooleanKind) -> &'static str {
    match kind {
        BooleanKind::Fuse => "fuse",
        BooleanKind::Cut => "cut",
        BooleanKind::Common => "common",
    }
}

/// A body that takes part, with its faces' names.
#[derive(Clone, Copy)]
pub struct Operand<'a> {
    pub body: &'a Body,
    pub roles: &'a [String],
}

/// What a boolean made: per face the name of the first operand's face it came from, those of the others merged into it, and
/// every face of an operand that is in it.
pub struct Made {
    pub body: Body,
    pub roles: Vec<Option<String>>,
    pub also: Vec<Vec<String>>,
    pub origins: Vec<FaceOrigin>,
}

pub struct Answer {
    /// None where nothing is left.
    pub body: Option<Body>,
    pub topology: Topology,
    pub pieces: usize,
    pub origins: Vec<FaceOrigin>,
}

pub fn boolean(operation: BooleanOperation, target: Operand, tools: &[Operand]) -> Result<Answer> {
    let name = match operation {
        BooleanOperation::Join => "join",
        BooleanOperation::Cut => "cut",
        BooleanOperation::Intersect => "intersect",
    };
    let summary = format!("{name} of 1 target and {} tool(s)", tools.len());
    if tools.is_empty() {
        return Err(refused("boolean", "no tool body to combine with", summary));
    }
    combined(operation, target, tools, &summary).explain("boolean", || summary.clone())
}

fn combined(operation: BooleanOperation, target: Operand, tools: &[Operand], summary: &str) -> Result<Answer> {
    // Only closed solids take part: a shell's faces would be dropped or swallowed without a word.
    for (k, x) in std::iter::once(&target).chain(tools).enumerate() {
        if solid_count(&x.body.shape)? == 0 {
            let which = if k == 0 { "the target".into() } else { format!("tool {k}") };
            return Err(refused("boolean", format!("{which} is not a closed solid"), summary));
        }
    }
    let sound = |made: &Made| -> Result<bool> { Ok(solid_count(&made.body.shape)? == 0 || made.body.is_valid()?) };
    // The names of the faces that several tools made one, before the target was intersected with them.
    let mut several: Vec<Option<String>> = Vec::new();
    let made = if let (BooleanOperation::Intersect, [first, others @ ..]) = (operation, tools)
        && !others.is_empty()
    {
        // The tools act as one body.
        let union = run(BooleanKind::Fuse, &[*first], others, true)?;
        let roles: Vec<String> = union.roles.iter().enumerate().map(|(k, r)| r.clone().unwrap_or_else(|| format!("face:{k}"))).collect();
        let mut made = run(BooleanKind::Common, &[target], &[Operand { body: &union.body, roles: &roles }], true)?;
        // Of a face the union made of several tools', the result may hold a part of any: none is noted as merged there, and a
        // face that has its name is marked.
        several = union.roles.iter().zip(&union.also).filter(|(_, also)| !also.is_empty()).map(|(r, _)| r.clone()).collect();
        for more in &mut made.also {
            more.retain(|r| !several.iter().any(|s| s.as_ref() == Some(r)));
        }
        made.origins = through_union(&made.origins, &union.origins);
        made
    } else {
        let kind = match operation {
            BooleanOperation::Join => BooleanKind::Fuse,
            BooleanOperation::Cut => BooleanKind::Cut,
            BooleanOperation::Intersect => BooleanKind::Common,
        };
        let made = run(kind, &[target], tools, true)?;
        // Merging the faces that lie side by side breaks a sound result now and then (a wall of many short flat sides joined
        // to a block): it is kept with its faces unmerged.
        if trace::check("the merged result is a valid solid", sound(&made)?) { made } else { run(kind, &[target], tools, false)? }
    };
    let pieces = solid_count(&made.body.shape)?;
    if pieces == 0 {
        return Ok(Answer { body: None, topology: Topology { vertices: Some(Vec::new()), ..Topology::default() }, pieces, origins: Vec::new() });
    }
    if !made.body.is_valid()? {
        return Err(not_built("boolean", UNRESOLVED, summary));
    }
    // It is sound: what OCCT warned of is no cause of a later failure.
    clear_alerts();
    let topology = trace::stage("name the parts", || named(&made, &several))?;
    Ok(Answer { body: Some(made.body), topology, pieces, origins: made.origins })
}

/// The parts of what a boolean made under their names. A face named in `several` had that name on more than one tool.
fn named(made: &Made, several: &[Option<String>]) -> Result<Topology> {
    let mut faces = Vec::new();
    for (k, f) in faces_of(&made.body.shape)?.iter().enumerate() {
        let role = made.roles[k].clone();
        let mixed = role.is_some() && several.contains(&role);
        let mut named = face(k, role.unwrap_or_else(|| format!("face:{k}")), f.center()?, f.normal()?);
        named.also = Some(made.also[k].clone()).filter(|also| !also.is_empty());
        named.mixed = mixed.then_some(true);
        faces.push(named);
    }
    named_topology(&made.body.shape, faces)
}

/// The origins of an intersection's faces, those of the tools' union followed to the tools themselves.
fn through_union(made: &[FaceOrigin], union: &[FaceOrigin]) -> Vec<FaceOrigin> {
    let follow = |o: &FaceOrigin| -> Vec<FaceOrigin> {
        if o.input == 0 {
            return vec![*o];
        }
        // The union's inputs are the tools, which the request counts from 1.
        union.iter().filter(|u| u.face == o.from).map(|u| FaceOrigin { face: o.face, input: u.input + 1, from: u.from }).collect()
    };
    made.iter().flat_map(follow).collect()
}

/// A boolean that OCCT answered, valid before its faces are merged: merging the faces of what it could not resolve reads
/// past an array, which ends the instance, or takes minutes.
fn built(
    kind: BooleanKind,
    args: &[&Shape],
    tools: &[&Shape],
    fuzzy: f64,
    merge: bool,
    errors: impl Fn() -> Fault,
    invalid: impl Fn() -> Fault,
) -> Result<Boolean> {
    let mut builder =
        trace::stage("intersect", || Boolean::new(kind, args, tools, fuzzy, true)).map_err(|e| if e.code == Code::NotBuilt { errors() } else { e.into() })?;
    let bare = builder.shape()?;
    trace::built(&bare);
    if !trace::check(format!("the {} is a valid shape", word(kind)), trace::stage("check", || bare.is_valid())?) {
        return Err(invalid());
    }
    trace::stage("merge", || builder.simplify(merge, UNIFY_ANGLE))?;
    Ok(builder)
}

/// The join of two shapes a feature is made of, refused as `invalid` says where OCCT could not resolve it.
pub fn merged_fuse(a: &Shape, b: &Shape, invalid: impl Fn() -> Fault) -> Result<Shape> {
    merged(BooleanKind::Fuse, a, b, invalid)
}

/// The same for any boolean of two shapes, its faces merged.
pub fn merged(kind: BooleanKind, a: &Shape, b: &Shape, invalid: impl Fn() -> Fault) -> Result<Shape> {
    let made = built(kind, &[a], &[b], 0.0, true, &invalid, &invalid)?.shape()?;
    clear_alerts();
    Ok(made)
}

/// One boolean of `args` with `tools`. `merge`: whether faces side by side on one surface become one.
pub fn run(kind: BooleanKind, args: &[Operand], tools: &[Operand], merge: bool) -> Result<Made> {
    run_with(kind, args, tools, merge, false)
}

/// The same for a caller that knows that no two of the bodies overlap: a volume that says so is believed.
pub fn run_apart(kind: BooleanKind, args: &[Operand], tools: &[Operand], merge: bool) -> Result<Made> {
    run_with(kind, args, tools, merge, true)
}

fn run_with(kind: BooleanKind, args: &[Operand], tools: &[Operand], merge: bool, apart: bool) -> Result<Made> {
    let shapes = |of: &[Operand]| of.iter().map(|x| x.body.shape.clone()).collect::<Shapes>();
    let (a, t) = (shapes(args), shapes(tools));
    let name = word(kind);
    let errors = || Fault::Plain(format!("the {name} did not build (OCCT reported errors)"));
    let invalid = || not_built("boolean", UNRESOLVED, format!("a {name}"));
    let mut helical = false;
    for x in args.iter().chain(tools) {
        helical = helical || has_screws(&x.body.shape)?;
    }
    let with_helix = || format!("a {name} with a helical body");
    // All of them: the boolean crosses its tools with each other too.
    if helical && wound_against(&a.iter().chain(&t).collect::<Vec<_>>())? {
        return Err(refused("boolean", WOUND_AGAINST, with_helix()));
    }
    let fuzzy = if helical { SCREW_FUZZY_MM } else { 0.0 };
    let mut builder = built(kind, &a.iter().collect::<Vec<_>>(), &t.iter().collect::<Vec<_>>(), fuzzy, merge, errors, invalid)?;
    if helical {
        // A helical body's end that is flush with a flat face leaves its edge inside that face, where it bounds nothing, and
        // the body would read as open.
        builder.drop_internals()?;
    }
    let answer = builder.shape()?;
    let mut whole = None;
    if merge {
        let mut bare = false;
        for f in answer.explore(Kind::Face)? {
            bare |= is_edgeless(&f)?;
        }
        if bare {
            whole = with_seams(&answer)?;
            if whole.is_none() {
                return run_with(kind, args, tools, false, apart);
            }
        }
    }
    let faces = faces_of(&answer)?;
    let body = Body::of(whole.unwrap_or(answer));
    if helical {
        let [x, y] = [args, tools].map(|side| side.iter().map(|x| x.body).collect::<Vec<_>>());
        // The volume is not enough: kernel/geom/src/doubts.rs.
        let kept = trace::stage("compare", || Ok::<_, Fault>(allowed(kind, &x, &y, &body)? && !lost_material(kind, &x, &y, &body)?))?;
        if !trace::check(format!("the {name} lost nothing at the helical faces"), kept) {
            return Err(not_built("boolean", LOST_AT_HELIX, with_helix()));
        }
    } else if let [target] = args
        && !trace::check(format!("the {name} left what the volumes allow"), trace::stage("compare", || is_right(kind, target.body, tools, &body, apart))?)
    {
        return Err(not_built("boolean", WRONG_SOLID, format!("a {name}")));
    }
    let mut made = Made { body, roles: vec![None; faces.len()], also: vec![Vec::new(); faces.len()], origins: Vec::new() };
    let places = Places::of(&faces);
    trace::stage("name", || -> Result<()> {
        for (input, x) in args.iter().chain(tools).enumerate() {
            for (k, f) in faces_of(&x.body.shape)?.iter().enumerate() {
                let role = x.roles.get(k).cloned().unwrap_or_else(|| format!("face:{k}"));
                let images = match builder.image(input, f)? {
                    Image::Gone => continue,
                    // Not modified and not deleted: the face is in the result as it was.
                    Image::Same => vec![f.clone()],
                    Image::Changed(images) => images,
                };
                for image in images {
                    let Some(at) = places.find(&faces, &image) else { continue };
                    made.origins.push(FaceOrigin { face: at as u32, input: input as u32, from: k as u32 });
                    match &made.roles[at] {
                        None => made.roles[at] = Some(role.clone()),
                        Some(first) if *first != role && !made.also[at].contains(&role) => made.also[at].push(role.clone()),
                        _ => {}
                    }
                }
            }
        }
        Ok(())
    })?;
    Ok(made)
}

/// Whether a face has no edge at all. Merging the faces of a ring cut open and joined whole again leaves it so: OCCT makes
/// no triangles for it, and a later cut of it can answer nothing.
fn is_edgeless(face: &Shape) -> Result<bool> {
    Ok(face.explore(Kind::Edge)?.is_empty())
}

/// `shape` with each solid that is one edgeless face made again with its seams, its faces in the same order; none when an
/// edgeless face is one of several of its solid, or cannot be made again.
fn with_seams(shape: &Shape) -> Result<Option<Shape>> {
    let mut solids = Vec::new();
    for solid in shape.explore(Kind::Solid)? {
        let faces = solid.explore(Kind::Face)?;
        let mut bare = false;
        for f in &faces {
            bare |= is_edgeless(f)?;
        }
        match &faces[..] {
            _ if !bare => solids.push(solid),
            [one] => match face_on(one, None) {
                Ok(face) => solids.push(solid_of_shell(&shell([&face])?)?),
                Err(e) if e.code == Code::NotBuilt => return Ok(None),
                Err(e) => return Err(e.into()),
            },
            _ => return Ok(None),
        }
    }
    Ok(Some(if solids.len() == 1 { solids.remove(0) } else { compound(&solids)? }))
}

/// What a boolean's volume says of its operands.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Said {
    Overlap,
    /// None meets another.
    Apart,
    /// One lies wholly in the other.
    Within,
}

/// How exact OCCT's volumes are, as a share of the body's; and how far past a limit a volume is out of the question.
const VOLUME_EXACT: f64 = 1e-5;
const IMPOSSIBLE: f64 = 1e-2;
/// The least overlap a result is called wrong for, as a share of the most that can be left, and the fewest of the places
/// asked that have to lie in it.
const LEAST_WRONG: f64 = 1e-4;
const FEWEST_PLACES: f64 = 3.0;
/// How many places in a body tell whether it lies as the volume says, how many are looked at to find them in its box, and
/// how many under its faces.
const PLACES_INSIDE: usize = 32;
const PLACES_ASKED: usize = 300;
const PLACES_SPREAD: usize = 3000;
/// The least share of its box a body has to fill for places spread over the box to be worth asking.
const FILLED: f64 = 0.25;
/// How thick a body is made to ask it for places, if it is thinner (mm): a place has to lie further than ON_WALL_MM from
/// every wall.
const ASKED_THICK_MM: f64 = 0.1;
/// How near a wall OCCT takes a point for one on it (0.001 mm), and a little more.
pub const ON_WALL_MM: f64 = 1.2e-3;
/// How far along each side of the box the next place lies: numbers whose multiples fill a box evenly, in no row.
const EVEN: [f64; 3] = [0.8191725133961645, 0.6710436067037893, 0.5497004779019703];
const GOLDEN: f64 = 0.6180339887498949;

/// What the volume says; none where no such bodies leave it. `beyond`: how far past the bodies' limits, as a share of
/// `all`, is out of the question.
fn said_by_volume(kind: BooleanKind, args: &[f64], tools: &[f64], v: f64, beyond: f64, all: f64) -> Option<Said> {
    let (own, sum): (f64, f64) = (args.iter().sum(), tools.iter().sum());
    let (least, most) = match kind {
        BooleanKind::Fuse => (args.iter().chain(tools).copied().fold(f64::NEG_INFINITY, f64::max), own + sum),
        BooleanKind::Cut => (own - sum, own),
        BooleanKind::Common => (0.0, own.min(sum)),
    };
    if v < least - beyond * all || v > most + beyond * all {
        return None;
    }
    let (apart, within) = match kind {
        BooleanKind::Fuse => (most, least),
        BooleanKind::Cut => (most, 0.0),
        BooleanKind::Common => (least, most),
    };
    // Beyond a limit by less than that, a volume is as good as at it.
    let at = |limit: f64| (if limit == most { limit - v } else { v - limit }) <= VOLUME_EXACT * all;
    Some(if at(apart) {
        Said::Apart
    } else if at(within) {
        Said::Within
    } else {
        Said::Overlap
    })
}

/// Whether a boolean of helical bodies leaves a volume that such bodies can leave.
fn allowed(kind: BooleanKind, args: &[&Body], tools: &[&Body], made: &Body) -> Result<bool> {
    let volumes = |of: &[&Body]| of.iter().map(|b| Ok(b.volume()?.0)).collect::<Result<Vec<f64>>>();
    let (a, t) = (volumes(args)?, volumes(tools)?);
    let v = if solid_count(&made.shape)? == 0 { 0.0 } else { made.volume()?.0 };
    let all = a.iter().chain(&t).sum();
    Ok(said_by_volume(kind, &a, &t, v, VOLUME_EXACT, all).is_some())
}

/// The most volume a boolean's result can have, which its volume's error goes by.
fn most_left(kind: BooleanKind, target: f64, tools: &[f64]) -> f64 {
    let others: f64 = tools.iter().sum();
    match kind {
        BooleanKind::Fuse => target + others,
        BooleanKind::Cut => target,
        BooleanKind::Common => target.min(others),
    }
}

/// Whether a boolean of one body with others, all with none but analytic faces, is no wrong solid: OCCT now and then loses a
/// body at a round wall and answers a valid solid of the wrong size, with no error. Its volume is held against the
/// operands' own, and where it says that they don't meet, or that one lies in the other, the bodies are asked at places
/// spread over where their boxes overlap.
fn is_right(kind: BooleanKind, target: &Body, tools: &[Operand], made: &Body, apart: bool) -> Result<bool> {
    let bodies: Vec<&Body> = std::iter::once(target).chain(tools.iter().map(|x| x.body)).collect();
    // The volume takes seconds for free-form faces.
    for b in &bodies {
        for f in faces_of(&b.shape)? {
            if !f.surface()?.is_analytic() {
                return Ok(true);
            }
        }
    }
    // Now and then a face is missing, and the checker calls the open rest a valid solid.
    if open_edge_count(&made.shape)? > 0 {
        return Ok(false);
    }
    let volumes = bodies.iter().map(|b| Ok(b.volume()?.0)).collect::<Result<Vec<f64>>>()?;
    let nothing = solid_count(&made.shape)? == 0;
    let v = if nothing { 0.0 } else { made.volume()?.0 };
    let all = most_left(kind, volumes[0], &volumes[1..]);
    let said = match said_by_volume(kind, &volumes[..1], &volumes[1..], v, IMPOSSIBLE, all) {
        None => return Ok(false),
        // An inside out body has no volume to compare.
        Some(Said::Overlap) => return Ok(true),
        Some(_) if !(all > 0.0) => return Ok(true),
        Some(Said::Apart) if apart => return Ok(true),
        Some(said) => said,
    };
    let mut thinnest = f64::INFINITY;
    for b in &bodies {
        thinnest = thinnest.min(b.thickness()?);
    }
    if thinnest > 0.0 && thinnest < ASKED_THICK_MM {
        // Asked of larger copies, whose places are the same ones.
        let by = ASKED_THICK_MM / thinnest;
        let larger = [by, 0.0, 0.0, 0.0, 0.0, by, 0.0, 0.0, 0.0, 0.0, by, 0.0];
        let copies = bodies.iter().map(|b| Ok(Body::of(b.shape.transformed(&larger)?))).collect::<Result<Vec<_>>>()?;
        return Ok(!misplaced(kind, &copies.iter().collect::<Vec<_>>(), nothing, said)?);
    }
    Ok(!misplaced(kind, &bodies, nothing, said)?)
}

type Box3 = [[f64; 2]; 3];

/// A body to ask, with what each question needs of it.
struct Asked<'a> {
    body: &'a Body,
    volume: f64,
    /// Solid by solid: OCCT finds no point in a compound, which is what a boolean leaves.
    solids: Shapes,
    bounds: OnceCell<Box3>,
}

impl Asked<'_> {
    fn bounds(&self) -> Result<Box3> {
        if let Some(known) = self.bounds.get() {
            return Ok(*known);
        }
        let [low, high] = self.body.shape.bounds()?;
        Ok(*self.bounds.get_or_init(|| std::array::from_fn(|k| [low[k], high[k]])))
    }
}

/// Whether the bodies themselves speak against what a boolean's volume says of them. `nothing`: the boolean left nothing.
fn misplaced(kind: BooleanKind, bodies: &[&Body], nothing: bool, said: Said) -> Result<bool> {
    let mut asked = Vec::new();
    for body in bodies {
        asked.push(Asked { body, volume: body.volume()?.0, solids: body.shape.explore(Kind::Solid)?, bounds: OnceCell::new() });
    }
    let volumes: Vec<f64> = asked.iter().map(|x| x.volume).collect();
    let all = most_left(kind, volumes[0], &volumes[1..]);
    let largest = (1..asked.len()).fold(0, |x, y| if volumes[y] > volumes[x] { y } else { x });
    let much = |a: &Asked, others: &[&Asked], bounds: Box3, inside: bool| much(a, others, bounds, inside, nothing, all);
    // Whether two bodies overlap: asked where their boxes do, first of the smaller one.
    let meet = |x: &Asked, y: &Asked| -> Result<bool> {
        let (a, b) = if x.volume < y.volume { (x, y) } else { (y, x) };
        let (own, other) = (a.bounds()?, b.bounds()?);
        much(a, &[b], std::array::from_fn(|k| [own[k][0].max(other[k][0]), own[k][1].min(other[k][1])]), true)
    };
    let (target, tools) = (&asked[0], &asked[1..]);
    if if nothing { kind == BooleanKind::Common } else { said == Said::Apart } {
        for t in tools {
            if meet(t, target)? {
                return Ok(true);
            }
        }
        if kind == BooleanKind::Fuse {
            for (i, t) in tools.iter().enumerate() {
                for u in &tools[i + 1..] {
                    if meet(t, u)? {
                        return Ok(true);
                    }
                }
            }
        }
        return Ok(false);
    }
    // Within: a cut's target in its tools, an intersection's smaller side in the other, all that is joined in the largest.
    if kind == BooleanKind::Cut || (kind == BooleanKind::Common && largest != 0) {
        return much(target, &tools.iter().collect::<Vec<_>>(), target.bounds()?, false);
    }
    for (k, x) in asked.iter().enumerate() {
        if k != largest && much(x, &[&asked[largest]], x.bounds()?, false)? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Whether enough of the places of `a` in a box lie in one of `others` too (`inside`), or in none of them: as many as make
/// the overlap (or what is left over) more than the volume can have missed.
fn much(a: &Asked, others: &[&Asked], bounds: Box3, inside: bool, nothing: bool, all: f64) -> Result<bool> {
    if bounds.iter().any(|[low, high]| !(high - low > 2.0 * ON_WALL_MM)) {
        return Ok(false);
    }
    let space = |b: &Box3| b.iter().fold(1.0, |v, [low, high]| v * (high - low));
    let mut mine = a.solids.clone();
    let mut rest: Shapes = others.iter().flat_map(|x| x.solids.iter().cloned()).collect();
    let (mut within, mut found) = (0, 0.0);
    // `share`: of all places asked, the volume each stands for.
    let mut wrong = |p: Vec3, share: f64, within: &mut usize, found: &mut f64| -> Result<bool> {
        trace::in_time()?;
        if !inside_any(&mut mine, p)? {
            return Ok(false);
        }
        *within += 1;
        if inside_any(&mut rest, p)? != inside {
            return Ok(false);
        }
        for x in mine.iter().chain(&rest) {
            let far = x.point_distance(p)?;
            if far > 0.0 && far <= ON_WALL_MM {
                return Ok(false);
            }
        }
        *found += 1.0;
        Ok(*found >= if nothing { 1.0 } else { FEWEST_PLACES.max(LEAST_WRONG * all / share) })
    };
    if a.volume / space(&a.bounds()?) >= FILLED {
        let mut i = 0;
        while i < PLACES_ASKED && within < PLACES_INSIDE {
            let p = std::array::from_fn(|k| bounds[k][0] + (bounds[k][1] - bounds[k][0]) * ((0.5 + (i + 1) as f64 * EVEN[k]) % 1.0));
            if wrong(p, space(&bounds) / (i + 1) as f64, &mut within, &mut found)? {
                return Ok(true);
            }
            i += 1;
        }
    }
    if within >= PLACES_INSIDE {
        return Ok(false);
    }
    (within, found) = (0, 0.0);
    let mut asked = 0;
    // Under the faces, up to twice the body's thickness deep: in a thin body nearly all of those places lie inside.
    let thick = a.body.thickness()?;
    let faces = faces_of(&a.body.shape)?;
    let areas = faces.iter().map(Shape::area).collect::<nuocad_kernel_occt::Result<Vec<_>>>()?;
    let total: f64 = areas.iter().sum();
    for i in 1..=PLACES_SPREAD {
        let step = i as f64;
        // Over all of the faces from the first places on: the asking ends when enough of them lay inside.
        let (mut k, mut left) = (0, ((step * GOLDEN) % 1.0) * total);
        while k + 1 < faces.len() && left >= areas[k] {
            left -= areas[k];
            k += 1;
        }
        let [s, t, deep] = EVEN.map(|x| (0.5 + step * x) % 1.0);
        let at = faces[k].face_point(s, t)?;
        let p = along(at, normal_near(&faces[k], at)?, -2.0 * deep * thick);
        if bounds.iter().zip(p).any(|([low, high], x)| x < *low || x > *high) {
            continue;
        }
        if wrong(p, a.volume / step, &mut within, &mut found)? {
            return Ok(true);
        }
        asked += 1;
        if within >= PLACES_INSIDE || asked >= PLACES_ASKED {
            return Ok(false);
        }
    }
    Ok(false)
}
