// Triangles, written from OCCT's interface alone. SPDX-License-Identifier: MIT OR Apache-2.0
#include "guard.hxx"

#include <BRepAdaptor_Curve.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepLib_ToolTriangulatedShape.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <IMeshTools_Parameters.hxx>
#include <NCollection_IndexedDataMap.hxx>
#include <NCollection_IndexedMap.hxx>
#include <NCollection_List.hxx>
#include <Poly_Polygon3D.hxx>
#include <Poly_PolygonOnTriangulation.hxx>
#include <Poly_Triangulation.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>

struct nk_mesh {
  std::vector<float> points, normals, lines;
  std::vector<uint32_t> triangles, faces, edges;
  nk::Counted counted{};
};

namespace {

template <class T>
const T* told(const std::vector<T>& v, uint32_t* count) {
  *count = static_cast<uint32_t>(v.size());
  return v.data();
}

void put(const gp_XYZ& p, std::vector<float>& to) {
  to.push_back(static_cast<float>(p.X())), to.push_back(static_cast<float>(p.Y())), to.push_back(static_cast<float>(p.Z()));
}

void add_face(const TopoDS_Face& face, nk_mesh& mesh, bool with_normals) {
  const uint32_t start = static_cast<uint32_t>(mesh.triangles.size());
  TopLoc_Location place;
  const Handle(Poly_Triangulation)& t = BRep_Tool::Triangulation(face, place);
  if (!t.IsNull()) {
    const gp_Trsf& move = place.Transformation();
    const bool back = face.Orientation() == TopAbs_REVERSED;
    if (with_normals) BRepLib_ToolTriangulatedShape::ComputeNormals(face, t);
    const uint32_t base = static_cast<uint32_t>(mesh.points.size() / 3) - 1; // OCCT counts nodes from 1
    for (int i = 1; i <= t->NbNodes(); i++) {
      put(t->Node(i).Transformed(move).XYZ(), mesh.points);
      if (!with_normals) continue;
      gp_Dir n = t->Normal(i);
      n.Transform(move);
      put((back ? n.Reversed() : n).XYZ(), mesh.normals);
    }
    for (int i = 1; i <= t->NbTriangles(); i++) {
      int a, b, c;
      t->Triangle(i).Get(a, b, c);
      if (back) std::swap(b, c); // from the corner OCCT starts with, as today's adapter
      for (int n : {a, b, c}) mesh.triangles.push_back(base + n);
    }
  }
  mesh.faces.push_back(start);
  mesh.faces.push_back(static_cast<uint32_t>(mesh.triangles.size()) - start);
}

/// An edge's points as pairs: read off the triangles of a face it bounds, so that lines and faces meet exactly.
/// Not every face the mesher cut into triangles has them for each of its edges (tests/kernel-module/carried.check.ts has a
/// pipe of which five edges lack them on one side), so the next face is asked, then the edge's own polygon and its curve.
void add_edge(const TopoDS_Edge& edge, const NCollection_List<TopoDS_Shape>* faces, const IMeshTools_Parameters& how, nk_mesh& mesh) {
  const uint32_t start = static_cast<uint32_t>(mesh.lines.size() / 3);
  std::vector<gp_Pnt> at;
  TopLoc_Location place;
  if (faces)
    for (NCollection_List<TopoDS_Shape>::Iterator face(*faces); face.More() && at.empty(); face.Next()) {
      const Handle(Poly_Triangulation)& t = BRep_Tool::Triangulation(TopoDS::Face(face.Value()), place);
      if (t.IsNull()) continue;
      const Handle(Poly_PolygonOnTriangulation)& line = BRep_Tool::PolygonOnTriangulation(edge, t, place);
      if (!line.IsNull())
        for (int i = 1; i <= line->NbNodes(); i++) at.push_back(t->Node(line->Node(i)).Transformed(place.Transformation()));
    }
  if (at.empty()) {
    const Handle(Poly_Polygon3D)& line = BRep_Tool::Polygon3D(edge, place);
    if (!line.IsNull())
      for (int i = 1; i <= line->NbNodes(); i++) at.push_back(line->Nodes().Value(i).Transformed(place.Transformation()));
  }
  if (at.empty() && BRep_Tool::IsGeometric(edge) && !BRep_Tool::Degenerated(edge)) {
    const BRepAdaptor_Curve curve(edge);
    const GCPnts_TangentialDeflection points(curve, how.Angle, how.Deflection);
    for (int i = 1; i <= points.NbPoints(); i++) at.push_back(points.Value(i));
  }
  for (size_t i = 1; i < at.size(); i++) put(at[i - 1].XYZ(), mesh.lines), put(at[i].XYZ(), mesh.lines);
  mesh.edges.push_back(start);
  mesh.edges.push_back(static_cast<uint32_t>(mesh.lines.size() / 3) - start);
}

} // namespace

extern "C" {

int nk_mesh_new(const nk_shape* shape, double tolerance, double angle, int what, nk_mesh** out) {
  NK_RECIPE({
    // Meshing leaves its triangles on the faces, and a body does not change once made. The copy shares the geometry.
    nk::step("copy");
    const TopoDS_Shape copy = BRepBuilderAPI_Copy(shape->shape, false, false).Shape();
    nk::step("mesh");
    IMeshTools_Parameters how;
    how.Deflection = tolerance;
    how.Angle = angle;
    how.InParallel = false;
    BRepMesh_IncrementalMesh mesher(copy, how, nk::indicator()->Start());
    nk::check_stopped();
    nk::step("read");
    auto mesh = std::make_unique<nk_mesh>();
    if (what & NK_MESH_REPEATED) {
      for (TopExp_Explorer face(copy, TopAbs_FACE); face.More(); face.Next()) add_face(TopoDS::Face(face.Current()), *mesh, false);
    } else {
      NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> faces;
      TopExp::MapShapes(copy, TopAbs_FACE, faces);
      for (int i = 1; i <= faces.Extent(); i++) add_face(TopoDS::Face(faces(i)), *mesh, true);
    }
    if (what & NK_MESH_LINES) {
      NCollection_IndexedDataMap<TopoDS_Shape, NCollection_List<TopoDS_Shape>, TopTools_ShapeMapHasher> beside;
      TopExp::MapShapesAndAncestors(copy, TopAbs_EDGE, TopAbs_FACE, beside);
      NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> edges;
      TopExp::MapShapes(copy, TopAbs_EDGE, edges);
      for (int i = 1; i <= edges.Extent(); i++) add_edge(TopoDS::Edge(edges(i)), beside.Seek(edges(i)), how, *mesh);
    }
    *out = mesh.release();
  });
}

const float* nk_mesh_points(const nk_mesh* mesh, uint32_t* count) { return told(mesh->points, count); }
const float* nk_mesh_normals(const nk_mesh* mesh, uint32_t* count) { return told(mesh->normals, count); }
const uint32_t* nk_mesh_triangles(const nk_mesh* mesh, uint32_t* count) { return told(mesh->triangles, count); }
const uint32_t* nk_mesh_faces(const nk_mesh* mesh, uint32_t* count) { return told(mesh->faces, count); }
const float* nk_mesh_lines(const nk_mesh* mesh, uint32_t* count) { return told(mesh->lines, count); }
const uint32_t* nk_mesh_edges(const nk_mesh* mesh, uint32_t* count) { return told(mesh->edges, count); }
NK_FREE(nk_mesh)

} // extern "C"
