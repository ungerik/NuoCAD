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
