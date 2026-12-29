//! A solid hollowed out, leaving walls. Translated from src/kernel/replicad.ts: `solidWalls`, `shellPieceOrder` and
//! `shelledShape`; how each limit was measured is written there. OCCT's offsets answer walls that cross or bulge, or that
//! left a room solid, with success: `ways` lists how a wall is built, and `check` judges each by what a shell is.

mod check;
mod limits;
mod source;
mod ways;

use crate::body::Body;
use crate::boolean::{Operand, run};
use crate::fault::{Explain, Fault, Result, missing, not_built, refused};
use crate::fillet::OPEN_BODY;
use crate::inferred;
use crate::measure::volume_of;
use crate::names::{face, number_duplicates_by, plain_topology, with_names};
use crate::parts::{Places, open_edge_count, size_of, solid_count, together};
use crate::skins::smooth_chain;
use crate::trace;
use check::{Explained, Part, checked};
use limits::{CROWD, Touching, crowded_holes, is_drilled_tip, pinched_cone, walls_touch};
use nuocad_kernel_api::{FaceInfo, FaceOrigin, History, NameRule, ShellDirection, ShellNames, ShellOptions, Topology, Vec3};
use nuocad_kernel_geom::js::{number, to_precision};
use nuocad_kernel_geom::shell_samples::Side;
use nuocad_kernel_geom::vec3::along;
use nuocad_kernel_occt::{BooleanKind, Kind, Shape, Shapes};
use source::{Source, has_tip, round_radius, solids_meet};
use std::cell::OnceCell;
use std::cmp::Ordering;
use std::collections::HashMap;
use ways::{DETOURS, Wanted};

/// How far a point of a shell may lie from where its wall puts it.
const SHELL_TOL: f64 = 1e-4;
/// The thinnest wall (mm).
const MIN_SHELL_MM: f64 = 1e-3;
/// How near (mm) the walls' thickness is to a round's radius where OCCT's plain offset can fail on what is left of its far
/// side: seen up to 0.0005 mm.
const NEAR_ROUND: f64 = 0.002;

/// How much nearer than `t` a wall's other side may be measured.
fn slack(t: f64) -> f64 {
    SHELL_TOL.max(1e-5 * t)
}

/// A length to six digits.
fn short(x: f64) -> String {
    number(to_precision(x, 6).parse().unwrap_or(x))
}

pub struct Shelled {
    pub built: (Shape, Topology),
    pub pieces: usize,
    pub history: History,
}

/// One piece of the result: the name of each of its faces, and the face of the body it goes with.
struct Piece {
    shape: Shape,
    roles: Vec<String>,
    from: Vec<Vec<usize>>,
}

/// The body hollowed out, the faces `open` opened. A body in several pieces is hollowed in those the opened faces are on, in
/// all when none is opened.
pub fn shell(body: &Body, open: &[u32], options: ShellOptions, names: Option<ShellNames>) -> Result<Shelled> {
    let ShellOptions { thickness, direction, tangent_chain } = options;
    let way = match direction {
        ShellDirection::Inside => "inside",
        ShellDirection::Outside => "outside",
        ShellDirection::Both => "both",
    };
    let count = if open.len() == 1 { "1 opened face".to_owned() } else { format!("{} opened faces", open.len()) };
    let summary = format!("walls of {} mm {way}, {count}", number(thickness));
    if !(thickness.is_finite() && thickness >= MIN_SHELL_MM) {
        return Err(refused("shell", format!("the thickness must be finite and at least {} mm", number(MIN_SHELL_MM)), summary));
    }
    let made = || -> Result<Shelled> {
        if solid_count(&body.shape)? == 0 {
            return Err(refused("shell", OPEN_BODY, &summary));
        }
        for f in crate::parts::faces_of(&body.shape)? {
            if crate::measure::is_screw(&f)? {
                return Err(refused(
                    "shell",
                    "the body has a modeled thread or coil, whose faces the kernel cannot offset; shell it before the thread is cut",
                    &summary,
                ));
            }
        }
        let rule = |before: &str| NameRule { before: before.into(), after: ")".into() };
        let names = match names {
            Some(names) => names,
            None => ShellNames { topology: plain_topology(&body.shape)?, inner: rule("inner("), opening: rule("opening(") },
        };
        let faces = body.shape.explore(Kind::Face)?;
        let roles = names.topology.faces.iter().map(|f| (f.index, f.role.clone())).collect();
        let ask = Ask { shape: &body.shape, faces, names: &names, roles, thickness, direction, summary: &summary };
        let mut picked = Vec::new();
        for k in open.iter().map(|k| *k as usize) {
            if k >= ask.faces.len() {
                return Err(missing("shell", format!("the body has no face {k} (it has {})", ask.faces.len()), &summary));
            }
            if !picked.contains(&k) {
                picked.push(k);
            }
        }
        ask.shelled(&picked, tangent_chain)
    };
    made().explain("shell", || summary.clone())
}

/// What was asked for, with the body's faces.
struct Ask<'a> {
    shape: &'a Shape,
    faces: Shapes,
    names: &'a ShellNames,
    roles: HashMap<u32, String>,
    thickness: f64,
    direction: ShellDirection,
    summary: &'a str,
}

impl Ask<'_> {
    fn role_of(&self, k: usize) -> String {
        self.roles.get(&(k as u32)).cloned().unwrap_or_else(|| format!("face:{k}"))
    }

    fn shelled(&self, picked: &[usize], tangent_chain: bool) -> Result<Shelled> {
        let count = self.faces.len();
        if picked.len() == count {
            return Err(refused("shell", "opening every face leaves no walls: open fewer faces, or none for a closed hollow body", self.summary));
        }
        let opened = if tangent_chain && !picked.is_empty() { smooth_chain(self.shape, picked)? } else { picked.to_vec() };
        if opened.len() == count {
            return Err(refused(
                "shell",
                "tangent_chain opens every face of this body, leaving no walls: turn it off to open only the picked faces",
                self.summary,
            ));
        }
        let places = Places::of(&self.faces);
        let mut pieces = Vec::new();
        for solid in self.shape.explore(Kind::Solid)? {
            pieces.push(self.piece(solid, &places, &opened)?);
        }
        // The pieces of a body are shelled each on its own: walls grown outward must not run into another piece.
        if self.direction != ShellDirection::Inside {
            for (i, a) in pieces.iter().enumerate() {
                for b in &pieces[i + 1..] {
                    if solids_meet(&a.shape, &b.shape)? {
                        let grown = if self.direction == ShellDirection::Both { "to both sides" } else { "outward" };
                        let detail = format!(
                            "the body is in {} pieces, and walls of {} mm grown {grown} on one run into another; use direction inside, make them thinner, or shell the pieces as bodies of their own",
                            pieces.len(),
                            number(self.thickness)
                        );
                        return Err(not_built("shell", detail, self.summary));
                    }
                }
            }
        }
        let made = together(&pieces.iter().map(|p| p.shape.clone()).collect::<Vec<_>>())?;
        let faces = made.explore(Kind::Face)?;
        let (roles, from): (Vec<_>, Vec<_>) = pieces.into_iter().flat_map(|p| p.roles.into_iter().zip(p.from)).unzip();
        if roles.len() != faces.len() {
            return Err(not_built("shell", "the walls do not carry the faces they were built with", self.summary));
        }
        let mut raw = Vec::new();
        for (k, (f, role)) in faces.iter().zip(roles).enumerate() {
            raw.push(face(k, role, f.center()?, f.normal()?));
        }
        let order = self.piece_order(&raw, &faces, &opened)?;
        number_duplicates_by(&mut raw, |a, b| order.compare(a, b));
        let topology = with_names(&made, raw)?;
        let origin = |(face, from): (usize, &Vec<usize>)| {
            from.iter().map(move |from| FaceOrigin { face: face as u32, input: 0, from: *from as u32 }).collect::<Vec<_>>()
        };
        let history = inferred(from.iter().enumerate().flat_map(origin).collect());
        Ok(Shelled { pieces: solid_count(&made)?, built: (made, topology), history })
    }

    /// One solid of the body with its walls, or as it is where none of its faces is opened and others are.
    fn piece(&self, solid: Shape, places: &Places, opened: &[usize]) -> Result<Piece> {
        let faces = solid.explore(Kind::Face)?;
        let index = faces.iter().map(|f| places.find(&self.faces, f).ok_or_else(|| Fault::Plain("a face of a solid is not the body's".into())));
        let index = index.collect::<Result<Vec<_>>>()?;
        let (open, walls): (Vec<usize>, Vec<usize>) = (0..faces.len()).partition(|k| opened.contains(&index[*k]));
        if !opened.is_empty() && open.is_empty() {
            return Ok(Piece { shape: solid, roles: index.iter().map(|k| self.role_of(*k)).collect(), from: index.iter().map(|k| vec![*k]).collect() });
        }
        if walls.is_empty() {
            return Err(refused("shell", "opening every face of a piece of the body leaves it no walls: open fewer faces", self.summary));
        }
        let src = Source::of(solid, faces, index, open, walls)?;
        match self.direction {
            ShellDirection::Inside => self.side(&src, self.thickness, Side::Inward),
            ShellDirection::Outside => self.side(&src, self.thickness, Side::Outward),
            ShellDirection::Both => {
                // Half to each side: the two walls meet all over the body's own faces, which end up inside the joined one.
                let half = self.thickness / 2.0;
                let (grown, cavity) = (self.side(&src, half, Side::Outward)?, self.side(&src, half, Side::Inward)?);
                let (a, b) = (Body::of(grown.shape), Body::of(cavity.shape));
                let joined = run(BooleanKind::Fuse, &[Operand { body: &a, roles: &grown.roles }], &[Operand { body: &b, roles: &cavity.roles }], true)?;
                let (whole, sum) = (joined.body.volume()?.0, volume_of(&a.shape)?.0 + volume_of(&b.shape)?.0);
                let sound = joined.body.is_valid()? && open_edge_count(&joined.body.shape)? == 0 && !((whole - sum).abs() > 1e-6 * sum);
                let roles: Vec<String> = joined.roles.iter().flatten().cloned().collect();
                if !trace::check("the walls inside and outside the faces are joined", sound && roles.len() == joined.roles.len()) {
                    let detail =
                        format!("the kernel cannot join the {} mm walls inside and outside the body's faces; use direction inside or outside", number(half));
                    return Err(not_built("shell", detail, self.summary));
                }
                let mut from: Vec<Vec<usize>> = vec![Vec::new(); roles.len()];
                for o in &joined.origins {
                    for k in &[&grown.from, &cavity.from][o.input as usize][o.from as usize] {
                        if !from[o.face as usize].contains(k) {
                            from[o.face as usize].push(*k);
                        }
                    }
                }
                Ok(Piece { shape: joined.body.shape, roles, from })
            }
        }
    }

    /// The walls of `t` to one side, each face named.
    fn side(&self, src: &Source, t: f64, side: Side) -> Result<Piece> {
        let (shape, parts) = Walls { ask: self, src, t, side }.built()?;
        let role = |x: &Explained| {
            let role = self.role_of(src.index[x.face]);
            match x.part {
                Part::Rim => role,
                Part::Opening => self.names.opening.name(&role),
                // The side that looks out is the body's own.
                part if (part == Part::Offset) == (side == Side::Outward) => role,
                _ => self.names.inner.name(&role),
            }
        };
        Ok(Piece { shape, roles: parts.iter().map(role).collect(), from: parts.iter().map(|x| vec![src.index[x.face]]).collect() })
    }

    fn piece_order(&self, raw: &[FaceInfo], faces: &[Shape], opened: &[usize]) -> Result<PieceOrder> {
        let mut count: HashMap<&str, usize> = HashMap::new();
        raw.iter().for_each(|f| *count.entry(&f.role).or_default() += 1);
        let mut mids: HashMap<String, Vec<Vec3>> = HashMap::new();
        for k in opened {
            let role = self.role_of(*k);
            if count.get(role.as_str()).is_some_and(|n| *n > 1) {
                mids.insert(role, self.faces[*k].explore(Kind::Edge)?.iter().map(Shape::middle).collect::<nuocad_kernel_occt::Result<_>>()?);
            }
        }
        let mut keys = Vec::new();
        for f in raw {
            if count[f.role.as_str()] < 2 {
                keys.push((usize::MAX, 0.0));
                continue;
            }
            let own = &faces[f.index as usize];
            let mut edge = usize::MAX;
            for (k, p) in mids.get(&f.role).into_iter().flatten().enumerate() {
                if own.point_distance(*p)? < SHELL_TOL {
                    edge = k;
                    break;
                }
            }
            keys.push((edge, size_of(own)?));
        }
        Ok(PieceOrder(keys))
    }
}

/// The order the pieces of one face are numbered in, the same at every thickness. The rims an opened face leaves, one round
/// its outline and one round each hole in it, may have one centre, which leaves nothing to order them by but the last
/// digits: they go by the first of the face's own edges on each, in the face's order of them, which neither the thickness
/// nor a turn of the body changes. Other pieces go by their centres, equal up to rounding taken as equal, then the larger
/// first. Per face that edge and the size.
struct PieceOrder(Vec<(usize, f64)>);

impl PieceOrder {
    fn compare(&self, a: &FaceInfo, b: &FaceInfo) -> Ordering {
        // Cut off between round numbers, where no drawn part has its centre.
        #[expect(clippy::approx_constant, reason = "any number that is not round")]
        let cell = |x: f64| (x / 1e-5 + 0.3183).floor();
        let (x, y) = (self.0[a.index as usize], self.0[b.index as usize]);
        let by_place = || a.center.iter().zip(&b.center).map(|(p, q)| cell(*p).total_cmp(&cell(*q))).find(|o| o.is_ne()).unwrap_or(Ordering::Equal);
        x.0.cmp(&y.0).then_with(by_place).then_with(|| cell(y.1).total_cmp(&cell(x.1)))
    }
}

/// Walls of `t` on one side of a solid.
struct Walls<'a> {
    ask: &'a Ask<'a>,
    src: &'a Source,
    t: f64,
    side: Side,
}

/// An opened face and a wall that run smoothly into each other.
struct Tangent {
    open: usize,
    wall: usize,
}

impl Walls<'_> {
    fn text(&self, k: usize) -> String {
        self.ask.role_of(self.src.index[k])
    }
    fn texts(&self, some: &[usize]) -> String {
        some.iter().map(|k| self.text(*k)).collect::<Vec<_>>().join(", ")
    }
    fn fails(&self, detail: String) -> Fault {
        not_built("shell", detail, self.ask.summary)
    }
    /// How near the thickness is to the radius of a round.
    fn gap(&self, k: usize) -> Result<f64> {
        Ok((round_radius(&self.src.faces[k], self.side)? - self.t).abs())
    }

    /// The walls by the first way that makes them right, each face explained; a failure that says why none does.
    fn built(&self) -> Result<(Shape, Vec<Explained>)> {
        let Self { src, t, side, .. } = *self;
        let mut tangent = Vec::new();
        for [a, b] in &src.pairs {
            if src.is_open(*a) != src.is_open(*b) {
                tangent.push(if src.is_open(*a) { Tangent { open: *a, wall: *b } } else { Tangent { open: *b, wall: *a } });
            }
        }
        let mut smooth: Vec<usize> = Vec::new();
        for x in &tangent {
            if !smooth.contains(&x.open) {
                smooth.push(x.open);
            }
        }
        let whole = self.ask.thickness;
        let size =
            if whole == t { format!("{} mm", short(t)) } else { format!("{} mm (half of the {} mm, on each side of the faces)", short(t), short(whole)) };
        // Known before anything is built: on each, OCCT can take minutes, or trap.
        if let Some(k) = src.first_wall(|k| is_drilled_tip(src, k))? {
            return Err(self.fails(format!(
                "the kernel cannot build the wall round the point of the cone {}; shell the body before it (a drilled hole's flat bottom, tip_angle 180, can stay)",
                self.text(k)
            )));
        }
        if side == Side::Inward {
            if !src.room_behind(&src.walls, t)? {
                return Err(self.fails(format!(
                    "walls of {size} leave nothing to hollow out: they fill the body, which is nowhere thick enough for two of them and a cavity between; make them thinner"
                )));
            }
            if let Some([cone, flat]) = pinched_cone(src, t)? {
                return Err(self.fails(format!(
                    "the kernel cannot build walls of {size} on the cone {} beside the flat face {}: where the cone is narrow they close the hollow off; make them thinner, or shell the body as a full turn and cut it after",
                    self.text(cone),
                    self.text(flat)
                )));
            }
        }
        let mut least = f64::INFINITY;
        for k in &src.walls {
            least = least.min(self.gap(*k)?);
        }
        let crowd: OnceCell<Vec<usize>> = OnceCell::new();
        let holes = || -> Result<&Vec<usize>> {
            if let Some(known) = crowd.get() {
                return Ok(known);
            }
            let found = if side == Side::Inward { crowded_holes(src, t)? } else { Vec::new() };
            Ok(crowd.get_or_init(|| found))
        };
        let want = Wanted { src, t, side, smooth: !smooth.is_empty() };
        let built = |pasts: &[f64]| {
            want.first(
                pasts,
                || Ok(holes()?.len() >= CROWD),
                |way| {
                    trace::in_time()?;
                    let tried = || -> Result<_> {
                        let Some(made) = trace::stage("build walls", || (way.build)())? else { return Ok(Err("not built")) };
                        trace::built(&made);
                        Ok(trace::stage("check walls", || checked(&want, &made, &smooth, way.inset))?.map(|parts| (made, parts)))
                    };
                    match tried() {
                        Ok(Ok(made)) => {
                            trace::tried(way.name, "sound");
                            Ok(Some(made))
                        }
                        Ok(Err(why)) => {
                            trace::tried(way.name, why);
                            Ok(None)
                        }
                        Err(e) if e.is_final() => Err(e),
                        Err(_) => {
                            trace::tried(way.name, "not built");
                            Ok(None)
                        }
                    }
                },
            )
        };
        let free = src.has_free_wall()?;
        let mut pasts = Vec::new();
        if free || least > SHELL_TOL {
            pasts.push(0.0);
        }
        if !free && least <= NEAR_ROUND {
            pasts.extend(DETOURS);
        }
        if let Some(made) = built(&pasts)? {
            return Ok(made);
        }
        let touching = if least > NEAR_ROUND { walls_touch(src, t, side)? } else { None };
        if touching.as_ref().is_some_and(|x| x.whole)
            && side == Side::Inward
            && !free
            && let Some(made) = built(&DETOURS)?
        {
            return Ok(made);
        }
        Err(self.cause(&size, &tangent, touching, holes)?)
    }

    /// Why no way built the walls, from the body: OCCT answers none.
    fn cause<'h>(&self, size: &str, tangent: &[Tangent], touching: Option<Touching>, holes: impl Fn() -> Result<&'h Vec<usize>>) -> Result<Fault> {
        let Self { src, t, side, .. } = *self;
        if let Some(k) = src.first_wall(|k| Ok(self.gap(k)? <= NEAR_ROUND))? {
            return Ok(self.fails(format!(
                "walls of {size} are as thick as the radius of {}, whose far side shrinks to a line the kernel cannot build; make them a little thinner or thicker, or change the round",
                self.text(k)
            )));
        }
        if let Some(k) = src.first_wall(|k| Ok(src.faces[k].is_kinked()?))? {
            return Ok(self.fails(format!(
                "the kernel cannot build the wall on {}, a face whose curvature jumps along it, as a spline's through fitted points does; draw it with control points (sketch.spline.control_point), arcs or lines",
                self.text(k)
            )));
        }
        if let Some(k) = src.first_wall(|k| has_tip(&src.faces[k]))? {
            return Ok(self.fails(format!("the kernel cannot build the wall round the point of the cone {}; shell the body before it", self.text(k))));
        }
        if let Some(x) = tangent.first() {
            let inward = if side == Side::Outward { "grow the walls inward (direction inside), " } else { "" };
            return Ok(self.fails(format!(
                "the opened face {} runs smoothly into {}, and walls of {size} cannot be cut off there; open the faces it runs into as well (tangent_chain), {inward}or shell the body before that round",
                self.text(x.open),
                self.text(x.wall)
            )));
        }
        let mut curved = Vec::new();
        for k in &src.open {
            if !src.faces[*k].is_plane()? {
                curved.push(*k);
            }
        }
        if !curved.is_empty() {
            return Ok(self.fails(format!(
                "the kernel cannot open {} between walls of {size}: a curved face opens only where the walls beside it meet it at an edge and go on past it; open a flat face instead, or cut the opening after the shell",
                self.texts(&curved)
            )));
        }
        if side == Side::Inward {
            for k in &src.open {
                let mut narrow = true;
                for x in src.samples(*k)? {
                    narrow &= src.wall_shape.point_distance(along(x.at, x.normal, -SHELL_TOL * 10.0))? < t;
                }
                if narrow {
                    return Ok(self.fails(format!(
                        "the opened face {} is too narrow to open between walls of {size}: they close over it; make them thinner or open a wider face",
                        self.text(*k)
                    )));
                }
            }
        }
        if let Some(Touching { walls: [a, b], .. }) = touching {
            return Ok(self.fails(format!(
                "walls of {size} on {} and {} would only just touch, along a line or a face the kernel cannot build; make them a little thinner or thicker",
                self.text(a),
                self.text(b)
            )));
        }
        // Looked for last: on many holes the search is long.
        let holes = holes()?;
        if holes.len() >= CROWD {
            return Ok(self.fails(format!(
                "walls of {size} round {} blind holes run into each other or into other walls, where the kernel cannot build a cavity ({}); make them thinner, or shell the body before those holes",
                holes.len(),
                self.texts(holes)
            )));
        }
        if src.solid.explore(Kind::Shell)?.len() > 1 {
            return Ok(self.fails(format!(
                "the kernel cannot build walls of {size} on a body with a closed cavity inside; open the cavity first (a shell that made it: name a face to open), or shell the body before the cavity is made"
            )));
        }
        Ok(self.fails(format!(
            "the kernel cannot build walls of {size} on this body: somewhere they run into each other, or are thicker than a round or a narrow part has room for; make them thinner, or shell the body before its rounds and holes"
        )))
    }
}
