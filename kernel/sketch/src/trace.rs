//! What a request has done so far, for its debug record. It is kept outside the call, so that what a panic leaves can
//! still be told.

use nuocad_kernel_api::{DebugRecord, Panic, StageTime, Tried};
use solidcraft_sketch::SolveReport;
use std::sync::{Mutex, PoisonError};
use web_time::Instant;

/// How many ways are kept, the latest ones: a request for freedoms solves once for every coordinate.
const KEPT: usize = 64;

#[derive(Default)]
struct Trace {
    stages: Vec<StageTime>,
    attempts: Vec<Tried>,
}

static TRACE: Mutex<Trace> = Mutex::new(Trace { stages: Vec::new(), attempts: Vec::new() });

fn with<T>(f: impl FnOnce(&mut Trace) -> T) -> T {
    // The lock is never held while the solver runs, so a panic of the solver finds it free.
    f(&mut TRACE.lock().unwrap_or_else(PoisonError::into_inner))
}

pub fn begin() {
    with(|t| *t = Trace::default());
}

/// Runs a part of the request and keeps what it took. A stage that a panic ends has no time.
pub fn stage<T>(name: &str, f: impl FnOnce() -> T) -> T {
    let started = Instant::now();
    let done = f();
    let ms = started.elapsed().as_secs_f64() * 1000.0;
    with(|t| match t.stages.iter_mut().find(|s| s.stage == name) {
        Some(s) => s.ms += ms,
        None => t.stages.push(StageTime { stage: name.to_owned(), ms }),
    });
    done
}

/// Runs one way to answer; while it runs, its outcome says so.
pub fn attempt<T>(what: &str, f: impl FnOnce() -> T, outcome: impl FnOnce(&T) -> String) -> T {
    with(|t| {
        if t.attempts.len() == KEPT {
            t.attempts.remove(0);
        }
        t.attempts.push(Tried { what: what.to_owned(), outcome: "running".to_owned() });
    });
    let done = f();
    let came = outcome(&done);
    with(|t| {
        if let Some(last) = t.attempts.last_mut() {
            last.outcome = came;
        }
    });
    done
}

/// One solve of upstream's.
pub fn solve(what: &str, f: impl FnOnce() -> SolveReport) -> SolveReport {
    attempt(what, f, said)
}

fn said(r: &SolveReport) -> String {
    let came = match (r.ok(), r.folded.is_empty()) {
        (true, true) => "solved",
        (true, false) => "solved with a part turned over",
        (false, _) => "not solved",
    };
    format!("{came}: {} iterations, largest residual {:e}, {} degrees of freedom", r.iterations, r.max_residual, r.dof)
}

pub fn stages() -> Vec<StageTime> {
    with(|t| t.stages.clone())
}

/// The record of the request as far as it got.
pub fn record(panic: Option<Panic>) -> DebugRecord {
    with(|t| DebugRecord {
        panic,
        stages: t.stages.clone(),
        attempts: t.attempts.clone(),
        memory_bytes: memory_bytes(),
        build: env!("NUOCAD_SKETCH_ID").to_owned(),
        ..DebugRecord::default()
    })
}

#[cfg(target_arch = "wasm32")]
fn memory_bytes() -> f64 {
    core::arch::wasm32::memory_size(0) as f64 * 65536.0
}
/// Only the WebAssembly file has a memory of its own.
#[cfg(not(target_arch = "wasm32"))]
fn memory_bytes() -> f64 {
    0.0
}
