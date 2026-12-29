//! Surface bodies. Translated from src/kernel/replicad.ts, whose functions of the same names these are; what upstream's
//! rules each follows is written there.

pub mod blend;
pub mod boundary;
pub mod corner;
pub mod cut;
pub mod drawn;
mod drawn_names;
mod edges;
pub mod extend;
mod extend_meets;
pub mod fair;
pub mod fill;
pub mod join;
pub mod matched;
pub mod patch;
pub mod ruled;
pub mod split;
mod topology;
pub mod untrim;

use crate::fault::{Fault, Result, not_built, refused, unsupported};
use crate::parts::Places;
use nuocad_kernel_api::{FacePick, Topology, Vec3};
use nuocad_kernel_geom::js::json_numbers;
use nuocad_kernel_occt::{Shape, Shapes};

/// A body with the names of its parts.
#[derive(Clone, Copy)]
pub struct Source<'a> {
    pub shape: &'a Shape,
    pub topology: &'a Topology,
}

impl Source<'_> {
    /// The name of a face by its place in the body's order.
    fn role(&self, face: usize) -> String {
        self.topology.faces.iter().find(|f| f.index as usize == face).map_or_else(|| format!("face:{face}"), |f| f.role.clone())
    }
}

/// The operation that runs, as its failures name it, and what it was given.
#[derive(Clone, Copy)]
pub struct Op<'a> {
    name: &'static str,
    input: &'a str,
}

impl Op<'_> {
    fn refused(self, detail: impl Into<String>) -> Fault {
        refused(self.name, detail, self.input)
    }
    fn unsupported(self, detail: impl Into<String>) -> Fault {
        unsupported(self.name, detail, self.input)
    }
    fn not_built(self, detail: impl Into<String>) -> Fault {
        not_built(self.name, detail, self.input)
    }
    /// Says it of a call that OCCT answered with nothing; any other failure stays what it is.
    fn or_not_built<T>(self, made: nuocad_kernel_occt::Result<T>, detail: &str) -> Result<T> {
        made.map_err(|e| if e.code == nuocad_kernel_occt::Code::NotBuilt { self.not_built(detail) } else { e.into() })
    }
}

/// `faces 1, 2`, or `every face`.
fn faces_text(faces: &FacePick) -> String {
    match faces {
        FacePick::All(_) => "every face".into(),
        FacePick::At(list) => format!("faces {}", list.iter().map(u32::to_string).collect::<Vec<_>>().join(", ")),
    }
}

/// `JSON.stringify` of points.
fn json_points(points: &[Vec3]) -> String {
    format!("[{}]", points.iter().map(|p| json_numbers(p)).collect::<Vec<_>>().join(","))
}

/// The faces an operation picked, by their place among `count`: each once, each on the body.
fn picked_faces(count: usize, faces: &FacePick, op: Op) -> Result<Vec<usize>> {
    let FacePick::At(list) = faces else { return Ok((0..count).collect()) };
    let mut out = Vec::new();
    for k in list.iter().map(|k| *k as usize) {
        if k >= count {
            return Err(op.refused(format!("the body has no face {k} (it has {count})")));
        }
        if !out.contains(&k) {
            out.push(k);
        }
    }
    if out.is_empty() { Err(op.refused("no face picked")) } else { Ok(out) }
}

/// Groups that things are joined into, each known by one of its members.
struct Groups(Vec<usize>);

impl Groups {
    fn new(count: usize) -> Self {
        Self((0..count).collect())
    }
    fn root(&mut self, k: usize) -> usize {
        let mut at = k;
        while self.0[at] != at {
            at = self.0[at];
        }
        self.0[k] = at;
        at
    }
    /// Puts the group of `a` under that of `b`.
    fn join(&mut self, a: usize, b: usize) {
        let (a, b) = (self.root(a), self.root(b));
        self.0[a] = b;
    }
    fn roots(mut self) -> Vec<usize> {
        (0..self.0.len()).map(|k| self.root(k)).collect()
    }
}

/// Values by the part of a body they are of.
struct ByPart<T> {
    parts: Shapes,
    values: Vec<T>,
    places: Places,
}

impl<T> ByPart<T> {
    fn new() -> Self {
        Self { parts: Shapes::new(), values: Vec::new(), places: Places::default() }
    }
    /// A part that has a value keeps it.
    fn add(&mut self, part: Shape, value: T) {
        self.places.add(&part, self.parts.len());
        self.parts.push(part);
        self.values.push(value);
    }
    fn get(&self, part: &Shape) -> Option<&T> {
        self.places.find(&self.parts, part).map(|k| &self.values[k])
    }
    fn get_mut(&mut self, part: &Shape) -> Option<&mut T> {
        self.places.find(&self.parts, part).map(|k| &mut self.values[k])
    }
}

/// The distinct values, each where it was first met.
fn distinct(values: &[usize]) -> Vec<usize> {
    let mut out = Vec::new();
    for v in values {
        if !out.contains(v) {
            out.push(*v);
        }
    }
    out
}
