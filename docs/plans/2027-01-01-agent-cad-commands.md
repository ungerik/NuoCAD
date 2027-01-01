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
| `edit.restore_checkpoint` | built | Going back adds an entry to the log, so `edit.redo` brings back what came after. |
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
| `inspect.free_occurrences` | built | `read inspect.free_occurrences`: the occurrences not grounded, their nearest neighbour, and mirrored ones apart. NuoCAD has no joints and no standard parts, so dof is always 6 and no fastener is told apart. |
| `inspect.hole_stacks` | built | `read inspect.hole_stacks`: the holes of several parts that line up for one bolt. |
| `inspect.holes` | built | `read inspect.holes`: each hole's whole profile, thread, fit and source, cut ones too, grouped by size. |
| `inspect.minimum_radius` | built | `read inspect.minimum_radius`: of sketch curves, edges and faces, and how curves join. Without targets it reads every face, not the view's selection. |
| `inspect.sweep_clearance` | built | `read inspect.sweep_clearance`: along a direction. `joint` is refused, as NuoCAD has no joints. A sampled measure, which the answer says. |
| `inspect.thickness` | built | `read inspect.thickness`: by ray or ball, at places spread over the exact faces. A sampled measure: the answer says so, and says when a place was not measured. `focus` and `clear` are about upstream's view and left out. |
| `inspect.tolerance_stack` | built | `read inspect.tolerance_stack`: worst case, root sum square and a seeded simulation. No `drawing_dimension`, as NuoCAD has no drawings. |
| `sketch.blend_curve` | todo | |
| `sketch.chain` | todo | |
| `sketch.conic` | todo | |
| `sketch.constraint.along_axis` | todo | |
| `sketch.constraint.on_plane` | todo | |
| `sketch.construction_line` | todo | |
| `sketch.detach_point` | todo | |
| `sketch.dimension_tolerance` | todo | |
| `sketch.equation_curve` | todo | |
| `sketch.freeze_link` | todo | |
| `sketch.group.make` | todo | |
| `sketch.group.ungroup` | todo | |
| `sketch.helix` | todo | |
| `sketch.intersection_curve` | todo | |
| `sketch.loose_ends` | todo | |
| `sketch.merge_lines` | todo | |
| `sketch.move_points` | todo | |
| `sketch.point.divide` | todo | |
| `sketch.project_to_surface` | todo | |
| `sketch.references` | todo | |
| `sketch.remove_link` | todo | |
| `sketch.repair_link` | todo | |
| `sketch.spline.fit_tolerance` | todo | |
| `sketch.spline.reverse` | todo | |
| `sketch.transform` | todo | |
| `sketch.unlink_curve_group` | todo | |
| `sketch.update_references` | todo | |
| `body.repair` | todo | |
| `face.delete` | todo | |
| `solid.align` | todo | |
| `solid.boundary_fill` | todo | |
| `solid.bounding_solid` | todo | |
| `solid.cone` | todo | |
| `solid.offset_face` | todo | |
| `solid.pattern.path` | todo | |
| `solid.replace_face` | todo | |
| `solid.scale` | todo | |
| `solid.solid_sweep` | todo | |
| `solid.split_face` | todo | |
| `solid.transform_face` | todo | |
| `browser.reparent` | todo | |
| `component.copies` | todo | |
| `component.copy_bodies` | todo | |
| `component.extract` | todo | |
| `component.insert_design` | todo | |
| `component.link_mode` | todo | |
| `component.replace_with_link` | todo | |
| `component.set_link_parameters` | todo | |
| `occurrence.align` | todo | |
| `occurrence.bom_type` | todo | |
| `file.export_face_dxf` | todo | |
| `file.package` | todo | |
| `file.verify_export` | todo | |
