// Surfaces through curves and points. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipes are those of NuoCAD's adapter (src/kernel/replicad.ts), its numbers included. The edge near points is made as
// replicad 1.2.2 makes it (shapeHelpers.ts, makeBSplineApproximation; MIT, Copyright 2023 QuaroTech Sàrl; see
// ATTRIBUTION.md). OCCT works on copies of the edges and faces of a body: it notes curves and tolerances in them.
#include "copies.hxx"
#include "guard.hxx"

#include <BRepAlgoAPI_Section.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakeFilling.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRep_Tool.hxx>
#include <Geom2dAPI_PointsToBSpline.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <GeomAPI_PointsToBSpline.hxx>
#include <GeomAPI_PointsToBSplineSurface.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <NCollection_Array1.hxx>
#include <NCollection_Array2.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pnt2d.hxx>
#include <memory>

struct nk_filling {
  BRepOffsetAPI_MakeFilling builder{3, 15, 2, false, 1e-5, 1e-4, 1e-2, 0.1, 8, 9};
  nk::Copies copies;
  nk::Counted counted{};
};

namespace {

gp_Pnt point(const double* p) { return gp_Pnt(p[0], p[1], p[2]); }

void put(const gp_XYZ& p, double* out) { out[0] = p.X(), out[1] = p.Y(), out[2] = p.Z(); }

Handle(Geom_Surface) surface_of(const nk_shape* face) { return BRep_Tool::Surface(TopoDS::Face(face->shape)); }

/// The surface a face is on, without the face's place.
Handle(Geom_BSplineSurface) spline_of(const TopoDS_Shape& face) {
  TopLoc_Location placed;
  const Handle(Geom_BSplineSurface) found = Handle(Geom_BSplineSurface)::DownCast(BRep_Tool::Surface(TopoDS::Face(face), placed));
  if (found.IsNull()) throw nk::NotBuilt{"the face is on no B-spline surface"};
  return found;
}

} // namespace

extern "C" {

int nk_filling_new(nk_filling** out) {
  NK_RECIPE({ *out = new nk_filling(); });
}

int nk_filling_edge(nk_filling* made, const nk_shape* edge, const nk_shape* support, int bound) {
  NK_RECIPE({
    const TopoDS_Edge e = TopoDS::Edge(made->copies.cloned(edge->shape));
    if (support) made->builder.Add(e, TopoDS::Face(made->copies.cloned(support->shape)), GeomAbs_G1, bound != 0);
    else made->builder.Add(e, GeomAbs_C0, bound != 0);
  });
}

int nk_filling_point(nk_filling* made, const double* at) {
  NK_RECIPE({ made->builder.Add(point(at)); });
}

int nk_filling_shape(nk_filling* made, int* done, nk_shape** out) {
  NK_RECIPE({
    made->builder.Build(nk::indicator()->Start());
    nk::check_stopped();
    *done = made->builder.IsDone();
    if (*done) *out = new nk_shape{made->copies.restored(made->builder.Shape())};
  });
}

NK_FREE(nk_filling)

int nk_planar_loop_face(const nk_shape* const* edges, uint32_t count, int* done, nk_shape** out) {
  NK_RECIPE({
    nk::Copies copies;
    BRepBuilderAPI_MakeWire wire;
    for (uint32_t i = 0; i < count; i++) wire.Add(TopoDS::Edge(copies.cloned(edges[i]->shape)));
    *done = wire.IsDone();
    if (!*done) return;
    BRepBuilderAPI_MakeFace face(wire.Wire(), true);
    *done = face.IsDone();
    if (*done) *out = new nk_shape{copies.restored(face.Face())};
  });
}

int nk_spline_loop_face(const double* poles, uint32_t u, uint32_t v, const double* u_knots, uint32_t u_knot_count, const double* v_knots, uint32_t v_knot_count, int degree, const nk_shape* const* edges, uint32_t count, int* done, nk_shape** out) {
  NK_RECIPE({
    *done = 0;
    NCollection_Array2<gp_Pnt> net(1, u, 1, v);
    for (uint32_t i = 0; i < u; i++)
      for (uint32_t j = 0; j < v; j++) net.SetValue(i + 1, j + 1, point(poles + 3 * (i * v + j)));
    NCollection_Array1<double> uk(1, u_knot_count), vk(1, v_knot_count);
    NCollection_Array1<int> um(1, u_knot_count), vm(1, v_knot_count);
    for (uint32_t i = 0; i < u_knot_count; i++) uk.SetValue(i + 1, u_knots[i]), um.SetValue(i + 1, i == 0 || i + 1 == u_knot_count ? degree + 1 : 1);
    for (uint32_t i = 0; i < v_knot_count; i++) vk.SetValue(i + 1, v_knots[i]), vm.SetValue(i + 1, i == 0 || i + 1 == v_knot_count ? degree + 1 : 1);
    const Handle(Geom_BSplineSurface) surface = new Geom_BSplineSurface(net, uk, vk, um, vm, degree, degree, false, false);
    // Edges of its own: fixing the face sets their tolerance.
    nk::step("join the loop");
    BRepBuilderAPI_MakeWire wire;
    for (uint32_t i = 0; i < count; i++) {
      double first, last;
      const Handle(Geom_Curve) curve = BRep_Tool::Curve(TopoDS::Edge(edges[i]->shape), first, last);
      wire.Add(BRepBuilderAPI_MakeEdge(curve, first, last).Edge());
    }
    if (!wire.IsDone()) return;
    // The loop bounds the inside only one way round, and MakeFace can't tell which: its edges have no parameters on the
    // surface yet. The other way round the checker refuses the face. Both ways are tried here and not by the caller, as the
    // second goes on with the edges that the first has repaired: with fresh ones the face comes out another.
    nk::step("repair the face");
    const TopoDS_Wire round = wire.Wire();
    for (const TopoDS_Wire& w : {round, TopoDS::Wire(round.Reversed())}) {
      BRepBuilderAPI_MakeFace made(surface, w, false);
      if (!made.IsDone()) return;
      ShapeFix_Face fix(made.Face());
      fix.Perform();
      const TopoDS_Face face = fix.Face();
      if (!BRepCheck_Analyzer(face, true).IsValid()) continue;
      *done = 1;
      *out = new nk_shape{face};
      return;
    }
  });
}

int nk_grid_face(const double* points, uint32_t rows, uint32_t columns, nk_shape** out) {
  NK_RECIPE({
    NCollection_Array2<gp_Pnt> grid(1, rows, 1, columns);
    for (uint32_t i = 0; i < rows; i++)
      for (uint32_t j = 0; j < columns; j++) grid.SetValue(i + 1, j + 1, point(points + 3 * (i * columns + j)));
    GeomAPI_PointsToBSplineSurface fit;
    fit.Interpolate(grid, false);
    if (!fit.IsDone()) throw nk::NotBuilt{"OCCT could not fit the extension's surface"};
    BRepBuilderAPI_MakeFace made(fit.Surface(), 1e-7);
    if (!made.IsDone()) throw nk::NotBuilt{"OCCT could not make the extension's face"};
    *out = new nk_shape{made.Face()};
  });
}

int nk_near_edge(const double* points, uint32_t count, double tolerance, nk_shape** out) {
  NK_RECIPE({
    NCollection_Array1<gp_Pnt> line(1, count);
    for (uint32_t i = 0; i < count; i++) line.SetValue(i + 1, point(points + 3 * i));
    GeomAPI_PointsToBSpline fit;
    fit.Init(line, 3, 5, GeomAbs_C2, tolerance);
    if (!fit.IsDone()) throw nk::NotBuilt{"B-spline approximation failed"};
    *out = new nk_shape{BRepBuilderAPI_MakeEdge(fit.Curve()).Edge()};
  });
}

int nk_lofted(const nk_shape* const* sections, uint32_t count, int straight, int* done, nk_shape** out) {
  NK_RECIPE({
    nk::Copies copies;
    BRepOffsetAPI_ThruSections loft(false, straight != 0, 1e-6);
    for (uint32_t i = 0; i < count; i++) {
      const TopoDS_Shape section = copies.cloned(sections[i]->shape);
      if (section.ShapeType() == TopAbs_VERTEX) loft.AddVertex(TopoDS::Vertex(section));
      else if (section.ShapeType() == TopAbs_EDGE) loft.AddWire(BRepBuilderAPI_MakeWire(TopoDS::Edge(section)).Wire());
      else loft.AddWire(TopoDS::Wire(section));
    }
    loft.CheckCompatibility(true);
    loft.Build(nk::indicator()->Start());
    nk::check_stopped();
    *done = loft.IsDone();
    if (*done) *out = new nk_shape{copies.restored(loft.Shape())};
  });
}

int nk_merged(const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({
    nk::OwnSplines own(shape->shape);
    ShapeUpgrade_UnifySameDomain unify(shape->shape, true, true, false);
    unify.Build();
    own.settle(shape->shape);
    own.settle(unify.Shape());
    *out = new nk_shape{unify.Shape()};
  });
}

int nk_crossing(const nk_shape* a, const nk_shape* b, int* done, nk_shape** out) {
  NK_RECIPE({
    nk::Copies copies;
    BRepAlgoAPI_Section section(copies.cloned(a->shape), copies.cloned(b->shape), true);
    *done = section.IsDone();
    if (*done) *out = new nk_shape{section.Shape()};
  });
}

int nk_feet(const nk_shape* face, const double* points, uint32_t count, const double* box, int* found, double* out) {
  NK_RECIPE({
    const Handle(Geom_Surface) surface = surface_of(face);
    for (uint32_t i = 0; i < count; i++, out += 6) {
      const gp_Pnt p = point(points + 3 * i);
      const GeomAPI_ProjectPointOnSurf foot = box ? GeomAPI_ProjectPointOnSurf(p, surface, box[0], box[1], box[2], box[3]) : GeomAPI_ProjectPointOnSurf(p, surface);
      found[i] = foot.NbPoints() > 0;
      if (!found[i]) continue;
      foot.LowerDistanceParameters(out[0], out[1]);
      put(foot.NearestPoint().XYZ(), out + 2);
      out[5] = foot.LowerDistance();
    }
  });
}

int nk_derivatives(const nk_shape* face, double u, double v, double* out) {
  NK_RECIPE({
    gp_Pnt p;
    gp_Vec du, dv, duu, dvv, duv;
    surface_of(face)->D2(u, v, p, du, dv, duu, dvv, duv);
    put(p.XYZ(), out), put(du.XYZ(), out + 3), put(dv.XYZ(), out + 6), put(duu.XYZ(), out + 9), put(dvv.XYZ(), out + 12);
  });
}

int nk_drawn_edge(const nk_shape* face, const double* uv, uint32_t count, int* done, nk_shape** out) {
  NK_RECIPE({
    NCollection_Array1<gp_Pnt2d> line(1, count);
    for (uint32_t i = 0; i < count; i++) line.SetValue(i + 1, gp_Pnt2d(uv[2 * i], uv[2 * i + 1]));
    Geom2dAPI_PointsToBSpline fit;
    fit.Init(line, 3, 8, GeomAbs_C2, 1e-7);
    BRepBuilderAPI_MakeEdge made(fit.Curve(), surface_of(face));
    *done = made.IsDone();
    if (!*done) return;
    const TopoDS_Edge edge = made.Edge();
    BRepLib::BuildCurves3d(edge);
    *out = new nk_shape{edge};
  });
}

int nk_edge_range(const nk_shape* edge, double* out) {
  NK_RECIPE({ BRep_Tool::Range(TopoDS::Edge(edge->shape), out[0], out[1]); });
}

int nk_edge_between(const nk_shape* edge, double from, double to, nk_shape** out) {
  NK_RECIPE({
    double first, last;
    const Handle(Geom_Curve) curve = BRep_Tool::Curve(TopoDS::Edge(edge->shape), first, last);
    *out = new nk_shape{BRepBuilderAPI_MakeEdge(curve, from, to).Edge()};
  });
}

int nk_pole_counts(const nk_shape* face, uint32_t* out) {
  NK_RECIPE({
    const Handle(Geom_BSplineSurface) surface = spline_of(face->shape);
    out[0] = surface->NbUPoles(), out[1] = surface->NbVPoles();
  });
}

int nk_poles(const nk_shape* face, double* out) {
  NK_RECIPE({
    const Handle(Geom_BSplineSurface) surface = spline_of(face->shape);
    for (int j = 1; j <= surface->NbVPoles(); j++)
      for (int i = 1; i <= surface->NbUPoles(); i++, out += 3) put(surface->Pole(i, j).XYZ(), out);
  });
}

int nk_with_poles(const nk_shape* shape, const uint32_t* faces, const uint32_t* pole_counts, uint32_t count, const double* poles, nk_shape** out) {
  NK_RECIPE({
    const TopoDS_Shape copy = BRepBuilderAPI_Copy(shape->shape, true, false).Shape();
    std::vector<TopoDS_Shape> all;
    for (TopExp_Explorer ex(copy, TopAbs_FACE); ex.More(); ex.Next()) all.push_back(ex.Current());
    for (uint32_t k = 0; k < count; k++) {
      const Handle(Geom_BSplineSurface) surface = spline_of(all.at(faces[k]));
      if (pole_counts[k] != static_cast<uint32_t>(surface->NbUPoles() * surface->NbVPoles())) throw nk::NotBuilt{"a face has another number of poles than it is given"};
      for (int j = 1; j <= surface->NbVPoles(); j++)
        for (int i = 1; i <= surface->NbUPoles(); i++, poles += 3)
          if (const gp_Pnt p = point(poles); !p.IsEqual(surface->Pole(i, j), 0)) surface->SetPole(i, j, p);
    }
    nk::step("fit the edges");
    BRepLib::SameParameter(copy, 1e-7, true);
    *out = new nk_shape{copy};
  });
}

} // extern "C"
