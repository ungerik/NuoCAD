//! The file's plain exports: room for a request, the call, and what a panic leaves to read. Everything goes as JSON in the
//! instance's memory. A panic ends the instance (it is a trap), but its memory stays readable: the record of what ran is
//! written there before the trap, and the place of it is known from the start.
#![cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]

use nuocad_kernel_api::{Done, Failure};
use serde::Serialize;
use std::sync::atomic::{AtomicPtr, AtomicUsize, Ordering::Relaxed};
use std::sync::{Mutex, PoisonError};

/// Where a piece of JSON is, as JavaScript reads it: two 32-bit words, an address and a length.
#[repr(C)]
pub struct Text {
    at: AtomicPtr<u8>,
    len: AtomicUsize,
}

impl Text {
    const fn none() -> Self {
        Self { at: AtomicPtr::new(std::ptr::null_mut()), len: AtomicUsize::new(0) }
    }

    fn put(&self, bytes: &[u8]) {
        self.at.store(bytes.as_ptr().cast_mut(), Relaxed);
        self.len.store(bytes.len(), Relaxed);
    }
}

static ANSWER: Text = Text::none();
static CRASH: Text = Text::none();
/// The bytes of `ANSWER`, until the next one.
static KEPT: Mutex<Vec<u8>> = Mutex::new(Vec::new());

fn keep(said: Vec<u8>) -> &'static Text {
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    *kept = said;
    ANSWER.put(&kept);
    &ANSWER
}

#[derive(Serialize)]
struct Answered<'a, T> {
    ok: bool,
    #[serde(flatten)]
    done: &'a Done<T>,
}

#[derive(Serialize)]
struct Failed<'a> {
    ok: bool,
    failure: &'a Failure,
}

/// The answer to a request as the client reads it.
fn respond(request: &[u8]) -> Vec<u8> {
    let written = match nuocad_kernel_sketch::answer_json(request) {
        Ok(done) => serde_json::to_vec(&Answered { ok: true, done: &done }),
        Err(failure) => serde_json::to_vec(&Failed { ok: false, failure: &failure }),
    };
    written.unwrap_or_else(|e| panic!("the answer cannot be written: {e}"))
}

#[cfg(target_arch = "wasm32")]
mod exports {
    use super::{CRASH, Text, keep, respond};
    use nuocad_kernel_api::Panic;

    /// Once, before anything else. Answers where the debug record of a request that panics will be.
    #[unsafe(no_mangle)]
    pub extern "C" fn start() -> *const Text {
        std::panic::set_hook(Box::new(|info| {
            let message = info.payload_as_str().unwrap_or("a panic without words").to_owned();
            let place = info.location().map(ToString::to_string).unwrap_or_default();
            if let Ok(record) = serde_json::to_vec(&nuocad_kernel_sketch::record(Some(Panic { message, place }))) {
                // Never freed: the instance ends here.
                CRASH.put(Vec::leak(record));
            }
        }));
        &raw const CRASH
    }

    /// `len` bytes for a request; `run` frees them.
    #[unsafe(no_mangle)]
    pub extern "C" fn room(len: usize) -> *mut u8 {
        Box::leak(vec![0_u8; len].into_boxed_slice()).as_mut_ptr()
    }

    /// Answers the request of `len` bytes at `at`. The answer is there until the next call.
    ///
    /// # Safety
    /// `at` and `len` are what `room` gave and took.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn run(at: *mut u8, len: usize) -> *const Text {
        // SAFETY: the caller's promise.
        let request = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, len)) };
        keep(respond(&request))
    }

    /// The debug record of the last request, for one that ended without a panic, as when memory ran out. The client asks
    /// for it after a trap, and takes no answer for one.
    #[unsafe(no_mangle)]
    pub extern "C" fn record() -> *const Text {
        keep(serde_json::to_vec(&nuocad_kernel_sketch::record(None)).unwrap_or_default())
    }

    /// What the file was built from.
    #[unsafe(no_mangle)]
    pub extern "C" fn build() -> *const Text {
        keep(serde_json::to_vec(&nuocad_kernel_sketch::build_info()).unwrap_or_default())
    }
}
