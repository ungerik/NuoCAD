//! Writing STEP files. Translated from src/kernel/replicad.ts: `writeStep`, `writeStepAssembly` and `writeXcaf`.

use crate::body::Body;
use crate::fault::{Explain, Result, not_built, refused};
use crate::mesh_solid::mesh_shape;
use crate::parts::{Places, faces_of};
use crate::trace;
use nuocad_kernel_api::StepLook;
use nuocad_kernel_geom::js::json_text;
use nuocad_kernel_geom::step_text::joined_strings;
use nuocad_kernel_geom::trimesh::TriMesh;
use nuocad_kernel_occt::{Document, Kind, Product, Shapes};
use std::rc::Rc;

/// The most levels an assembly has. MAX_PLACEMENT_DEPTH of src/geom/placement.ts.
const MAX_DEPTH: usize = 64;
const NOWHERE: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

/// A body to write. The looks of single faces are for an exact one alone.
pub struct Written {
    pub name: String,
    pub body: Source,
    pub look: Option<StepLook>,
    pub faces: Vec<(u32, StepLook)>,
}
pub enum Source {
    Body(Rc<Body>),
    Mesh(TriMesh),
}
pub struct Node {
    pub name: String,
    pub bodies: Vec<Written>,
    pub children: Vec<Placed>,
}
/// A product in its assembly, by its place in the list.
pub struct Placed {
    pub product: u32,
    pub placement: Vec<f64>,
    pub name: String,
}

pub fn summary_of(product: &str, bodies: usize) -> String {
    format!("{bodies} bodies as {}", json_text(product))
}

/// The bodies as one product, each under its name.
pub fn write_step(product: &str, bodies: &[Written]) -> Result<Vec<u8>> {
    let summary = summary_of(product, bodies.len());
    if bodies.is_empty() {
        return Err(refused("writeStep", "no body to write", summary));
    }
    written("writeStep", &summary, |w| w.part(product, bodies).map(drop))
}

/// Products placed in one another, each written once.
pub fn write_step_assembly(products: &[Node], root: u32) -> Result<Vec<u8>> {
    let summary = format!("an assembly of {} products", products.len());
    if root as usize >= products.len() {
        return Err(refused("writeStepAssembly", format!("no product {root} to write"), summary));
    }
    written("writeStepAssembly", &summary, |w| {
        let mut known = vec![None; products.len()];
        if w.product(products, root, 0, &mut known)?.is_none() {
            return Err(refused("writeStepAssembly", "the assembly holds no body to write", &summary));
        }
        Ok(())
    })
}

fn written(operation: &'static str, summary: &str, fill: impl FnOnce(&mut Writer) -> Result<()>) -> Result<Vec<u8>> {
    let make = || -> Result<Vec<u8>> {
        let mut w = Writer { operation, summary, document: Document::new()?, bodies: Shapes::new(), places: Places::default() };
        trace::stage("fill the document", || fill(&mut w))?;
        Ok(joined_strings(trace::stage("write", || w.document.write())?))
    };
    make().explain(operation, || summary.to_owned())
}

struct Writer<'a> {
    operation: &'static str,
    summary: &'a str,
    document: Document,
    /// The bodies that are in the document.
    bodies: Shapes,
    places: Places,
}

impl Writer<'_> {
    /// A product that holds bodies: they are its shape, each a part with its name.
    fn part(&mut self, name: &str, bodies: &[Written]) -> Result<Product> {
        let mut shapes = Shapes::new();
        for b in bodies {
            trace::in_time()?;
            let shape = match &b.body {
                Source::Mesh(mesh) => mesh_shape(mesh)?,
                // Two bodies may be one shape (a file imported twice): the second is a copy, or it could have no name of its
                // own.
                Source::Body(body) if self.places.find(&self.bodies, &body.shape).is_some() => body.shape.copy()?,
                Source::Body(body) => {
                    self.places.add(&body.shape, self.bodies.len());
                    self.bodies.push(body.shape.clone());
                    body.shape.unused()?
                }
            };
            shapes.push(shape);
        }
        let product = self.document.part(name, &shapes)?;
        for (b, shape) in bodies.iter().zip(&shapes) {
            // OCCT writes the name of a solid or a shell, never that of a compound.
            let mut parts = if shape.is_compound() { shape.explore(Kind::Solid)? } else { vec![shape.clone()] };
            if parts.is_empty() {
                parts = shape.explore_outside(Kind::Shell, Kind::Solid)?;
            }
            if parts.is_empty() {
                parts.push(shape.clone());
            }
            let look = b.look.as_ref().map(|l| self.color(l)).transpose()?;
            for part in &parts {
                self.document.mark(product, part, Some(&b.name), look)?;
            }
            if b.faces.is_empty() || matches!(b.body, Source::Mesh(_)) {
                continue;
            }
            let faces = faces_of(shape)?;
            for (index, look) in &b.faces {
                if let Some(face) = faces.get(*index as usize) {
                    let look = self.color(look)?;
                    self.document.mark(product, face, None, Some(look))?;
                }
            }
        }
        Ok(product)
    }

    /// A product with all that is placed in it; none where it holds nothing to write. `known`: those that were asked for.
    fn product(&mut self, products: &[Node], at: u32, depth: usize, known: &mut [Option<Option<Product>>]) -> Result<Option<Product>> {
        let refuse = |why: String| Err(refused(self.operation, why, self.summary));
        let Some(node) = products.get(at as usize) else { return refuse(format!("a product is placed that is not in the list ({at})")) };
        if let Some(made) = known[at as usize] {
            return Ok(made);
        }
        if depth > MAX_DEPTH {
            return refuse(format!("the assembly is more than {MAX_DEPTH} levels deep, or holds itself"));
        }
        // One that holds itself is nothing to write inside itself.
        known[at as usize] = Some(None);
        let mut inside = Vec::new();
        for c in &node.children {
            if let Some(product) = self.product(products, c.product, depth + 1, known)? {
                inside.push((product, c));
            }
        }
        let made = if inside.is_empty() {
            if node.bodies.is_empty() { None } else { Some(self.part(&node.name, &node.bodies)?) }
        } else {
            let assembly = self.document.assembly(&node.name)?;
            // An assembly's shape is that of what is placed in it: its own bodies are a product of its name.
            if !node.bodies.is_empty() {
                let own = self.part(&node.name, &node.bodies)?;
                self.place(assembly, own, &NOWHERE, &node.name)?;
            }
            for (product, c) in inside {
                self.place(assembly, product, &c.placement, &c.name)?;
            }
            Some(assembly)
        };
        known[at as usize] = Some(made);
        Ok(made)
    }

    fn place(&mut self, assembly: Product, product: Product, placement: &[f64], name: &str) -> Result<()> {
        let Ok(matrix) = placement.try_into() else {
            return Err(refused(self.operation, format!("a placement has 12 numbers, not {}", placement.len()), self.summary));
        };
        if self.document.place(assembly, product, matrix, name)? {
            return Ok(());
        }
        Err(not_built(self.operation, format!("OCCT would not place {} in its assembly", json_text(name)), self.summary))
    }

    /// A look as OCCT takes it: its colours are linear, and its writer turns them into sRGB again, which gives the look's own
    /// values.
    fn color(&self, look: &StepLook) -> Result<[f64; 4]> {
        let part = |k: usize| look.color.get(k..k + 2).and_then(|hex| u8::from_str_radix(hex, 16).ok()).map(|c| linear(f64::from(c) / 255.0));
        let (true, Some(r), Some(g), Some(b)) = (look.color.starts_with('#'), part(1), part(3), part(5)) else {
            return Err(refused(self.operation, format!("a colour is written #rrggbb, not {}", json_text(&look.color)), self.summary));
        };
        Ok([r, g, b, look.opacity.clamp(0.0, 1.0)])
    }
}

/// A channel of a colour in sRGB as linear light.
fn linear(c: f64) -> f64 {
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}
