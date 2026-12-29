// Where a plane cuts a body, and how a body looks from a side. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipes are those of NuoCAD's adapter (src/kernel/replicad.ts: section, sectionRegions, silhouette). Which edges make an
// outline, in which order, and the camera they are seen with follow replicad 1.2.2 (makeProjectedEdges.ts,
// ProjectionCamera.ts; MIT, Copyright 2023 QuaroTech Sàrl; see ATTRIBUTION.md).
#include "copies.hxx"
#include "guard.hxx"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepGProp.hxx>
#include <BRepLib.hxx>
#include <GProp_GProps.hxx>
#include <Geom_BSplineCurve.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <NCollection_Map.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Ax2.hxx>
#include <gp_Pln.hxx>

namespace {

void put(const gp_XYZ& from, double* to) { to[0] = from.X(), to[1] = from.Y(), to[2] = from.Z(); }
gp_Pnt point(const double* p) { return gp_Pnt(p[0], p[1], p[2]); }
gp_Dir direction(const double* d) { return gp_Dir(d[0], d[1], d[2]); }

} // namespace

extern "C" {

int nk_edge_spline(const nk_shape* edge, int* degree, double* range, double* knots) {
  NK_RECIPE({
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    const Handle(Geom_BSplineCurve) spline = curve.BSpline();
    for (int i = 1; i <= spline->NbKnots(); i++) knots[i - 1] = spline->Knot(i);
    range[0] = curve.FirstParameter(), range[1] = curve.LastParameter();
    *degree = spline->Degree();
  });
}

int nk_edge_values(const nk_shape* edge, const double* parameters, uint32_t count, double* out) {
  NK_RECIPE({
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    for (uint32_t i = 0; i < count; i++) put(curve.Value(parameters[i]).XYZ(), out + 3 * i);
  });
}

int nk_section(const nk_shape* shape, const double* origin, const double* normal, nk_shape** out) {
  NK_RECIPE({
    nk::alerts().clear();
    nk::step("copy the input");
    nk::Copies copies;
    BRepAlgoAPI_Section section(copies.of(shape->shape), gp_Pln(point(origin), direction(normal)), false);
    nk::step("build");
    section.Build(nk::indicator()->Start());
    nk::check_stopped();
    nk::reported(section, copies);
    *out = new nk_shape{section.Shape()};
  });
}

int nk_plane_face(const double* origin, const double* normal, double reach, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepBuilderAPI_MakeFace(gp_Pln(point(origin), direction(normal)), -reach, reach, -reach, reach).Face()}; });
}

int nk_face_area(const nk_shape* face, double* area, double* center) {
  NK_RECIPE({
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face->shape, props, false, false);
    *area = props.Mass();
    put(props.CentreOfMass().XYZ(), center);
  });
}

int nk_outline(const nk_shape* shape, const double* origin, const double* normal, const double* x, double* y, nk_shapes** out) {
  NK_RECIPE({
    const gp_Ax2 camera(point(origin), direction(normal), direction(x));
    // Where a round face turns away, the algorithm parts the body's edges, and notes it in their corners.
    nk::Copies copies;
    Handle(HLRBRep_Algo) seen = new HLRBRep_Algo();
    seen->Add(copies.cloned(shape->shape), 0);
    seen->Projector(HLRAlgo_Projector(camera));
    nk::step("project");
    seen->Update();
    nk::in_time();
    nk::step("hide");
    seen->Hide();
    nk::in_time();
    nk::step("read the edges");
    HLRBRep_HLRToShape drawn(seen);
    auto list = std::make_unique<nk_shapes>();
    for (const TopoDS_Shape& part : {drawn.VCompound(), drawn.Rg1LineVCompound(), drawn.OutLineVCompound()}) {
      if (part.IsNull()) continue;
      NCollection_Map<TopoDS_Shape, TopTools_ShapeMapHasher> known;
      for (TopExp_Explorer ex(part, TopAbs_EDGE); ex.More(); ex.Next())
        if (known.Add(ex.Current())) list->add(ex.Current());
    }
    // They have a curve on the drawing's plane alone.
    nk::step("lay the edges into space");
    for (const nk_shape* edge : list->items) BRepLib::BuildCurves3d(edge->shape);
    put(camera.YDirection().XYZ(), y);
    *out = list.release();
  });
}

} // extern "C"
