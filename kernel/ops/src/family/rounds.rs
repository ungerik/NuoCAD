//! Rounds, bevels, walls and offsets.

use super::not_yet;
use crate::body::Body;
use crate::fault::Result;
use crate::{Outcome, Session, chamfer, draft, fillet, full_round, offset, recorded, shell, thicken};
use nuocad_kernel_api::*;
use std::rc::Rc;

/// The earlier bodies that a request's edges were read from.
fn earlier(session: &Session, op: &str, named_on: Option<Vec<Option<BodyId>>>) -> Result<Option<Vec<Option<Rc<Body>>>>> {
    named_on.map(|all| all.into_iter().map(|id| id.map(|id| session.body(op, id)).transpose()).collect()).transpose()
}

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    Ok(match request {
        Request::Fillet(Fillet { body, edges, radius, names, named_on }) => {
            let (own, earlier) = (session.body(op, body)?, earlier(session, op, named_on)?);
            let made = fillet::fillet(&own, &edges, radius, names, earlier.as_deref())?;
            Outcome::built((made.shape, made.topology), recorded(made.origins))
        }
        Request::Chamfer(Chamfer { body, edges, size, names, named_on }) => {
            let (own, earlier) = (session.body(op, body)?, earlier(session, op, named_on)?);
            let (built, history) = chamfer::chamfer(&own, &edges, size, names, earlier.as_deref())?;
            Outcome::built(built, history)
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
        Request::Shell(Shell { body, open, options, names }) => {
            let made = shell::shell(&*session.body(op, body)?, &open, options, names)?;
            let ((shape, topology), pieces) = (made.built, made.pieces as u32);
            Outcome {
                shapes: vec![Body::of(shape)],
                history: made.history,
                value: Box::new(move |ids| Response::Shelled(Shelled { body: ids[0], topology, pieces })),
            }
        }
        Request::DraftFaces(DraftFaces { source, faces, neutral, angle }) => {
            let own = session.body("draft", source.body)?;
            let (built, history) = draft::drafted_faces(&own.shape, &source.topology, &faces, &neutral, angle.0)?;
            Outcome::built(built, history)
        }
        Request::OffsetFaces(request) => {
            let (built, history) = offset::offset_faces(&session.body(op, request.source.body)?.shape, &request)?;
            Outcome::built(built, history)
        }
        Request::Thicken(Thicken { source, thickness, symmetric }) => {
            let (built, history) = thicken::thicken(&session.body(op, source.body)?.shape, &source.topology, thickness, symmetric)?;
            Outcome::built(built, history)
        }
        other => return Err(not_yet(&other)),
    })
}
