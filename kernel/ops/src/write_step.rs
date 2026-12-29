//! Writing STEP files. Translated from src/kernel/replicad.ts: `writeStep`, `writeStepAssembly` and `writeXcaf`.

use crate::fault::{Explain, Result, not_built, refused};
use crate::mesh_solid::{mesh_of, mesh_shape};
use crate::parts::{Places, faces_of};
use crate::{Session, trace};
use nuocad_kernel_api::{StepBody, StepLook, StepProduct, StepSource, WriteStep, WriteStepAssembly};
use nuocad_kernel_geom::js::json_text;
use nuocad_kernel_geom::step_text::joined_strings;
use nuocad_kernel_occt::{Document, Kind, Product, Shapes, compound};

/// The most levels an assembly has. MAX_PLACEMENT_DEPTH of src/geom/placement.ts.
const MAX_DEPTH: usize = 64;
const NOWHERE: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

/// The bodies as one product, each under its name.
pub fn write_step(session: &Session, WriteStep { product, bodies }: WriteStep) -> Result<Vec<u8>> {
    let summary = format!("{} bodies as {}", bodies.len(), json_text(&product));
    if bodies.is_empty() {
        return Err(refused("writeStep", "no body to write", summary));
    }
    written(session, "writeStep", &summary, |w| w.part(&product, bodies).map(drop))
}

/// Products placed in one another, each written once. What nothing places is not looked at, as its bodies may be gone.
pub fn write_step_assembly(session: &Session, WriteStepAssembly { products, root }: WriteStepAssembly) -> Result<Vec<u8>> {
    let summary = format!("an assembly of {} products", products.len());
    if root as usize >= products.len() {
        return Err(refused("writeStepAssembly", format!("no product {root} to write"), summary));
    }
    written(session, "writeStepAssembly", &summary, |w| {
        let mut made = vec![None; products.len()];
        let mut products: Vec<_> = products.into_iter().map(Some).collect();
        if w.product(&mut products, root, 0, &mut made)?.is_none() {
            return Err(refused("writeStepAssembly", "the assembly holds no body to write", &summary));
        }
        Ok(())
    })
}

fn written(session: &Session, operation: &'static str, summary: &str, fill: impl FnOnce(&mut Writer) -> Result<()>) -> Result<Vec<u8>> {
    let make = || -> Result<Vec<u8>> {
        let mut w = Writer { session, operation, summary, document: Document::new()?, bodies: Shapes::new(), places: Places::default() };
        trace::stage("fill the document", || fill(&mut w))?;
        Ok(joined_strings(trace::stage("write", || w.document.write())?))
    };
    make().explain(operation, || summary.to_owned())
}

struct Writer<'a> {
    session: &'a Session,
    operation: &'static str,
    summary: &'a str,
    document: Document,
    /// The bodies that are in the document.
    bodies: Shapes,
    places: Places,
}

impl Writer<'_> {
    /// A product that holds bodies: they are its shape, each a part with its name.
    fn part(&mut self, name: &str, bodies: Vec<StepBody>) -> Result<Product> {
        let (mut shapes, mut said) = (Shapes::new(), Vec::with_capacity(bodies.len()));
        for StepBody { name, body, look, faces } in bodies {
            trace::in_time()?;
            let shape = match body {
                // The looks of single faces are for an exact body alone.
                StepSource::Mesh(mesh) => {
                    said.push((name, look, None));
                    mesh_shape(&mesh_of(self.operation, mesh, self.summary)?)?
                }
                StepSource::Body(id) => {
                    said.push((name, look, faces));
                    let body = self.session.body(self.operation, id)?;
                    if self.places.find(&self.bodies, &body.shape).is_some() {
                        // Two bodies may be one shape (a file imported twice): the second is a copy, or it could have no name
                        // of its own. Moved by nothing, as today's adapter copies it: that makes 0 of a coordinate of -0.
                        body.shape.translated([0.0; 3])?
                    } else {
                        self.places.add(&body.shape, self.bodies.len());
                        self.bodies.push(body.shape.clone());
                        self.document.copy(&body.shape)?
                    }
                }
            };
            shapes.push(shape);
        }
        let product = self.document.part(name, &compound(&shapes)?)?;
        for ((name, look, looks), shape) in said.iter().zip(&shapes) {
            // OCCT writes the name of a solid or a shell, never that of a shape that groups some. A solid is its own only part.
            let mut parts = shape.explore(Kind::Solid)?;
            if parts.is_empty() {
                parts = shape.explore_outside(Kind::Shell, Kind::Solid)?;
            }
            if parts.is_empty() {
                parts.push(shape.clone());
            }
            let look = look.as_ref().map(|l| self.color(l)).transpose()?;
            for part in &parts {
                self.document.mark(product, part, Some(name), look)?;
            }
            let Some(looks) = looks.as_ref().filter(|l| !l.is_empty()) else { continue };
            let faces = faces_of(shape)?;
            for (index, look) in looks {
                if let Some(face) = faces.get(*index as usize) {
                    let look = self.color(look)?;
                    self.document.mark(product, face, None, Some(look))?;
                }
            }
        }
        Ok(product)
    }

    /// A product with all that is placed in it; none where it holds nothing to write. `products`: those not asked for yet;
    /// `made`: what became of the others.
    fn product(&mut self, products: &mut [Option<StepProduct>], at: u32, depth: usize, made: &mut [Option<Product>]) -> Result<Option<Product>> {
        let refuse = |why: String| Err(refused(self.operation, why, self.summary));
        let i = at as usize;
        let Some(asked) = products.get_mut(i) else { return refuse(format!("a product is placed that is not in the list ({at})")) };
        // One that holds itself is nothing to write inside itself: it is not made yet.
        let Some(StepProduct { name, bodies, children }) = asked.take() else { return Ok(made[i]) };
        if depth > MAX_DEPTH {
            return refuse(format!("the assembly is more than {MAX_DEPTH} levels deep, or holds itself"));
        }
        let mut inside = Vec::new();
        for c in children {
            if let Some(product) = self.product(products, c.product, depth + 1, made)? {
                inside.push((product, c));
            }
        }
        made[i] = if inside.is_empty() {
            if bodies.is_empty() { None } else { Some(self.part(&name, bodies)?) }
        } else {
            let assembly = self.document.assembly(&name)?;
            // An assembly's shape is that of what is placed in it: its own bodies are a product of its name.
            if !bodies.is_empty() {
                let own = self.part(&name, bodies)?;
                self.place(assembly, own, &NOWHERE, &name)?;
            }
            for (product, c) in inside {
                self.place(assembly, product, &c.placement, &c.name)?;
            }
            Some(assembly)
        };
        Ok(made[i])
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
