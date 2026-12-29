//! What JavaScript calls. A request comes as JSON with its buffers beside it, an answer goes back the same way: a `Reply`
//! lies in the instance's memory until JavaScript has copied its parts out and frees it. The other side is
//! src/kernel/client/instance.ts.

mod for_tests;

use nuocad_kernel::Session;
use nuocad_kernel_api::{BodyId, Budget, Buffer, DebugRecord, Failure, FailureKind, Refusal, Request, json, put_in, take_out};
use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    static SESSIONS: RefCell<(u32, HashMap<u32, Session>)> = RefCell::default();
}

/// One piece of an answer: where it lies, how many bytes it has, and what kind of numbers (1: bytes, 2: 32-bit floats,
/// 3: 32-bit unsigned, 4: 64-bit floats).
#[repr(C)]
pub struct Part {
    at: *const u8,
    length: u32,
    kind: u32,
}

/// The JSON text and then its buffers.
#[repr(C)]
pub struct Reply {
    parts: *const Part,
    count: u32,
    held: Held,
}

/// What the parts point into.
struct Held {
    _text: String,
    _buffers: Vec<Buffer>,
    _parts: Vec<Part>,
}

fn reply(text: String, buffers: Vec<Buffer>) -> *mut Reply {
    fn part<T>(of: &[T], kind: u32) -> Part {
        Part { at: of.as_ptr().cast(), length: size_of_val(of) as u32, kind }
    }
    let mut parts = vec![part(text.as_bytes(), 1)];
    parts.extend(buffers.iter().map(|b| match b {
        Buffer::U8(x) => part(x, 1),
        Buffer::F32(x) => part(x, 2),
        Buffer::U32(x) => part(x, 3),
        Buffer::F64(x) => part(x, 4),
    }));
    Box::into_raw(Box::new(Reply { parts: parts.as_ptr(), count: parts.len() as u32, held: Held { _text: text, _buffers: buffers, _parts: parts } }))
}

/// Sets the instance up. Answers 0, or 1 where OCCT could not be.
#[unsafe(no_mangle)]
pub extern "C" fn nuocad_start() -> u32 {
    u32::from(nuocad_kernel::start().is_err())
}

/// Memory for bytes that JavaScript writes and `nuocad_run` takes over; null where there is not enough.
#[unsafe(no_mangle)]
pub extern "C" fn nuocad_alloc(length: u32) -> *mut u8 {
    let mut bytes = Vec::new();
    if bytes.try_reserve_exact(length as usize).is_err() {
        return std::ptr::null_mut();
    }
    bytes.resize(length as usize, 0_u8);
    Box::into_raw(bytes.into_boxed_slice()).cast()
}

/// Frees bytes that nobody took over.
///
/// # Safety
/// `at` and `length` are of one `nuocad_alloc`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nuocad_free(at: *mut u8, length: u32) {
    // SAFETY: as the caller says.
    drop(unsafe { taken(at, length) });
}

/// # Safety
/// `at` and `length` are of one `nuocad_alloc` whose bytes nobody has taken over.
unsafe fn taken(at: *mut u8, length: u32) -> Vec<u8> {
    // SAFETY: as the caller says; the slice is the box `nuocad_alloc` gave away.
    unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(at, length as usize)) }.into_vec()
}

#[unsafe(no_mangle)]
pub extern "C" fn nuocad_open() -> u32 {
    SESSIONS.with_borrow_mut(|(last, all)| {
        *last += 1;
        all.insert(*last, Session::new(*last));
        *last
    })
}

/// Frees a session and its bodies.
#[unsafe(no_mangle)]
pub extern "C" fn nuocad_close(session: u32) {
    let closed = SESSIONS.with_borrow_mut(|(_, all)| all.remove(&session));
    drop(closed);
}

/// Frees a body. The serial is below 2^53, so a double holds it.
#[unsafe(no_mangle)]
pub extern "C" fn nuocad_release(session: u32, serial: f64) {
    SESSIONS.with_borrow_mut(|(_, all)| {
        if let Some(s) = all.get_mut(&session) {
            s.release(BodyId { session, serial: serial as u64 });
        }
    });
}

fn refused(detail: String) -> Box<Failure> {
    let kind = FailureKind::Refused { refusal: Refusal::Request };
    Box::new(Failure {
        operation: "request".into(),
        kind,
        detail,
        input: String::new(),
        debug: DebugRecord { build: nuocad_kernel::build_info().id, ..Default::default() },
    })
}

/// Runs a request: `text` is its JSON, `buffers` the address and length of each buffer it names. `deadline_ms` below 0
/// stands for none. Takes over the text and the buffers, not the list.
///
/// # Safety
/// `text` and each buffer come from `nuocad_alloc` with that length; `buffers` points to `count` pairs.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nuocad_run(session: u32, text: *mut u8, length: u32, buffers: *const [u32; 2], count: u32, deadline_ms: f64) -> *mut Reply {
    // SAFETY: as the caller says.
    let text = unsafe {
        let list = if count == 0 { &[] } else { std::slice::from_raw_parts(buffers, count as usize) };
        put_in(list.iter().map(|[at, length]| taken(*at as *mut u8, *length)).collect());
        taken(text, length)
    };
    let budget = Budget { deadline_ms: (deadline_ms >= 0.0).then_some(deadline_ms as u32) };
    let answer = SESSIONS.with_borrow_mut(|(_, all)| {
        let session = all.get_mut(&session).ok_or_else(|| refused("the session is closed".into()))?;
        let request: Request = serde_json::from_slice(&text).map_err(|e| refused(format!("the request cannot be read: {e}")))?;
        drop(take_out());
        let operation = request.op();
        let done = session.run(request, budget)?;
        let text = json::text(&done).map_err(|place| session.not_finite(operation, &place, done.spent.ms));
        session.answered();
        text
    });
    put_in(Vec::new());
    let text = match answer {
        Ok(done) => format!("{{\"ok\":true,{}", &done[1..]),
        Err(failure) => {
            drop(take_out());
            // Its numbers are times and counts.
            format!("{{\"ok\":false,\"failure\":{}}}", json::text(&failure).unwrap_or_else(|_| "null".into()))
        }
    };
    reply(text, take_out())
}

/// What the module was built from, as a reply.
#[unsafe(no_mangle)]
pub extern "C" fn nuocad_build_info() -> *mut Reply {
    reply(json::text(&nuocad_kernel::build_info()).expect("it has no numbers"), Vec::new())
}

/// # Safety
/// `reply` comes from one of the functions above and is freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nuocad_reply_free(reply: *mut Reply) {
    // SAFETY: as the caller says.
    drop(unsafe { Box::from_raw(reply) });
}
