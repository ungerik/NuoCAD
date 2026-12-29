//! What an operation says about itself: its stages with their times, the ways it tried and the checks it made. Kept for
//! the answer, and written into the shim's debug area as it happens, where it outlives a trap.

use nuocad_kernel_api::{Notice, NoticeCode, StageTime, Tried};
use nuocad_kernel_occt as occt;
use std::cell::RefCell;

#[derive(Default)]
pub struct Trace {
    pub stages: Vec<StageTime>,
    pub attempts: Vec<Tried>,
    pub checks: Vec<Tried>,
    /// The stages that run now, the innermost last.
    pub running: Vec<&'static str>,
    /// The innermost stage of the last failure, until another stage begins: whoever hears of it may go on another way.
    pub failed: Option<&'static str>,
    /// The last body it built, whatever came of it.
    pub built: Option<occt::Shape>,
    pub notices: Vec<Notice>,
}

/// As many attempts and checks as an answer lists: a search can make thousands.
const MOST: usize = 200;

thread_local! {
    static TRACE: RefCell<Trace> = RefCell::default();
}

/// Starts the record of an operation.
pub fn begin(operation: &str) {
    TRACE.set(Trace::default());
    occt::clear_debug();
    occt::note(&format!("begin {operation}"));
}

/// The record of the operation that ends.
pub fn end() -> Trace {
    TRACE.take()
}

thread_local! {
    static DEADLINE: std::cell::Cell<Option<f64>> = const { std::cell::Cell::new(None) };
}

/// When the running operation should stop, on the shim's clock.
pub fn deadline(at: Option<f64>) {
    DEADLINE.set(at);
    occt::set_deadline(at);
}

/// Fails once the deadline has passed. For loops of short calls, which OCCT has no place to stop in.
pub fn in_time() -> crate::fault::Result<()> {
    match DEADLINE.get() {
        Some(at) if occt::now() >= at => Err(crate::fault::stopped()),
        _ => Ok(()),
    }
}

/// Runs a part of an operation under a name.
pub fn stage<T, E>(name: &'static str, part: impl FnOnce() -> Result<T, E>) -> Result<T, E> {
    occt::note(&format!("stage {name}"));
    TRACE.with_borrow_mut(|t| {
        t.running.push(name);
        t.failed = None;
    });
    let start = occt::now();
    let out = part();
    let ms = occt::now() - start;
    TRACE.with_borrow_mut(|t| {
        t.stages.push(StageTime { stage: name.into(), ms });
        t.running.pop();
        if out.is_err() {
            t.failed.get_or_insert(name);
        }
    });
    out
}

/// Keeps a body that was built, so that a failure can say what it had.
pub fn built(shape: &occt::Shape) {
    TRACE.with_borrow_mut(|t| t.built = Some(shape.clone()));
}

/// A reservation about what the operation answers, as a sentence for the user.
pub fn notice(code: NoticeCode, detail: impl Into<String>) {
    TRACE.with_borrow_mut(|t| t.notices.push(Notice { code, detail: detail.into() }));
}

/// The way that is tried next, for the record of one that ends in a trap.
pub fn trying(what: &str) {
    occt::note(&format!("trying {what}"));
}

/// One way that was tried, with what came of it.
pub fn tried(what: impl Into<String>, outcome: impl Into<String>) {
    keep("tried", what.into(), outcome.into(), |t| &mut t.attempts);
}

/// A check, and whether it passed.
pub fn check(what: impl Into<String>, passed: bool) -> bool {
    keep("check", what.into(), if passed { "passed" } else { "failed" }.into(), |t| &mut t.checks);
    passed
}

fn keep(word: &str, what: String, outcome: String, list: impl FnOnce(&mut Trace) -> &mut Vec<Tried>) {
    occt::note(&format!("{word} {what}: {outcome}"));
    TRACE.with_borrow_mut(|t| {
        let list = list(t);
        if list.len() < MOST {
            list.push(Tried { what, outcome });
        }
    });
}
