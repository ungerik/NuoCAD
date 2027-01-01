//! Faces of a finished body moved, split or taken away, and bodies resized and repaired.

use super::not_yet;
use super::surfaces::split_tool;
use crate::body::Body;
use crate::fault::Result;
use crate::sheets::Source;
use crate::{Outcome, Session, edits, inferred, recorded};
use nuocad_kernel_api::*;

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    Ok(match request {
        Request::Scale(Scale { body, about, factors }) => {
            let own = session.body(op, body)?;
            let out = edits::scaled(&own.shape, about, factors)?;
            // Its parts are in the same order.
            let faces = crate::parts::faces_of(&out)?.len() as u32;
            Outcome::body(out, recorded((0..faces).map(|k| FaceOrigin { face: k, input: 0, from: k }).collect()))
        }
        Request::RemoveFaces(OfFaces { source, faces }) => {
            let own = session.body(op, source.body)?;
            let pick = match faces {
                FacePick::All(_) => (0..crate::parts::faces_of(&own.shape)?.len() as u32).collect(),
                FacePick::At(list) => list,
            };
            let (built, origins) = edits::remove_faces(&own.shape, &source.topology, &pick)?;
            Outcome::built(built, recorded(origins))
        }
        Request::MoveFaces(MoveFaces { source, faces, by }) => {
            let (built, origins) = edits::move_faces(&*session.body(op, source.body)?, &source.topology, &faces, &by)?;
            Outcome::built(built, inferred(origins))
        }
        Request::SplitFaces(SplitFaces { source, faces, tools, laid }) => {
            let own = session.body(op, source.body)?;
            let bodies = tools.iter().map(|t| super::surfaces::split_body(session, op, t)).collect::<Result<Vec<_>>>()?;
            let with = tools.iter().zip(&bodies).map(|(t, b)| split_tool(t, b.as_ref(), op)).collect::<Result<Vec<_>>>()?;
            let (built, origins) = edits::split_faces(&own.shape, &source.topology, &faces, &with, laid.as_ref())?;
            Outcome::built(built, recorded(origins))
        }
        Request::CarryBody(CarryBody { source, by }) => {
            let (built, _) = edits::carry_body(&*session.body(op, source.body)?, &source.topology, &by)?;
            // Joined one after another: which face of the result is the body's own is told by its name.
            Outcome::built(built, History::default())
        }
        Request::Repair(Repair { source, gap, patch_holes }) => {
            let own = session.body(op, source.body)?;
            let ((shape, topology), report) = edits::repair(Source { shape: &own.shape, topology: &source.topology }, gap, patch_holes)?;
            Outcome {
                shapes: vec![Body::of(shape)],
                history: History::default(),
                value: Box::new(move |ids| Response::Repaired(Repaired { body: ids[0], topology, report })),
            }
        }
        other => return Err(not_yet(&other)),
    })
}
