//! Safe Rust over the shim (kernel/occt/shim/nk.h): every handle is freed once, every result code becomes a `Result`, and
//! no other crate says `unsafe` to OpenCascade.

mod analysis;
mod build;
mod document;
mod edits;
mod facets;
#[allow(clippy::all)]
#[rustfmt::skip]
mod ffi;
mod files;
mod fill;
mod measure;
mod nets;
mod pieces;
mod read;
mod sections;
mod shape;
mod sheets;
mod sweep;
mod walls;

pub use analysis::{Conic, CurveBend, Sizes, Struck, SurfaceBend};
pub use build::{
    Boolean, BooleanKind, Fillet, Image, Solid, arc, circle, circle_arc, closed_solid, draft, face_on, flat_face, line, primitive, prism, smooth_spline,
    spline, wire,
};
pub use document::{Document, Product};
pub use edits::Rooms;
pub use facets::{facet, tessellated};
pub use files::{Step, read_shapes, write_shapes};
pub use fill::{Derivatives, Filling, Foot, crossing, grid_face, lofted, near_edge, planar_loop_face, spline_loop_face};
pub use measure::{Integration, Mesh, QuickBox, Triangles};
pub use nets::{Net, NetPatch, NetPiece, NetPlace};
pub use pieces::{Bezier, Nearest};
pub use read::{Curve, Cylinder, Range, Spline, Surface};
pub use sections::EdgeSpline;
pub use shape::{Kind, Shape, Shapes, compound, shell, solid_from_shell, solid_of_shell, vertex};
pub use sheets::{Outline, Splitter, face_over, holed_face_on, plane_face, repaired_face, sewn};
pub use sweep::{Carried, CurveOn, Knots, Loft, Pipe, Revolved, cylinder, planar_face, revolved, sewn_shells, spline_face, turned, wire_on};
pub use walls::{Chamfer, Join, Normals, Offset, OffsetWay, Second, Working, draft_faces, face_in_plane, general_fuse, hollow_solid, ruled, split, unified};

use std::ffi::{CStr, c_char, c_int};

pub type Vec3 = [f64; 3];
pub type Result<T> = std::result::Result<T, Error>;

/// Why the shim did not do something.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error {
    pub code: Code,
    /// The C++ class of the exception; empty where there was none.
    pub class: String,
    pub message: String,
    /// The shim's function and the step of it.
    pub function: String,
    pub step: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    /// An OCCT exception.
    Failed,
    /// Another C++ exception.
    Foreign,
    NoMemory,
    /// The deadline passed.
    Stopped,
    /// OCCT built nothing, and the message is a sentence.
    NotBuilt,
}

impl Error {
    /// What the shim's function would build nothing of, said before it is called.
    pub(crate) fn not_built(function: &str, message: &str) -> Self {
        Self { code: Code::NotBuilt, class: String::new(), message: message.into(), function: function.into(), step: String::new() }
    }
    /// The exception's class and message, or the sentence alone.
    pub fn text(&self) -> String {
        if self.class.is_empty() { self.message.clone() } else { format!("{}: {}", self.class, self.message) }
    }
}

fn text(of: *const c_char) -> String {
    // SAFETY: the shim answers a string that ends, valid until its next call.
    unsafe { CStr::from_ptr(of) }.to_string_lossy().into_owned()
}

/// A result code as a `Result`.
fn done(code: c_int) -> Result<()> {
    let code = match code {
        ffi::NK_OK => return Ok(()),
        ffi::NK_FAILED => Code::Failed,
        ffi::NK_NO_MEMORY => Code::NoMemory,
        ffi::NK_STOPPED => Code::Stopped,
        ffi::NK_NOT_BUILT => Code::NotBuilt,
        _ => Code::Foreign,
    };
    // SAFETY: they take nothing and answer strings.
    unsafe {
        Err(Error {
            code,
            class: text(ffi::nk_error_class()),
            message: text(ffi::nk_error_message()),
            function: text(ffi::nk_error_function()),
            step: text(ffi::nk_error_step()),
        })
    }
}

/// Sets OCCT up. Once per instance, before anything else.
pub fn start() -> Result<()> {
    // SAFETY: it takes nothing.
    done(unsafe { ffi::nk_start() })
}

/// One line about the running operation, kept where JavaScript finds it after a trap.
pub fn note(line: &str) {
    // SAFETY: the shim copies the bytes.
    unsafe { ffi::nk_note(line.as_ptr().cast(), line.len() as u32) }
}

/// Forgets the lines of the operation before.
pub fn clear_debug() {
    // SAFETY: it takes nothing.
    unsafe { ffi::nk_debug_clear() }
}

/// What OCCT wrote to its messenger since `clear_debug`.
pub fn messages() -> Vec<String> {
    // SAFETY: as `text` says.
    text(unsafe { ffi::nk_messages() }).lines().map(str::to_owned).collect()
}

/// What the last boolean or round said is at fault: OCCT's own word, and the parts it names. A part of an input is that
/// part itself.
pub fn alerts() -> Vec<(String, Shapes)> {
    // SAFETY: the shim answers as many as it counts.
    let one = |at| unsafe { (text(ffi::nk_alert_code(at)), shape::list(|out| ffi::nk_alert_parts(at, out)).unwrap_or_default()) };
    (0..unsafe { ffi::nk_alerts_count() }).map(one).collect()
}

/// Forgets them, with the shapes they hold.
pub fn clear_alerts() {
    // SAFETY: it takes nothing.
    unsafe { ffi::nk_alerts_clear() }
}

/// When the running operation should stop, on the clock of `now`; none for never.
pub fn set_deadline(at: Option<f64>) {
    // SAFETY: it takes a number.
    unsafe { ffi::nk_deadline(at.unwrap_or(0.0)) }
}

/// How often OCCT asked whether to stop since `set_deadline`.
pub fn stop_questions() -> u32 {
    // SAFETY: it takes nothing.
    unsafe { ffi::nk_stop_questions() }
}

/// Milliseconds on a clock that only runs forward.
pub fn now() -> f64 {
    // SAFETY: it takes nothing.
    unsafe { ffi::nk_now() }
}

/// Bytes the instance's memory has, and bytes of it taken by the program so far.
pub fn memory() -> (f64, f64) {
    // SAFETY: they take nothing.
    unsafe { (ffi::nk_memory_size(), ffi::nk_memory_used()) }
}

/// Ends the instance in a trap inside the C++ code, for the tests of what a crash does.
pub fn trap() -> Result<()> {
    // SAFETY: it does not return; WebAssembly's memory stays as it was.
    done(unsafe { ffi::nk_trap() })
}
