//! Files, and bodies from meshes.

use super::not_yet;
use crate::body::Body;
use crate::fault::Result;
use crate::{Outcome, Session, step};
use nuocad_kernel_api::*;

pub fn perform(_: &Session, request: Request) -> Result<Outcome> {
    Ok(match request {
        Request::ReadStep(ReadStep { file, up, frame }) => {
            let (read, left_out) = step::read_step(&file.0, up, frame)?;
            let (mut shapes, mut rest) = (Vec::new(), Vec::new());
            for r in read {
                shapes.push(Body::of(r.shape));
                rest.push((r.topology, r.solid, r.valid, r.entity, r.location));
            }
            let value = move |ids: &[BodyId]| {
                let shape = |(body, (topology, solid, valid, entity, location)): (&BodyId, _)| StepShape {
                    body: StepSource::Body(*body),
                    topology,
                    solid,
                    valid,
                    entity,
                    location,
                };
                Response::Step(StepRead { shapes: ids.iter().zip(rest).map(shape).collect(), left_out: left_out as u32 })
            };
            Outcome { shapes, history: History::default(), value: Box::new(value) }
        }
        other => return Err(not_yet(&other)),
    })
}
