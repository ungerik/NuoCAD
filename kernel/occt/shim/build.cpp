// Building shapes. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipes are those of NuoCAD's adapter (src/kernel/replicad.ts). Lines, arcs, circles, wires, flat faces and prisms
// are made as replicad 1.2.2 makes them (shapeHelpers.ts, addThickness.ts; MIT, Copyright 2023 QuaroTech Sàrl; see
// ATTRIBUTION.md), its sentences for a wire or face that fails included.
#include "copies.hxx"
#include "guard.hxx"

#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepPrimAPI_MakeTorus.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <Message_Report.hxx>
#include <NCollection_Array1.hxx>
#include <NCollection_List.hxx>
#include <Precision.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_AlertWithShape.hxx>
#include <TopoDS_Iterator.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Ax2.hxx>
#include <gp_Circ.hxx>
#include <gp_Pln.hxx>

struct nk_boolean {
  std::unique_ptr<BRepAlgoAPI_BooleanOperation> builder;
  // Of the inputs, which OCCT works on.
  nk::Copies copies;
  nk::Counted counted{};
};
struct nk_fillet {
  std::unique_ptr<BRepFilletAPI_MakeFillet> builder;
  nk::Copies copies;
  nk::Counted counted{};
};

namespace {

gp_Pnt point(const double* p) { return gp_Pnt(p[0], p[1], p[2]); }
gp_Dir direction(const double* d) { return gp_Dir(d[0], d[1], d[2]); }

/// A B-spline curve; `weights` null for a polynomial one.
Handle(Geom_BSplineCurve) spline(const double* poles, const double* weights, uint32_t weight_count, uint32_t count, const double* knots, const int* repeats, uint32_t knot_count, int degree) {
  NCollection_Array1<gp_Pnt> p(1, count);
  NCollection_Array1<double> k(1, knot_count);
  NCollection_Array1<int> m(1, knot_count);
  for (uint32_t i = 0; i < count; i++) p.SetValue(i + 1, point(poles + 3 * i));
  for (uint32_t i = 0; i < knot_count; i++) k.SetValue(i + 1, knots[i]), m.SetValue(i + 1, repeats[i]);
  if (!weights) return new Geom_BSplineCurve(p, k, m, degree, false);
  NCollection_Array1<double> w(1, weight_count);
  for (uint32_t i = 0; i < weight_count; i++) w.SetValue(i + 1, weights[i]);
  return new Geom_BSplineCurve(p, w, k, m, degree, false, false);
}

/// What an algorithm made of `given`, the copy of a face: it is gone, else the faces it became, or itself.
void image(BRepBuilderAPI_MakeShape& builder, nk::Copies& copies, const TopoDS_Shape& given, int* gone, nk_shapes** out) {
  auto list = std::make_unique<nk_shapes>();
  *gone = builder.IsDeleted(given);
  if (!*gone) {
    for (const TopoDS_Shape& s : builder.Modified(given)) list->add(copies.restored(s));
    if (list->items.empty()) list->add(copies.restored(given));
  }
  *out = list.release();
}

/// What an alert names, as parts of the inputs. A pair, as of two faces that cross, comes as a compound made for the alert.
void blamed(const TopoDS_Shape& named, const nk::Copies& copies, std::vector<TopoDS_Shape>& parts) {
  const TopoDS_Shape original = copies.original(named);
  if (named.ShapeType() == TopAbs_COMPOUND && original.IsSame(named))
    for (TopoDS_Iterator it(named); it.More(); it.Next()) blamed(it.Value(), copies, parts);
  else
    parts.push_back(original);
}

const char* word(ChFiDS_ErrorStatus status) {
  switch (status) {
    case ChFiDS_Ok: return "ChFiDS_Ok";
    case ChFiDS_WalkingFailure: return "ChFiDS_WalkingFailure";
    case ChFiDS_StartsolFailure: return "ChFiDS_StartsolFailure";
    case ChFiDS_TwistedSurface: return "ChFiDS_TwistedSurface";
    default: return "ChFiDS_Error";
  }
}

/// Keeps where a round failed: the edges of each contour with its status, and the corners.
void faulty(const nk_fillet& made) noexcept {
  try {
    const BRepFilletAPI_MakeFillet& builder = *made.builder;
    for (int i = 1; i <= builder.NbFaultyContours(); i++) {
      const int contour = builder.FaultyContour(i);
      nk::Alert alert{word(builder.StripeStatus(contour)), {}};
      for (int k = 1; k <= builder.NbEdges(contour); k++) alert.parts.push_back(made.copies.original(builder.Edge(contour, k)));
      nk::alerts().push_back(std::move(alert));
    }
    for (int i = 1; i <= builder.NbFaultyVertices(); i++) nk::alerts().push_back({"faulty corner", {made.copies.original(builder.FaultyVertex(i))}});
  } catch (...) {
    // The failure itself is what is told.
  }
}

} // namespace

void nk::reported(const BRepAlgoAPI_BuilderAlgo& builder, const nk::Copies& copies) {
  for (const Message_Gravity gravity : {Message_Fail, Message_Alarm, Message_Warning})
    for (const Handle(Message_Alert)& given : builder.GetReport()->GetAlerts(gravity)) {
      nk::Alert alert{given->GetMessageKey(), {}};
      if (const Handle(TopoDS_AlertWithShape) named = Handle(TopoDS_AlertWithShape)::DownCast(given); !named.IsNull() && !named->GetShape().IsNull())
        blamed(named->GetShape(), copies, alert.parts);
      nk::alerts().push_back(std::move(alert));
    }
}

extern "C" {

int nk_line(const double* a, const double* b, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepBuilderAPI_MakeEdge(point(a), point(b)).Edge()}; });
}

int nk_arc(const double* a, const double* mid, const double* b, nk_shape** out) {
  NK_RECIPE({
    const Handle(Geom_TrimmedCurve) curve = GC_MakeArcOfCircle(point(a), point(mid), point(b)).Value();
    *out = new nk_shape{BRepBuilderAPI_MakeEdge(curve).Edge()};
  });
}

int nk_circle(const double* center, const double* normal, double radius, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(point(center), direction(normal)), radius)).Edge()}; });
}

int nk_circle_arc(const double* center, const double* normal, const double* x, double radius, double from, double to, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(point(center), direction(normal), direction(x)), radius), from, to).Edge()}; });
}

int nk_spline_edge(const double* poles, const double* weights, uint32_t weight_count, uint32_t count, const double* knots, const int* repeats, uint32_t knot_count, int degree, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepBuilderAPI_MakeEdge(spline(poles, weights, weight_count, count, knots, repeats, knot_count, degree)).Edge()}; });
}

int nk_smooth_spline_edge(const double* poles, const double* weights, uint32_t weight_count, uint32_t count, const double* knots, const int* repeats, uint32_t knot_count, int degree, double within, nk_shape** out) {
  NK_RECIPE({
    const Handle(Geom_BSplineCurve) curve = spline(poles, weights, weight_count, count, knots, repeats, knot_count, degree);
    // Taking away one repeat of a knot keeps the curve, or is refused.
    bool smooth = degree > 1;
    for (uint32_t i = 2; smooth && i < knot_count; i++) smooth = curve->RemoveKnot(i, degree - 1, within);
    if (smooth) *out = new nk_shape{BRepBuilderAPI_MakeEdge(curve).Edge()};
  });
}

int nk_wire(const nk_shape* const* edges, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_MakeWire wire;
    for (uint32_t i = 0; i < count; i++) wire.Add(TopoDS::Edge(edges[i]->shape));
    wire.Build();
    switch (wire.Error()) {
      case BRepBuilderAPI_WireDone: break;
      case BRepBuilderAPI_EmptyWire: throw nk::NotBuilt{"Failed to build the wire, empty wire"};
      case BRepBuilderAPI_NonManifoldWire: throw nk::NotBuilt{"Failed to build the wire, non manifold wire"};
      case BRepBuilderAPI_DisconnectedWire: throw nk::NotBuilt{"Failed to build the wire, disconnected wire"};
      default: throw nk::NotBuilt{"Failed to build the wire, unknown error"};
    }
    *out = new nk_shape{wire.Wire()};
  });
}

int nk_flat_face(const nk_shape* outer, const nk_shape* const* holes, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_MakeFace face(TopoDS::Wire(outer->shape), false);
    for (uint32_t i = 0; i < count; i++) face.Add(TopoDS::Wire(holes[i]->shape));
    if (!face.IsDone()) throw nk::NotBuilt{"Failed to build the face. Your wire might be non planar."};
    *out = new nk_shape{face.Face()};
  });
}

int nk_face_on(const nk_shape* face, const nk_shape* wire, nk_shape** out) {
  NK_RECIPE({
    const Handle(Geom_Surface) surface = BRep_Tool::Surface(TopoDS::Face(face->shape));
    BRepBuilderAPI_MakeFace made = wire ? BRepBuilderAPI_MakeFace(surface, TopoDS::Wire(wire->shape), true) : BRepBuilderAPI_MakeFace(surface, Precision::Confusion());
    if (!made.IsDone()) throw nk::NotBuilt{"the kernel made no face on the surface"};
    *out = new nk_shape{made.Face()};
  });
}

int nk_prism(const nk_shape* face, const double* along, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepPrimAPI_MakePrism(face->shape, gp_Vec(along[0], along[1], along[2]), false, true).Shape()}; });
}

int nk_draft(const nk_shape* prism, const nk_shape* const* walls, uint32_t count, const double* origin, const double* normal, double angle, nk_shape** out) {
  NK_RECIPE({
    const gp_Dir pull = direction(normal);
    const gp_Pln neutral(point(origin), pull);
    BRepOffsetAPI_DraftAngle draft(prism->shape);
    nk::step("add walls");
    for (uint32_t i = 0; i < count; i++) {
      draft.Add(TopoDS::Face(walls[i]->shape), pull, angle, neutral, true);
      if (!draft.AddDone()) throw nk::NotBuilt{"a wall takes no draft"};
    }
    nk::step("build");
    draft.Build();
    if (!draft.IsDone()) throw nk::NotBuilt{"the draft did not build"};
    *out = new nk_shape{draft.ModifiedShape(prism->shape)};
  });
}

int nk_primitive(int what, const double* origin, const double* normal, const double* x, const double* s, nk_shape** out) {
  NK_RECIPE({
    const gp_Ax2 at(point(origin), direction(normal), direction(x));
    TopoDS_Shape made;
    switch (what) {
      case NK_MAKE_BOX: made = BRepPrimAPI_MakeBox(at, s[0], s[1], s[2]).Shape(); break;
      case NK_MAKE_CYLINDER: made = BRepPrimAPI_MakeCylinder(at, s[0], s[1]).Shape(); break;
      case NK_MAKE_SPHERE: made = BRepPrimAPI_MakeSphere(at, s[0]).Shape(); break;
      default: made = BRepPrimAPI_MakeTorus(at, s[0], s[1]).Shape(); break;
    }
    *out = new nk_shape{made};
  });
}

int nk_closed_solid(const nk_shape* const* faces, uint32_t count, double tolerance, int* closed, nk_shape** solid, nk_shapes** now) {
  NK_RECIPE({
    BRepBuilderAPI_Sewing sewing(tolerance, true, true, true, false);
    for (uint32_t i = 0; i < count; i++) sewing.Add(faces[i]->shape);
    nk::step("sew");
    sewing.Perform();
    std::vector<TopoDS_Shell> shells;
    for (TopExp_Explorer ex(sewing.SewedShape(), TopAbs_SHELL); ex.More(); ex.Next()) shells.push_back(TopoDS::Shell(ex.Current()));
    *closed = shells.size() == 1 && sewing.NbFreeEdges() == 0;
    if (!*closed) return;
    nk::step("make the solid");
    TopoDS_Solid made = BRepBuilderAPI_MakeSolid(shells[0]).Solid();
    BRepLib::OrientClosedSolid(made);
    auto list = std::make_unique<nk_shapes>();
    for (uint32_t i = 0; i < count; i++) list->add(sewing.ModifiedSubShape(faces[i]->shape));
    *solid = new nk_shape{made};
    *now = list.release();
  });
}

int nk_boolean_new(int kind, const nk_shape* const* args, uint32_t arg_count, const nk_shape* const* tools, uint32_t tool_count, double fuzzy, int history, nk_boolean** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_boolean>();
    if (kind == NK_FUSE) made->builder = std::make_unique<BRepAlgoAPI_Fuse>();
    else if (kind == NK_CUT) made->builder = std::make_unique<BRepAlgoAPI_Cut>();
    else made->builder = std::make_unique<BRepAlgoAPI_Common>();
    // One without a history answers a question on the way, as why a round failed: it leaves the alerts be unless it fails.
    if (history) nk::alerts().clear();
    nk::step("copy the inputs");
    NCollection_List<TopoDS_Shape> a, t;
    for (uint32_t i = 0; i < arg_count; i++) a.Append(made->copies.of(args[i]->shape));
    for (uint32_t i = 0; i < tool_count; i++) t.Append(made->copies.of(tools[i]->shape));
    BRepAlgoAPI_BooleanOperation& b = *made->builder;
    b.SetArguments(a);
    b.SetTools(t);
    b.SetRunParallel(false);
    b.SetToFillHistory(history != 0);
    if (fuzzy > 0) b.SetFuzzyValue(fuzzy);
    nk::step("build");
    b.Build(nk::indicator()->Start());
    nk::check_stopped();
    if (history || b.HasErrors()) {
      nk::alerts().clear();
      nk::reported(b, made->copies);
    }
    if (b.HasErrors()) throw nk::NotBuilt{"OCCT reported errors"};
    *out = made.release();
  });
}

int nk_boolean_simplify(nk_boolean* made, int faces, double angle) {
  NK_RECIPE({
    made->copies.changed();
    if (!faces) {
      made->builder->SimplifyResult(true, false, angle);
      return;
    }
    nk::OwnSplines own(made->builder->Shape());
    made->builder->SimplifyResult(true, true, angle);
    own.settle(made->builder->Shape());
  });
}

int nk_boolean_drop_internals(nk_boolean* made) {
  NK_RECIPE({
    made->copies.changed();
    // In place: the faces stay the builder's own, so its record still finds them.
    TopoDS_Shape whole = made->builder->Shape();
    BRepTools::RemoveInternals(whole, false);
  });
}

int nk_boolean_shape(nk_boolean* made, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{made->copies.restored(made->builder->Shape())}; });
}

int nk_boolean_image(nk_boolean* made, uint32_t input, const nk_shape* face, int* gone, nk_shapes** out) {
  NK_RECIPE({ image(*made->builder, made->copies, made->copies.copy(input, face->shape), gone, out); });
}

NK_FREE(nk_boolean)

int nk_fillet_new(const nk_shape* shape, const nk_shape* const* edges, uint32_t count, double radius, nk_fillet** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_fillet>();
    nk::alerts().clear();
    nk::step("copy the input");
    const TopoDS_Shape own = made->copies.cloned(shape->shape);
    nk::step("take the edges");
    made->builder = std::make_unique<BRepFilletAPI_MakeFillet>(own, ChFi3d_Rational);
    for (uint32_t i = 0; i < count; i++) made->builder->Add(radius, TopoDS::Edge(made->copies.copy(edges[i]->shape)));
    *out = made.release();
  });
}

int nk_fillet_takes(const nk_fillet* made, const nk_shape* edge, int* out) {
  NK_RECIPE({ *out = made->builder->Contour(TopoDS::Edge(made->copies.copy(edge->shape))) > 0; });
}

int nk_fillet_edges(const nk_fillet* made, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    for (int c = 1; c <= made->builder->NbContours(); c++)
      for (int i = 1; i <= made->builder->NbEdges(c); i++) list->add(made->copies.original(made->builder->Edge(c, i)));
    *out = list.release();
  });
}

int nk_fillet_shape(nk_fillet* made, nk_shape** out) {
  NK_RECIPE({
    try {
      *out = new nk_shape{made->copies.restored(made->builder->Shape())};
    } catch (...) {
      faulty(*made);
      throw;
    }
  });
}

int nk_fillet_image(nk_fillet* made, const nk_shape* face, int* gone, nk_shapes** out) {
  NK_RECIPE({ image(*made->builder, made->copies, made->copies.copy(face->shape), gone, out); });
}

int nk_fillet_made(nk_fillet* made, const nk_shape* part, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    for (const TopoDS_Shape& s : made->builder->Generated(made->copies.copy(part->shape))) list->add(made->copies.restored(s));
    *out = list.release();
  });
}

NK_FREE(nk_fillet)

} // extern "C"
