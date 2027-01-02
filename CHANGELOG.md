# Changelog

Every solidcraft port iteration names the upstream commit it was ported from (AGENTS.md), so a newer
solidcraft checkout can be compared against it: `scripts/solidcraft-sync.sh --repo ~/Projects/solidcraft`
lists what moved since the ledger pin, and the porting guide §13.3–13.4 says what to do with it.

## Joints in the app

Ported from solidcraft at `ca999a7d371d45aae4e5380d6d927442a1d949fd` (`crates/ui-egui/src/dialogs_assembly.rs`, `joint_drag.rs` and
`joint_symbols.rs`), on NuoCAD's own joints. The plan is "Joints in the app" in `docs/plans/2027-01-01-agent-command-interfaces.md`.

### Added

- **Join parts in the app.** Joint (J, in ASSEMBLE) takes a face, an edge or construction geometry on each of two parts, and shows the
  parts where the joint puts them while you choose: one of seven kinds, which part moves, flipped or not, an angle or a distance, limits and a
  name. Rigid Group holds the parts you click together.
- **Move parts by pulling them.** A part that its joints let go somewhere follows the pointer, with everything that hangs on it, as far
  as joints and limits allow; what stops it is said beside the pointer. Letting go is one step to undo, and Escape leaves all as it was.
- **See and change joints.** Each component has a Joints folder in the browser, and each joint a symbol in the view that shows how it
  moves. Double-click edits, F2 renames, V hides, Delete deletes; the menu drives a joint to a number or releases a rigid one.
- **Joints that an edit opened are named**, in the browser, in the view and in a notice with a Solve Joints button. No part moves by
  itself after an edit.
- **Kept positions.** Capture Position keeps where the parts stand under a name; a double-click in the browser's Positions folder goes back.
- **For agents:** `occurrence.drag` goes on from where an earlier drag stood (`from`) and leads a point to a line of sight (`along`), as what
  a picture shows at a pixel. `selection.get` and `select.set` know joints, and the design's state lists joints and kept positions.

## v0.27.0 (2027-01-02): agents can do what the windows do

Ported from solidcraft at `ca999a7d371d45aae4e5380d6d927442a1d949fd`, with interfaces of NuoCAD's own. The plan
`docs/plans/2027-01-01-shared-agent-operations.md` lists 95 of solidcraft's commands with the call that does each, the test that shows it
and what differs. All new commands are for agents so far; only the wedge has a dialog.

### Added

- **Features as something an agent can read, change and carry.** `timeline.inspect` shows every value of a feature with its formula,
  what it builds on and what builds on it. `timeline.edit` changes values or whole definitions of several features as one step.
  `timeline.export_script` gives features as a recipe, and `timeline.paste` lands it again, moved, on other faces or in another design.
- **Agents can rename features and bodies** (`timeline.rename`, `body.rename`), several at once (including swapping two sketch or construction names).
- **Agents can turn a camera step by step.** `view.navigate` starts at a standard view or a given camera, orbits, pans, zooms, levels and
  fits, and gives the camera it ends at. Your own view stays where it is until `view.apply`.
- **Pictures in the style that shows the point.** `screenshot` draws wireframe, hidden edges and the other styles solidcraft has, fades or
  leaves out parts, and shows planes, axes, points and sketches. None of it changes the design or what you see.
- **Five more ways to judge a shape**, as numbers with the faces they are of, and as colours in a picture: which kind of surface each face
  is, what overhangs when it is printed, which component is which, the control points of a surface, and how curves bend along their length
  (`inspect.surface_types`, `inspect.overhang`, `inspect.colored_components`, `inspect.control_net`, `inspect.curvature_comb`).
- **Files for printers and other programs.** For agents, `file.save_mesh` also writes OBJ and GLB, ASCII STL with one named solid per face
  (`solids: "face"`), a placed component's bodies as one 3MF or GLB object of parts (`objects: "component"`), and lays chosen flat faces on
  the print bed (`lay_on`). The app's Save as Mesh dialog keeps STL and 3MF.
- **Wedges** (`solid.wedge`), with a dialog beside Box: a box whose far side is drawn in to a smaller face or an edge.
- **A corner cut off** (`solid.vertex_chamfer`), by one distance or three.
- **A face pulled straight out.** With `sides: "straight"`, `solid.offset_face` gives the face new walls along its normal instead of
  letting its neighbours run on.
- **A rounding becomes a bevel, or the other way** (`solid.convert_blend`), and what was built on its faces stays.
- **Text in sketches** (`sketch.text`), in one font, to emboss, engrave or cut. It may hold the value of a parameter and changes with it.
- **Circles that touch two or three curves, curved slots, and rectangles from the middle of a side** (`sketch.circle.tangent`,
  `sketch.slot.arc`, `sketch.rectangle.edge_center`). Where several circles fit, the answer lists them all.
- **Centre lines and lines without an end** (`sketch.line_type`, and `infinite` of `sketch.construction_line`).
- **Splines can be worked on after they are drawn** (`sketch.spline.edit`): put a point in, run on past an end, take one out, show the
  control polygon. Control point splines can have degree 5.
- **Sketch curves can be copied, cut and pasted** (`sketch.copy`, `sketch.paste`) within a sketch, to another one or to another design,
  with their tangent handles, constraints, dimensions and formulas. The answer names what had to stay behind.
- **3D blend curves and point moves.** `sketch.blend_curve` draws a smooth 3D curve between two 3D curves that follows them when they
  change, and `sketch.move_points` now also moves points by a relative offset (`by`) and moves points of 3D curves.
- **A group's name, scale and curves can be changed** without ungrouping it (`sketch.group.edit`), and an offset can be let go of the
  curve it was made from (`sketch.offset.break`).
- **Sketches move into the part they belong to.** `component.move_features` with `to_parts` takes each sketch on a part's face into that
  part, where it stays on the face.
- **A whole assembly into files.** `component.extract` takes one component, several or all, names the files after them and links them.
  Files are written only where the host writes files (`nuocad-mcp`, all files or none); in the open app the new designs stay inside the
  open design.
- **One placement back into a saved position** (`component.apply_position` with `occurrences`), and the rest stays.
- **Commands as TypeScript** (`describe_command` with `as: "typescript"`): a compiler then finds a wrong name or value in a script
  before the design does.
- **More of a solidcraft design comes over:** opening `.sc` / `.solidcraft` files now brings over wedges (`solid.wedge`), cut corners
  (`solid.vertex_chamfer`), centerlines and infinite lines.
- **Four demos:** Words on a part, Curved slots and margins, Wedges and cut corners, and Reusing features.

### Fixed

- **Where a sketch in a placed component lies** is now read in the whole design's coordinates (`world_plane` and each point's `world` of
  `sketch.inspect`), not in its component's.
- **Breaking a link to a design whose sketches moved after they were used** (`component.break_link`) now keeps its history instead of
  dropping back to snapshots, and keeps feature names given with `timeline.rename`.

## v0.26.0 (2027-01-02): agents can try a change before they make it

Ported from solidcraft at `ca999a7d371d45aae4e5380d6d927442a1d949fd`, with interfaces of NuoCAD's own. The plan
`docs/plans/2027-01-01-agent-command-interfaces.md` lists every command with what differs from solidcraft.

### Added

- **Agents can try any change first.** `edit.try` runs a command, a batch or an edit on a copy of the design and says what it would do
  to bodies, features, references, requirements and sketches. The design stays as it is, and the answer holds the call that makes the
  change.
- **Agents can delete features knowing what goes with them** (`timeline.delete`), put features into named groups
  (`timeline.move_to_group`), and look at the design as it was at any place of its timeline without moving it (`timeline.roll_to`).
- **Back to the saved file without losing anything.** `file.revert_saved` takes the design back to its file or to an earlier revision,
  says what it set aside, and how to get that back.
- **A saved design can keep what its bodies came out as.** With `results`, `file.save` stores their measures or exact shapes.
  `timeline.compare_saved` later says whether the design still builds the same, and `timeline.use_rebuilt` takes a saved body back.
- **A copy of a body without its history** (`body.remove_history`), for a fixture or to hand on: the original stays as it is.
- **Agents can find things in a design** by name, kind or placement (`browser.find`), and see along a line what hides behind what
  (`browser.show_hidden_at`) without changing what you see.
- **A design can say which side is its front.** `view.frame` turns the standard views, Home and the agents' pictures to it (the view
  cube's axis tips stay on the world's axes). Nothing in the design moves.
- **Saved views that know when they are out of date.** `view.save` keeps a camera with the faces or parts it is of. When they move, the
  view goes along, and when they change, it says so. `view.normal_to` gives the camera that looks straight at a face.
- **Agents can judge a shape before it is made.** `inspect.curvature_map` finds corners too tight for a cutter, `inspect.draft` walls that
  will not leave a mould, and `inspect.accessibility` what a tool can't reach and what is in its way. Each names the faces and places.
- **Blends, shells and offsets can be proven** (`document.certify_geometry`): that a fillet has its radius and runs smoothly into its faces
  everywhere, not only where someone measured. What can't be proven is listed as such.
- **How a loft joins its sections** (`solid.loft.handles`): which corner goes to which, how far it twists and how its walls leave the ends,
  also before the loft is made.
- **Placed parts can be joined** (`joint.create`): hinges, sliders, pins in slots, balls and rigid joints, with limits, on the faces and
  edges that meet. `joint.list` says what can still move, and `joint.solve` turns a joint to a value or closes what an edit opened.
- **Parts move as their joints let them** (`occurrence.drag`), and the answer says what held them where they stopped. Moving or aligning
  a part so that a joint would open is refused unless `keep_joints: false` is passed, which leaves the joint open for `joint.solve` to close.
- **Positions of an assembly are kept by name** (`component.capture_position`, `component.apply_position`), such as shut and open.
  `component.unlock` lets parts go that were held together.
- **A linked part can be changed where it is used** (`component.edit_in_place`): drilled along a rod that only this design has, for
  example. The agent says whether the part's file changes, a new file is made or only this design, and sees every place it would change.
- **Parts of another design can be brought over** (`component.paste_from_design`), with their steps or as finished shapes, also as they
  were at an earlier revision.
- **Which designs use a part** (`inspect.where_used`): every design in a folder that links it, itself or through others, which revision
  each one holds, and which files could not be read.
- **Agents can tidy a roughly drawn sketch and say what they did.** `sketch.loose_ends.tie` joins ends that only touch, each tried first,
  and says which it left and why. `sketch.auto_constrain_from_datum` places a sketch from one point and answers for every constraint.
  `sketch.constrainer` lists what two lines or points could be to each other, with what each would move.
- **Radius or diameter, as you like.** A circle's dimension can show either, and so can a distance from a construction line, for turned
  parts (`sketch.toggle_diameter`, and "Toggle Radius / Diameter" in the right-click menu). It goes on following its parameter.
- **A section that stays on its path.** `sketch.constraint.pierce` holds a point where a curve of an earlier sketch, or an edge, goes
  through the sketch's plane. Where it does so more than once you say which place you mean, and that one is kept when the curve moves.
- **Say how a spline leaves its points.** `sketch.spline.handles` adds a tangent handle at each fit point without moving the curve, and sets
  the direction and strength where you want another one. Each handle is a point with a construction line, so a constraint or a dimension
  can hold it, and you can drag it. `sketch.constraint.curvature` now works on a fit spline once it has tangent handles. `sketch.inspect`
  lists the curve's direction, strength and curvature at every fit point.
- **Splines with tangent handles come over from solidcraft files as they are.** They used to lose their handles and change shape.
- **Change the curves of a group without ungrouping it.** `sketch.group.open` runs edits inside a group in one step: a fillet, another size,
  a new hole. Everything outside stays where it is, what ties the group to the sketch is kept, and the group closes on its new shape.
  An edit that would reach outside is refused.
- **The outline of a body, as curves to work with.** `sketch.fit_curves_to_section` draws where a sketch's plane cuts a solid, a surface or
  an imported mesh, as few lines, arcs, circles and splines as keep within a tolerance, and says how far off each outline is. The curves
  are free to edit. When the body changes later, `sketch.section_deviation` says by how much they no longer fit it.
- **Another outline under a finished part.** `sketch.replace` gives a sketch a copy of another sketch's contents, with its constraints,
  dimensions, patterns and groups. The new curves take over the names of those they stand for, and everything built on the sketch is compared
  before and after: where a feature would fail, lose the face it stands on or get another one for it, the call is refused, says so, and lists
  the curves that could stand for the missing one.
- **Points on a broken link stay together.** After Break Link, a point held on the freed geometry no longer moves half way when the
  link's old source is changed.
- **Joints and saved positions go along** when a component becomes a design of its own, comes back from one, or is packaged.
- **Results of smoothness checks stay available for the session** (`view.status_details`, the last 32 evaluations until the design is
  closed), with whether they still hold for the design as it is now.
- **No app UI yet for joints, positions, saved views and timeline groups.** Those features are for agents only so far (`TODOS.md`).
- **File commands for agents in the browser app.** Because the browser app reads no folders and writes no file besides its own, agents
  there cannot run `inspect.where_used`, can only run `component.edit_in_place` with `destination: "here"`, and cannot read or write
  external design files by disk path (`component.paste_from_design`, `file.revert_saved`, `timeline.compare_saved`, `timeline.use_rebuilt`,
  `component.extract`).
- **Library (`nuocad/mcp`, `nuocad/mcp/server`).** Exported `nodeDesignWriter` and `nodeWhereUsed`, added `designWriter`, `whereUsed` and
  `ownDesign` options to `nuocadTools`, and added `expected_document` and `expected_files` guards on mutations (carried by `edit.try`'s
  `apply`).

## v0.25.0 (2027-01-02): commands for agents that design mechanical parts

Ported from solidcraft at `ca999a7d371d45aae4e5380d6d927442a1d949fd`. The plan `docs/plans/2027-01-01-agent-cad-commands.md` lists
every command with what differs from solidcraft.

### Added

- **Leave features out and bring them back.** Right-click a feature in the timeline and choose Suppress Features. It stays in the
  timeline, dimmed, until Unsuppress Features brings it back. Agents use `timeline.suppress`, and `timeline.reorder_many` moves
  features to another place in the timeline.
- **Agents can try something and go back.** `edit.checkpoint` remembers the design as it is for the session (the latest 16) and
  `edit.restore_checkpoint` goes back to it; redo brings the trial back. `timeline.dependents` says beforehand what would fail
  without a feature, and `timeline.compute_all` builds the design from nothing and compares.
- **Agents can ask what a design holds** with `document.inspect`, and with `document.revision` whether it changed. `document.units`
  records the unit lengths are shown in: the app goes on showing mm, a sketch's DXF export can follow it, and no size changes.
- **Agents can ask for the exact geometry of a finished part.** `model.faces`, `model.edges` and `model.select` give each face and edge
  with its sizes and the reference a command takes, `inspect.holes` every hole with its thread, fit and recess, and
  `inspect.hole_stacks` the holes of several parts that one screw goes through.
- **Agents can check a part before it is made**: wall thickness (`inspect.thickness`), smallest radius (`inspect.minimum_radius`), how
  smoothly faces meet (`inspect.continuity`), whether material is where it should be (`inspect.classify_points`), and a chain of
  tolerances (`inspect.tolerance_stack`).
- **Agents can check how parts go together**: which placed parts nothing holds (`inspect.free_occurrences`), and what a part meets on
  its way along a line (`inspect.sweep_clearance`). Measures taken at samples say so in their answer.
- **Cones**, pointed or cut off, with a dialog beside Box and Cylinder (`solid.cone`).
- **Agents can change a finished body by its faces**, one imported from STEP too: `solid.offset_face`, `solid.transform_face` and
  `solid.replace_face` move faces, `face.delete` takes a hole, a boss or a rounding away and closes the gap, `solid.split_face`
  cuts a face in pieces, and `body.repair` mends an open or faulty body.
- **Agents can scale, align and enclose bodies**: `solid.scale` by a factor or to a size, `solid.align` a face, edge or corner onto
  another and keep it there as the design changes, `solid.bounding_solid` for a box round bodies with a margin.
- **Agents can cut what a moving tool cuts.** `solid.solid_sweep` carries a solid along a path, a line, a turn or a screw motion and
  makes, adds or cuts the space it passes through. `solid.boundary_fill` makes a solid of the space between bodies and planes, such as
  what a cup holds.
- **Agents can repeat bodies and features along a path** (`solid.pattern.path`): a sketch's curves, a 3D route or a body's edges, by a
  spacing or spread evenly, turning with the path or not.
- **Agents can fit parts together without working out distances.** `occurrence.align` sets a bolt's head on the rim of its hole, or any
  face, edge, corner or plane of a placed part onto one of another. `occurrence.bom_type` says how one placement counts in the parts
  list, and `assembly.bom` follows it.
- **Agents can rearrange an assembly in one change.** `browser.reparent` moves placed parts, features (between components that
  stand in the same place) and bodies into a component, and `component.copy_bodies` copies bodies into one, each where it stands.
  `component.move_bodies` now also works between components that stand in different places.
- **A flat face as a DXF drawing** for a laser, water jet or router, without drawing a sketch first (`file.export_face_dxf`).
- **A STEP file can say which design it came from.** With `stamp: true`, `file.export_step` writes a fingerprint of the design into the
  file, and `file.verify_export` tells later whether the design changed since. It checks where the file came from, not its shapes.
- **Agents can link one design into another.** Through the `nuocad-mcp` server, `component.insert_design` brings in a design file
  as a component that stays linked to it, with values for its parameters that may follow this design's. Update Links and Relink
  bring in its changes, and what was built on its faces stays there while the linked design still has them; faces of a STEP file
  that was replaced inside the linked design have to be picked again. Break Link brings its features here, keeping bodies as moved,
  coloured, left out of the mass, used up or deleted, and keeping a design linked inside it in its one component.
  `component.set_link_parameters` and `component.link_mode` change a link.
- **Agents can turn a component into a file of its own** (`component.extract`), find the other components that are the same part
  (`component.copies`) and make them placements of it (`component.replace_with_link`). Files of linked designs are read and written
  through `nuocad-mcp`; in the open app the new design of `component.extract` stays inside the design that is open.
- **One file to send.** `file.package` saves a copy of a design with everything it links inside, with the features or as finished
  bodies only, dropping folder paths of linked files (also inside designs that stay linked in the package, and in relink notes).
- **Agents can refine a sketch they or somebody else drew.** `sketch.merge_lines` makes one line of pieces, `sketch.move_points` and
  `sketch.detach_point` move and open corners, `sketch.unlink_curve_group` takes a curve out of a group of equal or parallel curves
  only, and `sketch.chain` and `sketch.loose_ends` say what is connected and where a gap is.
- **Smooth curves for agents.** `sketch.blend_curve` joins two ends tangent by default, or sharing their curvature with `g2` or
  higher, and `sketch.spline.fit_tolerance` puts a spline through measured points, as close to them as asked. `sketch.spline.reverse`
  turns one.
- **Construction lines by what they touch** (`sketch.construction_line`): at an angle, parallel, tangent to one or two circles, or
  halving the angle of two lines.
- **Tolerances on a dimension.** `sketch.dimension_tolerance` adds deviations, an ISO fit such as H7 or a count, and the sketch shows
  them beside the value.
- **Agents can look after projected geometry.** `sketch.references` says what each projection reads and whether it is lost,
  `sketch.freeze_link` keeps it as it is, `sketch.repair_link` gives it another source, `sketch.remove_link` takes it out, and
  `sketch.update_references` reads frozen ones again.
- **Curves from formulas.** `sketch.equation_curve` draws x(t) and y(t), or y = f(x), with the design's parameters in the formulas,
  and the curve follows when a parameter changes. With a third formula it is a 3D curve.
- **Conic curves** (`sketch.conic`): part of an ellipse, a parabola or a hyperbola between two points, as full as asked.
- **Groups in a sketch.** `sketch.group.make` keeps curves in shape while they move, turn and grow as one, and
  `sketch.group.ungroup` gives their dimensions back, at the new size.
- **Scale, turn and move in one step.** `sketch.transform` takes the dimensions along, and can scale the width and the height
  differently except where driving dimensions, groups, patterns or offsets are on the curves.
- **Points evenly along a curve** (`sketch.point.divide`), which stay evenly apart when the curve changes.
- **A helix on a round face.** `sketch.helix` winds a 3D curve on a cylinder or a cone, by turns or by pitch. A pipe along it is a
  coil, and when the cylinder grows, the coil grows too.
- **The curve where two shapes meet.** `sketch.intersection_curve` draws it for two bodies, two faces or two sketch curves, for
  example as the path of a weld.
- **A flat drawing onto a round face.** `sketch.project_to_surface` lays a sketch's curves onto faces and keeps them there when the
  drawing or the faces change.
- **3D lines held true.** `sketch.constraint.along_axis` holds 3D lines along x, y or z, and `sketch.constraint.on_plane` holds 3D
  points on a plane or on a flat face, which they follow.
- **More of a solidcraft assembly comes over:** a body moved into a component that is placed elsewhere now lands in it, where it stood.
- **Eight demos:** Changing the timeline, Changing a finished part, Grooves and rows along a path, Fitting parts together, Linked
  designs, Refining a sketch, Curves from formulas and groups, and Pipes on a tank.

### Fixed

- **A suppressed feature is still counted.** Renaming or deleting a parameter it reads, deleting the component it is in, packaging
  the design and breaking a link all keep what it needs, so it comes back as it was.

## v0.24.3 (2027-01-01): a pull request's checks are spread more evenly, and kernel checks are not repeated after a merge

This is no port iteration, so it names no solidcraft commit. The app does not change.

### For developers of NuoCAD

- **CI runs vitest in ten shares instead of eight, divided by measured time** (`tests/shards.ts`). The long tests of the divided
  files and the long whole files go out by time, the longest first, each to the share that has the least; before, a whole
  file's share came from a hash of its name. Files that start a browser go to different shares. New files and tests need
  no entry. `scripts/shard-times.ts` writes the times (`tests/shard-times.ts`) from a run of the whole suite.
- **After a merge the kernel module's checks are skipped when all of them passed on the pull request for exactly the same files**
  (owner's decision, `.github/workflows/kernel-occt.yml`, `scripts/checked-already.sh --kernel`). Otherwise they run. A run
  that skips them still fills `main`'s cache with OpenCascade's compiled libraries, which other pull requests use.
- **The release build's comparison with disturbed memory has a machine of its own**, apart from the module's own checks.

## v0.24.2 (2027-01-01): shorter checks of a pull request

This is no port iteration, so it names no solidcraft commit. The app does not change.

### For developers of NuoCAD

- **CI runs vitest in eight shares instead of six, and the longest test files are divided over all of them by test**
  (`LONGEST` in `tests/shards.ts`, `tests/shard-runner.ts`). A file's tests run one after another, so one long file set the length of
  the slowest share. A share reports the tests of a divided file that are the others' as skipped. A test in one of these files,
  or in the kernel module's own checks, must not build on another test of its file.
- **Each share takes other recordings for each kind of check** of the recorded sessions, so a recording that is long in all of them
  is no longer one share's alone.
- **The kernel module's lane runs in parts.** `scripts/kernel/lane-occt.sh` takes `--part` and `--shard`, and CI runs its four
  builds over eight machines (`.github/workflows/kernel-occt.yml`): the checks with the address sanitizer in four shares, and the
  release's two comparisons side by side. Without these options the lane runs everything, as before.
- **Tests hold that nothing is left out:** each test of a divided file runs in exactly one share, and CI starts every share and every
  part of the lane (`tests/shards.test.ts`).
- **The kernel module is built from its source archive only after a merge,** and by hand, no longer on pull requests
  (`.github/workflows/kernel-source.yml`). That the archive does not build is seen only then.

## v0.24.1 (2027-01-01): a merge is online sooner

This is no port iteration, so it names no solidcraft commit. NuoCAD itself does not change.

### Changed

- **The desktop apps of a version come a little after its website and package**, mostly by a few minutes. Until then the
  download links and the updates of installed apps stay at the version before.

### For developers of NuoCAD

- **A merge no longer repeats checks that passed for the same files.** Once all checks of a pull request pass, `checks.yml`
  leaves the artifact `tested` (the git tree of all tested files and the SHA-256 of the kernel module's and sketch solver's
  files with their licence texts), and the deployment skips the checks only when the newest `docs-check` run of the pull
  request's last commit passed and its note matches the commit on `main` (`scripts/checked-already.sh`).
- **Pull request checks use the published kernel module when there is one** (`kernel-module.yml`), falling back to a cached
  or fresh build only for sources without a published module.
- **A missing macOS runner no longer stops a deployment.** The desktop apps are built in a run of their own
  (`.github/workflows/desktop.yml`), whose last job starts `.github/workflows/desktop-retry.yml` to re-run jobs that got no
  runner.
- **After a change of the kernel the deployment waits up to 15 minutes for the published module** instead of failing at once.
- **The site and the package are built side by side, and while the checks still run.** Publishing waits for the checks as
  before.
- `release.yml` is for tags pushed by hand and for trials. A trial now runs its checks over several machines instead of one.

## v0.24.0 (2027-01-01): why the geometry kernel failed, and time limits

This is no port iteration, so it names no solidcraft commit. Designs come out as in the version before, but for the two changes named
under "Changed".

### Added

- **Kernel failures say more, and can be saved as a file.** When the geometry kernel can't build a step, Help › Kernel Failure
  Report… (also in the menu of a failed step) shows what it tried, what it checked and which faces or edges are at fault.
  The saved file repeats the failure by itself, or after a crash holds the design and the call that crashed, which makes it the best thing to attach to a bug report. It contains your geometry, and NuoCAD
  sends it nowhere. Agents get the same from `inspect.failure_report`, and every error of the kernel carries the kind of
  failure and the parts at fault in `context.kernel`.
- **Agents can limit how long a call may take:** `limit_s` on `execute`, `batch`, `amend`, `retract`, `resolve` and `read`. A call
  that runs past it is refused with the new error code `Stopped` and changes nothing. The kernel can't be stopped in the middle of a fillet, a sweep or a
  loft, so an answer can come later than the limit.
- **A preview in a dialog stops after 30 seconds** and says so, instead of blocking the app. OK still builds the change, without a
  limit.

### Changed

- **The geometry kernel is built from OpenCascade 8.0.2** (8.0.1 before), for its bug fixes. Of NuoCAD's recorded designs one comes
  out differently: a smooth surface patch that is tangent to its neighbours and crowned lies up to 0.13 mm elsewhere, and is more
  symmetric.
- **Faces and edges that share a name are numbered by where they lie, never by rounding.** Of two faces that mirror each other,
  `side` and `side#2` can swap. In a design saved earlier, a step that picked one of such a pair can then find the other: look
  at it and pick again if so.

### Changed for programs that embed NuoCAD

- **The interface `GeometryKernel` is gone.** `Kernel` takes its place: `run(request)` answers the value or the failure as data,
  and `take(request)` answers the value or throws a `KernelFailure`. The requests are those of `nuocad/kernel`
  (`docs/kernel-api.md`).

### For developers of NuoCAD

- **`scripts/occt-bump.sh`** moves the kernel to another release of OpenCascade: it builds the module, compares it with the one
  before, runs the checks and reports what moved.
- **Geometry of sweeps, coils and tapers is no longer kept twice.** The app asks the kernel (`checkSweep`, `checkTaper`), and
  `twist.ts`, `mitre.ts`, `sectionCurves.ts` and `taperclose.ts` are gone.

The kernel module and the sketch solver's file are published again, as their sources changed. A checkout needs
`scripts/kernel/fetch.sh` and `scripts/kernel/sketch-file.sh` again.

## v0.23.0 (2027-01-01): constraints between splines, ellipses and other curves

This is no port iteration, so it names no solidcraft commit: it offers more of what the sketch solver at solidcraft
`ca999a7d` can hold. The same tools and commands as before take the curves below, in the app and for agents.

### Added

- **A point on a spline.** Coincident holds a point, or the end of a line, an arc or another spline, on a spline's curve. Drawing
  and dragging snap onto it, too, except that a dragged end does not snap onto a spline or an ellipse that its curve is tangent to
  elsewhere.
- **Tangent of any two curves but two lines,** wherever along them they touch: splines with lines, circles, arcs, ellipses and
  other splines, and ellipses with all of these. Before, a spline had to share its end with the other curve, and an ellipse took a
  line only. Pick the end point of a line, an arc or a spline to have it end on the other curve and run along it there (for a
  spline that runs back into its own first point, its start is taken and its end is refused). Two curves that meet at two places
  are held at one of them: a point that is an end of both goes first, then an end held on the other curve, then ends joined by
  Coincident. Picking the other end is refused and says what to do instead.
- **Curvature (Smooth) for fit point splines and between splines,** and of a control point spline with an arc.
- **Concentric with an ellipse:** its centre meets that of a circle, an arc or another ellipse, or a point.
- **Inactive constraints are shown.** A Curvature whose curves no longer share an end holds nothing. Its glyph now has a dashed box
  and says why, and the solve report lists it, for agents as `inactive` in `sketch.solve` and `sketch.inspect`.

### Changed

- **A Tangent of a spline no longer depends on a shared end:** when the curves come apart they go on touching, somewhere along them.
- **Trim of a curve that a spline cuts** holds the new end on the spline, as it does on other curves, except at a crossing with a
  spline or an ellipse that the trimmed line or arc is tangent to elsewhere (holding it there would move the touch to the cut and
  bend both).

### Not possible

- Curvature of a fit point spline with an arc, as the spline ends straight, and of a control point spline of degree above 3
  (imported, or made with `sketch.insert_geometry`) with anything but a line. A few sketches with a Tangent of two ellipses or
  splines do not solve from where they are drawn. They are refused and left as they were; draw the curves closer to touching. Long
  splines (some 40 points and more) held tangent to one another follow a drag slowly.

The sketch solver's file is published again, as its sources changed. A checkout needs `scripts/kernel/sketch-file.sh` again.

## v0.22.0 (2026-12-31): the old kernel is gone, and clearer names

This is no port iteration, so it names no solidcraft commit. In the app nothing changes for designs made with 0.21.0,
but for the rare cases named under "Removed".

### Removed

- **The kernel NuoCAD had before its own, replicad:** the package's entry `nuocad/replicad`, its two optional peers
  `replicad` and `replicad-opencascadejs`, the environment variable `NUOCAD_KERNEL` and `?kernel=replicad` in the app's
  address. NuoCAD runs on its own kernel module alone, as it has by default since 0.19.0.
- **Support for how older versions built a design.** NuoCAD is an alpha without backwards compatibility: a design saved by an
  earlier version still opens, but every step is built by today's rules. A step made before a rule changed can come out
  differently or fail with its reason, for example the corners of a chamfer, a pipe or a sweep, the profiles an extrude takes by
  default, the start of a modelled thread, or the mass of a mirrored body. `docs/cad-api.md` has the whole list. An undo or an
  edit of the step repairs an open design. STEP files imported earlier keep their size. For the same reason a design whose
  sketch was edited until two of its outlines touch now builds like the same sketch drawn anew, and a mirrored body follows
  whether its source counts in the mass now.
- **The old name `PilotCadOps`** of the class with every design operation, which is now `DesignOps`. "Pilot" was left over from the
  trial port in October. Replace it in your code (`docs/library.md`).
- **The type `GitHubAuth`** of the package, which nothing in it took or gave.

### Changed for programs that embed NuoCAD

- An in-process runtime that you pass to `toolContext` needs `request`, `aside`, `connect` and `disconnect`, and is no longer
  asked for `handle`. A `CadRuntime` has them all.

### Renamed in the source code

- **`src/solidcraft/` is now `src/solidcraftImport/`:** NuoCAD's own importer of solidcraft's design files. The old name read
  like code copied from solidcraft.
- **`src/ops/links.ts` is now `src/ops/projectedGeometry.ts`:** it projects 3D geometry into a sketch, while `linkMatch.ts` and
  `linkUpdate.ts` beside it are about linked STEP files.
- **`src/kernel/client/crossing.ts` is now `src/kernel/client/jsonBuffers.ts`:** it carries what JSON can't hold into the kernel
  module and back. `src/sketch/crossing.ts` is about curves that cross.
- **`kernel/geom/src/doubts.rs` is now `kernel/geom/src/boolean_check.rs`:** it finds out whether the result of a boolean can
  be right.

The kernel module and the sketch solver's file are published again, as their sources changed. A checkout needs
`scripts/kernel/fetch.sh` and `scripts/kernel/sketch-file.sh` again.

## v0.21.0 (2026-12-31): fillets that stay on their edge, and the pin at solidcraft 0.77.0

### Ports from ca999a7d (2026-12-30)

**solidcraft commit:** `ca999a7d371d45aae4e5380d6d927442a1d949fd`. Each names the upstream pull request it follows.

- **An agent's picture of some bodies is framed on them** (#39831): `screenshot` and `view.render` with a `view` and with
  `isolate` or `hide` frame the bodies the picture shows. They framed the whole design, so a small part came out tiny or
  off to one side. A picture taken with a camera of its own is as before.
- **Hidden entities of a DXF stay out of the sketch** (#37690): entities the drawing marks as not visible (group 60 = 1),
  such as the unused states of a dynamic block, are left out, inside blocks too. Sketches already inserted keep what they
  have.
- **Split Body leaves the name on the largest piece** (#40156): a new split of a solid without `keep_name_at` gave the
  body's name, and everything that refers to the body, to the piece on the plane's front side, however thin. Where a
  whole solid cuts, the part inside it keeps the name as before; pieces of a surface body go by order. Splits in saved
  designs keep their pieces. A solidcraft file opens with the name on the piece that has it there, by the rule of the
  version that saved it.
- **A body can be given its own mass** (#39806). `body.mass` takes `mass` in kg for one body, and the Physical Material
  dialog has a field for it: a bought part drawn as a block then weighs what its data sheet says in the properties, the
  bill of materials, Center of Mass and Measure. Copies made by a pattern, a move or a mirror take it. A mirrored copy
  of a body left out of the mass now stays out too, also in a component mirrored to the other hand; mirrors in saved
  designs keep counting. Opening a solidcraft design takes over given masses and bodies left out.
- **A picked region keeps its shape when a curve comes to cut its outline** (#41105, #41529). A step that picks a region
  now also records the holes the region had and the closed outlines beside it. When a hole is moved over a plate's edge, or
  a circle beside the plate grows into it, the plate is built with a notch there; a line drawn across it keeps both halves.
  The step's warning says what was left out. It failed before with "no profile is bounded by exactly". This is so for
  every command that takes `profiles`. Steps in saved designs recorded no holes and fail as before; picking the region
  again records them. Unlike upstream, NuoCAD never takes the profile that shares most of the curves instead: that can be
  another region.
- **Surface Match keeps the sheet's other faces** (#36298). Matching one face of a surface body left that face alone; the
  others now stay, joined to the rebuilt one wherever it still runs along the edge they shared. A warning says where a
  face came apart, where the rebuilt one crosses another, and where faces were turned over with it.
  `keep_other_faces: false` leaves the rebuilt face alone. Matches in saved designs keep their result until an edit sets
  it to true.
- **Inch STEP files with a compound unit come in at their real size** (#40672). A file whose conversion factor is written
  as a complex instance came in 25.4 times too small, and so did a foot converted from an inch. Imports in saved designs
  keep their size. Update Links gives a linked one its real size, also where the file did not change (tick it in the
  dialog); `keep_units`, or Keep Saved Size there, leaves it as it was, and so does Relink.
  `component.links` marks such imports `older_units`. For an import without a link, amend its `file.insert_step` with
  `complex_unit_factors: true`.
- **A fillet or chamfer stays on its edge when an edit cuts that edge in pieces** (#37729). A second slot across a plate
  could move a round from the 18 mm piece that was picked to another one, without a word, because the pieces are numbered
  anew. New fillets and chamfers record where each picked edge lies and which faces it ends at, and stay on that piece.
  Where that can't be told, as when a slot moves over the picked point or the piece is cut away, the step asks for the
  edge again; the step's other edges stay where they are. When you edit a fillet or chamfer that is waiting for a lost
  edge, the dialog says why it is not built, and changing only the size leaves its edges alone until you change the
  selection. An `amend` reads edge names as the edges are called now with `current_names: true`, as it does body names;
  without it a name the step recorded keeps its edge, and a warning says so. Fillets and chamfers in saved designs keep
  going by the name until their edges are changed.
- **An offset follows a rounded outline that gets a corner** (#43338). When a drag or a dimension gives a rounded outline a
  sharp corner, its offset now follows, where the edit was refused or the drag stopped. Edits in saved designs replay as
  they did.
- **An offset larger than an inside fillet makes a sharp corner** (#41863), where it was refused. If the fillet has room for
  a copy again later, the edit is refused and says to delete the offset and make it again.

### Fixed (2026-12-31)

- **A step that was left out because OpenCascade crashed on it is tried again when a sketch it builds on is edited.** Its
  message says to change the step or what it builds on, but only a change of the step itself, or of one before it in the
  history, brought it back.

### Pin moved to ca999a7d (2026-12-30)

**solidcraft commit:** `ca999a7d371d45aae4e5380d6d927442a1d949fd` (2026-12-30, Cargo version 0.77.0), the new
ledger pin, up from `0b976da3` (0.72.0). Nothing is ported in this step; every ported unit was compared and its decision
is in its ledger row. The ports that follow from it come in their own commits.

- **The sketch solver** is upstream's at the new pin, without patches: upstream has taken both fixes NuoCAD carried
  (#43035, the curvature at a spline's end, and #43036, one block per offset piece). The module that translates between
  NuoCAD's requests and upstream's types is called `solidcraft_adapter.rs` now (`upstream.rs` before).
- **The catalogue:** 1,289 commands, 42 added and none removed; one feature kind was added (116, Convert to NURBS); the
  design format went from 102 to 108. Of the new ids, 19 come into scope, among them Check Body, Undercuts, Value at a
  Point, Export Parts and the measurements kept in the design (`measurement.*`, a new namespace).
- **Ported units:** 320 rows were reconciled with a note and 21 advanced; the 130 compatibility events are decided and
  cleared. New keys NuoCAD refuses are listed in the overlay's `rejectedModes`.
- **The triage:** 1,109 merged pull requests in the areas NuoCAD has: 180 to port, 154 NuoCAD does already, 9 that come
  with the solver, 498 waiting for a feature NuoCAD lacks, 268 irrelevant, listed in
  `docs/plans/2026-12-13-ui-port-backlog.md` "Triaged at ca999a7d".
- **Regenerated at the pin:** the command snapshot and catalogue, the command icons, and the pin facts in the porting
  guide, `docs/cad-api.md` and `ATTRIBUTION.md`. The theme tokens did not change.

## v0.20.1 (2026-12-30): saves that no longer lose or damage work

Ported from solidcraft `0b976da3bc2406ccde5b057f049805e1a13a8ab6`: the `overwrite` parameter of `file.save`. The rest is
NuoCAD's own work, not ported.

- **An agent's save keeps what others changed.** `file.save` refuses, with `Conflict`, to replace a design that another
  program changed since it was opened or saved, or another design that is already at the path. Nothing is written then.
  `overwrite: true` replaces it anyway. **Changed for scripts:** a call that saves over an existing file it did not open
  first now needs `overwrite: true`.
- **A folder project mends a damaged file of its own.** A file in `assets/` that was changed by hand is written again at the
  next save, also when its size stayed the same. An asset that is a symbolic link is replaced with a file of its own, unless
  it points into `.git/`. Before, the save skipped a same-size change and the project no longer opened.
- **Local Git (library): ignored files are found before anything is written.** Where `.gitignore` leaves out a file of the
  design, such as `*.png` its preview, the save is refused with the rule's name. This includes rules in a `.gitignore` that the
  save itself brings along. Template files never replace the design's own files. Before, the save failed after it had written
  files.
- **Local Git (library): a save whose commit failed is not replaced by a variant.** After a failed pre-commit hook the files
  are on disk but in no commit. Only a save that holds every step, note, screenshot, export record and session track in them
  may replace them; another variant of the same design is refused. Trying again after a failed commit works only with the
  same `LocalGitBackend` instance; after a restart, open the files first or pass `force`.
- **Desktop app: a sign-in file that can't be opened is kept.** Connecting and disconnecting a storage service while
  `storage-secrets.json` could not be opened lost the other sign-ins. The file is now renamed
  (`storage-secrets-unopened-<id>.json`) and set aside, and its sign-ins come back at the first start that can open it.

## v0.20.0 (2026-12-30): unsaved work and open designs survive a crash

Ported from solidcraft `0b976da3bc2406ccde5b057f049805e1a13a8ab6`: how its web app keeps an unsaved design, its recovery
window, and the commands `doc.recovery_list`, `doc.recover` and `doc.recovery_discard`.

- **NuoCAD keeps a copy of a design with unsaved changes** on your computer, in the storage of the browser or the desktop app.
  It is written about a second after a change, at the latest after four. Your file is never touched: only Save writes it,
  and saving removes the copy.
- **After a crash, a closed tab or a power cut, the next start asks "Recover unsaved design?"** It lists each design with
  its place, its number of steps and its age. Recover opens it with its changes still unsaved, Discard deletes the copy
  after asking, and Later keeps it. A page opened from a design link does not show the window by itself; File › Recover
  Unsaved Designs… opens the list at any time.
- **Save writes a recovered design back to its place.** It asks where instead when the local file was changed after the
  copy was made, or when the browser no longer allows writing to it.
- **Preferences › General › Keep unsaved changes in case of a crash** turns it off. The General page is now in the browser
  app too, as the first page of Preferences.
- **An agent linked to the app** can list, open and discard these designs. The app asks you before it replaces unsaved
  changes or deletes a copy.
- Leaving the page with unsaved changes still asks first. In the desktop app, Discard Changes deletes the copy as well.
- **A crash of OpenCascade no longer needs a reload.** Some shapes make it crash, such as a shell whose walls run into each
  other. NuoCAD then starts it again, builds the open design anew and tries the change once more. If it crashes again, the
  change is refused and the design is as it was before, with its undo. Before, no solid could be built until the page or
  program was started again, in any open design. This is NuoCAD's own work, not ported.
- **A file with a step that crashes OpenCascade opens:** that step fails, the rest of the design is
  there, and the line that says the file is open says so.
- **For programs that embed NuoCAD:** call `runtime.request(…)`, which gets over a crash, in place of `runtime.handle(…)`. It
  answers at once, or with a promise after a crash (`docs/library.md`). A `RuntimeClient` needs no change.

## v0.19.1 (2026-12-30): right volumes of trimmed sweeps

This is no port iteration, so it names no solidcraft commit.

- **The volume, surface area and centre of mass of a body with a trimmed sweep are right,** except that a twisted sweep
  cut lengthwise can still be off by about 0.01 % of its volume, as before. When a cut, a join or an intersection
  trimmed a sweep or a pipe round a tight bend, `inspect.measure` gave a wrong volume (by up to 23 % in the worst case
  found), a wrong surface area (by up to 9 %) and a centre of mass off by up to about 0.8 mm. The body itself was right.
  Both the new kernel and the old replicad one did it.
- **Split Body takes such a sweep apart.** It holds the pieces' volumes against the body's, and refused right pieces
  with "the kernel lost part of the body in the cut".
- **Cylinders and other round walls that a STEP file stores as splines** are measured right too: a plain cylinder of
  this kind had 0.9 % too much volume. So are fillets along curved edges, which were off by about 0.001 %.
- Measuring takes about as long as before: 4 % longer over the final bodies of all recorded sessions and demos.
- For work on NuoCAD: this change makes a new kernel module; it can be published only from `main`, after the merge,
  and the deployment stops until then (`docs/kernel-api.md`, "Publishing a module").

## v0.19.0 (2026-12-30): NuoCAD runs on its own kernel module

This is no port iteration, so it names no solidcraft commit.

Step KM3 (the switch) of the kernel plan (`docs/plans/2026-12-27-occt-kernel-module.md`). The app, the desktop app, the MCP
server, the package and the tests run on NuoCAD's own geometry kernel, OpenCascade behind a kernel in Rust, instead of
replicad. `docs/kernel-km3-switch.md` is the report. The kernel module is published for the first time, as the release
`kernel-e4d82b63d0ca0ea5`, with the source archive that the LGPL asks for.

- **Designs stay what they were.** Every test and recorded session gives the same answers as before, but for explained
  differences, most of them in how the rings that a modelled thread cuts out of a wall are numbered. Where a fillet or another
  step names such a ring (`bore#2`), it can find another one.
- **Less memory, and mostly faster.** Bodies that nothing of a design needs any more are freed: after opening all 245 demos
  and recorded sessions the kernel holds 100 MB instead of 516. Opening them takes 12% less time. The first visit downloads
  7% more for the kernel (5.2 MB) and shows its first solid about 25 ms later on a 20 Mbit/s line; the demo
  `construction-planes` opens in 98 ms instead of 80.
- **The old kernel can still be chosen,** until the next step removes it: `?kernel=replicad` in the app's address,
  `NUOCAD_KERNEL=replicad` for the commands and the desktop app.
- **For programs that embed NuoCAD:** the kernel is exported as `nuocad/kernel`, and `replicad` and `replicad-opencascadejs`
  are no longer needed. `initReplicadKernel` moved to `nuocad/replicad`, for whoever keeps the old kernel for now
  (`docs/library.md`, "Coming from 0.18 or earlier").
- **For work on NuoCAD:** a checkout needs the built kernel module, once for each change of its sources:
  `scripts/kernel/fetch.sh`, or `scripts/kernel/dev.sh release` where none is published. A deploy and a release take a
  published module only.
- **Two pictures of the kernels:** `docs/kernel-overview.md` shows which kernels and which solver there are, how they are
  layered and what their API looks like.
- **Comparing the two kernels** (`KERNEL=both`) takes the colours in an assembly's STEP file in any order, as OpenCascade
  writes them in one that changes from run to run.

## v0.18.3 (2026-12-29): Surfaces in NuoCAD's own kernel module

This is no port iteration, so it names no solidcraft commit. The app still runs on replicad and does what it did.

The sixth and last of the six families of step KM2 (moving the operations) of the kernel plan
(`docs/plans/2026-12-27-occt-kernel-module.md`). `docs/kernel-km2-surfaces.md` is its report. With it, the module has all
75 methods and step KM2 (moving the operations) is complete. No kernel module and no sketch solver file is published.

- **All 21 operations on surface bodies are in the module:** sheets drawn from curves (extrude, revolve, sweep, loft),
  stitch, unstitch, reverse, patch, trim, split, join lumps, untrim, extend, ruled, blend, boundary, rounds and bevels
  between surfaces, match and fair.
- **They answer as today's kernel does,** on every test and recorded session that uses them: the same faces, edges and
  names in the same order, the same sizes, and the same sentence for what is refused.
- **Three pieces of geometry are now in Rust with tests of their own:** the smooth fill of a closed loop, which side of a
  face a surface match moves, and the fairing of control points (held to `src/kernel/fair.ts` by shared test vectors;
  only today's adapter still runs the TypeScript fairing).
- **Building the sketch solver works with `rust-src` installed:** `scripts/kernel/sketch-build.sh` now maps the standard
  library's source folder to the compiler's commit, so editors such as rust-analyzer no longer make the build refuse its
  own output. The solver's file gets a new hash name because `kernel/api` gained new answer types; no sketch geometry
  changes.

## v0.18.2 (2026-12-29): Sweeps, coils, revolves, lofts and wraps in NuoCAD's own kernel module

This is no port iteration, so it names no solidcraft commit. The app still runs on replicad and does what it did.

The fifth of the six families of step KM2 (moving the operations) of the kernel plan
(`docs/plans/2026-12-27-occt-kernel-module.md`). `docs/kernel-km2-sweeps.md` is its report. The module now has 54 of the 75
methods. No module is published.

- **Seven operations moved:** `sweep`, `sweepPath`, `screwSweep`, `revolve`, `revolveProfiles`, `loftProfiles` and `wrap`, with
  their names, refusals and checks, and the geometry behind them (twisted sections, mitred corners, coils, paths in space)
  in Rust. 140 shared test vectors hold that geometry to the TypeScript the app uses.
- **A free-form curve with fewer weights than points** is refused by the module, also in an extrusion. No drawing makes one.
- **A request to the module keeps the sign of zero,** which decides how the angles of a whole round wall are given.
- **Found on the way:** the numbers in the names of the rings that a modelled thread leaves of one wall (`bore#2`, `bore#3`)
  hang on rounding, today as well: another processor or browser can number them otherwise. Nothing is changed yet; the
  report asks how it should be.

## v0.18.1 (2026-12-29): STEP files, meshes and sections in NuoCAD's own kernel module

This is no port iteration, so it names no solidcraft commit. The app still runs on replicad and does what it did.

The third and fourth of the six families of step KM2 (moving the operations) of the kernel plan
(`docs/plans/2026-12-27-occt-kernel-module.md`). `docs/kernel-km2-exchange-sections.md` is their report. The module now has
47 of the 75 methods. No module is published.

- **The module writes STEP files,** of loose bodies and of assemblies, with names, colours and opacity, and makes a solid of
  a closed mesh. It reads a STEP body made of triangles without surfaces, which it refused before.
- **A STEP file whose triangles name points that are not there is refused** by the module instead of importing a broken mesh.
- **The module cuts sections and draws outlines:** the curves where a plane cuts a body, the regions with their areas, and
  the edges seen from a side.
- **Compared with today's kernel on every test and recorded session that uses them.** Two things differ, and the files say
  the same all the same: the order in which OpenCascade writes the colours of an assembly's parts, which changes from run to
  run in today's kernel as well, and `0` against `-0` in a direction of a filleted part, which comes from the way the
  comparison hands bodies from one kernel to the other.
- **The mesh code that exists in TypeScript and in Rust is held together by one file of inputs and answers**
  (`kernel/geom/tests/meshes.json`), which both sides have to give to the last bit.

## v0.18.0 (2026-12-29): Demos for every major construction feature

This is no port iteration.

**Nine new demos under Help › Demos…**, thirty-six in all:

- **Holes for screws and pins:** clearance holes with a counterbore or countersink for the screw's head, tapped and blind
  holes, four at once on the points of a sketch.
- **How far an Extrude goes:** a distance, up to a face, through everything, tapered and on two sides, and Fillet's Full Round.
- **Combining bodies:** Combine with Intersect, Cut and Join: a die and a stand shaped to it.
- **Embossing and engraving:** a door sign from a DXF outline, an SVG emblem and SVG lettering.
- **Tracing a picture:** a scanned drawing brought to size, straightened, traced and extruded.
- **Placing parts:** one cup placed twice, a copy of its own with a slot, a decal on the tray, and all three moved into the tray before it is turned.
- **Parameters:** a drawer organizer whose table of named sizes drives its sketch, shell and pattern.
- **Working with imported parts:** a mount built on a STEP motor, and an STL knob made a solid.
- **Fits and clearances:** a press fit marked as intended, and requirements that say so when a change breaks them.

While they play, the Hole, Emboss, Engrave, Insert SVG, Insert DXF, Interference and canvas dialogs show with their values,
and the pointer goes to the holes, regions and faces picked. A replayed Interference dialog also lists the pair, the
reason and the requirement typed. The Emboss and Engrave dialogs were missing from every replay before, also of designs
you recorded yourself.

**Fixed:** a decal seen at a slant no longer loses parts of its picture, or all of it, to the face it lies on, nor does its preview while you place it.

Only `sketch.insert_geometry`, which no tool of the app draws with, and `appearance.paste` are in no demo.

## v0.17.2 (2026-12-29): Rounds and walls in NuoCAD's own kernel module

This is no port iteration, so it names no solidcraft commit. The app still runs on replicad and does what it did.

The second of the six families of step KM2 (moving the operations) of the kernel plan
(`docs/plans/2026-12-27-occt-kernel-module.md`). `docs/kernel-km2-rounds.md` is its report. No module is published.

- **Six more operations in the module:** chamfer, full round, shell, draft, offset of faces and thicken. With the fillet
  the family of rounds and walls is complete, and the module has 41 of the 75 methods.
- **They answer as today's kernel does,** on every test and recorded session that uses them: the same faces, edges and
  names in the same order, the same sizes, and the same sentence for what is refused.
- **No operation changes the body it is given:** drafts and thickening work on copies so input bodies stay unchanged, and
  the module lane's unchanged-inputs check now covers every method of the module and bodies carried over from today's
  adapter.
- **Four pieces of geometry are now in Rust with tests of their own:** the points that tell whether a shell was really
  hollowed out, how tightly a surface bends, the order of a chain of edges, and which face a chamfer's first distance runs
  along.

## v0.17.1 (2026-12-29): Solids and every reading of a body in NuoCAD's own kernel module

This is no port iteration, so it names no solidcraft commit. The app still runs on replicad and does what it did.

The first of the six families of step KM2 (moving the operations) of the kernel plan
(`docs/plans/2026-12-27-occt-kernel-module.md`). `docs/kernel-km2-solids.md` reports it. No module is published.

- **All 33 operations that make plain solids and read a body are in the module,** 22 of them new: what an edge or a face is,
  what lies where, distances, triangles, the separate solids of a body, and the solid that picked faces stand for.
- **Bodies with the walls of a helical or twisted sweep are taken** by the module's measures, booleans and fillets, with the
  check for material that a boolean lost.
- **The readings are compared on the bodies of all recorded sessions,** and not only where a command calls them. The work
  showed that today's kernel answers `NaN` at the tip of some cones and crashes at the pole of a ball. No command was found
  that gets to the crash.
- **A second build of the module, for tests alone,** measures a volume apart from the kernel's operations and counts what is not
  freed.
- **The module's size** is projected at 5.21 to 5.78 MB compressed for all families, by what this family added about
  5.2. Today's has 4.85.
- **Whether an operation changes a body it is given is checked for every method of the module.** That found one: a join that
  merges walls going all the way round, as today's kernel does it, changes the given body in place. The module merges on
  copies of the surfaces.
- **Requests to the solids module keep the sign of zero (`-0`)** in lengths and directions, which can decide where a round
  wall's angles start; whole-number fields still cross as `0`, and reproduction files written with `JSON.stringify` lose it.

## v0.17.0 (2026-12-29): Sketches solved by solidcraft's own solver

This is no port iteration. The solver is upstream's at the ledger pin (`0b976da3bc24`), built from its source and not
copied. This is step KS3 (the Rust solver in PlaneGCS's place) of the
[kernel module plan](docs/plans/2026-12-27-occt-kernel-module.md).

**What you may notice in your designs**

- **A sketch that is not fully constrained may open with points in another place** than it was saved with, and so may the
  bodies made from it: its constraints leave several shapes open, and the new solver picks another one of them, usually
  the one that moves everything least. What a sketch's constraints and dimensions determine stays where it was. To keep a
  shape for good, constrain the sketch fully.
- **Equal of two ellipses** makes both of their half-axes equal; before it was the minor one only.
- **A solved sketch keeps its constraints.** Each solution is measured against every constraint and refused, by name, when
  it misses one. PlaneGCS could leave a distance between crossing circles 5 mm off, or a slot twisted, and call it solved.
  Where that happens and no constraints conflict, the sketch palette says "Does not solve" with the reason, which agents
  read in `sketch.solve` and `sketch.inspect`.
- **Larger sketches and drawings:** 4,000 unknowns (two for each point, one for each radius) in one connected group instead
  of 600, and any number of groups. Which geometry is fully constrained shows in sketches of up to 1,000 points and radii
  instead of 150. A solidcraft design that is opened keeps the constraints of its sketches up to the same size.
- **Dragging:** a parallelogram linkage also follows its side links.
- **If the solver crashes,** the design stays open, only the change that caused it fails, and Help › Save Sketch Solver
  Report saves the sketch it crashed on, to report the fault. Agents do the same with `sketch.solver_report`.
- A rounded corner that a dimension would turn over to its mirror image is refused, naming its tangents.

**For apps that embed `nuocad`**

- `@salusoft89/planegcs` is no peer dependency any more: remove it, the import of its `.wasm` file and its entry in
  `optimizeDeps.exclude`. The worker calls `serveRuntime({ occt })`.
- The solver's file is in the package. `nuocad/worker` names it for the bundler. A host that serves it from elsewhere
  passes the address of `nuocad/sketch-solver.wasm` as `sketch`.
- `initSketchSolver` takes the place of `initPlanegcsSolver`, and reports name their solver "solidcraft".
- Ship `dist/lib/sketch-solver.LICENCES.txt` with the file. With PlaneGCS its LGPL notice and source are gone; OpenCascade's stay
  ([docs/library.md](docs/library.md)).

**For work on NuoCAD**

- `scripts/kernel/sketch-file.sh` gets the solver's WebAssembly file (1.6 MB, 0.34 MB with Brotli), once after a checkout and
  again after each change of the solver's sources. Where no release has it, it builds it, which takes Rust
  ([kernel/README.md](kernel/README.md)).
- The few functions the solver asks of solidcraft's geometry kernel are NuoCAD's own (`kernel/sketch-curves`), so the
  file does without that kernel, which was three quarters of it.
- **The sketch solver's requests and answers have a JSON Schema** (`src/kernel/generated/sketch.schema.json`), as the kernel's
  have, and a test holds what NuoCAD asks and the solver answers against it.
- CI no longer measures the size of the kernel module, which took 4 to 7 minutes and could fail nothing. `scripts/kernel/size.ts`
  still does it by hand.
- The recorded sessions `dimension-side-kept`, `ellipses`, `preferences-sketch`, `sketch-draw`, `sweep-loft`,
  `constraints-wider`, `sketch-mixed`, `splines` and `dimension-type-case` are recorded again, each for a reason above.

## v0.16.0 (2026-12-29): The API of NuoCAD's own kernel module

This is no port iteration, so it names no solidcraft commit. The app still runs on replicad. One fault of it is
fixed, the first point below; otherwise it does what it did.

Step KM1 of the kernel plan (`docs/plans/2026-12-27-occt-kernel-module.md`; KM1 writes down the whole API, so that the
operations can move to the module family by family). `docs/kernel-api.md` describes it. No module is published.

- **Measuring a gap no longer changes a body.** `inspect.gap` from a named face, and a requirement that uses one, could take
  a piece off a round wall that had been cut away and filled up again: one part's area went from 1,233.49 to 1,107.82 mm²,
  and every later measurement and export of that body was wrong. The kernel now compares copies of the faces.
- **Every operation of the kernel as data** (`kernel/api`): 78 requests with their answers, failures with a kind, a debug
  record and OpenCascade's alerts, and a file that reproduces a failure. The TypeScript types and JSON Schemas are generated
  from it, and a test holds them against today's interface. The module still has 13 of the 75 methods (the gate's slice)
  and the session's three operations.
- **`GeometryKernel` changed in five places,** for replicad's adapter as for the module: names an operation gives are rules
  as data, `split` answers the pieces and `joinLumps` makes bodies of them, `warning` became `notices`, `where` takes many
  points, and `memoryBytes` is always there. Code that calls the kernel of `initReplicadKernel` itself has to follow;
  designs, commands and MCP tools are as they were.
- **The comparison of the two kernels reaches every method across the test suite** (`scripts/kernel/compare.ts --every-test`):
  bodies one kernel can't make yet are handed over (six tests are left out by name, and tests that start a kernel of
  their own are not reached). It found two faults of the module and the one of today's kernel above, all now fixed.
- **A number that is not finite is a failure,** where the module's answer had `null` in its place.
- **Scripts to name, fetch, pack and publish a module,** with its symbols, the list of licences in it and the source archive
  the LGPL asks for, from which CI builds the module again with a changed OpenCascade. A weekly run builds it at
  OpenCascade's newest release and reports what differs.
- **The licence files say that the geometry kernel is licensed apart:** `kernel/`, `src/kernel/client/` and
  `src/kernel/generated/` are under "MIT OR Apache-2.0", `kernel/geom-solidcore` under Apache-2.0 alone. NuoCAD's own licence
  is unchanged.

## v0.15.0 (2026-12-28): Open solidcraft designs as editable NuoCAD designs

This is no port iteration: no solidcraft code is copied. The files are read as solidcraft writes them at the ledger pin
(`0b976da3bc2406ccde5b057f049805e1a13a8ab6`). The plan is
[docs/plans/2026-12-28-solidcraft-files.md](docs/plans/2026-12-28-solidcraft-files.md).

- **File › Open… takes solidcraft's design files** (`.sc`, `.solidcraft`, and bare JSON documents). Sketches with their
  constraints and dimensions, parameters with expressions, features, components and placements, looks, materials and
  canvases become editable steps of a new NuoCAD design. The result has no file until you save it, so the solidcraft
  file is never written. The open design stays untouched if a file is refused, and the app asks again if the design
  changed while converting.
- **A window says what did not come over.** NuoCAD does not have every solidcraft feature yet (joints, drawings, sheet
  metal and offset face are among the missing). Whenever anything is left out or comes out different — including an
  unsupported setting, a canvas on a construction plane, or fillet rounds of different radii meeting at a corner — a
  window with a Copy button lists each item with its reason.
- **A shape can still differ without a note,** because the two programs compute some lofts and rounds differently, the
  file holds no volumes to check against, and offsets of imported assembly parts (`body_offsets`) are not read yet.
  Compare the parts that matter. Designs with a thousand features or more take minutes.
- **For agents:** `doc.open` in `nuocad-mcp` opens a `.sc`, `.solidcraft` or bare JSON design, answers what was left
  out and what came out different in `converted`, and returns `Conflict` if the open design changed meanwhile;
  `file.save` then needs a `path`. `nuocad-mcp design.sc` starts on one and prints the report on stderr.
- **New command `sketch.insert_geometry`:** many points, curves and geometric constraints in one step, under ids of
  your choice.

## v0.14.0 (2026-12-28): Blender files, and imported models in their own materials

The `.blend` reader ports parts of upstream's at solidcraft `0b976da3bc24`, the ledger pin, which stays where it is:
the block walk and layouts (`crates/io/src/blend/dna.rs`), the mesh layouts of each version (`blend/mesh.rs`,
`mesh/shapes.rs`) and the Mirror modifier (`mesh/mirror.rs`). The rest is NuoCAD's own (step E10 of
`docs/plans/2026-11-18-extensions-mesh-assemblies.md`, decisions 69 to 72).

- **Insert Mesh reads Blender files** (`.blend`, also compressed): the meshes the scene shows, with their placements,
  linked copies and collection instances, the modifiers Mirror, Array, Solidify and Subdivision Surface, and the
  materials (including TGA, TIFF and OpenEXR images converted to PNG; Zip and LZW TIFFs are unpacked by NuoCAD itself).
  An object whose own modifiers make it too large is subdivided less by itself while other objects keep their detail,
  Array copies stay unjoined when they have too many points, and files over 5 million triangles are refused. What is
  left out (other modifiers, curves, text, Geometry Nodes, images over 8192 × 8192 pixels or with damaged headers) is
  named in a warning with what to do in Blender. No Blender has to be installed, and none of its code is used.
- **Imported models show their materials:** colour, opacity, metalness, roughness, glow, and images for colour, bumps,
  roughness and shaded corners, from glTF and Blender files, in the viewport, in agents' pictures and in the design's
  preview. WebP and AVIF images show in the app only (pictures made without a browser, `DesignViewer`, the chat's 3D
  view and 3MF exports show plain or mean colours). A preview picture taken for a Save waits at most 0.7 s for images
  to load; screenshots and agent pictures wait up to 5 s, and agents are told when images are still loading. A look
  given to the body covers the imported materials, and clearing it brings them back. `appearance.list` with a `body`
  lists them, and a 3MF export carries one mean colour per material. What is left out (such as KTX2 images, images on a
  second UV layout, or a primitive without places on its material's images) is named in a warning; OBJ and 3MF
  materials are not read.
- **glTF import reads more:** a `.gltf` with its `.bin` and images beside it, Draco and meshopt compression, a `.zip` of a
  model, sparse and quantised numbers, vertex colours, texture transforms, and models posed by bones, shape keys and
  instances. When files are missing, the dialog names them and "Add from Folder…" finds them; the MCP server looks for them
  at the path the model names (`../` allowed), else by file name beside it or in `textures/`, inside the served
  directory. Designs with a glTF import made before keep its shape and now show its materials.
- **File formats come in through extensions:** an extension may register an importer (`importers`, `nuocad/sdk`), as the
  bundled Blender extension does. `ExtensionDef.commands` is now optional when an extension provides importers. The file
  is converted once and the design keeps a `.glb`, so it opens without the extension. `file.insert_mesh` takes an
  optional `source` naming the file a mesh was made from.
- **Save dialog fixes:** Save and screenshot capture stop with a message when another client opened a different design
  meanwhile, Save waits for a screenshot under way to finish, and Force Overwrite is no longer offered after another
  design has been opened.

## v0.13.5 (2026-12-28): sketches in the kernel's API

This is no port iteration. The solver is upstream's at the ledger pin (`0b976da3bc24`), fetched for a build and not copied.
Nothing a user sees changes: PlaneGCS still solves every sketch, and the new solver runs in the kernel lane only
(`scripts/test.sh --kernel`). This is step KS1 (sketches in the API) of the
[kernel module plan](docs/plans/2026-12-27-occt-kernel-module.md).

- **Solving a sketch is a request** (`kernel/api`), with its answer and its failures as plain data and the TypeScript
  generated from the Rust types (`src/kernel/generated/`). `src/sketch/kernel-solver.ts` is NuoCAD's solver interface
  over it. A failure names the sketch's own constraints only.
- **What the solver was missing goes along:** the state a sketch was last solved in, where it cannot be solved from its
  drawing, and the spot at which a line is dragged. Pattern copies nothing refers to stay out of the solve on either
  solver. The four tests that waited for this pass on the new solver.
- **A crash is a failure like any other.** It is not tried again, a fresh solver starts, and a solve meanwhile is refused
  by name. Every failure has a debug record and can be saved as a file that fails the same way again
  (`scripts/kernel/sketch/reproduce.ts`).
- **Two faults of solidcraft's solver are fixed,** by patches NuoCAD applies when it builds the solver
  (`kernel/sketch/patches/`). A line that a cubic spline continues smoothly is met to about 1e-9 mm instead of 5e-6 mm
  ([solidcraft #43035](https://github.com/tangency-labs/solidcraft/issues/43035)), and a dimension on the copy of an
  offset whose distance is held no longer takes eight times as long for twice the lines (not where the offset's own
  distance is only measured; [solidcraft #43036](https://github.com/tangency-labs/solidcraft/issues/43036)).
  `scripts/kernel/solver-source.sh` fetches solidcraft's source for that, about 200 MB instead of the 3 GB cargo took.
- **The new Rust code under `kernel/`,** and the TypeScript that belongs to it, is under MIT or Apache-2.0 at your choice
  ([kernel/README.md](kernel/README.md)). It replaces the gate's crate `kernel/gate-sketch`.

## v0.13.4 (2026-12-28): a slice of NuoCAD's own kernel module, measured

This is no port iteration, so it names no solidcraft commit. The app still runs on replicad, and nothing in it changes.

The second piece of work on the gate of the kernel plan (`docs/plans/2026-12-27-occt-kernel-module.md`, step KM0: one slice
of a kernel module of NuoCAD's own, measured against today's adapter). The report is
`docs/kernel-gate-km0.md`: five of the six results needed for a go are met, while the projected compressed size (+6.3% to
+17.9% against a bound of +10%) reaches across the bound. The owner said go on 2026-12-28.

- **A kernel module built in this repository** (`kernel/`): OpenCascade at the pinned commit, a thin C++ shim, thirteen
  operations in Rust, and TypeScript types generated from the Rust API. `src/kernel/module.ts` exposes those thirteen
  methods on today's `GeometryKernel` interface; methods outside the slice are not defined on it.
- **A lane of its own,** `scripts/kernel/lane-occt.sh`, a part of `scripts/test.sh --kernel`, which needs Docker. `scripts/test.sh --all` still needs no cargo and no
  network. CI builds the module when `kernel/`, its scripts or OpenCascade's pin change, once as it would ship and three times
  with checks on (assertions, and the sanitizers for addresses and for undefined behaviour); the builds with assertions and
  for undefined behaviour also run the frozen comparison set. The module stays inside each job and is not published.
- **NuoCAD's code in `kernel/`, `src/kernel/client/` and `src/kernel/generated/` is under "MIT OR Apache-2.0"**
  (`kernel/geom-solidcore` under Apache-2.0 alone, `kernel/occt/patches/` under OpenCascade's LGPL 2.1 with exception), and
  the notices of the code it was translated from are in `kernel/NOTICE`. The licence of NuoCAD itself is unchanged.

## v0.13.3 (2026-12-28): the sketch solver gate, upstream's Rust solver beside PlaneGCS

This is no port iteration. It runs upstream's code at the ledger pin (`0b976da3bc24`) and copies none of it. Nothing a
user sees changes: PlaneGCS still solves every sketch.

- **The [report](docs/kernel-gate-ks0.md)** covers step KS0 (the sketch solver's gate) of the
  [kernel module plan](docs/plans/2026-12-27-occt-kernel-module.md). Upstream solidcraft's Rust sketch solver ran on
  NuoCAD's sketch tests and on all 230 recorded sessions and demos beside PlaneGCS. The report explains where the
  solvers differ, which requirements the Rust solver meets and what was decided: the Rust solver replaces
  PlaneGCS in a later step.
- **`scripts/test.sh --kernel`** runs the new kernel lane. It needs cargo and, once, the network. It builds
  the solver as WebAssembly (`kernel/gate-sketch/`) and replays every recording on both solvers. It checks the
  differences against `scripts/kernel/sketch/expected.json` and lists new or re-recorded files without checking
  their counts. CI runs it for changes to sketch code or the gate (`.github/workflows/kernel-sketch.yml`).
  `scripts/test.sh --all` still needs neither cargo nor the network.
- **Faults the comparison found in today's sketch solver** are in `TODOS.md`, not fixed here.

## v0.13.2 (2026-12-28): how the kernel gate is measured

This is no port iteration, so it names no solidcraft commit. It adds tests, scripts and a report, and changes nothing in
the app.

The first piece of work on the gate of the kernel plan (`docs/plans/2026-12-27-occt-kernel-module.md`, step KM0: one
slice of a kernel module of NuoCAD's own, measured against today's adapter) fixes how the slice is measured, before the
slice exists. The report is `docs/kernel-gate-km0-measuring.md`.

- **The slice's thirteen methods,** settled by a recorder that notes which kernel methods each test and each recorded
  session calls.
- **A frozen set of 1,986 tests and 57 recorded sessions** that call only those methods (`tests/kernel-gate/`), with
  each session's checks recorded so missing checks fail a run. Two tests and the sessions `faces-lost` and
  `three-bodies-fillet` were added so that every method is covered; 15 tests are left out by name and 46 tests that
  start a kernel of their own sit outside the harness (`tests/kernel-gate/left-out.ts`).
- **A harness that runs two kernel adapters side by side** (`bun scripts/kernel/compare.ts`) and compares every call:
  failures by class (`KernelFailure`), sentence and input summary; faces, edges, corners and surfaces by order, name and
  place; measures within the golden files' tolerances; and meshes by face span, facing, area, volume, normals, edge
  lines and mesh defects. Today's adapter beside itself gives no difference, and adapters made wrong on purpose are
  caught. The tests use it only when the environment asks for it (`KERNEL=both KERNEL_SET=frozen`).
- **A timing script** (`scripts/kernel/timing.ts`) for the steps of the table of 2026-11-21, loading and an empty call,
  with any number of adapters in one run, checking every run's volumes and meshes against today's adapter.
- **The OCCT classes today's adapter uses** (`docs/kernel-gate-km0-occt-classes.md`), read from its source and from
  replicad's, and a C++ file that calls their constructors and methods (leaving out 23 unbindable or unused overloads),
  so that the module's size can be measured before its kernel is written.

## v0.13.1 (2026-12-28): faster local test runs

This is no port iteration, so it names no solidcraft commit. Nothing in the app changes.

- **The script checks run at the same time.** `scripts/test.sh --fixtures`, also a part of `--all`, runs the earlier
  cases, plus new ones for the parts and the new lane, in ten parts side by side. A part that fails, ends early or
  runs no case fails the stage.
- **`scripts/test.sh --affected` runs only the tests a change can affect**, for use while working. It prints which
  files it chose and why, names tests this machine skips, and runs the whole suite when it cannot tell.
  `scripts/test.sh --all` still runs every check and still comes before every pull request, and CI runs every test.

## v0.13.0 (2026-12-27): saving to Git, GitHub and the cloud, design links, and Section Analysis

Designs save as folders, to Git and GitHub, or to Dropbox, Google Drive, OneDrive and S3, with a preview picture. A link opens a
design or a demo. Section Analysis cuts the model open, geometry can be picked by box, lasso or rule, and construction axes, points
and planes are built from it. Bodies have materials and a mass. An agent can ask you in the app and hear what you do.

### Designs saved as folders, to Git and GitHub, or to cloud storage (2026-12-27)

This is no port iteration, so it names no solidcraft commit. See the [file storage plan](docs/plans/2026-12-21-file-storage.md).

- **File › Save As… and Open… ask where.** Choose the Browser Workspace (the web app's default), a local `.nuocad`
  file or folder, GitHub, Dropbox, Google Drive, OneDrive or S3. Local folders need a Chromium-based browser or the
  desktop app. Open reads long lists to the end and finds designs in Dropbox and OneDrive app subfolders.
- **Save (Ctrl+S) writes back to the same place**, including a folder. NuoCAD asks before replacing a design
  it finds changed in that folder. At a taken name, confirm the replacement or choose Force Overwrite.
  Google Drive adds a second file instead. You can cancel a save. NuoCAD stops waiting after a minute without
  an answer from a service, allowing extra time for uploads.
- **Save a folder to see changes in Git.** NuoCAD leaves your own files in place, even in `assets/` and `sessions/`.
  It asks before replacing another program's `manifest.json`. It skips hidden files and extra files you list in
  `.nuocad-ignore`. Names that differ only in case count as the same.
- **Save to GitHub** at the root of a repository or in a subfolder. Force Overwrite makes a commit without
  rewriting branch history. Tick Include session tracks to add this sitting's track on this and later saves
  to the same design. Earlier tracks stay. Creating a repository in NuoCAD takes a personal access token.
  With desktop sign-in, create it on GitHub first. If the first save fails after creation, choose Existing repository.
- **Connect to Dropbox, OneDrive and Google Drive** on the service's own page. NuoCAD sees its own app folder
  in Dropbox and OneDrive and the files it made in Drive. In the browser, reconnect to Drive after an hour
  and use a personal access token for GitHub. On the desktop, choose which repositories NuoCAD may use.
- **Google Drive** keeps a name you changed there. Restore a file from the trash before saving to it.
  A change made during the upload is replaced but stays in Drive's version history.
- **S3** saves go back to the original bucket and server. NuoCAD warns if it cannot tell whether the file
  changes there. The desktop app can reach only [supported storage hosts](docs/desktop/reference.md#storage-hosts).
- **Save As… shows a live 3D view** to frame the preview. Save updates it from your current view when the design
  changes, unless you pin a screenshot. NuoCAD uses maximum PNG compression for previews and screenshots.
  Open shows thumbnails in the Browser Workspace and for unpacked GitHub designs.
- **The desktop app remembers sign-ins and keys** unless you untick Remember. If the keychain cannot decrypt
  them, NuoCAD can recover them later, except for services you disconnected. Without a usable keychain it
  warns you and keeps them unencrypted in a file only your account can read. The web app keeps them in memory
  unless you tick Remember to keep them in browser storage.
- **File › Open Demo Design…** opens a demo's finished design without playing its construction.
- **"Also save as" is now called "Export on save".** The app writes exports only beside a local `.nuocad` file.
  It tells you when it skips them.
- **For agents**, `file.save` takes `format: "directory"`. Both `doc.open` and `nuocad-mcp` take a project folder.
  A save refuses a read-only log or manifest and files such as another program's manifest. It can replace an
  existing design without asking. Cloud services, Git history and screenshot management are still in `TODOS.md`.
- **For embedding apps**, `nuocad` exports the storage backends and folder format. The local filesystem and
  Git backends are in `nuocad/mcp/server` ([library guide](docs/library.md)).
- **For contributors**, each merge publishes a [version](docs/release.md) before updating the site.
  A draft takes the package built from that commit. Published packages stay unchanged.

### Research and a plan for NuoCAD's own kernel module (2026-12-27)

This is no port iteration, so it names no solidcraft commit. It changes documents only.

- **Research** (`docs/rust-kernel-research.md`): what a Rust port of OpenCascade (OCCT) could change for NuoCAD and
  what wrapping the C++ from Rust already gives, the gaps NuoCAD fills itself, how kernel crashes could be recovered
  from, Fornjot and other Rust kernels, what the LGPL 2.1 allows for a translation and for a wrapper, the Rust and
  Emscripten toolchain, existing wrappers and their published sizes, OCCT's releases, and its vendor's new C
  interface (CascadeGeometryLight, published in December 2026). It also records:
  - solidcore, the Rust port of NVIDIA's SMLib that upstream solidcraft now builds on (Apache-2.0), and a direct
    Rust port of OCCT that a third party published in December 2026: candidates for a later Rust kernel;
  - an earlier research session on OCCT as a project (2026-12-23): how it is maintained, its forks, a public
    benchmark of kernels, five bugs cut down to C++, and NuoCAD's tests on OCCT 8.0.2;
  - upstream solidcraft's own experimental OCCT backend behind a C interface;
  - the sketch solver PlaneGCS and how NuoCAD uses it, and a measurement of upstream solidcraft's Rust sketch
    solver: it compiles to WebAssembly unchanged and solved a test sketch.
- **A plan** (`docs/plans/2026-12-27-occt-kernel-module.md`), whose two gates are started: one WebAssembly module
  built in this repository from OCCT, a thin C++ shim and NuoCAD's kernel in Rust, with TypeScript types generated
  from the Rust API, in place of replicad. It lists what the Rust layer fills in that OCCT lacks, the changes to
  today's `GeometryKernel` interface worth making, and the debug information a failure carries: which OCCT call
  failed, what was tried, readable stacks, and a file that reproduces it. Its first step is a gate that measures
  one slice against today's adapter. The sketch solver comes under the same API, as the owner decided: upstream's
  Rust solver is used directly, in a file of its own, and a second, smaller gate runs it on NuoCAD's sketch tests
  before it takes PlaneGCS's place.
- **The owner's answers to the plan's decisions,** given the same day:
  - the work did not start at first; later the same day the owner gave the word to start, with the two gates
    (below);
  - what the first gate must show is confirmed;
  - NuoCAD's kernel code will be MIT or Apache-2.0, compatible with OCCT's licence;
  - built modules will be assets of GitHub releases;
  - no app embeds NuoCAD today, so nothing has to change over;
  - OCCT's vendor is not asked about CascadeGeometryLight;
  - the kernel does not recover from a crash by itself, and that design stays in `TODOS.md` to observe;
  - a solver change may move sketches that are not fully constrained, because nobody has used NuoCAD for real work
    yet;
  - where the kernel fills a gap, NuoCAD's own TypeScript is translated into Rust, and upstream's Rust is not taken;
  - a Rust kernel, upstream's solidcore first, is measured on NuoCAD's own parts once the first gate says go.
- **What a last review of the plan made more exact:**
  - the permissive licence covers what NuoCAD wrote itself; the six geometry files that follow solidcore stay
    under Apache-2.0 alone, and the repository's licence files have to name the kernel as licensed apart before
    a built module is published;
  - what a kernel crash does without recovery: the TypeScript client reports it and keeps every later call out
    of the dead instance;
  - how faces, edges and corners are ordered and numbered today, which the Rust layer keeps;
  - what cannot cross the API as JSON, the function `split` takes among it;
  - who holds a body, so that none is released while still in use;
  - in which order the tests move, and which tests cannot run on another kernel;
  - how each of the two gates is measured, so that neither passes on an empty set or a guessed size;
  - how solidcore is compared with OCCT: each replays whole sessions by itself.

- **The work started the same day.** The owner asked for the two gates to start: the kernel's (one slice of
  about ten operations, measured against today's adapter) and the sketch solver's (upstream's Rust solver on
  NuoCAD's sketch tests). They run side by side as three pieces of work, because how the kernel's gate is
  measured is fixed apart from the slice it measures. Every later step waits for its gate's go. With the word to
  start the owner answered three points the plan had kept for that day:
  - the TypeScript types generated from the Rust API take the kernel's licence;
  - the geometry that follows solidcore gets a crate of its own under Apache-2.0 alone. The plan says what
    was looked at for it: the six files follow code that solidcraft's authors wrote, not NVIDIA's; writing them
    again is not taken, because it would drift back to upstream's while making upstream harder to follow; and
    asking upstream for the MIT option is the owner's to do;
  - no app embeds NuoCAD, and no designs made for real work exist, as before.

  Three points were not answered and apply as the plan proposes: what the solver gate must show, that the
  kernel gate's comparison needs every operation of its slice covered by a test and a recorded session, and
  that replicad goes.
- `docs/plans/README.md` and `TODOS.md` list both, and the README's document map lists the research.
  `docs/design.md`, `docs/cad-landscape.md`, the porting guide and the remote-runtime findings each got a dated
  note that points at them.

### The agent asks you, and hears what you do (2026-12-27)

NuoCAD's own, no port. **An agent can ask in the app** for what only you can point at or judge.

- **Pick or set.** A card over the model shows the agent's question. Select the face, edge or body it asks for, or drag
  a slider or type a value while the design follows. Done waits for edits under way, refuses values that break another
  step or cross a limit, and lands the change as one step to undo. You can add a note, or decline.
- **For agents.** The new `user` tool (`user.ask`, `user.answer`, `user.withdraw`, `user.events`) and the
  `nuocad://user/events` resource report what you selected, changed or opened, with command-ready refs. What agents do
  is left out. The agent plugin still installs `v0.12.0`, so it gets this in the next release.
- **MCP Events.** `nuocad-mcp` in auto mode offers the same by the
  [MCP Events extension](https://modelcontextprotocol.io/extensions/events/overview), so a client that supports it wakes
  the agent when you select or change something. In Claude Code this is experimental; the
  [tutorial](docs/mcp-tutorial.md#events-the-agent-reacts-to-what-you-do) says how to turn it on.
- **For programs that host NuoCAD.** `nuocad/mcp` exports `userTools`, `userResources`, `withUserAnswer`,
  `USER_INSTRUCTIONS`, `UserEndpoint` and `UserRefused`, and `createServer` / `streamableHttpHandler` pass each
  client's session id on `ToolContext.session`.
- **Still to come.** MCP Events for clients connected over the HTTP address of `nuocad-bridge` or the desktop app. They
  have the `user` tool and the resource.

### Design links (2026-12-27)

NuoCAD's own, no port. **A link opens a design**, in the browser and in the desktop app. Everything stands after the `#`,
which browsers do not send to nuocad.com.

- **Demos by name.** Try [the ribs demo](https://nuocad.com/#demo=ribs). Each card in Help › Demos… has Copy Link.
- **The design in the link itself.** File › Copy Link… includes every step (`#file=…`), even the ones you undid. Only you can
  choose to include your view, clicks, voice notes and export history. NuoCAD warns when a chat app might cut
  the link. If it would exceed 32,000 characters, send the design as a file instead.
- **A file on another site.** `#url=https://…` loads a `.nuocad` file without cookies (64 MiB, 30 seconds).
  The app asks once per site per visit, except for GitHub's file server. GitHub file pages work too.
- **Edit, view or play.** Open your own unsaved copy, view it read-only (`mode=view`) or watch how it was built
  (`mode=play`). Choose the starting step and pace, pause or loop playback. Add `ui=none` to view or play a
  presentation. Set the starting view with `cam=` in any mode.
- **File › Open Link…** takes a link or the address of a file. Paste it and press Enter. The desktop app also
  accepts `nuocad://` links.
- **Unsaved work.** The app asks first and offers a new tab in the browser. A link still loading gives way to
  a design, demo or recording you open next. You can stop a slow build. NuoCAD warns about incomplete links
  and tells you if the same steps now build a different design. During playback it checks at the end.
- **For agents.** The `file` tool makes and opens links with `doc.link` and `doc.open_link`. For long design links
  the app shows Copy Link and the server writes a small web page. Use `nuocad-mcp --headless --no-fetch` to
  prevent downloads by the server and avoid relaying requests to a browser tab.
- **Still to come.** GitHub short links (`gh=`), Dropbox and accounts.

Existing designs need no changes. The [design link formats](docs/design-links.md) stay readable in every later version.

### Selection tools (2026-12-27)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin (`select.*`, box selection,
Select Other, modes and filters). See the [selection tools plan](docs/plans/2026-12-27-selection-tools.md).

- **Box selection.** Drag from an empty spot to the right to select what lies wholly inside the box, or to the left
  to include what it touches. In a sketch the box selects curves, points, dimensions and constraints. On the model it
  selects whole bodies and regions of shown sketches. With a dialog open, a box ignores the filters and fills the active
  input, just like a click. Shift or Ctrl/Cmd adds to the selection. Esc cancels the drag. Choose Lasso in the selection
  menu to draw around what you want.
- **Select Other.** Hold the left button for half a second or right-click › Select Other… to see what's under the
  pointer. The open sketch's points and curves come first, then those of other sketches, then bodies nearest first.
  By default it includes hidden bodies, far faces and hidden construction geometry. For one component the list is plain.
  Across components, rows fold and chips filter by kind when several kinds appear. Hover to highlight a row's item.
  Repeated clicks on the same spot cycle through visible items.
- **Section Analysis.** Clicks, boxes, Select Other and `view.pick` with `through` skip the parts of bodies cut away.
  A cut face picks its body and hides faces behind it. Right-click for Select Other… above the section commands.
  Only cut faces of bodies shown in the picture hide faces from `through`.
- **Regions, curves and points of a finished sketch** can be selected without opening it: click one, then start Extrude,
  Pipe, Sweep or another tool with it, or right-click it for its sketch's commands.
- **One placement of a component** lights up when you select it in Parts or Components mode or in the browser.
  If its parent appears several times, Delete and **Move to** report the change in every copy of the parent.
  Move, Mirror, Pattern and Delete Component explain when they cannot use a placement. STEP and mesh exports of the
  selection include the placement's bodies.
- **Selection modes and filters**, in the navigation bar and the SELECT panel: a click picks faces and edges, bodies,
  features, parts, components or only sketch geometry, and each kind can be left out. The mode is kept between visits
  (Preferences › Sketch › Click selects). **Planes, axes and points** filters construction geometry in every mode
  except Sketch geometry, which skips it.
- **Show dimensions on click** is off by default. Turn it on in the selection menu and click a face or edge to see
  the feature's values and its sketch dimensions over the model. Click a finished sketch to see its dimensions.
  Change any driving dimension, including a fillet radius, without opening the sketch. Type a number or expression,
  or drag the arrow for an extrude's distance. Each change is one undo step. With the setting off, right-click and
  choose Edit Dimensions.
- **Selecting by rule.** Find Select All, Clear, Invert, Boundary, Edge Loop, Parallel Edges, Sharp Edges and Same Look
  in command search. The right-click menu offers the rules that apply. With a dialog open they fill its active input.
- **Agents** can set the selection by item or rule with `select.*` in the `view` tool. `selection.get` includes the
  open dialog's picks. `view.pick` with `through: true` lists bodies, faces, edges and corners under a pixel.
  In the app, `ui.drag` draws a box and `ui.click` with `hold: true` opens Select Other. The new `inspect.edges` read
  gives the faces beside each edge and the edges around each face. `sketch.toggle_driven` with a finished sketch's
  name sets a dimension in one undo step without opening the sketch.
- **Changed:** a drag from an empty spot, which did nothing before, now selects, and a Shift or Ctrl click there keeps
  the selection, as upstream.

### Section Analysis, a cut through the model to see inside (2026-12-27)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin (`inspect.section` and its `.save`,
`.show`, `.list`, `.rename`, `.delete` and `.measure`).

- **Section Analysis** (SOLID › INSPECT, or Section View on a plane or flat face) cuts the view open with up to six
  planes, or keeps only a slice. The bodies stay as they are. The cut faces are closed and hatched, and parts that touch
  differ in the hatch's colour or direction.
- **The dialog** sets the plane, Distance, X Angle, Y Angle, the side to keep or a slice's thickness, and Hatch lines.
  An arrow and two rings in the view set the numbers too, and the view is cut as they change.
- **What the cut hides can't be clicked.** A click on a cut face selects its body unless you're editing a sketch.
  Right-click to edit that plane or take it out of the view. Taking out the last plane turns the section off.
- **The browser's Analysis folder** lists saved sections and any planes in the current section that belong to none
  of them. Each row has an eye to show or hide it.
- **Save** keeps a new plane as a named section. **Save as…** keeps all the current planes together. Saved sections
  stay with the design. The design opens whole. You can undo both changes to the view and edits to saved sections.
  Older versions cannot open files whose history includes a saved section.
- **Edit the cut over the view.** A click on the small label opens a card with the plane,
  Distance, both angles, Flip, Hatch lines and a slice's thickness. Editing a saved plane here updates its saved
  section and keeps the other planes.
- **V** shows or hides the selected row in Analysis. **F2** renames a saved section. Both are in its right-click menu.
- **Slice, in the sketch palette,** cuts the view at the plane of the sketch being edited, so a sketch inside a part lies
  open while it is drawn. Finish Sketch brings the whole model, or the section on show, back.
- **A demo** (Help › Demos…, Section Analysis) looks into a bearing housing. A replay shows the section that was on show
  while the design was made, also in a recording of your own.
- **A replay without a recorded camera** returns to the previous view when a sketch ends, unless you turned the view.
- **For agents:** the same commands, and Slice as `sketch.options`' `slice`. Their pictures and the live 3D view in a chat
  show the section, and `screenshot`'s new `section` cuts one picture open without changing what the user sees.
  In the app, face highlights and decals follow that picture's cut.
- **`inspect.section.measure`** gives the area, perimeter, centroid and holes of each region a plane cuts, from the
  exact faces.

### Construction axes, points and planes, solidcraft `0b976da3bc2406ccde5b057f049805e1a13a8ab6` (2026-12-27)

The rest of upstream's construction geometry: axes, points and eight more ways to make a plane, by hand and for agents
through the same commands. Each is a step that holds what it was made from by reference, so it moves when that is edited,
and a rename changes nothing.

- **Axes** (`construct.axis.*`): Axis Through Cylinder/Cone/Torus, Axis Perpendicular To Face or Plane, Axis Through Two
  Planes, Axis Through Two Points and Axis Through Edge.
- **Points** (`construct.point.*`): Point At Vertex, Point Through Two Edges, Point Through Three Planes, Point At Center Of
  Circle/Sphere/Torus, Point At Edge And Plane, Point Along Path and Point at Average of Points.
- **Planes** (`construct.plane.*`): Midplane, Plane Through Two Edges, Plane Through Axis And Point, Plane Through Three
  Points, Tangent Plane, Plane Along Path, Perpendicular Plane and Plane Through Point, Square To Line, beside Offset Plane
  and Plane at Angle.
- **Plane, Axis and Point** (`construct.plane`, `construct.axis`, `construct.point`) find the way from what is picked. A
  line in their dialogs names the one taken, and the Type row changes it. An agent can say where a face was picked
  (`{face, at}`), so that a tangent plane touches it there.
- **Offset Plane** goes through, and **Plane at Angle** pivots on, a construction point, a fixed point or the centre of
  a round edge, a sphere, a torus or a sketch's circle or arc. Plane at Angle also turns about a construction axis and a
  cone's or a torus's axis.
- **Circular Pattern** turns about a construction axis, **Mirror** reflects in a construction plane, and **Revolve** and
  **Surface Revolve** (agents only, as they have no dialog yet) turn about a construction axis. Each follows the axis or
  plane when it is edited and stays with it when it is renamed; when it is gone, another one answers the conflict. As
  upstream, reversing an axis turns a circular pattern the other way and leaves a revolve as it was, and Move/Copy cannot
  pick a construction axis to turn about, only an edge or a round face.
- **Circular Pattern, Revolve, Surface Revolve and Move/Copy** also turn about the axis of a cone or a torus.
- **In the app:** axes are dashed lines and points stars, picked in the view like planes and listed in the browser's
  Construction folder, each with its eye, its menu and Edit Feature.
- **Four older faults are gone.** A revolve, Move/Copy, Circular Pattern, Plane at Angle, a projection or a surface tool
  stays with the edge it was given when a later cut ends that edge at its former middle, or another wall of a surface touches it
  there; it could take the other edge. Construction geometry keeps its place when a sketch is opened again after what it was
  made from moved to another component or was deleted with one. An Offset Plane whose base plane is gone starts at the
  centre of the face you answer with, as one made on that face, so its copy by Paste New no longer shifts what is drawn on it.
  And a line projected from a sketch that went to another component no longer jumps at Finish Sketch.
- **For agents:** `component.list` lists the axes and points with the planes, and pictures, `view.fit`, `view.highlight` and the
  chat's 3D view show them.
- **Golden files** of recorded sessions now hold where construction geometry stands; the ten recordings with planes were
  written again for that, and one of them for the answered Offset Plane above.
- **What is left** is in `TODOS.md`, "Construction geometry: what the ports of 2026-12-22 and 2026-12-27 left".

Two demos show them: Axes and points (a foot for a mast) and Planes from geometry (a desk console).

Existing designs need no changes. One where a step had taken the wrong edge, or a projected line had jumped, as above, is
built right when it is opened. An Offset Plane answered with a face earlier stays where it is; Paste New now copies it there. To open a design
saved with one of the new construction steps, use a version of NuoCAD that knows that command.

### Materials and mass (2026-12-27)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin (`material.*`, `body.mass`,
`component.physical_override`, `inspect.center_of_mass`).

- **A body has a material, and NuoCAD says what it weighs.** Open SOLID › MODIFY › Physical Material or right-click
  a body or component in the browser. Choose from thirteen materials or create your own with a density and an
  optional colour. The dialog previews the mass before you press OK. Only the component's own bodies get the material.
  The commands are `material.assign`, `material.create`, `material.edit`, `material.delete`, `material.list` and
  `material.inspect`.
- **Center of Mass** (SOLID › INSPECT) weighs the design or the bodies you pick. It counts every placement of a
  component and marks the centre with a cross. Measure shows each body's mass. A component's Properties show its
  mass and centre of mass. The commands are `inspect.center_of_mass`, `inspect.measure`, `component.properties` and
  `occurrence.properties` (for one placement).
- **NuoCAD flags estimates and exclusions.** A solid without a material weighs as "Default" (1.29 g/cm³), as in
  solidcraft. Use Include in Mass on a body's row (`body.mass`) to leave out a body such as a cable drawn only
  for show. Later copies made by Move or a body pattern stay out too. Mirrored bodies, additional pieces of a split
  and copies of several bodies joined together count unless you exclude them.
- **The bill of materials** now shows each part's physical materials, or "Default" where the column used to be empty
  for an unassigned body. A material typed into the part's properties takes precedence in this column only.
  With `mass: true`, `assembly.bom` reports the mass of one part per row and the assembly total in grams. It lists
  bodies weighed as Default and those left out, even when you typed in a material.
- **Materials survive renames, Split Body and Paste New.** Copies made by a pattern, Mirror or Move follow the
  original's material until you assign them their own. A material's colour shows wherever the face, body or component
  has no appearance of its own. The colour carries over to 3MF and STEP files.
- **Use the built-in densities for estimates.** They come from solidcraft, which lists no source for them.
  For example, Titanium uses 4.43 g/cm³, the density of the alloy Ti-6Al-4V. When the weight matters, make a
  material with your supplier's density.
- **Engineering cards** store strength, stiffness and thermal values with their sources. `material.properties.validate`
  checks the values for consistency. `material.properties.directional` gives the stiffness along a direction in the
  card's axes. NuoCAD uses the material's density for mass, even if the card lists a different density.
- **The design property `material`** (File › Design Properties…) remains free text for the title block.
- **The "Materials and mass" demo** shows a desk lamp of steel, aluminium, oak and glass.
- **A failed appearance or material change** no longer makes every design requirement read "unknown".
- **Older designs open as before.** Keep a copy before saving material or mass changes if you need to go back.
  Older versions refuse files whose history contains these commands, even after Undo.
- **Limits.** NuoCAD cannot yet calculate moments of inertia, exchange physical materials in STEP files or use
  solidcraft's material libraries and physically based rendering settings. `component.physical_override` stores a
  measured mass for robot files, which NuoCAD does not yet write. Properties shows it beside the calculated mass.

### A sketch opened again keeps the part (2026-12-27)

This is no port iteration, so it names no solidcraft commit.

- **Edit Sketch and Finish Sketch keep later joins, holes and fillets.** Even finishing a sketch unchanged could
  lose the whole housing of the Solid modeling demo's bearing block while every step reported success. Opening a
  saved design restores features lost this way.
- **A thickened wall stays on its surface and a converted mesh stays solid** when two earlier moves swap bodies
  and you then edit another sketch.
- **The body list keeps the timeline's order** after a sketch is edited. Bodies built on it used to move to the end.
- **Finish Sketch warns when a projected edge changes.** Reopen a pocket's sketch to project an edge that a later
  fillet, cut or move changed: you see the changed edge while the sketch is open, but the pocket comes first, so the
  finished sketch uses the edge as it was before. The status line and an agent's reply now name the later step.
- **A part mirrored for the other hand keeps its cuts** when a sketch in the part is opened again. Reopening an unused
  sketch could add a cut to the mirror or make one fail, and reopening the part's own sketch could remove one. A saved
  design in which that happened opens with the mirror as it was before the sketch was opened again.
- **Reopening a sketch no longer moves an edge projected into another sketch** where a loft uses both that sketch and
  one that projects the reopened one.
- **A step that can only be built by undoing a later one fails and says so**, instead of dropping the later step's change.
- Every demo and every recorded session in `tests/sessions/` is tested by reopening and finishing each sketch unchanged.

### The NuoCAD menu (2026-12-26)

This is no port iteration, so it names no solidcraft commit.

- **The NuoCAD logo and name at the top left now open a menu.** It follows the macOS order with About NuoCAD, Check
  for Updates (in desktop builds that support updates), Preferences…, the Help menu's items and Quit NuoCAD (desktop
  app only).
- **NuoCAD and File work as a menu bar.** Press the mouse button on a title, drag to an item and release to choose it.
  Release outside the menu and its title to close it, or press the open menu's title again. To switch menus, move
  the pointer over the other title or press Left or Right. With a finger or pen, tap a title to open its menu.
- **Preferences… moved from File to the NuoCAD menu.** Ctrl+, (Cmd+, on a Mac) and the gear open it as before, and the
  Help button keeps its menu.
- **Space works like Enter in every menu.** Use Up or Down to highlight an item, then press Space or Enter to choose it.
  Holding either key down runs the command only once.

### Newer packages, and Bun 1.5 and Node 26 in CI (2026-12-27)

This is no port iteration, so it names no solidcraft commit.

- **Packages:** `three` and `@types/three` 0.187.0 → 0.188.0, `replicad` 1.2.1 → 1.2.2, `fflate` 0.8.2 → 0.8.4 (it fixes a
  hang while unzipping), `zustand` 5.1.1, `lucide-react` 1.96.0, `@fontsource-variable/inter` 5.3.2 → 6.0.1, the MCP SDK
  1.32.3, `typescript` 7.0.2 → 7.1.2, `vite` 8.4.6, `@vitejs/plugin-react` 6.4.0, `vitest` 5.1.2, `ajv` 8.21.0, `tsx`
  4.23.16, `@types/node`, `@types/react`, and `@anthropic-ai/sdk` 0.135.0 → 1.25.0 (only `scripts/count-tool-tokens.ts`
  uses it). React, Electron and the OpenCascade kernel were at their newest releases.
- **The live 3D view agents show** draws bodies slightly paler, by at most 16 of 255 levels in two designs compared: in
  `three` 0.188 ambient light also reflects off its material. The app's own viewport has no such material.
- **An app that embeds NuoCAD** needs `replicad` 1.2.2 or a newer 1.x release. Only the full editor needs `three` 0.188.
  The peer dependency ranges changed for both packages.
- **`nuocad/ui/style.css`** grew by about 130 KB to 646 KB because Inter 6 adds an `extra` subset and the library build
  inlines the font files. The web app still loads subsets on demand.
- **The agent plugin** installs the same `replicad` and MCP SDK as the app. It still installs NuoCAD v0.12.0, which
  brings in `fflate` 0.8.2, so the plugin gets the unzip fix when it moves to the next NuoCAD release.
- **CI** runs on Bun 1.5 and Node 26 instead of Bun 1.3 and Node 22. The versions NuoCAD supports did not change.
- Fixed an intermittent failure in the release package check that reported files in the tarball as missing.
  The token-counting script shows the API's request ID in errors again.
- `NOTICE` and `ATTRIBUTION.md` carry the copyright lines of the new `fflate` and Inter releases.

### The agent plugin installs v0.12.0 (2026-12-26)

This is no port iteration, so it names no solidcraft commit. The plugin for Claude Code, Codex and Antigravity installed
`v0.11.1` until now. Its agents get what `v0.12.0` brought: patterns, ribs and webs, Split Body, full-round fillets, steps
that take every body of another step, Compare Designs, and checks of a design that don't change it.

## v0.12.0 (2026-12-26): patterns, ribs and webs, Split Body, and comparing designs

Bodies, features and faces repeat in rows, grids and rings. Ribs and webs build thin supporting walls, Split Body cuts a
body in pieces, and a fillet can take a whole face. Compare Designs shows what differs between two designs. A step can take
every body another step makes, so later edits carry through, and agents get more ways to check a design. A sketch edited
after a move no longer loses the edit.

### An edited sketch is no longer lost (2026-12-26)

- **A pocket follows its sketch again** where the sketch is edited after a move to use an edge of the body the move takes.
  With a block, a slot cut from it by name, a pocket drawn in a sketch, the block moved and the sketch then edited to use
  an edge of the slot, the pocket stayed as it was before the edit, without a word. The sketch now reads the edge where it
  was before the move, as the pocket does, and the pocket is cut from the edited sketch, also where the edge comes through
  another sketch or is named by its placement in a component the block went to later. A design saved with such an edit
  shows it when it is opened.
- `ATTRIBUTION.md` lists the parameter files adapted from solidcraft (`src/ops/parameters.ts`, `expr.ts`, `words.ts`).

### Webs (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin (`solid.web`).

- **`solid.web`** builds a grid of thin walls in one step, one along each of several sketch curves: a tray's dividers, the
  stiffening walls of a pocket. The curves may cross, meet or lie apart. It takes what `solid.rib` takes. Each wall joins
  the bodies it touches, itself or through a wall it crosses, so walls on two parts leave them two bodies; `operation` new
  keeps all the walls as one body of their own.
- **The Web dialog** (SOLID › CREATE, and Edit Feature) is the Rib dialog with several curves, as upstream's.
- **Names hold.** Every face is named by its wall's curve, so a wall added or taken away leaves the fillets and other steps
  on the walls it doesn't touch alone.
- **Patterns repeat a web**, also one whose walls stand on two parts, which stay apart.
- **A demo, "Webs"**: a drawer tray with dividers.
- **Bodies with many faces build faster:** naming a body's edges and corners takes time by their number instead of its
  square. A tray with 28 crossing walls took about half the processor time.

### Ribs (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin (`solid.rib`).

- **`solid.rib`** builds a thin supporting wall along an open chain of sketch curves and fills it out to the part's
  faces: in the sketch's plane, as the brace in a bracket's corner, or along the sketch's normal, as a tray's divider. It
  takes `thickness`, `depth` (left out, the wall runs to the next face), `flip`, `symmetric`, `extend` (open ends run on
  to the part), `draft` with a `pull` direction, `whole_curves`, and `operation` join or new (new keeps the fitted wall
  as a body of its own).
- **The Rib dialog** (SOLID › CREATE, and Edit Feature): Curves picked in the view, Direction, Thickness, Depth,
  Operation, Draft angle with Pull direction, Flip, Symmetric and Extend ends, with a live preview. Curves selected in the
  open sketch are taken along.
- **A demo, "Ribs"**: a wall shelf with a brace in its corner and a rim that leans for the mould.
- **What is built on a rib stays on it:** its faces are named by the curve, the side and the end they belong to, so a
  round or a sketch on one keeps its place when a curve is added, or is reported lost.
- **Closer than upstream in one place:** a rib whose ends run on to a wall ends in that wall; upstream leaves a gap of
  about 0.00003 mm there, which shows as three extra faces.
- **Not brought:** `touching`, `copies_keep_side` (a pattern of features repeats the wall as it was built, so a copy always
  keeps its side) and `body_name` (the new body's name is `name`) are refused by name.

### Solid patterns (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin (`crates/engine/src/cmd/features.rs`, `crates/doc/src/eval.rs`, `crates/doc/src/eval_pattern_faces.rs`, `crates/ui-egui/src/dialogs.rs`).

- **`solid.pattern.rectangular`** copies bodies in a row or a grid. Each direction is set by a count and a spacing, a count
  and an extent, a count and the total length, a spacing and an extent (with a last copy at the end on request), or a list
  of gaps. **`solid.pattern.circular`** copies them about an axis: X, Y or Z, a typed line, a sketch line, an edge or a
  round face, which it follows. Counts, lengths and angles take expressions.
- **Picked faces (#32536):** both commands take `faces` in place of `bodies`: the pocket, hole or boss that the faces close
  in is cut from its body, or joined to it, again at every place. It needs no feature behind it, so it works on an
  imported part, and it follows a pocket that gets deeper. One face is enough where the rest is clear. The floor of a
  pocket brings its walls, and the step says how many faces came along. A copy that runs over the edge is cut off there,
  one beside the body is counted in a warning, and a boss with nothing to stand on is refused.
- **Features:** both commands take `features` in place of `bodies`: steps of the history done again at every place. A hole is
  drilled from the face it finds there, and through whatever thickness it finds; an extrude or a basic solid cuts or joins
  the bodies it meets, or the ones it names; a fillet or a chamfer goes along with the feature whose edge it changed; a
  feature that made a body gives copies of that body, and a pattern of features can be repeated itself. Where a copied boss
  fills a cut that is copied with it, that part is cut out again. Change the feature and every copy follows.
- **`join`** joins copied bodies where they touch, **`skip`** leaves copies out, **`body_names`** names them; a name
  stays with its copy when an amend or a parameter changes how many there are.
- **References hold.** A fillet on the third copy stays on the third copy when the count, the spacing or the skipped copies
  change. While that copy is gone the fillet says so, and it is back with the copy.
- **Threads of joined bodies stay.** A tapped body that Combine or an extrude's join made part of another one lost its
  threads, though its holes were still there. They are listed on the body that has the holes now, and so are those of a
  tool on what an intersect leaves, and of bodies a pattern joins. Designs saved before show them too.
- **In the app:** Rectangular Pattern and Circular Pattern on SOLID › CREATE, with upstream's fields, a live preview and
  Edit Feature; Object Type chooses bodies, features or faces. A click on a step in the
  history while the dialog waits for bodies turns it to features, and in the view a face stands for the feature that made
  it. The new demo "Patterns of solids" shows all three.
- **For agents:** a batch and a recorded session name a pattern's copies as `$2~3:top`. Compare Designs knows a copy by its
  place in the pattern, whatever its name.
- **Not ported:** patterns along a path. Refused by name: patterns of components, features that are an intersect, a shell,
  a thread, a split or a full-round fillet, and ending a pattern at an object (`TODOS.md`, "Solid patterns: what the port
  left"). Patterns do copy the pieces of a split body and bodies with a full round.

### Compare Designs (2026-12-25)

**solidcraft commit:** `5961549b18a79fff4998c2c76256fa1725186794` (upstream #35710, before the ledger pin `0b976da3bc2406ccde5b057f049805e1a13a8ab6`), whose
comparison of two saved designs is a function of its engine with no command yet.

- **Which bodies were added, removed or changed between two designs:** `inspect.compare_designs`, and SOLID › INSPECT ›
  Compare Designs. A side is a design file, an earlier revision of one, an earlier revision of the open design, or the
  open design now. The dialog lists the bodies with their volumes and draws what differs over the design, green for what
  the second side added and red for what it no longer has.
- **Bodies are known by the step that made them**, so a renamed body stays the same body and a new one is not taken for a
  deleted one of its name. A body joined into another says which step did it and where it went; a copy says of what.
  So does each piece of a split body, and compared the other way round it says which body it is part of.
  Designs made apart are paired as upstream pairs them: by name, then by volume, area, size and place.
- **The steps that differ** are listed with their old and new values, and each changed body names those it is built from.
- **Unchanged** means the surfaces lie within `tolerance` of each other, 0.01 mm unless given, as in Compare Bodies
  (upstream: 0.1 % of the size).
- `nuocad-mcp` reads a design file named by its path below its folder; the open design never keeps it.

### Body lists that follow a step (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin; #23780
(`0d8efc643ab45095dce2bd56ab1a3d17451cd222`) and #35016 (`a04dce878a240584f248ca927836ca20060cd85b`). Designs saved
before open unchanged.

- **A step can stand for every body it makes**, so a combine, a move or a cut still takes them all when an edit makes the
  step give more or fewer. `target_features` works on Extrude, Revolve, Sweep, Loft, Pipe, Coil, Emboss and Thicken,
  `tool_features` on Combine, and `body_features` on Move, Remove and Stitch. Each lists step ids, beside bodies listed by
  name or in place of them. An import's step stands for all the bodies of its file: when a linked file comes back with one
  more part, the move and the join after it take that part too. A split's step stands for all its pieces.
- **What is gone is said, not guessed:** a listed step that was deleted, failed or has no bodies left is skipped with a
  warning, and with nothing left the step fails instead of taking every body. The reply's `taken` lists the bodies taken
  from each step.
- **In the app** a click on a step in the timeline, or on its browser row, puts the whole step in the active body field of
  Combine, Move/Copy, Extrude, Pipe, Sweep or Coil ("all of Import1"); a second click takes it out.
- **Not taken over:** `body_features` with a copy and on Thicken (`docs/plans/2026-12-25-step-bodies.md`).

### Agents check their designs (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin. Checks an agent runs without changing
the design.

- **`inspect.distance_to_body`** (#33131): how far 1 to 256 points lie from a solid's skin, negative inside its material,
  with the closest point of the skin and the face there. It measures the exact faces, takes a component's further places
  by their world names, and tells inside from outside right next to the skin too.
- **`inspect.parameter_variants`**: up to 12 named sets of parameter values, each rebuilt in a copy of the design, side by
  side with the design as it is: volume and body counts, and the steps that no longer build, the sketch planes that turn
  over and the requirements that are missed. **`inspect.parameter_sweep`** says what breaks, without volumes, for one
  parameter at up to 200 values. The design, its undo and its redo stay as they are. A call too long for the geometry
  kernel's memory stops with a refusal that says how many values to try. Mass and joints, which upstream reports too,
  wait for materials and joints.
- **`screenshot` shows bodies differently for one picture**: `isolate`, `hide` and `opacity` (#34022) take body names and
  occurrence paths, and leave the design and what the user sees alone; labels and `view.pick` follow the picture.
  `transparent` (#33939) leaves the background out. Pictures drawn without the app now dim the edges behind a see-through
  face, as the app does.

### Split Body (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin.

- **Split Body** (upstream `solid.split_body`; #30697, #38585) cuts a body into separate bodies: by a plane or up to 16 at
  once (`trim_planes`), by a face with its surface carried on past its edges, by picked faces as they are, by whole
  bodies along their faces, or by a line, an arc, a spline or a chain of curves of a sketch. With several planes,
  `trim_piece` keeps one piece alone.
- **Which piece keeps the name** is upstream's rule: the one on the side the plane faces, behind a surface, inside a whole
  body; `keep_name_at` puts it on the piece a point is in. The others are called `B (1)`, `B (2)`, or as `body_names` says.
- **References stay.** Each further piece is a body of a step of its own (`solid.split_piece`, which the split writes and no
  call makes), so what is built on a piece names a step and not a name. Each body stays the piece it was when the body
  split is renamed, a step before it changes or the cut moves; a piece an edit adds becomes a new body, and one it takes
  away goes with its step. Upstream finds the pieces by name and order.
- **The dialog** is under Modify, on a face's context menu and in the S box: Result (Keep All Pieces, Keep One Piece), Body
  to split, Splitting tool or Trimming Planes (Ctrl/Cmd+click adds a plane), Cut with (Face, extended; Picked faces; Whole
  body) with its further picks, and Piece to Keep, chosen by a click in the preview or from the list. Edit Feature opens it.
- A demo, "Splitting a body", makes a hollow case and cuts it into a base and a lid.
- The reply names the pieces of a split by several planes (`pieces`: the body, its side of each plane, and a point in it).
- Paste New copies a sketch with a dragged circle, or with a circle that touches a doubled line, as its original was built;
  it refused both when the design was saved before these were marked.

### Full-round fillet (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin.

- **Full round** (upstream #36400): `solid.fillet` with `type: "full_round"` and `faces: [side, end, side]` makes the end
  between two flat parallel sides one half round. There is no radius to give: it is half the distance between the sides,
  the reply says it (`radius_applied`), and it follows the sides when an edit moves them. The end may slope; a hole beside
  the round or under it stays. The Fillet dialog has it under **Type**, beside "Constant radius", and an edit changes one
  into the other. Refused, with what is wrong: sides that are not flat and parallel, an end that does not lie between them
  or is too short for the half round, and a radius beside it.
- OCCT rounds both edges of an end at 2.9999999 mm of a 6 mm bar and gives up at 3 mm, exactly half, so the round is built
  directly: a face tangent to all three, its two corners cut away.

### Pipes and sweeps round tight corners and bends (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin.

- **`solid.pipe` refuses a bend tighter than its radius**, on arcs, splines and paths in space, with a wall and without, as
  a new body, a join, a cut or an intersection, in the words of `solid.sweep`: where the bend is, its radius and how far the
  pipe reaches. Such a pipe passes through itself. A hollow one crashed the geometry kernel, so that every later step
  failed until a restart, and a solid one, or one a little too wide, landed with a wrong volume. A path without corners that
  comes back into the pipe is refused too. Upstream builds the true shape on an arc; that is not ported (TODOS.md).
- **`solid.pipe` and `solid.sweep` have the right shape round sharp corners**, built as upstream builds it: each
  stretch between two corners is swept on its own, cut to the planes that halve them, and joined to the next. A leg shorter
  than its corners take, legs that pass through each other, a section drawn slanted to a path of many corners, and a corner
  at an arc or a spline all work; the first two landed with a wrong volume and no word of it (18,096 mm³ for 33,386 in one
  case), the third was refused, the last had no mitre. Along 240 random routes 237 pipes have upstream's volume; one lands
  where upstream fails, two are refused. A path that turns back on itself, and a section its corners leave nothing of, are
  refused. A spline that ends where it starts, and a drawing's spline of straight pieces, get their corners too; a pipe
  along one was refused. Where part of a corner's plane stays open, that face is called `mitre`. A sweep held toward a
  direction gets these corners only where that direction is square to the plane of its path, and a slightly slanted section
  round a corner between two straight legs can still, rarely, get a wrong volume, as before (TODOS.md).
- **Measuring some swept bodies takes milliseconds**, where it took up to 10 seconds at every rebuild: a round section drawn
  slanted to its path and swept round a corner, a rectangle or a spline's outline swept round a full circle. Their volume and
  their centre of mass are integrated apart. Volumes are the same to the last digit, centres to 1e-6 mm (3e-5 where a
  body's faces meet within the kernel's tolerance only).
- **No boolean can crash the kernel this way any more:** the result of every join, cut and intersection is checked before
  its faces are merged, also inside extrude, revolve, loft, emboss, thicken and Convert Mesh. One the kernel could not
  resolve is an ordinary refusal.
- **Saved designs** open to the shapes they had. A pipe that folds in a bend, and a pipe or sweep whose corners were built
  wrong, keeps its body with a warning; an edit of anything but its name builds the corners right (the step records
  `mitred`). Where building a folded pipe crashed, the step fails with the reason and the rest of the design builds.

### The tests over seven jobs in CI (2026-12-25)

- **CI runs vitest in six shares instead of four** (`.github/workflows/checks.yml`), beside the job for everything else. The
  longest share had come to 8 to 10 minutes, and GitHub stops a job at 10: pull requests were cancelled with every test
  passed, and a push to `main` could have been.
- **The six longest test files are dealt out, one to a share, and start first** (`LONGEST` in `tests/shards.ts`): vitest's
  own split had put the two longest in one share, in four as in six. The tests of where a thread's groove starts have a file
  of their own, `tests/thread-start.test.ts`, since a share takes at least as long as its longest file.

### Ports from 0b976da3 (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6`, the ledger pin. Fixes and small additions to what
NuoCAD already has; upstream's pull request numbers are in brackets. Designs saved before open to the shapes they had:
a new refusal applies to new steps and edits, and a step that is built in a new way records it.

- **Numbers:** a value typed with a thousands separator (`2 500 mm`, `1,000.5`) is refused with what to type instead; it
  was read as another number without a word (#35009, #38676, #38784). Importing parameters reads tables with semicolons
  and decimal commas (#34247) and the favourite mark (#34572). A refused change of several parameters names the wrong one
  (#37615), a parameter change says which steps gained or lost a warning (`step_warnings`, #34103), and a comparison typed
  as `a > b` is answered with the functions that compare (#36391). `acos` of a ratio that is 1 up to rounding works
  (#34237), and no text shows `-0` (#34212).
- **A parameter change that a sketch cannot take is refused** and every value stays, in a batch and an import too, as
  upstream does (#28499, #33947): constraints that would conflict, which the message names, a length that turns negative, a
  line or circle that would shrink to a point. NuoCAD landed such a change with a warning, left the dimension out, and drew
  a negative length at its magnitude. A design saved with such a sketch opens as it was and its values can still be changed.
- **Sketch:** Horizontal/Vertical lines up 2 to 200 points in one step, from the context menu too (#34264). A circle or
  arc whose radius is held moves when it is dragged by its edge (#37854). A circle stays a region where it touches a side
  that has a second line drawn on it (#38069). Fillet and Chamfer take a corner whose ends stand a hair apart (#35217).
  Project leaves out a plane parallel to the sketch and says which reference shows an outline already (#34453, #34661). A
  circular pattern takes a count of 1 (#35283). An arc length of 0 is refused (#35313). `if_redundant: "refuse"` is taken
  as the default it is (#33530). Offset in Construction mode makes construction curves (`construction`, #37265, #29333).
- **Refused sketch steps say why:** the fixed curves in a constraint's way (#36218), what keeps two lines from being
  collinear (#36223), the lines that meet at a corner (#37297, #35437), and the sketch that has a curve the edited one
  lacks (#33532, #36329).
- **Drawings:** an SVG with only a width or a height comes in at its size (#35883), its hidden shapes stay out (#34141),
  and a drawing is measured by its curves (#34125). Long DXF SPLINEs keep their curve (#32880), files with CR line ends
  are read (#36767), and an import says what it left out (#34142, #37657, #35517, #34852). A DXF SPLINE given by fit points
  was drawn as its control polygon; that was NuoCAD's own fault. Export DXF with joined loops keeps what runs past an
  outline (#34007, #34116). Tracing a canvas finds a white drawing on a transparent picture (#37722).
- **Solids that were built wrong are refused**, in new steps and edits: a loft whose walls cross between its sections
  (#34280, #37433, #37707, #38139); a sweep whose profile reaches too far into a bend, or that runs into itself on a smooth
  path, with the place and the sizes (#39597, #34650); a raised emboss that stands apart from its body, or profiles that
  would all land at one height on a cylinder (#34369, #37373, #34035); a circle tapered past its tip, which made a double
  cone (NuoCAD's own fault).
- **Three chamfers that meet at a corner run to a point**, as upstream's do by default; NuoCAD cut the corner off flat.
  `solid.chamfer` takes `corner: "chamfer"` for the flat one, and the Chamfer dialog has a Corners choice where three edges
  can meet (#35110, #34854). Chamfers in saved designs keep their flat corners, also when they are edited, until Corners is
  changed. A corner the kernel cannot run to a point (beside a free-form wall) stays flat, with a warning.
- **Steps that change nothing say so:** a join that adds nothing (#34754), a cut that takes the whole body (#34736), an
  extrude of a profile with next to no area (#34705), a cut that leaves a mesh body alone (#36141).
- **Threads** start on the wall they are cut into, so the groove turns with the part (`start_on_face`, #29831).
- **Construction planes:** Offset Plane and Plane at Angle take `reverse`, with a tick in both dialogs (#32606), and a plane
  leaning about a sketch line keeps its tilt when the line turns (#38500).
- **Holes** whose recess is as wide as the hole or as deep as the part are drilled as plain holes, and refused holes give
  their numbers (#33664, #38537, #34992). Revolve takes `direction: positive`, `surface.revolve` too (#35044), and says how
  far its profile crosses the axis (#36303). Sizes given twice are taken when they agree (#34380, #34478, #34507). A taper
  that closes the profile says which distance and which taper build (#37645). Convert Mesh says what a body is that is no
  mesh (#34170).
- **Surfaces:** Patch fills a round hole in a curved wall between its rim, and a crown is one smooth rise (#32372, #38361,
  #37997). A boundary network ends at the crossings of its curves (#40008). Match keeps the face's holes and notches,
  moves the side that runs along the target (#34649, #35139) and says which faces it drops (#35179). A trim by a solid
  keeps everything inside or outside of it (#36279). An extension that would run back through its own face is refused
  (#34728, #35483, #35135), and an angle of 90° stands it square (#31971). Stitch takes `stays_surface` (#35179) and joins
  walls of unequal width in a mutual trim (#33299). Refused surface steps say which input is at fault (#36838, #36306,
  #34115, #35787, #33983, #34653), and an extrude of a sketch with no closed profile and no `curves` is refused instead of
  landing as a failed step.
- **Components:** moving a placement into another component keeps the sketches and planes on it; a move that would break
  a step is refused (#34963). A component with many round parts can be copied (#33003). A matrix written column by column
  is refused as such (#33360).
- **STEP:** a face coloured differently on its two sides shows its outside colour (#38496); an import says what it guessed
  and left out (#34933, #37899, #37884, #35951); a part number equal to the product's name survives (#30509), and a part
  without a number is written with an empty product id, as upstream writes it; `file.insert_step` takes `translate`
  (#35446).
- **Mesh files:** concave faces of OBJ and PLY files keep their notches (#37681), more files are read and an import says
  what it left out (#35807, #34876, #34817, #34883, #35823, #35808), and a mesh out of range names the units that fit
  (#34258).
- **Checks:** `inspect.interference` and `inspect.clearance` say when no pair was left to check, so `count: 0` is not taken
  for "no clash" (#34511); `inspect.interference` takes `limit` and answers the total (#34634).
- **Saving** never replaces a file that is read-only on disk (#35473).
- **In the app:** a new body no longer starts hidden because a deleted one had its name (#32615, #34155, #36135); nothing
  is picked through a thin flat panel (#38023), for agents too; a quick click with a sketch tool lands where the button
  went down (#35907); a shown sketch is drawn through the model and selected sketch curves get a rim (#34800, #32067); the
  timeline marks the feature open for editing (#33061); arrow keys stay in a focused window and Enter runs only a menu
  row the keys chose (#33315, #35471); Extrude's Join names the hidden bodies it takes in (#28521); Mirror's OK applies only
  the operation shown (#34434); a new Emboss leaves mesh bodies out (#36141); the File menu has "Visible bodies only" for
  exports (#34582); diameters show ⌀ and Hole spells out its captions (#36516); shortcuts read as a Mac names them (#36430),
  and every preference has a tooltip (#32503).
- **Agents** give a camera by the point it looks from: `eye`, `target` and optional `up` in `screenshot`, `view.apply` and
  `view.render` (#33683).
- **SolidCraft's repository** moved to `tangency-labs/solidcraft`; the links follow.

### Pin moved to 0b976da3 (2026-12-25)

**solidcraft commit:** `0b976da3bc2406ccde5b057f049805e1a13a8ab6` (2026-12-25, Cargo version 0.72.0), the new
ledger pin, up from `b01cd951` (0.67.0). Nothing is ported in this step but the names, colours and icons below; every
ported unit was compared and its decision is in its ledger row. The ports that follow from it come in their own commits.

- **Upstream's roadmap** hardly moved: only meshing and occlusion on every core.
- **The catalogue:** 1,247 commands, 66 added and none removed; seven feature kinds were added (115); the design format
  went from 95 to 102. Of the new ids, 31 come into scope, among them Helix, Parting Draft, Solid Sweep, Edit Face,
  Inset Surface and patterns of picked faces. 408 units in scope are not started.
- **Out of scope for now:** the T-spline commands (`surface.tspline*`, 16) and the design notes (`design_notes.*`), with
  the reasons in the ledger.
- **Ported units:** 244 rows were reconciled with a note and 26 advanced; the 134 compatibility events are decided and
  cleared. New keys NuoCAD refuses by name are listed in the overlay's `rejectedModes`. Four rows said `not_started`
  for what NuoCAD has: Undo, Redo, Emboss and Import.
- **The UI triage:** 537 merged pull requests since `b01cd951`: 44 to port, 357 waiting for a feature NuoCAD lacks, 136
  irrelevant, listed in `docs/plans/2026-12-13-ui-port-backlog.md` "Triaged at 0b976da3".
- **Changed in the app:** in the dark theme bodies are a little lighter and sketch curves a stronger blue, as upstream
  has them now (the pictures made without a browser follow), and Front, Back, Left, Right, Top, Bottom and Isometric
  have an icon each, in the Browser's Named Views too (#35337). The icons are drawn for NuoCAD, as is Helix's, because
  upstream's masters are brand-licensed.
- **The sync script** reads a feature attribute with a comment behind it; upstream's new one stopped the extraction.
- **Regenerated at the pin:** the command snapshot and catalogue, the command icons, the theme tokens, and the pin facts
  in the porting guide, `docs/cad-api.md` and `ATTRIBUTION.md`.

### The agent plugin installs v0.11.1 (2026-12-25)

This is no port iteration, so it names no solidcraft commit. The plugin for Claude Code, Codex and Antigravity installed
`v0.10.0` until now.

- **Security fix for plugin users:** when `nuocad-bridge` crashed and another program took its port, the plugin's server
  sent that program the bridge's access token while it looked for an open NuoCAD. It asks the port first now whether
  NuoCAD is there. `PRIVACY.md` names the two cases that are left.
- **A live 3D view in the chat** (`show_design`), in clients that show MCP Apps: it follows every change, and a click on a
  part tells the agent which one you mean.
- **Agents are told to save** each finished piece of work, as nothing is saved by itself.

## v0.11.1 (2026-12-25): corrected documentation, and real twisted drills as tests

- **The documentation matches the program again:** the API and library guides, the desktop guides, the MCP tutorial in the
  app and the agent plugin's skills were checked against the code and corrected.
- **Two real twisted drills are test parts now,** so a change that breaks a sweep with a twist shows.
- **The app works as in `v0.11.0`;** only the text of its MCP tutorial changed.

Everything between this heading and `v0.11.0` is in this release.

### BenchCAD's twisted drills as test parts (2026-12-24)

Tests only: nothing in the app changes, and this is no port iteration, so it names no solidcraft commit.

- **Sweeping with a twist is checked against real parts:** two drills from BenchCAD are built, edited (a thicker rod; the
  twist set from the drill's depth) and held to BenchCAD's STEP files. They are optional cases, run with
  `scripts/test.sh --bench`; on a busy machine they need `--limit 300`.
- **File size:** a twisted drill's two STEP files may take up to 500 kB together, as a part with a screw thread may.

### Documentation audit and updates (2026-12-25)

This is no port iteration, so it names no solidcraft commit.

- **Core docs & API (`README.md`, `AGENTS.md`, `docs/cad-api.md`, `docs/library.md`, `docs/compute-bridge.md`,
  `docs/themes.md`, `docs/deploy.md`):** aligned the command-registry count, error contexts/side effects, generic MCP
  tool examples and annotations, `GeometryKernel`/`SketchSolver` seams, storage keys (`nuocad.compute`),
  `nodeFileHandlers` (`onUnsavedRecord`), compute error classes and Electron preload signatures, theme fallback rules,
  desktop privacy/preferences wording, and the `--bench` / desktop release test lanes with the live codebase.
- **Desktop & MCP tutorial (`docs/desktop/*`, `docs/mcp-tutorial.md`, `src/ui/generated/mcp-tutorial.ts`):** updated
  `/v1/health` examples to `0.11.0`, fixed Preferences navigation, Agent chip display, `This computer` connection output,
  and local-build update behavior, and expanded the MCP tutorial tool table (`get_operation`, `ui.*`,
  `pending`/`cancel`/`running`).
- **Porting guide, plans, sessions, demos & skills (`docs/solidcraft-porting-guide.md`, `docs/plans/README.md`,
  `TODOS.md`, `demos/README.md`, `tests/sessions/README.md`, `plugins/nuocad/skills/*`,
  `.claude/skills/solidcraft-capture/SKILL.md`):** recorded landed milestones and the 2026-12-20 `uc4c` lift, added
  missing session rows (`coil-of-a-sketch`, `compare-bodies`, `sweep-twist`), marked completed `TODOS.md` items done,
  and fixed skill guidance on `describe_command` version thresholds (`0.7.1`) and `proceed: true` (unmet requirements
  only).

## v0.11.0 (2026-12-24) — A read-only React viewer

- Embed a design snapshot with [`DesignViewer` from `nuocad/viewer`](docs/library.md#read-only-react-viewer).
  Each viewer has its own camera, compass, display settings and PNG capture. Several can share a page without
  mounting the editor or giving anyone tools to change the design.
- Software-rendered pictures now show 3D sketch wires and keep the visible part of a face when you zoom past
  a corner in perspective.

### The agent plugin installs v0.10.0 (2026-12-24)

This is no port iteration, so it names no solidcraft commit. The plugin for Claude Code, Codex and Antigravity still
installed `v0.1.0`; it now installs `v0.10.0`.

- **New for agents that use the plugin:** everything the releases since `v0.1.0` brought, among it STEP import and export,
  exports written to files, revolves, lofts, sweeps, coils and threads, parameters, assemblies, Compare Bodies, Shell, Box,
  Cylinder, Sphere and Torus, and a full description of every command.
- **It works in your open NuoCAD** when you turned on "Let a local agent work in this tab (MCP)" there: the agent changes
  the design you have open instead of one of its own.
- **`PRIVACY.md` and the README say what the server does now:** which settings files of `nuocad-bridge` or the desktop app
  it reads to find an open NuoCAD, and that a design records the full path of a STEP file the agent imports, unless it
  imports with `link: false`. They also say that an agent you allow the mouse and keyboard in the open app can save the
  design there.
- **The skills:** `verify-design` said an export cannot be written to disk, and `design-part` that the server always starts
  with an empty design. Both are corrected.
- **The first start** installs about 180 MB instead of 90: the package also names the user interface's libraries, which
  the server does not load. `TODOS.md` has the way out.
- **Node 20 stays supported:** the lockfile is written under Node 20, and its test refuses a package that asks for a newer
  one.
- **Fixed in `nuocad-mcp`:** when `nuocad-bridge` crashed and another program took its port, the server sent that program
  the bridge's access token while it looked for an open NuoCAD. It asks the port first now whether NuoCAD is there. The
  `v0.10.0` that the plugin installs does not have this yet: the plugin gets it when it moves to the next release, and
  `PRIVACY.md` says so until then.

### A live 3D view of the design in the chat (2026-12-23)

An agent can show the design as a 3D view inside the conversation, in clients that show MCP Apps (Claude, VS Code, T3 Code
and others). This is no port iteration, so it names no solidcraft commit.

- **`show_design`:** the design in 3D below the agent's call. Turn, pan and zoom it, take a standard view, show or hide
  bodies, or open it full screen where the client offers that. It follows every change within about a second, needs no
  network, and works with `nuocad-mcp`, `nuocad-bridge` and the desktop app.
- **The agent points:** what `view.highlight` lights shows in this view, with the agent's note. With no NuoCAD open it
  was refused before.
- **You point:** click a face, an edge, a corner, a sketch curve or (⌥) a body, and the agent knows which one you mean
  in your next message, by a reference its commands take (or that none can name it yet), and at which place when the
  body's component stands in several. The pick stays on its face when the design changes, on every piece when a cut
  splits it and on the one face again when that is undone. It goes when another design is opened, and when an earlier
  step is edited or deleted so that nothing says which piece of a face, or which of two joined bodies, it was. While the
  open app plays a replay, picking is off. Your selection in the app is left alone.
- **Highlights stay on their face, edge or corner** while its body is chamfered, joined, cut or undone, in this view and
  in the app. Before, a lit face went dark with the next change of its body. A face that a later step split stays lit in
  every piece. `view.fit` takes such older references too. A body or a construction plane lit by its name stays lit when
  it is renamed, and the highlight never moves to another that takes the name.
- **Not saved:** the view says when the design has changes no file holds (an export's record too), and that they are
  lost if the agent's session started anew without them. `nuocad-mcp` now tells agents to save each finished piece of
  work; nothing is saved by itself.
- **Very large designs:** the view leaves out the bodies and sketches a client would not take, the largest first, and
  names them; the agent is told too.
- **Clients without MCP Apps** get everything as before, and a few lines of text from `show_design`. nuocad.com offers
  the view only through a `nuocad-bridge` that has it, from this release on.
- **Fixed:** `view.highlight` right after a change could refuse what the change had just made, as the open tab did not
  show it yet; it waits for it now, as `view.fit` does, and asks the agent to call again if the tab takes longer. During
  a replay it says so, instead of calling a face of the design missing.
- **Fixed:** a pick on a pipe's bore, or on the island in a round groove, named the outer wall or the ring round it, as
  they have one centre. The app's own picks and `selection.get` name the face itself now too.
- **Fixed:** the corners that a chamfer, a fillet or an import made had no reference, so neither the app nor an agent
  could project them onto a sketch or raise an extrude to them by a click; now they have one.
- **Fixed:** with no tab linked, `nuocad-bridge` listed the tools of the last tab it saw, and so none that a newer
  release added; it adds them now.
- **For embedding apps:** a snapshot carries `design`, which tells one open document from the next, in another runtime
  too (`Snapshot`), and its bodies always have a `maker` (`BodyView`); tools and resources of `nuocad/mcp` take MCP's
  `_meta`; `viewerResource()` in `nuocad/mcp/server` is the view's page.

## v0.10.0 (2026-12-24): Box, Cylinder, Sphere and Torus

- **Basic solids:** a block, a pin, a ball or a ring in one step, without a sketch, by an agent and in SOLID › CREATE. Each
  is a body of its own, or joins, cuts or intersects others, and stands on the face you click.
- **An edit in a dialog changes the body you see under that name,** also after bodies swapped their names; an agent can ask
  for the same (`current_names`).
- **A requirement stays on the face it was given** when another cut splits that face or the design changes, or asks for it
  again.
- **Cuts and joins are checked:** where the geometry kernel is found to answer a wrong solid, the step is refused with the
  reason.
- **Known limits:** the check does not find every wrong solid: in random tests of basic solids 2 to 3 in 100 cuts and joins
  still gave a wrong one or were refused. The faces of a body that a cut splits are numbered by their position, so a large
  edit can swap the names a thread, an extrude to a face or a fillet goes by. `TODOS.md` has the list.

Everything between this heading and `v0.9.0` is in this release.

### Basic solids: Box, Cylinder, Sphere and Torus (2026-12-23)

A block, a pin, a ball or a ring in one step, without a sketch. Ported from solidcraft
`b01cd9515700fedc2f2bc2051b472dc93859d65e` (`features.rs` box, cylinder, sphere and torus, `eval.rs`, `lineage.rs`,
`dialogs.rs`).

- **Four commands** (`solid.box`, `solid.cylinder`, `solid.sphere`, `solid.torus`, SOLID › CREATE): a box by its corner or
  its centre, a cylinder from a base point along X, Y, Z or any direction, a sphere and a torus about their centre.
  Cylinders and spheres take a radius or a diameter. Each is a body of its own, or it joins, cuts or intersects others as
  an extrude does. Every size and coordinate takes an expression.
- **Their faces have lasting names:** `+x`, `-x`, `+y`, `-y`, `+z`, `-z` on a box, `side`, `bottom` and `top` on a cylinder,
  `side` on a sphere and a torus. A fillet, a chamfer, a hole or a sketch on them stays when the size or the place
  changes. The pieces of a face that a cut has split are still numbered by their position, as on every other body, so an
  edit that moves them past each other can swap their names (`TODOS.md`).
- **The dialogs** place a solid on a face picked in the view: a box stands on it and a cylinder rises from it, also when
  its size changes afterwards, through a parameter typed as the size (`h = 20`) as well (upstream places such a box by the
  value). On a sloped face a box is centred on the point picked, as upstream. A corner fills X, Y and Z.
- **Paste New** brings a box or a torus that cuts another component along, turned as the copy stands.
- **Refused where upstream picks one:** a radius and a diameter together, a corner and a centre together.
- **Not ported yet,** each refused by name: a cylinder that follows the edges of the face it stands on (`references`),
  keeping what a cut removes, a new component in the same step. Cone and Wedge are still to come. `TODOS.md` has the list.
- **Fixed, for every command that names bodies:** an edit that picks a body whose name the step's old body had before
  changes the body picked. Cut A, rename A to C and B to A, then pick the new A as the target: the cut stayed on C and
  the edit reported success. The dialogs now say that their names are the current ones (`current_names` of `amend`). An
  agent can say so too; without it a recorded name keeps its body, as before, and the reply warns when another body has
  that name now. Requirements read their bodies the same way, and an open dialog follows its bodies when an agent renames
  them.
- **Changed, Shell follows the same rule:** since v0.9.0 an agent's edit of a shell that sent its recorded `body` moved the
  shell to another body when that one had taken the name. It now keeps its body and says so, and `current_names` picks
  the other. The dialog works as before.
- **Compare Bodies names more faces:** a face that shares its centre and its direction with another, such as the ring round
  a groove and the island in it, had no name in the result, only its index. Both are named now.
- **Fixed, a preview of definitions that read one another:** `len = 10` in one field and `wide = len / 2` in the next was
  refused by the preview, so a dialog could not be confirmed, though the command took it.
- **Fixed, OK could land another change than the preview showed** when another component, or another placement of one, was
  made active while a dialog was open: a cut shown on one component's body went to another's. The preview is now made
  again first, in every dialog.
- **Fixed, a dialog stayed open when an agent opened another design** in the same app, and its OK could change the new
  design on the strength of a preview of the old one. The dialog now closes, and a change meant for the design before is
  refused.
- **Fixed, a ring cut open and joined whole again** could not be seen or printed, and the next cut could make it disappear
  without a word. It is now the same as a new ring.
- **Fixed, Save could overwrite a design's file with another design:** when an agent that shares the app's design opened
  another one, the app kept the file of the design it had shown, and the next Save wrote the agent's design over it, this
  sitting's session included. The app now lets go of the file, and Save asks where the design goes. What was under way
  (a drag, a sketch tool, a menu, a value being typed, a file being picked or read for an insert) ends with its design
  too, instead of changing the other one, and a command that finishes the open sketch first no longer opens its dialog on
  the other design.
- **Fixed, a parameter defined in a direction or a count** (`slope = 1` in a cylinder's axis) became a length in mm, which
  the field then refused.
- **Fixed, an edit in the dialog of a step moved to another component** was refused when the step names its operation,
  `new`, itself.
- **Fixed, a large body no longer blocks the app:** a sphere of 2 m took over 100 s to draw, also as `2 m` on the way to
  `2 mm` being typed. A body larger than 200 mm is drawn as finely as its size needs, to 1/20,000 of it.
- **Fixed, a click on the bore of a tube named its outside,** as the two walls have the same centre: a thread picked for the
  bore was cut on the outside.
- **Fixed, a gap measured from the wrong face or from a part of it:** a ring and a flat disc level inside it share their
  centre, and a requirement that named the ring measured from the disc; one that named a face a slot had cut in two measured
  from one piece. Either could pass where the gap was too small. It is now measured from all that is left of the face named.
- **Fixed, a requirement could pass on another face than the one picked:** two faces of one name straight above one another
  (a cylinder's wall that a cut has split) can trade names when a size or a lean changes, and a clearance asked of the
  upper one was then measured from the lower. A requirement now records which of them was picked, by how it lies among them
  and by the faces beside it, and stays on it, also when the body is turned, copied or mirrored and when a linked STEP
  file in the design is updated. Where an edit changes that, as when another cut splits the face or a hole moves from the
  strip picked to its fellow, it is a conflict that asks for the face again. So is a turn of more than 25° before the
  cut where nothing but the way the faces lie tells them apart, as with the halves of a ball with a groove round its
  middle. For a requirement saved by 0.9.0 or before, the face is found in the design as it stood when it was picked.
- **Fixed, a cut or a join could leave a wrong solid without a word:** once in about 1,600 cuts and joins of a
  cylinder by halves and quarters the kernel put material back, left the body whole or took all of it. Such a result is now
  refused with the reason and a way round it. A design saved with one shows the step as failed.
- **Fixed, a join could change a ring that it only read:** now and then the kernel altered the ring itself, and a later cut
  of it, after an undo or a refused join, answered a wrong solid that a new ring did not.
- **Fixed, an update of a linked STEP file** failed when the file had a cone or a torus in it, as a chamfered or rounded rim
  has.
- **Fixed, a damaged file** whose cut records more or fewer bodies than it names, or no list of them, opened and cut
  without a word, also where the cut names none and so means every body. The step now fails and says so.
- **Fixed, a saved design that did not open again:** renaming a parameter to a much longer name could make an expression
  longer than a design file may hold, and Paste New could give a copy a name too long for it, or a cut that names one body
  twice. Every change is now held to what a file can hold before it lands: the rename is refused with the reason, and
  copies and mirror images get names that fit.
- **Fixed, Paste New gave a copy the name of a used-up body:** a body that a combine used up or a step removed keeps its
  name, but the copy of it got the same one. Bringing the original back then left two bodies of one name. The copy is
  now called `B (2)`, as beside any other body.
  A used-up body of a mirrored component keeps its name in the same way.
- **Fixed, a mirrored component could lack a body** when two long names differ only by a space in front and by their ends,
  and the command reported success. Each image now gets a name of its own, and a mirror that can't make one of its bodies
  is refused with the reason.
- **Fixed, a body named `null`** kept any other body from becoming a cut in its dialog.
- **BenchCAD:** the battery holder and the table are built a second time from basic solids and measure the same against
  BenchCAD's files, before and after their edits.
- **A demo**, Basic solids: a drawer knob.

## v0.9.0 (2026-12-24): Shell, a body hollowed out

- **Shell:** a body becomes a box, tray, cover or enclosure with walls of a given thickness, open at the faces you pick, by
  an agent and in the Shell dialog. The faces it makes can be used by later steps, and follow when the design changes.
- **Walls that cannot be built are refused** with the reason.
- **Fixed:** a sketch, a plane or an offset on a narrow ring-shaped face, such as a rim, finds that face.
- **Known limits:** a plate with holes and round bosses closer together than two walls can crash the geometry kernel;
  nothing can be built then until NuoCAD restarts. Some parts turned by less than a full turn take a minute or longer.

Everything between this heading and `v0.8.0` is in this release.

### Shells, ported from b01cd951 (2026-12-23)

A body hollowed out, with walls of a given thickness and the faces you pick left open: boxes, trays, covers and
enclosures. Ported from solidcraft `b01cd9515700fedc2f2bc2051b472dc93859d65e` (`features.rs` shell, `eval.rs`, `dialogs.rs`), and
checked against the six shell parts upstream's own tests measure.

- **Shell** (`solid.shell`, SOLID › MODIFY › Shell, and a face's right-click menu): the walls grow into the body, out of it,
  or half to each side. Without a face picked the body becomes a closed hollow one; a body is picked in the browser.
  `tangent_chain` also opens the faces a picked one runs smoothly into. The thickness may be an expression.
- **Later steps can use what it makes.** Every outer face keeps its name, the inner side of a wall is named after its outer
  face (`<step>:inner(<face>)`), and the rim keeps the name of the face that was opened. Holes, sketches and fillets on
  them follow when the thickness or the body underneath changes.
- **Walls that cannot be built are refused, with the reason.** OCCT often returns a wrong or broken solid here and reports
  success, so each result is checked against the body it came from: closed and valid, every kept face still there, the
  walls as thick as asked. Refused among others: walls thicker than a round's radius where the round cannot shrink, or
  than a narrow part; the pointed bottom of a drilled hole; blind holes so close together that the walls round them meet; a waisted part turned by
  less than a full turn, where the kernel would never come back; a wall drawn as a spline through points (one with control points works).
  `TODOS.md` has the list.
- **Fixed with it:** a narrow ring-shaped face, such as a rim, could not be used by a later step, or stood for the face in
  its middle: a sketch, a plane or an offset on it now finds it.
- **BenchCAD:** three enclosures and a sheet metal tray are built, edited and held to the reference in the core set.

## v0.8.0 (2026-12-24): every command described to agents

- **For agents:** `describe_command` answers in full for every command: a sentence, each parameter's type, unit, range and
  default, which ones go together, and what is refused. 157 commands came back as a bare list of parameter names before.
- **Wrong values are refused** where some calls ignored or misread them, for example a misspelled `type` of a sketch
  dimension. The message names the parameter. Saved designs open as they were.
- **Fixed:** changing a sketch dimension keeps the point on its side, and moving only its text no longer changes the
  drawing.
- **Fixed:** renaming a parameter can no longer leave a design that does not open again.

Everything between this heading and `v0.7.1` is in this release.

### Every command described in full to agents (2026-12-23)

`describe_command` gave 157 of the commands, `solid.chamfer` and `solid.extrude` among them, as a list of param names
without a sentence, types or units. Every command is described in full now. This is no port iteration, so it names no
solidcraft commit.

- **What an agent reads:** a sentence on what the command does; each param's type, unit, range and default; which params
  are required and which go together (a chamfer's `distance2` or `angle`, not both); the forms a reference may take; and
  the variants the command takes and refuses. The result is described for 54 of the 157; for the others `result` stays
  null. `list_commands` shows the sentence and marks optional params.
- **One source:** the catalogue overlay (`docs/cad-catalogue.overlay.json`) holds it, `scripts/gen-catalogue.ts` writes
  `src/runtime/generated/command-docs.json` from it, and the doc checks fail while that is stale or a command has no
  sentence or schema.
- **`registered: false`** now says only that the command is still implemented by hand, so its schema describes the call
  and other code checks it. It no longer means that types are missing.
- **Tests** send every such command calls its description excludes and expect a refusal. They found ten commands that
  took some of them; the next point is what became of those.
- **Wrong values refused:** these calls landed and left the value out, or read it as another one. Now they are refused
  with the param's name. Designs saved with such a value still open as they were: only calls and amends are checked.
  - `parameters.add`, `.change`, `.favorite`, `.move` and `.group.create`: an optional param of another type, such as
    `delete: true` beside an expression, which deleted nothing. The words are upstream's strict check's. Null leaves a
    param out, so `parameters.favorite` with `favorite: null` marks the parameter, where it unmarked it.
  - `parameters.change`: a `unit` without `expression` or `value`. Beside a comment, a favourite or a new name the call
    landed and the unit stayed as it was. This departs from upstream, which skips the unit there. So a rename no longer
    records the parameter's unit, and its step can be sent again as it is recorded. Beside `delete` and `changes`, which
    read no other param, such a unit is refused too, and so are an empty `name` or `delete` and a text past its limit.
  - `parameters.import`: `path` beside `text`.
  - `sketch.dimension`: a `type` or `orientation` that is no known word. `type: "raduis"` on a circle set its diameter.
    This departs from upstream, which NuoCAD followed here since 2026-11-22. An expression for an angle is read in
    degrees with `type: "Angle"` as with `angle`; `45 deg` was refused there as no length.
    The log now records both words in lower case; a design saved with another case opens as it was.
  - `sketch.insert_svg` and `sketch.insert_dxf`: with a sketch open, a `plane` or `name` that could be neither. A good
    one is still left unused there, as upstream does.
  - `component.metadata.set` was right and its description wrong: a number, true or false in `properties` is kept as text.
    So were its limit of 4096 characters a property, the description of `document.metadata.set`, which left out the list
    `also_export` takes, and those of the parameters commands, which allowed no name past 64 characters. Only a new name
    is held to that, without the blanks around it; one that a renamed namespace made longer takes a new value again. The
    limit counts bytes (an ä takes two), as a comment's 4096 does, and the descriptions say so.
    `all_bodies_touched` of `solid.extrude` said it narrows a cut or an intersect to the bodies they touch, but it only
    widens a join. `solid.move` takes expressions of 4096 bytes, as every command does, where its description said 2000
    characters. `solid.extrude`, `surface.patch` and a network of `surface.boundary` take a sketch by its step id only.
- **Fixed on the way:** these gave a wrong design without an error.
  - An amend of a distance that can be turned over keeps the point on the side it stands on now, whatever it measures from
    then on: only a negative value turns it over, as upstream's value edits do. The value's sign was read against the
    first drawing before, so the text moved a little, a distance that is zero for now, a formula, `type: "Auto"`, an
    entity named otherwise or a later step that had turned the line round could put the point on the wrong side.
    A distance made much smaller could go past zero to the other side too, and one taken to zero by a formula or a value
    lost its side; the point starts at its new size on its side now, and a free line goes along with its middle. An amend
    is refused only where the solver finds no place for the point on that side from there either; the point went to the
    other side without a word.
  - An amend that names nothing else to measure leaves what a dimension with a value measures, and moves nothing but by its
    value: moving the text of a dimension that had scaled the drawing scaled it again, the text of an angle opened to 120
    degrees turned it to 60, and the text of a distance between two lines that no step held parallel any more made its
    15 mm an angle of 15 degrees. With type `auto` the text's place still says which way two points are measured, by
    where they stand now too, not only by where they were drawn.
  - A dimension that fails since an earlier step joined its point to another is mended by an amend: by a new value alone,
    or by anything else on the side its step records.
  - The middle of a line turned over opens there again: the saved design opened with it on its old side. It is measured from
    where its line is, also once an earlier step has moved the line, and keeps its id when an amend names the two lines in
    the other order, so a later step does not go to the other line. A new straight distance, or one to a line, can still
    leave a point that its shape holds, such as that middle or a rectangle's corner, on its old side, as upstream's can;
    the description of `value` says so.
  - A straight distance turned over can be amended to zero, which was refused. With `if_redundant: "driven"` it became a
    reference there; it drives now.
  - A dimension of a design saved before that was turned over, or measures to a line's middle, opens as it was, and goes on
    by the rules of then until an amend makes it measure something else or takes its value away.
  - An angle keeps the sign of its expression: a line dimensioned with `-45 deg`, or with a parameter that is negative,
    stood at 45, while the number -45 was right. A design saved with one opens as it was, until its value is typed again or
    the dimension is made to measure something else.
  - An amend that leaves a value of another kind behind, such as `type: "auto"` on an angle of `45 deg`, is refused. It
    landed as a step that failed.
  - `parameters.rename` and the other renames are refused when the new name makes a step's expression longer than 4096
    bytes. They landed, and the saved design did not open again. One that fits is no longer refused because another
    parameter's expression reads the renamed one many times.
  - The preview of an amend that types a definition such as `w = 10` into a dimension turned over was refused, though the
    amend itself lands.

## v0.7.1 (2026-12-24): a join no longer deletes parts placed elsewhere

- **Fixed:** joining bodies no longer deletes a part that stands in the design more than once from all of its places. Such
  a join is refused, and the message names the part.
- **Saved designs** with such a join still open: that step shows an error and the deleted parts are back. Leave the part out
  of the join's target bodies to repair it.

Everything between this heading and `v0.7.0` is in this release.

### A join no longer removes a part from all its places (2026-12-24)

A component can stand in a design several times. A join that used up one of its bodies took the body out of every place
without a word: a block extruded to join a plate to the first of two pins removed both pins. Such a join is now refused.
This is no port iteration; it differs from solidcraft, which refuses this in Combine alone (`eval.rs`, at `b01cd951`).

- **Every command that joins** refuses it: Extrude, Revolve, Loft, Sweep, Pipe, Coil, Thicken and Emboss. The reason
  names the body: "`Pin` is placed more than once, and this join would remove all of its placements: name the target
  bodies without it, or make a new body". The dialogs show it in the preview.
- **Also for a component inside another:** a pin placed once in a frame that is placed twice shows twice too. Combine
  missed this case and now refuses it as well.
- **Also for a later change:** an edit, a parameter or a move that would make an earlier join or Combine use up a body
  whose component has been placed again since is refused, and nothing changes. So is one that would join the body to a
  target placed less often than the one it is part of. A join that had used the body up already
  builds again once a wrong value that broke it, or a step before it, is put back.
- **Saved designs:** a design that already holds such a join opens with that step failed and the reason beside it. The parts
  it removed are back in every place, and steps built on the joined body wait until the join's target bodies are changed.
- **Still allowed:** a join within one component, or within a frame that holds both bodies, however often it is placed;
  and placing a component again after a join has used up its body.

## v0.7.0 (2026-12-24): fillets keep the holes they run over

- **Fixed:** a fillet no longer loses a hole or pocket that its round runs over. The hole stays, open on the round.
- **Fixed:** a fillet that would lose a boss or another part of the body now fails and names the edge, where it could say ok
  before. A saved design with such a fillet still opens and shows the error at that step.

Everything between this heading and `v0.6.0` is in this release.

### Fillets over holes and bosses (2026-12-23)

A fillet no longer loses a hole its round runs over, and no longer lands a wrong shape as if it were right. This is no port
iteration; it was checked against solidcraft at `b01cd9515700fedc2f2bc2051b472dc93859d65e`, where the last one stands.

- **Fixed: a round over a hole keeps the hole** (`solid.fillet`), open on the round, whether it is blind, through, stepped,
  threaded or a pocket. Before, a blind hole vanished and a through hole left a body without a volume, while the step said
  ok. A hole, notch or slot that lies wholly in the material the round takes away still goes with it.
- **A fillet that does not fit now fails and says why**, naming the edge: a round that would swallow a boss standing beside
  it, run on into one at the body's corner, cover a hole beside an inside edge, fill what should stay of a notch open at
  the body's side, break into a hollow behind the wall, or run into another round.
- **Your saved designs:** they open as before. A fillet over a hole gets its hole back, so the body's volume changes. A
  fillet that had been wrong all along may now show an error; steps that use its faces or edges wait until it is repaired,
  the others still build. To repair it, make the radius smaller, or remove the hole or boss and make it
  again after the fillet. Fillets that were right keep their shape and their names.
- **Time:** a few thousandths of a second more on an ordinary fillet. A round over a hole takes about three times as
  long as before (0.35 s instead of 0.11 s on a plate with 60 holes), one that takes a notch whole on a free-form rim
  up to 3 s longer, one that cuts into ball-shaped bumps about 0.1 s for each, one that cuts into a free-form bore up to
  2 s, and one that only touches the wall of such a bore about 0.3 s. One that is refused is tried
  again on fewer edges to find the one at fault. That takes up to about 2 s on most parts, 4 s for the rims of 100 holes
  picked at once and most of a minute for 400.

## v0.6.0 (2026-12-24): Compare Bodies

- **Inspect:** what is different between two bodies where they stand: the volume, area and centre of mass, how far apart
  their surfaces are, and each place where only one of them has material, by an agent and in the Compare Bodies dialog.
- **Fixed:** warning headings in the Interference dialog stand out again.

Everything between this heading and `v0.5.0` is in this release.

### Compare Bodies, ported from b01cd951 (2026-12-22)

How far one body is from another where the two stand, such as a changed part from its original, or a remodelled one from
a supplier's STEP file imported beside it. Ported from solidcraft `b01cd9515700fedc2f2bc2051b472dc93859d65e`
(`crates/engine/src/cmd/compare.rs`, `crates/geom/src/compare.rs`), and checked against pairs of BenchCAD parts whose
volumes are known.

- **`inspect.compare`** gives the difference in volume, area and centre of mass, the largest and mean distance between the
  surfaces, and each place where only one body has material, with its volume, centre and faces. It changes nothing and
  aligns nothing: `solid.move` lines the bodies up first.
- **Compare Bodies** (SOLID › INSPECT › Compare Bodies): pick two bodies and a tolerance. The view shows material only the
  first body has in red and material only the second has in green; a click on a place in the list shows it alone.
- **Where a number is approximate, the reply says so.** The places are found on the bodies' meshes. Their volumes are
  exact, from the kernel's cuts, only where a cut agrees with the meshes; the kernel sometimes answers a cut wrongly.
  Otherwise, and for mesh bodies and bodies of more than 300 faces together, the volume is estimated on the meshes.
- **Not taken:** `color`, which paints the faces that differ, is refused by name (`TODOS.md`). `max_points` is
  400,000 unless given and at most 2 million (upstream: 8 and 50 million), as the work runs on one thread; for the
  same reason bodies of hundreds of thin layers one behind another can be refused. `a` and `b` in the reply hold what
  `inspect.measure` gives, so some of upstream's fields (`vertices`, `face_types`, `kernel`, `measured_by`, `notes`) are
  missing, as are `colored_faces` and `param_warnings`.
- **Fixed:** the Interference dialog's headings "Too close" and "could not be checked" now stand out as warnings; their
  style was written for another class name.

## v0.5.0 (2026-12-24): a faster start, and large sketches stay fast

- **Start:** on a first visit a sketch can be drawn after about one second instead of four: the app no longer waits for
  OpenCascade, the 23 MB library that builds solids, and a line in the viewport says while it still loads.
- **Speed:** drawing and changing dimensions in a large sketch, dragging its points, picking, and finding the nearest
  parts.
- **Fixed:** a long timeline widened the whole window, and what is fully determined could show wrong beside free parts of
  the same sketch.

Everything between this heading and `v0.4.0` is in this release.

### Faster start, sketching and distances (2026-12-22)

This is no port iteration, so it names no solidcraft commit. Every design solves, builds and measures as before: the
recorded sessions, the demos and the oracle values are unchanged, with the one correction named below. Times are medians
on an Apple M5 Pro, before and after measured the same way (`scripts/bench.ts`, `scripts/bench-startup.ts`, both new).

| What | Before | After |
|---|---|---|
| First visit at 20 Mbit/s: first paint | 644 ms | 76 ms |
| First visit at 20 Mbit/s: a sketch can be drawn | 4,383 ms | 965 ms |
| First visit at 20 Mbit/s: a solid can be built | 4,383 ms | 4,214 ms |
| Opened again from the cache: first paint, ready | 144 ms, 222 ms | 72 ms, 151 ms |
| Draw the last of 36 rectangles in a sketch | 419 ms | 7 ms |
| Change a dimension in it | 380 ms | 7 ms |
| Drag a point in a sketch of 280 curves: mouse move to redraw | 52 ms | 17 ms |
| Each of 36 parts' 3 nearest (`inspect.clearance`) | 2,665 ms | 1.4 ms |
| Open the sweeping-and-lofting demo | 3,465 ms | 247 ms |
| What is under the pointer, 25 pegs | 0.38 ms | 0.03 ms |

- **The app starts before OpenCascade is there** (`src/runtime/answer.ts`, `lateKernel.ts`): its 23 MB load beside the
  app, and the runtime says ready as soon as the sketch solver is. Sketches, parameters, origin and construction planes
  work at once; what needs a solid waits, in order, and a line in the viewport says so. A download that breaks off is
  asked for once more. A kernel that does not load is reported as before, and a sketch drawn meanwhile is kept. App code
  that does not load is reported too.
- **The first paint waits for no file** (`src/ui/index.html`, `src/ui/boot.ts`, `vite.config.ts`): the window's frame is
  drawn from the page itself, in the chosen appearance; a tiny script starts the runtime's worker, and the app's code
  loads beside it.
- **nuocad.com's OpenCascade file comes compressed** (`scripts/build-release.sh`, `scripts/lib/brotli.ts`): the release
  holds it as Brotli at the highest level too, 4.8 MB where the host's own compression makes 7.3 MB. Once the host sends
  it (ungerik/website), a solid can be built a second earlier than in the table above.
- **A solve costs what the edit touches** (`src/sketch/planegcs.ts`, `src/sketch/groups.ts`): in a sketch of 64 points or
  more, the connected parts that already stand solved go to planegcs as constants. The answer was the same to the last
  bit on 2,207 recorded sketches of several parts. It can differ where planegcs finds a conflict only over the whole
  sketch: 2 of 738 solves of random large sketches did, one of them solving what the whole had refused. A sketch of 225
  separate rectangles now solves; planegcs ran out of memory at about 140.
- **Correction: what is fully determined** is read per connected part, as upstream reads it. Read over the whole sketch,
  a finished part (a rounded corner between two lines on the axes) could show as free when several free parts lay beside
  it.
- **Replay** (`src/ops/replay.ts`): sketch models are shared and copied only before a write, and each is hashed once. The
  hash and the text it is made from (`src/util/sha256.ts`, `src/util/json.ts`) are written for speed.
- **Distances** (`inspect.clearance` with `nearest`): the other bodies are measured in the order of how close their boxes
  come, up to the first whose box is too far to matter; before, every pair was measured.
- **Volume of a loft with a cut wall** (`src/kernel/replicad.ts` `volumeProperties`): only the trimmed walls need the slow
  integration.
- **Pointer and picture** (`src/ui/viewport/pickMesh.ts`, `src/sketch/geom.ts`, `scene.tsx`): picking looks only at the
  triangles and edges near the pointer; a sketch is put on screen once per camera; a body is drawn again only when it
  changes.
- **Fixed: a long timeline widened the whole window.** Past some forty steps the app grew as wide as its timeline, and the
  model was drawn far off the middle, or outside the window.
- **For embedding apps** ([docs/library.md](docs/library.md)): `RuntimeClient.kernel` settles once OpenCascade loaded, and
  `kernelLoading` says whether it still does. A worker may be created long before NuoCAD is mounted on it.
- **Tests:** `tests/late-kernel.test.ts`, `connected-groups.test.ts`, `ui-picking.test.ts`, `json.test.ts`; the nearest
  list against every pair, a loft with a hole against Gauss–Kronrod, a browser test of a 60-step timeline, and the built
  app starting in Chrome over a server that fails as a network or a host does (`tests/browser-start.test.ts`).

## v0.4.0 (2026-12-23): a twist along a sweep

- **Modeling:** a sweep's profile can turn about the path on the way, for twisted bars, drill flutes and twisted rings, by an
  agent and in the Sweep dialog.
- **Fixed:** a join, cut or intersect with a twisted or helical body could lose part of a body without an error, screw
  threads and coils included. Such a result is now refused, with what to change.

Everything between this heading and `v0.3.0` is in this release.

### A twist along a sweep, ported from b01cd951 (2026-12-23)

A sweep's profile can turn about the path on the way: twisted bars, drill flutes, twisted rings. Ported from solidcraft
`b01cd9515700fedc2f2bc2051b472dc93859d65e` (`sweep_path.rs`, `smlib_sweeps.rs`, `features.rs` sweep_options).

- **`twist` on `solid.sweep`, and Twist in the Sweep dialog:** an angle or an expression over the design's parameters, at
  most four turns (1440 deg) either way. The profile turns evenly over the path's length, right-handed about the way the
  path runs: counter-clockwise seen from above for a path going up. It works along lines, arcs, circles and 3D curves and
  with every orientation. Round a closed path the profile has to come back onto itself.
- **Faces keep their names** when a twist is put on, changed or taken off, so sketches and features on them stay, also
  where several profiles turn round each other. One case differs: a flat side that runs over several path curves as one face
  becomes one face for each with a twist.
- **Exact walls:** the walls are B-splines of the motion itself, within 1e-6 mm, as a coil's are. A twisted sweep is
  accepted only if it is closed and valid and has the volume its section sweeps.
- **Refused, with the reason:** a path with corners (unless the profile is kept as drawn), a sweep that would cross itself,
  and more than 800 walls times turns, or 400 when the sweep has holes or several profiles or joins, cuts or intersects a
  body. The kernel needs about 45 ms for each and cannot be stopped.
- **Fixed: a join, cut or intersect with a twisted or helical body is checked against its operands.** Two bars twisted
  about one axis in opposite hands, or a bar and the same bar twisted by a fraction of a degree, gave an empty intersection
  or an uncut body without any error. Such a result is now refused if it is off by more than about 0.1% of a body (a few percent
  for one a thousand times as long as it is thick, or only some hundredths of a millimetre thick). A body thinner than about
  0.006 mm is refused there. For a knurl, make one of the two bodies about 1% larger or move it a little sideways: then the
  result is right. Bars of the same size twisted hard against each other are refused at once: the kernel could hang on them.
  The check takes up to a few seconds, for a screw thread too.
- **Straight and round edges at the ends of twisted sweeps and coils can be projected into a sketch.** They were splines to
  the kernel, and a linked projection refused them.
- **Not ported yet:** a twist round the corners of a path, and `surface.sweep`'s twist. `TODOS.md` has the list.

### CI without the Node.js 20 warnings (2026-12-22)

The GitHub workflows no longer use actions that run on the deprecated Node.js 20. This is no port iteration, so it names no
solidcraft commit.

- **Actions:** `checkout` 7.0.1, `setup-node` 7.2.0, `upload-artifact` 7.0.2 and `download-artifact` 8.0.2, which run on
  Node.js 24, pinned by commit as before.
- **The release workflow's warning** that the macOS app is signed ad hoc comes only on a version tag. A manual run never
  gets the signing secrets, so it warned whether or not the repository had them.

## v0.3.0 (2026-12-22): coils and screw threads

- **Modeling:** springs, worms and helical grooves, of a wire or of a shape drawn in a sketch, and screw threads on shafts
  and in holes, shown as a note on the part or really cut.
- **Fixed:** cuts by a tool wholly inside some bodies were refused or skipped, and some features kept their old result
  when another component moved.

Everything between this heading and `v0.2.0` is in this release.

### Coils and screw threads, ported from b01cd951 (2026-12-22)

Springs, worms and real screw threads. Ported from solidcraft `b01cd9515700fedc2f2bc2051b472dc93859d65e` (`features_more.rs`
coil, `features.rs` thread, `eval.rs`, `eval_thread.rs`), and checked against the volumes upstream's own kernel cases record.

- **Coil** (`solid.coil`, SOLID › CREATE › Coil): a round, square or triangular wire wound about an axis, sized by two of
  revolutions, height and pitch, left- or right-handed, with ends cut along the axis or square to the wire. It is a body
  of its own, or it joins, cuts or intersects others. A cut makes a worm's or a leadscrew's groove.
- **A shape drawn in a sketch can be the wire** (`sketch`, `profiles`; Profile in the Coil dialog): its one closed profile
  is wound from where it is drawn, and the coil follows the sketch when it changes. BenchCAD's worm screws, a trapezoid
  wound round a shaft, build this way.
- **Thread** (`solid.thread`, SOLID › CREATE › Thread) on the round wall of a shaft or a hole: ISO metric coarse and fine,
  UNC, UNF, G and Rp, right- or left-handed, with up to 8 starts, over the whole wall or a length from one end. Without a
  size it takes the one that fits the wall. A thread is cosmetic by default (recorded with the body, its shape
  unchanged); `modeled: true` cuts the groove, and first brings a wall of another diameter to the thread's size.
- **Hole** takes `modeled: true` with a `thread`: the hole is drilled at the thread's minor diameter and its groove cut.
- **Limits:** a boolean on a helix takes 50 to 80 ms a turn and cannot be stopped, so a coil has at most 200 turns, 100
  when it joins, cuts or intersects a body, and a modelled thread at most 100 (200 for all the holes of one step). A
  modelled thread's turns count once a start, as its time does: 25 turns with 4 starts. More is refused with the reason.
- **Not ported yet**, each refused by name: an axis taken from an edge or a face;
  several faces a thread, a thread up to a face, runouts, chamfered tips, a groove each way, buttress and taper threads,
  a tolerance class on a modelled thread. `TODOS.md` has the list.
- **In the kernel:** the helical walls are B-splines of the screw motion itself, since OCCT's own sweep along a helix is
  some µm off and its booleans fail on it. Volume and area of such walls are integrated adaptively.
- **Fixed:** a tool wholly inside a body that an earlier boolean had left as a compound counted as not touching it, so a
  cut there was refused or skipped.
- **Fixed:** a revolve, loft, pipe or sweep that cuts, joins or intersects a body of another component is built again when
  that component moves. It kept its old result until the design was opened again.
- **BenchCAD:** two torsion springs and two worm screws are built, edited and held to the reference (the optional set,
  `--bench`).

## v0.2.0 (2026-12-22): desktop apps, STEP files, surfaces and assemblies

The first release with NuoCAD as a desktop app for macOS, Windows and Linux. The apps are not signed with a developer
certificate, so macOS and Windows may warn before opening them. The macOS app says when there is a new version, but does not
install it.

- **Files:** STEP import and export, linked STEP files, mesh import, and exports written straight to files.
- **Modeling:** chamfers, moved, copied and mirrored bodies, construction planes, revolves, lofts, sweeps and pipes, 3D
  sketch curves, surface tools, appearances, and parameters with expressions.
- **Assemblies:** occurrences, references across components, and the bill of materials.
- **Agents:** a plugin for Claude Code, Codex and Antigravity (it installs `v0.1.0` until it is moved to this release), and
  an MCP tutorial inside the app.

Everything between this heading and `v0.1.0` is in this release; its tag is on the last commit of #103.

### The version in a `VERSION` file (2026-12-22)

The `VERSION` file at the repository's root now holds NuoCAD's version, and everything that shows it is compiled in from
there (`src/version.ts`). This is no port iteration, so it names no solidcraft commit.

- **Where it shows:** besides the app bar and the About window, now in the Help menu's About entry, in the title of the MCP
  tutorial's in-app window, and in `--help` and the new `--version` of `nuocad-mcp` and `nuocad-bridge`.
- **`package.json` repeats it for npm;** `tests/version.test.ts` fails while the two differ, a build stops on a `VERSION`
  file without a plain `X.Y.Z`, and the release workflow checks the tag against the file.
- **`docs/release.md` says how to make a release:** tagged and published from the pull request's branch, merged after, so
  nuocad.com's install link never names a version that is not published yet.
- **The Windows desktop app links the right LGPL sources:** its `licences.txt` named a release that does not exist, because
  Git on the build machine changed the line ends of `licenses/sources.txt`, whose hash names that release. No earlier
  release had a Windows app.

### Construction planes at a distance and at an angle, solidcraft `b01cd951` (2026-12-22)

Ports `construct.plane.offset` and `construct.plane.at_angle` from solidcraft
`b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin, unchanged; `crates/engine/src/cmd/features.rs`,
`crates/doc/src/document.rs`, `crates/ui-egui/src/dialogs.rs`). A sketch on such a plane moves when the plane's distance,
its angle or the face it is measured from changes, which an explicit frame could not do.

- **Offset Plane** (`construct.plane.offset`): a plane at a distance from XY, XZ or YZ, another construction plane, a flat
  face (its origin at the face's centre) or a sketch's plane (at the middle of what is drawn); or, instead of a
  distance, through a corner or a sketch point.
- **Plane at Angle** (`construct.plane.at_angle`): a plane or a flat face turned about X, Y or Z, a line in space, a
  straight or circular edge, a cylinder's axis or a line of a sketch, by the right-hand rule. Without a plane it goes
  through the axis; `through_axis` moves the plane onto the axis first, `direction_only` turns about the axis's
  direction laid into the plane. Distance and angle take expressions.
- **One step per plane, references only** (`src/ops/constructplane.ts`): nothing it is measured from is stored as a frame.
  A sketch on it names the plane's step, so a rename never breaks it. A deleted plane leaves its sketches in conflict,
  answered by another plane or a flat face. A plane belongs to the active component and is copied with it.
- **On a moved body** (`solid.move`): a plane made after the move is measured from the face, edge, corner or cylinder where
  the move carried it, and follows an edit of the move. One made before the move stays where it was, as upstream.
- **A lost reference that was answered** (planes and faces alike): a sketch rebound to a plane or face of another component
  now lies where that component stands; it kept the place of the component it had lost and landed wrong without a warning.
  The rebind records the placement it reads, as a mirror's and an extrude's To do (`decided.placement` of the log's
  resolution entry; a rebind in an older design keeps its place). A changed linked file no longer moves an extrude's To
  or a mirror's plane to where the linked part stands now. Paste New copies each answer in the place of the reference it answered; it used to fail on such a component.
- **In the app:** both commands on SOLID › CONSTRUCT with their dialogs and live previews; planes drawn as translucent
  squares as upstream draws them. The camera sets their size, they grow over the face they come from and the bodies they
  pass through, and they are drawn and picked through bodies while a dialog waits for a plane. For the origin planes this now means
  that a face lying on the plane takes the click. Home and Fit leave the planes out. Create Sketch and Redefine Sketch
  Plane on them; a Construction folder in the browser with an eye, rename and menu; their own timeline icons; Edit
  Feature. The plane under the open sketch, or under a plane that one is measured from, is not deleted until the sketch is
  finished.
- **For agents:** the same two commands through `execute`; a plane in the selection, in `view.fit` and `view.highlight`
  (`{plane: step id or name}`) and drawn in pictures.
- **Tests:** `tests/construct-plane.test.ts`, `tests/ui-construction-planes.test.ts`, hostile values, the recorded sessions
  `construction-planes` (both commands, then the planes edited under their sketches), `construction-planes-moved` (planes
  on a moved body) and `construction-planes-rebound` (lost planes answered across components, and copied), a browser session that makes a plane
  by clicks and typing and one that picks a plane through a block (`tests/sessions/browser/offset-plane-clicks.calls.json`,
  `plane-through-body.calls.json`), and the demo `construction-planes`, a phone stand. Three of BenchCAD's parts
  whose edit moves an offset plane (`tests/fixtures/benchcad/`), each edit one amend: `pan_head_screw_extrude_f130`,
  `t2med_pan_head_screw` and `t2med_table`. They match BenchCAD's files within the corpus's usual tolerances.
- **Not ported:** construction axes and points as inputs, faces by a world point, a cone's or torus's axis, geometry of
  another component; the list is in `TODOS.md`, "Construction planes: what the 2026-12-22 port left".

### The package's type declarations check in a host again (2026-12-22)

This is no port iteration, so it names no solidcraft commit.

- **A host that type-checks its libraries (`skipLibCheck: false`) gets no errors from `nuocad` any more.** Since mesh
  bodies came in (#75, after v0.1.0), two exported kernel functions named replicad's shape type, so the package's
  declarations pulled in replicad's, which need the `esnext.disposable` lib and `manifold-3d`: 353 errors, which also
  stopped `scripts/package-check.sh` and with it any release. They now name a type of NuoCAD's own (`OcctShape`).
- **Under `moduleResolution` nodenext** two more files failed behind those errors: `src/ui/mcpTutorial.ts` (#92) and
  `src/view/orbit.ts` named files without their `.js` extension, which Node's module rules require in a declaration.
- **The normal check lane catches this now:** `tests/library.test.ts` type-checks the package's declarations offline as a
  host would, under both module resolutions. The package check itself still runs on a release only.

### Move, copy and mirror bodies (2026-12-22)

Ported from solidcraft at the ledger pin `b01cd9515700fedc2f2bc2051b472dc93859d65e` (`crates/engine/src/cmd/features.rs`
`move_bodies` and `mirror`, `crates/engine/src/frames.rs`, `crates/doc/src/eval.rs` Move and Mirror).

- **`solid.move`** moves whole bodies along the world's axes, turns them about an axis through a point, or about an edge or
  a round face of the model (`about`), or applies a rigid `matrix`. Distances, the point and the angle take expressions.
  With `copy` the bodies stay and each gets a moved copy, taken back together by one undo.
- **`solid.mirror`** reflects bodies in an origin plane, a plane given by a point and a normal, or a flat face, as new
  bodies or, with `combine`, joined to the body itself. A tapped hole's thread is left-handed on the image, and listed
  once where an image lands on it again.
- **References hold.** A moved body keeps its name and its faces' names, and a step that names a face by the step that made
  it finds it where it now is. A copy's faces are named by the step that made the copy, so a rename breaks nothing. Looks,
  threads and imported colours go along with a move and start out the same on a copy; a picture on a face goes along with
  a move.
- **A move can be edited after the steps on it.** Adding a body to it or taking one away leaves the faces later steps name
  as they were, and a Thicken or Convert Mesh stays on the body it was given, also when the move is taken back. In Edit
  Feature a new axis line or mirror face can be picked on the body as the step left it.
- **Fixed for other steps too:** answering a lost face of an extrude's To with a face of a third component raised the
  extrude to where the first component stood; it now goes to the new face, as a mirror's plane does.
- **In the app:** Move/Copy (M) and Mirror on SOLID › MODIFY and CREATE and in the browser's body menu, with a live
  preview, and Edit Feature on both. As upstream, Mirror's Operation starts on Join when the image touches or overlaps
  its body and on New Body when it stands apart; a choice made by hand stays until the bodies or the plane change. The demo "Moving, copying and mirroring" shows them.
- **Mesh bodies** move, copy and mirror too; the kernel's `transform` could not carry one before.
- **Not ported, refused by name:** mirroring features, construction planes, construction geometry that goes along with a
  move, and copying component placements (`TODOS.md`, "Moving and mirroring bodies").
- **With `solid.chamfer` and `solid.fillet`:** an edge picked before the body moved is found where the body now stands, also
  one a later cut split in two, and the bevel follows when the move is changed.
- Upstream's oracle case `54-mirror-body-fillets` passes, and so do six of BenchCAD's edits: three parts turned (a
  quarter turn, about two axes, about a diagonal), two copied beside themselves and joined to the copy, and one joined to
  its mirror image.

### CI's checks over five runners, and no rebuild twice (2026-12-22)

A pull request's check had grown from 5 to 10 to 16 minutes in five days. This is no port iteration, so it names no
solidcraft commit.

- **CI runs the check lane as five jobs** (`.github/workflows/checks.yml`): four shares of vitest and one for everything
  else. `scripts/test.sh --vitest --shard <i>/<n>` and `--no-vitest` run the same halves locally; `--all` is unchanged.
- **Every share runs the recorded sessions' test files, each on its part of the recordings** (`tests/shards.ts`):
  vitest's own split keeps a file whole, and those are the longest of the suite. They also start first now. On a machine
  without an earlier run's times vitest starts the largest files first, and these are five lines long, so they ran last.
- **Three rebuilds of a recording that another check had already made are gone:** the backwards check's cold build at its
  end, which its own first step is; the final-path check of the recordings that never went back, whose path is the whole
  log; and `tests/params-schema.test.ts` recording every session again to read the calls the committed log holds.
- **The doc checks' 31 fixture cases run beside the others** (`scripts/tests/run.sh` expect_later), each on a scratch copy
  of its own, at most one per processor and eight at once.
- **`main` is checked once per push**, by `deploy.yml` before its release; `docs-check.yml` runs on pull requests only,
  where a new push ends the run of the one before it. A push to `main` that a newer one replaces while it waits gets no
  run of its own.

### BenchCAD's parts as test cases (B0 to B2) (2026-12-22)

Steps **B0** to **B2** of `docs/plans/2026-12-21-benchcad-corpus.md`: parts NuoCAD did not design, built and edited with
NuoCAD's commands and held exactly to reference STEP files. This is no port iteration, so it names no solidcraft commit.

- **The corpus (`tests/fixtures/benchcad/`):** ten edit records of BenchCAD 1.0 (CC BY 4.0, `NOTICE.md`), each an original
  part, an instruction and the edited part; `selection.md` says of all 748 records whether they are kept, candidates or
  why not; `README.md` says how to add a case. `scripts/benchcad-lift.py` downloads and lifts them.
- **The checks (`tests/bench/`):** one closed solid; volume and area within 1e-8, the bounding box within 1e-6 mm; an exact
  IoU by booleans with a second opinion (by sample points for the pipe elbow, where OCCT's booleans fail); equal face and
  edge counts; and after the edit, no named face lost and no step asking that the case does not expect. All ten pass,
  originals and edits.
- **Run time:** nine cases run with every `scripts/test.sh` (8 s together); the rest with `scripts/test.sh --bench`, each in
  a process of its own with a time limit.
- **Fixed:** a tapered circle's conical wall was taken for a cap once its radius × sin(taper) passed about 1 mm (a radius of
  8 mm at 9°, of 100 mm at 1°). A disc was refused; a larger profile with a round hole was built, the hole's wall named
  `top` or `bottom`. **Saved designs with such a hole name those faces anew when they open:** a sketch or feature on the
  extrude's top, its bottom or the hole's wall may ask for its face again, or stand on the cap where it stood on the wall.
- `scripts/project-node.mjs` runs `scripts/project.ts` on Node, for recordings whose numbers Bun rounds differently.

### A sketch on a face starts with the face's outline, ported from b01cd951 (2026-12-22)

Create Sketch on a body's face now brings the face's edges in, so lines snap to its corners, edges and middles. Ported
from solidcraft `b01cd9515700fedc2f2bc2051b472dc93859d65e` (`sketch.rs` sketch_on_plane, `sketch_project.rs`
auto_project_face, `browser.rs` redefine_in_place, `prefs/sketch.rs`).

- **In the app:** on by default, as upstream; Preferences › Sketch, "Project face edges into new sketches", turns it off.
  The outline is linked: it follows the body, and one Undo takes it back with the sketch.
- **What is built on the sketch takes what was drawn.** Extrude's default region is the drawn one. An engrave, a surface
  trim or a hole that names no curves or points leaves the outline out, a bore the body gains later included, unless the
  sketch holds nothing else; so do they with a body's edge or corner that a constraint or dimension names. The outline's
  step says so (`outline`, a new option of `sketch.project`, NuoCAD's own), and `sketch.inspect` marks such links
  `reference`. A face projected by hand counts as drawn for these three, as before, and so does everything in designs
  saved before.
- **For agents:** `sketch.create` takes `project_edges: true` and replies with the link (`projected`). Its default is off,
  unlike upstream's, so calls and scripts written before draw into an empty sketch as they did.
- **In the history** the outline is a `sketch.project` step of its own, so designs saved before are unchanged. An outline
  with ellipses or splines is left out with a warning (linked ellipses and splines are not ported).
- **Redefine Sketch Plane** leaves the outline where it is, `frozen`: a new option of `sketch.project` that keeps its
  curves as they are, with what the face gained since the sketch was made, for the dimensions on them. Upstream breaks
  the link there; NuoCAD's dimensions replay and would move freed curves. When the face is lost, answering the sketch's
  conflict answers the outline's too.

### Constraint tools pick a body's edges and corners, ported from b01cd951 (2026-12-22)

A tester's report: in a sketch on a body's face, MidPoint did nothing on the face's own edges. The command took them
already; the tools looked for the open sketch's entities only. Ported from solidcraft
`b01cd9515700fedc2f2bc2051b472dc93859d65e` (`ui-egui` `tools.rs`: d7252f224 #6348, the UI half of 3bab870ae #17976;
`sketch_selection.rs` #25898).

- **Clicks:** where nothing of the open sketch is under the pointer, Coincident, Concentric, MidPoint and Symmetry take a
  body's edge or corner, and Collinear, Parallel, Perpendicular, Tangent and Equal its edge. The edge a click would take
  lights up. The command projects it into the sketch in the constraint's own undo step, and the constraint follows the
  body. Coincident within 8 px of a straight edge's middle takes that middle.
- **Selections:** a sketch entity and a body's edge or corner selected before the tool starts are constrained at once,
  and a selection of fewer items than the tool takes becomes its first picks (`seed_constraint_preselection`).
- **A component placed more than once:** the edges and corners of its first placement alone, which is where a constraint
  reads them. A click on another placement says so.

### Angle dimensions drawn at their corner (2026-12-22)

Reported by a tester on an octagon: some angles' arcs stood outside the corner they measure. The drawing of angles is
now upstream's (`crates/sketch/src/dims.rs`: `dim_frame`, `dim_frame_at`, `dim_reach` and `dim_layout_sized`'s
`Angular`, read at the ledger pin `b01cd9515700`). Only the drawing changed: values, constraints and files are as before.

- **The arc sits between its two lines**, whichever way each was drawn. The same angle also occurs in the opposite
  sector, and the arc went there for some corners; it still does when the text is placed there.
- **The arc reaches round to a text placed beyond it**, and a ray along each line ties the dimension to the corner,
  also when the two lines do not meet (#15610).
- **An angle too narrow for its arrows** has them outside, pointing in. An unplaced text sits 48 px out (was 40).

### Chamfers on a solid's edges (`solid.chamfer`), ported from b01cd951 (2026-12-22)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin, unchanged). Step 3 of
`docs/plans/2026-11-14-workshop-plate-slice.md` and the largest gap BenchCAD's parts showed (5,010 of 17,900 need it).

- **`solid.chamfer`** cuts a flat bevel along edges picked as `solid.fillet` picks them (`{step, role}`, an index
  recorded as the role it means, or `{all: <step>}`): `distance` back on both faces; `distance` and `distance2`; or
  `distance` and `angle` (degrees, between 0 and 180). `distance` runs along the face that faces up most, as upstream;
  `flip` takes the other. The side is set once per tangent chain, and every chain is cut whole from one pick. The three
  sizes take expressions, and an amend switches between them (`{"distance2": null, "angle": 30}`).
- **NuoCAD's own rule for a tie** (the upright edges of a box, whose faces lean alike): the face whose role sorts first
  is the first face, and edges that share a face stay consistent. Upstream goes by its kernel's face order, which here
  would move when an earlier step is amended.
- **Names:** a bevel is `<step>:blend(<edge>)` and a corner patch `<step>:blend(<corner>)`, as a fillet's, for every edge
  of a chain, so later steps can use them.
- **What does not fit** is a committed failure that names the edge, also where OCCT reports success on a body that
  crosses itself, has lost a hole the bevel ran over or lets the bevel run into another part of it (a hole from below).
  A seam, or an edge its faces meet smoothly along, is named as taking no chamfer.
- **An edge a later step changed** is followed by where it ran, not only by its middle: every piece a slot left of it is
  chamfered, and so is the longer edge a join grew it into. An edge that is gone is refused, also where another edge
  crosses the place of its middle or a new block's corner runs along it.
- **`{all: <step>}`** of a step that changed several bodies (a cut across two) is refused naming them; name the edges.
- **Refused by name:** `tangent_chain: false`, point picks, `body`, `name`, and `distance2` together with `angle`.
- **Paste New keeps a chamfer's sides:** the copied steps' ids now sort as the ones they stand for. Ids minted within one
  millisecond sorted at random, which could swap the two distances in a tie, or refuse a fillet or chamfer of a joined
  body with "edge … does not exist".
- **The edges a fillet or chamfer made can be picked in the view** for the next fillet or chamfer (agents could already
  name them), and **one fillet or chamfer takes edges that several steps name**, as long as they are on one body.
- **`solid.fillet` finds its edges by the chamfer's rule**, so some designs whose fillet reported success on the wrong
  edges change when opened: a fillet rounds every piece a later step left of its edge (before: only the piece at the old
  middle, and also any other edge that met or crossed it there). A selected edge that takes no fillet (its faces meet
  smoothly along it) fails the step by name, where it was left out without a word.
- **An amended fillet or chamfer moves to the body it names now:** when one step had changed both bodies, an amend from
  `{all: <step>}` of one to `{all: <step>}` of the other showed the first body's shape until the design was reopened.
- **A rebind to an edge of a surface body is refused** for a fillet or chamfer, as the direct call is, and a saved design
  that has one shows a failed step.
- **`surface.chamfer` beside a cone** takes its first distance along the face that faces up most, as elsewhere; a
  wide cone could swap the two.
- **UI:** Chamfer in SOLID › MODIFY and an edge's right-click menu opens its dialog (Chamfer Type, its sizes, Flip) with a
  live preview; Edit Feature, the timeline and replays show it.
- **Tests:** upstream's oracle cases `08-chamfer`, `34-chamfer-then-fillet` and `95-plate-rounded-top-chamfer` at 1e-6,
  `tests/chamfer.test.ts`, `tests/blend-edges.test.ts`, `tests/ui-chamfer.test.ts`, the recorded sessions `chamfer`,
  `chamfer-changed-edges` and `blend-edges`, and a step in the `solid-modeling` demo. Eight more BenchCAD cases: four in the core set (a clevis pin and a circlip that get a chamfer, a hexagonal
  nut whose bore widens under one, a turnbuckle that loses one) and four optional. Every body matches BenchCAD's STEP file
  within 1e-8 relative. No case has two different distances: BenchCAD's files for those contradict their
  instructions (`tests/fixtures/benchcad/selection.md`).
- **The BenchCAD checks** name a face by the step that made its body also where a fillet or chamfer follows with no
  boolean between; they had reported such faces as lost.

### The T3 Code UI stack and themes (stages T0 to T5) (2026-12-21)

Stages **T0** to **T5** of `docs/plans/2026-12-21-t3-ui-stack-and-themes.md`, a new plan with the owner's decisions of
2026-12-21 (T3 Code's MIT stack and theme engine replace the hand-written stylesheet, CAD geometry colours stay fixed
under any theme unless its `cad` section overrides them, T3 Code's font stack, VS Code theme import in the first stage, styles scoped under `.nuocad-root`,
themes are a display preference with no MCP tool). It departs from the visual parts of
`docs/plans/2026-12-07-shell-redesign.md`; the CAD layout, ribbon and icons stay. Code adapted from `pingdotgg/t3code`
@ `76143fe6`, MIT, with no T3 names, logos or icons (`ATTRIBUTION.md`, `NOTICE`). Not a port iteration: no solidcraft
commit.

- **The stack (T0):** Tailwind CSS v4 (`@tailwindcss/vite` in the app and library builds), `@base-ui/react`,
  `class-variance-authority`, `tailwind-merge` (`src/ui/lib/cn.ts`) and `lucide-react`; `src/ui/styles.css` became
  `src/ui/styles/{index,shell,dialogs,viewport}.css`, layered and scoped under `.nuocad-root`, so `nuocad/ui/style.css`
  leaves an embedding host's page alone. T3 Code's font stack with Inter as the fallback replaces the vendored IBM Plex
  files; numbers use tabular figures.
- **Themes (T1, `src/ui/theme/`):** T3 Code's 61 colour roles with OKLCH contrast repair; built-in themes `nuocad`
  (default), `neutral`, `grove`, `ocean`, `ember` and `iris`, each with light and dark variants; import of T3 Code v1
  theme files and VS Code colour themes (JSONC), export as a T3 Code v1 file; a CAD token bridge that tunes the
  viewport and accents to the theme while selection and axis colours always stay fixed, and sketch colours stay fixed
  unless a theme's `cad` section overrides them. Preferences › Appearance has a theme gallery, with separate light and dark themes when the
  appearance follows the system; prefs `theme_id`, `theme_id_light` and `theme_id_dark`.
- **Theme files keep colours only (owner, 2026-12-21):** an imported file's `css` is ignored, not stored or applied, so
  a file's CSS can't hide the app or its agent indicator (its colours are used as given). Only host themes passed to `mountNuoCAD` carry CSS, and that CSS
  goes through a sanitizer that blocks fetches (`@import`, `url(...)`) and caps its length.
- **Custom themes live in storage (owner, 2026-12-21):** every import, delete and Cancel re-reads `nuocad.themes`,
  computes the new list from that read and writes it back; a failed read or write refuses the action and the gallery
  says why. Other tabs follow through the storage event. A Cancel that can't put the themes back keeps Preferences open
  on Appearance, so a theme deleted in the window isn't lost, and when two tabs change the themes at the same moment
  both changes are kept (unless both add a theme with the same id).
- **Embedding (`mountNuoCAD`, step E7 of the extensions plan):** `themes` adds host themes and `theme` takes any theme
  id as well as `"dark"`/`"light"`; `unmount()` restores every root property, attribute and adopted style sheet. The
  `dark` class sits on `.nuocad-root`, never on the host's `<html>`, and so do the viewport colours, whose variable
  names are generic (`--accent`, `--border`), so a host's own variables of those names are left alone (in browsers with
  adopted style sheets). A host theme's
  `cad` section takes only the documented keys, and Restore page defaults goes back to the host's palette.
- **Primitives (T2, `src/ui/components/ui/`):** Base UI buttons, dialogs, alert dialogs, popovers, menus, selects,
  comboboxes, inputs, number fields, switches, tabs, tooltips, sheets, toasts and more at a dense CAD scale.
- **Shell and dialogs (T3, T4):** the app bar, toolbar, browser, timeline, command box, replay bar, voice panel and
  the dialogs restyled on the new tokens, most dialogs' buttons and fields on the shared `Button` and `Input`;
  ChoiceMenu, Tooltips and Menu, and some dialog controls, still use their own markup rather than Base UI (noted in
  the plan). The in-app MCP Tutorial wears the same look: the
  Preferences window's frame, sidebar and headings, and the theme's code, success and warning colours.
- **Chat dock seam (T5, `src/ui/shell/SideDock.tsx`):** a collapsible, resizable right-side dock, off until embedded
  chat lands, with the porting checklist in the plan.

### Help › MCP Tutorial, and MCP easy to find in Preferences (2026-12-21)

Connecting an agent (Claude Code, Codex, Antigravity or any MCP client) to NuoCAD now has a guide inside the app,
written for the edition it runs in. This is not a port iteration, so it names no solidcraft commit.

- **Help › MCP Tutorial:** a window with the steps for this edition. The web edition covers the local bridge, pairing
  this tab and enabling agent access. The desktop edition covers its built-in listener, and has no pairing steps. A
  status card at the top shows the live state (listening, linked, paired, or another program on the port), and the
  commands to copy carry this window's own endpoint and port. Download HTML saves the same page as a standalone file.
  The tutorial is written once in `docs/mcp-tutorial.md`, and `scripts/gen-mcp-tutorial.ts` builds it into the app
  (`--check` keeps it current).
- **Preferences › Compute & MCP:** the Compute page is renamed so a search for "MCP" finds it. Its MCP & Agent access
  section shows the bridge address and pairing once, says whether an agent can connect, and opens the tutorial.
  The agent port in the desktop edition is applied when Enter is pressed, and an invalid port reverts. The hints the
  MCP tools and the debug page give about agent access name the new path; other messages, such as the compute errors,
  still say Preferences › Compute.
- **Fixed:** behind an open modal window (Preferences, Demos, About, the tutorial) the voice key and the bound mouse
  button no longer start a voice note, and a note already running still stops. The tutorial's copied commands quote
  the endpoint URL as one shell word, and its install command includes the MCP SDK the plugin needs.

### The desktop edition (Electron, steps EL1 to EL6) (2026-12-20)

Steps **EL1** to **EL6** of `docs/plans/2026-12-20-electron-edition.md`, a new plan with the owner's decisions of 2026-12-20
(macOS, Windows and Linux builds from GitHub Releases, macOS signed, updates installed in place, the first release
free to go without the agent link, a written offer for Electron's LGPL libraries, nuocad.com's legal links in the
app). EL6 is step V6 of `docs/plans/2026-12-18-agent-views.md`. Not a port iteration: no solidcraft commit.

- **The window (`src/electron/main.ts`):** the browser app's build (`dist/app`) in an Electron 45.8.2 window, served
  from `app://nuocad/`, a standard and secure scheme, so storage, the module worker and WASM behave as on https. Node
  integration off, context isolation and the sandbox on; no navigation off the app, links open in the user's browser,
  no new windows or webviews; the microphone (voice notes), clipboard writes, picked files and full screen granted to
  the app's own page only; IPC accepted from the window's main frame only; one instance; a native menu with the app
  menu, Edit and Window (the app keeps its own menu bar).
- **Served files (`src/electron/appFiles.ts`):** a URL maps to a file inside the app folder or to nothing; WASM as
  `application/wasm`; the HTML under a Content-Security-Policy (`script-src 'self' 'wasm-unsafe-eval'`, no frames,
  plugins or form posts).
- **The preload (`src/electron/preload.ts`, `api.ts`):** `window.nuocadDesktop` with the edition, version and
  platform, and `ready()`, which the app calls once its runtime answered (`src/ui/main.tsx`).
- **Running it:** `bun run electron` (builds, then opens), `bun run electron:dev` (on Vite's dev server, unpackaged
  only), and `--smoke`, which opens the window on a fresh profile and exits 0 once the CAD runtime answered;
  `tests/electron.test.ts` runs it (skipped without the Electron binary or a display) beside the URL mapping's tests.
  The smoke run also reports the web APIs the app needs in the window (the File System Access pickers for Open, Save
  and Also save as, the microphone and MediaRecorder for voice notes, the clipboard, storage): all there.
- **What the desktop does differently (EL2):** the window's title is the design's name, with macOS's edited mark or a
  `•` while it has unsaved changes; closing it then asks (Discard Changes or Cancel) where Electron would refuse the
  close without a word; Help › Licences and source opens in a window of the app's own, without scripts; About says
  "desktop".
- **Downloads in the web edition (`src/ui/desktop.ts`):** Help › Download the Desktop App links the newest release's
  file for the visitor's system (`releases/latest/download/NuoCAD-mac-arm64.dmg`, `NuoCAD-win-x64.exe`,
  `NuoCAD-linux-x64.AppImage`), or the release page where there is none; About lists all three. Only the app's own web
  edition offers it, not an embedding app or the desktop app. The files appear with EL4's first release.
- **Compute in the main process (EL3, `src/electron/compute.ts`; docs/compute-bridge.md "Electron"):** the
  `ComputeHost` runs there over Electron's `net.fetch`; the page sends the provider's fields and its tasks over IPC and
  gets the results, progress and cancel as before. The HF token goes to the main process once and stays there,
  encrypted by the system's keychain (`safeStorage`), or in a file only the user can read where there is none; a token
  left in the page's storage moves there at start (once) and leaves the page then, even if it could not be kept on
  disk; Preferences' Cancel never brings a forgotten one back. The token goes only to huggingface.co, the default Space, or the one address it was
  kept for (a Space or an Inference Endpoint runs its maker's code), over https or on this computer; an address that
  does not parse gets none. Preferences says when it could not be kept or removed, and no copy is left beside the
  file. A job reads the settings once and waits its turn on a program that runs a set number of jobs; a cancel, a
  timeout and quitting end everything the program started, its process group (`taskkill /T` on Windows), before the
  job ends or the app goes (nuocad-bridge's own shutdown too); a crash or reload of the window cancels its jobs. A
  task names the provider the page set out with (Vectorize prepares the picture first), and the main process refuses
  it if Preferences changed the provider since. On Linux, Chromium's `basic_text` fallback (no secret service) counts
  as no keychain: the token is kept, and said to be kept, as a file only the user can read. The keychain is touched
  only to read or keep a token: a start with none kept never makes macOS ask for the login password, which it does
  for every new ad hoc signature (each local build, each test run of the real app).
  **This computer** replaces Local bridge in the desktop app: the
  programs of nuocad-bridge's config file run in the app itself, no bridge, no pairing. The page's policy no longer
  lets it reach web servers. `wireOutput` (`src/compute/bridgeClient.ts`) reads a job's result for the bridge client and
  the desktop alike.
- **Packaging (EL4, `bun run package:desktop [--mac | --win | --linux] [--dir] [--release]`,
  `scripts/electron-package.ts`):** electron-builder 26.18.0 makes `NuoCAD-mac-arm64.dmg` and `.zip`,
  `NuoCAD-win-x64.exe` (NSIS, for the user's account) and `NuoCAD-linux-x64.AppImage`, with the `latest*.yml` files
  updates will read, from an app staged with its own `package.json` (no npm dependencies inside) and the `.wasm` files
  unpacked beside `app.asar`. macOS is signed and notarized when the Apple secrets are there, else signed ad hoc;
  Windows is not signed. Electron's fuses are set: the app cannot be started as plain Node, with `NODE_OPTIONS` or
  with `--inspect`, and loads only its own `app.asar`, whose hash is checked. A local macOS build is signed with
  "NuoCAD Local Signing" where `scripts/macos-local-signing.sh` made it (a self-signed certificate trusted for code
  signing on that Mac), so every local build keeps one identity and the keychain's "Always Allow" lasts; a `--release`
  build never uses it. The icon comes from the logo (`scripts/gen-brand-icons.sh` now also renders
  `src/electron/resources/icon.png`).
- **The release (`.github/workflows/release.yml`):** a version tag also builds the desktop app on macOS, Windows and
  Linux runners; the release starts as a draft, gets the tarball and every desktop file, and is published as the latest
  only once the source archives' release its `licences.txt` links is public, and marked Latest only when it is the
  highest `vX.Y.Z` (one release published at a time); a release with only some of the desktop files fails rather
  than being filled in.
- **`.nuocad` files open the app:** the system hands the file to the main process (macOS's open-file event, the
  arguments on Windows and Linux, also to the running app), which reads it and gives the page its bytes; the page asks
  before dropping unsaved changes, as File › Open does (`openGiven` in `src/ui/file.ts`). A file opened, a new start
  or the Dock icon while the app quits starts it again once it has ended, with the files (on Linux the version
  Restart to Update installed starts so), instead of being lost.
- **Asking for a line of text:** removing a requirement that is not met asks why in a window of the app's own
  (`src/ui/ask.ts`, `dialogs/AskWindow.tsx`), in both editions: Electron has no `prompt()`, so the desktop app removed
  nothing.
- **The desktop's notices:** its `licences.txt` names the app as the place that ships the LGPL libraries, adds
  Electron's licence and a written offer of FFmpeg's and Chromium's source (LGPL 2.1 §6(c)); About links Chromium's
  licences, and Help and About link nuocad.com's legal notice and privacy policy, whose new section describes the
  desktop app (`site/privacy/index.html`): what of the browser app's section holds for it, agent access through the
  app's own listener on 127.0.0.1 (no nuocad-bridge, no pairing token in browser storage; the client credential and
  the port in files only the user's account can read), This computer without nuocad-bridge, where the HF token is
  kept, and that an update check sends no install id.
- **Updates (EL5, `src/electron/updates.ts`, `src/ui/updates.ts`):** electron-updater 6.8.11 asks GitHub Releases a
  short while after the start and then daily, downloads a new version in the background, and installs it on quit or
  by Help › Restart to Update; Help › Check for Updates asks at once. Preferences › General (desktop only) has Check
  for updates automatically. A build that cannot replace itself (macOS signed ad hoc) says a new version is out and
  offers its download; a local package never updates; a downloaded version that fails to install says so in a dialog,
  the window opens again, and Check for Updates fetches it again. On macOS a downloaded version Squirrel.Mac then
  refuses is no longer offered for Restart to Update (which waited for ever with no window), and a failed background
  download raises nothing unhandled. The id electron-updater keeps for each install (`x-user-staging-id`) goes to
  GitHub empty. The privacy policy says what the checks send to GitHub and how to turn them off.
- **The release's wording:** the build for GitHub Releases (`--release`) words what is not ported yet for users, as
  nuocad.com does (`VISITOR_WORDING`); a local package keeps the developer wording. The package script refuses a
  build with the wrong one, and `scripts/test.sh` gets a stage that builds both ("desktop release build").
- **Agents in the desktop app (EL6, agent views V6; `src/electron/agentServer.ts`, `src/ui/agent/windowLink.ts`):**
  with Preferences › Compute › Agent access on, the main process serves MCP on 127.0.0.1 (port 8765 by default,
  nuocad-bridge's) with the bridge's relay, and the window answers its requests over IPC with the same tools a tab
  uses: Claude Code and Codex work in the window with no bridge installed and no pairing. The bridge's checks hold
  (the Host name, no web page, the client credential, which is the bridge's own file, so one `claude mcp add` reaches
  either), the port goes in `bridge-current.port`, and `nuocad-mcp`'s auto mode relays to the window as it does to a
  tab. A reload, a crash or a closed window answers the calls it held Unavailable at once. A port nuocad-bridge (or
  another program) holds is named, with Use Port N for the next free one; Copy Setup Commands puts the commands for
  Claude Code and Codex, credential included, on the clipboard without the credential entering the page; Open MCP
  Debug Window opens the bridge's debug page in a window of its own. The page's Content-Security-Policy no longer
  reaches loopback.
- **The relay, both editions (`src/bridge/relay.ts`):** a tab is a port (`link`), which the bridge's `/v1/tab/` routes
  and the desktop's IPC both use, and every request it forwards has an upper bound (a batch's hour and 15 minutes),
  past which it answers Unavailable, side effects unknown. An answer too large for the link goes back as an error for
  the same request (`src/ui/agent/answerer.ts`, the answering code both links share). Before, either left the call
  Running and its session's changes refused Busy until the tab reloaded (PR #69's review). At the bound the relay also
  tells the tab to drop the change, so a change still waiting its turn never runs after the agent was told Unavailable;
  queued changes are dropped when the link ends; an answer that cannot be carried, or an error too long, comes back as
  a short error at once. An answer whose POST the network refused is left to the relay's bound, not reported as one
  the link cannot carry. An error the desktop's listener reports after it listens is logged; it goes on listening and
  says so.
- **Checks:** `tests/electron-agent.test.ts` (the listener and the window's link), a smoke run of the real window with
  an agent's call (`tests/electron.test.ts`, `NUOCAD_SMOKE_AGENT_PORT`), and the bridge's upper bound and too-large
  answer (`tests/bridge-long-calls.test.ts`); by hand, Claude Code and Codex against the window.

### Linked STEP files (step A3a), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements step **A3a (linked STEP
files)** of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` (decisions 54 to 57, section "Linked files (A3)", what
the build settled in "A3a as built"). Upstream: `crates/engine/src/cmd/component_link.rs`,
`crates/engine/src/schema/component_link.rs`, `crates/engine/src/cmd/file.rs` (`add_step`).

- **A link is a value of the import (`file.insert_step` `link`):** `{file, relative?, handle?}`, written by the host
  that read the file; the copy the design builds from stays the asset `assets/<sha256>.step`, so a design opens and
  builds the same with the file or without it. The MCP server defaults every STEP file read by path to linked (`link:
  false` opts out, and amending an unlinked import keeps it unlinked unless `link` is enabled), recording `relative`
  against the open design file's folder (tracked across `doc.open` and `file.save`); the core refuses a bare `link: true`.
- **Commands:** `component.links` (a read; the MCP server adds found, changed, state and reason), `component.update_links`
  and `component.relink` (the host's: they read the files, add the changed ones as assets and make one
  `component.apply_link_update`), `component.apply_link_update` (NuoCAD's own, the core's matching and one undo unit)
  and `component.break_link` (drops the record, keeps every body and reference, with upstream's notice). Relink of a
  STEP link works (upstream refuses it, decision 57).
- **Matching a changed file (decision 55; upstream binds a linked face by its place in the file):** parts by name, part
  number, then the bodies they hold; placements by name, then where they stood; bodies by solid name, then geometry
  (volume, area, centre of mass and box for a solid; area, face count and box for a surface body; triangles, area and
  box for a mesh), then the one body of its kind left; faces in an exact tier and a moved tier, one to one and clearly
  ahead, candidates from a grid by type and place (4000 moved faces match in 43 ms). A matched part, placement or body
  keeps its step id, a placement the user moved stays where they moved it, and each reference found again is rebound in
  the same unit (`match: "moved"` on a resolution to a face that moved within tolerance). An amend of an import's
  `path` goes through the same matching. What is not found stays a conflict to pick, as before.
- **The report (decision 56):** per file, parts and placements kept, new, gone and user-moved; bodies kept, new and
  gone; faces kept, moved, new and gone; the part properties the file changed and whether the user's value hides them;
  the steps and requirements left in conflict; each reference rebound to a moved face.
- **Clearances and looks on imported faces:** a requirement records the file each of its faces was picked on, is a
  conflict when its import reads another one (it was measured against whatever face held the role), and is amended by
  an update that matched all its faces. A look on an imported face follows its face as any reference does.
- **References a step no longer holds:** a resolution of a reference the step had stopped holding is no longer checked
  against a changed file, and drops out of the fold when the step is amended, so it cannot come back to life.
- **The app (`src/ui/links.ts`, `src/ui/linkHandles.ts`, `src/ui/dialogs/UpdateLinksDialog.tsx`, `src/ui/viewport/LinksNotice.tsx`, `src/ui/agent/links.ts`):** Insert STEP
  keeps a link, the file's handle kept in IndexedDB under the link's `handle` id and pruned when no saved file can name
  it (a browser without file handles links by name only, badge Unchecked; Relink… refreshes the copy there while the
  badge remains Unchecked); the browser tree badges each linked
  component Linked, Changed, Missing or Unchecked, checked on open, when the links change and when the window regains
  focus, without ever asking for permission; a notice on open (and after Take over; cleared on New Design) names the
  changed and missing files with an Update Links… button; File › Update Links… lists every link with its state and
  when it was last amended (`read_at`), the Changed ones ticked, Relink… and Break Link on each row, and after Update
  shows the report (warnings included), with a Pick again… button on each feature conflict and click-to-focus on
  clearance requirement conflicts; the component's context menu offers Relink…, Break Link, and (when Changed or
  Missing) Update Links…; and agents connected through Agent access read `component.links`' host fields and run
  `component.update_links` on already-granted handles.
- **Sessions:** `step-link-update`, `step-link-clearance`; `step-import-changed-file`, `step-import-swapped-names` and
  `step-product-data` recorded again, as a changed file now keeps the references the matching finds;
  `step-link-siblings` for the edges below.
- **More references follow a changed file:** an edge that shares its two faces with another (`fA|fB#2`, numbered by
  place, so a revised file may number the pair the other way) is rebound to the sibling at the same place, moved as its
  faces moved, when the count is the same and the nearest is clearly nearest; a fillet's edge picked by index follows
  as the role it recorded when it landed. Other references by index, `edge:<k>` and a bare face role with two changed
  imports behind it stay conflicts.
- **What an update says beside the report:** a warning when the copies take the project past 80% of what a project
  file may hold (decision 56), naming the share and what to do; each `failed` entry names its import's step;
  `component.links` answers `read_at`, the timestamp of the import's insert or latest amend (`changedAt`, which also
  advances on a non-file amend such as a rename).

### References across components (step A2, with its frame mapping, and the STEP case), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin, unchanged). The part of step **A2
(references across components)** of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` (decisions 61 to 63), with
the frame mapping upstream has at the pin: a reference into a component placed away from its parent's origin reads
its geometry where the placement puts it (the plan's "Frames, as upstream at `b01cd951`", built after A1, #80). The
STEP case is built on X1 and X2. Paste New of moved work (decision 68, steps PN1 to PN6, built 2026-12-21) makes
`component.paste_new` copy a component whose bodies moved or were changed from outside, as upstream.

- **A step reads another component's geometry** as upstream does: a sketch on its face, a projection of its edges,
  corners or sketches, an extrude, revolve, emboss, engrave or hole from its sketch, an extent up to its face or
  corner, its body as a tool, a canvas anchored to its sketch, a pipe's path, a sweep's profile and path. C1's
  forty-odd refusals naming step A2 are gone from `src/ops/cadops.ts` and `src/ops/replay.ts`, with the three that
  main's pipes and sweeps added (a path or profile sketch of another component), and the toolbar's disabled reasons
  (Pipe and Sweep included) and the Engrave dialog's sketch list look at the whole design.
- **A step changes a body of another component when it names it** (decision 62, as upstream #21156): a fillet,
  hole, emboss, engrave, combine, cut or join, a pipe or sweep cut, join or intersect that names it (needing no body
  in its own component then, as an extrude's). The body stays in its component, the step in the one it was
  made in. A join or cut that names no target still takes only its own component's bodies.
- **`component.move_features`** no longer refuses a move that splits a reference across components. It still refuses
  moving a join, cut, emboss, engrave or hole away from the bodies it works on when it does not name them (an emboss
  or engrave on a picked face names its body).
- **`component.delete` deletes only the steps nothing outside uses** (decision 63, reference counting). Steps of the
  deleted tree that a live step outside reads, directly or through other kept steps, stay in the history before the
  delete and keep running; at the delete the component, its bodies and its sketches leave the design. A step that
  shaped a used body after its last outside reader is deleted. The result carries `kept`, `users` and a warning naming
  the components that still use the kept steps. The count is taken again on every replay, so retracting the last user,
  or deleting its component, lets the kept steps go. **Departs from upstream,** whose `component_removal` refuses a delete that would strand a
  body moved out of the tree or consumed outside it; those cases now keep steps by the same rule.
- **Frames, as upstream** (`src/ops/frames.ts`, `src/ops/replay.ts`, `src/ops/occurrences.ts`): a component's world
  transform is the one of its first placement in document order, through its parents' first placements
  (`componentWorld`, upstream `component_world`). A read across components maps the source's geometry into the
  reader's frame by `inv(W(reader))·W(source)`, so a root bracket on a moved motor's face stands on it and follows every
  later move. A frame is recorded at the pick where upstream records one: `placement` on a sketch on another
  component's face made by a component other than the root and the source (a parent reading its child included),
  `placements` on projections of another component's sketch (body geometry stays live), `to_placement` on an extrude's
  To pick, and `profile_frame` on an extrude, surface extrude or sweep of another component's profile sketch and on a
  pipe along another component's path sketch (upstream `constructor_profile_sketch`), made below the two components'
  common parent. A sweep reads its profile and every path sketch through that one frame while all of them share the
  common component it was captured in, else each live (upstream `ReadFrames`); a pipe's or sweep's 3D wires stored in
  world space are read through `inv(W(reader))` as upstream `path_with_frame` does; replay maps from the recorded frame (`inv(recorded)·live`), so a clip in a placed holder
  stays where it was made when the motor moves. A write moves its tools into the target's frame
  (`inv(W(target))·W(tool)`). Memo keys carry the transforms (quantised as upstream's `hash_placement`), and replay runs
  again while a mirrored placement moved, bounded as upstream. A face, edge or plane may carry `path`, the occurrence
  ids from the root down, to name one placement of a component placed more than once (refused on an extrude's To object
  and a constraint operand). `solid.combine` fails as a step consuming a tool whose component is placed more than once,
  with upstream's reason (`keep_tools` succeeds); the app's Fillet looks at every body and Combine counts first
  placements only. **Left** (`TODOS.md`): upstream's `author_path` (NuoCAD takes the reader's first placement), and a
  canvas face picked by a point and a hole's direction inferred at a point, which still look only at their own
  component's bodies.
- **The STEP case:** a part modelled in the root on an imported motor's faces (`f6`) and edges (`f1|f2`) builds without
  activating the import's component first, and follows an amend of the import that keeps its file (`up`, `name`); an
  amend to another file asks for the faces again (X2's per-file sources) and the part follows once they are picked.
  `component.delete` of a component an import made now deletes the import with it, its `file.insert_step` and every
  `file.import_body` (an owner step goes or stays with all it generated, `ownersWithin` in `src/ops/replay.ts`); while
  another component builds on it, the import stays in the history whole, with the warning; an amend of it can change
  its bodies but not add one (refused, naming the body: undo the delete first). The app's Delete on that
  component sends `component.delete` (it retracted the import, which left the part a conflict); `ownerOfComponent` is
  gone. The delete is still refused where an owner also generated steps outside the tree.
- **`solid.remove`** (step PN1 of Paste New of moved work, decision 68; upstream `crates/engine/src/cmd/features_more.rs`
  88 and 1178, `crates/doc/src/eval_more.rs` 151): a step that takes the named bodies out of the design at its place
  in the history, as a combine takes its tools; undo, retract or Delete of the step brings them back. Each body is
  recorded by the step that made it (`decided.bodies`), so renaming the body keeps the remove, and a body of any
  component may be named while the step stays in its own (decision 62). An empty list and an unknown body are refused
  in upstream's words ("`bodies` must list bodies", "no body `<b>`"); a later step that used a body the remove now
  takes fails naming the remove. The browser's body menu has Remove (upstream `context_menu.rs` 1795), for the row or
  every selected body, and SOLID › MODIFY › Remove removes the selected bodies; upstream's Remove dialog is not ported.
  Paste New uses it for the removals below. `tests/solid-remove.test.ts`, session `tests/sessions/solid-remove`.
- **Paste New of moved work** (`component.paste_new`, steps PN2 to PN6 of "Paste New of moved work, as upstream" in
  `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, decision 68; upstream `crates/engine/src/cmd/component_clone.rs`
  and `component_clone_external.rs`, cc and cce below): a component whose history moved bodies between components, or whose bodies steps
  outside it changed, copies as upstream copies it, and the copy is checked against the original before it lands.
  `src/ops/pastenew.ts` reads the design, `src/ops/copycheck.ts` checks the copy.
  - *Moves* (cc 816, 1083, 1507, 2177): each step is copied where it stands now, so no `component.move_features` is
    copied; a `component.move_bodies` between two components of the copy is copied with both ends in it; a body made in
    the copy and moved out of it is removed in the copy at the move's place (a `solid.remove`, intent
    `<body> External Remove`, in the copy of the component it left), and one outside for another reason at the copy's
    end (`Assigned-out bodies`). A move logged without its makers is followed too. Lifting A1's refusal alone
    (738f45e3) had let the copy take the original body into itself.
  - *Bodies from outside, frozen* (cc 615, 648, 981-1034, 1847-1921, 2177-2186): a body made outside the component and
    moved in (a component made with `component.from_bodies`, say) is written as it stood right after the move with the
    kernel's STEP writer into an asset of the design (`assets/<sha256>.step`, product `<body> independent base`, saved
    in the project file like an imported file and let go when the paste is refused) and landed as a
    `file.import_body` step, intent `<body> Base`, first in the copy of the component it came into, under the copy's
    ` (n)` name; the entering move is not copied (one that also moved bodies inside the tree keeps those). The copied
    steps' references to its faces, edges and corners are rebound onto the snapshot's `f1`, `f2`… as each step lands,
    each found where the original stood (a face by a point inside it, or the one face in its plane where a boss covers
    that point; an edge by its midpoint, or the edge between the faces there; a corner by its point): upstream writes
    STEP face ids, NuoCAD's reader keeps none. The writer and reader keep faces in topology order.
  - *Outside changes frozen where they happened, and folding* (cce 477-771, cc 1036-1153): a step outside the tree that
    changed a body while the tree held it, a body that left and came back, and an outside removal are followed through
    replay's history of each body (`ReplayState.history`, new). At the change's place in the copy's history the copy's
    own body is removed (`<body> External Update`) and a new snapshot of the body as it stood right after imported
    (`<body> Base`); an outside removal, or a move out, becomes `<body> External Remove`; a body that comes back is
    frozen again where it came back. The copied steps that only shaped bodies before each body's last outside change
    (and the sketches only they use) are folded into its snapshot, and so are earlier snapshots nothing reads; a step
    that stays brings back what it uses, and the later steps' references to folded faces are rebound onto the newest
    snapshot. The reply adds upstream's notice, code `folded` ("`<body>` copied as it was after `<step>`: its earlier
    features were folded into the copy", "…: its earlier history was folded into a snapshot").
  - *Outside changes brought in as the copy's own steps* (cce 39-934, cc 76, 737-757, 1325-1331): an outside step
    that changes or removes bodies of the tree and makes, moves in or moves out none lands in the copy, in the copy of
    its bodies' component at its place in the history (`bringPlan`): a `solid.remove`, a `solid.fillet` of one body, a
    `solid.combine` whose target and tools are all in the tree, a `solid.hole`, and a join, cut or intersect
    `solid.extrude`, `solid.pipe` or `solid.sweep` (upstream's classified kinds; an emboss, an engrave, a thicken and
    anything else stays frozen). Its references must be on the tree's bodies or bodies copied steps make, its helper
    sketches come with it, its own coordinates (a hole's position and direction, an extrude's To point, a helper
    sketch's plane) move by the frame change inv(W(component)) · W(its own component), and it is narrowed to the tree's
    bodies, so a cut through a body of the part and one outside lands on the copy's body only. A frame change that is
    not the identity for a component placed more than once freezes the change, as upstream; a hole up to a face,
    corner or point and an extrude up to a face or corner are brought only within one frame. When the copy with
    brought steps does not land, it is made again with every brought step frozen. A copied or brought step keeps the
    frames its original recorded (`placement`, `placements`, `to_placement`, `profile_frame`): a profile frame is taken
    again where the step's sketch was brought into another component and cleared where a copied sketch is copied into
    its own component, so a copied lug sketch on a housing outside the copy stands in the copy where the original's
    stands in the original. A reference's placement `path` into the tree is re-rooted at the copy's placement.
  - *The copy checked against the original* (cc 1925-2052, 18-73; `crates/geom/src/mesh.rs` 926-1075): after the copy
    lands, every original step must build as it did ("copy would change an original feature's error state"), every
    step of the copy must have built ("copied feature failed: …", now also the words for a copy's step, removal or
    snapshot import that did not build), the steps and parameters before it must be unchanged ("copy would change
    original feature history or parameters"), the copy must hold as many bodies as the tree ("copy produced an
    incomplete or unexpected set of bodies"), every original body must stand as it stood, and each body of the tree
    must be reproduced in the copy of its component, both in their own component's frame ("body `<b>` has no clone
    identity", "copy did not reproduce body `<b>`"): volume and area within 1e-5 of their size plus one, the centre of
    mass and both corners of the bounding box within 1e-5 × (1 + the box's diagonal) plus roundoff, and at 27 probe
    points (0.2, 0.5 and 0.8 of the box along each axis) material in both or neither ("copy geometry differs for body
    `<b>`"). The kernel has no point-in-solid test: as upstream, the probes read each body's closed print mesh, meshed
    at a chord of a thousandth of its size (at least 1 µm), with upstream's three-ray parity test and its rule for a
    probe the chords put on a surface; past upstream's work limit (50,000,000: triangles × 756 over the copy) the paste
    is refused ("geometry verification exceeds copy work limit"). Surface bodies are compared by their measures only;
    upstream's certified prism for a volume a STEP snapshot's mesh biases is not needed (NuoCAD's volumes are the
    kernel's exact ones). The check is written for A3b's Break Link to call as well.
  - *Refused whole*, in upstream's words, besides the check: a copied step that would change or remove a body outside
    the copy ("copy would modify a source body; external destructive dependencies are not supported", "copy would
    remove a source body outside its independent history", where a fillet made in one component on another's body
    used to fail with the kernel's error and a cut would have changed the original twice), one that changes a body
    while it is outside the tree, a mesh body moved in or changed outside ("Paste New of a reassigned mesh body is not
    supported yet", "Paste New of a mesh body modified outside the component is not supported yet"), a reference the
    snapshot does not hold, and a path through an occurrence outside the copy ("copied `<step>` path has an external
    descendant").
  - *The reply* carries `frozen_bodies` (the original bodies held as snapshots, as upstream) and always `notices`, with
    one `retains_external` per reference the copy keeps outside ("`<step>` retains external exact face attachment to
    `<body>` (producer `<step>`)", "… an external sketch reference to …", "… external linked body …", "… external
    feature reference …"); upstream's notices are plain strings, NuoCAD's are its notice objects with the sentence as
    `what`.
  - *Also fixed:* a copied role naming copied steps (a joined boss's edge `<plate>:<join>:side:c1|<plate>:top`) kept
    the original's ids, so Paste New of a part with a fillet round a joined boss failed; step ids inside strings are now
    remapped. `ReplayState.parts` (each step's bodies as it built them) is new.
  - *Tests:* `tests/paste-new-moved.test.ts` ports upstream's `reassigned_body_is_an_independent_base_feature`,
    `deleting_an_independent_base_keeps_the_copied_component`, `reassigned_plate_fillet_copy_keeps_editable_independent_geometry`,
    `reassigned_join_fillet_copy_preserves_external_and_owned_faces`, `external_transfer_entry_and_internal_rotated_transfer_clone_once`
    as NuoCAD's moves allow, `suppressed_external_entry_does_not_supply_clone_baseline`,
    `paste_new_drops_body_removed_by_external_feature`, `paste_new_handles_transferred_body_removed_externally`,
    `paste_new_handles_owned_body_departed_and_removed_externally`, `paste_new_keeps_reentry_after_external_departure_and_move`
    and `paste_new_ignores_external_sibling_body_in_shared_external_move` (a fillet and a cut for upstream's `solid.move`),
    `paste_new_folds_earlier_features_with_notice_when_external_combine_uses_outside_tool` (a fillet for its chamfer),
    `paste_new_keeps_later_owned_fillet_editable_after_external_cut` (the copy's hole, round and plate length amended),
    `paste_new_refuses_mesh_body_modified_outside_component_clearly`,
    `paste_new_and_move_copy_keep_external_hole_on_reassigned_component`,
    `paste_new_keeps_external_hole_and_move_on_owned_component_body` (without its `solid.move`),
    `paste_new_brings_external_edits_in_on_rotated_component_and_sketch_cut` (a root sketch's cut for its cylinder) and
    `generated_copy_parameters_cannot_heal_an_unrelated_missing_reference` (a stubbed replay: no NuoCAD copy changes an
    original step), plus the frame change and its refusal for a lid placed twice, the frozen retry, a rebased profile
    frame, re-rooted and refused paths, the geometry and missing-body refusals (stubbed kernel and replay), every body
    of a three-body copy checked, and the check's cost on a part of 30 steps (about 0.16 s of a 1.3 s paste, most of it
    meshing). `tests/copycheck.test.ts` (new) tests the containment, distance, boundary probe, measures, the 27 probes
    on two blocks with equal measures and the work limit. Not ported: `reassigned_body_owned_move_replays_once…` (no
    `solid.move` in NuoCAD). Sessions `tests/sessions/paste-new-moved`, `tests/sessions/paste-new-frozen`,
    `tests/sessions/paste-new-outside` and `tests/sessions/paste-new-brought` (new).
- **Tests:** `tests/cross-component-frames.test.ts` (the frame mapping: reads and writes through moved, nested, mirrored
  and repeated placements, each recorded frame, `path`, the combine refusal, pipes and sweeps across components),
  `tests/cross-component.test.ts` (a bracket in the root on a motor component's face follows an amend of the
  motor, a root fillet on the motor, a projected face, the delete's kept steps, warning, undo and cold replay, a later
  delete of the last user's component releasing them, a face emboss moved to a third component),
  `tests/step-cross-component.test.ts` (the STEP case), `tests/components.test.ts` rewritten where it expected the
  refusals, and the STEP tests without their `component.activate` of the import's component. **Sessions:**
  `tests/sessions/cross-component`, `tests/sessions/cross-component-frames` (the frame mapping), `tests/sessions/cross-component-pipes` (a pipe and a
  sweep of another component's sketches), `tests/sessions/solid-remove`, `tests/sessions/paste-new-moved`, `tests/sessions/paste-new-frozen`, `tests/sessions/paste-new-outside`, `tests/sessions/paste-new-brought` and
  `tests/sessions/step-cross-component` are new; `tests/sessions/components` lost
  its four refused calls (the golden file did not move); `step-import` and `step-import-changed-file` lost their
  activations and were recorded again: only the component of the sketch, cut and fillet steps moved, to the root.
- **Fixed after review of #78:** a join from a component with no body on a sketch on another component's face named a
  body it never made (`Body1`, held from every later body); it now joins the face's body, names none and refuses a
  `name`. A delete that kept a sketch an outside step reads marked its later Edit Sketch sessions retracted while the
  outside body still built from them; they now stay with the sketch and can be amended. An amend that adds a step to a
  `component: "active"` extension step kept by a delete is refused, as it was for one with a component of its own.
  Tests in `tests/cross-component.test.ts`; session `tests/sessions/cross-component-kept-edits` (new) replays the first
  two.

### Surfaces slice T5 (fair and match), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements the portable part of
slice **T5** of `docs/plans/2026-12-07-surfaces.md` (surface quality).

- **Two ported commands (`src/kernel/fair.ts`, `src/ops/surfacetools.ts`, `src/ops/replay.ts`, `src/ops/cadops.ts`,
  `src/kernel/replicad.ts`):**
  - `surface.fair` (`body`, `faces`, `strength`, `iterations`, `keep_edges`, `tolerance`): upstream's thin-plate
    fairing moves a B-spline face's own control points to even out its bending, none further than the tolerance (by
    default a thousandth of the body's size, written into the step). The body keeps its faces, edges and roles; a
    solid stays closed. The step's warning reports the energy before and after, as upstream's does.
  - `surface.match` (`body`, `faces`, `target`, `edges`, `order`): a surface body's face is rebuilt so its side nearest a
    chain of the target's edges lies on that chain and leaves it along the target's tangent plane, its far side kept.
    Of upstream's 25 crownings, the one that stays nearest the original surface is kept.
  - Refused by name: a face that is not a B-spline, a periodic B-spline face, a match of order g2 or g3 (upstream's
    default is g2), a target whose own faces meet at an angle along the chain, a solid body to match.
- **Fixed (T4):** a g2 side against a face in `surface.blend`, `surface.patch` and a crowned `surface.boundary` failed
  with OCCT's raw "The continuity is not G0 G1 or G2": this OCCT build reads the continuity as an order 0 to 2 and
  throws on G2. It is now refused by name (not supported yet); an uncrowned boundary still holds every order.
- **Not ported (reasons in the plan):** `surface.morph` (upstream deforms the whole B-rep through solidcore-deform,
  which this OCCT build has no modifier for), `surface.offset_curve` (it adds a linked 3D curve to a sketch, and NuoCAD's sketches hold none), `surface.midsurface` and
  `surface.midsurface_analyze` (a subsystem of its own).
- **On imported STEP shells (STEP import landed on main as #66):** an open edge of an imported shell is named by the
  face it bounds (`open:f1`, `open:f1#2`), no longer by position (`edge:<k>`, which a reference refuses), so Patch
  closes an imported tube's rims, Stitch sews it into a solid and Thicken grows it; a surface tool takes an imported
  face by its role (`f1`). `tests/surface-step.test.ts` and the recorded session `tests/sessions/surface-step`.
- **Fixed in review:** `surface.match` replays a step without an order as g1, the only order built, and has its own
  timeline icon; a surface tool's amend is built once on trial before it lands, as its first landing is.
- **Ledger and docs:** the 22 feature kinds of slices T1 to T5 (`Revolve`, `Loft`, `Sweep`, `Patch`, `Stitch`, the
  `Surface*` kinds but morph, midsurface and rebuild) are `ported`, as S1 and S2 marked theirs; the README, `docs/cad-api.md`,
  the porting guide's §6, §9 and §16 and the extensions plan's K1 and K3 name what landed.
- **Tests and sessions:** `tests/fair.test.ts` (upstream's fairing oracles), `tests/surface-fair.test.ts`,
  `tests/surface-match.test.ts` (upstream's skirt and cylinder at g1), the recorded sessions
  `tests/sessions/surface-fair` and `tests/sessions/surface-match`, the demo `demos/fairing-and-matching` (Surface
  modeling).
- **The recorded sessions' checks run in parallel:** with the surfaces slices' demos, `tests/sessions.test.ts` alone
  took 217 s locally and kept CI's check past its 15 minutes, as every recording's checks ran one after another in it.
  They are now split by kind over `tests/sessions-golden`, `-backwards`, `-undo-runtime` and `-rerecord.test.ts` (about
  50 s each, from `tests/sessions-recorded.ts`); `tests/sessions.test.ts` keeps the demos' checks, the coverage gates
  and the player's, and checks that every kind runs in exactly one part.
- **A smooth loft is measured in milliseconds (`src/kernel/replicad.ts` volumeProperties, untrimmedPatch):** a body
  whose free-form faces are all single polynomial patches (non-rational B-splines of one knot span each way, degree 8
  or less, with their natural bounds: every wall OCCT's loft builds) is integrated by fixed order instead of
  Gauss–Kronrod, which took one to several seconds a loft and about a fifth of the test suite's time. Over the 52 such
  bodies the tests measure, the two agree to 3e-15 of the volume and 2e-14 mm in the centre, so no recording moved. A
  faired patch of degree 14 (8e-10 off), a trimmed face (an emboss) and a face of several spans keep Gauss–Kronrod;
  `tests/sweep-loft.test.ts` and `tests/surface-fair.test.ts` check both against Gauss–Kronrod.
- **CI's check may run 20 minutes** (`.github/workflows/docs-check.yml`, was 15): with the surfaces slices' recordings
  it takes 12 to 13 minutes on a slow runner, and runners vary by a third from run to run.

### Surfaces slice T4 (ruled, blend, boundary, surface fillet and chamfer), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements slice **T4** of
`docs/plans/2026-12-07-surfaces.md` (the surfaces that shape across or between bodies).

- **Five ported commands (`src/ops/surfaceshape.ts`, `src/ops/replay.ts`, `src/ops/cadops.ts`, `src/kernel/replicad.ts`):**
  - `surface.ruled` (`edges`, `distance`, `mode` normal|tangent|angle|direction, `angle`, `direction`, `face`, `flip`,
    `corners: mitre`, `stays_surface`, `name`): a strip of straight rulings off a chain of a body's edges, open or
    closed, mitred at sharp corners. A ring or cone strip keeps its exact shape (as a B-spline).
  - `surface.blend` (`from`, `to`, `continuity`, `seam`, `stitch`, `name`): a surface spanning two chains of edges on
    two bodies, meeting the faces beside them at g0 or g1 (g2 is refused by name: see T5). Built by OCCT's filling with points that leave each face
    across the gap; a flat loop beside flat faces is its exact plane. `stitch` sews it onto two surface bodies.
  - `surface.boundary` (`sketch`, `curves`, `continuity`, `crown`, `samples`, `u`, `v`, `name`): a loop patch through
    2 to 4 sketch curves (two are a bridge's sides), crowned with two; or a network of u-curves (lofted) and v-curves
    crossing them, from one or several sketches.
  - `surface.fillet` (`a`, `b` as `{body, point}`, `radius`, `trim` both|first|none, `name`): each body cut where the
    other meets it, the kept pieces sewn, and every seam rounded by an exact rolling ball; one side may be a solid,
    whose face the ball rolls on and which never changes. Upstream's oracle areas hold within 1e-8.
  - `surface.chamfer` (`a`, `b`, `distance`, `distance2` or `angle`, `flip`, `trim`, `name`): the same with a flat
    bevel; the reference surface is the one whose normal at the seam points most up (most down with `flip`).
  - Refused by name: ruled round corners and far handles, blend g3, bulge, align, closed chains and stitching onto a
    solid, a boundary crown on three or four curves, a network's body edges and join, a fillet's or chamfer's
    `extend`, expressions, `body_name`. A surface fillet with `trim: none` makes one body with its rounds inside, not
    one body per seam.
- **Kernel:** `faceInside` now picks a point clear of the face's edges, so an L-shaped face resolves to one face.
- **References:** a ruled strip `ruled(<edge>)`, a blend `blend`, a boundary `boundary` with edges `boundary|side:<curve>`
  or `boundary|u1`, a round `blend(<a's face>|<b's face>)`, a bevel `chamfer(…)`.
- **Fixed in review:** a flat boundary patch or network whose side is several curves drawn against the loop kept every
  curve (OCCT's wire builder skipped one that did not meet the wire yet), and a boundary refuses a face OCCT's checker
  finds broken (`tests/sessions/extend-and-boundary-fixes`). An amend of a surface fillet or chamfer that keeps a
  side's body, or that moves `trim` to or from none, no longer refuses itself.
- **Tests and sessions:** `tests/surface-shape.test.ts` (upstream's oracle areas), the recorded session
  `tests/sessions/surface-shape`, the demo `demos/shaping-between-bodies` (Surface modeling).

### Surfaces slice T3 (sweep and loft), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Completes slice **T3** of
`docs/plans/2026-12-07-surfaces.md` (revolve, loft and sweep, each with its `solid.*` twin).

- **Three ported commands (`src/ops/sweeploft.ts`, `src/ops/replay.ts`, `src/ops/cadops.ts`, `src/kernel/replicad.ts`):**
  `solid.sweep` is the one #82 (3D sketches, W9) brought to main while this slice was in review. The rebase kept
  main's and dropped this slice's, whose `scale` and `touching` are not on it (TODOS).
  - `surface.sweep` (`sketch`, `curves`, `profiles`, `path_sketch`, `path`, `orientation`, `scale`, `stays_surface`,
    `name`): carries sketch curves along a chain of another sketch's curves into a capless surface body, from the
    path's end nearest the profile. The curves turn with the path (perpendicular), keep their direction (parallel) or
    keep their turn fixed by a direction; `scale` grows or shrinks them linearly to the end. Sharp corners are mitred.
  - `solid.loft` (`sections`, `operation`, `targets`, `touching`, `name`): a solid through one profile per section
    sketch, in order; ruled between two sections, smooth through three or more. The first or last section may be a
    sketch point (an apex). Holes are lofted through their sections and cut.
  - `surface.loft` (`sections` of curves or a profile, `faced`, `stays_surface`, `name`): a capless surface through
    one chain per section.
  - Refused by name: twist, rails, `rail_fit`, a body's edges as the path, path curves from several sketches, a body
    face as a profile or section, `tip: tangent`, centerline, connectors, `leave`, continuity, crown, `sampled_ends`,
    `new_component`, `keep_removed`, `whole_curves: false`, `body_name`.
- **Kernel:** a path whose line meets an arc at a corner is swept with OCCT's transformed transition, because OCCT's
  mitre fails there; since the rebase main's `solid.sweep` (`sweepPath`) falls back the same way, which the
  `tests/sessions/sweep-loft` drag needs. A surface sweep whose path bends tighter than the curves reach is refused.
- **References:** faces `side:<curve>` (one face per path curve, numbered by position), `start`, `end`; a surface's
  open edges `<face>|start`, `|end`, `|rim`.
- **Fixed in review:** sweep and loft sheets name their open edges by role (`start`, `end`, `rim`, `rim#2`), not by
  position, so a reference survives an amend. A loft records each section's pick as the curves of its region, so an
  earlier edit that makes another region larger no longer moves the loft to it (`tests/sessions/loft-picks`).
- **Tests and sessions:** `tests/sweep-loft.test.ts` (closed-form volumes and areas; its `solid.sweep` cases now
  check main's sweep), the recorded session `tests/sessions/sweep-loft`, the demo `demos/sweeping-and-lofting` (Solid modeling).

### Surfaces slice T3 (revolve), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements the revolve part of
slice **T3** of `docs/plans/2026-12-07-surfaces.md` (revolve, loft and sweep, each with its `solid.*` twin).

- **Two ported commands (`src/ops/revolve.ts`, `src/ops/replay.ts`, `src/ops/cadops.ts`, `src/kernel/replicad.ts`):**
  - `solid.revolve` (`sketch`, `profiles`, `axis`, `angle`, `angle2`, `direction: symmetric`, `to`, `operation`,
    `targets`, `touching`, `name`): turns a sketch's profiles about an axis in the sketch's plane. The axis is a line of
    the sketch, the sketch's x or y, a world axis, a line in space, a line of another sketch, a straight or circular
    model edge, or a cylindrical face; each is read again on replay, so the revolve follows it. `to` turns to a point,
    a plane through the axis (the first half met) or a flat face's plane. A join, cut or intersect works as an
    extrude's.
  - `surface.revolve` (`sketch`, `curves`, `profiles`, `axis`, the angles, `faced`, `stays_surface`, `name`): turns
    sketch curves into a capless surface body, a face per curve.
  - Refused by name: angle expressions, the `legacy_axis_start` convention, construction axes, cone or torus face
    axes, `to` a plane that does not hold the axis, a body face as the profile, `new_component`, `keep_removed`,
    `whole_curves: false`, `body_name`.
- **References:** faces `side:<curve>`, `start`, `end`; a full turn's seam edges `seam:<face>`.
- **Tests and sessions:** `tests/revolve.test.ts` (Pappus volumes and areas), the recorded session
  `tests/sessions/revolve`, the demo `demos/turning-profiles` (Solid modeling).

### Surfaces slice T2 (trim, untrim, extend), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements slice **T2** of
`docs/plans/2026-12-07-surfaces.md` (the surface editing tools).

- **Three ported commands (`src/ops/surfacetools.ts`, `src/ops/replay.ts`, `src/ops/cadops.ts`, `src/kernel/replicad.ts`):**
  - `surface.trim` (`body`, `keep`, and one of `plane`, `tool`, `curves` or `with` with `keep_with` and `stitch`): cuts
    a surface body and keeps the pieces on the side of a point, or the regions holding several; `with` trims two
    sheets by each other and can stitch the kept parts. `extend` on a mutual trim and the `face_normal` direction are
    refused by name.
  - `surface.untrim` (`face`, `holes`, `outer`, `in_place`, `name`): removes holes from a face (all, or one per picked
    rim edge) and with `outer` restores the face's outer boundary, in place or as a new surface body.
  - `surface.extend` (`edges`, `distance` or `up_to`, `mode` natural/tangent/curvature/law, `angle`, `neighbours`,
    `stays_surface`): grows open edges by a distance or up to a plane, a face or a whole body (a body smaller than the
    edge stops it at its nearest face's surface, upstream #31077). `up_to: "each_other"` and `extend_target` are refused
    by name.
- **References:** the three commands' faces and edges are referenceable by role (a cut edge `trim:<face>`, a strip
  `extend:<edge>`, a rebuilt edge `untrim:<face>`).
- **Fixed in review:** a mutual trim without stitch names each wall's edges by its own body, so extending the second
  wall's cut edge no longer grows the first. An extension of one sheet of a body of several keeps the others; a
  tangent or curvature extension of a closed rim goes all the way round (it spanned 15/16 of it); an edge along part
  of a side of its face grows as a trimmed edge, not the whole side (`tests/sessions/extend-and-boundary-fixes`).
- **Tests and sessions:** `tests/surface-edit.test.ts` (upstream's oracle areas), the recorded session
  `tests/sessions/surface-edit`, the demo `demos/trimming-surfaces` (Surface modeling).

### Surfaces slice T1 (the import tools), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements slice **T1** of
`docs/plans/2026-12-07-surfaces.md` (the tools for imported open shells; steps S3 and S4 were reordered into slices
T1 to T5 on 2026-12-20). The STEP cases (an imported shell patched, stitched and thickened, a tool on face `f1`) came
once STEP import was on main: see T5.

- **Five ported commands (`src/ops/surfacetools.ts`, `src/ops/replay.ts`, `src/ops/cadops.ts`, `src/kernel/replicad.ts`):**
  - `surface.stitch` (`bodies`, `tolerance`, `allow_open`, `name`): sews surface bodies into one; a shell that closes
    becomes a solid. The first body's name and identity carry on unless `name` is given; an open result warns.
  - `surface.unstitch` (`body`, `faces`, `name`): takes faces out of a body into one new body, a sheet per face.
  - `surface.reverse_normal` (`body`, `faces`): flips faces of a surface body; a solid is refused.
  - `surface.offset` (`faces`, `distance`, `chain`, `tolerance`, `stays_surface`, `name`): an offset copy of faces of
    one body, or a solid between them and the copy.
  - `surface.patch` (`sketch`/`profiles` or `edges` with `continuity` g0/g1/g2 per edge, `points`, `crown`, `name`):
    fills sketch regions or a closed loop of a body's edges; `profiles_3d`, g3 and g4 are refused by name.
- **References:** faces and edges of `surface.extrude`, `surface.thicken` and the five commands are referenceable by
  role (`NAMED_STEPS`), and can be renamed, amended, rebound and retracted as fillet edges can.
- **Thicken:** the curvature check samples a trimmed face inside its trim loops only, so a patch fill thickens. A
  join's refusal of a surface operand names Stitch beside Thicken.
- **Fixed in review:** an unstitch names an edge it opens `open:<face>` on each side, so a pick of the remaining
  body's edge no longer edits the taken body (`tests/sessions/unstitch-edge-picks`).
- **Tests and sessions:** `tests/surface-tools.test.ts`, the recorded session `tests/sessions/surface-tools`, the demo
  `demos/closing-a-shell` (Surface modeling).

### An agent starts without the app and moves into it (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. Step V10 of `docs/plans/2026-12-18-agent-views.md`, after
upstream's auto mode of `solidcraft-cli mcp`.

- **`nuocad-bridge` answers an agent before any tab is open:** a call works on a design of the bridge's own, drawn in
  software, instead of answering `Unavailable`. When a tab links, the agent's session moves into it as long as it
  changed nothing on its own design; otherwise it stays, and says so once. A session that has been in the tab stays with
  it: when the tab reloads, its calls answer `Unavailable` rather than reading a design the user does not see.
- **`nuocad-mcp` with no design file finds the open app:** it relays to the tab linked to the running
  `nuocad-bridge` (its port and credential from the bridge's state folder), or starts on a design of its own and moves
  into the tab later under the same rule. Once in the tab it reconnects to the bridge after a restart rather than
  falling back to a design of its own. `--headless` never moves.
- **`GET /mcp/status`** tells a local program whether a tab is linked.

### The bridge finds a free port, and the app finds the bridge (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. Step V9 of `docs/plans/2026-12-18-agent-views.md`, after
upstream's `control/current.port`.

- **`nuocad-bridge` takes the next free port** when its own (8765) is taken, one of the ten from there, and writes
  the port it took to `bridge-current.port` beside its state file, removed when it stops. `--port N` still takes
  exactly N.
- **`nuocad-bridge --mcp-setup` prints the running bridge's port.**
- **Preferences › Compute finds a bridge that moved:** when the bridge's address does not answer, the app asks the
  other ports of the range and offers the one where `nuocad-bridge` answers.

### The agent clicks and types for tests and debugging (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. Step V8 of `docs/plans/2026-12-18-agent-views.md`, after
upstream's `ui.click`, `ui.drag`, `ui.key`, `ui.text` and `ui.intent`.

- **A new `ui` tool sends a person's input to the open tab:** clicks, drags, keys, typed text and toolbar starts, at a
  point in the window, in the world or on the open sketch, so an agent can check what a person's clicks do. It is off
  unless the app runs in development mode or Preferences › Compute › Agent access › "Let the agent use the mouse and
  keyboard" is on.
- **Recorded sessions take input steps**, replayed in the real app in a headless Chrome (`tests/sessions/browser/`),
  so a bug a person's clicks show stays a test. A read's `tolerance` compares solved positions. The debug window's
  Export writes the agent's input as such steps.

### Long calls go on past their wait (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. Step V7 of `docs/plans/2026-12-18-agent-views.md`, after
upstream's `control.pending`, `control.cancel` and `control.running`.

- **A call the open tab has not answered in a minute keeps running** (an hour for `batch`): the agent gets the refusal
  `Running` with an id instead of `Unavailable`, and `pending` gives the call's reply once it lands. Until then the
  agent's further changes are refused `Busy`, so nothing lands unseen behind the long one; reads still answer.
- **`cancel` takes back a change still waiting its turn** behind another (from another agent, say); one already
  running finishes. An MCP client's own cancel does the same.
- **`running` lists every call the tab has not answered**, from every agent, without their parameters. The debug
  window shows such a call as running until it lands.

### The agent sees a sketch plane and compares a picture (2026-12-20)

Ports `inspect.silhouette` and `inspect.compare_picture` from solidcraft `b01cd9515700fedc2f2bc2051b472dc93859d65e`
(the pin, unchanged; the ledger rows say how each differs). Step V5 of `docs/plans/2026-12-18-agent-views.md`.

- **`sketch.picture`** (NuoCAD's own read): one sketch plane drawn square to it at a fixed mm per pixel, so an agent
  reads sketch coordinates off the pixels: the reference images on the plane at full opacity, a mm grid, the curves
  and points and their ids, a region in mm to zoom into. For an agent re-drawing a scanned plan.
- **`inspect.compare_picture`** scores the model's outline against a reference picture (a canvas, or in `nuocad-mcp`
  any PNG or JPEG file): the overlap and the gap in mm at nine stations along each edge, with the overlay as an image.
  `inspect.silhouette` gives the outline itself as numbers.
- **`read` answers pictures as images**, so an agent looks at the overlay and the sketch-plane picture as it does at
  a screenshot.
- **The tab's pictures and the software renderer's label the same entities alike**, checked by a new test that runs
  the app in a headless Chrome when one is installed. Face and edge tags (F1, E1…) are now numbered by body and index,
  so the same entity gets the same tag from either renderer; F1 is no longer the largest face.
- **A screenshot or pick right after a change shows the change:** the tab waits until it has drawn the revision the
  agent's last call made.

### nuocad.com's offer of source and its visitor wording (2026-12-20)

Two follow-ups to nuocad.com going live (PR #70), both in nuocad.com's release alone (`VITE_LEGAL_LINKS=nuocad.com`,
which `scripts/build-release.sh` sets). The dev server, `bun run build:distribution` and an embedding app are unchanged.

- **A written offer of source (LGPL 2.1 section 6(c))**: nuocad.com's `licences.txt` now carries, below its links to
  the source archives' GitHub release, Erik Unger's written offer, valid for at least three years, to give anyone who
  received NuoCAD from nuocad.com the complete corresponding source of the LGPL libraries in it (OCCT through
  replicad-opencascadejs and opencascade.js, and PlaneGCS), including any changes made for NuoCAD. The charge is no more
  than the cost of the distribution. Requests go to contact@unger.software, naming the source release. The links stay:
  they serve section 6(d), but from another site than nuocad.com, so the offer covers a strict reading of 6(d)
  (`vite.config.ts` `sourceOffer`). `scripts/build-release.sh` refuses a release without the offer. A
  `build:distribution` build carries the archives in `sources/` itself and gets no offer.
- **Visitor wording for what is not ported yet** (`src/ui/unported.ts`, `src/ui/unportedVisitor.ts`): every "not
  ported" text the app shows (disabled commands and menu rows, the Home tab and the tab's ×, the timeline's history
  marker, Rename and Suppress, the selection filter, the viewport's Chamfer and Extrude, disabled dialog options, the
  Browser's units, Emboss's help, the Pipe and Sweep dialogs' Follow Direction, and the "expressions are not ported"
  end of refused values, 3D Move's included) now comes from one table.
  nuocad.com shows plain words with no ledger states or command ids, such as "not available yet" or "Coming later:
  rolling back the history". `main.tsx` sets that table before the app mounts. Every other build keeps the developer
  wording word for word and tree-shakes the visitor table out. Agent-facing refusals in `src/ops/` are unchanged.
- **Checks**: `scripts/test.sh`'s app build checks that a plain build has neither the offer nor the visitor wording.
  The release fixture in `scripts/tests/run.sh` checks the release for both, and a stand-in build without the offer
  is refused. `tests/ui-unported.test.ts` covers both tables and the app with each.

### Parameters and expressions (step P1), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements step **P1 (parameters)**
of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` (decisions 48 to 53, section "Parameters"): milestone 3 of the
porting guide. Upstream: `crates/doc/src/expr.rs`, `crates/doc/src/text_params.rs`, `crates/doc/src/params.rs`,
`crates/engine/src/cmd/parameters.rs`, `crates/engine/src/schema/parameters.rs`.

- **The expression language (`src/ops/expr.ts`, `src/ops/words.ts`):** units, functions, constants, definitions
  (`w = 80`), renames that follow references, cycles, and text parameters' words expressions (`'STRIP-' + number(k, 0)`),
  with upstream's error wording and all 40 of expr.rs's tests (angles converted to degrees). Angles are degrees inside the
  evaluator too; only the trigonometric functions work in radians.
- **All 19 commands (decision 48):** the 13 changes (`parameters.add`, `.change`, `.rename`, `.delete`, `.favorite`,
  `.move`, `.comment`, `.group.create`, `.group.rename`, `.group.delete`, `.group.assign`, `.name_driven`, `.import`)
  are each one `op` step of the log, design-wide, as a design property step is; an amend of one is refused (a new call
  changes the parameters). The 6 reads (`parameters.list`, `.users`, `.graph`, `.export`, `.complete`, `expr.evaluate`)
  are registry commands (`src/ops/commands/parameters.ts`). A call that changes nothing appends nothing.
- **Parameters are never frozen (`src/ops/replay.ts`, `src/ops/exprFields.ts`):** replay folds every parameter step on
  the path into one table before any other step runs, then evaluates each step's expressions against it; the log keeps
  the expression text, so a change appended at the end re-evaluates every step that reads it, and undo of the change
  takes the design back. A value a change takes out of range fails its step (the call's checks run on the numbers
  replay comes to), and setting it back builds it again.
- **Expressions in values (decision 49):** the numbers of a registry extension step's values and of the registry's reads
  (`inspect.clearance`, `inspect.measure`, …), and the main fields of the hand-written tools: extrude `distance`, `distance2`, `to_offset`, `taper`, `taper2`; fillet `radius`; hole `diameter`,
  `head_gap`, `depth`, `tip_angle`, `cb_diameter`, `cb_depth`, `cs_diameter`, `cs_angle`, `head_clearance`,
  `thread_depth`; thicken `thickness`; surface extrude `distance`; the sketch dimension's `value` and
  `sketch.toggle_driven`'s `value`. An expression that does not evaluate is refused at its JSON Pointer. A definition
  typed as a value (`depth = 15`) lands `parameters.add` and the step in one unit (the result's `defined`); one the design
  already holds with that expression is only read. An amend may not read a driven dimension of a sketch after its step.
- **Rename and regeneration:** a rename (or a `name = expression` change, or a namespace group renamed) rewrites every
  step value that reads the old name with amends in the same unit, each keeping what its step decided. A change rebuilds
  every extension step whose values now come to other numbers (the result's `regenerated`); an extension step whose
  extension is not installed keeps its values, and the change's warnings name it. Delete is refused while a parameter or
  a step reads the name, naming them.
- **Replay with values from outside:** `ops.parameters.preview(changes)` works the design out with other expressions on
  a copy of the log and writes nothing (extension steps keep what they generated there; the warnings name them).
- **The app (decision 50):** a Parameters window (SOLID › CONFIGURE › Change Parameters, File › Change Parameters…;
  `src/ui/parameters.ts`, `src/ui/dialogs/ParametersDialog.tsx`) lists the parameters (favourite, name, expression,
  unit, value, comment). Each edit applies as its field is left, upstream's default mode. The window adds, deletes,
  renames, imports and exports through a text box. Every length and angle box of the extrude, fillet and hole dialogs,
  and the sketch dimension editor, takes an expression or a definition (`w = 80`) as well as a number. Groups, sorting
  and filtering, held changes with Apply and Cancel, sliders, the graph and completion under the boxes are left out (TODOS.md).
- **STEP import (merged with steps X1 and X2):** `file.insert_step`'s `body_index` takes an expression, as every builder
  step's numbers do: the step keeps the text, and a parameter change rebuilds the import (refused whole when the import
  refuses the new value). Builder commands' published schemas (the catalogue, `describe`) now say a number may be an
  expression.
- **`file.insert_step`'s `matrix` and `tolerance` (decision 53, merged with step A1):** wired as upstream has them,
  since A1 landed first. `matrix` places the import's own component in the active component, after `up`: 12 or 16
  numbers, flat or as rows, checked rigid within `tolerance` and stored made orthonormal on the component's placing
  entry. Its translation entries may be length expressions, which the step keeps as text. A parameter change moves the
  import with them, unless its placement is grounded (the design's first part is, by default) or someone moved it
  since; an amend that states the matrix places it there. A rotation entry given as text, a scale or a skew is
  refused. A builder places its own component through `CommandDef.ownPlacement`, and the schema's `real` kind marks
  the numbers that take no expression. Tests: `tests/step-import.test.ts`, the session
  `tests/sessions/step-import-placed`.
- **Found in review before landing:** a definition typed into a previewed Extrude or Hole box (`boss_h = 5`) gave the
  parameter step the id the preview had built the feature under; a parameter change rebuilt an extension step against
  its builder's output for the new values, so a key the builder stopped setting stayed; the steps of a deleted sketch, a
  cancelled Edit Sketch session or a deleted component counted as a parameter's users and could fail; a whole-number
  extension value rounded a fraction instead of refusing it; a namespace could be renamed to a parameter's name; the
  `include_model` CSV export did not guard formula-like fields.
- **Found in the pre-landing review, 2026-12-20:** a parameter whose unit is worked out from a named driven angle
  (`half = top_angle / 2`) came back from replay as a broken length, because replay folds the parameter steps before any
  sketch is measured: the log now records the unit a `parameters.add`, `change` or `import` worked out. A number
  parameter could be turned into a text parameter under the steps that read it (refused now, as upstream does). A
  CSV round trip turned a unit-less parameter into mm. The CSV formula guard let through a field that starts with a minus
  and a digit (`-1+HYPERLINK(…)`): it now skips only a whole plain number and sees through leading spaces and the
  full-width signs, as upstream's does. An import still checks only the rows it imports for errors, as upstream does;
  `parameters.change` with `changes` refuses new errors anywhere. A sketch dimension, or a `toggle_driven` value, took a
  parameter of the other kind in the dimension's own unit (`W`, a length, on an angle dimension as degrees): it is
  refused at the call and fails the step on replay; an amend that makes it measure the other kind is judged by what it
  measures then. A retract of a `parameters.*` step went around the checks a
  `parameters.delete` makes and failed the steps that read the name: refused now, as an amend is. An import worked the
  whole table out again for every row (5,000 rows took about 50 s), and the list read searched every reference for each
  row and every name for cycles: both are one pass now, and an import reads at most 16 MiB. An import's rows apply in
  dependency order, as upstream's do (`params_import_order.rs`), so a row may read one further down, and rows that read
  each other are refused as "circular parameter references in import". A parameter named like an
  Object.prototype member (`constructor`, `toString`) was read as a member of a group it isn't in.
- **Acceptance (the workshop plate's oracle cases 85 and 86, copied from upstream):** the plate whose sketch dimensions,
  extrude and bores are parameters builds to upstream's analytic values at `width` 100 and at `bore1_d` 12, and the plate
  built at 80 (or 10) and changed in one `parameters.change` measures the same (`tests/oracle.test.ts`). The recipe
  translator skips a coincident the sketch already holds, as upstream answers it (`existing`), in its DIALECT list.

**Where NuoCAD differs (each also in the ledger's notes):**
- Names only where someone gives them (decision 51): no `d1`, `d2`, … model parameters for feature inputs and sketch
  dimensions, so `filter: sketch | feature | model` lists only named driven dimensions.
- A parameter's unit for a length is `mm` and for an angle `deg` (porting guide §5); `in`, `cm`, `rad`, … are refused as
  a parameter's unit, while an expression may still say `1 in`. `expr.evaluate` answers an angle in degrees (upstream:
  radians).
- `parameters.export`'s and `parameters.import`'s `path` are refused (the runtime holds no files: the host's file tool
  writes or reads `text`); `parameters.group.create`'s `id` is refused (group ids are minted per design from 1).
- No configurations: `switched` is always empty. parameters.change's batch `changed` is `changed_values` (every result's
  `changed` is the change report). The warn parameter-check mode (`param_warnings`) is not ported.
- A text parameter may be moved among the user parameters (upstream moves number parameters only).
- `file.insert_step`'s placement follows a parameter by an amend of the import component's placing entry, where upstream
  records an expressed move on the occurrence; the reply has no `transform`.

### The Pipe and Sweep dialogs and the 3D sketches demo, ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (ledger pin, v0.67.0). Plan:
`docs/plans/2026-12-18-3d-sketches.md`, step W9: the dialogs of the pipe and the sweep below (ui-egui `dialogs.rs:312`
and `:4806`, `dialogs_sweep.rs`, `dialogs_targets.rs`).

- **Pipe** (SOLID › CREATE): Path, the curves and 3D curves of one sketch clicked in order along the path (a second
  click takes one out); Diameter (5 mm); Type, Solid or Hollow, with Wall for a hollow pipe (what Wall holds stays while
  Solid, as upstream); Operation; Target Bodies for Join, Cut and Intersect (none picked: All). Nothing is picked when it
  opens, as upstream. It says "select the path first", "the path curves must be in one sketch" and "type a wall thickness
  for a hollow pipe" as upstream does.
- **Sweep** (SOLID › CREATE): Profile, closed regions of one sketch (a region of another sketch starts over there);
  Path, curves and 3D curves of any sketch but the profile's, in click order, sent as `{sketch, curve}` where they are
  not of the first curve's sketch; Orientation, Turn with Path or Keep as Drawn (Follow Direction as an edited step
  holds it: its Direction pick is not ported); Operation, Join once the active component has a body, else New Body, as
  upstream starts it; Target Bodies.
- **Edit Pipe and Edit Sweep** from the timeline open the step with what it holds (the path as later cuts left it, a
  curve its sketch no longer has left out to be picked again) and OK amends it. Both preview live, as the other
  dialogs do; picks light on the sketches they come from.
- **The `pipes-and-sweeps` demo** (Help › Demos…, group 3D sketches): a towel rail on a wall plate, its route drawn in
  a 3D sketch with 3D Line, 3D Arc, 3D Point and both 3D splines, piped hollow and solid, and a brace swept along a 3D
  spline. The demo track shows the Pipe and Sweep cards and points at the path curves.
- **Tests:** `tests/ui-pipe-sweep.test.ts` (the calls the dialogs make, the refusals, the edits, picking curves, 3D
  curves and regions by where they are on screen), the demo's checks in `tests/sessions.test.ts`.

### Sweeps along planar and 3D curves (the second part of step W9 of the 3D sketches plan), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (ledger pin, v0.67.0). Plan:
`docs/plans/2026-12-18-3d-sketches.md`, step W9 (the consumers of 3D curves), on the pipe's path model below.

- **`solid.sweep`** (`sketch`, `profiles`, `path_sketch`, `path`, `orientation`, `operation`, `targets`, `name`; the
  `Sweep` feature): a sketch's profiles, picked as an extrude picks them, swept along planar curves and 3D wires of
  `path_sketch`, or `{sketch, curve}` for a curve of another sketch (upstream #16168). The path runs from the end
  nearest the first profile's centroid, and the profile is swept where it lies. A closed path of one sketch's planar
  curves starts where the profile's plane crosses it (upstream from_profile_on_closed_path, #3345). `orientation`:
  perpendicular (the default), parallel (any case), or a direction as [x, y, z], {x, y, z} or {direction}. New body,
  join, cut or intersect with targets, as extrude. Faces as an extrude's: `start`, `end`, `side:<curve>`. Sketches are
  recorded by step id, so renames keep the sweep; a Break or Trim of a path curve is followed.
- **Refused** as upstream: an unknown orientation, a zero one, one along the path, a parallel sweep along a path that
  turns into the profile's plane, an unknown path curve, a malformed path entry, a curve listed twice. Not ported yet,
  each refused by name: a body face as the profile (`face`), a path of body edges, `twist`, `scale`, guide rails,
  `whole_curves`, `keep_removed`, `new_component`.
- **A pipe's path as later cuts left it** is now shown under `path` (it showed under `curves`), and an amend that sends
  that list back changes nothing, as an engrave's does. A sweep's `{sketch, curve}` entries show their pieces in the
  same form.
- **Review fixes for pipes and sweeps:** an amend of the path after a Break takes the pieces it names (the cuts it saw
  are recorded, as a surface extrude's amend records them); an amend names sketches by step id as the op does; an
  amend between a new body and a cut drops or gives the body name as an extrude's amend does; a sweep that would close
  round no volume (a section far off a ring path) is refused, measured against the body's area rather than an absolute
  1e-18 mm³; a curve named both bare and as `{sketch: path_sketch, curve}` counts as listed twice; moving a sweep cut
  into another component than the body it cut is refused, as for an extrude's cut.
- **Tests:** `tests/sweep.test.ts` (sweep_options_tests.rs and sketch_3d_frame_tests.rs oracles: a circle and a square
  up a line, parallel and directed along a leaning line, a path across two sketches, round a closed rounded rectangle
  from the profile, a groove turned into a rib and back, a circle along a 3D line, the refusals), the recording
  `tests/sessions/sweeps`.

### Pipes along planar and 3D curves (the first part of step W9 of the 3D sketches plan), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (ledger pin, v0.67.0). Plan:
`docs/plans/2026-12-18-3d-sketches.md`, step W9 (the consumers of 3D curves), whose first part is `solid.pipe` and
`solid.sweep` on one path model; `solid.sweep` comes next.

- **The kernel's path** (`src/kernel/spacePath.ts`, `GeometryKernel.sweepPath`): a `SpacePath` of world lines, exact
  arcs and (rational) Bézier pieces, and a section (a frame, an outline and holes) swept along it by OCCT's
  MakePipeShell with mitred corners. Orientations: `perpendicular` (the section turns with the path, corrected
  Frenet), `parallel` (it keeps its plane; refused where the path comes within 5° of that plane, as upstream) and a
  fixed `direction` (binormal mode). Each loop is swept on its own and the holes are cut, so a hole's walls keep their
  own role. Refused with upstream's wording: an empty or over-long path (1 to 1000 pieces), a path piece with no
  direction, a section lying along the path where it starts, a sweep that crosses itself.
- **The path resolver** (`src/ops/spacePath.ts`, upstream's `path_points`): planar curves (lines, arcs, circles,
  splines as Bézier pieces) and 3D curves of one sketch, listed in any order, chained end to end. 3D curves join within
  1e-3 and are walked from the free end; planar ones within 1e-5 in upstream's chain order, the first curve running
  toward the second. Fit point splines are upstream's Catmull–Rom Béziers, control point splines their Bézier spans.
- **`solid.pipe`** (`path_sketch`, `path`, `diameter`, `wall`, `operation`, `targets`, `name`; the `Pipe` feature): a
  round section at the path's start, square to it; `wall` makes it a tube. New body, join, cut or intersect, with
  targets, as extrude. Faces: `start`, `end`, `side` and `inner`. It follows a renamed or split sketch, an amended
  diameter, and the moved and deleted bodies before it. Refused as upstream: `diameter` not positive, a wall as thick
  as the radius, an unknown curve ("unknown path curve"), curves that do not meet. Not ported yet: a path of model
  edges (`path_body`, `path_edges`), `keep_removed`, `new_component`, `participants`.
- **Measures:** a body with a rational B-spline face (a sweep's wall along a curve) is integrated by fixed-order Gauss,
  which matches Gauss–Kronrod to 1e-7 there at a thousandth of its time; wrapped emboss faces keep Gauss–Kronrod.
- **Not ported yet:** OCCT cannot mitre a section drawn slanted to its path at many corners (upstream assembles its
  own mitres); such a sweep along more than two pieces is refused with its own message. The Pipe dialog comes later
  (TODOS.md).
- **Tests:** `tests/sweep-path.test.ts` (the kernel against upstream's oracles: an L, a torus, an arc, a square with a
  hole, the three orientations, a cubic Bézier, the refusals), `tests/pipe.test.ts` (sketch_ux_tests.rs, tests.rs and
  sketch_3d_frame_tests.rs oracles: a placed hollow pipe, line–arc–line, a groove cut, 3D lines, arcs and splines, a
  planar and a 3D curve chained, amend and undo, the refusals), the recording `tests/sessions/pipes`.

### The 3D half of sketch Move/Copy (step W2 of the 3D sketches plan), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (ledger pin, v0.67.0). Plan:
`docs/plans/2026-12-18-3d-sketches.md`.

- **World Move/Copy** (`sketch.move` with `spatial: {center, rotation, translate}`, `src/sketch/spatialMove.ts`): turns
  about world X, then Y, then Z (degrees) through `center`, then a shift. A motion that keeps the sketch plane is the
  planar move, so constraints, dimensions and profiles stay. Any other motion makes the picked planar curves and points
  3D curves under their own ids: a line keeps its two points (and is joined where it meets others), an arc, circle,
  ellipse or spline keeps its exact shape (circle frames and rational Bézier pieces, plan D4) with no fit points, so
  no 3D constraint holds it. The planar originals go, and the reply lists the constraints they took along in `released`
  (upstream's kind names) and `removed_constraints`, and the promoted ids in `promoted`; a copy mints `w`/`q` ids and
  keeps the originals. 3D curves and drawn points (`l1@0`) in the pick move rigidly in the same step; the sketch turns
  3D. Refused as upstream refuses: a planar key beside `spatial`, unknown or null keys, construction, linked, offset and
  pattern curves, fixed geometry (a copy of it is fine), a point whose curves are not picked, copying drawn points.
- **The planar form's `z`** (in a 3D sketch): moves the picks along the sketch normal after the turn and the shift.
  Lines, arcs (as drawn 3-point arcs), open fit point splines and lone points become drawn 3D curves under new ids; a
  point picked on curves that are not lifted bends them; circles, ellipses, control point and closed splines and an
  arc's centre are refused with upstream's wording; drawn 3D picks move with the rest.
- **Replay:** a move runs again on every replay; a copy records the 3D curves it made. The memo of a 3D edit keys on
  the sketch's plane and its component's placement.
- **Not sent:** upstream's `curves` list (NuoCAD's reply names new 3D curves in `created.wires`), `released` and `added`
  for the planar form, `{x, y, z}` objects for the world form's coordinates.
- **In the app** (`src/ui/dialogs/sketchMove3d.ts`, `src/ui/viewport/Triad.tsx`, as upstream's sketch_move_ui.rs and
  gizmo.rs): Move/Copy's **3D Manipulator** toggle swaps the plane's fields for X, Y and Z Distance and X, Y and Z
  Rotation about the world axes, with upstream's note, and its call is `spatial` with all three keys. On the canvas the
  world triad: X, Y and Z arrows, the three squares, the ball in the view's plane and, unless Move Anchor is on, the
  X, Y and Z rings; distances snap to a tenth of the sketch grid with Snap on and turns to 5°, a ring's turn going on
  top of the turn so far and written back as the three angles. The pivot is the middle of the picks (3D curves too) until
  a Center is picked (the handles go to it), the anchor moves or a handle is dragged. Move Anchor places the handles in
  space: Anchor X, Y and Z, a click or a drag onto a line as the sketch shows it (its ends and middle first), else the
  sketch grid. In a sketch with 3D on, **Z Distance** (the planar `z`) shows, and the plane's handles get the Z arrow,
  the XZ and YZ squares and a ball moving in the view's plane. NuoCAD's differences: Move Anchor serves both forms
  (upstream has it in the 3D Manipulator only), From and To hide while the 3D Manipulator is on (they fill the plane
  form only), a still pose is refused in the dialog (the command's in-plane shortcut refuses it), the pivot follows the
  picks until the first drag (upstream fixes it once the picks are known), and ring angles are written to 1e-9°.
- **Tests:** `tests/sketch-move-3d.test.ts` (upstream's oracles: the lifted rectangle, the in-plane shortcut, a second
  move, the exact circle and arc, copies, fixed geometry, splines and ellipses, every `z` case, the refusals), the
  recording `tests/sessions/sketch-move-3d`; in the app `tests/ui-sketch-move-3d.test.ts` (turns, the anchor, the
  call and the wire it makes, Z Distance) and `tests/sketch-move-triad-overlay.test.ts` (the X ring's 5° steps, the Z
  arrows).

### 3D sketch curves (step W1 of the 3D sketches plan), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (ledger pin, v0.67.0). Plan:
`docs/plans/2026-12-18-3d-sketches.md`, whose owner questions were answered as upstream on 2026-12-20.

- **3D curves on the ordinary sketch** (upstream's wires, `src/sketch/wire.ts`, `src/sketch/wireGeom.ts`): a 3D point
  (`q<n>`), lines, exact arcs through three points, fit point splines (centripetal Catmull–Rom, 24 samples a span) and
  cubic control point splines, kept in the sketch's component's coordinates (world at the root). They stay where they
  are when the sketch's plane moves. Ends that meet are joined by Coincident 3D constraints (`k<n>`); a deleted joint
  is not made again. The planar solver never reads them; the 3D solver is step W4.
- **Commands:** `sketch.create3d` (a sketch on XY with 3D on, logged as a `sketch.create` and a `sketch.options` that
  one undo takes back), `sketch.options` (`sketch_3d`, `grid`), `sketch.point3d`, `sketch.line3d` (one wire a segment),
  `sketch.arc3d`, `sketch.spline3d`, `sketch.spline3d.control_point`. The drawing commands are refused (`Disabled`,
  upstream's wording) in a sketch with 3D off. `sketch.delete` takes wires and 3D constraints; the reply's
  `created.wires` names new wires; `sketch.inspect` lists `wires`, `wire_constraints`, `world_plane` and `options`.
- **In the app:** 3D Sketch in Create's menu opens a 3D sketch at once (no plane to pick, the view stays). The 3D curves
  draw as the sketch's own lines, in `sketch` while it is edited and `sketch_fixed` once finished. Its drawn points are
  6 px squares, and a control point spline's control polygon is dashed. A click picks a curve or a 3D point, and Delete
  removes it. The Sketch Palette has a 3D Sketch box, and the Sketch Grid also hides when the sketch's own option hides it.
  The 3D drawing tools are step W3; until then the curves are drawn through MCP.
- **Replay:** a step records the wires it drew and its joints in its decision, and a replay or amend places them as
  recorded under their ids. The sketch's hash covers wires, 3D constraints and options. The golden fingerprint lists a
  sketch's wires and 3D constraints when it has any.
- **Refused for now:** points as `{x, y, z}` and coordinates as expressions; the display options of `sketch.options`
  and its read form (`sketch.inspect` reads the options); `planar_dof`, `wires_solve` and `profiles_3d`.
- **Tests:** `tests/sketch-3d.test.ts` (upstream's oracles for arcs, control splines, joints, refusals, delete, inspect,
  amend and cold replay), `tests/ui-sketch-3d.test.ts` (the toolbar, picking, Delete, control polygons, the grid), the recording `tests/sessions/sketch-3d`, hostile-params seeds for every new command.

### Appearances (steps AP1 to AP3), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements steps **AP1
(appearances)**, **AP2 (3MF colours)** and **AP3 (STEP colours both ways)** of
`docs/plans/2026-11-18-extensions-mesh-assemblies.md` (owner decisions 58 to 60, 2026-12-20).

- **Scope:** the ledger's scope takes the `appearance.*` namespace (10 ids; 565 in scope with the bill of materials' `assembly.bom`); `library.*` and the PBR
  finishes stay out (decisions 58 and 60). Porting guide §1, `docs/design.md`, `docs/cad-api.md` updated.
- **Commands (`src/ops/appearance.ts`, `src/ops/appearance-params.ts`, `src/ops/cadops.ts`):**
  - `appearance.assign`, `.paste` and `.replace` are property steps, as `document.metadata.set` is: one root-scope log
    entry each, no timeline row, amend refused, and a call that changes nothing lands nothing (upstream's "setting a
    value it already has adds no undo step").
  - Bodies are bound by the step that made them, so a rename keeps the look (owner rule of 2026-12-10). Faces are
    bound by `{step, role}` (or a point, with its body), components by id.
  - A look is a library name (upstream's twenty plain looks, `library.rs`), or a colour with an opacity (Custom), or a
    colour under a name. `appearance: null` clears back down the chain. Upstream's refusal texts are kept; PBR
    finishes and starter recipes are refused naming decision 60.
- **Reads (`src/ops/commands/appearance.ts`):** `appearance.library`, `.list` (in-design looks grouped, a body's
  resolved look and its faces'), `.chain` (face, body, component, material), `.copy` (kept for `.paste` in the
  session, never in the log), `.pick_up`, `.paint` and `.favorite`.
- **Replay (`src/ops/replay.ts`):** `state.appearances` and `state.looks` (each body's resolved look and its faces'). A
  face look follows its face through later features; a face split by a cut keeps the look on every piece (upstream's
  "a slot cut across a painted top leaves both halves painted").
- **Viewport (`src/ui/viewport/looks.ts`, `scene.tsx`):** each face in its own look, else its body's, else the theme
  colour. A see-through look (opacity under 0.999) is drawn after the opaque faces, back faces first, without depth
  writes, at an alpha of at least 0.05, as upstream's Glass class.
- **Appearance dialog (`src/ui/appearanceDialog.ts`, `src/ui/dialogs/AppearanceDialog.tsx`):** SOLID › MODIFY ›
  Appearance (A). It opens on the selection: faces when only faces are selected, else bodies. Apply to Bodies or
  Faces, a library look or a colour and opacity, a live preview, OK, and Remove Override.
- **3MF colours (`src/ops/threemf.ts`, `file.save_mesh`):** base material group 1 with each body's look (0.7 grey
  when only its faces have one) and one entry per face with a look, `#RRGGBB` plus `AA` when see-through; `pid` and
  `pindex` on coloured objects, `pid` and `p1` on the triangles of a face with a look. An STL carries none. With A1's
  placements each placement's object takes its body's look.
- **STEP colours (`file.export_step`, `file.insert_step`; upstream `step_out.rs` export_body, `step_in` find_colour and
  dress_with, `appearance.rs` display_look_with_look and imported_face_colors):**
  - Export writes the look each body and face shows as a surface colour of its solid or its `ADVANCED_FACE`, with
    `SURFACE_STYLE_TRANSPARENT` when see-through, through OCCT's `XCAFDoc_ColorTool`. OCCT takes linear colours and
    writes sRGB, so a look is made linear first and the file holds its own values. Each `COLOUR_RGB` carries its look's
    name (a plain Custom colour names none), so an import calls it the same. The looks go into every shape of the file
    A1 writes: an assembly's part (once, however often it is placed), `structure: products` and listed bodies written
    flat, each placement's solid in its body's look; an assembly import brings them back onto its parts.
  - Import reads the colours from the file's text (decision 59: replicad-opencascadejs binds no `STEPCAFControl_Reader`):
    `STYLED_ITEM` and `OVER_RIDING_STYLED_ITEM` down to `COLOUR_RGB` or a pre-defined colour, its name and its
    transparency, the first style of an item winning; a face by its place in its solid's shells, the order the kernel
    reads it in (a body whose face count differs from the file's list gets no face colours). A colour without a name is
    `Custom(R,G,B)` or `Custom(R,G,B,opacity)`, as upstream calls it.
  - The file's colours are a fallback outside the chain, as upstream's: a body or component look of the design hides
    the body colour, a body look of the design hides the face colours too, and a face look beats a face colour. A face
    colour follows its face through later steps by its role (`f1`, `f2`…). `appearance.list` lists them with source
    `imported`, and `.pick_up` and `.copy` give the shown colour when the chain holds none.
- **Found in the 2026-12-20 ship review (Claude and Codex readers), fixed before landing:**
  - Agent pictures (`src/view/render.ts`) draw the looks as the viewport does.
  - A face look covers every piece of a face a later step splits, wherever the cut runs, and a clear on any piece
    takes it away.
  - A face look picked on an imported body records the file it was picked on: replacing the file makes the look step
    a conflict, which a rebind to the face meant or a retract answers.
  - A component name the root shares is refused as ambiguous.
  - Each runtime client keeps its own `appearance.copy` clipboard.
  - Reads answer with copies of the design's looks.
  - `appearance.chain` leaves a file's face colour out of the face step.
  - STEP export names each colour by the look of the item it styles, so two looks of one colour keep their names, and
    it never rewrites text inside a string.
  - STEP import paints each shell of a multi-shell surface model, skips comments among style parameters, and reads a
    style nested past any depth as no colour instead of overflowing the stack.
  - The Appearance dialog keeps a named look's name and lands nothing when OK accepts what it opened on.
- **Tests and recordings:** `tests/appearance.test.ts` (upstream's oracle cases, including `face_colours_and_alpha`),
  `tests/step-colours.test.ts` (upstream's colour name cases, a round trip, and looks on placed parts in STEP and 3MF), `tests/ui-appearance.test.ts`, the
  sessions `tests/sessions/appearances`, `tests/sessions/appearance-split-face` and `tests/sessions/step-colours`, and the components demo, which now gives
  its parts their looks (`appearance.paste` is listed in `DEMO_UNCOVERED`: it needs the `appearance.copy` read first,
  and a demo holds no read).
- **Other:** `src/ui/generated/commands.json` regenerated, which also brought in the three
  `assembly.intended_contact.*` entries that the 2026-12-18 scope change had not regenerated. A NuoCAD icon for
  `favorite_look`, whose upstream master is under the brand licence.

### Occurrences (step A1) and STEP assemblies, ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements step **A1
(occurrences)** of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, with the owner's decisions of 2026-12-20:
mirroring is upstream's `component.mirror` in place of decision 23's reflected placement (decision 46), and a move
amends the entry that placed the occurrence rather than adding a step (decision 47). The plan's "Occurrences (A1)"
says how it works.

- **Placements (`src/ops/occurrences.ts`, `src/geom/placement.ts`, `src/ops/replay.ts`):** a component is placed
  once by its `component.create` entry (which takes `transform`, `grounded` and `parent_path` now) and again by each
  `occurrence.copy` entry; each place in the world is a path of occurrences, its matrix the product along it.
  Occurrences are named `<component>:<n>` and numbered in log order; the design's first part is grounded by default.
  `GeometryKernel.transform` moves or reflects a body (`BRepBuilderAPI_Transform`).
- **Commands:** `occurrence.copy` (translate, `in_place`, a `parent`, or NuoCAD's outright `transform`),
  `occurrence.move` (local and world space, axis and angle about an origin, `matrix` checked rigid within `tolerance`,
  `to` and `to_matrix`, `move_grounded`; a plain-number angle is degrees, as every NuoCAD angle, where upstream reads
  radians and adds an `angle_note`), `occurrence.ground`, `occurrence.reparent` (keeps the world position),
  `component.paste_new` (the component's steps copied under new ids
  in one unit), `component.mirror` (as instance, the symmetry found on the part's own mid-plane; as opposite hand, a
  new `<name> (mirror)` part), the NuoCAD-own step `component.mirror.body` it writes per body, the read
  `occurrence.properties` (`src/ops/commands/occurrence.properties.ts`) and `component.activate`'s `occurrence` and
  `path` (the active placement). Refused with their reason: `capture: false`, `keep_joints`, `until_contact`, length
  expressions, `with`, `about`, and moving a mirror placement.
- **Reads that changed:** `component.properties` measures a component where its first placement puts it and the design
  with every placement (a body row per place, with its `path`); `component.list` gives each component's
  `occurrences`, `active_path` and an empty `pending_moves`; `getState()` has `occurrences`, `instances` and
  `activePath`; `file.save_mesh` writes every placement of a body, each row naming its placement.
- **Guards:** `component.move_bodies` and `.move_features` refuse to move geometry between components that stand in
  different places or out of one placed more than once.
- **App:** the runtime draws a body once per place (`BodyView.placement` marks the further ones), its mesh and pick
  points moved there, and a component's sketches at its active placement; the browser lists each component's
  Placements with Activate Placement, Move…, Ground, Copy Instance, Paste New, Mirror and Move to; the Move dialog
  (`src/ui/dialogs/MoveOccurrenceDialog.tsx`) previews `occurrence.move`.
- **Tests and recordings:** `tests/occurrences.test.ts`; the session `tests/sessions/occurrences`; the components demo
  gains a bolt placed four times by Copy Instance and Mirror and a hook mirrored as the opposite hand. The golden
  files fingerprint placements now, so `tests/sessions/components.golden.json` and `demos/components.golden.json`
  were written again (the same designs, with their placements added).
- **STEP assemblies** (the plan's "STEP assemblies (after A1)", upstream `file.rs` `export_step`/`insert_step` and
  `crates/io` `step_assembly_with_options`): `file.export_step` writes a design with components as an assembly, a
  product per component (its bodies once, in its own frame) and a NEXT_ASSEMBLY_USAGE_OCCURRENCE per placement named
  `<component>:<n>` (`instance_suffix: false`: `<component>`), through OCCT's XCAF writer
  (`ReplicadKernel.writeStepAssembly`); `structure: products` writes a product per body; listed `bodies` write flat,
  each where every placement puts it; the reply's `structure` says which. `file.insert_step` brings an assembly in as
  nested components, a part placed several times as one component with an `occurrence.copy` per further placement and
  its bodies once in their part's frame (`file.import_body` `frame: part`); `flatten: true` brings it in flat as before.
  replicad-opencascadejs 1.2.1 binds no `STEPCAFControl_Reader` (nor `TopoDS_Iterator`), so the tree is read from the
  file's text (`src/ops/stepAssembly.ts`) and checked against OCCT's placed bodies (`StepShape.location`, a new
  `readStep` frame `part`); a tree it cannot follow comes in flat with a warning. NuoCAD's own builders may generate
  `component.create` and `occurrence.copy`, in components they made (`GeneratedStep.component`, `$<local>` params).
  Tests: `tests/step-assembly.test.ts` (with step-conformance's CC0 `cylinder_twice.step`, `tests/fixtures/step/`), the
  session `tests/sessions/step-assembly`. The three STEP sessions from X2 were recorded again: their golden files now
  list the import's placement (`Fixture:1`, grounded), with every other value unchanged.
- **Checks see the world** (`src/ops/worldBodies.ts`, upstream `world_state`/`body_frames`): `inspect.interference`,
  `inspect.clearance`, `inspect.gap` and the requirements measure every body where each of its placements puts it.
  A body's first place keeps its name; a further one is `<body> (<path>)`, its occurrences joined by "/" as upstream's
  `placed_name` (`Shaft (Hinge:2/Pin:1)`), the same label `file.save_mesh` and `file.export_step` give it.
  Interference's `a_part`/`b_part` name each side's place, and `skip_within` follows upstream's `skip_keeps_pair`. A
  requirement holds over every pair of places within one copy of the part both sit in, its verdict the worst pair's. A
  saved intended contact excuses only the first placements it names, a Combine every placement (upstream
  `Intents::why`), so a copy that runs into another reads as unintended.
- **Deleting a component** keeps a part made inside it that is also placed outside it, with what it holds, and moves
  it up to where the deleted one sat; only its placements inside go (upstream `component_removal.rs`
  `components_kept_by_outside_placements`).
- **Review fixes:** a rebuild compares a stored placement within 1e-9, as a transform made orthonormal twice moves in
  its last bits, and reads a left-out transform as the identity, so a revised STEP file still moves a part turned at an
  oblique angle or placed at the origin; `component.create`'s `parent_path` is resolved and checked; only `parent` and
  `component` are read as `$<local>` references, so a part named like one keeps its name; the placed-mesh and
  placed-body caches keep the live places plus 16.
- **With the bill of materials (L5, merged from `main`):** `assembly.bom` counts a part once per placement, as
  upstream's walk over occurrences (`src/ops/bom.ts`; L5's "a count is a number of components" held until A1). An
  assembly's STEP export gives each component's product its part number, description and revision, the root product
  the design's (main's product data took them only for one product); a 3MF object per placement carries its body's
  part number; `component.create` takes `bom_quantity` and `virtual` with the placement keys.
- **Code review fixes:** a call on a part that stands in several places, because its parent is placed more than once,
  asks for `path` where the place matters (`occurrence.move` in world space, `occurrence.reparent`, an in-place
  `occurrence.copy` or `component.paste_new`); `parent_path` is refused for the design itself; `component.paste_new`
  renames the copy's operands (`target`, `tools`, `targets`, `bodies`) with its bodies and keeps `<name> (copy)` within
  the name limit; a transform may be given flat (12 or 16 numbers) or as rows; a STEP export is an assembly only when a
  placed component holds bodies; the browser and the menus reach Move, Ground, Place Again, Paste New and Properties.
- **With mesh bodies (M2, M3 and M5, merged from `main`):** a mesh body in a STEP assembly comes in in its part's frame
  and goes out once per part, as tessellated geometry, like a B-rep body; `file.save_mesh` checks each placement for
  32-bit float loss where it stands, since a float's resolution falls with the distance from the origin; every placed
  copy of a mesh body is marked `mesh` for the app. The two occurrence decisions are numbered 46 and 47, after the mesh
  decisions 42 to 45.

### A smooth-scrolling mouse wheel can zoom, ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin), upstream 0efc31d7d3 (#16464,
2026-11-21). No ledger row moves: it is UI only.

Browsers do not say whether a wheel event comes from a mouse or a trackpad. The viewport guesses (gestures.ts, since
#28): a small vertical step is a two-finger swipe and pans, a step of 40 px or more is a wheel notch and zooms. A mouse
whose wheel scrolls smoothly (Logitech MX and the like, or smoothing turned on in the system) sends the small steps a
swipe does, so its wheel panned the view where its owner expected a zoom.

- **Preferences › Navigation › Wheel and trackpad › Scroll wheel in the browser:** Automatic (the default, as before),
  Always zoom (every vertical step with no key held zooms, a smooth wheel too; Shift+swipe still orbits and Alt+swipe
  pans) and Always pan (as Automatic, never asked). Stored under upstream's key `browser_scroll_wheel`.
- **A one-time notice** above the nav bar, on Automatic, when the first scrolls in the view look like a steady mouse
  wheel: "Make the wheel zoom" sets Always zoom, "Don't ask again" and the close never ask again
  (`browser_wheel_hint_dismissed`, no row of its own; Navigation's Restore page defaults asks again). Unanswered, it
  goes after 30 s for this visit only; the pointer on it holds it, and a ring around the close counts down. The
  detector (`src/ui/viewport/wheelHint.ts`, wheel_hint.rs) takes the browser's legacy `wheelDeltaY` first (a notched
  wheel reports multiples of 120 that are not `-3 × deltaY`, which a trackpad reports; Chrome and Safari have it,
  Firefox does not), then the timing: four same-size steps 4 to 40 ms apart within 20% of the first gap. A step that
  drifts, comes unevenly, moves sideways or has a key held is a swipe, and after three swipes it stops looking, so a
  trackpad user is never asked. Nothing changes how the view moves until the user answers.
- Not ported: upstream's Windows touchpad fix of the desktop app (155c077966, #15353), which the browser does not
  need. No agent reaches the setting yet, as no preference has an MCP route (TODOS "Upstream changes found at
  b01cd951"). Checked with `tests/wheel-hint.test.ts` (upstream's detector, routing and notice tests, in ms), not yet
  with a real smooth-scrolling mouse.

### Mesh bodies, mesh import and mesh bodies in STEP (steps M2, M3 and M5), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements steps **M2 (mesh
bodies)**, **M3 (mesh import)** and **M5 (mesh bodies in STEP)** of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`,
with the owner's decisions 42 to 45 of 2026-12-20: the design stores the mesh file and imports it again on every replay
(42); STL, OBJ, PLY, 3MF, glTF and GLB, a glTF flat (43); `mesh.convert` makes the faceted solid only, and
`file.stl_to_step` goes through it (44); a unit is required for a file that does not state one (45).

- **Mesh bodies (`src/mesh/`, `src/kernel/meshbody.ts`):** a closed triangle mesh is a `MeshBody`, an open one a
  `MeshSurface` (upstream's `mesh_surface`), kept as welded, oriented triangles beside the B-rep bodies. Measure counts
  triangles as faces and volume only when closed; the viewport draws them with smooth regions split at 30°; a picked
  face selects the body. Fillet, booleans, thicken, a sketch on a face and distance refuse a mesh body in upstream's
  words; clearance and interference list a pair with a mesh body as unchecked, with the reason. STL and 3MF export
  (`file.save_mesh`) write mesh bodies as they are, and refuse a body (a mesh body or a solid) that is no closed solid
  at the file's 32-bit float precision, naming it (a body thinner than a float resolves that far from the origin
  flattens, and upstream writes it as an open surface without a word).
- **`file.insert_mesh` and `file.import_mesh` (`src/ops/commands/file.insert_mesh.ts`, `src/ops/replay.ts`):** an owner
  step as `file.insert_step` is: a component of its own named after the file, one locked `file.import_mesh` step per
  mesh. The file is a design asset (`assets/<sha256>.<ext>`, deflated in the project file unless it is a 3MF), read
  again on every replay. `units` (mm, cm, m, in, ft) is required for STL, OBJ and PLY (upstream takes millimetres) and
  overrides the unit a 3MF or glTF states (decision 45; upstream refuses it there); `gap` (0 to 10 mm) is required (decision 14: 0 joins only equal
  points, upstream's rule); `up` for glTF. An open mesh comes in as a mesh surface, its step warning of the open edges
  and where the first are. App: Insert › Mesh… with a dialog that previews each mesh's kind, size and triangles for
  the unit and gap chosen, the unit a 3MF or glTF states as its default. MCP: a mesh file path is read into the
  design's assets and names the import. The import's warnings (a build item naming no object, a mesh the weld
  emptied) come back in the result.
- **Files built to hang a reader are refused:** each reader bounds its work, not only its triangles: a file holds at
  most 5 million triangles and points (upstream 20 million: a V8 Map, in Chrome and Node, holds 2^24 entries, and the
  import's edge checks keep one per triangle side), places objects or nodes at most a million times (a child shared at
  every level doubles the work), and refuses an XML tag, comment or quote left open, a PLY list of negative length,
  and a glTF accessor without data. A mirrored 3MF placement keeps its triangles facing out.
- **`mesh.convert` (`src/ops/cadops.ts`, `GeometryKernel.meshToSolid`):** a closed mesh body rebuilt as a solid of flat
  faces under its name (coplanar triangles merged within `tolerance`, default 0.05 mm), a feature of the mesh's
  component, bound to the step that made the mesh so a rename keeps it. Its faces are named `f1`, `f2`… and its edges
  by the faces they join, as an imported STEP body's are, so a sketch or a fillet can take them. Shells are added and
  cut largest first (an island in a cavity stays), and a conversion that would lose a shell is refused. App: Convert
  Mesh in a mesh face's context menu. Not ported: `method: reconstruct`, `repair`, the straight-extrusion recognition.
- **Mesh bodies in STEP (`ReplicadKernel.readStep`, `writeStep`, `src/ops/step.ts`):** `file.insert_step` brings a STEP
  file's AP242 tessellated solids and shells in as mesh bodies and surfaces, named from the file;
  `file.export_step` writes a mesh body as `TESSELLATED_SOLID` (a mesh surface as `TESSELLATED_SHELL`) beside the exact
  solids (upstream leaves mesh bodies out). Checked in replicad-opencascadejs 1.2.1: OCCT reads and writes tessellated
  geometry by default.
- **`file.stl_to_step` (`src/ops/commands/file.stl_to_step.ts`):** an STL file as a STEP file of solids, each closed
  mesh converted as `mesh.convert` does, the open design unchanged. A read as `file.export_step` is: `input` is an STL
  asset (the MCP server reads a file path into the assets for the read and lets it go again, leaving an STL the design
  held before) and the STEP text comes
  back as `data`; `output` is refused and `units` required (decision 45). No app command yet.
- Tests: `tests/mesh.test.ts`, `tests/meshbody-kernel.test.ts`, `tests/mesh-step.test.ts`,
  `tests/mesh-import.test.ts`; session `tests/sessions/mesh-import`. Ledger: `file.insert_mesh`, `mesh.convert`,
  `file.stl_to_step` and the `MeshImport` and `MeshConvert` feature kinds ported at b01cd951. Left: `TODOS.md`, "Mesh
  bodies: what the 2026-12-20 port left".

### Exports written to files and Also save as, ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Closes step **M4**'s open item (the
MCP host writing the file) and ports upstream's `also_export` (Also save as, #30835) in
`docs/plans/2026-11-18-extensions-mesh-assemblies.md` ("Exports written to files", owner's decisions 39 to 41).

- **Exports to a path from the MCP server (`src/mcp/files.ts`, `src/mcp/tools.ts`, `src/ops/exportPath.ts`):**
  - `nodeFileHandlers` (served by `nuocad-mcp`) writes `file.save_mesh`, `sketch.export_dxf` and `file.export_step` to
    a `path` inside its root. The calls go through the `file` tool, whose annotations say it writes files. `read` keeps returning the file
    and refuses a path, naming the file tool.
  - The extension picks the format when none is given (`.stl`, `.3mf`), and a format that disagrees with it is refused.
    A STEP file is `.step` or `.stp`. The solid's (a STEP file's product's) name defaults to the file stem, as
    upstream's `file.export` names it.
  - An existing file is replaced by one rename. The design's own file, a folder, another extension and a path outside
    the root are refused.
  - Each file leaves an export record (`evidence.jsonl`) kept with the design and written at the next `file.save`. A
    save to a bare log (`.jsonl`) warns that the records stay unsaved.
  - The exports' `path` param is now text in the registry (it was `null` only), described as a path for the host's
    file tool; the core still writes no files.
- **Also save as (`src/project/alsoExport.ts`, `src/ops/metadata.ts`, `src/ops/commands/file.ts`):**
  - `document.metadata.set` takes `also_export` as upstream checks it: a list of `stl`, `3mf` and `step` in any case,
    saved lower case and once each, in that order. `null` or `[]` removes it.
  - Every save then writes `part.stl`, `part.3mf` and `part.step` beside `part.nuocad` (`rev 1.2.nuocad` gives `rev 1.2.stl`). Each
    file comes from its export read with default options, at the revision the save wrote.
  - A failed file is reported and never fails the save. A design with no body writes none (upstream).
  - NuoCAD's adaptations (owner, 2026-12-20): a requirement that is not met skips the file and gives the export's
    refusal as the reason. Each file's export record goes into the design file written by the same save.
  - The MCP server's `file.save` also takes `also_export`, which wins over the property (`[]` writes none). It answers
    `also_exported: [{format, path, error?, evidence?}]`. Each file is staged beside its name and renamed over it once
    the design is written.
  - The app's Save writes them into a folder the person grants with File > Choose Folder for Also Save As…
    (`src/ui/alsoExport.ts`, `showDirectoryPicker`), kept while the page is open. Each Save checks that the design
    file is in it. A browser lets one click open one picker, and Save's click goes to the design file, so Save itself
    never asks. Upstream's browser build writes none. Without a folder picker (Firefox, Safari), without a granted
    folder that holds the design, or for a downloaded design, none are written and the status line says why.
  - Once the files are written, Save writes the design file again through its handle with a record of each file
    written (none for a file that failed). The page writes design files and the files beside them one at a time. A
    Save whose design a later Save has written over, or that another design's Open overtook, writes nothing more and
    leaves the design on the later file. A later Save cancelled at its picker stops nothing. None are written during
    a replay, which shows another design.
  - The MCP server runs `file.save` calls one after another, so the later design is the one left on disk. A call that
    waited while a `doc.open` landed is refused with a Conflict and writes nothing.
  - An export named after its file keeps the first 200 characters of the stem, as the `name` schema counts them,
    without splitting a character. An export or Also save as file never replaces the open design's file, even under
    a name that differs only in case (macOS file systems ignore case).
  - Design Properties gets upstream's Also save as STL, 3MF and STEP checkboxes. The session track's replay card
    names the change.
- **STEP** (`file.export_step`, step X1 in the entry below) is written both ways once it reached `main`: to a `.step` or
  `.stp` path through the file tool, and as Also save as STEP.
- **Not yet:** upstream's refusal to replace a file the design links has nothing to apply to until linked designs exist (A3).
- **Tests:** `tests/mcp-export-paths.test.ts`, `tests/ui-also-export.test.ts`, `tests/design-properties.test.ts`;
  recorded session `tests/sessions/also-export`.

### NuoCAD as a plugin for Claude Code, Codex and Antigravity (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. Step G1 of `docs/plans/2026-12-20-agent-plugin.md`.

- **`plugins/nuocad/`** is a plugin for all three harnesses: a manifest each (`.claude-plugin/`, `.codex-plugin/`,
  `.antigravity-plugin/`), an MCP configuration each, and the repository as its marketplace for Claude Code and Codex
  (`.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`). `claude plugin validate` and
  `agy plugin validate` pass.
- **Its server is `nuocad-mcp`**, started by a launcher (`bin/nuocad-mcp.mjs`): `NUOCAD_MCP` when set (a checkout's
  `src/lib/nuocad-mcp.ts` runs under bun), else the runtime the plugin's `package.json` and `package-lock.json` pin:
  the release of the plugin's version and its 103 npm packages, each at an exact version with its sha512, installed
  on the first start with `npm ci --ignore-scripts` into a cache folder outside the plugin
  (`scripts/plugin-runtime-lock.sh` writes the lockfile after a release). Files are opened and saved in
  `NUOCAD_WORKSPACE`, else the folder the harness started in, never in the plugin's own folder. With `v0.1.0`
  released, the plugin runs without a checkout: the first start was checked against the release with empty caches.
- **Two skills, `design-part` and `verify-design`**, each with a worked example that `tests/agent-plugin.test.ts`
  runs call by call through the launcher: a filleted plate whose holes sit on a sketch on its top face and follow it
  when the plate is made thicker, and a clearance requirement that fails after a change and stops the mesh export.
  Writing them showed two things an agent must know: a batch moves the revision by one per step, and a hole placed at
  a world `position` breaks (`steps_broke`) when its face moves, where one on a face sketch follows.
- **Listings prepared, none submitted** (step G6, decision 3): `listings/README.md` says what each directory needs
  and what is left for the owner. Anthropic's directory holds even a pinned npx launcher for a reviewer, so the
  launcher now installs from the lockfile (above). `listings/community-plugins/` holds a `test:nuocad` suite in plain
  `node --test` (end to end: the first-start install into an empty cache and both worked examples), its CI workflow
  and its marketplace entry; `scripts/listing-community-plugins.sh` runs them with that repository's own checks in a
  fresh clone. `scripts/listing-openai-zip.sh` builds the desktop-only ZIP for OpenAI's directory, with the runtime
  bundled. `plugins/nuocad/PRIVACY.md` states what the plugin sends: nothing, after the first start's npm install.
- **Found in review before landing:**
  - *The next release would have failed its own check.* The test held the plugin to `package.json`'s version, but
    the lockfile for a version can only be written once its tarball is published. The plugin now pins a released
    version at or below the package's, and `scripts/plugin-runtime-lock.sh` moves the plugin to a new release in its
    own commit, manifests included. The release workflow refuses to replace a published tarball whose bytes differ,
    because the lockfile pins its sha512.
  - *Under Codex the designs went to the home directory.* Codex starts an MCP server with a cleared environment, so
    the launcher never saw `PWD`. `codex.mcp.json` now passes every variable the launcher reads, plus npm's proxy
    variables, and gives the first start 300 s.
  - *npm on Windows.* npm now runs as this Node's own `npm-cli.js`, without a shell, instead of `npm.cmd` through
    `cmd`, which splits `C:\Program Files` at the space.
  - *Killed installs.* A harness that gives up on a slow first start now stops npm with the launcher, and the half
    install is removed; an `.install-*` folder left by a start killed outright is removed by a later start once it is
    an hour old.
  - *Windows virus scanners.* Moving the finished runtime into place is retried for up to 13 s when Windows refuses it
    for a moment (EPERM, EACCES, EBUSY), as npm does.
  - *Smaller ones:* a working folder that is the filesystem root (an app started from the desktop) counts as none; a
    relative `NUOCAD_CACHE` counts from the home folder, not the plugin's; npm's failures no longer all read as a
    network problem; `scripts/plugin-runtime-lock.sh` stops when `jq` fails instead of leaving manifests behind; the
    listing scripts package only tracked files; CI's docs check sets up Node 22 for the listing suite, which
    `tests/agent-plugin.test.ts` now runs, with checks of the community-plugins kit's marketplace entry and workflow.
  - *Coverage audit:* tests for an npm that finishes without the server, an install stopped by a signal, the move
    retried while Windows holds the files, and a signal passed on to the server with its exit code; the three new
    scripts answer `--help` and refuse an unknown flag before any download, checked with every other entrypoint.
  - *Ready for listing (final review):* with no project folder the server works in `~/NuoCAD`, created when missing,
    never the home directory itself, where a save could replace any `.jsonl` (an agent's transcript); every start
    names its folder and why on stderr. A runtime counts as installed only with the mark its install writes last, so
    one a cache cleaner thinned out is moved aside and installed again; runtimes of other lockfiles unused for 30 days
    are removed; an install in progress touches its folder every minute, so the hour-old sweep never takes a slow one.
    A signal between npm's exit and the server's start stops the launcher instead of being lost, and on Windows a stop
    ends the whole npm tree. The launcher tests restore their spies and kill their children when they fail.

### nuocad.com, the app as a static site (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. `docs/deploy.md` says what runs and how to roll back.

- **NuoCAD's own logo**: an extruded N on the accent-blue tile (`src/ui/assets/brand/logo.svg`), original artwork.
  It is the favicon, with an Apple touch icon beside it and `favicon.ico` at the site's root (`src/ui/public/`), and it
  replaces upstream's isometric cube as the mark in the app bar. `scripts/gen-brand-icons.sh` renders the PNG and ICO
  from the SVG master.
- **nuocad-bridge allows nuocad.com by default**: `https://nuocad.com` joins the dev and preview servers in the
  bridge's default `allowedOrigins` (`DEFAULT_ORIGINS`), so Agent access and Local compute (Preferences › Compute ›
  Local bridge) work from the live site without a config file. Before, the bridge refused it with a CORS error until
  the visitor added the origin by hand. The Host check, the pairing code and the bearer token still hold for every
  request, so the origin only lets nuocad.com's own pages ask. A config file's `allowedOrigins` still replaces the
  default list. `www.nuocad.com` is not listed: it redirects to nuocad.com.

- **The release of nuocad.com**: `scripts/build-release.sh <sha> <out.tar.gz>` builds the app into `public/` and
  writes the gzipped tar ungerik/website's hosting contract takes for a static project, after checking what a visitor
  needs is there and loads from the site itself. `.github/workflows/deploy.yml` runs the check lane and the build on
  every push to `main`, keeps the tar as a workflow artifact, and, while the repository variable `NUOCAD_DEPLOY` is
  `true`, uploads it with `ssh deploy-nuocad@$DEPLOY_HOST release $GITHUB_SHA` from a job that holds the deploy key
  (environment `production`: `DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_KNOWN_HOSTS`) and runs no repository code, with
  host key checking against the pinned `DEPLOY_KNOWN_HOSTS`. Runs go one at a time, in push order; a re-run of an old
  run does not put an older commit back. No sign-in: designs are saved to and opened from the visitor's own computer.
- **The LGPL source archives as a GitHub release**: the four archives of `licenses/sources.txt` (about 69 MB) are
  published once per version of that file as the release `lgpl-sources-<hash>` (`scripts/lgpl-sources.sh`), and the
  app's `licences.txt` links it and each archive, so each nuocad.com release stays about 9 MB. A deploy waits until
  that release is public with every file as pinned, and a release an earlier run left unfinished is completed.
  `scripts/lgpl-sources.sh installed` checks that `node_modules` holds the library versions the archives are for, on
  every release build; `scripts/app-sources.sh` takes the app directory to fetch into.
- **Help › About NuoCAD** is a window: the version, © Erik Unger with a link to the licence (the build's
  `licences.txt`, else the repository's `LICENSE`), the source on GitHub, and solidcraft's credit. **Help › Source on
  GitHub** opens the repository. On nuocad.com the Help menu and the About window also link the **Legal Notice**
  (Impressum) and **Privacy** pages, nuocad.com's own (`site/`, copied into its release); only nuocad.com's release
  build holds and links them (`VITE_LEGAL_LINKS=nuocad.com` in `scripts/build-release.sh`), so another host of the
  build and an embedding app show none. Like Preferences and the demo gallery, the About window is modal: Ctrl+S, Ctrl+O and the voice key do nothing
  behind it. `tests/ui-about.test.ts`, `tests/demos.test.ts`.

### The bill of materials (step L5), part data in 3MF and STEP, ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements step **L5 (the bill of
materials)** of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` after C1 (components) and before L1 (the part
library format): upstream's part properties need components, not part records, so only "a record's part number becomes
its component's metadata" waits for L1. `assembly.bom` joins the ledger scope's single ids from the otherwise excluded
`assembly.` namespace (555 ids in scope).

- **Part properties (`src/ops/partprops.ts`, `src/ops/metadata.ts`, `src/ops/components.ts`, `src/ops/cadops.ts`, `src/ops/replay.ts`):**
  - `component.metadata.set` sets a component's part number, description, revision, material (static: what its rows say
    it is made of), finish, `bom_type` (normal, phantom, reference, purchased, inseparable), `bom_quantity` (pieces or a
    length, as text: `"4"`, `"2.5 m"`, `"2 * 600 mm + 50 mm"`), `virtual`, upstream's keys under `values`, and free
    properties `{name: text}`. All or nothing; empty text or null removes a key. One log step bound to the component's
    step id, so a rename keeps it; a call that changes nothing appends nothing. The result's `part` and `changed.part_properties` say what changed.
  - `component.metadata` (a registry read) gives a component's properties, its `bom_type`, `bom_quantity` and `virtual`;
    for the root, the design's properties.
  - `component.create` takes `bom_quantity` and `virtual` (refused with `activate: true`). A virtual component (grease,
    a label) can't be the active component, a move's destination or a new component's parent; making one virtual is
    refused while it holds bodies, sketches or components.
  - Refused, each naming why: the root (`document.metadata.set` sets the design's), `part_number_expression` (no
    parameters yet), `name_split` (no drawings), a quantity naming a parameter, an angle, mass, volume or area.
  - `document.metadata.set` refuses the part-only keys `bom_type`, `bom_quantity` and `virtual`, pointing to
    `component.metadata.set`.
- **`assembly.bom` (`src/ops/bom.ts`, `src/ops/commands/assembly.bom.ts`):** a registry read with upstream's rules
  (`crates/doc/src/bom.rs`): which placement is a row by its bom type, the views `flat`, `top` and `all`, `group_by`
  part number or definition, `group_children`, `show_purchased_contents`, quantities added up per row (pieces or mm, or
  `quantity_unknown` mixed or invalid), rows sorted by part number; the design with bodies of its own is one part; `format`
  `csv` (upstream's columns and its formula guard) or `json` returns the file's text. Deviations: every component sits
  once in its parent until A1 (occurrences), so a count is a number of components; bodies have no materials, so
  `mass: true` is refused and a row's material is its static one; no item numbers (`numbered: false`,
  `assembly.bom.renumber` not ported); `path` is refused (the core writes no files); `show_suppressed_parts` changes
  nothing (no configurations).
- **3MF dates and part numbers (`src/ops/threemf.ts`, `src/ops/commands/file.save_mesh.ts`, `src/ops/metadata.ts`),
  NuoCAD's own (owner, 2026-12-20; upstream writes neither):** a 3MF's metadata adds `CreationDate` and
  `ModificationDate`, the UTC dates (`YYYY-MM-DD`) of the log's first entry and of the entry the head is on, so a
  revision gives the same bytes whenever it is exported and an undo moves the ModificationDate back; each `<object>`
  carries `partnumber`, its body's component's part number, else the design's (none: left out). Reads see the dates as
  `ReadContext.dates`.
- **STEP product data (`src/ops/step.ts`, `src/ops/commands/file.export_step.ts`, `src/ops/replay.ts`), NuoCAD's own
  (owner, 2026-12-20; upstream writes a product's name and the header alone):**
  - `file.export_step` writes PRODUCT.id (part number), PRODUCT.description and PRODUCT_DEFINITION_FORMATION.id
    (revision) from the design's properties, or from a component's part properties when every body exported is in that
    one component. The product's name, without `name`, is that component's name, else the design's project, else as
    before. OCCT's writer has no binding for these fields in replicad-opencascadejs 1.2.1, so `withProductData` rewrites
    them in the text. Without a part number the product's id stays its name, as OCCT writes it.
  - The header's FILE_NAME time stamp is the UTC time of the log entry the head is on (`2026-12-20T09:48:18Z`), so a
    revision still gives the same bytes.
  - `file.insert_step` gives its component the file's top product's part number (PRODUCT.id unless empty or the product's
    name), description and revision (`readStepText`'s new `root`: the one product no NEXT_ASSEMBLY_USAGE_OCCURRENCE
    places), read from the text with a cache of its own, so the kernel reads no file again. A `component.metadata.set`
    after the import wins; an amend to another file reads its data again.
  - Tests in `tests/step-export.test.ts` and `tests/step-import.test.ts`; session `tests/sessions/step-product-data`;
    the `file.export_step` and `file.insert_step` ledger rows reconciled with notes.
- **Catalogue, ledger, tests, session and demo:** ledger rows for `component.metadata`, `component.metadata.set` and
  `assembly.bom` ported at `b01cd9515700`; authored overlay schemas for `component.metadata.set` and the new
  `component.create` keys; `tests/bom.test.ts` (the rules against upstream's oracle cases, the commands, undo, reload);
  session `tests/sessions/bom`; the demo `demos/components` sets part numbers, a revision and a purchased part.

### STEP export and import (steps X1 and X2), ported from b01cd951 (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements steps **X1 (STEP
export)** and **X2 (STEP import)** of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`, with the owner's decisions
of 2026-12-20: a STEP file's solids come in as one body each, and an imported body's faces and edges may be referenced
by later steps.

- **`file.export_step` (`src/ops/commands/file.export_step.ts`, `src/ops/step.ts`, `ReplicadKernel.writeStep`):** a read
  (no log entry) that answers with the STEP text, as `file.save_mesh` does. Upstream's flat structure: one product named
  after the file, each body a named solid (a surface body a named surface model), AP242 in millimetres, written by OCCT's
  `STEPCAFControl_Writer`. The header is upstream's (`step_header`, `product_header`): `FILE_NAME` with the design's
  author and organization and NuoCAD as the system, an empty time stamp (the same design gives the same bytes),
  `FILE_DESCRIPTION` from the design's description (`NuoCAD model` without one). Characters past ASCII are written as
  `\X2\`/`\X4\` escapes (OCCT writes raw UTF-8). `bodies`, `name`, `proceed`; `path` refused (the core writes no files);
  refused while a step does not build or a requirement is not met. Not ported: `structure: products`, face names,
  `stamp`, `instance_suffix`, `writer: cadmpeg`, PMI (colours: see the appearances section above).
- **`file.insert_step` and `file.import_body` (`src/ops/commands/file.insert_step.ts`, `src/ops/replay.ts`,
  `ReplicadKernel.readStep`):** the import is a step that owns others, as an extension step does: a component of its
  own named by `name` (the app and the MCP server give the file's name), and one `file.import_body` step per body, owned
  and locked. The STEP file is a design asset (`assets/<sha256>.step`, deflated in the project file), so the design
  replays from the same bytes; a file without it opens with an `E_ASSET_MISSING` warning and the import's bodies unbuilt.
  Bodies are named as upstream's `names: auto` (a solid's own name, else the one product's, else the import's; made
  unique with ` 2`); faces `f1`, `f2`… in the file's order, edges and corners by their faces. `up: y` turns a Y-up file,
  `body_index` picks one body; a closed shell outside any solid comes in as a solid, an open one as a surface body. An
  amend rebuilds by difference, and a new name now renames the owned component (extension steps too); a retract takes
  everything. Not ported: IGES, FreeCAD and Rhino files, the product structure (an assembly comes in flat),
  `names` other than auto, `split_to_files`, `matrix`, `tolerance`, `link`, `history`, `reader`, PMI.
- **App (`src/ui/stepFile.ts`):** File › Export STEP… saves the selected bodies (every body when none is selected)
  named after the design and keeps an evidence record; SOLID › INSERT › Insert STEP picks a `.step`/`.stp` file and
  imports it. An import shows in the timeline as one Import feature; its bodies' faces and edges are pickable.
- **MCP server (`src/mcp/tools.ts`, `src/mcp/files.ts`):** `file.insert_step`'s `path` may name a STEP file inside
  the server's root (`nodeStepReader`, up to 256 MiB); the server puts it in the design's assets and names the import
  after the file. OCCT's standard output is dropped, so its STEP statistics no longer reach a stdio server's protocol
  stream.
- **Owner steps and the library (all builder steps, extensions too):** an amend or retract of a step that owns others
  now answers with the bodies the whole change made, changed and removed (it answered with its own entry's, which
  builds none). The `nuocad` library exports `loadableCommands()` and `loadedParamsError` beside `COMMAND_IDS`, which
  holds the pilot's own commands only: a log with an import parses with `parseLog(text, loadableCommands())`.
- **Found in review before landing:** names reached the file whole only on a body that is one solid and a name OCCT did
  not wrap (a filleted body went out unnamed; a long name, or a wide one, came back with a line break or U+FFFD);
  an import kept a view of a Node Buffer's bytes; the app's kept export could be saved for a design opened since;
  amending a `file.import_body` could take another body's name. A solid OCCT cannot read is now warned of rather than
  dropped without a word.
- **Found in the outside review (Codex) and the adversarial pass, 2026-12-20:**
  - *A reference records the file it was picked on* (`src/ops/sources.ts`): a step that names a face, edge or corner of
    an imported body keeps `sources` in its decided values, the file's sha256 and the solid's number. An amend of the
    import to another file turns each such reference into a conflict ("picked on solid 1 of STEP file 3f2a…, and the
    import now reads …: pick the face again"), answered by a rebind or a retract as any orphan; before, a pocket on the
    old file's top face moved to whatever face the new file listed at that number, every step `ok`. A reference records
    every import its role reaches (`imports`, by import step): a later feature keeps the import's face numbers (a cut
    names the kept top `<import>:f6`, a fillet keeps `f6`), so a sketch on a cut's or a fillet's face is asked for again
    too. A rebind records the files it was picked on in its resolution entry (`sources`), and asks again, under the
    same conflict key, when the file changes once more.
  - *Names by entity:* each body takes the name of its own solid's entity in the file (OCCT's transfer of that entity,
    matched by `IsPartner`), not the names in entity-number order paired with OCCT's solids by position.
  - *A closed shell outside a solid is numbered with the solids*, before the open shells, whatever order the file lists
    them in; a failed read frees every OCCT handle it made.
  - *Read once:* the replayer reads a STEP file behind the body memo and keeps its text with the read, so a design of
    many imports reads each file once (it read ten files 67 times).
  - *Bounds on save:* `writeProject` refuses (`ProjectBoundsError`) a project its own reader would refuse (entries, a
    part, the total, the archive), before the old file is replaced; the MCP server's save refuses it in words.
  - *Confined reads* (`readConfined`, `src/mcp/files.ts`): the MCP server opens a file once (no symlink followed, no
    blocking on a FIFO), then checks that handle's file is the one inside the root and reads at most the cap through
    it.
  - *Refused imports drop their assets:* the runtime's `asset.drop` request removes an asset no step names; the MCP tools
    and the app send it when an import is refused.
  - *Builder steps declare their reply* (`BUILDER_RESULT`, `openObject`, exported by the library): an `OpResult` with
    `generated` and `component`, not an empty closed object.
  - *Delete an import in the app:* the timeline shows the import as one Import feature (its `file.insert_step`, the
    bodies' steps folded into it), and Delete on it, or on the component it made, retracts it; snapshot steps carry their
    `owner`. (Since A2, the entry above, Delete on the component sends `component.delete`, which keeps the import while
    another component builds on it.)
  - *The MCP log resource* asks the runtime for the log alone (`{kind: "log", assets: false}`), without copying every
    asset at each revision.
- **Found in the read-only review, 2026-12-20:** a face picked again by a rebind recorded no file, and a face of a later
  feature was never checked (both above). A design keeps every file its log names (an import undone, deleted or amended
  to another file included), so `asset.add` refuses a file that would take them past the 512 MiB a project file holds,
  and the save's bound errors say so instead of advising a retract that frees nothing. An amend that records only files
  no longer drops the step's earlier decision (`prior`). Only an owner with a row of its own (an import) folds its
  generated steps in the timeline, and only a component an import made is deleted through it. Insert STEP lets go of
  a picked file that is no STEP file; the MCP server's `.jsonl` save names the STEP files a bare log cannot hold.
- **Found in the final read-only review, 2026-12-20:** an import amended to a revised file whose bodies trade names
  (Box and Peg listed the other way round) was refused, each body's new name checked against its sibling that still held
  it; an amend that moved a reference off an imported face (a canvas's, whose amend copies its decision) kept that
  face's file, and a later change of the file raised a conflict about a face the step no longer used; an import whose
  STEP file was missing stayed failed after the file was added, until the design was opened again.
- **The final review's smaller issues, fixed after landing (PR #66's follow-up):**
  - *Names by a hash:* `stepEntities` finds each solid's entity by a hash of its TShape (`partnerHash`: no location,
    forward), `IsPartner` deciding within a bucket, instead of comparing each shape an entity makes with every solid:
    N `IsPartner` calls where it made N(N+1)/2 (2,001,000 for a generated file of 2000 solids, measured), the names the
    same. Its time is now the transfer of each entity, linear in the file.
  - *One bound for `asset.add` and Save:* `AssetStore.add` checks what `writeProject` checks, through the same
    `partsRefusal` and `fileRefusal` (`src/project/container.ts`): the log and the manifest counted, and near the 256 MiB
    the project file may be, its size as Save writes it (images stored, STEP files deflated once each, the zip's
    headers; past the bound's neighbourhood an upper bound, fflate's own, `partZipBytesAtMost`). It refused only past
    the 512 MiB of the assets alone, so a design near the bound took an import every later save refused. Files other
    calls hold for steps not yet landed (a batch's earlier steps, another client's call) count too, as a save will
    write them once they land; parts the runtime does not hold (session tracks, evidence, voice notes) are left out.
  - *Two clients, one file:* the asset store counts each `asset.add` until its caller lets it go
    (`AssetStore.release`), so the app and an agent sharing one runtime no longer drop each other's file when one's call
    is refused. The runtime keeps each client's adds: `asset.drop` lets go of the sender's own add in the open design
    only, and a client that disconnects mid-call has its adds let go (a file a step names stays).
  - *Review at ship time:* Insert Canvas lets its add go when the card closes while the image is added, and a project
    that cannot be posted to the save worker (too large to copy) is written on the page.
  - *Save off the page:* the app's Save and Save a Copy Without Sessions… write the project file in the worker Open
    reads in (`src/project/worker.ts`, was `read-worker.ts`), the same bytes, and on the page where no worker starts; a
    large STEP file no longer freezes the page while it deflates.
  - *Unused fields:* `StepText.system` and `StepText.shellNames` are gone; upstream reports the originating system only
    in the `step_import` reply header, which is not ported, and names surface bodies by entity as NuoCAD does.
  - *Tests* for the MCP `file.save` refusals (a project past the bounds, a directory moved after it was checked): the old
    file keeps its bytes; and for an XCAF assembly's names, a STEP file that does not compress, a refused batch's adds,
    and the worker's paths. No recorded session: none of these changes a command or shows in a design's steps.
- **Tests:** `tests/step-export.test.ts`, `tests/step-import.test.ts`, `tests/ui-step-export.test.ts`,
  `tests/ui-step-import.test.ts`, sessions
  `tests/sessions/step-import`, `tests/sessions/step-import-changed-file` and `tests/sessions/step-import-swapped-names`; the session checks and `scripts/project.ts` now replay a recording with its project's
  assets.

## v0.1.0 (2026-12-20): the first release

The tag is on `3ee6a2a4` (#62). Everything below this heading is in it; the entries above came after. Its GitHub
release carries `nuocad-0.1.0.tgz`, the package an embedding app installs by URL (`docs/library.md`) and the server the
agent plugin runs (`plugins/nuocad/`).

### The package's type declarations check again (2026-12-20)

- **`nuocad/ui`'s declarations no longer import the theme tokens' JSON**, which the package does not ship: `ThemeName`
  moved to `src/ui/themeName.ts`, so a host type-checking against the package no longer fails on
  `./generated/theme-tokens.json`. The package check's host now takes `volume_mm3` as `number | null`, which is `null`
  for a surface body (since #44). `scripts/package-check.sh` passes again.

### Views without a browser (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. Step V4 of `docs/plans/2026-12-18-agent-views.md`.

- **`nuocad-mcp` answers `screenshot` and `view`** without a browser: pictures drawn in software from the agent's own
  camera, parallel or in perspective, with the grid and origin, labels and their table, `view.pick`, `view.apply`,
  `view.fit` and `view.home` as the open tab answers them. What needs someone looking (the user's view, highlights) is
  refused with what to do instead. `--tools` names `screenshot` and `view` too, and `nuocad/mcp/server` exports the
  endpoint (`headlessViewEndpoint`) for hosts that assemble their own server.
- **Calls files take view reads:** `{"read": "view.render", "params": {"view": "top", "labels": "edges"}, "expect":
  {"labelled": [...]}}` checks which entities a view shows, like any read; `expect` names steps by `$<n>` as params
  do. `tests/sessions/agent-views` is the first.
- **The MCP debug window exports a calls file:** an agent's session as calls and reads for `tests/sessions/`, its step
  ids as references, each picture with the camera it was taken from and its label table as `expect`, a pick with
  what each pixel met, ready for `bun scripts/project.ts record`.

### The agent points at the design (2026-12-20)

Ports `view.apply`, `view.fit`, `view.home`, `view.pick` and `selection.get` from solidcraft
`b01cd9515700fedc2f2bc2051b472dc93859d65e` (the pin, unchanged; the ledger rows say how each differs). Step V3 of
`docs/plans/2026-12-18-agent-views.md`, without the named views and upstream's `agent_cursor`, which wait for ports
of their own.

- **The user's selection reaches the agent:** every reply carries what the user has selected, each item with the
  reference a command takes; `selection.get` gives it as JSON, and the `nuocad://selection` resource tells a
  subscribed agent when it changes.
- **`view.apply`, `view.fit` and `view.home`** turn the agent's own camera, or with `target: "user"` the user's view,
  to show the user the work: the view glides there and the Agent chip says why; while the user is dragging the view,
  such a move is refused with the new error code `Busy` (call again in a moment). Preferences › Compute › "Let the
  agent move my view to show its work" turns that off (refused as `Disabled`).
- **`view.pick`** says what pixels of the agent's last picture, of the user's view, or rays in space meet: the body,
  face, edge or corner with its reference, the point and the normal.
- **`view.highlight`** lights faces, edges, bodies or sketches in the agent's purple with a short note beside them,
  until the agent clears them or the user clicks; the selection stays as it is.
- **`screenshot`'s `labels`** takes `"faces"` (F1, F2…), `"edges"` (E1, E2…) and `"sketch"` (the entities' ids),
  with a table that gives each tag's reference. The MCP debug window's Look picks the kind.
- **Every change's reply says whether the user can see what it made** (`userView`: in sight, outside the view,
  behind other bodies), and suggests how to show it.

### The agent looks at the design (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. Step V2 of `docs/plans/2026-12-18-agent-views.md`.

- **`screenshot`**, upstream's tool: a PNG of the design as an MCP image block, with a text and a JSON summary. With
  no arguments it draws the agent's own canvas from the agent's own camera, which starts where the user's is and never
  moves the user's view; `view` turns it to a standard view fitted to the design (iso, front, top…) or fits it,
  `camera` sets it (degrees and mm), `labels: "bodies"` writes each visible body's name on the picture and lists the
  bodies not seen. `source: "viewport"` is what the user sees, sketch overlays and the compass included.
- **`view`** takes `view.state` (both cameras, the canvas size, the selection, the open sketch and dialog, the hidden
  bodies) and `view.render` (a picture, as `screenshot`).
- Each MCP session keeps a camera of its own: the bridge now tells the tab which session a call comes from.
- **The MCP debug window's third pane** shows each session's latest picture with its camera, and takes a look of its
  own (Look) without moving anyone's view.

### The MCP debug window (2026-12-20)

Not a port iteration, so the solidcraft pin is unchanged. Step V1 of `docs/plans/2026-12-18-agent-views.md`.

- **`nuocad-bridge` serves an MCP debug window** at `/debug`, opened in a new browser tab from Preferences › Compute ›
  Agent access › Open MCP Debug Window or from the link the bridge prints at start. It lists every call agents make
  through the bridge as it happens, with the command, the intent, the revision before and after, the time and any
  refusal, and opens each to its arguments and the reply as the agent got it (text block, `structuredContent`,
  pictures). A second pane shows what an agent sees now: the instructions, the tools with their sizes in bytes, and
  `get_state`, `get_history` and `list_commands`. Export downloads a session's calls as a JSON transcript.
- **Access by one-time link:** the link's code is traded for a debug token that only reads; the bridge's own origin
  alone may call `/debug`, and the page runs no inline script.
- The bridge keeps the last 500 calls in memory (pictures within 64 MB), nothing on disk.

### A local agent works in the open tab (2026-12-19)

Not a port iteration, so the solidcraft pin is unchanged. Step V0 of `docs/plans/2026-12-18-agent-views.md`, after
GATE-LOCAL-BRIDGE (`scripts/gates/local-bridge/README.md`) chose the link between the bridge and the tab.

- **Agent access** (Preferences › Compute): with it on and the tab paired with `nuocad-bridge`, a local agent (Claude
  Code, Codex) reads and changes the design open in the tab over MCP. Its changes land in the history like the user's
  and show at once; a chip in the app bar says whether the link holds and what the agent is doing. One tab holds the
  link; another offers Take Over.
- **`nuocad-bridge` relays MCP:** `/mcp` (Streamable HTTP, with a client credential kept in the state directory) and
  the tab's link (`/v1/tab/requests`, `/v1/tab/answers`, `/v1/tab/events`). `nuocad-bridge --mcp-setup` prints the
  commands that add it to Claude Code and Codex. Without a tab the tools are still listed and every call answers
  `Unavailable`; a request the tab leaves unanswered for 60 s answers `Unavailable` with its side effects unknown,
  and a tool list the tab is slow to send answers from the kept list after 5 s, before the agent's client gives up.
  `nuocad-bridge --unpair` ends a linked tab's link at the next request. Without the optional MCP SDK the bridge runs
  compute only.
- **`src/mcp/dispatch.ts`:** MCP's tool and resource requests answered from tools and resources as values, without the
  SDK; `nuocad/mcp/server` answers through it too.
- **Preferences › Compute's notes** with inline code flow as text again instead of breaking into columns.

### Reference shots and live demos of upstream's app (2026-12-20)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (ledger pin, v0.67.0), built and driven, not ported.
Tooling only: nothing in `src/` changes.

- **`scripts/solidcraft-capture.py`** (Python stdlib, ffmpeg for crops and clips) builds upstream's desktop app at the
  ledger pin (`build`, cached per revision in `~/.cache/nuocad/solidcraft-app/`) and drives it over its control port
  from a shot file: stills, model renders, real-time MP4/GIF clips, a timeline `replay` that builds the design from
  empty, and an `orbit`. `--live` demos the shot to the user instead, with upstream's agent cursor gliding to each
  button and pick, and leaves the app open; `open`, `ctl` and `close` explore the UI while writing a shot. Each app
  runs with its own settings, recovery and crash folders, no update check and no telemetry. Captures go to
  `~/.cache/nuocad/solidcraft-captures/<rev12>/<shot>/` with a `capture.json` and are never committed: they show
  upstream's brand-licensed icons (porting guide §2.6).
- **Shot files** in `scripts/solidcraft-shots/`: `fillet-dialog.json` (the Fillet dialog with an edge picked, then the
  filleted block) and `sample-plate-construction.json` (the sample design built feature by feature).
- **Skill** `.claude/skills/solidcraft-capture/SKILL.md` (build, explore, write, run, look, show) and one line in
  `AGENTS.md` under "Porting solidcraft" pointing to it.
- **Fixtures** (`scripts/tests/run.sh`, against `scripts/tests/fake-solidcraft-app.py`, a stand-in that serves the
  control protocol): every action, exit codes 1/2/3, `--out` refusing a folder that is not a capture, path escapes,
  settle limits, failed steps that still write `capture.json`, `close` of a reused PID, and leftover folders. Crop and
  clip cases run only where ffmpeg is installed.

### Components (step C1), ported from b01cd951 (2026-12-18)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). Implements step **C1 (components)**
of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` (decision 24). Every component sits once at its parent's
origin until occurrences (step A1); cross-component references wait for A2 (first part built 2026-12-20, entry above); linked designs wait for A3; BOM properties
wait for L5.

- **Log format and replay (`src/log/document.ts`, `src/log/file.ts`, `src/ops/replay.ts`, `src/geom/frame.ts`):**
  - Every `op` entry carries an optional `component` field, omitted for the root component (`"root"`), so logs written
    before C1 open as all-root and replay unchanged with zero existing golden files moved. Hand-edited logs setting
    `component: "root"` or `""` are refused by `parseLog`.
  - `component.create` mints the component's id (its `stepId`); active component is session state on `PilotCadOps`
    (never a log entry), resetting to `"root"` if the active component is deleted, undone or retracted.
  - Steps, sketches, bodies and canvases are scoped to their component, evaluated in its composed frame
    (`composeFrame`), and single-component scoped in C1 (cross-component references were refused naming step A2 until A2's first part, 2026-12-20).
    Body names remain globally unique across the design (matching upstream `ModelState::body` / `unique_body_name`
    so bare body names work in `component.move_bodies`, `component.from_bodies`, `inspect.measure` and `file.save_mesh`).
- **Ten ported component tree commands (`src/ops/components.ts`, `src/ops/cadops.ts`, `src/ops/commands/component.list.ts`, `src/ops/commands/component.properties.ts`):**
  - `component.create` (optional `name`, `parent`, `activate`; refuses A1/L5 keys `parent_path`, `grounded`,
    `bom_quantity`, `virtual`), `component.activate` and `component.activate.parent` (session state, no log entry),
    `component.rename` (root or child), `component.delete` (removes subtree, bodies, sketches, canvases and features;
    refuses root and refuses deleting a source component whose transferred body still lives outside).
  - `component.move_bodies` (tracks body maker so transfers survive body rename; refuses A1 `component_path`/`from_path`),
    `component.from_bodies` (`component.create` + `component.move_bodies` per body in one undo unit),
    `component.move_features` (moves features and their produced bodies together, refusing moves that split references
    across components).
  - Read-only registry commands `component.list` (`compact`, `bodies`) and `component.properties` (`component`,
    `descendants`; volume, area, centre of mass, bbox, topology counts; refuses `about` until `material.*`/inertia).
- **Extension step component mode (`src/ops/registry.ts`, `src/ops/cadops.ts`):**
  - `CommandDef.component` accepts `"own"` or `"active"` on mutating extension commands (refused on read-only/external).
    `"own"` creates and owns a child component, builds and amends its generated steps inside it, and retracts the
    component with the extension step.
- **Browser tree and UI (`src/ui/shell/Browser.tsx`, `src/ui/shell/features.ts`, `src/ui/actions.ts`, `src/ui/commands.ts`, `src/ui/store.ts`):**
  - Recursive component tree in the browser with clickable active-component radio buttons, Origin/Bodies/Sketches/Canvases/Features
    scoped per component, inline rename, and context-menu actions (Activate, New Component, Rename, Properties, Delete,
    Create Component from Body, Move to Component).
- **Catalogue, ledger, tests, session and demo:** authored `paramsSchema` for all 10 commands in
  `docs/cad-catalogue.overlay.json`, regenerated `docs/generated/cad-tools.md` and `docs/solidcraft-port-ledger.md`,
  ported all 10 ledger rows at `b01cd9515700`, added `tests/components.test.ts`, `tests/ui-components.test.ts`,
  recorded session `tests/sessions/components.calls.json`, and demo `demos/components.calls.json`.

### solid.hole (K4), ported from b01cd951 (2026-12-18)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (ledger pin; typed contract `schema/hole.rs` at
`057d00a805`, extended ISO 273 clearance table at `48d0772cae`). Implements step K4 of
`docs/plans/2026-11-18-extensions-mesh-assemblies.md`. Both `command:solid.hole` and `featureKind:Hole` are
`reconciled` in the ledger; `solid.thread` stays out of scope (`modeled: true` is refused).

- **Typed command and replay (`src/ops/hole.ts`, `src/ops/threads.ts`, `src/ops/cadops.ts`, `src/ops/replay.ts`):**
  - Simple, drilled (`tip_angle`, > 0.115°–179° conical or 180° flat), counterbore (`cb_diameter`, `cb_depth`) and countersink
    (`cs_diameter`, `cs_angle`, optional `head_clearance`) holes; through-all, blind `depth`, and To Object (`to` face,
    vertex or point), with clean exit-face handling when a finite depth or `to` meets the far face (#17873) and the
    through-all recess check (#9088).
  - Placed by 3D face point (`position`, including radial holes on cylindrical walls, or `from_position: true` with
    `direction`) or by finished sketch (`sketch`, optional `points`, `flip`, `single`; default standalone points and
    circle centres, targeting the face-sketch body by default unless `targets` overrides).
  - ISO 273 clearance table (all 30 sizes M1.6–M64, `close`/`normal`/`loose` and `fine`/`medium`/`coarse` aliases) with
    screw-head recesses (`ISO 4762` / `socket_head_cap_screw`, `ISO 7380-1` / `button_head_cap_screw` counterbores;
    `ISO 10642` / `countersunk_socket_screw` countersinks; `head_gap` default 0.5 mm).
  - Cosmetic tapped holes: ISO metric coarse/fine (ISO 2306 + off-list `d - p`), UNC/UNF (ASME B1.1 / H28), parallel
    pipe `G` and `Rp` (ISO 2306), internal tolerance classes (`thread_class`, ISO 965-1 & ASME B1.1 drill limits), `hand`,
    and `thread_depth`. Drilled at the tabulated tap drill with cosmetic `ThreadInfo` recorded on `OpResult.threads`,
    `State.threads` and session fingerprints (surviving body renames, amend, undo/redo and cold replay); `modeled: true`
    is refused.
  - Every hole cuts through the existing `GeometryKernel.boolean("cut", ...)` path using a revolved tool per site,
    carrying stable face roles (`bore`, `floor`, `tip`, `cbore`, `cbore:floor`, `csink`, `csink:wall`, `point:<id>:…`)
    usable by downstream `solid.fillet` and `sketch.create`. Fixed `ReplicadKernel.revolve` face-role sampling to exclude
    axis-collinear segments and sample `insidePoint` so planar annuli (such as `cbore:floor`) get their exact role.
  - Authored `solid.hole` catalogue schema (`docs/cad-catalogue.overlay.json`, `docs/generated/cad-tools.md`); unported
    options (`modeled: true`, `far`, `bridge`, `references`, `measure_from`, `ease_out`) are refused with clear reasons.
- **Hole dialog and toolbar (`src/ui/dialogs/HoleDialog.tsx`, `src/ui/dialogs/calls.ts`, `src/ui/actions.ts`, `src/ui/viewport/Viewport.tsx`, `src/ui/shell/Browser.tsx`):**
  - SOLID › CREATE › Hole (`H`), face-point and To Object viewport picking, At Point / From Sketch placement,
    Simple / Counterbore / Countersink forms, Simple / Clearance (ISO 273 + screw head auto-fill) / Tapped (cosmetic)
    modes, live preview, timeline/browser `Hole` icon and Edit Feature support.
- **Tests and recordings:** copied upstream oracle cases `18-hole-features` and `57-hole-pattern-sketch-points` into
  `tests/oracle/` (with `solid.hole` translation in `tests/oracle/translate.ts`), added `tests/hole.test.ts` (including
  `55-tapped-hole-cosmetic` analytic verification), `tests/ui-hole.test.ts`, recorded session `tests/sessions/holes.*`,
  and added a tapped hole step to `demos/solid-modeling.*`.

### sketch.sweep read for planar linkage motion checks, step L6 (2026-12-18)

NuoCAD's own command (not a solidcraft port; upstream has `joint.drive` and `joint.sweep`, which are not ported), so the
solidcraft pin is unchanged. Step L6 of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` (owner's decision 37).

- **`sketch.sweep`** (`src/sketch/sweep.ts`, `src/ops/commands/sketch.sweep.ts`, typed `ops.sketch.sweep`): a read-only
  registry command marked `own: true` (`CommandDef.own`; listed in `scripts/port-docs-allowlist.txt`, absent from the
  upstream catalogue overlay). Writes no log entry and mutates no sketch.
  - Takes a sketch (step id or name, default the open sketch), one driving dimension id (`dimension`), a range (`from`,
    `to`, forward, reverse or equal), `step` or `steps` (default 36; mutually exclusive), `refine` (default `0.001`),
    and optional `points` (point ids or curve endpoints). Parameter names (`from`, `to`, `step`, `refine`) follow
    upstream's `joint.sweep` where they mean the same thing.
  - Starts from the sketch's solved pose (walking continuously to `from` to stay on the sketch's assembly branch),
    continues each sample from the previous sample's solution, and uses adaptive step-halving refinement near failing
    samples and dead-zone re-entries so singularities (such as an over-centre lock) are refined before reporting a
    failure.
  - Answers per-sample solve status (`dof` or `conflicting`) and requested `points` `[x, y]` paths, `solvable_ranges`,
    `stopped_at`, `first_failure`, `solved_all`, and `refinements` (`failure`, `recovery`, `entry` with subdivision
    counts and brackets).
  - Checks the 2D sketch linkage only; does not detect bodies colliding or spatial 3D motion (stated in its summary and
    `rejected` modes).
- **Tests:** `tests/sketch-sweep.test.ts` (closed-form four-bar linkage, full-turn dead-zone re-entry, Grashof
  crank-rocker, leg-driven and actuator-driven over-centre retracts, singularity recovery refinement, read-only and
  validation checks), `tests/hostile-params.test.ts`, and recorded session `sketch-sweep`.

### Clearance, interference and requirements at 0d753a90 (2026-12-18)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223` for `inspect.clearance` and `inspect.interference`;
`b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin, which main moved there while this branch was open) for the
intended contacts, `pairs_below_threshold` and the Interference dialog. The plan is
`docs/plans/2026-12-16-clearance-requirements.md`.

- **`inspect.clearance`** (upstream `crates/engine/src/cmd/clearance.rs` and `crates/engine/src/schema/clearance.rs` at
  `0d753a90`; `src/ops/clearance.ts`, `src/ops/commands/inspect.clearance.ts`): which bodies overlap and by how much (the
  shared part's volume, area, box and centre), which come closer than `clearance` and where (the closest points), and each
  body's `nearest` others, as upstream's. `bodies`, `against` and `pairs` choose the pairs, `min_volume` and `tolerance`
  tell an overlap from contact; upstream's limits and refusals. Differences from upstream:
  - Every pair whose boxes, grown by half the clearance each, meet is measured on the exact faces (the kernel's new
    `distance`, OCCT BRepExtrema_DistShapeShape, and an intersect for the overlap); upstream rules pairs out by their
    display meshes first, so `exact` is never false here.
  - `skip_within`, `envelopes` and `ignore_thread_engagement` are taken with upstream's meaning and change nothing:
    every body sits at the root, and there are no envelopes, library threads or mesh bodies yet.
  - A name that is no body is UnresolvedReference listing the bodies, at its pointer.
  - Each near pair and overlap has `a_side` and `b_side`: the body's maker step and the faces at the closest point as
    `{step, role}`, so a requirement can name them.
- **`inspect.gap`** (NuoCAD's own read, `src/ops/commands/inspect.gap.ts`): the gap a clearance requirement measures
  between two bodies, or chosen faces of each by `{step, role}`: the shortest 3D distance, or with `along` (a world
  axis, a vector, or a flat face's outward normal) how far the first travels along it before it touches the second, by
  conservative advancement on the exact faces. Nothing of the second ahead of the first, a curved face as a direction or
  a walk that does not settle within 1024 steps is `unknown`, never a gap; bodies that overlap have none
  (`overlap_mm3`); a face the design no longer has is `lost`, with the roles its step exposes now.
- **`inspect.interference`** (upstream `crates/engine/src/cmd/interference.rs` and
  `crates/engine/src/schema/interference.rs` at `0d753a90`; `src/ops/commands/inspect.interference.ts`): the pairs of
  bodies that share volume, each with its volume, area, box and centre and whether it is meant to be there (`intent`),
  as upstream's: `bodies`, `against` (a list or `"*"`), `budget_s` (pairs past it are listed as not checked, never
  dropped), `exclude_pairs`; upstream's threshold (a shared volume above 1e-9 of the first body's size cubed), counts and
  refusals. Differences from upstream:
  - Pairs are pruned by their boxes, then cleared by their exact distance without a boolean, and the rest intersected on
    the calling thread (`threads` 0, `tessellate_ms` 0); upstream prunes by display meshes and runs pairs in parallel.
  - An overlap's intent comes from the design: a Combine on the path that takes both bodies (`keep_tools`) makes it
    "intended: combined by <step>". A reason in `exclude_pairs` (`[a, b, reason]`) is not kept for later calls, as
    upstream keeps it for the session: `param_warnings` says so, and an intended contact (`assembly.intended_contact.add`) keeps it in the log.
  - Every body sits at the root (`a_part` and `b_part` are `{component: "", path: [], path_ids: []}`); `skip_within`,
    `envelopes` and `ignore_thread_engagement` are taken and change nothing; an `exclude_pairs` side names a body.
- **Requirements** (NuoCAD's own; `src/ops/requirements.ts`, `src/ops/requirement-params.ts`,
  `src/ops/commands/requirement.list.ts`): a new log entry kind, `requirement`, with a stepId, so amend, retract, undo
  and redo work on it as on a step; it builds no geometry and has no timeline row. `requirement.clearance` (two bodies,
  or chosen faces of each by `{step, role}`, at least `min_mm` apart after `allowances`, optionally at most `max_mm`,
  optionally `along` a direction), `requirement.no_overlap` and `requirement.rationale` (prose only, inert) land one;
  `requirement.list` reads them. Every replay that lands evaluates each against the end of the path: `pass`, `fail`,
  `conflict` (a body or face it names is gone, with why), `unknown` (not measurable, or a step on the path does not
  build) or `inert`; never a pass on missing evidence (a step that builds no geometry, a design property or an intended
  contact, does not count). A preview (a widget drag) keeps the committed verdicts, so requirements settle when the
  edit lands, not per frame; a preview of a requirement itself, or of an amend or retract of one, is evaluated. Bodies are bound by the steps that made them, so a rename keeps them. Two bodies that share no more
  than 1e-9 of the larger one's box diagonal cubed only touch (inspect.interference's threshold), so a contact's
  numerical sliver fails neither check. A requirement or an intended contact made while a sketch is open does not keep
  Cancel Sketch from taking the sketch away.
- **Limits are not weakened silently**: an amend that loosens a requirement (a lower minimum, a higher or dropped
  maximum, smaller allowances, faces narrowed, a direction, other bodies; under a maximum also faces or a direction
  dropped, as the gap can then only shrink) is refused without `weaken: {reason}`;
  `requirement.list` with `history` shows each loosening, its reason and the status the requirement had ("weakened while
  failing"). Retracting a requirement that is not met needs the reason too (`retract`'s new `weaken`, kept in the
  retract entry; the MCP retract tool takes it); `weaken` on the retract of any other step is refused, and so is
  `weaken` on an amend that loosens nothing. A reason is at most 2000 characters, as a requirement's prose. Moving a
  side of a requirement to another body needs no reason only when that side's body is gone from the design (its step
  off the path, or its body consumed); while its step does not build, the body is only missing for now and the move
  needs one, whatever the other side's status. Each amend's entry keeps its own loosening; the history is gathered from
  them. An amend checks faces on the bodies the requirement is bound to, through a rename.
- **Requirements are reported where an edit lands**: notices `requirement_failed`, `requirement_unknown` and
  `requirement_conflict` name each requirement that moved into that status; `changed.requirements` lists the moves;
  `warnings` has a line for every requirement not met; `get_state` carries the counts (`requirements`) and a row per
  requirement (`requirement_rows`).
- **Export warning**: while a requirement fails, conflicts or is unknown, `file.save_mesh` and `sketch.export_dxf`
  write nothing and answer `requirements_not_met` (a `Disabled` error listing them); with the new `proceed: true` they
  export and name them in `requirements_unmet`. A step that does not build is still refused first, `proceed` or not.
  The app asks before Export DXF and turns Save as mesh's OK into "Save anyway" with the list; the export's evidence
  record keeps the requirements at that revision and `requirements_unmet`.
- **Interference dialog** (upstream `crates/ui-egui/src/dialogs_assembly.rs` `Asm::Interference` at
  `b01cd9515700`; `src/ui/interference.ts`, `src/ui/dialogs/InterferenceDialog.tsx`): SOLID › INSPECT › Interference,
  promoted beside Measure. Bodies (all when none are picked), Clearance and Compute run `inspect.clearance`; the pairs
  are listed as too close, nearest, interferes, not checked and intended, the shared volumes are drawn red in the view,
  Copy CSV copies them, and a listed pair is marked intended with why or unmarked. NuoCAD adds Make requirement: the
  chosen pair kept at least a minimum gap apart, checked on every later change. A pair is acted on only from a result
  for the fields and the design as they are; after a change the dialog asks to compute again.
- **Requirements in the app**: a Requirements folder in the browser lists each requirement with its status; a click
  lights its two bodies and draws the gap between the closest points (green when met, red when not) and any shared
  volume; its menu removes one, asking why when it is not met. While any is not met, a count stays beside the status
  line.
- **`inspect.clearance` `evidence`** (NuoCAD's): each overlap carries `evidence_mesh`, the shared volume's triangles,
  for a view to draw.
- **`assembly.intended_contact.add`, `.remove`, `.list`** (upstream `crates/engine/src/cmd/intended_contacts.rs` and
  `crates/engine/src/schema/intended_contacts.rs`, #32248, at `b01cd9515700fedc2f2bc2051b472dc93859d65e`, the
  ledger pin; `src/ops/requirements.ts`, `src/ops/commands/assembly.intended_contact.list.ts`): pairs of bodies saved as
  touching or overlapping by design, with why; a pair saved again takes the new reason (`replaced`); upstream's limits
  (500 characters, 10,000 pairs). `inspect.interference` gives such a pair the intent "intended: declared (reason)", and
  `inspect.clearance` lists it under `intended` (with the sides to remove it by) instead of `overlaps` or `near`.
  Differences from upstream: each is a step of the log (one undo step, as upstream's); a side is bound by the step that
  made its body and is named by the body's name now (remove matches a saved name only for a body that is gone); no
  occurrences yet. In scope as single ids of the otherwise
  excluded `assembly` namespace (the ledger's `scope.ids`), with ledger rows and catalogue overlay entries.
- **`inspect.interference`** gains `pairs_below_threshold` (upstream #32798 at `b01cd951`): pairs that share a volume
  above 0 but at or below the threshold, left out of `count`.
- **Kernel**: `distance(a, b, aFaces?, bFaces?, shift?)` (the closest points too, optionally between chosen faces, the
  first body moved by `shift`). Whole bodies are measured solid by solid, so a body inside another is seen also when
  the outer one is a compound (as every cut and join leaves it, of one solid or of several).
- **No pass on doubtful evidence**: a distance or volume the kernel gives as NaN or infinite is no measurement (unknown,
  or not checked), and so is a shared part without a volume or a body inside another whose intersection comes out empty; a directional gap adds the travel a contact found a hair apart still needs, and is unknown when that
  is more than 1e-4 mm; `inspect.gap` is unknown where a kernel failure made a requirement unknown (it answered
  Internal); only a Combine that built marks an overlap intended; a pair the nearest pass of `inspect.clearance` cannot
  measure is listed in `unchecked`. A face named by `{step, role}` is matched by its centre and the kernel's normal
  there, so a tube's bore and outer wall (both centred on the axis) are told apart. An extension's builder may not
  generate a requirement or an intended contact. A body's topology is read once for its requirements, not on every
  edit.
- **Recorded sessions**: a read in a calls file names earlier results by `$<n>`, as a call does.

### One home for shared helpers, less repeated work (2026-12-18)

Not a port iteration, so the solidcraft pin is unchanged. Designs, recorded sessions and exports come out bit for bit as
before; each moved helper keeps the operation order of the copies it replaced.

- **Hovering in the viewport and dragging Extrude previews do less work.** The runtime's views read the step results
  without copying every step's topology on each snapshot and preview frame (`replaySteps` in `src/ops/cadops.ts`, the
  replay state's own objects: read, never edit, so it stays out of the library's API), and find the step that built
  each body with one map. The viewport memoises
  its sketch list, so hovering a face or plane, or re-rendering with Extrude, Emboss or Engrave open, no longer
  rebuilds and re-triangulates the sketch. The sketch overlay lights selected and hovered items from one key set per
  render.
- **An arc whose start or end point is missing from the sketch view draws nothing** instead of throwing out of the
  overlay, as a line already did (`curvePolyline`).
- **Shared helpers in `src/util`:** `isRecord` (9 copies), canonical JSON (2), CRC-32 (3, with one exported PNG
  signature), `errorText` (50 copies of `e instanceof Error ? e.message : String(e)`) and `sha256`, moved from
  `src/ops`.
- **`src/geom`, the porting guide's geom module:** the `Vec2`, `Vec3` and `Frame` types, the vector helpers, the frame
  helpers `toWorld`, `toLocal` and `heightAbove`, and the polygon helpers `signedArea` and `insidePolygon`, replacing
  private copies in about a dozen files. The plane and edge-reference helpers move out of `replay.ts`, which builds its
  failed, skipped and retracted step results through one helper per status.
- **Scripts:** `scripts/lib/ledger-model.ts` holds the ledger unit type and command scope that `ledger.ts`,
  `gen-ledger-units.ts` and `gen-catalogue.ts` each spelled out; `package-check.sh` checks its tools through
  `need_tool` like the other scripts.
- Removed two unused exports: `traceOutlines` (`canvasTrace.ts`) and `hasFitTangents` (`planegcs-freeform.ts`).
- Tests: `tests/params-schema.test.ts` checks the recorded sessions' calls one test per session (all 38 in one test ran
  past the 60 s timeout under the full suite, on main too); `tests/runtime.test.ts` names a joined body's edges by the
  join and each body of a two-body cut by the cut; `tests/ui-sketch-selection.test.ts` covers the missing-point arc; `tests/library.test.ts` checks that the library
  offers no way into the replay memo's step results.

### sketch.dimension far, ports from b01cd951 (2026-12-18)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). On 2026-12-18 the owner chose all of
upstream's `far`, over aligned `far` only or leaving it refused. It came in four commits, each with its tests and with
entries in the `sketch-dimension-far` session; the `sketch.dimension` ledger row names every upstream commit. What
is left is in `TODOS.md` "Upstream changes found at b01cd951" (`sketch.dimension` leftovers).

- **`far` to a circle's far edge** (#26202: 237676043c, 9bfa358fe2, merge 31530cc318, with 4bc4242de2 and
  06e3e48fe1):
  - `sketch.dimension` takes `far: [ids]`: the circles or arcs among `entities` whose far edge it measures to.
  - From a line it reads |d| + r (`line_circle_distance` `far`).
  - Between two circles or arcs it reads the far edge of each one named (`circle_distance` `circles` `overall`,
    `far_a` or `far_b`), and a slot's two caps, both far, give its overall length. A driven `far_a` or `far_b`
    reads a distance once the circles nest.
  - Where `far` means nothing it is refused in upstream's words.
  - planegcs has no sum constraint, so a gap is a chain of `difference` constraints over the radii of helper
    circles (`src/sketch/planegcs-edges.ts`).
  - The Dimension tool names a circle in `far` when its pick lies past the side facing the other pick
    (`FAR_HALF_MARGIN` 0.25). A click that only places the text keeps the edges.
- **`far` from a point, and circles along x or y** (082ddf5740, e0e562c8c2, 3680647ea1, 3cf72dd8a1, c7ffca3d2a):
  - A point takes `far`, the edge across the centre, from inside the circle too.
  - A point and a circle, and two circles, measure along x or y (`axis`) when `type` or `orientation` asks. With
    auto orientation, `text_at` decides by upstream's `circles_axis` and its current `linear_axis` rule (a tenth
    past the ends). Two points still use the older `autoOrientation` (TODOS.md).
  - With auto, a far edge inside the other circle's reach along the axis stays aligned, and so do near edges that
    would cross or nest along it. A slot's caps along x or y measure their centres.
  - A quarter turn swaps the axis; any other rotation removes the dimension.
  - `toggle_driven` holds a point that crossed the edge on the side where it now lies (`settlePointSide`).
  - `aligned` as `type` or `orientation` is the distance wherever the text is (#26398).
  - The Dimension tool picks the clicked edge along the axis by its side of the centre, and from a point it sends
    the axis the text chose as `orientation`.
  - **Breaking (`docs/cad-api.md` lists it):** a point and a circle with `type` horizontal or vertical now measure
    along that axis (they measured aligned); a slot's caps with horizontal or vertical measure their centres along
    it (they measured the gap between the edges).
- **`far` names a body's round edge as `entities` does** (03376f9a2a, c48b7e39b7):
  - A model edge in `far` is written as in `entities` (`{edge: {step, role}}`, bound by step id, so it survives
    renames). It stands for the entity at its place there, projected once (`farAsEntities` in `src/ops/links.ts`).
  - A model edge that none of the entities names is refused.
  - A reference made by `if_redundant` keeps the far edge.
  - The Dimension tool forgets where its picks were clicked when it ends or is cancelled.
- **Follow-ups up to the pin:**
  - bdc855078f (circles level across the axis open the right way; a free radius changes between fixed centres)
    already holds with NuoCAD's signed separation. Tests pin it.
  - 53e60edac1 (the tool's clicks on body edges) waits for a Dimension tool that picks model edges.
- **Tests:** `tests/sketch-dimension-far.test.ts` (upstream's oracle values), the clicks in
  `tests/ui-sketch-constraints.test.ts`, the changed expectations in `tests/sketch-dimension-inputs.test.ts`, and
  the session `sketch-dimension-far`.

### Ports from b01cd951 (2026-12-18)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (the ledger pin). The port candidates and the 10
UI PORT commits of the `b01cd951` pin move, one commit each with its tests; every ported row's ledger note names its
upstream commit. What is left is in `TODOS.md` "Upstream changes found at b01cd951".

- **Breaking, by owner decision (2026-12-18), as no designs exist yet: an extrude's default profiles are what was
  drawn** (upstream `select_profiles` All and `default_extrude_profiles`; `src/sketch/profiles.ts` `drawnProfiles`,
  `takenProfiles`, `defaultMaterial`, `src/ops/replay.ts` `selectProfiles`). `solid.extrude`, `solid.emboss` and
  `surface.extrude` with no profiles, or `"all"`, take the profiles of the drawn curves; curves a Project or an
  Include made count only when nothing drawn closes a profile (an Intersect's section curves count as drawn). A
  default join over a projected outline and its inward offset now fills the centre, where NuoCAD built the rim,
  and its reply says how to pick the rim (1dd68b6210, 4ad76b754d, #32645; `hasProjectedRim`, its "whole curve
  boundaries" check approximated). The sketch view's `material` marks what the default takes. Not ported: the
  enclosed-gap rule (#19963). `docs/cad-api.md` lists the break. Tests: `tests/extrude-drawn-profiles.test.ts`
  (upstream's volumes 49,072 / 42,928 / 41,200), session `extrude-drawn-profiles`.
- **An extrude of every profile warns when an outline crosses itself** (f29a1ae335, #29849; `crossingLoops`,
  `crossingNote`): "the outline of `Profile` crosses itself (`l1` and `l4` cross), so it bounds 2 regions and
  `Extrude1` extrudes each of them", for `"all"` and for a default where nothing nests, read on every replay.
  NuoCAD names the feature as its timeline does; `solid.emboss` and `surface.extrude` do not warn yet. Tests:
  `tests/extrude-crossing-outline.test.ts`, session `extrude-crossing-outline`.
- **Sketch offsets** (`src/sketch/offset.ts`; tests in `tests/sketch-offset.test.ts`):
  - Deleting a curve an offset follows releases the offset (e0c81dbd39, 88d156f2de; `releaseOffsetsFollowing`):
    its copies stay as plain curves and their distance dimension goes, as upstream's plain release. A Trim that
    takes a whole source away is still refused, as upstream's. The `sketch-offset-modify` session was recorded
    again: its refused "a source cannot go alone" step now lands. A source and the offset's dimension named in one
    delete is no error: the release takes the dimension (as upstream's `sketch_delete`, which sorts the ids first).
  - Offset leaves out a short line its neighbours' copies overrun and joins them at their crossing (6c157cd66c,
    694dad64cd, 241d58d2cc, #32535; `withoutOverrunLines`): upstream's 62 × 48 rectangle with a 0.8 mm cut corner
    offsets 4.5 mm inward as four lines, where it was refused. An amend the refresh refuses reports "over-constrain
    the sketch", not upstream's message. Session `sketch-offset-overrun`.
  - A driving dimension on an offset's copy moves its sources (4ebc50896c, 5224cf3bf0, #32863; `solvedOffsets`,
    `src/sketch/planegcs.ts` `solvedOffsetPrims`); one that also reads other geometry moves that geometry. Arcs
    meeting tangent keep their copies held, so a dimension there is still refused; `offset_pinned_point_curve` is
    not ported. Session `sketch-offset-dimension`.
- **Sketch edits:**
  - Break and Trim of a curve a `surface.extrude` lists in `curves` put every piece in its place (53fceb367d;
    `src/sketch/modify.ts` records the splits, `src/ops/replay.ts` follows them; a sketch finish's cached result
    keeps them). Only cuts after the extrude are followed, and a piece already listed is not listed twice. A trim
    along a path whose later crossing takes away a piece an earlier crossing made leaves the list with the pieces
    that are left (562c20a7). `solid.engrave`'s `curves` (NuoCAD's own command) follow the same way, beyond upstream's change (owner decision
    2026-12-18; `tests/engrave.test.ts`, and the `engrave` session gains a Break after the V cut). Tests: `tests/surface-follow-split.test.ts`; the `surfaces` session gains a
    fence wall broken and trimmed after the sweep.
    A step's `curves` read as later cuts left them (the snapshot's step params, `StepResult.followed`), as upstream's
    list rewritten at a cut, a failed step too; sent back unchanged in an amend they change nothing, and the cuts are
    still followed. An amend that names another list takes it as given: the cuts the sketch had then are recorded as
    the curve each cut and the pieces it gave (`decided.splits_seen`, `cadops.ts` `splitsSeen`), so an amend of the
    curves after a Break no longer sweeps or cuts the pieces left out, and a cut that runs again and cuts another curve,
    or the same one into more pieces, is still followed. The record is compared by the cutting step, the curve and the
    number of pieces, not their ids, so retracting an earlier cut that renumbers the pieces keeps the pick.
  - Fillet of a whole circle and a line at their first crossing, `at` keeping the half of the circle it lies on
    (cafbfa4851, f39ef9d5b1, 6e83f1dac2, f8c263a280; `src/sketch/corners.ts` `openCircleCorner`); `at` left
    `sketch.fillet`'s `rejectedModes`. Until the T-junction work (#28556) a line held past the circle is refused;
    `end` is not ported; the UI Fillet tool does not send `at`. `tests/sketch-faults.test.ts` now expects upstream's
    "there is no corner to round". Tests: `tests/sketch-fillet-circle.test.ts`, the `sketch-corners` session.
- **DXF:** a joined `sketch.export_dxf` matches a hole by its curves and its area and draws every other nesting
  level, so the lens and crescents of two circles crossing in a hole survive, and a part inside a hole goes on CUT
  (834ee53b8f; `src/sketch/dxf.ts` `drawnProfiles`; `tests/dxf.test.ts`). A flat `sketch.insert_dxf` of a drawing
  that leaves one plane warns "the drawing leaves one plane; it was flattened onto the sketch plane" (4bcd94bf28;
  new `src/sketch/dxf3d.ts`, without upstream's `three_d` hint, which stays refused; `tests/dxf-import.test.ts`).
- **`inspect.measure`** takes `count_only` and `limit`/`offset` paging with `truncated`, and every reply carries
  `body_count` (711a833fe1; `src/ops/commands/inspect.measure.ts`, `cadops.ts` `measureRead`, `spec/cad-api.ts`).
  A `count_only` known only at run time is typed as either reply. Tests: `tests/inspect-measure.test.ts`; the
  `stl-export` session gains four reads.
- **Sketch Move/Copy is a dialog with handles** (7e99baf300, with the in-plane handles of 270e96a7d8; new
  `src/ui/dialogs/sketchMove.ts`, `SketchMoveDialog.tsx`, `src/ui/sketch/moveDialog.ts`,
  `src/ui/viewport/SketchMoveHandles.tsx`): Entities, Center, From and To, X and Y Distance, Angle, Create Copy, a
  live preview and one `sketch.move` on Apply; X and Y arrows, a plane square and a ring on the canvas, snapping
  to the canvas step and 5° (Alt, Ctrl or Cmd frees them); Move Anchor moves only the pivot, snapping to lines and
  the grid. NuoCAD's two-click Move tool is gone. Not ported: the 3D manipulator (`spatial`, `rotation` stay
  refused), expressions in the fields, Tab between fields; with no Center the turn goes about the shown pivot, not
  the sketch origin. Picking or clearing a Center after a turn is typed keeps the staged geometry where it is (X and
  Y Distance are written for the new pivot). Tests: `tests/ui-sketch-move.test.ts`, `tests/sketch-move-handles-overlay.test.ts`, session
  `sketch-move-copy`.
- **Smaller UI ports:**
  - Double Esc no longer finishes a sketch by default; a stored on from before is read as off once
    (f44cc19ede; `src/ui/prefs.ts`, `escape_twice_migrated`).
  - Cancel puts back the selection Fillet, Combine, Pattern, Offset, Move/Copy, Measure or Intersect took, unless the design or
    open sketch changed, something newer was selected or a replay runs (787e78ab39, aff37b258d, e82b91ef5b without
    its construction-window half; `src/ui/store.ts` `cancelDialog`).
  - Move/Copy, Offset, the sketch patterns and Intersect close when their sketch is finished or another opens
    (lib.rs `sketch_closed_in`, #7424; `src/ui/store.ts` `SKETCH_ONLY_DIALOGS`), so an OK cannot act on the next
    sketch's curves of the same ids.
  - The Undo and Redo tooltips name the next change, "Undo Extrude (Ctrl+Z)" (a9de4af40e; `cadops.ts`
    `nextUndoRedo`, the snapshot's `undoRedo`, `AppBar.tsx`).
  - The Join and Fillet previews keep the body's colour and tint only the faces they add, found by step id in each
    face's role; Extrude's target bodies light only while targets are picked (0bec5dbbc6; new
    `src/ui/viewport/previewLook.ts`). Upstream's red cut faces are not ported.
  - The Dimension tool's picks light where a typed value puts them (b6f1641750; `ToolOverlay.tsx`).
  - V on a Features row hides or shows the bodies that feature made (dd4a40b25c; `src/ui/shell/features.ts`). The
    voice-note listener's default V key catches the press first, as it did for canvases.
  - The Sketch Grid checkbox works and its choice is remembered for new sketches (`sketch_grid_hidden`), and an open
    sketch's grid is no longer always drawn (be9ecd4d0c; new `src/ui/sketch/grid.ts`). Each sketch's choice lasts
    for the session: NuoCAD has no `sketch.options`. The session track's display event records the hidden grids
    (`grid`, absent in older tracks: none hidden), so a replay keeps a hidden grid hidden.
  - Tests: `tests/preferences.test.ts`, `tests/ui-booleans.test.ts`, new `tests/ui-history-tips.test.ts`,
    `tests/ui.test.ts`, `tests/ui-view-settings.test.ts`.
- **Attribution:** `ATTRIBUTION.md` has rows for the files this port adapted or re-implemented, and
  `src/sketch/dxf3d.ts` carries the guide §2.2 header. `scripts/check-port-docs.sh` now checks the pin of the vendored
  icon and generated UI rows and the porting guide's §1 namespace counts against the overlay.
- **Tool definitions:** 637,288 bytes in `docs/cad-api.md` (635,826 at the pin move), from the longer profiles, the
  `inspect.measure` descriptions and the `sketch.dimension` `far` row schema. `engine.script_types` and `model.select`
  are read-only and `file.export_face_dxf` is file-io in the catalogue (`scripts/gen-catalogue.ts`), as upstream's
  params docs say; they had defaulted to mutating.

### Pin moved to b01cd951 (2026-12-17)

**solidcraft commit:** `b01cd9515700fedc2f2bc2051b472dc93859d65e` (2026-12-17, Cargo version 0.67.0), the new
ledger pin, 5,294 commits past `0d753a90`. Nothing is ported in this step; every ported unit was re-read and its
decision is in its ledger row. The ports that follow from it come in their own commits.

- **Upstream's roadmap:** `ROADMAP.md` was rewritten as a list of live milestones, with no progress counts; surfacing
  (patch, trim, stitch, thicken) and drawings now count as working, and CNC machining is planned as a CamCraft
  workspace inside SolidCraft. `docs/roadmap-detail.md` folds the October plan into a collapsed history. The G2
  fillet now also runs along lofted spline faces and closed spline rims; NuoCAD's fillet has no G2 type. Two
  architecture moves: scripting is TypeScript on QuickJS-NG (`crates/script`, Rhai kept for generators only), and
  the app builds and tests with a stub kernel, without solidcore. Neither changes a ported unit.
- **The catalogue:** 1,181 commands (1,160 before), 21 added and none removed; the design format went from 91 to 95;
  two feature kinds were added (`LivingHinge`, `SurfaceRebuild`, 108). No new namespace. 10 new ids fall under
  in-scope prefixes and get `not_started` rows (551 in scope): `engine.script_types`, `file.export_face_dxf`,
  `model.select`, `parameters.group.*`, `select.dimensions_on_click`, `solid.living_hinge`, `surface.rebuild`. No
  oracle case changed; the 13 fixture rows advanced.
- **Feature kinds in scope (owner, 2026-12-18):** `LivingHinge` and `SurfaceRebuild` joined `scope.featureKinds` with
  their in-scope commands `solid.living_hinge` and `surface.rebuild` (75 of 108; §9 rows, kernel calls not mapped yet;
  two new `not_started` ledger rows).
- **Ported units:** 94 rows were read and reconciled with a note, 14 advanced. The 9 compatibility events all have a
  decision and were cleared:
  - New keys NuoCAD refuses, listed in the overlay's `rejectedModes`: `sketch.fillet` `at`, `sketch.move`
    `spatial`, the 3D-sketch operands of Perpendicular and Tangent, `sketch.insert_dxf` `three_d`, `layers`,
    `by_layer` and `flatten`, `inspect.measure` `count_only`, `limit` and `offset`, and `file.save_mesh`
    `curved_faces` (a key upstream's params doc does not list yet).
  - Reworded docs on `selection.delete` (new reply keys), `solid.fillet` (G2 wording), `sketch.dimension` (`far`
    takes a model edge) and `featureKind:Sketch` (`PlaneRef::AtAngle` `auto_base`, construction planes only).
  - The ports for later are in `TODOS.md` "Upstream changes found at b01cd951", one of them an owner decision (an
    extrude's default profiles from drawn curves only).
- **The UI triage:** 1,043 upstream UI commits since `0d753a90`: 10 PORT, about 330 WAITS, about 703 IRRELEVANT,
  listed in `docs/plans/2026-12-13-ui-port-backlog.md` "Triaged at b01cd951"; none is ported yet. `ui.baseline`
  moved to `b01cd951`.
- **Two stand-in icons** drawn for NuoCAD, as upstream's masters are brand-licensed: `face_offset_curve`
  (`surface.offset_curve`'s master changed) and `living_hinge`.
- **Regenerated at the pin:** the command snapshot and catalogue, the command icons, the theme tokens, and the pin
  facts in the porting guide, `docs/cad-api.md` (557 tools, 635,826 bytes of tool definitions; 635,168 before the
  `document.metadata*` schemas joined) and `ATTRIBUTION.md`.

### 3MF text that reads back as written (2026-12-18)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223`, the ledger pin, unchanged; upstream's `esc`
(`crates/io/src/threemf.rs`) was compared there and is the same at `b01cd9515700fedc2f2bc2051b472dc93859d65e`. A
deliberate deviation from it, for correctness (ledger note on `file.save_mesh`).

- **Line ends and tabs survive** (`xmlText` in `src/ops/threemf.ts`): a parser reads a raw CR or CRLF in text as LF, and
  tab, LF and CR in an attribute value as spaces (XML 1.0 §2.11, §3.3.3). The writer now writes CR as `&#13;`, and in an
  attribute (an object's `name`) tab and LF as `&#9;` and `&#10;` too. Element text (the metadata from the design
  properties: Title, Designer, Description, LicenseTerms) keeps raw tab and LF, so a multi-line text stays readable in the
  file and a text without CR is written byte for byte as upstream writes it. Upstream writes all three raw.
- **Characters a file must not carry** (`cleanText` in the new `src/ops/unicode.ts`, for any writer to reuse): what XML
  1.0 cannot hold (C0 controls other than tab, LF and CR, lone surrogates, U+FFFE, U+FFFF) or advises against (DEL, the
  C1 controls, the noncharacters) is written as U+FFFD, so the gap shows; upstream drops C0 controls without a word and
  writes the rest. Invisible characters are left out, so the text reads as the person saw it: zero-width spaces, the
  soft hyphen, bidi controls, invisible operators, blank Hangul fillers and tag characters (owner, 2026-12-18). The
  zero-width joiner and non-joiner and the variation selectors stay, since emoji and Persian and Indic text need them.
- **`file.save_mesh` says what it changed**: the result gains `warnings` (empty for STL), one line per 3MF text changed
  (`Title: U+200B left out (invisible)`). Save as mesh adds them to its
  status line. The export is never refused over a stray character. Recorded in the `design-properties` session.

### Design properties at 0d753a90 (2026-12-17)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223` (the ledger pin, unchanged: upstream's roadmap has not
moved since it).

- **`document.metadata`, `document.metadata.set`, `document.metadata.remove`** (upstream `crates/doc/src/metadata.rs` and
  `crates/engine/src/cmd/metadata.rs`, #1015, at `0d753a90`; `src/ops/metadata.ts`,
  `src/ops/commands/document.metadata.ts`): the design's properties, read and changed as upstream's. Project, part
  number, revision, author, organization, description, material, finish and license are text: no control characters
  but line breaks and tabs; empty text or null removes one. Another tool keeps its data under its
  reverse-DNS key (`com.example.tool`): an object of plain JSON, up to 64 KiB and 32 levels deep, kept as it is and never
  exported.
  At most 256 keys and 256 KiB in all; growing past either is refused. `key` and `value`, or `values` (all or nothing);
  `key` or `keys` to remove any key. Upstream's wording for each refusal. A call is one undo step, and a call that changes
  nothing leaves the undo stack alone, as upstream's. Differences from upstream:
  - The properties are steps of the log (as canvases are): a step records only the keys it changed, builds no geometry,
    and replays, undoes and saves with the rest. The whole-object limits are checked when a call lands, not on replay: a
    step that a retract of an earlier one leaves past them still applies. A property step has no row in the timeline,
    so a failed one would shut every export with nothing to amend or delete; what it holds is in the log already. The
    next call that grows such a design is refused, one that shrinks it lands. An amend of a property step is refused:
    change the properties with another call, or undo it.
  - The change report's `metadata` names the keys that differ, in place of upstream's `changed` and `removed` results.
    The snapshot's `state.metadata` and a session's golden fingerprint carry the properties (only when there are any).
  - A text property has no length limit of its own (upstream refuses text past 4096 bytes), so the license can hold a
    whole licence text with its copyright notice (owner, 2026-12-17). The whole object's 256 KiB still bounds it.
  - `values` with `value` is refused (upstream ignores the `value`).
  - A call's result is checked against the limits once (upstream checks after each key, so at the cap a call that adds
    a key sorting before the one it removes is refused there). Another tool's value must be plain JSON (no Map, Date,
    `undefined` or non-finite number, which the log would save as something else), and one equal but for its objects'
    key order changes nothing. A key to remove is at most 128 bytes, as long as any key can be. A refusal's pointer
    escapes a key holding `/` or `~` (RFC 6901).
  - A file holding an amend of a property step is refused on open (no call can make one), and an extension's builder may
    not generate a property step (its rebuild's amend of it would be refused).
  - Not ported, each refused by name with its reason: the part-only keys `bom_type`, `bom_quantity` and `virtual` (a
    component's part properties, upstream's `component.metadata.set`: NuoCAD has no components), and
    `part_number_expression` (a part number that follows the parameters), `cache_level` (how hard a save compresses)
    and `also_export` (Also save as), which need what NuoCAD lacks. No `param_warnings` in the results.
- **Design Properties window** (upstream `crates/ui-egui/src/design_properties.rs`; `src/ui/designProperties.ts`,
  `src/ui/dialogs/DesignPropertiesDialog.tsx`): File › Design Properties… opens a window of its own beside the command
  dialog, as upstream's, so starting a command keeps what was typed in it; it docks to the viewport's left edge with
  most of its height (upstream floats it at the right edge, which NuoCAD's command dialogs hold). It shows the nine
  properties in upstream's order (Description and License on several lines, Finish with upstream's common finishes to
  pick from or type over), a note on what the exports carry, and other tools' data, read only, each value cut at 80
  characters. OK applies every changed field as one `document.metadata.set` (one undo step); Cancel, or OK with nothing
  changed, makes no step. A refusal stays in the error row with the window open, until a field changes. NuoCAD's own
  additions: a thin rule between the groups upstream's order makes, a mark on each changed row, and the count of changes
  beside OK; a replay shows the window's card for the step its OK made, each value's first line. OK refuses a changed
  field whose property changed in the design while the window was open (an undo, another client of the runtime), instead
  of overwriting the newer text (a field typed to that same new text is no conflict); the fields wait while OK is in
  flight; a property holding line breaks is edited on
  several lines; choosing Design Properties again keeps the open window. The window takes Esc, Enter, Delete, Backspace
  and Space pressed in it, so they neither close the command dialog nor delete the selection; other keys (undo, the
  views) still reach the app, and opening the window keeps a tool's pending point. The session track records only that
  it opened and closed and what an OK applied: no keystroke, and no draft a Cancel dropped. A replay's caption names the
  tool a step was drawn with while the window stood open beside it, and the window only when no tool or dialog was out. Not here: upstream's
  saved-model compression and Also save as rows (not ported), its one-line License field (NuoCAD's takes a whole licence
  text with its line breaks), its "not text" caption (every NuoCAD property is text: each step was checked when it
  landed), and its note names STEP and IGES where NuoCAD's names 3MF and STL.
- A batch whose last step is a property step that changes nothing reports the last step that landed (its feature and
  change report), not the empty result of the step that landed nothing.
- A property set while a sketch is open no longer keeps `sketch.cancel` from cancelling it: a property step concerns no
  sketch (upstream keeps the properties outside the timeline altogether), and the cancel leaves it in place.
- **3MF metadata** (`file.save_mesh` with `format: 3mf`): Title from the project, Designer from the author, Description
  and LicenseTerms, after Application, as upstream's `write_3mf`; an empty property is not written, and other
  properties and other tools' data never are. `name` names only the file and the STL's solid now. STL has no place for
  properties.
- Tests: `tests/design-properties.test.ts` (through `PilotCadOps`: set, read, remove, undo, only the changed keys
  recorded, save and open, a tampered file refused on load, upstream's refusals, the limits, amend and retract),
  `tests/ui-design-properties.test.ts`, the 3MF metadata in `tests/stl-export.test.ts`, the builder refusal in
  `tests/extensions.test.ts`, and the `design-properties` session.
- Research: `docs/plans/2026-11-18-extensions-mesh-assemblies.md` § "Design properties in exports" weighs metadata beyond
  upstream's for a decision; none of it is built.

### Surface bodies and Thicken (2026-12-07)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223`, the ledger pin, unchanged. S1 and S2 were ported at
`54dafd85` and re-read at `0d753a90` when the branch moved onto the booleans and the pin move.

- **S1 (surface bodies exist)** of `docs/plans/2026-12-07-surfaces.md`. A body may be open: the kernel seam gains
  `openEdges` (upstream `is_surface`, from topology; nothing new in the log). `inspect.measure` answers `closed`, and
  a surface body's `volume_mm3` and `center_of_mass` are null, as upstream's `measure_sheet` leaves them out. The
  print tessellation refuses a surface body by name. The viewport's two-sided body shader and its edge lines already
  drew a surface as upstream does, and a surface extrude leaves its sketch shown, as upstream's does.
- **A surfaces demo** (`demos/surface-modeling`, group Surface modeling, seventh in the gallery): a bent angle bracket
  swept from an open profile and thickened, a hole cut beside the sheet, a slot cut by a second sheet thickened with Cut,
  and the sheet made wider with the bracket following. Its generated track clicks Thicken's surface and targets.
- **The timeline** lists a surface extrude and a thicken as features of their own (`SurfaceExtrude1`, `Thicken1`,
  upstream's icons), and a failed surface extrude shows its error there instead of on its sketch.
- **`surface.extrude`**: picked curves chained end to end (open or closed, upstream `curve_chains`) and/or profiles
  (by default every profile, shared sides merged as `merge_regions`), swept along the sketch normal into walls
  without caps, each facing the curve's direction crossed with the normal. Roles `side:<curve>`, open edges with
  `bottom`, `top` or `end`. A curve that ends at a circle's angle-0 point builds in either pick order, as
  upstream's: one chain when the curve is picked first, two when the circle is. Curves that cross each sweep a wall
  named for their own curve (a wall's curve is the nearest one that runs square to its normal), and an arc whose ends
  all but meet sweeps a full ring: its length is measured along the arc, not across its chord.
- The surface kernel code frees the raw OCCT handles it makes (a prism's shape and wire, a turned sheet, the offset
  skin, the sewn solid and the loft wires of a thicken); each one left behind kept its whole B-rep on the WASM heap.
- **S2: `surface.thicken`**: a surface grows along its normals by a signed `thickness`, or half each way with
  `symmetric`; the surface stays, and with `operation: new` the solid is a new body. Built from OCCT's offset by join, a
  planar (else ruled) wall per open edge and sewing, not `MakeThickSolidBySimple`, which gives wrong volumes at a
  sharp crease. Upstream's #13704 oracle matches to rounding; an offset past a face's radius of curvature is refused
  naming the collapse and the radius (exact for a cylinder, sampled for a spline's or an ellipse's wall), and so are
  a ring's outline and hole grown into each other, and walls of one chain that cross or touch (a hook thickened
  toward its own leg). Replay refuses a logged thicken whose `operation` it does not know or whose `symmetric` is not a
  boolean, as the command does. A spline or ellipse sheet thickens too: a surface extrude relaxes a spline's piece joins to C1 (OCCT's
  offset refuses a face C0 inside) and gives an ellipse's quarters a wall each.
- **Thicken's join, cut and intersect** (upstream `apply_traced`; the booleans landed first, decision 4 of the plan):
  the thickened solid is applied to `targets` as an extrude's tool is, the targets recorded by the steps that made them
  (`decided.targets`), so a rename keeps them. With no targets the scope is every body before the step. A join makes
  a new body when nothing solid is left to join. A cut whose slab misses every body warns in upstream's words for a
  thicken: `the cut removes no material; check that the thickened surface overlaps a body` (fa54c63e77, #30117).
- **Surface bodies in a boolean's scope**, for the extrude's, the thicken's, the emboss's and the engrave's (upstream
  `apply_traced_with`, #12326, #17587):
  - A join with no targets leaves every surface body alone.
  - A cut with no targets leaves them alone when it has a solid to cut, and otherwise each one its tool misses.
  - A thicken leaves its own surface alone unless it names it.
  - Any other surface body fails the step, naming it: `Sheet is a surface body, and an intersect needs a solid:
    Thicken it first`.
  - `solid.combine` refuses a surface body the same way (a join's target or tool, a cut's or an intersect's tool),
    as upstream's Combine does (#15913, #18708).
  - `solid.emboss` and `solid.engrave` take the same rules for their scope (an emboss joins, a deboss and an engrave
    cut), as upstream's emboss applies its tools through `apply_traced`: a sheet beside the block they mark is left
    alone. They landed with plan scans (PR #47) after this branch began. An emboss or an engrave on a surface's face, and
    a deboss whose only body is a tube sheet (which the wrap onto a wall would take), fail naming the surface.
  - An intersect (an extrude's or a thicken's) or a raised emboss with no targets is refused when it is called if the
    design has only surface bodies, as a cut with no body is.
  - Upstream's messages also point to Surface › Trim and Stitch, which NuoCAD does not have yet.
- **Thicken keeps its surface across a rename** (owner, 2026-12-10), unlike upstream, whose `Thicken { bodies }`
  reads the body by name. The entry records the step that made the body (`decided.bodies`), and replay reads that
  step's body: renaming the surface keeps the thicken, a body made later under the old name is not thickened
  instead, and an amend may name only a body made before the thicken. An entry without the record reads the body the
  last step before it of that name made, never one made after it.
- **Kernel failure paths** (pre-landing review): a surface extrude or a thicken that fails after building a shape frees
  it, and a WebAssembly trap is latched before anything is freed, so a free on a trapped instance never hides the
  failure or lets a later build run on the suspect heap.
- **STL and 3MF export of a surface body** (rebase on the mesh export, PR #49): the print tessellation refuses it as a
  surface body before meshing (S1), so `file.save_mesh` names it as one; a closed body whose mesh comes out open keeps
  upstream's "not a clean closed surface" reason. `tests/stl-export.test.ts` covers both.
- Ledger: `surface.extrude`, `surface.thicken`, `SurfaceExtrude` and `Thicken` ported and reconciled at `0d753a90`;
  `inspect.measure` reconciled. Upstream's one wall for a whole spline or ellipse in a surface extrude (8521e0c81a,
  #27717) is listed in `TODOS.md` to port later. Recorded session `tests/sessions/surfaces`, recorded again: main's
  point merging (#20489) joins the wall's line to the bend's end, and the session gains a thicken cut. Tests in
  `tests/surfaces.test.ts`, and the Measure dialog's surface body in `tests/ui-measure.test.ts`.

### STL and 3MF export at 0d753a90 (2026-12-16)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223` (the ledger pin, unchanged). M4 of
`docs/plans/2026-11-18-extensions-mesh-assemblies.md` (mesh export from the print tessellation).

- **`file.save_mesh`** (upstream `crates/engine/src/cmd/file.rs` `save_mesh`, `crates/io/src/lib.rs` `stl_binary`,
  `stl_ascii` and `MeshQuality`, `crates/io/src/threemf.rs` `write_3mf`, and `crates/ui-egui/src/dialogs_save_mesh.rs` at
  `0d753a90`): the design's bodies as one STL, binary or ASCII, or as a 3MF. Bodies default to all, in design order; `quality` takes upstream's
  standard, fine and finest (a chord of 2e-4, 5e-5 or 1e-5 of each body's box diagonal, never below 0.001 mm) and
  `chord` a chord in mm (0.001 to 1000, not together with `quality`), as upstream's code does. The binary facets are
  upstream's: 32-bit corners, a facet whose corners collapse at that precision skipped, the count of facets written.
  The 3MF is upstream's package (`src/ops/threemf.ts`): `[Content_Types].xml`, `_rels/.rels` and `3D/3dmodel.model`,
  one object per body named after it, a build item each, its vertices shared and merged at 32-bit precision, a triangle
  that collapses there left out, the numbers printed as Rust prints an f32, the parts deflated with the zip's 1980 time
  so the same design gives the same bytes. Differences from upstream:
  - It is a read, as `sketch.export_dxf`: no log entry, and the STL comes back as `data` (base64, or the text for ASCII)
    with its size, triangle count and per-body chords. `path` is refused, since NuoCAD's core writes no files; the app
    saves the bytes.
  - It is refused while any step fails, conflicts or is skipped, naming the steps (upstream writes what built).
  - A body that is not closed is refused, with upstream's warning as the reason ("the mesh written is not a clean
    closed surface: …"); upstream writes it and warns. NuoCAD's print tessellation already refused such a body (M1).
  - `units` (mm, cm, m, in, ft; default mm): STL has no unit field, so 1 in the file is 1 of the unit named; a 3MF
    names it in `<model unit>` (inch, centimeter…), so a slicer scales it right. Upstream writes millimetres only.
    `name` names the STL's solid (upstream takes it from the path's file stem); a 3MF does not hold it. A 3MF's Title,
    Designer, Description and LicenseTerms come from the design properties, as upstream's (see the design properties
    entry above).
  - The header is `NuoCAD STL <name> units=<unit>`. ASCII holds the binary file's facets: the 32-bit values in the
    shortest `{:e}` form that reads back as the same float, collapsed facets skipped (upstream prints the 64-bit values
    and keeps every facet). Normals are computed from the 32-bit corners (upstream: the 64-bit ones).
  - `ascii` is taken without `format`, and `ascii: true` with `format: 3mf` is refused (upstream ignores it there).
    A 3MF has no colours (NuoCAD bodies have none yet) and no package thumbnail (upstream renders the design; the core
    has no renderer). Not ported: `3mf-tagged` (each triangle's B-rep face), `objects: component` (waits for
    components), `slicer`, `single_instance`, `lay_on_print_faces` and `flat_faces`, each refused by name; upstream's
    per-format `file.export_stl` and `file.export_3mf` (with `solids`) are not ported.
  - The angular tolerance stays the kernel's 0.3 rad (about 17°): upstream has none to port.
- **Save As Mesh dialog** (`src/ui/dialogs/SaveMeshDialog.tsx`, `src/ui/meshExport.ts`): Bodies (Selected, Visible or
  All; upstream's dialog has Select All and Select Visible), Format (STL binary, STL ASCII or 3MF), Quality (upstream's three or a
  chord in mm), Units, and Files (one file, or one STL per body in a zip, which upstream does not have). It shows the
  triangle count and size of what Save writes, computed while the fields settle, and says what 1 unit in the file is:
  a 3MF names its unit, and an STL in another unit than mm is read as mm by a slicer, so the dialog says how much too
  small a print would come out.
  A chord out of range is refused with its reason, never clamped. The last settings are kept in the preferences
  (`save_mesh_*`, unpaged as upstream's `save_mesh_format` and `save_mesh_quality`). File › Save as mesh… opens it.
- **Export evidence** (`src/project/evidence.ts`, NuoCAD's own): each file an export saves adds a record to
  `evidence.jsonl` in the `.nuocad` container with the command, its parameters, the log revision it read, and the file's
  name, size and SHA-256 (a zip lists its members' hashes too). STL, 3MF and DXF exports record one; the status line names
  the record, and the design is marked changed so the record is kept when it is saved. `bun scripts/project.ts evidence
  <file.nuocad> [<exported file>...]` lists the records, or names the record and revision a file came from. The README's
  principles say every later export does the same.
- **Sessions take reads**: a calls file (`tests/sessions/README.md`) may hold `{read, params, intent, refused?, expect?}`
  entries, checked when recorded and leaving no log entry. The `stl-export` session exports a block and a pin, in inches,
  at Fine, at a 0.05 mm chord and as a 3MF in centimetres, and is refused ASCII 3MF, a 0.0001 mm chord and an unknown
  body. A demo (a calls file with a `title`) holds no reads: it plays steps.
- `file.save`'s `also_export` (STL, 3MF or STEP written beside the design file) stays refused: NuoCAD's core writes no
  files, and a browser has no folder beside the design to write into; Save As Mesh is the way to an STL or 3MF.
- Tests: `tests/stl-export.test.ts` (facets of a box, ASCII equal to binary, triangle counts against the chord, units,
  bodies, refusals, the gate, an open surface through a wrapped kernel, a 3MF read back from its package, the writers), `tests/ui-save-mesh.test.ts`,
  `tests/evidence.test.ts`, the DXF export's record in `tests/ui.test.ts`, and the `stl-export` session.
- **Pre-landing review fixes:**
  - A Save as mesh the browser refuses (the picker, a permission, a full disk) says why on the status line; it was an
    unhandled rejection with no message.
  - An export's record goes to the design it was made from: a design opened while the save picker waited gets none,
    and the status says so (STL, 3MF and DXF).
  - Take over (a demo continued as one's own design) keeps only the export records of the revisions it keeps, as it
    does voice notes: the cut design's later revisions will name other content.
  - `bun scripts/project.ts evidence` escapes control characters in what a record says, and has fixtures in
    `scripts/tests/run.sh`.
  - Adversarial review: a per-body zip is the same bytes in every time zone (fflate writes local time; the date was a
    UTC instant). Opening Save as mesh while a sketch is being edited leaves the sketch open: it landed a
    `sketch.finish`, and an export is a read. A record's id goes past every id in use, so a Take over cut cannot make
    one id name two exports. A 3MF leaves out U+FFFE, U+FFFF and lone surrogates in names, as it does control
    characters (upstream writes the first two, which XML 1.0 does not allow).

### Feature demos, D4 the demo banner and Take over (2026-12-14)

- **A demo says it is one:** while a demo plays, a banner across the top of the viewport names it and its step, with a
  large Stop button (Space stops and plays on too). Its caption moves under the banner.
- **Stop, then Resume or continue yourself:** stopped, the banner offers Resume and Continue from here myself. Continuing
  opens the design shown as an unsaved design `<title> (from demo)`: undo walks back through the demo's steps, Save
  asks where to write, and leaving it untouched asks nothing. The rest of the demo is dropped, so it cannot be resumed.
  At the end the banner offers Take over the design and Watch again; × or Esc leaves the demo.
- The replay bar's interval list holds 1.5 s, the pace demos play at; it showed 0.25 s for it.
- **A demo's pointer goes to what a step picks in the model:** a face at its centre (a sketch on a face, Project,
  Intersect), an edge at its midpoint (a fillet's, also once a combine renamed it), a body at its middle (a combine's
  bodies, an extrude's targets), and an extrude's region at its point. Sketch Pattern, Offset, Intersect and Redefine
  Sketch Plane steps show their dialog card. Three demos recorded again for it (their logs unchanged).
- Take over before a demo's first step leaves no session track behind in the new design (each named the demo's log).
- **The arrow keys after merging `main`:** main's port of upstream's arrow keys (`arrowTurn`, through a rolled view
  too) turns left and right the way a mouse drag that way does, as the owner asked for the arrow keys on 2026-12-14;
  up and down stay upstream's.
- **Pre-landing review fixes:**
  - Take over closes the dialog and puts down the tool of the step it stops at, so a later replay of the design shows
    no demo dialog card over the person's own steps. A malformed line in a track is skipped, a track that ended earlier
    is left as it ended, and a full track keeps room for the closes.
  - Space and the banner's buttons wait while Export Video records the demo, as the replay bar does. A stopped play
    returns at once, so a cancelled export no longer holds the lock through a long voice note.
  - Stop halts on the step shown even while the worker still answers the next one, and the runtime shows that step too,
    so a measure reads the body on screen. The newest demo picked plays, however the loads and the replay's begin
    finish, and the person's pace comes back after it.
  - A demo picked from Help › Demos… leaves the focus off the Help button, so Space stops it; a demo that cannot start
    gives the focus back (a pick a later one replaced leaves it to that one). A demo shows its own bodies though the
    open design hid bodies of the same name.
  - The pointer reaches every pick of a step within the 1.5 s pause (an 8-point spline lost its last clicks), clicks a
    snapped line end, a centre-point slot's width and an ellipse's minor radius, and finds a body a later step changed.
    Two demos recorded again for it (their logs unchanged).
  - A demo whose sketch grows past the view is framed whole, unless the view was turned by hand or still glides to a
    sketch.
  - The gallery cards name Redefine Sketch Plane, Edit Step, Undo and Redo rather than the raw operations.
  - The badge's dot stops pulsing under reduced motion.
  - `bun scripts/project.ts record` keeps a project's voice notes and other files while its log comes out the same, also
    for a calls file that lost its title.

### Feature demos, D5 six demos covering every construction command (2026-12-14)

- **Five new demos** beside Sketch basics, several feature groups to a demo (owner: "a handful"): Shapes and curves (a
  control panel tag), Constraints and dimensions (a lever), Sketch editing (a mounting plate), Solid modeling (a pillow
  block), Sketching on a part (an angle bracket). Together they show every command a log can hold.
- **A demo coverage gate** (`tests/sessions.test.ts`): every logged command and the op, amend and undo/redo entries
  appear in some demo; the list of gaps may only shrink. It was empty; merging `main` (PR #47) put the eleven
  plan-scans commands on it (SVG and DXF import, the canvas commands, emboss, engrave), whose demo is a TODO.
- Every demo is also a test that replays it as fast as possible without the UI and compares the picture of its
  finished part with the stored one, besides the recorded-session checks.
- **The dev server watches `demos/`**: a demo recorded while `bun run dev` runs now reaches Help › Demos…; it watched
  only `src/ui`, so the gallery kept the demos it started with until a restart.
- Six NuoCAD faults the scripts worked around are listed in `TODOS.md` ("Faults found while scripting the demos").

### The demo gallery's pictures (2026-12-14)

- **Help › Demos… is a large window of picture cards**, a grid by feature group; each card shows the finished part,
  then its title, step count, what it builds and the commands it shows (owner request: not a vertical list).
- **`bun scripts/project.ts record` draws a demo's picture** (`demos/<name>.png`, 640 × 400): the display meshes the
  viewport draws, from the home view, shaded in the theme's body colour with its dark edges on a transparent
  background (`src/runtime/thumbnail.ts`, a small software renderer, so recording needs no browser; PNGs written by
  `src/project/png.ts`). The app bundles the pictures with the demos.
- Tests: `tests/thumbnail.test.ts` (PNG round trip, a block drawn fitted with dark edges on a clear background); the
  sessions lane draws each demo's picture again and fails when more than 0.5 % of its pixels moved;
  `tests/demos.test.ts` checks the bundled picture and the card.

### The viewport's mouse orbit (2026-12-14)

- **Orbiting turns the view the other way left-right** (owner request; upstream's direction until now): a mouse drag,
  the Left and Right arrows and a trackpad's Shift+swipe, all alike, in `orbit` (`src/ui/viewport/camera.ts`). Up-down
  is unchanged. `tests/viewport-orbit.test.ts` drags, presses Right and swipes in the mounted app.

### Feature demos, D3 the gallery (2026-12-14)

NuoCAD's own feature, not a port unit (no ledger row): "Feature demos" step D3 in
`docs/plans/2026-11-18-construction-replay.md`.

- **Help › Demos…** lists the demos by feature group (title, what it builds, its step count, the commands it shows) in
  a modal window like Preferences; picking one plays it over the open design, which stays as it is. An empty design
  shows a "New to NuoCAD? Watch a demo" link to it.
- **The demo pace:** a step every 1.5 s, features growing, voice notes heard; the person's own pace comes back when the
  demo ends.
- **App only:** `src/ui/demoCatalog.ts` bundles `demos/` and only the app's `main.tsx` imports it, so the library build
  carries no demos and an embedding app shows neither the menu item nor the link.
- The `sketch-basics` caption names the toolbar's "Center Diameter Circle" (it said "Center Circle"); recorded again,
  its log unchanged.
- Tests: `tests/demos.test.ts` (the bundled catalog, the menu item and link in the mounted app, the window keeping the
  app's keys behind it, a picked demo playing at the demo pace and the pace put back).

### Feature demos, D2 the generated track (2026-12-13)

NuoCAD's own feature, not a port unit (no ledger row): "Feature demos" step D2 in
`docs/plans/2026-11-18-construction-replay.md`.

- **A demo plays with a pointer, its tools, dialog cards and captions.** `bun scripts/project.ts record` writes a
  session track generated from the demo's calls into its project (`sessions/demo.jsonl`, `src/runtime/demo-track.ts`):
  per step its caption, the sketch tool, the dialog it is made in (Create Sketch, Extrude, Fillet, Combine) and a
  click at every point it places, in model coordinates on the sketch's plane. No camera: the replay turns to each new
  feature. `demos/sketch-basics.nuocad` is recorded again with it.
- **A `caption` track event**, shown as a card at the top centre of the viewport while its step plays, and drawn into
  Export Video (wrapped to the card's width).
- **Re-recording a demo keeps its voice notes** while the log comes out the same, and refuses with `E_AUDIO` when the
  log changed under them.
- The session track's file shape (header, `serializeTrack`, `logIdOf`) moved to `src/project/track-file.ts`, so a
  script writes a track without loading the UI; `src/ui/track.ts` re-exports it.
- Tests: `tests/demo-track.test.ts` (clicks, dialogs, event revisions, a non-XY plane), the sessions lane compares each
  demo's stored track with a fresh one, `tests/ui.test.ts` checks the caption and card over the replay and the video's
  wrapping, `scripts/tests/run.sh` the voice-note rule.

### Feature demos, D1 the demo corpus (2026-12-13)

NuoCAD's own feature, not a port unit (no ledger row). The plan is "Feature demos" in
`docs/plans/2026-11-18-construction-replay.md`, which also gains the two owner requests it came from;
`docs/plans/README.md` now indexes every plan, `AGENTS.md` points agents at it before they plan, and
`scripts/check-port-docs.sh` fails while a plan has no line there.

- **`demos/`**: one scripted demo per feature group, each also a regression test. The first, `sketch-basics`, builds a
  mounting plate (Line, Tangent Arc, the three circle tools, a slot, a hexagon, Extrude; 21,297.8 mm³). Watch it with
  File › Watch Recording…; the gallery, the pointer track and Take over follow (D2 to D4).
- **A calls file with a `title` is a demo** (`src/runtime/record.ts`): it names its `group` and `order`, gives every
  call a `say` caption, and refuses no call; `bun scripts/project.ts record` refuses an unfit demo (`E_RECORD_CALL`).
- **`tests/sessions.test.ts` runs over `tests/sessions/` and `demos/`**, and checks every demo for its calls file,
  captions, no failed step or open conflict, unique titles and orders, and a line in `demos/README.md`.
  `tests/record.test.ts` covers the demo rules, `scripts/tests/run.sh` the CLI refusals.

### Plan scans read again at 0d753a90 (2026-12-13)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223`, the ledger pin the booleans branch (PR #45) moved to,
merged into this branch. The nine units plan scans ported at `54dafd85` (`sketch.insert_svg`, `sketch.drawing_bounds` and
the seven `canvas.*` commands) were read again at the new pin; each row's ledger note says what changed upstream and
what was decided. The new pin adds no `canvas.*` id, so 540 ids are in scope (533 at `0d753a90` plus `canvas.*`);
`canvas.decal` came in on 2026-12-14, 541.

- **Extrude extents** (upstream `crates/doc/src/eval.rs`'s Extrude arm, `extent_sides`, `second_side` and
  `through_all_*`, `crates/engine/src/cmd/features.rs`'s params and `crates/ui-egui`'s Extrude dialog and arrows at
  `0d753a90`): `solid.extrude` takes a taper (`taper`, `taper2`: the side walls drafted by OCCT, positive growing toward
  the far end, each side of a symmetric or two-sided extrude drafted from the sketch's plane; oracle 05 at its analytic
  totals), Through All (`through_all: true` or `extent: "through_all"`: past every body in scope, read again on each
  rebuild, so a hole stays through when its body grows; a join stops on the far corner), Two Sides (`distance2`,
  `through_all2`) and To Object (`to` as a point, a face or a corner, and `to_offset`). A point is recorded when the step
  lands as the corner or the face parallel to the sketch there, by step and role, so the extrude follows that face
  through amends and renames; a lost face is a conflict a rebind answers. Differences from upstream: To Object takes
  faces parallel to the sketch, corners and points only (a slanted or curved face is refused in upstream's words);
  a distance beside `through_all` or `to` is refused; a taper of a spline or ellipse wall is refused; `to2`,
  `extend_to_face`, `start_offset`, `from`, `to_next`, `thin` and the other unported keys are refused by name. The
  app's Extrude dialog offers Direction Two Sides, Extent Type Distance / To Object / All with a To Object pick and To
  Offset, Extent Type 2 and Distance 2, Taper Angle and Taper Angle 2; the arrow stands at All's reach or the To
  object's level, and Two Sides draws a second arrow with its own Distance 2 box (the taper handle is not ported).
  Tests: `tests/extrude-extents.test.ts`, `tests/ui-extrude-extents.test.ts`, oracle cases 03 (now built with
  `through_all` as sent) and 05, and the `extrude-extents` session.
- **Emboss round a cylinder wall** (upstream `crates/feature-plastic/src/emboss.rs` `emboss_cylinder_at`, `emboss_impl`,
  `infer_cylinder_emboss` and the cylinder branch of `emboss_project_pieces`, `features_more.rs`
  `infer_emboss_selection`, `solidcore/crates/cad-geom/src/cylinder.rs`, and `ui-egui/src/place_gizmo/emboss.rs`
  `Onto::Wall`, at `0d753a903ace19a2d8c0ddee6f98d845df70b223`): `solid.emboss` now takes a cylinder wall as its
  `face` (a whole cylinder or sleeve, a bore, a partial wall such as a half tube). A sketch on a plane touching the wall
  has its profiles wrapped round it, each keeping its length round the wall, so a profile of area A adds or takes
  A·|rr² − r²|/(2r); a 40 mm badge across the back of a radius 10 cylinder wraps (+210). Any other sketch lays each
  profile on the wall at its centroid. With no face, a sketch touching a cylinder wall the profiles reach wraps round
  it unless a flat face in the sketch's plane holds them (#21195), and two bodies whose walls it touches are refused
  until `targets` names one. Upstream's refusals keep their words: a profile past an end or round past a whole turn,
  off a partial wall's edge, a depth through the axis or the tube's wall, a raised profile running into the body or a
  sunk one breaking out of it, a depth not below the radius. The kernel seam gains `wrap` (OCCT edges on a
  `Geom_CylindricalSurface`, sewn into a solid). `faceSurfaces` now reports a cylinder's angles, whether it goes all the
  way round, whether its outer loop is a rectangle in angle and height, and points along its holes. The Emboss handles
  stand on a wall Target Face and drag the profiles round it. Differences from upstream: the wall a sketch with no face
  touches is found again at each replay, not recorded. OCCT's one face with a seam is read as upstream's two half faces:
  the seam goes wherever the profiles leave room. A face all the way round is laid on the side facing the sketch,
  since NuoCAD records the face, not the point it was picked at. A wall carrying an earlier emboss keeps profiles out
  of the box round each hole (upstream reads the hole's edges exactly). The wrap is fused or cut, not rebuilt as
  upstream's B-rep. Still refused as not ported: other curved faces (sphere, torus, free-form), walls that are not a
  rectangle in angle and height (a notch, a slanted end), tangent rings (#22845, #21423), and a partial wall carrying on
  onto a tangent flat. Tests: upstream's cylinder cases in `tests/emboss.test.ts` with their volumes, the wall handles
  in `tests/ui-emboss.test.ts`, and the `emboss` session (a tag wrapped, amended and refused past the top; a band sunk
  with no face).

- **`canvas.decal`** (upstream `crates/engine/src/cmd/sketch_canvas.rs` `place(..., decal=true)`,
  `crates/engine/src/cmd/sketch_face.rs` for the face pick and its refusals, and `crates/ui-egui/src/ref_images.rs` for the
  cover, #25562, at `0d753a90`): an opaque image (opacity 1, named Decal1, Decal2…) on a body's flat face. It lands as a
  `canvas.insert` step whose plane names the face by its step and role, so the decal follows the face through amends,
  undo and renames, and edit, amend and delete are the canvas's own. The face is a point on it (`[x, y, z]` or
  `{face: [x, y, z]}`, the point becoming `at`) or `{face: {step, role|index}}`; upstream's wording refuses a point on
  two faces, on a curved face or on none. `canvas.insert` takes a face by a point too. The app gains SKETCH > INSERT >
  Decal: one click on a face places it and opens the Edit card. The viewport draws any picture on a face (offset 0)
  clipped to the face (`src/ui/decalCover.ts`), hidden with its body and in Wireframe, and whole while edited or while
  Calibrate or Straighten pick its points. Differences from upstream: a canvas.insert step instead of its own command
  in the log; the fixed copy `{face: {body, path, fixed}}` and body/index/path picks are refused; no URDF export.
  Tests: `tests/canvas-decal.test.ts`, `tests/ui-decal-cover.test.ts`, the Decal case in `tests/ui-canvases.test.ts`,
  and the `decals` session.

- **Free orbit and roll** (upstream `crates/viewport/src/camera.rs`, `arcball.rs` and `crates/ui-egui/src/navigation.rs`
  at `0d753a90`): the owner wanted to turn the model "as if grabbing a ball", relative to how they look at it, where a
  drag recomputed from its start made the axes feel locked. Every orbit is now a step per pointer move applied to the
  camera as it is. Preferences gain a Navigation page (Input > Navigation) with upstream's settings and defaults:
  Orbit Turntable | Free (`free_orbit`; Free turns about the screen's own axes through both poles), Rounded Arcball
  (FreeCAD) and its sensitivity, Turn around the vertical axis, Free orbit while holding (`free_orbit_key`: none, Alt,
  Ctrl/Cmd, read at the press only and only where the binding does not need the key), Orbiting stands a rolled view
  upright and A drag keeps the navigation it started with. The camera has a `roll` (absent in older recordings, which
  load as upright): it is drawn and picked through, standard views, Home and Look At level it, Fit keeps it, a
  rolled glide turns the shortest way, the compass turns the shortest way and squares to an axis (`turned_to`), the
  arrow keys follow the screen through it, and "When a sketch ends: unless turned" counts it. Shift during an orbit
  drag (not Shift+middle) snaps to the nearest axis or diagonal, and a free orbit's roll to a quarter turn. The
  turntable's horizontal direction now matches upstream (`yaw + dx`; a Shift+swipe on the trackpad turns the other
  way than before too). A Ctrl/Cmd+left press orbits only from empty space without Shift or Alt, as upstream's: a
  Ctrl+click on geometry toggles the selection again. Differences from upstream: the turntable steps per move instead of
  summing the drag from its start (a pitch held at a pole tilts back at once); Up and Down on an upright view stop at
  the pole (upstream's step flips the view round there on every frame of a held arrow); with "A drag keeps the
  navigation" off only Shift+middle changes mode mid-drag, the free-orbit key still being read at the press; no orbit
  point, Roll key, Level View, navigator arrows or 3D mouse (`orbit_on_screen`), which NuoCAD does not have yet. Tests:
  `tests/orbit.test.ts` (upstream's camera, arcball and navigation tests, the owner's case, the bindings) and the
  Navigation page in `tests/preferences-window.test.ts`.
- **`canvas.to_sketch` `regions`, `resolution` and `keep_small_contours`** (upstream 6117143f04, d06ad3b3f7, 3637f78718):
  `regions` traces 1 to 64 picked regions together, each with its own colour tolerance (not with `at` or `tolerance`);
  `resolution` sets the working picture's longest side (1 to 40,000,000 pixels, default 512, a smaller picture never
  enlarged); `keep_small_contours`, with `regions`, keeps the small outlines the trace drops otherwise. Upstream's tests
  are ported (`tests/canvas-trace.test.ts`), and the hostile-params seeds cover the new keys. The Trace Region dialog
  still sends one tolerance for all its points.
- **A photo's EXIF orientation** (upstream #19112, `crates/image-orientation`): a phone photo stored on its side with an
  orientation tag now shows upright. `src/image/orientation.ts` reads the orientation from a JPEG's APP1 or a PNG's
  `eXIf` chunk as upstream does (no decoding; a damaged, late or second block reads as upstream reads it); canvas.insert
  records it in its step (only when it is not 1, so older steps show their image as stored, as upstream's older designs
  do); the canvas is shaped, framed and calibrated by the picture as it shows, the insert's reply gives those pixels,
  and Canvas to Sketch and the Trace Region preview trace the picture turned upright. The viewport draws such a photo
  through a 2D canvas, whose `drawImage` applies the orientation. Upstream's tests are ported
  (`tests/image-orientation.test.ts`).
- **The SVG reader follows upstream's at `0d753a90`** (`src/sketch/svg.ts`, each change with upstream's test in
  `tests/svg-import.test.ts`): a shape's lengths keep their unit, and a percentage is of the viewport it stands in (a
  radius of its diagonal over √2); a `rect` keeps its rounded corners (`rx`, `ry`, each standing in for the other,
  clamped to half the side); a nested `svg` is a viewport of its own, drawn in the box its `x`, `y`, `width`, `height`
  and `viewBox` give it; what a reference draws stands in its own units; a nested `svg`, a `symbol` and the root fit
  their `viewBox` as `preserveAspectRatio` says (so a root whose `viewBox` differs in shape from its `width` and
  `height` is no longer stretched); and the characters references read again are bounded (#21468). The new `group` key
  of `sketch.insert_svg` (a drawing as one sketch group) is refused until sketch groups are ported. No recorded session
  moved.

### Plan scans to sketches (2026-12-13)

**solidcraft commit:** `54dafd856a4ca349dfce7ece7446447405a3a761`, the ledger pin when these steps were ported. Steps of
`docs/plans/2026-12-13-plan-scans.md`. The booleans branch since moved the pin to `0d753a90`; the entry above says what
these units took from it.

- **P0, canvases in scope.** The owner took `canvas.*` into the port's scope: six placement commands and
  `canvas.to_sketch` (500 ids, from 493); `canvas.decal` stays out until appearances. The plan covers SVG import
  with a filter set, SVG fuzzing, canvases, the tracer, a compute bridge for heavy local software (Unlimited-SVG,
  later Wingwright's aerodynamics), booleans, emboss, NuoCAD's own engrave, and a three-view-to-solid mode. TODOS
  gains the idea of calibrating a canvas from its dimension text.
- **P1, SVG import (core).** `sketch.insert_svg` and `sketch.drawing_bounds` are ported (upstream's
  `crates/io/src/svg.rs` and `crates/engine/src/cmd/sketch_import.rs` at `54dafd856a4c`). An SVG's text goes into the
  open sketch as lines, circles, arcs, ellipses and control splines (a quadratic as its exact cubic), sized by
  `width`, `height` or `scale`, read at a `dpi`, sized by its sheet with `size_from`, turned, placed by its origin or
  middle, its runs of lines simplified, and held with `fixed`. The insert is a sketch edit: it replays from its
  decision and an amend keeps its ids. `sketch.drawing_bounds` is a registry read that gives the box, the sheet, the
  edge count and, with `fit`, the smallest Simplify distance that fits. Differences from upstream: `path` is refused
  (the app sends the file's text); `plane` and `name` are refused (the insert goes into the open sketch); text is
  left out with a warning; a DXF format is refused until `sketch.insert_dxf` is ported. NuoCAD's sketch limit and
  the solver's are refused before anything is added: 2000 unknowns, 600 in one connected outline, and a bound on
  the dense diagnosis, where each Fix adds two equations. The parser `readSvgDrawing` (`src/sketch/svg.ts`) gives
  each piece with its source element and each element with its span, for the import dialog to reuse.
- **P2, SVG fuzzing.** `tests/svg-fuzz.test.ts` sends generated SVGs (a grammar of every element, attribute and path
  command the reader takes, each document in two spellings that must read the same) and mutated ones (a seed corpus
  of an Inkscape plan, a logo, a CAD export and the reader tests' inputs, broken, truncated, nested thousands deep,
  given huge paths, reference bombs and hostile numbers) through the reader, the planner, `sketch.insert_svg` and
  `sketch.drawing_bounds`. Each case must be a drawing or a typed refusal that commits nothing, give the same answer
  twice, replay to the same sketch, insert inside the box `drawing_bounds` gives, take `fit`'s `auto_simplify`, and
  stay within a time budget; reading must grow linearly with the input. The default run is 300 cases with a fixed
  seed; `SVG_FUZZ_ITERATIONS` and `SVG_FUZZ_SEED` run longer, and every input that failed is kept under
  `tests/svg-fuzz/regressions/`. Fixed: an arc's flags written with nothing after them (`a1 1 0 011 1`, as svgo
  writes them) dropped the arc, and text read through references was not counted as reference work (a 35 KB file
  took over half a minute), both as upstream has them (to be filed upstream); the tokenizer searched for `&` from each piece of
  text to the end of the file (quadratic); a drawing placed far outside the modelling range compared every point
  with every other before it was refused; `sketch.drawing_bounds` refused `dpi: null`, which the insert and
  upstream read as the default. Finding profiles among many overlapping curves takes seconds (TODOS).
- **P1, the Insert SVG dialog and its filter set.** SKETCH › INSERT › Insert SVG (upstream's place and `svg` icon)
  picks an `.svg` or `.svgz` file and opens INSERT SVG, ported from ui-egui `dialogs_insert_drawing.rs` at
  `54dafd856a4c`: Place by (Middle or File origin), X, Y, Resolution, Width and Height (typing one sets Scale), Scale,
  Angle, and Simplify with Auto from `sketch.drawing_bounds`' `fit`. NuoCAD adds Size from, Tolerance and Fixed, and,
  with no sketch open, the plane of a new one (XY, XZ, YZ, or a plane or face picked in the view or the browser): OK
  then logs two steps, `sketch.create` and the insert. A filter (`src/sketch/svgFilter.ts`) sorts the file's elements
  into Text, Images (always left out), Hidden, Fill only, Hatching, Arrowheads and ticks and Tiny (under 0.5% of the
  diagonal, editable), and into one row per stroke colour and per top-level group; an element any switched-off row
  holds is left out, and a click on it in the dialog's preview keeps or removes it whatever the rows say. OK sends
  the file's text with those elements cut out (a kept `<use>` of a removed element gets an untouched copy), logged as
  "Insert SVG <file name>". The preview ghosts what is left out; a ghost of the placed drawing lies on the sketch
  plane; the insert's warnings and the sketch's and solver's size refusals, with what fixes them, show before OK.
- **P3, canvases (core).** `canvas.insert`, `canvas.edit`, `canvas.frame_sketch`, `canvas.calibrate`,
  `canvas.straighten` and `canvas.delete` are ported (upstream's `crates/doc/src/canvas.rs` and
  `crates/engine/src/cmd/sketch_canvas.rs` at `54dafd856a4ca349dfce7ece7446447405a3a761`): a reference image on a
  plane, with upstream's defaults (width 100 mm, opacity 0.5), refusals (locked, anchored), Calibrate scaling about
  `a`, Straighten turning the shorter way about `a`, `frame` (true, or `"auto"` in the open sketch's plane) and the
  16 MiB cap. The image is a project asset, `assets/<sha256>.png|jpg`, stored once per hash and saved and reopened
  with the `.nuocad` file; the core reads no files. The app adds bytes with the runtime's `asset.add`
  (`store.addAsset`), and the MCP server, given a file path, reads it and inserts the canvas in one call. PNG and
  JPEG are sniffed from their headers as upstream's `image_info` does, and a declared size over 2^27 pixels is
  refused. An SVG is drawn into a PNG by the browser first (`src/ui/canvasSvg.ts`: longest side 1024 by default,
  4096 at most, scripts, handlers, `foreignObject` and outside references taken out), for the Insert Canvas dialog
  of P4. Canvas steps build no geometry; the snapshot, `get_state` and the session fingerprint list the canvases
  with their world corners, and an anchored canvas follows its sketch's points after every solve, bound by step
  and point ids so a rename keeps it. Frame Sketch lands its sketch, construction rectangle and anchor as one undo
  step. Differences from upstream (the ledger rows' notes): `path` names an asset, `data` and `resolution` are
  refused; planes are origin or explicit ones with a numeric offset (no faces or construction planes); no
  components or decals; references are step ids or names. A recorded session (`tests/sessions/canvases`) uses every
  command; calls files can carry assets.
- **P4, canvases in the UI.** Ported from ui-egui `browser.rs`, `browser_canvas.rs` and `sketch_tools.rs` at
  `54dafd856a4c`, with the registry regenerated so its seven `canvas.*` commands are listed (500 ids). Each visible
  canvas is drawn as a textured quad on its corners, at its opacity and flip, under the sketch's lines and
  see-through to picks (`src/ui/viewport/CanvasImages.tsx`). Its bytes are fetched once per asset, and a texture is
  freed when nothing draws it. A missing asset is drawn as a hatched placeholder, and its browser row warns. An
  anchored canvas follows its sketch while a sketch drag previews. Insert Canvas (SKETCH › INSERT, upstream's
  `canvas` icon) picks a PNG, JPEG or SVG. An SVG is drawn into a PNG at the Resolution field. The dialog sets the
  plane (XY, XZ, YZ or the open sketch's, which is the default), centre, width, angle, opacity, flip, name and frame
  in the sketch, with a live preview. OK sends `asset.add`, then `canvas.insert`, and selects the new canvas. Edit
  Canvas covers every `canvas.edit` key, plus Follow a frame (which runs Frame Sketch, or clears `anchor`). Calibrate
  and Straighten take two clicks on the image, which snap to sketch points on its plane within 8 px, or typed points,
  and show A/B markers and the result before OK. A selected canvas can be dragged on its plane, landing one
  `canvas.edit` `center` step. A locked or anchored canvas refuses moves with upstream's reasons, and its fields and
  menu items are greyed. The browser has a Canvases folder: an eye per row, a lock badge, double-click to edit,
  rename in place, and upstream's context menu in its order (Canvas to Sketch and Trace Region came with P5).
  Keys: Delete, F2 to rename, V to show or hide. Differences from upstream: a dialog places the image instead of
  upstream's click-to-place tool; Edit, Calibrate and Straighten are dialogs with OK rather than a card that edits
  live; viewport picking, dragging, snapping and the missing-image placeholder are NuoCAD's.
- **P4, the canvas UI as upstream's** (solidcraft `0d753a903ace19a2d8c0ddee6f98d845df70b223`, ui-egui
  `sketch_tools.rs`, `browser_canvas.rs` and `delete.rs`, engine `delete.rs` and `sketch_canvas.rs`). Insert Canvas now
  places the picked image with one click, as upstream's tool does: on a flat body face, an origin plane (not one seen
  edge-on) or, with a sketch open, anywhere on its plane. The image is drawn under the pointer first (NuoCAD's own),
  "Frame in sketch" is kept between images (upstream's unpaged `frame_images_in_sketch`), and an image placed without
  a frame opens the Edit card. `canvas.insert` takes `plane: {face: {step, role|index}}` as `sketch.create` does: the
  face is recorded by its role and found again on every replay, so the canvas follows it through amends, undo, redo
  and reopening; a face given by a point and construction planes are still refused (`construct.*` is not ported). The
  Edit card is live: each change shows at once and lands as one `canvas.edit` when the card closes (Close, Esc, or
  another dialog or tool), so an opening is one undo step as upstream's is; Undo while the card holds changes drops
  them; ticking Follow frames the canvas at once with the changes so far as one step; an opacity slider joins the
  field, Edit Sketch shows while the canvas follows a frame, and dragging the canvas in the view moves the card's
  centre. `selection.delete` is ported for canvases (a locked one kept, its reason in `skipped`; nothing left to delete
  refused; `dry_run`), and Delete sends it as upstream's app does. `param_warnings` stays out: upstream fills it only in
  its warn parameter-check mode, which is not ported (bad params are refused). `tests/sessions/canvases` gains face
  canvases and `selection.delete` (recorded again with only those calls added: the earlier entries did not move).
- **P5, the canvas tracer.** `canvas.to_sketch` is ported from upstream's `crates/engine/src/cmd/canvas_sketch.rs`
  and `schema/canvas.rs` at `54dafd856a4c` (`src/ops/canvasTrace.ts`). It reduces the canvas image to at most 512
  pixels, tells the drawing from the background (Otsu, inverted on a dark border) or floods the regions at up to 64
  picked `at` points within a colour `tolerance`, follows their outlines with marching squares, simplifies them,
  sharpens corners and writes lines and G1 cubics on the canvas's plane, lying on the image. Images over 40
  megapixels are refused from their header. The images are decoded by NuoCAD's own PNG and JPEG decoders
  (`src/image`, no new dependency; PNG inflates with fflate), written to give the pixels upstream's `png` crate and
  zune-jpeg give, with the `image` crate's Triangle resize: the same pixels in the browser, the worker and Node. The
  trace lands as one undo step: a new sketch named `<canvas> sketch` on the canvas's plane (an anchored canvas's
  sketch plane), the `canvas.to_sketch` step recording the curves it traced, and the sketch's finish, so replay and
  reopen never decode or trace; an amend is refused (undo and trace again). Upstream's eleven tests are ported with
  their tolerances. The browser's canvas menu enables Canvas to Sketch (the whole canvas) and Trace Region, a
  dialog where a click on the canvas picks a region, Ctrl or Cmd+click adds one, with a Tolerance field and a live
  preview of the outlines. Differences from upstream: the image is the canvas's asset; a JPEG cut off mid-scan can
  differ from upstream's in its last blocks; NuoCAD's sketch and solver limits apply, as for an SVG insert.
- **P6, the compute bridge and Unlimited-SVG.** A canvas's context menu has Vectorize with Unlimited-SVG...: the
  picture, padded as the model card pads it, goes to `baidu/Unlimited-SVG` through the provider chosen on the new
  Preferences › Compute page (an HF Inference Endpoint, the HF Space `akhaliq/Unlimited-SVG-ZeroGPU`, or the local
  bridge), with progress, elapsed time and Cancel; the answer opens the Insert SVG dialog with the drawing placed on
  the picture (the canvas's plane, centre, scale, angle and flip; an anchored canvas by its anchor) and the padding
  and background switched off in its filter. The log records the SVG inserted, never the model call. `src/compute/`
  is the `ComputeHost`, with `fetch` injected and no DOM, so it can move into an Electron main process; its errors
  say what to do (auth, quota, a cold endpoint, timeout, a cut-off answer, a blocked request). `nuocad-bridge` (a
  new bin) is a Node server on 127.0.0.1 with Host and Origin checks, pairing by a printed code for a bearer token, a
  job API with server-sent events, `openai-chat` and `subprocess` adapters (for a local `vllm serve` and, later,
  Wingwright's AeroSandbox runner) and a queue per adapter. Tokens stay in the browser's storage, never in a design,
  the log or a session track. `docs/compute-bridge.md` documents it all.
- **P8, emboss.** `solid.emboss` is ported for flat faces from upstream's `features_more.rs`, `eval_more.rs` and
  `feature-plastic/src/emboss.rs` at `0d753a903ace19a2d8c0ddee6f98d845df70b223` (the pin). A sketch's profiles are
  raised (`mode: emboss`, joined) or sunk (`deboss`, cut) by `depth`, placed by `offset_x`, `offset_y` and `angle`
  (degrees, about the middle of their bounds) without changing the sketch. With no `face` they go from the sketch's
  plane into every body they meet, or the `targets`; a flat top with rounded edges or a pocket floor with rounded inside
  corners is raised flat (#21195). With a `face` (`{step, role}` or `{step, index}`, recorded by role) they are laid on
  that flat face, and a profile off it refuses the emboss with upstream's words, leaving the design as it was. An emboss
  that changes nothing, or a join apart from its target, warns. A curved face, and a sketch tangent to a cylinder wall
  the profiles reach (where upstream wraps them round the wall), are refused as not ported (TODOS). The kernel seam
  gains `faceSlab` (a flat face swept along its normal) and `faceSurfaces` (each face's plane, cylinder or other
  surface). A face a later step covered the point of (a second emboss on the same face) is found again as the one face
  of the body in its plane. SOLID › CREATE › Emboss opens upstream's EMBOSS dialog (Profiles, Target Face, Depth 1 mm,
  Type, Offset X, Offset Y, Angle, empty meaning none) with a live preview, and Edit Feature opens it again. Tests port
  upstream's planar emboss cases with their volumes; `tests/sessions/emboss` records an emboss and a deboss.
  The dialog has handles on the canvas (owner request): upstream's move marker, which drags the profiles across the
  Target Face (or, with none, across the model in the sketch) as Offset X and Offset Y on the view's round step, and
  its turn ring, which sets Angle in 5° steps, both free with Alt or Ctrl/Cmd and outlining the profiles' box while they
  drag (`place_gizmo/emboss.rs` at the pin, planar faces; a curved face shows no handles). NuoCAD adds a depth arrow,
  which upstream's Emboss lacks: the Extrude arrow, generalised with a scale, drawn at 10 times the depth (40 px at
  least) so a drag changes the depth at a tenth of Extrude's rate on a 10 times finer step. It points out of the face
  for Emboss and into the body for Deboss, and dragged back past the face it flips the Type. A value box beside its tip
  takes the Depth typed.
  A new Emboss or Deboss with no Target Face changes only the shown bodies: while some are hidden it names the shown
  ones as its `targets`, and with none shown it says "No shown body to change: show one" (upstream `op_auto.rs`
  `scope_targets` at the pin); an edit keeps what it was saved with. OK takes what the live preview built rather than
  running the boolean again (upstream T-4536, which evaluates a window's Join ahead): the preview of an Emboss or
  Extrude notes its step id, and OK of the same call at the same revision lands under it, so the replay memo serves
  the build; OK pressed while that preview is out already waited for it. Not ported: stopping a stale build and the
  250 ms quiet time (TODOS). A test moves an emboss by amend onto another face of its body and onto another body.
- **P9, engrave.** `solid.engrave` is NuoCAD's own command (upstream solidcraft has none at
  `0d753a903ace19a2d8c0ddee6f98d845df70b223`, the pin). It cuts a groove along a sketch's curves (open or closed: lines,
  arcs, circles, splines, ellipses; `curves` by id, by default every drawn curve) with a tool that turns about the
  sketch's normal: `tool: {shape: "v", angle, depth, tip_diameter?} | {shape: "ball", diameter, depth} | {shape: "flat",
  diameter, depth}`, plain numbers in mm and degrees (the V's included angle 10 to 170). The tool's section is swept
  along each curve with its up held on the normal (`BRepOffsetAPI_MakePipeShell` in binormal mode) and united with the
  tool's solid of revolution where a curve starts, ends or turns a sharp corner (no extra solid where curves meet
  tangent, none on a closed curve), then cut as an extrude's cut is; with no `face` it cuts from the sketch's plane into
  the bodies below (or the `targets`), with `face` into that flat face along the sketch's normal. The reply's `width` is
  the groove's width at the face. Refused before anything lands: a curve bending tighter than the groove's half width
  (`BadParams` at `/tool`, naming the curve, the place and the radius the tool needs), a tool as deep as a body it meets
  is thick, curves off the picked face, a sketch not parallel to it, and a curved face or a sketch tangent to a cylinder
  wall (cause `not_ported`, TODOS). The kernel seam gains two generic methods, `sweep(section, path, binormal)` and
  `revolve(section, frame, axis, angle)`, for `solid.sweep` and `solid.revolve` later. NuoCAD's own commands get a
  convention (porting guide §4 rule 11): no overlay entry or ledger row, the id allowlisted for the docs, and
  `src/ops/own-commands.ts` giving the toolbar place, icon, sentence and JSON Schema `describe_command` shows. SOLID ›
  CREATE › Engrave (after Emboss, its own icon) opens an ENGRAVE dialog: Sketch, Curves (all, or clicked in the
  viewport), Target Face, Tool (V bit, Ball end, Flat end) with a cross-section picture, Angle and Tip Diameter or
  Diameter, Depth, and the groove's Width, with a live preview; Edit Feature opens it again. Tests check each tool's
  groove against its closed form (straight V, V with a tip, ball below, at and past its radius, flat end, circle by
  Pappus, closed rectangle, arc, corner, ellipse and spline by their length); `tests/sessions/engrave` engraves with
  each tool shape. A face's outline is now read with its edges in any order (a second groove on a face the first one
  cut).
- **Trace Region's regions, and sketch names in the Browser.** Trace Region now works as upstream's card does at
  `0d753a903ace19a2d8c0ddee6f98d845df70b223` (`browser_canvas.rs`): a click picks the region there alone,
  Ctrl/Cmd+click or Shift+click adds a region or takes out the one picked there (the pick is matched against the
  regions' floods, so no duplicate row), and each region is a row with its colour, `Region N` (highlights it), its
  tolerance and Remove. One Tolerance slider (and its field) sets every region's tolerance, as upstream keeps it
  shared by a maintainer decision (`e7a621b5`); Trace sends `regions`, each with that tolerance. The view previews each
  region as a fill in its row's colour, the highlighted one stronger, beside the outlines Trace makes. Not taken:
  upstream's Resolution choice, its load meter and its Alt+wheel tolerance option. The Browser's sketch rows, the
  timeline, the sketch's degrees-of-freedom line and Edit Canvas's frame hint now show a sketch's stored name (a traced
  `Shapes sketch`, a renamed one), as upstream shows `feature.name`, and Sketch<n> by place only for a sketch with
  none; references keep holding the step id, so a rename moves nothing. `tests/sessions/canvas-trace` gains a
  `regions` trace and a rename of the extruded traced sketch.
- **Insert SVG with no sketch open makes its sketch in the same step** (upstream `sketch_import.rs` at
  `0d753a903ace19a2d8c0ddee6f98d845df70b223`). `sketch.insert_svg` takes upstream's `plane` (default XY; sketch.create's
  forms, a body's flat face included) and `name`: with no sketch open it makes a sketch there and reports
  `created_sketch`. The log keeps a `sketch.create` step and the insert step naming it, appended as one unit, so one
  undo takes both and a refused insert leaves no empty sketch behind; an amend of `plane` or `name` on the insert is
  refused (amend the `sketch.create` step). With a sketch open both are ignored, as upstream. The Insert SVG dialog sends
  one call instead of `sketch.create` and then the insert. `tests/sessions/svg-insert-plane` records it.
- **The Insert SVG dialog plans the drawing once** (upstream `dialogs_insert_drawing.rs` `preview_placement` at
  `0d753a90`). The file is read and planned once for the filter and the fields that change what is inserted (Resolution,
  Size from, Place by, Simplify, Tolerance), at the origin, scale 1 and angle 0; X, Y, Scale and Angle move that plan by
  their similarity, checking each placed point against the modelling range, instead of planning the file again on every
  keystroke. Upstream previews at a join tolerance of 1e-9 mm; NuoCAD plans at the command's tolerance, because the same
  plan counts the sketch's and the solver's limits before OK and unjoined ends would count twice. At a scale other than 1
  OK may join a gap the preview keeps, or keep one it joins; the core plans the insert itself on OK.
- **`sketch.insert_dxf`, and `sketch.drawing_bounds` reads DXF** (upstream `crates/io/src/dxf.rs`, `dxf/binary.rs`,
  `dxf/text_value.rs`, `sketch2d.rs` `bulge_arc` and `sketch_import.rs` at `0d753a903ace19a2d8c0ddee6f98d845df70b223`).
  The new reader, `src/sketch/dxfRead.ts`, takes LINE, ARC, CIRCLE, ELLIPSE, LWPOLYLINE and POLYLINE (bulges as arcs),
  SPLINE, POINT and INSERT (blocks nested up to 16 deep), reads `$INSUNITS` into mm, follows a reversed extrusion
  direction, leaves paper space out, and reads binary DXF. It refuses a DWG. The command takes sketch.insert_svg's
  params (placement, tolerance, simplify, fixed, plane and name) except `dpi` and `size_from: viewbox`, which a DXF has
  no use for. The core reads no files, so a binary DXF comes as base64 in `text`. A SPLINE with knots or weights becomes
  Bézier pieces where upstream keeps a NURBS; elliptical arcs and conics are planned as cubic control splines; TEXT and
  MTEXT are left out with a warning, as SVG text is. Upstream's reader and command tests are ported
  (`tests/dxf-import.test.ts`); `tests/sessions/dxf-insert` records an ASCII and a base64 binary insert.
- **SKETCH › INSERT › Insert DXF** (upstream's place and `sketch_dxf` icon; its window is `dialogs_insert_drawing.rs`'s
  Place at `0d753a90`). The Insert SVG dialog opens for a picked `.dxf` (a binary one turned into its ASCII groups)
  without the Resolution and Size from rows, as upstream's, and OK sends one `sketch.insert_dxf`. It keeps NuoCAD's
  filter set where it applies (`src/sketch/dxfFilter.ts`): TEXT and MTEXT are Text, a layer that is off or frozen is
  Hidden, a HATCH is Hatching (a solid one Fill only), DIMENSION and LEADER go with Arrowheads and ticks, and there is a
  row per colour (ACI, BYLAYER from the LAYER table, or a true colour) and per layer. OK cuts the entities that are off
  out of the text with the records they own.
- **DXF fuzzing** (`tests/dxf-fuzz.test.ts`, after the SVG fuzzer). A corpus of DXFs (the other DXF tests' drawings,
  the recorded session's, and seeds for knotted and weighted splines, elliptical arcs, a polyline mesh, block arrays,
  MTEXT and a binary DXF in base64) is mutated: the pairing broken, groups swapped and repeated, hostile numbers and
  codes, truncation, block bombs, counts far off, bytes of the binary file flipped. Every case must be a typed refusal
  that commits nothing or a drawing that replays from its log, the same twice, inside its `drawing_bounds` box, with
  the dialog's filter never throwing; 150 cases run by default (`DXF_FUZZ_ITERATIONS` and `DXF_FUZZ_SEED` for long
  runs; 7500 cases over three seeds found nothing).

### Ports at 0d753a90 (2026-12-13)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223`, the ledger pin. Small *adapt* decisions of the
`0d753a90` triage, ported with their tests; each row's ledger note says what was ported.

- **A cut that removes no material warns** and still lands, as upstream: an extrude cut whose tool misses every target
  or leaves them as they were says `the cut removes no material; check where its profile lies, the direction and the
  distance` (#9969, already upstream at `54dafd85`, missed by the booleans port), a Combine cut says `the cut removes no
  material; check that the tool bodies overlap` and the target (c59170af69, #29774). Volumes are compared to 1e-9 of the
  body (upstream: exact volumes to 1e-12). An empty intersection's refusal reads as upstream's: `the intersection is
  empty: nothing of `A` would remain; check that the tool bodies overlap the body` (the profile, for an extrude).
  `tests/booleans.test.ts`.
- **`solid.extrude` `all_bodies_touched`** (31ad5114b8, upstream's Extrude window All): `true` with no `targets` takes
  no default of its own, so a join from a sketch on a body's face no longer joins that body alone but every body the
  tool touches, at each rebuild; no `decided.targets` is recorded. With `targets` the targets win; for a cut or an
  intersect NuoCAD's default scope already is every body before the step (upstream's hidden-body scope is not ported).
  The overlay accepts the key; the Extrude dialog does not offer it yet. `tests/booleans.test.ts`, and the recorded
  session `booleans` gains a bridge joined this way and a cut that removes nothing.
- **`sketch.export_dxf` refuses a layer name CAD programs refuse** (upstream `DxfLayer::name_refusal`, #29868): besides
  control characters (now C1 too), any of `< > / \ " ' : ; ? * | = , `` ` ``, naming the character and what a name may
  hold. `tests/dxf.test.ts`. The `rejected` lists of the `file.save` and `sketch.export_dxf` definitions name the keys
  the pin move refused (`also_export`, `cache_level`; `curves`): those overlay entries are generated from the
  definitions, so the pin commit's hand edit there did not hold.
- **Point merging** (e0c7fe50d0, #20489, with #24862; the owner's decision of 2026-12-13, follow upstream; a
  draft-contract break, `docs/cad-api.md` §9): a new point a drawing lands exactly on a plain existing point is merged
  into it, so the new curve is built on that point and no Coincident ties them; where either point is the origin,
  fixed, linked, or held by a pattern or an offset, a Coincident ties them as before (`pointIsProtected`,
  `canMergePoints`, `mergePoints` and `connectPoints` in `src/sketch/model.ts`). `sketch.constraint.coincident` on two
  points curves are built on merges them once the solve holds, the older point staying where the solve put it, unless
  the Coincident is redundant; the reply's `merged` names the point and `created` lists no constraint. Tangent at an
  end takes the curve `<curve>.start` / `.end` names (upstream end_owner), so it works at a merged joint. A step
  records its merges (`merged`, `coincidentMerge`): a replay takes a drawing's merge back and makes it again on the
  sketch as it stands (a Coincident where a merge is no longer allowed, the step's own point where the point it
  joined is gone), and merges a Coincident step's points again; a step recorded before keeps the Coincident it
  recorded, so old logs replay as they did. Tests in `tests/replay.test.ts` (an amend and a retract around a merged
  corner, a Coincident merge replayed), and the tests that built ties by drawing now share points or hold a point
  with Fix to get a tie. The recorded sessions `sketch-constrain`, `sketch-corners`, `sketch-faults` and `splines`
  were recorded again: their first moved entries are the merges themselves ("join the two ends", "a half arc
  starting where the line ends", "an arc from its end", "a line across the hump"); no step changed status. Not ported
  with it: `sketch.detach_point`, `sketch.unlink_curve_group`, and a Coincident on a point already at a line's
  Midpoint reporting that Midpoint (TODOS "Upstream changes found at 0d753a90").

### Pin moved to 0d753a90 (2026-12-13)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223` (2026-12-13, Cargo version 0.63.0), the new
ledger pin, 18,715 commits past `54dafd85`. Nothing is ported in this step; every ported unit was re-read and its
decision is in its ledger row. The ports that follow from it come in their own commits.

- **Upstream's roadmap:** the solidcore kernel moved into its own crate (`crates/kernel-solidcore`) and upstream
  can now switch kernels while the app runs (a Preference); NuoCAD builds on OCCT and is unaffected. The G2 fillet
  wording and sheet-metal mitres moved; both are out of scope. `ROADMAP.md` did not change.
- **The catalogue:** 1,160 commands (1,017 before), 143 added and none removed; the design format went from 77 to
  91; five feature kinds were added (106). Eight new namespaces are excluded with a reason in the ledger scope
  (`annotation.` 3D PMI, `assemble.`, `bend_note.`, `gear.`, `generator.`, `markup.`, `named_selection.`,
  `route.`); 40 new ids fall under in-scope prefixes and get `not_started` rows (533 in scope, 493 before), among
  them `sketch.group.*`, `sketch.set_color`, `sketch.dimension_tolerance`, `solid.wedge` and
  `solid.vertex_chamfer`. No oracle case was added; the one that changed (`83-boundary-loop-thicken`) uses
  commands NuoCAD lacks. The 12 fixture rows advanced.
- **Ported units:** all 89 rows were read (77 reconciled with a note, 12 fixtures advanced). Of the 66
  compatibility events, every one has a decision and was cleared:
  - 54 are one change: every sketch tool that takes `sketch` now works on that sketch with no sketch open
    (1ecf02aeb3, #25959). NuoCAD takes `sketch` only as the open sketch; following it is a widening, listed in
    `TODOS.md`.
  - New keys NuoCAD refuses, listed in the overlay's `rejectedModes`: extrude `to_next`, `keep_removed`,
    `all_bodies_touched`, `whole_curves` and the component keys; fillet `faces`, `overflow` and
    `type: two_distance`; `file.save` `also_export` and `cache_level`; DXF `curves`.
  - The `54dafd85` owner question on fillet corners settled itself: upstream's `turn: auto` now mitres first and
    sweeps only where the mitre fails (e195282641, #27140), which is what NuoCAD's OCCT fillet does.
  - The *adapt* decisions are ports for later, in `TODOS.md` "Upstream changes found at 0d753a90". One event stays
    in `pending[]` for the owner: point merging on `sketch.constraint.coincident` (#20489), which upstream refined
    (#24863: a point given an id is never merged; #24862: a merged point is found by its old id).
- **The UI triage:** 9,890 upstream UI commits since `ui.baseline` `2741cd9a`: 267 PORT, 4,134 WAITS (features
  NuoCAD lacks, grouped), 5,489 IRRELEVANT. The lists are in `docs/plans/2026-12-13-ui-port-backlog.md`; none is
  ported yet. `ui.baseline` moved to `0d753a90`.
- **Regenerated at the pin:** the command snapshot and catalogue, the command icons (60 masters from the pin, 375
  as before upstream's brand licence), the theme tokens (273 of 278; among them a new dimension colour,
  `#5d4d70` light, and hover and principal-axis colours) and the pin facts in the porting guide, `docs/cad-api.md`
  (token floor 580,516 bytes for 539 tools) and `ATTRIBUTION.md`.
- **Icons:** five new in-scope commands use masters upstream first published under its brand licence, so NuoCAD
  draws its own stand-ins (`src/ui/assets/icons-nuocad`: sketch groups, Overhang, Midsurface, Wedge, Review).
  `solid.cam` is now registered in `crates/engine-cam`, which `scripts/gen-ui-assets.ts` does not scan, so a
  command the scan misses takes the icon the registry snapshot reports (`gear`).
- **Build inputs** read before the head-side build: no toolchain change, no git-sourced crate; the new `build.rs`
  files (`crates/kernel-solidcore`, `crates/feature-sheet-metal`, `solidcore/crates/solidcore-kernel`) generate
  code into `OUT_DIR` and touch no network.

### Booleans review fixes (2026-12-13)

**solidcraft commit:** `0d753a903ace19a2d8c0ddee6f98d845df70b223`, the ledger pin, unchanged. Fixes from a code review
of the booleans port; tests in `tests/booleans.test.ts` ("booleans after review").

- **A tool's faces are named by body and extrude**, `<body maker>:<extrude step>:<role>` (were the extrude's bare
  roles): a later combine qualified a bare `top` as `<maker>:top`, the name of the body's own top. Roles a boolean
  qualified are recognised by a step id of the log, not a 26-character id, so a hand-written log is not qualified twice.
- **A step that changed several bodies** (a cut across two) exposes every body's faces, edges and corners, the primary
  body's first (`StepResult.bodies`: each body's name, maker and part); fillets, sketches on a face, projections and a
  join's default target reach the body that holds the reference, and the view's picks name each body's part.
- **A rename rebuilds nothing**: a body step's memo is keyed by the makers of its bodies and renames the outcome a hit
  reuses. Booleans read their operands as they stood at the step's own place in the log.
- **A join that meets nothing** joins the first body in the log (or the first target) as a separate piece and says so
  as upstream's `note_join_apart` ("the joined piece doesn't touch `A`, so `A` is now in 2 separate pieces (New Body
  makes it a body of its own)"); the pieces warning names the body in backticks.
- **Extrude names**: a `name` on a cut, an intersect or a join that makes no body is refused; Edit Extrude switching to
  New Body mints a name, switching away drops it, and only body-making extrudes hold names.
- **Kernel**: `boolean` frees the fused tool union of a several-tool intersect and an empty or invalid result.

Then a port review (`30a04dcc`):

- **Renamed bodies stay bound through an edit**: an amend of a combine's tools or an extrude's targets keeps the makers
  of bodies renamed since, and the Edit Combine and Edit Extrude dialogs show the bodies' current names
  (`StepParams.bodyNames`). A recorded Combine dialog, and an Extrude's operation and targets, replay from a track.
- **Duplicate roles** skip a `#n` suffix already in use (faces, edges, corners).
- **A circular pattern's centre** is protected from point merging.

Then the pre-landing review (`28cae47a`):

- **A consumed body's faces are a conflict**: a sketch on, or a projection or link of, a face, edge or corner of a body
  a later step removed names that step (`… is on B, which step S removed: name a face of that step's result`) instead
  of reading the shape the body had before. As upstream; a saved design that did this now replays with a conflict to
  resolve.
- **Positional roles are refused**: a sketch plane, a projection or a rebind naming a boolean face whose role comes
  from a filleted operand's position-numbered `face:<k>` is refused, as one on the fillet's own faces is.
- **An amend may not name a body made after the step** (a combine's target or tools, an extrude's targets).
- **A replayed join that mints a name** skips the names later extrudes on the path hold.

Then the pre-landing review's notes:

- **A fillet names its faces** after what they came from, as upstream (`F<feature>:blend(<edge>)`): a face it trims or
  leaves keeps its role, a round is `<filletStep>:blend(<edgeRole>)`, a corner patch `<filletStep>:blend(<cornerRole>)`
  (upstream names it after one of its edges, with aliases). Before, every face of a filleted body was numbered by
  position, so nothing on it could be named stably, before or after a combine. A sketch on a fillet's face, a
  projection of its edges and a fillet of its edges are now taken, as an extrude's are.
- **A role holding a position number is refused everywhere**: `face:<k>` or `edge:<k>` (a cylinder's seam), alone or
  inside another role, with any number of `#n`, as a fillet's edge, a sketch's face, a projection source or a rebind.
- **An amend may not name a body a step before it removed** (it would land and fail on replay).
- **A replayed join that mints a name** reserves only names an extrude may hold (not a stale one on a cut).

### Booleans (2026-12-13)

**solidcraft commit:** `54dafd856a4ca349dfce7ece7446447405a3a761`, the ledger pin, unchanged. Ported from
`crates/engine/src/cmd/features.rs` (combine, extrude_from) and `crates/doc/src/eval.rs` (Combine, apply_traced_with).

- **Kernel seam.** `GeometryKernel.boolean(operation, target, tools)` applies a join, cut or intersect (OCCT
  `BRepAlgoAPI_Fuse`, `_Cut`, `_Common`, then `SimplifyResult`) and names each result face after the operand face it
  came from (`RoledBody.faceRoles`); several intersect tools are fused first. It returns `{body, topology, pieces}`:
  `body` null when nothing is left. `meets(a, b)` says whether two bodies touch or overlap. Typed `KernelFailure`s for
  an unknown operation, no tools, an operand that is not a closed solid and an invalid result.
- **`solid.combine`** (SOLID › MODIFY): `target`, `tools`, `operation` join (the default), cut or intersect, and
  `keep_tools`. The tools are removed unless kept; a cut that leaves nothing removes the target; an empty intersection
  fails the step. Oracle case 13 (combine join) passes at 1e-6.
- **`solid.extrude` `operation` and `targets`.** join, cut and intersect, as upstream's `extrude_from`: with no
  targets, a join from a sketch on a body's face joins that body (recorded when the step lands), and otherwise every
  body before the step is in scope. A join joins the targets the tool meets into the first and removes the others; a cut
  cuts each target it meets and removes one it cuts away whole; an intersect removes a default-scope body it misses and
  fails on a named target it misses. A join with no body to join makes a new body. They left the overlay's
  `rejectedModes`. Oracle case 03 (box through hole) passes, its `through_all` sent as a long distance (the
  translator's DIALECT).
- **Bodies by maker.** A step that names a body records the step that made it (`decided.target`, `decided.tools`,
  `decided.targets`), so renaming the body keeps every combine and join on it (owner rule: references survive renames).
  Replay builds a step that changes several bodies in one memo entry; a consumed body leaves `get_state`, is reported in
  `removed_bodies`, and a fillet of it fails naming the step that removed it.
- **Deviations from upstream.** Bodies bound by maker step, not by name. A result in several pieces stays one body,
  with a warning (upstream splits a cut's pieces into bodies, and a join's under `touching: separate`, its default);
  `touching` takes `one_body` only. Refused: `operation: auto`; combine's `offset`, `offset_edges`, `offset_faces`,
  `offset_radius`, `placement`, `new_component`; the extrude's `participants` and `to_body_apart`. Upstream skips hidden
  bodies in the default scope; NuoCAD's hiding is the UI's alone, so every body is in it.
- **UI.** Combine in SOLID › MODIFY's menu (upstream does not promote it): Target Body and Tool Bodies take bodies
  clicked in the view or on a browser row (the selected body starts as the target), Operation Join, Cut or Intersect,
  Keep Tools; New Component is shown disabled. The Extrude dialog's Operation offers New Body, Join, Cut and Intersect,
  and Join and Cut show Target Bodies (none picked: the extrude chooses); clicking the chip makes it the input clicks go
  to. Edit Feature opens both with what the step holds. A body a boolean consumed leaves the browser's Bodies, and pick
  references come from the last extrude or combine that built a body. A Combine step is listed in the timeline and the
  Browser's Features folder (`Combine1`, the combine icon).
- **Tests.** `tests/replicad-boolean.test.ts` (the seam), `tests/booleans.test.ts` (through `PilotCadOps`: oracle 13's
  values, rename, amend and a fresh replay, a consumed tool, the default scopes, the refusals), the oracle cases 03 and
  13, the recorded session `tests/sessions/booleans`, and `tests/ui-booleans.test.ts` (the dialogs).

### Shell redesign stage 1, assets and tokens (2026-12-07)

**solidcraft commit:** `54dafd856a4ca349dfce7ece7446447405a3a761`, the ledger pin, unchanged. Stage 1 of
`docs/plans/2026-12-07-shell-redesign.md` (following upstream's redesigned shell, #2016).

- **Assets from upstream's new places.** `scripts/gen-ui-assets.ts` reads the icon masters and `aliases.toml` from
  `crates/look/icons/design` and the palette from `crates/color/inputs/palette.toml`; `assets/icons/ui/design` holds no
  masters any more, so the old run stopped with "no [roles] table". The header no longer says to wait for the shell
  decision: the script runs on every pin move.
- **Icons and upstream's brand licence.** Since 2026-11-10 (`312454f899`) most masters are under upstream's
  `LICENSE-BRAND`, whose §3a needs the maintainers' written permission to use the icon artwork in another program. The
  script now vendors a master only as published under MIT OR Apache-2.0: from the pin when its `ATTRIBUTION.md` row
  names that licence (60), else as it was at `a3475683`, the last commit before the licence (375; §5 keeps earlier
  versions under their licences), else not at all (125, among them the Discord and Ko-fi marks).
  `src/ui/assets/icons/SOURCE.md` lists both groups.
- **NuoCAD's own icons for the 13 in-scope commands left without one** (owner, 2026-12-07: draw them so every command
  works, review them later). `src/ui/assets/icons-nuocad` holds original drawings for the Horizontal, Vertical and
  Pierce constraints, Merge Lines, Edge Center Rectangle, Insert Airfoil, 3D Sketch, Dogbone, Dome, Plane, Plane
  Through Point Square To Line, Show Isolated-Away Parts and Exit Isolation. They use the open palette's colour roles,
  so they recolour like the vendored masters. `Icon.tsx` reads them where no vendored master exists, so a master
  vendored later wins. The vendoring script never touches them. A test requires every in-scope command to resolve to a
  real icon, and each NuoCAD drawing to stand in for a master the brand licence keeps out. The owner has not yet
  reviewed them visually (TODOS.md).
- **Palette.** The pin's `palette.toml`: dark ink `#1f2021` (outlines over a face, dark on dark), the six component
  roles, the new ramps of the sketch, constraint, construction and mesh accents. `render.ts` cites
  `crates/icon-svg/src/lib.rs` (the renderer's new home) and follows its guide rule: a dashed `currentColor` stroke
  is a guide too, and a dashed knockout stays a knockout (it lost its mask before).
- **Theme tokens.** The new `scripts/gen-theme-tokens.ts` reads `crates/theme/src/palettes.rs` (`Tokens::light()`, and
  `Tokens::dark()` on top of it) into `src/ui/generated/theme-tokens.json`: 269 of the 271 fields, light and dark
  (`borders` and `analysis` are constants defined elsewhere and are listed as not taken). `theme.ts` serves them,
  colours and numbers as CSS variables, and keeps `heading_bg` and `subheading_bg` from `e9b1a077` until the cards of
  stage 4. The visible changes are dark toolbar and dialogs in `#272b34`, a dark dialog border of `#3f4552`, sketch
  dimensions in upstream's plum (`#822a6e`, dark `#e0b0e0`, #7861), constraint glyph text and the dark sketch accent
  from the icon strokes, linked geometry `#963cbe` in both themes, and the origin axes in the one set of axis colours
  the compass already used (#976).
- **Font.** IBM Plex Sans (variable, 400 to 700) and Plex Mono, copied unmodified from `crates/look/fonts`, replace
  Ubuntu Light; body text at 400. SIL Open Font License 1.1: `OFL.txt` beside each font, the text in `NOTICE`, the rows
  in `ATTRIBUTION.md`.
- **Command list.** `src/ui/generated/commands.json` holds the 493-id scope at the pin. Break Link, Inspect Sketch's
  place and the Cancel Sketch and Drag Sketch Geometry labels come from the registry now, so their overrides in
  `commands.ts` are gone. Project, Intersect and Include 3D Geometry, which the registry moved to SKETCH › REFERENCE,
  keep their place in SKETCH › CREATE until stage 2 builds the ribbon. The old panels get longer drop-downs (SKETCH ›
  CREATE 52 commands, SOLID › CONSTRUCT 25); the new ones are disabled with "not ported". A drop-down stops at the
  window's height and scrolls, and a row the arrow keys light scrolls into view, so the end of a long one stays
  reachable. The panels promote the buttons upstream's `SECTIONS` names (SKETCH › MODIFY: Trim, Offset, Fillet;
  INSPECT: Inspect Sketch; FINISH SKETCH: Finish and Cancel Sketch; SOLID › MODIFY: Fillet, Chamfer, Shell, Press
  Pull), not the first commands in registry order, which would put unported ones first. Cancel Sketch starts from its
  button and has its `sketch_cancel` icon in the viewport menu too. In a sketch, M starts Move (upstream's shortcut
  for it at the pin). The ten Construction Line commands draw their own icons, because the vendoring script also reads
  the `variant!(…)` macro upstream builds them with. Command search hides upstream's four agent-only commands.
- Porting guide §2.6, §11 and §13.4 (the pin-move runbook now runs both UI generators), `ATTRIBUTION.md`, `NOTICE` and TODOS follow. Recorded sessions pass unchanged.

### The port's scope by category, components first, and the shell redesign decided (2026-12-04 to 2026-12-07)

**solidcraft commit:** `54dafd856a4ca349dfce7ece7446447405a3a761`, the ledger pin, unchanged.

- **Scope by category** (owner, 2026-12-04). The ledger's `scope` block is one rule per upstream namespace instead
  of a list of ids: every id in `sketch`, `solid`, `body`, `face`, `model`, `construct`, `parameters`, `expr`,
  `timeline`, `edit`, `select`, `selection`, `browser`, `view`, `inspect`, `file`, `doc`, `document`, `engine`,
  `component`, `occurrence`, `material` and `mesh` is in scope, ids upstream adds later included, except the ones
  in `scope.exclude`. Every other namespace is in `scope.excludePrefixes`. Each exclusion has its reason in the
  new `scope.reasons`. The scope grows from 189 to 469 of 1017 ids and from 35 to 50 of 101 `FeatureKind`
  variants. The 280 new ledger rows are `not_started`. `sketch.draw.dimensioned`, built as NuoCAD's own command,
  turned out to be upstream's and is `ported`, with a params schema authored from NuoCAD's implementation.
- **No upstream command falls out of scope unseen.** `scripts/check-port-docs.sh` fails with the new
  `E_UNCLASSIFIED` when an upstream id is in no category, or an exclusion has no reason. The sync report lists
  added ids in an unclassified namespace under "needs a scope decision".
- `spec/cad-api.ts` gains the `CadOps` namespaces `select`, `selection`, `browser`, `component`, `occurrence`,
  `material` and `mesh`. `gen-catalogue.ts` classifies the new read-only and file commands' effects.
- The token budget floor (`--dry-run`, `docs/cad-api.md` §6) is now 475 tools and 482,521 bytes. The MCP server
  serves generic tools (owner, 2026-11-21), so this is the size of the one-tool-per-command form, not the
  server's.
- The porting guide's §1 has the category table, §9 has rows for the 15 new variants, and §13.3 step 1 describes
  triage by category. The port plan's §4, `docs/design.md` and TODOS record the change.
- **Components first** (decision 24 of the extensions plan, 2026-12-01): components become the base of
  assemblies and of extensions, as the plan's new step C1 (the component tree, the active component, and the
  `component` field on `op` entries). A1 becomes occurrences only, and an extension step that makes a part owns
  a component.
- **Surfaces in scope** (owner, 2026-12-07): every `surface.*` command (24) and its 23 feature kinds, so zero-thickness
  bodies and `surface.thicken`, which makes a solid of one. The scope is now 493 of 1017 ids and 73 of 101 variants;
  the token floor 499 tools and 518,642 bytes. The plan is `docs/plans/2026-12-07-surfaces.md`.
- **Upstream's shell redesign** (#2016: ribbon tabs and cards, command search, fonts, colours and icons): the owner
  decided on 2026-12-07 to follow it now, at the current pin (`docs/plans/2026-12-07-shell-redesign.md`).
- **The UI's watched paths** (the paths in the ledger's `ui` block) add `crates/ui-kit`, `crates/theme`, `crates/look`,
  `crates/color/inputs` and `crates/panel-layout`: upstream moved its shell there after `2741cd9a`, so 671 shell
  commits were outside the UI triage's list.

### Pin moved to 54dafd85 (2026-12-01)

**solidcraft commit:** `54dafd856a4ca349dfce7ece7446447405a3a761` (2026-12-01, Cargo version 0.53.0), the new
ledger pin, 12,995 commits past `578451de`. Nothing is ported in this step; every ported unit was re-read and its
decision is in its ledger row.

- **Upstream's roadmap:** the SMLib kernel migration left the roadmap (#20203): solidcore, upstream's Rust port of
  NVIDIA's SMLib, is now the kernel on `main`, and its "kernel layer" stages keep moving. NuoCAD builds on OCCT and
  is unaffected; no oracle case NuoCAD uses changed. The other milestones that moved are out of scope: drawings
  (the M2 checkpoint test), surface Trim by curves projected along the normal, frames and weldments (plates, trims,
  copes, bent tubes), and cross-part projection (#47, links that follow one placed copy of a component).
- **The catalogue:** 1,017 commands (814 before), 206 added and 3 removed; the design format went from 62 to 77; 21
  feature kinds were added (101). Five new ids fall under in-scope prefixes and get `not_started` rows:
  `sketch.constraint.horizontal` and `sketch.constraint.vertical` (#22453, the two halves of `horizontal_vertical`
  that first turn a line running the other way), `sketch.constraint.pierce` (#24515, a point held where another
  sketch's curve crosses this sketch's plane), `construct.plane.square_to_line` and `construct.point.average`.
- **The extractor** read this pin only after two fixes (their own commit): upstream registers two camelCase ids
  (`ui.appBarCustomize`, `ui.appBarReset`), and `Extent` now reaches a one-line tuple struct (`ObjectRef`).
- **Ported units:** all 86 rows were read against the commits to their sources (74 reconciled with a note, 12
  fixtures advanced). Of the 39 compatibility events, 37 have a decision in their row's `notes`; most are
  *preserve*, because the new keys serve things NuoCAD does not have (3D sketches, components, expressions and
  parameters, To/From Object, tabs, linked designs). The *adapt* decisions are ports for later, listed in
  `TODOS.md` "Upstream changes found at 54dafd85". Two stay in `pending[]` for the owner:
  - `sketch.constraint.coincident` (and every drawing command): a new point that lands exactly on a plain point is
    now merged into it instead of being tied with a Coincident constraint, and Coincident on two curve ends merges
    them, replying `made: {point, existing}` (e0c7fe50d0, #20489). NuoCAD documents `connect: true` as a
    Coincident tie, so following it is a breaking change to the documented ops and to replays of old logs.
  - `Fillet` (`FilletTurn`): new fillets default to `turn: auto`, which sweeps a corner where the rounds and a
    sharp side edge differ in convexity, as the inner corner of an L-shaped prism (b6bed2ad52, #20464). NuoCAD's
    fillet on OCCT mitres there, as upstream's `turn: mitre` does.
- **Open question without an event:** a command that begins an edit (`sketch.create`, `sketch.edit`,
  `solid.extrude`, `solid.fillet`) now finishes an open sketch first (c07793a42d, #19654); NuoCAD refuses with
  `disabled` and names `sketch.finish`.

`ui.baseline` stays at `2741cd9a`: 5,148 UI commits now wait for the shell-redesign decision (`TODOS.md`).

### What the 2026-11-22 sketch round left (2026-11-23)

**solidcraft commit:** none ported; the pin stays `578451de9388ba33580966cf0a486fdaa17e9eee` (upstream read there).
NuoCAD fixes of TODOS "Sketch: what the 2026-11-22 round left".

- **A mirrored broken circle solves after a Move** (P1): a circle broken into pieces, the pieces mirrored, then a Move of
  one piece landed failed, planegcs naming every arc conflicting. planegcs holds each arc by four rules (each end at its
  angle and at the radius); arcs about one centre whose ends close a cycle repeat one radius equation, and with the
  copies' cycle beside the originals' its diagnosis judged them conflicting. The arc closing each cycle is now held by
  its rules less its end's radius (`src/sketch/planegcs-arcs.ts`); the geometry and the degrees of freedom are as
  before. Tests: `tests/sketch-faults.test.ts`, and the steps appended to the recorded session `sketch-faults`.
- **A negative value typed into a dimension whose step holds no value flips it**: `sketch.toggle_driven` with a negative
  `value` on a distance (distance, horizontal, vertical, point to line), as the inline editor sends it for
  AutoConstrain's dimensions and a freed reference, moves the free side to the other side of its reference at the
  magnitude, which the dimension keeps, as upstream's `parameters.change` does (`parameters.rs`
  `normalize_negative_dimension`, the same `flip_for_negative_dimension` that `sketch.dimension` ports); a size typed
  negative is refused naming why, and so is a distance whose two sides are fixed. The step records no decision, so a
  replay flips again from the sketch as it then stands. The inline editor takes the negative value there
  (it asked for a length above zero). Tests: `tests/sketch-create.test.ts`, `tests/sketcher-ui.test.ts`, and the steps
  appended to the recorded session `dimension-edits`.
- **The replay player shows the recorded display settings**: each revision shown puts the session track's `display`
  event on screen while the replay follows the recording: hidden bodies, the origin, the Projected Geometries switch,
  the construction drawing mode and the Sketch Report window (a track older than a field shows its default). The theme
  and snapping stay the viewer's (the theme is a Preference; snapping changes only drawing, which a replay refuses). The
  person's own settings come back when the replay ends, before its state clears, so the session recorder does not log
  them as a change (`src/ui/replay.ts`). Tests: `tests/ui.test.ts`; tried in Chrome through File › Replay Construction,
  stepping back to the revision with the report open and ending the replay.
- **Tangent to a fit point spline, and Tangent Arc from its end**, as upstream: `sketch.constraint.tangent` of a fit
  point spline and a line, an arc or a control point spline at an end they share holds the other curve along the
  spline's natural cubic end direction (`spline.ts` `fitEndDirection`, upstream `spline_end_tangent_mode`), and
  `sketch.arc.tangent` leaves a fit point spline's end along it (upstream `leaving_dir`'s Spline arm). That direction
  depends on every fit point, which no planegcs primitive expresses. Each solve holds it as the solve starts (one
  `p2p_angle`), and the solve runs again while it moves, as when a fit point is dragged, with the spline's points held
  where the first pass put them so only the other curve turns (`planegcs-freeform.ts` `solveFollowingFitEnds`; left
  free, the spline's end turned its direction back and forth and a drag was refused as held). Two fit point splines are still refused, and a periodic one has no end.
  `addArc` places a new arc's end with `Math.sqrt` rather than `Math.hypot`, so the recorded end is the same in every
  JavaScript engine (it differed in the last bit between Bun and Node). Tests: `tests/sketch-tangent-arc.test.ts`,
  `tests/spline.test.ts`; the recorded session `sketch-dimension-orientation` draws the arc it refused (its later
  entries move one revision).
- **An ellipse whose centre is dimensioned keeps its size**: a dimension from an ellipse's centre to fixed geometry
  (a sketch axis, a model edge) reshaped it: the 8 × 4 ellipse at [60, 32] ended 5.23 × 4.83 with its centre at x = 70,
  and x = 50 was refused. TODOS said upstream moves only the dimensioned point too; read at the pin, upstream solves the
  new dimension with nothing held, by least-change steps in its own variables (centre, major end, minor radius): the
  minor radius stays, and an ellipse with its major axis line moves whole, the axis's midpoint spreading the centre's
  move over its ends, while one without it moves its centre alone. planegcs encodes an ellipse by a hidden focus and its
  minor radius, where the least change reshapes it, so the dimension now records a hold that gives upstream's outcome
  (`ellipseCentreHold` in `src/ops/sketchops.ts`). Not covered: without axes, a centre moved to within the minor radius
  of the major end still turns the axis. Tests: `tests/ellipse.test.ts`, and steps appended to the recorded session
  `ellipses`.
- **Offset of an open chain after a mirroring Redefine: left as upstream has it.** An open chain has no inside, and
  upstream's `OffsetChain` records only the walk-relative distance (`redefine_sketch` refreshes the projections and the
  offsets with no side kept), so a copy of a projected edge keeps its walk's side when Redefine turns the sketch over,
  in upstream and in NuoCAD (`tests/sketch-offset.test.ts` pins it). Upstream's closed loops do the same, which puts a
  copy made inside a projected face outside it (NuoCAD's `keepSide` fixed that on 2026-11-22); filed in TODOS under
  "File the solidcraft inconsistencies as upstream issues". The UI half of sketch axes and model edges as operands stays
  open in TODOS.
- **Fixes from the code review of this round:**
  - A later value edit of a dimension made driving by `sketch.toggle_driven` (an amend of that step) reads its sign from
    the side the point is on now, as upstream's `parameters.change` and `sketch.dimension`'s amend do: a positive value
    keeps the side, a negative one turns it over. The step replays from the sketch before it, so the amend records its
    value signed as whether that replay flips (`cadops.ts` `toggledValueOnAmend`); it was read against the side before
    the first flip (typing 9 after -14 jumped back to the right). The recorded session `dimension-edits` now amends to
    10 (stays left) and then to -10 (back to the right), recorded again for it.
  - Tangent to a fit point spline. The solve's report is a pass's with nothing held (the held pass pinned every spline
    point, so the degrees of freedom dropped by two a point and a Fix could be named redundant); passes end with turn
    passes that hold the Tangent by the angle between the spline's end chord and the other curve, so when the other
    curve cannot turn (both ends fixed) the spline's end turns instead of the edit being refused; a solve that fails
    puts back the driven values, offsets and id counters as well as the points; the passes' own holds no longer turn
    off the mirror axis's hold, nor does the solve after the axis-held try re-read the direction and turn the axis. The
    Sketch Report's freedoms read the Tangent the same way (`planegcs-freeform.ts` `solveFollowingFitEnds`,
    `fitTurnAngles`; `planegcs.ts`). The arcs closing a cycle are computed once per solve or freedom probe rather than
    once per system built.
  - A dimension from an ellipse's centre to its own major end (or an axis line's end, or a point Coincident with one)
    measures the ellipse's size, so the centre and the major end share the change and only the minor radius is held
    (`ellipseCentreHold`); the centre hold slid the centre the whole way.
  - The replay player: Esc while a replay begins ends it cleanly (the person's display settings were kept after an end
    that had already put them back), and a revision before the track's first display event shows the person's own
    settings rather than a later recorded one (`src/ui/replay.ts`).
  Tests: `tests/sketcher-ui.test.ts`, `tests/spline.test.ts`, `tests/ellipse.test.ts`, `tests/ui.test.ts`; more from
  the /ship coverage audit for toggle_driven at zero, a freed reference typed negative, a cycle of arcs a Concentric
  joins, and the Tangents a fit point spline still refuses (`tests/sketch-create.test.ts`, `tests/sketch-faults.test.ts`).


### NuoCAD's agent tools and MCP server as a library, and further clients of one runtime (2026-11-23)

**solidcraft commit:** none ported; the pin stays `578451de9388ba33580966cf0a486fdaa17e9eee`. NuoCAD's own work: the
first part of `docs/plans/2026-11-22-mcp-library.md` (the MCP support as a library), ahead of stage 2 of the
agent-interface plan.

- **`nuocad/mcp`**, a fifth package entry (`src/mcp`, `src/lib/mcp.ts`): NuoCAD's agent tools as values (`read`,
  `execute`, `list_commands`, `describe_command`, `get_state`, `amend`, `retract`, `resolve`), each a name, a
  description, a JSON Schema input, annotations and a handler answering `{structured, text}`. `nuocadTools` picks the
  commands they accept, leaves tools out, prefixes and renames them, and edits their descriptions; an override that
  would loosen an annotation throws. `defineTool` adds a host's tool, `wrapTools` wraps every call, `callTool` and
  `listTools` are what a harness without MCP (or a server) calls, `renderCompact` is the text beside the JSON. The
  tools reach the runtime through the protocol only (`toolContext` over a `CadRuntime` or a `RuntimeClient`), and the
  entry loads neither the MCP SDK nor the kernel. Resources and prompts are values too: `nuocadResources` (the
  design's state and log, the command list, which lists what the tools run when given their pick and handlers),
  `defineResource` (a fixed URI or a template, each segment one decoded segment) and `definePrompt`.
- **`nuocad/mcp/server`**, a sixth entry, over the official MCP SDK (`@modelcontextprotocol/sdk`, a new optional peer
  dependency; Node only): `createServer` binds tools, resources and prompts to the SDK's low-level `Server` under the
  host's name, version and instructions (the high-level `McpServer` takes zod schemas only), sends
  `tools/list_changed` when the runtime pushes a registration and tells subscribed resources of another client's
  change; `serveStdio`; `streamableHttpHandler`, a Node request handler with a session per client over one design and
  a Host and Origin check against loopback names (DNS rebinding).
- **The `nuocad-mcp` command** (`package.json` `bin`): NuoCAD's own server over stdio, opening a `.nuocad` or a
  log in a headless runtime; `--commands` and `--tools` pick as `nuocadTools` does. Its `file` tool saves the design
  back (`file.save`) and opens another (`doc.open`), inside the design file's directory only (`nodeFileHandlers`).
  Without the MCP SDK installed it names the `npm install` line and exits 1.
- **More tools:** `batch` (several mutations as one change, all or none, `$<n>` naming what an earlier step made; the
  first refused or unbuildable step rolls the rest back and names its index), `get_history` (the log's entries, with
  their unit and whether they are on the path), `get_operation`, and `file` and `external`, which run file-io and
  external commands through handlers the host passes, after the runtime checked their params. A command of those
  classes without a handler is hidden and refused as `Unavailable`, a new error code (`docs/cad-api.md` §3).
- **Extensions (steps E2 and E3 of the extensions plan, as far as the MCP library needs them):** `registerExtension`
  (from `nuocad` and `nuocad/worker`) adds an extension's commands to the one registry at run time: steps with a
  builder, reads and external commands, each `<extension id>/<name>`, defined with `defineCommand` and the schema
  builder, which `nuocad/sdk` now exports. An extension step lands the NuoCAD steps its builder generates as ordinary
  steps it owns, then itself, as one change; an amend rebuilds by difference by local name and reports
  `changed.values`; the steps it owns are locked. The runtime pushes `commands.changed` on each registration, and an
  MCP server sends `tools/list_changed`. A design file holding an extension's steps opens where that extension is
  registered; `requires`, `release` and opening without the extension are still to come.
- **The log:** entries may carry `unit` (the change several entries make; undo and redo move over the whole unit) and
  an op `owner` and `local` (a step an extension step generated). `file.save` and `doc.open` are registry definitions
  with effects `file-io` (`src/ops/commands/file.ts`); the catalogue overlay carries their schemas.
- **Further clients of one runtime:** a worker serving the runtime answers a `connect` message carrying a
  `MessagePort` (an agent's server beside the page), with its own hello there. Each client is a `RuntimeSession` with
  its own held meshes; a change through one is pushed to the others (`RuntimeClient.onPush`, `{kind: "revision"}`),
  and the app redraws what another client changed.
- **The protocol, tagged:** every message carries `nuocad: 1`; `serveRuntime` and `RuntimeClient` ignore untagged
  ones, so a host's own messages in the worker are not answered and not taken for the hello. **Breaking:**
  `WorkerScope` (`nuocad/worker`) takes `addEventListener` instead of `onmessage`, and a hand-written transport must
  tag what it sends. `RuntimeClient` takes a `Worker` or a `MessagePort` directly.
- **New protocol messages:** `commands` (filtered by id patterns, with a registry counter), `describe` and `check`
  (the registry's schemas, so a server in another process lists and checks commands without importing the registry),
  `state`; a read answers with its revision, and a mutation may carry the caller's `operationId`. `apply` is a
  mutation answered with its result and revision but no snapshot (what the tools send: no body is meshed for them),
  `snapshot` with `refresh: true` sends only the meshes the client does not hold (the app's redraw after another
  client's change), and `disconnect` (`RuntimeClient.close`) ends a client's session. A command the registry does not
  hold yet is listed as mutating with its keys only (`registered: false`) until stage 2.
- **A replay is the client's own:** snapshot, state, measure and read answer the client that began it for the prefix
  shown and every other client for the open design; only that client shows, grows or ends it, and its disconnect ends
  it. `RuntimeClient` over a `MessagePort` answers waiting requests as `failed` when the port closes. `ToolContext`
  gets `dispose` (ending the session it opened over a `CadRuntime`), and its revision follows an Open or New.
- **Checks:** `tests/mcp.test.ts` (the tools over a runtime in process and over a port: a box built and measured,
  refusals that name the right tool or the nearest id, a retried `operationId`, picks at every door, renames and
  overrides, wrappers, a host tool, the renderer) and `tests/library.test.ts` (tagged messages, a second client over a
  `MessageChannel` with pushes and its own meshes, the command messages, `nuocad/mcp` loading no SDK or kernel, the
  bin built without an export or declarations); `tests/mcp-server.test.ts` (an SDK client against a host's server in
  memory with its own tool, resource template and prompt, notifications for a change and a registration; two clients
  over Streamable HTTP sharing a design, foreign Host and Origin refused; `nuocad-mcp` over stdio measuring the
  plate); a UI test shows the app adopting another client's change. `scripts/package-check.sh` measures the plate
  through the installed `nuocad-mcp` with an SDK client under Node, and type-checks a host against `nuocad/mcp/server`.
  `tests/extensions.test.ts` (registration, an extension step's unit, rebuild, lock, retract, reads, a saved log
  opened again; batch and its rollback) and `tests/mcp-extensions.test.ts` (an embedding app's server over a runtime
  in a worker reaching an extension's step, read and external command, and a command registered later; batch,
  history and operations as tools; the file tool, its confinement, and `nuocad-mcp` saving over stdio).

### `Tessellation`, made for display or for print (2026-11-23)

**solidcraft commit:** none ported; the pin stays `578451de9388ba33580966cf0a486fdaa17e9eee`. NuoCAD's own work: step
M1 of `docs/plans/2026-11-18-extensions-mesh-assemblies.md` (decision 13: meshes made for display and print output are
a product of their own).

- **`BodyMesh` is renamed `Tessellation`** (`src/kernel/types.ts`, exported from `nuocad/sdk` with
  `TessellationPurpose`, `TessellationFor`, `DisplayTessellation` and `PrintTessellation`). No alias is kept: no
  version of the package is tagged yet. `Tessellation` is the union of the two kinds, told apart by a new `purpose`
  field; a snapshot's `meshes` and everything the viewport draws or picks take `DisplayTessellation`, so a print mesh
  (no normals or edge lines) cannot reach them and still typecheck.
- **`tessellate(body, purpose, tolerance?)`** takes its purpose, required, and returns the kind it names. `display` is
  what the viewport drew before (each face with vertices of its own, normals, edge lines, per-face ranges). `print` is
  one closed mesh: points closer than a tiny gap welded where faces meet (`weldWithin` and `weldGap`,
  `src/kernel/tessellation.ts`: a thousandth of the tolerance, at least 4 float32 steps at the largest coordinate, so
  rounding never keeps a shared edge open), triangles that collapse dropped, every triangle facing out, and checked
  before it is returned: a mesh with open edges or an edge run twice the same way (`edgeDefects`), an empty mesh,
  and a body so far from the origin that its weld gap passes the tolerance (about 21 m at 0.01 mm) are a
  `KernelFailure`, never print output. It has positions, indices and face ranges only. A purpose other than `display`
  or `print`, or a tolerance that is not a positive number, is a `KernelFailure` too, for plain-JS callers of the old
  `tessellate(body, tolerance)`. Mesh export (step M4) writes the print mesh; mesh bodies (step M2) can check their
  kind with `edgeDefects`. `spec/cad-api.ts` declares the same signature.

### The app bar shows the version (2026-11-23)

- The right end of the app bar read "solidcraft UI port", a placeholder from the first port. It now shows `v` and the
  package's version (`v0.1.0`), as upstream's toolbar shows `v{current_version()}` (`crates/ui-egui/src/toolbar.rs:250`
  at `578451de`), taken from `package.json` at build time (`src/ui/shell/AppBar.tsx`, `tests/mount.test.ts`).

### Perspective, visual styles and the navigation bar's settings, ported from 578451de (2026-11-22)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (the ledger pin; `crates/ui-egui` navigation_bar_view.rs,
lib.rs, viewport.rs, `crates/viewport` camera.rs, `crates/render` silhouette.rs). Item (4) of the UI port (TODOS.md).
The bar keeps the ten buttons of `e9b1a077`, as the shell does until the shell redesign; what its last three do is
upstream's at the pin.

- **Perspective:** the projection button and the View menu's Orthographic and Perspective rows switch it. The view is
  drawn in perspective at the `perspective_fov` setting (0.6 rad) with the distance kept, so the view's scale changes
  on a switch, as upstream. A sketch is always orthographic: the button and rows are disabled with upstream's message
  while one is open (#2144). "Perspective while orbiting, ortho on faces" (#2682) draws the six axis views
  orthographic, within 1°. The camera follows upstream's perspective maths: half-height `d·tan(fov/2)`, a zoom that
  moves the eye toward the cursor, a least eye distance of 2% of the model's radius (#16628), and near and far planes
  from the model's box. Picking, the grid and the sketch overlays work through either camera.
- **Orthographic zoom (#16601):** a zoom at a point nearer or farther than the target now moves the target only within
  the view plane, as upstream's.
- **Visual styles** from the style button's menu: Shaded with edges, Shaded, Wireframe and Shaded with hidden edges
  (Translucent listed for later). Wireframe draws the edges and the outlines of curved faces in `text`, no faces, and
  nothing hides an edge or a corner from a pick. Shaded with hidden edges draws the edges behind the model, 1 px.
- **The View menu** (the settings button): the Grid switch (an open sketch keeps its grid), the projection, and the auto
  ortho mode. Graphics preset, ground shadow, ambient occlusion, origin axes across the view, the tool at the cursor,
  view angles and the agent cursor are listed, disabled, as not ported.
- **Settings in memory:** `src/ui/viewport/viewSettings.ts` holds them; `storedViewSettings` and `loadViewSettings` read
  and write upstream's preference keys (`perspective`, `auto_ortho_faces`, `visual_style`, `grid`, `perspective_fov`)
  for persistent Preferences to use.
- **Differences from upstream:** the style menu's rows have no icons (upstream's `style_*` icons are newer than the
  vendored set); the hidden edges are opaque, `text` blended 35% over the body's colour, where upstream blends a
  translucent line over what it crosses (a translucent fat line beads along a circle's short segments); a projection
  switch snaps where upstream blends the field of view in a running animation.
- **Review fixes:** the camera carries its field of view (camera.rs `fov`), so the camera maths read no global
  settings; a replay keeps following a recorded camera that the perspective rule holds back from the target;
  the origin planes are picked at the size they are drawn (`origin_size` of the half-height); corners and edges
  behind a perspective eye are never picked, and an edge's picked point is the one nearest the pick ray
  (`ray_segment_closest`); the bar's menus open above it; Wireframe outlines are worked out at most once a frame and
  only when the view direction or eye moved, into one reused line object.
- **Checks:** `tests/ui-view-settings.test.ts` (the projection rule with upstream's alignment cases, the perspective
  camera's arithmetic, near planes, zoom anchors and least distance, a pick through a perspective camera, the outline
  test on an octagonal prism, both menus and the bar's menu placement, the stored keys, a replay that follows a held-back
  camera, the origin plane size, picks behind the eye and upstream's `ray_segment_closest` cases) and the Wireframe case in `tests/ui.test.ts`'s pick test.
  No recorded session: no command of the design log changed. Checked in Chrome on a plate with a boss: each style, the
  View menu, perspective with and without Wireframe, and the lock in an open sketch.

### The extrude arrow on the canvas and its value box (2026-11-22)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (the ledger pin; `crates/ui-egui/src/canvas.rs` draw,
drag_arrow_to, arrow, value_box, clear_of_dialog, snap_step, along, and `length_input.rs` model_drag). Item (2) of the
TODOS.md entry "P1 — Continue the UI port", which cites the same code at `e9b1a077` (`canvas.rs:378-587`).

- **The arrow:** while Extrude is open with a profile picked, an arrow stands on the middle of the picked regions along
  the sketch's normal, as long as the distance and at least 40 px (`src/ui/viewport/ExtrudeArrow.tsx`, its rules in
  `src/ui/dialogs/extrudeArrow.ts`). Its tip and its stem take a drag; a stem press keeps its gap to the arrow's end
  (#1740). The drag snaps to the zoom's round step (1, 2 or 5 times a power of ten) and writes as many decimals as the
  step needs (#9035), a half step rounding away from zero as upstream's does; Ctrl/Cmd or Alt drags free. Dragged through the profile plane the distance turns negative and the
  extrude goes the other way. Reverse Direction turns the arrow round, a double-click on it reverses One Side (#17402),
  and Symmetric shows an arrow each way at half the distance. Editing an extrude shows its arrow too.
- **The value box on the canvas** beside the tip holds the dialog's Distance: it takes the keyboard as the dialog opens
  and after each pick, is selected whole while a drag changes it (typing replaces it), and Enter applies and Esc
  cancels from it as from the dialog's own field (`dialogKeyAction`). It keeps clear of the command window and inside
  the view (#6608, #18722).
- **Presses on the arrow stay the arrow's:** a press, click or double-click on it never reaches the region under it,
  and its grab reaches 6 px around the stem's ends, as upstream's distance to the segment does, so a press on the base
  dot does not unpick the region. A drag whose release never reaches the arrow (the window lost focus, the button went
  up outside it) ends at the next move, and a dialog closed mid-drag leaves no hover or drag behind.
- **Not ported:** To Object, All and Two Sides (their extents are not ported), the taper handle, the stops at flat faces
  a drag passes (#2398), wheel stepping over the box and its step note, and the Preferences switch that hides the
  boxes (#9479). The arrow's base is the mean of the picked regions' outline points, leaving out the points inside an
  edge two of them share. Upstream merges the regions first (`merge_regions`), which also joins collinear sides back
  into one at that edge's ends, cancels a picked island against its hole and resamples the outline every 0.01 mm, so
  the base can still differ from upstream's when several regions are picked.
- **Checks:** `tests/extrude-arrow.test.ts` (upstream's snap step and length texts, the box's place, the keys, and the
  arrow dragged through the store: snapped, free, from the stem, through the plane, Symmetric, reversed, an edit) and
  the recorded session `tests/sessions/extrude-arrow` holding each extrude those drags send;
  `tests/extrude-arrow-overlay.test.ts` (happy-dom: the box's focus and selection, a drag ended by a lost release, presses
  kept from the viewport, a dialog closed mid-drag). Tried in Chrome: drags of the tip with the preview following, a
  click and a double-click on the stem, Esc and Enter from the canvas box, and a press on the base dot.

### The roadmap step reads both upstream roadmap files (2026-11-23)

**solidcraft commit:** none ported; the pin stays `578451de9388ba33580966cf0a486fdaa17e9eee`. Docs only, no code change.

- **Roadmap step:** `AGENTS.md`, the porting guide §13.3 and §13.4 step 1, and the `solidcraft-sync` skill's step 1
  diff `ROADMAP.md` and `docs/roadmap-detail.md` from the pin, where they diffed `ROADMAP.md` alone. Upstream split
  its roadmap on 2026-10-26 (e53390ea1, #6797): `ROADMAP.md` became a short user page and the developer detail moved
  to `docs/roadmap-detail.md`; e6dc10513 (#5381, 2026-10-28) brought the detail back under the short page, and
  66f97b3ca (#16369, 2026-11-18, inside the pin) left one copy of it, in `docs/roadmap-detail.md`. The milestone table and status now
  move only there. `ROADMAP.md` still lists what works today and each feature milestone's progress count, so its
  diff names the features that shipped or advanced; the step reads both.

### Preferences that persist (2026-11-22)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (the pin; read there, not moved). Item (5) of "Continue
the UI port" (Preferences), and twelve of the parked "With Preferences" commits of "Sketch-tool UI commits triaged at
578451de": 6f5894683, 3bcd93e2c, 9c891e89e, 8f67c7fb9, 94b399e98, 436ee9509, 6be5be7f0, c1500382e, f0d47e1d2, 8ac4c0360,
502f725f9, 18b00a419.

- **Preferences** (File › Preferences…, the gear, Ctrl+,): Appearance (Theme: Dark, Light, System), Design (Length and
  Angle decimals), Sketch (snapping and guides, drawing, opening and closing, marks), Tools (Extrude's view) and
  Shortcuts (Keep model keys out of sketches; Voice Notes…, which was in the gear's menu). Changes apply at once; Cancel
  or Esc puts back what the settings were when the window opened or at the last Apply; Restore page defaults resets the
  page shown; the search lists matching settings page by page. The window is modal: the rest of the app is inert while
  it is open, an open menu closes, Ctrl+, and the voice key do nothing behind it, and Cancel keeps a change another tab
  made meanwhile. Upstream's field names, defaults and pages
  (`prefs.rs`). The window is drawn in NuoCAD's own dialog style: upstream's Preferences design, icons and figures are
  under its brand licence (`LICENSE-BRAND`, 2026-11-10) and were not taken.
- **Kept between visits** (`src/ui/prefs.ts`): one JSON object under `nuocad.prefs` in the page's `localStorage`, read
  leniently (a bad field falls back alone; unknown fields and keys are kept), written at once, and taken up when
  another tab writes it. Only the settings the user chose are written (upstream writes every field), so a setting left
  alone, cancelled or restored to its page's defaults follows the defaults in force, a host's included. A host gives its own storage, key and defaults with `mountNuoCAD`'s `preferences` option
  (`docs/library.md`); the voice note keys follow the same storage. The mount's `theme` is now the default a stored
  choice overrides. Top-level keys beside `preferences` are kept, so the view's settings (perspective, visual style)
  can be stored there as upstream does once they persist; a value a newer NuoCAD wrote that this one does not accept is
  kept too, until the user chooses that setting here.
- **What the settings do:** the "Hold to stop snapping" keys; centre and midpoint guides, and guides from sketch points;
  the idle cursor coordinates; Length and Angle decimals in the readout and the dimension texts (9c891e89e); the
  centre-point arc following the cursor; Mirror taking a preselected construction line; a tool's key or button ending
  it; a double Esc finishing the sketch (6f5894683); the first dimension scaling the drawing, about the origin if asked
  (3bcd93e2c); glyphs hidden zoomed out, and kept while a large sketch still fills the view (8f67c7fb9, #10518);
  dimension text size and colour (c1500382e); turning to face a sketch when it opens (94b399e98) and where the view goes
  when it ends (436ee9509); Extrude turning the view to isometric and back, back to the view it was clicked in from an
  open sketch (f0d47e1d2, 8ac4c0360); model keys kept out of sketches (6be5be7f0); Shift drawing a 2-Point or Center
  Rectangle as a square with an Equal (502f725f9; here the Equal is a step of its own, as a line's inferred constraint
  is); Preferences above the sketch's value boxes (18b00a419).
- **Tests:** `tests/preferences.test.ts` (storage, the window, every ported setting through the tools and keys),
  `tests/preferences-window.test.ts` (the mounted app: the host's storage, Ctrl+,, a checkbox, Esc), and the recorded
  session `tests/sessions/preferences-sketch` (the calls the Sketch preferences change).

### Edit Feature keeps "all" selections, and the Fillet hover lights what a click picks (2026-11-22)

**solidcraft commit:** none ported; the pin stays `578451de9388ba33580966cf0a486fdaa17e9eee`. Two NuoCAD selection
fixes (TODOS "Edit Feature keeps whole-body and whole-sketch selections" and "Fillet hover and clicks pick against the
committed bodies while a preview is drawn"), each matching upstream's `crates/ui-egui` at that pin.

- **Edit Extrude of a `profiles: "all"` step** sent the regions of the day back as `{curves}` picks, so a region the
  sketch gained later was left out. The dialog now carries an `all` flag: OK sends `"all"` back while the selection is
  left alone, and any pick or clear makes it explicit, as upstream's `profile_selection_changed` (`dialogs.rs` apply).
  It does so even while the sketch lists no closed region, where OK used to ask for a profile first. Its Profiles
  field and the replay's card read "All profiles" while it does.
- **Edit Fillet of an `{all: <step>}` fillet** opened with no edges and OK asked to select edges first. It now shows
  its selection as "All edges" and sends `{all}` back while it is left alone, so its radius can be changed in the
  dialog; Clear makes the selection explicit, and a radius that is not a length says so. The replay's card reads "All
  edges" too. It does not list the extrude's edges: `{all}` rounds every edge of the
  body as it stands when the fillet runs (an earlier fillet's edges too), which no such list names, and the body drawn
  has rounded them all, so none of them could light or be clicked out.
- **An amend with `profiles: null`** of an extrude that names no profiles but recorded regions (a log written before
  2026-11-16, when defaults began recording the `"nested"` rule) now decides afresh and records the rule, so Edit
  Extrude's OK on such a step follows Edit Sketch; an amend that leaves `profiles` out keeps the recorded regions.
  Open and replay leave such a step as it is (`reaffirmsOlderDefault` in `src/ops/cadops.ts`): the rule can take other
  regions than the ones recorded, and opening a file must not change what it builds.
- **The Fillet dialog's hover under a preview** lit the hovered edge's index on the preview's mesh, whose edges are
  numbered anew, so after the first pick another edge lit than the one a click took. Hover and clicks are still picked
  against the committed bodies (upstream's `view_pick` picks in the session's world, under the preview's layer); the
  hovered edge or face is now lit over the preview from the committed body's mesh (`src/ui/viewport/hover.ts`), as
  upstream's `build_highlight` draws it, and a body hovered in the Browser lights the preview's body of its name. Edit
  Fillet, Redefine Sketch Plane and Intersect share the fix.
- **Checks:** `tests/ui.test.ts` ("Edit Feature keeps whole-sketch and whole-body selections", "an amend that sends an
  older default extrude back as the default", "lights the edge a click picks while a Fillet preview is drawn"), the
  recorded session `tests/sessions/edit-feature-all` (an `"all"` extrude and an `{all}` fillet amended as their dialogs'
  OK sends them), and a browser check of both in the app.

### Small UI ports, shell accessibility and the icon pipeline (2026-11-22)

**solidcraft commit:** the pin stays `578451de9388ba33580966cf0a486fdaa17e9eee`. Ported from the shell NuoCAD vendored,
`e9b1a077d7e33420791791c651f2e293962a2da1` (the toolbar's fit, egui 0.36.2's tooltip and default font), and from
`2741cd9a8b0b84b7d33001d8f9473198b5d53f73` (the ribbon help's tooltip layout, `command_help.rs`).

- **Ubuntu Light:** the UI renders in the face upstream's egui shell draws all its text with, taken from egui's
  `epaint_default_fonts` 0.36.2 (not from solidcraft's `assets/fonts`), unmodified, under the Ubuntu Font Licence 1.0:
  `src/ui/assets/fonts/` with its licence and `SOURCE.md`, `NOTICE`, `ATTRIBUTION.md`, the porting guide §2.6. The
  package's stylesheet inlines it (Vite's library mode), about 0.5 MB.
- **Styled tooltips:** every title shows in egui's popup frame (panel fill, 1 px border, radius and margin 6, the popup
  shadow), below its widget with egui's fallback placements, after the pointer rests 0.5 s and at once within 0.2 s of
  another; a tool's written help shows in the weak colour at 300 px (`src/ui/tooltip.ts`, `src/ui/shell/Tooltips.tsx`).
  Controls keep writing plain titles, which stay React's: a title taken away while the tooltip shows ends it. Only
  NuoCAD's own elements get it; a press closes it (egui keeps it open).
- **Small UI ports found at 2741cd9a:** Ctrl/Cmd+1…7, trackpad swipe and pinch, the "select…" hint, the tooltip help for
  Combine, Loft, Mirror, the patterns and Sweep, and the palette's Finish Sketch had landed with #28; `TODOS.md` said
  otherwise and is corrected.
- **Accessibility of the app shell:** menus are menus of `menuitem` and `menuitemcheckbox` rows that take the focus, close
  on Tab and give it back; their buttons carry `aria-haspopup` and `aria-expanded`; dialogs and the Sketch Report are
  named `dialog`s that take the focus from nothing or from the button that started them, never from a field (they are
  not modal), and give it back; the S box is a
  combobox over a listbox; icons beside a label are hidden from assistive technology (`src/ui/shell/focus.ts`).
- **Icon markup allowlist:** `src/ui/icons/allowlist.ts`; `scripts/gen-ui-assets.ts` refuses a master with anything
  but drawing before it writes, and `renderIcon` draws such a master as nothing.
- **Icon palette from the TOML:** `bun scripts/gen-ui-assets.ts --palette [--check]` reads the vendored `palette.toml`
  and `aliases.toml` into `src/ui/generated/icon-palette.json`, which `render.ts` builds its tables from; all 269
  masters render identically. A palette whose shape the renderer cannot read stops the vendoring before it writes.
- **Toolbar in a narrow window:** `src/ui/shell/toolbarFit.ts` ports upstream's `fit` (#2108): labels go, panels trim
  and collapse to one button, and the last panels go into a » menu (headings where upstream nests submenus); the strip
  no longer scrolls.
- **Checks:** `tests/ui-assets.test.ts`, `tests/ui-tooltip.test.ts`, `tests/ui-a11y.test.ts`,
  `tests/ui-toolbar.test.ts`. No command changed, so no session was recorded. Checked by hand in Chrome: the font, a
  tooltip with help, a menu's keyboard focus, Ctrl+1, and the toolbar from 1920 down to 500 px in both tabs.

### NuoCAD as a package an embedding app installs (2026-11-22)

**solidcraft commit:** none ported; the pin stays `578451de9388ba33580966cf0a486fdaa17e9eee`. NuoCAD's own work: step
E1 (packaging) of `docs/plans/2026-11-18-extensions-mesh-assemblies.md`.

- **The package `nuocad` 0.1.0** (`package.json`, was `nuocad-port-tooling`) with four entries (`src/lib`): `nuocad`,
  the CAD runtime without a DOM (`loadCadRuntime`, `CadRuntime`, `PilotCadOps`, `RuntimeClient`, the log and project
  file readers and writers); `nuocad/sdk`, the protocol's types; `nuocad/worker`, `serveRuntime` for a host's Web
  Worker; `nuocad/ui`, `mountNuoCAD`, with `nuocad/ui/style.css`. How a host uses them: `docs/library.md`.
- **Real dependency declarations:** OCCT (`replicad`, `replicad-opencascadejs`), planegcs, React, react-dom,
  `@react-three/fiber` and three are peer dependencies, the four UI ones optional, so a host's single OCCT is used;
  `fflate` and `zustand` are dependencies.
- **A build that emits:** `bun run build:lib` (`vite.lib.config.ts` for the JavaScript, `tsconfig.lib.json` for the
  declarations) into `dist/lib` and `dist/types`. The app now builds into `dist/app`.
- **The runtime's worker split:** `src/runtime/load.ts` loads the two WebAssembly modules and makes a runtime;
  `src/runtime/serve.ts` serves it over a worker's messages with the `.wasm` locations as parameters, and ignores a
  message that is no request envelope (the host's own code shares the worker); `src/runtime/worker.ts` is the app's
  three-line worker on top. The app mounts through `nuocad/ui` as a host does (`src/ui/mount.tsx`); its stylesheet is
  imported by `App.tsx`.
- **Mounting into a host page:** `mountNuoCAD` mounts one NuoCAD per page and mounts again only on the runtime it was
  first mounted on (the app's state holds that runtime's design; a host that replaces its worker reloads the page). A
  second mount on that runtime connects again although the worker said its hello once. Unmount puts back only the
  theme properties and `data-theme` it set on the page root, and keeps a voice note being recorded (it lands in the
  design) while a note whose microphone is still opening records nothing.
- **Checks:** `tests/library.test.ts` (the plate built through the core entry and through `serveRuntime` and a
  `RuntimeClient`; a failed load reported in the hello; the entries without a DOM import nothing of the app or of
  React and three; `package.json`'s exports, the package build and the declarations agree) and `tests/mount.test.ts`
  (`mountNuoCAD` under happy-dom, a test-only dev dependency). `scripts/package-check.sh` (network) installs the
  packed tarball into a fresh npm project with only Node, builds the plate there, type-checks a host under two module
  resolutions, bundles a host page with Vite and refuses a tarball that carries TypeScript (the package has no source
  maps). A host page bundled that way was opened in Chrome: a sketch, a rectangle and an extrude ran in its worker.
- **Releases:** `.github/workflows/release.yml` on a tag `vX.Y.Z` equal to `package.json`'s version runs the check
  lane and the package check and attaches the tarball to the tag's GitHub release; a manual run checks a branch's
  package and never publishes. No version is tagged until the repository is public (owner, 2026-11-22); until then a
  host installs a tarball packed from a checkout (`docs/library.md`).
- **The MCP support as a library (plan only, no code):** `docs/plans/2026-11-22-mcp-library.md` plans the MCP tools as
  `nuocad/mcp` and `nuocad/mcp/server` entries a host picks from, changes and extends, and what an embedding app
  (Wingwright Studio's own MCP server) needs of them; the agent-interface and extensions plans and TODOS link to it.

### An agent can read a sketch (2026-11-21)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3, the ledger pin). Stage 1 of
`docs/plans/2026-11-21-agent-interface.md` (reads and change reports, with a command registry).

- **A command registry** (`src/ops/registry.ts`, `src/ops/commands/`): one definition per command holds its id,
  effects, params and result schemas, variants and the function that answers it. The schemas are built with
  `src/ops/schema.ts`, NuoCAD's own builder, where a param says what it means (a length, a point, a sketch, a body):
  from one schema come the TypeScript type, the check of what an agent sends (`BadParams` at the JSON pointer, unknown
  keys refused as before) and JSON Schema 2020-12. `scripts/gen-catalogue.ts` writes a registry command's overlay
  fields from its definition (`"registry": true`); a hand edit makes `--check` fail. The registry holds the four reads;
  the mutating commands move there in stage 2.
- **`read(id, params)`** answers a read-only command of the registry: a definition's params are validated against its
  schema and its sketch reference resolved (step id or name; the open sketch when absent; an unknown one is
  `UnresolvedReference` listing the sketches on the path), unless it keeps the checks it had (`ownChecks`), as all four
  reads do in stage 1. `execute` refuses a read with `BadParams` at `/`. The runtime answers `{kind: "read", id,
  params}`, for the prefix shown during a replay. `sketch.export_dxf` is `read-only` in the catalogue now: NuoCAD's
  returns the text and writes no file.
- **`sketch.inspect` and `sketch.solve` are package 5's (#23)**, defined in the registry and answered by #23's report
  with #23's refusals. Stage 1 adds to `sketch.inspect`: which coordinates are still free per point, circle and ellipse
  (`free`, from solver probes through the new `SketchSolver.freedoms`, cached by the replayer; absent when #23's
  report says `determination: "skipped"`), each constraint's `redundant`, each profile's `material` and naming `pick`,
  `finished`, `profile_error` and the loose ends the sketch view marks.
- **`sketch.inspect`'s published result schema carries the links** the report gained in #31 (a curve's and a point's
  `link`, the sketch's `links`), so a reply with linked geometry fits the schema an agent is given.
- **Every mutation result reports what it changed** (`changed`, `src/ops/changed.ts`): per sketch the points it moved,
  the circles and ellipses it resized, the ids it deleted, the constraints it made unasked (`inferred`), and its degrees of freedom
  and profiles before and after; per body its volume and face and edge counts; and the other steps whose status
  changed. **`notices`** (`src/ops/notices.ts`) point at what was likely not meant: `profiles_changed` (a dimension
  pulled an outline through itself), `open_ends` and `not_fully_constrained` on `sketch.finish`, and `steps_broke`.
  Neither refuses anything; a preview carries neither. The new session `tests/sessions/sketch-distort` records the
  dimension that splits an L into three regions.
- **Refusals that explain:** a refused sketch edit points at `sketch.inspect` (not `get_state`, which lists no sketch
  entities); an over-constraining edit carries `context.conflicting`, a row per constraint its text names; a reference
  refusal with more than five candidates leaves them to `context.candidates` instead of saying them twice; a body's name
  where a step id belongs (`{all: "Plate"}`) names the step that last built the body; and an unknown step lists the
  steps that built bodies.
- **Ready for a generic read tool:** every list a mutation result carries stops at 20 rows, the rest counted:
  `deleted` (per list, with `deleted_omitted`), a notice's `entities` (with `entities_omitted`) and the report's own
  `sketches`, `bodies` and `steps` (with `sketches_omitted`, `bodies_omitted` and `steps_omitted`; only the bodies listed
  are measured) as `moved` and `resized` already did. A change report's `dof` is null where the sketch does not solve,
  as the reads report it; every read takes absent params (`undefined` or `null`) as `{}` (only `sketch.export_dxf` did); and a face plane, a
  projection's edge, face, vertex or body reference, and a conflict's rebind that name a step which built no body say
  "names no step on the path that built a body" and list those steps, where they called them sketches.
- `sketchesOf` and `profileViewParts` moved unchanged from `src/ops/cadops.ts` to `src/ops/views.ts`.

### The sketch packages, made to work together (2026-11-22)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3), the pin, unchanged. Ported from it:
43565cd33 (#4967) and 53941c82e (#15387), a95f30f18 (#6645), 07fa5e4f1 (#9945), 21f6b2d59 (#17189), 15bf23036,
b41c817b1, 1939adba6 and afe7dcd4e (the `x` / `y` half), d7252f224, 184d4720b and 3bab870ae, 80fb02f0b (#10279),
b5d931ff4 (#10391), 12cf0b295 (#16343, in part), and code read at the pin where no single commit holds it (named
below).

Closes the two `TODOS.md` entries the review of the eight merged sketch packages wrote ("where the merged features
collide", "what the parallel merges left"). Each fix started as a failing test; what is left is in "Sketch: what the
2026-11-22 round left".

**Where two packages met**

- **Offset × Redefine Sketch Plane × Project:** an offset of a projected loop keeps its inside or outside when the
  sketch is turned over (moved onto a bottom face, or `flip`), and loops with arcs, which were refused there, land.
  `keepSide` in `src/sketch/offset.ts` re-reads the walk on replay; nothing new is written to the log. NuoCAD's own:
  upstream keeps the walk-relative distance.
- **The Sketch Report:** a fixed ellipse's rectangular pattern is measured (it said `skipped`); `redundant` lists
  constraints only, never an arc's own rules; curves and points carry `link` and the report `links`, as upstream
  `inspect.rs`, and a linked circle reads fixed; an offset's copy reads not fixed, determined as far as its sources.
- **Select All** leaves out projected, intersected and included geometry (upstream `edit.rs` `select_all`).
- **Projected Geometries off** hides linked geometry from Mirror's click in a region, the drag's snap, the alignment
  guides and the idle readout, as from picking (upstream `view.rs` `sketch_curve_visible`; the drag snap and guides
  are NuoCAD's extension of it).
- **Every driving dimension can be edited in the view:** AutoConstrain's, a fillet's and a rounded rectangle's radius
  go through `sketch.toggle_driven` with `value` (upstream `dim_view.rs` `change_value`); a Trim-released offset's
  dimensions amend the offset's distance (`release_offsets`).
- **Construction mode** applies to Project, Intersect and Include 3D Geometry (07fa5e4f1).
- **Clockwise arcs:** Trim of the piece at a clockwise arc's end keeps it clockwise, with `a1.start` where it was
  drawn from (upstream `remove_piece`); a mirrored arc's copy starts at the image of the original's start (upstream
  `copy_through`). Break's new piece and an offset's copy of a clockwise arc stay anticlockwise, as upstream's
  `split_at` and `offset_side` build them (the owner's decision: follow upstream where it makes porting easier).
- **Refusals name the right thing:** `sketch.dimension` of an ellipse or spline with a line, circle or point says
  upstream's "cannot dimension that combination of entities: a line and an ellipse"; a chamfer of a line and an arc
  points to Fillet; a drag of projected geometry names Break Link; Polygon over projected lines names only
  constraints the sketch had (upstream `settle`); Fix on projected geometry adds nothing (upstream `c_fix`).
- **Solver faults:** a point-to-circle distance keeps the side the point was placed on (a helper circle at the signed
  gap, no branch for planegcs to switch); Move takes an ellipse's axis lines along, and an axis line its ellipse
  (upstream `with_ellipse_axes`); a mirrored arc reports no redundant Symmetric, and a Move of it, or of a mirrored
  rounded rectangle or arc chain, solves (`src/sketch/planegcs-mirror.ts`).

**What one package left to another**

- **`sketch.dimension`** takes `orientation` (horizontal, vertical, aligned) and the types `offset`, `distance_x` and
  `distance_y` (upstream `sketch.rs:3686-3692`); the oracle translator no longer rewrites them and the skipped
  acceptance test runs. Both inputs are read as upstream reads them (the owner's decision: follow upstream): ASCII
  case ignored, an orientation it does not know ignored, a type it does not know measured as auto would measure the
  entities, `arclength` an alias of `arc_length`; upstream's `sweep`, `overall_length`, `major` and `minor` are refused
  as not ported. A point, line or circle with a circle or arc measures to its edge whatever the type, and a point at
  an arc's end its length, as upstream's arms for them take no type (NuoCAD refused a type such as `horizontal`
  there).
- **Sketch axes and model geometry as operands:** `x` / `y` for Symmetry's line, Parallel, Perpendicular, Collinear,
  Tangent, Coincident, Mirror's line and Dimension, as one linked construction line per axis made on first use; a free
  line dimensioned to an axis is kept parallel to it unless its direction is set (`direction_fixed`). Model edges,
  corners, edge middles and the origin axes (`{edge}`, `{vertex}`, `{midpoint: {edge}}`, `{axis}`) for Coincident,
  Tangent, Equal, Parallel, Perpendicular, Concentric, Collinear, MidPoint, Symmetry and Dimension: the step projects
  them first, in the same log entry, and follows the model on replay. Clicking an origin axis in the browser feeds
  Coincident, Collinear, Tangent and Symmetry.
- **The snap onto two curves' crossing** ("X", `x:<a>+<b>:x,y`) in the drawing tools (43565cd33, 53941c82e).
- **The Centre Point Arc follows the cursor either way** and sends `clockwise` (a95f30f18; its preference is not
  ported).
- **Coincident with a selected midpoint** applies at once (upstream `sketch_selection.rs` `coincident_operands`,
  #10311); the tool's Shift midpoint reacts to Shift alone and rings its pick.
- **Tangent Arc from a control point spline's end** (upstream `leaving_dir`); a fit point spline's end is refused,
  naming it (upstream draws it).
- **The S box** runs Save As DXF, Toggle Driven Dimension (21f6b2d59), Delete Sketch Entities and Break Link on the
  selection; O outside a sketch opens Create Sketch first, as L, R, C, D, T and P do (`keymap.rs`).
- **Replays** record the Projected Geometries switch, the construction mode and the Sketch Report window; the replay
  bar names a dialog by its title. A Dimension draft is dropped when any dialog opens.
- **Parked UI commits, triaged again:** of the 28 whose features landed on 2026-11-21, the three small ones are
  ported: the Ellipse tool's Major radius and Minor radius boxes, with `sketch.draw.dimensioned` taking
  `sketch.ellipse` (`major_radius` a distance from the centre to the major end, NuoCAD having no `major` type;
  80fb02f0b); Trim of a line keeping the distance a released offset copy is held at, moved to the end it keeps
  (`remove_piece`'s witnesses, b5d931ff4); a Project click on nothing saying "Project: nothing under the cursor"
  (12cf0b295; projecting a hole's rim from a click in it is not ported). `TODOS.md` lists the rest by status.
- **`spec/cad-api.ts`:** `SketchCreateParams.flip` and `PlaneRef` `{face: {step, role}}` / `{face: {step, index}}`.
- **Comments and headers:** comments that said a landed thing had not landed are corrected; the sketcher UI files of
  #28 name the commit they were read at, and `selectAll.ts` and `IdleReadout.tsx` their upstream files (guide §2.2).
- **Recorded sessions:** `sketch-mixed` (one sketch on a plate's face with a spline, an ellipse, an offset, a
  pattern, a projection, a polygon, dimensions to `x` and to a model edge and AutoConstrain, extruded, with the plate
  amended under it), `sketch-axes-edges`, `sketch-dimension-orientation`, `sketch-faults`, `dimension-edits` and
  `sketch-ported-small`.
- **The ledger:** the 25 rows these touch carry a note through `ledger.ts reconcile`; no pin moved.


### The sketch docs after the eight sketch packages merged (2026-11-21)

**solidcraft commit:** none ported; the pin stays `578451de9388ba33580966cf0a486fdaa17e9eee`. Docs only, no code change.

The eight sketch packages of milestone 1 were built in parallel, one Conductor workspace each, and all merged on
2026-11-21: 1 curves (splines and ellipses, #21); 2 offset (#20); 3 patterns (#25); 4 reference geometry (#27);
5 constraints, dimensions and the Sketch Report (#23); 6 profiles (#22); 7 sketcher UI (#28); 8 acceptance checks
(#26). A review of the merged result found the docs
describing each package as it stood before its neighbours landed:

- **CHANGELOG:** the entries below no longer say that the pin stays `122f1135` (Offset, Sketch tools), that a test
  "runs once #23 lands" (the oracle gate), that NuoCAD has no splines (profiles), or that Mirror refuses linked curves
  (reference geometry: it copies them as ordinary geometry); the constraints entry has its date and commit in its
  heading; lines the merges left unwrapped are wrapped, and a heading that sat on the bullet before it has its blank
  line. The entries' dates are the days the work was written, not merged.
- **TODOS.md:** two new entries hold what the review found in the code: "Sketch packages: where the merged features
  collide" (combinations of two packages that fail, each with the calls that show it) and "Sketch packages: what the
  parallel merges left" (work each package left to another: `sketch.dimension`'s `orientation`, the snap onto a
  crossing, the Centre Point Arc drawn either way, Coincident with a selected midpoint, a recorded session that mixes
  the packages). Items that waited for a package that has landed say so, and the upstream UI commits parked under
  "features NuoCAD has not ported" whose features landed are listed to triage again, with their subjects.
- **The ledger:** twenty-four rows no package owned still listed offsets, splines, links, projection or "package 1"
  as not landed: the modify commands (`sketch.fillet`, `sketch.chamfer.equal_distance`, `sketch.trim`,
  `sketch.trim.path`, `sketch.extend`, `sketch.delete`, `sketch.mirror`, `sketch.drag`, `sketch.move`), nine
  constraint commands (Equal, Parallel, Perpendicular, Collinear, Midpoint, Coincident, Symmetry, Tangent,
  Concentric), `sketch.dimension`, `sketch.inspect`, `sketch.export_dxf`, `sketch.point`,
  `sketch.circle.three_point` and the `Sketch` feature kind. Each has a note through `ledger.ts reconcile` saying
  what holds now. No pin moved; `sketch.export_dxf` goes from `ported` to `reconciled`, as a reconciled row does.
- **The porting guide:** §8 counts 15 dimension kinds (it said 14: two packages each added theirs), and §16's
  milestone 1 row names what landed with it and that its oracle and DOF checks pass.
- **ATTRIBUTION.md:** a row for the files the sketcher UI package (#28) added, which read upstream at `578451de`.

### Reference geometry in the sketcher, ported from 578451de (2026-11-19)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3), with 4e6c69e0d (#17751), 64444c14a
(#18297), 5c64b2e84 (#17933), 1818f1a63 (#17765), 76eb8bfc9 (#18414) and 89fb5afb5 (#12705).

- **Project** (`sketch.project`, P): a sketch takes model edges, faces (their loops), corners and a body's outline,
  curves and points of an earlier sketch, and the origin, its axes and planes (a plane lands on its trace, #17765),
  as fixed, linked reference geometry drawn in purple. A pick names its source by step and role, as a fillet's does:
  when an earlier step is amended the projection follows it, keeping its ids and its construction switch (#17751);
  when the source is gone the step is a conflict a rebind or a retract answers. A corner is named by the faces that
  meet there (`side:l1|side:l2|top`). A later sketch's geometry is refused with how to fix it (#17933). A projection
  holds lines, circles and arcs: a circle at an angle (an ellipse), a free-form edge (a spline), and an earlier
  sketch's spline or ellipse are refused with cause `not_ported`.
- **Intersect** (`sketch.intersect`): a body or a face cut by the sketch plane, an edge or a curve where it crosses it,
  from its dialog: Geometry (faces, edges, other sketches' curves) or Bodies, Projection Link, a live preview, and a
  selected body or face as its first item.
- **Include 3D Geometry** (`sketch.include_3d`): edges and curves in the sketch plane as they are; an edge or curve
  that leaves the plane is refused (3D sketch curves are not ported). Faces, vertices, bodies and sketch points are
  projected onto the plane, as upstream's Include does.
- **Break Link** (`sketch.break_link`, added to the scope by the owner): linked geometry becomes normal geometry, from
  the sketch's right-click menu. Trim, Extend, Break, fillets, chamfers and Move refuse linked curves until then, naming
  Break Link; Mirror, and Move with `copy`, make ordinary copies of them.
- **A sketch on a face**: Create Sketch takes a flat face (`plane: {face: {step, role}}`), and the sketch moves with
  the face. A face that is gone (its step retracted, or a fillet before the sketch took it) is a conflict: the sketch
  is not built until it is moved onto a face still there or taken off the path. `sketch.create` gained `flip`.
- **Redefine Sketch Plane** (`sketch.redefine`): moves a sketch, and what is built from it, to another plane or a flat
  face, from the timeline's sketch menu, with a live preview. It is recorded as an amend of the sketch's
  `sketch.create`, so Undo takes it back and the timeline gets no new item. A plane facing the other way is turned so
  the sketch keeps facing the way it did (#12705); one where the sketch would not build is refused.
- The kernel seam gained `edgeCurve`, `faceGeometry`, `section` and `silhouette` (OCCT's hidden-line removal), and
  topologies list their corners. In a sketch, a curve over a body edge takes the right-click menu.
- A projection whose source changed shape (a face that gained a hole) is rebuilt: each curve keeps the id of the nearest
  one it had, so what is drawn on it stays, and a new piece is named after its link (`j1.c2`), so a later step's ids
  never move it. What a step drew on linked geometry moves with it when the link moves all alike, so it keeps its side
  (upstream's tab on a projected face). A projection of an earlier sketch sees it as its last finish leaves it, an Edit
  Sketch session further down the log included: replay defers the projecting sketch's session until then.
- An extrude's picked region that projected curves cut out of a drawn profile takes the whole drawn profile
  (16286249, #5302): a tab drawn across the border of the face a sketch is on extrudes whole from either piece. The
  step records every piece it took.
- Geometry Break Link frees stays where it was when the link was broken, as upstream's: the step records the freed
  points and radii, so an earlier amend of the source no longer moves them.
- The sketch palette's **Projected Geometries** switch hides a sketch's linked curves and points while you draw, and
  a Project or Intersect whose result it hides says so in the status line.
- A conflict over a projected face, corner, body or sketch curve, or over the face a sketch sits on, is answered by a
  rebind to the same kind of thing (Resolve Conflict checked every rebind as an edge before), and may name a sketch by
  its name. A retract answering the conflict over a sketch's face takes the sketch's own steps off with it (they
  failed before).
- Merged with Offset (#20) and splines and ellipses (#21): an offset of projected geometry follows the projection
  when its source is amended. Merged with patterns (#25) and the acceptance checks (#26): a pattern of projected
  geometry makes ordinary copies that follow the projection; the five commands carry authored `paramsSchema`s
  (`sketch.create`'s gains `flip` and `plane: {face}`) and hostile-params seeds (the richer design gets a projected
  YZ trace, link `j1`). Replay makes its cached kernel reads on first use, so ops built before the kernel loads list
  their commands.
- Pre-landing review fixes: a projection whose source is gone keeps its geometry when no link follows the source any
  more (`projection_link: false`, or a later Break Link frees it), so retracting the body no longer takes it, or the
  Break Link, with it; a projection or a sketch on a face reads the body as it stood at its place in the log, even when
  replay runs its session later (after an Edit Sketch of a sketch it projects); a projected corner a fillet removed is
  refused, as an edge or face is; with Projected Geometries off, hidden linked geometry is neither picked nor snapped
  to; an amended link step keeps its link ids; `flip: true` on an amended sketch replays; and the kernel's reads free
  the OCCT objects they make.
- Code review fixes: an amended link step gives each link the id of the earlier link with the same source (by its
  reference's index only when a rebind changed the source), so an amend that drops a reference no longer hands a
  later Break Link the wrong link; a projected corner, edge or face a step before the projection removed is a
  conflict on replay, naming what is still on the body, which a rebind or a retract answers (a live call is still
  refused); Intersect of such a face says it is gone, not that it misses the plane; replay refuses `flip` on a sketch
  on a face, as the call does; Project picks the nearest curve across every earlier sketch, not the first sketch's;
  the kernel frees the faces and edges its corner roles, inside points and corners read, and reads each extrude's
  face edges once; replay's cached kernel forwards every kernel method it does not cache.
- Ship review fixes: an amend that moves a sketch's plane is checked and tried as Redefine Sketch Plane is (a face of
  a body built after the sketch is refused, a face picked by index is recorded by its role); a fillet's faces, edges and
  corners, which it numbers by position, are refused as references (name the extrude's role); a rebind of a projection
  or of a sketch's face is tried first, so a curved face is refused rather than failing the sketch; and a projection
  that kept its geometry because a later Break Link frees it becomes a conflict again when that Break Link fails.
- What is left is in `TODOS.md` ("Reference geometry: what the 2026-11-19 port left").

### Constraints, dimensions and what the solver reports (milestone 1, package 5), ported from 578451de (2026-11-19)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3, the ledger pin since the pin move
merged from main). Each unit below landed in its own commit.

- **Inspect Sketch (`sketch.inspect`) and the Sketch Report window.** What the solver says about a sketch: solved or
  failed, the degrees of freedom left, whether it is fully constrained, the constraints that conflict or add nothing
  (redundant), and per curve and per point whether the constraints determine it, with its constraints and profiles.
  On the SKETCH tab's INSPECT panel (where upstream puts it now; the vendored registry lists it off the toolbar) it
  opens a window of its own that follows every edit, stays open while the sketch tools work and copies the whole
  report as JSON; NuoCAD's window also lists the redundant and conflicting constraints. It reads again after edits
  with at most one read pending, and says so plainly when a sketch is too large to measure point by point. An agent calls
  `ops.sketch.inspect({sketch?})`. Determination is measured by holding each point (planegcs) within the live
  display's 150-probe budget (more ran planegcs out of memory near 480 points); a larger sketch reports
  `determination: "skipped"`, its fixed points still determined.
- **Solve Sketch (`sketch.solve`), for agents only:** the sketch's last solve (status, degrees of freedom, conflicting
  and redundant constraints, profile count). Not offered in the UI, as upstream.
- **A point at the crossing of two curves, `"x:<a>+<b>:x,y"` (upstream #15387, 53941c82e):** every drawing command that
  takes `"on:<curve>:x,y"` (and `sketch.point`) now also takes the crossing of two lines, circles or arcs nearest x,y.
  The new point is held on both curves by point-on-curve constraints, so it follows them when they move or are resized.
  Curves that do not meet, a curve named twice, an unknown curve and a malformed reference are refused (`BadParams`).
  The step records the point and its two holds, so an amend of an earlier step keeps them. The UI's intersection snap,
  which sends this reference, was left to the sketcher UI package (#28), which left it to this one: it is not ported
  (`TODOS.md`, "Sketch packages: what the parallel merges left").
- **Polygon (`sketch.constraint.polygon`):** the lines of a closed chain become a regular polygon: each side equal to
  the next, every corner on one new construction circle. In the app: CONSTRAINTS › Polygon, click the lines, then
  right-click (or Esc) to apply; with three or more lines selected first it applies at once. An agent sends
  `{lines: [...]}`, 3 to 200 lines; a non-line, a repeat or an open chain is refused.
- **Concentric with a circle or arc and a point (upstream #10487):** pick a circle (or arc) and any sketch point, the
  origin included, in either order; the centre goes to the point (a coincident constraint), the first pick staying. A
  circle and a selected point apply at once.
- **Tangent from a line's or arc's end point (upstream #12092, #13356):** pick the end of a line or arc and a line, circle
  or arc (or two ends; an ellipse or a spline takes its own tangent terms): the end goes onto the other curve and its
  curve turns tangent there, in one step. A line's end picked with a curve is what moves (the line turns about its far
  end); at a joint only the tangent is added, and it is reported redundant when it already holds.
  The Tangent tool now picks end points, and Parallel, Perpendicular, Equal and Collinear pick the curve under a click
  on an end, as upstream (#12092).
- **Coincident with a line's middle (upstream #10311):** `a` or `b` may be `{midpoint: <line>}`; the point a Midpoint
  constraint holds there stands for it (placed with one when there is none), and goes onto the other point or curve in
  one step. In the app, Shift-click a line's middle with the Coincident tool, as Horizontal/Vertical takes one (upstream
  sends a selected midpoint; the sketcher UI package (#28) ported selecting one without a tool, which Coincident does
  not take yet: `TODOS.md`, "Sketch packages: what the parallel merges left").
- **Dimensions to a circle's edge, and an arc's length (upstream #4064, #1803, #754, #7464):** `sketch.dimension` with
  a point and a circle or arc measures from the point to the edge (or how far inside it lies), a line and a circle
  from the line to the edge (or how far the edge reaches past a line that cuts it; refused before), two circles the
  gap between their edges (how far they overlap when they cross, the narrowest gap when one is inside the other; the
  centre-to-centre length for a slot's two caps), and an arc with one of its own end points, or `type: "arc_length"`
  on the arc, its length. Each records how the entities lie when it lands, so a value change keeps the point inside
  or the circles crossing. Four new dimension kinds (`point_circle_distance`, `line_circle_distance`,
  `circle_distance`, `arc_length`), solved with planegcs's own constraints and drawn in the sketch. The Dimension tool
  takes these picks as it is.
- **Negative distance dimensions (upstream #17503, f35909ecb):** a negative distance, horizontal or vertical distance,
  or point-to-line distance puts its free side on the other side of its reference at that distance; the dimension
  keeps the magnitude. A length, radius, diameter or arc length is still never negative. The step records that it
  flipped (`flip` in its decision), so the flip holds on replay and after an amend of an earlier step. A value edit
  works from the side the point is on now, as upstream's do: a positive value keeps a flipped point flipped (the
  click-to-edit box shows the magnitude), a negative one turns it over again. A negative first dimension scales the
  drawing by its magnitude, then flips; with `if_redundant: "driven"` between held points it becomes a reference. The
  Dimension tool and the click-to-edit box take a minus sign, and zero, for a distance with sides, as upstream's
  editor does.
- **First-dimension scaling moves dimension texts too** (the gap left open at `22aa00d0`): when the first length
  dimension scales the sketch, a dimension text placed before it scales about the same point, so it keeps its place
  next to what it measures, as upstream's `scaled_for_first_dimension` does.
- **Clockwise arcs.** `sketch.arc.center_point` takes `clockwise: true` (upstream #6645): the arc runs clockwise from
  start to end, stored reversed as a negative sweep is, `<id>.start` at the start and the end on the start's circle;
  `clockwise` with `sweep` is refused. A clockwise three-point arc now names its own points by the order they were
  drawn (TODOS.md "Name a clockwise three-point arc's own points by role"): `a1.start` is where the drawing started.
  Before, the point minted as `a1.start` sat at the other end, and a constraint, dimension or Break that named it
  acted there. Designs saved before keep their recorded ids; the `sketch-draw` session was recorded again for this
  (its arc's points are named the other way round, its bodies are unchanged).
- **Symmetry moves what can move (upstream #1796, #4030).** A free line between two fixed lines is centred between
  them (NuoCAD did this already; now pinned by upstream's tests), and a rectangle whose width is dimensioned slides
  onto the symmetry axis instead of being refused. The Symmetry tool and a three-item preselection take the only
  construction line among three lines, or the only line beside two points, as the symmetry line, whatever the pick
  order.
- **The solver tries harder before it fails:** when planegcs's DogLeg does not converge and no constraint conflicts,
  Levenberg-Marquardt and then BFGS try again, as FreeCAD's sketcher does; their answer stands only when DogLeg, started
  from it, converges too. Since the merge with sketch patterns (#25), this holds for sketches without pattern copies and
  of at most 150 points (Levenberg-Marquardt's matrices exhaust the solver's fixed memory past that), inside #25's
  out-of-memory recovery; a sketch holding pattern copies keeps #25's own Levenberg-Marquardt retry. A sketch with
  redundant constraints (a symmetry that already levels a rectangle's sides, #4030) used to stall DogLeg and be refused.
- **AutoConstrain (`sketch.auto_constrain`):** infers the constraints a drawing nearly has (points within 0.01 mm
  coincident, lines within 1° horizontal or vertical, tangent joints of lines and arcs), then dimensions it until
  nothing is left free (each circle's diameter, arc's radius and line's length, then every point's horizontal and
  vertical distance from the origin or `datum`), keeping each constraint only when the sketch still solves and loses a
  degree of freedom, in upstream's order. `tolerance`, `angle_tolerance` and `dimensions: false` adjust it. The step
  records what it added, so a replay after an earlier change applies the same constraints. In the app,
  CONSTRAINTS › AutoConstrain runs it at once on the open sketch, as upstream's ribbon button does.
- **Upstream's four solver fixes since the pin, pinned on planegcs** (`tests/solver-behaviour.test.ts`): a circle
  tangent to two lines stays inside the angle when a dimension is added (0f5a5e22d, #18631; NuoCAD already did); a
  distance driven to zero and back keeps its side (8265105ba #18034, 3f1b48944 #18077; NuoCAD already did, as an amend
  replays from the drawing). Two were NuoCAD's faults too and are fixed: **a mirror axis no longer drifts** when the
  geometry it mirrors is dimensioned (2f2cf36d3, #18189; the solve first holds every symmetry line's ends and keeps
  that result when it solves, falling back to the ordinary solve, never while something is dragged), and **a point
  hung off a line that can still move is no longer reported fixed** when a distance dimension holding the line is at
  its longest (91005b0bf, #17842; what the constraints determine is measured again a short step along the sketch's
  freedoms, and only what is determined at both poses counts, so the fixed colour and `sketch.inspect` agree). One
  difference stays: driving a horizontal distance between two free points, planegcs moves the two ends unevenly where
  upstream's solver shares the change equally; the sides are kept either way.
- **Coincident on two lines makes them collinear** (upstream 935fe72f8, #18281; your decision of 2026-11-18, recorded
  with the pin move): the second line moves onto the first one's line, the first staying; no endpoint is joined. Before,
  NuoCAD joined the lines' closest ends. A step saved before replays the joint it recorded. Two lines already
  collinear are refused, and so is a line with a circle. The ledger's pending Coincident event is cleared.
- **AutoConstrain makes a drawn line and arc tangent** where their ends are tied by a coincident constraint (how NuoCAD
  joins drawn ends), not only where they share one point; found by /ship's coverage audit.
- **Two solver fixes these needed.** An arc that moves to satisfy a constraint keeps its radius in the first tries, as
  upstream's `apply_in_order` holds every moving curve's radius (NuoCAD held circles' only, so an arc centred on a
  fixed point grew). A tangent at a line's or arc's end held on a circle maps to planegcs `angle_via_point` there
  (FreeCAD's endpoint-to-curve tangency): `tangent_lc` with the point-on-circle is degenerate at the touch, and
  planegcs called such a tangent redundant although it removes a degree of freedom. Designs saved before replay as
  recorded (no recorded session moved).
- **Parameter schemas for the four new commands:** `sketch.inspect`, `sketch.solve`, `sketch.auto_constrain` and
  `sketch.constraint.polygon` have authored `paramsSchema` entries in `docs/cad-catalogue.overlay.json` naming exactly
  the keys each takes, so an agent's tool list describes them (`docs/generated/cad-tools.md` regenerated). The existing
  schemas take this package's wider inputs: `"x:<a>+<b>:x,y"` wherever a point is taken, `{midpoint: <line>}` in
  Coincident, a negative `value` for a distance with sides and type `arc_length` in `sketch.dimension`, and `clockwise`
  on `sketch.arc.center_point`.
- **Trim and Break release an arc's length dimension**, as upstream drops ArcLength: it stayed on the piece that keeps
  the arc's id, and the solve stretched that piece back to the old length, moving the arc.
- **A negative amend of a flipped distance reads its sign the same way** whether it is sent alone or with a new text
  place, as long as the reading stays (the same type, an automatic reading's text unmoved): from the side the point is
  on now. An amend that changes the reading is decided from the drawing, as the first placement is.
- **The Dimension tool previews a typed negative distance** (the flip) instead of clearing the sketch preview, and a
  dimension whose text move turns a length into a horizontal or vertical distance takes a negative value.

### Sketch tools as upstream's, from 578451de (2026-11-18)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3), read for behaviour (the ledger pin
since #19; this branch started at `122f1135`); `ui.baseline` stays `2741cd9a`. Package 7 of milestone 1 ("Sketch by
hand"): the sketch tools NuoCAD has behave as upstream's do. No new command; each change has its test
(`tests/sketcher-ui.test.ts`, new, and `tests/drag.test.ts`).

- **The Dimension tool draws its dimension live** (dim_view.rs show): before Enter the draft is laid out as a placed
  dimension, extension lines, arrows and text, its text at the pointer until a click pins it, showing the measured and
  then the typed value, and **the whole sketch is drawn at a typed value** before Enter (8fb046aaa, #11584; the overlay
  draws from any preview of the open sketch, a drag's too). **One value widget** (dim_view.rs edit_box): the type-first
  value is the click-to-edit editor, 30 px clear of the pointer (edit_anchor, #11057) and over the text at -(45, 11)
  once pinned; it keeps the keyboard when a click pins the text (the old box lost it, so Enter did nothing). With the
  tool on and nothing picked, a click on a dimension's text edits it (99fd05af, #5451).
- **The cursor ring and coordinates for every sketch tool** (tools.rs preview), constraint, Dimension, MODIFY and corner
  tools too, the readout "x mm, y mm" 26 px right of the pointer (#9480), and **with no tool running**, the pointer's
  place on the sketch plane or a point's exact place within 10 px (sketch_cursor_readout.rs, #11070).
- **Picking and selection:** a line's midpoint selected with no tool (4f4b1fc2, #5159), which Horizontal/Vertical takes
  and a drag moves by; Ctrl/Cmd+A selects the open sketch's curves and loose points, or the shown bodies (8a3d02265,
  #18329); a movable point wins over the origin (f937905cf, #4719); Parallel, Perpendicular, Equal and Collinear pick
  the curve at its end point (6a1fe7468, #12092); Fix skips selected dimensions (7139ee9d2, #11663); a drawing tool
  starts with nothing selected (c1aa8e43d, #17440).
- **Menus and keys:** Create Sketch first in the empty-space right-click menu (a8051760, #3032); Esc first ends a
  nav-bar Orbit, Pan or Zoom mode (c1e9d2f0, #4233); the running tool's key or toolbar button pressed again closes it,
  and a dialog's (5f92af26e, #18071). A viewport menu's rows run again, where the viewport
  had taken their press.
- **The Line tool's snaps** (inference.rs, 43fa2545, #4326): through a circle's centre, tangent, parallel, perpendicular
  and on an extension, with a dashed guide; placing the point adds the matching constraint when the sketch does not
  already have it (a dry run, as NuoCAD's constraints take no `if_redundant`), as a second step. **A Line chain survives
  Undo** (64a55392d #10016, 6b1eb5796 #11181).
- **Construction drawing mode** (sketch_palette.rs): X with nothing selected, or the palette's new Linetype row, draws
  construction curves until switched back; Centerline and Infinite are shown, disabled. As upstream's, a curve is drawn
  as construction in the drawing's own step (the drawing commands' `construction`), so one Undo takes it away.
- **Tools:** Fillet and the chamfers cut every corner clicked in one step (8be56316f, #8998); drawing tools' value boxes
  keep off the pointer and off each other, and the centre arc's Radius box sits past the cursor (46438b14a #12208,
  c6bd384a2 #10543); Horizontal/Vertical lines a point up with a line's middle (070b1414e, #617); Mirror adds clicked circles
  and points to the selection, and mirrors a selection at once about its one construction line (feeac232f #11700,
  d5e953871 #10486); a Circle's or Centre Arc's centre snapped to a point is tied with a visible Coincident (75c870072,
  fac811565, #7299).
- **Dimensions and glyphs:** labels say "mm" with 2 decimals (8b98f6c7e, #1155); an unplaced text keeps 8 px clear of a
  vertical line (bc18e7c15, #12482); overlapping texts step a row apart (f8d2d90a1, #44); an angle's arc follows its
  text into the opposite sector (d089302e1, #11800); what a conflicting constraint holds is drawn in the conflict colour
  (fe265d74b, #7244); glyphs hide below 2 px per mm (c0b0369aa, #8980), and a hovered glyph's label keeps clear of the
  cursor (9c4970d2b, #10794).
- **Drag** (`src/sketch/drag.ts`): a tangent line's far end stays still (a2ae3ffb, #4925); a linkage held by redundant
  parallelograms moves by its corner and its bottom side (60efbe39, #4585), the drag leaving out the constraints planegcs
  names redundant (upstream loosened its own solver's tolerance instead). A drag step replays with the solve of today's
  code, so a saved design with a drag on a sketch that has tangent lines or redundant constraints may open with that
  sketch's geometry slightly moved (the drag steps carry no version of the solve they ran with).
- **Performance:** the tool preview keeps its line materials for the tool's lifetime and renders no frame when it
  draws nothing (the P3 TODO).
- **Views and dialogs:** a trackpad swipe pans and Shift+swipe orbits, while a wheel notch and a pinch zoom (be873036
  #4834, 04dc68d9 #3446); Ctrl/Cmd+1…7 turn the view to Front … Isometric (8cbde001, #5058); a refusal that names what to
  pick reads as a hint (eef9a688, #6101); tooltip help for Combine, Loft, Mirror, both patterns and Sweep (f11ad0ce,
  #4592); the palette's Finish Sketch spans its footer inset (2c9d0a28, #5387).
- **More of the triage's PORT bucket:** value boxes keep to the open space beside the panels (97b9e7c98, #18030); the
  Line tool's Length and Angle boxes and the polygon boxes sit clear of the shape (7c4156c0d #12180, ec526d2b3 #10035);
  a press on a value box over a sketch point is the tool's click (e77c55549, #10600); a double-click on another
  dimension while editing applies the typed value first (ce5d2733a, #15792); a driven dimension nothing fixes any more
  opens at its measured value and Enter makes it driving, through `sketch.toggle_driven`'s new `value` (ea9ea7bba,
  #10018; the ledger row records the extension; on a dimension that already drives, `value` sets it); Edit Sketch asks
  which sketch when none is picked (ab665ee3b, #9705); a free point snaps to a crossing of the drawn grid when the
  pointer means it (cf9706890, #7114); alignment guides from hovered centres, midpoints and points (b72165fd3 #7903,
  313d2bdb4 #8694, cce337f83 #9105); a double-click picks a curve's whole chain, and Mirror takes a closed region with
  its holes by a click inside it (6c764dce0, #8390).
- **Review fixes:** `sketch.toggle_driven` with a `value` for a dimension that already drives is refused when the sketch
  cannot meet it (it was strict only on the switch to driving); Delete with only a line's midpoint selected says the
  midpoint belongs to its line (upstream delete.rs), and the Linetype row reads a selected midpoint as its line; a drag
  on a sketch whose last solve named no redundant constraint skips the solve that looks for them, every drag preview
  included; hover, midpoint picking and the alignment guides look points and curves up by id instead of scanning the
  sketch per curve; the value boxes measure the panels once per click, not on every pointer move; a held Ctrl redraws
  no guides; a value box that upstream's spacing walk leaves on an earlier box takes the nearest free place (a
  deliberate difference from sketch_dims.rs apart).

The 212 upstream commits since `ui.baseline` that touch the sketch tools were triaged (PORT, WAITS, IRRELEVANT); what
remains is in `TODOS.md`, "Sketch-tool UI commits triaged at 578451de", with the WAITS bucket.

### Milestone 1's oracle gate, the eight sketch cases built from their recipes (2026-11-18)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3, the ledger pin since the
pin move below). Package 8 of the milestone-1 sketch split: the checks that say "Sketch by hand" is done.

- **The recipe translator** (`tests/oracle/translate.ts`, guide §10): upstream's rules for turning an oracle case's
  `recipe.json` into commands (`recipe.rs`), run through `ops.execute` as an agent would, and the measured totals
  compared with `expected.json` as upstream's runner does (`oracle.rs`), to the guide's 1e-6. Where NuoCAD names an
  input differently, one table (`DIALECT`) rewrites it and names who closes the gap.
- **The eight sketch-focused cases** (`tests/oracle.test.ts`, data in `tests/oracle/<case>/`): all eight pass, each
  sketch fully constrained. `26-sketch-belt` passes since package 6's profile finder joins tangent lines held on a
  circle by point-on-curve constraints (upstream #14256): before, the solve left each line's end 3.4e-5 mm along the
  circle from the touching point, and the discs were lost.
- **A `paramsSchema` for each of the 49 sketch commands ported before it** in `docs/cad-catalogue.overlay.json` (46 new),
  so an agent reads each command's keys, types, ranges and defaults from the catalogue. `tests/params-schema.test.ts`
  holds each schema to exactly the keys its command takes, and checks that every call the recorded sessions and the
  oracle cases make validates against it; a sketch command the ledger shows ported without a schema fails it.
- **The hostile-params test** (`tests/hostile-params.test.ts`, guide §10): every command whose overlay entry has a
  `paramsSchema`, every key and every one of upstream's 28 hostile values (the guide's six among them), keyed and bare,
  answers with a typed result (NuoCAD's own `sketch.draw.dimensioned`, which has no catalogue entry, too); a refusal
  commits nothing. A read goes through the method `execute` names (`tests/agent-call.ts`), as an agent would call it, so
  `sketch.export_dxf` and later reads need no edit. Beyond upstream, each sketch command also gets a call that lands
  with one key at a time made hostile, so the value reaches the command's own checks.
- **Milestone 1's second clause, DOF and redundancy reported** (`tests/sketch-dof.test.ts`): the eight oracle sketches,
  read back with `sketch.inspect` as an agent reads them, are fully constrained with nothing redundant or failing; with
  their last dimension left out each has freedom left; a constraint added twice is named redundant. It was skipped until
  package 5's `sketch.inspect` (#23) landed, and runs since.
- **Schemas for `sketch.pattern.rectangular` and `sketch.pattern.circular`** (ported by #25 without one), with
  hostile-params seeds. The schema test now reads the recorded sessions' logs, where `$N` placeholders in the calls
  files are resolved.
- **The port checklist** (porting guide §2.7) now asks a command's port for its authored `paramsSchema` and, for a
  sketch command, a hostile-params seed.
- **`bun scripts/ledger.ts add`** makes the `not_started` row of a new fixture or skill for `port` to fill.

### Rectangular and circular patterns in the sketcher (2026-11-18)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3, the ledger pin since #19).
Ported: `sketch.pattern.rectangular` and `sketch.pattern.circular` (`crates/sketch/src/pattern.rs`,
`crates/engine/src/cmd/sketch_pattern.rs`, the PATTERN dialogs of `crates/ui-egui/src/sketch_modify_ui.rs`, and the
quantity field's Up and Down keys of #18585).

- **Rectangular Pattern** copies the selected curves and points in rows along the sketch's x axis or a picked line, and
  optionally in a second direction (square to the first by default, or along a second picked line). **Circular
  Pattern** turns copies about a picked point over a full turn or part of one. Quantities count the original, 500
  instances at most. Center spreads the copies to both sides of the original, and Flip turns the direction.
- **The copies stay associative:** move, resize or drag the seed, the centre or a direction line and the copies follow.
  Drag a copy or dimension one and the seed follows. Double-click the pattern's glyph, or use Edit Pattern from the
  right-click menu, to change it: the copies that keep their place keep their ids. Deleting or trimming away a seed, a
  copy or one of its relations ends the pattern and leaves the geometry.
- **For agents:** `ops.sketch.patternRectangular` and `ops.sketch.patternCircular` (`count`, `spacing`, `count2`,
  `spacing2`, `dir`, `dir2`, `direction`, `direction2`, `center`, `angle`, `alignment`, `alignment2`, `reversed`,
  `reversed2`, and `pattern` to edit one); the reply names the `pattern` and a circular pattern's `center` point.
  Counts, spacings and angles are numbers: an expression is refused until parameters are ported.
- **Solver:** copies that nothing else refers to are placed from their seeds after each solve rather than solved, so a
  500-instance grid solves in about half a second within planegcs's fixed memory. A small solve that holds pattern
  copies retries with Levenberg–Marquardt when DogLeg does not converge, as FreeCAD's sketcher does. The first dimension
  of a sketch with a pattern sizes it without scaling the drawing.
- **Review fixes (2026-11-21):** a pattern steered by a later pattern's copy now follows that copy in the same solve,
  and an edit that makes patterns steer each other in a loop is refused. `sketch.move` of a pattern copy without its
  seed is refused instead of being recorded as a move that moves nothing. Extend treats a copy's end as held and adds a
  new line from it, which is also what upstream's test solve ends with. The solver's size check now counts lines tied by
  equal, parallel or point-on-line constraints as one group, so a sketch that is too large gets a clear refusal instead
  of an out-of-memory restart. An out-of-memory abort during the Levenberg–Marquardt retry now restarts the solver, and
  a restart whose module fails to load is tried again by the next solve instead of leaving the solver stuck. Pattern
  ids now come from the sketch's shared id counter, which counts patterns as upstream's `id_taken` does.
- **With offsets, splines and ellipses (2026-11-21, after merging main):** a copied ellipse keeps its seed's radius
  across, as upstream's PatternRadius does. A pattern steered by an offset's copy line follows that line when the
  offset's source turns. Moving a seed together with its copies is accepted, the copies going where the seed takes
  them; a copy moved while its seed stays is refused.
- **Nothing lands out of range:** any change that would carry a pattern copy past ±1,000,000 mm is refused, saying so,
  whether it moves the seed directly, moves an offset source the pattern copies, or extends, trims or dimensions. Before,
  such a change could land and leave every later solve of the sketch failing.
- **Recorded logs:** a hand-edited pattern record with malformed settings or relation directions is refused with a
  message naming the problem, and the range check counts the copies the relations hold, not those a record lists.
- **One instance:** a rectangular pattern of 1 × 1 is refused by the command, as the dialog and a circular pattern
  already refuse one instance (upstream accepts it; a recorded one still replays).
- **Known gap:** turning a seed and its copies together about one of the seed's own points (for example a line's start)
  is still refused; turn about another point, or move the seed alone.

### Offset in the sketcher (2026-11-18)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3, the ledger pin since #19).
`sketch.offset` for lines, arcs and circles (`src/sketch/offset.ts`):

- **Offset sketch curves** (SKETCH › MODIFY › Offset, or O): select curves, or click them while the dialog is open. The
  connected chain each picked curve is in is offset as one (Chain off: the picked curves only). A corner is trimmed
  back to where the copies cross, or extended until they meet. A circle gets a concentric circle.
- **Which side:** the distance's sign (positive: left of the chain), toward a `side` point, or reversed with Flip.
  Direction **Two Sides** adds an independent second distance the other way; **Symmetric** puts the same distance on
  both. The reply lists each side (`sides`: its signed distance, copies and dimension).
- **The copy follows its source.** Its points are held while the sketch solves and then rebuilt from where the source
  is, so a dimension that moves or resizes the source moves the copy with it.
- **Change the distance afterwards** by double-clicking the offset's dimension; a symmetric offset's two sides change
  together. Agents amend the step's `distance` or `distance2`.
- **Rounded outlines offset inward past their corners.** The copy of a convex outline of lines and tangent arcs (a
  rounded rectangle) drops a corner arc where the offset is deeper than its radius, its lines meeting in a sharp corner,
  and brings the arc back under the same id when the offset is shallower again. An offset that would leave no region
  is refused.
- **An amended distance keeps the copies' ids:** it edits the recorded offset, as upstream's parameter change does, so
  the steps after it still find the copies.
- **Other tools and an offset.** Trim on a copy, or on a source whose offset is all lines or all arcs and circles,
  first releases the offset: the copies become ordinary curves, each line held parallel at the offset's distance by a
  point-to-line dimension and each arc or circle held concentric by a new radius-gap dimension, the first of them
  taking over the offset dimension's id, so an amended offset distance still moves them. A fillet or chamfer at a
  copy's corner releases it the same way; a circle's copy refuses it. Extend and Break refuse a copy. Deleting a curve
  of a copy releases the rest; deleting a source alone is refused. Move and Drag refuse a copy without its sources, and
  a source moved or dragged takes its copy along.
- **Refused, changing nothing:** an offset the shape cannot hold (copies that would cross, an arc or circle offset to
  nothing), `symmetric` with `side` or `distance2`, a negative `direction`, expressions and parameter names, `instances`
  above 1, splines and ellipses, and a chain that runs into one (offsets of free-form curves, upstream's
  `freeform_offset.rs`, are not ported yet), a chain of more than 500 curves, and a distance or source change that would
  take a copy past the 1 km modelling range. A trim that would take a whole offset source away is refused like a delete
  of it, and a Trim drag skips that crossing and trims the rest. An offset's dimension cannot be made a reference
  (driven): it always drives its copies, so the right-click menu leaves Toggle Driven Dimension out for it. A source
  change that would make a rounded copy's corner arc vanish while a constraint or another curve uses that arc or its
  centre is refused. Extend on a source lengthens it in place, its copy following.
- **A failed solve changes nothing:** a solve, a constraint's held try or a drag step that fails puts back the corner
  arcs a rounded copy had dropped or brought back on the way, not only the positions. A new offset is placed by the
  same rules every later solve uses, and leaves the sketch's other offsets as they are.
- **Replays show the Offset dialog** with its fields, as they show Extrude's and Fillet's.
- **Saved designs stay sound:** a design file's recorded offset may name only copies its own step made, so a file
  edited by hand cannot make an offset rewrite other curves; a solve whose copies never settle fails rather than
  report copies their sources have left.
- **Fixed after the second code review:** a drag that takes a rounded outline's corner below the offset's depth now
  goes on and drops the copy's corner arc, where before it stopped just short. A curve drawn from a copy's corner
  (sharing the point, no constraint) is solved again once the copy moves, so an arc started there stays an arc. A
  released copy's corner that another curve shares is no longer left fixed. An amend that sends an offset's defaults
  back (`direction: "one_side"`, `chain: true`, `flip: false`) edits the distance in place instead of running the step
  again. A fillet named at an offset circle's centre gets the corner's own refusal. An amend's reply lists the sides
  its step made even when a later Trim released them. Trim, Break, Extend and the offsets share one module for curve
  shapes and their crossings (`src/sketch/shape.ts`, upstream's `shape.rs`), and a refresh reads each curve and point
  by id once instead of searching the sketch for each.

### Splines and ellipses in the sketcher (2026-11-18)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3, the ledger pin since #19). Ported
`sketch.spline.fit_point`, `sketch.spline.control_point`, `sketch.ellipse` and `sketch.constraint.curvature` (step S1 of
`docs/plans/2026-11-18-extensions-mesh-assemblies.md`):

- **Draw a spline through points:** SKETCH › CREATE › Spline. Click fit points; right-click or Esc finishes it, a
  click on the first point (after three) closes it smoothly, Backspace takes back the last point. The curve is
  upstream's: a natural cubic through the points, chord-length spaced, or with `periodic` a cyclic one.
- **Its points are ordinary sketch points:** drag them to reshape the curve, join an end to a line's end, dimension
  or fix them. A fit spline's curve takes no constraint yet: a point on it, Tangent, Equal and a dimension of it are
  refused with why (planegcs has no natural cubic through fit points; the choice of what comes next is open).
- **Regions and solids:** the profile finder cuts a spline exactly where lines, circles and other splines cross it and
  keeps its exact curve up to each crossing (#18415); Extrude builds it as one B-spline edge, so it grows one wall. A
  body with a free-form face measures its volume by Gauss–Kronrod span by span (OCCT's default was 1e-5 off).
- **Editing:** Mirror, Move, Delete and Construction take the whole spline; Trim and Extend of lines and arcs stop at
  it. Trim, Break and Extend of the spline itself are refused (its pieces would need splines of their own).
- **Control point splines** (`sketch.spline.control_point`): SKETCH › CREATE › Control Point Spline draws a clamped cubic
  B-spline over the points clicked, its control polygon shown while drawing; `periodic` is refused, as upstream does.
  It shares everything above.
- **Ellipses** (`sketch.ellipse`): SKETCH › CREATE › Ellipse, click the centre, the end of the major axis and a point on
  it; by default its axes come as construction lines (upstream's). A point on it, a line tangent to it and a radius
  dimension (its minor radius, as upstream) hold; Equal, Concentric, a diameter and tangency to a circle are refused.
  Its region is exact (four rational quarters, one wall), where upstream's chords are within 2e-3.
- **Curvature** (`sketch.constraint.curvature`, SKETCH › CONSTRAINTS › Curvature): curvature continuity where two curves
  share an end, held exactly for two lines, two arcs (one circle) and a line into a control point spline (its next two
  control points on the line). Tangent now also holds a control point spline at an end it shares with a line, an arc or
  another control spline, through its end leg. A line and an arc, fit point splines, ellipses and a control spline with
  an arc or another spline are refused with why.
- **Hardened before landing** (the pre-landing review's findings): long splines find their profiles at once (a
  500-point spline crossed 500 times: 0.13 s; a scribble that crosses itself thousands of times is refused, typed,
  in 0.07 s); a spline that crosses itself is cut there (a figure-eight is two regions); Curvature and a spline's
  Tangent follow Trim and Break to the piece that keeps their end, and hold nothing rather than fail the sketch
  when no end is shared; an edit that puts an ellipse's major end on its centre is refused; an amended spline's new
  points are named after it; an ellipse may be dimensioned or made tangent past its other half-axis, and Tangent
  slides a free ellipse whole instead of stretching its axis.
- **Third review pass:** dragging an ellipse's major end or centre (alone, or in a selection) keeps its minor radius,
  past the radius too and with its axes (it became 0.8 or 1.83 for 4); an ellipse drawn as a circle keeps its radius
  through the next edit (it was halved); a radius dimension changes only the radius, no longer nudging the axis.
  Mirror ties a copied ellipse's minor radius to its original's with Equal, which now holds two ellipses (NuoCAD's own:
  upstream refuses Equal on ellipses and its Mirror leaves the copy's radius free); Equal of an ellipse and another kind
  is refused. An edit that puts two consecutive spline points on one another, or leaves a periodic spline unable to
  close, is refused (the sketch lost every profile); a periodic spline closed with `mid:` or `on:` leaves no stray
  point; a periodic spline takes 499 points plus its closing one, refused with why past that. A tangent touch at a
  closed curve's seam (an ellipse's major end) cuts as anywhere else; self-crossing parameters stay within one turn.
  A failed solve retries ellipse layouts only for ellipses its conflict reaches (a conflict between lines cost eight
  more solves).
- **Fourth review pass (PR #21 code review):** an ellipse whose radius across lands an ulp past its major half-axis (a
  minor point snapped onto the circle) stays a circle (the next edit grew it 10%); a solve that fails without planegcs
  naming a conflict retries two ellipse layouts, not eight; the hold try that keeps lengths and lets radii go is made
  only for a mover with an ellipse, so a line and circle mover keeps upstream's tries. A double-click with the spline
  tools places one point (a repeated one got the finished spline refused). Break on an ellipse or a periodic spline
  crossed once says it is not ported, not that a circle needs two points. An ellipse's radius dimension points at the
  vertex across its major axis. Control splines evaluate without rebuilding their knots per point (a 500-point one
  allocated 12k arrays per polyline). `radiusOf` reads an ellipse's radius across; unused spline helpers are gone and
  the rational de Casteljau is one function (`src/kernel/bezier.ts`) for the sketch and the kernel.
- **With #22 (profiles whose curve ends nearly meet, corners, DXF):** a spline's end takes part in a corner the lines
  and arcs ending there join into, and its pieces end exactly at their vertices as theirs do; splines and ellipses join
  no ends themselves (upstream joins lines and arcs). The open sketch marks an open spline's ends as it marks a line's.
  `sketch.export_dxf` writes a spline or an ellipse as LINEs along its curve, and a joined profile's free-form pieces as
  straight LWPOLYLINE vertices (NuoCAD's: R12 has no SPLINE or ELLIPSE, and an LWPOLYLINE bulges only into arcs).
  Fillet and Chamfer of a spline or an ellipse are refused as before. A line crossing an ellipse a hair inside its end
  now cuts it at one vertex (the two crossings 4e-5 mm apart are a hairline pair, #14520), so its regions agree with a
  touching line's to 1e-4 mm rather than exactly.
- **Agent contract:** the four commands carry an authored `paramsSchema` in `docs/cad-catalogue.overlay.json` (exactly
  the keys each takes, with types and ranges), which the milestone-1 acceptance test `tests/params-schema.test.ts` (#26)
  holds them to.
- **Recorded sessions** `tests/sessions/splines` and `tests/sessions/ellipses`; maths adapted from `curves.rs` and
  `periodic.rs` (`ATTRIBUTION.md`).

### Sketch profiles that close where curve ends nearly meet (2026-11-18)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (0.45.0-rc.3, the ledger pin since #19).
Package 6 of the "Sketch by hand" milestone: the rest of upstream's profile detection (`crates/sketch/src/profiles.rs`).

- **Curve ends that nearly meet close a profile.** Ends of lines and arcs up to 1e-4 mm apart are one corner when each is
  the other's nearest end, and a third end joins a corner the other two already form (#16566). A line's and an arc's
  ends, or two arcs' ends, join up to 1e-3 mm apart when each lies on the other curve, as a joint held by two
  point-on-curve constraints leaves them (#14256). The joined curves meet exactly at the corner: on the arc where an arc
  ends there, at the ends' middle where only lines do. Every profile loop now closes exactly at its corners.
- **Corners where curves leave along one tangent keep their regions:** two pieces whose bend crosses them back within
  1e-3 mm of the corner are ordered by curvature (#16566); curves touching that near a joined corner meet at the corner,
  not at a second point beside it; and two pieces no longer than 1e-4 mm between the same two points are a point
  (#14520).
- **A circle (or any loop) drawn twice is one hole** of the region round it, and neither copy is a hole of the other
  (#10521).
- **Already right in NuoCAD, now tested:** an outline whose arcs leave a line tangentially (#15560), two tangent corner
  arcs keeping their corner (#16607), a circle touching a cap's corner (#17479), adjacent profiles either side of a
  split tangent end extruding as one block (#12612, which upstream fixed in `merge_regions`; NuoCAD fuses in the
  kernel), and a curve ending beside the crossing of two others (#18214, since the pin; tested with lines, as NuoCAD had
  no splines when this landed: the case with a spline is in `TODOS.md`).
- **Trim at a tangent point (#5074) was already right** (Trim counts a touch within 1e-6 mm as a cut); upstream's test
  now pins it (`tests/sketch-corners.test.ts`).
- **Fillet and Chamfer take the corners they refused** (`src/sketch/corners.ts`, upstream `sketch_modify.rs`): two lines
  that share no end are first brought to where they meet (the end on the shorter side of the meeting point moves there;
  refused for parallel lines, an end held by other geometry and a line whose length is held); a line and an arc, or two
  arcs, are rounded by an arc tangent to both (`round_corner`; refused where they meet smoothly or the radius does not
  fit), their corner welded first where the curves were drawn to meet at a point (#1208); and a radius that uses up a
  whole line takes the line away, the arc meeting the curve beyond (#2500). In the app, the Fillet and Chamfer tools
  take a corner's two curves as well as its point (#1824). The ledger rows of `sketch.fillet` and the chamfers
  (reconciled at `578451de` by #19) listed meet_lines, a radius that needs a whole line (#2500) and corners with an arc
  as not ported until the docs pass of 2026-11-21 corrected them with a note through `ledger.ts reconcile`. The new
  session `tests/sessions/sketch-corners` records them.
- **Where the corner port differs from upstream on purpose:** at a corner where a line meets an arc and a construction
  line also ends, the line and the arc are rounded (upstream takes the two lines, rounding the drawn line into the
  construction one); two lines are brought together only where they meet inside the model range (±1e6 mm per
  coordinate, as extend and drag; upstream allows up to 1e7 mm from the origin); and a fillet that needs all but a
  sliver of a line whose next curve turns away leaves the sliver, as before #2500, rather than being refused.
- **The open sketch marks where a profile can fail** (`src/sketch/ends.ts`, upstream `ends.rs`; markers from
  `viewport.rs` `loose_end_markers`): a warning ring at each open end (it touches no other curve) and a diamond at each
  untied end (it touches another curve only by position, so nothing keeps the loop closed when a dimension changes).
  Deviation: an end touches another curve's end where profile finding joins the two into one corner (up to 1e-4 mm, or
  1e-3 mm on each other's curves), not only within upstream's 1e-5 mm, so a marker never says open where the profile
  runs through, nor untied where a tie leaves the corner open.
- **`sketch.export_dxf`, a read:** `ops.sketch.exportDxf({sketch?, units?, layer?, layers?, join?})` answers the sketch
  as DXF text and the entity count, with no log entry. By default every drawn curve is an R12 LINE, ARC or CIRCLE on
  layer 0 in millimetres; `units` scales and names the unit; `layers: "roles"` puts outer outlines on OUTLINE and holes
  on CUT; `join: true` writes each profile's loops as closed LWPOLYLINEs with arc bulges in an AutoCAD 2000 file.
  Deviations: `path` is refused (NuoCAD's core writes no files; the app saves the text), and `units: "design"` is
  millimetres (NuoCAD has no document units yet). In the app: right-click a sketch in the timeline › Export DXF….
  Beyond upstream: a layer name with a control character (a line break would write DXF records of its own) is
  refused; `layers: "roles"` and `join` are refused on a sketch too large to find its profiles, instead of dropping the
  roles; and a joined export keeps every region's loop, a disc inside a ring inside a ring included (upstream drops it).
  **The export is refused while any step of the design does not build** (failed, in conflict, or skipped behind one),
  naming the steps, as `docs/design.md` decides for every export ("export is gated"; owner decision 2026-11-19, D3 of
  the /ship review). Upstream exports a sketch whatever the other steps' state; Export DXF in the app says why.
- **Deviation:** a corner where one line runs past the other's end by less than 1e-4 mm closes whichever way the lines
  were drawn. Upstream leaves its test square open (`profiles_keep_a_lone_short_piece_open`) only because the
  overshooting line starts at the corner; drawn the other way it closes it, with the stub in its outline.

### One name per sketch, ported from 578451de (2026-11-18)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (4ad812eac, #17968).

- **A sketch's name belongs to one sketch.** `sketch.create` refuses a name another sketch in the design already has,
  ignoring ASCII case as upstream does (`PlateSketch` and `platesketch` clash), and so does an amend that renames a
  sketch onto one. Before, NuoCAD accepted the duplicate and refused only later, when Edit Sketch named it ambiguously. A name is free again once its sketch leaves the design (undone or deleted). Designs saved earlier with
  duplicate names still open and replay: the check runs when a step is made, not on replay. The app's own Create
  Sketch never passes a name, so only agents and scripts see the refusal.

### Pin moved to 578451de (2026-11-18)

**solidcraft commit:** `578451de9388ba33580966cf0a486fdaa17e9eee` (2026-11-18, Cargo version 0.45.0-rc.3), the new
ledger pin, 722 commits past `122f1135`. Upstream emptied the developer half of `ROADMAP.md` (703 lines): the
milestone table and status now live only in `docs/roadmap-detail.md` (#16369), where no milestone moved. Its kernel
line now names solidcore, upstream's Rust port of NVIDIA's SMLib; NuoCAD builds on OCCT and is unaffected. The window
lands drawings as a workspace (125 `drawing.*` ids), plugins phase 2 (`plugin.*`, `storage.*`), import through
cadmpeg with B-rep records, sheet metal remodelled on the part's surfaces and rigid groups for imported assemblies,
all outside NuoCAD's scope; the design format went from 58 to 62. 155 command ids were added and none removed. One
is under an in-scope prefix, `sketch.constraint.on_plane`, which holds a 3D sketch line to an origin plane; NuoCAD
has no 3D sketches, so it is excluded (`scope.exclude`), as `sketch.constraint.along_axis` was. All 64 ported units
were re-read against the commits that touch their sources (57 reconciled, 7 fixtures advanced), and 12 of the 13
compatibility events have a decision in their row's `notes`:

- `sketch.constraint.coincident`: two lines picked with Coincident now become collinear instead of being joined at
  their closest endpoints (935fe72f8, #18281). Decided with the owner: NuoCAD follows upstream, as a breaking change to
  the documented op. The constraints package of the sketch work ports it, so the event stays in `pending[]` until then.
- `sketch.constraint.collinear`, `equal`, `parallel`, `perpendicular`, `tangent` and `sketch.dimension`: their docs
  add 3D sketch inputs (#10652, #10636). Preserved: 3D sketches are not ported.
- `sketch.trim`, `sketch.trim.path`: Trim now releases an offset made from several curves, and topology offsets,
  before it cuts (#17953, #19109). Preserved until `sketch.offset` is ported; the offset package takes it.
- `solid.extrude` and `Extrude` (`Extent`): From Object on a slanted flat face (#17641) and the start cap's name kept
  when an extrude is switched to symmetric (#18480). Preserved: NuoCAD has no From / To Object, and it names caps
  `top` and `bottom` by the way they face, so a switch to symmetric already keeps them.
- `Fillet` and `solid.fillet`: `edge_radii`, a radius for each picked edge (#18732, #18961). Preserved: NuoCAD's
  fillet takes one radius and refuses the key; the overlay's `rejectedModes` names it and
  `tests/cadops-edges.test.ts` pins the refusal.
- `Sketch` (`PlaneRef`): a plane at an angle takes expressions for its axis origin (#17107), and a construction plane
  records its component's placement (#17980). Preserved: NuoCAD has neither.

Checked and unchanged:
- The other commits under the sketch command files add sketches on drawing sheets, the quick menu's selection hooks
  and 3D sketch relations and dimensions; none changes a 2D sketch in a part.
- Four commits change upstream's own solver (#18631, #18189, #18034, #17842). NuoCAD solves with planegcs, so the
  constraints package will pin each behaviour with a test; the `sketch.dimension` row lists them.
- `file.new`, `file.save` and `inspect.measure`: the commits concern import, plugins, drawings, the model cache and
  sheet metal.
- The two changed oracle cases (`73-sm-hem`, `75-sm-bracket-holes`) are sheet metal, which NuoCAD has no fixture for.

`ui.baseline` stays at `2741cd9a`: the UI triage of this window's 1,465 commits waits with the earlier ones (`TODOS.md`).
`TODOS.md` lists what this window found and did not port, by the sketch package that takes it.

### Voice notes, recorded with a design and played back by its replay (2026-11-18)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin; nothing ported). NuoCAD's own feature, on
top of construction replay (the "Voice notes" section of `docs/plans/2026-11-18-construction-replay.md`):

- **Record a voice note while you work:** hold V, or hold the mouse's forward side button, and speak; or click the
  microphone in the app bar to start and again to stop. **Preferences › Voice Notes…** sets the key and the mouse button
  (middle, back or forward), each either *hold to speak* or *press to start, again to stop*, kept in the browser; it
  also lists the design's notes to listen to or delete. A note belongs to the step the design is at when you start
  speaking.
- **Add a note to a step after the design is built,** to narrate it as a tutorial: File › Replay Construction, move the
  slider to a step and press **Add note** beside the step's caption (or use the bound key or button). A playing replay
  pauses while you speak; the note plays after that step and the next step waits for it. The bar shows how many notes
  the step has and plays them, and Save keeps them, during the replay too.
- **Notes are saved in the project file:** each clip is an asset (`assets/<sha256>.webm`, `.m4a` from Safari) and
  `audio.jsonl` lists them with their revision and duration. A new or deleted note counts as an unsaved change, and so does one
  still being recorded: New Design and Open end it, keep it in the design and ask first, and leaving the page asks. Notes a
  newer NuoCAD wrote are never erased. Lines this version cannot read are written back as they were, and an index from a
  newer version refuses new notes rather than being replaced. A note that would make the design's file too large to open
  again is refused.
- **A replay plays each note at its step and holds the next step until the note ends,** in every pace, *as fast as
  possible* included. The bar's **Audio** box, on by default when the design has notes, turns them off. In recorded time the wait
  moves the later steps with it, so their gaps keep their length. With only the final path shown, a note recorded during
  a step the path leaves out plays with the step before it. Watch Recording plays the watched file's own notes.
  **Export Video** records the notes as the video's sound; no
  note starts while it records.
- **The SDK:** `addAudio`, `removeAudio` and `audioOf` in `src/project/audio.ts` add, remove and read notes on a project,
  and `bun scripts/project.ts audio <file.nuocad> <clip> --at <revision> [--duration <seconds>]` adds one to a saved file
  (a WAV's duration is read from it). `check` counts the notes and prints their warnings. A refusal is `E_AUDIO`.

### Resolved transforms and mirrored placements in the extensions plan (2026-11-18)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin; nothing ported). Plan text only, brought
back in line with `docs/studio-on-nuocad-plan.md` in `ungerik/WingwrightStudio`.

- **Each occurrence's resolved transform is in the log (step A2).** A reader without OCCT, such as Studio's analysis
  export, sees where every component is. A change that moves an occurrence writes its new transform in the same unit;
  replay raises a conflict when the stored transform disagrees with the one it resolves.
- **An occurrence may be placed mirrored (step A1, decision 23)** across a principal plane of its root, after its
  placement. The wing builder generates one half; the other half is a mirrored placement. `solid.mirror` stays for a
  body inside one component.
- **What Studio waits for:** W2 (the wing) no longer waits for `solid.mirror` (K2), W4 (the aircraft as an assembly)
  carries mirrored placements, and W8 (imported parts) also waits for mesh export (M4).

### The plan for extensions, mesh bodies and assemblies (2026-11-18)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin; nothing ported). A plan, no code:
`docs/plans/2026-11-18-extensions-mesh-assemblies.md`.

- **NuoCAD is planned as the base of Wingwright Studio.** Studio embeds NuoCAD as a library and its aviation tools
  become NuoCAD extensions, the wing builder first. The same extension, as a signed zip, loads into standalone NuoCAD.
- **An extension step owns ordinary steps in the log.** The wing is one step holding the wing's values; the sketches and
  lofts its code generates are log entries marked as its own. Without the extension NuoCAD shows them locked, and a
  user may release them for good.
- **Planned with it:** `MeshBody` and `MeshSurface` as primitives, mesh import that takes the file's unit and the
  welding gap as inputs, `BodyMesh` renamed `Tessellation`, assemblies after upstream's components and occurrences, and
  user scripts as extensions.
- **Results and overlays (step V1).** An extension may attach analysis results to a design: data that builds nothing,
  kept outside the log with a hash of its inputs, marked stale when the design moves on, and drawn by NuoCAD as
  overlays (a value over a mesh, polylines, arrows) with or without the extension installed.
- **A published built package (step E1).** An embedding app installs NuoCAD from a tarball attached to each GitHub
  release, with the packages it shares as peers so OCCT loads once, and never needs bun or TypeScript 7.
- **The port's order stands.** Spline curves are the sketcher's next unit (`TODOS.md`); the wing waits for loft and
  mirror in milestone 2.
- **Notes in `docs/design.md`** at phase 3, "Log schema versioning" and open question 2, and under the roadmap of
  `docs/solidcraft-porting-guide.md` §16, point at the plan.

### Construction replay, and recorded sessions as tests for every change (2026-11-18)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin; nothing ported). Steps 2 to 4 of
`docs/plans/2026-11-18-construction-replay.md`:

- **File › Replay Construction plays back how the design was built,** step by step as its author took them, in a bar
  that takes the timeline's place, with to the start, back, play or pause, forward and to the end, a scrubber, and the
  intent of the step shown. Three paces: as fast as possible, recorded time (with a speed factor; pauses longer than 2 s play as
  2 s) and evenly spaced. Two histories: every entry (an undo shows as an undo) or only the path the final design is
  built from. **Watch Recording…** plays a saved file without closing the open design.
- **A replay is view-only.** Orbit, selection and Measure work, Measure on the design shown; every command that would
  change the design, its dialogs, Open and New say a replay is running, and the worker refuses a mutation too. Esc or
  End Replay ends it.
- **Recorded sessions are a test lane** (`tests/sessions/`, run by `scripts/test.sh` and CI). Each recording is replayed
  entry by entry against its golden file, and every recording also gets the same generic checks. The file reads back
  unchanged, stepping back and a cold replay agree, the final path alone builds the same design, undo of everything and
  redo of it comes back, the app's Open shows it, and a session written from calls records the same log again. Four
  sessions to start: a plate made by hand in the app, and three from calls files covering every drawing tool, every
  constraint and the modify and solid commands. A coverage gate fails when a command is in no recording.
- **`bun scripts/project.ts`** gains `golden`, `replay` and `record <name>.calls.json` (a session from a script, on a
  fixed clock). AGENTS.md asks for a recorded session with every new or changed command.
- **The session track.** While you work, the app records the camera (at each step and where you stopped moving it),
  the selection, the tool, the dialog and the display settings, and Save puts them in the project file beside the log
  (`sessions/<id>.jsonl`, one per sitting). A replay follows the recorded view and selection and names the tool or
  dialog that came next; moving the view yourself lets go, **Follow recording** takes it again. Save says when the file
  carries a session, an error that names a file (Open, Save, Watch Recording, a replay that would not begin) is not
  recorded, and **File › Save a Copy Without Sessions…** writes a copy with the same log and no track, for sharing.
- **The replay shows how each step was made.** A pointer glides to each recorded click and traces each drag before the
  step they made, and a card names the dialog the step was made with and its values (Extrude: Distance 15 mm, …). An
  extrude or fillet grows to its size before it lands (Grow, on unless the pace is as fast as possible). When no camera
  was recorded, the view turns onto each new sketch and each new or changed body.
- **Export Video** in the replay bar plays the replay from the start and saves it as a WebM: the viewport, the pointer,
  the dialog card and the step caption, at most 1920 px wide. It says the video stays on this machine until it is
  shared.
- **A design file can only hand the app what a live session could.** Open, Watch Recording and `scripts/project.ts`
  check every loaded step with its command's own live parameter check (an amend against its step as it stands on its
  branch), bound entry texts, fillet references and a bare log's size, refuse a zip entry that inflates past its size
  after one 4 KiB step, and skip session-track events of a shape the player cannot draw. Owner decision: a port that
  tightens a parameter check ships a log migration, so saved designs open again (porting guide §10).
- Leaving the page during a replay still asks while the open design is unsaved; New Design and Open ask once edits
  still on their way have landed. Ending a replay clears its growth preview and closes a dialog opened on it.
- A canvas resize no longer stops a camera glide (it cut short the turn onto a sketch, and took a replay's recorded
  view away).
- Open and Watch Recording read the file in a worker (on the page when the worker cannot start or answer), so a large
  project no longer freezes the page; an edit made, still queued, or a replay begun while it reads is not dropped
  unasked. A Save that returns after Open or New Design replaced the design leaves the new design's file alone. A
  project entry named `__proto__` is refused (Save would have renamed it), and a one-line text file that is no log is
  refused as such, not as empty. A play whose step the runtime cannot show stops as a play; a new
  replay no longer lets go of the recorded view because of the camera the last one placed; the first step turns onto
  its sketch even while the open design edits that sketch; File › Replay Construction stays enabled while a replay
  shows its empty start; a drag recorded as one point no longer hides the pointer.
- The Browser's root row shows the design's file name.

### Save and open a design, the log out and in (2026-11-18)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin; the `file.save` and `file.new` ledger rows).
NuoCAD's own feature, step 1 of `docs/plans/2026-11-18-construction-replay.md`:

- **File › New Design, Open…, Save and Save As… work** (Ctrl+S, Ctrl+Shift+S, Ctrl+O). Save writes a project file,
  `<name>.nuocad`: a zip of `manifest.json` (`nuocad-project/1`), `log.jsonl` (the document's log, line 1 a header with
  the log schema) and every other file the opened project carried. Open reads a project or a bare log and replaces the
  design once it has replayed; a file it refuses leaves the design as it was. The document tab shows the file's name
  and a dot while there are unsaved changes, and leaving the page asks only then. Where the browser lets a page keep a
  file (Chromium), Save writes the same file again; elsewhere it downloads a copy.
- **The loader checks what it loads.** A schema newer than the app, a command it does not know, a line missing, repeated
  or out of order, a head entry that names no earlier entry, or a repeated operationId are each refused with an `E_LOG_*` code
  and its line. A torn last line is dropped with a warning. The zip reader takes upstream's container bounds (10,000
  entries, 256 MiB per part, 512 MiB in total) and refuses ZIP64, traversal, duplicate names, a bad CRC or an asset that
  does not hash to its name (`E_PROJECT_*`). `bun scripts/project.ts check <file>` runs both outside the app.
- **Redo is read from the log**, so a reopened design redoes what the saved one could.
- **`PilotCadOps` takes a clock and a randomness** (`OpsOptions`), so a script builds the same log twice, and
  `PilotCadOps.fromEntries` builds a document from recorded entries.
- `fflate` 0.8.2 (MIT, in `NOTICE`) inflates and writes the zip.

### Shared packages at their newest releases (2026-11-18)

Not a port iteration. NuoCAD moves to the versions Wingwright Studio shares with it, so the two resolve one OCCT when
Studio embeds NuoCAD: `replicad` and `replicad-opencascadejs` 1.1.0 → 1.2.1, `three` and `@types/three` 0.186 → 0.187.0,
`zustand` 5.1.0, `vite` 8.3.8, `@vitejs/plugin-react` 6.3.0, `vitest` 5.1.1, `@types/node` 26.6.6. The test suite and
the recorded sessions of #14 pass unchanged; no golden file moved.

### Trim along a path and Break at a corner, ported from 122f1135 (2026-11-18)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported from `sketch_modify.rs` (`trim_path`,
`next_crossing`, `shared_end`, `separate_end`) and the Trim drag in `sketch_tools.rs` and `viewport.rs`, with upstream's
tests in `tests/sketch-modify.test.ts` and `tests/ui.test.ts`:

- **Trim along a path (`sketch.trim.path`).** With Trim on, press and drag across the pieces to remove: the pieces the
  path crosses light up, and letting go trims them all in one undo step, each as a click on it would. A piece crossed
  twice is trimmed once. The path runs on to where it is let go, so a last flick across a piece counts. A drag that
  crosses nothing is a click where it is let go, and Esc drops the path. Agents call
  `ops.sketch.trimPath({points})`; the reply lists each trim (`trimmed`), each removed piece (`removed`) and why
  crossings were passed over (`skipped`).
- **A trim along a path keeps to the curves it trimmed.** The step records the drawn curves it cut. If an earlier change
  later moves another drawn curve under the path, the step fails and says which curves it would trim now, instead of
  cutting them. Undo the change, or amend the path, and it trims again. Curves that an earlier Trim, Break, Extend,
  fillet, chamfer or rounded rectangle made are not checked, because an earlier amend renumbers them.
- **Dragging Trim over a large sketch keeps up with the pointer.** Each move trims only the new end of the path, where
  it reran the whole path before (a 150-point drag over 200 lines took 22.6 s, now 0.4 s).
- **Break at a corner pulls its curves apart (#7410).** Before, Break where two curves meet said there was nothing to
  break. Now the picked curve gets its own end there, both curves stay where they are, and each moves without the other:
  a Tangent that held them at that corner goes with it. The Break tool takes a click near the corner as a click on it.

**In the app:** draw a cross of lines, pick Trim and drag across two of the arms; let go, and both arms are gone. Undo
brings both back. Draw a two-segment line, pick Break and click its corner; drag either end point away, and the other
segment stays.

**NuoCAD deviations:**
- `dry_run` is not a parameter: `preview` dry-runs any mutation. The app lights the pieces by trimming a copy of the
  sketch on screen, not through the runtime.
- The recorded curves and the failed replay are NuoCAD's, and upstream reruns the path as the sketch stands. A sketch edit
  that no longer applies fails as a step here (as a Trim naming a removed curve does); it is not a conflict entry.
- Break also separates an end tied by a Coincident to another curve's end. NuoCAD ties curves drawn one after another
  that way, where upstream shares the point. The other points that tie held together stay tied.
- Break at a corner removes a Tangent between the two curves once they no longer meet at any end. Upstream keeps it,
  but NuoCAD's solver would then hold the line tangent to the arc's whole circle, which couples the curves and can
  shrink the arc onto the line.
- The Trim drag's path ends at the release point, where upstream's ends at its last 4 px step. If lighting the pieces up
  fails part way, the release still sends the path, where upstream treats it as crossing nothing and clicks. A drag that
  reaches the 2000-point limit says so.

### Tangent order at a corner, ported from 122f1135 (2026-11-17)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Follow-ups to the profiles.rs port below, from
its pre-landing review:

- **Pieces leaving a corner along one tangent keep their order in every direction.** The pieces at a vertex are now
  ordered from the widest gap between their directions, so no fixed angle splits two tangents that differ by solver
  noise. Before, a line and a circle touching heading -x (or, after the first fix, about 1e-6 rad off it) could lose
  regions without an error. Upstream measures each turn from the incoming piece, which has the same effect.
- **Nearly parallel lines at a corner keep their order whatever their ids.** Directions within the tangent tolerance
  of their neighbour form one group, ordered inside by bend and then by direction, so three lines 0.75e-6 rad apart no
  longer chain into one tie ordered by curve id (four regions became two).

**NuoCAD deviations:** a piece leaving a corner the same way as the piece just arrived on, with no difference in bend,
keeps its true angle; upstream (`profiles.rs` around line 1835) moves it a full turn round. Not checked against
upstream on the three-line case above.

Still open: an index pick of one of two regions bounded by the same curves (a half of a cut disc) records nothing, so
after Edit Sketch swaps their order by area the index names the other one. Recording a point inside the region was
tried and dropped: an edit that moves or scales the geometry carries the region away from any fixed point.

### Profiles where curves cross, ported from 122f1135 (2026-11-17)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported from `crates/sketch/src/profiles.rs`
(the splitting, `profile_by_curves`, `profile_at_point`) and `ProfileSel::Points`, with upstream's split cases as tests
in `tests/profiles.test.ts`:

- **Curves that cross make profiles.** Lines, arcs and circles are cut where they cross, where they touch (a line
  tangent to two circles closes the band between them), and where one ends on another's interior. The regions they
  bound are profiles. Before, such a sketch had none, and `profileError` named the crossing curves. A line across a
  circle gives two half discs, and two rectangles drawn across each other give three regions. A circle met at only one
  point stays whole (a circle touching its plate is still the plate's hole), and a line bridging a ring to the
  rectangle round it bounds nothing, so the ring stays a hole. Pieces leaving a corner along one tangent are ordered
  by how they bend, as upstream orders them.
  Pieces of one curve that nothing else meets any more (where a dangling or bridging line cut it) are joined again, so
  the side keeps one wall when extruded.
- **A bound on the work.** A sketch whose curves cut each other into more than 50,000 pieces (upstream's `MAX_EDGES`)
  has no profiles, and `profileError` says it is too large, rather than holding the worker: a 150 x 150 grid of
  crossing lines still traces in about 0.2 s.
- **Exact areas.** A profile's area is summed from its lines and arcs. Before, it came from 0.01 mm polylines, about
  0.2% off for a small circle.
- **Picking a region of crossing curves.** A `{curves}` pick names a region by its curves as a set, and a piece of a cut
  curve counts as the curve. Where two regions have the same curves, as the two halves of a disc do, the curve listed
  as often as the region has pieces of it decides. Failing that, the step fails and says to pick by a point.
  `solid.extrude` now also takes `{point: [x, y]}`, the innermost profile whose material holds the point. Index and
  point picks are recorded by their curves when those name one region each.
- **An extrude naming no profiles** builds the regions the default rule makes material directly. It no longer falls
  back to every profile where two of those regions share their curves.
- **The app** keeps each picked region by the pick that names it alone (`pick` on a sketch view's profile), so a click on
  either half of a cut disc extrudes that half, and Edit Extrude lights the regions a step's picks name. A sketch
  view's profile also says whether the default takes it (`material`), so the Extrude dialog shows the regions the
  step builds.

**In the app:** draw a circle and a line across it, finish the sketch, and Extrude: click one half, and only that half
is extruded.

**NuoCAD deviations:**
- Not ported: upstream's 1e-4 mm end-to-end joins, tangent joins held by point-on-curve constraints (#14256), and
  `exact_regions`.
- Curves on top of each other are cut by each other's ends, and the pieces kept once (`without_overlaps`). Before, a
  rectangle standing on part of another's side was refused as a crossing.
- Two whole circles closer than the joining tolerance (8e-6 mm apart in upstream's
  `near_overlaps_that_are_not_one_path_keep_their_regions`) stay two overlapping discs; upstream makes them one region.

### Extend for arcs, two curves and into empty space, ported from 122f1135 (2026-11-17)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported (`line_aim`, `grow_line`, `arc_aim`,
`grow_arc`, `extend_pair` and the previews in `sketch_modify.rs`; the Extend tool's preview and pair chord in
`sketch_tools.rs`), with upstream's tests in `tests/sketch-modify.test.ts` and the tool's in `tests/ui.test.ts`:

- **A line with nothing in its way runs 50 mm on** (upstream EXTEND_REACH), the length the preview draws, where it was
  refused before.
- **An end that is held stays, and the extension is a new line from it.** Before, Extend refused such an end. An end is
  held when it is shared with another curve, held by a constraint, on a circle or at an arc's end, or when the sketch's
  constraints would not let it move (the line's own length, say). The new line's far end is held on the curve it stops
  on. An extension that stops on another curve's end, or on a center rectangle's centre, joins that point instead of
  laying a second one over it. A line joined at that end and running on the same way is refused: it has nowhere to go.
- **Arcs extend along their circle**, past their end counter-clockwise and past their start clockwise, to the first curve
  on the way. With nothing in the way, an arc runs round to its own far end and closes into a whole circle. An arc on the
  same circle stops it where that arc begins. A free end grows in place; a held end, or a stop at the arc's own far end,
  gets a new arc instead.
- **Two curves grow until they meet** (`curves: [a, b]`, `at?: [[x,y],[x,y]]`, one point per curve naming the end to
  grow) and are joined there by one Coincident. Of two meeting points, the one with less growth in all wins; two equal
  ones are refused, and so are parallel or collinear lines, arcs on one circle and a meeting that would shorten a curve.
  A curve that already reaches the point does not grow.
- **The reply's `moved`** names the point at the stop: the grown end, the far end of what Extend added, or the joined end
  of two curves.

**In the app:** with Extend on, hovering a line or arc shows in yellow what a click adds. Shift-click two curves to grow
both to where they meet.

- **A sketch that does not solve as it stands is refused**, as upstream refuses it. Before, NuoCAD's Extend skipped its
  test solve then, so a free end could move against a length that held it.

**NuoCAD deviations:**
- Splines, ellipses, conics, offsets and infinite lines are not in NuoCAD's sketch yet, so their cases are not ported.
- A new arc's new end point is held on the curve it stops on, as a new line's is. Upstream leaves it loose, so a later
  drag of that curve leaves the arc's end behind.
- A collinear line joined at the growing end by a Coincident (how NuoCAD joins lines drawn one by one) refuses the
  extension, as a line sharing that end does. Upstream checks shared points only, so it lays a 50 mm line over the next
  one.
- In the two-curve form, a line tangent to an arc within rounding noise (as the solver leaves a Tangent) meets it once.
  Upstream solves for two points there and refuses them as "the same growth".
- An extension that would end outside the model range (±1,000,000 mm) is refused, as every drawn point is. Upstream has
  no such limit.
- A solver that aborts during Extend's test solve fails the step, and the next replay tries again. Upstream reads a
  solver error there as "the end may not move" (`solve_with(…).ok()`) and adds a new line instead.

### Grabbing a sketch line by the spot you pressed, ported from 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported (`LineGrab` in `sketch_drag.rs`
and `move_line_towards` in `cursor.rs`), with its tests in `tests/drag.test.ts`:

- **A line grabbed alone keeps the spot you pressed under the cursor.** `sketch.drag` of a line first slides both of
  its ends by the cursor's move, as before. Where that leaves the grabbed spot short of the cursor, because the
  constraints hold an end, the spot moves on toward the cursor. A line held at one end now turns until the spot you
  pressed is under the cursor: a 10 mm arm from the origin grabbed at its middle and dragged to (0, 5) stands up with
  its end at (0, 10), where before its end only moved by the cursor's move. A spot pressed beside the line keeps its
  offset as the line turns. A cursor the spot cannot reach leaves it as near as the line allows, and `reached` says
  how much of the way it got.

**In the app:** drag a line that is tied at one end by its middle: it swings to follow the pointer.

**NuoCAD deviation:** upstream moves the spot through its solver's null space. NuoCAD reaches the same pose through
planegcs targets: each round splits the spot's remaining way between the line's ends and solves toward them, stopping
when the spot gets no nearer (at most 64 rounds).

### Snapping a sketch drag ported from 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported, with tests in `tests/drag.test.ts`
(the step) and `tests/ui.test.ts` (the snap search and the gesture):

- **`sketch.drag` takes `constraint`**, the snap the drag lets go on, as upstream's `sketch.drag_end` takes it:
  `{command, params}` naming a `sketch.constraint.*` command, both required and checked as that command checks them. It
  is added after the drag, in the drag's own step, so one Undo takes back both. The step records the ids of the
  constraints it added, so they keep them when an earlier step is amended, and a later delete of one still finds it. If the sketch cannot take the constraint, the drag is kept without it and the reply's
  `dragged.snap.error` says why. A constraint can fail because it conflicts, because it holds only by shrinking a curve
  to nothing, because it names something that is not there, or because the sketch did not solve before it. A constraint
  that would hold nothing new (a point slid along the line it is already on) is not added, and `dragged.snap` is `{}`.
  Otherwise `dragged.snap.constraint` names the main constraint added and `dragged.snap.constraints` every one (a Fix of
  two points adds two).
- **Dragging snaps** (upstream `drag_snap.rs`). The dragged point, or a dragged line's ends, snaps to:
  - another point within 8 px;
  - a line's middle within 8 px;
  - a curve within 6 px.

  Failing those, it lines up with other points within 6 px on each axis and shows a dashed guide. A ring and a "Pt",
  "Mid" or "On" chip mark the snap. Letting go on a point adds a Coincident. Letting go on a line's middle adds a
  MidPoint. Letting go on a curve keeps the point on that curve. Lining up adds no constraint. Ctrl/Cmd or Alt
  suppresses snapping, and a moving point that is fixed snaps to nothing. A point is not snapped onto a curve it is
  already held on. A centre rectangle's centre moves and lines up with the rectangle (#10086).

**In the app:** with no tool out, drag a line's end onto another line's end, middle or edge and let go: the ends stay
together after later drags, and Undo takes back the drag and the tie at once.

**NuoCAD deviations:**
- `sketch.drag_end` is not a command of its own: NuoCAD commits one drag on release, with no live frames to end.
- The constraint is solved as the sketch stands, without the holds its own command tries (apply_in_order), so after a
  drag that stopped short of the snap the tie may also move what the point was let go on.
- A drag with a snap records only its snap's constraints. The drag itself runs again on each replay from the sketch as
  it then stands, and the recorded constraints are placed after it under the same checks.
- Ends tied by a Coincident to a moving point, or to a corner of a curve that moves, are no snap targets, nor are the
  curves on them, because NuoCAD ties drawn ends where upstream shares the point.
- The preview carries the constraint, so it shows what the release lands.
- The suppress keys are read when the pointer moves, not when they are pressed.

### Edit Sketch ported from 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). `sketch.edit` is ported (ledger status
`ported`), with its test (`tests/sketch-edit.test.ts`, the app's in `tests/ui.test.ts`):

- **`sketch.edit`** opens a finished sketch again, as one step that Undo takes back. It takes the sketch's
  `sketch.create` step id or its name. The sketch's edits land after that step, and its next Finish Sketch closes it.
  The extrudes built on the sketch wait for that finish when the document replays, so they rebuild from the edited
  sketch, and fillets on their bodies follow.
- **Cancel Sketch** during an edit takes the session back. It retracts the step that opened the session, and the
  session's edits go with it, as a cancelled new sketch's steps do. It is refused once the session was finished, or
  once something outside the session changed: an extrude built on the sketch, or a sketch step from before the session
  that an agent amended during it.
- **Extrudes made from now on** keep upstream's default when the sketch changes: an extrude that names no profiles
  records `"nested"`, the default rule, and applies it again on each replay, so a circle drawn inside an extruded plate
  becomes a hole, and a plate with a hole keeps its body when Edit Sketch rounds a corner of its outline. Extrudes that
  recorded their regions keep them, and a log without a record still takes every profile. NuoCAD deviation: upstream
  records the regions an extrude took (#5172), so a separate loop Edit Sketch adds is not extruded there; NuoCAD's
  default extrudes it too.

**In the app:** double-click a sketch in the browser or the timeline, choose Edit Sketch in the timeline's right-click
menu, or run Edit Sketch from the S box on the selected sketch. Another open sketch is finished first. The Extrude
dialog sends a selection equal to the default's regions (a plate picked by hand, its holes left out) as the default, and
Edit Extrude keeps it the default, so an extrude made by hand follows Edit Sketch too. Edit Extrude selects the
regions the extrude builds: the default's for one that recorded it, every profile for an older one that recorded
nothing. Edit Sketch with an extrude selected opens the sketch it was built from.

**NuoCAD deviation:** upstream rolls the timeline back to the sketch while it is edited, hiding the later features until
Finish. NuoCAD's log has no timeline marker, so the later features keep showing what they last built until the finish.

### Sketch Mirror and Move/Copy ported from 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported (ledger status `ported`), each with
its test (`tests/sketch-modify.test.ts`, the tools in `tests/ui.test.ts`):

- **`sketch.mirror`** copies curves and points across a line. Each copied point is held symmetric to its original, so
  the copy follows when the original changes. A point on the line is shared and kept on it, and a copied circle stays
  equal to its original.
- **`sketch.move`** turns entities about a centre and moves them, or adds turned and moved copies with `copy: true`.
  The sketch solves after the move. A fixed point refuses it, and a point the origin held is let go (#5034). At quarter
  turns, horizontal and vertical relations swap or stay; at other angles they go (`rotate_constraints`).

**In the app:** Mirror mirrors the selection about the line you click. Move moves the selection from your first click
to your second.

**NuoCAD deviations:** a move without `copy` records no decision and runs again on replay, as a drag does. The sketch
axes and origin axes are not mirror lines yet. Copies keep none of their originals' constraints.

### Sketch Fillet, Chamfers and the Rounded Rectangle ported from 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported (ledger status `ported`), each with
its test (`tests/sketch-modify.test.ts`, the tools in `tests/ui.test.ts`):

- **`sketch.fillet`** rounds the corner of two lines with an arc tangent to both, and cuts the lines back to it. Several
  corners are rounded alike: the first arc carries the radius dimension, and the rest are equal to it. A corner is a
  point two lines end at, or the two lines. Lines drawn apart and held together by a coincident constraint are welded
  onto one point first, and what else held the second line's end, such as a dimension to the corner, holds the corner
  instead (#7507).
- **`sketch.chamfer.equal_distance`**, **`.two_distance`** and **`.distance_angle`** cut the corner with a line.
- **`sketch.rectangle.rounded`** draws a 2-point rectangle with its four corners filleted alike. Its centre is held at
  the middle of a construction diagonal.

**What happens to the corner:** it stays as a virtual corner, held on both lines, when something measures to it or
places it. A line's length then becomes the distance from the far end to the corner, so the part keeps its size.
Otherwise the corner goes. Equal lengths and midpoints on a side move to a construction line over the whole side.

**In the app:** Fillet and the chamfers pick a corner point and show their values beside it (2 mm, and 45° for the
angle). Enter applies them. The Rounded Rectangle tool's Radius box starts at a fifth of the shorter side.

**NuoCAD deviations:** like Trim, these steps record no decision and cut again on replay. Not ported yet: lines that
share no end (upstream first brings them to meet), a radius that uses up a whole line (#2500), corners with an arc,
and dimensioning a rounded rectangle while drawing it (its width and height are distances between opposite sides,
which `sketch.dimension` does not measure yet).

### Trim, Break and Extend ported from 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported (ledger status `ported`), each with
its test (`tests/sketch-modify.test.ts`, the tools in `tests/ui.test.ts`):

- **`sketch.trim`** removes the piece of a line, circle or arc between the nearest crossings around the click, or the
  whole curve when nothing crosses it. Each new end is held where it was cut: coincident with the cutting curve's end
  there, else on that curve (#8612). The curve keeps its id and its constraints. A length on it becomes the distance
  between its old ends, and an equal length or midpoint on it goes. Tangencies at its ends follow the piece that keeps
  that end, and the pieces kept stay one curve.
- **`sketch.break`** splits a curve at the crossings around the click, or at given points, into pieces held together
  as one curve. After a trim or break, a curve's own point name such as `l1.end` still names that curve's end: a point
  of that name the split hands to another piece is renamed `pN`.
- **`sketch.extend`** runs a line's nearer end on along the line to the next curve, and holds it there. An end that
  something holds is refused: another curve's end, a constraint on it (coincident, fix, point on a curve, midpoint,
  symmetry, horizontal or vertical points), or a circle or arc it lies on. So is an end the sketch's constraints would
  not let move, such as one fixed by the line's own length; upstream tries the move with every other point held.

**In the app:** Trim, Extend and Break take a click on a curve. Trim shows in red the piece a click would remove.

**NuoCAD deviations:** a trim, break or extend records no decision, because it changes and removes geometry and a
decision can only add. It cuts again on every replay from the sketch as it then stands, as a drag drags again.
Extend is for lines only, and only to a curve ahead; arcs, the two-curve form and extending into empty space wait.
Where upstream adds a new line from an end that is held, NuoCAD refuses the extend.
Breaking at an end another curve shares (#7410) is not ported. Offsets, free-form curves and midpoint welds wait for
their entities. `sketch.trim.path` is not ported yet.

### Symmetry and Toggle Driven ported from 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Ported (ledger status `ported`), each with
its test (`tests/sketch-create.test.ts`, the app's in `tests/ui.test.ts`):

- **`sketch.constraint.symmetry`:** two points or two curves mirrored about a line, or about a point. Two lines pair each
  end with the other line's end nearest its mirror image (#2961, #2940). Two circles or arcs mirror their centres and
  take equal radii. About a point, each pair is joined by a construction line that the point is the middle of. The
  first pick and the line stay, and the second moves. The sketch gains a `symmetric` constraint (planegcs
  `p2p_symmetric_ppl`), drawn with the `c_symmetry` glyph on both points. In the app the Symmetry tool takes three
  picks, and three selected entities apply at once.
- **`sketch.toggle_driven`:** a dimension becomes a reference, or drives again at the value it measures then. Driving
  one that the sketch already determines is refused. The step records the value it set, as the construction switch
  does. In the app it is the right-click menu's Toggle Driven Dimension.

**NuoCAD deviation:** the sketch axes (`line: "x" | "y"`) are not constraint targets yet and are refused. Draw a line on
the axis and pick that instead.

### The sketch CREATE shapes ported from 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (the pin). Twelve CREATE commands are ported (ledger
status `ported`), each with its test (`tests/sketch-create.test.ts`, and the tools in `tests/ui.test.ts`):

- **Rectangles:** `sketch.rectangle.center` (a centre and a corner; construction diagonals hold the centre) and
  `sketch.rectangle.three_point` (one side, then the opposite side; the sides stay square to each other, not to the
  sketch axes).
- **Circles:** `sketch.circle.two_point` (the ends of a diameter) and `sketch.circle.three_point` (a click on a point or
  curve keeps the circle on it).
- **Polygons:** `sketch.polygon.inscribed`, `.circumscribed` and `.edge`, regular with 3 to 200 sides (6 by default):
  equal sides tied to a construction circle, with a second one keeping a circumscribed polygon regular (#7395).
- **Slots:** `sketch.slot.center_to_center`, `.overall` and `.center_point`: two lines and two equal caps held
  tangent, with a construction axis and its middle point.
- **`sketch.line.midpoint`** (a line about its middle) and **`sketch.arc.tangent`** (an arc leaving the end of a line
  or arc along it, clockwise or counter-clockwise as its end lies, and held tangent).

`sketch.draw.dimensioned` takes each of them with upstream's roles: width and height, diameter or radius, a polygon's
radius (or an edge polygon's side length), a slot's length and width, and a midpoint line's length and angle.

**In the app:** all twelve tools are on in the CREATE panel. Each previews the shape it will draw. Their value boxes
follow `sketch_dims.rs`. A polygon's Sides box is a count sent with the shape, not a dimension. A slot's length typed
before its second click lands with the width typed before its third. The tangent arc starts only at the end of a drawn
line or arc.

**NuoCAD deviations:** sizes and coordinates are numbers in mm, because expressions are not ported (slot widths as
expressions, #15857, wait for them). A typed overall-slot length dimensions the straight side to the length less the
width, where upstream places an `overall_length` dimension between the caps: the two agree until the width changes.
Replies list the created ids, not upstream's named sides, corners, support circle, centre line and middle.

`sketch.rectangle.rounded` waited for `sketch.fillet`; the Fillet entry above ports both.

### Pin moved to 122f1135 (2026-11-16)

**solidcraft commit:** `122f1135701134e609d6a87ed8f47fd69d85ec53` (2026-11-16, Cargo version 0.43.0), the new ledger
pin, 401 commits past `22aa00d0`. The roadmap changed by one line: projecting a sketch onto a cylinder now also covers
bores, which NuoCAD does not port. 13 command ids were added. One is under an in-scope prefix,
`sketch.constraint.along_axis`, but it holds 3D sketch lines and NuoCAD has no 3D sketches, so it is excluded
(`scope.exclude`). None were removed. All 36 ported units were re-read against the commits that touch their sources
(`lastReconciled` moved), and each of the four compatibility events the sync reported has a decision in its row's
`notes`, so `pending[]` stays empty:

- `sketch.constraint.coincident`, `sketch.constraint.fix`: 3D sketch points and lines (#10613), and unfixing a point
  placed by expressions (#16557). Preserved: neither 3D sketches nor parameter expressions are ported.
- `sketch.create`: an explicit plane's origin may be length expressions (#16205). Preserved: the origin stays three
  numbers.
- `Extrude`: `Extent.picked_placements`, where other components stood when To / From Object was picked (#16761).
  Preserved: NuoCAD has neither components nor To / From Object extents.

Checked and unchanged:
- `sketch.dimension`: an axis distance driven to zero and back keeps its point on the side it was drawn on (#15766).
  NuoCAD already does this, because replay solves from the drawn positions, and `tests/sketch.test.ts` now pins it.
  Upstream's negative distance value, which flips the free point to the other side (#17503), is not ported: NuoCAD
  refuses a negative length, and `TODOS.md` lists the port.
- The commits under `features.rs`, `inspect.rs` and `document.rs` concern 3D sketches, assemblies, holes, threads,
  cell grids and bounding solids; none changes the ported extrude, fillet or measure.
- The one oracle change adds a parameter sweep to `24-user-parameters`, which NuoCAD does not use.

Three upstream fixes to profile finding need checking against `src/sketch/profiles.ts`, and `TODOS.md` lists them.
So does the UI triage of this window's 82 `crates/ui-egui` commits, which waits with the previous pin's.

### Sync tooling from the last runs' transcripts (2026-11-16)

**solidcraft commit:** none ported; the pin stays `122f1135701134e609d6a87ed8f47fd69d85ec53`. The changes come
from reading the agent transcripts of the 2026-10-25, 2026-11-14 and 2026-11-16 sync runs:

- **Fewer false params changes.** A plain `name:` is a params key only where it starts a clause outside
  `(...)` and `[...]` (after `,` `;` `|`, a sentence's `. `, or a `{`: an object's keys such as `{edge: ...}` are
  keys); a `name?:` is a key wherever it stands. Prose such as `(positive: outward)` counted as a key before: at
  the 0.42 pin move, 143 type-level changes drop to 118, and every event names real parameters (a rule that only
  counted clause starts at bracket depth 0 gave 98, but read twenty real changes as wording, among them
  `sketch.cancel`'s new `restore_marker?` and the `{edge:, vertex:}` model refs the sketch constraints gained). Each ported id with a changed params doc gets a word diff, ported ids come
  first, and out-of-scope ids share one line.
- **The report needs no build to start.** The git-only sections print in seconds, before the head-side
  build. They are watched areas; build inputs (`rust-version`, `build.rs` files, external crates the
  extractor's cargo run fetches); the design file format; oracle cases with their ops and NuoCAD's fixtures;
  UI commits since the new ledger field `ui.baseline`; and the ported units, one entry per source file
  instead of one per unit (22 copies of the same `sketch.rs` commits before). `--no-catalogue` stops there.
  Build inputs list every crate version and source that changed: a second version beside an old one, or the
  same version from a git fork, is shown with its source. A run with nothing else to report still prints the
  UI section while UI commits wait for triage, or when `ui.baseline` is not on head's history; the stderr
  summary line ends with the UI commit count (`, U ui commits`, or `ui baseline unusable`).
- **One build per pin move.** `solidcraft-sync.sh --keep <dir>` keeps the head snapshot, the events and the
  UI commit list. A later run at the same head reuses the snapshot, and `solidcraft-extract.sh --publish
  --from <dir>/head` publishes it; the manifest records whether a cargo build or a stub made it (extractor
  version 3), and a stub snapshot is refused. The manifest is written last, so a snapshot with one is
  complete; `--publish --from` checks that both JSON files are from the manifest's extraction, and
  `check-port-docs.sh` that the published ones are (`E_MANIFEST`). `--keep` drops an earlier run's
  `events.json` and UI list.
- **`scripts/ledger.ts`** replaces the hand edits of the ledger: `status`, `set-pin`, `set-ui-baseline`,
  `reconcile` (a decision note is required), `advance` (only for rows whose source had no commit, checked in
  git), `port`, `pending add|clear`. `reconcile`, `advance` and `port` take `--repo` and refuse a `--head` that
  is not a commit there or, for a reconciled row, not a descendant of its `lastReconciled`. A write validates
  the result and renders it into temp files under a lock, and refuses when another run changed the ledger
  meanwhile: a refused or failed write changes nothing.
- **Pin facts.** `check-port-docs.sh` compares the pin-dependent counts the guide and `docs/cad-api.md` quote,
  and `ATTRIBUTION.md`'s `docs/generated/` rows, with the snapshot (`E_STALE_PIN_FACT`), every occurrence of
  each; a missing tool count from `count-tool-tokens --dry-run` fails the check instead of skipping it. Both
  earlier pin moves left some of these stale.
- **Ledger.** `ui.baseline` is `2741cd9a`, the last UI triage. Six rows with a recorded decision on a later
  upstream change are now `reconciled`, the status §13.3 step 7 defines: `inspect.measure`,
  `sketch.arc.center_point`, `sketch.cancel`, `sketch.finish`, `sketch.rectangle.two_point` and `Fillet`.
- **The skill and the guide.** There are two kinds of run, triage (writes nothing) and sync, each step with
  its done criterion. The final report has a fixed shape. The UI triage gets a fixed subagent prompt. The
  §13.4 runbook builds once and updates the pin facts. Guide §10 asks for amend-and-replay tests when a port
  changes what a step records.

### Sketch dragging ported from 22aa00d0 (2026-11-15)

**solidcraft commit:** `22aa00d0072686af2faf1a1f310e9ee6a73ad2a8` (the pin). `sketch.drag` joined the scope and is
ported (ledger status `ported`), with its test (`tests/drag.test.ts`):

- **`sketch.drag`** (`crates/engine/src/cmd/sketch_drag.rs`): a point moves to the cursor, a line slides by the
  cursor's move, and a circle or arc grabbed on its edge takes the cursor's distance from its centre as its radius.
  `with` moves the rest of a selection along as one. The rest of the sketch follows its constraints and moves as little
  as it can, and the reply says how far the grab got (`dragged: {reached, at}`). The drag is solved on planegcs's
  temporary constraints (FreeCAD's drag, `SolveOptions.toward`), so a cursor the constraints cannot reach pulls the
  geometry as near as they allow. As upstream does, a long move is walked in short steps that keep the solution branch
  (a two-link arm's elbow stays on its side), and a step that would shrink a line to a point, sweep an arc through its
  start, or fling geometry away ends the drag before it. A drag is one log step that records no decision, so replay
  after an earlier amend drags again from the sketch as it then stands, and Undo takes it back.
- **In the app:** with no tool out, press on a point or curve of the open sketch and drag it. Each move previews the
  drag without writing anything (design.md "Widget drags"), and the release commits one step. Esc drops the drag, and a second finger on a touch screen is ignored while one drags. A
  grabbed entity that is part of the selection takes the rest of the selection along. A tool or dialog opened
  mid-drag takes the gesture over, and a cancelled pointer drops the drag.
- **NuoCAD deviation:** `sketch.drag` refuses a drag that moves nothing (geometry its constraints hold) as `BadParams`
  and lands no step, where upstream records one with `reached` 0. This covers an agent's call and a release made before
  the preview answered. `at` and `reached` measure the grabbed spot (a line's own frame, upstream `LineGrab`; a round
  curve's radius), and a solve that throws partway ends the drag at the last step that held. A drag to where the grab starts is refused as nothing to drag, and the app sends none: a press that moves away and comes back to its spot is no drag. Both refusals apply when a drag lands: on replay, a drag that an earlier amend made still is a step that changes nothing. A drag that would put geometry outside the modelling range (±1 km) is refused, as drawing it would be.

Not ported: snapping on release (`sketch.drag_end`'s constraint, `drag_snap.rs`); upstream's material-point grab of a
line (NuoCAD moves both ends by the drag, as FreeCAD does); holding a tangent line's far end first (a2ae3ffb, #4925);
live-frame budgets (43f21e8f, #6330). `TODOS.md` lists them.

### Pin moved to 22aa00d0 (2026-11-14)

**solidcraft commit:** `22aa00d0072686af2faf1a1f310e9ee6a73ad2a8` (2026-11-14, Cargo version 0.42.0), the new ledger
pin, 6,600 commits past `2741cd9a`. The roadmap's big move is outside NuoCAD: upstream replaced its kernel, truck, with
solidcore, its own Rust port of NVIDIA's SMLib (Apache-2.0); NuoCAD keeps OCCT. 186 command ids were added (four in
scope by prefix: `construct.axis`, `construct.plane`, `construct.plane.axis_point`, `construct.point`), none removed.
All 35 ported units were re-read against it (`lastReconciled` moved); the 24 compatibility events the sync reported
were all new optional keys, each decided in its row's `notes` and refused through the schema or the overlay's
`rejectedModes`, so `pending[]` stays empty.

Ported at this commit (ledger status `reconciled`), each with its test:

- `sketch.dimension` (#11043): the first dimension of an unsized sketch scales a drawing that nothing ties to the
  origin about the middle of its points, so it stays where it was drawn; one tied to the origin (joined to it, or held
  to it by a driving constraint), one the dimension measures from the origin (a NuoCAD deviation: upstream lets the
  solve distort that drawing), or any with the new
  `scale_about_origin: true`, scales about the origin as before. The step records that the rule picked the pivot, and
  replay runs the rule again, so a drawing an earlier amend moved, onto or off the origin, still scales in place; a
  step recorded before this change replays about the origin. (#11438): a lone circle's first radius or diameter changes only its
  radius.
- `sketch.line` (#11595): ends closer than the connect distance (1e-6 mm) are refused as a zero-length line; a 1e-7 mm
  line at the origin landed with both ends tied to the origin. NuoCAD also refuses ends that would each be tied to the
  same existing point, which upstream's end-to-end check misses.

Checked and unchanged: `solid.fillet`'s new default `tangent_chain: true` is what OCCT already does (one pick beside a
rounded corner rounds the whole chain), so NuoCAD keeps its contract and refuses `tangent_chain: false`, `setbacks` and
`turn`. The seven oracle cases NuoCAD uses did not change. Seven new analytic workshop-plate cases (84–88, 94, 95) need
holes, chamfer, delete and parameters: `docs/plans/2026-11-14-workshop-plate-slice.md` plans them. The UI commits of
this window are not triaged yet; `TODOS.md` ("Upstream changes found at 22aa00d0") lists that and the other findings.

### UI changes ported from 2741cd9a (2026-10-25)

**solidcraft commit:** `2741cd9a8b0b84b7d33001d8f9473198b5d53f73` (the pin). Of the 178 upstream commits under the
watched UI paths since `f79cbc21`, these change UI NuoCAD has, and are ported, each with its test:

- **Leaving a sketch keeps the camera (#4909):** Finish Sketch and the double Esc that takes a blank sketch away leave
  the view where it is; entering a sketch still turns the view to face it.
- **Cancel Sketch (#3838):** in the sketch's right-click menu. A refusal leaves the sketch open, and the status line
  says why.
- **Point (#4691):** a click snapped to a line's midpoint or onto a curve is sent as the snap, so the point stays there.
- **Equal (#4985):** three or more curves selected are made equal to the first at once, in pick order.
- **Dimension (#4872):** a click on a line's midpoint picks the line, so one pick still measures its length, and the
  midpoint once a second entity follows. The midpoint under the pointer shows as a ring with its label. NuoCAD differs
  from upstream in one place: a dimension between two midpoints keeps the type-first value box (the text follows the
  pointer and the value re-derives as the text crosses an axis), where upstream switches such pairs to place-first.

Fixed in review:
- **Value boxes:** the Dimension tool's sits beside its text while the text follows the pointer, on the pointer's other
  side near an edge (upstream's edit_box only clamps it), and over the text once a click pins it. It sat under the
  pointer and took the clicks meant for the second pick or the text's place. The drawing tools' boxes are mirrored
  through the pointer at the drawing area's edge (upstream in_view, #2201), at upstream's 76 × 24 px. A midpoint
  already picked is not offered again, and the Dimension tool's midpoint snap is drawn as an ordinary snapped hover
  labelled "Mid".
- **Sketch exits:** a quick double Esc takes away a blank sketch (also one whose entities were all deleted again),
  whatever builds on it, as upstream's is_blank; it used to finish it. Cancel Sketch names itself on the status line.
- **Editing and selection:** Edit Feature finishes the open sketch first and does nothing for the open sketch's own
  item, as upstream's edit_feature; Enter edits the selected feature outside a sketch only, once per press. A deleted
  feature leaves the selection, and so does a face or edge whose body was rebuilt (Undo, Redo, an amend).
- **Startup:** a request made while the CAD runtime still loads waits for it, and fails when it does not start.
- **Keys and status:** Ctrl+S, N and O are caught before any input sees them. The status line counts standalone
  points' freedom, and the command line's status is a live region that announces every message.

Waiting for the re-vendored icons (the shell redesign in `TODOS.md`): Cancel Sketch's ribbon button beside Finish
Sketch, with upstream's `sketch_cancel` icon. `TODOS.md` ("Upstream changes found at 2741cd9a") lists the other UI
commits worth porting, and the ones that wait for unported features. The rest concern features NuoCAD has not ported:
the Render workspace, frames, assemblies, sheet metal, meshes, the browser tree, parameters, preferences, the 3D mouse,
the shell and themes.

### Pin moved to 2741cd9a (2026-10-25)

**solidcraft commit:** `2741cd9a8b0b84b7d33001d8f9473198b5d53f73` (2026-10-25, Cargo version 0.22.0), the new ledger
pin, 326 commits past `f79cbc21`. Upstream's roadmap moved mostly outside the scope (frames and weldments as M15, the
Render workspace, assembly dragging, exploded-view animation, holes placed from edges). The 34 ported units were
re-read against it (`lastReconciled` moved); each decision is in the row's `notes`.

Ported at this commit (ledger status `reconciled`), each with its test:

- `solid.extrude` (#5172): without `profiles`, a loop inside another is its hole and a loop inside that hole is
  material again, so circles drawn in a plate are its holes; the step records the regions it took. `"all"` still takes
  every profile, and a log written earlier keeps taking them all. (#5023): a repeated profile index, more picks than
  the sketch has profiles, an index it does not have, or a pick that is neither an index nor `{curves: [ids]}` is
  refused before anything lands, where the step landed failed.
- `sketch.constraint.midpoint` (#5011): a point picked before its line goes to the line's middle and the line stays;
  the line turned about its far end before.
- `sketch.constraint.coincident` (#5038): two circles or arcs lay the second on the first (Concentric and Equal in one
  step), adding only the half that is missing.
- `sketch.constraint.equal` (#4985): `curves: [2 to 200]` makes each equal to the first in one step. NuoCAD refuses
  `a`/`b` given with `curves`, where upstream ignores them.
- `sketch.point` (#4691): `point` may be the snap `"mid:<line>"` or `"on:<curve>:x,y"`, which holds the point there.
  Upstream's snaps to the model (`vertex`, `on_edge`) wait for `sketch.project`.
- `sketch.dimension` (#4872): an entity may be `"mid:<line>"`, reusing the point a midpoint constraint holds there, and
  two midpoints measure horizontally once the text is above or below their box, vertically beside it. (#3786): the
  first dimension scales the sketch only when its curves are one drawing; a separate shape keeps its size and place.
  Matched in review (upstream `in_range`, `radius_in_range`, which NuoCAD lacked since e9b1a077): a first dimension
  whose scale would carry a point or a radius past 1,000,000 mm applies unscaled.
- `sketch.cancel` (#3838), new in the scope and ported (ledger status `ported`): takes the open sketch away as one
  retract of its `sketch.create`, which Undo brings back. Refused when the sketch was finished before, or when
  something outside it changed since it was created. A retracted `sketch.create` (Cancel Sketch, or Delete in the
  timeline) now takes the sketch's own steps with it, reported `retracted` rather than failed with a warning on every
  later answer; an extrude of it still fails.

Fixed in review: a profile pick is exactly `{curves: [ids]}` (another key is refused), object keys in agent params
are bounded like ids and lists, a step's error text is cut to 400 characters (a long pick no longer comes back in
every later answer), steps that went with their retracted sketch are refused by an amend or retract naming that sketch,
a constraint whose moving entity has no size (a point, an arc) tries each hold once, and the sketch's radii are held
to the modelling range (1 km) as its points are (upstream's radius_in_range; the builders took up to 1e8 mm).

Preserved: `sketch.create`'s `frame` (#6000; components are not ported, so explicit planes stay in world
coordinates), a dimension's `#name = value` (#2371; parameters are not ported), multi-body fillet picks (#6378;
NuoCAD refuses edges of more than one body), `inspect.measure`'s face and edge items by point (#4099; NuoCAD measures
whole bodies). Already as upstream: `construction` on arcs and circles (#5352). Upstream's other changes to
`apply_in_order` (#4030: one movable first pick is enough for the plain solve) match NuoCAD's single-entity picks.

Scope: `sketch.cancel` and `view.front` … `view.isometric` (#5057, Ctrl+1…7) join it; `frame.` is out of scope by
design. Snapshot, catalogue (178 in-scope ids of 460), overlay, ledger and token-floor figures are regenerated; the
sync reports nothing pending. The porting instructions (the solidcraft-sync skill, porting guide §13.3–13.4 and
`AGENTS.md`) now start every port iteration from upstream's `ROADMAP.md` diff since the pin.

### UI changes ported from f79cbc21 (2026-10-22)

**solidcraft commit:** `f79cbc216cf93c9af2dcadda1482eb4adceba42a` (the pin). Of the 34 upstream commits under the
watched UI paths since `e9490093`, three change UI NuoCAD ported. They are ported, each with its test:

- **Center Diameter Circle (#3099):** a second click snapped onto a point is sent as `through`, so the circle stays on
  that point. A typed diameter drops the snap, so it sends none.
- **MidPoint (#3836):** the tool sends its picks as `a` and `b` in pick order, so two lines centre the second on the
  first, and a preselected pair of lines does the same. The hint says so. Lines whose midpoints meet share one MidPoint
  glyph, which names every constraint it stands for and is lit, failing or dimmed for all of them. Hovered or
  selected, it lights every line whose midpoint it holds. Deleting it removes those constraints, plus the point they
  shared once nothing else holds it.
- **Arrow keys (#4090):** a tap is one animated 15° step (Shift 90°). A tap while a step is in flight turns from where
  that step is going, so taps add up in one animation. Held past 0.15 s, an arrow turns the view at 90°/s (Shift
  180°/s), the browser's key repeat does nothing, and releasing the arrow, blur, Cmd or Ctrl going down, an open menu,
  the S box or a text field stops the turn. NuoCAD differs from upstream in one place: the steady turn moves where the
  tap's step is going instead of cancelling the step, so a press just past 0.15 s is one step plus the turn (upstream
  ends it short of the step, at 7.9° for a 200 ms press).

Matched to upstream in review (they predate this pin; each with its test):

- **Up and Down** raise and lower the eye, as upstream's "up" turn does; they were reversed since the UI port.
- **Ctrl+arrows** pan at once, as upstream's camera motions do; they animated, so two quick pans did not add up.
- **Constraint glyphs:** a hovered glyph shows its label at the pointer (the name, the ids it stands for, and
  "redundant: already implied by other constraints" when its own constraint is) and lights the entities its constraints
  tie. Dimming fades only the glyph's content, and a lit or failing glyph keeps its colours; H and V letters take the
  state colour; leaders are faint; points draw under the glyphs; the dark theme gets upstream's glyph rim colour.
- **Leaving the page:** the design lives only in the runtime, so a reload or a closed tab asks first once it was
  edited, and Ctrl+S, N and O say they are not ported instead of reaching the browser.
- **3-Point Arc preview:** shows nothing where the command refuses (it shares the model's circumcircle).

Already as upstream, so nothing changed:
- Camera animation was removed (#4296) and brought back for view changes, with orbit, pan and zoom instant (#4596).
  NuoCAD keeps its view-change glide.
- A face's hover highlight is keyed by the face alone (#4668).

Waiting for unported features:
- Normal to Selection (#1912), now `view.normal_to` in the scope, and free orbit;
- MidPoint in the sketch context menu (NuoCAD's has no constraint entries yet);
- the dimension box's `name = value` (#2916);
- Rename's Tab (#3313; renaming is not ported);
- origin planes for other plane-picking dialogs (#2581; only Create Sketch picks a plane);
- sketch tool variants (#4308);
- the extrude preview's cut (#3085).

The shell redesign stays with the owner decision in `TODOS.md`. It covers the history sidebar (#2028), compact layout
(#2029), the home page as the File view (#2027) and 14 more themes. The remaining commits concern features NuoCAD has
not ported: meshes, picking buffers, the ribbon's panel cache, the 3D mouse, the start page, startup fonts,
parameters, tapped holes, threads, Align, DXF export and the bug report form.

### Pin moved to f79cbc21 (2026-10-22)

**solidcraft commit:** `f79cbc216cf93c9af2dcadda1482eb4adceba42a` (2026-10-22, Cargo version 0.19.0), the new ledger
pin, 51 commits past `e9490093`. The 34 ported units were re-read against it (`lastReconciled` moved); each decision is
in the row's `notes`.

Ported at this commit (ledger status `reconciled`):

- `sketch.circle.center` (#3099): `through` takes a point reference (an id, `<curve>.end`, the `mid:`/`on:` snaps) and
  keeps that point on the circle through a point-on-curve constraint the step creates, so the radius follows it;
  coordinates attach nothing.
- `sketch.constraint.midpoint` (#3836): `a` and `b` in pick order take a point and a line either way round, or two
  lines whose midpoints meet: one point sits at the middle of both, reusing a midpoint either line already holds, and
  the same pair again is refused. The first pick stays and the second moves. NuoCAD refuses `point`/`line` given with
  `a`/`b`, where upstream ignores them.

Corrected to match upstream (ported at e9b1a077 without it): the constraint commands apply the first pick held as
upstream's `apply_in_order` does in full. The entity that moves first keeps its size (a line its length, a circle its
radius, upstream's temporary `keep_size` constraints) and only resizes when it must, and a point the two share may
slide (a line made tangent to an arc it ends on, whose centre is pinned, turns about its other end). A centred line, a
parallel or a tangent line used to stretch or shrink. A point a constraint moves gets no size to keep, as upstream's:
a line whose end is made coincident with a point still stretches.

Fixed in review: a recorded constraint whose held points an earlier amend re-pointed (a line now starting on another
point) holds the points its curves have now instead of failing as a solver abort, and a constraint the sketch cannot
meet at all is refused once the hold-alone try and one plain solve show the conflict, not after every hold try.

Preserved: `sketch.dimension`'s value may be `name = expression` upstream (#2916), which defines a user parameter;
parameters and expressions are not ported, so a string value stays refused. Re-read and unchanged: the other sketch
commands (#3836 also moves a midpoint helper that horizontal/vertical shares, with the same behaviour), `solid.extrude`
(a cut from a component with no body of its own takes every body, #3085; cut is not ported), `solid.fillet`,
`inspect.measure`, the feature kinds `Sketch`, `Extrude` and `Fillet` (no field changes; `Feature` gains
`kernel_piece_order` for split-face numbering, #3902, and the ported subset splits no face) and the seven oracle
fixtures (unchanged).

Catalogue: 404 → 407 commands. `view.normal_to` (Normal to Selection) joins the scope as a `not_started` row (170
in-scope ids). `view.layout` and `view.history_layout` are display layout, like `view.graphics_preset`, and stay out of
scope. `view.navigate` (in scope, not started) gains `free_orbit`. `solid.align`, the `Align` feature and `MeshData`
changed outside the scope. No oracle case changed.

UI: the ports from the 34 upstream commits under the watched UI paths are in "UI changes ported from f79cbc21" above.

Upstream build: the version moves to 0.19.0; `rust-version` stays 1.95; no new crates and no `build.rs` change.

### UI changes ported from e9490093 (2026-10-21)

**solidcraft commit:** `e94900933dafd63e2b32594afbdc879ecd64d2f7` (the pin). Of the 76 upstream commits under the watched
UI paths since `e9b1a077`, 34 touch UI NuoCAD ported; these are ported (each with its test):

- **Quick double Esc (#3950):** a second Esc within 0.4 s finishes the open sketch, also when the first press put a tool
  down. A sketch nothing was drawn in is taken away instead, as one retract.
- **Look At (#3198):** centres on the sketch's geometry and zooms out to fit it, never in.
- **Standalone points (#3267):** finished sketches show the points no curve uses (4 px squares).
- **Dimension tool (#3168):** before anything is typed, moving the text to where it measures something else (from across
  a slanted line to above its span) re-derives the value. Enter used to apply the aligned length as the horizontal span
  and move the picked points.
- **Horizontal/Vertical (#2087):** Shift offers a line's midpoint (an 8 px ring and "Midpoint"), sent as `{midpoint}`.
- **Repeat (#3045):** Shift+R, and the Repeat row at the top of the viewport's context menu, repeat the last tool or
  dialog; R alone is still the rectangle.
- **Ribbon tooltips (#2758):** extrude, fillet, chamfer, hole, revolve and shell carry two sentences of help under the
  name, on the buttons and in the drop-down rows.
- **Browser (#3940, #3584):** a label cut short shows in full as its tooltip; the Features folder lists the features
  other than sketches and shows only when there are any.
- **Search and scrolling (#3940, #3356):** Solve Sketch is never offered in command search (agents still have it); the
  timeline scrolls sideways with a plain wheel.

Already as upstream, so nothing changed: Finish Sketch after the last panel and in the sketch palette (#3958, #3937),
and fillet previews that keep updating (#3150). Waiting for unported features: dimension names in expressions, the
timeline marker while editing a sketch, and fillet tangent chains. The shell redesign (#2016: tabs, cards, the command
line, overlays, fonts, icons and palette) waits for an owner decision (`TODOS.md`); the icons, palette and the UI's
command list stay vendored from `e9b1a077` until then. The other 42 UI commits concern features NuoCAD has not ported.

### Pin moved to e9490093 (2026-10-21)

**solidcraft commit:** `e94900933dafd63e2b32594afbdc879ecd64d2f7` (2026-10-21, Cargo version 0.18.2), the new ledger
pin, 157 commits past `e9b1a077`. The 34 ported units were re-read against it (`lastReconciled` moved); each decision
is in the row's `notes`.

Ported at this commit (ledger status `reconciled`):

- `sketch.arc.three_point` (#2166): `through` takes a point reference too (an id, `<curve>.end`, the `mid:`/`on:`
  snaps), and a referenced through point stays on the arc through a point-on-curve constraint the step creates. The
  3-Point Arc tool sends its snapped third click, as upstream's.
- `sketch.constraint.horizontal_vertical` (#2087): `points` take `{midpoint: <line>}`, which reuses the point a driving
  midpoint constraint already holds on that line (one a drawing made included) or places one with a midpoint
  constraint in the same step.
- `sketch.dimension` (#2724): two lines that share an end measure the angle between them from that end (two radii
  120° apart read 120°, not 60°); the supplement stays the other reading. NuoCAD applies it with or without `text_at`,
  since upstream's text-sector placement is not ported.
- Dimension display (`crates/sketch/src/dims.rs`, #3393): a radius or diameter whose arrow lies past an arc's ends gets
  the arc continued from the nearer end round to the arrow and 4 px past it.

Preserved: `sketch.create`'s custom plane `origin` is now documented as optional and three numbers (#3248); NuoCAD
already refuses a non-numeric one (and `null`, which upstream reads as the world origin). Re-read and unchanged: the
other sketch commands (upstream's changes there are to symmetry, drags and solver analysis levels, none ported),
`solid.extrude` and `solid.fillet` (typed parameter contracts, checked only at a non-default level; holes and nested
STEP faces), `inspect.measure`, the feature kinds `Sketch`, `Extrude` and `Fillet` (renames no longer rebuild; no
field changes) and the seven oracle fixtures (unchanged). Upstream already stores an extrude's index picks by their
curves (`stable_profiles`), as NuoCAD's recorded decisions now do.

Catalogue: 401 → 404 commands. `sketch.trim.path` (Trim Along Path) and `engine.describe` (Describe Command, read-only,
the sibling of `engine.commands`) join the scope as `not_started` rows (169 in-scope ids); `joint.inspect` is out of
scope (`joint.`). No feature kind changed fields; no oracle case changed.

UI: the 76 upstream commits under the watched UI paths were triaged; the ports are in "UI changes ported from e9490093"
above, and the shell redesign (#2016) with its icon and palette refresh waits for an owner decision (`TODOS.md`).

Upstream build: `rust-version` stays 1.95; new crates `schemars` 1.2 (with `schemars_derive`), `serde_path_to_error`
0.1, `dyn-clone`, `ref-cast` and `serde_derive_internals` (all MIT or MIT/Apache-2.0; three are proc-macros that run at
build time); `crates/ui-egui/build.rs` reads one more palette entry (`constraint` in the red-green variant).

### The sketch tools (2026-10-20)

**solidcraft commit:** `e9b1a077d7e33420791791c651f2e293962a2da1` (the pin). Ported from `crates/engine/src/cmd/sketch.rs`
and `sketch_dimensioned.rs`, `crates/sketch/src/model.rs` and `profiles.rs` (core), and `crates/ui-egui/src/tools.rs`,
`sketch_dims.rs`, `dim_view.rs` and `viewport.rs` (UI). Sketches can now be drawn, constrained and dimensioned by hand.

Core (`src/sketch`, `src/ops/sketchops.ts`; ledger rows `ported`):
- **Drawing:** `sketch.line` (chained through `"<line>.end"`, `infer` adds H/V and tangent/perpendicular starts),
  `sketch.circle.center`, `sketch.arc.three_point`, `sketch.arc.center_point` (end or signed sweep), `sketch.point`,
  and `sketch.rectangle.two_point` with `construction` and `connect`. Point arguments take ids, `<curve>.start|end|center`,
  and the snapped forms `"mid:<line>"` and `"on:<curve>:x,y"`. A new point landing on an existing one (the origin
  included) is tied to it, as upstream's `connect: true`.
- **Constraints:** horizontal/vertical (a line or two points), coincident (also point on curve, and two lines' closest
  ends), tangent, equal, parallel, perpendicular, concentric, collinear, midpoint, fix/unfix. The first-picked entity
  stays and the second moves (upstream `apply_in_order`, with its `collapsed` check). A constraint that over-constrains
  the sketch is refused; one the sketch already holds is kept and reported redundant.
- **Dimensions:** `sketch.dimension` infers its type from the picks: length (horizontal or vertical by `text_at`), the
  distance between points, from a point or a parallel line to a line, radius, diameter, the angle between lines (the
  value picks θ or 180° − θ), and the first length dimension of an unsized sketch scales the whole sketch. A dimension
  the sketch already determines is refused, or placed driven with `if_redundant: "driven"`; one it determines with
  another value is refused either way (as upstream). `sketch.draw.dimensioned` lands a shape and the values typed while
  drawing it as one step (a typed value the sketch cannot take refuses the shape). Values are numbers (mm, degrees); a
  dimension's value is changed by amending the step that placed it, which keeps the dimension the step placed (its
  kind, reading and scale factor) and changes only the value. NuoCAD's `reading` (`direct`, `supplement`) picks the
  angle an angle dimension reads (upstream picks by the text's sector).
- **Editing:** `sketch.construction`, `sketch.delete`.
- **Profiles:** closed regions of lines, arcs and circles that meet at their ends, with holes and islands
  (`src/sketch/profiles.ts`). `solid.extrude` takes `profiles: "all" | [index] | [{curves}]`, builds faces from OCCT
  edges (one wall per curve, a circle's included) and fuses several profiles into one body; two picks of one profile
  fail the step. Curves on top of each other between the same two vertices (a rectangle drawn onto another's side) are
  one boundary named by the earlier curve (upstream `without_overlaps`), so both sides of it are profiles. Crossing
  curves are not split (upstream splits them); such a sketch names the crossing curves instead of building. Tracing has
  a work budget (circles that cannot meet cost nothing), and the profiles shown are cached per sketch.
- **Solving:** every sketch edit solves (memoised with the solved model), so the degrees of freedom are known while
  drawing; the views of the open sketch carry which points and curves the constraints determine. Driven dimensions stay
  out of the solve (planegcs counts their value as a free parameter) and follow it.
- **Refusals:** a sketch edit the open sketch cannot take (an unknown point, a zero-length line, a conflict) is
  refused with the evaluator's reason before anything lands, and so is an amend that would do the same. A dimension
  the sketch already determines carries `context.cause: "determined"`.
- **Recorded decisions** (docs/design.md, "Recorded decisions"): a step's log entry records what the replay decided
  when it landed, and later replays apply the record: a sketch edit's points, curves and constraints under the ids it
  minted (so the ties and constraints drawing infers by position, two lines' closest ends, a dimension's type, reading
  and value and a typed value placed driven are kept), an extrude's index picks as the `{curves}` they named, a
  fillet's index picks and a rebind by index as the edge roles they named; fix and construction steps record the value
  they took. An amend or retract of an earlier step therefore lands and later steps keep what they named: a step on an
  entity that is gone fails loudly (a midpoint or on-curve snap it picked included), and a tie or inferred constraint
  goes with it. A fix pins its points where they are when it replays; a reference-if-determined dimension follows a
  changed determining value; a dimensioned shape whose typed value an earlier change determines otherwise fails alone.
  An amended sketch edit keeps its ids, and no id is ever minted twice, a retracted step's included. A new typed value
  of a dimensioned shape keeps its ties (keys sent back unchanged, or with their default, change nothing), a value
  amend of a reference is refused, and an amend may not remove the value a fix or construction switch took. Edit
  Feature shows an extrude's or fillet's recorded regions or edges (a rebound fillet's included) and keeps the picks OK
  leaves as they are. A dialog's OK waits, visibly, for the preview of the current fields; once those fields fail, the
  preview shows nothing (upstream #3254). The inline dimension editor applies an Enter after an edit in flight lands.
  Entries without a record decide on every replay as before.

UI (`src/ui/sketch`): the Line (L), 2-Point Rectangle (R), Center Diameter Circle (C), 3-Point Arc, Center Point Arc and
Point tools with upstream's snapping (points, midpoints, on-curve, H/V with the previous point, grid), rubber bands,
value boxes (Length/Angle, Width/Height, Diameter, Radius then Sweep; typed values become dimensions); the Dimension
tool (D: value box with the measured value, text follows the pointer until a click pins it; a determined dimension is
placed driven at once); the constraint tools with picks in click order and complete preselections applied at once;
Normal/Construction (X) and Delete on the selection; constraint glyphs, dimensions (double-click edits the value),
points coloured by determination, curves white once determined; the DOF line and the palette's Sketch Status; profile
picking in the Extrude dialog (one profile is the default only when the sketch has exactly one). Edits go to the
runtime one at a time and the tools ignore clicks while one is in flight; undo, redo and other commands clear what a
tool has pending; held keys act once; an open menu keeps Esc, Enter and the arrows to itself; a dialog takes Enter and
Esc only from its own fields or with nothing focused, its OK and Cancel wait while an edit is in flight (the viewport
shows a busy cursor once one takes longer than 250 ms), an unbuildable preview shows its error, and it docks left
while the sketch palette holds the right edge; the toolbar's panels scroll sideways in a narrow window. The inline
dimension editor edits the open sketch's dimension (ids are numbered per sketch). The runtime answers every request with a value (a defect, or a worker that
died, is a `failed` answer, after which the UI reads the design again), and works out what the open sketch determines
only for committed snapshots of up to 150 points and circles.

New oracle fixtures, copied as data (ATTRIBUTION.md): `tests/oracle/02-cylinder`, `19-l-bracket-constrained`,
`20-slot-constrained`, `25-sketch-triangle`, all passing to 1e-6.

Draft-contract changes (`docs/cad-api.md` §9): constraint ids are upstream's `k1`… (they were `c1`…); a sketch has the
fixed `origin` point, and a rectangle drawn from it is tied to it; sketch edits that do not apply are refused rather
than landed as failed steps; geometry ops report the sketch's solve; an extrude needs a profile pick when the sketch
has several profiles (all of them are taken when `profiles` is absent, as upstream).

### The CAD app, its UI ported from solidcraft (2026-10-20)

**solidcraft commit:** `e9b1a077d7e33420791791c651f2e293962a2da1` (the pin), whose `crates/ui-egui` the UI is
ported from (owner decision: port solidcraft's UI rather than design a new one; the guide's rule that the
React UI is written without reading egui code is replaced, guide §3 and §11).

`bun run dev` opens the app. It is React 19, react-three-fiber, three.js and zustand, as `docs/design.md`
names, with the CAD core in a Web Worker (`src/runtime`: OCCT and planegcs as separately loaded WASM).
- **Shell:** the app bar, the toolbar (DESIGN workspace card; SOLID and contextual SKETCH tabs; panels
  built from the registry in toolbar order with upstream's promoted buttons and full dropdowns), the browser
  tree, the command line, the timeline, the S box and the status chip. Upstream's dark and light themes come
  from `palettes.rs`, and its icons are vendored (`scripts/gen-ui-assets.ts`, ATTRIBUTION.md).
- **Viewport:** the orthographic orbit camera with Z up and the iso home view, the "fusion" mouse preset, the
  axis compass and navigation bar, the adaptive grid, the origin axes and planes, upstream's body shading
  and edge widths, hover and selection highlights, and picking (edges, then faces, then planes).
- **Commands working end to end:**
  - Create Sketch on an origin plane: the sketch faces the viewer, and the camera turns to look at it.
  - The 2-point rectangle: rubber band, snapping, Width/Height value boxes with typed and locked values, Tab
    and Enter.
  - Finish Sketch, which restores the camera.
  - Extrude (one side, reversed, symmetric) and Fillet (edges picked in the viewport), each with live preview
    in a docked dialog.
  - Measure for bodies.
  - Timeline double-click to edit an extrude or fillet (an `amend`, previewed live), Delete (a `retract`),
    and undo/redo.
- **Disabled, with the reason:** every in-scope command the core does not implement yet. Nothing in the port
  scope is hidden.

Core additions for the UI: the kernel seam's `tessellate()`, `PilotCadOps.displayBodies()`, `sketches()`,
`foldedSteps()` and `preview()` (a mutation run against a copy of the log, never an entry), and the
`Internal` error constructor. The ledger watches `crates/ui-egui/src`, `assets/styles/ui` and
`assets/icons/ui/design`, so the weekly sync reports upstream UI changes. `scripts/test.sh` gains an app
build stage.

### Pin moved to e9b1a077 (2026-10-20)

**solidcraft commit:** `e9b1a077d7e33420791791c651f2e293962a2da1` (2026-10-20, Cargo version 0.16.2), the
new ledger pin, 139 commits past `f9342aa8` (it includes `3b4db52c`, the target the previous entry named).
No unit was newly ported; the pilot's units were re-read against this commit.

Reconciled at this commit (ledger status `reconciled`; each decision is in the row's `notes`):

- `solid.extrude`: upstream documents `distance2` as Two Sides (a second distance the other way from the
  first side, which may be through all or To Object). Preserve behaviour: the pilot keeps rejecting
  `distance2`, and the overlay's `rejectedModes` now says what it is.
- `solid.fillet`: the params doc changed only for `type: curvature`, which may now end on sloped faces.
  Preserve behaviour: the pilot ports constant radius only.
- feature kinds `Extrude` (a two-sided extrude now follows `direction`, with a format step for older
  designs) and `Sketch` (points placed by parameter expressions, a line-to-circle distance dimension):
  both changes lie outside the pilot subsets; milestone 1 ports the sketch ones.

Re-read and unchanged (status stays `ported`, `lastReconciled` moved to this commit): `sketch.create`,
`sketch.finish`, `sketch.rectangle.two_point`, `inspect.measure`, feature kind `Fillet`, and the fixtures
`tests/oracle/01-box`, `06-symmetric-extrude` and `07-fillet-all-edges`. The ledger's `source` for
`sketch.rectangle.two_point` named `sketch_create.rs`; the command lives in `sketch.rs`, so the sync now
watches the right file.

Catalogue: 396 → 401 commands. The 5 new ids (`assembly.bom`, `component.metadata`,
`component.metadata.set`, `component.relink`, `joint.sweep`) are out of scope; `assembly.` joins
`excludePrefixes`. The in-scope ids whose params changed (batched `parameters.change`, multi-feature
`timeline.suppress`/`timeline.delete`, expression-placed `sketch.point`, line-to-circle
`sketch.dimension`, loft guide rails, and others) are all `not_started`, so their units start from the
new docs. Feature kinds stay at 71; `Loft` gained `rails` and `rail_fit`. No oracle case changed.

Upstream build: `rust-version` stays 1.95; one new crate (`chardetng` 0.1.17, MIT OR Apache-2.0); a new
`crates/io/build.rs` only runs `git rev-parse HEAD`.

**Draft-contract break** (owner decision, clears the last `pending[]` event): with `extent: "symmetric"`,
`solid.extrude`'s `distance` is now the total thickness, split evenly about the sketch plane, as upstream's
default `total_distance`. The pilot read it per side before; a log written earlier builds half as thick, so
double the distance of those steps. `legacy_per_side` is not offered. Oracle case 06 now passes
`distance: 30` for its "15 mm each side", as upstream's recipe translator does. A symmetric `1e308` no longer
overflows to infinity; OCCT refuses it at once, and the kernel's guard against infinite lengths stays.

### solidcraft port foundation (2026-10-19)

**solidcraft commit:** `f9342aa8b6346716f67b43a993e9026d3084142e` (2026-10-19, Cargo version 0.16.2), the
ledger pin.

Ported at this commit (ledger status `ported`, `lastReconciled` = this commit):

- commands `sketch.create`, `sketch.rectangle.two_point`, `sketch.finish`, `solid.extrude`, `solid.fillet`,
  `inspect.measure` (the pilot slice; their subsets are in the ledger notes)
- feature kinds `Sketch`, `Extrude`, `Fillet` (pilot subsets)
- oracle fixtures `tests/oracle/01-box`, `06-symmetric-extrude`, `07-fillet-all-edges`

Also in this iteration, all keyed to the same commit: the porting guide, the port ledger (167 in-scope
commands of 396, 35 feature kinds of 71), the registry and FeatureKind snapshot in `docs/generated/`, the
draft CAD interface (`spec/cad-api.ts`) and its catalogue overlay, the sync and doc-check tooling, and CI.
The pilot API carries the safeguards from the pre-merge reviews: bounded agent input (lengths, coordinates,
text), idempotent retries keyed on the whole request, SHA-256 memo keys, and a kernel that refuses every
build after a WebAssembly trap.

Still to port: every other in-scope ledger row (`not_started`). Open compatibility decision in the
ledger's `pending[]`: the symmetric-extent convention (the pilot applies the distance per side; upstream
now defaults to total distance).

Newer upstream: `3b4db52c10279251a068cfca5eb7447068bc28e7` (2026-10-19, still 0.16.2) is 22 commits past
the pin. A git-only check found no content change in the ported units: the one commit touching
`crates/engine/src/cmd/sketch.rs` rewords `sketch.drag`'s params doc, and `document.rs` and the three
oracle fixtures are unchanged. It is the next port iteration (`scripts/solidcraft-sync.sh`, then the
move-the-pin runbook, guide §13.4).
