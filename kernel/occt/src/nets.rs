//! A face's surface and borders in a form that bounds can be worked out on.

use crate::files::bytes;
use crate::{Range, Result, Shape, Surface, Vec3, ffi};

/// What `nk_face_net` tells of a face.
#[derive(Clone, Debug, PartialEq)]
pub struct Net {
    /// Of the surface it is offset from, where it is an offset.
    pub surface: Surface,
    pub offset: Option<f64>,
    pub place: Option<NetPlace>,
    pub patches: Vec<NetPatch>,
    /// Per edge of the face, as often as the face has it and in its order.
    pub borders: Vec<Vec<NetPiece>>,
}

/// The place of a plane, a cylinder, a cone, a ball or a torus.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NetPlace {
    pub origin: Vec3,
    pub x: Vec3,
    pub y: Vec3,
    pub axis: Vec3,
    pub sizes: [f64; 2],
}

#[derive(Clone, Debug, PartialEq)]
pub struct NetPatch {
    pub u: [f64; 2],
    pub v: [f64; 2],
    pub degree: [u32; 2],
    pub points: Vec<Vec3>,
    /// Empty: all alike.
    pub weights: Vec<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum NetPiece {
    Bezier { over: [f64; 2], points: Vec<[f64; 2]>, weights: Vec<f64> },
    Round { over: [f64; 2], center: [f64; 2], x: [f64; 2], y: [f64; 2], angles: [f64; 2] },
}

/// The numbers of the shim's answer, taken in their order.
struct Numbers(std::vec::IntoIter<f64>);

impl Numbers {
    fn one(&mut self) -> f64 {
        self.0.next().expect("the shim wrote as many numbers as it says")
    }
    fn some<const N: usize>(&mut self) -> [f64; N] {
        std::array::from_fn(|_| self.one())
    }
    fn count(&mut self) -> usize {
        self.one() as usize
    }
}

/// None of them where all are alike.
fn told(weights: Vec<f64>) -> Vec<f64> {
    if weights.iter().all(|w| *w == weights[0]) { Vec::new() } else { weights }
}

impl Shape {
    /// A face's surface over the parameters it takes up, and its borders.
    pub fn net(&self, over: &Range) -> Result<Net> {
        let range = [over.u[0], over.u[1], over.v[0], over.v[1]];
        // SAFETY: the handle is valid, and the header names four numbers.
        let raw = bytes(|out| unsafe { ffi::nk_face_net(self.raw(), range.as_ptr(), out) })?;
        let all: Vec<f64> = raw.as_chunks::<8>().0.iter().map(|b| f64::from_ne_bytes(*b)).collect();
        let mut from = Numbers(all.into_iter());
        let surface = Surface::of(from.one() as i32);
        let [is_offset, away] = from.some();
        let is_round = from.one() != 0.0;
        let place = NetPlace { origin: from.some(), x: from.some(), y: from.some(), axis: from.some(), sizes: from.some() };
        let patches = (0..from.count()).map(|_| patch(&mut from)).collect();
        let borders = (0..from.count()).map(|_| (0..from.count()).map(|_| piece(&mut from)).collect()).collect();
        Ok(Net { surface, offset: (is_offset != 0.0).then_some(away), place: is_round.then_some(place), patches, borders })
    }
}

fn patch(from: &mut Numbers) -> NetPatch {
    let (u, v) = (from.some(), from.some());
    let degree = [from.one() as u32, from.one() as u32];
    let _rational = from.one();
    let (points, weights) = (0..(degree[0] + 1) * (degree[1] + 1)).map(|_| (from.some(), from.one())).unzip();
    NetPatch { u, v, degree, points, weights: told(weights) }
}

fn piece(from: &mut Numbers) -> NetPiece {
    let is_round = from.one() != 0.0;
    let over = from.some();
    if is_round {
        return NetPiece::Round { over, center: from.some(), x: from.some(), y: from.some(), angles: from.some() };
    }
    let (points, weights) = (0..from.count()).map(|_| (from.some(), from.one())).unzip();
    NetPiece::Bezier { over, points, weights: told(weights) }
}
