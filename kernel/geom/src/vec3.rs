//! Vectors of three numbers (src/geom/vec3.ts in the app).

use crate::js::hypot;
use nuocad_kernel_api::Vec3;

/// a + s·b
pub fn along(a: Vec3, b: Vec3, s: f64) -> Vec3 {
    [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]]
}
pub fn add(a: Vec3, b: Vec3) -> Vec3 {
    along(a, b, 1.0)
}
pub fn sub(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn scale(a: Vec3, k: f64) -> Vec3 {
    [a[0] * k, a[1] * k, a[2] * k]
}
pub fn dot(a: Vec3, b: Vec3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross(a: Vec3, b: Vec3) -> Vec3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
pub fn length(a: Vec3) -> f64 {
    hypot(&a)
}
pub fn dist(a: Vec3, b: Vec3) -> f64 {
    hypot(&sub(a, b))
}
/// `a` divided by its length, or zero for a zero vector (`unit` of src/geom/vec3.ts answers NaN there).
pub fn unit(a: Vec3) -> Vec3 {
    let l = length(a);
    if l > 0.0 { [a[0] / l, a[1] / l, a[2] / l] } else { [0.0; 3] }
}
/// The name that `curve.rs` uses for it, and other operations still to move. It goes with the last of them (step KM2).
pub use self::unit as unit_or_zero;
/// `a` divided by its length, or NaN for a zero vector (`unit` of src/geom/vec3.ts): what a sweep of a direction along its
/// path hangs on, since no limit holds for NaN and the sweep is refused.
pub fn unit_or_nan(a: Vec3) -> Vec3 {
    let l = length(a);
    [a[0] / l, a[1] / l, a[2] / l]
}
/// The coordinate axis a unit direction is not along.
pub fn seed(t: Vec3) -> Vec3 {
    if t[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] }
}
/// Length and distance by the square root alone, which may differ from `length` in the last bit.
pub fn len3(a: Vec3) -> f64 {
    dot(a, a).sqrt()
}
pub fn dist3(a: Vec3, b: Vec3) -> f64 {
    len3(sub(a, b))
}
/// `a` divided by that length, or zero for a zero vector.
pub fn unit3(a: Vec3) -> Vec3 {
    let l = len3(a);
    if l > 0.0 { [a[0] / l, a[1] / l, a[2] / l] } else { [0.0; 3] }
}
/// Which step of 1e-5 mm a length falls into, so that two that differ only by rounding are the same. The steps are cut off
/// between round numbers, where no drawn part lies.
pub fn cell(x: f64) -> f64 {
    #[expect(clippy::approx_constant, reason = "any number that is not round")]
    (x / 1e-5 + 0.3183).floor()
}
/// By x, then y, then z, each equal up to rounding taken as equal: the last digits of a place are the algorithm's and not the
/// part's, and another release of OCCT gives others. Places that are the same by that go by those digits after all.
pub fn by_place(a: &Vec3, b: &Vec3) -> std::cmp::Ordering {
    use std::cmp::Ordering::Equal;
    let cells = a.iter().zip(b).map(|(p, q)| cell(*p).partial_cmp(&cell(*q)).unwrap_or(Equal));
    let digits = a.iter().zip(b).map(|(p, q)| p.partial_cmp(q).unwrap_or(Equal));
    cells.chain(digits).find(|o| o.is_ne()).unwrap_or(Equal)
}

#[cfg(test)]
mod tests {
    use super::by_place;
    use std::cmp::Ordering::{Equal, Greater, Less};

    #[test]
    fn rounding_does_not_order_places() {
        // The holes of a liner, whose middles have a y of zero but for the last digits.
        assert_eq!(by_place(&[-49.5, 1e-9, 2.5], &[-49.5, -1e-9, 7.5]), Less);
        assert_eq!(by_place(&[-49.5, -1e-9, 7.5], &[-49.5, 1e-9, 2.5]), Greater);
        assert_eq!(by_place(&[1.0, 2.0, 3.0], &[1.0, 2.001, 0.0]), Less);
        assert_eq!(by_place(&[1.0, 2.0, 3.0], &[1.0, 2.0, 3.0]), Equal);
        assert_eq!(by_place(&[1.0, 2.0, 3.0], &[1.0, 2.0, 3.0 + 1e-9]), Less);
    }
}
