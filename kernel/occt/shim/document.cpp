// STEP files with names, colours and assemblies. SPDX-License-Identifier: MIT OR Apache-2.0
//
// The recipe is that of NuoCAD's adapter (src/kernel/replicad.ts: writeXcaf).
#include "copies.hxx"
#include "guard.hxx"
#include "kept.hxx"

#include <APIHeaderSection_MakeHeader.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRep_Builder.hxx>
#include <Interface_Static.hxx>
#include <Quantity_ColorRGBA.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <StepData_Protocol.hxx>
#include <StepData_StepModel.hxx>
#include <StepData_StepWriter.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TDF_Label.hxx>
#include <TDataStd_Name.hxx>
#include <TDocStd_Document.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS_Compound.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <XSControl_WorkSession.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>
#include <memory>
#include <ostream>
#include <vector>

struct nk_document {
  Handle(TDocStd_Document) document;
  Handle(XCAFDoc_ShapeTool) shapes;
  // Made for the first colour: a file without one says nothing of colours.
  Handle(XCAFDoc_ColorTool) colors;
  // Of the products and assemblies.
  std::vector<TDF_Label> labels;
};

namespace {

void give(const TDF_Label& label, const char* name, uint32_t length) {
  TDataStd_Name::Set(label, TCollection_ExtendedString(std::string(name, length).c_str(), true));
}

uint32_t add(nk_document& document, const TDF_Label& label, const char* name, uint32_t length) {
  give(label, name, length);
  document.labels.push_back(label);
  return static_cast<uint32_t>(document.labels.size() - 1);
}

} // namespace

extern "C" {

int nk_document_new(nk_document** out) {
  NK_RECIPE({
    auto made = std::make_unique<nk_document>();
    made->document = new TDocStd_Document("XmlOcaf");
    XCAFDoc_ShapeTool::SetAutoNaming(false);
    made->shapes = XCAFDoc_DocumentTool::ShapeTool(made->document->Main());
    *out = made.release();
  });
}

int nk_copy(const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({
    gp_Trsf nowhere;
    nowhere.SetTranslation(gp_Vec(0, 0, 0));
    *out = new nk_shape{BRepBuilderAPI_Transform(shape->shape, nowhere, true, false).Shape()};
  });
}

int nk_unused(const nk_shape* shape, nk_shape** out) {
  NK_RECIPE({ *out = new nk_shape{nk::unused(shape->shape)}; });
}

int nk_document_part(nk_document* document, const char* name, uint32_t length, const nk_shape* const* shapes, uint32_t count, uint32_t* out) {
  NK_RECIPE({
    BRep_Builder builder;
    TopoDS_Compound compound;
    builder.MakeCompound(compound);
    for (uint32_t i = 0; i < count; i++) builder.Add(compound, shapes[i]->shape);
    *out = add(*document, document->shapes->AddShape(compound, false, false), name, length);
  });
}

int nk_document_mark(nk_document* document, uint32_t part, const nk_shape* shape, const char* name, uint32_t length, const double* rgba) {
  NK_RECIPE({
    const TDF_Label label = document->shapes->AddSubShape(document->labels.at(part), shape->shape);
    if (label.IsNull()) return;
    if (name) give(label, name, length);
    if (!rgba) return;
    if (document->colors.IsNull()) document->colors = XCAFDoc_DocumentTool::ColorTool(document->document->Main());
    const auto at = [&](int k) { return static_cast<float>(rgba[k]); };
    document->colors->SetColor(label, Quantity_ColorRGBA(at(0), at(1), at(2), at(3)), XCAFDoc_ColorSurf);
  });
}

int nk_document_assembly(nk_document* document, const char* name, uint32_t length, uint32_t* out) {
  NK_RECIPE({ *out = add(*document, document->shapes->NewShape(), name, length); });
}

int nk_document_place(nk_document* document, uint32_t assembly, uint32_t part, const double* m, const char* name, uint32_t length, int* placed) {
  NK_RECIPE({
    gp_Trsf at;
    at.SetValues(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11]);
    const TDF_Label label = document->shapes->AddComponent(document->labels.at(assembly), document->labels.at(part), TopLoc_Location(at));
    *placed = !label.IsNull();
    if (*placed) give(label, name, length);
  });
}

int nk_document_write(nk_document* document, nk_bytes** out) {
  NK_RECIPE({
    document->shapes->UpdateAssemblies();
    Handle(XSControl_WorkSession) session = new XSControl_WorkSession();
    STEPCAFControl_Writer writer(session, false);
    writer.SetNameMode(true);
    writer.SetColorMode(!document->colors.IsNull());
    writer.SetLayerMode(false);
    // Making the first writer sets the defaults: AP214, and no names of parts.
    Interface_Static::SetIVal("write.step.schema", 5);
    Interface_Static::SetCVal("write.step.unit", "MM");
    Interface_Static::SetIVal("write.stepcaf.subshapes.name", 1);
    Interface_Static::SetIVal("write.surfacecurve.mode", 1);
    Interface_Static::SetIVal("write.precision.mode", 0);
    nk::step("transfer");
    const bool transferred = writer.Transfer(document->document, STEPControl_AsIs, nullptr, nk::indicator()->Start());
    nk::check_stopped();
    const nk::NotBuilt refused{"OCCT's STEP writer refused the bodies"};
    const Handle(StepData_StepModel) model = writer.ChangeWriter().Model();
    if (!transferred || model.IsNull()) throw refused;
    nk::step("write");
    // As the writer of a file does. The one of a stream (STEPControl_Writer::WriteStream) makes the header after it has
    // written it.
    APIHeaderSection_MakeHeader().Apply(model);
    const Handle(StepData_Protocol) protocol = Handle(StepData_Protocol)::DownCast(model->Protocol());
    if (protocol.IsNull()) throw refused;
    StepData_StepWriter text(model);
    text.SendModel(protocol);
    nk::in_time();
    nk::Kept kept;
    std::ostream stream(&kept);
    if (!text.Print(stream) || !stream.good()) throw refused;
    *out = new nk_bytes{std::move(kept.data)};
  });
}

void nk_document_free(nk_document* document) { delete document; }

} // extern "C"
