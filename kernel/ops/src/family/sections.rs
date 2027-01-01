//! Sections and outlines.

use super::not_yet;
use crate::fault::Result;
use crate::{Outcome, Session, sections};
use nuocad_kernel_api::*;

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    Ok(Outcome::told(match request {
        Request::Section(Section { body, frame, face_at }) => Response::Curves(sections::section(&session.body(op, body)?.shape, &frame, face_at)?),
        Request::SectionPieces(SectionPieces { body, plane }) => Response::CurvePieces(sections::section_pieces(&session.body(op, body)?.shape, &plane)?),
        Request::SectionRegions(SectionRegions { body, plane }) => Response::Regions(sections::section_regions(&session.body(op, body)?.shape, &plane)?),
        Request::Silhouette(Silhouette { body, frame }) => Response::Curves(sections::silhouette(&session.body(op, body)?.shape, &frame)?),
        other => return Err(not_yet(&other)),
    }))
}
