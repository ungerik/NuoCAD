//! What is measured on exact edges and faces.

use super::not_yet;
use crate::fault::Result;
use crate::{Outcome, Session, inspection};
use nuocad_kernel_api::*;

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    Ok(Outcome::told(match request {
        Request::EdgeShapes(OfBody { body }) => Response::EdgeShapes(inspection::edge_shapes(&session.body(op, body)?.shape)?),
        Request::FaceForms(OfBody { body }) => Response::FaceForms(inspection::face_forms(&session.body(op, body)?.shape)?),
        Request::SampleFaces(SampleFaces { body, faces, across }) => {
            Response::Samples(inspection::sample_faces(&session.body(op, body)?.shape, &faces, across)?)
        }
        Request::FaceNets(FaceNets { body, faces }) => Response::Nets(inspection::face_nets(&session.body(op, body)?.shape, &faces)?),
        Request::Tightest(Tightest { body, faces, edges }) => Response::Tightest(inspection::tightest(&session.body(op, body)?.shape, &faces, &edges)?),
        Request::Seams(Seams { body, edges, samples }) => Response::Seams(inspection::seams(&session.body(op, body)?.shape, &edges, samples)?),
        Request::Rays(Rays { body, rays, least }) => Response::Hits(inspection::rays(&session.body(op, body)?.shape, &rays, least)?),
        Request::Crossings(Crossings { a, b }) => {
            let (one, other) = (session.body(op, a.body)?, session.body(op, b.body)?);
            Response::Curved(inspection::crossings([&one.shape, &other.shape], [&a.faces, &b.faces])?)
        }
        Request::ProjectOnto(ProjectOnto { pieces, onto, along }) => {
            Response::Curved(inspection::project_onto(&pieces, &session.body(op, onto.body)?.shape, &onto.faces, along)?)
        }
        other => return Err(not_yet(&other)),
    }))
}
