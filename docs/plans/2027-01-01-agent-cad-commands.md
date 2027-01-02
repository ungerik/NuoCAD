# Commands for agents that design mechanical parts

The owner asked on 2027-01-01 for 78 of upstream's commands that an agent needs to design a part without a picture: what the
design holds, trial edits, geometry as numbers, the missing sketch and solid commands, and components across files. This file
is the account of them: the last table names each id once, with where it stands. The ledger
(`docs/solidcraft-port-ledger.json`) stays the source of truth for what was ported from where.

Ported at the ledger's pin, solidcraft `ca999a7d371d45aae4e5380d6d927442a1d949fd`. Upstream's `ROADMAP.md` and
`docs/roadmap-detail.md` are the same at that commit and at upstream's newest on 2027-01-01, so the pin stays.

## Rules for all of them

- A read answers through `read` from a definition in `src/ops/commands/` and changes nothing. A change is a step or an entry
  of the log, so undo, amend and replay treat it as any other.
- Faces and edges are named `{step, role}`, where upstream takes a point picked in the view.
- NuoCAD's log has no edit in place: leaving features out, moving them and the design's unit are ops of their own, which the
  fold applies (`isFoldOp` in `src/log/document.ts`) and an undo takes back. They are no steps: nothing builds on them.
- A new step command is a registry definition with `runs: "step"` (`src/ops/registry.ts`): its schema checks the call, the
  log and an amend, and its numbers take expressions.
- An inspection that samples says so in its answer: how many places it looked at, what it left out, and that a pass holds for
  those places alone.
- Where a file comes from (`file.verify_export`) and whether its geometry is right are two questions. The command answers the
  first and says that it does not answer the second.

## Order

1. Document state, trial edits and rebuilds.
2. Geometry queries and inspections.
3. Sketch geometry, links, groups and tolerances.
4. Solids: first what the kernel builds already, then its new operations (built together, as each build needs Docker).
5. Components, placements and files.

## The account

Status: `todo`, `built` (new, with tests), `existed` (NuoCAD did it already; a test shows it), `blocked` (with the reason).

| Id | Status | Where, and what differs from upstream |
|---|---|---|
| `document.inspect` | built | `read document.inspect`. No marker, folders, joints or drawings, and a body's visibility stays with the view. |
| `document.revision` | built | `read document.revision`. The number starts anew with each design, so the answer names the design too. |
| `document.units` | built | Sets the unit lengths are shown in (`document.inspect`, `sketch.export_dxf`). Every number of a call stays in mm, and so does a bare number in an expression: no size can change. |
| `edit.checkpoint` | built | Held by the session: 16 of the user's, 16 internal ones, 64 held ones. |
| `edit.restore_checkpoint` | built | Going back adds an entry to the log, so `edit.redo` brings back what came after, also where other changes were undone before the checkpoint. |
| `timeline.compute_all` | built | A read: builds the design from nothing beside the one shown and says whether every step and body came out the same. |
| `timeline.dependents` | built | `read timeline.dependents`. |
| `timeline.reorder_many` | built | An op that the fold applies: a later step order, one undo. Refused when a feature would break or come before what it uses, unless `allow_errors`. |
| `timeline.suppress` | built | An op that the fold applies. The app's timeline keeps the feature, dimmed, with Suppress and Unsuppress in its menu. |
| `model.body_features` | built | `read model.body_features`: the steps behind a body, in order. |
| `model.edges` | built | `read model.edges`: curve, sizes and ends of each edge, with the reference `{step, role}` a command takes. |
| `model.faces` | built | `read model.faces`: surface, sizes, area and maker of each face, with the reference a command takes. |
| `model.mesh` | built | `read model.mesh`: triangles at a tolerance, bounded in size. |
| `model.select` | built | `read model.select`: faces and edges by what they are and where they lie. It answers references and leaves the user's selection alone. |
| `model.threads` | built | `read model.threads`: every thread with its size, class and hand, where it stands. |
| `inspect.classify_points` | built | `read inspect.classify_points`: inside, outside or on, with the face and its normal. |
| `inspect.continuity` | built | `read inspect.continuity`: gap, angle and jumps of the bend along each edge, G0 to G4. A sampled measure, which the answer says. `add` and `clear` are about upstream's view and left out. |
| `inspect.face_kernel_info` | built | `read inspect.face_kernel_info`: the surface the kernel stores, its spline net, range, borders and maker. No build times, as NuoCAD keeps none per feature. |
| `inspect.free_occurrences` | built | `read inspect.free_occurrences`: the occurrences not grounded, their nearest neighbour, and mirrored ones apart. Counts joints for `dof` and lists them; NuoCAD has no standard parts, so no fastener is told apart. |
| `inspect.hole_stacks` | built | `read inspect.hole_stacks`: the holes of several parts that line up for one bolt. |
| `inspect.holes` | built | `read inspect.holes`: each hole's whole profile, thread, fit and source, cut ones too, grouped by size. |
| `inspect.minimum_radius` | built | `read inspect.minimum_radius`: of sketch curves, edges and faces, and how curves join. Without targets it reads every face, not the view's selection. |
| `inspect.sweep_clearance` | built | `read inspect.sweep_clearance`: along a direction. `joint` is refused (slides along a direction; `occurrence.drag` moves a part by its joints). A sampled measure, which the answer says. |
| `inspect.thickness` | built | `read inspect.thickness`: by ray or ball, at places spread over the exact faces. A sampled measure: the answer says so, and says when a place was not measured. `focus` and `clear` are about upstream's view and left out. |
| `inspect.tolerance_stack` | built | `read inspect.tolerance_stack`: worst case, root sum square and a seeded simulation. No `drawing_dimension`, as NuoCAD has no drawings. |
| `sketch.blend_curve` | built | `sketch.blend_curve`: a curve between two ends, tangent to both (g1) or sharing derivatives up to the fourth (g4). |
| `sketch.chain` | built | `sketch.chain`: the curves that run on from one, by shared ends and Coincidents. |
| `sketch.conic` | built | `sketch.conic`: part of an ellipse, a parabola or a hyperbola between two points and toward an apex. |
| `sketch.constraint.along_axis` | built | `sketch.constraint.along_axis`: 3D lines held parallel to x, y or z. |
| `sketch.constraint.on_plane` | built | `sketch.constraint.on_plane`: 3D points held on an origin plane, a construction plane or a flat face, which they follow. |
| `sketch.construction_line` | built | `sketch.construction_line`: a line through a point at an angle, parallel, tangent to one or two circles, or halving the angle of two lines. Says how many solutions there are. |
| `sketch.detach_point` | built | `sketch.detach_point`: a curve gets an end of its own where several share one, moved along it or by an offset. |
| `sketch.dimension_tolerance` | built | `sketch.dimension_tolerance`: deviations or an ISO fit, reference or exact, and a count on a dimension, shown with it. Changes no size. |
| `sketch.equation_curve` | built | `sketch.equation_curve`: a curve from formulas x(t), y(t), z(t) or y = f(x), which follow the design's parameters. Says how far it is from them. |
| `sketch.freeze_link` | built | `sketch.freeze_link`: linked geometry stays as it is when its source changes or goes. |
| `sketch.group.make` | built | `sketch.group.make`: curves that keep their shape and move, turn and, where asked, grow as one. |
| `sketch.group.ungroup` | built | `sketch.group.ungroup`: plain curves again. The constraints the group held drive again where they hold, at the group's size. |
| `sketch.helix` | built | `sketch.helix`: a 3D curve wound on a cylinder or a cone by turns, by pitch or by both, which follows the face; at most 1,000 turns (upstream takes 10,000). |
| `sketch.intersection_curve` | built | `sketch.intersection_curve`: the 3D curves in which two bodies, faces or sketch curves cross, which follow both. |
| `sketch.loose_ends` | built | `sketch.loose_ends`: the ends that meet nothing, and the ones that only lie on another curve with nothing to hold them there. |
| `sketch.merge_lines` | built | `sketch.merge_lines`: lines that run on in a straight line made one. Dimensions and features that named one of them name the line that stays. |
| `sketch.move_points` | built | `sketch.move_points`: several points moved in one change, each found by name or by where it is; says where each ended. |
| `sketch.point.divide` | built | `sketch.point.divide`: points that divide curves into parts of equal length and stay at their shares. |
| `sketch.project_to_surface` | built | `sketch.project_to_surface`: sketch curves laid onto faces as 3D curves, along a direction or squarely, also past the face's edge. |
| `sketch.references` | built | `sketch.references`: what each link of a sketch reads, and whether it is current, frozen or lost. |
| `sketch.remove_link` | built | `sketch.remove_link`: a link taken out with its geometry. Points something else stands on stay as ordinary points. |
| `sketch.repair_link` | built | `sketch.repair_link`: another source for a link whose source is gone. Its curves keep their ids, so dimensions and features on them go on. |
| `sketch.spline.fit_tolerance` | built | `sketch.spline.fit_tolerance`: a spline through as few of up to 10 000 points as keep it within a tolerance of all. Says the deviation. |
| `sketch.spline.reverse` | built | `sketch.spline.reverse`: the other end of a spline becomes its start. |
| `sketch.transform` | built | `sketch.transform`: scales, turns and moves curves in one step, also by another width than height (refused where driving dimensions, groups, patterns or offsets are on the curves), with the dimensions inside. |
| `sketch.unlink_curve_group` | built | `sketch.unlink_curve_group`: one curve taken out of a group of equal or parallel curves only. The others stay tied. |
| `sketch.update_references` | built | `sketch.update_references`: says which links changed or are lost, and with `reproject` reads frozen ones again. |
| `body.repair` | built | `body.repair`: a faulty or an open body checked, sewn and, when asked, its holes closed. The reply says what was found. |
| `face.delete` | built | `face.delete`: faces off a body and the gap closed, or left open as a surface body with `heal: false`. |
| `solid.align` | built | `solid.align`: bodies moved so that a face, edge, corner, plane, sketch point or frame of theirs meets another, found again at each rebuild. Sides by reference; joint origins are not ported. |
| `solid.boundary_fill` | built | `solid.boundary_fill`: a solid for each cell that bodies and planes close in, picked by a point inside it. |
| `solid.bounding_solid` | built | `solid.bounding_solid`: a box round bodies with margins, which follows them. Without upstream's `component`, the envelope of a component (`TODOS.md`). |
| `solid.cone` | built | `solid.cone` with its dialog: a cone or a frustum, as a new body or to join, cut or intersect with. Without `references`, as the cylinder. |
| `solid.offset_face` | built | `solid.offset_face`: faces along their normals, out or in; 0 leaves them. |
| `solid.pattern.path` | built | `solid.pattern.path`: bodies or features along a sketch's curves, 3D curves or a body's edges; by a spacing, over a length or spread evenly; turning with the path or not. No dialog yet. |
| `solid.replace_face` | built | `solid.replace_face`: flat faces onto a plane or onto another flat face's plane, which they follow. |
| `solid.scale` | built | `solid.scale`: bodies by a factor, by one for each axis, or to a size, about a point or a place on the model. |
| `solid.solid_sweep` | built | `solid.solid_sweep`: what a solid passes through along a path, slid, turned or screwed. Without a whole ring carried across its axis. |
| `solid.split_face` | built | `solid.split_face`: faces cut by a plane, a face's surface, a sketch's curves or 3D curves. The shape stays. |
| `solid.transform_face` | built | `solid.transform_face`: one face turned, then moved. |
| `browser.reparent` | built | `browser.reparent`: placements, features and bodies into a component in one change, each where it is in the world. Features only between components that stand in the same place. |
| `component.copies` | built | `component.copies`: the components that build the same bodies as a linked one. |
| `component.copy_bodies` | built | `component.copy_bodies`: copies of bodies in another component, where the bodies stand, each following its body. |
| `component.extract` | built | `component.extract`: a component's history into a design file of its own, and the component linked to it. The MCP server writes the file; what could not go along is refused or named in `notices`. |
| `component.insert_design` | built | `component.insert_design`: a design file as a component linked to it, built with the link's values for its parameters; its own components kept or not (`structure`). The MCP server takes a file path. |
| `component.link_mode` | built | `component.link_mode`: whether a linked design's own components are components here. `flexible` keeps the components and answers with a warning, as a linked design's joints stay in its file. |
| `component.replace_with_link` | built | `component.replace_with_link`: components with the same bodies replaced by placements of a linked one; what was built on them goes on. |
| `component.set_link_parameters` | built | `component.set_link_parameters`: the values a linked design is built with, numbers or expressions over this design's parameters, which the component follows. |
| `occurrence.align` | built | `occurrence.align`: placed components moved so that a face, edge, corner, plane or frame of one meets one of what stays. |
| `occurrence.bom_type` | built | `occurrence.bom_type`: how one placement counts in bills of materials. |
| `file.export_face_dxf` | built | `file.export_face_dxf`: a flat face's outline and holes as a DXF at 1:1, with arcs, ellipses and splines as themselves; written to a file through the MCP server's `file` tool. |
| `file.package` | built | `file.package`: a copy of the design as one file, with every linked design's history in it, or with the finished bodies only. Written to a file through the MCP server's `file` tool. |
| `file.verify_export` | built | `file.verify_export`, and `stamp: true` of `file.export_step`: whether a STEP file was made from the design as it is now, or at which revision it was. It checks where the file came from, not its shapes. |

## Notes as built

- **Suppression and component deletes.** `component.links` lists a suppressed link with `suppressed: true`. `component.extract` refuses
  a component with a suppressed feature and names it. `component.copy_bodies` and pasted copies (`component.paste_new`) leave suppressed
  features out and say so (`left_out`). `component.delete` counts suppressed features as if they were built: it keeps what one outside
  uses, what one inside cuts into a body outside, and any `solid.remove` made in a deleted component of a body outside it, built or
  suppressed. Where a deleted component had to do with what stays (something in the design is suppressed, was moved into or out of it,
  or was used up in it), `file.package` and `component.break_link` copy the whole history with the deleted component, so a copy always
  does what the original does; `file.package` says so in `notices`, and `keep_history: false` leaves every feature out. Else nothing of
  a deleted component is in the copy. A linked design that is also placed outside a deleted component keeps its link.
- **Breaking links and packaging.** In `component.break_link`, bodies the user moved, coloured, left out of the mass, used up or deleted
  stay so, and a design linked in the linked one keeps its one component. A suppressed link is broken with everything that was not built
  before staying suppressed; where a body would change all the same, the inner link keeps its bodies without their history and a notice
  says so (`tests/broken-links.test.ts`). `file.package` holds no folder path of a linked file, also not inside designs that stay
  linked files in the package, and drops folders from the text (`intent`) that says what a relink or insert was done for; over MCP
  a relink's `intent` names only the file (`src/mcp/links.ts`).
- **Curves from formulas under parameter changes.** When a parameter changes, `sketch.equation_curve` adds points between the recorded
  ones where the tolerance asks for it, and removes them again when nothing names them. To name such an added point by its place, amend
  the curve's step first.
- **Units, notices and surface bodies.** A component extracted to a file (`component.extract`) takes the design's unit
  (`document.units`) with it; in the open app, where no file is written to disk, the new design stays inside the open design as an asset
  and `notices` says so. Link replies (such as `component.update_links` and `component.replace_with_link`) report `material_changed` in
  `notices` when a body's material changed. Checks that take solid bodies only list surface bodies in `unchecked` (`inspect.holes`,
  `inspect.hole_stacks`) or as `skipped` / `incomplete` (`inspect.thickness`).
- **Redo after restoring a checkpoint.** `edit.redo` after `edit.restore_checkpoint` brings the trial back also where other changes were
  undone before the checkpoint.
