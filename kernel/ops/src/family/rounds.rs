//! Rounds, bevels, walls and offsets.

use super::not_yet;
use crate::fault::Result;
use crate::{Outcome, Session, fillet, recorded};
use nuocad_kernel_api::*;

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    Ok(match request {
        Request::Fillet(Fillet { body, edges, radius, names, named_on }) => {
            let own = session.body(op, body)?;
            let earlier =
                named_on.map(|all| all.into_iter().map(|id| id.map(|id| session.body(op, id)).transpose()).collect::<Result<Vec<_>>>()).transpose()?;
            let made = fillet::fillet(&own, &edges, radius, names, earlier.as_deref())?;
            Outcome::built((made.shape, made.topology), recorded(made.origins))
        }
        other => return Err(not_yet(&other)),
    })
}
