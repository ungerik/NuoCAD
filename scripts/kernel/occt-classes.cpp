// Written by scripts/kernel/occt-classes.ts from today's kernel adapter. Do not edit: run the script again.
//
// Every class of OCCT that src/kernel/ and the replicad functions it calls use, with each constructor and method they
// call. nuocad_occt_classes is never called (it would crash at once): linked into the new kernel module, it keeps in the
// file what the whole kernel needs of OCCT, so that the module's size can be measured before the kernel is written.
// It must reach the linker as an object file, or be named to it (-u nuocad_occt_classes): nothing refers to it.
// docs/kernel-gate-km0-measuring.md says what it leaves out.

#include <Adaptor2d_Curve2d.hxx>
#include <Adaptor3d_Curve.hxx>
#include <Adaptor3d_Surface.hxx>
#include <BOPAlgo_GlueEnum.hxx>
#include <BRepAdaptor_CompCurve.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Curve2d.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Algo.hxx>
#include <BRepAlgoAPI_BooleanOperation.hxx>
#include <BRepAlgoAPI_BuilderAlgo.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BRepAlgoAPI_Splitter.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Command.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeShape.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepBuilderAPI_TransitionMode.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepGProp_Face.hxx>
#include <BRepLib.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepOffsetAPI_DraftAngle.hxx>
#include <BRepOffsetAPI_MakeFilling.hxx>
#include <BRepOffsetAPI_MakeOffsetShape.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepOffsetAPI_ThruSections.hxx>
#include <BRepOffset_Mode.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakeOneAxis.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepPrimAPI_MakeTorus.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <BndLib_Add2dCurve.hxx>
#include <Bnd_Box.hxx>
#include <Bnd_Box2d.hxx>
#include <CDM_Document.hxx>
#include <ChFi3d_FilletShape.hxx>
#include <ChFiDS_ChamfMode.hxx>
#include <Convert_ParameterisationType.hxx>
#include <Extrema_ExtAlgo.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GC_MakeArcOfCircle2d.hxx>
#include <GC_MakeSegment2d.hxx>
#include <GC_Root.hxx>
#include <GProp_GProps.hxx>
#include <Geom2dAPI_ExtremaCurveCurve.hxx>
#include <Geom2dAPI_InterCurveCurve.hxx>
#include <Geom2dAPI_PointsToBSpline.hxx>
#include <Geom2dAPI_ProjectPointOnCurve.hxx>
#include <Geom2dAdaptor_Curve.hxx>
#include <Geom2dConvert_ApproxCurve.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_BezierCurve.hxx>
#include <Geom2d_Circle.hxx>
#include <Geom2d_Conic.hxx>
#include <Geom2d_Curve.hxx>
#include <Geom2d_Geometry.hxx>
#include <Geom2d_OffsetCurve.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomAPI_PointsToBSpline.hxx>
#include <GeomAPI_PointsToBSplineSurface.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <GeomAbs_JoinType.hxx>
#include <GeomAbs_Shape.hxx>
#include <GeomAdaptor_TransformedCurve.hxx>
#include <GeomAdaptor_TransformedSurface.hxx>
#include <GeomConvert.hxx>
#include <GeomLib.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom_BezierCurve.hxx>
#include <Geom_Curve.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom_ElementarySurface.hxx>
#include <Geom_Geometry.hxx>
#include <Geom_Surface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <HLRAlgo_Projector.hxx>
#include <HLRBRep_Algo.hxx>
#include <HLRBRep_HLRToShape.hxx>
#include <HLRBRep_InternalAlgo.hxx>
#include <IFSelect_WorkSession.hxx>
#include <Interface_InterfaceModel.hxx>
#include <Interface_Static.hxx>
#include <Law_Function.hxx>
#include <Law_Linear.hxx>
#include <Message_ProgressRange.hxx>
#include <NCollection_Array1.hxx>
#include <NCollection_Array2.hxx>
#include <NCollection_BaseList.hxx>
#include <NCollection_List.hxx>
#include <Poly_PolygonOnTriangulation.hxx>
#include <Poly_Triangle.hxx>
#include <Poly_Triangulation.hxx>
#include <Quantity_Color.hxx>
#include <Quantity_ColorRGBA.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <STEPControl_Reader.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeFix_Solid.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <Standard_Transient.hxx>
#include <StepData_StepModel.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TDF_Attribute.hxx>
#include <TDF_Label.hxx>
#include <TDataStd_Name.hxx>
#include <TDocStd_Document.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Builder.hxx>
#include <TopoDS_CompSolid.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Vertex.hxx>
#include <TopoDS_Wire.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_ColorType.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <XSControl_Reader.hxx>
#include <XSControl_WorkSession.hxx>
#include <gp_Ax1.hxx>
#include <gp_Ax2.hxx>
#include <gp_Ax22d.hxx>
#include <gp_Ax2d.hxx>
#include <gp_Ax3.hxx>
#include <gp_Circ.hxx>
#include <gp_Circ2d.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Dir.hxx>
#include <gp_Dir2d.hxx>
#include <gp_Elips.hxx>
#include <gp_GTrsf2d.hxx>
#include <gp_Pln.hxx>
#include <gp_Pnt.hxx>
#include <gp_Pnt2d.hxx>
#include <gp_Sphere.hxx>
#include <gp_Trsf.hxx>
#include <gp_Trsf2d.hxx>
#include <gp_Vec.hxx>
#include <gp_Vec2d.hxx>
#include <gp_XY.hxx>
#include <gp_XYZ.hxx>

#include <type_traits>

namespace {
/** Read afresh each time, so the compiler can't tell that nothing is there and drop the calls. */
void* volatile nothing = nullptr;
template <class T> T& some() { return *static_cast<T*>(nothing); }
/** Arguments that turn into what a parameter is: a value or a reference to it, a handle, any kind of number. */
template <class T> struct Some { operator T&() const { return some<T>(); } };
template <class T> struct Shared : Some<T> { operator opencascade::handle<T>&() const { return some<opencascade::handle<T>>(); } };
struct Number { template <class T, class = std::enable_if_t<std::is_arithmetic_v<T> && !std::is_same_v<T, bool>>> operator T&() const { return some<T>(); } };
struct Truth { operator bool&() const { return some<bool>(); } };
struct Text { operator const char*() const { return some<const char*>(); } };
}  // namespace

extern "C" __attribute__((used)) void nuocad_occt_classes() {
  // BRepAdaptor_CompCurve (replicad)
  new BRepAdaptor_CompCurve(Some<TopoDS_Wire>(), Truth());
  (void)some<BRepAdaptor_CompCurve>().Edge(Number(), Some<TopoDS_Edge>(), Number());
  (void)some<BRepAdaptor_CompCurve>().BSpline();
  (void)some<Adaptor3d_Curve>().Value(Number());
  (void)some<BRepAdaptor_CompCurve>().FirstParameter();
  (void)some<BRepAdaptor_CompCurve>().LastParameter();
  (void)some<BRepAdaptor_CompCurve>().GetType();
  (void)some<BRepAdaptor_CompCurve>().Wire();
  (void)some<BRepAdaptor_CompCurve>().IsPeriodic();
  (void)some<BRepAdaptor_CompCurve>().Degree();
  (void)some<BRepAdaptor_CompCurve>().NbKnots();
  (void)some<BRepAdaptor_CompCurve>().IsRational();
  (void)some<BRepAdaptor_CompCurve>().IsClosed();
  (void)some<BRepAdaptor_CompCurve>().Period();
  (void)some<Adaptor3d_Curve>().D1(Number(), Some<gp_Pnt>(), Some<gp_Vec>());
  (void)some<BRepAdaptor_CompCurve>().Bezier();
  (void)some<BRepAdaptor_CompCurve>().Circle();
  (void)some<BRepAdaptor_CompCurve>().ShallowCopy();

  // BRepAdaptor_Curve
  new BRepAdaptor_Curve(Some<TopoDS_Edge>());
  (void)some<BRepAdaptor_Curve>().Edge();
  (void)some<GeomAdaptor_TransformedCurve>().BSpline();
  (void)some<GeomAdaptor_TransformedCurve>().FirstParameter();
  (void)some<GeomAdaptor_TransformedCurve>().LastParameter();
  (void)some<GeomAdaptor_TransformedCurve>().GetType();
  (void)some<GeomAdaptor_TransformedCurve>().Curve();
  (void)some<GeomAdaptor_TransformedCurve>().IsPeriodic();
  (void)some<GeomAdaptor_TransformedCurve>().Degree();
  (void)some<GeomAdaptor_TransformedCurve>().NbKnots();
  (void)some<GeomAdaptor_TransformedCurve>().IsRational();
  (void)some<GeomAdaptor_TransformedCurve>().IsClosed();
  (void)some<GeomAdaptor_TransformedCurve>().Period();
  (void)some<GeomAdaptor_TransformedCurve>().Bezier();
  (void)some<GeomAdaptor_TransformedCurve>().Circle();
  (void)some<BRepAdaptor_Curve>().ShallowCopy();

  // BRepAdaptor_Curve2d
  new BRepAdaptor_Curve2d(Some<TopoDS_Edge>(), Some<TopoDS_Face>());
  (void)some<BRepAdaptor_Curve2d>().Edge();
  (void)some<Geom2dAdaptor_Curve>().BSpline();
  (void)some<Geom2dAdaptor_Curve>().Value(Number());
  (void)some<BRepAdaptor_Curve2d>().Face();
  (void)some<Geom2dAdaptor_Curve>().FirstParameter();
  (void)some<Geom2dAdaptor_Curve>().LastParameter();
  (void)some<Geom2dAdaptor_Curve>().GetType();
  (void)some<Geom2dAdaptor_Curve>().Curve();
  (void)some<Geom2dAdaptor_Curve>().IsPeriodic();
  (void)some<Geom2dAdaptor_Curve>().Degree();
  (void)some<Geom2dAdaptor_Curve>().NbKnots();
  (void)some<Geom2dAdaptor_Curve>().IsRational();
  (void)some<Geom2dAdaptor_Curve>().IsClosed();
  (void)some<Geom2dAdaptor_Curve>().Period();
  (void)some<Geom2dAdaptor_Curve>().D1(Number(), Some<gp_Pnt2d>(), Some<gp_Vec2d>());
  (void)some<Geom2dAdaptor_Curve>().Bezier();
  (void)some<Geom2dAdaptor_Curve>().Circle();
  (void)some<BRepAdaptor_Curve2d>().ShallowCopy();

  // BRepAdaptor_Surface
  new BRepAdaptor_Surface(Some<TopoDS_Face>(), Truth());
  (void)some<GeomAdaptor_TransformedSurface>().VDegree();
  (void)some<GeomAdaptor_TransformedSurface>().NbVKnots();
  (void)some<GeomAdaptor_TransformedSurface>().BSpline();
  (void)some<Adaptor3d_Surface>().Value(Number(), Number());
  (void)some<GeomAdaptor_TransformedSurface>().FirstVParameter();
  (void)some<GeomAdaptor_TransformedSurface>().LastVParameter();
  (void)some<GeomAdaptor_TransformedSurface>().FirstUParameter();
  (void)some<GeomAdaptor_TransformedSurface>().LastUParameter();
  (void)some<GeomAdaptor_TransformedSurface>().IsURational();
  (void)some<GeomAdaptor_TransformedSurface>().IsVRational();
  (void)some<BRepAdaptor_Surface>().Face();
  (void)some<GeomAdaptor_TransformedSurface>().Surface();
  (void)some<GeomAdaptor_TransformedSurface>().IsUPeriodic();
  (void)some<GeomAdaptor_TransformedSurface>().IsVPeriodic();
  (void)some<GeomAdaptor_TransformedSurface>().NbUKnots();
  (void)some<GeomAdaptor_TransformedSurface>().UDegree();
  (void)some<GeomAdaptor_TransformedSurface>().GetType();
  (void)some<GeomAdaptor_TransformedSurface>().Cylinder();
  (void)some<GeomAdaptor_TransformedSurface>().Sphere();
  (void)some<GeomAdaptor_TransformedSurface>().Direction();
  (void)some<GeomAdaptor_TransformedSurface>().UPeriod();
  (void)some<GeomAdaptor_TransformedSurface>().VPeriod();
  (void)some<GeomAdaptor_TransformedSurface>().NbUPoles();
  (void)some<GeomAdaptor_TransformedSurface>().NbVPoles();
  (void)some<GeomAdaptor_TransformedSurface>().UContinuity();
  (void)some<GeomAdaptor_TransformedSurface>().VContinuity();
  (void)some<GeomAdaptor_TransformedSurface>().EvalD2(Number(), Number());
  (void)some<Adaptor3d_Surface>().D0(Number(), Number(), Some<gp_Pnt>());
  (void)some<GeomAdaptor_TransformedSurface>().Bezier();
  (void)some<BRepAdaptor_Surface>().ShallowCopy();

  // BRepAlgoAPI_BuilderAlgo
  new BRepAlgoAPI_BuilderAlgo();
  (void)some<BRepAlgoAPI_Algo>().Shape();
  (void)some<BRepBuilderAPI_Command>().IsDone();
  (void)some<BRepAlgoAPI_BuilderAlgo>().Build(Some<Message_ProgressRange>());
  (void)some<BRepAlgoAPI_BuilderAlgo>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepAlgoAPI_BuilderAlgo>().SetArguments(Some<NCollection_List<TopoDS_Shape>>());
  (void)some<BRepAlgoAPI_Algo>().SetRunParallel(Truth());
  (void)some<BRepAlgoAPI_Algo>().HasErrors();
  (void)some<BRepAlgoAPI_BuilderAlgo>().SimplifyResult(Truth(), Truth(), Number());
  (void)some<BRepAlgoAPI_Algo>().SetFuzzyValue(Number());
  (void)some<BRepAlgoAPI_BuilderAlgo>().IsDeleted(Some<TopoDS_Shape>());
  (void)some<BRepAlgoAPI_BuilderAlgo>().Modified(Some<TopoDS_Shape>());
  (void)some<BRepAlgoAPI_BuilderAlgo>().SetToFillHistory(Truth());
  (void)some<BRepAlgoAPI_BuilderAlgo>().SetGlue(Some<BOPAlgo_GlueEnum>());

  // BRepAlgoAPI_Common
  new BRepAlgoAPI_Common();
  new BRepAlgoAPI_Common(Some<TopoDS_Shape>(), Some<TopoDS_Shape>(), Some<Message_ProgressRange>());
  (void)some<BRepAlgoAPI_BooleanOperation>().Build(Some<Message_ProgressRange>());
  (void)some<BRepAlgoAPI_BooleanOperation>().SetTools(Some<NCollection_List<TopoDS_Shape>>());

  // BRepAlgoAPI_Cut
  new BRepAlgoAPI_Cut();
  new BRepAlgoAPI_Cut(Some<TopoDS_Shape>(), Some<TopoDS_Shape>(), Some<Message_ProgressRange>());

  // BRepAlgoAPI_Fuse
  new BRepAlgoAPI_Fuse();

  // BRepAlgoAPI_Section
  new BRepAlgoAPI_Section(Some<TopoDS_Shape>(), Some<TopoDS_Shape>(), Truth());
  new BRepAlgoAPI_Section(Some<TopoDS_Shape>(), Some<gp_Pln>(), Truth());
  new BRepAlgoAPI_Section(Some<TopoDS_Shape>(), Shared<Geom_Surface>(), Truth());
  new BRepAlgoAPI_Section(Shared<Geom_Surface>(), Some<TopoDS_Shape>(), Truth());
  new BRepAlgoAPI_Section(Shared<Geom_Surface>(), Shared<Geom_Surface>(), Truth());
  (void)some<BRepAlgoAPI_Section>().Build(Some<Message_ProgressRange>());

  // BRepAlgoAPI_Splitter
  new BRepAlgoAPI_Splitter();
  (void)some<BRepAlgoAPI_Splitter>().Build(Some<Message_ProgressRange>());
  (void)some<BRepAlgoAPI_Splitter>().SetTools(Some<NCollection_List<TopoDS_Shape>>());

  // BRepBndLib
  (void)BRepBndLib::Add(Some<TopoDS_Shape>(), Some<Bnd_Box>(), Truth());
  (void)BRepBndLib::AddOptimal(Some<TopoDS_Shape>(), Some<Bnd_Box>(), Truth(), Truth());

  // BRepBuilderAPI_MakeEdge
  new BRepBuilderAPI_MakeEdge(Some<gp_Circ>());
  new BRepBuilderAPI_MakeEdge(Some<gp_Elips>());
  new BRepBuilderAPI_MakeEdge(Shared<Geom_Curve>());
  new BRepBuilderAPI_MakeEdge(Some<TopoDS_Vertex>(), Some<TopoDS_Vertex>());
  new BRepBuilderAPI_MakeEdge(Some<gp_Pnt>(), Some<gp_Pnt>());
  new BRepBuilderAPI_MakeEdge(Shared<Geom2d_Curve>(), Shared<Geom_Surface>());
  new BRepBuilderAPI_MakeEdge(Some<gp_Circ>(), Number(), Number());
  new BRepBuilderAPI_MakeEdge(Some<gp_Circ>(), Some<gp_Pnt>(), Some<gp_Pnt>());
  new BRepBuilderAPI_MakeEdge(Some<gp_Circ>(), Some<TopoDS_Vertex>(), Some<TopoDS_Vertex>());
  new BRepBuilderAPI_MakeEdge(Some<gp_Elips>(), Number(), Number());
  new BRepBuilderAPI_MakeEdge(Some<gp_Elips>(), Some<gp_Pnt>(), Some<gp_Pnt>());
  new BRepBuilderAPI_MakeEdge(Some<gp_Elips>(), Some<TopoDS_Vertex>(), Some<TopoDS_Vertex>());
  new BRepBuilderAPI_MakeEdge(Shared<Geom_Curve>(), Number(), Number());
  new BRepBuilderAPI_MakeEdge(Shared<Geom_Curve>(), Some<gp_Pnt>(), Some<gp_Pnt>());
  new BRepBuilderAPI_MakeEdge(Shared<Geom_Curve>(), Some<TopoDS_Vertex>(), Some<TopoDS_Vertex>());
  (void)some<BRepBuilderAPI_MakeEdge>().Edge();
  (void)some<BRepBuilderAPI_MakeShape>().Shape();
  (void)some<BRepBuilderAPI_MakeEdge>().IsDone();
  (void)some<BRepBuilderAPI_MakeShape>().Build(Some<Message_ProgressRange>());
  (void)some<BRepBuilderAPI_MakeShape>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepBuilderAPI_MakeShape>().IsDeleted(Some<TopoDS_Shape>());
  (void)some<BRepBuilderAPI_MakeShape>().Modified(Some<TopoDS_Shape>());
  (void)some<BRepBuilderAPI_MakeEdge>().Init(Shared<Geom_Curve>());
  (void)some<BRepBuilderAPI_MakeEdge>().Init(Shared<Geom_Curve>(), Number(), Number());
  (void)some<BRepBuilderAPI_MakeEdge>().Init(Shared<Geom_Curve>(), Some<gp_Pnt>(), Some<gp_Pnt>());
  (void)some<BRepBuilderAPI_MakeEdge>().Init(Shared<Geom_Curve>(), Some<TopoDS_Vertex>(), Some<TopoDS_Vertex>());
  (void)some<BRepBuilderAPI_MakeEdge>().Init(Shared<Geom_Curve>(), Some<gp_Pnt>(), Some<gp_Pnt>(), Number(), Number());
  (void)some<BRepBuilderAPI_MakeEdge>().Init(Shared<Geom_Curve>(), Some<TopoDS_Vertex>(), Some<TopoDS_Vertex>(), Number(), Number());
  (void)some<BRepBuilderAPI_MakeEdge>().Error();

  // BRepBuilderAPI_MakeFace
  new BRepBuilderAPI_MakeFace(Some<TopoDS_Face>());
  new BRepBuilderAPI_MakeFace(Some<gp_Pln>());
  new BRepBuilderAPI_MakeFace(Some<gp_Cylinder>());
  new BRepBuilderAPI_MakeFace(Some<gp_Sphere>());
  new BRepBuilderAPI_MakeFace(Shared<Geom_Surface>(), Number());
  new BRepBuilderAPI_MakeFace(Some<TopoDS_Wire>(), Truth());
  new BRepBuilderAPI_MakeFace(Some<TopoDS_Face>(), Some<TopoDS_Wire>());
  new BRepBuilderAPI_MakeFace(Some<gp_Pln>(), Some<TopoDS_Wire>(), Truth());
  new BRepBuilderAPI_MakeFace(Some<gp_Cylinder>(), Some<TopoDS_Wire>(), Truth());
  new BRepBuilderAPI_MakeFace(Some<gp_Sphere>(), Some<TopoDS_Wire>(), Truth());
  new BRepBuilderAPI_MakeFace(Shared<Geom_Surface>(), Some<TopoDS_Wire>(), Truth());
  new BRepBuilderAPI_MakeFace(Some<gp_Pln>(), Number(), Number(), Number(), Number());
  new BRepBuilderAPI_MakeFace(Some<gp_Cylinder>(), Number(), Number(), Number(), Number());
  new BRepBuilderAPI_MakeFace(Some<gp_Sphere>(), Number(), Number(), Number(), Number());
  new BRepBuilderAPI_MakeFace(Shared<Geom_Surface>(), Number(), Number(), Number(), Number(), Number());
  (void)some<BRepBuilderAPI_MakeFace>().Face();
  (void)some<BRepBuilderAPI_MakeFace>().IsDone();
  (void)some<BRepBuilderAPI_MakeFace>().Add(Some<TopoDS_Wire>());
  (void)some<BRepBuilderAPI_MakeFace>().Init(Some<TopoDS_Face>());
  (void)some<BRepBuilderAPI_MakeFace>().Init(Shared<Geom_Surface>(), Truth(), Number());
  (void)some<BRepBuilderAPI_MakeFace>().Error();

  // BRepBuilderAPI_MakeSolid
  new BRepBuilderAPI_MakeSolid();
  new BRepBuilderAPI_MakeSolid(Some<TopoDS_CompSolid>());
  new BRepBuilderAPI_MakeSolid(Some<TopoDS_Shell>());
  new BRepBuilderAPI_MakeSolid(Some<TopoDS_Solid>());
  (void)some<BRepBuilderAPI_MakeSolid>().IsDone();
  (void)some<BRepBuilderAPI_MakeSolid>().Add(Some<TopoDS_Shell>());
  (void)some<BRepBuilderAPI_MakeSolid>().Solid();
  (void)some<BRepBuilderAPI_MakeSolid>().IsDeleted(Some<TopoDS_Shape>());

  // BRepBuilderAPI_MakeVertex
  new BRepBuilderAPI_MakeVertex(Some<gp_Pnt>());
  (void)some<BRepBuilderAPI_MakeVertex>().Vertex();

  // BRepBuilderAPI_MakeWire
  new BRepBuilderAPI_MakeWire();
  new BRepBuilderAPI_MakeWire(Some<TopoDS_Edge>());
  new BRepBuilderAPI_MakeWire(Some<TopoDS_Wire>());
  (void)some<BRepBuilderAPI_MakeWire>().Edge();
  (void)some<BRepBuilderAPI_MakeWire>().Vertex();
  (void)some<BRepBuilderAPI_MakeWire>().IsDone();
  (void)some<BRepBuilderAPI_MakeWire>().Add(Some<TopoDS_Edge>());
  (void)some<BRepBuilderAPI_MakeWire>().Add(Some<TopoDS_Wire>());
  (void)some<BRepBuilderAPI_MakeWire>().Add(Some<NCollection_List<TopoDS_Shape>>());
  (void)some<BRepBuilderAPI_MakeWire>().Wire();
  (void)some<BRepBuilderAPI_MakeWire>().Error();

  // BRepBuilderAPI_Sewing
  new BRepBuilderAPI_Sewing(Number(), Truth(), Truth(), Truth(), Truth());
  (void)some<BRepBuilderAPI_Sewing>().Add(Some<TopoDS_Shape>());
  (void)some<BRepBuilderAPI_Sewing>().Perform(Some<Message_ProgressRange>());
  (void)some<BRepBuilderAPI_Sewing>().SewedShape();
  (void)some<BRepBuilderAPI_Sewing>().NbFreeEdges();
  (void)some<BRepBuilderAPI_Sewing>().ModifiedSubShape(Some<TopoDS_Shape>());
  (void)some<BRepBuilderAPI_Sewing>().Modified(Some<TopoDS_Shape>());
  (void)some<BRepBuilderAPI_Sewing>().Init(Number(), Truth(), Truth(), Truth(), Truth());

  // BRepBuilderAPI_Transform
  new BRepBuilderAPI_Transform(Some<TopoDS_Shape>(), Some<gp_Trsf>(), Truth(), Truth());
  (void)some<BRepBuilderAPI_Transform>().Perform(Some<TopoDS_Shape>(), Truth(), Truth());
  (void)some<BRepBuilderAPI_Transform>().ModifiedShape(Some<TopoDS_Shape>());
  (void)some<BRepBuilderAPI_Transform>().Modified(Some<TopoDS_Shape>());

  // BRepCheck_Analyzer
  new BRepCheck_Analyzer(Some<TopoDS_Shape>(), Truth(), Truth(), Truth());
  (void)some<BRepCheck_Analyzer>().IsValid(Some<TopoDS_Shape>());
  (void)some<BRepCheck_Analyzer>().IsValid();
  (void)some<BRepCheck_Analyzer>().Init(Some<TopoDS_Shape>(), Truth());

  // BRepExtrema_DistShapeShape
  new BRepExtrema_DistShapeShape();
  (void)some<BRepExtrema_DistShapeShape>().Value();
  (void)some<BRepExtrema_DistShapeShape>().InnerSolution();
  (void)some<BRepExtrema_DistShapeShape>().IsDone();
  (void)some<BRepExtrema_DistShapeShape>().NbSolution();
  (void)some<BRepExtrema_DistShapeShape>().PointOnShape1(Number());
  (void)some<BRepExtrema_DistShapeShape>().PointOnShape2(Number());
  (void)some<BRepExtrema_DistShapeShape>().Perform(Some<Message_ProgressRange>());
  (void)some<BRepExtrema_DistShapeShape>().ParOnEdgeS1(Number(), Number());
  (void)some<BRepExtrema_DistShapeShape>().LoadS1(Some<TopoDS_Shape>());
  (void)some<BRepExtrema_DistShapeShape>().LoadS2(Some<TopoDS_Shape>());

  // BRepFilletAPI_MakeChamfer
  new BRepFilletAPI_MakeChamfer(Some<TopoDS_Shape>());
  (void)some<BRepFilletAPI_MakeChamfer>().Edge(Number(), Number());
  (void)some<BRepFilletAPI_MakeChamfer>().Add(Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeChamfer>().Add(Number(), Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeChamfer>().Add(Number(), Number(), Some<TopoDS_Edge>(), Some<TopoDS_Face>());
  (void)some<BRepFilletAPI_MakeChamfer>().Build(Some<Message_ProgressRange>());
  (void)some<BRepFilletAPI_MakeChamfer>().SetMode(Some<ChFiDS_ChamfMode>());
  (void)some<BRepFilletAPI_MakeChamfer>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepFilletAPI_MakeChamfer>().IsDeleted(Some<TopoDS_Shape>());
  (void)some<BRepFilletAPI_MakeChamfer>().Modified(Some<TopoDS_Shape>());
  (void)some<BRepFilletAPI_MakeChamfer>().Contour(Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeChamfer>().NbContours();
  (void)some<BRepFilletAPI_MakeChamfer>().NbEdges(Number());
  (void)some<BRepFilletAPI_MakeChamfer>().AddDA(Number(), Number(), Some<TopoDS_Edge>(), Some<TopoDS_Face>());

  // BRepFilletAPI_MakeFillet
  new BRepFilletAPI_MakeFillet(Some<TopoDS_Shape>(), Some<ChFi3d_FilletShape>());
  (void)some<BRepFilletAPI_MakeFillet>().Edge(Number(), Number());
  (void)some<BRepFilletAPI_MakeFillet>().Add(Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeFillet>().Add(Number(), Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeFillet>().Add(Shared<Law_Function>(), Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeFillet>().Add(Some<NCollection_Array1<gp_Pnt2d>>(), Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeFillet>().Add(Number(), Number(), Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeFillet>().Build(Some<Message_ProgressRange>());
  (void)some<BRepFilletAPI_MakeFillet>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepFilletAPI_MakeFillet>().IsDeleted(Some<TopoDS_Shape>());
  (void)some<BRepFilletAPI_MakeFillet>().Modified(Some<TopoDS_Shape>());
  (void)some<BRepFilletAPI_MakeFillet>().Contour(Some<TopoDS_Edge>());
  (void)some<BRepFilletAPI_MakeFillet>().NbContours();
  (void)some<BRepFilletAPI_MakeFillet>().NbEdges(Number());

  // BRepGProp
  (void)BRepGProp::VolumePropertiesGK(Some<TopoDS_Shape>(), Some<GProp_GProps>(), Number(), Truth(), Truth(), Truth(), Truth(), Truth());
  (void)BRepGProp::VolumeProperties(Some<TopoDS_Shape>(), Some<GProp_GProps>(), Truth(), Truth(), Truth());
  (void)BRepGProp::VolumeProperties(Some<TopoDS_Shape>(), Some<GProp_GProps>(), Number(), Truth(), Truth());
  (void)BRepGProp::SurfaceProperties(Some<TopoDS_Shape>(), Some<GProp_GProps>(), Truth(), Truth());
  (void)BRepGProp::SurfaceProperties(Some<TopoDS_Shape>(), Some<GProp_GProps>(), Number(), Truth());
  (void)BRepGProp::LinearProperties(Some<TopoDS_Shape>(), Some<GProp_GProps>(), Truth(), Truth());

  // BRepGProp_Face
  new BRepGProp_Face(Some<TopoDS_Face>(), Truth());
  (void)some<BRepGProp_Face>().Bounds(Number(), Number(), Number(), Number());
  (void)some<BRepGProp_Face>().FirstParameter();
  (void)some<BRepGProp_Face>().LastParameter();
  (void)some<BRepGProp_Face>().Normal(Number(), Number(), Some<gp_Pnt>(), Some<gp_Vec>());

  // BRepLib
  (void)BRepLib::BuildCurves3d(Some<TopoDS_Shape>());
  (void)BRepLib::OrientClosedSolid(Some<TopoDS_Solid>());
  (void)BRepLib::SameParameter(Some<TopoDS_Shape>(), Number(), Truth());

  // BRepOffsetAPI_DraftAngle
  new BRepOffsetAPI_DraftAngle(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_DraftAngle>().Add(Some<TopoDS_Face>(), Some<gp_Dir>(), Number(), Some<gp_Pln>(), Truth());
  (void)some<BRepOffsetAPI_DraftAngle>().Build(Some<Message_ProgressRange>());
  (void)some<BRepOffsetAPI_DraftAngle>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_DraftAngle>().AddDone();
  (void)some<BRepOffsetAPI_DraftAngle>().ModifiedShape(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_DraftAngle>().Modified(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_DraftAngle>().Init(Some<TopoDS_Shape>());

  // BRepOffsetAPI_MakeFilling
  new BRepOffsetAPI_MakeFilling(Number(), Number(), Number(), Truth(), Number(), Number(), Number(), Number(), Number(), Number());
  (void)some<BRepOffsetAPI_MakeFilling>().IsDone();
  (void)some<BRepOffsetAPI_MakeFilling>().Add(Some<gp_Pnt>());
  (void)some<BRepOffsetAPI_MakeFilling>().Add(Some<TopoDS_Face>(), Some<GeomAbs_Shape>());
  (void)some<BRepOffsetAPI_MakeFilling>().Add(Some<TopoDS_Edge>(), Some<GeomAbs_Shape>(), Truth());
  (void)some<BRepOffsetAPI_MakeFilling>().Add(Some<TopoDS_Edge>(), Some<TopoDS_Face>(), Some<GeomAbs_Shape>(), Truth());
  (void)some<BRepOffsetAPI_MakeFilling>().Add(Number(), Number(), Some<TopoDS_Face>(), Some<GeomAbs_Shape>());
  (void)some<BRepOffsetAPI_MakeFilling>().Build(Some<Message_ProgressRange>());
  (void)some<BRepOffsetAPI_MakeFilling>().Generated(Some<TopoDS_Shape>());

  // BRepOffsetAPI_MakeOffsetShape
  new BRepOffsetAPI_MakeOffsetShape();
  (void)some<BRepOffsetAPI_MakeOffsetShape>().Build(Some<Message_ProgressRange>());
  (void)some<BRepOffsetAPI_MakeOffsetShape>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_MakeOffsetShape>().IsDeleted(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_MakeOffsetShape>().Modified(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_MakeOffsetShape>().PerformByJoin(Some<TopoDS_Shape>(), Number(), Number(), Some<BRepOffset_Mode>(), Truth(), Truth(), Some<GeomAbs_JoinType>(), Truth(), Some<Message_ProgressRange>());

  // BRepOffsetAPI_MakePipeShell
  new BRepOffsetAPI_MakePipeShell(Some<TopoDS_Wire>());
  (void)some<BRepOffsetAPI_MakePipeShell>().Add(Some<TopoDS_Shape>(), Truth(), Truth());
  (void)some<BRepOffsetAPI_MakePipeShell>().Add(Some<TopoDS_Shape>(), Some<TopoDS_Vertex>(), Truth(), Truth());
  (void)some<BRepOffsetAPI_MakePipeShell>().Build(Some<Message_ProgressRange>());
  (void)some<BRepOffsetAPI_MakePipeShell>().SetMode(Truth());
  (void)some<BRepOffsetAPI_MakePipeShell>().SetMode(Some<gp_Ax2>());
  (void)some<BRepOffsetAPI_MakePipeShell>().SetMode(Some<gp_Dir>());
  (void)some<BRepOffsetAPI_MakePipeShell>().SetMode(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_MakePipeShell>().MakeSolid();
  (void)some<BRepOffsetAPI_MakePipeShell>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_MakePipeShell>().FirstShape();
  (void)some<BRepOffsetAPI_MakePipeShell>().LastShape();
  (void)some<BRepOffsetAPI_MakePipeShell>().SetTransitionMode(Some<BRepBuilderAPI_TransitionMode>());
  (void)some<BRepOffsetAPI_MakePipeShell>().SetLaw(Some<TopoDS_Shape>(), Shared<Law_Function>(), Truth(), Truth());

  // BRepOffsetAPI_MakeThickSolid
  new BRepOffsetAPI_MakeThickSolid();
  (void)some<BRepOffsetAPI_MakeThickSolid>().Build(Some<Message_ProgressRange>());
  (void)some<BRepOffsetAPI_MakeThickSolid>().Modified(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_MakeThickSolid>().MakeThickSolidByJoin(Some<TopoDS_Shape>(), Some<NCollection_List<TopoDS_Shape>>(), Number(), Number(), Some<BRepOffset_Mode>(), Truth(), Truth(), Some<GeomAbs_JoinType>(), Truth(), Some<Message_ProgressRange>());

  // BRepOffsetAPI_ThruSections
  new BRepOffsetAPI_ThruSections(Truth(), Truth(), Number());
  (void)some<BRepOffsetAPI_ThruSections>().Build(Some<Message_ProgressRange>());
  (void)some<BRepOffsetAPI_ThruSections>().AddWire(Some<TopoDS_Wire>());
  (void)some<BRepOffsetAPI_ThruSections>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_ThruSections>().FirstShape();
  (void)some<BRepOffsetAPI_ThruSections>().LastShape();
  (void)some<BRepOffsetAPI_ThruSections>().AddVertex(Some<TopoDS_Vertex>());
  (void)some<BRepOffsetAPI_ThruSections>().CheckCompatibility(Truth());
  (void)some<BRepOffsetAPI_ThruSections>().GeneratedFace(Some<TopoDS_Shape>());
  (void)some<BRepOffsetAPI_ThruSections>().Init(Truth(), Truth(), Number());

  // BRepPrimAPI_MakeBox
  new BRepPrimAPI_MakeBox();
  new BRepPrimAPI_MakeBox(Some<gp_Pnt>(), Some<gp_Pnt>());
  new BRepPrimAPI_MakeBox(Number(), Number(), Number());
  new BRepPrimAPI_MakeBox(Some<gp_Pnt>(), Number(), Number(), Number());
  new BRepPrimAPI_MakeBox(Some<gp_Ax2>(), Number(), Number(), Number());
  (void)some<BRepPrimAPI_MakeBox>().Build(Some<Message_ProgressRange>());
  (void)some<BRepPrimAPI_MakeBox>().Solid();
  (void)some<BRepPrimAPI_MakeBox>().Init(Number(), Number(), Number());

  // BRepPrimAPI_MakeCylinder
  new BRepPrimAPI_MakeCylinder(Number(), Number(), Number());
  new BRepPrimAPI_MakeCylinder(Some<gp_Ax2>(), Number(), Number());
  (void)some<BRepPrimAPI_MakeOneAxis>().Face();
  (void)some<BRepPrimAPI_MakeOneAxis>().Build(Some<Message_ProgressRange>());
  (void)some<BRepPrimAPI_MakeCylinder>().Cylinder();
  (void)some<BRepPrimAPI_MakeOneAxis>().Solid();

  // BRepPrimAPI_MakePrism
  new BRepPrimAPI_MakePrism(Some<TopoDS_Shape>(), Some<gp_Vec>(), Truth(), Truth());
  new BRepPrimAPI_MakePrism(Some<TopoDS_Shape>(), Some<gp_Dir>(), Truth(), Truth(), Truth());
  (void)some<BRepPrimAPI_MakePrism>().Build(Some<Message_ProgressRange>());
  (void)some<BRepPrimAPI_MakePrism>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepPrimAPI_MakePrism>().FirstShape();
  (void)some<BRepPrimAPI_MakePrism>().LastShape();
  (void)some<BRepPrimAPI_MakePrism>().IsDeleted(Some<TopoDS_Shape>());

  // BRepPrimAPI_MakeRevol
  new BRepPrimAPI_MakeRevol(Some<TopoDS_Shape>(), Some<gp_Ax1>(), Truth());
  new BRepPrimAPI_MakeRevol(Some<TopoDS_Shape>(), Some<gp_Ax1>(), Number(), Truth());
  (void)some<BRepPrimAPI_MakeRevol>().Build(Some<Message_ProgressRange>());
  (void)some<BRepPrimAPI_MakeRevol>().Generated(Some<TopoDS_Shape>());
  (void)some<BRepPrimAPI_MakeRevol>().FirstShape();
  (void)some<BRepPrimAPI_MakeRevol>().LastShape();
  (void)some<BRepPrimAPI_MakeRevol>().IsDeleted(Some<TopoDS_Shape>());

  // BRepPrimAPI_MakeSphere
  new BRepPrimAPI_MakeSphere(Number(), Number());
  new BRepPrimAPI_MakeSphere(Some<gp_Pnt>(), Number());
  new BRepPrimAPI_MakeSphere(Some<gp_Ax2>(), Number());
  (void)some<BRepPrimAPI_MakeSphere>().Sphere();

  // BRepPrimAPI_MakeTorus
  new BRepPrimAPI_MakeTorus(Number(), Number(), Number());
  new BRepPrimAPI_MakeTorus(Some<gp_Ax2>(), Number(), Number());

  // BRepTools
  (void)BRepTools::OuterWire(Some<TopoDS_Face>());
  (void)BRepTools::UVBounds(Some<TopoDS_Face>(), Number(), Number(), Number(), Number());
  (void)BRepTools::RemoveInternals(Some<TopoDS_Shape>(), Truth());
  (void)BRepTools::Triangulation(Some<TopoDS_Shape>(), Number(), Truth());

  // BRep_Tool
  (void)BRep_Tool::Pnt(Some<TopoDS_Vertex>());
  (void)BRep_Tool::Surface(Some<TopoDS_Face>(), Some<TopLoc_Location>());
  (void)BRep_Tool::Surface(Some<TopoDS_Face>());
  (void)BRep_Tool::Degenerated(Some<TopoDS_Edge>());
  (void)BRep_Tool::Curve(Some<TopoDS_Edge>(), Some<TopLoc_Location>(), Number(), Number());
  (void)BRep_Tool::Curve(Some<TopoDS_Edge>(), Number(), Number());
  (void)BRep_Tool::Tolerance(Some<TopoDS_Face>());
  (void)BRep_Tool::Tolerance(Some<TopoDS_Edge>());
  (void)BRep_Tool::Tolerance(Some<TopoDS_Vertex>());
  (void)BRep_Tool::Triangulation(Some<TopoDS_Face>(), Some<TopLoc_Location>(), Number());

  // BndLib_Add2dCurve (replicad)
  (void)BndLib_Add2dCurve::Add(Shared<Adaptor2d_Curve2d>(), Number(), Some<Bnd_Box2d>());
  (void)BndLib_Add2dCurve::Add(Shared<Geom2d_Curve>(), Number(), Some<Bnd_Box2d>());
  (void)BndLib_Add2dCurve::Add(Shared<Adaptor2d_Curve2d>(), Number(), Number(), Number(), Some<Bnd_Box2d>());
  (void)BndLib_Add2dCurve::Add(Shared<Geom2d_Curve>(), Number(), Number(), Number(), Some<Bnd_Box2d>());

  // Bnd_Box
  new Bnd_Box();
  (void)some<Bnd_Box>().Add(Some<Bnd_Box>());
  (void)some<Bnd_Box>().Add(Some<gp_Pnt>());
  (void)some<Bnd_Box>().Add(Some<gp_Dir>());
  (void)some<Bnd_Box>().Add(Some<gp_Pnt>(), Some<gp_Dir>());
  (void)some<Bnd_Box>().Set(Some<gp_Pnt>(), Some<gp_Dir>());
  (void)some<Bnd_Box>().IsOut(Some<gp_Pnt>());
  (void)some<Bnd_Box>().IsOut(Some<gp_Pln>());
  (void)some<Bnd_Box>().IsOut(Some<Bnd_Box>());
  (void)some<Bnd_Box>().Enlarge(Number());
  (void)some<Bnd_Box>().Transformed(Some<gp_Trsf>());
  (void)some<Bnd_Box>().CornerMin();
  (void)some<Bnd_Box>().CornerMax();
  (void)some<Bnd_Box>().Update(Number(), Number(), Number(), Number(), Number(), Number());
  (void)some<Bnd_Box>().GetXMin();
  (void)some<Bnd_Box>().GetYMin();
  (void)some<Bnd_Box>().GetXMax();
  (void)some<Bnd_Box>().GetYMax();

  // Bnd_Box2d (replicad)
  new Bnd_Box2d();
  (void)some<Bnd_Box2d>().Add(Some<Bnd_Box2d>());
  (void)some<Bnd_Box2d>().Add(Some<gp_Pnt2d>());
  (void)some<Bnd_Box2d>().Add(Some<gp_Dir2d>());
  (void)some<Bnd_Box2d>().Add(Some<gp_Pnt2d>(), Some<gp_Dir2d>());
  (void)some<Bnd_Box2d>().Set(Some<gp_Pnt2d>(), Some<gp_Dir2d>());
  (void)some<Bnd_Box2d>().IsOut(Some<gp_Pnt2d>());
  (void)some<Bnd_Box2d>().IsOut(Some<Bnd_Box2d>());
  (void)some<Bnd_Box2d>().Enlarge(Number());
  (void)some<Bnd_Box2d>().Transformed(Some<gp_Trsf2d>());
  (void)some<Bnd_Box2d>().GetXMin();
  (void)some<Bnd_Box2d>().GetYMin();
  (void)some<Bnd_Box2d>().GetXMax();
  (void)some<Bnd_Box2d>().GetYMax();

  // GC_MakeArcOfCircle (replicad)
  new GC_MakeArcOfCircle(Some<gp_Pnt>(), Some<gp_Pnt>(), Some<gp_Pnt>());
  new GC_MakeArcOfCircle(Some<gp_Pnt>(), Some<gp_Vec>(), Some<gp_Pnt>());
  (void)some<GC_MakeArcOfCircle>().Value();
  (void)some<GC_Root>().IsDone();

  // GC_MakeArcOfCircle2d (replicad)
  new GC_MakeArcOfCircle2d(Some<gp_Pnt2d>(), Some<gp_Pnt2d>(), Some<gp_Pnt2d>());
  new GC_MakeArcOfCircle2d(Some<gp_Pnt2d>(), Some<gp_Vec2d>(), Some<gp_Pnt2d>());
  new GC_MakeArcOfCircle2d(Some<gp_Circ2d>(), Number(), Number(), Truth());
  new GC_MakeArcOfCircle2d(Some<gp_Circ2d>(), Some<gp_Pnt2d>(), Number(), Truth());
  new GC_MakeArcOfCircle2d(Some<gp_Circ2d>(), Some<gp_Pnt2d>(), Some<gp_Pnt2d>(), Truth());
  (void)some<GC_MakeArcOfCircle2d>().Value();

  // GC_MakeSegment2d (replicad)
  new GC_MakeSegment2d(Some<gp_Pnt2d>(), Some<gp_Pnt2d>());
  (void)some<GC_MakeSegment2d>().Value();

  // GProp_GProps
  new GProp_GProps();
  (void)some<GProp_GProps>().Mass();
  (void)some<GProp_GProps>().CentreOfMass();
  (void)some<GProp_GProps>().Add(Some<GProp_GProps>(), Number());

  // Geom2dAPI_ExtremaCurveCurve (replicad)
  new Geom2dAPI_ExtremaCurveCurve(Shared<Geom2d_Curve>(), Shared<Geom2d_Curve>(), Number(), Number(), Number(), Number());
  (void)some<Geom2dAPI_ExtremaCurveCurve>().LowerDistance();
  (void)some<Geom2dAPI_ExtremaCurveCurve>().LowerDistanceParameters(Number(), Number());

  // Geom2dAPI_InterCurveCurve (replicad)
  new Geom2dAPI_InterCurveCurve();
  (void)some<Geom2dAPI_InterCurveCurve>().NbPoints();
  (void)some<Geom2dAPI_InterCurveCurve>().Init(Shared<Geom2d_Curve>(), Shared<Geom2d_Curve>(), Number());
  (void)some<Geom2dAPI_InterCurveCurve>().NbSegments();
  (void)some<Geom2dAPI_InterCurveCurve>().Segment(Number(), Shared<Geom2d_Curve>(), Shared<Geom2d_Curve>());
  (void)some<Geom2dAPI_InterCurveCurve>().Point(Number());

  // Geom2dAPI_PointsToBSpline
  new Geom2dAPI_PointsToBSpline();
  (void)some<Geom2dAPI_PointsToBSpline>().IsDone();
  (void)some<Geom2dAPI_PointsToBSpline>().Curve();
  (void)some<Geom2dAPI_PointsToBSpline>().Init(Some<NCollection_Array1<gp_Pnt2d>>(), Number(), Number(), Some<GeomAbs_Shape>(), Number());
  (void)some<Geom2dAPI_PointsToBSpline>().Init(Some<NCollection_Array1<double>>(), Number(), Number(), Number(), Number(), Some<GeomAbs_Shape>(), Number());
  (void)some<Geom2dAPI_PointsToBSpline>().Init(Some<NCollection_Array1<gp_Pnt2d>>(), Number(), Number(), Number(), Number(), Some<GeomAbs_Shape>(), Number());

  // Geom2dAPI_ProjectPointOnCurve (replicad)
  new Geom2dAPI_ProjectPointOnCurve(Some<gp_Pnt2d>(), Shared<Geom2d_Curve>());
  (void)some<Geom2dAPI_ProjectPointOnCurve>().NbPoints();
  (void)some<Geom2dAPI_ProjectPointOnCurve>().LowerDistance();
  (void)some<Geom2dAPI_ProjectPointOnCurve>().NearestPoint();
  (void)some<Geom2dAPI_ProjectPointOnCurve>().LowerDistanceParameter();
  (void)some<Geom2dAPI_ProjectPointOnCurve>().Point(Number());

  // Geom2dAdaptor_Curve (replicad)
  new Geom2dAdaptor_Curve(Shared<Geom2d_Curve>());
  (void)some<Geom2dAdaptor_Curve>().ShallowCopy();

  // Geom2dConvert_ApproxCurve (replicad)
  new Geom2dConvert_ApproxCurve(Shared<Geom2d_Curve>(), Number(), Some<GeomAbs_Shape>(), Number(), Number());
  new Geom2dConvert_ApproxCurve(Shared<Adaptor2d_Curve2d>(), Number(), Some<GeomAbs_Shape>(), Number(), Number());
  (void)some<Geom2dConvert_ApproxCurve>().IsDone();
  (void)some<Geom2dConvert_ApproxCurve>().Curve();

  // Geom2d_BSplineCurve
  new Geom2d_BSplineCurve(Some<NCollection_Array1<gp_Pnt2d>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<int>>(), Number(), Truth());
  new Geom2d_BSplineCurve(Some<NCollection_Array1<gp_Pnt2d>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<int>>(), Number(), Truth());
  (void)some<Geom2d_BSplineCurve>().RemoveKnot(Number(), Number(), Number());
  (void)some<Geom2d_Curve>().Value(Number());
  (void)some<Geom2d_BSplineCurve>().FirstParameter();
  (void)some<Geom2d_BSplineCurve>().LastParameter();
  (void)some<Geom2d_Curve>().Reversed();
  (void)some<Geom2d_BSplineCurve>().IsPeriodic();
  (void)some<Geom2d_BSplineCurve>().SetNotPeriodic();
  (void)some<Geom2d_BSplineCurve>().Degree();
  (void)some<Geom2d_BSplineCurve>().NbKnots();
  (void)some<Geom2d_BSplineCurve>().IncreaseMultiplicity(Number(), Number(), Number());
  (void)some<Geom2d_BSplineCurve>().Pole(Number());
  (void)some<Geom2d_BSplineCurve>().IsRational();
  (void)some<Geom2d_BSplineCurve>().Weight(Number());
  (void)some<Geom2d_BSplineCurve>().Knot(Number());
  (void)some<Geom2d_BSplineCurve>().SetPole(Number(), Some<gp_Pnt2d>(), Number());
  (void)some<Geom2d_Geometry>().Transformed(Some<gp_Trsf2d>());
  (void)some<Geom2d_Geometry>().Rotate(Some<gp_Pnt2d>(), Number());
  (void)some<Geom2d_BSplineCurve>().IsClosed();
  (void)some<Geom2d_Curve>().Period();
  (void)some<Geom2d_Curve>().D1(Number(), Some<gp_Pnt2d>(), Some<gp_Vec2d>());
  (void)some<Geom2d_BSplineCurve>().Copy();
  (void)some<Geom2d_BSplineCurve>().Reverse();
  (void)some<Geom2d_BSplineCurve>().Poles();
  (void)some<Geom2d_BSplineCurve>().Segment(Number(), Number(), Number());
  (void)some<Geom2d_BSplineCurve>().Knots();
  (void)some<Geom2d_BSplineCurve>().Multiplicities();

  // Geom2d_BezierCurve (replicad)
  new Geom2d_BezierCurve(Some<NCollection_Array1<gp_Pnt2d>>());
  new Geom2d_BezierCurve(Shared<Geom2d_BezierCurve>());
  (void)some<Geom2d_BezierCurve>().FirstParameter();
  (void)some<Geom2d_BezierCurve>().LastParameter();
  (void)some<Geom2d_BezierCurve>().IsPeriodic();
  (void)some<Geom2d_BezierCurve>().Degree();
  (void)some<Geom2d_BezierCurve>().Pole(Number());
  (void)some<Geom2d_BezierCurve>().IsRational();
  (void)some<Geom2d_BezierCurve>().Weight(Number());
  (void)some<Geom2d_BezierCurve>().SetPole(Number(), Some<gp_Pnt2d>(), Number());
  (void)some<Geom2d_BezierCurve>().IsClosed();
  (void)some<Geom2d_BezierCurve>().Copy();
  (void)some<Geom2d_BezierCurve>().Reverse();
  (void)some<Geom2d_BezierCurve>().Poles();
  (void)some<Geom2d_BezierCurve>().Segment(Number(), Number());
  (void)some<Geom2d_BezierCurve>().Knots();
  (void)some<Geom2d_BezierCurve>().Multiplicities();

  // Geom2d_Circle (replicad)
  new Geom2d_Circle(Some<gp_Circ2d>());
  (void)some<Geom2d_Circle>().FirstParameter();
  (void)some<Geom2d_Circle>().LastParameter();
  (void)some<Geom2d_Conic>().Location();
  (void)some<Geom2d_Circle>().IsPeriodic();
  (void)some<Geom2d_Conic>().Position();
  (void)some<Geom2d_Circle>().Radius();
  (void)some<Geom2d_Circle>().IsClosed();
  (void)some<Geom2d_Circle>().Copy();
  (void)some<Geom2d_Conic>().Reverse();

  // Geom2d_OffsetCurve (replicad)
  new Geom2d_OffsetCurve(Shared<Geom2d_Curve>(), Number(), Truth());
  (void)some<Geom2d_OffsetCurve>().FirstParameter();
  (void)some<Geom2d_OffsetCurve>().LastParameter();
  (void)some<Geom2d_OffsetCurve>().IsPeriodic();
  (void)some<Geom2d_OffsetCurve>().IsClosed();
  (void)some<Geom2d_OffsetCurve>().Period();
  (void)some<Geom2d_OffsetCurve>().Copy();
  (void)some<Geom2d_OffsetCurve>().Reverse();

  // Geom2d_TrimmedCurve (replicad)
  new Geom2d_TrimmedCurve(Shared<Geom2d_Curve>(), Number(), Number(), Truth(), Truth());
  (void)some<Geom2d_TrimmedCurve>().FirstParameter();
  (void)some<Geom2d_TrimmedCurve>().LastParameter();
  (void)some<Geom2d_TrimmedCurve>().IsPeriodic();
  (void)some<Geom2d_TrimmedCurve>().IsClosed();
  (void)some<Geom2d_TrimmedCurve>().Period();
  (void)some<Geom2d_TrimmedCurve>().Copy();
  (void)some<Geom2d_TrimmedCurve>().Reverse();
  (void)some<Geom2d_TrimmedCurve>().SetTrim(Number(), Number(), Truth(), Truth());

  // GeomAPI_PointsToBSpline (replicad)
  new GeomAPI_PointsToBSpline();
  (void)some<GeomAPI_PointsToBSpline>().IsDone();
  (void)some<GeomAPI_PointsToBSpline>().Curve();
  (void)some<GeomAPI_PointsToBSpline>().Init(Some<NCollection_Array1<gp_Pnt>>(), Number(), Number(), Some<GeomAbs_Shape>(), Number());
  (void)some<GeomAPI_PointsToBSpline>().Init(Some<NCollection_Array1<gp_Pnt>>(), Number(), Number(), Number(), Number(), Some<GeomAbs_Shape>(), Number());

  // GeomAPI_PointsToBSplineSurface
  new GeomAPI_PointsToBSplineSurface();
  (void)some<GeomAPI_PointsToBSplineSurface>().Surface();
  (void)some<GeomAPI_PointsToBSplineSurface>().IsDone();
  (void)some<GeomAPI_PointsToBSplineSurface>().Init(Some<NCollection_Array2<gp_Pnt>>(), Number(), Number(), Some<GeomAbs_Shape>(), Number());
  (void)some<GeomAPI_PointsToBSplineSurface>().Init(Some<NCollection_Array2<gp_Pnt>>(), Number(), Number(), Number(), Number(), Some<GeomAbs_Shape>(), Number());
  (void)some<GeomAPI_PointsToBSplineSurface>().Interpolate(Some<NCollection_Array2<gp_Pnt>>(), Truth());

  // GeomAPI_ProjectPointOnSurf
  new GeomAPI_ProjectPointOnSurf(Some<gp_Pnt>(), Shared<Geom_Surface>(), Some<Extrema_ExtAlgo>());
  new GeomAPI_ProjectPointOnSurf(Some<gp_Pnt>(), Shared<Geom_Surface>(), Number(), Some<Extrema_ExtAlgo>());
  new GeomAPI_ProjectPointOnSurf(Some<gp_Pnt>(), Shared<Geom_Surface>(), Number(), Number(), Number(), Number(), Some<Extrema_ExtAlgo>());
  (void)some<GeomAPI_ProjectPointOnSurf>().IsDone();
  (void)some<GeomAPI_ProjectPointOnSurf>().Perform(Some<gp_Pnt>());
  (void)some<GeomAPI_ProjectPointOnSurf>().NbPoints();
  (void)some<GeomAPI_ProjectPointOnSurf>().LowerDistance();
  (void)some<GeomAPI_ProjectPointOnSurf>().LowerDistanceParameters(Number(), Number());
  (void)some<GeomAPI_ProjectPointOnSurf>().NearestPoint();
  (void)some<GeomAPI_ProjectPointOnSurf>().Init(Some<gp_Pnt>(), Shared<Geom_Surface>(), Some<Extrema_ExtAlgo>());
  (void)some<GeomAPI_ProjectPointOnSurf>().Init(Some<gp_Pnt>(), Shared<Geom_Surface>(), Number(), Number(), Number(), Number(), Some<Extrema_ExtAlgo>());
  (void)some<GeomAPI_ProjectPointOnSurf>().Init(Shared<Geom_Surface>(), Number(), Number(), Number(), Number(), Number(), Some<Extrema_ExtAlgo>());
  (void)some<GeomAPI_ProjectPointOnSurf>().Point(Number());

  // GeomConvert
  (void)GeomConvert::CurveToBSplineCurve(Shared<Geom_Curve>(), Some<Convert_ParameterisationType>());

  // GeomLib (replicad)
  (void)GeomLib::GTransform(Shared<Geom2d_Curve>(), Some<gp_GTrsf2d>());

  // Geom_BSplineCurve
  new Geom_BSplineCurve(Some<NCollection_Array1<gp_Pnt>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<int>>(), Number(), Truth());
  new Geom_BSplineCurve(Some<NCollection_Array1<gp_Pnt>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<int>>(), Number(), Truth(), Truth());
  (void)some<Geom_BSplineCurve>().RemoveKnot(Number(), Number(), Number());
  (void)some<Geom_Curve>().Value(Number());
  (void)some<Geom_BSplineCurve>().FirstParameter();
  (void)some<Geom_BSplineCurve>().LastParameter();
  (void)some<Geom_Curve>().Reversed();
  (void)some<Geom_BSplineCurve>().IsPeriodic();
  (void)some<Geom_BSplineCurve>().SetNotPeriodic();
  (void)some<Geom_BSplineCurve>().Degree();
  (void)some<Geom_BSplineCurve>().NbKnots();
  (void)some<Geom_BSplineCurve>().IncreaseMultiplicity(Number(), Number(), Number());
  (void)some<Geom_BSplineCurve>().Pole(Number());
  (void)some<Geom_BSplineCurve>().IsRational();
  (void)some<Geom_BSplineCurve>().Weight(Number());
  (void)some<Geom_BSplineCurve>().Knot(Number());
  (void)some<Geom_BSplineCurve>().SetPole(Number(), Some<gp_Pnt>(), Number());
  (void)some<Geom_Geometry>().Transformed(Some<gp_Trsf>());
  (void)some<Geom_Geometry>().Rotate(Some<gp_Ax1>(), Number());
  (void)some<Geom_BSplineCurve>().IsClosed();
  (void)some<Geom_Curve>().Period();
  (void)some<Geom_Curve>().D1(Number(), Some<gp_Pnt>(), Some<gp_Vec>());
  (void)some<Geom_BSplineCurve>().Copy();
  (void)some<Geom_BSplineCurve>().Reverse();
  (void)some<Geom_BSplineCurve>().Poles();
  (void)some<Geom_BSplineCurve>().Segment(Number(), Number(), Number());
  (void)some<Geom_BSplineCurve>().Knots();
  (void)some<Geom_BSplineCurve>().Multiplicities();

  // Geom_BSplineSurface
  new Geom_BSplineSurface(Some<NCollection_Array2<gp_Pnt>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<int>>(), Some<NCollection_Array1<int>>(), Number(), Number(), Truth(), Truth());
  new Geom_BSplineSurface(Some<NCollection_Array2<gp_Pnt>>(), Some<NCollection_Array2<double>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<double>>(), Some<NCollection_Array1<int>>(), Some<NCollection_Array1<int>>(), Number(), Number(), Truth(), Truth());
  (void)some<Geom_BSplineSurface>().VDegree();
  (void)some<Geom_BSplineSurface>().NbVKnots();
  (void)some<Geom_BSplineSurface>().VMultiplicity(Number());
  (void)some<Geom_Surface>().Value(Number(), Number());
  (void)some<Geom_BSplineSurface>().IsURational();
  (void)some<Geom_BSplineSurface>().IsVRational();
  (void)some<Geom_BSplineSurface>().IsUPeriodic();
  (void)some<Geom_BSplineSurface>().IsVPeriodic();
  (void)some<Geom_BSplineSurface>().NbUKnots();
  (void)some<Geom_BSplineSurface>().UDegree();
  (void)some<Geom_BSplineSurface>().Bounds(Number(), Number(), Number(), Number());
  (void)some<Geom_BSplineSurface>().Pole(Number(), Number());
  (void)some<Geom_Surface>().UPeriod();
  (void)some<Geom_Surface>().VPeriod();
  (void)some<Geom_BSplineSurface>().NbUPoles();
  (void)some<Geom_BSplineSurface>().NbVPoles();
  (void)some<Geom_BSplineSurface>().UKnotSequence();
  (void)some<Geom_BSplineSurface>().VKnotSequence();
  (void)some<Geom_BSplineSurface>().SetPole(Number(), Number(), Some<gp_Pnt>());
  (void)some<Geom_BSplineSurface>().UKnot(Number());
  (void)some<Geom_BSplineSurface>().VKnot(Number());
  (void)some<Geom_BSplineSurface>().EvalD2(Number(), Number());
  (void)some<Geom_Surface>().D0(Number(), Number(), Some<gp_Pnt>());
  (void)some<Geom_BSplineSurface>().Copy();
  (void)some<Geom_BSplineSurface>().Poles();

  // Geom_CylindricalSurface
  new Geom_CylindricalSurface(Some<gp_Ax3>(), Number());
  (void)some<Geom_CylindricalSurface>().IsUPeriodic();
  (void)some<Geom_CylindricalSurface>().IsVPeriodic();
  (void)some<Geom_CylindricalSurface>().Bounds(Number(), Number(), Number(), Number());
  (void)some<Geom_ElementarySurface>().Location();
  (void)some<Geom_CylindricalSurface>().Cylinder();
  (void)some<Geom_ElementarySurface>().Position();
  (void)some<Geom_CylindricalSurface>().Radius();
  (void)some<Geom_ElementarySurface>().Axis();
  (void)some<Geom_CylindricalSurface>().EvalD2(Number(), Number());
  (void)some<Geom_CylindricalSurface>().Copy();

  // Geom_TrimmedCurve
  new Geom_TrimmedCurve(Shared<Geom_Curve>(), Number(), Number(), Truth(), Truth());
  (void)some<Geom_TrimmedCurve>().FirstParameter();
  (void)some<Geom_TrimmedCurve>().LastParameter();
  (void)some<Geom_TrimmedCurve>().IsPeriodic();
  (void)some<Geom_TrimmedCurve>().IsClosed();
  (void)some<Geom_TrimmedCurve>().Period();
  (void)some<Geom_TrimmedCurve>().Copy();
  (void)some<Geom_TrimmedCurve>().Reverse();
  (void)some<Geom_TrimmedCurve>().SetTrim(Number(), Number(), Truth(), Truth());

  // HLRAlgo_Projector (replicad)
  new HLRAlgo_Projector(Some<gp_Ax2>());
  (void)some<HLRAlgo_Projector>().Transformation();

  // HLRBRep_Algo (replicad)
  new HLRBRep_Algo();
  (void)some<HLRBRep_Algo>().Add(Some<TopoDS_Shape>(), Shared<Standard_Transient>(), Number());
  (void)some<HLRBRep_Algo>().Add(Some<TopoDS_Shape>(), Number());
  (void)some<HLRBRep_InternalAlgo>().NbShapes();
  (void)some<HLRBRep_InternalAlgo>().Projector(Some<HLRAlgo_Projector>());
  (void)some<HLRBRep_InternalAlgo>().Update();
  (void)some<HLRBRep_InternalAlgo>().Hide();

  // HLRBRep_HLRToShape (replicad)
  new HLRBRep_HLRToShape(Shared<HLRBRep_Algo>());
  (void)some<HLRBRep_HLRToShape>().VCompound();
  (void)some<HLRBRep_HLRToShape>().Rg1LineVCompound();
  (void)some<HLRBRep_HLRToShape>().OutLineVCompound();
  (void)some<HLRBRep_HLRToShape>().HCompound();
  (void)some<HLRBRep_HLRToShape>().Rg1LineHCompound();
  (void)some<HLRBRep_HLRToShape>().OutLineHCompound();

  // Interface_Static
  (void)Interface_Static::SetIVal(Text(), Number());
  (void)Interface_Static::SetCVal(Text(), Text());

  // Law_Linear
  new Law_Linear();
  (void)some<Law_Linear>().Value(Number());
  (void)some<Law_Linear>().Set(Number(), Number(), Number(), Number());
  (void)some<Law_Linear>().D1(Number(), Number(), Number());

  // Message_ProgressRange
  new Message_ProgressRange();
  (void)some<Message_ProgressRange>().More();

  // NCollection_Array1<double>
  new NCollection_Array1<double>(Number(), Number());
  (void)some<NCollection_Array1<double>>().SetValue(Number(), Number());
  (void)some<NCollection_Array1<double>>().Value(Number());
  (void)some<NCollection_Array1<double>>().Size();
  (void)some<NCollection_Array1<double>>().First();
  (void)some<NCollection_Array1<double>>().Init(Number());
  (void)some<NCollection_Array1<double>>().Lower();
  (void)some<NCollection_Array1<double>>().Upper();

  // NCollection_Array1<gp_Pnt>
  new NCollection_Array1<gp_Pnt>(Number(), Number());
  (void)some<NCollection_Array1<gp_Pnt>>().SetValue(Number(), Some<gp_Pnt>());
  (void)some<NCollection_Array1<gp_Pnt>>().Value(Number());
  (void)some<NCollection_Array1<gp_Pnt>>().Size();
  (void)some<NCollection_Array1<gp_Pnt>>().First();
  (void)some<NCollection_Array1<gp_Pnt>>().Init(Some<gp_Pnt>());
  (void)some<NCollection_Array1<gp_Pnt>>().Lower();
  (void)some<NCollection_Array1<gp_Pnt>>().Upper();

  // NCollection_Array1<gp_Pnt2d>
  new NCollection_Array1<gp_Pnt2d>(Number(), Number());
  (void)some<NCollection_Array1<gp_Pnt2d>>().SetValue(Number(), Some<gp_Pnt2d>());
  (void)some<NCollection_Array1<gp_Pnt2d>>().Value(Number());
  (void)some<NCollection_Array1<gp_Pnt2d>>().Size();
  (void)some<NCollection_Array1<gp_Pnt2d>>().First();
  (void)some<NCollection_Array1<gp_Pnt2d>>().Init(Some<gp_Pnt2d>());
  (void)some<NCollection_Array1<gp_Pnt2d>>().Lower();
  (void)some<NCollection_Array1<gp_Pnt2d>>().Upper();

  // NCollection_Array1<int>
  new NCollection_Array1<int>(Number(), Number());
  (void)some<NCollection_Array1<int>>().SetValue(Number(), Number());
  (void)some<NCollection_Array1<int>>().Value(Number());
  (void)some<NCollection_Array1<int>>().Size();
  (void)some<NCollection_Array1<int>>().First();
  (void)some<NCollection_Array1<int>>().Init(Number());
  (void)some<NCollection_Array1<int>>().Lower();
  (void)some<NCollection_Array1<int>>().Upper();

  // NCollection_Array2<double>
  new NCollection_Array2<double>(Number(), Number(), Number(), Number());
  (void)some<NCollection_Array2<double>>().SetValue(Number(), Number(), Number());
  (void)some<NCollection_Array2<double>>().Size();

  // NCollection_Array2<gp_Pnt>
  new NCollection_Array2<gp_Pnt>(Number(), Number(), Number(), Number());
  (void)some<NCollection_Array2<gp_Pnt>>().SetValue(Number(), Number(), Some<gp_Pnt>());
  (void)some<NCollection_Array2<gp_Pnt>>().Size();

  // NCollection_List<TopoDS_Shape>
  new NCollection_List<TopoDS_Shape>();
  new NCollection_List<TopoDS_Shape>(Some<NCollection_List<TopoDS_Shape>>());
  (void)some<NCollection_List<TopoDS_Shape>>().Append(Some<TopoDS_Shape>());
  (void)some<NCollection_List<TopoDS_Shape>>().Append(Some<NCollection_List<TopoDS_Shape>>());
  (void)some<NCollection_BaseList>().Size();
  (void)some<NCollection_List<TopoDS_Shape>>().First();
  (void)some<NCollection_List<TopoDS_Shape>>().RemoveFirst();
  (void)some<NCollection_List<TopoDS_Shape>>().Reverse();

  // Quantity_ColorRGBA
  new Quantity_ColorRGBA(Number(), Number(), Number(), Number());

  // STEPCAFControl_Writer
  new STEPCAFControl_Writer(Shared<XSControl_WorkSession>(), Truth());
  (void)some<STEPCAFControl_Writer>().Perform(Shared<TDocStd_Document>(), Text(), Some<Message_ProgressRange>());
  (void)some<STEPCAFControl_Writer>().SetNameMode(Truth());
  (void)some<STEPCAFControl_Writer>().SetColorMode(Truth());
  (void)some<STEPCAFControl_Writer>().SetLayerMode(Truth());
  (void)some<STEPCAFControl_Writer>().Init(Shared<XSControl_WorkSession>(), Truth());

  // STEPControl_Reader
  new STEPControl_Reader();
  (void)some<XSControl_Reader>().Shape(Number());
  (void)some<STEPControl_Reader>().ReadFile(Text());
  (void)some<XSControl_Reader>().TransferRoots(Some<Message_ProgressRange>());
  (void)some<XSControl_Reader>().OneShape();
  (void)some<STEPControl_Reader>().StepModel();
  (void)some<XSControl_Reader>().NbShapes();
  (void)some<XSControl_Reader>().TransferEntity(Shared<Standard_Transient>(), Some<Message_ProgressRange>());

  // ShapeFix_Face
  new ShapeFix_Face(Some<TopoDS_Face>());
  (void)some<ShapeFix_Face>().Face();
  (void)some<ShapeFix_Face>().Add(Some<TopoDS_Wire>());
  (void)some<ShapeFix_Face>().Perform(Some<Message_ProgressRange>());
  (void)some<ShapeFix_Face>().Init(Some<TopoDS_Face>());
  (void)some<ShapeFix_Face>().Init(Shared<Geom_Surface>(), Number(), Truth());
  (void)some<ShapeFix_Face>().FixOrientation();

  // ShapeFix_Solid
  new ShapeFix_Solid();
  (void)some<ShapeFix_Solid>().Shape();
  (void)some<ShapeFix_Solid>().Perform(Some<Message_ProgressRange>());
  (void)some<ShapeFix_Solid>().SolidFromShell(Some<TopoDS_Shell>());
  (void)some<ShapeFix_Solid>().Solid();
  (void)some<ShapeFix_Solid>().Init(Some<TopoDS_Solid>());

  // ShapeUpgrade_UnifySameDomain
  new ShapeUpgrade_UnifySameDomain(Some<TopoDS_Shape>(), Truth(), Truth(), Truth());
  (void)some<ShapeUpgrade_UnifySameDomain>().Shape();
  (void)some<ShapeUpgrade_UnifySameDomain>().Build();
  (void)some<ShapeUpgrade_UnifySameDomain>().SetLinearTolerance(Number());
  (void)some<ShapeUpgrade_UnifySameDomain>().SetAngularTolerance(Number());
  (void)some<ShapeUpgrade_UnifySameDomain>().KeepShape(Some<TopoDS_Shape>());

  // TCollection_ExtendedString
  new TCollection_ExtendedString(Text(), Truth());
  (void)some<TCollection_ExtendedString>().Value(Number());

  // TDataStd_Name
  (void)TDataStd_Name::Set(Some<TDF_Label>(), Some<TCollection_ExtendedString>());
  (void)some<TDF_Attribute>().IsValid();

  // TDocStd_Document
  new TDocStd_Document(Some<TCollection_ExtendedString>());
  (void)some<TDocStd_Document>().Main();
  (void)some<TDocStd_Document>().IsValid();
  (void)some<CDM_Document>().Update();

  // TopExp_Explorer
  new TopExp_Explorer(Some<TopoDS_Shape>(), Some<TopAbs_ShapeEnum>(), Some<TopAbs_ShapeEnum>());
  (void)some<TopExp_Explorer>().Value();
  (void)some<TopExp_Explorer>().More();
  (void)some<TopExp_Explorer>().Next();
  (void)some<TopExp_Explorer>().Current();
  (void)some<TopExp_Explorer>().Init(Some<TopoDS_Shape>(), Some<TopAbs_ShapeEnum>(), Some<TopAbs_ShapeEnum>());

  // TopLoc_Location
  new TopLoc_Location();
  new TopLoc_Location(Some<TopLoc_Location>());
  new TopLoc_Location(Some<gp_Trsf>());
  (void)some<TopLoc_Location>().IsIdentity();
  (void)some<TopLoc_Location>().Transformation();
  (void)some<TopLoc_Location>().Inverted();

  // TopoDS
  (void)TopoDS::Edge(Some<TopoDS_Shape>());
  (void)TopoDS::Vertex(Some<TopoDS_Shape>());
  (void)TopoDS::Face(Some<TopoDS_Shape>());
  (void)TopoDS::Wire(Some<TopoDS_Shape>());
  (void)TopoDS::Shell(Some<TopoDS_Shape>());
  (void)TopoDS::Solid(Some<TopoDS_Shape>());
  (void)TopoDS::Compound(Some<TopoDS_Shape>());

  // TopoDS_Builder
  new TopoDS_Builder();
  (void)some<TopoDS_Builder>().Add(Some<TopoDS_Shape>(), Some<TopoDS_Shape>());
  (void)some<TopoDS_Builder>().MakeCompound(Some<TopoDS_Compound>());
  (void)some<TopoDS_Builder>().MakeShell(Some<TopoDS_Shell>());

  // TopoDS_Compound
  new TopoDS_Compound();
  (void)some<TopoDS_Shape>().Reversed();
  (void)some<TopoDS_Shape>().IsSame(Some<TopoDS_Shape>());
  (void)some<TopoDS_Shape>().Orientation();
  (void)some<TopoDS_Shape>().Oriented(Some<TopAbs_Orientation>());
  (void)some<TopoDS_Shape>().IsNull();
  (void)some<TopoDS_Shape>().Located(Some<TopLoc_Location>(), Truth());
  (void)some<TopoDS_Shape>().ShapeType();
  (void)some<TopoDS_Shape>().Location();
  (void)some<TopoDS_Shape>().IsPartner(Some<TopoDS_Shape>());
  (void)some<TopoDS_Shape>().Modified(Truth());
  (void)some<TopoDS_Shape>().Reverse();

  // TopoDS_Shell
  new TopoDS_Shell();

  // XCAFDoc_DocumentTool
  (void)XCAFDoc_DocumentTool::Set(Some<TDF_Label>(), Truth());
  (void)XCAFDoc_DocumentTool::ShapeTool(Some<TDF_Label>());
  (void)XCAFDoc_DocumentTool::ColorTool(Some<TDF_Label>());

  // XCAFDoc_ShapeTool
  (void)some<XCAFDoc_ShapeTool>().NewShape();
  (void)some<XCAFDoc_ShapeTool>().UpdateAssemblies();
  (void)XCAFDoc_ShapeTool::SetAutoNaming(Truth());
  (void)some<XCAFDoc_ShapeTool>().AddShape(Some<TopoDS_Shape>(), Truth(), Truth());
  (void)some<XCAFDoc_ShapeTool>().AddSubShape(Some<TDF_Label>(), Some<TopoDS_Shape>());
  (void)some<XCAFDoc_ShapeTool>().AddComponent(Some<TDF_Label>(), Some<TDF_Label>(), Some<TopLoc_Location>());
  (void)some<XCAFDoc_ShapeTool>().AddComponent(Some<TDF_Label>(), Some<TopoDS_Shape>(), Truth());

  // XSControl_WorkSession
  new XSControl_WorkSession();
  (void)some<IFSelect_WorkSession>().ReadFile(Text());

  // gp_Ax1
  new gp_Ax1(Some<gp_Pnt>(), Some<gp_Dir>());
  new gp_Ax1(Some<gp_Pnt>(), Some<gp_Dir::D>());
  (void)some<gp_Ax1>().Reversed();
  (void)some<gp_Ax1>().Location();
  (void)some<gp_Ax1>().Direction();
  (void)some<gp_Ax1>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Ax1>().Rotate(Some<gp_Ax1>(), Number());
  (void)some<gp_Ax1>().Reverse();

  // gp_Ax2
  new gp_Ax2();
  new gp_Ax2(Some<gp_Pnt>(), Some<gp_Dir>());
  new gp_Ax2(Some<gp_Pnt>(), Some<gp_Dir::D>());
  new gp_Ax2(Some<gp_Pnt>(), Some<gp_Dir>(), Some<gp_Dir>());
  new gp_Ax2(Some<gp_Pnt>(), Some<gp_Dir::D>(), Some<gp_Dir::D>());
  (void)some<gp_Ax2>().Location();
  (void)some<gp_Ax2>().Direction();
  (void)some<gp_Ax2>().XDirection();
  (void)some<gp_Ax2>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Ax2>().Axis();
  (void)some<gp_Ax2>().Rotate(Some<gp_Ax1>(), Number());
  (void)some<gp_Ax2>().YDirection();

  // gp_Ax3
  new gp_Ax3();
  new gp_Ax3(Some<gp_Pnt>(), Some<gp_Dir>());
  new gp_Ax3(Some<gp_Pnt>(), Some<gp_Dir::D>());
  new gp_Ax3(Some<gp_Pnt>(), Some<gp_Dir>(), Some<gp_Dir>());
  new gp_Ax3(Some<gp_Pnt>(), Some<gp_Dir::D>(), Some<gp_Dir::D>());
  (void)some<gp_Ax3>().Location();
  (void)some<gp_Ax3>().Direction();
  (void)some<gp_Ax3>().XDirection();
  (void)some<gp_Ax3>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Ax3>().Axis();
  (void)some<gp_Ax3>().Rotate(Some<gp_Ax1>(), Number());
  (void)some<gp_Ax3>().YDirection();

  // gp_Circ
  new gp_Circ(Some<gp_Ax2>(), Number());
  (void)some<gp_Circ>().Location();
  (void)some<gp_Circ>().Position();
  (void)some<gp_Circ>().Radius();
  (void)some<gp_Circ>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Circ>().Axis();
  (void)some<gp_Circ>().Rotate(Some<gp_Ax1>(), Number());

  // gp_Circ2d (replicad)
  new gp_Circ2d(Some<gp_Ax22d>(), Number());
  new gp_Circ2d(Some<gp_Ax2d>(), Number(), Truth());
  (void)some<gp_Circ2d>().Reversed();
  (void)some<gp_Circ2d>().Location();
  (void)some<gp_Circ2d>().Position();
  (void)some<gp_Circ2d>().Radius();
  (void)some<gp_Circ2d>().Transformed(Some<gp_Trsf2d>());
  (void)some<gp_Circ2d>().Axis();
  (void)some<gp_Circ2d>().Rotate(Some<gp_Pnt2d>(), Number());
  (void)some<gp_Circ2d>().Reverse();
  (void)some<gp_Circ2d>().IsDirect();

  // gp_Dir
  new gp_Dir();
  new gp_Dir(Some<gp_Dir::D>());
  new gp_Dir(Some<gp_Vec>());
  new gp_Dir(Some<gp_XYZ>());
  new gp_Dir(Some<gp_Dir>());
  new gp_Dir(Number(), Number(), Number());
  (void)some<gp_Dir>().X();
  (void)some<gp_Dir>().Y();
  (void)some<gp_Dir>().Z();
  (void)some<gp_Dir>().Reversed();
  (void)some<gp_Dir>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Dir>().Crossed(Some<gp_Dir>());
  (void)some<gp_Dir>().Dot(Some<gp_Dir>());
  (void)some<gp_Dir>().Rotate(Some<gp_Ax1>(), Number());
  (void)some<gp_Dir>().XYZ();
  (void)some<gp_Dir>().Reverse();

  // gp_GTrsf2d (replicad)
  new gp_GTrsf2d(Some<gp_Trsf2d>());
  (void)some<gp_GTrsf2d>().SetValue(Number(), Number(), Number());
  (void)some<gp_GTrsf2d>().Value(Number(), Number());
  (void)some<gp_GTrsf2d>().Inverted();
  (void)some<gp_GTrsf2d>().Transformed(Some<gp_XY>());
  (void)some<gp_GTrsf2d>().Invert();

  // gp_Pln
  new gp_Pln(Some<gp_Pnt>(), Some<gp_Dir>());
  (void)some<gp_Pln>().Location();
  (void)some<gp_Pln>().Position();
  (void)some<gp_Pln>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Pln>().Axis();
  (void)some<gp_Pln>().Rotate(Some<gp_Ax1>(), Number());

  // gp_Pnt
  new gp_Pnt();
  new gp_Pnt(Some<gp_XYZ>());
  new gp_Pnt(Number(), Number(), Number());
  (void)some<gp_Pnt>().X();
  (void)some<gp_Pnt>().Y();
  (void)some<gp_Pnt>().Z();
  (void)some<gp_Pnt>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Pnt>().Rotate(Some<gp_Ax1>(), Number());
  (void)some<gp_Pnt>().XYZ();

  // gp_Pnt2d
  new gp_Pnt2d();
  new gp_Pnt2d(Number(), Number());
  (void)some<gp_Pnt2d>().X();
  (void)some<gp_Pnt2d>().Y();
  (void)some<gp_Pnt2d>().Transformed(Some<gp_Trsf2d>());
  (void)some<gp_Pnt2d>().Rotate(Some<gp_Pnt2d>(), Number());

  // gp_Trsf
  new gp_Trsf();
  (void)some<gp_Trsf>().Value(Number(), Number());
  (void)some<gp_Trsf>().SetValues(Number(), Number(), Number(), Number(), Number(), Number(), Number(), Number(), Number(), Number(), Number(), Number());
  (void)some<gp_Trsf>().Inverted();
  (void)some<gp_Trsf>().SetRotation(Some<gp_Ax1>(), Number());
  (void)some<gp_Trsf>().Invert();
  (void)some<gp_Trsf>().SetTranslation(Some<gp_Vec>());
  (void)some<gp_Trsf>().SetScale(Some<gp_Pnt>(), Number());
  (void)some<gp_Trsf>().SetTransformation(Some<gp_Ax3>(), Some<gp_Ax3>());

  // gp_Trsf2d (replicad)
  new gp_Trsf2d();
  (void)some<gp_Trsf2d>().Value(Number(), Number());
  (void)some<gp_Trsf2d>().Inverted();
  (void)some<gp_Trsf2d>().SetRotation(Some<gp_Pnt2d>(), Number());
  (void)some<gp_Trsf2d>().Invert();
  (void)some<gp_Trsf2d>().SetTranslation(Some<gp_Vec2d>());
  (void)some<gp_Trsf2d>().SetScale(Some<gp_Pnt2d>(), Number());
  (void)some<gp_Trsf2d>().SetTransformation(Some<gp_Ax2d>(), Some<gp_Ax2d>());

  // gp_Vec
  new gp_Vec();
  new gp_Vec(Some<gp_Dir>());
  new gp_Vec(Some<gp_XYZ>());
  new gp_Vec(Some<gp_Pnt>(), Some<gp_Pnt>());
  new gp_Vec(Number(), Number(), Number());
  (void)some<gp_Vec>().X();
  (void)some<gp_Vec>().Y();
  (void)some<gp_Vec>().Z();
  (void)some<gp_Vec>().Add(Some<gp_Vec>());
  (void)some<gp_Vec>().Reversed();
  (void)some<gp_Vec>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Vec>().Crossed(Some<gp_Vec>());
  (void)some<gp_Vec>().Dot(Some<gp_Vec>());
  (void)some<gp_Vec>().Subtracted(Some<gp_Vec>());
  (void)some<gp_Vec>().Added(Some<gp_Vec>());
  (void)some<gp_Vec>().Rotate(Some<gp_Ax1>(), Number());
  (void)some<gp_Vec>().XYZ();
  (void)some<gp_Vec>().Magnitude();
  (void)some<gp_Vec>().Normalize();
  (void)some<gp_Vec>().Normalized();
  (void)some<gp_Vec>().Reverse();

  // gp_Vec2d (replicad)
  new gp_Vec2d();
  new gp_Vec2d(Number(), Number());
  new gp_Vec2d(Some<gp_Pnt2d>(), Some<gp_Pnt2d>());
  (void)some<gp_Vec2d>().X();
  (void)some<gp_Vec2d>().Y();
  (void)some<gp_Vec2d>().Add(Some<gp_Vec2d>());
  (void)some<gp_Vec2d>().Reversed();
  (void)some<gp_Vec2d>().Transformed(Some<gp_Trsf2d>());
  (void)some<gp_Vec2d>().Crossed(Some<gp_Vec2d>());
  (void)some<gp_Vec2d>().Dot(Some<gp_Vec2d>());
  (void)some<gp_Vec2d>().Subtracted(Some<gp_Vec2d>());
  (void)some<gp_Vec2d>().Added(Some<gp_Vec2d>());
  (void)some<gp_Vec2d>().Magnitude();
  (void)some<gp_Vec2d>().Normalize();
  (void)some<gp_Vec2d>().Normalized();
  (void)some<gp_Vec2d>().Reverse();

  // Adaptor2d_Curve2d (answered)
  (void)some<Adaptor2d_Curve2d>().BSpline();
  (void)some<Adaptor2d_Curve2d>().Value(Number());
  (void)some<Adaptor2d_Curve2d>().FirstParameter();
  (void)some<Adaptor2d_Curve2d>().LastParameter();
  (void)some<Adaptor2d_Curve2d>().GetType();
  (void)some<Adaptor2d_Curve2d>().IsPeriodic();
  (void)some<Adaptor2d_Curve2d>().Degree();
  (void)some<Adaptor2d_Curve2d>().NbKnots();
  (void)some<Adaptor2d_Curve2d>().IsRational();
  (void)some<Adaptor2d_Curve2d>().IsClosed();
  (void)some<Adaptor2d_Curve2d>().Period();
  (void)some<Adaptor2d_Curve2d>().D1(Number(), Some<gp_Pnt2d>(), Some<gp_Vec2d>());
  (void)some<Adaptor2d_Curve2d>().Bezier();
  (void)some<Adaptor2d_Curve2d>().Circle();
  (void)some<Adaptor2d_Curve2d>().ShallowCopy();

  // Adaptor3d_Curve (answered)
  (void)some<Adaptor3d_Curve>().BSpline();
  (void)some<Adaptor3d_Curve>().FirstParameter();
  (void)some<Adaptor3d_Curve>().LastParameter();
  (void)some<Adaptor3d_Curve>().GetType();
  (void)some<Adaptor3d_Curve>().IsPeriodic();
  (void)some<Adaptor3d_Curve>().Degree();
  (void)some<Adaptor3d_Curve>().NbKnots();
  (void)some<Adaptor3d_Curve>().IsRational();
  (void)some<Adaptor3d_Curve>().IsClosed();
  (void)some<Adaptor3d_Curve>().Period();
  (void)some<Adaptor3d_Curve>().Bezier();
  (void)some<Adaptor3d_Curve>().Circle();
  (void)some<Adaptor3d_Curve>().ShallowCopy();

  // Adaptor3d_Surface (answered)
  (void)some<Adaptor3d_Surface>().VDegree();
  (void)some<Adaptor3d_Surface>().NbVKnots();
  (void)some<Adaptor3d_Surface>().BSpline();
  (void)some<Adaptor3d_Surface>().FirstVParameter();
  (void)some<Adaptor3d_Surface>().LastVParameter();
  (void)some<Adaptor3d_Surface>().FirstUParameter();
  (void)some<Adaptor3d_Surface>().LastUParameter();
  (void)some<Adaptor3d_Surface>().IsURational();
  (void)some<Adaptor3d_Surface>().IsVRational();
  (void)some<Adaptor3d_Surface>().IsUPeriodic();
  (void)some<Adaptor3d_Surface>().IsVPeriodic();
  (void)some<Adaptor3d_Surface>().NbUKnots();
  (void)some<Adaptor3d_Surface>().UDegree();
  (void)some<Adaptor3d_Surface>().GetType();
  (void)some<Adaptor3d_Surface>().Cylinder();
  (void)some<Adaptor3d_Surface>().Sphere();
  (void)some<Adaptor3d_Surface>().Direction();
  (void)some<Adaptor3d_Surface>().UPeriod();
  (void)some<Adaptor3d_Surface>().VPeriod();
  (void)some<Adaptor3d_Surface>().NbUPoles();
  (void)some<Adaptor3d_Surface>().NbVPoles();
  (void)some<Adaptor3d_Surface>().UContinuity();
  (void)some<Adaptor3d_Surface>().VContinuity();
  (void)some<Adaptor3d_Surface>().EvalD2(Number(), Number());
  (void)some<Adaptor3d_Surface>().Bezier();
  (void)some<Adaptor3d_Surface>().ShallowCopy();

  // Geom2d_Curve (answered)
  (void)some<Geom2d_Curve>().FirstParameter();
  (void)some<Geom2d_Curve>().LastParameter();
  (void)some<Geom2d_Curve>().IsPeriodic();
  (void)some<Geom2d_Curve>().IsClosed();
  (void)some<Geom2d_Geometry>().Copy();
  (void)some<Geom2d_Curve>().Reverse();

  // Geom2d_Geometry (answered)
  (void)sizeof(Geom2d_Geometry);

  // Geom_BezierCurve (answered)
  (void)some<Geom_BezierCurve>().FirstParameter();
  (void)some<Geom_BezierCurve>().LastParameter();
  (void)some<Geom_BezierCurve>().IsPeriodic();
  (void)some<Geom_BezierCurve>().Degree();
  (void)some<Geom_BezierCurve>().Pole(Number());
  (void)some<Geom_BezierCurve>().IsRational();
  (void)some<Geom_BezierCurve>().Weight(Number());
  (void)some<Geom_BezierCurve>().SetPole(Number(), Some<gp_Pnt>(), Number());
  (void)some<Geom_BezierCurve>().IsClosed();
  (void)some<Geom_BezierCurve>().Copy();
  (void)some<Geom_BezierCurve>().Reverse();
  (void)some<Geom_BezierCurve>().Poles();
  (void)some<Geom_BezierCurve>().Segment(Number(), Number());
  (void)some<Geom_BezierCurve>().Knots();
  (void)some<Geom_BezierCurve>().Multiplicities();

  // Geom_Curve (answered)
  (void)some<Geom_Curve>().FirstParameter();
  (void)some<Geom_Curve>().LastParameter();
  (void)some<Geom_Curve>().IsPeriodic();
  (void)some<Geom_Curve>().IsClosed();
  (void)some<Geom_Geometry>().Copy();
  (void)some<Geom_Curve>().Reverse();

  // Geom_Geometry (answered)
  (void)sizeof(Geom_Geometry);

  // Geom_Surface (answered)
  (void)some<Geom_Surface>().IsUPeriodic();
  (void)some<Geom_Surface>().IsVPeriodic();
  (void)some<Geom_Surface>().Bounds(Number(), Number(), Number(), Number());
  (void)some<Geom_Surface>().EvalD2(Number(), Number());

  // Poly_Triangle (answered)
  (void)some<Poly_Triangle>().Value(Number());
  (void)some<Poly_Triangle>().Set(Number(), Number());

  // Poly_Triangulation (answered)
  (void)some<Poly_Triangulation>().NbNodes();
  (void)some<Poly_Triangulation>().Node(Number());
  (void)some<Poly_Triangulation>().NbTriangles();
  (void)some<Poly_Triangulation>().Triangle(Number());
  (void)some<Poly_Triangulation>().Copy();

  // Standard_Transient (answered)
  (void)sizeof(Standard_Transient);

  // StepData_StepModel (answered)
  (void)some<Interface_InterfaceModel>().Number(Shared<Standard_Transient>());
  (void)some<Interface_InterfaceModel>().Value(Number());
  (void)some<Interface_InterfaceModel>().NbEntities();
  (void)some<Interface_InterfaceModel>().TypeName(Shared<Standard_Transient>(), Truth());
  (void)some<StepData_StepModel>().IdentLabel(Shared<Standard_Transient>());

  // TDF_Label (answered)
  (void)some<TDF_Label>().IsNull();

  // TopoDS_Edge (answered)
  (void)sizeof(TopoDS_Edge);

  // TopoDS_Face (answered)
  (void)sizeof(TopoDS_Face);

  // TopoDS_Shape (answered)
  (void)sizeof(TopoDS_Shape);

  // TopoDS_Solid (answered)
  (void)sizeof(TopoDS_Solid);

  // TopoDS_Vertex (answered)
  (void)sizeof(TopoDS_Vertex);

  // TopoDS_Wire (answered)
  (void)sizeof(TopoDS_Wire);

  // XCAFDoc_ColorTool (answered)
  (void)XCAFDoc_ColorTool::SetAutoNaming(Truth());
  (void)some<XCAFDoc_ColorTool>().SetColor(Some<TDF_Label>(), Some<TDF_Label>(), Some<XCAFDoc_ColorType>());
  (void)some<XCAFDoc_ColorTool>().SetColor(Some<TDF_Label>(), Some<Quantity_Color>(), Some<XCAFDoc_ColorType>());
  (void)some<XCAFDoc_ColorTool>().SetColor(Some<TDF_Label>(), Some<Quantity_ColorRGBA>(), Some<XCAFDoc_ColorType>());
  (void)some<XCAFDoc_ColorTool>().SetColor(Some<TopoDS_Shape>(), Some<TDF_Label>(), Some<XCAFDoc_ColorType>());
  (void)some<XCAFDoc_ColorTool>().SetColor(Some<TopoDS_Shape>(), Some<Quantity_Color>(), Some<XCAFDoc_ColorType>());
  (void)some<XCAFDoc_ColorTool>().SetColor(Some<TopoDS_Shape>(), Some<Quantity_ColorRGBA>(), Some<XCAFDoc_ColorType>());

  // gp_Ax22d (answered)
  (void)some<gp_Ax22d>().Location();
  (void)some<gp_Ax22d>().XDirection();
  (void)some<gp_Ax22d>().Transformed(Some<gp_Trsf2d>());
  (void)some<gp_Ax22d>().Rotate(Some<gp_Pnt2d>(), Number());
  (void)some<gp_Ax22d>().YDirection();

  // gp_Cylinder (answered)
  (void)some<gp_Cylinder>().Location();
  (void)some<gp_Cylinder>().Position();
  (void)some<gp_Cylinder>().Radius();
  (void)some<gp_Cylinder>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Cylinder>().Axis();
  (void)some<gp_Cylinder>().Rotate(Some<gp_Ax1>(), Number());

  // gp_Dir2d (answered)
  (void)some<gp_Dir2d>().X();
  (void)some<gp_Dir2d>().Y();
  (void)some<gp_Dir2d>().Reversed();
  (void)some<gp_Dir2d>().Transformed(Some<gp_Trsf2d>());
  (void)some<gp_Dir2d>().Crossed(Some<gp_Dir2d>());
  (void)some<gp_Dir2d>().Dot(Some<gp_Dir2d>());
  (void)some<gp_Dir2d>().Reverse();

  // gp_Sphere (answered)
  (void)some<gp_Sphere>().Location();
  (void)some<gp_Sphere>().Position();
  (void)some<gp_Sphere>().Radius();
  (void)some<gp_Sphere>().Transformed(Some<gp_Trsf>());
  (void)some<gp_Sphere>().Rotate(Some<gp_Ax1>(), Number());

  // gp_XY (answered)
  (void)some<gp_XY>().X();
  (void)some<gp_XY>().Y();
  (void)some<gp_XY>().Add(Some<gp_XY>());
  (void)some<gp_XY>().Reversed();
  (void)some<gp_XY>().Crossed(Some<gp_XY>());
  (void)some<gp_XY>().Dot(Some<gp_XY>());
  (void)some<gp_XY>().Subtracted(Some<gp_XY>());
  (void)some<gp_XY>().Added(Some<gp_XY>());
  (void)some<gp_XY>().Normalize();
  (void)some<gp_XY>().Normalized();
  (void)some<gp_XY>().Reverse();

  // gp_XYZ (answered)
  (void)some<gp_XYZ>().X();
  (void)some<gp_XYZ>().Y();
  (void)some<gp_XYZ>().Z();
  (void)some<gp_XYZ>().Add(Some<gp_XYZ>());
  (void)some<gp_XYZ>().Reversed();
  (void)some<gp_XYZ>().Crossed(Some<gp_XYZ>());
  (void)some<gp_XYZ>().Dot(Some<gp_XYZ>());
  (void)some<gp_XYZ>().Subtracted(Some<gp_XYZ>());
  (void)some<gp_XYZ>().Added(Some<gp_XYZ>());
  (void)some<gp_XYZ>().Normalize();
  (void)some<gp_XYZ>().Normalized();
  (void)some<gp_XYZ>().Reverse();

  // Meshing, which the adapter reaches only through C++ of the bindings' build
  new BRepMesh_IncrementalMesh(Some<TopoDS_Shape>(), Number(), Truth(), Number(), Truth());
  (void)BRep_Tool::Triangulation(Some<TopoDS_Face>(), Some<TopLoc_Location>());
  (void)BRep_Tool::PolygonOnTriangulation(Some<TopoDS_Edge>(), Shared<Poly_Triangulation>(), Some<TopLoc_Location>());
  some<Poly_Triangulation>().ComputeNormals();
}
