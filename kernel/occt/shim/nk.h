/* NuoCAD's C interface to OpenCascade (OCCT). SPDX-License-Identifier: MIT OR Apache-2.0
 *
 * The only header Rust sees: plain C types, no C++ type, no OCCT name a caller has to know. Each function is a short
 * recipe on OCCT objects. Names, refusals and checks are Rust's (kernel/ops).
 *
 * The rules, for every function that returns `int`:
 *  - It returns NK_OK or why not. It never lets a C++ exception out: `nk_error` tells what it caught.
 *  - An output is written only on NK_OK. A shape, list, mesh or byte string it hands out belongs to the caller, who
 *    frees it with the matching `nk_*_free`.
 *  - It changes no shape it is given, but for `nk_wire`, `nk_face_in_plane` and `nk_ruled`: OCCT raises tolerances of
 *    the edges these are given, moves their corners by a rounding step or adds curves to them. Give them edges of your
 *    own, or those of an `nk_working` copy.
 *
 * `cargo run -p xtask -- ffi` writes the Rust declarations (kernel/occt/src/ffi.rs) from this file. It reads one
 * declaration per `;` and knows the types used here and no others.
 */
#ifndef NK_H
#define NK_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ---- Results ---- */

#define NK_OK 0
/* An OCCT exception (Standard_Failure). */
#define NK_FAILED 1
/* Any other C++ exception. */
#define NK_FOREIGN 2
/* The C++ side could not allocate. The instance is still usable. */
#define NK_NO_MEMORY 3
/* The deadline passed and OCCT stopped. */
#define NK_STOPPED 4
/* The recipe itself found that OCCT built nothing: `nk_error` holds the shim's own sentence and no class. */
#define NK_NOT_BUILT 5

/* What the last call that did not return NK_OK met: the exception's class, its message, the shim's function and the step
 * of its recipe. Valid until the next call. */
const char* nk_error_class(void);
const char* nk_error_message(void);
const char* nk_error_function(void);
const char* nk_error_step(void);

/* ---- The debug area: a fixed place in memory that JavaScript reads, also after the instance trapped ---- */

/* Sets OCCT up for this instance: its messages go to the debug area, not to standard output. */
int nk_start(void);
/* Writes one line about the operation (a stage, an attempt, a check) into the debug area. */
void nk_note(const char* text, uint32_t length);
/* Forgets the lines of the operation before. */
void nk_debug_clear(void);
const uint8_t* nk_debug_area(void);
uint32_t nk_debug_length(void);
/* The warnings and errors OCCT wrote since `nk_debug_clear`, one a line. Valid until the next call. */
const char* nk_messages(void);

/* The moment the running operation should stop at, in milliseconds of `nk_now`; 0 for none. */
void nk_deadline(double at);
double nk_now(void);
/* How often OCCT asked whether to stop since `nk_deadline`. */
uint32_t nk_stop_questions(void);

/* Bytes the instance's memory has, and bytes of it taken by the program so far. */
double nk_memory_size(void);
double nk_memory_used(void);
/* How many of the objects this interface hands out are not freed yet. The build for tests exports it. */
uint32_t nk_live_objects(void);

/* ---- Shapes ---- */

typedef struct nk_shape nk_shape;
typedef struct nk_shapes nk_shapes;

/* The kinds, as TopAbs_ShapeEnum numbers them. */
#define NK_COMPOUND 0
#define NK_SOLID 2
#define NK_SHELL 3
#define NK_FACE 4
#define NK_WIRE 5
#define NK_EDGE 6
#define NK_VERTEX 7

void nk_shape_free(nk_shape* shape);
nk_shape* nk_shape_clone(const nk_shape* shape);
int nk_shape_kind(const nk_shape* shape);
/* Whether two are the same part of a body, whichever way each runs. */
int nk_shape_same(const nk_shape* a, const nk_shape* b);
/* Equal for the same part; for finding parts again within one call. Never an order: it comes from an address. */
uint32_t nk_shape_hash(const nk_shape* shape);

uint32_t nk_shapes_count(const nk_shapes* list);
/* Takes shape `at` out of the list: it is the caller's. */
nk_shape* nk_shapes_take(nk_shapes* list, uint32_t at);
void nk_shapes_free(nk_shapes* list);

/* What the last boolean or round says is at fault, its warnings too: the kernel's own word and the parts it names. A part of
 * an input is that part itself. Forgotten when the next one starts. */
uint32_t nk_alerts_count(void);
/* Valid until the next boolean or round. */
const char* nk_alert_code(uint32_t at);
int nk_alert_parts(uint32_t at, nk_shapes** out);
void nk_alerts_clear(void);

/* The parts of one kind in the order OCCT explores them; `distinct` keeps the first of each. */
int nk_explore(const nk_shape* shape, int kind, int distinct, nk_shapes** out);
/* What a shape is made of directly, in its order, each placed and turned as it stands there. */
int nk_children(const nk_shape* shape, nk_shapes** out);
/* A copy that shares nothing with it, parts in the same order, moved by a matrix of three rows of four. */
int nk_transform(const nk_shape* shape, const double* matrix, nk_shape** out);
/* The same, moved without turning: of a matrix the numbers would be rounded. */
int nk_translate(const nk_shape* shape, const double* by, nk_shape** out);
int nk_compound(const nk_shape* const* shapes, uint32_t count, nk_shape** out);
int nk_shell(const nk_shape* const* faces, uint32_t count, nk_shape** out);
/* A solid of a closed shell, turned outward. */
int nk_solid_of_shell(const nk_shape* shell, nk_shape** out);
/* Whether OCCT's checker finds nothing wrong, geometry included. */
int nk_valid(const nk_shape* shape, int* out);
/* Per part, whether the checker of `shape` finds nothing wrong with it. */
int nk_valid_parts(const nk_shape* shape, const nk_shape* const* parts, uint32_t count, int* out);

/* ---- Reading vertices, edges and faces ---- */

int nk_vertex(const double* point3, nk_shape** out);
int nk_vertex_point(const nk_shape* vertex, double* out3);

/* The kinds, as GeomAbs_CurveType numbers them. */
#define NK_LINE 0
#define NK_CIRCLE 1
#define NK_BSPLINE_CURVE 6

/* An edge's curve kind, whether it closes, and the knots of a spline (0 for others). */
int nk_edge_curve(const nk_shape* edge, int* kind, int* closed, uint32_t* knots);
/* The points at `count` places from 0 to 1 of its parameter's range, and its two ends. */
int nk_edge_points(const nk_shape* edge, const double* at, uint32_t count, double* out);
int nk_edge_ends(const nk_shape* edge, double* start3, double* end3);
/* The curve's derivative at a place from 0 to 1. */
int nk_edge_tangent(const nk_shape* edge, double at, double* out3);
int nk_edge_length(const nk_shape* edge, double* out);
int nk_edge_tolerance(const nk_shape* edge, double* out);
int nk_edge_degenerated(const nk_shape* edge, int* out);
/* A spline edge's degree, the range of its parameter, and the knots nk_edge_curve counts. */
int nk_edge_spline(const nk_shape* edge, int* degree, double* range2, double* knots);
/* The points at `count` parameters of the edge's curve. */
int nk_edge_values(const nk_shape* edge, const double* parameters, uint32_t count, double* out);
/* Points of the edge in the parameters of a face, at `count` places from 0 to 1. */
int nk_edge_on_face(const nk_shape* edge, const nk_shape* face, const double* at, uint32_t count, double* out);

/* The kinds, as GeomAbs_SurfaceType numbers them. */
#define NK_PLANE 0
#define NK_CYLINDER 1
#define NK_CONE 2
#define NK_SPHERE 3
#define NK_TORUS 4
#define NK_BEZIER_SURFACE 5
#define NK_BSPLINE_SURFACE 6
#define NK_EXTRUSION_SURFACE 8

int nk_face_kind(const nk_shape* face, int* out);
/* The range of the parameters the face takes up: u from, u to, v from, v to. */
int nk_face_range(const nk_shape* face, double* out4);
/* The same to its borders' own extremes; nk_face_range may be a little wide where a border is a free curve. */
int nk_face_exact_range(const nk_shape* face, double* out4);
/* The range of the whole surface's parameters, as above; a direction without an end has +-2e100. */
int nk_surface_range(const nk_shape* face, double* out4);
/* A cylinder's place, axis, the direction its angles start at, its radius, and from where to where along the axis. */
int nk_face_cylinder(const nk_shape* face, double* origin3, double* axis3, double* x3, double* radius, double* along2);
int nk_face_center(const nk_shape* face, double* out3);
/* The surface's points at `count` pairs of parameters. */
int nk_face_points(const nk_shape* face, const double* at, uint32_t count, double* out);
/* The surface's point at parameters and the normal there, turned as the face is; its length is OCCT's. */
int nk_face_normal(const nk_shape* face, double u, double v, double* point3, double* normal3);
/* The parameters of the point of the whole surface nearest `point3`. */
int nk_face_parameters(const nk_shape* face, const double* point3, double* out2);

/* A face's B-spline surface: the numbers that tell how to integrate it. `trimmed`: the face lies on a cut surface that
 * wraps the spline. */
typedef struct nk_spline {
  int trimmed;
  int rational;
  int periodic;
  uint32_t u_degree;
  uint32_t v_degree;
  uint32_t u_knots;
  uint32_t v_knots;
  double range[4];
} nk_spline;
int nk_face_spline(const nk_shape* face, nk_spline* out);
/* The knots each way and how often each counts, `u_knots` and then `v_knots` of them. */
int nk_face_knots(const nk_shape* face, double* values, int* repeats);
int nk_outer_wire(const nk_shape* face, nk_shape** out);

/* ---- Measuring ---- */

#define NK_BY_FIXED_ORDER 0
#define NK_BY_GAUSS_KRONROD 1
/* As above without the centre, which can take seconds. */
#define NK_BY_GAUSS_KRONROD_VOLUME 2
/* OCCT's adaptive integration, for helical and rational walls. */
#define NK_BY_ADAPTIVE 3
/* A volume and its centre, integrated one of these ways; `accuracy` is relative and unused at fixed order. */
int nk_volume(const nk_shape* shape, int method, double accuracy, double* volume, double* center3);
int nk_area(const nk_shape* shape, double* out);
/* The same by the adaptive integration, to a relative error. */
int nk_area_within(const nk_shape* shape, double accuracy, double* out);
/* The tight box round a shape. */
int nk_bounds(const nk_shape* shape, double* min3, double* max3);

typedef struct nk_box nk_box;
/* A quick box with room to spare, and whether two are apart. */
int nk_box_of(const nk_shape* shape, double gap, nk_box** out);
int nk_box_apart(const nk_box* a, const nk_box* b);
void nk_box_free(nk_box* made);

/* How two shapes lie to each other. `done`: whether OCCT found an answer; `solutions`: at how many places they are
 * nearest; `inner`: whether one lies inside the other. `distance` is written only where there is one, and the first
 * of the places: `from3` on `a`, `to3` on `b`. Both can be null. */
int nk_distance(const nk_shape* a, const nk_shape* b, int* done, uint32_t* solutions, double* distance, int* inner, double* from3, double* to3);
/* How far a point is from a shape; `done` as above. */
int nk_point_distance(const nk_shape* shape, const double* point3, int* done, double* distance);
int nk_point_inside(const nk_shape* solid, const double* point3, int* out);
/* The point of a shape nearest a point. */
int nk_nearest(const nk_shape* shape, const double* point3, int* done, double* out3);
/* Where on an edge a point lies, from 0 to 1; `on` is 0 when it is `within` or more off the edge. */
int nk_edge_place(const nk_shape* edge, const double* point3, double within, int* on, double* out);
/* The places of `a` nearest to `b`: up to `most` points, `count` of them in all. */
int nk_nearest_places(const nk_shape* a, const nk_shape* b, uint32_t most, int* done, uint32_t* count, double* out);

/* ---- Building ---- */

int nk_line(const double* a3, const double* b3, nk_shape** out);
int nk_arc(const double* a3, const double* mid3, const double* b3, nk_shape** out);
int nk_circle(const double* center3, const double* normal3, double radius, nk_shape** out);
/* The part of a circle from one angle to another, in radians from `x3` about `normal3`. */
int nk_circle_arc(const double* center3, const double* normal3, const double* x3, double radius, double from, double to, nk_shape** out);
/* `weights` null for a polynomial curve; OCCT refuses more or fewer of them than poles. */
int nk_spline_edge(const double* poles, const double* weights, uint32_t weight_count, uint32_t count, const double* knots, const int* repeats, uint32_t knot_count, int degree, nk_shape** out);
/* The same with one repeat less at each inner knot, given with as many as the degree; null where that would move the curve by
 * more than `within`. */
int nk_smooth_spline_edge(const double* poles, const double* weights, uint32_t weight_count, uint32_t count, const double* knots, const int* repeats, uint32_t knot_count, int degree, double within, nk_shape** out);
/* May change the edges it is given (above). */
int nk_wire(const nk_shape* const* edges, uint32_t count, nk_shape** out);
/* A flat face inside a wire, less the holes. */
int nk_flat_face(const nk_shape* outer, const nk_shape* const* holes, uint32_t count, nk_shape** out);
/* A face on another's surface: inside `wire`, or all of the surface where `wire` is null. */
int nk_face_on(const nk_shape* face, const nk_shape* wire, nk_shape** out);
int nk_prism(const nk_shape* face, const double* along3, nk_shape** out);
/* A prism's walls leaned by `angle` radians about the plane through `origin3` square to `normal3`. */
int nk_draft(const nk_shape* prism, const nk_shape* const* walls, uint32_t count, const double* origin3, const double* normal3, double angle, nk_shape** out);

#define NK_MAKE_BOX 0
#define NK_MAKE_CYLINDER 1
#define NK_MAKE_SPHERE 2
#define NK_MAKE_TORUS 3
/* A basic solid at `origin3`, by its one to three sizes. */
int nk_primitive(int what, const double* origin3, const double* normal3, const double* x3, const double* sizes3, nk_shape** out);
/* Faces sewn into one closed solid turned outward; per face what became of it. `closed` is 0 when they do not close, and
 * then nothing else is written. */
int nk_closed_solid(const nk_shape* const* faces, uint32_t count, double tolerance, int* closed, nk_shape** solid, nk_shapes** now);

#define NK_FUSE 0
#define NK_CUT 1
#define NK_COMMON 2
typedef struct nk_boolean nk_boolean;
/* A boolean, built and not yet simplified. OCCT works on copies of the inputs (copies.hxx), for it changes them. */
int nk_boolean_new(int kind, const nk_shape* const* args, uint32_t arg_count, const nk_shape* const* tools, uint32_t tool_count, double fuzzy, int history, nk_boolean** out);
/* Joins the edges, and with `faces` the faces, that lie side by side on one curve or surface. */
int nk_boolean_simplify(nk_boolean* made, int faces, double angle);
/* Takes out the edges that lie inside a face of the result and bound nothing. */
int nk_boolean_drop_internals(nk_boolean* made);
int nk_boolean_shape(nk_boolean* made, nk_shape** out);
/* What became of a face of input `input`, the arguments counted before the tools: `gone`, else the parts of the result it
 * became, which can be itself. */
int nk_boolean_image(nk_boolean* made, uint32_t input, const nk_shape* face, int* gone, nk_shapes** out);
void nk_boolean_free(nk_boolean* made);

/* A round on edges. OCCT works on a copy of the shape (copies.hxx), for it changes numbers stored in it. */
typedef struct nk_fillet nk_fillet;
int nk_fillet_new(const nk_shape* shape, const nk_shape* const* edges, uint32_t count, double radius, nk_fillet** out);
/* Whether OCCT takes the edge; it leaves out one it cannot round without a word. */
int nk_fillet_takes(const nk_fillet* made, const nk_shape* edge, int* out);
/* Every edge that is rounded: the given ones and those that run smoothly on from them. */
int nk_fillet_edges(const nk_fillet* made, nk_shapes** out);
int nk_fillet_shape(nk_fillet* made, nk_shape** out);
/* What became of a face of the shape, as nk_boolean_image. */
int nk_fillet_image(nk_fillet* made, const nk_shape* face, int* gone, nk_shapes** out);
/* The faces the round of an edge or a corner made. */
int nk_fillet_made(nk_fillet* made, const nk_shape* part, nk_shapes** out);
void nk_fillet_free(nk_fillet* made);

/* ---- Sections that are moved ---- */

typedef struct nk_pipe nk_pipe;
/* The section turns with the path without twisting about it; it only moves, held to `direction3` and `x3`; or the projection
 * of `direction3` stays. */
#define NK_PIPE_TURNING 0
#define NK_PIPE_FIXED 1
#define NK_PIPE_TOWARD 2
/* A wire swept along another. `mitred`: its walls run on to the plane that halves a corner, else it is carried round as it
 * is. `scale`: its size at the far end. Null where OCCT gave up. */
int nk_pipe_new(const nk_shape* spine, const nk_shape* wire, int how, const double* direction3, const double* x3, int mitred, double scale, nk_pipe** out);
/* Closes its two ends into a solid; `closed` is 0 where that fails. */
int nk_pipe_close(nk_pipe* made, int* closed);
int nk_pipe_shape(nk_pipe* made, nk_shape** out);
/* What an edge or a corner of the wire drew along the path. */
int nk_pipe_made(nk_pipe* made, const nk_shape* part, nk_shapes** out);
/* What closes it where the path starts and ends; null for none. */
int nk_pipe_ends(nk_pipe* made, nk_shape** first, nk_shape** last);
void nk_pipe_free(nk_pipe* made);

/* A copy turned by `angle` radians about an axis. */
int nk_turned(const nk_shape* shape, const double* origin3, const double* axis3, double angle, nk_shape** out);
/* What a shape sweeps as it turns by `angle` radians, and it where the turn starts and ends; null for none. */
int nk_revolved(const nk_shape* shape, const double* origin3, const double* axis3, double angle, nk_shape** out, nk_shape** first, nk_shape** last);

typedef struct nk_loft nk_loft;
/* Walls from each section to the next, straight (`ruled`) or smooth through all: wires, and a vertex at either end. Null
 * where OCCT gave up. */
int nk_loft_new(const nk_shape* const* sections, uint32_t count, int solid, int ruled, nk_loft** out);
int nk_loft_shape(nk_loft* made, nk_shape** out);
/* The wall that rises from an edge of the first wire; null for none. */
int nk_loft_wall(const nk_loft* made, const nk_shape* edge, nk_shape** out);
void nk_loft_free(nk_loft* made);

/* A face over a whole B-spline surface: `rows` times `columns` poles, row by row, and a weight a row; `weights` null for a
 * polynomial one. */
int nk_spline_face(const double* poles, const double* weights, uint32_t rows, uint32_t columns, const double* u_knots, const int* u_repeats, uint32_t u_count, int u_degree, const double* v_knots, const int* v_repeats, uint32_t v_count, int v_degree, nk_shape** out);
/* The flat face inside a wire, which has to lie in one plane. */
int nk_planar_face(const nk_shape* wire, nk_shape** out);

/* An endless cylinder: a face without bounds, for wires and faces on it. */
int nk_cylinder(const double* origin3, const double* axis3, const double* x3, double radius, nk_shape** out);
/* Curves in the parameters of a face's surface as one wire on it. Each is `pieces` Bezier pieces end to end of its degree,
 * with their joins once in `poles` (two numbers each) and `weights`. */
int nk_wire_on(const nk_shape* face, const double* poles, const double* weights, const uint32_t* pieces, const int* degrees, uint32_t count, nk_shape** out);
/* The shells that faces make when sewn; `closed`: whether no edge is left free. */
int nk_sewn_shells(const nk_shape* const* shapes, uint32_t count, double tolerance, int* closed, nk_shapes** out);

/* A bevel on edges, on a copy of the shape as a round's. Each edge that is added brings those that run smoothly on from it:
 * a chain. */
typedef struct nk_chamfer nk_chamfer;
int nk_chamfer_new(const nk_shape* shape, nk_chamfer** out);
/* The same distance along both faces. */
int nk_chamfer_add(nk_chamfer* made, const nk_shape* edge, double distance);
/* `distance` along `face`, and `second` along the other one or, with `angle`, the bevel's angle to `face` in radians. */
int nk_chamfer_add_along(nk_chamfer* made, const nk_shape* edge, const nk_shape* face, double distance, double second, int angle);
int nk_chamfer_takes(const nk_chamfer* made, const nk_shape* edge, int* out);
uint32_t nk_chamfer_chains(const nk_chamfer* made);
int nk_chamfer_edges(const nk_chamfer* made, uint32_t chain, nk_shapes** out);
/* Builds it. */
int nk_chamfer_shape(nk_chamfer* made, nk_shape** out);
/* What became of a face of the shape, as nk_boolean_image. */
int nk_chamfer_image(nk_chamfer* made, const nk_shape* face, int* gone, nk_shapes** out);
/* The faces the bevel of an edge or a corner made. */
int nk_chamfer_made(nk_chamfer* made, const nk_shape* part, nk_shapes** out);
void nk_chamfer_free(nk_chamfer* made);

/* ---- Walls and offsets (walls.cpp) ---- */

/* Faces of a solid leaned by `angle` radians, each along its own pull of three numbers, about the lines where they meet the
 * plane through `origin3` square to `normal3`; per part what became of it. */
int nk_draft_faces(const nk_shape* shape, const nk_shape* const* faces, const double* pulls, uint32_t count, const double* origin3, const double* normal3, double angle, const nk_shape* const* parts, uint32_t part_count, nk_shape** out, nk_shapes** now);

/* A copy of a shape on the same surfaces and curves, for an operation of several steps that write into what they are given:
 * making a wire, a face in its plane or a ruled wall raises tolerances and adds curves. */
typedef struct nk_working nk_working;
int nk_working_new(const nk_shape* shape, nk_working** out);
int nk_working_shape(const nk_working* of, nk_shape** out);
/* What was made from the copy, with the original in place of each part that is still like it but for rounding. */
int nk_working_restored(nk_working* of, const nk_shape* made, nk_shape** out);
void nk_working_free(nk_working* of);

/* A face whose points and normals are read, as `nk_face_normal` reads one, at many places. */
typedef struct nk_normals nk_normals;
int nk_normals_new(const nk_shape* face, nk_normals** out);
int nk_normals_at(const nk_normals* of, double u, double v, double* point3, double* normal3);
void nk_normals_free(nk_normals* of);

/* A shell or solid offset along its faces' normals, on a copy; with `opened` a solid's walls, open at these faces. Where
 * faces grow apart they meet at their intersection, or with `arcs` in a round. `intersection`: all faces are crossed with
 * each other, not only neighbours. */
typedef struct nk_offset nk_offset;
int nk_offset_new(const nk_shape* shape, double distance, double tolerance, int intersection, int arcs, const nk_shape* const* opened, uint32_t count, nk_offset** out);
int nk_offset_shape(nk_offset* made, nk_shape** out);
/* The parts of one kind that were made of or from a part of the shape. */
int nk_offset_images(nk_offset* made, const nk_shape* part, int kind, nk_shapes** out);
void nk_offset_free(nk_offset* made);

/* A face in the plane of a wire, less a hole where `hole` is not null. May change the wires it is given (above). */
int nk_face_in_plane(const nk_shape* outer, const nk_shape* hole, nk_shape** out);
/* Straight lines from one edge to another. May change the edges it is given (above). */
int nk_ruled(const nk_shape* a, const nk_shape* b, nk_shape** out);
/* The solid between two closed shells that both face outward. */
int nk_hollow_solid(const nk_shape* outer, const nk_shape* inner, nk_shape** out);
/* A solid cut up by faces: every piece. */
int nk_split(const nk_shape* shape, const nk_shape* const* tools, uint32_t count, nk_shape** out);
/* Shapes with every part split where another crosses it. */
int nk_general_fuse(const nk_shape* const* shapes, uint32_t count, nk_shape** out);
/* A shape whose edges and faces that lie side by side on one curve or surface are joined, but for the parts to keep. */
int nk_unified(const nk_shape* shape, const nk_shape* const* keep, uint32_t count, double linear, double angular, nk_shape** out);

/* How far a point is from the whole surface a face lies on; `done` as nk_distance has it. */
int nk_surface_distance(const nk_shape* face, const double* point3, int* done, double* out);
/* Whether a face's surface has a crease of its own, and whether it closes either way. */
int nk_surface_joints(const nk_shape* face, int* kinked, int* periodic);

/* ---- Sections and outlines ---- */

/* The curves in which a plane cuts a body or a face, in one compound. */
int nk_section(const nk_shape* shape, const double* origin3, const double* normal3, int smooth, nk_shape** out);
/* A face's area and its centre, integrated at fixed order. */
int nk_face_area(const nk_shape* face, double* area, double* center3);
/* The edges that are seen when a body is looked at against `normal3`, drawn on the plane of x and y through `origin3`: its sharp
 * edges, then its smooth ones, then where its round faces turn away. `y3`: the direction of the drawing's y. */
int nk_outline(const nk_shape* shape, const double* origin3, const double* normal3, const double* x3, double* y3, nk_shapes** out);

/* ---- Bodies of triangles ---- */

/* A flat face on the plane through `origin3`, inside `outer` less the holes, whichever way each wire runs. */
int nk_facet(const double* origin3, const double* normal3, const nk_shape* outer, const nk_shape* const* holes, uint32_t count, nk_shape** out);
/* One face that has triangles and no surface, in a solid or in a shell: what a STEP file calls tessellated. Three numbers per
 * point, three points per triangle, counted from 0. */
int nk_tessellated(const double* points, uint32_t point_count, const uint32_t* triangles, uint32_t triangle_count, int solid, nk_shape** out);
/* How many points and triangles a face has with it; `has` is 0 where it has none of its own. */
int nk_face_mesh_size(const nk_shape* face, int* has, uint32_t* points, uint32_t* triangles);
/* These, as they lie in the body and turned as the face is. */
int nk_face_mesh(const nk_shape* face, double* points, uint32_t* triangles);

/* ---- Surface bodies ---- */

/* The same part turned over, and whether it stands turned over in its body. */
int nk_reversed(const nk_shape* shape, nk_shape** out);
int nk_is_reversed(const nk_shape* shape, int* out);
/* The same part as OCCT built it, not turned over. */
int nk_forward(const nk_shape* shape, nk_shape** out);
/* A copy with parts, surfaces and curves of its own. */
int nk_copied(const nk_shape* shape, nk_shape** out);
/* Shapes sewn where their edges lie within `tolerance`: what OCCT makes of it, solids and closed shells not told apart. */
int nk_sewn(const nk_shape* const* shapes, uint32_t count, double tolerance, nk_shape** out);
/* A flat square face round `origin3`, `half` to each side. */
int nk_plane_face(const double* origin3, const double* normal3, double half, nk_shape** out);
/* The bounds a face's surface itself has, as nk_surface_range, and its periods; 0 in a direction without one. */
int nk_surface_bounds(const nk_shape* face, double* out4, double* periods2);
/* A face on another's surface: inside `outer`, or where that is null over the parameters `box4`, less the holes. `fix`
 * lets OCCT's repair of faces look over it. */
int nk_face_within(const nk_shape* face, const nk_shape* outer, const double* box4, const nk_shape* const* holes, uint32_t count, int fix, nk_shape** out);

/* Shapes cut where the tools cross them, both sides kept. OCCT works on copies (copies.hxx). */
typedef struct nk_splitter nk_splitter;
int nk_splitter_new(const nk_shape* const* args, uint32_t arg_count, const nk_shape* const* tools, uint32_t tool_count, double fuzzy, nk_splitter** out);
int nk_splitter_shape(nk_splitter* made, nk_shape** out);
/* What a face or edge of an input is in the result: the parts it was cut into, or itself. */
int nk_splitter_image(nk_splitter* made, const nk_shape* part, nk_shapes** out);
void nk_splitter_free(nk_splitter* made);

/* A surface through edges and points (fill.cpp), which come in the order they are added. */
typedef struct nk_filling nk_filling;
int nk_filling_new(nk_filling** out);
/* An edge the surface runs along: with `support` tangent to that face there, else only through it. `bound`: it is one of
 * the loop's. */
int nk_filling_edge(nk_filling* made, const nk_shape* edge, const nk_shape* support, int bound);
int nk_filling_point(nk_filling* made, const double* at3);
/* `done` is 0 where OCCT cannot span the edges, and then nothing else is written. */
int nk_filling_shape(nk_filling* made, int* done, nk_shape** out);
void nk_filling_free(nk_filling* made);
/* The face in the plane of a loop of edges, each added to the one before; `done` is 0 where they make no flat loop. */
int nk_planar_loop_face(const nk_shape* const* edges, uint32_t count, int* done, nk_shape** out);
/* A face on a polynomial B-spline surface, bounded by the curves of a loop of edges. `poles`: rows along u, each of `v`
 * points; the inner knots count once. `done` is 0 where the loop bounds none that OCCT's checker accepts. */
int nk_spline_loop_face(const double* poles, uint32_t u, uint32_t v, const double* u_knots, uint32_t u_knot_count, const double* v_knots, uint32_t v_knot_count, int degree, const nk_shape* const* edges, uint32_t count, int* done, nk_shape** out);
/* The whole cubic surface through a grid of points, `rows` of `columns`. */
int nk_grid_face(const double* points, uint32_t rows, uint32_t columns, nk_shape** out);
/* An edge near points within `tolerance`, of degree 3 to 5. */
int nk_near_edge(const double* points, uint32_t count, double tolerance, nk_shape** out);
/* Faces through sections, each an edge, a wire or a vertex: with `straight` lines from one to the next. `done` as above. */
int nk_lofted(const nk_shape* const* sections, uint32_t count, int straight, int* done, nk_shape** out);
/* Faces of one surface joined into one. The faces and edges given are changed: none of them may be a body's. */
int nk_merged(const nk_shape* shape, nk_shape** out);
/* The curves in which two faces meet, one compound; `done` is 0 where OCCT cannot tell. */
int nk_crossing(const nk_shape* a, const nk_shape* b, int smooth, int* done, nk_shape** out);

/* The points of a face's whole surface, or of the part of it over `box4`, nearest to given ones. Per point `found`, and u,
 * v, x, y, z and how far it is. */
int nk_feet(const nk_shape* face, const double* points, uint32_t count, const double* box4, int* found, double* out);
/* A face's surface at u, v: the point, the first derivatives along u and v, the second along u and along v. */
int nk_derivatives(const nk_shape* face, double u, double v, double* out15);
/* An edge on a face's surface near points of its parameters; `done` is 0 where OCCT makes none. */
int nk_drawn_edge(const nk_shape* face, const double* uv, uint32_t count, int* done, nk_shape** out);
/* The parameters an edge starts and ends at, and the part between two. */
int nk_edge_range(const nk_shape* edge, double* out2);
int nk_edge_between(const nk_shape* edge, double from, double to, nk_shape** out);

/* The poles of a B-spline face, those along u first: how many each way, and in the surface's own place their points. */
int nk_pole_counts(const nk_shape* face, uint32_t* out2);
int nk_poles(const nk_shape* face, double* out);
/* A copy whose B-spline faces of these numbers have other poles, one list after another, each as long as `pole_counts` says;
 * its edges are fitted to them. */
int nk_with_poles(const nk_shape* shape, const uint32_t* faces, const uint32_t* pole_counts, uint32_t count, const double* poles, nk_shape** out);

/* ---- What single questions about a body need ---- */

/* An edge's curve between its ends as Bezier pieces of one degree: how many, whether they have weights, and where `poles` is
 * not null their control points, `degree` + 1 a piece, with a weight each. */
int nk_edge_beziers(const nk_shape* edge, uint32_t* pieces, uint32_t* degree, int* rational, double* poles, double* weights);
/* Whether a part runs in its body the way it was made. */
int nk_is_forward(const nk_shape* shape, int* out);
int nk_sphere_radius(const nk_shape* face, double* out);

/* ---- Exact measuring (analysis.cpp) ---- */

/* The kind of an edge's curve, and of a circle or an ellipse its centre, its axis and its larger and smaller radius. */
int nk_edge_conic(const nk_shape* edge, int* kind, double* center3, double* axis3, double* radii2);
/* At `count` places from 0 to 1 of an edge: the point, the first and the second derivative. */
int nk_edge_bends(const nk_shape* edge, const double* at, uint32_t count, double* out9);
/* A cylinder's, cone's, ball's or torus's place: a point of its axis (a cone's tip, a ball's or torus's centre), the axis, and
 * its sizes: a radius, or a cone's half angle in radians and nothing, or a torus's two radii. */
int nk_face_sizes(const nk_shape* face, double* origin3, double* axis3, double* sizes2);
int nk_face_tolerance(const nk_shape* face, double* out);
/* A face's surface at pairs of parameters: the point, the derivatives along u and v, the second ones along u, along v and along
 * both. */
int nk_face_bends(const nk_shape* face, const double* uv, uint32_t count, double* out18);
/* Where rays, a start and a way each, first meet a shape's distinct faces further off than `least`: the face's number, -1 for
 * none, and the point and the distance. */
int nk_rays(const nk_shape* shape, const double* rays6, uint32_t count, double least, int* faces, double* out4);
/* A wire laid onto a shape: along a direction, both ways, or where `along3` is null square to the faces. */
int nk_projected(const nk_shape* wire, const nk_shape* onto, const double* along3, nk_shapes** out);

/* ---- Changing a finished body (edits.cpp) ---- */

/* A copy made larger or smaller about a point, by a factor along x, y and z; the same three times keeps every surface's kind. */
int nk_scaled(const nk_shape* shape, const double* about3, const double* factors3, nk_shape** out);
/* A solid without some of its faces, the others grown until they close the gap. `now`: what each of `parts` became, one after
 * another, `counts` of them for each. */
int nk_without_faces(const nk_shape* solid, const nk_shape* const* faces, uint32_t count, const nk_shape* const* parts, uint32_t part_count, nk_shape** out, nk_shapes** now, uint32_t* counts);
/* Every closed room between faces that cross one another. */
typedef struct nk_rooms nk_rooms;
int nk_rooms_new(const nk_shape* const* faces, uint32_t count, nk_rooms** out);
int nk_rooms_shape(nk_rooms* made, nk_shape** out);
/* The pieces that a face is in the rooms' walls. */
int nk_rooms_image(nk_rooms* made, const nk_shape* face, nk_shapes** out);
void nk_rooms_free(nk_rooms* made);
/* The same stretch of the surface that lies `distance` along a face's normal; `done` is 0 where there is none. */
int nk_offset_face(const nk_shape* face, double distance, int* done, nk_shape** out);
/* A shape as OCCT's repair of files makes it: edges that lie on their faces, outlines that close. */
int nk_fixed(const nk_shape* shape, double precision, double most, nk_shape** out);

/* ---- Triangles ---- */

typedef struct nk_mesh nk_mesh;
/* The triangles of a shape's distinct faces and, with NK_MESH_LINES, its distinct edges as pairs of points, both in the
 * shape's order. Made on a copy. */
#define NK_MESH_LINES 1
/* Each face as often as the shape holds it: once for each of two solids that share it, turned out of each.
 * Such a mesh has no normals. */
#define NK_MESH_REPEATED 2
int nk_mesh_new(const nk_shape* shape, double tolerance, double angle, int how, nk_mesh** out);
const float* nk_mesh_points(const nk_mesh* mesh, uint32_t* count);
const float* nk_mesh_normals(const nk_mesh* mesh, uint32_t* count);
const uint32_t* nk_mesh_triangles(const nk_mesh* mesh, uint32_t* count);
/* Per face the start and the count in `triangles`; per edge in the points of `lines`. */
const uint32_t* nk_mesh_faces(const nk_mesh* mesh, uint32_t* count);
const float* nk_mesh_lines(const nk_mesh* mesh, uint32_t* count);
const uint32_t* nk_mesh_edges(const nk_mesh* mesh, uint32_t* count);
void nk_mesh_free(nk_mesh* mesh);

/* ---- Bytes and files ---- */

typedef struct nk_bytes nk_bytes;
const uint8_t* nk_bytes_data(const nk_bytes* bytes, uint32_t* length);
void nk_bytes_free(nk_bytes* bytes);
/* A face's surface and borders for bounds (nets.cpp), as doubles one after another. `range4`: the face's parameters.
 * The kind of its surface, or of the one it is offset from; 1 where it is an offset, and how far along that surface's normal.
 * 1 where it is a plane, cylinder, cone, ball or torus, its origin, x, y and axis, and two sizes: radii, a cone's radius at
 * the origin and its half angle in radians. How many Bezier patches, and of each its range u0 u1 v0 v1, its degrees, whether it
 * has weights, and each point, along v first, with its weight. How many edges, in the order the face has them, and of each how
 * many pieces: 0, its share of the edge from and to, how many points, each u v and weight; or 1, the share, the centre, the
 * vectors x and y and the angles of centre + x cos + y sin. No patch and no piece: it has no exact form of these. */
int nk_face_net(const nk_shape* face, const double* range4, nk_bytes** out);
/* Shapes in OCCT's binary format at version 4, without triangles, and back in their order. What they share is written once
 * and shared again; the bytes of one shape are what OCCT itself writes for it. */
int nk_write(const nk_shape* const* shapes, uint32_t count, nk_bytes** out);
int nk_read(const uint8_t* data, uint32_t length, nk_shapes** out);
/* A STEP file as OCCT reads it, in millimetres. `readable`: whether it is one; `whole` is null where it holds no shape. */
typedef struct nk_step nk_step;
int nk_step_read(const uint8_t* data, uint32_t length, int* readable, nk_shape** whole, nk_step** out);
/* Per solid and then per shell the number of the entity it came from; 0 where none is found. */
int nk_step_entities(nk_step* step, const nk_shape* const* solids, uint32_t solid_count, const nk_shape* const* shells, uint32_t shell_count, uint32_t* out);
void nk_step_free(nk_step* step);
/* The parts of one kind that lie in no part of kind `avoid`. */
int nk_explore_outside(const nk_shape* shape, int kind, int avoid, nk_shapes** out);
/* A shape's place as three rows of four; `placed` is 0 where it has none. */
int nk_location(const nk_shape* shape, int* placed, double* out12);
/* The same shape without its place. */
int nk_unplaced(const nk_shape* shape, nk_shape** out);
/* A solid of a shell, as OCCT's repair of files makes it. */
int nk_solid_from_shell(const nk_shape* shell, nk_shape** out);
/* Whether a face holds triangles and no surface. */
int nk_face_bare(const nk_shape* face, int* out);
/* A copy turned a quarter turn about X: what pointed along Y points along Z. */
int nk_turn_y_up(const nk_shape* shape, nk_shape** out);

/* ---- A STEP file to write ---- */

/* Products with their names, colours and places. Products and assemblies are counted from 0 in the order they are made. */
typedef struct nk_document nk_document;
int nk_document_new(nk_document** out);
/* A copy on the same surfaces and curves, for a product to take in: OCCT notes in a shape that it is a part of another, and
 * its writer changes notes in the faces. The faces, edges and corners that two bodies share, their copies in one document
 * share. */
int nk_document_copy(nk_document* document, const nk_shape* shape, nk_shape** out);
/* A product of a shape: a compound where it has several bodies. Texts are UTF-8. */
int nk_document_part(nk_document* document, const char* name, uint32_t length, const nk_shape* shape, uint32_t* out);
/* Gives a solid, shell or face of a product its own name, where `name` is not null, and its colour in linear RGB and how far it
 * covers, where `rgba4` is not null. One that is no part of the product is left out. */
int nk_document_mark(nk_document* document, uint32_t part, const nk_shape* shape, const char* name, uint32_t length, const double* rgba4);
int nk_document_assembly(nk_document* document, const char* name, uint32_t length, uint32_t* out);
/* `matrix12`: three rows of four. `placed` is 0 where OCCT would not. */
int nk_document_place(nk_document* document, uint32_t assembly, uint32_t part, const double* matrix12, const char* name, uint32_t length, int* placed);
/* The document as a STEP file (AP242, mm). */
int nk_document_write(nk_document* document, nk_bytes** out);
void nk_document_free(nk_document* document);

/* ---- For the tests of what a failure does ---- */

/* Runs the instance into a trap. */
int nk_trap(void);

#ifdef __cplusplus
}
#endif

#endif
