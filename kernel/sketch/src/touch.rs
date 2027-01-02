//! Where two curves come nearest to touching side by side, at least one of them free-form: read from the curves themselves,
//! where upstream compares two free-form curves by polylines, and takes an open curve's end that lies on the other curve for
//! a touch whatever its direction.

use nuocad_kernel_api::Vec2;
use std::f64::consts::FRAC_PI_2;

/// Places looked at along each piece of a curve before the nearest are narrowed down.
const SAMPLES: usize = 24;

/// How many of the nearest places are narrowed down.
const TRIED: usize = 12;

/// How many of those are looked through for two touching places close together, and the miss below which none is.
const PARTED: usize = 3;
const TOUCHING: f64 = 1e-9;

pub enum Course {
    /// The endless line through two points.
    Line(Vec2, Vec2),
    /// The whole circle about a centre.
    Round(Vec2, f64),
    /// The centre, the major half-axis and the minor one.
    Ellipse(Vec2, Vec2, Vec2),
    /// A spline as Bézier pieces.
    Pieces { pieces: Vec<Vec<Vec2>>, closed: bool },
    /// An open spline as rational Bézier pieces, each of its points times its weight, and the weight.
    Rational(Vec<Vec<[f64; 3]>>),
}

pub struct Touch {
    pub at: Vec2,
    /// The unit direction there.
    pub along: Vec2,
    /// What is between them, in mm: the gap, or what their directions differ by over the size of the smaller, if that is more.
    pub miss: f64,
}

fn sub(a: Vec2, b: Vec2) -> Vec2 {
    [a[0] - b[0], a[1] - b[1]]
}
fn dot(a: Vec2, b: Vec2) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
fn cross(a: Vec2, b: Vec2) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
fn len(a: Vec2) -> f64 {
    a[0].hypot(a[1])
}

/// The place and the derivative of a Bézier piece at `t`.
fn on_piece<const N: usize>(piece: &[[f64; N]], t: f64) -> ([f64; N], [f64; N]) {
    let (mut row, mut d) = (piece.to_vec(), [0.0; N]);
    while let [first, rest @ ..] = &row[..]
        && let [second, ..] = rest
    {
        if rest.len() == 1 {
            let n = (piece.len() - 1) as f64;
            d = std::array::from_fn(|i| n * (second[i] - first[i]));
        }
        row = row.windows(2).map(|w| std::array::from_fn(|i| w[0][i] * (1.0 - t) + w[1][i] * t)).collect();
    }
    (row.first().copied().unwrap_or([0.0; N]), d)
}

/// The place and the derivative of a rational one.
fn on_rational(piece: &[[f64; 3]], t: f64) -> (Vec2, Vec2) {
    let ([x, y, w], [dx, dy, dw]) = on_piece(piece, t);
    let at = [x / w, y / w];
    (at, [(dx - at[0] * dw) / w, (dy - at[1] * dw) / w])
}

impl Course {
    /// The pieces that the parameter counts; none for a line and a circle, which are only ever the other curve.
    fn pieces(&self) -> usize {
        match self {
            Self::Line(..) | Self::Round(..) => 0,
            Self::Ellipse(..) => 4,
            Self::Pieces { pieces, .. } => pieces.len(),
            Self::Rational(pieces) => pieces.len(),
        }
    }

    fn closed(&self) -> bool {
        matches!(self, Self::Ellipse(..) | Self::Pieces { closed: true, .. })
    }

    /// The place and the derivative at `t`, which goes from 0 to [`Self::pieces`]; round and round on a closed curve.
    fn at(&self, t: f64) -> (Vec2, Vec2) {
        match self {
            Self::Line(a, b) => (*a, sub(*b, *a)),
            Self::Round(c, _) => (*c, [0.0; 2]),
            Self::Ellipse(c, u, v) => {
                let (sin, cos) = (t * FRAC_PI_2).sin_cos();
                ([c[0] + u[0] * cos + v[0] * sin, c[1] + u[1] * cos + v[1] * sin], [v[0] * cos - u[0] * sin, v[1] * cos - u[1] * sin])
            }
            Self::Pieces { pieces, closed } => {
                let n = pieces.len() as f64;
                let t = if *closed { t.rem_euclid(n) } else { t.clamp(0.0, n) };
                let i = (t as usize).min(pieces.len().saturating_sub(1));
                pieces.get(i).map_or(([0.0; 2], [0.0; 2]), |p| on_piece(p, t - i as f64))
            }
            Self::Rational(pieces) => {
                let t = t.clamp(0.0, pieces.len() as f64);
                let i = (t as usize).min(pieces.len().saturating_sub(1));
                pieces.get(i).map_or(([0.0; 2], [0.0; 2]), |p| on_rational(p, t - i as f64))
            }
        }
    }

    /// A length that says how large it is.
    pub fn size(&self) -> f64 {
        match self {
            Self::Line(a, b) => len(sub(*b, *a)),
            Self::Round(_, r) => *r,
            Self::Ellipse(_, u, v) => len(*u).min(len(*v)),
            Self::Pieces { pieces, .. } => pieces.iter().flatten().map(|p| len(sub(*p, pieces[0][0]))).fold(0.0, f64::max),
            Self::Rational(pieces) => {
                let place = |p: &[f64; 3]| [p[0] / p[2], p[1] / p[2]];
                pieces.iter().flatten().map(|p| len(sub(place(p), place(&pieces[0][0])))).fold(0.0, f64::max)
            }
        }
    }

    fn samples(&self) -> Samples {
        let all: Vec<_> = (0..=self.pieces() * SAMPLES).map(|i| self.at(i as f64 / SAMPLES as f64)).collect();
        let around = |k: usize| {
            let of = &all[k * SAMPLES..=(k + 1) * SAMPLES];
            let edge = |i: usize, f: fn(f64, f64) -> f64| of.iter().map(|(p, _)| p[i]).fold(of[0].0[i], f);
            [[edge(0, f64::min), edge(1, f64::min)], [edge(0, f64::max), edge(1, f64::max)]]
        };
        let boxes = (0..self.pieces()).map(around).collect();
        Samples { all, boxes }
    }

    /// How far `q` is from the curve, and its direction at the place nearest to it. `samples`: its own; `coarse`: whether they
    /// are enough.
    fn beside(&self, q: Vec2, samples: &Samples, coarse: bool) -> (f64, Vec2) {
        match self {
            Self::Line(a, b) => {
                let d = sub(*b, *a);
                return (cross(d, sub(q, *a)).abs() / len(d), d);
            }
            Self::Round(c, r) => {
                let d = sub(q, *c);
                return ((len(d) - r).abs(), [-d[1], d[0]]);
            }
            _ => {}
        }
        let far = |p: Vec2| dot(sub(p, q), sub(p, q));
        let near = samples.nearest(q);
        let samples = &samples.all;
        if coarse {
            let (p, d) = samples[near];
            return ((cross(d, sub(q, p)).abs() / len(d).max(1e-300)).min(far(p).sqrt()), d);
        }
        // Where the way to `q` is square to the curve.
        let slope = |t: f64| {
            let (p, d) = self.at(t);
            dot(sub(p, q), d)
        };
        let end = self.pieces() as f64;
        let (mut lo, mut hi) = ((near as f64 - 1.0) / SAMPLES as f64, (near as f64 + 1.0) / SAMPLES as f64);
        if !self.closed() {
            (lo, hi) = (lo.max(0.0), hi.min(end));
        }
        let t = if slope(lo) >= 0.0 {
            lo
        } else if slope(hi) <= 0.0 {
            hi
        } else {
            for _ in 0..60 {
                let middle = 0.5 * (lo + hi);
                if slope(middle) < 0.0 { lo = middle } else { hi = middle }
            }
            0.5 * (lo + hi)
        };
        let (p, d) = self.at(t);
        (far(p).sqrt(), d)
    }

    /// The place of an open spline nearest to `q`, leaving out the share `inset` of it at either end; None for other curves.
    pub fn inside(&self, q: Vec2, inset: f64) -> Option<Vec2> {
        let (Self::Pieces { closed: false, .. } | Self::Rational(_)) = self else { return None };
        let n = self.pieces() as f64;
        let (lo, hi) = (inset * n, (1.0 - inset) * n);
        let many = self.pieces() * SAMPLES;
        let far = |p: Vec2| len(sub(p, q));
        (0..=many).map(|i| self.at(lo + (hi - lo) * i as f64 / many as f64).0).min_by(|a, b| far(*a).total_cmp(&far(*b)))
    }

    /// Where this curve, a free-form one, comes nearest to touching `other`. None where a curve has no size.
    pub fn touch(&self, other: &Course) -> Option<Touch> {
        let size = self.size().min(other.size());
        if self.pieces() == 0 || !(size > 0.0) {
            return None;
        }
        let beside = other.samples();
        let miss = |t: f64, coarse: bool| {
            let (q, d) = self.at(t);
            let (gap, e) = other.beside(q, &beside, coarse);
            // Which way either runs does not matter, and a curve that stands still has no direction.
            let apart = if len(d) > 0.0 && len(e) > 0.0 { cross(d, e).abs().atan2(dot(d, e).abs()) } else { FRAC_PI_2 };
            gap.max(apart * size)
        };
        let step = 1.0 / SAMPLES as f64;
        let coarse: Vec<f64> = (0..=self.pieces() * SAMPLES).map(|i| miss(i as f64 * step, true)).collect();
        let lower = |i: usize, j: Option<usize>| j.and_then(|j| coarse.get(j)).is_none_or(|x| coarse[i] <= *x);
        let mut dips: Vec<usize> = (0..coarse.len()).filter(|&i| lower(i, i.checked_sub(1)) && lower(i, Some(i + 1))).collect();
        dips.sort_by(|&i, &j| coarse[i].total_cmp(&coarse[j]));
        dips.truncate(TRIED);
        let mut found: Vec<(f64, f64, f64, f64)> = Vec::new();
        for i in dips {
            let t = i as f64 * step;
            let (lo, hi) = ((t - step).max(0.0), (t + step).min(self.pieces() as f64));
            let tried = [t, lo, hi, least(&|t| miss(t, false), lo, hi)].map(|t| (t, miss(t, false)));
            found.extend(tried.into_iter().min_by(|a, b| a.1.total_cmp(&b.1)).map(|(t, miss)| (t, miss, lo, hi)));
        }
        found.sort_by(|a, b| a.1.total_cmp(&b.1));
        let &(t, at_best, ..) = found.first()?;
        let mut best = (t, at_best);
        // Beside an inflection two places lie close together where the curves are parallel, and they touch in one of them.
        let turned = |t: f64| {
            let (q, d) = self.at(t);
            let (_, e) = other.beside(q, &beside, false);
            cross(d, e) / (len(d) * len(e)).max(1e-300)
        };
        for &(_, _, lo, hi) in found.iter().take(PARTED) {
            if best.1 <= TOUCHING {
                break;
            }
            best = parallels(&turned, lo, hi).into_iter().map(|t| (t, miss(t, false))).fold(best, |a, b| if b.1 < a.1 { b } else { a });
        }
        let (t, miss) = Some(best).filter(|(_, miss)| miss.is_finite())?;
        let (at, d) = self.at(t);
        let l = len(d);
        (l > 0.0).then(|| Touch { at, along: [d[0] / l, d[1] / l], miss })
    }
}

/// Where `f` is least between two parameters, by golden-section search.
fn least(f: &dyn Fn(f64) -> f64, mut lo: f64, mut hi: f64) -> f64 {
    let g = (5f64.sqrt() - 1.0) / 2.0;
    let (mut s, mut t) = (hi - g * (hi - lo), lo + g * (hi - lo));
    let (mut at_s, mut at_t) = (f(s), f(t));
    for _ in 0..80 {
        if at_s < at_t {
            (hi, t, at_t) = (t, s, at_s);
            s = hi - g * (hi - lo);
            at_s = f(s);
        } else {
            (lo, s, at_s) = (s, t, at_t);
            t = lo + g * (hi - lo);
            at_t = f(t);
        }
    }
    0.5 * (lo + hi)
}

/// Evenly spread places and derivatives of a curve, with the box round those of each piece, from its least to its most corner.
struct Samples {
    all: Vec<(Vec2, Vec2)>,
    boxes: Vec<[Vec2; 2]>,
}

impl Samples {
    /// The number of the sample nearest to `q`. Pieces whose box is farther than one found are passed over, so that two splines
    /// of hundreds of points do not take the product of their samples.
    fn nearest(&self, q: Vec2) -> usize {
        let away = |[lo, hi]: &[Vec2; 2]| (0..2).map(|i| (lo[i] - q[i]).max(q[i] - hi[i]).max(0.0).powi(2)).sum::<f64>();
        let first = (0..self.boxes.len()).min_by(|&i, &j| away(&self.boxes[i]).total_cmp(&away(&self.boxes[j])));
        let mut near = (f64::INFINITY, 0);
        for k in first.into_iter().chain(0..self.boxes.len()) {
            if away(&self.boxes[k]) < near.0 {
                for (i, (p, _)) in self.all.iter().enumerate().skip(k * SAMPLES).take(SAMPLES + 1) {
                    let d = sub(*p, q);
                    if dot(d, d) < near.0 {
                        near = (dot(d, d), i);
                    }
                }
            }
        }
        near.1
    }
}

/// Where `f` is 0 between two parameters, and where it comes nearest to 0 without reaching it.
fn parallels(f: &dyn Fn(f64) -> f64, lo: f64, hi: f64) -> Vec<f64> {
    const PARTS: usize = 8;
    let mut at: Vec<(f64, f64)> = (0..=PARTS).map(|i| lo + (hi - lo) * i as f64 / PARTS as f64).map(|t| (t, f(t))).collect();
    // Two zeros within one part show as a dip that reaches over to the other side.
    let dips: Vec<f64> = at
        .windows(3)
        .filter(|w| w.iter().all(|x| x.1 > 0.0) || w.iter().all(|x| x.1 < 0.0))
        .filter(|w| w[1].1.abs() <= w[0].1.abs() && w[1].1.abs() <= w[2].1.abs())
        .map(|w| least(&|t| f(t) * w[1].1.signum(), w[0].0, w[2].0))
        .collect();
    at.extend(dips.iter().map(|&t| (t, f(t))));
    at.sort_by(|a, b| a.0.total_cmp(&b.0));
    let between = at.windows(2).filter(|w| (w[0].1 < 0.0) != (w[1].1 < 0.0)).map(|w| {
        let (mut lo, mut hi) = (w[0].0, w[1].0);
        for _ in 0..50 {
            let middle = 0.5 * (lo + hi);
            if (f(middle) < 0.0) == (w[0].1 < 0.0) { lo = middle } else { hi = middle }
        }
        0.5 * (lo + hi)
    });
    let zeros: Vec<f64> = between.collect();
    dips.into_iter().chain(zeros).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arch() -> Course {
        // From (0, 0) over (10, 7.5) to (20, 0).
        Course::Pieces { pieces: vec![vec![[0.0, 0.0], [5.0, 10.0], [15.0, 10.0], [20.0, 0.0]]], closed: false }
    }

    #[test]
    fn finds_the_top_of_an_arch_beside_a_line_a_circle_and_an_ellipse() {
        let over = [Course::Line([-5.0, 8.0], [30.0, 8.0]), Course::Round([10.0, 12.0], 4.0), Course::Ellipse([10.0, 10.0], [6.0, 0.0], [0.0, 2.0])];
        for other in over {
            let t = arch().touch(&other).unwrap();
            assert!((t.miss - 0.5).abs() < 1e-9 && (t.at[0] - 10.0).abs() < 1e-6 && (t.at[1] - 7.5).abs() < 1e-9, "{:?} {}", t.at, t.miss);
            assert!(t.along[1].abs() < 1e-6);
        }
    }

    /// A quarter of a circle about the origin as a conic, beside a line square to its middle.
    #[test]
    fn finds_the_middle_of_a_conic() {
        let w = std::f64::consts::FRAC_1_SQRT_2;
        let quarter = Course::Rational(vec![vec![[10.0, 0.0, 1.0], [10.0 * w, 10.0 * w, w], [0.0, 10.0, 1.0]]]);
        let t = quarter.touch(&Course::Line([20.0, 0.0], [0.0, 20.0])).unwrap();
        assert!((t.miss - (10.0 * 2f64.sqrt() - 10.0)).abs() < 1e-9 && (t.at[0] - 10.0 * w).abs() < 1e-6, "{:?} {}", t.at, t.miss);
        assert!((t.along[0] + w).abs() < 1e-6 && (t.along[1] - w).abs() < 1e-6, "{:?}", t.along);
        assert!((quarter.size() - 200f64.sqrt()).abs() < 1e-9);
    }

    /// The line goes through the arch's start and crosses it: it touches nowhere.
    #[test]
    fn an_end_on_the_other_curve_is_no_touch() {
        let t = arch().touch(&Course::Line([0.0, 0.0], [20.0, -20.0])).unwrap();
        assert!(t.miss > 1.0, "{}", t.miss);
    }

    /// A solved line that is parallel to the spline in two places 0.008 of it apart, beside an inflection, and touches it in one.
    #[test]
    fn tells_two_parallel_places_close_together_apart() {
        let piece = vec![
            [6.362400751855538, 16.640246290608808],
            [17.428549464874802, 26.22189813971079],
            [31.81163621075907, 11.582343733144196],
            [43.39765070382275, 16.66038472842691],
        ];
        let t = Course::Pieces { pieces: vec![piece], closed: false }
            .touch(&Course::Line([17.11559059041651, 20.562814320725206], [43.03490622952644, 12.968177746855364]))
            .unwrap();
        assert!(t.miss < 1e-7, "{}", t.miss);
    }

    #[test]
    fn a_place_inside_keeps_away_from_the_ends() {
        let at = arch().inside([-3.0, -1.0], 0.5).unwrap();
        assert!((at[0] - 10.0).abs() < 1e-9 && (at[1] - 7.5).abs() < 1e-9, "{at:?}");
        assert!(arch().inside([-3.0, -1.0], 0.05).unwrap()[0] > 0.5);
        assert!(Course::Round([0.0, 0.0], 1.0).inside([1.0, 0.0], 0.1).is_none());
    }

    #[test]
    fn a_curve_of_no_size_touches_nothing() {
        assert!(arch().touch(&Course::Line([1.0, 1.0], [1.0, 1.0])).is_none());
    }
}
