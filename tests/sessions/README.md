# Recorded sessions

Each `<name>.nuocad` here is a design's whole log, recorded by hand in the app or from a calls file, with
`<name>.golden.json` beside it: what the design was after every entry. `tests/sessions.test.ts` runs on every change
(`scripts/test.sh`, CI) and gives every recording the same checks: each entry builds what it recorded, the file reads
back unchanged, stepping back and a cold replay agree, the final path alone builds the same design, undoing everything
and redoing it comes back, the app's Open shows it, and a scripted session records the same log again. A coverage gate
fails when a command the core implements is in no recording.

A **demo** (`demos/`, its README says how) is recorded the same way and gets the same checks; it shows a feature group
to a person, so it holds no refusals, reads or dead ends. Behaviour to pin down belongs here.

## When to add or change one

- **A new command, or a command that gains a parameter or a behaviour:** add a session that uses it, or add calls to
  an existing calls file. The coverage gate names commands no recording uses; `UNCOVERED` in `tests/sessions.test.ts`
  lists the gaps that exist today and may only shrink.
- **A bug that a sequence of steps shows:** record that sequence; it stays as a regression test.
- **A golden file that fails:** read the first entry it names. If the change was not meant to move that design, fix
  the code. If it was (a contract break, a kernel upgrade with a known effect), write the golden again and say why in
  the commit; the golden diff is one line per entry, so review shows which entries moved.

## How

**From a script** (an agent's usual way). Write `<name>.calls.json`: a `description` and a list of calls, each the
`OpCall` the UI sends (`src/runtime/protocol.ts`) with its `intent`. Images a canvas shows go in `assets` (base64 PNG or JPEG bytes): they enter the design's asset store
before the first call, a call names one as `assets/<sha256>.<ext>`, and recording saves them in the project file. A string `$<n>` stands for the step id call `n`
made, `$<n>.<path>` for a value of its result (`$1.created.points.0`). A call with `"refused": "<ErrorCode>"` must be
refused with that code. A read (an export or a query, which lands nothing) sits between the calls as
`{"read": "file.save_mesh", "params": {...}, "intent": "..."}`, with `refused` or with `expect`: values its result must
hold, each key given (recursively; a list item by item). Then:

```sh
bun scripts/project.ts record tests/sessions/<name>.calls.json   # writes <name>.nuocad and <name>.golden.json
```

Recording runs on a fixed clock, so the same calls give the same file; the test records every calls file again and
fails when the log differs, which catches a change in what a step decides when it lands (a snap, an id, a region).

**By hand in the app.** `bun run dev`, build the design, File › Save into `tests/sessions/<name>.nuocad`, then

```sh
bun scripts/project.ts golden tests/sessions/<name>.nuocad
```

A hand recording keeps how a person worked: tool clicks, snaps, undo and redo. Its calls are not kept, so it has no
re-record check.

`bun scripts/project.ts replay <file>` checks one recording against its golden outside vitest, and `check <file>`
reads it without replaying.

## The corpus

| Session | Made | Covers |
|---|---|---|
| `plate` | by hand in the app, 2026-11-18 | rectangle, four sketch fillets, finish, extrude, undo, redo |
| `sketch-draw` | calls | every drawing tool, an extrude of every region, Edit Sketch |
| `sketch-constrain` | calls | every constraint, a dimension, its driven toggle and its switch back to driving at a typed `value`, construction, delete, drag, a refused finish |
| `modify-solid` | calls | chamfers, fillet, trim, break, extend, mirror, move, a region picked by a point, solid fillet, amend, undo, redo, retract, cancel, a symmetric extrude |
| `sketch-pattern` | calls | a bolt circle about a new centre point, edited and flipped; a grid of slots along a live guide line that is then turned; a dragged and a dimensioned copy; a refused count; a refused move of a copy without its seed; a deleted copy ending its pattern; an extrude |
| `sketch-offset` | calls | Offset of a rectangle toward a point, its copy following a dimension and an amended distance; a circle both ways; an open chain one side and two; a refused offset; the rings extruded; undo, redo |
| `sketch-offset-modify` | calls | Extend, Break and Move refused on a copy; a fillet releasing a copy and an amend still moving it; Trim releasing a circle's copy; a dragged source taking its copy along, a dragged copy refused; deleting a source releasing the offset, its copy kept as plain lines, undone; a copy's side releasing the rest; Extend lengthening a source in place, its copy following |
| `sketch-offset-dimension` | calls | A driving dimension on an offset's copy (#32863): a rectangle offset inside with its height free, the copy's upright dimensioned and the rectangle following, the dimension amended, a second height refused, undo, redo; a free point dimensioned from the copy's top moving while the rectangle keeps its size; the frame extruded |
| `sketch-offset-overrun` | calls | An outline with a short line across a corner offset inward from a pick of that line, the line left out and its neighbours' copies meeting at their crossing (#32535); an amend that would give the line room for a copy refused, one that leaves it run over moving the copy; the ring extruded |
| `sketch-offset-rounded` | calls | A rounded rectangle offset inward past its corners, the arcs retired and back under their ids as the distance is amended; undo, redo; the ring extruded |
| `sketch-offset-shared` | calls | A source corner dragged below a rounded copy's depth, the copy's corner arcs retiring; an arc and a line drawn from a copy's corners, following a dimension that moves the source; an amend sending the Offset dialog's defaults back; a copy's side deleted and its shared corner dragged free; a fillet at an offset circle's centre refused |
| `trim-path` | calls | Trim along a path across a stepped corner, Break at a shared corner, a drag of the freed end |
| `reference-geometry` | calls | a sketch on a face, Project (a face, a corner, an earlier sketch's curve, the origin, an axis, a plane), Intersect, Include 3D Geometry, Break Link, refusals of a second copy and of trimming a projected curve, Redefine Sketch Plane, an amend every projection follows, a tab across a projected border extruded whole from one piece, and an amend that drops a projection's reference while a Break Link by id still finds its link |
| `sketch-names` | calls | a sketch name already in use refused at create and at a rename, Edit Sketch by name, a name freed by undo |
| `sketch-corners` | calls | fillets and a chamfer of lines that share no end, a fillet of a line and an arc drawn to meet, four fillets that take a rectangle's short sides away, an extrude of the slot |
| `constraints-wider` | calls | the wider constraint and dimension inputs (package 5): points at curve crossings, polygon, concentric, tangent, coincident with a midpoint, coincident on two lines (collinear), dimensions to edges, negative distances, clockwise arcs, symmetry, AutoConstrain |
| `splines` | calls | fit and control point splines, Curvature and a spline Tangent: closed by a line, periodic, cut by a line and trimmed under, a fit point dragged, mirrored; refused constraints and Trim on a spline's curve, and a coincident that would leave a closed spline unable to close; an extrude of every region |
| `ellipses` | calls | ellipses with and without axes, a minor radius dimension, a line tangent to one, a point onto one, a mirrored one (its copy equal to it), Equal of two and a major end dragged in past the radius across; refused Break, Concentric and Equal to a line; an extrude of every region; an ellipse's centre dimensioned to the y axis, the ellipse moving whole |
| `sketch-dimension-orientation` | calls | sketch.dimension's `orientation` (vertical, aligned) and types `distance_x` and `offset` as upstream's recipes send them; a line to an ellipse refused; a Tangent Arc from a control point spline's end, its leg then bent, and one from a fit point spline's end; Fix on a projected outline adding nothing, and Polygon over it refused; a line to a circle's edge with a type upstream ignores there, a refused `sweep` |
| `sketch-axes-edges` | calls | the sketch's own axes `x` / `y` as operands (a dimension keeping a line parallel to x, a point onto y, Symmetry about y, Tangent to x, Mirror about x, Equal with an axis refused) and model geometry as operands (Collinear with a plate's edge, a dimension to an edge, Coincident on a corner and at an edge's middle, a dimension to the origin X axis, an edge the plate lacks and a lowercase `{axis}` refused), an amend of the plate that the edge constraints follow, undo, redo; two steps sharing the x axis line, the first amended onto y and then retracted, the second staying on x |
| `sketch-faults` | calls | faults where the sketch packages met: a clockwise arc trimmed (staying clockwise), broken and offset (the new piece and the copy anticlockwise, as upstream); a chamfer of a line and an arc refused; a point keeping its side of a circle as a line distance is added; an ellipse moved alone taking its axes; a mirrored arc moved, its copy following; a drag of a projected edge refused naming Break Link; a circle broken in two, both halves mirrored and one moved, the step landing solved |
| `dimension-edits` | calls | the calls the inline dimension editor sends for dimensions whose step holds no value: `sketch.toggle_driven` with a value on an AutoConstrain dimension, then an amend of it; a Fillet's and a rounded rectangle's radius; a Trim-released offset's dimensions edited through the offset's distance; an AutoConstrain distance typed negative through `sketch.toggle_driven`, flipping to the other side, then amended from the side it is on (a positive value keeps it, a negative one turns it back) |
| `sketch-mixed` | calls | the packages in one sketch on a plate's top face: the face projected, a fit point spline, an ellipse, an offset, a circular pattern, a polygon, a dimension to the sketch's x axis and one to a model edge; an offset of the spline and a fillet at a projected corner refused; AutoConstrain over all of it; the offset ring and the spline's region extruded; the plate amended thicker and wider, the projection and the edge dimension following; undo, redo |
| `sketch-ported-small` | calls | two small upstream ports (80fb02f0b, b5d931ff4): an ellipse drawn with a typed major and minor radius (sketch.draw.dimensioned, as the Ellipse tool's value boxes send it), amended, and a role it does not take refused; a construction line offset both ways, the source and each copy trimmed at their starts twice, each copy keeping its distance on the end it keeps |
| `sketch-distort` | calls | an L outline without inferred constraints and a dimension that pulls it through itself, one region becoming three (the change report's profiles_changed case) |
| `preferences-sketch` | calls | the calls Preferences › Sketch changes: a first length dimension that does not scale the drawing (`scale_sketch: false`), one that scales it about the sketch origin (`scale_about_origin`), and a rectangle drawn with Shift as a square followed by its Equal, then sized by one dimension |
| `edit-feature-all` | calls | Edit Feature's OK on whole-sketch and whole-body selections: an `"all"` extrude amended with `"all"` kept, Edit Sketch adding a region the extrude takes too, a corner fillet, an `{all}` fillet after it amended with `{all}` kept, undo, redo |
| `extrude-arrow` | calls | the Extrude dialog's arrow on the canvas (`tests/extrude-arrow.test.ts` drags it and checks each extrude here is what the dialog sends): a stem drag from 10 to 15 mm, a drag through the profile plane, Symmetric's half arrow, a double-click reversal, and an edit by the arrow amending the step |
| `svg-import` | calls | sketch.insert_svg (plan scans P1): an SVG plate with holes and a text inserted into the open sketch (the text left out), a pixel drawing read at 72 dpi, sized by width, turned about its middle and fixed, a cubic and quadratic outline placed by its middle; a path, a bad dpi and a file with no shapes refused; the plate's place amended, its ids kept; undo, redo; every region extruded |
| `svg-insert-plane` | calls | sketch.insert_svg with no sketch open: one step on the XZ plane naming its new sketch (upstream's `plane` and `name`), its place amended, an amend of its plane refused, undo and redo taking sketch and drawing together, an extrude; a taken name and a bad plane refused with no sketch left behind; an insert onto the extrude's top face |
| `dxf-insert` | calls | sketch.insert_dxf with no sketch open: an ASCII DXF in mm (a polyline with bulges as arcs, a block inserted twice, a TEXT left out with a warning) as one step naming its new sketch, its place amended, `dpi` and `size_from: viewbox` refused, undo and redo, an extrude; a DWG refused; a binary DXF in inches sent as base64, inserted fixed onto the extrude's top face |
| `canvases` | calls | canvas commands (plan scans P3) on an image asset the calls file carries (`assets`): insert, calibrate, straighten, edit (opacity, lock, a hand placement), a calibrate of a locked image and a move of an anchored one refused, Frame Sketch into a new sketch that is then renamed (the anchor kept), an insert on the front plane framed as it lands, an amend, delete, undo, redo, an insert framed into the open sketch; (P4) canvases on a model's top face and a wall by step and role, following the face through an amend, a face given by a point that is on no face refused, selection.delete of two (a dry run, the locked one kept), undone, and of the locked one alone refused |
| `decals` | calls | `canvas.decal`: a decal by a point on a model's top face, one on a wall by step and role, a canvas on the top face by a point 1 mm proud of it (`plane: {face: [x, y, z]}`); decals at a point on an edge and on no face refused; the model raised, every image following its face; a decal framed as it lands, undone and redone; a decal's opacity edited |
| `canvas-trace` | calls | canvas.to_sketch (plan scans P5) on a PNG and a JPEG asset: the whole picture, one colour region at tolerance 0 (a ring and its hole), two regions into one named sketch; a pick off the image, a tolerance that takes everything, an amend of a traced step and a trace with a sketch open refused; the traced shapes extruded; a region of a framed canvas traced where its frame shows it; undo, redo |
| `booleans` | calls | `solid.combine` join of oracle 13's box and cylinder; a cut extrude from a sketch on the result's face (every body before it in scope) and a join extrude onto the face's body; the box renamed and the pocket amended deeper, the combine and the joins following the renamed body; a body combined with itself refused; undo, redo; a bridge joined with `all_bodies_touched` to a post apart from the box; a cut clear of every body, which warns |
| `emboss` | calls | `solid.emboss` (plan scans P8): upstream's block_logo square raised with no face, undone, then sunk onto the picked top face, shifted and turned; the deboss amended shallower and to an emboss, the block amended taller and renamed, the emboss following; an unknown mode and a mark off the face refused; a label raised from a flat top whose edges are rounded, beside the first emboss on that face; (2026-12-14) a tag sketched on a plane touching a can's wall, wrapped onto the picked wall and amended deeper, moved past the can's top and refused; a band touching the wall sunk round it with no face picked; undo, redo |
| `extrude-extents` | calls | `solid.extrude`'s extents (upstream at `0d753a90`): a hole cut Through All that stays through when the box is amended taller; a post To Object up to the box's top picked by a point (recorded as the face) with `to_offset`, following the box amended lower; a pin up to a corner; a block on Two Sides with `taper` and `taper2`; a symmetric tapered block; a blind hole with `through_all2` from a mid plane; a slanted To face, a taper that closes the profile and `to2` refused; undo, redo |
| `engrave` | calls | `solid.engrave` (plan scans P9, NuoCAD's own command): grooves along a sketch on a block's top: an open corner of two lines cut with a V, a circle with a ball on the picked top face (beside the first groove), an arc and a control point spline with a flat end mill, the sketch named by its name; the V amended to a narrower one with a tip; a ball wider than the circle bends, a mill through the block and a curve the sketch lacks refused; the block amended taller, the grooves following; undo, redo |
| `stl-export` | calls | `file.save_mesh` (M4, a read between the steps): a block saved as a 12-facet binary STL; its vertical edges rounded and a pin added; the pin alone as ASCII in inches; both bodies at Fine and at a 0.05 mm chord; both as a 3MF in centimetres; ASCII with 3MF, a chord under 1 µm and an unknown body refused |
| `surfaces` | calls | surface bodies: upstream's bent sheet swept from picked curves (a line, an arc, a line on XZ) and thickened toward the bend's axis, the thickness amended, undone and redone, a solid refused as Thicken's input, the sheet's distance amended with the thicken following, then the sheet renamed with the thicken keeping it (it records the step that made its surface); a square with a circle inside swept from its default profiles (the circle merged away) symmetric, and thickened about its middle; an ellipse and a fit-point spline swept into sheets and thickened (a regression: their walls were C0 inside, which OCCT's offset refused); two lines crossing at their middles swept into a wall each, and an arc whose ends all but meet swept into a full ring (regressions: the crossing failed, and the arc was refused as shorter than 1e-6 mm); a block, and a blade swept across it and thickened about its middle into a cut with the block as its target, the block renamed with the cut keeping it, the slot widened |
| `sketch-move-copy` | calls | Move/Copy Sketch Entities as its dialog sends it (`tests/ui-sketch-move.test.ts` makes each move in the dialog and checks the call): a circle moved from its centre onto a rectangle's corner by From and To; a copy of the rectangle turned a quarter about that corner, picked as Center; the rectangle moved by its X arrow and turned by its ring; an extrude of every region |
| `design-properties` | calls | `document.metadata.set` and `document.metadata.remove` (each one step) and the `document.metadata` read: a block's project, author, part number, description and licence set in one call with another tool's data, read back; a call that changes nothing; a revision, a material and a finish; a 3MF whose Title, Designer, Description and LicenseTerms come from them; the author removed, undone, redone; the block amended between property changes; (2026-12-18) a description with a CR line end, a zero-width space and a right-to-left override, the 3MF keeping the line end and naming the two characters it left out in `warnings`; an unknown key, a number for the author, a component's part property and an amend of a property step refused |
