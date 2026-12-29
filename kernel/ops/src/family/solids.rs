//! Solids, booleans and what is read off a body.

use super::not_yet;
use crate::fault::{Explain, Result, refused};
use crate::{Outcome, Session, boolean, extrude, measure, names, overlay, parts, primitive, recorded, surfaces, tessellate};
use nuocad_kernel_api::*;
use nuocad_kernel_geom::js::json_numbers;
use nuocad_kernel_occt::Shape;

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    Ok(match request {
        Request::Primitive(Primitive { solid, frame }) => Outcome::built(primitive::primitive(&solid, &frame)?, History::default()),
        Request::Extrude(Extrude { profiles, frame, extent }) => Outcome::built(extrude::extrude(&profiles, &frame, &extent)?, History::default()),
        Request::Boolean(Boolean { operation, target, tools }) => {
            let bodies = std::iter::once(&target).chain(&tools).map(|x| session.body(op, x.body)).collect::<Result<Vec<_>>>()?;
            let operands: Vec<_> =
                bodies.iter().zip(std::iter::once(&target).chain(&tools)).map(|(body, x)| boolean::Operand { body, roles: &x.face_roles }).collect();
            let boolean::Answer { body, topology, pieces, origins } = boolean::boolean(operation, operands[0], &operands[1..])?;
            Outcome {
                shapes: body.into_iter().collect(),
                history: recorded(origins),
                value: Box::new(move |ids| Response::Boolean(BooleanResult { body: ids.first().copied(), topology, pieces: pieces as u32 })),
            }
        }
        Request::Transform(Transform { body, matrix }) => {
            let own = session.body(op, body)?;
            let m = <[f64; 12]>::try_from(&matrix[..]).ok().filter(|m| m.iter().all(|x| x.is_finite()));
            let m = m.ok_or_else(|| refused(op, "the matrix must be 12 finite numbers", json_numbers(&matrix)))?;
            let moved = own.shape.transformed(&m).explain(op, || "1 body".into())?;
            let same = (0..parts::faces_of(&moved)?.len() as u32).map(|k| FaceOrigin { face: k, input: 0, from: k }).collect();
            Outcome::body(moved, recorded(same))
        }
        Request::Measure(OfBody { body }) => Outcome::told(Response::Measures(measure::measure(&*session.body(op, body)?)?)),
        Request::Topology(OfBody { body }) => {
            let body = session.body(op, body)?;
            Outcome::told(Response::Topology(names::plain_topology(&body.shape).explain(op, || "body topology".into())?))
        }
        Request::Tessellate(Tessellate { body, purpose, tolerance }) => {
            Outcome::told(Response::Tessellation(tessellate::tessellate(&*session.body(op, body)?, purpose, tolerance)?))
        }
        Request::FaceSurfaces(OfBody { body }) => Outcome::told(Response::Surfaces(surfaces::face_surfaces(&session.body(op, body)?.shape)?)),
        Request::Meets(Meets { a, b }) => Outcome::told(Response::Truth(overlay::meets(&session.body(op, a)?.shape, &session.body(op, b)?.shape)?)),
        Request::FacesShare(FacesShare { a, face, b, other }) => {
            Outcome::told(Response::Share(overlay::faces_share(&session.body(op, a)?.shape, face, &session.body(op, b)?.shape, other)?))
        }
        Request::FaceStays(FaceStays { a, face, b, other, between }) => {
            let own = session.body(op, a)?;
            let last = PickedFaces { body: b, faces: vec![other] };
            let on: Vec<&PickedFaces> = std::iter::once(&last).chain(&between).collect();
            let bodies = on.iter().map(|x| session.body(op, x.body)).collect::<Result<Vec<_>>>()?;
            let on: Vec<(&Shape, &[u32])> = bodies.iter().zip(on).map(|(b, x)| (&b.shape, &x.faces[..])).collect();
            Outcome::told(Response::Truth(overlay::face_stays(&own.shape, face, &on)?))
        }
        other => return Err(not_yet(&other)),
    })
}
