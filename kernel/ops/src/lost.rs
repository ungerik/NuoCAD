//! Whether a boolean of helical or twisted bodies lost part of one, or left too much. Translated from src/kernel/replicad.ts:
//! `lostMaterial` and `lostSolid`; what each limit was measured on is written there.

use crate::body::Body;
use crate::boolean::{ON_WALL_MM, word};
use crate::fault::{Result, refused};
use crate::parts::{boxes_apart, inside_any, size_of, solid_count};
use crate::trace;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::doubts::{Doubt, Joined, Triangles, boolean_doubts, held_volume};
use nuocad_kernel_occt::{BooleanKind, Integration, Kind, Mesh, Shape, Shapes};

/// The triangles compared lie off the bodies by at most CHECK_DEFLECTION of the smallest body's size, and are as fine as
/// CHECK_TRIANGLES of them allow, down to CHECK_FINEST_MM. A body thinner than that shows (CHECK_ROUGHEST by its volume by
/// area) gets up to CHECK_MOST times as many.
const CHECK_DEFLECTION: f64 = 1e-3;
const CHECK_TRIANGLES: f64 = 48_000.0;
const CHECK_FINEST_MM: f64 = 2e-4;
const CHECK_ROUGHEST: f64 = 0.025;
const CHECK_MOST: f64 = 2.0;
/// The least share of a body that counts as lost, and the points asked in all.
const LEAST_LOST: f64 = 5e-4;
const CHECK_POINTS: usize = 120;
/// How far off its volume a sound body's triangles are at most, by how far they lie off its walls and its area.
const MESH_FAULT: f64 = 0.4;
/// The thinnest body, by its volume by area, whose boolean can be told right from wrong (mm).
const THINNEST_MM: f64 = 3e-3;
const TOO_THIN: &str = "one of the bodies is too thin (a few thousandths of a millimetre) to join, cut or intersect with a helical or twisted one: the kernel loses parts that size unnoticed";

fn triangles(shape: &Shape, tolerance: f64) -> Result<Triangles> {
    trace::in_time()?;
    if solid_count(shape)? == 0 {
        return Ok(Triangles::default());
    }
    let mesh = Mesh::closed(shape, tolerance, 0.3)?;
    let read = mesh.read();
    Ok(Triangles { points: read.points.to_vec(), corners: read.indices.to_vec() })
}

/// Whether part of the result is wrong: where the triangles disagree, the solids themselves are asked. Solid by solid:
/// beside a large solid of the same body a small one would not be looked at closely.
pub fn lost_material(kind: BooleanKind, args: &[&Body], tools: &[&Body], made: &Body) -> Result<bool> {
    let joined = match kind {
        BooleanKind::Fuse => Joined::Fuse,
        BooleanKind::Cut => Joined::Cut,
        BooleanKind::Common => Joined::Common,
    };
    // Per solid, which body it is of.
    let (mut solids, mut body, mut targets) = (Shapes::new(), Vec::new(), 0);
    for (i, x) in args.iter().chain(tools).enumerate() {
        for solid in x.shape.explore(Kind::Solid)? {
            solids.push(solid);
            body.push(i);
        }
        if i + 1 == args.len() {
            targets = solids.len();
        }
    }
    let own = solids.iter().map(|s| Ok(CHECK_DEFLECTION * size_of(s)?)).collect::<Result<Vec<f64>>>()?;
    let mut seen = solids.iter().zip(&own).map(|(s, t)| triangles(s, *t)).collect::<Result<Vec<_>>>()?;
    // A solid that no other body is near stays as it is, however small: it does not set how closely the others are looked at.
    let mut near = vec![false; solids.len()];
    for i in 0..solids.len() {
        for j in 0..solids.len() {
            near[i] = near[i] || (body[j] != body[i] && !boxes_apart(&solids[i], &solids[j], 0.0)?);
        }
    }
    let none_near = !near.contains(&true);
    let least = |of: &[f64]| of.iter().zip(&near).filter(|(_, near)| **near || none_near).fold(f64::INFINITY, |m, (x, _)| m.min(*x));
    // How thick a solid is, whatever its length.
    let mut thickness = Vec::new();
    for s in &solids {
        thickness.push(s.volume_by(Integration::FixedOrder)?.0 / s.area()?);
    }
    let (thin, coarse) = (least(&thickness), least(&own));
    if !(thin > 0.0) || thickness.iter().any(|x| x.is_nan()) {
        return Ok(true);
    }
    if thin < THINNEST_MM {
        return Err(refused("boolean", TOO_THIN, format!("a {} with a helical body", word(kind))));
    }
    // A wall curved one way takes about as many more triangles as they are finer, others fewer or more: so they are made
    // finer in steps, and counted again after each.
    let fits = |seen: &[Triangles], at: &dyn Fn(usize) -> f64| {
        let all = seen.iter().enumerate().fold(0.0, |n, (i, m)| n + (at(i) * m.corners.len() as f64) / 3.0);
        let affordable = CHECK_FINEST_MM.max(all / CHECK_TRIANGLES);
        (affordable / CHECK_MOST).max(coarse.min(affordable).min(CHECK_ROUGHEST * thin))
    };
    let at_step = |step: f64| solids.iter().map(|s| triangles(s, step)).collect::<Result<Vec<_>>>();
    let mut step = coarse;
    let mut finest = fits(&seen, &|i| own[i]);
    while 3.0 * finest < step {
        step = finest.max(step / 3.0);
        seen = at_step(step)?;
        finest = step.min(fits(&seen, &|_| step));
    }
    seen = at_step(finest)?;
    // Shorter stretches are the triangles' own, or have their middle too near a wall to be asked about.
    let last = triangles(&made.shape, finest)?;
    let looks = boolean_doubts(joined, &seen[..targets], &seen[targets..], &last, (2.0 * ON_WALL_MM).min(6.0 * finest));
    // Nothing is known of what no line met; a tiny solid that nothing is near can be too small for the mesh's own numbers.
    if looks.iter().any(|l| !(l.within > 0.0) && l.of.is_none_or(|k| near[k])) {
        return Ok(true);
    }
    let doubted: Vec<(Vec<Doubt>, f64)> = looks
        .into_iter()
        .map(|l| {
            let share = l.doubts.iter().fold(0.0, |sum, d| sum + d.length) / l.within;
            (l.doubts, share)
        })
        .filter(|(_, share)| *share > LEAST_LOST)
        .collect();
    if doubted.is_empty() {
        return Ok(false);
    }
    let walls = made.shape.explore(Kind::Shell)?;
    let sound = (held_volume(&last) - made.volume()?.0).abs() <= MESH_FAULT * finest * made.shape.area()?;
    let others = solids.split_off(targets);
    let mut asked = Solids { kind, targets: solids, others, result: made.shape.explore(Kind::Solid)?, walls, sound, finest };
    let looks = doubted.len();
    for (doubts, share) in &doubted {
        // Spread evenly over the doubts' length, as many as it takes to tell the least loss from none.
        let count = 4.max((CHECK_POINTS / looks).min(((3.0 * share) / LEAST_LOST).ceil() as usize));
        let total = doubts.iter().fold(0.0, |sum, d| sum + d.length);
        let (mut k, mut passed) = (0, 0.0);
        let (mut lost, mut unknown, mut found) = (0, 0, 0);
        let mut last: Option<(usize, Option<bool>)> = None;
        for i in 0..count {
            while k + 1 < doubts.len() && passed + doubts[k].length < ((i as f64 + 0.5) / count as f64) * total {
                passed += doubts[k].length;
                k += 1;
            }
            // A long one is met more than once, and asked once.
            let wrong = match last {
                Some((of, known)) if of == k => known,
                _ => {
                    let wrong = asked.wrong(&doubts[k])?;
                    found += usize::from(wrong == Some(true));
                    last = Some((k, wrong));
                    wrong
                }
            };
            lost += usize::from(wrong == Some(true));
            unknown += usize::from(wrong.is_none());
            // One alone among several may be the kernel's own slip.
            if found > 1.min(doubts.len() - 1) && (share * lost as f64) / (count - unknown) as f64 > LEAST_LOST {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// The solids that are asked where the triangles disagree.
struct Solids {
    kind: BooleanKind,
    targets: Shapes,
    others: Shapes,
    result: Shapes,
    /// The result's shells.
    walls: Shapes,
    /// Whether the result's triangles hold the volume it has.
    sound: bool,
    finest: f64,
}

impl Solids {
    /// Whether a place lies further from the result's walls than sound triangles do.
    fn is_apart(&self, p: Vec3) -> Result<bool> {
        if !self.sound {
            return Ok(false);
        }
        for x in &self.walls {
            if !(x.point_distance(p)? > 3.0 * self.finest) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Whether the result is wrong at a doubt; none where that is too near a wall to say.
    fn wrong(&mut self, doubt: &Doubt) -> Result<Option<bool>> {
        trace::in_time()?;
        let p = doubt.at;
        // Where two bars' walls cross and OCCT does not split them, the result is a bow tie, one half of it inside out: its
        // point search calls that half outside, and only the triangles show it, unless they have a fault or merely lie off
        // thin walls.
        if doubt.crossed && self.sound {
            return Ok(Some(self.is_apart(p)?));
        }
        let own = inside_any(&mut self.targets, p)?;
        let stays = match self.kind {
            BooleanKind::Fuse => own || inside_any(&mut self.others, p)?,
            kind => own && inside_any(&mut self.others, p)? == (kind == BooleanKind::Common),
        };
        if stays == inside_any(&mut self.result, p)? {
            return Ok(Some(false));
        }
        // A point this near a wall counts as outside on either side of it: there the triangles' word stands that the result
        // lacks it, if they are finer. Not that it has too much: two bodies that share a round wall have a gap between
        // their triangles.
        let mut by_a_wall = false;
        for x in self.targets.iter().chain(&self.others).chain(&self.result) {
            let far = x.point_distance(p)?;
            if far > 0.0 && far <= ON_WALL_MM {
                by_a_wall = true;
                break;
            }
        }
        Ok(if !by_a_wall || (stays && self.is_apart(p)?) { Some(true) } else { None })
    }
}
