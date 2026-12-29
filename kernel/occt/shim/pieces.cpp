// What single questions about a body need. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipes are those of NuoCAD's adapter (src/kernel/replicad.ts: piecesOf, edgeTopologyOf, descriptorOf, distance).
#include "guard.hxx"

#include <BRepAdaptor_Surface.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRep_Tool.hxx>
#include <GeomConvert.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Sphere.hxx>

namespace {

void put(const gp_XYZ& from, double* to) { to[0] = from.X(), to[1] = from.Y(), to[2] = from.Z(); }

} // namespace

extern "C" {

int nk_edge_beziers(const nk_shape* edge, uint32_t* pieces, uint32_t* degree, int* rational, double* poles, double* weights) {
  NK_RECIPE({
    double first = 0, last = 0;
    const Handle(Geom_Curve) curve = BRep_Tool::Curve(TopoDS::Edge(edge->shape), first, last);
    const Handle(Geom_BSplineCurve) s = GeomConvert::CurveToBSplineCurve(new Geom_TrimmedCurve(curve, first, last));
    if (s->IsPeriodic()) s->SetNotPeriodic();
    // Every knot inside as often as the degree: each span's poles are then a Bezier piece's own points.
    s->IncreaseMultiplicity(1, s->NbKnots(), s->Degree());
    *pieces = s->NbKnots() - 1, *degree = s->Degree(), *rational = s->IsRational();
    if (!poles) return;
    for (uint32_t k = 0; k < *pieces; k++)
      for (uint32_t i = 0; i <= *degree; i++, poles += 3, weights++) {
        const int at = int(k * *degree + i + 1);
        put(s->Pole(at).XYZ(), poles);
        *weights = s->Weight(at);
      }
  });
}

int nk_is_forward(const nk_shape* shape, int* out) {
  NK_RECIPE({ *out = shape->shape.Orientation() == TopAbs_FORWARD; });
}

int nk_sphere_radius(const nk_shape* face, double* out) {
  NK_RECIPE({ *out = BRepAdaptor_Surface(TopoDS::Face(face->shape), true).Sphere().Radius(); });
}

int nk_nearest_pair(const nk_shape* a, const nk_shape* b, int* done, uint32_t* solutions, double* distance, int* inner, double* from, double* to) {
  NK_RECIPE({
    BRepExtrema_DistShapeShape d(a->shape, b->shape);
    *done = d.IsDone();
    *inner = d.InnerSolution();
    *solutions = d.IsDone() ? d.NbSolution() : 0;
    if (!*solutions) return;
    *distance = d.Value();
    put(d.PointOnShape1(1).XYZ(), from), put(d.PointOnShape2(1).XYZ(), to);
  });
}

} // extern "C"
