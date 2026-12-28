//! The wedges between the rounds of a fillet and the faces they run between: what the round takes away at an outer edge and
//! puts on at an inside one.

use super::Rounded;
use super::places::{LIE_TOLERANCE_MM, Skin, edge_owners, edge_slack, is_convex, key, outline_points};
use crate::fault::Result;
use crate::parts::normal_near;
use crate::trace;
use nuocad_kernel_api::Vec3;
use nuocad_kernel_geom::js::{hypot, sort_by};
use nuocad_kernel_geom::points::EPS;
use nuocad_kernel_geom::vec3::{add, cross, dist, dot, length, sub, unit};
use nuocad_kernel_occt::Shape;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

/// On which side of a face something lies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    /// Where the material is.
    Behind,
    Before,
}

impl Side {
    fn sign(self) -> f64 {
        if self == Self::Behind { 1.0 } else { -1.0 }
    }
}

/// On which side of face `k` some points lie, none when on both or in it. `slack` is how exact the points are, here and
/// below (`edge_slack`).
pub fn lie(skin: &Skin, at: &[Vec3], k: usize, slack: f64) -> Result<Option<Side>> {
    let off = LIE_TOLERANCE_MM + slack;
    let mut heights = Vec::with_capacity(at.len());
    for p in at {
        heights.extend(skin.height_over(k, *p, false)?);
    }
    Ok(if heights.iter().all(|h| h.abs() < off) {
        None
    } else if heights.iter().all(|h| *h < off) {
        Some(Side::Behind)
    } else if heights.iter().all(|h| *h > -off) {
        Some(Side::Before)
    } else {
        None
    })
}

struct Round<'a> {
    face: &'a Shape,
    /// Places along its edges, and how exact they are.
    at: Vec<Vec3>,
    exact: f64,
    /// Where the round lies to a face, once asked.
    lies: RefCell<HashMap<usize, Option<Side>>>,
    /// The faces it runs between: of any of its edges.
    sides: Vec<Vec<usize>>,
    /// The faces it ends at. One that it runs on past is none of them.
    ends: Vec<usize>,
    /// The straight edges it rounds.
    straight: Vec<&'a Shape>,
    min: Vec3,
    max: Vec3,
}

/// The rounds nearest to a point, each with its nearest place.
type Nearest = Rc<Vec<(usize, Vec3)>>;

pub struct Wedges<'a> {
    skin: &'a Skin,
    rounds: Vec<Round<'a>>,
    known: RefCell<HashMap<[u64; 3], Nearest>>,
}

fn push_new(list: &mut Vec<usize>, k: usize) {
    if !list.contains(&k) {
        list.push(k);
    }
}

impl<'a> Wedges<'a> {
    pub fn of(skin: &'a Skin, rounded: &'a Rounded) -> Result<Self> {
        let Rounded { faces: now, images, made, chain, from, .. } = rounded;
        let mut beside: Vec<Vec<usize>> = vec![Vec::new(); now.len()];
        for x in edge_owners(now)? {
            for a in &x.faces {
                for b in &x.faces {
                    if a != b {
                        push_new(&mut beside[*a], *b);
                    }
                }
            }
        }
        // The faces each rounded edge joins, and whether it is an outer one.
        let mut edges = Vec::new();
        for e in &chain.edges {
            let joins = skin.owners.iter().find(|x| x.edge.is_same(e)).map(|x| x.faces.clone()).unwrap_or_default();
            let convex = if let [a, b] = joins[..] { is_convex(e, &skin.faces[a], &skin.faces[b])? } else { true };
            edges.push((joins, convex));
        }
        let mut rounds = Vec::new();
        for m in made {
            trace::in_time()?;
            // A round runs between the faces of its edge, or of one of its edges where they run on smoothly. A corner patch
            // lies between the faces of all the rounds that meet in it; of any of them where outer and inside ones do.
            let own = from.get(m);
            let met: Vec<&(Vec<usize>, bool)> = match own {
                Some(own) => own.iter().map(|i| &edges[*i]).collect(),
                None => beside[*m].iter().filter_map(|f| from.get(f)).flatten().map(|i| &edges[*i]).collect(),
            };
            let patch = own.is_none() && met.iter().all(|e| e.1 == met[0].1);
            let sides: Vec<Vec<usize>> = if patch {
                let mut all = Vec::new();
                met.iter().flat_map(|e| &e.0).for_each(|k| push_new(&mut all, *k));
                vec![all]
            } else {
                met.iter().map(|e| e.0.clone()).collect()
            };
            let face = &now[*m];
            let (at, exact) = (outline_points(face)?, edge_slack([face])?);
            let mut ends = Vec::new();
            for f in &beside[*m] {
                for (k, image) in images.iter().enumerate() {
                    if image.contains(f) && !sides.iter().any(|s| s.contains(&k)) && lie(skin, &at, k, exact)?.is_some() {
                        ends.push(k);
                    }
                }
            }
            let mut straight = Vec::new();
            for e in own.into_iter().flatten().map(|i| &chain.edges[*i]) {
                if e.curve()?.is_line() {
                    straight.push(e);
                }
            }
            let [min, max] = face.bounds()?;
            rounds.push(Round { face, at, exact, lies: RefCell::default(), sides, ends, straight, min, max });
        }
        Ok(Self { skin, rounds, known: RefCell::default() })
    }

    /// Past the stretch of a curved face that the round runs between, its surface carried on tells: a lug that runs out past
    /// the end of an arc stands in front of that. A face the round ends at (one of `ends`) has all of the round on one side
    /// of it, and the wedge with it.
    fn within(&self, round: &Round, p: Vec3, foot: Vec3, side: Side, ends: &[usize], slack: f64) -> Result<bool> {
        let behind = |k: usize| -> Result<bool> {
            let height = match self.skin.height_over(k, p, false)? {
                Some(h) => Some(h),
                None => self.skin.height_over(k, p, true)?,
            };
            Ok(side.sign() * height.unwrap_or(0.0) < LIE_TOLERANCE_MM + slack)
        };
        let mut between = false;
        for ks in &round.sides {
            let mut all = true;
            for k in ks {
                all = all && behind(*k)?;
            }
            between = between || all;
        }
        if !between {
            return Ok(false);
        }
        for k in ends {
            let Some(here) = lie(self.skin, &[p], *k, slack)? else { continue };
            let known = round.lies.borrow().get(k).copied();
            let whole = if let Some(known) = known { known } else { lie(self.skin, &round.at, *k, round.exact)? };
            round.lies.borrow_mut().insert(*k, whole);
            // A round along an arc can come round to the other side of the face: then the place under the point counts, or
            // if that is on the face itself, the nearest one that is not.
            let there = match whole {
                Some(whole) => Some(whole),
                None => self.nearest_side(round, foot, *k)?,
            };
            if there.is_some_and(|x| x != here) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn nearest_side(&self, round: &Round, foot: Vec3, k: usize) -> Result<Option<Side>> {
        let mut at = round.at.clone();
        sort_by(&mut at, |a, b| dist(*a, foot).total_cmp(&dist(*b, foot)));
        for q in std::iter::once(foot).chain(at) {
            let side = lie(self.skin, &[q], k, round.exact)?;
            if side.is_some() {
                return Ok(side);
            }
        }
        Ok(None)
    }

    /// Whether a point lies straight over a round (under, for `Before`) and in the wedge there.
    fn answer(&self, round: &Round, p: Vec3, side: Side, ends: &[usize], slack: f64) -> Result<bool> {
        let Some(foot) = round.face.nearest(p)? else { return Ok(false) };
        let n = normal_near(round.face, foot)?;
        let v = sub(p, foot);
        if length(cross(v, n)) >= LIE_TOLERANCE_MM || side.sign() * dot(v, n) <= -LIE_TOLERANCE_MM - slack {
            return Ok(false);
        }
        self.within(round, p, foot, side, ends, slack)
    }

    /// Whether a point lies straight over a round (under, for `Before`) and in the wedge there: on `side` of the faces the
    /// round runs between, and on the round's side of `ends`.
    pub fn over(&self, p: Vec3, side: Side, ends: &[usize], slack: f64) -> Result<bool> {
        for round in &self.rounds {
            if self.answer(round, p, side, ends, slack)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// `over` with the faces each round ends at itself.
    pub fn over_own(&self, p: Vec3, side: Side, slack: f64) -> Result<bool> {
        for round in &self.rounds {
            if self.answer(round, p, side, &round.ends, slack)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The rounds nearest to a point, from the nearest box on: a round whose box is farther off than the nearest place so far
    /// is not asked.
    fn closest(&self, p: Vec3) -> Result<Nearest> {
        if let Some(known) = self.known.borrow().get(&key(p)) {
            return Ok(known.clone());
        }
        trace::in_time()?;
        let off = |r: &Round| hypot(&[0, 1, 2].map(|i| (r.min[i] - p[i]).max(0.0).max(p[i] - r.max[i])));
        let mut order: Vec<(usize, f64)> = self.rounds.iter().map(off).enumerate().collect();
        sort_by(&mut order, |a, b| a.1.total_cmp(&b.1));
        let (mut feet, mut least) = (Vec::new(), f64::INFINITY);
        for (k, away) in order {
            if away > least + EPS {
                break;
            }
            let Some(foot) = self.rounds[k].face.nearest(p)? else { continue };
            feet.push((k, foot));
            least = least.min(dist(foot, p));
        }
        feet.retain(|x| dist(x.1, p) < least + EPS);
        let feet = Rc::new(feet);
        self.known.borrow_mut().insert(key(p), feet.clone());
        Ok(feet)
    }

    /// Whether a point can be in the wedge of the round nearest to it, straight over it or not: past a round's end that
    /// leans, or in a corner.
    pub fn nearest(&self, p: Vec3, side: Side, slack: f64) -> Result<bool> {
        for (k, foot) in self.closest(p)?.iter() {
            let round = &self.rounds[*k];
            if self.within(round, p, *foot, side, &round.ends, slack)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether a point past the end of a round is in the wedge that a straight edge it rounds ran on along: a tab there that
    /// was flush with both faces was a part of that edge.
    pub fn along(&self, p: Vec3, side: Side, slack: f64) -> Result<bool> {
        for round in &self.rounds {
            for edge in &round.straight {
                let foot = edge.nearest(p)?;
                let middle = edge.nearest([0, 1, 2].map(|i| (round.min[i] + round.max[i]) / 2.0))?;
                let (Some(foot), Some(middle)) = (foot, middle) else { continue };
                if dot(sub(p, foot), unit(edge.tangent_at(0.5)?)).abs() >= LIE_TOLERANCE_MM + slack {
                    continue;
                }
                // Moved along the edge to the middle of the round, the point is told as one straight over it.
                if self.answer(round, sub(add(p, middle), foot), side, &[], slack)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// The faces that the rounds nearest to some points run between and end at.
    pub fn bounds_at(&self, at: &[Vec3]) -> Result<Vec<usize>> {
        let mut out = Vec::new();
        for p in at {
            for (k, _) in self.closest(*p)?.iter() {
                let round = &self.rounds[*k];
                round.sides.iter().flatten().chain(&round.ends).for_each(|k| push_new(&mut out, *k));
            }
        }
        Ok(out)
    }
}
