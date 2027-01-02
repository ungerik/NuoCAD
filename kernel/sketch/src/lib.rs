//! Answers the sketch requests of NuoCAD's kernel API with upstream solidcraft's sketch solver.
//!
//! A request holds everything its answer depends on, and nothing is kept between two of them but the record of the last
//! one ([`record`]).

mod fault;
mod freedoms;
mod solidcraft_adapter;
mod solve;
mod touch;
mod trace;
mod wires;

use fault::Fault;
use nuocad_kernel_api::{DebugRecord, Done, Failure, History, Panic, Refusal, Sketch, SketchBuildInfo, SketchRequest, Spent};
use serde_json::Value;
use web_time::Instant;

/// Answers one request. The value's type is the one [`nuocad_kernel_api`] gives for the request's `op`.
pub fn answer(request: &SketchRequest) -> Result<Done<Value>, Box<Failure>> {
    trace::begin();
    let started = Instant::now();
    let (sketch, answered) = match request {
        SketchRequest::SolveSketch(r) => (Some(&r.sketch), solve::solve(r).and_then(value)),
        SketchRequest::SketchDetermined { sketch } => (Some(sketch), freedoms::determined(sketch).and_then(value)),
        SketchRequest::SketchFreedoms { sketch, determined } => (Some(sketch), freedoms::freedoms(sketch, determined.as_ref()).and_then(value)),
        SketchRequest::SolveWires(r) => (None, wires::solve(r).and_then(value)),
        SketchRequest::CrashSketch => (None, trace::attempt("a panic on request", || panic!("a panic on request"), |_| String::new())),
    };
    match answered {
        Ok(value) => {
            let spent = Spent { ms: started.elapsed().as_secs_f64() * 1000.0, stages: trace::stages(), asked: None };
            Ok(Done { value, history: History::default(), notices: Vec::new(), spent })
        }
        Err(fault) => {
            let input = match request {
                SketchRequest::SolveWires(r) => format!("{} 3D curves, {} constraints, {} moves", r.wires.len(), r.constraints.len(), r.moves.len()),
                _ => sketch.map(in_short).unwrap_or_default(),
            };
            Err(Box::new(fault.told(request.op(), input)))
        }
    }
}

fn value(v: impl serde::Serialize) -> Result<Value, Fault> {
    serde_json::to_value(v).map_err(Fault::unread)
}

/// Answers a request written as JSON.
pub fn answer_json(request: &[u8]) -> Result<Done<Value>, Box<Failure>> {
    match serde_json::from_slice(request) {
        Ok(request) => answer(&request),
        Err(e) => {
            trace::begin();
            Err(Box::new(Fault::refused(Refusal::Request, format!("the request cannot be read: {e}")).told("", format!("{} bytes", request.len()))))
        }
    }
}

fn in_short(s: &Sketch) -> String {
    format!("{} points, {} curves, {} constraints, {} offsets", s.points.len(), s.curves.len(), s.constraints.len(), s.offsets.len())
}

/// The debug record of the request that runs, or ran last: for whoever outlives it.
pub fn record(panic: Option<Panic>) -> DebugRecord {
    trace::record(panic)
}

/// What this was built from.
pub fn build_info() -> SketchBuildInfo {
    SketchBuildInfo {
        id: env!("NUOCAD_SKETCH_ID").to_owned(),
        solver: env!("NUOCAD_SKETCH_SOLVER").to_owned(),
        kernel: env!("CARGO_PKG_VERSION").to_owned(),
        rust: env!("NUOCAD_SKETCH_RUST").to_owned(),
        flags: env!("NUOCAD_SKETCH_FLAGS").to_owned(),
    }
}
