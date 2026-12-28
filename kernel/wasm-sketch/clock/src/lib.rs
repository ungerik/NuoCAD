//! `Instant` and `Duration` for a WebAssembly module whose host gives the time as `nuocad.now`, in milliseconds.

pub use std::time::Duration;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "nuocad")]
unsafe extern "C" {
    safe fn now() -> f64;
}

#[cfg(not(target_arch = "wasm32"))]
pub use std::time::Instant;

/// A moment, as time since the host's clock began.
#[cfg(target_arch = "wasm32")]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Instant(Duration);

#[cfg(target_arch = "wasm32")]
impl Instant {
    #[must_use]
    pub fn now() -> Instant {
        Instant(Duration::from_secs_f64((now() / 1000.0).max(0.0)))
    }
    #[must_use]
    pub fn elapsed(&self) -> Duration {
        Instant::now().duration_since(*self)
    }
    /// Zero where `earlier` is the later one.
    #[must_use]
    pub fn duration_since(&self, earlier: Instant) -> Duration {
        self.0.saturating_sub(earlier.0)
    }
    #[must_use]
    pub fn checked_add(&self, by: Duration) -> Option<Instant> {
        self.0.checked_add(by).map(Instant)
    }
}

#[cfg(target_arch = "wasm32")]
impl std::ops::Add<Duration> for Instant {
    type Output = Instant;
    fn add(self, by: Duration) -> Instant {
        Instant(self.0.saturating_add(by))
    }
}

#[cfg(target_arch = "wasm32")]
impl std::ops::Sub<Instant> for Instant {
    type Output = Duration;
    fn sub(self, earlier: Instant) -> Duration {
        self.duration_since(earlier)
    }
}
