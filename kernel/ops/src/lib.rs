//! NuoCAD's modelling operations. A [`Session`] holds bodies; [`Session::run`] takes a request and answers what it made or
//! why it made nothing. It never changes a body, and it keeps no body of an operation that failed.

mod body;
mod boolean;
mod chamfer;
mod collapse;
mod curves;
mod draft;
mod edges;
mod edits;
mod extended;
mod extrude;
mod face_set;
mod faces;
mod family;
mod fault;
mod fillet;
mod full_round;
mod inspection;
mod limits;
mod lost;
mod measure;
mod mesh_solid;
mod names;
mod offset;
mod overlay;
mod parts;
mod primitive;
mod screws;
mod sections;
mod sheets;
mod shell;
mod sides;
mod skins;
mod step;
mod surfaces;
mod sweeps;
mod tessellate;
mod thicken;
mod trace;
mod wires;
mod write_step;

use body::Body;
use fault::{Fault, Result, Told, missing};
use nuocad_kernel_api::*;
use nuocad_kernel_occt as occt;
use occt::{Kind, Shape, Shapes};
use std::cell::RefCell;
use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::rc::Rc;

/// Lengths below this are refused: OCCT never returns on an extrusion of ~1e-162 mm.
const MIN_LENGTH_MM: f64 = 1e-6;
/// Far past any part: OCCT's precision model assumes a bounded modelling range.
const MODELLING_RANGE_MM: f64 = 1e7;

thread_local! {
    /// The panic that was caught last.
    static PANIC: RefCell<Option<Panic>> = const { RefCell::new(None) };
}

/// Sets the instance up. Once, before any session.
pub fn start() -> std::result::Result<(), occt::Error> {
    std::panic::set_hook(Box::new(|info| {
        let payload = info.payload();
        let message = payload.downcast_ref::<&str>().map(|s| (*s).to_owned()).or_else(|| payload.downcast_ref::<String>().cloned());
        let place = info.location().map_or_else(String::new, |l| format!("{}:{}", l.file(), l.line()));
        let panic = Panic { message: message.unwrap_or_else(|| "a panic without a message".into()), place };
        occt::note(&format!("panic at {}: {}", panic.place, panic.message));
        PANIC.set(Some(panic));
    }));
    occt::start()
}

/// What this module was built from. `cargo run -p xtask -- module` gives the values.
pub fn build_info() -> BuildInfo {
    let of = |x: Option<&str>| x.unwrap_or("unknown").to_owned();
    BuildInfo {
        id: of(option_env!("NUOCAD_KERNEL_ID")),
        occt: of(option_env!("NUOCAD_KERNEL_OCCT")),
        kernel: env!("CARGO_PKG_VERSION").into(),
        rust: of(option_env!("NUOCAD_KERNEL_RUST")),
        emscripten: of(option_env!("NUOCAD_KERNEL_EMSCRIPTEN")),
        flags: of(option_env!("NUOCAD_KERNEL_FLAGS")),
    }
}

/// Bodies that belong together, freed together.
pub struct Session {
    id: u32,
    next: u64,
    bodies: HashMap<u64, Rc<Body>>,
    unusable: bool,
    /// The bodies the running operation was given, in the order it asked for them.
    given: RefCell<Vec<Rc<Body>>>,
    /// The record of the last operation that was done, until `answered`.
    record: trace::Trace,
    /// The serial the last operation's first body has, had it made one.
    last: u64,
}

/// What an operation made, before its bodies have ids.
struct Outcome {
    shapes: Vec<Body>,
    history: History,
    /// The answer's value from the ids of `shapes`, in order.
    value: Box<dyn FnOnce(&[BodyId]) -> Response>,
}

impl Outcome {
    /// An answer without a body.
    fn told(value: Response) -> Self {
        Self { shapes: Vec::new(), history: History::default(), value: Box::new(|_| value) }
    }
    /// A body, with what is known of it when the operation hands over more than its shape.
    fn built((body, topology): (impl Into<Body>, Topology), history: History) -> Self {
        Self { shapes: vec![body.into()], history, value: Box::new(|ids| Response::Built(Built { body: ids[0], topology })) }
    }
    fn body(shape: Shape, history: History) -> Self {
        Self { shapes: vec![Body::of(shape)], history, value: Box::new(|ids| Response::Body(ids[0])) }
    }
}

/// OCCT's own record of what became of the inputs' faces.
fn recorded(faces: Vec<FaceOrigin>) -> History {
    History { generated: Known::Exact, modified: Known::Exact, deleted: Known::Exact, faces }
}

/// The same told from where each face lies, for operations whose record OCCT keeps with gaps or not at all.
fn inferred(faces: Vec<FaceOrigin>) -> History {
    History { generated: Known::Inferred, modified: Known::Inferred, deleted: Known::Inferred, faces }
}

impl Session {
    pub fn new(id: u32) -> Self {
        Self { id, next: 1, bodies: HashMap::new(), unusable: false, given: RefCell::default(), record: trace::Trace::default(), last: 1 }
    }

    /// Frees a body. One that is not there, or of another session, is left alone.
    pub fn release(&mut self, id: BodyId) {
        if id.session == self.id {
            self.bodies.remove(&id.serial);
        }
    }

    pub fn live_bodies(&self) -> usize {
        self.bodies.len()
    }

    /// A body's volume and its centre by Gauss–Kronrod integration alone, for tests of `measure`. None where that fails.
    pub fn volume_apart(&self, id: BodyId, accuracy: f64) -> Option<(f64, [f64; 3])> {
        self.bodies.get(&id.serial).filter(|_| id.session == self.id)?.shape.volume_by(occt::Integration::GaussKronrod(accuracy)).ok()
    }

    /// Runs one operation. All of its bodies are in the session after it, or none.
    pub fn run(&mut self, request: Request, budget: Budget) -> std::result::Result<Done<Response>, Box<Failure>> {
        let operation = request.op();
        self.answered();
        let start = occt::now();
        trace::begin(operation);
        trace::deadline(budget.deadline_ms.map(|ms| start + f64::from(ms)));
        PANIC.set(None);
        self.last = self.next;
        let made = if self.unusable { Err(Fault::Plain("an earlier fault left this session half changed".into())) } else { Ok(()) };
        let made = made.and_then(|()| catch_unwind(AssertUnwindSafe(|| family::perform(self, request))).unwrap_or_else(|_| Err(Fault::Plain(String::new()))));
        let published = made.and_then(|outcome| {
            // From here on a panic would leave some of the bodies in.
            catch_unwind(AssertUnwindSafe(|| self.publish(outcome))).map_err(|_| {
                self.unusable = true;
                Fault::Plain(String::new())
            })
        });
        let ms = occt::now() - start;
        let asked = budget.deadline_ms.map(|_| occt::stop_questions());
        trace::deadline(None);
        let mut trace = trace::end();
        let answer = match published {
            Ok((value, history)) => {
                let done = Done { value, history, notices: std::mem::take(&mut trace.notices), spent: Spent { ms, stages: trace.stages.clone(), asked } };
                self.record = trace;
                Ok(done)
            }
            Err(fault) => Err(self.failure(operation, fault, trace, ms)),
        };
        occt::clear_alerts();
        answer
    }

    /// Lets go of what the last operation was given and its record, once its answer is written.
    pub fn answered(&mut self) {
        self.given.borrow_mut().clear();
        self.record = trace::Trace::default();
    }

    /// The failure in place of the last answer, which holds a number that is not finite at `place`. The bodies it made are
    /// freed: what has such a number is not the part that was asked for.
    pub fn not_finite(&mut self, operation: &str, place: &str, ms: f64) -> Box<Failure> {
        (self.last..self.next).for_each(|serial| drop(self.bodies.remove(&serial)));
        let detail = "the kernel measured something that is not a finite number";
        let trace = std::mem::take(&mut self.record);
        let mut failure = self.failure(operation, Fault::Plain(detail.into()), trace, ms);
        failure.debug.checks.push(Tried { what: format!("the answer's numbers are finite: {place}"), outcome: "failed".into() });
        failure
    }

    fn publish(&mut self, outcome: Outcome) -> (Response, History) {
        let mut ids = Vec::with_capacity(outcome.shapes.len());
        for body in outcome.shapes {
            let id = BodyId { session: self.id, serial: self.next };
            self.next += 1;
            self.bodies.insert(id.serial, Rc::new(body));
            ids.push(id);
        }
        ((outcome.value)(&ids), outcome.history)
    }

    fn failure(&self, operation: &str, fault: Fault, trace: trace::Trace, ms: f64) -> Box<Failure> {
        let panic = PANIC.take();
        let stage = trace.failed.or(trace.running.last().copied()).unwrap_or("start");
        let Told { operation, mut kind, mut detail, input, call } = *fault.told(operation, "");
        if let Some(p) = &panic {
            kind = FailureKind::Internal { unusable: self.unusable };
            detail = format!("a fault in the kernel's own code: {} ({})", p.message, p.place);
        }
        if let FailureKind::Stopped { stage: at, after_ms } = &mut kind {
            (*at, *after_ms) = (stage.into(), ms);
            detail = format!("stopped at the deadline, after {} ms, during {stage}", ms.round());
        }
        let given = std::mem::take(&mut *self.given.borrow_mut());
        if let FailureKind::NotBuilt { alerts } = &mut kind {
            *alerts = named_alerts(&given);
        }
        let debug = DebugRecord {
            call,
            panic,
            stages: trace.stages,
            attempts: trace.attempts,
            checks: trace.checks,
            given: given.iter().filter_map(|b| part_count(&b.shape)).collect(),
            built: trace.built.as_ref().and_then(part_count),
            messages: occt::messages(),
            memory_bytes: occt::memory().0,
            live_bodies: Some(self.bodies.len() as u32),
            build: build_info().id,
        };
        Box::new(Failure { operation, kind, detail, input, debug })
    }

    fn body(&self, operation: &str, id: BodyId) -> Result<Rc<Body>> {
        let found = (id.session == self.id).then(|| self.bodies.get(&id.serial)).flatten();
        let found =
            found.cloned().ok_or_else(|| missing(operation, "the kernel holds no such body", format!("body {} of session {}", id.serial, id.session)))?;
        let mut given = self.given.borrow_mut();
        // One that a request names twice, or an operation asks for again, is one input.
        if !given.iter().any(|b| Rc::ptr_eq(b, &found)) {
            given.push(found.clone());
        }
        drop(given);
        Ok(found)
    }
}

/// None where OCCT cannot tell, as with too little memory: the failure itself is what matters.
fn part_count(shape: &Shape) -> Option<PartCount> {
    let count = |kind| shape.distinct(kind).ok().map(|all| all.len() as u32);
    Some(PartCount { faces: count(Kind::Face)?, edges: count(Kind::Edge)? })
}

/// As many alerts, and parts of one, as a failure lists.
const MOST_ALERTS: usize = 50;

/// What OCCT's last boolean or round said is at fault, its parts as places in the given bodies.
fn named_alerts(given: &[Rc<Body>]) -> Vec<Alert> {
    let said = occt::alerts();
    if said.is_empty() {
        return Vec::new();
    }
    const KINDS: [(Kind, PartKind); 3] = [(Kind::Face, PartKind::Face), (Kind::Edge, PartKind::Edge), (Kind::Vertex, PartKind::Corner)];
    let listed = |kind: Kind| -> Vec<(Shapes, parts::Places)> {
        let all = given.iter().map(|b| b.shape.distinct(kind).unwrap_or_default());
        all.map(|list| (parts::Places::of(&list), list)).map(|(places, list)| (list, places)).collect()
    };
    let inputs = KINDS.map(|(kind, name)| (kind, name, listed(kind)));
    let places = |part: &Shape| -> Vec<PartAt> {
        // The largest parts it has: a pair of edges that cross comes as a compound of the two.
        for (kind, name, bodies) in &inputs {
            let parts = part.distinct(*kind).unwrap_or_default();
            if parts.is_empty() {
                continue;
            }
            let found = |(input, (list, places)): (usize, &(Shapes, parts::Places))| {
                parts.iter().filter_map(move |p| places.find(list, p).map(|k| PartAt { input: input as u32, kind: *name, index: k as u32 })).collect::<Vec<_>>()
            };
            return bodies.iter().enumerate().flat_map(found).collect();
        }
        Vec::new()
    };
    said.into_iter()
        .take(MOST_ALERTS)
        .map(|(code, parts)| Alert { code, parts: parts.iter().flat_map(&places).take(MOST_ALERTS).collect(), constraints: Vec::new() })
        .collect()
}
