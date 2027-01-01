// Changing a finished body. SPDX-License-Identifier: MIT OR Apache-2.0
//
// OCCT works on copies of a body where it changes what it is given (copies.hxx).
#include "recipes.hxx"

#include <BOPAlgo_MakerVolume.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepBuilderAPI_GTransform.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepOffset.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <Geom_Surface.hxx>
#include <NCollection_List.hxx>
#include <ShapeFix_Shape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <gp_GTrsf.hxx>

struct nk_rooms {
  BOPAlgo_MakerVolume builder;
  // Of the faces, which OCCT works on.
  nk::Copies copies;
  nk::Counted counted{};
};

extern "C" {

int nk_scaled(const nk_shape* shape, const double* about, const double* factors, nk_shape** out) {
  NK_RECIPE({
    if (factors[0] == factors[1] && factors[1] == factors[2]) {
      gp_Trsf size;
      size.SetScale(nk::point(about), factors[0]);
      *out = new nk_shape{BRepBuilderAPI_Transform(shape->shape, size, true).Shape()};
      return;
    }
    gp_GTrsf size;
    for (int k = 0; k < 3; k++) {
      size.SetValue(k + 1, k + 1, factors[k]);
      size.SetValue(k + 1, 4, about[k] * (1 - factors[k]));
    }
    *out = new nk_shape{BRepBuilderAPI_GTransform(shape->shape, size, true).Shape()};
  });
}

int nk_without_faces(const nk_shape* solid, const nk_shape* const* faces, uint32_t count, const nk_shape* const* parts, uint32_t part_count, nk_shape** out, nk_shapes** now, uint32_t* counts) {
  NK_RECIPE({
    nk::Copies copies;
    nk::alerts().clear();
    BRepAlgoAPI_Defeaturing without;
    without.SetShape(copies.cloned(solid->shape));
    for (uint32_t i = 0; i < count; i++) without.AddFaceToRemove(copies.copy(faces[i]->shape));
    without.SetRunParallel(false);
    without.SetToFillHistory(true);
    nk::step("close the gap");
    without.Build(nk::indicator()->Start());
    nk::check_stopped();
    if (!without.IsDone() || without.HasErrors()) throw nk::NotBuilt{"the faces round them do not close the gap"};
    auto list = std::make_unique<nk_shapes>();
    std::unique_ptr<nk_shape> whole(new nk_shape{copies.restored(without.Shape())});
    for (uint32_t i = 0; i < part_count; i++) {
      const size_t before = list->items.size();
      const TopoDS_Shape given = copies.copy(parts[i]->shape);
      if (!without.IsDeleted(given)) {
        for (const TopoDS_Shape& s : without.Modified(given)) list->add(copies.restored(s));
        if (list->items.size() == before) list->add(copies.restored(given));
      }
      counts[i] = list->items.size() - before;
    }
    *now = list.release();
    *out = whole.release();
  });
}

int nk_rooms_new(const nk_shape* const* faces, uint32_t count, nk_rooms** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_rooms>();
    nk::alerts().clear();
    NCollection_List<TopoDS_Shape> walls;
    for (uint32_t i = 0; i < count; i++) walls.Append(made->copies.cloned(faces[i]->shape));
    made->builder.SetArguments(walls);
    made->builder.SetIntersect(true);
    made->builder.SetRunParallel(false);
    nk::step("find the rooms");
    made->builder.Perform(nk::indicator()->Start());
    nk::check_stopped();
    if (made->builder.HasErrors()) throw nk::NotBuilt{"the faces do not cross one another cleanly"};
    *out = made.release();
  });
}

int nk_rooms_shape(nk_rooms* made, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{made->builder.Shape()}; });
}

int nk_rooms_image(nk_rooms* made, const nk_shape* face, nk_shapes** out) {
  NK_RECIPE({
    const TopoDS_Shape given = made->copies.copy(face->shape);
    auto list = std::make_unique<nk_shapes>();
    for (const TopoDS_Shape& s : made->builder.Modified(given)) list->add(s);
    if (list->items.empty() && !made->builder.IsDeleted(given)) list->add(given);
    *out = list.release();
  });
}

NK_FREE(nk_rooms)

int nk_offset_face(const nk_shape* face, double distance, int* done, nk_shape** out) {
  NK_RECIPE({
    const TopoDS_Face given = TopoDS::Face(face->shape);
    double u0, u1, v0, v1;
    BRepTools::UVBounds(given, u0, u1, v0, v1);
    BRepOffset_Status status = BRepOffset_Good;
    const double along = given.Orientation() == TopAbs_REVERSED ? -distance : distance;
    const Handle(Geom_Surface) moved = BRepOffset::Surface(BRep_Tool::Surface(given), along, status);
    *done = status == BRepOffset_Good && !moved.IsNull();
    if (!*done) return;
    BRepBuilderAPI_MakeFace made(moved, u0, u1, v0, v1, 1e-7);
    *done = made.IsDone();
    if (*done) *out = new nk_shape{made.Face().Oriented(given.Orientation())};
  });
}

int nk_fixed(const nk_shape* shape, double precision, double most, nk_shape** out) {
  NK_RECIPE({
    nk::Copies copies;
    ShapeFix_Shape repair(copies.cloned(shape->shape));
    repair.SetPrecision(precision);
    repair.SetMaxTolerance(most);
    repair.Perform(nk::indicator()->Start());
    nk::check_stopped();
    if (repair.Shape().IsNull()) throw nk::NotBuilt{"the repair left nothing"};
    *out = new nk_shape{repair.Shape()};
  });
}

} // extern "C"
