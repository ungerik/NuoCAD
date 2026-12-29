// Surface bodies: sewing, cutting, and faces on a surface. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipes are those of NuoCAD's adapter (src/kernel/replicad.ts), its numbers included.
#include "copies.hxx"
#include "guard.hxx"

#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRep_Tool.hxx>
#include <Geom_Surface.hxx>
#include <NCollection_List.hxx>
#include <ShapeFix_Face.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pln.hxx>
#include <memory>

struct nk_own {
  nk::Copies copies;
  nk::Counted counted{};
};

struct nk_splitter {
  BRepAlgoAPI_Splitter builder;
  // Of the inputs, which OCCT works on.
  nk::Copies copies;
  nk::Counted counted{};
};

namespace {

gp_Pnt point(const double* p) { return gp_Pnt(p[0], p[1], p[2]); }
gp_Dir direction(const double* d) { return gp_Dir(d[0], d[1], d[2]); }

} // namespace

extern "C" {

int nk_reversed(const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{shape->shape.Reversed()}; });
}

int nk_is_reversed(const nk_shape* shape, int* out) {
  NK_RECIPE({ *out = shape->shape.Orientation() == TopAbs_REVERSED; });
}

int nk_forward(const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{shape->shape.Oriented(TopAbs_FORWARD)}; });
}

int nk_copied(const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepBuilderAPI_Transform(shape->shape, gp_Trsf(), true).Shape()}; });
}

int nk_own_new(const nk_shape* shape, nk_own** out, nk_shape** own) {
  NK_RECIPE({
    auto made = std::make_unique<nk_own>();
    *own = new nk_shape{made->copies.cloned(shape->shape)};
    *out = made.release();
  });
}

int nk_own_restored(nk_own* made, const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({
    made->copies.changed();
    *out = new nk_shape{made->copies.restored(shape->shape)};
  });
}

NK_FREE(nk_own)

int nk_sewn(const nk_shape* const* shapes, uint32_t count, double tolerance, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_Sewing sewing(tolerance, true, true, true, false);
    for (uint32_t i = 0; i < count; i++) sewing.Add(shapes[i]->shape);
    nk::step("sew");
    sewing.Perform(nk::indicator()->Start());
    nk::check_stopped();
    *out = new nk_shape{sewing.SewedShape()};
  });
}

int nk_plane_face(const double* origin, const double* normal, double half, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{BRepBuilderAPI_MakeFace(gp_Pln(point(origin), direction(normal)), -half, half, -half, half).Face()}; });
}

int nk_surface_bounds(const nk_shape* face, double* out, double* periods) {
  NK_RECIPE({
    const Handle(Geom_Surface) surface = BRep_Tool::Surface(TopoDS::Face(face->shape));
    surface->Bounds(out[0], out[1], out[2], out[3]);
    periods[0] = surface->IsUPeriodic() ? surface->UPeriod() : 0;
    periods[1] = surface->IsVPeriodic() ? surface->VPeriod() : 0;
  });
}

int nk_face_within(const nk_shape* face, const nk_shape* outer, const double* box, const nk_shape* const* holes, uint32_t count, int fix, nk_shape** out) {
  NK_RECIPE({
    const Handle(Geom_Surface) surface = BRep_Tool::Surface(TopoDS::Face(face->shape));
    BRepBuilderAPI_MakeFace made = outer ? BRepBuilderAPI_MakeFace(surface, TopoDS::Wire(outer->shape), true) : BRepBuilderAPI_MakeFace(surface, box[0], box[1], box[2], box[3], 1e-7);
    // Without a face there is nothing to add a hole to.
    const auto check = [&] { if (!made.IsDone()) throw nk::NotBuilt{"the kernel made no face on the surface"}; };
    check();
    for (uint32_t i = 0; i < count; i++) made.Add(TopoDS::Wire(holes[i]->shape)), check();
    if (!fix) {
      *out = new nk_shape{made.Face()};
      return;
    }
    nk::step("repair the face");
    ShapeFix_Face repair(made.Face());
    repair.Perform();
    *out = new nk_shape{repair.Face()};
  });
}

int nk_splitter_new(const nk_shape* const* args, uint32_t arg_count, const nk_shape* const* tools, uint32_t tool_count, double fuzzy, nk_splitter** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_splitter>();
    nk::alerts().clear();
    nk::step("copy the inputs");
    NCollection_List<TopoDS_Shape> a, t;
    for (uint32_t i = 0; i < arg_count; i++) a.Append(made->copies.cloned(args[i]->shape));
    for (uint32_t i = 0; i < tool_count; i++) t.Append(made->copies.cloned(tools[i]->shape));
    BRepAlgoAPI_Splitter& b = made->builder;
    b.SetArguments(a);
    b.SetTools(t);
    if (fuzzy > 0) b.SetFuzzyValue(fuzzy);
    nk::step("build");
    b.Build(nk::indicator()->Start());
    nk::check_stopped();
    nk::reported(b, made->copies);
    if (!b.IsDone()) throw nk::NotBuilt{"OCCT reported errors"};
    *out = made.release();
  });
}

int nk_splitter_shape(nk_splitter* made, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{made->copies.restored(made->builder.Shape())}; });
}

int nk_splitter_image(nk_splitter* made, const nk_shape* part, nk_shapes** out) {
  NK_RECIPE({
    const TopoDS_Shape given = made->copies.copy(part->shape);
    auto list = std::make_unique<nk_shapes>();
    for (const TopoDS_Shape& s : made->builder.Modified(given)) list->add(made->copies.restored(s));
    if (list->items.empty()) list->add(made->copies.restored(given));
    *out = list.release();
  });
}

NK_FREE(nk_splitter)

} // extern "C"
