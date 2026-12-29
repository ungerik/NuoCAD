//! Files, and bodies from meshes.

use super::not_yet;
use crate::body::Body;
use crate::fault::Result;
use crate::write_step::{write_step, write_step_assembly};
use crate::{Outcome, Session, mesh_solid, step};
use nuocad_kernel_api::*;

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    Ok(match request {
        Request::ReadStep(ReadStep { file, up, frame }) => read(step::read_step(&file.0, up, frame)?),
        Request::WriteStep(asked) => Outcome::told(Response::Bytes(Bytes(write_step(session, asked)?))),
        Request::WriteStepAssembly(asked) => Outcome::told(Response::Bytes(Bytes(write_step_assembly(session, asked)?))),
        Request::MeshToSolid(MeshToSolid { mesh, tolerance }) => Outcome::built(mesh_solid::mesh_to_solid(mesh, tolerance)?, History::default()),
        other => return Err(not_yet(&other)),
    })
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
            step::Source::Mesh(m) => Some(StepSource::Mesh(Mesh { positions: Doubles(m.positions), indices: Indices(m.indices) })),
        };
        rest.push((mesh, move |body| StepShape { body, topology, solid, valid, entity, location }));
    }
    let value = move |ids: &[BodyId]| {
        let mut ids = ids.iter();
        let mut body = |mesh: Option<StepSource>| mesh.unwrap_or_else(|| StepSource::Body(*ids.next().expect("each exact body has an id")));
        Response::Step(StepRead { shapes: rest.into_iter().map(|(mesh, shape)| shape(body(mesh))).collect(), left_out: left_out as u32 })
    };
    Outcome { shapes, history: History::default(), value: Box::new(value) }
}
