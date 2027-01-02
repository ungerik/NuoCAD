//! solidcraft's crate `solidcraft-kernel` with the curve functions of [`fit`] and [`control`] in place of its own, which
//! refuse in a build without a kernel. Everything else is solidcraft's: what is named here hides the same name behind the
//! `*`.

pub use upstream::*;

#[cfg(not(feature = "solidcore"))]
mod control;
#[cfg(not(feature = "solidcore"))]
mod fit;

#[cfg(not(feature = "solidcore"))]
pub mod curves {
    pub use crate::control::{check_control, homogeneous_controls};
    pub use crate::fit::{check_periodic, fit_beziers, natural_spans, seg_ctrl_aabb_dist2};
    pub use upstream::curves::*;
}
