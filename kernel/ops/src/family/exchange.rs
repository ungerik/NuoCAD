//! Files, and bodies from meshes.

use super::not_yet;
use crate::body::Body;
use crate::fault::Result;
use crate::write_step::{Node, Placed, Source, Written, summary_of, write_step, write_step_assembly};
use crate::{Outcome, Session, mesh_solid, step};
use nuocad_kernel_api::*;

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    Ok(match request {
        Request::ReadStep(ReadStep { file, up, frame }) => read(step::read_step(&file.0, up, frame)?),
        Request::WriteStep(WriteStep { product, bodies }) => {
            let summary = summary_of(&product, bodies.len());
            let bodies = bodies_of(session, op, bodies, &summary)?;
            Outcome::told(Response::Bytes(Bytes(write_step(&product, &bodies)?)))
        }
        Request::WriteStepAssembly(WriteStepAssembly { products, root }) => {
            let summary = format!("an assembly of {} products", products.len());
            let node = |StepProduct { name, bodies, children }| {
                let children = children.into_iter().map(|PlacedProduct { product, placement, name }| Placed { product, placement, name }).collect();
                Ok(Node { name, bodies: bodies_of(session, op, bodies, &summary)?, children })
            };
            let products = products.into_iter().map(node).collect::<Result<Vec<_>>>()?;
            Outcome::told(Response::Bytes(Bytes(write_step_assembly(&products, root)?)))
        }
        Request::MeshToSolid(MeshToSolid { mesh, tolerance }) => Outcome::built(mesh_solid::mesh_to_solid(mesh, tolerance)?, History::default()),
        other => return Err(not_yet(&other)),
    })
}

fn bodies_of(session: &Session, operation: &str, bodies: Vec<StepBody>, summary: &str) -> Result<Vec<Written>> {
    let one = |StepBody { name, body, look, faces }| {
        let body = match body {
            StepSource::Body(id) => Source::Body(session.body(operation, id)?),
            StepSource::Mesh(mesh) => Source::Mesh(mesh_solid::mesh_of(operation, mesh, summary)?),
        };
        Ok(Written { name, body, look, faces: faces.unwrap_or_default() })
    };
    bodies.into_iter().map(one).collect()
}

/// A file's bodies as an answer: the exact ones have ids, the meshes are in it themselves.
fn read((read, left_out): (Vec<step::Read>, usize)) -> Outcome {
    let (mut shapes, mut rest) = (Vec::new(), Vec::new());
    for step::Read { body, topology, solid, valid, entity, location } in read {
        let mesh = match body {
            step::Source::Exact(shape) => {
                shapes.push(Body::of(shape));
                None
            }
            step::Source::Mesh(m) => Some(Mesh { positions: Doubles(m.positions), indices: Indices(m.indices) }),
        };
        rest.push((mesh, topology, solid, valid, entity, location));
    }
    let value = move |ids: &[BodyId]| {
        let mut ids = ids.iter();
        let shape = |(mesh, topology, solid, valid, entity, location): (Option<Mesh>, _, _, _, _, _)| {
            let body = mesh.map_or_else(|| StepSource::Body(*ids.next().expect("each exact body has an id")), StepSource::Mesh);
            StepShape { body, topology, solid, valid, entity, location }
        };
        Response::Step(StepRead { shapes: rest.into_iter().map(shape).collect(), left_out: left_out as u32 })
    };
    Outcome { shapes, history: History::default(), value: Box::new(value) }
}
