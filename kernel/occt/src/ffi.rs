// Written by `cargo run -p xtask -- ffi` from kernel/occt/shim/nk.h. Do not edit.
// SPDX-License-Identifier: MIT OR Apache-2.0
#![allow(non_camel_case_types, dead_code)]

use std::ffi::{c_char, c_int};

pub const NK_OK: c_int = 0;
pub const NK_FAILED: c_int = 1;
pub const NK_FOREIGN: c_int = 2;
pub const NK_NO_MEMORY: c_int = 3;
pub const NK_STOPPED: c_int = 4;
pub const NK_NOT_BUILT: c_int = 5;
pub const NK_COMPOUND: c_int = 0;
pub const NK_SOLID: c_int = 2;
pub const NK_SHELL: c_int = 3;
pub const NK_FACE: c_int = 4;
pub const NK_WIRE: c_int = 5;
pub const NK_EDGE: c_int = 6;
pub const NK_VERTEX: c_int = 7;
pub const NK_LINE: c_int = 0;
pub const NK_CIRCLE: c_int = 1;
pub const NK_BSPLINE_CURVE: c_int = 6;
pub const NK_PLANE: c_int = 0;
pub const NK_CYLINDER: c_int = 1;
pub const NK_CONE: c_int = 2;
pub const NK_SPHERE: c_int = 3;
pub const NK_TORUS: c_int = 4;
pub const NK_BEZIER_SURFACE: c_int = 5;
pub const NK_BSPLINE_SURFACE: c_int = 6;
pub const NK_EXTRUSION_SURFACE: c_int = 8;
pub const NK_BY_FIXED_ORDER: c_int = 0;
pub const NK_BY_GAUSS_KRONROD: c_int = 1;
pub const NK_BY_GAUSS_KRONROD_VOLUME: c_int = 2;
pub const NK_BY_ADAPTIVE: c_int = 3;
pub const NK_MAKE_BOX: c_int = 0;
pub const NK_MAKE_CYLINDER: c_int = 1;
pub const NK_MAKE_SPHERE: c_int = 2;
pub const NK_MAKE_TORUS: c_int = 3;
pub const NK_FUSE: c_int = 0;
pub const NK_CUT: c_int = 1;
pub const NK_COMMON: c_int = 2;
pub const NK_PIPE_TURNING: c_int = 0;
pub const NK_PIPE_FIXED: c_int = 1;
pub const NK_PIPE_TOWARD: c_int = 2;
pub const NK_MESH_LINES: c_int = 1;
pub const NK_MESH_REPEATED: c_int = 2;
#[repr(C)]
pub struct nk_shape {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_shapes {
    _opaque: [u8; 0],
}
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct nk_spline {
    pub trimmed: c_int,
    pub rational: c_int,
    pub periodic: c_int,
    pub u_degree: u32,
    pub v_degree: u32,
    pub u_knots: u32,
    pub v_knots: u32,
    pub range: [f64; 4],
}
#[repr(C)]
pub struct nk_box {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_boolean {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_fillet {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_pipe {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_loft {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_chamfer {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_working {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_normals {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_offset {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_splitter {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_filling {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_rooms {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_mesh {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_bytes {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_step {
    _opaque: [u8; 0],
}
#[repr(C)]
pub struct nk_document {
    _opaque: [u8; 0],
}

unsafe extern "C" {
    pub fn nk_error_class() -> *const c_char;
    pub fn nk_error_message() -> *const c_char;
    pub fn nk_error_function() -> *const c_char;
    pub fn nk_error_step() -> *const c_char;
    pub fn nk_start() -> c_int;
    pub fn nk_note(text: *const c_char, length: u32);
    pub fn nk_debug_clear();
    pub fn nk_debug_area() -> *const u8;
    pub fn nk_debug_length() -> u32;
    pub fn nk_messages() -> *const c_char;
    pub fn nk_deadline(at: f64);
    pub fn nk_now() -> f64;
    pub fn nk_stop_questions() -> u32;
    pub fn nk_memory_size() -> f64;
    pub fn nk_memory_used() -> f64;
    pub fn nk_live_objects() -> u32;
    pub fn nk_shape_free(shape: *mut nk_shape);
    pub fn nk_shape_clone(shape: *const nk_shape) -> *mut nk_shape;
    pub fn nk_shape_kind(shape: *const nk_shape) -> c_int;
    pub fn nk_shape_same(a: *const nk_shape, b: *const nk_shape) -> c_int;
    pub fn nk_shape_hash(shape: *const nk_shape) -> u32;
    pub fn nk_shapes_count(list: *const nk_shapes) -> u32;
    pub fn nk_shapes_take(list: *mut nk_shapes, at: u32) -> *mut nk_shape;
    pub fn nk_shapes_free(list: *mut nk_shapes);
    pub fn nk_alerts_count() -> u32;
    pub fn nk_alert_code(at: u32) -> *const c_char;
    pub fn nk_alert_parts(at: u32, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_alerts_clear();
    pub fn nk_explore(shape: *const nk_shape, kind: c_int, distinct: c_int, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_children(shape: *const nk_shape, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_transform(shape: *const nk_shape, matrix: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_translate(shape: *const nk_shape, by: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_compound(shapes: *const *const nk_shape, count: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_shell(faces: *const *const nk_shape, count: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_solid_of_shell(shell: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_valid(shape: *const nk_shape, out: *mut c_int) -> c_int;
    pub fn nk_valid_parts(shape: *const nk_shape, parts: *const *const nk_shape, count: u32, out: *mut c_int) -> c_int;
    pub fn nk_vertex(point3: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_vertex_point(vertex: *const nk_shape, out3: *mut f64) -> c_int;
    pub fn nk_edge_curve(edge: *const nk_shape, kind: *mut c_int, closed: *mut c_int, knots: *mut u32) -> c_int;
    pub fn nk_edge_points(edge: *const nk_shape, at: *const f64, count: u32, out: *mut f64) -> c_int;
    pub fn nk_edge_ends(edge: *const nk_shape, start3: *mut f64, end3: *mut f64) -> c_int;
    pub fn nk_edge_tangent(edge: *const nk_shape, at: f64, out3: *mut f64) -> c_int;
    pub fn nk_edge_length(edge: *const nk_shape, out: *mut f64) -> c_int;
    pub fn nk_edge_tolerance(edge: *const nk_shape, out: *mut f64) -> c_int;
    pub fn nk_edge_degenerated(edge: *const nk_shape, out: *mut c_int) -> c_int;
    pub fn nk_edge_spline(edge: *const nk_shape, degree: *mut c_int, range2: *mut f64, knots: *mut f64) -> c_int;
    pub fn nk_edge_values(edge: *const nk_shape, parameters: *const f64, count: u32, out: *mut f64) -> c_int;
    pub fn nk_edge_on_face(edge: *const nk_shape, face: *const nk_shape, at: *const f64, count: u32, out: *mut f64) -> c_int;
    pub fn nk_face_kind(face: *const nk_shape, out: *mut c_int) -> c_int;
    pub fn nk_face_range(face: *const nk_shape, out4: *mut f64) -> c_int;
    pub fn nk_face_exact_range(face: *const nk_shape, out4: *mut f64) -> c_int;
    pub fn nk_surface_range(face: *const nk_shape, out4: *mut f64) -> c_int;
    pub fn nk_face_cylinder(face: *const nk_shape, origin3: *mut f64, axis3: *mut f64, x3: *mut f64, radius: *mut f64, along2: *mut f64) -> c_int;
    pub fn nk_face_center(face: *const nk_shape, out3: *mut f64) -> c_int;
    pub fn nk_face_points(face: *const nk_shape, at: *const f64, count: u32, out: *mut f64) -> c_int;
    pub fn nk_face_normal(face: *const nk_shape, u: f64, v: f64, point3: *mut f64, normal3: *mut f64) -> c_int;
    pub fn nk_face_parameters(face: *const nk_shape, point3: *const f64, out2: *mut f64) -> c_int;
    pub fn nk_face_spline(face: *const nk_shape, out: *mut nk_spline) -> c_int;
    pub fn nk_face_knots(face: *const nk_shape, values: *mut f64, repeats: *mut c_int) -> c_int;
    pub fn nk_outer_wire(face: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_volume(shape: *const nk_shape, method: c_int, accuracy: f64, volume: *mut f64, center3: *mut f64) -> c_int;
    pub fn nk_area(shape: *const nk_shape, out: *mut f64) -> c_int;
    pub fn nk_area_within(shape: *const nk_shape, accuracy: f64, out: *mut f64) -> c_int;
    pub fn nk_bounds(shape: *const nk_shape, min3: *mut f64, max3: *mut f64) -> c_int;
    pub fn nk_box_of(shape: *const nk_shape, gap: f64, out: *mut *mut nk_box) -> c_int;
    pub fn nk_box_apart(a: *const nk_box, b: *const nk_box) -> c_int;
    pub fn nk_box_free(made: *mut nk_box);
    pub fn nk_distance(a: *const nk_shape, b: *const nk_shape, done: *mut c_int, solutions: *mut u32, distance: *mut f64, inner: *mut c_int, from3: *mut f64, to3: *mut f64) -> c_int;
    pub fn nk_point_distance(shape: *const nk_shape, point3: *const f64, done: *mut c_int, distance: *mut f64) -> c_int;
    pub fn nk_point_inside(solid: *const nk_shape, point3: *const f64, out: *mut c_int) -> c_int;
    pub fn nk_nearest(shape: *const nk_shape, point3: *const f64, done: *mut c_int, out3: *mut f64) -> c_int;
    pub fn nk_edge_place(edge: *const nk_shape, point3: *const f64, within: f64, on: *mut c_int, out: *mut f64) -> c_int;
    pub fn nk_nearest_places(a: *const nk_shape, b: *const nk_shape, most: u32, done: *mut c_int, count: *mut u32, out: *mut f64) -> c_int;
    pub fn nk_line(a3: *const f64, b3: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_arc(a3: *const f64, mid3: *const f64, b3: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_circle(center3: *const f64, normal3: *const f64, radius: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_circle_arc(center3: *const f64, normal3: *const f64, x3: *const f64, radius: f64, from: f64, to: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_spline_edge(poles: *const f64, weights: *const f64, weight_count: u32, count: u32, knots: *const f64, repeats: *const c_int, knot_count: u32, degree: c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_smooth_spline_edge(poles: *const f64, weights: *const f64, weight_count: u32, count: u32, knots: *const f64, repeats: *const c_int, knot_count: u32, degree: c_int, within: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_wire(edges: *const *const nk_shape, count: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_flat_face(outer: *const nk_shape, holes: *const *const nk_shape, count: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_face_on(face: *const nk_shape, wire: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_prism(face: *const nk_shape, along3: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_draft(prism: *const nk_shape, walls: *const *const nk_shape, count: u32, origin3: *const f64, normal3: *const f64, angle: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_primitive(what: c_int, origin3: *const f64, normal3: *const f64, x3: *const f64, sizes3: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_closed_solid(faces: *const *const nk_shape, count: u32, tolerance: f64, closed: *mut c_int, solid: *mut *mut nk_shape, now: *mut *mut nk_shapes) -> c_int;
    pub fn nk_boolean_new(kind: c_int, args: *const *const nk_shape, arg_count: u32, tools: *const *const nk_shape, tool_count: u32, fuzzy: f64, history: c_int, out: *mut *mut nk_boolean) -> c_int;
    pub fn nk_boolean_simplify(made: *mut nk_boolean, faces: c_int, angle: f64) -> c_int;
    pub fn nk_boolean_drop_internals(made: *mut nk_boolean) -> c_int;
    pub fn nk_boolean_shape(made: *mut nk_boolean, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_boolean_image(made: *mut nk_boolean, input: u32, face: *const nk_shape, gone: *mut c_int, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_boolean_free(made: *mut nk_boolean);
    pub fn nk_fillet_new(shape: *const nk_shape, edges: *const *const nk_shape, count: u32, radius: f64, out: *mut *mut nk_fillet) -> c_int;
    pub fn nk_fillet_takes(made: *const nk_fillet, edge: *const nk_shape, out: *mut c_int) -> c_int;
    pub fn nk_fillet_edges(made: *const nk_fillet, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_fillet_shape(made: *mut nk_fillet, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_fillet_image(made: *mut nk_fillet, face: *const nk_shape, gone: *mut c_int, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_fillet_made(made: *mut nk_fillet, part: *const nk_shape, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_fillet_free(made: *mut nk_fillet);
    pub fn nk_pipe_new(spine: *const nk_shape, wire: *const nk_shape, how: c_int, direction3: *const f64, x3: *const f64, mitred: c_int, scale: f64, out: *mut *mut nk_pipe) -> c_int;
    pub fn nk_pipe_close(made: *mut nk_pipe, closed: *mut c_int) -> c_int;
    pub fn nk_pipe_shape(made: *mut nk_pipe, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_pipe_made(made: *mut nk_pipe, part: *const nk_shape, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_pipe_ends(made: *mut nk_pipe, first: *mut *mut nk_shape, last: *mut *mut nk_shape) -> c_int;
    pub fn nk_pipe_free(made: *mut nk_pipe);
    pub fn nk_turned(shape: *const nk_shape, origin3: *const f64, axis3: *const f64, angle: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_revolved(shape: *const nk_shape, origin3: *const f64, axis3: *const f64, angle: f64, out: *mut *mut nk_shape, first: *mut *mut nk_shape, last: *mut *mut nk_shape) -> c_int;
    pub fn nk_loft_new(sections: *const *const nk_shape, count: u32, solid: c_int, ruled: c_int, out: *mut *mut nk_loft) -> c_int;
    pub fn nk_loft_shape(made: *mut nk_loft, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_loft_wall(made: *const nk_loft, edge: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_loft_free(made: *mut nk_loft);
    pub fn nk_spline_face(poles: *const f64, weights: *const f64, rows: u32, columns: u32, u_knots: *const f64, u_repeats: *const c_int, u_count: u32, u_degree: c_int, v_knots: *const f64, v_repeats: *const c_int, v_count: u32, v_degree: c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_planar_face(wire: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_cylinder(origin3: *const f64, axis3: *const f64, x3: *const f64, radius: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_wire_on(face: *const nk_shape, poles: *const f64, weights: *const f64, pieces: *const u32, degrees: *const c_int, count: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_sewn_shells(shapes: *const *const nk_shape, count: u32, tolerance: f64, closed: *mut c_int, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_chamfer_new(shape: *const nk_shape, out: *mut *mut nk_chamfer) -> c_int;
    pub fn nk_chamfer_add(made: *mut nk_chamfer, edge: *const nk_shape, distance: f64) -> c_int;
    pub fn nk_chamfer_add_along(made: *mut nk_chamfer, edge: *const nk_shape, face: *const nk_shape, distance: f64, second: f64, angle: c_int) -> c_int;
    pub fn nk_chamfer_takes(made: *const nk_chamfer, edge: *const nk_shape, out: *mut c_int) -> c_int;
    pub fn nk_chamfer_chains(made: *const nk_chamfer) -> u32;
    pub fn nk_chamfer_edges(made: *const nk_chamfer, chain: u32, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_chamfer_shape(made: *mut nk_chamfer, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_chamfer_image(made: *mut nk_chamfer, face: *const nk_shape, gone: *mut c_int, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_chamfer_made(made: *mut nk_chamfer, part: *const nk_shape, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_chamfer_free(made: *mut nk_chamfer);
    pub fn nk_draft_faces(shape: *const nk_shape, faces: *const *const nk_shape, pulls: *const f64, count: u32, origin3: *const f64, normal3: *const f64, angle: f64, parts: *const *const nk_shape, part_count: u32, out: *mut *mut nk_shape, now: *mut *mut nk_shapes) -> c_int;
    pub fn nk_working_new(shape: *const nk_shape, out: *mut *mut nk_working) -> c_int;
    pub fn nk_working_shape(of: *const nk_working, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_working_restored(of: *mut nk_working, made: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_working_free(of: *mut nk_working);
    pub fn nk_normals_new(face: *const nk_shape, out: *mut *mut nk_normals) -> c_int;
    pub fn nk_normals_at(of: *const nk_normals, u: f64, v: f64, point3: *mut f64, normal3: *mut f64) -> c_int;
    pub fn nk_normals_free(of: *mut nk_normals);
    pub fn nk_offset_new(shape: *const nk_shape, distance: f64, tolerance: f64, intersection: c_int, arcs: c_int, opened: *const *const nk_shape, count: u32, out: *mut *mut nk_offset) -> c_int;
    pub fn nk_offset_shape(made: *mut nk_offset, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_offset_images(made: *mut nk_offset, part: *const nk_shape, kind: c_int, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_offset_free(made: *mut nk_offset);
    pub fn nk_face_in_plane(outer: *const nk_shape, hole: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_ruled(a: *const nk_shape, b: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_hollow_solid(outer: *const nk_shape, inner: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_split(shape: *const nk_shape, tools: *const *const nk_shape, count: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_general_fuse(shapes: *const *const nk_shape, count: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_unified(shape: *const nk_shape, keep: *const *const nk_shape, count: u32, linear: f64, angular: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_surface_distance(face: *const nk_shape, point3: *const f64, done: *mut c_int, out: *mut f64) -> c_int;
    pub fn nk_surface_joints(face: *const nk_shape, kinked: *mut c_int, periodic: *mut c_int) -> c_int;
    pub fn nk_section(shape: *const nk_shape, origin3: *const f64, normal3: *const f64, smooth: c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_face_area(face: *const nk_shape, area: *mut f64, center3: *mut f64) -> c_int;
    pub fn nk_outline(shape: *const nk_shape, origin3: *const f64, normal3: *const f64, x3: *const f64, y3: *mut f64, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_facet(origin3: *const f64, normal3: *const f64, outer: *const nk_shape, holes: *const *const nk_shape, count: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_tessellated(points: *const f64, point_count: u32, triangles: *const u32, triangle_count: u32, solid: c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_face_mesh_size(face: *const nk_shape, has: *mut c_int, points: *mut u32, triangles: *mut u32) -> c_int;
    pub fn nk_face_mesh(face: *const nk_shape, points: *mut f64, triangles: *mut u32) -> c_int;
    pub fn nk_reversed(shape: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_is_reversed(shape: *const nk_shape, out: *mut c_int) -> c_int;
    pub fn nk_forward(shape: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_copied(shape: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_sewn(shapes: *const *const nk_shape, count: u32, tolerance: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_plane_face(origin3: *const f64, normal3: *const f64, half: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_surface_bounds(face: *const nk_shape, out4: *mut f64, periods2: *mut f64) -> c_int;
    pub fn nk_face_within(face: *const nk_shape, outer: *const nk_shape, box4: *const f64, holes: *const *const nk_shape, count: u32, fix: c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_splitter_new(args: *const *const nk_shape, arg_count: u32, tools: *const *const nk_shape, tool_count: u32, fuzzy: f64, out: *mut *mut nk_splitter) -> c_int;
    pub fn nk_splitter_shape(made: *mut nk_splitter, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_splitter_image(made: *mut nk_splitter, part: *const nk_shape, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_splitter_free(made: *mut nk_splitter);
    pub fn nk_filling_new(out: *mut *mut nk_filling) -> c_int;
    pub fn nk_filling_edge(made: *mut nk_filling, edge: *const nk_shape, support: *const nk_shape, bound: c_int) -> c_int;
    pub fn nk_filling_point(made: *mut nk_filling, at3: *const f64) -> c_int;
    pub fn nk_filling_shape(made: *mut nk_filling, done: *mut c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_filling_free(made: *mut nk_filling);
    pub fn nk_planar_loop_face(edges: *const *const nk_shape, count: u32, done: *mut c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_spline_loop_face(poles: *const f64, u: u32, v: u32, u_knots: *const f64, u_knot_count: u32, v_knots: *const f64, v_knot_count: u32, degree: c_int, edges: *const *const nk_shape, count: u32, done: *mut c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_grid_face(points: *const f64, rows: u32, columns: u32, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_near_edge(points: *const f64, count: u32, tolerance: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_lofted(sections: *const *const nk_shape, count: u32, straight: c_int, done: *mut c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_merged(shape: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_crossing(a: *const nk_shape, b: *const nk_shape, smooth: c_int, done: *mut c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_feet(face: *const nk_shape, points: *const f64, count: u32, box4: *const f64, found: *mut c_int, out: *mut f64) -> c_int;
    pub fn nk_derivatives(face: *const nk_shape, u: f64, v: f64, out15: *mut f64) -> c_int;
    pub fn nk_drawn_edge(face: *const nk_shape, uv: *const f64, count: u32, done: *mut c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_edge_range(edge: *const nk_shape, out2: *mut f64) -> c_int;
    pub fn nk_edge_between(edge: *const nk_shape, from: f64, to: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_pole_counts(face: *const nk_shape, out2: *mut u32) -> c_int;
    pub fn nk_poles(face: *const nk_shape, out: *mut f64) -> c_int;
    pub fn nk_with_poles(shape: *const nk_shape, faces: *const u32, pole_counts: *const u32, count: u32, poles: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_edge_beziers(edge: *const nk_shape, pieces: *mut u32, degree: *mut u32, rational: *mut c_int, poles: *mut f64, weights: *mut f64) -> c_int;
    pub fn nk_is_forward(shape: *const nk_shape, out: *mut c_int) -> c_int;
    pub fn nk_sphere_radius(face: *const nk_shape, out: *mut f64) -> c_int;
    pub fn nk_edge_conic(edge: *const nk_shape, kind: *mut c_int, center3: *mut f64, axis3: *mut f64, radii2: *mut f64) -> c_int;
    pub fn nk_edge_bends(edge: *const nk_shape, at: *const f64, count: u32, out9: *mut f64) -> c_int;
    pub fn nk_face_sizes(face: *const nk_shape, origin3: *mut f64, axis3: *mut f64, sizes2: *mut f64) -> c_int;
    pub fn nk_face_tolerance(face: *const nk_shape, out: *mut f64) -> c_int;
    pub fn nk_face_bends(face: *const nk_shape, uv: *const f64, count: u32, out18: *mut f64) -> c_int;
    pub fn nk_rays(shape: *const nk_shape, rays6: *const f64, count: u32, least: f64, faces: *mut c_int, out4: *mut f64) -> c_int;
    pub fn nk_projected(wire: *const nk_shape, onto: *const nk_shape, along3: *const f64, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_scaled(shape: *const nk_shape, about3: *const f64, factors3: *const f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_without_faces(solid: *const nk_shape, faces: *const *const nk_shape, count: u32, parts: *const *const nk_shape, part_count: u32, out: *mut *mut nk_shape, now: *mut *mut nk_shapes, counts: *mut u32) -> c_int;
    pub fn nk_rooms_new(faces: *const *const nk_shape, count: u32, out: *mut *mut nk_rooms) -> c_int;
    pub fn nk_rooms_shape(made: *mut nk_rooms, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_rooms_image(made: *mut nk_rooms, face: *const nk_shape, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_rooms_free(made: *mut nk_rooms);
    pub fn nk_offset_face(face: *const nk_shape, distance: f64, done: *mut c_int, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_fixed(shape: *const nk_shape, precision: f64, most: f64, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_mesh_new(shape: *const nk_shape, tolerance: f64, angle: f64, how: c_int, out: *mut *mut nk_mesh) -> c_int;
    pub fn nk_mesh_points(mesh: *const nk_mesh, count: *mut u32) -> *const f32;
    pub fn nk_mesh_normals(mesh: *const nk_mesh, count: *mut u32) -> *const f32;
    pub fn nk_mesh_triangles(mesh: *const nk_mesh, count: *mut u32) -> *const u32;
    pub fn nk_mesh_faces(mesh: *const nk_mesh, count: *mut u32) -> *const u32;
    pub fn nk_mesh_lines(mesh: *const nk_mesh, count: *mut u32) -> *const f32;
    pub fn nk_mesh_edges(mesh: *const nk_mesh, count: *mut u32) -> *const u32;
    pub fn nk_mesh_free(mesh: *mut nk_mesh);
    pub fn nk_bytes_data(bytes: *const nk_bytes, length: *mut u32) -> *const u8;
    pub fn nk_bytes_free(bytes: *mut nk_bytes);
    pub fn nk_face_net(face: *const nk_shape, range4: *const f64, out: *mut *mut nk_bytes) -> c_int;
    pub fn nk_write(shapes: *const *const nk_shape, count: u32, out: *mut *mut nk_bytes) -> c_int;
    pub fn nk_read(data: *const u8, length: u32, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_step_read(data: *const u8, length: u32, readable: *mut c_int, whole: *mut *mut nk_shape, out: *mut *mut nk_step) -> c_int;
    pub fn nk_step_entities(step: *mut nk_step, solids: *const *const nk_shape, solid_count: u32, shells: *const *const nk_shape, shell_count: u32, out: *mut u32) -> c_int;
    pub fn nk_step_free(step: *mut nk_step);
    pub fn nk_explore_outside(shape: *const nk_shape, kind: c_int, avoid: c_int, out: *mut *mut nk_shapes) -> c_int;
    pub fn nk_location(shape: *const nk_shape, placed: *mut c_int, out12: *mut f64) -> c_int;
    pub fn nk_unplaced(shape: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_solid_from_shell(shell: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_face_bare(face: *const nk_shape, out: *mut c_int) -> c_int;
    pub fn nk_turn_y_up(shape: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_document_new(out: *mut *mut nk_document) -> c_int;
    pub fn nk_document_copy(document: *mut nk_document, shape: *const nk_shape, out: *mut *mut nk_shape) -> c_int;
    pub fn nk_document_part(document: *mut nk_document, name: *const c_char, length: u32, shape: *const nk_shape, out: *mut u32) -> c_int;
    pub fn nk_document_mark(document: *mut nk_document, part: u32, shape: *const nk_shape, name: *const c_char, length: u32, rgba4: *const f64) -> c_int;
    pub fn nk_document_assembly(document: *mut nk_document, name: *const c_char, length: u32, out: *mut u32) -> c_int;
    pub fn nk_document_place(document: *mut nk_document, assembly: u32, part: u32, matrix12: *const f64, name: *const c_char, length: u32, placed: *mut c_int) -> c_int;
    pub fn nk_document_write(document: *mut nk_document, out: *mut *mut nk_bytes) -> c_int;
    pub fn nk_document_free(document: *mut nk_document);
    pub fn nk_trap() -> c_int;
}
