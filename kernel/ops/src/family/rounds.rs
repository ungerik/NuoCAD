//! Rounds, bevels, walls and offsets.

use super::not_yet;
use crate::body::Body;
use crate::fault::Result;
use crate::{Outcome, Session, draft, fillet, full_round, recorded};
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
        Request::FullRound(FullRound { body, faces, names }) => {
            let made = full_round::full_round(&*session.body(op, body)?, faces, names)?;
            let ((shape, topology), radius) = (made.built, made.radius);
            Outcome {
                shapes: vec![Body::of(shape)],
                history: made.history,
                value: Box::new(move |ids| Response::FullRounded(FullRounded { body: ids[0], topology, radius })),
            }
        }
        Request::DraftFaces(DraftFaces { source, faces, neutral, angle }) => {
            let own = session.body("draft", source.body)?;
            let (built, history) = draft::drafted_faces(&own.shape, &source.topology, &faces, &neutral, angle.0)?;
            Outcome::built(built, history)
        }
        other => return Err(not_yet(&other)),
    })
}
