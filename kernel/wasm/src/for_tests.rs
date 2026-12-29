//! What tests ask apart from the kernel's operations. Only the build for tests exports it (`cargo run -p xtask -- module
//! --variant tests`), which is never published: from every other one the link leaves it out.

use crate::SESSIONS;
use nuocad_kernel_api::BodyId;

/// A body's volume and its centre by OCCT's Gauss–Kronrod integration over the whole of it, to a relative error, however
/// `measure` would integrate it. Answers 0, or 1 where there is no such body or OCCT fails.
///
/// # Safety
/// `out` has room for four numbers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn nuocad_test_volume(session: u32, serial: f64, accuracy: f64, out: *mut [f64; 4]) -> u32 {
    let of = |id| SESSIONS.with_borrow(|(_, all)| all.get(&session)?.volume_apart(id, accuracy));
    let Some((volume, [x, y, z])) = of(BodyId { session, serial: serial as u64 }) else { return 1 };
    // SAFETY: as the caller says.
    unsafe { out.write([volume, x, y, z]) };
    0
}
