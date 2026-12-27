use crate::body::Body; use crate::fault::{Result, unsupported}; use nuocad_kernel_api::*; use nuocad_kernel_occt::Shape; use std::rc::Rc;
pub struct Made { pub shape: Shape, pub topology: Topology, pub origins: Vec<FaceOrigin> }
pub fn fillet(_b: &Body, _e: &EdgePick, _r: f64, _n: Option<FilletNames>, _on: Option<&[Option<Rc<Body>>]>) -> Result<Made> { Err(unsupported("fillet", "todo", "")) }
