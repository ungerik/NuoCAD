// Reading geometry and measuring. SPDX-License-Identifier: MIT OR Apache-2.0
//
// Which OCCT call reads what follows replicad 1.2.2 (MIT, Copyright 2023 QuaroTech Sàrl; see ATTRIBUTION.md): a point
// of an edge by its share of the parameter's range, a face's centre by the adaptive surface integration, its box by
// BRepBndLib::AddOptimal. Every role and message hangs on the values.
#include "guard.hxx"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Curve2d.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <BndLib_Add2dCurve.hxx>
#include <Bnd_Box2d.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <Geom_BSplineSurface.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Vertex.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Cylinder.hxx>

struct nk_box {
  Bnd_Box box;
  nk::Counted counted{};
};

namespace {

void put(const gp_XYZ& from, double* to) { to[0] = from.X(), to[1] = from.Y(), to[2] = from.Z(); }
gp_Pnt point(const double* p) { return gp_Pnt(p[0], p[1], p[2]); }
TopoDS_Vertex vertex(const double* p) { return BRepBuilderAPI_MakeVertex(point(p)).Vertex(); }

double at_share(double first, double last, double share) { return first + (last - first) * share; }

} // namespace

extern "C" {

int nk_vertex(const double* p, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{vertex(p)}; });
}

int nk_vertex_point(const nk_shape* v, double* out) {
  NK_RECIPE({ put(BRep_Tool::Pnt(TopoDS::Vertex(v->shape)).XYZ(), out); });
}

int nk_edge_curve(const nk_shape* edge, int* kind, int* closed, uint32_t* knots) {
  NK_RECIPE({
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    const GeomAbs_CurveType type = curve.GetType();
    const bool closes = curve.IsClosed();
    *knots = type == GeomAbs_BSplineCurve ? curve.NbKnots() : 0;
    *kind = type, *closed = closes;
  });
}

int nk_edge_points(const nk_shape* edge, const double* at, uint32_t count, double* out) {
  NK_RECIPE({
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    for (uint32_t i = 0; i < count; i++) put(curve.Value(at_share(curve.FirstParameter(), curve.LastParameter(), at[i])).XYZ(), out + 3 * i);
  });
}

int nk_edge_ends(const nk_shape* edge, double* start, double* end) {
  NK_RECIPE({
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    put(curve.Value(curve.FirstParameter()).XYZ(), start);
    put(curve.Value(curve.LastParameter()).XYZ(), end);
  });
}

int nk_edge_tangent(const nk_shape* edge, double at, double* out) {
  NK_RECIPE({
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    gp_Pnt p;
    gp_Vec along;
    curve.D1(at_share(curve.FirstParameter(), curve.LastParameter(), at), p, along);
    put(along.XYZ(), out);
  });
}

int nk_edge_length(const nk_shape* edge, double* out) {
  NK_RECIPE({
    GProp_GProps props;
    BRepGProp::LinearProperties(edge->shape, props, true, false);
    *out = props.Mass();
  });
}

int nk_edge_tolerance(const nk_shape* edge, double* out) {
  NK_RECIPE({ *out = BRep_Tool::Tolerance(TopoDS::Edge(edge->shape)); });
}

int nk_edge_degenerated(const nk_shape* edge, int* out) {
  NK_RECIPE({ *out = BRep_Tool::Degenerated(TopoDS::Edge(edge->shape)); });
}

int nk_edge_on_face(const nk_shape* edge, const nk_shape* face, const double* at, uint32_t count, double* out) {
  NK_RECIPE({
    BRepAdaptor_Curve2d curve(TopoDS::Edge(edge->shape), TopoDS::Face(face->shape));
    const double first = curve.FirstParameter(), last = curve.LastParameter();
    for (uint32_t i = 0; i < count; i++) {
      const gp_Pnt2d p = curve.Value(at_share(first, last, at[i]));
      out[2 * i] = p.X(), out[2 * i + 1] = p.Y();
    }
  });
}

int nk_face_kind(const nk_shape* face, int* out) {
  NK_RECIPE({ *out = BRepAdaptor_Surface(TopoDS::Face(face->shape), false).GetType(); });
}

int nk_face_range(const nk_shape* face, double* out) {
  NK_RECIPE({ BRepTools::UVBounds(TopoDS::Face(face->shape), out[0], out[1], out[2], out[3]); });
}

int nk_face_exact_range(const nk_shape* face, double* out) {
  NK_RECIPE({
    const TopoDS_Face& on = TopoDS::Face(face->shape);
    Bnd_Box2d box;
    for (TopExp_Explorer at(on, TopAbs_EDGE); at.More(); at.Next()) {
      double first = 0, last = 0;
      const Handle(Geom2d_Curve) curve = BRep_Tool::CurveOnSurface(TopoDS::Edge(at.Current()), on, first, last);
      if (!curve.IsNull()) BndLib_Add2dCurve::AddOptimal(curve, first, last, 0, box);
    }
    if (box.IsVoid()) {
      BRepTools::UVBounds(on, out[0], out[1], out[2], out[3]);
      return;
    }
    box.SetGap(0);
    box.Get(out[0], out[2], out[1], out[3]);
  });
}

int nk_surface_range(const nk_shape* face, double* out) {
  NK_RECIPE({
    BRepAdaptor_Surface whole(TopoDS::Face(face->shape), false);
    out[0] = whole.FirstUParameter(), out[1] = whole.LastUParameter(), out[2] = whole.FirstVParameter(), out[3] = whole.LastVParameter();
  });
}

int nk_face_cylinder(const nk_shape* face, double* origin, double* axis, double* x, double* radius, double* along) {
  NK_RECIPE({
    BRepAdaptor_Surface own(TopoDS::Face(face->shape), true);
    const gp_Cylinder c = own.Cylinder();
    put(c.Position().Location().XYZ(), origin);
    put(c.Position().Direction().XYZ(), axis);
    put(c.Position().XDirection().XYZ(), x);
    *radius = c.Radius();
    along[0] = own.FirstVParameter(), along[1] = own.LastVParameter();
  });
}

int nk_face_center(const nk_shape* face, double* out) {
  NK_RECIPE({
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face->shape, props, 1e-7, true);
    put(props.CentreOfMass().XYZ(), out);
  });
}

int nk_face_points(const nk_shape* face, const double* at, uint32_t count, double* out) {
  NK_RECIPE({
    const BRepAdaptor_Surface surface(TopoDS::Face(face->shape), false);
    for (uint32_t i = 0; i < count; i++) put(surface.Value(at[2 * i], at[2 * i + 1]).XYZ(), out + 3 * i);
  });
}

int nk_face_normal(const nk_shape* face, double u, double v, double* at, double* normal) {
  NK_RECIPE({
    gp_Pnt p;
    gp_Vec n;
    BRepGProp_Face(TopoDS::Face(face->shape), false).Normal(u, v, p, n);
    put(p.XYZ(), at), put(n.XYZ(), normal);
  });
}

int nk_face_parameters(const nk_shape* face, const double* p, double* out) {
  NK_RECIPE({
    GeomAPI_ProjectPointOnSurf foot(point(p), BRep_Tool::Surface(TopoDS::Face(face->shape)), Extrema_ExtAlgo_Grad);
    foot.LowerDistanceParameters(out[0], out[1]);
  });
}

int nk_face_spline(const nk_shape* face, nk_spline* out) {
  NK_RECIPE({
    BRepAdaptor_Surface adaptor(TopoDS::Face(face->shape), true);
    TopLoc_Location moved;
    const Handle(Geom_BSplineSurface) own = Handle(Geom_BSplineSurface)::DownCast(BRep_Tool::Surface(TopoDS::Face(face->shape), moved));
    nk_spline s{};
    s.trimmed = own.IsNull();
    s.rational = adaptor.IsURational() || adaptor.IsVRational();
    s.u_degree = adaptor.UDegree(), s.v_degree = adaptor.VDegree();
    s.u_knots = adaptor.NbUKnots(), s.v_knots = adaptor.NbVKnots();
    if (!own.IsNull()) {
      s.periodic = own->IsUPeriodic() || own->IsVPeriodic();
      own->Bounds(s.range[0], s.range[1], s.range[2], s.range[3]);
    }
    *out = s;
  });
}

int nk_face_knots(const nk_shape* face, double* values, int* repeats) {
  NK_RECIPE({
    const Handle(Geom_BSplineSurface) s = BRepAdaptor_Surface(TopoDS::Face(face->shape), true).BSpline();
    int at = 0;
    for (int i = 1; i <= s->NbUKnots(); i++, at++) values[at] = s->UKnot(i), repeats[at] = s->UMultiplicity(i);
    for (int i = 1; i <= s->NbVKnots(); i++, at++) values[at] = s->VKnot(i), repeats[at] = s->VMultiplicity(i);
  });
}

int nk_outer_wire(const nk_shape* face, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepTools::OuterWire(TopoDS::Face(face->shape))}; });
}

int nk_volume(const nk_shape* shape, int method, double accuracy, double* volume, double* center) {
  NK_RECIPE({
    GProp_GProps props;
    if (method == NK_BY_FIXED_ORDER) BRepGProp::VolumeProperties(shape->shape, props, false, false, false);
    else if (method == NK_BY_ADAPTIVE) BRepGProp::VolumeProperties(shape->shape, props, accuracy, false, false);
    else BRepGProp::VolumePropertiesGK(shape->shape, props, accuracy, false, true, method == NK_BY_GAUSS_KRONROD, false, false);
    *volume = props.Mass();
    if (method == NK_BY_GAUSS_KRONROD_VOLUME) center[0] = center[1] = center[2] = 0;
    else put(props.CentreOfMass().XYZ(), center);
  });
}

int nk_area(const nk_shape* shape, double* out) {
  NK_RECIPE({
    GProp_GProps props;
    BRepGProp::SurfaceProperties(shape->shape, props, false, false);
    *out = props.Mass();
  });
}

int nk_area_within(const nk_shape* shape, double accuracy, double* out) {
  NK_RECIPE({
    GProp_GProps props;
    BRepGProp::SurfaceProperties(shape->shape, props, accuracy, false);
    *out = props.Mass();
  });
}

int nk_bounds(const nk_shape* shape, double* low, double* high) {
  NK_RECIPE({
    Bnd_Box box;
    BRepBndLib::AddOptimal(shape->shape, box, false, false);
    const gp_Pnt a = box.CornerMin(), b = box.CornerMax();
    put(a.XYZ(), low), put(b.XYZ(), high);
  });
}

int nk_box_of(const nk_shape* shape, double gap, nk_box** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_box>();
    BRepBndLib::Add(shape->shape, made->box, false);
    made->box.Enlarge(gap);
    *out = made.release();
  });
}
int nk_box_apart(const nk_box* a, const nk_box* b) { return a->box.IsOut(b->box); }
NK_FREE(nk_box)

int nk_distance(const nk_shape* a, const nk_shape* b, int* done, uint32_t* solutions, double* distance, int* inner, double* from, double* to) {
  NK_RECIPE({
    BRepExtrema_DistShapeShape d(a->shape, b->shape);
    *done = d.IsDone();
    *inner = d.InnerSolution();
    *solutions = d.IsDone() ? d.NbSolution() : 0;
    // Of two walls round one axis it can find no nearest points, and its value throws then.
    if (!*solutions) return;
    *distance = d.Value();
    if (from) put(d.PointOnShape1(1).XYZ(), from), put(d.PointOnShape2(1).XYZ(), to);
  });
}

int nk_point_distance(const nk_shape* shape, const double* p, int* done, double* distance) {
  NK_RECIPE({
    BRepExtrema_DistShapeShape d(vertex(p), shape->shape);
    *done = d.IsDone();
    if (*done) *distance = d.Value();
  });
}

int nk_point_inside(const nk_shape* solid, const double* p, int* out) {
  NK_RECIPE({ *out = BRepExtrema_DistShapeShape(vertex(p), solid->shape).InnerSolution(); });
}

int nk_nearest(const nk_shape* shape, const double* p, int* done, double* out) {
  NK_RECIPE({
    BRepExtrema_DistShapeShape d(shape->shape, vertex(p));
    *done = d.IsDone();
    if (*done) put(d.PointOnShape1(1).XYZ(), out);
  });
}

int nk_edge_place(const nk_shape* edge, const double* p, double within, int* on, double* out) {
  NK_RECIPE({
    BRepExtrema_DistShapeShape d(edge->shape, vertex(p));
    *on = d.IsDone() && d.Value() < within;
    if (!*on) return;
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    double t = 0;
    d.ParOnEdgeS1(1, t);
    *out = (t - curve.FirstParameter()) / (curve.LastParameter() - curve.FirstParameter());
  });
}

int nk_nearest_places(const nk_shape* a, const nk_shape* b, uint32_t most, int* done, uint32_t* count, double* out) {
  NK_RECIPE({
    BRepExtrema_DistShapeShape d(a->shape, b->shape);
    *done = d.IsDone();
    *count = d.IsDone() ? d.NbSolution() : 0;
    for (uint32_t i = 0; i < *count && i < most; i++) put(d.PointOnShape1(i + 1).XYZ(), out + 3 * i);
  });
}

} // extern "C"
