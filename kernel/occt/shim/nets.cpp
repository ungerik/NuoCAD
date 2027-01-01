// A face's surface and borders in a form that bounds can be worked out on. SPDX-License-Identifier: MIT OR Apache-2.0
//
// Nothing here is fitted: a polynomial surface is split at its knots into the Bezier patches that are the same surface with
// the same parameters, and what has no such form is left out.
#include "kept.hxx"
#include "recipes.hxx"

#include <BRep_Tool.hxx>
#include <GeomAdaptor_Surface.hxx>
#include <GeomConvert.hxx>
#include <GeomConvert_BSplineCurveToBezierCurve.hxx>
#include <GeomConvert_BSplineSurfaceToBezierSurface.hxx>
#include <Geom2dConvert.hxx>
#include <Geom2dConvert_BSplineCurveToBezierCurve.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_BezierCurve.hxx>
#include <Geom2d_Circle.hxx>
#include <Geom2d_Ellipse.hxx>
#include <Geom2d_Line.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_BezierSurface.hxx>
#include <Geom_OffsetSurface.hxx>
#include <Geom_RectangularTrimmedSurface.hxx>
#include <Geom_SurfaceOfLinearExtrusion.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <NCollection_Array1.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Circ2d.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Elips2d.hxx>
#include <gp_Pln.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>
#include <vector>

namespace {

/// Numbers one after another, as nk.h says of nk_face_net.
class Told {
public:
  std::vector<double> all;
  void put(double x) { all.push_back(x); }
  void put(const gp_XYZ& p) { put(p.X()), put(p.Y()), put(p.Z()); }
  void put(const gp_XY& p) { put(p.X()), put(p.Y()); }
  /// A place for a count that is known later.
  size_t later() { return put(0.0), all.size() - 1; }
};

Handle(Geom_Surface) untrimmed(Handle(Geom_Surface) s) {
  while (const auto cut = Handle(Geom_RectangularTrimmedSurface)::DownCast(s)) s = cut->BasisSurface();
  return s;
}

/// A patch of the surface between the parameters, where it is that surface: its points along v, and along u.
bool patch(Told& out, const Handle(Geom_Surface)& whole, const Handle(Geom_BezierSurface)& b, double u0, double u1, double v0, double v1, double shift_u, double shift_v) {
  for (int i = 0; i <= 2; i++) {
    for (int j = 0; j <= 2; j++) {
      const gp_Pnt want = whole->Value(u0 + (u1 - u0) * i / 2, v0 + (v1 - v0) * j / 2);
      if (b->Value(i / 2.0, j / 2.0).Distance(want) > 1e-9 * (1 + want.XYZ().Modulus())) return false;
    }
  }
  const bool rational = b->IsURational() || b->IsVRational();
  out.put(u0 + shift_u), out.put(u1 + shift_u), out.put(v0 + shift_v), out.put(v1 + shift_v);
  out.put(b->UDegree()), out.put(b->VDegree()), out.put(rational);
  for (int i = 1; i <= b->NbUPoles(); i++)
    for (int j = 1; j <= b->NbVPoles(); j++) out.put(b->Pole(i, j).XYZ()), out.put(rational ? b->Weight(i, j) : 1);
  return true;
}

/// Every patch of a spline that the face's range overlaps, on a surface that closes also a period on.
bool spline_patches(Told& out, double& count, const Handle(Geom_BSplineSurface)& s, const double* range) {
  const Handle(Geom_BSplineSurface) open = Handle(Geom_BSplineSurface)::DownCast(s->Copy());
  const double period_u = s->IsUPeriodic() ? s->UPeriod() : 0, period_v = s->IsVPeriodic() ? s->VPeriod() : 0;
  if (period_u > 0) open->SetUNotPeriodic();
  if (period_v > 0) open->SetVNotPeriodic();
  GeomConvert_BSplineSurfaceToBezierSurface split(open);
  NCollection_Array1<double> us(1, split.NbUPatches() + 1), vs(1, split.NbVPatches() + 1);
  split.UKnots(us), split.VKnots(vs);
  for (int a = period_u > 0 ? -1 : 0; a <= (period_u > 0 ? 1 : 0); a++) {
    for (int b = period_v > 0 ? -1 : 0; b <= (period_v > 0 ? 1 : 0); b++) {
      const double du = a * period_u, dv = b * period_v;
      for (int i = 1; i <= split.NbUPatches(); i++) {
        if (us(i + 1) + du <= range[0] || us(i) + du >= range[1]) continue;
        for (int j = 1; j <= split.NbVPatches(); j++) {
          if (vs(j + 1) + dv <= range[2] || vs(j) + dv >= range[3]) continue;
          nk::in_time();
          if (!patch(out, s, split.Patch(i, j), us(i), us(i + 1), vs(j), vs(j + 1), du, dv)) return false;
          count++;
        }
      }
    }
  }
  return true;
}

/// A curve swept straight: each Bezier piece of it with a row of points at either end of the face's range.
bool swept_patches(Told& out, double& count, const Handle(Geom_SurfaceOfLinearExtrusion)& s, const double* range) {
  Handle(Geom_Curve) curve = s->BasisCurve();
  while (const auto cut = Handle(Geom_TrimmedCurve)::DownCast(curve)) curve = cut->BasisCurve();
  Handle(Geom_BSplineCurve) spline = Handle(Geom_BSplineCurve)::DownCast(curve);
  if (spline.IsNull() && !Handle(Geom_BezierCurve)::DownCast(curve).IsNull()) spline = GeomConvert::CurveToBSplineCurve(curve);
  if (spline.IsNull() || !(range[3] > range[2])) return false;
  spline = Handle(Geom_BSplineCurve)::DownCast(spline->Copy());
  const double period = spline->IsPeriodic() ? spline->Period() : 0;
  if (period > 0) spline->SetNotPeriodic();
  GeomConvert_BSplineCurveToBezierCurve split(spline);
  NCollection_Array1<double> ts(1, split.NbArcs() + 1);
  split.Knots(ts);
  const gp_XYZ way = s->Direction().XYZ();
  for (int a = period > 0 ? -1 : 0; a <= (period > 0 ? 1 : 0); a++) {
    for (int i = 1; i <= split.NbArcs(); i++) {
      if (ts(i + 1) + a * period <= range[0] || ts(i) + a * period >= range[1]) continue;
      const Handle(Geom_BezierCurve) arc = split.Arc(i);
      NCollection_Array2<gp_Pnt> poles(1, arc->NbPoles(), 1, 2);
      NCollection_Array2<double> weights(1, arc->NbPoles(), 1, 2);
      for (int k = 1; k <= arc->NbPoles(); k++)
        for (int e = 0; e < 2; e++) poles(k, e + 1) = gp_Pnt(arc->Pole(k).XYZ() + way * range[2 + e]), weights(k, e + 1) = arc->Weight(k);
      const Handle(Geom_BezierSurface) made = arc->IsRational() ? new Geom_BezierSurface(poles, weights) : new Geom_BezierSurface(poles);
      if (!patch(out, s, made, ts(i), ts(i + 1), range[2], range[3], a * period, 0)) return false;
      count++;
    }
  }
  return true;
}

/// The curve an edge is in a face's parameters, in pieces that each say which share of the edge they are.
void border(Told& out, const TopoDS_Edge& edge, const TopoDS_Face& face) {
  const size_t pieces = out.later();
  double first = 0, last = 0;
  Handle(Geom2d_Curve) curve = BRep_Tool::CurveOnSurface(edge, face, first, last);
  if (curve.IsNull() || !(last > first) || !BRep_Tool::SameParameter(edge) || !BRep_Tool::SameRange(edge)) return;
  while (const auto cut = Handle(Geom2d_TrimmedCurve)::DownCast(curve)) curve = cut->BasisCurve();
  const auto line = [&](const gp_Pnt2d& a, const gp_Pnt2d& b) { out.put(0), out.put(0), out.put(1), out.put(2), out.put(a.XY()), out.put(1), out.put(b.XY()), out.put(1); };
  const auto round = [&](const gp_Ax22d& at, double x, double y) {
    out.put(1), out.put(0), out.put(1);
    out.put(at.Location().XY()), out.put(at.XDirection().XY() * x), out.put(at.YDirection().XY() * y), out.put(first), out.put(last);
  };
  if (!Handle(Geom2d_Line)::DownCast(curve).IsNull()) {
    line(curve->Value(first), curve->Value(last));
  } else if (const auto circle = Handle(Geom2d_Circle)::DownCast(curve)) {
    round(circle->Position(), circle->Radius(), circle->Radius());
  } else if (const auto ellipse = Handle(Geom2d_Ellipse)::DownCast(curve)) {
    round(ellipse->Position(), ellipse->MajorRadius(), ellipse->MinorRadius());
  } else if (!Handle(Geom2d_BSplineCurve)::DownCast(curve).IsNull() || !Handle(Geom2d_BezierCurve)::DownCast(curve).IsNull()) {
    const Handle(Geom2d_BSplineCurve) part = Geom2dConvert::CurveToBSplineCurve(new Geom2d_TrimmedCurve(curve, first, last));
    if (part->IsPeriodic()) part->SetNotPeriodic();
    Geom2dConvert_BSplineCurveToBezierCurve split(part);
    NCollection_Array1<double> ts(1, split.NbArcs() + 1);
    split.Knots(ts);
    const double from = ts(1), over = ts(ts.Upper()) - from;
    for (int i = 1; i <= split.NbArcs(); i++) {
      const Handle(Geom2d_BezierCurve) arc = split.Arc(i);
      out.put(0), out.put((ts(i) - from) / over), out.put((ts(i + 1) - from) / over), out.put(arc->NbPoles());
      for (int k = 1; k <= arc->NbPoles(); k++) out.put(arc->Pole(k).XY()), out.put(arc->Weight(k));
    }
    out.all[pieces] = split.NbArcs();
    return;
  } else {
    return;
  }
  out.all[pieces] = 1;
}

} // namespace

extern "C" {

int nk_face_net(const nk_shape* given, const double* range, nk_bytes** out) {
  NK_RECIPE({
    const TopoDS_Face& face = TopoDS::Face(given->shape);
    Told told;
    Handle(Geom_Surface) surface = untrimmed(BRep_Tool::Surface(face));
    double away = 0;
    const Handle(Geom_OffsetSurface) offset = Handle(Geom_OffsetSurface)::DownCast(surface);
    if (!offset.IsNull()) surface = untrimmed(offset->BasisSurface()), away = offset->Offset();
    const GeomAbs_SurfaceType type = GeomAdaptor_Surface(surface).GetType();
    told.put(type), told.put(!offset.IsNull()), told.put(away);
    gp_Ax3 at;
    double sizes[2] = {0, 0};
    const bool round = type <= GeomAbs_Torus;
    const GeomAdaptor_Surface form(surface);
    switch (type) {
    case GeomAbs_Plane: at = form.Plane().Position(); break;
    case GeomAbs_Cylinder: at = form.Cylinder().Position(), sizes[0] = form.Cylinder().Radius(); break;
    case GeomAbs_Cone: at = form.Cone().Position(), sizes[0] = form.Cone().RefRadius(), sizes[1] = form.Cone().SemiAngle(); break;
    case GeomAbs_Sphere: at = form.Sphere().Position(), sizes[0] = form.Sphere().Radius(); break;
    case GeomAbs_Torus: at = form.Torus().Position(), sizes[0] = form.Torus().MajorRadius(), sizes[1] = form.Torus().MinorRadius(); break;
    default: break;
    }
    told.put(round), told.put(at.Location().XYZ()), told.put(at.XDirection().XYZ()), told.put(at.YDirection().XYZ()), told.put(at.Direction().XYZ());
    told.put(sizes[0]), told.put(sizes[1]);
    const size_t patches = told.later(), before = told.all.size();
    double count = 0;
    nk::step("split the surface");
    bool whole = true;
    if (const auto spline = Handle(Geom_BSplineSurface)::DownCast(surface)) whole = spline_patches(told, count, spline, range);
    else if (const auto one = Handle(Geom_BezierSurface)::DownCast(surface)) whole = patch(told, surface, one, 0, 1, 0, 1, 0, 0), count = 1;
    else if (const auto swept = Handle(Geom_SurfaceOfLinearExtrusion)::DownCast(surface)) whole = swept_patches(told, count, swept, range);
    if (!whole) told.all.resize(before), count = 0;
    told.all[patches] = count;
    nk::step("split the borders");
    const size_t borders = told.later();
    for (TopExp_Explorer e(face, TopAbs_EDGE); e.More(); e.Next(), told.all[borders]++) {
      nk::in_time();
      border(told, TopoDS::Edge(e.Current()), face);
    }
    *out = new nk_bytes{std::string(reinterpret_cast<const char*>(told.all.data()), told.all.size() * sizeof(double))};
  });
}

} // extern "C"
