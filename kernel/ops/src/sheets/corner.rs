//! A round or a bevel between two bodies that meet. Translated from `surfaceCornerShapes` and `seamGroups` of
//! src/kernel/replicad.ts.

use super::cut::{pick_tolerance, split_by};
use super::join::{Named, shell_of};
use super::{Groups, Op, Source, distinct};
use crate::fault::{Explain, Result};
use crate::names::{faces_named, named_topology};
use crate::parts::{Places, inside_point, normal_near, point_text, size_of, solid_count};
use crate::sweeps::pipe::nearest_face;
use crate::{MIN_LENGTH_MM, trace};
use nuocad_kernel_api::{CornerShape, CornerTrim, Vec3};
use nuocad_kernel_geom::js::number;
use nuocad_kernel_geom::vec3::dist;
use nuocad_kernel_occt::{Chamfer, Fillet, Image, Kind, Second, Shape, Shapes, sewn};

/// One of the two bodies.
#[derive(Clone, Copy)]
pub struct Side<'a> {
    pub source: Source<'a>,
    /// What refusals call the body.
    pub name: &'a str,
    /// A point on what is kept.
    pub keep: Vec3,
}

/// The words that tell a round from a bevel.
struct Words {
    operation: &'static str,
    kind: &'static str,
    made: &'static str,
    size: &'static str,
    face: &'static str,
    less: &'static str,
}

const ROUND: Words = Words { operation: "surfaceFillet", kind: "fillet", made: "round", size: "radius", face: "blend", less: "smaller" };
const BEVEL: Words = Words { operation: "surfaceChamfer", kind: "chamfer", made: "bevel", size: "distance", face: "chamfer", less: "narrower" };

/// Each side cut by the other, the kept pieces sewn, the seam rounded or bevelled on the sewn shell, and the result taken
/// apart as `trim` asks.
pub fn surface_corner(a: Side, b: Side, shape: CornerShape, trim: CornerTrim) -> Result<Named> {
    let (words, size) = match shape {
        CornerShape::Fillet { radius } => (&ROUND, radius),
        CornerShape::Chamfer { distance, .. } => (&BEVEL, distance),
    };
    let left = match trim {
        CornerTrim::Both => "both",
        CornerTrim::First => "first",
        CornerTrim::None => "none",
    };
    let summary = format!("{} {} mm between {} and {}, trim {left}", words.kind, number(size), a.name, b.name);
    let op = Op { name: words.operation, input: &summary };
    if !(size.is_finite() && size >= MIN_LENGTH_MM) {
        return Err(op.refused(format!("the {} must be finite and at least {} mm", words.size, number(MIN_LENGTH_MM))));
    }
    cornered([a, b], Corner { shape, size, words, op }, trim).explain(words.operation, || summary.clone())
}

#[derive(Clone, Copy)]
struct Corner<'a> {
    shape: CornerShape,
    size: f64,
    words: &'a Words,
    op: Op<'a>,
}

/// A piece that is kept: the face, the side it is of, and its name.
struct Kept {
    face: Shape,
    side: usize,
    role: String,
}

/// An edge where a face of one side meets a face of the other.
struct Seam {
    edge: Shape,
    /// The two faces' places in the sewn shape, in its order.
    faces: [usize; 2],
    /// The same by side.
    by_side: [usize; 2],
}

fn cornered(sides: [Side; 2], corner: Corner, trim: CornerTrim) -> Result<Named> {
    let Corner { words, op, .. } = corner;
    let mut solid = [false; 2];
    for (is, s) in solid.iter_mut().zip(&sides) {
        *is = solid_count(s.source.shape)? > 0;
    }
    if solid == [true; 2] {
        return Err(op.refused(format!("{} and {} are both solids: one of them must be a surface", sides[0].name, sides[1].name)));
    }
    let tol = pick_tolerance(size_of(sides[0].source.shape)?.max(size_of(sides[1].source.shape)?));
    let kept = pieces_of(&sides, solid, tol, op)?;
    // The kept pieces sewn: the seam is where a face of one side meets a face of the other.
    let joined = trace::stage("sew", || sewn(&kept.iter().map(|k| &k.face).collect::<Vec<_>>(), tol))?;
    let faces = joined.explore(Kind::Face)?;
    let mut origin = Vec::new();
    for f in &faces {
        let p = inside_point(f)?;
        let (mut best, mut least) = (None, tol * 10.0);
        for k in &kept {
            let d = k.face.point_distance(p)?;
            if d < least {
                (best, least) = (Some(k), d);
            }
        }
        origin.push(best.ok_or_else(|| op.not_built("OCCT lost a face sewing the two surfaces"))?);
    }
    let seams = seams_of(&faces, &origin)?;
    if seams.is_empty() {
        return Err(op.refused(format!("{} and {} do not meet: nothing to {}", sides[0].name, sides[1].name, words.made)));
    }
    let reference = references(&corner, &faces, &seams, tol)?;
    let (mut made, result) = built(&corner, &joined, &faces, &seams, &reference, tol)?;
    let found = result.explore(Kind::Face)?;
    let info = origins(&mut made, words, &faces, &origin, &seams, &found)?;
    // What comes back: both sides and the rounds, one side (the first, or the surface beside a solid) and the rounds, or the
    // rounds alone.
    let stays = |side: usize| match trim {
        CornerTrim::None => false,
        _ if solid[0] => side == 1,
        _ if solid[1] => side == 0,
        CornerTrim::First => side == 0,
        CornerTrim::Both => true,
    };
    let chosen: Vec<Shape> = found.iter().zip(&info).filter(|(_, x)| x.0.is_none_or(stays)).map(|(f, _)| f.clone()).collect();
    // Several rounds that do not meet are one body with the pieces inside (one body per step).
    let whole = shell_of(&chosen)?;
    if !trace::check("the corner is a valid shape", whole.is_valid()?) {
        let what = words.made;
        return Err(op.not_built(format!("OCCT built an invalid {what}: the surfaces may meet at too sharp an angle, or the {what} runs off an edge")));
    }
    // A point that the round cut away picked nothing that is left.
    for (i, s) in sides.iter().enumerate() {
        if !solid[i] && stays(i) && whole.point_distance(s.keep)? > tol {
            let (what, at) = (words.made, point_text(s.keep));
            return Err(op.refused(format!("the {what} cuts away {}'s point {at}: pick a point further from the seam", s.name)));
        }
    }
    let places = Places::of(&found);
    let named = faces_named(&whole, |k, f| Ok(places.find(&found, f).map_or_else(|| format!("face:{k}"), |at| info[at].1.clone())))?;
    let topology = named_topology(&whole, named)?;
    Ok((whole, topology))
}

/// Each side cut by the other, and the piece at its point kept. A surface is cut whole, of a solid its face at the point.
fn pieces_of(sides: &[Side; 2], solid: [bool; 2], tol: f64, op: Op) -> Result<Vec<Kept>> {
    let mut sheets: Vec<(Shape, Vec<String>)> = Vec::new();
    for (s, is_solid) in sides.iter().zip(solid) {
        let faces = s.source.shape.explore(Kind::Face)?;
        if is_solid {
            let k = nearest_face(&faces, s.keep, tol)?;
            let k = k.ok_or_else(|| op.refused(format!("{} lies on no face of the solid {}", point_text(s.keep), s.name)))?;
            sheets.push((faces[k].clone(), vec![s.source.role(k)]));
        } else {
            if s.source.shape.point_distance(s.keep)? > tol {
                return Err(op.refused(format!("{} lies on no face of {}", point_text(s.keep), s.name)));
            }
            sheets.push((s.source.shape.clone(), (0..faces.len()).map(|k| s.source.role(k)).collect()));
        }
    }
    let mut kept = Vec::new();
    for (i, s) in sides.iter().enumerate() {
        let (other, by) = (&sheets[1 - i].0, sides[1 - i].name);
        if other.point_distance(s.keep)? < tol {
            return Err(op.refused(format!("pick {}'s point away from {by}: {} lies where they meet", s.name, point_text(s.keep))));
        }
        let (sheet, roles) = &sheets[i];
        let cut = split_by(sheet, other, op, 0.0)?;
        let k = nearest_face(&cut.faces, s.keep, tol)?;
        let k = k.ok_or_else(|| op.refused(format!("{} lies on no face of {}", point_text(s.keep), s.name)))?;
        if cut.has_edges() && distinct(&cut.pieces).len() == 1 {
            let name = s.name;
            return Err(op.refused(format!("{by} ends inside {name} without cutting it through: extend it to {name}'s edge, or trim {name} first")));
        }
        for (j, face) in cut.faces.iter().enumerate() {
            if cut.pieces[j] == cut.pieces[k] {
                let role = cut.from[j].and_then(|k| roles.get(k)).cloned().unwrap_or_else(|| format!("face:{j}"));
                kept.push(Kept { face: face.clone(), side: i, role });
            }
        }
    }
    Ok(kept)
}

/// The edges that two faces of different sides share.
fn seams_of(faces: &[Shape], origin: &[&Kept]) -> Result<Vec<Seam>> {
    let (mut edges, mut holders, mut places) = (Shapes::new(), Vec::<Vec<usize>>::new(), Places::default());
    for (k, f) in faces.iter().enumerate() {
        for e in f.explore(Kind::Edge)? {
            if let Some(at) = places.find(&edges, &e) {
                if !holders[at].contains(&k) {
                    holders[at].push(k);
                }
            } else {
                places.add(&e, edges.len());
                edges.push(e);
                holders.push(vec![k]);
            }
        }
    }
    let seam = |(edge, of): (Shape, Vec<usize>)| match of[..] {
        [a, b] if origin[a].side != origin[b].side => Some(Seam { edge, faces: [a, b], by_side: if origin[a].side == 0 { [a, b] } else { [b, a] } }),
        _ => None,
    };
    Ok(edges.into_iter().zip(holders).filter_map(seam).collect())
}

/// Seam edges joined end to end, as groups of their places.
fn seam_groups(seams: &[Seam], tol: f64) -> Result<Vec<Vec<usize>>> {
    let ends = seams.iter().map(|s| Ok(s.edge.ends()?)).collect::<Result<Vec<_>>>()?;
    let mut groups = Groups::new(seams.len());
    for i in 0..seams.len() {
        for j in i + 1..seams.len() {
            if ends[i].iter().any(|p| ends[j].iter().any(|q| dist(*p, *q) < tol)) {
                groups.join(j, i);
            }
        }
    }
    let of = groups.roots();
    Ok(distinct(&of).into_iter().map(|root| (0..of.len()).filter(|k| of[*k] == root).collect()).collect())
}

/// A bevel's reference surface at each seam, by its side: the face whose normal points most up (+Z; flipped: most down), one
/// surface along a whole seam.
fn references(corner: &Corner, faces: &[Shape], seams: &[Seam], tol: f64) -> Result<Vec<usize>> {
    let mut out = vec![0; seams.len()];
    let CornerShape::Chamfer { distance2, angle, flip, .. } = corner.shape else { return Ok(out) };
    if distance2.is_none() && angle.is_none() {
        return Ok(out);
    }
    for (side, s) in out.iter_mut().zip(seams) {
        let mid = s.edge.middle()?;
        let (a, b) = (normal_near(&faces[s.by_side[0]], mid)?[2], normal_near(&faces[s.by_side[1]], mid)?[2]);
        *side = usize::from(if flip { b < a } else { b > a });
    }
    for g in seam_groups(seams, tol)? {
        let first = out[g[0]];
        let pair = |k: usize| {
            let [a, b] = seams[k].faces;
            [a.min(b), a.max(b)]
        };
        // A seam between one face of each keeps one reference along it; across several faces each edge must agree.
        if g.iter().all(|k| pair(*k) == pair(g[0])) {
            g.iter().for_each(|k| out[*k] = first);
        } else if let Some(off) = g.iter().find(|k| out[**k] != first) {
            let (at, way) = (point_text(seams[*off].edge.middle()?), if flip { "down" } else { "up" });
            return Err(corner.op.refused(format!(
                "the reference surface (the one whose normal points most {way}) changes along the seam through {at} mm: give `distance` alone"
            )));
        }
    }
    Ok(out)
}

/// A round or a bevel that was built, with its record.
enum Made {
    Round(Fillet),
    Bevel(Chamfer),
}

impl Made {
    fn image(&mut self, face: &Shape) -> Result<Image> {
        Ok(match self {
            Self::Round(x) => x.image(face)?,
            Self::Bevel(x) => x.image(face)?,
        })
    }
    fn made_at(&mut self, edge: &Shape) -> Result<Shapes> {
        Ok(match self {
            Self::Round(x) => x.made_at(edge)?,
            Self::Bevel(x) => x.made_at(edge)?,
        })
    }
}

/// The round or the bevel of all seams. Where OCCT builds none, the refusal names the first seam that fails on its own.
fn built(corner: &Corner, joined: &Shape, faces: &[Shape], seams: &[Seam], reference: &[usize], tol: f64) -> Result<(Made, Shape)> {
    let build = |picked: &[usize]| -> Result<(Made, Shape)> {
        Ok(match corner.shape {
            CornerShape::Fillet { radius } => {
                let mut made = Fillet::new(joined, &picked.iter().map(|k| &seams[*k].edge).collect::<Vec<_>>(), radius)?;
                let shape = made.shape()?;
                (Made::Round(made), shape)
            }
            CornerShape::Chamfer { distance, distance2, angle, .. } => {
                let mut made = Chamfer::new(joined)?;
                for k in picked {
                    let s = &seams[*k];
                    let along = &faces[s.by_side[reference[*k]]];
                    match (angle, distance2) {
                        (Some(angle), _) => made.add_along(&s.edge, along, distance, Second::Angle(angle.0))?,
                        (None, Some(second)) => made.add_along(&s.edge, along, distance, Second::Distance(second))?,
                        (None, None) => made.add(&s.edge, distance)?,
                    }
                }
                let shape = made.shape()?;
                (Made::Bevel(made), shape)
            }
        })
    };
    let all: Vec<usize> = (0..seams.len()).collect();
    match trace::stage(corner.words.made, || build(&all)) {
        Err(e) if !e.is_final() => {
            let mut bad = 0;
            for g in seam_groups(seams, tol)? {
                match build(&g) {
                    Err(e) if e.is_final() => return Err(e),
                    Err(_) => {
                        bad = g[0];
                        break;
                    }
                    Ok(_) => {}
                }
            }
            let at = point_text(seams[bad].edge.middle()?);
            let Words { made, less, .. } = corner.words;
            Err(corner.op.not_built(format!("the {made} of {} mm does not fit the seam through {at} mm: make it {less}", number(corner.size))))
        }
        done => done,
    }
}

/// Per face of the result the side it is a piece of, none for a round or a bevel, and its name.
fn origins(made: &mut Made, words: &Words, faces: &[Shape], origin: &[&Kept], seams: &[Seam], found: &[Shape]) -> Result<Vec<(Option<usize>, String)>> {
    let mut info: Vec<Option<(Option<usize>, String)>> = vec![None; found.len()];
    let places = Places::of(found);
    let mut claim = |images: &[Shape], side: Option<usize>, role: &str| {
        for at in images.iter().filter_map(|x| places.find(found, x)) {
            info[at].get_or_insert_with(|| (side, role.into()));
        }
    };
    for (f, from) in faces.iter().zip(origin) {
        match made.image(f)? {
            Image::Gone => {}
            Image::Same => claim(std::slice::from_ref(f), Some(from.side), &from.role),
            Image::Changed(images) => claim(&images, Some(from.side), &from.role),
        }
    }
    let name = |s: &Seam| format!("{}({}|{})", words.face, origin[s.by_side[0]].role, origin[s.by_side[1]].role);
    for s in seams {
        claim(&made.made_at(&s.edge)?, None, &name(s));
    }
    // A corner patch where rounds meet is a round too, after the seam nearest it.
    let mut out = Vec::new();
    for (f, known) in found.iter().zip(info) {
        out.push(if let Some(known) = known {
            known
        } else {
            let p = inside_point(f)?;
            let (mut best, mut least) = (0, f64::INFINITY);
            for (j, s) in seams.iter().enumerate() {
                let d = s.edge.point_distance(p)?;
                if d < least {
                    (best, least) = (j, d);
                }
            }
            (None, name(&seams[best]))
        });
    }
    Ok(out)
}
