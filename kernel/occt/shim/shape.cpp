// Shapes, their parts and OCCT's checker. SPDX-License-Identifier: MIT OR Apache-2.0
#include "guard.hxx"

#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRep_Builder.hxx>
#include <NCollection_Map.hxx>
#include <ShapeFix_Solid.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Iterator.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>
#include <new>

namespace {

nk_shape* moved(const nk_shape* shape, const gp_Trsf& move) {
  BRepBuilderAPI_Transform made(shape->shape, move, true, false);
  if (!made.IsDone()) throw nk::NotBuilt{"the kernel could not move the body"};
  return new nk_shape{made.Shape()};
}

} // namespace

extern "C" {

NK_FREE(nk_shape)
nk_shape* nk_shape_clone(const nk_shape* shape) { return new (std::nothrow) nk_shape{shape->shape}; }
int nk_shape_kind(const nk_shape* shape) { return shape->shape.IsNull() ? -1 : shape->shape.ShapeType(); }
int nk_shape_same(const nk_shape* a, const nk_shape* b) { return a->shape.IsSame(b->shape); }
uint32_t nk_shape_hash(const nk_shape* shape) { return static_cast<uint32_t>(std::hash<TopoDS_Shape>{}(shape->shape)); }

uint32_t nk_shapes_count(const nk_shapes* list) { return static_cast<uint32_t>(list->items.size()); }
nk_shape* nk_shapes_take(nk_shapes* list, uint32_t at) { return std::exchange(list->items[at], nullptr); }
NK_FREE(nk_shapes)

int nk_explore(const nk_shape* shape, int kind, int distinct, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    NCollection_Map<TopoDS_Shape, TopTools_ShapeMapHasher> seen;
    for (TopExp_Explorer ex(shape->shape, static_cast<TopAbs_ShapeEnum>(kind)); ex.More(); ex.Next())
      if (!distinct || seen.Add(ex.Current())) list->add(ex.Current());
    *out = list.release();
  });
}

int nk_children(const nk_shape* shape, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    for (TopoDS_Iterator it(shape->shape); it.More(); it.Next()) list->add(it.Value());
    *out = list.release();
  });
}

int nk_transform(const nk_shape* shape, const double* m, nk_shape** out) {
  NK_RECIPE({
    gp_Trsf move;
    move.SetValues(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11]);
    *out = moved(shape, move);
  });
}

int nk_translate(const nk_shape* shape, const double* by, nk_shape** out) {
  NK_RECIPE({
    gp_Trsf move;
    move.SetTranslation(gp_Vec(by[0], by[1], by[2]));
    *out = moved(shape, move);
  });
}

int nk_compound(const nk_shape* const* shapes, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    BRep_Builder builder;
    TopoDS_Compound compound;
    builder.MakeCompound(compound);
    for (uint32_t i = 0; i < count; i++) builder.Add(compound, shapes[i]->shape);
    *out = new nk_shape{compound};
  });
}

int nk_shell(const nk_shape* const* faces, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    BRep_Builder builder;
    TopoDS_Shell shell;
    builder.MakeShell(shell);
    for (uint32_t i = 0; i < count; i++) builder.Add(shell, faces[i]->shape);
    *out = new nk_shape{shell};
  });
}

int nk_solid_of_shell(const nk_shape* shell, nk_shape** out) {
  NK_RECIPE({
    // The repair marks the shell as closed. It gets one of its own with the same faces, as this one may be a body's.
    TopoDS_Shape own = shell->shape.EmptyCopied();
    own.Closed(shell->shape.Closed());
    BRep_Builder builder;
    for (TopoDS_Iterator it(shell->shape, false, false); it.More(); it.Next()) builder.Add(own, it.Value());
    BRepBuilderAPI_MakeSolid solid;
    solid.Add(TopoDS::Shell(own));
    ShapeFix_Solid fix;
    fix.Init(solid.Solid());
    fix.Perform();
    *out = new nk_shape{fix.Solid()};
  });
}

int nk_valid(const nk_shape* shape, int* out) {
  NK_RECIPE({ *out = BRepCheck_Analyzer(shape->shape, true).IsValid(); });
}

int nk_valid_parts(const nk_shape* shape, const nk_shape* const* parts, uint32_t count, int* out) {
  NK_RECIPE({
    BRepCheck_Analyzer check(shape->shape, true);
    for (uint32_t i = 0; i < count; i++) out[i] = check.IsValid(parts[i]->shape);
  });
}

} // extern "C"
