//! A body cut apart into several.

use super::cut::{InsideTest, Tool, cutter_of, pick_tolerance, split_by};
use super::join::{Named, shell_of};
use super::topology::{Placed, carried_topology, face_points};
use super::{ByPart, Op, Source, distinct};
use crate::extended::{centre_of, reach_past};
use crate::fault::{Explain, Result, not_built};
use crate::limits::incomplete_curve;
use crate::measure::{area_of, volume_of};
use crate::names::{faces_named, named_topology};
use crate::parts::{faces_of, inside_point, size_of, solid_count, together};
use crate::screws::{SCREW_FUZZY_MM, has_screws};
use crate::trace;
use nuocad_kernel_api::{CutRole, FacePick, Frame, NamedPoint, ProfileSegment, SegmentChain, SplitEdges, Vec2, Vec3};
use nuocad_kernel_geom::js::{hypot, number};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::profile;
use nuocad_kernel_geom::vec3::{along, cross, dist, dot, scale, sub, unit_or_zero};
use nuocad_kernel_occt::{Kind, Shape, Shapes, Splitter};
use std::cell::OnceCell;
use std::collections::HashMap;

/// How much smaller or larger all pieces together may be than what they were cut from, as a share of it.
const SPLIT_SIZE: f64 = 1e-6;

/// What one cut is made with.
#[derive(Clone, Copy)]
pub enum With<'a> {
    Plane {
        origin: Vec3,
        normal: Vec3,
    },
    Surface {
        body: &'a Shape,
        face: usize,
    },
    Faces {
        body: &'a Shape,
        faces: &'a FacePick,
    },
    /// Curves swept along the frame's normal; `extend`: an open chain goes on along the tangents at its ends.
    Curves {
        chain: &'a SegmentChain,
        frame: &'a Frame,
        extend: bool,
    },
}

impl With<'_> {
    fn kind(&self) -> &'static str {
        match self {
            Self::Plane { .. } => "plane",
            Self::Surface { .. } => "surface",
            Self::Faces { .. } => "faces",
            Self::Curves { .. } => "curves",
        }
    }
}

pub struct CutWith<'a> {
    pub tool: With<'a>,
    pub role: &'a CutRole,
    /// What a split is refused with whose cut goes through no piece; none where it may miss.
    pub refusal: Option<&'a str>,
}

/// One connected piece.
pub struct Lump {
    pub shape: Shape,
    pub roles: Vec<String>,
    pub key: String,
    pub size: f64,
    pub center: Vec3,
}

pub struct Lumps {
    pub had: usize,
    pub lumps: Vec<Lump>,
    pub edges: SplitEdges,
}

pub fn split(source: Source, cuts: &[CutWith], sides: Option<&[String]>) -> Result<Lumps> {
    let summary = format!("{} cut(s): {}", cuts.len(), cuts.iter().map(|c| c.tool.kind()).collect::<Vec<_>>().join(", "));
    split_shape(source, cuts, sides, Op { name: "split", input: &summary }).explain("split", || summary.clone())
}

/// The chain with each open end carried on by `reach` along its tangent: a straight end is made longer, a line off any other
/// is `<curve>.start` or `<curve>.end`.
fn extended_chain(chain: &SegmentChain, reach: f64) -> SegmentChain {
    let (Some(first), Some(last)) = (chain.first(), chain.last()) else { return chain.clone() };
    let (Some((start, _)), Some((_, end))) = (first.ends(), last.ends()) else { return chain.clone() };
    if hypot(&[start[0] - end[0], start[1] - end[1]]) < EPS {
        return chain.clone();
    }
    let past = |s: &ProfileSegment, at: Vec2, is_end: bool| -> Vec2 {
        let mut d = profile::tangent(s, at);
        if let ProfileSegment::Bezier { pieces, .. } = s {
            let mut poles = if is_end { pieces.last() } else { pieces.first() }.cloned().unwrap_or_default();
            if is_end {
                poles.reverse();
            }
            if let Some(&own) = poles.first() {
                let next = poles.iter().find(|q| hypot(&[q[0] - own[0], q[1] - own[1]]) > EPS).copied().unwrap_or(own);
                d = if is_end { [own[0] - next[0], own[1] - next[1]] } else { [next[0] - own[0], next[1] - own[1]] };
            }
        }
        let l = hypot(&d);
        let (l, by) = (if l > 0.0 { l } else { 1.0 }, if is_end { reach } else { -reach });
        [at[0] + (d[0] / l) * by, at[1] + (d[1] / l) * by]
    };
    let (new_start, new_end) = (past(first, start, false), past(last, end, true));
    let mut out = chain.clone();
    match out.last_mut() {
        Some(ProfileSegment::Line { to, .. }) => *to = new_end,
        _ => out.push(ProfileSegment::Line { from: end, to: new_end, curve_id: format!("{}.end", last.curve_id()) }),
    }
    match out.first_mut() {
        Some(ProfileSegment::Line { from, .. }) => *from = new_start,
        _ => out.insert(0, ProfileSegment::Line { from: new_start, to: start, curve_id: format!("{}.start", first.curve_id()) }),
    }
    out
}

/// Which way the faces of a cut look: to the side that counts first.
enum Facing<'a> {
    /// A plane, by its point and normal.
    Plane(Vec3, Vec3),
    /// Along the faces' own normals, times this.
    Own(f64),
    /// To the right of the curves.
    Curves(SegmentChain, &'a Frame, Vec3),
}

/// The shape a tool cuts a body with.
pub fn tool_shape(tool: With, body: &Shape, op: Op) -> Result<Shape> {
    let role = CutRole::One(String::new());
    Ok(Cutter::of(&CutWith { tool, role: &role, refusal: None }, body, op)?.shape)
}

struct Cutter<'a> {
    shape: Shape,
    faces: Shapes,
    facing: Facing<'a>,
    /// Per face its place in the tool body, for its name.
    named: Vec<usize>,
    role: &'a CutRole,
    /// Of a body that closes: the first side is its inside.
    inside: Option<InsideTest>,
}

impl<'a> Cutter<'a> {
    fn of(cut: &CutWith<'a>, body: &Shape, op: Op) -> Result<Self> {
        let role = cut.role;
        let alone = |shape: Shape, facing, face| Self { faces: vec![shape.clone()], shape, facing, named: vec![face], role, inside: None };
        Ok(match cut.tool {
            With::Plane { origin, normal } => alone(cutter_of(Tool::Plane { origin, normal }, body, op)?, Facing::Plane(origin, unit_or_zero(normal)), 0),
            With::Surface { body: tool, face } => {
                let shape = cutter_of(Tool::Surface { body: tool, face }, body, op)?;
                // The surface made whole looks along its own normal; the face it is of may be turned over.
                let turned = tool.explore(Kind::Face)?[face].is_reversed()?;
                alone(shape, Facing::Own(if turned { 1.0 } else { -1.0 }), face)
            }
            With::Faces { body: tool, faces } => {
                let all = tool.explore(Kind::Face)?;
                let named: Vec<usize> = match faces {
                    FacePick::All(_) => (0..all.len()).collect(),
                    FacePick::At(list) => list.iter().map(|k| *k as usize).collect(),
                };
                if named.is_empty() || named.iter().any(|k| *k >= all.len()) {
                    return Err(op.refused("the tool body has no such face"));
                }
                let picked: Shapes = named.iter().map(|k| all[*k].clone()).collect();
                let inside = if matches!(faces, FacePick::All(_)) { InsideTest::of(tool)? } else { None };
                Self { shape: together(&picked)?, faces: picked, facing: Facing::Own(-1.0), named, role, inside }
            }
            With::Curves { chain, frame, extend } => {
                let way = unit_or_zero(frame.normal);
                // A curve without its points has no direction to go on in: it is refused as it is drawn.
                let chain = if extend && incomplete_curve(chain).is_none() { extended_chain(chain, reach_past(body, frame.origin)?) } else { chain.clone() };
                let shape = cutter_of(Tool::Curves { chains: std::slice::from_ref(&chain), frame, way }, body, op)?;
                let faces = shape.explore(Kind::Face)?;
                let named = (0..faces.len()).collect();
                Self { shape, faces, facing: Facing::Curves(chain, frame, way), named, role, inside: None }
            }
        })
    }

    /// The curve that a wall of the cut grew from at a point of it, whose normal is `n`.
    fn curve_at<'c>(chain: &'c SegmentChain, frame: &Frame, p: Vec3, n: Vec3) -> &'c ProfileSegment {
        let flat = |v: Vec3| [dot(v, frame.x_dir), dot(v, frame.y_dir)];
        &chain[profile::wall(chain, flat(sub(p, frame.origin)), flat(n))]
    }

    /// The normal of a face at a point on it, turned to the first side.
    fn to_first(&self, face: usize, p: Vec3) -> Result<Vec3> {
        let own = || self.faces[face].normal_near(p);
        Ok(match &self.facing {
            Facing::Plane(_, n) => *n,
            Facing::Own(turned) => scale(own()?, *turned),
            Facing::Curves(chain, frame, way) => {
                let n = own()?;
                let d = sub(p, frame.origin);
                let t = profile::tangent(Self::curve_at(chain, frame, p, n), [dot(d, frame.x_dir), dot(d, frame.y_dir)]);
                let run = along(scale(frame.x_dir, t[0]), frame.y_dir, t[1]);
                if dot(cross(run, *way), n) >= 0.0 { n } else { scale(n, -1.0) }
            }
        })
    }

    /// The name of a face of the result along the cut, by the face or curve of the tool it lies on.
    fn role(&self, face: usize, p: Vec3) -> Result<String> {
        let at = self.named[face];
        Ok(match self.role {
            CutRole::One(role) => role.clone(),
            CutRole::ByFace(roles) => roles.get(at).cloned().unwrap_or_else(|| format!("face:{at}")),
            CutRole::ByCurve(rule) => match &self.facing {
                Facing::Curves(chain, frame, _) => rule.name(Self::curve_at(chain, frame, p, self.faces[face].normal_near(p)?).curve_id()),
                _ => rule.name(""),
            },
        })
    }

    /// Whether a point is on the first side, for a piece the cut does not touch: by the nearest point of the cut and which
    /// way it looks there.
    fn on_first(&self, p: Vec3) -> Result<bool> {
        if let Facing::Plane(origin, n) = self.facing {
            return Ok(dot(sub(p, origin), n) > 0.0);
        }
        if let Some(inside) = &self.inside {
            return inside.holds(p);
        }
        let (mut first, mut least) = (false, f64::INFINITY);
        for (k, f) in self.faces.iter().enumerate() {
            let Some(q) = f.nearest(p)? else { continue };
            let d = dist(q, p);
            if d < least {
                (first, least) = (dot(sub(p, q), self.to_first(k, q)?) > 0.0, d);
            }
        }
        Ok(first)
    }
}

/// A connected piece, a solid or faces of a surface body, with the names of its faces.
struct Piece {
    shape: Shape,
    roles: Vec<String>,
    /// Its volume and centre of mass, or its area and centre: measuring a free-form one can take seconds.
    size: OnceCell<(f64, Vec3)>,
}

impl Piece {
    fn new(shape: Shape, roles: Vec<String>) -> Self {
        Self { shape, roles, size: OnceCell::new() }
    }

    fn size(&self, solid: bool) -> Result<(f64, Vec3)> {
        if let Some(known) = self.size.get() {
            return Ok(*known);
        }
        let found = if solid { volume_of(&self.shape)? } else { (area_of(&self.shape)?, centre_of(&self.shape)?) };
        Ok(*self.size.get_or_init(|| found))
    }
}

/// What lies on one side of every cut so far.
struct Cell {
    key: String,
    pieces: Vec<Piece>,
}

/// The body that is split, and what is known of it.
struct Whole<'a> {
    solid: bool,
    size: f64,
    tol: f64,
    fuzzy: f64,
    op: Op<'a>,
}

impl Whole<'_> {
    /// The solids of a shape, or its sheets.
    fn connected(&self, shape: &Shape) -> Result<Shapes> {
        if self.solid {
            return Ok(shape.explore(Kind::Solid)?);
        }
        Ok(shell_of(&shape.explore(Kind::Face)?)?.explore(Kind::Shell)?)
    }

    fn size_of(&self, pieces: &[Piece]) -> Result<f64> {
        let mut sum = 0.0;
        for p in pieces {
            sum += p.size(self.solid)?.0;
        }
        Ok(sum)
    }

    /// The side of a piece no face of which lies along the cut: any point of it off the cut tells it.
    fn far_side(&self, faces: &[Shape], cutter: &Cutter, refusal: Option<&str>) -> Result<bool> {
        let (mut far, mut far_by) = (None, -1.0);
        for f in faces.iter().take(50) {
            let p = inside_point(f)?;
            let d = cutter.shape.point_distance(p)?;
            if d > far_by {
                (far, far_by) = (Some(p), d);
            }
            if far_by > self.size * 0.05 {
                break;
            }
        }
        match far {
            Some(p) if !(far_by < self.tol * 1e-2) => cutter.on_first(p),
            _ => Err(self.op.refused(refusal.unwrap_or("the cut runs along the body's own faces"))),
        }
    }

    fn ends_inside(&self, refusal: Option<&str>) -> crate::fault::Fault {
        self.op.refused(refusal.unwrap_or("the cut ends inside the body"))
    }

    /// What a surface body's cell falls into along the cut: faces joined through an edge that does not lie on it. `opened`
    /// takes the edges along the cut, each named after its face.
    fn sheets(&self, cell: &Cell, cutter: &Cutter, refusal: Option<&str>, opened: &mut Vec<NamedPoint>) -> Result<Vec<(Piece, bool)>> {
        let whole = together(&cell.pieces.iter().map(|p| p.shape.clone()).collect::<Vec<_>>())?;
        let cut = split_by(&whole, &cutter.shape, self.op, 0.0)?;
        let roles: Vec<&String> = cell.pieces.iter().flat_map(|p| &p.roles).collect();
        let role = |k: usize| cut.from[k].and_then(|from| roles.get(from)).map_or_else(|| format!("face:{k}"), |r| (*r).clone());
        let mut beside: ByPart<Vec<usize>> = ByPart::new();
        for (k, f) in cut.faces.iter().enumerate() {
            for e in f.explore(Kind::Edge)? {
                if !cut.is_on_cut(&e) {
                    continue;
                }
                let at = e.middle()?;
                if beside.get(&e).is_none() {
                    beside.add(e.clone(), Vec::new());
                }
                let Some(pieces) = beside.get_mut(&e) else { continue };
                // The same piece on both sides: the cut ends inside it.
                if pieces.contains(&cut.pieces[k]) {
                    return Err(self.ends_inside(refusal));
                }
                pieces.push(cut.pieces[k]);
                opened.push(NamedPoint { at, role: format!("cut:{}", role(k)) });
            }
        }
        let mut out = Vec::new();
        for piece in distinct(&cut.pieces) {
            let own: Vec<usize> = (0..cut.faces.len()).filter(|k| cut.pieces[*k] == piece).collect();
            let shape = shell_of(&own.iter().map(|k| cut.faces[*k].clone()).collect::<Vec<_>>())?;
            out.push(Piece::new(shape, own.into_iter().map(role).collect()));
        }
        out.into_iter()
            .map(|p| {
                let first = self.far_side(&p.shape.explore(Kind::Face)?, cutter, refusal)?;
                Ok((p, first))
            })
            .collect()
    }

    /// What a solid body's cell falls into, each piece with whether it lies on the first side.
    fn solids(&self, cell: &Cell, cutter: &Cutter, refusal: Option<&str>) -> Result<Vec<(Piece, bool)>> {
        let args: Vec<&Shape> = cell.pieces.iter().map(|p| &p.shape).collect();
        let made = trace::stage("cut", || Splitter::new(&args, &[&cutter.shape], self.fuzzy));
        let made = self.op.or_not_built(made, "OCCT could not cut the body")?;
        let (mut came, mut along_cut) = (ByPart::new(), ByPart::new());
        for p in &cell.pieces {
            for (f, role) in p.shape.explore(Kind::Face)?.iter().zip(&p.roles) {
                made.image(f)?.into_iter().for_each(|m| came.add(m, role));
            }
        }
        for (k, f) in cutter.faces.iter().enumerate() {
            made.image(f)?.into_iter().for_each(|m| along_cut.add(m, k));
        }
        let mut out = Vec::new();
        for shape in self.connected(&made.shape()?)? {
            let mut side = None;
            let mut once = ByPart::new();
            let faces = shape.explore(Kind::Face)?;
            let mut roles = Vec::new();
            for f in &faces {
                if let Some(role) = came.get(f) {
                    roles.push((*role).clone());
                    continue;
                }
                let at = *along_cut.get(f).ok_or_else(|| self.op.not_built("OCCT made a face neither the body nor the tool has"))?;
                // A face of the tool with the same piece on both sides ends inside it.
                if once.get(f).is_some() {
                    return Err(self.ends_inside(refusal));
                }
                once.add(f.clone(), ());
                let p = inside_point(f)?;
                if side.is_none() {
                    side = Some(dot(f.normal_near(p)?, cutter.to_first(at, p)?) < 0.0);
                }
                roles.push(cutter.role(at, p)?);
            }
            let first = match side {
                Some(first) => first,
                None => self.far_side(&faces, cutter, refusal)?,
            };
            out.push((Piece::new(shape, roles), first));
        }
        Ok(out)
    }
}

/// OCCT cuts every piece at once and tells which face came from which; a piece lies on the side its cut faces look away from.
fn split_shape(source: Source, cuts: &[CutWith], sides: Option<&[String]>, op: Op) -> Result<Lumps> {
    let shape = source.shape;
    let size = size_of(shape)?;
    let fuzzy = if has_screws(shape)? { SCREW_FUZZY_MM } else { 0.0 };
    let whole = Whole { solid: solid_count(shape)? > 0, size, tol: pick_tolerance(size), fuzzy, op };
    let mut own = ByPart::new();
    let named: HashMap<usize, &String> = source.topology.faces.iter().map(|f| (f.index as usize, &f.role)).collect();
    for (k, f) in shape.explore(Kind::Face)?.into_iter().enumerate() {
        own.add(f, named.get(&k).map_or_else(|| format!("face:{k}"), |r| (*r).clone()));
    }
    // The body's own pieces: its solids, or the sheets of a surface body.
    let mut start = Vec::new();
    for piece in whole.connected(shape)? {
        let roles = piece.explore(Kind::Face)?.iter().map(|f| own.get(f).cloned().unwrap_or_else(|| "face:0".into())).collect();
        start.push(Piece::new(piece, roles));
    }
    let had = start.len();
    let mut cells = vec![Cell { key: String::new(), pieces: start }];
    let mut opened = Vec::new();
    for (n, cut) in cuts.iter().enumerate() {
        let cutter = Cutter::of(cut, shape, op)?;
        let mut through = false;
        let mut next = Vec::new();
        for cell in cells {
            let may = |side: char| sides.is_none_or(|all| all.iter().any(|k| k.starts_with(&format!("{}{side}", cell.key))));
            if sides.is_some() && may('+') != may('-') {
                let key = format!("{}{}", cell.key, if may('+') { '+' } else { '-' });
                next.push(Cell { key, pieces: cell.pieces });
                through = true;
                continue;
            }
            let made = if whole.solid { whole.solids(&cell, &cutter, cut.refusal)? } else { whole.sheets(&cell, &cutter, cut.refusal, &mut opened)? };
            let (first, second): (Vec<_>, Vec<_>) = made.into_iter().partition(|(_, first)| *first);
            let [first, second] = [first, second].map(|list| list.into_iter().map(|(p, _)| p).collect::<Vec<_>>());
            let was = whole.size_of(&cell.pieces)?;
            let now = whole.size_of(&first)? + whole.size_of(&second)?;
            if !trace::check("the pieces are as large as the body", (was - now).abs() <= SPLIT_SIZE * was) {
                let input = format!("{}: {} before, {} after", op.input, number(was), number(now));
                return Err(not_built("split", "the kernel lost part of the body in the cut", input));
            }
            through |= !first.is_empty() && !second.is_empty();
            for (pieces, side) in [(first, '+'), (second, '-')] {
                if !pieces.is_empty() {
                    next.push(Cell { key: format!("{}{side}", cell.key), pieces });
                }
            }
        }
        if let Some(refusal) = cut.refusal
            && !through
        {
            return Err(crate::fault::refused("split", refusal, format!("{}: cut {} leaves every piece on one side", op.input, n + 1)));
        }
        cells = next;
    }
    let mut lumps = Vec::new();
    for cell in cells {
        for piece in cell.pieces {
            let (size, center) = piece.size(whole.solid)?;
            let Piece { shape, roles, .. } = piece;
            lumps.push(Lump { shape, roles, key: cell.key.clone(), size, center });
        }
    }
    let named = if whole.solid {
        Vec::new()
    } else {
        opened.extend(source.topology.edges.iter().map(|e| NamedPoint { at: e.midpoint, role: e.role.clone() }));
        opened
    };
    Ok(Lumps { had, lumps, edges: SplitEdges { named, within: whole.tol } })
}

/// Pieces of a split as one body with names of its own.
pub fn join_lumps(lumps: &[(&Shape, &[String])], edges: &SplitEdges) -> Result<Named> {
    // Its failures are the split's: a user knows of no second operation.
    let summary = format!("{} piece(s)", lumps.len());
    let op = Op { name: "split", input: &summary };
    if lumps.is_empty() {
        return Err(op.refused("an empty piece"));
    }
    let join = || -> Result<Named> {
        // A copy, so that the pieces share no face or edge with each other or the body they were cut from.
        let made = together(&lumps.iter().map(|(s, _)| (*s).clone()).collect::<Vec<_>>())?.copied()?;
        if !trace::check("the pieces are valid shapes", made.is_valid()?) {
            return Err(op.not_built("a piece is not a valid shape (the kernel could not resolve the cut)"));
        }
        let faces = faces_of(&made)?;
        let roles: Vec<&String> = lumps.iter().flat_map(|(_, roles)| *roles).collect();
        if faces.len() != roles.len() {
            return Err(op.not_built("the kernel lost a face of a piece"));
        }
        let topology = if solid_count(&made)? > 0 {
            named_topology(&made, faces_named(&made, |k, _| Ok(roles[k].clone()))?)?
        } else {
            let placed = faces.iter().zip(roles).map(|(f, r)| Ok(Placed { at: face_points(f)?, role: r.clone() })).collect::<Result<Vec<_>>>()?;
            carried_topology(&made, &placed, &edges.named, edges.within)?
        };
        Ok((made, topology))
    };
    join().explain("split", || summary.clone())
}
