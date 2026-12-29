//! Why a request was not answered.

use crate::trace;
use nuocad_kernel_api::{Alert, Failure, FailureKind, Refusal};
use solidcraft_sketch::MAX_COMPONENT_VARS;

#[derive(Debug)]
pub struct Fault {
    pub kind: FailureKind,
    pub detail: String,
}

impl Fault {
    pub fn refused(refusal: Refusal, detail: impl Into<String>) -> Self {
        Self { kind: FailureKind::Refused { refusal }, detail: detail.into() }
    }

    pub fn input(what: &str) -> Self {
        Self::refused(Refusal::Input, what)
    }

    /// The sketch names a point or curve it does not have.
    pub fn missing(what: &str, id: &str) -> Self {
        Self::refused(Refusal::Missing, format!("the sketch has no {what} {id}"))
    }

    /// More than upstream's solver takes at once.
    pub fn oversized(unknowns: usize) -> Self {
        Self::refused(
            Refusal::Unsupported,
            format!(
                "the sketch joins {unknowns} unknowns (point coordinates and radii) in one connected group, more than the {MAX_COMPONENT_VARS} the solver takes at once: split it over several sketches, or make fewer copies of its patterns"
            ),
        )
    }

    /// Upstream's form does not take what was written for it: a fault of this crate, as after a change of the pin.
    pub fn unread(e: serde_json::Error) -> Self {
        Self { kind: FailureKind::Internal { unusable: false }, detail: format!("the sketch solver does not read the sketch: {e}") }
    }

    /// The sketch has no solution, or none that was found; `alerts` as code and constraints, those without any left out.
    pub fn not_built(detail: impl Into<String>, alerts: impl IntoIterator<Item = (&'static str, Vec<String>)>) -> Self {
        let named = alerts.into_iter().filter(|(_, constraints)| !constraints.is_empty());
        let alerts = named.map(|(code, constraints)| Alert { code: code.to_owned(), parts: Vec::new(), constraints }).collect();
        Self { kind: FailureKind::NotBuilt { alerts }, detail: detail.into() }
    }

    pub fn told(self, operation: &str, input: String) -> Failure {
        Failure { operation: operation.to_owned(), kind: self.kind, detail: self.detail, input, debug: trace::record(None) }
    }
}
