//! The requests, handed to the operations. One file per family of kernel/api, so that work on one family touches no file of
//! another: a family's file names each of its requests that the kernel does, and answers `not_yet` to the rest.

mod edits;
mod exchange;
mod inspection;
mod rounds;
mod sections;
mod session;
mod solids;
mod surfaces;
mod sweeps;

use crate::fault::{Fault, Result, unsupported};
use crate::{Outcome, Session};
use nuocad_kernel_api::{Family, Request};

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    match request.family() {
        Family::Solids => solids::perform(session, request),
        Family::Rounds => rounds::perform(session, request),
        Family::Sweeps => sweeps::perform(session, request),
        Family::Surfaces => surfaces::perform(session, request),
        Family::Exchange => exchange::perform(session, request),
        Family::Sections => sections::perform(session, request),
        Family::Inspection => inspection::perform(session, request),
        Family::Edits => edits::perform(session, request),
        Family::Session => session::perform(session, request),
    }
}

/// The refusal of a request that the kernel does not do yet.
fn not_yet(request: &Request) -> Fault {
    let op = request.op();
    unsupported(op, format!("not supported yet: {op} in this kernel"), "")
}
