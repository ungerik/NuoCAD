//! How tightly a face is bent, read from points of it with their normals. Translated from src/kernel/replicad.ts:
//! `curvatureRadii`, `tightestNear` and `insideLoops`.

use crate::js::hypot;
use crate::vec3::{dot, length, sub, unit};
use nuocad_kernel_api::Vec3;

/// Samples per direction, and how far apart the two points of one lie, as a share of the range.
const SAMPLES: usize = 16;
const STEP: f64 = 1e-3;

/// The range of a face's parameters, along u and along v.
#[derive(Clone, Copy, Debug)]
pub struct Range {
    pub u: [f64; 2],
    pub v: [f64; 2],
}

/// The loops that trim a face, each a polygon in its parameters.
pub struct Trim {
    loops: Vec<Vec<[f64; 2]>>,
    /// More than the polygons lie off the true outline, less than the samples lie apart: a face's own boundary is sampled
    /// where its range meets it, and an ellipse's wall is tightest where its halves meet.
    tolerance: f64,
}

impl Trim {
    pub fn new(loops: Vec<Vec<[f64; 2]>>) -> Self {
        let extent = |k: usize| {
            let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
            for q in loops.iter().flatten() {
                (low, high) = (low.min(q[k]), high.max(q[k]));
            }
            high - low
        };
        Self { tolerance: 1e-2 * hypot(&[extent(0), extent(1)]), loops }
    }

    /// Whether parameters lie inside the outer loop and outside every hole, or on one of the loops.
    pub fn holds(&self, u: f64, v: f64) -> bool {
        let sides = || self.loops.iter().flat_map(|l| (0..l.len()).map(move |i| (l[i], l[(i + l.len() - 1) % l.len()])));
        for ([ui, vi], [uj, vj]) in sides() {
            let (du, dv) = (uj - ui, vj - vi);
            let len = du * du + dv * dv;
            let k = if len > 0.0 { (((u - ui) * du + (v - vi) * dv) / len).clamp(0.0, 1.0) } else { 0.0 };
            if hypot(&[u - ui - k * du, v - vi - k * dv]) <= self.tolerance {
                return true;
            }
        }
        sides().filter(|([ui, vi], [uj, vj])| (*vi > v) != (*vj > v) && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui).count() % 2 == 1
    }
}

/// The side of a face a centre of curvature lies on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Facing {
    /// Along its normal.
    Front,
    Back,
}

/// A radius of curvature and the parameters it was read at; infinite where nothing curves that way.
#[derive(Clone, Copy, Debug)]
pub struct Sample {
    pub radius: f64,
    pub u: f64,
    pub v: f64,
}

/// A face as something to sample: its point and its normal, of any length, at parameters, and whether parameters of its
/// surface are on the face.
pub struct Face<At, On> {
    pub range: Range,
    pub at: At,
    pub is_on: On,
}

/// Where two points moved along their normals meet: how far, negative behind. None where the normals do not turn.
fn meet(a: (Vec3, Vec3), b: (Vec3, Vec3)) -> Option<f64> {
    let turned = sub(b.1, a.1);
    let turn = dot(turned, turned);
    if turn < 1e-18 { None } else { Some(-dot(sub(b.0, a.0), turned) / turn) }
}

impl<E, At: Fn(f64, f64) -> Result<(Vec3, Vec3), E>, On: Fn(f64, f64) -> bool> Face<At, On> {
    /// A point and its normal of length 1; none where the normal is no longer than `least`, as at a cone's tip.
    fn unit_at(&self, u: f64, v: f64, least: f64) -> Result<Option<(Vec3, Vec3)>, E> {
        let (p, n) = (self.at)(u, v)?;
        Ok((length(n) > least).then(|| (p, unit(n))))
    }

    /// The smallest radius on each side, in front and behind, sampled on a grid of the parameters.
    pub fn radii(&self) -> Result<[Sample; 2], E> {
        let none = Sample { radius: f64::INFINITY, u: f64::NAN, v: f64::NAN };
        let mut least = [none; 2];
        let Range { u: [u0, u1], v: [v0, v1] } = self.range;
        let (du, dv) = ((u1 - u0) * STEP, (v1 - v0) * STEP);
        let read = |u: f64, v: f64| self.unit_at(u, v, 1e-12);
        for i in 0..=SAMPLES {
            for j in 0..=SAMPLES {
                let (u, v) = (u0 + ((u1 - u0) * i as f64) / SAMPLES as f64, v0 + ((v1 - v0) * j as f64) / SAMPLES as f64);
                let Some(here) = read(u, v)? else { continue };
                // Inward from the far edges, so that both points lie in the range.
                for (su, sv) in [(if i < SAMPLES { du } else { -du }, 0.0), (0.0, if j < SAMPLES { dv } else { -dv })] {
                    let Some(there) = read(u + su, v + sv)? else { continue };
                    let Some(t) = meet(here, there) else { continue };
                    let side = if t > 0.0 {
                        &mut least[0]
                    } else if t < 0.0 {
                        &mut least[1]
                    } else {
                        continue;
                    };
                    if t.abs() < side.radius && (self.is_on)(u, v) {
                        *side = Sample { radius: t.abs(), u, v };
                    }
                }
            }
        }
        Ok(least)
    }

    /// The point near a sample where the face is tightest on a side, with its radius there: a walk to the tighter of the
    /// neighbours a step away, the step halved where none is.
    pub fn tightest(&self, start: Sample, side: Facing) -> Result<Option<(f64, Vec3)>, E> {
        if !start.radius.is_finite() {
            return Ok(None);
        }
        let Range { u: [u0, u1], v: [v0, v1] } = self.range;
        let (du, dv) = (u1 - u0, v1 - v0);
        // Read across the point, so that the radius is the point's own; at the face's edge from the edge inward.
        let radius = |u: f64, v: f64| -> Result<f64, E> {
            let mut r = f64::INFINITY;
            for (su, sv) in [((du * STEP) / 2.0, 0.0), (0.0, (dv * STEP) / 2.0)] {
                let (a, b) = (self.unit_at(u0.max(u - su), v0.max(v - sv), 0.0)?, self.unit_at(u1.min(u + su), v1.min(v + sv), 0.0)?);
                if let (Some(a), Some(b)) = (a, b)
                    && let Some(t) = meet(a, b)
                    && if side == Facing::Front { t > 0.0 } else { t < 0.0 }
                {
                    r = r.min(t.abs());
                }
            }
            Ok(r)
        };
        let mut here = Sample { radius: radius(start.u, start.v)?, ..start };
        let mut step = 1.0 / SAMPLES as f64;
        for _ in 0..200 {
            if !(step > 1e-5) {
                break;
            }
            let mut next = None;
            for (a, b) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)] {
                let (u, v) = (u1.min(u0.max(here.u + a * step * du)), v1.min(v0.max(here.v + b * step * dv)));
                let r = if (self.is_on)(u, v) { radius(u, v)? } else { f64::INFINITY };
                if r < next.unwrap_or(here).radius * (1.0 - 1e-9) {
                    next = Some(Sample { radius: r, u, v });
                }
            }
            match next {
                Some(better) => here = better,
                None => step /= 2.0,
            }
        }
        Ok(if here.radius.is_finite() { Some((here.radius, (self.at)(here.u, here.v)?.0)) } else { None })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::convert::Infallible;

    /// The wall of half an ellipse, u round it and v up, its normal outward.
    fn wall(a: f64, b: f64) -> impl Fn(f64, f64) -> Result<(Vec3, Vec3), Infallible> {
        move |u, v| Ok(([a * u.cos(), b * u.sin(), v], [b * u.cos(), a * u.sin(), 0.0]))
    }
    const HALF: Range = Range { u: [0.0, std::f64::consts::PI], v: [0.0, 5.0] };

    #[test]
    fn a_round_wall_is_as_tight_as_its_radius_behind_and_not_in_front() {
        let face = Face { range: HALF, at: wall(3.0, 3.0), is_on: |_, _| true };
        let Ok([front, back]) = face.radii();
        assert!(front.radius.is_infinite() && (back.radius - 3.0).abs() < 1e-9);
        let Ok(none) = face.tightest(front, Facing::Front);
        assert!(none.is_none());
    }

    #[test]
    fn an_ellipse_is_tightest_at_the_end_of_its_long_axis() {
        let face = Face { range: HALF, at: wall(10.0, 4.0), is_on: |_, _| true };
        let Ok([_, back]) = face.radii();
        let Ok(tightest) = face.tightest(back, Facing::Back);
        let (r, p) = tightest.expect("it curves");
        // b² / a
        assert!((r - 1.6).abs() < 1e-3 && (p[0].abs() - 10.0).abs() < 1e-3, "{r} at {p:?}");
    }

    /// The walk ends beside the tip, where the radius goes to nothing, and not on it: a tip has no normal to tell it from.
    #[test]
    fn a_cone_is_not_read_at_its_tip() {
        let at = |u: f64, v: f64| Ok::<_, Infallible>(([v * u.cos(), v * u.sin(), -v], [v * u.cos(), v * u.sin(), v]));
        let face = Face { range: HALF, at, is_on: |_, _| true };
        let Ok([_, back]) = face.radii();
        let Ok(tightest) = face.tightest(back, Facing::Back);
        let (r, _) = tightest.expect("it curves");
        assert!(r > 1e-9 && r < 1e-2, "{r}");
    }

    #[test]
    fn what_lies_past_the_trim_does_not_count() {
        let is_on = |u: f64, _: f64| (1.0..2.0).contains(&u);
        let Ok([_, back]) = (Face { range: HALF, at: wall(10.0, 4.0), is_on }).radii();
        assert!(back.radius > 9.0 && is_on(back.u, back.v));
    }

    #[test]
    fn a_plane_curves_nowhere() {
        let at = |u: f64, v: f64| Ok::<_, Infallible>(([u, v, 0.0], [0.0, 0.0, 2.0]));
        let Ok(both) = (Face { range: HALF, at, is_on: |_, _| true }).radii();
        assert!(both.iter().all(|s| s.radius.is_infinite()));
    }

    #[test]
    fn a_hole_is_off_the_face_and_its_rim_on_it() {
        let square = |low: f64, high: f64| vec![[low, low], [high, low], [high, high], [low, high]];
        let trim = Trim::new(vec![square(0.0, 10.0), square(4.0, 6.0)]);
        assert!(trim.holds(2.0, 2.0) && trim.holds(4.05, 5.0) && trim.holds(10.1, 5.0));
        assert!(!trim.holds(5.0, 5.0) && !trim.holds(11.0, 5.0));
    }
}
