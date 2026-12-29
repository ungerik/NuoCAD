//! How the walls of helical and twisted sweeps turn about an axis, and whether two bodies of them turn against each other
//! further than the kernel's boolean gets through. Translated from src/kernel/replicad.ts: `windings`, `woundAgainst` and
//! `goesRound`; what each limit was measured on is written there. The caller reads the points off the walls.

use crate::js::{hypot, sign};
use crate::vec3::{add, along, cross, dist, dot, length, scale, sub};
use nuocad_kernel_api::Vec3;
use std::collections::HashMap;
use std::f64::consts::PI;

/// The most two bars of one reach may turn against each other about a shared axis (degrees). Past it OCCT mostly answers a
/// wrong solid, or does not come back.
const MOST_AGAINST_DEG: f64 = 270.0;

/// The points of a wall that say how it turns.
pub struct Wall {
    /// Along the path at even steps, no step turning by half a turn or more: the wall's one side and its other.
    pub sides: [Vec<Vec3>; 2],
    /// From the one side to the other where the path starts, at steps small enough to follow the outline round.
    pub outline: Vec<Vec3>,
    /// The two ends of what is left of the wall, on the first side: a cut leaves the wall's surface whole.
    pub left: [Vec3; 2],
}

/// How a wall turns about a straight path.
#[derive(Clone, Debug)]
pub struct Winding {
    on: Vec3,
    axis: Vec3,
    /// How far its two corners are from the axis, and where they would be turned back to height 0 (from the axis, square to it).
    reaches: [f64; 2],
    corners: [Vec3; 2],
    /// How far it turns, in radians a mm along the axis, right-handed about it.
    rate: f64,
    /// From where to where along the axis there is any of it.
    from: f64,
    to: f64,
    /// The angle it takes up from one corner to the other seen from the axis (radians, right-handed about it).
    wide: f64,
}

impl Winding {
    /// `ends`: the corners of the body, past which nothing of the wall is left. None where the path is not straight or the
    /// wall does not turn.
    pub fn of(wall: &Wall, ends: &[Vec3]) -> Option<Self> {
        let [a, b] = &wall.sides;
        let n = a.len() - 1;
        // From one corner to the other, which only turns: its changes are square to the axis.
        let chord: Vec<Vec3> = a.iter().zip(b).map(|(p, q)| sub(*q, *p)).collect();
        let change: Vec<Vec3> = chord.windows(2).map(|w| sub(w[1], w[0])).collect();
        let across = cross(change[0], change[1]);
        let size = length(across);
        if !(size > 1e-12) {
            return None;
        }
        let mut axis = scale(across, 1.0 / size);
        if dot(axis, sub(a[n], a[0])) < 0.0 {
            axis = scale(axis, -1.0);
        }
        if change.iter().any(|c| dot(*c, axis).abs() > 1e-6 * (1.0 + length(*c))) {
            return None;
        }
        let flat = |p: Vec3| along(p, axis, -dot(p, axis));
        let angle = |p: Vec3, q: Vec3| dot(cross(p, q), axis).atan2(dot(p, q));
        // The point the corners turn about, from the step that turns most: along a curve drawn straight the steps differ.
        let steps: Vec<f64> = chord.windows(2).map(|w| angle(flat(w[0]), flat(w[1]))).collect();
        let most = (0..steps.len()).fold(0, |k, i| if steps[i].abs() > steps[k].abs() { i } else { k });
        let (p, q) = (flat(a[most]), flat(a[most + 1]));
        let on = along(scale(add(p, q), 0.5), cross(axis, sub(q, p)), 0.5 / (steps[most] / 2.0).tan());
        let turn = steps.iter().fold(0.0, |sum, t| sum + t);
        let (pa, pb) = (sub(flat(a[0]), on), sub(flat(b[0]), on));
        // Step by step: an arc can take up more than half a turn.
        let seen: Vec<Vec3> = wall.outline.iter().map(|p| sub(flat(*p), on)).collect();
        let (low, high) = (dot(a[0], axis), dot(a[n], axis));
        let heights = || ends.iter().map(|e| dot(*e, axis));
        let from = dot(wall.left[0], axis).max(heights().fold(f64::INFINITY, f64::min));
        let to = dot(wall.left[1], axis).min(heights().fold(f64::NEG_INFINITY, f64::max));
        let rate = turn / (high - low);
        let back = |p: Vec3| along(scale(p, (-rate * low).cos()), cross(axis, p), (-rate * low).sin());
        Some(Self {
            on,
            axis,
            reaches: [hypot(&pa), hypot(&pb)],
            corners: [back(pa), back(pb)],
            rate,
            from,
            to,
            wide: seen.windows(2).fold(0.0, |sum, w| sum + angle(w[0], w[1])),
        })
    }

    fn reach(&self) -> f64 {
        self.reaches[0].max(self.reaches[1])
    }

    /// Whether two turn about one axis.
    fn same(&self, other: &Self) -> bool {
        dot(self.axis, other.axis).abs() > 1.0 - 1e-9 && dist(self.on, other.on) <= 1e-3 * self.reach()
    }
}

/// A stretch along an axis where two walls turn against each other, and how fast.
struct Against {
    from: f64,
    to: f64,
    rate: f64,
}

/// Whether bodies, each given by its walls, have some that go round one axis and turn about it in opposite hands, with
/// corners at the same reach, further than the kernel's boolean gets through: any two of the bodies, over all of the axis
/// they share, since a path in several pieces gives a wall for each.
pub fn wound_against(bodies: &[Vec<Winding>]) -> bool {
    // By the body and the place in it.
    let mut known: HashMap<(usize, usize), bool> = HashMap::new();
    let mut round = |i: usize, k: usize| *known.entry((i, k)).or_insert_with(|| goes_round(k, &bodies[i]));
    // By axis, given by its first wall.
    let mut axes: Vec<(&Winding, Vec<Against>)> = Vec::new();
    for i in 0..bodies.len() {
        for j in i + 1..bodies.len() {
            for (kx, x) in bodies[i].iter().enumerate() {
                for (ky, y) in bodies[j].iter().enumerate() {
                    // Seen the other way along the axis a turn keeps its hand.
                    let level = || x.reaches.iter().any(|p| y.reaches.iter().any(|q| (p - q).abs() <= 1e-3 * p));
                    if !(x.rate * y.rate < 0.0) || !x.same(y) || !level() {
                        continue;
                    }
                    let at = axes.iter().position(|(a, _)| x.same(a)).unwrap_or_else(|| {
                        axes.push((x, Vec::new()));
                        axes.len() - 1
                    });
                    let (first, spans) = &mut axes[at];
                    let stretch = |w: &Winding| if dot(w.axis, first.axis) > 0.0 { (w.from, w.to) } else { (-w.to, -w.from) };
                    let ((x0, x1), (y0, y1)) = (stretch(x), stretch(y));
                    let (from, to, rate) = (x0.max(y0), x1.min(y1), x.rate.abs() + y.rate.abs());
                    // An outline of many walls has as many beside each other over one stretch.
                    if !(to > from) || spans.iter().any(|s| s.from <= from + 1e-6 && s.to >= to - 1e-6 && s.rate >= rate * (1.0 - 1e-6)) {
                        continue;
                    }
                    if round(i, kx) && round(j, ky) {
                        spans.push(Against { from, to, rate });
                    }
                }
            }
        }
    }
    axes.iter().any(|(_, spans)| {
        // At each height the fastest counts.
        let mut stops: Vec<f64> = spans.iter().flat_map(|s| [s.from, s.to]).collect();
        stops.sort_by(f64::total_cmp);
        let fastest = |low: f64, high: f64| spans.iter().filter(|s| s.from < high && s.to > low).fold(0.0, |m: f64, s| m.max(s.rate));
        let turn = stops.windows(2).fold(0.0, |sum, w| sum + (w[1] - w[0]) * fastest(w[0], w[1]));
        turn > MOST_AGAINST_DEG * PI / 180.0
    })
}

/// Whether the outline a wall belongs to goes round the axis it turns about: a wire's or a flute's beside the axis takes up
/// no angle in all. The walls of one outline turn about one axis and meet at their corners.
fn goes_round(at: usize, walls: &[Winding]) -> bool {
    let x = &walls[at];
    let mut left: Vec<&Winding> =
        walls.iter().enumerate().filter(|(k, w)| *k != at && x.same(w) && (w.rate / x.rate - 1.0).abs() < 1e-6).map(|(_, w)| w).collect();
    let mut outline = vec![x];
    let mut i = 0;
    while i < outline.len() {
        let w = outline[i];
        for k in (0..left.len()).rev() {
            if left[k].corners.iter().any(|p| w.corners.iter().any(|q| dist(*p, *q) <= 1e-3 * x.reach())) {
                outline.push(left.remove(k));
            }
        }
        i += 1;
    }
    outline.iter().fold(0.0, |sum, w| sum + w.wide * sign(dot(x.axis, w.axis))).abs() > PI
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A square bar's outline, by its middle and half its width.
    type Square = ([f64; 2], f64);
    const BAR: Square = ([0.0, 0.0], 5.0);

    /// The walls of a square bar swept up the z axis from `low` to `high`, turned by `degrees` about it on the way.
    fn bar((middle, half): Square, [low, high]: [f64; 2], degrees: f64) -> Vec<Winding> {
        let corner = |k: usize| {
            let [x, y] = [[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0]][k % 4];
            [middle[0] + half * x, middle[1] + half * y]
        };
        let turned = |[x, y]: [f64; 2], share: f64| -> Vec3 {
            let (sin, cos) = (degrees * PI / 180.0 * share).sin_cos();
            [x * cos - y * sin, x * sin + y * cos, low + share * (high - low)]
        };
        let ends: Vec<Vec3> = (0..4).flat_map(|k| [turned(corner(k), 0.0), turned(corner(k), 1.0)]).collect();
        let steps = 2 * (degrees.abs() / 30.0).ceil() as usize;
        let wall = |k: usize| {
            let (p, q) = (corner(k), corner(k + 1));
            let side = |c: [f64; 2]| (0..=steps).map(|i| turned(c, i as f64 / steps as f64)).collect::<Vec<_>>();
            let between = |s: f64| [p[0] + s * (q[0] - p[0]), p[1] + s * (q[1] - p[1])];
            Wall {
                sides: [side(p), side(q)],
                outline: (0..=32).map(|i| turned(between(f64::from(i) / 32.0), 0.0)).collect(),
                left: [turned(p, 0.0), turned(p, 1.0)],
            }
        };
        (0..4).filter_map(|k| Winding::of(&wall(k), &ends)).collect()
    }

    #[test]
    fn a_wall_is_read_as_it_was_swept() {
        for degrees in [200.0, -200.0] {
            let walls = bar(BAR, [10.0, 50.0], degrees);
            assert_eq!(walls.len(), 4);
            for w in &walls {
                assert!(dist(w.axis, [0.0, 0.0, 1.0]) < 1e-9 && length(w.on) < 1e-9, "{w:?}");
                assert!((w.rate - degrees * PI / 180.0 / 40.0).abs() < 1e-12, "{w:?}");
                assert!((w.reach() - 50.0_f64.sqrt()).abs() < 1e-9 && (w.wide - PI / 2.0).abs() < 1e-9, "{w:?}");
                assert!((w.from - 10.0).abs() < 1e-9 && (w.to - 50.0).abs() < 1e-9, "{w:?}");
            }
        }
    }

    #[test]
    fn a_wall_that_only_moves_has_no_winding() {
        let straight = |x: f64| (0..=4).map(|i| [x, 0.0, f64::from(i)]).collect::<Vec<_>>();
        let wall = Wall { sides: [straight(0.0), straight(1.0)], outline: vec![[0.0; 3], [1.0, 0.0, 0.0]], left: [[0.0; 3], [0.0, 0.0, 4.0]] };
        assert!(Winding::of(&wall, &[]).is_none());
    }

    #[test]
    fn bars_in_opposite_hands_are_refused_past_270_degrees() {
        let whole = [0.0, 40.0];
        let against = |a: f64, b: f64| wound_against(&[bar(BAR, whole, a), bar(BAR, whole, b)]);
        assert!(against(140.0, -140.0));
        assert!(against(-200.0, 75.0));
        assert!(!against(130.0, -130.0));
        assert!(!against(400.0, 400.0));
    }

    #[test]
    fn only_the_stretch_both_reach_counts() {
        // Each turns 200 degrees in 40 mm: over 30 mm they turn 300 against each other, over 20 mm 200.
        let first = bar(BAR, [0.0, 40.0], 200.0);
        assert!(wound_against(&[first.clone(), bar(BAR, [10.0, 50.0], -200.0)]));
        assert!(!wound_against(&[first.clone(), bar(BAR, [20.0, 60.0], -200.0)]));
        // Two pieces of a path add up.
        assert!(wound_against(&[first, bar(BAR, [0.0, 20.0], -100.0), bar(BAR, [20.0, 40.0], -100.0)]));
    }

    #[test]
    fn bars_of_another_reach_or_axis_may_turn() {
        let whole = [0.0, 40.0];
        let first = bar(BAR, whole, 200.0);
        assert!(!wound_against(&[first.clone(), bar((BAR.0, 5.1), whole, -200.0)]));
        let mut aside = bar(BAR, whole, -200.0);
        for w in &mut aside {
            w.on[0] += 1.0;
        }
        assert!(!wound_against(&[first, aside]));
    }

    #[test]
    fn a_wire_beside_the_axis_does_not_go_round_it() {
        let whole = [0.0, 40.0];
        let wire = |degrees: f64| bar(([10.0, 0.0], 1.0), whole, degrees);
        assert!(!wound_against(&[wire(200.0), wire(-200.0)]));
        assert!(goes_round(0, &bar(BAR, whole, 200.0)) && !goes_round(0, &wire(200.0)));
    }
}
