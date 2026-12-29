// Sections moved through space: along a path, about an axis, from one to the next, and round a cylinder.
// SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipes are those of NuoCAD's adapter (src/kernel/replicad.ts), its numbers included.
#include "guard.hxx"

#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Law_Linear.hxx>
#include <NCollection_Array1.hxx>
#include <NCollection_Array2.hxx>
#include <NCollection_List.hxx>
#include <Precision.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <algorithm>
#include <gp_Ax1.hxx>
#include <gp_Ax2.hxx>
#include <gp_Ax3.hxx>
#include <memory>

struct nk_pipe {
  BRepOffsetAPI_MakePipeShell builder;
  nk::Counted counted{};
};
struct nk_loft {
  BRepOffsetAPI_ThruSections builder;
  nk::Counted counted{};
};

namespace {

gp_Pnt point(const double* p) { return gp_Pnt(p[0], p[1], p[2]); }
gp_Dir direction(const double* d) { return gp_Dir(d[0], d[1], d[2]); }

nk_shape* some(const TopoDS_Shape& shape) { return shape.IsNull() ? nullptr : new nk_shape{shape}; }

} // namespace

extern "C" {

int nk_pipe_new(const nk_shape* spine, const nk_shape* wire, int how, const double* direction3, const double* x, int mitred, double scale, int* built, nk_pipe** out) {
  NK_RECIPE({
    std::unique_ptr<nk_pipe> made(new nk_pipe{BRepOffsetAPI_MakePipeShell(TopoDS::Wire(spine->shape))});
    BRepOffsetAPI_MakePipeShell& b = made->builder;
    // Always set: OCCT leaves the angles that go with it unset otherwise.
    b.SetTransitionMode(mitred ? BRepBuilderAPI_RightCorner : BRepBuilderAPI_Transformed);
    if (how == NK_PIPE_TURNING) b.SetMode(false);
    else if (how == NK_PIPE_FIXED) b.SetMode(gp_Ax2(gp_Pnt(0, 0, 0), direction(direction3), direction(x)));
    else b.SetMode(direction(direction3));
    if (scale != 1) {
      const Handle(Law_Linear) law = new Law_Linear();
      law->Set(0, 1, 1, scale);
      b.SetLaw(wire->shape, law, false, false);
    } else {
      b.Add(wire->shape, false, false);
    }
    nk::step("build");
    b.Build();
    *built = b.IsDone();
    if (*built) *out = made.release();
  });
}

int nk_pipe_close(nk_pipe* made, int* closed) {
  NK_RECIPE({ *closed = made->builder.MakeSolid(); });
}

int nk_pipe_shape(nk_pipe* made, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{made->builder.Shape()}; });
}

int nk_pipe_made(nk_pipe* made, const nk_shape* part, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    for (const TopoDS_Shape& s : made->builder.Generated(part->shape)) list->add(s);
    *out = list.release();
  });
}

int nk_pipe_ends(nk_pipe* made, nk_shape** first, nk_shape** last) {
  NK_RECIPE({
    const TopoDS_Shape a = made->builder.FirstShape();
    const TopoDS_Shape b = made->builder.LastShape();
    std::unique_ptr<nk_shape> own(some(a));
    *last = some(b);
    *first = own.release();
  });
}

void nk_pipe_free(nk_pipe* made) { delete made; }

int nk_turned(const nk_shape* shape, const double* origin, const double* axis, double angle, nk_shape** out) {
  NK_RECIPE({
    gp_Trsf turn;
    turn.SetRotation(gp_Ax1(point(origin), direction(axis)), angle);
    *out = new nk_shape{BRepBuilderAPI_Transform(shape->shape, turn, true).Shape()};
  });
}

int nk_revolved(const nk_shape* shape, const double* origin, const double* axis, double angle, nk_shape** out, nk_shape** first, nk_shape** last) {
  NK_RECIPE({
    BRepPrimAPI_MakeRevol made(shape->shape, gp_Ax1(point(origin), direction(axis)), angle, false);
    std::unique_ptr<nk_shape> whole(new nk_shape{made.Shape()});
    std::unique_ptr<nk_shape> start(some(made.FirstShape()));
    *last = some(made.LastShape());
    *first = start.release();
    *out = whole.release();
  });
}

int nk_loft_new(const nk_shape* const* sections, uint32_t count, int solid, int ruled, int* built, nk_loft** out) {
  NK_RECIPE({
    std::unique_ptr<nk_loft> made(new nk_loft{BRepOffsetAPI_ThruSections(solid != 0, ruled != 0, 1e-6)});
    BRepOffsetAPI_ThruSections& b = made->builder;
    for (uint32_t i = 0; i < count; i++) {
      const TopoDS_Shape& s = sections[i]->shape;
      if (s.ShapeType() == TopAbs_VERTEX) b.AddVertex(TopoDS::Vertex(s));
      else b.AddWire(TopoDS::Wire(s));
    }
    nk::step("build");
    b.Build();
    *built = b.IsDone();
    if (*built) *out = made.release();
  });
}

int nk_loft_shape(nk_loft* made, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{made->builder.Shape()}; });
}

int nk_loft_wall(const nk_loft* made, const nk_shape* edge, nk_shape** out) {
  NK_RECIPE({ *out = some(made->builder.GeneratedFace(edge->shape)); });
}

void nk_loft_free(nk_loft* made) { delete made; }

int nk_spline_face(const double* poles, const double* weights, uint32_t rows, uint32_t columns, const double* u_knots, const int* u_repeats, uint32_t u_count, int u_degree, const double* v_knots, const int* v_repeats, uint32_t v_count, int v_degree, nk_shape** out) {
  NK_RECIPE({
    NCollection_Array2<gp_Pnt> net(1, rows, 1, columns);
    NCollection_Array2<double> heavy(1, rows, 1, columns);
    for (uint32_t i = 0; i < rows; i++)
      for (uint32_t j = 0; j < columns; j++) {
        net.SetValue(i + 1, j + 1, point(poles + 3 * (i * columns + j)));
        heavy.SetValue(i + 1, j + 1, weights ? weights[i] : 1);
      }
    const NCollection_Array1<double> uk(*u_knots, 1, u_count);
    const NCollection_Array1<double> vk(*v_knots, 1, v_count);
    const NCollection_Array1<int> um(*u_repeats, 1, u_count);
    const NCollection_Array1<int> vm(*v_repeats, 1, v_count);
    const Handle(Geom_BSplineSurface) surface =
        weights ? new Geom_BSplineSurface(net, heavy, uk, vk, um, vm, u_degree, v_degree, false, false) : new Geom_BSplineSurface(net, uk, vk, um, vm, u_degree, v_degree, false, false);
    BRepBuilderAPI_MakeFace face(surface, 1e-7);
    if (!face.IsDone()) throw nk::NotBuilt{"the kernel made no face on the surface"};
    *out = new nk_shape{face.Face()};
  });
}

int nk_planar_face(const nk_shape* wire, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_MakeFace face(TopoDS::Wire(wire->shape), true);
    if (!face.IsDone()) throw nk::NotBuilt{"the wire does not lie in one plane"};
    *out = new nk_shape{face.Face()};
  });
}

int nk_cylinder(const double* origin, const double* axis, const double* x, double radius, nk_shape** out) {
  NK_RECIPE({
    TopoDS_Face face;
    BRep_Builder().MakeFace(face, new Geom_CylindricalSurface(gp_Ax3(point(origin), direction(axis), direction(x)), radius), Precision::Confusion());
    *out = new nk_shape{face};
  });
}

int nk_wire_on(const nk_shape* face, const double* poles, const double* weights, const uint32_t* pieces, const int* degrees, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    const Handle(Geom_Surface) surface = BRep_Tool::Surface(TopoDS::Face(face->shape));
    BRepBuilderAPI_MakeWire wire;
    for (uint32_t c = 0; c < count; c++) {
      const int spans = pieces[c];
      const int degree = degrees[c];
      const int all = spans * degree + 1;
      NCollection_Array1<gp_Pnt2d> p(1, all);
      NCollection_Array1<double> k(1, spans + 1);
      NCollection_Array1<int> m(1, spans + 1);
      for (int i = 0; i < all; i++) p.SetValue(i + 1, gp_Pnt2d(poles[2 * i], poles[2 * i + 1]));
      for (int i = 0; i <= spans; i++) k.SetValue(i + 1, i), m.SetValue(i + 1, i == 0 || i == spans ? degree + 1 : degree);
      const NCollection_Array1<double> w(*weights, 1, all);
      const bool plain = std::all_of(weights, weights + all, [](double x) { return x == 1; });
      const Handle(Geom2d_BSplineCurve) curve = plain ? new Geom2d_BSplineCurve(p, k, m, degree, false) : new Geom2d_BSplineCurve(p, w, k, m, degree, false);
      wire.Add(BRepBuilderAPI_MakeEdge(curve, surface).Edge());
      poles += 2 * all;
      weights += all;
    }
    if (!wire.IsDone()) throw nk::NotBuilt{"the curves on the surface do not join"};
    const TopoDS_Wire made = wire.Wire();
    nk::step("curves in space");
    BRepLib::BuildCurves3d(made);
    *out = new nk_shape{made};
  });
}

int nk_holed_face_on(const nk_shape* face, const nk_shape* outer, const nk_shape* const* holes, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_MakeFace made(BRep_Tool::Surface(TopoDS::Face(face->shape)), TopoDS::Wire(outer->shape), true);
    for (uint32_t i = 0; i < count; i++) made.Add(TopoDS::Wire(holes[i]->shape));
    if (!made.IsDone()) throw nk::NotBuilt{"the kernel made no face on the surface"};
    *out = new nk_shape{made.Face()};
  });
}

int nk_sewn_shells(const nk_shape* const* shapes, uint32_t count, double tolerance, int* closed, nk_shapes** out) {
  NK_RECIPE({
    BRepBuilderAPI_Sewing sewing(tolerance, true, true, true, false);
    for (uint32_t i = 0; i < count; i++) sewing.Add(shapes[i]->shape);
    nk::step("sew");
    sewing.Perform(nk::indicator()->Start());
    nk::check_stopped();
    auto list = std::make_unique<nk_shapes>();
    for (TopExp_Explorer ex(sewing.SewedShape(), TopAbs_SHELL); ex.More(); ex.Next()) list->add(ex.Current());
    *closed = sewing.NbFreeEdges() == 0;
    *out = list.release();
  });
}

} // extern "C"
