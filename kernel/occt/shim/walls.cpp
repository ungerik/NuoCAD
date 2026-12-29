// Offsets, drafts, and what walls between two skins are made of. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipes are those of NuoCAD's adapter (src/kernel/replicad.ts: draftedFaces, closedOffset, shellWays, offsetShell,
// thickShell, wallBetween, hollowSolid, curvedPlug, plugged, selfCrossError, surfaceDistance, isKinked).
#include "recipes.hxx"

#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_BuilderAlgo.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRep_Tool.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <Precision.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pln.hxx>
#include <gp_Trsf.hxx>

struct nk_offset {
  // OCCT makes the thick solid with a class of its own.
  std::unique_ptr<BRepOffsetAPI_MakeOffsetShape> builder;
  nk::Copies copies;
};

struct nk_working {
  nk::Copies copies;
  TopoDS_Shape shape;
};

struct nk_normals {
  BRepGProp_Face face;
};

extern "C" {

int nk_normals_new(const nk_shape* face, nk_normals** out) {
  NK_RECIPE({ *out = new nk_normals{BRepGProp_Face(TopoDS::Face(face->shape), false)}; });
}

int nk_normals_at(const nk_normals* of, double u, double v, double* point, double* normal) {
  NK_RECIPE({
    gp_Pnt p;
    gp_Vec n;
    of->face.Normal(u, v, p, n);
    for (int i = 0; i < 3; i++) point[i] = p.Coord(i + 1), normal[i] = n.Coord(i + 1);
  });
}

void nk_normals_free(nk_normals* of) { delete of; }

int nk_working_new(const nk_shape* shape, nk_working** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_working>();
    made->shape = made->copies.cloned(shape->shape);
    *out = made.release();
  });
}

int nk_working_shape(const nk_working* of, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{of->shape}; });
}

int nk_working_restored(nk_working* of, const nk_shape* made, nk_shape** out) {
  NK_RECIPE({
    of->copies.changed();
    // Far below any tolerance, and far above what a step rounds.
    *out = new nk_shape{of->copies.restored(made->shape, 1e-10)};
  });
}

void nk_working_free(nk_working* of) { delete of; }

int nk_draft_faces(const nk_shape* shape, const nk_shape* const* faces, const double* pulls, uint32_t count, const double* origin, const double* normal, double angle, const nk_shape* const* parts, uint32_t part_count, nk_shape** out, nk_shapes** now) {
  NK_RECIPE({
    const gp_Pln neutral(nk::point(origin), nk::direction(normal));
    nk::alerts().clear();
    nk::Copies copies;
    const TopoDS_Shape own = copies.cloned(shape->shape);
    BRepOffsetAPI_DraftAngle draft(own);
    nk::step("add faces");
    for (uint32_t i = 0; i < count; i++) {
      draft.Add(TopoDS::Face(copies.copy(faces[i]->shape)), nk::direction(pulls + 3 * i), angle, neutral, true);
      if (!draft.AddDone()) throw nk::NotBuilt{"a face takes no draft"};
    }
    nk::step("build");
    draft.Build(nk::indicator()->Start());
    nk::check_stopped();
    if (!draft.IsDone()) throw nk::NotBuilt{"the draft did not build"};
    auto made = std::make_unique<nk_shape>(nk_shape{copies.restored(draft.ModifiedShape(own))});
    auto list = std::make_unique<nk_shapes>();
    for (uint32_t i = 0; i < part_count; i++) list->add(copies.restored(draft.ModifiedShape(copies.copy(parts[i]->shape))));
    *out = made.release();
    *now = list.release();
  });
}

int nk_offset_new(const nk_shape* shape, double distance, double tolerance, int intersection, int arcs, const nk_shape* const* opened, uint32_t count, nk_offset** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_offset>();
    const GeomAbs_JoinType join = arcs ? GeomAbs_Arc : GeomAbs_Intersection;
    const TopoDS_Shape own = made->copies.cloned(shape->shape);
    nk::alerts().clear();
    nk::step("offset");
    if (count) {
      auto thick = std::make_unique<BRepOffsetAPI_MakeThickSolid>();
      NCollection_List<TopoDS_Shape> list;
      for (uint32_t i = 0; i < count; i++) list.Append(made->copies.copy(opened[i]->shape));
      thick->MakeThickSolidByJoin(own, list, distance, tolerance, BRepOffset_Skin, intersection != 0, false, join, false, nk::indicator()->Start());
      made->builder = std::move(thick);
    } else {
      made->builder = std::make_unique<BRepOffsetAPI_MakeOffsetShape>();
      made->builder->PerformByJoin(own, distance, tolerance, BRepOffset_Skin, intersection != 0, false, join, false, nk::indicator()->Start());
    }
    nk::check_stopped();
    if (!made->builder->IsDone()) throw nk::NotBuilt{"the offset did not build"};
    if (made->builder->Shape().IsNull()) throw nk::NotBuilt{"the offset made nothing"};
    *out = made.release();
  });
}

int nk_offset_shape(nk_offset* made, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{made->copies.restored(made->builder->Shape())}; });
}

int nk_offset_images(nk_offset* made, const nk_shape* part, int kind, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    const TopoDS_Shape own = made->copies.copy(part->shape);
    // The second list takes the place of the first in the builder: each is read before the next is asked for.
    for (const TopoDS_Shape& s : made->builder->Modified(own))
      if (s.ShapeType() == kind) list->add(made->copies.restored(s));
    for (const TopoDS_Shape& s : made->builder->Generated(own))
      if (s.ShapeType() == kind) list->add(made->copies.restored(s));
    *out = list.release();
  });
}

void nk_offset_free(nk_offset* made) { delete made; }

int nk_face_in_plane(const nk_shape* outer, const nk_shape* hole, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_MakeFace face(TopoDS::Wire(outer->shape), true);
    if (!face.IsDone()) throw nk::NotBuilt{"the outline does not lie in one plane"};
    if (hole) {
      face.Add(TopoDS::Wire(hole->shape));
      ShapeFix_Face fix(face.Face());
      fix.FixOrientation();
      *out = new nk_shape{fix.Face()};
    } else {
      *out = new nk_shape{face.Face()};
    }
  });
}

int nk_face_between(const nk_shape* face, const double* range, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_MakeFace made(BRep_Tool::Surface(TopoDS::Face(face->shape)), range[0], range[1], range[2], range[3], Precision::Confusion());
    if (!made.IsDone()) throw nk::NotBuilt{"the kernel made no face on the surface"};
    *out = new nk_shape{made.Face()};
  });
}

int nk_ruled(const nk_shape* a, const nk_shape* b, nk_shape** out) {
  NK_RECIPE({
    BRepOffsetAPI_ThruSections loft(false, true, 1e-6);
    loft.AddWire(BRepBuilderAPI_MakeWire(TopoDS::Edge(a->shape)).Wire());
    loft.AddWire(BRepBuilderAPI_MakeWire(TopoDS::Edge(b->shape)).Wire());
    loft.Build(nk::indicator()->Start());
    nk::check_stopped();
    *out = new nk_shape{loft.Shape()};
  });
}

int nk_sewn(const nk_shape* const* shapes, uint32_t count, double tolerance, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_Sewing sewing(tolerance, true, true, true, false);
    for (uint32_t i = 0; i < count; i++) sewing.Add(shapes[i]->shape);
    sewing.Perform(nk::indicator()->Start());
    nk::check_stopped();
    if (sewing.SewedShape().IsNull()) throw nk::NotBuilt{"the sewing made nothing"};
    *out = new nk_shape{sewing.SewedShape()};
  });
}

int nk_hollow_solid(const nk_shape* outer, const nk_shape* inner, nk_shape** out) {
  NK_RECIPE({
    BRepBuilderAPI_MakeSolid solid;
    solid.Add(TopoDS::Shell(outer->shape));
    solid.Add(TopoDS::Shell(inner->shape.Reversed()));
    *out = new nk_shape{solid.Solid()};
  });
}

int nk_split(const nk_shape* shape, const nk_shape* const* tools, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    nk::Copies copies;
    NCollection_List<TopoDS_Shape> a, t;
    a.Append(copies.of(shape->shape));
    for (uint32_t i = 0; i < count; i++) t.Append(copies.of(tools[i]->shape));
    nk::alerts().clear();
    BRepAlgoAPI_Splitter splitter;
    splitter.SetArguments(a);
    splitter.SetTools(t);
    splitter.SetRunParallel(false);
    splitter.Build(nk::indicator()->Start());
    nk::check_stopped();
    if (!splitter.IsDone()) throw nk::NotBuilt{"the split did not build"};
    *out = new nk_shape{copies.restored(splitter.Shape())};
  });
}

int nk_general_fuse(const nk_shape* const* shapes, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    nk::Copies copies;
    NCollection_List<TopoDS_Shape> list;
    for (uint32_t i = 0; i < count; i++) list.Append(copies.cloned(shapes[i]->shape));
    nk::alerts().clear();
    BRepAlgoAPI_BuilderAlgo fuse;
    fuse.SetArguments(list);
    fuse.SetRunParallel(false);
    fuse.Build(nk::indicator()->Start());
    nk::check_stopped();
    if (!fuse.IsDone()) throw nk::NotBuilt{"the general fuse did not build"};
    *out = new nk_shape{fuse.Shape()};
  });
}

int nk_unified(const nk_shape* shape, const nk_shape* const* keep, uint32_t count, double linear, double angular, nk_shape** out) {
  NK_RECIPE({
    ShapeUpgrade_UnifySameDomain unify(shape->shape, true, true, false);
    unify.SetLinearTolerance(linear);
    unify.SetAngularTolerance(angular);
    for (uint32_t i = 0; i < count; i++) unify.KeepShape(keep[i]->shape);
    unify.Build();
    *out = new nk_shape{unify.Shape()};
  });
}

int nk_surface_distance(const nk_shape* face, const double* p, int* done, double* out) {
  NK_RECIPE({
    TopLoc_Location placed;
    const Handle(Geom_Surface) surface = BRep_Tool::Surface(TopoDS::Face(face->shape), placed);
    GeomAPI_ProjectPointOnSurf foot(nk::point(p).Transformed(placed.Transformation().Inverted()), surface);
    *done = foot.NbPoints() > 0;
    if (*done) *out = foot.LowerDistance();
  });
}

int nk_surface_joints(const nk_shape* face, int* kinked, int* periodic) {
  NK_RECIPE({
    BRepAdaptor_Surface own(TopoDS::Face(face->shape), true);
    *kinked = own.UContinuity() == GeomAbs_C0 || own.VContinuity() == GeomAbs_C0;
    *periodic = own.IsUPeriodic() || own.IsVPeriodic();
  });
}

} // extern "C"
