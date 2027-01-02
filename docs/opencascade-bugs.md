# OpenCascade bugs NuoCAD has met

Collected 2026-12-23, checked again 2027-01-02. **Four of the five were reported that day** at the owner's word: [#1990](https://github.com/Open-Cascade-SAS/OCCT/issues/1990),
[#1991](https://github.com/Open-Cascade-SAS/OCCT/issues/1991), [#1992](https://github.com/Open-Cascade-SAS/OCCT/issues/1992) and
[#1993](https://github.com/Open-Cascade-SAS/OCCT/issues/1993). Someone else had reported the fifth, and it is fixed on the development branch.

OpenCascade (OCCT) is the C++ library inside NuoCAD's kernel module (`kernel/`). This list holds the faults of the library
itself, met from NuoCAD's workarounds, from the BenchCAD parts and from the patches of the WebAssembly build NuoCAD used
until 2026-12-31 (five of them are now in [`kernel/occt/patches/`](../kernel/occt/patches/README.md)). Each was cut down to a
few lines against OpenCascade's own C++ API, with no NuoCAD code in it:
[`scripts/opencascade-bugs/bugs.cpp`](../scripts/opencascade-bugs/bugs.cpp), run by `scripts/opencascade-bugs/run.sh`.

Checked on macOS arm64 with 7.9.3 and 8.0.2 (Homebrew's builds) and with the development branch `IR`, on 2027-01-02 at
`2a8aecd51e` (2026-12-31, "8.1.0"). What a bug does "in NuoCAD" was seen that day with the kernel module
`7c80603e09460522`, on 8.0.2. The tracker is
<https://github.com/Open-Cascade-SAS/OCCT/issues>.

## The five

In the order they matter to NuoCAD. All five are in 7.9.3 and 8.0.2, and all but number 4 are still on the development branch.

### 1. Booleans of two pipe elbows are wrong once an elbow has been through STEP

Case `elbows`. A ring swept along a straight, a 90° bend and a straight; two of them with the same bore (17 mm) and the
outside radii 20 and 30 mm, so the first lies wholly inside the second.

| | common | first − second | second − first | fuse |
|---|---|---|---|---|
| right, and what the solids give as built | 55,285.5 | 0 | 249,033.8 | 304,319.3 |
| both written to STEP and read back by OpenCascade | **0** | **55,285.5** | **304,319.3** | 304,319.3 |
| only the second one read back | **0** | **55,285.5** | 249,033.8 | 304,319.3 |

- `HasErrors()` is false throughout. The solids that went in pass `BRepCheck_Analyzer` and `BOPAlgo_ArgumentAnalyzer`.
- It is not the rounding of positions: the solid as built, moved by 1e-15 to 5e-8 mm, gives the right answers, and so does one
  saved and read as BREP.
- **Reported as [#1991](https://github.com/Open-Cascade-SAS/OCCT/issues/1991).** Before that,
  [#1496](https://github.com/Open-Cascade-SAS/OCCT/issues/1496) described the same fault with a Python script. Its author closed it eight minutes later with no comment, and nobody looked at it. Related and open:
  [#1687](https://github.com/Open-Cascade-SAS/OCCT/issues/1687) (a solid and its copy),
  [#1921](https://github.com/Open-Cascade-SAS/OCCT/issues/1921) (a torus and its copy moved a little).
- The open pull requests #1794, #1853, #1544 and #1518, which touch this code, do not change it (all four applied together).
- In NuoCAD: the join is right. Both cuts and the intersection are refused with a message, because the result is not a valid
  solid.

### 2. Booleans of a cone and the same cone tilted a little lose the part they share

Case `cones`. `BRepPrimAPI_MakeCone(8, 4, 20)` and a copy turned about the X axis through the centre of its base.

| turned | common on 8.0.2 | fuse on 8.0.2 | common on the development branch | second − first there |
|---|---|---|---|---|
| 5° | **0** | **0** | 2,153.4 | **0** (192.4 is right) |
| 10° | **0** | 2,720.6 | 1,969.4 | 376.3 |
| 13° | 1,862.7 | 2,828.7 | 1,862.7 | **2,345.7** (483.0 is right) |
| 15° | **0** | **0** | 1,793.1 | 552.6 |
| 20° | 1,625.0 | 3,066.5 | 1,625.0 | 720.8 |

- No error is reported. The same test with a cylinder is right. One cone holds 2,345.7 mm³, so a fuse of 0 loses both.
- On the development branch common and fuse are right at all 17 angles tried from 1° to 45°. The turned cone less the first
  one is empty from 1° to 9°, and whole at 13° and 45°.
- OpenCascade's booleans change the shapes they are given: after the one at 4° on 8.0.2 the first cone has a tolerance of 48 mm,
  and every later boolean with it gives nothing. So every operation of the case gets copies. NuoCAD's kernel copies them too.
- **Reported as [#1990](https://github.com/Open-Cascade-SAS/OCCT/issues/1990).** Perhaps related:
  [#1633](https://github.com/Open-Cascade-SAS/OCCT/issues/1633), two cylinders about 1° apart.
- In NuoCAD, with the cones made by a revolve: from 1.5° to 45° every answer is a right solid or is refused. Join, cut and
  intersection are refused at 10° (`is_right` in `kernel/ops/src/boolean.rs` holds the volume against the operands'; before
  that check the intersection said "nothing left" with no error), and at 0.1°, 0.3°, 0.5° and 1.5°.
- **One wrong answer still gets through:** at 1° the cut takes next to nothing away (2,345 mm³ left where about 40 is right),
  with no error. Join and intersection are refused there. OpenCascade alone answers the same for a revolved cone.

### 3. `BRepOffsetAPI_MakePipeShell` with `RightCorner` builds an invalid solid where a straight meets an arc at an angle

Case `corner`. A circle of radius 1 along a 10 mm straight and then an arc of radius 10 that leaves it at an angle.

- At 3°, 10°, 45° and 60°, `IsDone()` is true, `MakeSolid()` runs, and `BRepCheck_Analyzer` calls the solid invalid. At 60°
  the volume is 67.0 mm³ where about 56.5 is right.
- Two straights at the same angles are right.
- **Reported as [#1992](https://github.com/Open-Cascade-SAS/OCCT/issues/1992).** In
  [#639](https://github.com/Open-Cascade-SAS/OCCT/issues/639) (open since July 2025, no answer) the same mode fails with an
  exception on a longer path. Ours claims success, and is only a line and an arc.
- In NuoCAD: the same paths come out with the right volume at all four angles. A sweep asks OpenCascade for a mitre only where
  the corner lies between two straights (`mitres_hold` in `kernel/geom/src/mitre.rs`), and otherwise cuts the runs to the
  corner's plane itself. A curve swept into a surface still tries OpenCascade's mitre first, and sweeps again without it when
  the result crosses itself (`mitred_or_carried` in `kernel/ops/src/sweeps/pipe.rs`).

### 4. `BRepOffsetAPI_MakeFilling` cannot hold an edge to a face's curvature (`GeomAbs_G2`)

Case `filling`. `Add(edge, face, GeomAbs_G2)` always ends in `Standard_Failure: BRepFill : The continuity is not G0 G1 or G2`.

- The cause is visible in the source. `BRepFill_Filling::AddConstraints` hands the `GeomAbs_Shape` over as a plain number, and
  `BRepFill_CurveConstraint` takes the numbers −1 to 2 as an order. `GeomAbs_G2` is number 3, so it is refused;
  `GeomAbs_C1` is number 2, so it is taken for curvature.
- Upstream: reported by someone else as [#1970](https://github.com/Open-Cascade-SAS/OCCT/issues/1970) on 2026-12-30 and
  **fixed on the development branch** the day after (`contactOrder` in `BRepFill_Filling.cxx`), not in 8.0.2.
- In NuoCAD: `surface.patch` refuses `g2` against a face (`holds` in `kernel/ops/src/sheets/fill.rs`), which it need not do
  once the kernel is on a release with the fix.

### 5. `BRepBuilderAPI_NurbsConvert` crashes on a meshed shape that is already made of B-splines

Case `nurbs`. Convert a box, mesh it, convert the result again: segmentation fault.

- The authors of the WebAssembly build NuoCAD used before found it and patch it there (taucad/opencascade.js, issue 39). Their
  patch names the cause: `NewTriangulation` answers "yes" for a face whose surface was not converted, and the face comes out
  with a mesh and no surface.
- **Reported as [#1993](https://github.com/Open-Cascade-SAS/OCCT/issues/1993)**, with the cause and that fix, and that
  neither is ours. [#366](https://github.com/Open-Cascade-SAS/OCCT/issues/366) fixed the sister
  method `NewPolygon` in March 2025.
- A pull request with a fix needs the owner's signed contributor agreement, and code of our own: the patch is taucad's.
- In NuoCAD: not reachable, because the kernel is built with that patch (`0001-nurbsconvert-keeps-surface`). It goes when
  upstream has a fix.

## Already reported by others: no new report

NuoCAD's kernel carries patches for the density (`0004`), the order of an offset's faces (`0002`) and the circles (`0003`).

| Fault | Upstream |
|---|---|
| Booleans on helical sweeps lose a part or remove nothing | [#1543](https://github.com/Open-Cascade-SAS/OCCT/issues/1543), pull request #1544 |
| Volume and area of spline and swept walls are off, and the precise mode does not refine in one direction | [#1675](https://github.com/Open-Cascade-SAS/OCCT/issues/1675), [#1685](https://github.com/Open-Cascade-SAS/OCCT/issues/1685) |
| STEP: names written as raw UTF-8, and long names broken inside a character | [#1686](https://github.com/Open-Cascade-SAS/OCCT/issues/1686), pull request #1742 |
| STEP: a material's density has the wrong unit | [#1690](https://github.com/Open-Cascade-SAS/OCCT/issues/1690) |
| The order of an offset's faces changes from run to run | pull request #1600 |
| A fillet that fails hands back an invalid solid as a success | pull request #1669, [#1923](https://github.com/Open-Cascade-SAS/OCCT/issues/1923) |
| Draft never returns, or builds an invalid solid | [#1740](https://github.com/Open-Cascade-SAS/OCCT/issues/1740), [#1729](https://github.com/Open-Cascade-SAS/OCCT/issues/1729) |
| `Geom2dGcc_Circ2dTanCen` finds one circle where there are two (case `circles`) | fixed on the development branch, not in 8.0.2 |

## Looked at and dropped

Suspicions from NuoCAD's comments that do not hold against OpenCascade alone, so nobody reports them by mistake:

- **Seven BenchCAD pairs whose booleans are wrong** (three clevises, the bolt slot, the I-beam, the nozzle, the venturi tube)
  have an input that crosses itself; the nozzle's bore is wider than its outside at one end. The kernel is not at fault.
- **Small disagreements between boolean volumes** are the measuring: the default integration is off by about 1 % on parts of
  cones. Measured to 1e-7 they agree.
- **An extrusion of 1e-162 mm, of 1e308 mm or of zero length** returns or throws at once on 8.0.1. The guards in
  `kernel/ops/src/extrude.rs` still give a better message.
- **Apostrophes in STEP names** are read correctly.
- **A steep draft on a triangle or an L** fails because the walls meet; there is no solid to build.
- **Thickening a surface revolved from an arc** takes 0.05 s with the plain API. Whatever takes NuoCAD about 20 s is not this call.
- **A pipe that bends tighter than its radius** passes `BRepCheck_Analyzer`. That class does not look for self-crossing;
  `BOPAlgo_ArgumentAnalyzer` does.

## How to report one

Search the tracker again and run the case on the newest development branch first: in the ten days between collecting these and
sending them, one was reported and fixed by others, and another had changed.

From OpenCascade's contribution guide: an issue comes first, in English, with a title `Group - Summary` (for example `Modeling
Algorithms - …`), the version, the platform and a minimal example in C++ or as a DRAW script. A fix is a small pull request
against the branch `IR` with a regression test, and needs a signed contributor agreement (CLA).
