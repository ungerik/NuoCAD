// Copies of shapes for an algorithm that changes what it is given. SPDX-License-Identifier: MIT OR Apache-2.0
#include "copies.hxx"

#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRep_Builder.hxx>
#include <BRep_CurveOn2Surfaces.hxx>
#include <BRep_GCurve.hxx>
#include <BRep_PointRepresentation.hxx>
#include <BRep_TEdge.hxx>
#include <BRep_TFace.hxx>
#include <BRep_TVertex.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Iterator.hxx>
#include <cmath>
#include <vector>

namespace nk {
namespace {

using Part = Handle(TopoDS_TShape);
using Curve = Handle(BRep_CurveRepresentation);

TopoDS_Shape shape_of(const Part& part) {
  TopoDS_Shape bare;
  bare.TShape(part);
  return bare;
}

std::vector<TopoDS_Shape> children(const Part& part) {
  std::vector<TopoDS_Shape> list;
  for (TopoDS_Iterator it(shape_of(part), false, false); it.More(); it.Next()) list.push_back(it.Value());
  return list;
}

/// A part like `from` with other parts under it.
Part like(const Part& from, const std::vector<TopoDS_Shape>& under) {
  const Part to = from->EmptyCopy();
  TopoDS_Shape bare = shape_of(to);
  BRep_Builder builder;
  for (const TopoDS_Shape& s : under) builder.Add(bare, s);
  // What an empty copy leaves out.
  if (const Handle(BRep_TVertex) vertex = Handle(BRep_TVertex)::DownCast(from); !vertex.IsNull())
    for (const Handle(BRep_PointRepresentation)& p : vertex->Points()) Handle(BRep_TVertex)::DownCast(to)->ChangePoints().Append(p);
  if (const Handle(BRep_TFace) face = Handle(BRep_TFace)::DownCast(from); !face.IsNull())
    Handle(BRep_TFace)::DownCast(to)->NaturalRestriction(face->NaturalRestriction());
  to->Modified(from->Modified());
  to->Checked(from->Checked());
  to->Orientable(from->Orientable());
  to->Closed(from->Closed());
  to->Infinite(from->Infinite());
  to->Convex(from->Convex());
  return to;
}

/// The curves of an edge without its triangles' lines, which a copy does not take along.
std::vector<Curve> curves(const Handle(BRep_TEdge)& edge) {
  std::vector<Curve> list;
  for (const Curve& c : edge->Curves())
    if (c->IsKind(STANDARD_TYPE(BRep_GCurve)) || c->IsKind(STANDARD_TYPE(BRep_CurveOn2Surfaces))) list.push_back(c);
  return list;
}

bool same(const Curve& a, const Curve& b) {
  if (a->DynamicType() != b->DynamicType() || a->Location() != b->Location()) return false;
  if (const Handle(BRep_GCurve) x = Handle(BRep_GCurve)::DownCast(a); !x.IsNull()) {
    const Handle(BRep_GCurve) y = Handle(BRep_GCurve)::DownCast(b);
    if (x->First() != y->First() || x->Last() != y->Last()) return false;
  }
  if (a->IsCurve3D()) return a->Curve3D() == b->Curve3D();
  if (a->IsCurveOnSurface() && (a->PCurve() != b->PCurve() || a->Surface() != b->Surface())) return false;
  if (a->IsCurveOnClosedSurface() && a->PCurve2() != b->PCurve2()) return false;
  if (a->IsRegularity()) return a->Surface() == b->Surface() && a->Surface2() == b->Surface2() && a->Location2() == b->Location2() && a->Continuity() == b->Continuity();
  return true;
}

/// Whether two parts are alike, but for the parts under them. Tolerances and corners may be off by `slack`.
bool alike(const Part& a, const Part& b, double slack) {
  const auto near = [&](double x, double y) { return std::abs(x - y) <= slack; };
  if (a->ShapeType() != b->ShapeType() || a->Closed() != b->Closed() || a->Orientable() != b->Orientable() || a->Infinite() != b->Infinite() || a->Convex() != b->Convex()) return false;
  if (const Handle(BRep_TVertex) x = Handle(BRep_TVertex)::DownCast(a); !x.IsNull()) {
    const Handle(BRep_TVertex) y = Handle(BRep_TVertex)::DownCast(b);
    return near(x->Tolerance(), y->Tolerance()) && x->Pnt().IsEqual(y->Pnt(), slack) && x->Points().Extent() == y->Points().Extent();
  }
  if (const Handle(BRep_TFace) x = Handle(BRep_TFace)::DownCast(a); !x.IsNull()) {
    const Handle(BRep_TFace) y = Handle(BRep_TFace)::DownCast(b);
    return near(x->Tolerance(), y->Tolerance()) && x->Surface() == y->Surface() && x->Location() == y->Location() && x->NaturalRestriction() == y->NaturalRestriction();
  }
  if (const Handle(BRep_TEdge) x = Handle(BRep_TEdge)::DownCast(a); !x.IsNull()) {
    const Handle(BRep_TEdge) y = Handle(BRep_TEdge)::DownCast(b);
    if (!near(x->Tolerance(), y->Tolerance()) || x->SameParameter() != y->SameParameter() || x->SameRange() != y->SameRange() || x->Degenerated() != y->Degenerated()) return false;
    const std::vector<Curve> xs = curves(x), ys = curves(y);
    if (xs.size() != ys.size()) return false;
    for (size_t i = 0; i < xs.size(); i++)
      if (!same(xs[i], ys[i])) return false;
  }
  return true;
}

bool has_ring_or_ball(const TopoDS_Shape& shape) {
  for (TopExp_Explorer ex(shape, TopAbs_FACE); ex.More(); ex.Next()) {
    const GeomAbs_SurfaceType type = BRepAdaptor_Surface(TopoDS::Face(ex.Current()), false).GetType();
    if (type == GeomAbs_Torus || type == GeomAbs_Sphere) return true;
  }
  return false;
}

} // namespace

TopoDS_Shape unused(const TopoDS_Shape& shape) {
  TopoDS_Shape out = shape;
  out.TShape(like(shape.TShape(), children(shape.TShape())));
  return out;
}

TopoDS_Shape Copies::of(const TopoDS_Shape& whole) {
  for (size_t i = 0; i < inputs.size(); i++) {
    if (!inputs[i].whole.IsEqual(whole)) continue;
    const Input known = inputs[i];
    inputs.push_back(known);
    return known.copy;
  }
  Input input{whole, {}, {}, {}};
  if (!has_ring_or_ball(whole)) {
    input.copy = cloned(whole);
  } else {
    // Merging the faces of a boolean changes the surface of a ring or a ball itself now and then.
    input.copy = BRepBuilderAPI_Transform(whole, gp_Trsf(), true, false).Shape();
    for (const TopAbs_ShapeEnum kind : {TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX}) {
      TopExp_Explorer from(whole, kind), to(input.copy, kind);
      for (; from.More() && to.More(); from.Next(), to.Next()) {
        input.apart.Bind(from.Current(), to.Current());
        input.apart_original.Bind(to.Current(), from.Current());
      }
    }
  }
  inputs.push_back(input);
  return input.copy;
}

TopoDS_Shape Copies::original(const TopoDS_Shape& part) const {
  TopoDS_Shape out = part;
  if (const Part* known = original_of.Seek(part.TShape())) {
    out.TShape(*known);
    return out;
  }
  for (const Input& input : inputs)
    if (const TopoDS_Shape* known = input.apart_original.Seek(part)) return known->Oriented(part.Orientation());
  return out;
}

TopoDS_Shape Copies::copy(size_t input, const TopoDS_Shape& face) const {
  const TopoDS_Shape* found = inputs.at(input).apart.Seek(face);
  return found ? found->Oriented(face.Orientation()) : copy(face);
}

TopoDS_Shape Copies::copy(const TopoDS_Shape& part) const {
  TopoDS_Shape out = part;
  out.TShape(copy_of.Find(part.TShape()));
  return out;
}

TopoDS_Shape Copies::cloned(const TopoDS_Shape& shape) {
  const Part& from = shape.TShape();
  TopoDS_Shape out = shape;
  if (const Part* known = copy_of.Seek(from)) {
    out.TShape(*known);
    return out;
  }
  std::vector<TopoDS_Shape> under = children(from);
  for (TopoDS_Shape& s : under) s = cloned(s);
  const Part to = like(from, under);
  copy_of.Bind(from, to);
  original_of.Bind(to, from);
  out.TShape(to);
  return out;
}

TopoDS_Shape Copies::restored(const TopoDS_Shape& shape, double slack) {
  const Part now = shape.TShape();
  TopoDS_Shape out = shape;
  if (const Part* known = back.Seek(now)) {
    out.TShape(*known);
    return out;
  }
  const std::vector<TopoDS_Shape> before = children(now);
  std::vector<TopoDS_Shape> under;
  bool moved = false;
  for (const TopoDS_Shape& s : before) {
    under.push_back(restored(s, slack));
    moved = moved || under.back().TShape() != s.TShape();
  }
  Part answer = now;
  const Part* original = original_of.Seek(now);
  if (original && alike(now, *original, slack) && [&] {
        const std::vector<TopoDS_Shape> own = children(*original);
        if (own.size() != under.size()) return false;
        for (size_t i = 0; i < own.size(); i++)
          if (!own[i].IsEqual(under[i])) return false;
        return true;
      }())
    answer = *original;
  else if (moved)
    answer = like(now, under);
  back.Bind(now, answer);
  out.TShape(answer);
  return out;
}

} // namespace nk
