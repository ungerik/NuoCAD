// Flat faces made one body, and faces that have triangles alone. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipes are those of NuoCAD's adapter (src/kernel/replicad.ts: facetedSolid, meshShape, triangulatedMesh).
#include "guard.hxx"

#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeFix_Face.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pln.hxx>

extern "C" {

int nk_facet(const double* origin, const double* normal, const nk_shape* outer, const nk_shape* const* holes, uint32_t count, nk_shape** out) {
  NK_RECIPE({
    const gp_Pln plane(gp_Pnt(origin[0], origin[1], origin[2]), gp_Dir(normal[0], normal[1], normal[2]));
    BRepBuilderAPI_MakeFace made(plane, TopoDS::Wire(outer->shape), true);
    for (uint32_t i = 0; i < count; i++) made.Add(TopoDS::Wire(holes[i]->shape));
    if (!made.IsDone()) throw nk::NotBuilt{"a flat face of the mesh did not build"};
    ShapeFix_Face repair(made.Face());
    repair.FixOrientation();
    *out = new nk_shape{repair.Face()};
  });
}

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

int nk_tessellated(const double* points, uint32_t point_count, const uint32_t* triangles, uint32_t triangle_count, int solid, nk_shape** out) {
  NK_RECIPE({
    // As OCCT's reader makes one of a file's TESSELLATED_SOLID or TESSELLATED_SHELL.
    Handle(Poly_Triangulation) mesh = new Poly_Triangulation(static_cast<int>(point_count), static_cast<int>(triangle_count), false);
    for (uint32_t i = 0; i < point_count; i++) mesh->SetNode(i + 1, gp_Pnt(points[3 * i], points[3 * i + 1], points[3 * i + 2]));
    for (uint32_t i = 0; i < triangle_count; i++)
      mesh->SetTriangle(i + 1, Poly_Triangle(triangles[3 * i] + 1, triangles[3 * i + 1] + 1, triangles[3 * i + 2] + 1));
    BRep_Builder builder;
    TopoDS_Face face;
    builder.MakeFace(face);
    builder.UpdateFace(face, mesh);
    TopoDS_Shell shell;
    builder.MakeShell(shell);
    builder.Add(shell, face);
    if (!solid) {
      shell.Closed(BRep_Tool::IsClosed(shell));
      *out = new nk_shape{shell};
      return;
    }
    TopoDS_Solid whole;
    builder.MakeSolid(whole);
    builder.Add(whole, shell);
    *out = new nk_shape{whole};
  });
}

int nk_face_mesh_size(const nk_shape* face, int* has, uint32_t* points, uint32_t* triangles) {
  NK_RECIPE({
    TopLoc_Location place;
    const Handle(Poly_Triangulation) mesh = BRep_Tool::Triangulation(TopoDS::Face(face->shape), place);
    *has = !mesh.IsNull();
    *points = *has ? mesh->NbNodes() : 0;
    *triangles = *has ? mesh->NbTriangles() : 0;
  });
}

int nk_face_mesh(const nk_shape* face, double* points, uint32_t* triangles) {
  NK_RECIPE({
    TopLoc_Location place;
    const Handle(Poly_Triangulation) mesh = BRep_Tool::Triangulation(TopoDS::Face(face->shape), place);
    const gp_Trsf move = place.Transformation();
    for (int i = 1; i <= mesh->NbNodes(); i++) {
      const gp_Pnt p = mesh->Node(i).Transformed(move);
      *points++ = p.X(), *points++ = p.Y(), *points++ = p.Z();
    }
    const bool back = face->shape.Orientation() == TopAbs_REVERSED;
    for (int i = 1; i <= mesh->NbTriangles(); i++) {
      int a, b, c;
      mesh->Triangle(i).Get(a, b, c);
      *triangles++ = a - 1, *triangles++ = (back ? c : b) - 1, *triangles++ = (back ? b : c) - 1;
    }
  });
}

} // extern "C"
