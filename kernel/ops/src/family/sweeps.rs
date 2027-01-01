//! Sweeps, turns and lofts.

use super::not_yet;
use crate::body::Body;
use crate::fault::Result;
use crate::sweeps::{check, loft, path, planar, revolve, screw, wrap};
use crate::{Outcome, Session};
use nuocad_kernel_api::{History, Known, Lofted, Request, Response};

/// How well each face's curve is known. No body goes in, so there is none whose faces could have changed or gone, and
/// `faces` is empty: the curve a face grew from is in its name.
fn drawn(generated: Known) -> History {
    History { generated, modified: Known::Exact, deleted: Known::Exact, faces: Vec::new() }
}

pub fn perform(_: &Session, request: Request) -> Result<Outcome> {
    Ok(match request {
        // By OCCT's own record of what each edge drew, or by the walls as they were sewn.
        Request::Sweep(r) => Outcome::built(planar::sweep(&r)?, drawn(Known::Exact)),
        Request::SweepPath(r) => Outcome::built(path::sweep_path(&r)?, drawn(Known::Exact)),
        Request::CheckSweep(r) => Outcome::told(Response::Flaws(check::check_sweep(&r)?)),
        Request::ScrewSweep(r) => Outcome::built(screw::screw_sweep(&r)?, drawn(Known::Exact)),
        // By the drawn curve nearest a point of the face.
        Request::Revolve(r) => Outcome::built(revolve::revolve(&r)?, drawn(Known::Inferred)),
        Request::RevolveProfiles(r) => Outcome::built(revolve::revolve_profiles(&r)?, drawn(Known::Inferred)),
        Request::LoftProfiles(r) => {
            let (shape, topology, crosses) = loft::loft_profiles(&r)?;
            Outcome {
                shapes: vec![Body::of(shape)],
                history: drawn(Known::Inferred),
                value: Box::new(move |ids| Response::Lofted(Lofted { body: ids[0], topology, crosses })),
            }
        }
        Request::Wrap(r) => Outcome::built(wrap::wrap(&r)?, drawn(Known::Inferred)),
        other => return Err(not_yet(&other)),
    })
}
