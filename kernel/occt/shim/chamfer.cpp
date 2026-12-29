// Bevels on edges. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipe is that of NuoCAD's adapter (src/kernel/replicad.ts, chamferedShape).
#include "recipes.hxx"

#include <BRepFilletAPI_MakeChamfer.hxx>
#include <TopoDS.hxx>

struct nk_chamfer {
  std::unique_ptr<BRepFilletAPI_MakeChamfer> builder;
  nk::Copies copies;
  nk::Counted counted{};
};

extern "C" {

int nk_chamfer_new(const nk_shape* shape, nk_chamfer** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_chamfer>();
    nk::alerts().clear();
    made->builder = std::make_unique<BRepFilletAPI_MakeChamfer>(made->copies.cloned(shape->shape));
    *out = made.release();
  });
}

int nk_chamfer_add(nk_chamfer* made, const nk_shape* edge, double distance) {
  NK_RECIPE({ made->builder->Add(distance, TopoDS::Edge(made->copies.copy(edge->shape))); });
}

int nk_chamfer_add_along(nk_chamfer* made, const nk_shape* edge, const nk_shape* face, double distance, double second, int angle) {
  NK_RECIPE({
    const TopoDS_Edge e = TopoDS::Edge(made->copies.copy(edge->shape));
    const TopoDS_Face f = TopoDS::Face(made->copies.copy(face->shape));
    if (angle) made->builder->AddDA(distance, second, e, f);
    else made->builder->Add(distance, second, e, f);
  });
}

int nk_chamfer_takes(const nk_chamfer* made, const nk_shape* edge, int* out) {
  NK_RECIPE({ *out = made->builder->Contour(TopoDS::Edge(made->copies.copy(edge->shape))) > 0; });
}

uint32_t nk_chamfer_chains(const nk_chamfer* made) { return static_cast<uint32_t>(made->builder->NbContours()); }

int nk_chamfer_edges(const nk_chamfer* made, uint32_t chain, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    const int c = static_cast<int>(chain) + 1;
    for (int i = 1; i <= made->builder->NbEdges(c); i++) list->add(made->copies.original(made->builder->Edge(c, i)));
    *out = list.release();
  });
}

int nk_chamfer_shape(nk_chamfer* made, nk_shape** out) {
  NK_RECIPE({
    nk::step("build");
    made->builder->Build(nk::indicator()->Start());
    nk::check_stopped();
    if (!made->builder->IsDone()) throw nk::NotBuilt{"the chamfer did not build"};
    *out = new nk_shape{made->copies.restored(made->builder->Shape())};
  });
}

int nk_chamfer_image(nk_chamfer* made, const nk_shape* face, int* gone, nk_shapes** out) {
  NK_RECIPE({ nk::image(*made->builder, made->copies, made->copies.copy(face->shape), gone, out); });
}

int nk_chamfer_made(nk_chamfer* made, const nk_shape* part, nk_shapes** out) {
  NK_RECIPE({
    auto list = std::make_unique<nk_shapes>();
    for (const TopoDS_Shape& s : made->builder->Generated(made->copies.copy(part->shape))) list->add(made->copies.restored(s));
    *out = list.release();
  });
}

void nk_chamfer_free(nk_chamfer* made) { delete made; }

} // extern "C"
