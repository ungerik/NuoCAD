# Demos

One demo per feature group: a short, clean construction of a part a person recognises, scripted so it can be watched
step by step and then taken over as an editable design. The plan is "Feature demos" in
`docs/plans/2026-11-18-construction-replay.md` (steps D1 to D5). In the app, Help › Demos… lists them by group (an
empty design links there too) and plays the one picked at the demo pace; File › Watch Recording… on its `.nuocad`
plays it too. Every demo here is in the gallery: the app bundles this folder (`src/ui/demoCatalog.ts`).

The file name without its extension is a public [design link](../docs/design-links.md) name, as in
[`#demo=ribs`](https://nuocad.com/#demo=ribs). Add each new name to [tests/links/demos.json](../tests/links/demos.json).
Never rename or drop a published name. People may still have links to it.

Every demo is also a test. `tests/sessions-recorded.ts` gives each one the recorded sessions' checks (golden, file round
trip, backwards, cold, path where its log left steps behind, undo/redo, each sketch opened again and finished unchanged,
the app's Open, re-record from its calls and the same generated track). `tests/sessions.test.ts` checks that each demo
has a title, a group and an order, a caption on every step and every caption shown, no refused call, no failed step and no open conflict at
any entry, a track made for its log, its picture drawn again with at most 0.5 % of the pixels moved, and a line in the
table below. `tests/handover.test.ts` opens each one cut at its first, middle and last step, as Take over does.

## A demo against a session

A recorded session in `tests/sessions/` tests behaviour: refusals, undo dead ends, edge cases. A demo shows how a
feature group is used, to a person seeing it for the first time:

- **One part, built the way a person would.** Each step moves the part forward; no step exists only to test a rule.
- **Only what works.** No `refused` call and no read (an export or a query, `tests/sessions/README.md`); the recorder
  rejects either in a demo.
- **A caption per step** (`say`): one or two plain sentences on what the step does and why, shown while it plays. The
  `intent` stays the short line the replay bar and the timeline show.

## How

Write `demos/<name>.calls.json`: the calls file of `tests/sessions/README.md` ("From a script") with a header that
makes it a demo:

```json
{
  "title": "Sketch basics",
  "group": "Sketch drawing",
  "order": 1,
  "description": "What the demo builds and which commands it shows.",
  "calls": [
    { "intent": "a sketch on the XY plane", "say": "Every part starts with a sketch on a plane.", "call": { "op": "sketch.create", "params": { "plane": "XY" } } }
  ]
}
```

Then record it, which writes `<name>.nuocad`, `<name>.golden.json` and `<name>.png` beside it: the last is the
gallery's picture of the finished part, drawn from the home view (`src/runtime/thumbnail.ts`). The project also gets a session track
generated from the calls (`sessions/demo.jsonl`, `src/runtime/demo-track.ts`): each step's caption, the tool, the dialog
card (Create Sketch, Extrude, Hole, Emboss, Engrave, Insert SVG and DXF, the canvas dialogs, Interference, Fillet, Chamfer, Shell, Split Body, Combine, Move/Copy, Mirror, Rectangular and Circular Pattern of solids, Pipe, Sweep, Rib, Web, Coil, Thread, Box, Cylinder, Sphere, Torus, the construction planes, axes and points, Sketch Pattern, Offset, Intersect, Redefine Sketch Plane, Section Analysis), the section on show, which no log entry holds, a
click at every point a sketch command places and one at every face, edge or body a step picks in the model (a pipe's
or a sweep's path curves and a rib's curves at their middles, the points holes are drilled at, the regions embossed, the
points a canvas is measured by), so the replay shows
the pointer as it does for a recording made by hand. Recording again keeps voice notes added with
`bun scripts/project.ts audio` while the log comes out the same, and refuses (`E_AUDIO`) when it changed.

```sh
bun scripts/project.ts record demos/<name>.calls.json
```

Write points as lists (`[x, y]`, not `{ "x": …, "y": … }`): the pointer and the dialog cards read those only. A call
that lands no log entry, such as Activate Component, plays no step of its own: its caption is shown with the next one's
(or with the last step's at the end). A call that lands several log entries shows its caption at each of them.

Keep its sketches well conditioned: drawn near their final shape, fixed or dimensioned before a large change. The CLI
records under Bun and the tests record again under Node; a solve left near a borderline rank (an under-defined sketch
pulled far, constraints AutoConstrain adds on top of ones that already imply them) can land differently in the last
digits and fail the re-record check.

Every command that changes a design must be shown by some demo: the demo coverage gate in `tests/sessions.test.ts` names any
that none shows. A new command goes into the demo of its group. `DEMO_UNCOVERED` there lists the commands no demo
shows yet, each with its reason: `appearance.paste`, which lands the look the `appearance.copy` read kept, and a demo
holds no read. The list may only shrink.

Watch it in the app (`bun run dev`, Help › Demos…) before committing: a demo is read by people. When a change
moves what a demo builds, the test names the first entry that moved; fix the code, or record the demo again when the
move is meant and say why in the commit.

## The demos

| Demo | Group | Shows |
|---|---|---|
| `sketch-basics` | Sketch drawing | a sketch on XY, Line, Tangent Arc, the three circle tools, Center to Center Slot, Inscribed Polygon, Finish Sketch, Extrude: a mounting plate with holes |
| `shapes-and-curves` | Sketch drawing | a sketch on XY, Midpoint Line, Center Point Arc, 3-Point Arc, Point, Circumscribed Polygon, Ellipse, the three rectangle tools, Overall Slot, Center Point Slot, Control Point Spline closed by a Line, Fit Point Spline, Finish Sketch, Extrude: a control panel tag with cut-outs |
| `tracing-a-picture` | Sketch drawing | Insert Canvas, Calibrate Canvas by a line of known length, Straighten Canvas, Edit Canvas, Frame in Sketch, Trace Region, Extrude, Delete of the canvas, an edit of the thickness: a key fob in the shape of a scanned fish |
| `spline-tangents` | Sketch drawing | Fit Point Spline, Line, tangent handles added and set to a direction and a strength, Finish Sketch, Revolve, Move Points with the handles going along: a vase |
| `a-shelf-around-a-post` | Sketch drawing | 2-Point Rectangle, Center Circle, Loft, Fit Curves to Mesh Section on a plane halfway up, Extrude: a shelf with an opening that fits a lofted post |
| `a-new-outline-under-a-finished-part` | Sketch editing | Replace Sketch Contents under a bracket with an arm: the sketch it is built from takes another outline, and the arm moves along with the side it stands on |
| `constraints` | Constraints and dimensions | a sketch on XY, Line, Tangent Arc, Fix/Unfix, Sketch Dimension (radius, angle, length, diameter, a horizontal distance), Control Point Spline, Horizontal/Vertical, Collinear, Tangent, Curvature, Perpendicular, Normal/Construction, Symmetry, Toggle Driven Dimension, Drag Sketch Geometry, AutoConstrain, Polygon, Coincident, Parallel, Draw Dimensioned Sketch Geometry, Concentric, MidPoint, Equal, Finish Sketch, Extrude: a spanner-like lever with a hex socket |
| `sketch-editing` | Sketch editing | a sketch on XY, 2-Point Rectangle, Fillet, the three Chamfers, Line, Trim Along Path, Trim, Extend, Break, Delete, 3-Point Arc, Circular Pattern, Rounded Rectangle, Move/Copy, Offset, Normal/Construction, Mirror, Rectangular Pattern, Finish Sketch, Extrude: a mounting plate with a notch, a keyhole, an ear, a bolt circle, a window, mirrored slots and vents |
| `refining-a-sketch` | Sketch editing | Merge Lines, Detach Point, Move Points, Blend Curve, Equal and Unlink, a diameter with an H7 fit, a tangent construction line, Project, Freeze and Remove Link, a spline within a tolerance of measured points, Reverse: a lever with a smooth back and a grip |
| `section-on-its-path` | Constraints and dimensions | Spline, Finish Sketch, Circle, Pierce on the spline, Sweep, an edit of the spline that the section and the sweep follow: a handrail |
| `tidying-a-sketch` | Sketch editing | Line by eye, a parameter, Tie Loose Ends, a distance from the axis shown as a diameter, Auto Constrain from a datum, Finish Sketch, Revolve, a larger bearing: a shaft with a bearing seat |
| `a-group-edited-in-place` | Sketch editing | 2-Point Rectangle, Group, Transform of the group, Edit Group Contents (a wider window, Fillet of its corners), Transform in its new shape, Extrude: a plate with a slanted window |
| `words-on-a-part` | Sketch drawing | Edge Center Rectangle, a parameter with words, Text written from it, Extrude of raised letters, a hole and its dimension pasted, the words changed: a name plate |
| `constraints` | Constraints and dimensions | a sketch on XY, Line, Tangent Arc, Fix/Unfix, Sketch Dimension (radius, angle, length, diameter, a horizontal distance), Control Point Spline, Horizontal/Vertical, Collinear, Tangent, Curvature, Perpendicular, Normal/Construction, Symmetry, Toggle Driven Dimension, Drag Sketch Geometry, AutoConstrain, Polygon, Coincident, Parallel, Draw Dimensioned Sketch Geometry, Concentric, MidPoint, Equal, Finish Sketch, Extrude: a spanner-like lever with a hex socket |
| `sketch-editing` | Sketch editing | a sketch on XY, 2-Point Rectangle, Fillet, the three Chamfers, Line, Trim Along Path, Trim, Extend, Break, Delete, 3-Point Arc, Circular Pattern, Rounded Rectangle, Move/Copy, Offset, Normal/Construction, Mirror, Rectangular Pattern, Finish Sketch, Extrude: a mounting plate with a notch, a keyhole, an ear, a bolt circle, a window, mirrored slots and vents |
| `refining-a-sketch` | Sketch editing | Merge Lines, Detach Point, Move Points, Blend Curve, Equal and Unlink, a diameter with an H7 fit, a tangent construction line, Project, Freeze and Remove Link, a spline within a tolerance of measured points, Reverse: a lever with a smooth back and a grip |
| `curved-slots-and-margins` | Sketch editing | a spline with a point taken out and tangent handles set, an offset let go, infinite lines and a centerline, a circle by two tangents, a construction line halving a corner, Arc Slot, a group renamed, a rectangle from the middle of an edge: a corner bracket |
| `curves-from-formulas` | Sketch editing | Equation Curve with a parameter, a conic, Group, Transform and Ungroup, Divide, a circle stretched to an oval: a cam that follows its lift |
| `basic-solids` | Solid modeling | Box, Cylinder, Torus and Sphere each joined to the last, Fillet of the box's upright edges, a Cylinder cut, Edit Feature on the sphere under all of that: a drawer knob |
| `wedges-and-cut-corners` | Solid modeling | Wedge, its end pulled straight out by Offset Face, two corners cut by Corner Chamfer, an edge rounded and the round made a bevel by Convert Blend: a door stop |
| `solid-modeling` | Solid modeling | a sketch on XY, Extrude as a new body, a sketch on a face, Extrude Join and Cut from one sketch, Line and Tangent Arc, Extrude Symmetric, Extrude Intersect with a side profile, Combine Join, Edit Feature, Edit Sketch, Fillet, Undo and Redo, Hole (a blind M4 tapped hole), Chamfer (one pick, the whole rounded outline), Shell (a dust cap, its top open), Design Properties set and one removed: a pillow block |
| `holes` | Solid modeling | Box, Fillet of its upright edges, four Points in a sketch, Hole at all four (clearance for M5 socket head screws, counterbored), countersunk holes, an M10 tapped hole and blind pin holes placed on the face, an edit to M6 screws and one of the sketch that moves a hole: a mounting plate |
| `extrude-extents` | Solid modeling | Extrude by a Distance, Offset Plane, Fillet as a Full Round at both ends of the upper deck, Extrude To Object, Extrude Cut through All, Extrude with a Taper Angle, Extrude on Two Sides, an edit of the plane's distance that the posts and the cable hole follow: a stand with two decks |
| `combining-bodies` | Solid modeling | Box, Sphere as a new body, Combine Intersect, a Sphere cut, Combine Cut with Keep Tools, Cylinder as a new body, Combine Join, Move, an edit of the ball that the die and its nest follow: a die in a stand shaped to it |
| `turning-profiles` | Solid modeling | a sketch on an upright plane, closed Line and a construction Line, Revolve of the half section about that line, a second sketch with 2-Point Rectangle, Revolve Cut of a groove about the first sketch's line, Line, Surface Revolve of the line, Thicken Symmetric, an edit of the Revolve to 270° that the groove follows: a turned candle holder with a shade, cut away |
| `sweeping-and-lofting` | Solid modeling | sketches on offset planes, 2-Point Rectangle and Center Circles, Loft through a square, a circle and a smaller circle, Line and Center Point Arc for a path on an upright plane, Sweep Join of a disc along it, Surface Loft between two circles, Thicken Symmetric, Surface Sweep of a line round a circle, an edit of the Loft that leaves out a section, the handle following: a jug with a handle and a funnel with a collar |
| `patterns-of-solids` | Solid modeling | Box, Fillet of its upright edges, a Box cut, Rectangular Pattern of the slot by its picked faces, Cylinder cuts, Chamfer of a screw hole, Circular Pattern of the hole and its chamfer as features about the bore's wall, Cylinder as a new body, Rectangular Pattern of that body as a grid, Edit Feature on the first slot with its copies following: a mounting plate for a stepper motor |
| `changing-a-finished-part` | Solid modeling | Box and two Cylinder cuts, Offset Face, Move Face, Replace Face onto a sloped plane, Delete Face of a hole, Split Face by a plane, Cylinder, Scale, Delete Face without healing, Repair Body, Align of a knob onto a bore, Bounding Solid: a clamp on a base plate |
| `grooves-and-rows-along-a-path` | Solid modeling | Box, a sketch on a face with Line and Center Point Arc, Sphere, Solid Sweep as a cut, Remove, Cone joined, Pattern on Path of a feature round a closed rectangle, Cone as a new body, Shell, Offset Plane, Boundary Fill: a serving board with a glass and the drink in it |
| `ribs` | Solid modeling | a sketch on an upright plane, closed Line, Extrude Symmetric, a sketch through the middle with one open Line, Rib to the next faces, a sketch above the shelf with an open chain, Rib along its Normal with a Draft angle, an edit of the shelf's outline that both ribs follow, an edit of the first rib's Thickness: a wall shelf with a brace and a rim |
| `webs` | Solid modeling | 2-Point Rectangle, Extrude, Shell with its top open, a sketch above the floor with three Lines that cross and meet, Web along its Normal, an edit of the Web's Draft angle and Thickness, an edit of the Shell and one of the sketch's plane that the walls follow: a drawer tray with dividers |
| `springs-and-threads` | Solid modeling | a sketch on XY, Center Diameter Circle, Extrude, a sketch on a face, Extrude Join, Coil as a new body, an edit of its wire, Thread (cosmetic M10 over a length), an edit that models it: a screw with a compression spring round its shank |
| `moving-and-mirroring` | Solid modeling | a sketch on XY, 2-Point Rectangle, Extrude, Center Diameter Circle, Extrude as a new body, Move of the peg by an angle about X, Move with Create Copy, Combine Join, an Extrude Cut of what sticks out below, Mirror in YZ joined to the body: a coat rail with four leaning pegs, from half a rail and one peg |
| `splitting-a-body` | Solid modeling | Box, Fillet of every edge, Shell without an opening, Offset Plane, Split Body by that plane with the name kept on the bottom piece, Move of the lid by half a turn, and an Edit Feature of the plane that both pieces follow: a hollow case cut into a base and a lid |
| `embossing-and-engraving` | Solid modeling | Insert DXF for the outline, Extrude, Insert SVG on the top face, Emboss of a gear, Emboss with the type Deboss for a sunk field, Engrave with a ball end along a border and with a V bit along single-stroke lettering, an edit of the letters and one of the plate's thickness that all of it follows: a workshop door sign |
| `projected-geometry` | Reference geometry | a sketch on the base's top face, Project of its border, Sketch Dimension to the projected edges, Extrude join and cut; Intersect, Include 3D Geometry, Break Link, Redefine Sketch Plane, and an Edit Feature of the base that the projected border and the features on it follow: an angle bracket with a rib |
| `construction-planes` | Reference geometry | a sketch on XY, Extrude, Plane at Angle from the base's top face about its front edge, two sketches on the leaning plane, Extrude Join, Offset Plane from the leaning plane with a sketch on it, and an Edit Feature of the angle that every plane, sketch and extrude follows: a phone stand |
| `axes-and-points` | Reference geometry | Box, Cylinder, Axis Through Cylinder/Cone/Torus, Point At Center Of Circle/Sphere/Torus, Point At Vertex, Point At Edge And Plane, Point at Average of Points, Axis Through Two Points, Plane Through Point, Square To Line with a sketch on it, Extrude Join, Circular Pattern of the stay, Plane Through Axis And Point, Point Along Path, Axis Perpendicular To Face or Plane, Plane Through Two Edges of two axes, and an Edit Feature of the plate that the points, the axes and all four stays follow: a foot for a mast |
| `planes-from-geometry` | Reference geometry | Box, Point Through Two Edges, Three Planes and Along Path, Plane Through Three Points for a sloped front, Midplane, Tangent Plane on a knob with a flat cut on it, Axis Through Two Planes, Perpendicular Plane for a visor, Axis Through Edge with Plane at Angle about it, Plane Along Path for a cable notch, and an Edit Feature of the height that all of it follows: a desk console |
| `surface-modeling` | Surface modeling | a sketch on an upright plane, Line, 3-Point Arc and Line as one open profile, Finish Sketch, Surface Extrude Symmetric from picked curves, Thicken as a new body, an edit of the Thicken, Extrude Cut beside the surface body, Surface Extrude of a line on an offset plane, Thicken Symmetric with Cut and a target, an edit of the Surface Extrude that the bracket, its hole and its slot follow: a bent angle bracket with a mounting hole and an adjusting slot |
| `closing-a-shell` | Surface modeling | a sketch on XY, Center Diameter Circle, Surface Extrude of the circle into an open shell, Patch on its lower rim (flat) and Stitch with allow_open, Patch on its upper rim through five points and Stitch into a closed solid, Unstitch of the dome by its face on the stitch, Reverse Normal, Offset Surface of the cap along its turned face and of the wall inwards, an edit of the Surface Extrude that every pick on the wall follows: a canister closed from an open shell, its cap taken off |
| `trimming-surfaces` | Surface modeling | a sketch on XY, 2-Point Rectangle and Center Diameter Circle, Patch of the floor around its hole, Line, Surface Extrude of a bent wall across the floor, Trim of the floor and the wall by each other stitched into one corner, Extend of the floor's far edge as a lip leaning 15°, Untrim closing the hole in place, an edit of the wall's Surface Extrude that the trim, the lip and the untrim follow: a corner bracket cut from two sheets |
| `shaping-between-bodies` | Surface modeling | a sketch on XY, closed Line, Extrude, Ruled Surface off the top's four edges (a rim, mitred at the corners), sketches on planes across the block, 2-Point Rectangle, Patch, Surface Fillet of a divider into the solid's top face, Surface Chamfer of a second divider, Extrude of a lower pier, Blend from the block's top edge to the pier's (g1), Line, Boundary Surface between two lines with a crown, an edit of the fillet's radius: a display stand with dividers, a bridge and a canopy |
| `fairing-and-matching` | Surface modeling | sketches on XY, Center Point Arc, Surface Extrude of two arcs into a wall and a panel beside it, Match Surface of the panel onto the wall's end edge (g1), a sketch on an offset plane, Line, Boundary Surface with a crown, Fair Surface of the canopy within 0.5 mm, Edit Feature of the fair's tolerance: a curved panel and a canopy |
| `components` | Components | Rename root component, New Component, Activate Parent, Move Features, Create Components from Bodies, Move Bodies, Activate Component, Delete Component, Copy Instance (a bolt placed again), Mirror as the same part and as the opposite hand, Part Properties, Appearance on bodies and on components, and Replace Appearance: a mounting assembly organized into components, with four bolts and a pair of hooks, its brackets numbered as one part and its pin purchased, and given its looks |
| `fitting-parts-together` | Components | New Component, Box, Cylinder, Align of a bolt and its copy into two holes, Copy Bodies, Reparent of placements and a body in one go, a placement's Bill of Materials Type: two bolts in a base plate |
| `parts-that-move` | Components | New Component, Box, Shell, Cylinder, joints: a drawer on a slider with a stop and a lid on a hinge along an edge; Drag of the drawer, Solve Joints to an angle, Capture, Apply and Delete Position, Rigid Group of a handle and the drawer, Unlock, Move, Delete Joint: a small cabinet |
| `edited-where-it-is-used` | Components | Box, Insert Design of a bracket linked from a file of its own, Copy Instance, Move, Cylinder, Edit in Place of the bracket twice (a hole along the rod that stands here, a thicker foot), Paste from Design of the bracket as its file has it: a rod through two brackets |
| `linked-designs` | Components | New Parameter, New Component, Box, Insert Design of a bracket linked from a file of its own with its width set from this design's, twice, Cylinder cut and a rod, Change Parameters: two brackets on a plate that get wider together |
| `placing-parts` | Components | New Component, Box, Cylinder, Shell, Copy Instance, Paste New for a part of its own with a slot cut in it, Decal, Move of a placed part, three parts moved into another, Unground, a turn of the tray that they follow, Ground, an edit of the cup that both its places follow: a desk organizer |
| `materials-and-mass` | Components | New Component, Activate Component, Activate Parent, Cylinder, Box joined, Shell, Sphere and a smaller one cut out of it, Physical Material on bodies, New Physical Material, Edit Physical Material, Delete Physical Material with another in its place, Include in Mass, Mass Override: a desk lamp of a steel foot, an aluminium pole, an oak shade and a glass bulb, its cable left out of the mass |
| `parameters` | Parameters | parameters imported from a table, added, changed, renamed, commented, marked as favorite, moved, deleted and put into groups, Sketch Dimensions by name, a driven dimension named, Extrude, Shell, Box and Rectangular Pattern with expressions, one change that resizes all of it: a drawer organizer |
| `changing-the-timeline` | Parameters | Box, Fillet of its upright edges, Shell open below, a Cylinder joined, Suppress and Unsuppress of the fillet, the cylinder moved to before the shell so that it is hollowed too, a timeline group, the design's unit set to inches, its front turned to +X and a view saved with what it shows: a small housing |
| `reusing-features` | Parameters | Box, two Boxes joined as a hook, timeline features and the body renamed, two features edited as one change, and the hook pasted twice along the rail as features of its own |
| `imported-parts` | Importing | Insert STEP, Remove of a body that is not needed, a sketch on an imported face, Extrude, Hole with a Circular and a Rectangular Pattern, Insert Mesh, Activate Component, Convert Mesh, a Cylinder cut in the converted body, an edit of the wall holes: a mount for a bought stepper motor with a knob on its shaft |
| `pipes-and-sweeps` | 3D sketches | 3D Sketch, 3D Line, 3D Arc, 3D Point, 3D Control Point Spline, 3D Spline, Pipe (hollow, joined, then solid along a spline), a sketch on YZ, Center Circle, Sweep joined along a 3D spline: a towel rail with a hook and a brace on a wall plate |
| `pipes-on-a-tank` | 3D sketches | Helix on the tank's wall, Intersection Curve for a weld, Project To Surface of a label frame, 3D lines held by Along Axis and On Plane, a Pipe along each, an edit of the tank that all of them follow |
| `section-analysis` | Inspect | Cylinder as new bodies and cuts, Section Analysis across the part and along its axis with the other side kept, a saved section deleted and one renamed, Edit Feature of the bushing seen in the cut, a sketch inside the part with Slice, 2-Point Rectangle, Revolve Cut of a groove, a second section plane, both saved as one: a bearing housing with a bushing and a shaft, a quarter left standing |
| `fits-and-clearances` | Inspect | Box, Cylinder as new bodies, cuts and a join, a Torus cut, a press fit and a cast-in guard saved as intended contacts, a clearance requirement with a smallest gap, a no overlap requirement, a requirement in words, the guard moved and its contact unmarked, a thicker shaft that breaks the requirement and a wider bore that meets it again: a pulley on a shaft in a pressed-in bushing |
