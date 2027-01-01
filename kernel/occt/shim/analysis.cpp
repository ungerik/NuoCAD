// Exact measuring of edges and faces. SPDX-License-Identifier: MIT OR Apache-2.0
#include "recipes.hxx"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepOffsetAPI_NormalProjection.hxx>
#include <BRepProj_Projection.hxx>
#include <BRep_Tool.hxx>
#include <IntCurvesFace_ShapeIntersector.hxx>
#include <NCollection_IndexedMap.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Circ.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Elips.hxx>
#include <gp_Lin.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>

namespace {

void put(const gp_XYZ& from, double* to) { to[0] = from.X(), to[1] = from.Y(), to[2] = from.Z(); }

} // namespace

extern "C" {

int nk_edge_conic(const nk_shape* edge, int* kind, double* center, double* axis, double* radii) {
  NK_RECIPE({
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    const GeomAbs_CurveType type = curve.GetType();
    if (type == GeomAbs_Circle) {
      const gp_Circ c = curve.Circle();
      put(c.Location().XYZ(), center), put(c.Axis().Direction().XYZ(), axis);
      radii[0] = radii[1] = c.Radius();
    } else if (type == GeomAbs_Ellipse) {
      const gp_Elips c = curve.Ellipse();
      put(c.Location().XYZ(), center), put(c.Axis().Direction().XYZ(), axis);
      radii[0] = c.MajorRadius(), radii[1] = c.MinorRadius();
    }
    *kind = type;
  });
}

int nk_edge_bends(const nk_shape* edge, const double* at, uint32_t count, double* out) {
  NK_RECIPE({
    BRepAdaptor_Curve curve(TopoDS::Edge(edge->shape));
    const double first = curve.FirstParameter();
    const double last = curve.LastParameter();
    for (uint32_t i = 0; i < count; i++, out += 9) {
      gp_Pnt p;
      gp_Vec d1, d2;
      curve.D2(first + (last - first) * at[i], p, d1, d2);
      put(p.XYZ(), out), put(d1.XYZ(), out + 3), put(d2.XYZ(), out + 6);
    }
  });
}

int nk_face_sizes(const nk_shape* face, double* origin, double* axis, double* sizes) {
  NK_RECIPE({
    BRepAdaptor_Surface surface(TopoDS::Face(face->shape));
    gp_Ax1 about;
    sizes[1] = 0;
    switch (surface.GetType()) {
    case GeomAbs_Cylinder: about = surface.Cylinder().Axis(), sizes[0] = surface.Cylinder().Radius(); break;
    case GeomAbs_Cone: {
      // Toward where it widens, whichever way OCCT's own axis runs.
      const gp_Cone cone = surface.Cone();
      about = gp_Ax1(cone.Apex(), cone.SemiAngle() < 0 ? cone.Axis().Direction().Reversed() : cone.Axis().Direction());
      sizes[0] = std::abs(cone.SemiAngle());
      break;
    }
    case GeomAbs_Sphere: about = gp_Ax1(surface.Sphere().Location(), surface.Sphere().Position().Direction()), sizes[0] = surface.Sphere().Radius(); break;
    case GeomAbs_Torus: about = surface.Torus().Axis(), sizes[0] = surface.Torus().MajorRadius(), sizes[1] = surface.Torus().MinorRadius(); break;
    default: throw nk::NotBuilt{"the face has no sizes of its own"};
    }
    put(about.Location().XYZ(), origin), put(about.Direction().XYZ(), axis);
  });
}

int nk_face_tolerance(const nk_shape* face, double* out) {
  NK_RECIPE({ *out = BRep_Tool::Tolerance(TopoDS::Face(face->shape)); });
}

int nk_face_bends(const nk_shape* face, const double* uv, uint32_t count, double* out) {
  NK_RECIPE({
    BRepAdaptor_Surface surface(TopoDS::Face(face->shape));
    for (uint32_t i = 0; i < count; i++, out += 18) {
      gp_Pnt p;
      gp_Vec du, dv, duu, dvv, duv;
      surface.D2(uv[2 * i], uv[2 * i + 1], p, du, dv, duu, dvv, duv);
      put(p.XYZ(), out), put(du.XYZ(), out + 3), put(dv.XYZ(), out + 6), put(duu.XYZ(), out + 9), put(dvv.XYZ(), out + 12), put(duv.XYZ(), out + 15);
    }
  });
}

int nk_rays(const nk_shape* shape, const double* rays, uint32_t count, double least, int* faces, double* out) {
  NK_RECIPE({
    NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher> places;
    for (TopExp_Explorer e(shape->shape, TopAbs_FACE); e.More(); e.Next()) places.Add(e.Current());
    IntCurvesFace_ShapeIntersector ray;
    ray.Load(shape->shape, 1e-7);
    for (uint32_t i = 0; i < count; i++, rays += 6, out += 4) {
      nk::in_time();
      ray.Perform(gp_Lin(nk::point(rays), nk::direction(rays + 3)), least, 1e7);
      faces[i] = -1;
      if (!ray.IsDone()) continue;
      for (int k = 1; k <= ray.NbPnt(); k++) {
        const double far = ray.WParameter(k);
        if (far <= least || (faces[i] >= 0 && far >= out[3])) continue;
        faces[i] = places.FindIndex(ray.Face(k)) - 1;
        put(ray.Pnt(k).XYZ(), out), out[3] = far;
      }
    }
  });
}

int nk_projected(const nk_shape* wire, const nk_shape* onto, const double* along, nk_shapes** out) {
  NK_RECIPE({
    nk::Copies copies;
    const TopoDS_Shape target = copies.cloned(onto->shape);
    auto list = std::make_unique<nk_shapes>();
    const auto add = [&](const TopoDS_Shape& made) {
      for (TopExp_Explorer e(made, TopAbs_EDGE); e.More(); e.Next()) list->add(e.Current());
    };
    if (along) {
      for (BRepProj_Projection laid(wire->shape, target, nk::direction(along)); laid.More(); laid.Next()) add(laid.Current());
    } else {
      BRepOffsetAPI_NormalProjection laid(target);
      laid.Add(wire->shape);
      // Of degree 9 at most, the highest a sketch's 3D curve keeps exactly.
      laid.SetParams(1e-5, 1e-5, GeomAbs_C2, 9, 64);
      laid.Build(nk::indicator()->Start());
      nk::check_stopped();
      if (laid.IsDone()) add(laid.Projection());
    }
    *out = list.release();
  });
}

} // extern "C"
