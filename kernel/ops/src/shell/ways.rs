//! The ways a solid's walls are built. Translated from src/kernel/replicad.ts: `closedOffset`, `insetOf`, `sweptOn`,
//! `pastPlane` and `shellWays`.

use super::check::{Explained, checked};
use super::source::{Source, faces_apart};
use super::{SHELL_TOL, slack};
use crate::body::Body;
use crate::boolean::{Operand, run};
use crate::fault::{Result, if_built};
use crate::parts::{edges_of, size_of, solid_count};
use crate::skins::{closed_shells_solid, copied};
use crate::trace;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::js::number;
use nuocad_kernel_geom::shell_samples::Side;
use nuocad_kernel_geom::vec3::{along, cross, dot, scale, sub, unit};
use nuocad_kernel_occt::{BooleanKind, Integration, Join, Kind, Offset, OffsetWay, Shape, Shapes, flat_face, line, prism, wire};

/// An offset exactly as deep as a round's radius, or to where two walls' far sides coincide, leaves nothing there, or two
/// faces in one place, and OCCT fails on it. One that goes farther, by these parts of the thickness, and back does not.
pub const DETOURS: [f64; 2] = [0.1, 0.5];

const fn way(join: Join, all_faces: bool) -> OffsetWay {
    OffsetWay { tolerance: 1e-7, all_faces, join }
}
/// How OCCT's offset is asked, in the order tried: its faces meet at their intersections, sharp, as upstream's do. The
/// second finds the cavity of a wall thicker than a round, whose inner side is gone. The last rounds what it grows apart
/// at a corner, which the check refuses; where nothing grows apart it answers bodies the others do not (a loop of rounds
/// whose corners are sharp).
const OFFSETS: [OffsetWay; 3] = [way(Join::Sharp, false), way(Join::Sharp, true), way(Join::Round, true)];

/// The boolean of two shapes whose faces need no names.
fn plain_boolean(kind: BooleanKind, a: &Shape, b: &Shape) -> Result<Shape> {
    let (a, b) = (Body::of(a.clone()), Body::of(b.clone()));
    Ok(run(kind, &[Operand { body: &a, roles: &[] }], &[Operand { body: &b, roles: &[] }], true)?.body.shape)
}

/// `base` joined to faces swept straight along a vector.
fn swept_on(base: &Shape, faces: impl IntoIterator<Item = (Shape, Vec3)>) -> Result<Shape> {
    let mut out = base.clone();
    for (face, by) in faces {
        out = plain_boolean(BooleanKind::Fuse, &out, &prism(&face, by)?)?;
    }
    Ok(out)
}

/// A closed offset and what became of each face that was followed.
struct Grown {
    shape: Shape,
    images: Vec<Shapes>,
}

/// The closed offset of a solid by `distance` (inward when negative), and what became of each face in `follow`. None when
/// OCCT answers nothing, or nothing a boolean could take.
fn closed_offset(solid: &Shape, distance: f64, how: OffsetWay, follow: &[Shape]) -> Result<Option<Grown>> {
    let Some(mut made) = if_built(Offset::new(solid, distance, how, &[]))? else { return Ok(None) };
    let shape = closed_shells_solid(&made.shape()?)?;
    if solid_count(&shape)? == 0 || !shape.is_valid()? || !(shape.volume_by(Integration::FixedOrder)?.0 > 0.0) {
        return Ok(None);
    }
    // The far side of a round of just this radius: a face without an area.
    for f in shape.explore(Kind::Face)? {
        if !(f.area()? > SHELL_TOL * SHELL_TOL) {
            return Ok(None);
        }
    }
    let images = follow.iter().map(|f| made.images(f, Kind::Face)).collect::<nuocad_kernel_occt::Result<_>>()?;
    Ok(Some(Grown { shape, images }))
}

/// The closed offset of a solid inward by `t`, nowhere nearer to the solid's faces than that, or none. With `past`, the way
/// round a round of just that radius, whose far side is a line OCCT cannot build: offset too far, where the round is
/// gone, and back, its neighbours meeting sharp.
fn inset_of(solid: &Shape, t: f64, how: OffsetWay, past: f64, follow: &[Shape]) -> Result<Option<Grown>> {
    let Some(mut out) = closed_offset(solid, -t * (1.0 + past), how, follow)? else { return Ok(None) };
    if past > 0.0 {
        let far: Shapes = out.images.iter().flatten().cloned().collect();
        let Some(back) = closed_offset(&out.shape, t * past, how, &far)? else { return Ok(None) };
        let mut rest = back.images.into_iter();
        let images = out.images.iter().map(|x| rest.by_ref().take(x.len()).flatten().collect()).collect();
        out = Grown { shape: back.shape, images };
    }
    let apart = faces_apart(&out.shape.explore(Kind::Face)?, &solid.explore(Kind::Face)?)?;
    Ok(if apart < t - slack(t) { None } else { Some(out) })
}

/// Whether a corner of a shape, or a place along an edge of it, lies past the plane through `p` with normal `n`.
fn past_plane(shape: &Shape, p: Vec3, n: Vec3) -> Result<bool> {
    for e in edges_of(shape)? {
        if e.points_at(&[0.0, 0.25, 0.5, 0.75, 1.0])?.iter().any(|q| dot(sub(*q, p), n) > SHELL_TOL) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// What is asked for of one side of a solid's walls.
#[derive(Clone, Copy)]
pub struct Wanted<'a> {
    pub src: &'a Source,
    pub t: f64,
    pub side: Side,
    /// The opened faces that run smoothly into a wall.
    pub smooth: &'a [usize],
}

/// Walls that are what a shell is, each face explained.
type Right = (Shape, Vec<Explained>);

/// The solid and its opened faces, copied: an offset that fails can leave the shape it was given changed.
fn own(src: &Source) -> Result<(Shape, Shapes)> {
    let solid = copied(&src.solid)?;
    let faces = solid.explore(Kind::Face)?;
    let open = src.open.iter().map(|k| faces[*k].clone()).collect();
    Ok((solid, open))
}

impl Wanted<'_> {
    /// A way as the debug record names it: with the side and depth of the walls, how its offset is asked and, by a detour,
    /// how much farther it goes first.
    fn told(&self, name: &str, how: OffsetWay, past: f64) -> String {
        let side = match self.side {
            Side::Inward => "inward",
            Side::Outward => "outward",
        };
        let join = match how.join {
            Join::Sharp => "sharp",
            Join::Round => "round",
        };
        let crossed = if how.all_faces { ", all faces crossed" } else { "" };
        let detour = if past > 0.0 { format!(", {} of the thickness too far and back", number(past)) } else { String::new() };
        format!("{name} ({} mm {side}, {join}{crossed}{detour})", number(self.t))
    }

    /// The walls one way, `what`, builds, where they are right. `inset`: whether the way itself has checked the cavity's distance
    /// from the walls, closed, before it was opened.
    fn tried(&self, what: String, inset: bool, build: impl FnOnce() -> Result<Option<Shape>>) -> Result<Option<Right>> {
        trace::in_time()?;
        trace::trying(&what);
        let judged = || -> Result<_> {
            let Some(made) = trace::stage("build walls", build)? else { return Ok(Err("not built")) };
            trace::built(&made);
            Ok(trace::stage("check walls", || checked(self, &made, inset))?.map(|parts| (made, parts)))
        };
        match judged() {
            Ok(Ok(right)) => {
                trace::tried(what, "sound");
                Ok(Some(right))
            }
            Ok(Err(why)) => {
                trace::tried(what, why);
                Ok(None)
            }
            Err(e) if e.is_final() => Err(e),
            Err(_) => {
                trace::tried(what, "not built");
                Ok(None)
            }
        }
    }

    /// Tries the ways one side of a solid's walls is built, in order until one is right: OCCT's thick solid, which opens
    /// a face itself, then the cavity (or the grown body) made apart and cut. `pasts`: by how much more than `t`, as parts
    /// of it, an offset into the body goes before it comes back (`DETOURS`), 0 for straight there. OCCT traps on some
    /// offsets that have no answer, and its module is lost then, so a way is left out where it cannot be right: the cavity
    /// where the holes are `crowded`. What only a later way needs to know is worked out when it is its turn: mostly the first
    /// one is right.
    pub fn first(&self, pasts: &[f64], crowded: impl Fn() -> Result<bool>) -> Result<Option<Right>> {
        let Self { src, t, side, smooth } = *self;
        let flat = src.all_flat(&src.open)?;
        let mut outward = Vec::new();
        for k in &src.open {
            outward.push(match src.samples(*k)?.first() {
                Some(s) => s.normal,
                None => src.center_normal(*k)?,
            });
        }
        // On a free-form wall each way takes seconds, and the others fail where the first does.
        let offsets = if src.has_free_wall()? { &OFFSETS[..1] } else { &OFFSETS[..] };
        let inward = side == Side::Inward;
        // A flat opened face that runs smoothly into a wall comes back from OCCT's own operation without a cavity.
        if !src.open.is_empty() && pasts.contains(&0.0) && !(inward && flat && !smooth.is_empty()) {
            for how in offsets {
                let build = || -> Result<Option<Shape>> {
                    let (solid, open) = own(src)?;
                    let made = if_built(Offset::new(&solid, side.sign() * t, *how, &open.iter().collect::<Vec<_>>()))?;
                    Ok(made.map(|made| made.shape()).transpose()?)
                };
                if let Some(out) = self.tried(self.told("OCCT's thick solid", *how, 0.0), false, build)? {
                    return Ok(Some(out));
                }
            }
        }
        if !flat || (inward && crowded()?) {
            return Ok(None);
        }
        // Far sides that run into each other need their faces' intersections worked out; without, OCCT finds none, or traps.
        let apart = || -> Result<&[OffsetWay]> { Ok(if offsets.len() > 1 && !src.meeting_walls(t, 1)?.is_empty() { &offsets[1..] } else { offsets }) };
        if inward {
            let straight = if pasts.contains(&0.0) { apart()? } else { offsets };
            let every: Vec<usize> = (0..src.faces.len()).collect();
            for past in pasts {
                let hows = if *past != 0.0 { &offsets[1..] } else { straight };
                // An offset too deep for the body has no answer to come back from.
                if *past != 0.0 && !src.room_behind(&src.walls, t * (1.0 + past))? {
                    continue;
                }
                // The whole body's inset, the open faces' own insets carried straight out: where the closed body has room for
                // one.
                if src.open.is_empty() || src.room_behind(&every, t * (1.0 + past))? {
                    for how in hows {
                        let build = || -> Result<Option<Shape>> {
                            let (solid, open) = own(src)?;
                            let Some(cavity) = inset_of(&solid, t, *how, *past, &open)? else { return Ok(None) };
                            if cavity.images.iter().any(Vec::is_empty) {
                                return Ok(None);
                            }
                            let out = cavity.images.iter().zip(&outward).flat_map(|(x, n)| x.iter().map(|f| (f.clone(), scale(*n, 2.0 * t + 1.0))));
                            let opened = swept_on(&cavity.shape, out)?;
                            Ok(Some(plain_boolean(BooleanKind::Cut, &solid, &opened)?))
                        };
                        if let Some(out) = self.tried(self.told("the body's inset, opened and cut out", *how, *past), true, build)? {
                            return Ok(Some(out));
                        }
                    }
                }
                // The body carried on straight past its open faces, so that a hole or a step close to one is offset whole.
                if !src.open.is_empty() && smooth.is_empty() {
                    for how in hows {
                        let build = || -> Result<Option<Shape>> {
                            let (solid, open) = own(src)?;
                            let longer = swept_on(&solid, open.into_iter().zip(&outward).map(|(f, n)| (f, scale(*n, 3.0 * t + 1.0))))?;
                            let [piece] = &longer.explore(Kind::Solid)?[..] else { return Ok(None) };
                            let Some(cavity) = inset_of(piece, t, *how, *past, &[])? else { return Ok(None) };
                            Ok(Some(plain_boolean(BooleanKind::Cut, &solid, &cavity.shape)?))
                        };
                        if let Some(out) = self.tried(self.told("the inset of the body carried on past its openings, cut out", *how, *past), true, build)? {
                            return Ok(Some(out));
                        }
                    }
                }
            }
            return Ok(None);
        }
        // The grown body less the body, cut off at each opened face's plane, which nothing of the body may reach past.
        let reach = 2.0 * (size_of(&src.solid)? + 4.0 * t + 1.0);
        let mut planes = Vec::new();
        for (k, n) in src.open.iter().zip(&outward) {
            let Some(at) = src.samples(*k)?.first().map(|s| s.at) else { return Ok(None) };
            if past_plane(&src.solid, at, *n)? {
                return Ok(None);
            }
            planes.push((at, *n));
        }
        for how in apart()? {
            let build = || -> Result<Option<Shape>> {
                let (solid, _) = own(src)?;
                let Some(grown) = closed_offset(&solid, t, *how, &[])? else { return Ok(None) };
                let mut out = plain_boolean(BooleanKind::Cut, &grown.shape, &solid)?;
                for (p, n) in &planes {
                    let u = unit(cross(*n, if n[2].abs() < 0.9 { [0.0, 0.0, 1.0] } else { [1.0, 0.0, 0.0] }));
                    let v = cross(*n, u);
                    let corner = |i: f64, j: f64| along(along(*p, u, i * reach), v, j * reach);
                    let around = [corner(-1.0, -1.0), corner(1.0, -1.0), corner(1.0, 1.0), corner(-1.0, 1.0)];
                    let sides = (0..4).map(|k| line(around[k], around[(k + 1) % 4])).collect::<nuocad_kernel_occt::Result<Shapes>>()?;
                    let past = prism(&flat_face(&wire(&sides)?, &[])?, scale(*n, reach))?;
                    out = plain_boolean(BooleanKind::Cut, &out, &past)?;
                }
                Ok(Some(out))
            };
            if let Some(out) = self.tried(self.told("the grown body less the body", *how, 0.0), false, build)? {
                return Ok(Some(out));
            }
        }
        Ok(None)
    }
}
