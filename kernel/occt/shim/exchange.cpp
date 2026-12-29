// Shapes as bytes, and STEP files. SPDX-License-Identifier: MIT OR Apache-2.0
#include "copies.hxx"
#include "guard.hxx"

#include <BRepBuilderAPI_Transform.hxx>
#include <BRep_Tool.hxx>
#include <BinTools_ShapeSet.hxx>
#include <Geom_Surface.hxx>
#include <STEPControl_Reader.hxx>
#include <ShapeFix_Solid.hxx>
#include <StepData_StepModel.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Iterator.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_TShape.hxx>
#include <algorithm>
#include <cmath>
#include <gp_Ax1.hxx>
#include <gp_Trsf.hxx>
#include <istream>
#include <ostream>
#include <streambuf>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>

struct nk_bytes {
  std::string data;
  nk::Counted counted{};
};
struct nk_step {
  STEPControl_Reader reader;
  nk::Counted counted{};
};

namespace {

/// The caller's bytes as a stream, read where they are.
class Bytes : public std::streambuf {
public:
  Bytes(const uint8_t* data, uint32_t length) {
    char* start = const_cast<char*>(reinterpret_cast<const char*>(data));
    setg(start, start, start + length);
  }

protected:
  pos_type seekoff(off_type by, std::ios_base::seekdir from, std::ios_base::openmode) override {
    char* base = from == std::ios_base::beg ? eback() : from == std::ios_base::cur ? gptr() : egptr();
    if (base + by < eback() || base + by > egptr()) return pos_type(off_type(-1));
    setg(eback(), base + by, egptr());
    return pos_type(gptr() - eback());
  }
  pos_type seekpos(pos_type at, std::ios_base::openmode mode) override { return seekoff(off_type(at), std::ios_base::beg, mode); }
};

/// A stream that keeps what is written.
class Kept : public std::streambuf {
public:
  std::string data;

protected:
  int_type overflow(int_type c) override {
    if (c != traits_type::eof()) data.push_back(static_cast<char>(c));
    return traits_type::not_eof(c);
  }
  std::streamsize xsputn(const char* from, std::streamsize n) override {
    data.append(from, static_cast<size_t>(n));
    return n;
  }
  // The writer asks how far it is, for the places of shapes it has written.
  pos_type seekoff(off_type by, std::ios_base::seekdir, std::ios_base::openmode) override {
    return by == 0 ? pos_type(static_cast<off_type>(data.size())) : pos_type(off_type(-1));
  }
};

/// Notes the solids, shells and faces that `shape` is put together from, not itself.
void parts_within(const TopoDS_Shape& shape, std::unordered_set<const TopoDS_TShape*>& found) {
  if (shape.ShapeType() >= TopAbs_FACE) return;
  for (TopoDS_Iterator it(shape, false, false); it.More(); it.Next())
    if (found.insert(it.Value().TShape().get()).second) parts_within(it.Value(), found);
}

} // namespace

extern "C" {

const uint8_t* nk_bytes_data(const nk_bytes* bytes, uint32_t* length) {
  *length = static_cast<uint32_t>(bytes->data.size());
  return reinterpret_cast<const uint8_t*>(bytes->data.data());
}
void nk_bytes_free(nk_bytes* bytes) { delete bytes; }

int nk_write(const nk_shape* const* shapes, uint32_t count, nk_bytes** out) {
  NK_RECIPE({
    Kept kept;
    std::ostream stream(&kept);
    // As BinTools::Write does with one shape: a set of all parts, and then the shapes by their places in it.
    BinTools_ShapeSet set;
    set.SetWithTriangles(false);
    set.SetWithNormals(false);
    set.SetFormatNb(BinTools_FormatVersion_VERSION_4);
    // A body that is also a part of another one stays that part, or the two would share it no longer.
    std::unordered_set<const TopoDS_TShape*> parts;
    if (count > 1)
      for (uint32_t i = 0; i < count; i++) parts_within(shapes[i]->shape, parts);
    std::vector<TopoDS_Shape> own;
    for (uint32_t i = 0; i < count; i++) {
      if (parts.count(shapes[i]->shape.TShape().get())) {
        own.push_back(shapes[i]->shape);
        set.Add(own.back());
        continue;
      }
      // One body given twice, as another placed or turned one of the same parts, is one in the bytes too.
      TopoDS_Shape shape;
      for (uint32_t k = 0; k < i && shape.IsNull(); k++)
        if (shapes[k]->shape.IsPartner(shapes[i]->shape)) shape = own[k].Located(shapes[i]->shape.Location(), false).Oriented(shapes[i]->shape.Orientation());
      own.push_back(shape.IsNull() ? nk::unused(shapes[i]->shape) : shape);
      set.Add(own.back());
    }
    set.Write(stream);
    for (const TopoDS_Shape& shape : own) set.Write(shape, stream);
    if (!stream.good()) throw nk::NotBuilt{"OCCT could not write the body"};
    *out = new nk_bytes{std::move(kept.data)};
  });
}

int nk_read(const uint8_t* data, uint32_t length, nk_shapes** out) {
  NK_RECIPE({
    Bytes bytes(data, length);
    std::istream stream(&bytes);
    BinTools_ShapeSet set;
    set.SetWithTriangles(true);
    set.Read(stream);
    auto made = std::make_unique<nk_shapes>();
    do {
      TopoDS_Shape shape;
      set.ReadSubs(shape, stream, set.NbShapes());
      if (shape.IsNull()) throw nk::NotBuilt{"the bytes are no body"};
      made->add(shape);
    } while (stream.peek() != std::istream::traits_type::eof());
    *out = made.release();
  });
}

int nk_step_read(const uint8_t* data, uint32_t length, int* readable, nk_shape** whole, nk_step** out) {
  NK_RECIPE({
    auto file = std::make_unique<nk_step>();
    Bytes bytes(data, length);
    std::istream stream(&bytes);
    nk::step("read");
    *readable = file->reader.ReadStream("file.step", stream) == IFSelect_RetDone;
    if (!*readable) return;
    nk::step("transfer");
    file->reader.TransferRoots(nk::indicator()->Start());
    nk::check_stopped();
    const TopoDS_Shape all = file->reader.OneShape();
    *whole = all.IsNull() ? nullptr : new nk_shape{all};
    *out = file.release();
  });
}

void nk_step_free(nk_step* step) { delete step; }

int nk_step_entities(nk_step* step, const nk_shape* const* solids, uint32_t solid_count, const nk_shape* const* shells, uint32_t shell_count, uint32_t* out) {
  NK_RECIPE({
    // OCCT keeps no map from a shape to its entity here, so each entity that can name a body is transferred once more: the
    // reader answers with the very shape it made the first time (the same TShape).
    using Places = std::unordered_multimap<const TopoDS_TShape*, uint32_t>;
    Places solid_at;
    Places shell_at;
    for (uint32_t i = 0; i < solid_count; i++) solid_at.emplace(solids[i]->shape.TShape().get(), i);
    for (uint32_t i = 0; i < shell_count; i++) shell_at.emplace(shells[i]->shape.TShape().get(), solid_count + i);
    uint32_t open = solid_count + shell_count;
    std::fill(out, out + open, 0u);
    STEPControl_Reader& reader = step->reader;
    const Handle(StepData_StepModel) model = reader.StepModel();
    auto name = [&](const TopoDS_Shape& made, TopAbs_ShapeEnum kind, TopAbs_ShapeEnum avoid, const Places& at, uint32_t label) {
      for (TopExp_Explorer ex(made, kind, avoid); ex.More(); ex.Next()) {
        const auto [from, to] = at.equal_range(ex.Current().TShape().get());
        for (auto i = from; i != to; ++i)
          if (!out[i->second]) out[i->second] = label, open--;
      }
    };
    for (int i = 1; i <= model->NbEntities() && open; i++) {
      const Handle(Standard_Transient) entity = model->Value(i);
      const std::string_view type = model->TypeName(entity, true);
      const bool solid = type == "MANIFOLD_SOLID_BREP" || type == "BREP_WITH_VOIDS";
      const bool shell = type == "SHELL_BASED_SURFACE_MODEL";
      const bool tessellated = type == "TESSELLATED_SOLID" || type == "TESSELLATED_SHELL";
      if (!solid && !shell && !tessellated) continue;
      nk::in_time();
      const int before = reader.NbShapes();
      if (!reader.TransferEntity(entity) || reader.NbShapes() <= before) continue;
      const TopoDS_Shape made = reader.Shape(reader.NbShapes());
      const uint32_t label = static_cast<uint32_t>(model->IdentLabel(entity));
      if (!shell) name(made, TopAbs_SOLID, TopAbs_SHAPE, solid_at, label);
      if (!solid) name(made, TopAbs_SHELL, tessellated ? TopAbs_SOLID : TopAbs_SHAPE, shell_at, label);
    }
  });
}

int nk_explore_outside(const nk_shape* shape, int kind, int avoid, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    for (TopExp_Explorer ex(shape->shape, static_cast<TopAbs_ShapeEnum>(kind), static_cast<TopAbs_ShapeEnum>(avoid)); ex.More(); ex.Next()) list->add(ex.Current());
    *out = list.release();
  });
}

int nk_location(const nk_shape* shape, int* placed, double* out) {
  NK_RECIPE({
    const TopLoc_Location at = shape->shape.Location();
    *placed = !at.IsIdentity();
    if (!*placed) return;
    const gp_Trsf t = at.Transformation();
    for (int r = 1; r <= 3; r++)
      for (int c = 1; c <= 4; c++) *out++ = t.Value(r, c);
  });
}

int nk_unplaced(const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{shape->shape.Located(TopLoc_Location())}; });
}

int nk_solid_from_shell(const nk_shape* shell, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{ShapeFix_Solid().SolidFromShell(TopoDS::Shell(shell->shape))}; });
}

int nk_face_bare(const nk_shape* face, int* out) {
  NK_RECIPE({
    TopLoc_Location at;
    *out = BRep_Tool::Surface(TopoDS::Face(face->shape), at).IsNull();
  });
}

int nk_turn_y_up(const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({
    gp_Trsf turn;
    turn.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), M_PI / 2);
    *out = new nk_shape{BRepBuilderAPI_Transform(shape->shape, turn, true).Shape()};
  });
}

} // extern "C"
