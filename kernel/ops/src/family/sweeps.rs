//! Sweeps, turns and lofts.

use super::not_yet;
use crate::fault::Result;
use crate::{Outcome, Session};
use nuocad_kernel_api::Request;

pub fn perform(_: &Session, request: Request) -> Result<Outcome> {
    Err(not_yet(&request))
}
