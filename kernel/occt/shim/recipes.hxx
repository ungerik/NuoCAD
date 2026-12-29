// What the recipes that build shapes share. SPDX-License-Identifier: MIT OR Apache-2.0
#pragma once

#include "copies.hxx"
#include "guard.hxx"

#include <BRepBuilderAPI_MakeShape.hxx>
#include <NCollection_List.hxx>
#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>
#include <memory>

namespace nk {

inline gp_Pnt point(const double* p) { return gp_Pnt(p[0], p[1], p[2]); }
inline gp_Dir direction(const double* d) { return gp_Dir(d[0], d[1], d[2]); }

/// What an algorithm made of `given`, the copy of a face: it is gone, else the faces it became, or itself.
inline void image(BRepBuilderAPI_MakeShape& builder, Copies& copies, const TopoDS_Shape& given, int* gone, nk_shapes** out) {
  auto list = std::make_unique<nk_shapes>();
  *gone = builder.IsDeleted(given);
  if (!*gone) {
    for (const TopoDS_Shape& s : builder.Modified(given)) list->add(copies.restored(s));
    if (list->items.empty()) list->add(copies.restored(given));
  }
  *out = list.release();
}

} // namespace nk
