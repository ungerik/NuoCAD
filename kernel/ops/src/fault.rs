//! Why an operation ended, on its way out.

use nuocad_kernel_api::{FailedCall, FailureKind, Refusal};
use nuocad_kernel_occt::{Code, Error};

pub type Result<T> = std::result::Result<T, Fault>;

/// What ends an operation. Only a `Told` one leaves it: the operation that hears of another says what it was doing.
#[derive(Clone, Debug)]
pub enum Fault {
    Told(Box<Told>),
    Occt(Error),
    /// A sentence without the operation it belongs to.
    Plain(String),
}

/// A failure with its sentence.
#[derive(Clone, Debug)]
pub struct Told {
    pub operation: String,
    pub kind: FailureKind,
    pub detail: String,
    pub input: String,
    pub call: Option<FailedCall>,
}

impl From<Error> for Fault {
    fn from(e: Error) -> Self {
        Self::Occt(e)
    }
}

fn told(kind: FailureKind, operation: &str, detail: impl Into<String>, input: impl Into<String>) -> Fault {
    Fault::Told(Box::new(Told { operation: operation.into(), kind, detail: detail.into(), input: input.into(), call: None }))
}

/// A value the operation does not take.
pub fn refused(operation: &str, detail: impl Into<String>, input: impl Into<String>) -> Fault {
    told(FailureKind::Refused { refusal: Refusal::Input }, operation, detail, input)
}
/// Something it does not do yet.
pub fn unsupported(operation: &str, detail: impl Into<String>, input: impl Into<String>) -> Fault {
    told(FailureKind::Refused { refusal: Refusal::Unsupported }, operation, detail, input)
}
/// A body or a part of one that is not there.
pub fn missing(operation: &str, detail: impl Into<String>, input: impl Into<String>) -> Fault {
    told(FailureKind::Refused { refusal: Refusal::Missing }, operation, detail, input)
}
/// The kernel gave up, or made something that is not the part.
pub fn not_built(operation: &str, detail: impl Into<String>, input: impl Into<String>) -> Fault {
    told(FailureKind::NotBuilt { alerts: Vec::new() }, operation, detail, input)
}

/// What the shim made; none where OCCT built nothing.
pub fn if_built<T>(made: std::result::Result<T, Error>) -> Result<Option<T>> {
    match made {
        Ok(made) => Ok(Some(made)),
        Err(e) if e.code == Code::NotBuilt => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// The deadline passed between two calls. The session writes the sentence.
pub fn stopped() -> Fault {
    told(FailureKind::Stopped { stage: String::new(), after_ms: 0.0 }, "", "", "")
}

impl Told {
    pub fn is_final(&self) -> bool {
        matches!(self.kind, FailureKind::Stopped { .. } | FailureKind::OutOfMemory)
    }
}

impl Fault {
    /// Whether nothing else may be tried: the deadline passed or memory ran out. Whoever catches a fault to try another
    /// way lets these through.
    pub fn is_final(&self) -> bool {
        match self {
            Self::Told(t) => t.is_final(),
            Self::Occt(e) => matches!(e.code, Code::Stopped | Code::NoMemory),
            Self::Plain(_) => false,
        }
    }

    /// Whether it has a sentence of its own, which says that a way to build something is closed, not that it broke.
    pub fn is_told(&self) -> bool {
        matches!(self, Self::Told(t) if !t.is_final())
    }

    /// The fault with the operation it happened in and what that was given. One that says so already stays as it is.
    pub fn told(self, operation: &str, input: impl Into<String>) -> Box<Told> {
        let (kind, detail, call) = match self {
            // The deadline passed between two calls, where nobody said the operation.
            Self::Told(t) if t.operation.is_empty() => (t.kind, t.detail, t.call),
            Self::Told(t) => return t,
            Self::Plain(sentence) => (FailureKind::NotBuilt { alerts: Vec::new() }, sentence, None),
            Self::Occt(e) => {
                let kind = match e.code {
                    // The session fills in the stage and the time.
                    Code::Stopped => FailureKind::Stopped { stage: String::new(), after_ms: 0.0 },
                    Code::NoMemory => FailureKind::OutOfMemory,
                    _ => FailureKind::NotBuilt { alerts: Vec::new() },
                };
                let detail = e.text();
                (kind, detail, Some(FailedCall { function: e.function, step: e.step, exception: e.class, message: e.message }))
            }
        };
        Box::new(Told { operation: operation.into(), kind, detail, input: input.into(), call })
    }
}

/// Says in which operation a fault happened.
pub trait Explain<T> {
    fn explain(self, operation: &str, input: impl FnOnce() -> String) -> Result<T>;
}
impl<T, E: Into<Fault>> Explain<T> for std::result::Result<T, E> {
    fn explain(self, operation: &str, input: impl FnOnce() -> String) -> Result<T> {
        self.map_err(|e| match e.into() {
            Fault::Told(t) if !t.operation.is_empty() => Fault::Told(t),
            other => Fault::Told(other.told(operation, input())),
        })
    }
}
