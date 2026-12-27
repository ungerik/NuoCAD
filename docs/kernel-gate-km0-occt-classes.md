# OCCT classes that today's kernel adapter uses

Written by `scripts/kernel/occt-classes.ts` from `src/kernel/` and from replicad's source. Do not edit: run
`bun scripts/kernel/occt-classes.ts` again. What the list is for and what it leaves out is in
[kernel-gate-km0-measuring.md](kernel-gate-km0-measuring.md), "The OCCT classes today's adapter uses".

The columns name the constructors (`new`) and methods of a class that the code calls. The source does not say of which
class an object is, so a method counts for every class that has one of its name: a few are listed that are never called.

## Named in the adapter: 87 classes

The number is how many lines of the adapter's source name the class.

| Class | Named by | Called |
|---|---|---|
| `BRepAdaptor_Curve` | adapter (3), replicad | `new`, `Edge`, `BSpline`, `Value`, `FirstParameter`, `LastParameter`, `GetType`, `Curve`, `IsPeriodic`, `Degree`, `NbKnots`, `IsRational`, `IsClosed`, `Period`, `D1`, `Bezier`, `Circle`, `ShallowCopy` |
| `BRepAdaptor_Curve2d` | adapter (1) | `new`, `Edge`, `BSpline`, `Value`, `Face`, `FirstParameter`, `LastParameter`, `GetType`, `Curve`, `IsPeriodic`, `Degree`, `NbKnots`, `IsRational`, `IsClosed`, `Period`, `D1`, `Bezier`, `Circle`, `ShallowCopy` |
| `BRepAdaptor_Surface` | adapter (20), replicad | `new`, `VDegree`, `NbVKnots`, `BSpline`, `Value`, `FirstVParameter`, `LastVParameter`, `FirstUParameter`, `LastUParameter`, `IsURational`, `IsVRational`, `Face`, `Surface`, `IsUPeriodic`, `IsVPeriodic`, `NbUKnots`, `UDegree`, `GetType`, `Cylinder`, `Sphere`, `Direction`, `UPeriod`, `VPeriod`, `NbUPoles`, `NbVPoles`, `UContinuity`, `VContinuity`, `EvalD2`, `D0`, `Bezier`, `ShallowCopy` |
| `BRepAlgoAPI_BuilderAlgo` | adapter (1) | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `SetArguments`, `SetRunParallel`, `HasErrors`, `SimplifyResult`, `SetFuzzyValue`, `IsDeleted`, `Modified`, `SetToFillHistory`, `SetGlue` |
| `BRepAlgoAPI_Common` | adapter (5), replicad | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `SetArguments`, `SetTools`, `SetRunParallel`, `HasErrors`, `SimplifyResult`, `SetFuzzyValue`, `IsDeleted`, `Modified`, `SetToFillHistory`, `SetGlue` |
| `BRepAlgoAPI_Cut` | adapter (5), replicad | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `SetArguments`, `SetTools`, `SetRunParallel`, `HasErrors`, `SimplifyResult`, `SetFuzzyValue`, `IsDeleted`, `Modified`, `SetToFillHistory`, `SetGlue` |
| `BRepAlgoAPI_Fuse` | adapter (3) | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `SetArguments`, `SetTools`, `SetRunParallel`, `HasErrors`, `SimplifyResult`, `SetFuzzyValue`, `IsDeleted`, `Modified`, `SetToFillHistory`, `SetGlue` |
| `BRepAlgoAPI_Section` | adapter (2) | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `SetArguments`, `SetTools`, `SetRunParallel`, `HasErrors`, `SimplifyResult`, `SetFuzzyValue`, `IsDeleted`, `Modified`, `SetToFillHistory`, `SetGlue` |
| `BRepAlgoAPI_Splitter` | adapter (4), replicad | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `SetArguments`, `SetTools`, `SetRunParallel`, `HasErrors`, `SimplifyResult`, `SetFuzzyValue`, `IsDeleted`, `Modified`, `SetToFillHistory`, `SetGlue` |
| `BRepBndLib` | adapter (4), replicad | `Add`, `AddOptimal` |
| `BRepBuilderAPI_MakeEdge` | adapter (7), replicad | `new`, `Edge`, `Shape`, `IsDone`, `Build`, `Generated`, `IsDeleted`, `Modified`, `Init`, `Error` |
| `BRepBuilderAPI_MakeFace` | adapter (22), replicad | `new`, `Shape`, `Face`, `IsDone`, `Add`, `Build`, `Generated`, `IsDeleted`, `Modified`, `Init`, `Error` |
| `BRepBuilderAPI_MakeSolid` | adapter (6) | `new`, `Shape`, `IsDone`, `Add`, `Build`, `Generated`, `Solid`, `IsDeleted`, `Modified` |
| `BRepBuilderAPI_MakeVertex` | adapter (9), replicad | `new`, `Vertex`, `Shape`, `IsDone`, `Build`, `Generated`, `IsDeleted`, `Modified` |
| `BRepBuilderAPI_MakeWire` | adapter (6), replicad | `new`, `Edge`, `Vertex`, `Shape`, `IsDone`, `Add`, `Build`, `Wire`, `Generated`, `IsDeleted`, `Modified`, `Error` |
| `BRepBuilderAPI_Sewing` | adapter (11) | `new`, `Add`, `Perform`, `SewedShape`, `NbFreeEdges`, `ModifiedSubShape`, `Modified`, `Init` |
| `BRepBuilderAPI_Transform` | adapter (5), replicad | `new`, `Shape`, `IsDone`, `Perform`, `Build`, `Generated`, `ModifiedShape`, `IsDeleted`, `Modified` |
| `BRepCheck_Analyzer` | adapter (3) | `new`, `IsValid`, `Init` |
| `BRepExtrema_DistShapeShape` | adapter (9), replicad | `new`, `Value`, `InnerSolution`, `IsDone`, `NbSolution`, `PointOnShape1`, `PointOnShape2`, `Perform`, `ParOnEdgeS1`, `LoadS1`, `LoadS2` |
| `BRepFilletAPI_MakeChamfer` | adapter (2), replicad | `new`, `Edge`, `Shape`, `IsDone`, `Add`, `Build`, `SetMode`, `Generated`, `IsDeleted`, `Modified`, `Contour`, `NbContours`, `NbEdges`, `AddDA` |
| `BRepFilletAPI_MakeFillet` | adapter (2), replicad | `new`, `Edge`, `Shape`, `IsDone`, `Add`, `Build`, `Generated`, `IsDeleted`, `Modified`, `Contour`, `NbContours`, `NbEdges` |
| `BRepGProp` | adapter (6), replicad | `VolumePropertiesGK`, `VolumeProperties`, `SurfaceProperties`, `LinearProperties` |
| `BRepGProp_Face` | adapter (3), replicad | `new`, `Bounds`, `FirstParameter`, `LastParameter`, `Normal` |
| `BRepLib` | adapter (6), replicad | `BuildCurves3d`, `OrientClosedSolid`, `SameParameter` |
| `BRepOffsetAPI_DraftAngle` | adapter (2) | `new`, `Shape`, `IsDone`, `Add`, `Build`, `Generated`, `AddDone`, `ModifiedShape`, `IsDeleted`, `Modified`, `Init` |
| `BRepOffsetAPI_MakeFilling` | adapter (4) | `new`, `Shape`, `IsDone`, `Add`, `Build`, `Generated`, `IsDeleted`, `Modified` |
| `BRepOffsetAPI_MakeOffsetShape` | adapter (2) | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `IsDeleted`, `Modified`, `PerformByJoin` |
| `BRepOffsetAPI_MakePipeShell` | adapter (3) | `new`, `Shape`, `IsDone`, `Add`, `Build`, `SetMode`, `MakeSolid`, `Generated`, `FirstShape`, `LastShape`, `SetTransitionMode`, `IsDeleted`, `Modified`, `SetLaw` |
| `BRepOffsetAPI_MakeThickSolid` | adapter (1), replicad | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `IsDeleted`, `Modified`, `PerformByJoin`, `MakeThickSolidByJoin` |
| `BRepOffsetAPI_ThruSections` | adapter (6), replicad | `new`, `Shape`, `IsDone`, `Build`, `AddWire`, `Generated`, `FirstShape`, `LastShape`, `AddVertex`, `CheckCompatibility`, `GeneratedFace`, `IsDeleted`, `Modified`, `Init` |
| `BRepPrimAPI_MakeBox` | adapter (3) | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `Solid`, `IsDeleted`, `Modified`, `Init` |
| `BRepPrimAPI_MakeCylinder` | adapter (1) | `new`, `Shape`, `Face`, `IsDone`, `Build`, `Generated`, `Cylinder`, `Solid`, `IsDeleted`, `Modified` |
| `BRepPrimAPI_MakePrism` | adapter (2), replicad | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `FirstShape`, `LastShape`, `IsDeleted`, `Modified` |
| `BRepPrimAPI_MakeRevol` | adapter (2) | `new`, `Shape`, `IsDone`, `Build`, `Generated`, `FirstShape`, `LastShape`, `IsDeleted`, `Modified` |
| `BRepPrimAPI_MakeSphere` | adapter (1) | `new`, `Shape`, `Face`, `IsDone`, `Build`, `Generated`, `Sphere`, `Solid`, `IsDeleted`, `Modified` |
| `BRepPrimAPI_MakeTorus` | adapter (1) | `new`, `Shape`, `Face`, `IsDone`, `Build`, `Generated`, `Solid`, `IsDeleted`, `Modified` |
| `BRepTools` | adapter (15), replicad | `OuterWire`, `UVBounds`, `RemoveInternals`, `Triangulation` |
| `BRep_Tool` | adapter (29), replicad | `Pnt`, `Surface`, `Degenerated`, `Curve`, `Tolerance`, `Triangulation` |
| `Bnd_Box` | adapter (3), replicad | `new`, `Add`, `Set`, `IsOut`, `Enlarge`, `Transformed`, `CornerMin`, `CornerMax`, `Update`, `GetXMin`, `GetYMin`, `GetXMax`, `GetYMax` |
| `GProp_GProps` | adapter (4), replicad | `new`, `Mass`, `CentreOfMass`, `Add` |
| `Geom2dAPI_PointsToBSpline` | adapter (1) | `new`, `IsDone`, `Curve`, `Init` |
| `Geom2d_BSplineCurve` | adapter (1), replicad | `new`, `RemoveKnot`, `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `SetNotPeriodic`, `Degree`, `NbKnots`, `IncreaseMultiplicity`, `Pole`, `IsRational`, `Weight`, `Knot`, `SetPole`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse`, `Poles`, `Segment`, `Knots`, `Multiplicities` |
| `GeomAPI_PointsToBSplineSurface` | adapter (1) | `new`, `Surface`, `IsDone`, `Init`, `Interpolate` |
| `GeomAPI_ProjectPointOnSurf` | adapter (6), replicad | `new`, `IsDone`, `Perform`, `NbPoints`, `LowerDistance`, `LowerDistanceParameters`, `NearestPoint`, `Init`, `Point` |
| `GeomConvert` | adapter (1) | `CurveToBSplineCurve` |
| `Geom_BSplineCurve` | adapter (4) | `new`, `RemoveKnot`, `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `SetNotPeriodic`, `Degree`, `NbKnots`, `IncreaseMultiplicity`, `Pole`, `IsRational`, `Weight`, `Knot`, `SetPole`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse`, `Poles`, `Segment`, `Knots`, `Multiplicities` |
| `Geom_BSplineSurface` | adapter (4) | `new`, `VDegree`, `NbVKnots`, `VMultiplicity`, `Value`, `IsURational`, `IsVRational`, `IsUPeriodic`, `IsVPeriodic`, `NbUKnots`, `UDegree`, `Bounds`, `Pole`, `UPeriod`, `VPeriod`, `NbUPoles`, `NbVPoles`, `UKnotSequence`, `VKnotSequence`, `SetPole`, `UKnot`, `VKnot`, `Transformed`, `EvalD2`, `Rotate`, `D0`, `Copy`, `Poles` |
| `Geom_CylindricalSurface` | adapter (1) | `new`, `Value`, `IsUPeriodic`, `IsVPeriodic`, `Bounds`, `Location`, `Cylinder`, `Position`, `Radius`, `UPeriod`, `VPeriod`, `Transformed`, `Axis`, `EvalD2`, `Rotate`, `D0`, `Copy` |
| `Geom_TrimmedCurve` | adapter (1) | `new`, `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse`, `SetTrim` |
| `Interface_Static` | adapter (5) | `SetIVal`, `SetCVal` |
| `Law_Linear` | adapter (1) | `new`, `Value`, `Set`, `D1` |
| `Message_ProgressRange` | adapter (43) | `new`, `More` |
| `NCollection_Array1<double>` | adapter (8) | `new`, `SetValue`, `Value`, `Size`, `First`, `Init`, `Lower`, `Upper` |
| `NCollection_Array1<gp_Pnt>` | adapter (2), replicad | `new`, `SetValue`, `Value`, `Size`, `First`, `Init`, `Lower`, `Upper` |
| `NCollection_Array1<gp_Pnt2d>` | adapter (2) | `new`, `SetValue`, `Value`, `Size`, `First`, `Init`, `Lower`, `Upper` |
| `NCollection_Array1<int>` | adapter (5) | `new`, `SetValue`, `Value`, `Size`, `First`, `Init`, `Lower`, `Upper` |
| `NCollection_Array2<double>` | adapter (1) | `new`, `SetValue`, `Size` |
| `NCollection_Array2<gp_Pnt>` | adapter (3) | `new`, `SetValue`, `Size` |
| `NCollection_List<TopoDS_Shape>` | adapter (13), replicad | `new`, `Append`, `Size`, `First`, `RemoveFirst`, `Reverse` |
| `Quantity_ColorRGBA` | adapter (1) | `new` |
| `STEPCAFControl_Writer` | adapter (1) | `new`, `Perform`, `SetNameMode`, `SetColorMode`, `SetLayerMode`, `Init` |
| `STEPControl_Reader` | adapter (2) | `new`, `Shape`, `ReadFile`, `TransferRoots`, `OneShape`, `StepModel`, `NbShapes`, `TransferEntity` |
| `ShapeFix_Face` | adapter (4) | `new`, `Face`, `Add`, `Perform`, `Init`, `FixOrientation` |
| `ShapeFix_Solid` | adapter (6) | `new`, `Shape`, `Perform`, `SolidFromShell`, `Solid`, `Init` |
| `ShapeUpgrade_UnifySameDomain` | adapter (2), replicad | `new`, `Shape`, `Build`, `SetLinearTolerance`, `SetAngularTolerance`, `KeepShape` |
| `TCollection_ExtendedString` | adapter (1) | `new`, `SetValue`, `Value` |
| `TDataStd_Name` | adapter (4) | `Set`, `IsValid` |
| `TDocStd_Document` | adapter (1) | `new`, `Main`, `IsValid`, `Update` |
| `TopExp_Explorer` | adapter (8), replicad | `new`, `Value`, `More`, `Next`, `Current`, `Init` |
| `TopLoc_Location` | adapter (7) | `new`, `IsIdentity`, `Transformation`, `Inverted` |
| `TopoDS` | adapter (78), replicad | `Edge`, `Vertex`, `Face`, `Wire`, `Shell`, `Solid`, `Compound` |
| `TopoDS_Builder` | adapter (3), replicad | `new`, `Add`, `MakeCompound`, `MakeShell` |
| `TopoDS_Compound` | adapter (3), replicad | `new`, `Reversed`, `IsSame`, `Orientation`, `Oriented`, `IsNull`, `Located`, `ShapeType`, `Location`, `IsPartner`, `Modified`, `Reverse` |
| `TopoDS_Shell` | adapter (1) | `new`, `Reversed`, `IsSame`, `Orientation`, `Oriented`, `IsNull`, `Located`, `ShapeType`, `Location`, `IsPartner`, `Modified`, `Reverse` |
| `XCAFDoc_DocumentTool` | adapter (2) | `Set`, `ShapeTool`, `ColorTool`, `IsValid` |
| `XCAFDoc_ShapeTool` | adapter (1) | `NewShape`, `UpdateAssemblies`, `SetAutoNaming`, `AddShape`, `AddSubShape`, `AddComponent`, `IsValid` |
| `XSControl_WorkSession` | adapter (1) | `new`, `ReadFile` |
| `gp_Ax1` | adapter (2), replicad | `new`, `Reversed`, `Location`, `Direction`, `Transformed`, `Rotate`, `Reverse` |
| `gp_Ax2` | adapter (6), replicad | `new`, `Location`, `Direction`, `XDirection`, `Transformed`, `Axis`, `Rotate`, `YDirection` |
| `gp_Ax3` | adapter (1), replicad | `new`, `Location`, `Direction`, `XDirection`, `Transformed`, `Axis`, `Rotate`, `YDirection` |
| `gp_Circ` | adapter (1), replicad | `new`, `Location`, `Position`, `Radius`, `Transformed`, `Axis`, `Rotate` |
| `gp_Dir` | adapter (17), replicad | `new`, `X`, `Y`, `Z`, `Reversed`, `Transformed`, `Crossed`, `Dot`, `Rotate`, `XYZ`, `Reverse` |
| `gp_Pln` | adapter (5), replicad | `new`, `Location`, `Position`, `Transformed`, `Axis`, `Rotate` |
| `gp_Pnt` | adapter (40), replicad | `new`, `X`, `Y`, `Z`, `Transformed`, `Rotate`, `XYZ` |
| `gp_Pnt2d` | adapter (2), replicad | `new`, `X`, `Y`, `Transformed`, `Rotate` |
| `gp_Trsf` | adapter (6), replicad | `new`, `Value`, `SetValues`, `Inverted`, `SetRotation`, `Invert`, `SetTranslation`, `SetScale`, `SetTransformation` |
| `gp_Vec` | adapter (5), replicad | `new`, `X`, `Y`, `Z`, `Add`, `Reversed`, `Transformed`, `Crossed`, `Dot`, `Subtracted`, `Added`, `Rotate`, `XYZ`, `Magnitude`, `Normalize`, `Normalized`, `Reverse` |

## Named only by the replicad functions the adapter calls: 24 classes

| Class | Called |
|---|---|
| `BRepAdaptor_CompCurve` | `new`, `Edge`, `BSpline`, `Value`, `FirstParameter`, `LastParameter`, `GetType`, `Wire`, `IsPeriodic`, `Degree`, `NbKnots`, `IsRational`, `IsClosed`, `Period`, `D1`, `Bezier`, `Circle`, `ShallowCopy` |
| `BndLib_Add2dCurve` | `Add` |
| `Bnd_Box2d` | `new`, `Add`, `Set`, `IsOut`, `Enlarge`, `Transformed`, `GetXMin`, `GetYMin`, `GetXMax`, `GetYMax` |
| `GC_MakeArcOfCircle` | `new`, `Value`, `IsDone` |
| `GC_MakeArcOfCircle2d` | `new`, `Value`, `IsDone` |
| `GC_MakeSegment2d` | `new`, `Value`, `IsDone` |
| `Geom2dAPI_ExtremaCurveCurve` | `new`, `LowerDistance`, `LowerDistanceParameters` |
| `Geom2dAPI_InterCurveCurve` | `new`, `NbPoints`, `Init`, `NbSegments`, `Segment`, `Point` |
| `Geom2dAPI_ProjectPointOnCurve` | `new`, `NbPoints`, `LowerDistance`, `NearestPoint`, `LowerDistanceParameter`, `Point` |
| `Geom2dAdaptor_Curve` | `new`, `BSpline`, `Value`, `FirstParameter`, `LastParameter`, `GetType`, `Curve`, `IsPeriodic`, `Degree`, `NbKnots`, `IsRational`, `IsClosed`, `Period`, `D1`, `Bezier`, `Circle`, `ShallowCopy` |
| `Geom2dConvert_ApproxCurve` | `new`, `IsDone`, `Curve` |
| `Geom2d_BezierCurve` | `new`, `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `Degree`, `Pole`, `IsRational`, `Weight`, `SetPole`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse`, `Poles`, `Segment`, `Knots`, `Multiplicities` |
| `Geom2d_Circle` | `new`, `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `Location`, `IsPeriodic`, `Position`, `Radius`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse` |
| `Geom2d_OffsetCurve` | `new`, `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse` |
| `Geom2d_TrimmedCurve` | `new`, `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse`, `SetTrim` |
| `GeomAPI_PointsToBSpline` | `new`, `IsDone`, `Curve`, `Init` |
| `GeomLib` | `GTransform` |
| `HLRAlgo_Projector` | `new`, `Transformation` |
| `HLRBRep_Algo` | `new`, `Add`, `NbShapes`, `Projector`, `Update`, `Hide` |
| `HLRBRep_HLRToShape` | `new`, `VCompound`, `Rg1LineVCompound`, `OutLineVCompound`, `HCompound`, `Rg1LineHCompound`, `OutLineHCompound` |
| `gp_Circ2d` | `new`, `Reversed`, `Location`, `Position`, `Radius`, `Transformed`, `Axis`, `Rotate`, `Reverse`, `IsDirect` |
| `gp_GTrsf2d` | `new`, `SetValue`, `Value`, `Inverted`, `Transformed`, `Invert` |
| `gp_Trsf2d` | `new`, `Value`, `Inverted`, `SetRotation`, `Invert`, `SetTranslation`, `SetScale`, `SetTransformation` |
| `gp_Vec2d` | `new`, `X`, `Y`, `Add`, `Reversed`, `Transformed`, `Crossed`, `Dot`, `Subtracted`, `Added`, `Magnitude`, `Normalize`, `Normalized`, `Reverse` |

## Answered by a call on one of these: 27 classes

Named nowhere, but objects of these classes come back from the calls above and are used.

| Class | Called |
|---|---|
| `Adaptor2d_Curve2d` | `BSpline`, `Value`, `FirstParameter`, `LastParameter`, `GetType`, `IsPeriodic`, `Degree`, `NbKnots`, `IsRational`, `IsClosed`, `Period`, `D1`, `Bezier`, `Circle`, `ShallowCopy` |
| `Adaptor3d_Curve` | `BSpline`, `Value`, `FirstParameter`, `LastParameter`, `GetType`, `IsPeriodic`, `Degree`, `NbKnots`, `IsRational`, `IsClosed`, `Period`, `D1`, `Bezier`, `Circle`, `ShallowCopy` |
| `Adaptor3d_Surface` | `VDegree`, `NbVKnots`, `BSpline`, `Value`, `FirstVParameter`, `LastVParameter`, `FirstUParameter`, `LastUParameter`, `IsURational`, `IsVRational`, `IsUPeriodic`, `IsVPeriodic`, `NbUKnots`, `UDegree`, `GetType`, `Cylinder`, `Sphere`, `Direction`, `UPeriod`, `VPeriod`, `NbUPoles`, `NbVPoles`, `UContinuity`, `VContinuity`, `EvalD2`, `D0`, `Bezier`, `ShallowCopy` |
| `Geom2d_Curve` | `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse` |
| `Geom2d_Geometry` | `Transformed`, `Rotate`, `Copy` |
| `Geom_BezierCurve` | `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `Degree`, `Pole`, `IsRational`, `Weight`, `SetPole`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse`, `Poles`, `Segment`, `Knots`, `Multiplicities` |
| `Geom_Curve` | `Value`, `FirstParameter`, `LastParameter`, `Reversed`, `IsPeriodic`, `Transformed`, `Rotate`, `IsClosed`, `Period`, `D1`, `Copy`, `Reverse` |
| `Geom_Geometry` | `Transformed`, `Rotate`, `Copy` |
| `Geom_Surface` | `Value`, `IsUPeriodic`, `IsVPeriodic`, `Bounds`, `UPeriod`, `VPeriod`, `Transformed`, `EvalD2`, `Rotate`, `D0`, `Copy` |
| `Poly_Triangle` | `Value`, `Set` |
| `Poly_Triangulation` | `NbNodes`, `Node`, `NbTriangles`, `Triangle`, `Copy` |
| `Standard_Transient` | its type only |
| `StepData_StepModel` | `Number`, `Value`, `NbEntities`, `TypeName`, `IdentLabel` |
| `TDF_Label` | `IsNull` |
| `TopoDS_Edge` | `Reversed`, `IsSame`, `Orientation`, `Oriented`, `IsNull`, `Located`, `ShapeType`, `Location`, `IsPartner`, `Modified`, `Reverse` |
| `TopoDS_Face` | `Reversed`, `IsSame`, `Orientation`, `Oriented`, `IsNull`, `Located`, `ShapeType`, `Location`, `IsPartner`, `Modified`, `Reverse` |
| `TopoDS_Shape` | `Reversed`, `IsSame`, `Orientation`, `Oriented`, `IsNull`, `Located`, `ShapeType`, `Location`, `IsPartner`, `Modified`, `Reverse` |
| `TopoDS_Solid` | `Reversed`, `IsSame`, `Orientation`, `Oriented`, `IsNull`, `Located`, `ShapeType`, `Location`, `IsPartner`, `Modified`, `Reverse` |
| `TopoDS_Vertex` | `Reversed`, `IsSame`, `Orientation`, `Oriented`, `IsNull`, `Located`, `ShapeType`, `Location`, `IsPartner`, `Modified`, `Reverse` |
| `TopoDS_Wire` | `Reversed`, `IsSame`, `Orientation`, `Oriented`, `IsNull`, `Located`, `ShapeType`, `Location`, `IsPartner`, `Modified`, `Reverse` |
| `XCAFDoc_ColorTool` | `SetAutoNaming`, `SetColor`, `IsValid` |
| `gp_Ax22d` | `Location`, `XDirection`, `Transformed`, `Rotate`, `YDirection` |
| `gp_Cylinder` | `Location`, `Position`, `Radius`, `Transformed`, `Axis`, `Rotate` |
| `gp_Dir2d` | `X`, `Y`, `Reversed`, `Transformed`, `Crossed`, `Dot`, `Reverse` |
| `gp_Sphere` | `Location`, `Position`, `Radius`, `Transformed`, `Rotate` |
| `gp_XY` | `X`, `Y`, `Add`, `Reversed`, `Crossed`, `Dot`, `Subtracted`, `Added`, `Normalize`, `Normalized`, `Reverse` |
| `gp_XYZ` | `X`, `Y`, `Z`, `Add`, `Reversed`, `Crossed`, `Dot`, `Subtracted`, `Added`, `Normalize`, `Normalized`, `Reverse` |

## Enumerations: 14

`BOPAlgo_GlueEnum`, `BRepBuilderAPI_TransitionMode`, `BRepBuilderAPI_WireError`, `BRepOffset_Mode`, `ChFi3d_FilletShape`, `Extrema_ExtAlgo`, `GeomAbs_CurveType`, `GeomAbs_JoinType`, `GeomAbs_Shape`, `GeomAbs_SurfaceType`, `IFSelect_ReturnStatus`, `TopAbs_Orientation`, `TopAbs_ShapeEnum`, `XCAFDoc_ColorType`

## C++ that the bindings' build adds: 4 classes

Not of OCCT. The package holds them compiled only, so what they use of OCCT can't be read: `ReplicadEdgeMeshExtractor`, `ReplicadMeshExtractor`, `ReplicadShapeCaster`, `ReplicadShapeHasher`.
The C++ file names OCCT's mesher for them by hand (`UNSEEN` in the script).

## Calls the C++ file leaves out: 23

- `BRepBuilderAPI_MakeEdge.constructor(unknown)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `BRepBuilderAPI_MakeEdge.constructor(unknown, number, number)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `BRepBuilderAPI_MakeEdge.constructor(unknown, gp_Pnt, gp_Pnt)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `BRepBuilderAPI_MakeEdge.constructor(unknown, TopoDS_Vertex, TopoDS_Vertex)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `BRepBuilderAPI_MakeFace.constructor(unknown)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `BRepBuilderAPI_MakeFace.constructor(unknown, TopoDS_Wire, boolean)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `BRepBuilderAPI_MakeFace.constructor(unknown, number, number, number, number)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `BRepExtrema_DistShapeShape.constructor(TopoDS_Shape, TopoDS_Shape, unknown, Extrema_ExtAlgo, Message_ProgressRange)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `Bnd_Box.IsOut(unknown)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `Bnd_Box2d.IsOut(unknown)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `GeomAPI_PointsToBSplineSurface.Init(NCollection_Array2_gp_Pnt, unknown, number, number, GeomAbs_Shape, number, boolean)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `NCollection_Array2_double.SetValue(number, unknown)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `NCollection_Array2_gp_Pnt.SetValue(number, unknown)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `NCollection_List_TopoDS_Shape.constructor(unknown)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `NCollection_List_TopoDS_Shape.constructor(TopoDS_Shape[], unknown)`: the bindings hold no class for a parameter's type (TopoDS_Shape[]), so JavaScript can't make this call
- `STEPCAFControl_Writer.Perform(TDocStd_Document, unknown, Message_ProgressRange)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `ShapeFix_Face.Init(unknown, number, boolean)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `TCollection_ExtendedString.constructor(unknown, boolean)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `TCollection_ExtendedString.SetValue(number, string)`: not called (the arrays have a method of this name), and its string is a single character in C++
- `TCollection_ExtendedString.SetValue(number, TCollection_ExtendedString)`: not called (the arrays have a method of this name), and its string is a single character in C++
- `TCollection_ExtendedString.SetValue(number, string, number)`: not called (the arrays have a method of this name), and its string is a single character in C++
- `TopLoc_Location.constructor(unknown)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
- `gp_Trsf.SetTransformation(unknown, gp_Vec)`: the bindings hold no class for a parameter's type (unknown), so JavaScript can't make this call
