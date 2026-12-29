// Copies of shapes for an algorithm that changes what it is given. SPDX-License-Identifier: MIT OR Apache-2.0
//
// OCCT's booleans change the tolerances and curves of their inputs as they go, and its rounds now and then a tolerance.
// The non-destructive mode of the booleans leaves the inputs alone, but lists the faces of the result in another order. OCCT's own copy (BRepBuilderAPI_Copy) leaves out what an edge still
// knows of faces that are gone, and a boolean of such a copy can come out another way than one of the shape itself. These
// copies are the shape itself to OCCT, but for being others.
//
// Which parts two bodies share also decides the order of what a boolean of them makes. So the parts that the algorithm
// left as they were are the originals again in the result.
#pragma once

#include <BRepAlgoAPI_BuilderAlgo.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_Surface.hxx>
#include <NCollection_DataMap.hxx>
#include <Standard_Handle.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS_Shape.hxx>
#include <TopoDS_TShape.hxx>
#include <vector>

namespace nk {

/// `shape` as if no other shape had it as a part. OCCT notes that in the shape itself, when a result takes a whole body in.
TopoDS_Shape unused(const TopoDS_Shape& shape);

class Copies {
public:
  /// A copy of the next input. What two shapes share, their copies share, but for those with a face of a ring or a ball:
  /// each of these has its surfaces for itself, unless it is the very same shape.
  TopoDS_Shape of(const TopoDS_Shape& whole);

  /// A copy on the same surfaces and curves, for an algorithm that leaves those alone.
  TopoDS_Shape cloned(const TopoDS_Shape& shape);

  /// The copy of any part of a shape that was cloned.
  TopoDS_Shape copy(const TopoDS_Shape& part) const;

  /// The copy of a face of input `input`, in the order they were copied.
  TopoDS_Shape copy(size_t input, const TopoDS_Shape& face) const;

  /// What `copy` answered for; a part that is no copy is itself.
  TopoDS_Shape original(const TopoDS_Shape& part) const;

  /// A shape made from the copies, with the original in place of every copy that is still like it: exactly, or with
  /// tolerances and corners that are off by no more than `slack`.
  TopoDS_Shape restored(const TopoDS_Shape& shape, double slack = 0);

  /// Forgets what `restored` found: the shapes were changed since.
  void changed() { back.Clear(); }

private:
  using Part = Handle(TopoDS_TShape);
  NCollection_DataMap<Part, Part> copy_of, original_of, back;
  /// One of the inputs with its copy, and its faces, edges and corners that were copied with their surfaces and curves:
  /// the copy of each, and what each copy is of.
  struct Input {
    TopoDS_Shape whole, copy;
    NCollection_DataMap<TopoDS_Shape, TopoDS_Shape, TopTools_ShapeMapHasher> apart, apart_original;
  };
  std::vector<Input> inputs;
};

/// Spline surfaces of a shape's own, while OCCT merges its faces: where the merged faces go round, OCCT makes the very surface
/// they lie on periodic, which the bodies the shape was made from lie on too. The shape's faces and edges are changed in
/// place, so none of them may be a body's.
class OwnSplines {
public:
  explicit OwnSplines(const TopoDS_Shape& shape);

  /// `shape`, what the merging made of it, gets the bodies' surfaces back, but for those that became periodic.
  void settle(const TopoDS_Shape& shape);

private:
  using Surfaces = NCollection_DataMap<Handle(Geom_Surface), Handle(Geom_Surface)>;
  /// The spline that a surface is or is trimmed from; none for one that is periodic both ways already.
  static Handle(Geom_BSplineSurface) spline(const Handle(Geom_Surface)& surface);
  static void exchange(const TopoDS_Shape& shape, const Surfaces& by);
  Surfaces own_of, given_of;
};

/// Keeps what an algorithm that worked on copies says of itself, its errors first.
void reported(const BRepAlgoAPI_BuilderAlgo& builder, const Copies& copies);

} // namespace nk
