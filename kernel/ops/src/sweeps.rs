//! Sections moved through space into solids. Translated from src/kernel/replicad.ts, whose functions of the same names these
//! are; what upstream's rules each follows is written there.

pub mod loft;
pub mod path;
pub mod pipe;
pub mod planar;
pub mod revolve;
pub mod screw;
pub mod turn;
mod walls;
pub mod wrap;

use crate::body::Body;
use crate::fault::Result;
use crate::parts::solid_count;
use crate::trace;
use nuocad_kernel_occt::Shape;

/// Whether what a sweep built is a valid solid, noted in the record as the check `what`.
fn is_solid(shape: &Shape, what: &str) -> Result<bool> {
    trace::built(shape);
    Ok(trace::check(what, solid_count(shape)? != 0 && trace::stage("check", || shape.is_valid())?))
}

/// A body on its way through an operation, with the names of its faces in their order.
struct Roled {
    body: Body,
    roles: Vec<String>,
}

impl Roled {
    fn operand(&self) -> crate::boolean::Operand<'_> {
        crate::boolean::Operand { body: &self.body, roles: &self.roles }
    }
}
