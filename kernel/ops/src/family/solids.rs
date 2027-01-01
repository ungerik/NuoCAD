//! Solids, booleans and what is read off a body.

use super::not_yet;
use crate::body::Body;
use crate::fault::{Explain, Result, refused};
use crate::{Outcome, Session, boolean, edges, extrude, face_set, faces, measure, names, overlay, parts, primitive, recorded, sides, surfaces, tessellate};
use nuocad_kernel_api::*;
use nuocad_kernel_geom::js::json_numbers;
use nuocad_kernel_geom_solidcore::taper::built_past_closing;
use nuocad_kernel_occt::{Kind, Shape};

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
        Request::CheckTaper(CheckTaper { profiles, extent }) => Outcome::told(Response::Said(built_past_closing(&profiles, &extent))),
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
        Request::Lumps(OfBody { body }) => {
            let solids = session.body(op, body)?.shape.explore(Kind::Solid).explain(op, || "1 body".into())?;
            Outcome { shapes: solids.into_iter().map(Body::of).collect(), history: History::default(), value: Box::new(|ids| Response::Bodies(ids.to_vec())) }
        }
        Request::FaceSetTool(FaceSet { body, faces: list, roles }) => match face_set::face_set_tool(&*session.body(op, body)?, &list, &roles)? {
            Err(refusal) => Outcome::told(Response::FaceSet(FaceSetAnswer::Refusal(refusal))),
            Ok(face_set::Tools { tools, joins, added }) => {
                let (shapes, roles): (Vec<_>, Vec<_>) = tools.into_iter().unzip();
                let value = move |ids: &[BodyId]| {
                    let tools = ids.iter().zip(roles).map(|(body, face_roles)| RoledBody { body: *body, face_roles }).collect();
                    Response::FaceSet(FaceSetAnswer::Tool(FaceSetTool { tools, joins, added }))
                };
                Outcome { shapes, history: History::default(), value: Box::new(value) }
            }
        },
        Request::FaceSlab(FaceSlab { body, at, from, to }) => {
            Outcome::built(faces::face_slab(&session.body(op, body)?.shape, at, from, to)?, History::default())
        }
        Request::Triangles(Triangles { body, tolerance }) => {
            Outcome::told(Response::Triangles(tessellate::triangles(&session.body(op, body)?.shape, tolerance)?))
        }
        Request::EdgeCurve(AtPoint { body, at }) => Outcome::told(Response::Curve(edges::edge_curve(&session.body(op, body)?.shape, at)?)),
        Request::EdgePieces(AtPoint { body, at }) => Outcome::told(Response::Pieces(edges::edge_pieces(&session.body(op, body)?.shape, at)?)),
        Request::EdgesAt(AtPoint { body, at }) => Outcome::told(Response::EdgesAt(edges::edges_at(&session.body(op, body)?.shape, at)?)),
        Request::EdgeEnds(OfBody { body }) => Outcome::told(Response::EdgeEnds(edges::edge_ends(&session.body(op, body)?.shape)?)),
        Request::EdgeTopology(OfBody { body }) => Outcome::told(Response::EdgeTopology(edges::edge_topology(&session.body(op, body)?.shape)?)),
        Request::FaceGeometry(AtPoint { body, at }) => Outcome::told(Response::FaceGeometry(faces::face_geometry(&session.body(op, body)?.shape, at)?)),
        Request::FaceDescriptors(OfBody { body }) => Outcome::told(Response::Descriptors(faces::face_descriptors(&session.body(op, body)?.shape)?)),
        Request::FacesAt(FacesAt { body, at, within }) => Outcome::told(Response::Places(faces::faces_at(&session.body(op, body)?.shape, at, within)?)),
        Request::FacesAmong(OfTheseFaces { body, faces: list }) => {
            Outcome::told(Response::FacesAmong(faces::faces_among(&session.body(op, body)?.shape, &list)?))
        }
        Request::FaceInside(OfFace { body, face }) => Outcome::told(Response::Point(faces::face_inside(&session.body(op, body)?.shape, face)?)),
        Request::FaceNormal(NearFace { body, face, at }) => Outcome::told(Response::Point(faces::face_normal(&session.body(op, body)?.shape, face, at)?)),
        Request::FaceNearest(NearFace { body, face, at }) => Outcome::told(Response::Nearest(faces::face_nearest(&session.body(op, body)?.shape, face, at)?)),
        Request::SmoothFaces(OfFace { body, face }) => Outcome::told(Response::Places(faces::smooth_faces(&session.body(op, body)?.shape, face)?)),
        Request::Holds(AtPoint { body, at }) => Outcome::told(Response::Truth(sides::holds(&session.body(op, body)?.shape, at)?)),
        Request::Where(AtPoints { body, points }) => Outcome::told(Response::Where(sides::places(&session.body(op, body)?.shape, &points)?)),
        Request::Distance(Distance { a, b, a_faces, b_faces, shift }) => {
            let (a, b) = (session.body(op, a)?, session.body(op, b)?);
            let (first, second) = (sides::Side { shape: &a.shape, faces: a_faces.as_deref() }, sides::Side { shape: &b.shape, faces: b_faces.as_deref() });
            Outcome::told(Response::Distance(sides::distance(first, second, shift)?))
        }
        Request::SignedDistances(AtPoints { body, points }) => {
            Outcome::told(Response::Distances(sides::signed_distances(&session.body(op, body)?.shape, &points)?))
        }
        Request::OpenEdges(OfBody { body }) => {
            let count = parts::open_edge_count(&session.body(op, body)?.shape).explain(op, || "open edges".into())?;
            Outcome::told(Response::Count(count as u32))
        }
        other => return Err(not_yet(&other)),
    })
}
