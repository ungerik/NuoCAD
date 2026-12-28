//! The session's own requests: bodies as bytes, and failures on request.

use super::not_yet;
use crate::body::Body;
use crate::fault::{Explain, Result, refused};
use crate::{Outcome, Session};
use nuocad_kernel_api::*;
use nuocad_kernel_occt as occt;

pub fn perform(session: &Session, request: Request) -> Result<Outcome> {
    let op = request.op();
    Ok(match request {
        Request::WriteBodies(WriteBodies { bodies }) => {
            let summary = || format!("{} bodies", bodies.len());
            if bodies.is_empty() {
                return Err(refused(op, "no body to write", summary()));
            }
            let own = bodies.iter().map(|b| session.body(op, *b)).collect::<Result<Vec<_>>>()?;
            Outcome::told(Response::Bytes(Bytes(occt::write_shapes(own.iter().map(|b| &b.shape)).explain(op, summary)?)))
        }
        Request::ReadBodies(ReadBodies { file, apart }) => {
            let summary = || format!("{} bytes", file.0.len());
            let mut shapes: Vec<_> = occt::read_shapes(&file.0).explain(op, summary)?.into_iter().collect();
            if apart == Some(true) {
                let [whole] = &shapes[..] else { return Err(refused(op, "the bytes hold more than one shape", summary())) };
                // The parts of a solid are its shells, which enclose nothing.
                if !whole.is_compound() {
                    return Err(refused(op, "the bytes hold one body and no group of them", summary()));
                }
                shapes = whole.children().explain(op, summary)?.into_iter().collect();
            }
            Outcome { shapes: shapes.into_iter().map(Body::of).collect(), history: History::default(), value: Box::new(|ids| Response::Bodies(ids.to_vec())) }
        }
        Request::Fail(Fail { how, body }) => {
            body.map(|b| session.body(op, b)).transpose()?;
            match how {
                FailHow::Panic => panic!("asked to panic"),
                FailHow::PanicHalfway => Outcome { shapes: Vec::new(), history: History::default(), value: Box::new(|_| panic!("asked to panic halfway")) },
                FailHow::Trap => {
                    occt::trap()?;
                    Outcome::told(Response::Truth(false))
                }
                FailHow::NotFinite => Outcome::told(Response::Number(f64::NAN)),
            }
        }
        other => return Err(not_yet(&other)),
    })
}
