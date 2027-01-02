// Bugs of OpenCascade found from NuoCAD, each as small as it gets, against OpenCascade's C++ API alone.
// docs/opencascade-bugs.md says what each shows and where it stands upstream. Build and run: scripts/opencascade-bugs/run.sh
#include <BOPAlgo_ArgumentAnalyzer.hxx>
#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_NurbsConvert.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepOffsetAPI_MakeFilling.hxx>
#include <BRepOffsetAPI_MakePipe.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <GC_MakeArcOfCircle.hxx>
#include <GProp_GProps.hxx>
#include <Geom2dAdaptor_Curve.hxx>
#include <Geom2dGcc_Circ2dTanCen.hxx>
#include <Geom2dGcc_QualifiedCurve.hxx>
#include <Geom2d_CartesianPoint.hxx>
#include <Geom2d_Ellipse.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <Standard_Failure.hxx>
#include <Standard_Version.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Circ.hxx>
#include <gp_Elips2d.hxx>
#include <gp_Trsf.hxx>
#ifndef NO_STEP
#include <Message.hxx>
#include <Message_Messenger.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPControl_Writer.hxx>
#endif
#include <cmath>
#include <cstdio>
#include <functional>
#include <string>

// Adaptive to 1e-7: the default fixed-order integration is off by up to 1 % on the cones' common part.
static double vol(const TopoDS_Shape& s)
{
  if (s.IsNull()) return 0;
  GProp_GProps g;
  BRepGProp::VolumeProperties(s, g, 1e-7);
  return g.Mass();
}

static void row(const std::string& name, const std::function<void()>& f)
{
  std::printf("  %-34s ", name.c_str());
  std::fflush(stdout); // a crash below still shows which case it was
  try { f(); }
#if OCC_VERSION_MAJOR >= 8
  catch (const Standard_Failure& e) { std::printf("threw %s: %s", e.ExceptionType(), e.what()); }
#else
  catch (const Standard_Failure& e) { std::printf("threw %s: %s", e.DynamicType()->Name(), e.GetMessageString()); }
#endif
  std::printf("\n");
  std::fflush(stdout);
}

/** Whether a solid is a fair input: valid, and by OpenCascade's own check not crossing itself. */
static bool fair(const TopoDS_Shape& s)
{
  BOPAlgo_ArgumentAnalyzer a;
  a.SetShape1(s);
  a.ArgumentTypeMode() = true;
  a.SelfInterMode() = true;
  a.SmallEdgeMode() = true;
  a.Perform();
  return !a.HasFaulty() && BRepCheck_Analyzer(s).IsValid();
}

/** The four booleans of two solids. Right answers add up: vol(A&B) + vol(A-B) = vol(A), and so on. */
static void booleans(const std::string& name, const TopoDS_Shape& a, const TopoDS_Shape& b)
{
  row(name, [&] {
    // Copies for each: a boolean may leave its arguments with a tolerance that spoils the next one.
    const auto copy = [](const TopoDS_Shape& s) { return BRepBuilderAPI_Copy(s).Shape(); };
    BRepAlgoAPI_Common common(copy(a), copy(b));
    BRepAlgoAPI_Cut ab(copy(a), copy(b)), ba(copy(b), copy(a));
    BRepAlgoAPI_Fuse fuse(copy(a), copy(b));
    const double va = vol(a), vb = vol(b), c = vol(common.Shape()), d = vol(ab.Shape()), e = vol(ba.Shape()), f = vol(fuse.Shape()), eps = 1e-3 * (va > vb ? va : vb);
    const bool right = std::fabs(va - c - d) < eps && std::fabs(vb - c - e) < eps && std::fabs(va + vb - c - f) < eps;
    std::printf("%s A %.1f B %.1f, common %.1f, A-B %.1f, B-A %.1f, fuse %.1f, errors reported %d%s", right ? "ok   " : "WRONG", va, vb, c, d, e, f, common.HasErrors() || ab.HasErrors() || ba.HasErrors() || fuse.HasErrors(), fair(a) && fair(b) ? "" : " (inputs at fault)");
  });
}

static void turned(const std::string& name, const TopoDS_Shape& s, double deg)
{
  gp_Trsf t;
  t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(1, 0, 0)), deg * M_PI / 180);
  booleans(name + ", copy turned " + std::to_string(int(deg)), s, BRepBuilderAPI_Transform(s, t, true).Shape());
}

static TopoDS_Wire circle(double r, const gp_Dir& d) { return BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(gp_Pnt(0, 0, 0), d), r)).Edge()).Wire(); }

/** A pipe elbow: a ring swept along a straight, a 90 degree bend and a straight. */
static TopoDS_Shape elbow(double outside, double bore)
{
  const gp_Pnt a(0, 0, 0), b(0, 0, 40), m(50 - 50 * M_SQRT1_2, 0, 40 + 50 * M_SQRT1_2), c(50, 0, 90), d(90, 0, 90);
  BRepBuilderAPI_MakeWire path(BRepBuilderAPI_MakeEdge(a, b).Edge(), BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(b, m, c).Value()).Edge(), BRepBuilderAPI_MakeEdge(c, d).Edge());
  BRepBuilderAPI_MakeFace ring(circle(outside, gp_Dir(0, 0, 1)));
  ring.Add(TopoDS::Wire(circle(bore, gp_Dir(0, 0, 1)).Reversed()));
  return BRepOffsetAPI_MakePipe(path.Wire(), ring.Face()).Shape();
}

#ifndef NO_STEP
static TopoDS_Shape throughStep(const TopoDS_Shape& s, const std::string& file)
{
  STEPControl_Writer w;
  w.Transfer(s, STEPControl_AsIs);
  w.Write(file.c_str());
  STEPControl_Reader r;
  r.ReadFile(file.c_str());
  r.TransferRoots();
  return TopExp_Explorer(r.OneShape(), TopAbs_SOLID).Current();
}
#endif

static void cones()
{
  const TopoDS_Shape cone = BRepPrimAPI_MakeCone(8, 4, 20).Shape(), cylinder = BRepPrimAPI_MakeCylinder(8, 20).Shape();
  for (double deg : {5., 10., 13., 15., 20.}) turned("cone", cone, deg);
  turned("cylinder", cylinder, 10);
}

static void elbows(const std::string& dir)
{
  const TopoDS_Shape a = elbow(20, 17), b = elbow(30, 17);
  booleans("elbows as built", a, b);
#ifndef NO_STEP
  Message::DefaultMessenger()->ChangePrinters().Clear();
  const TopoDS_Shape a2 = throughStep(a, dir + "/a.step"), b2 = throughStep(b, dir + "/b.step");
  BRepTools::Write(a2, (dir + "/a.brep").c_str());
  BRepTools::Write(b2, (dir + "/b.brep").c_str());
#else
  // Without the STEP libraries: the shapes another build wrote above.
  TopoDS_Shape a2, b2;
  BRep_Builder builder;
  if (!BRepTools::Read(a2, (dir + "/a.brep").c_str(), builder) || !BRepTools::Read(b2, (dir + "/b.brep").c_str(), builder)) { std::printf("  no a.brep and b.brep in %s\n", dir.c_str()); return; }
#endif
  booleans("elbows through STEP", a2, b2);
  booleans("the second through STEP", a, b2);
}

static void corner()
{
  // A straight, then an arc that leaves it at an angle: a path with one sharp corner. The section is a circle of radius 1.
  for (bool arc : {false, true})
    for (double deg : {3., 10., 45., 60.})
      row(std::string(arc ? "straight into arc, " : "straight into straight, ") + std::to_string(int(deg)) + " deg", [&] {
        const double a = deg * M_PI / 180;
        const gp_Pnt start(0, 0, 0), e(10, 0, 0);
        auto on = [&](double t) { return gp_Pnt(10 - 10 * std::sin(a) + 10 * std::sin(a + t), 10 * std::cos(a) - 10 * std::cos(a + t), 0); };
        BRepBuilderAPI_MakeWire path(BRepBuilderAPI_MakeEdge(start, e).Edge());
        path.Add(arc ? BRepBuilderAPI_MakeEdge(GC_MakeArcOfCircle(e, on(0.4), on(0.8)).Value()).Edge() : BRepBuilderAPI_MakeEdge(e, gp_Pnt(10 + 8 * std::cos(a), 8 * std::sin(a), 0)).Edge());
        BRepOffsetAPI_MakePipeShell pipe(path.Wire());
        pipe.SetTransitionMode(BRepBuilderAPI_RightCorner);
        pipe.Add(circle(1, gp_Dir(1, 0, 0)));
        pipe.Build();
        if (!pipe.IsDone()) { std::printf("not done"); return; }
        pipe.MakeSolid();
        const bool valid = BRepCheck_Analyzer(pipe.Shape()).IsValid();
        // The path is 18 long. The default integration here: the adaptive one throws on some of the invalid solids.
        GProp_GProps g;
        BRepGProp::VolumeProperties(pipe.Shape(), g);
        std::printf("%s IsDone 1, BRepCheck_Analyzer %s, volume %.2f, about %.2f expected", valid ? "ok   " : "WRONG", valid ? "valid" : "invalid", g.Mass(), M_PI * 18);
      });
}

static void filling()
{
  const TopoDS_Shape cylinder = BRepPrimAPI_MakeCylinder(10, 20).Shape();
  TopoDS_Face wall;
  TopoDS_Edge rim;
  for (TopExp_Explorer f(cylinder, TopAbs_FACE); f.More(); f.Next())
    if (BRepAdaptor_Surface(TopoDS::Face(f.Current())).GetType() == GeomAbs_Cylinder) wall = TopoDS::Face(f.Current());
  for (TopExp_Explorer e(wall, TopAbs_EDGE); e.More(); e.Next())
  {
    const BRepAdaptor_Curve c(TopoDS::Edge(e.Current()));
    if (c.GetType() == GeomAbs_Circle && c.Value(0).Z() > 10) rim = TopoDS::Edge(e.Current());
  }
  const std::pair<const char*, GeomAbs_Shape> orders[] = {{"GeomAbs_G1", GeomAbs_G1}, {"GeomAbs_G2", GeomAbs_G2}};
  for (const auto& o : orders)
    row(std::string("Add(edge, face, ") + o.first + ")", [&] {
      BRepOffsetAPI_MakeFilling m;
      m.Add(rim, wall, o.second);
      m.Add(gp_Pnt(0, 0, 25));
      m.Build();
      std::printf("done %d, G0 error %.2g, G1 error %.2g", m.IsDone(), m.G0Error(), m.G1Error());
    });
}

static void circles()
{
  // From (0, 5) the ellipse x²/9 + y² = 1 is nearest at 4 and farthest at 6.09: two tangent circles.
  row("circles round (0, 5), an ellipse", [] {
    const Handle(Geom2d_CartesianPoint) centre = new Geom2d_CartesianPoint(0, 5);
    const Handle(Geom2d_Ellipse) ellipse = new Geom2d_Ellipse(gp_Elips2d(gp_Ax2d(gp_Pnt2d(0, 0), gp_Dir2d(1, 0)), 3, 1));
    Geom2dGcc_Circ2dTanCen t(Geom2dGcc_QualifiedCurve(Geom2dAdaptor_Curve(ellipse), GccEnt_unqualified), centre, 1e-7);
    std::printf("%s %d solutions, 2 expected:", t.NbSolutions() == 2 ? "ok   " : "WRONG", t.NbSolutions());
    for (int i = 1; i <= t.NbSolutions(); ++i) std::printf(" r %.3f", t.ThisSolution(i).Radius());
  });
}

static void nurbs()
{
  row("a meshed B-spline box, again", [] {
    const TopoDS_Shape once = BRepBuilderAPI_NurbsConvert(BRepPrimAPI_MakeBox(10, 10, 10).Shape()).Shape();
    BRepMesh_IncrementalMesh(once, 0.1);
    const TopoDS_Shape twice = BRepBuilderAPI_NurbsConvert(once).Shape(); // SIGSEGV
    std::printf("ok    volume %.1f", vol(twice));
  });
}

int main(int argc, char** argv)
{
  const std::string which = argc > 1 ? argv[1] : "", dir = argc > 2 ? argv[2] : ".";
  std::printf("%s on OpenCascade %s\n", which.c_str(), OCC_VERSION_COMPLETE);
  if (which == "cones") cones();
  else if (which == "elbows") elbows(dir);
  else if (which == "corner") corner();
  else if (which == "filling") filling();
  else if (which == "circles") circles();
  else if (which == "nurbs") nurbs();
  else { std::printf("usage: bugs cones|elbows|corner|filling|circles|nurbs [scratch folder]\n"); return 2; }
}
