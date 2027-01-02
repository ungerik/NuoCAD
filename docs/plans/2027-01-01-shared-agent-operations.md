# 95 more of upstream's capabilities for agents, through shared operations

The owner asked on 2027-01-01 for the 95 remaining commands of upstream that an agent designing a part can use, most of which are
made for a person at a window: a standard view, a colour on a face, a clipboard, a tool that waits for three clicks. They become few
shared operations with typed choices instead of one wrapper each. This file is their account: the last table names each id once, with
the call that does it, the test that shows it and what differs. The 78 commands of
[2027-01-01-agent-cad-commands.md](2027-01-01-agent-cad-commands.md) and the 32 of
[2027-01-01-agent-command-interfaces.md](2027-01-01-agent-command-interfaces.md) are other threads' work; no id is in two of them.

Ported at the ledger's pin, solidcraft `ca999a7d371d45aae4e5380d6d927442a1d949fd`. Upstream's `ROADMAP.md` and
`docs/roadmap-detail.md` have not changed since it, so the pin stays.

## Boundary with the other work

This branch (`feat/shared-cad-operations`) began at `3df576162c67c8854ce8e0e789e3c9dea4f853af`, the tip of
`feat/agent-command-interfaces` then, and was moved along with it. It now stands on
`main` at `90cb21a910343c0c4f2812b823510ed166fd3c70` (v0.26.0), which holds the 78 commands (pull request #171, v0.25.0) and the 32
(pull request #172), each as one squashed commit. Every commit after that one is this branch's own.
`sketch.spline.handles`, `sketch.group.open`, `timeline.roll_to` and `solid.loft.handles`, which the table
names, are the 32's work.

## Rules for all of them

- **An operation, not a wrapper.** Ids that differ only in a choice are one command with that choice as a parameter. Where a command
  did the task already, a test calls it for exactly that task through the agents' own entry, and the table names the call. A name that
  sounds alike is no evidence.
- **How a picture looks belongs to the picture.** Styles, what is left out or faded, colours of an analysis and reference geometry are
  parameters of `screenshot`. They change neither the design nor what the user sees, and need no undo.
- **An analysis answers numbers.** Its colours are an addition: every `inspect.*` read works without any picture.
- **No modes.** No clipboard, no open group, no tool that waits: a call says what it works on. The
  history marker, which the app needed (2027-01-02), is the one exception: every answer says while the history is rolled back.
- **A copy is data.** Features leave a design as a recipe (`timeline.export_script`) and land as one (`timeline.paste`), with their
  expressions and the references among them, or not at all.
- **Where a construction has several solutions, all of them can be had.** The answer lists them, and a parameter picks one, so the
  same call makes the same geometry again.
- References, `expected_revision`, `read edit.try` for a trial, one undo for a change and the honesty about samples are as the two
  other files have them.

## What is left

Every id has its route, and none waits for anything. What the routes leave out stands in the table's last column and, where it is work to
do, in `TODOS.md` ("What the 95 shared operations leave out"). A person at the app gets the wedge, which has its dialog, and sees what
agents make with the others; the rest has no buttons yet.

## The account

Status: `built` (new here, with tests) or `existed` (NuoCAD, or one of the two other branches, did it already; the test named shows it for
exactly this task). `tests/shared-operations.test.ts` checks that each id stands here once and that what a row names is there.

| Id | Status | How an agent does it | Shown by | Limits, and what differs from upstream |
|---|---|---|---|---|
| `body.rename` | built | `body.rename` | `tests/mcp-agent-recipes.test.ts` |  |
| `browser.isolate` | existed | `screenshot {isolate: [...]}` | `tests/mcp-agent-looks.test.ts` | Per picture: nothing in the design or the person's view changes |
| `browser.opacity` | existed | `screenshot {opacity: {...}}` | `tests/screenshot-shown.test.ts` | Per picture |
| `browser.show_all` | built | `screenshot {show_all: true}` | `tests/mcp-agent-looks.test.ts` | Per picture |
| `browser.toggle_planes` | built | `screenshot {reference: {planes: true}}` | `tests/mcp-agent-looks.test.ts` | Says what is drawn instead of flipping it |
| `browser.toggle_reference` | built | `screenshot {reference: {...}}` by kind: planes, axes, points, sketches | `tests/mcp-agent-looks.test.ts` | Says what is drawn instead of flipping it |
| `browser.visibility` | existed | `screenshot {hide: [...]}` | `tests/screenshot-shown.test.ts` | Per picture |
| `component.finish_edit` | existed | `component.edit_in_place {component, expected_definition, steps}` edits, updates and saves in one call; or the design opened on its own (`doc.open`), `file.save` there and `component.update_links` here | `tests/mcp-agent-components.test.ts`, session `tests/sessions/parts-sketches-and-files.calls.json`, `tests/mcp-other-designs.test.ts` | No tab to go back from: each call says which design it works on |
| `component.move_sketches` | built | `component.move_features {features: [sketches], component, keep_coordinates: true}` | `tests/mcp-agent-components.test.ts`, session `tests/sessions/parts-sketches-and-files.calls.json` | A sketch on a face stays on it, as upstream. What was built from a sketch before it moved stays where it is; upstream rebuilds it at the sketch's new place |
| `component.move_sketches.to_parts` | built | `component.move_features {to_parts: true, features?}`: `sketches` says what went where, `stayed` what did not and why | `tests/mcp-agent-components.test.ts`, session `tests/sessions/parts-sketches-and-files.calls.json` | A part that is linked to a file is left alone, named in `stayed` |
| `component.revert_position` | built | `component.capture_position {name}` before parts are moved, `component.apply_position {name, occurrences?}` to put them back | `tests/mcp-agent-components.test.ts`, session `tests/sessions/parts-sketches-and-files.calls.json` | A move lands in the history at once: nothing is pending between two captures, so a pose has to be kept first, or `edit.undo` takes the moves back. Joints go back with their parts; a part alone is refused where that opens a joint |
| `component.save_part` | built | `component.extract {component}`: the file is named after the component and lies beside the design; `folder` or `path` say otherwise | `tests/mcp-agent-components.test.ts`, session `tests/sessions/parts-sketches-and-files.calls.json` | One file format, so no ending of its own for parts |
| `component.split_all` | built | `component.extract {components: "all", folder?, overwrite?}`: `parts` and `kept`, all files written or none | `tests/mcp-agent-components.test.ts`, session `tests/sessions/parts-sketches-and-files.calls.json` | No other ending for the assembly, so no file to save it as is suggested |
| `engine.commands` | existed | `list_commands` | `tests/mcp.test.ts` |  |
| `engine.describe` | existed | `describe_command` | `tests/mcp-agent-recipes.test.ts` |  |
| `engine.script_types` | built | `describe_command {commands: ["solid.*"], as: "typescript"}`: declarations a compiler checks a script against | `tests/mcp-agent-recipes.test.ts` |  |
| `file.export` | built | `file.save_mesh` (STL, 3MF, OBJ, GLB), `file.export_step`, `sketch.export_dxf` and `file.export_face_dxf`; the `file` tool goes by the path's ending | `tests/mcp-agent-exports.test.ts` | No USD, 3DM, URDF, MJCF, SDF, SCAD or tagged 3MF. OBJ has no colours |
| `file.export_3mf` | built | `file.save_mesh {format: "3mf", objects: "component", lay_on}`: the bodies of a component as one object of several parts | `tests/mcp-agent-exports.test.ts` | Objects laid on the bed keep their place over it instead of moving to the origin |
| `file.export_stl` | built | `file.save_mesh {format: "stl"}`, by the `file` tool as a file or by `read` as text; `ascii`, `solids: "face"` for a patch per face, `lay_on` for a face on the printer's bed | `tests/mcp-agent-exports.test.ts` | Bodies are named in `bodies`: there is no "what is visible", as nothing here is hidden in a design |
| `inspect.colored_components` | built | `read inspect.colored_components`; coloured with `screenshot {analysis}` | `tests/mcp-agent-looks.test.ts` |  |
| `inspect.control_net` | built | `read inspect.control_net`: poles, weights and degrees; drawn with `screenshot {analysis}` | `tests/mcp-agent-looks.test.ts` |  |
| `inspect.curvature_comb` | built | `read inspect.curvature_comb`: teeth with the curvature at each place; drawn with `screenshot {analysis}` | `tests/mcp-agent-looks.test.ts` | A measure at samples, which it says |
| `inspect.overhang` | built | `read inspect.overhang {direction, angle}`: area and regions per face; coloured with `screenshot {analysis}` | `tests/mcp-agent-looks.test.ts` | The lying area of a curved face is measured on its mesh |
| `inspect.surface_types` | built | `read inspect.surface_types`; coloured with `screenshot {analysis}` | `tests/mcp-agent-looks.test.ts` |  |
| `sketch.auto_project` | existed | `sketch.create {plane: {face}, project_edges: true}`; `sketch.project {refs: [{face}], outline: true}` in a sketch that is open | `tests/mcp-agent-sketch-copy.test.ts` | Asked for with each sketch: no preference that is on or off |
| `sketch.blend_curve3d` | built | `sketch.blend_curve {a, b, continuity}` with ends of 3D curves, g1 to g4 | `tests/mcp-agent-curves3d.test.ts` | It always follows its two curves. A model edge off the sketch plane comes in by `sketch.intersection_curve` of its two faces, not by `sketch.include_3d` |
| `sketch.centerline` | built | `sketch.line_type {curves, type: "centerline"}` | `tests/mcp-agent-constructions.test.ts` | A dimension to it is no diameter by itself: write `d / 2`. Drawn dashed like construction, without the long dash |
| `sketch.circle.three_tangent` | built | `sketch.circle.tangent {curves: [a, b, c], solution \| near}`; several circles that fit are listed in the refusal | `tests/mcp-agent-constructions.test.ts` |  |
| `sketch.circle.two_tangent` | built | `sketch.circle.tangent {curves: [a, b], radius, solution \| near}` | `tests/mcp-agent-constructions.test.ts` | `radius` takes a number; an expression goes on a `sketch.dimension` of the circle |
| `sketch.constraint.horizontal` | existed | `sketch.constraint.horizontal_vertical {line \| points, mode: "horizontal"}` | `tests/mcp-agent-sketch-copy.test.ts` |  |
| `sketch.constraint.vertical` | existed | `sketch.constraint.horizontal_vertical {line \| points, mode: "vertical"}` | `tests/mcp-agent-sketch-copy.test.ts` |  |
| `sketch.construction_line.angle` | existed | `sketch.construction_line {mode: "angle", angle, at}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.construction_line.bisector` | existed | `sketch.construction_line {mode: "bisector", curve, curve2, near}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.construction_line.horizontal` | existed | `sketch.construction_line {mode: "horizontal", at \| offset}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.construction_line.parallel` | existed | `sketch.construction_line {mode: "parallel", curve, at \| offset}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.construction_line.perpendicular` | existed | `sketch.construction_line {mode: "perpendicular", curve, at}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.construction_line.tangent_at` | existed | `sketch.construction_line {mode: "tangent_at", curve, at}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.construction_line.tangent_external` | existed | `sketch.construction_line {mode: "tangent_external", curve, at, solution}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.construction_line.tangent_two` | existed | `sketch.construction_line {mode: "tangent_two", curve, curve2, solution}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.construction_line.vertical` | existed | `sketch.construction_line {mode: "vertical", at \| offset}`; `infinite: true` (new) runs it on without end | `tests/mcp-agent-constructions.test.ts` | Without `length` and `infinite` it ends at the drawing's size |
| `sketch.copy` | built | `read sketch.copy {entities, sketch}` hands the curves out as data, with what holds them among themselves | `tests/mcp-agent-sketch-copy.test.ts` | No clipboard. What ties them to curves that stay is named in `left_behind` |
| `sketch.crosshairs` | built | `sketch.construction_line {mode: "horizontal", at: "origin", infinite: true}` and `"vertical"`, then `sketch.constraint.fix` | `tests/mcp-agent-constructions.test.ts` | Three calls in one `batch` |
| `sketch.cut` | built | `sketch.paste {entities, from, cut: true}`: one change, one undo | `tests/mcp-agent-sketch-copy.test.ts` | As for `sketch.paste` |
| `sketch.edit_text` | built | `timeline.edit {edits: [{feature, set: {text, height, …}}]}` on the step of `sketch.text`, which `sketch.references` names; several texts in one call | `tests/mcp-agent-text.test.ts` | Written in Liberation Sans alone, without `font`, `bold`, a path to follow or a colour. Scripts that join letters or run from the right are refused. Agents only: no tool in the app yet |
| `sketch.equation_curve.edit` | existed | `timeline.edit {edits: [{feature, set \| definition}]}` on the curve's step | `tests/mcp-agent-sketch-copy.test.ts` |  |
| `sketch.finish_auto_constrain` | existed | `batch` of `sketch.auto_constrain` and `sketch.finish`: one undo | `tests/mcp-agent-sketch-copy.test.ts` |  |
| `sketch.group.close` | existed | `sketch.group.open {group, edits}`: the edits come with the call, which closes the group on its new shape | `tests/mcp-agent-constructions.test.ts`, `tests/sketch-group-open.test.ts` | The command came with the 32, for `sketch.group.open`. No group stays open between two steps |
| `sketch.group.properties` | built | `sketch.group.edit {group, name, scale, add, remove, show_constraints}` | `tests/mcp-agent-constructions.test.ts` |  |
| `sketch.infinite` | built | `sketch.line_type {curves, type: "infinite"}`; `type: "normal"` ends it again | `tests/mcp-agent-constructions.test.ts` | Its two points still count as free along it until they are held |
| `sketch.move3d` | built | `sketch.move_points {moves: [{point: "w1.end", to: [x, y, z]}]}` for 3D curves; `sketch.move {entities, z}` lifts a point off the plane | `tests/mcp-agent-curves3d.test.ts` |  |
| `sketch.move_point` | existed | `sketch.move_points {moves: [{point \| near, to \| by}]}`; it says where each point ended | `tests/mcp-agent-sketch-copy.test.ts` |  |
| `sketch.offset.break` | built | `sketch.offset.break {curve}` | `tests/mcp-agent-constructions.test.ts` |  |
| `sketch.paste` | built | `sketch.paste {entities, from, translate \| at}`, or `{fragment, values}` from `sketch.copy`, also of another design | `tests/mcp-agent-sketch-copy.test.ts` | Offsets, pattern copies and fixed places arrive as plain curves. Upstream's step aside at each further paste is left out: `translate` says where |
| `sketch.rectangle.edge_center` | built | `sketch.rectangle.edge_center {anchor, corner, line \| direction}` | `tests/mcp-agent-constructions.test.ts` |  |
| `sketch.resume_link` | existed | `retract` the step that froze the link, or `amend` it; `sketch.references` names it in `frozen_by` (new) | `tests/mcp-agent-constructions.test.ts` |  |
| `sketch.scale` | existed | `sketch.transform {entities, factor, center}`; dimensions and their formulas are scaled along | `tests/mcp-agent-sketch-copy.test.ts` |  |
| `sketch.slot.arc_center` | built | `sketch.slot.arc {center, start, end \| sweep, width}` | `tests/mcp-agent-constructions.test.ts` | `width` takes a number; an expression goes on a `sketch.dimension` |
| `sketch.slot.arc_three_point` | built | `sketch.slot.arc {start, through, end, width}` | `tests/mcp-agent-constructions.test.ts` | `width` as above |
| `sketch.spline.control_point_5` | built | `sketch.spline.control_point {points, degree: 5, control_polygon}` | `tests/mcp-agent-constructions.test.ts` | Not closed. Fewer than six points take the highest degree they allow |
| `sketch.spline.control_polygon` | built | `sketch.spline.edit {curve, control_polygon: true}` | `tests/mcp-agent-constructions.test.ts` |  |
| `sketch.spline.insert_point` | built | `sketch.spline.edit {curve, insert: [{at, end}]}`, on the curve or past an end | `tests/mcp-agent-constructions.test.ts` | Of splines through points: a control point spline takes no further point. With tangent handles the points beside the new one keep their direction and strength, where upstream keeps the handles' places |
| `sketch.spline.remove_point` | built | `sketch.spline.edit {curve, remove: [point]}` | `tests/mcp-agent-constructions.test.ts` |  |
| `sketch.spline.reset_handles` | existed | `sketch.spline.handles {curve, remove: true}` | `tests/mcp-agent-constructions.test.ts`, `tests/sketch-spline-handles.test.ts` | The command came with the 32, for `sketch.spline.handles` |
| `solid.convert_blend` | built | `solid.convert_blend {features, to}`, several as one change | `tests/mcp-agent-solids.test.ts` | A chamfer of two distances is refused: NuoCAD's fillet has one radius |
| `solid.press_pull` | built | by what is pulled: a flat face `solid.offset_face {sides: "straight"}`, a round one `solid.offset_face`, an edge `solid.fillet`, a round's own face `timeline.edit` of the fillet its role names | `tests/mcp-agent-solids.test.ts` | The choice is the agent's: no command guesses it from what was picked |
| `solid.vertex_chamfer` | built | `solid.vertex_chamfer {vertices, distance, distance2, distance3}`, corners by reference | `tests/vertex-chamfer.test.ts` | A corner of three straight edges; upstream keeps the picked points, here the corners follow edits |
| `solid.wedge` | built | `solid.wedge {length, width, height, top_x_min, top_x_max, top_z_min, top_z_max, corner, operation}` | `tests/primitives.test.ts`, `tests/mcp-agent-solids.test.ts` | `new_component`, `participants` and `keep_removed` are refused, as for the other basic solids |
| `surface.loft.handles` | existed | `read solid.loft.handles {feature}` of a surface loft, `through` for the line through a place | `tests/mcp-agent-solids.test.ts`, `tests/loft-handles.test.ts` | No stored connectors and no end angles, which NuoCAD's loft does not take; sections are sketches in planes |
| `timeline.add` | built | `timeline.paste {recipe}` with the steps to add | `tests/mcp-agent-recipes.test.ts` | The limits of `timeline.paste` |
| `timeline.copy` | built | `read timeline.export_script {features}`: the recipe is the copy, there is no clipboard | `tests/mcp-agent-recipes.test.ts` | Components and joints are left out and named |
| `timeline.edit` | built | `timeline.edit {edits: [{feature, set}]}` | `tests/mcp-agent-recipes.test.ts` |  |
| `timeline.export_script` | built | `read timeline.export_script`: the features as a recipe, as data | `tests/mcp-agent-recipes.test.ts` | Components and joints are left out and named |
| `timeline.inspect` | built | `read timeline.inspect`: a feature's values, expressions, what it uses and what uses it | `tests/mcp-agent-recipes.test.ts` |  |
| `timeline.move_many` | existed | `timeline.reorder_many`; into a group with `timeline.move_to_group` | `tests/mcp-agent-recipes.test.ts` |  |
| `timeline.paste` | built | `timeline.paste {recipe}` or `{features}`, with `translate`, `uses`, `before`, `after`, `component` | `tests/mcp-agent-recipes.test.ts` | `translate` takes sketches, basic solids, holes and what follows them along; a revolve, a mirror and others with an axis or plane of their own, a sketch with 3D curves or tied to the design's origin, and what takes its shape from something not copied are refused with it |
| `timeline.redefine` | built | `timeline.edit {edits: [{feature, definition}]}`: a whole new definition under the same id | `tests/mcp-agent-recipes.test.ts` | The same command with other values. Another command in its place is a delete and a new feature |
| `timeline.rename` | built | `timeline.rename {names}` | `tests/mcp-agent-recipes.test.ts` |  |
| `timeline.reorder` | existed | `timeline.reorder_many {features, before}` | `tests/mcp-agent-recipes.test.ts` |  |
| `timeline.roll_to_end` | built | `timeline.roll_to_end` moves the history marker that the app and every agent share to the end | `tests/history-marker.test.ts` | The marker is not saved: a file opens complete |
| `timeline.roll_to_start` | built | `timeline.roll_to_start`; `read timeline.roll_to {position: 0}` looks without moving the marker | `tests/history-marker.test.ts` | The marker is not saved |
| `timeline.rollback` | built | `timeline.rollback {position}` or `{feature}`: features made then go in there; `read timeline.roll_to {position, read}` looks at the design there without moving the marker | `tests/history-marker.test.ts` | The marker is not saved. A feature goes in at the marker also where a `batch` with `timeline.reorder_many` would put it |
| `view.back` | built | `read view.navigate {steps: [{view: "back"}]}`, and `screenshot {view: "back"}` for the picture alone | `tests/mcp-agent-looks.test.ts` |  |
| `view.bottom` | built | `read view.navigate {steps: [{view: "bottom"}]}`, and `screenshot {view: "bottom"}` for the picture alone | `tests/mcp-agent-looks.test.ts` |  |
| `view.front` | built | `read view.navigate {steps: [{view: "front"}]}`, and `screenshot {view: "front"}` for the picture alone | `tests/mcp-agent-looks.test.ts` |  |
| `view.isolate_others` | built | `screenshot {isolate, rest: "transparent"}`, or `"wireframe"` for their edges alone; without `rest` the others are left out | `tests/mcp-agent-looks.test.ts` |  |
| `view.isometric` | built | `read view.navigate {steps: [{view: "isometric"}]}`, and `screenshot {view: "iso"}` for the picture alone | `tests/mcp-agent-looks.test.ts` |  |
| `view.left` | built | `read view.navigate {steps: [{view: "left"}]}`, and `screenshot {view: "left"}` for the picture alone | `tests/mcp-agent-looks.test.ts` |  |
| `view.level` | built | `view.navigate {steps: [{level: true}]}` | `tests/mcp-agent-looks.test.ts` | Looking straight up or down has no level: it says so and keeps the camera |
| `view.list` | existed | `read view.list` | `tests/agent-views.test.ts` |  |
| `view.navigate` | built | `view.navigate`: orbit, pan, zoom, turn and fit as steps from a camera given or a standard view; its answer is a camera that `screenshot`, `view.apply` and `view.save` take | `tests/mcp-agent-looks.test.ts` | The person's view moves only through `view.apply` |
| `view.perspective` | built | `view.navigate {steps: [{fov: 35}]}`; `fov: 0` is parallel | `tests/mcp-agent-looks.test.ts` |  |
| `view.right` | built | `read view.navigate {steps: [{view: "right"}]}`, and `screenshot {view: "right"}` for the picture alone | `tests/mcp-agent-looks.test.ts` |  |
| `view.top` | built | `read view.navigate {steps: [{view: "top"}]}`, and `screenshot {view: "top"}` for the picture alone | `tests/mcp-agent-looks.test.ts` |  |
| `view.visual_style` | built | `screenshot {style}`: upstream's six by name | `tests/mcp-agent-looks.test.ts` | A picture's own setting: the style of the person's view (the app has four of the six) stays as it is |
| `view.wireframe` | built | `screenshot {style: "wireframe"}` | `tests/mcp-agent-looks.test.ts` | A picture's own setting, like every style |
