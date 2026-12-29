// Where a plane cuts a body, and how a body looks from a side. SPDX-License-Identifier: MIT OR Apache-2.0
#include "guard.hxx"

#include <BRepAdaptor_Curve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>

namespace {

void put(const gp_XYZ& from, double* to) { to[0] = from.X(), to[1] = from.Y(), to[2] = from.Z(); }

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

} // extern "C"
