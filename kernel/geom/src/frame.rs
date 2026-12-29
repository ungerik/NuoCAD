//! Points on a frame's plane: in its coordinates and in space (`world` and `turnedBack` in src/kernel/replicad.ts).

use crate::vec3::{along, dot, sub};
use nuocad_kernel_api::{Frame, Vec2, Vec3};

/// A point of a frame's plane in space.
pub fn in_space(frame: &Frame, p: Vec2) -> Vec3 {
    along(along(frame.origin, frame.x_dir, p[0]), frame.y_dir, p[1])
}

/// A point of space in the coordinates of a frame's plane.
pub fn on_plane(frame: &Frame, p: Vec3) -> Vec2 {
    let d = sub(p, frame.origin);
    [dot(d, frame.x_dir), dot(d, frame.y_dir)]
}
