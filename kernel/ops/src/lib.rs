//! NuoCAD's modelling operations. A [`Session`] holds bodies; [`Session::run`] takes a request and answers what it made or
//! why it made nothing. It never changes a body, and it keeps no body of an operation that failed.

mod body;
mod boolean;
mod extrude;
mod fault;
mod fillet;
mod measure;
mod names;
mod overlay;
mod parts;
mod primitive;
mod step;
mod surfaces;
mod tessellate;
mod trace;

use body::Body;
use fault::{Explain, Fault, Result, Told, missing, refused};
use nuocad_kernel_api::*;
use nuocad_kernel_geom::js::json_numbers;
use nuocad_kernel_occt as occt;
use occt::Shape;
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
    fn built((shape, topology): (Shape, Topology), history: History) -> Self {
        Self { shapes: vec![Body::of(shape)], history, value: Box::new(|ids| Response::Built(Built { body: ids[0], topology })) }
    }
    fn body(shape: Shape, history: History) -> Self {
        Self { shapes: vec![Body::of(shape)], history, value: Box::new(|ids| Response::Body(ids[0])) }
    }
}

/// OCCT's own record of what became of the inputs' faces.
fn recorded(faces: Vec<FaceOrigin>) -> History {
    History { generated: Known::Exact, modified: Known::Exact, deleted: Known::Exact, faces }
}

impl Session {
    pub fn new(id: u32) -> Self {
        Self { id, next: 1, bodies: HashMap::new(), unusable: false }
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

    /// Runs one operation. All of its bodies are in the session after it, or none.
    pub fn run(&mut self, request: Request, budget: Budget) -> std::result::Result<Done<Response>, Box<Failure>> {
        let operation = request.op();
        let start = occt::now();
        trace::begin(operation);
        trace::deadline(budget.deadline_ms.map(|ms| start + f64::from(ms)));
        PANIC.set(None);
        let made = if self.unusable { Err(Fault::Plain("an earlier fault left this session half changed".into())) } else { Ok(()) };
        let made = made.and_then(|()| catch_unwind(AssertUnwindSafe(|| self.perform(request))).unwrap_or_else(|_| Err(Fault::Plain(String::new()))));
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
        let trace = trace::end();
        match published {
            Ok((value, history)) => Ok(Done { value, history, notices: Vec::new(), spent: Spent { ms, stages: trace.stages, asked } }),
            Err(fault) => Err(self.failure(operation, fault, trace, ms)),
        }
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
        let debug = DebugRecord {
            call,
            panic,
            stages: trace.stages,
            attempts: trace.attempts,
            checks: trace.checks,
            messages: occt::messages(),
            memory_bytes: occt::memory().0,
            live_bodies: Some(self.bodies.len() as u32),
            build: build_info().id,
        };
        Box::new(Failure { operation, kind, detail, input, debug })
    }

    fn body(&self, operation: &str, id: BodyId) -> Result<Rc<Body>> {
        let found = (id.session == self.id).then(|| self.bodies.get(&id.serial)).flatten();
        found.cloned().ok_or_else(|| missing(operation, "the kernel holds no such body", format!("body {} of session {}", id.serial, id.session)))
    }

    fn perform(&self, request: Request) -> Result<Outcome> {
        let op = request.op();
        Ok(match request {
            Request::Primitive { solid, frame } => Outcome::built(primitive::primitive(&solid, &frame)?, History::default()),
            Request::Extrude { profiles, frame, extent } => Outcome::built(extrude::extrude(&profiles, &frame, &extent)?, History::default()),
            Request::Boolean { operation, target, tools } => {
                let bodies = std::iter::once(&target).chain(&tools).map(|x| self.body(op, x.body)).collect::<Result<Vec<_>>>()?;
                let operands: Vec<_> =
                    bodies.iter().zip(std::iter::once(&target).chain(&tools)).map(|(body, x)| boolean::Operand { body, roles: &x.face_roles }).collect();
                let boolean::Answer { body, topology, pieces, origins } = boolean::boolean(operation, operands[0], &operands[1..])?;
                Outcome {
                    shapes: body.into_iter().collect(),
                    history: recorded(origins),
                    value: Box::new(move |ids| Response::Boolean(BooleanResult { body: ids.first().copied(), topology, pieces: pieces as u32 })),
                }
            }
            Request::Fillet { body, edges, radius, names, named_on } => {
                let own = self.body(op, body)?;
                let earlier =
                    named_on.map(|all| all.into_iter().map(|id| id.map(|id| self.body(op, id)).transpose()).collect::<Result<Vec<_>>>()).transpose()?;
                let made = fillet::fillet(&own, &edges, radius, names, earlier.as_deref())?;
                Outcome::built((made.shape, made.topology), recorded(made.origins))
            }
            Request::Tessellate { body, purpose, tolerance } => {
                Outcome::told(Response::Tessellation(tessellate::tessellate(&*self.body(op, body)?, purpose, tolerance)?))
            }
            Request::Measure { body } => Outcome::told(Response::Measures(measure::measure(&*self.body(op, body)?)?)),
            Request::Topology { body } => {
                let body = self.body(op, body)?;
                Outcome::told(Response::Topology(names::plain_topology(&body.shape).explain(op, || "body topology".into())?))
            }
            Request::FaceSurfaces { body } => Outcome::told(Response::Surfaces(surfaces::face_surfaces(&self.body(op, body)?.shape)?)),
            Request::Meets { a, b } => Outcome::told(Response::Meets(overlay::meets(&self.body(op, a)?.shape, &self.body(op, b)?.shape)?)),
            Request::Transform { body, matrix } => {
                let own = self.body(op, body)?;
                let m = <[f64; 12]>::try_from(&matrix[..]).ok().filter(|m| m.iter().all(|x| x.is_finite()));
                let m = m.ok_or_else(|| refused(op, "the matrix must be 12 finite numbers", json_numbers(&matrix)))?;
                let moved = own.shape.transformed(&m).explain(op, || "1 body".into())?;
                let same = (0..parts::faces_of(&moved)?.len() as u32).map(|k| FaceOrigin { face: k, input: 0, from: k }).collect();
                Outcome::body(moved, recorded(same))
            }
            Request::FacesShare { a, face, b, other } => {
                Outcome::told(Response::Share(overlay::faces_share(&self.body(op, a)?.shape, face, &self.body(op, b)?.shape, other)?))
            }
            Request::FaceStays { a, face, b, other, between } => {
                let own = self.body(op, a)?;
                let last = PickedFaces { body: b, faces: vec![other] };
                let on: Vec<&PickedFaces> = std::iter::once(&last).chain(&between).collect();
                let bodies = on.iter().map(|x| self.body(op, x.body)).collect::<Result<Vec<_>>>()?;
                let on: Vec<(&Shape, &[u32])> = bodies.iter().zip(on).map(|(b, x)| (&b.shape, &x.faces[..])).collect();
                Outcome::told(Response::Meets(overlay::face_stays(&own.shape, face, &on)?))
            }
            Request::ReadStep { file, up, frame } => {
                let (read, left_out) = step::read_step(&file.0, up, frame)?;
                let (mut shapes, mut rest) = (Vec::new(), Vec::new());
                for r in read {
                    shapes.push(Body::of(r.shape));
                    rest.push((r.topology, r.solid, r.valid, r.entity, r.location));
                }
                let value = move |ids: &[BodyId]| {
                    let shape =
                        |(body, (topology, solid, valid, entity, location)): (&BodyId, _)| StepShape { body: *body, topology, solid, valid, entity, location };
                    Response::Step(StepRead { shapes: ids.iter().zip(rest).map(shape).collect(), left_out: left_out as u32 })
                };
                Outcome { shapes, history: History::default(), value: Box::new(value) }
            }
            Request::WriteBody { body } => {
                let own = self.body(op, body)?;
                Outcome::told(Response::Bytes(Bytes(occt::write_shape(&own.shape).explain(op, || "1 body".into())?)))
            }
            Request::ReadBody { file } => Outcome::body(occt::read_shape(&file.0).explain(op, || format!("{} bytes", file.0.len()))?, History::default()),
            Request::Fail { how: FailHow::Panic } => panic!("asked to panic"),
            Request::Fail { how: FailHow::PanicHalfway } => {
                Outcome { shapes: Vec::new(), history: History::default(), value: Box::new(|_| panic!("asked to panic halfway")) }
            }
            Request::Fail { how: FailHow::Trap } => {
                occt::trap()?;
                Outcome::told(Response::Meets(false))
            }
        })
    }
}
