# Plan: selection tools

Written 2026-12-27, solidcraft pin `0b976da3bc2406ccde5b057f049805e1a13a8ab6`. Status: **built 2026-12-27**, but for the
parts under "Left".

What the owner asked for, in this order: box selection in a sketch and on the model, with upstream's lasso; Select
Other, the list of everything under the pointer; the selection filter; and selection by rule. A person and an agent
reach the same selection. Named selections and rename (F2) are out of scope.

Upstream: `crates/engine/src/cmd/edit.rs` (the `select.*` commands), `crates/ui-egui/src/viewport.rs` (the marquee, what
a click picks), `select_other.rs`, `selection_mode.rs`, `modules/selection_filter.rs` and `context_menu.rs`.

## What it does

**One way to pick.** Clicks, boxes, Select Other and rules all fill the active input of an open dialog through
`src/ui/viewport/take.ts`. With no dialog open they change the selection.

**Box selection** (`src/view/boxSel.ts` the shapes, `src/ui/viewport/boxSelect.ts`). A drag with the left button from a
place where nothing is grabbed draws a rectangle:

- to the right it is a **window** and takes what lies wholly inside; to the left it is a **crossing** box and takes what
  it touches too, as upstream tells them apart. The window has a solid outline, the crossing box a dashed one;
- the **lasso**, switched on in the selection menu, follows the pointer and takes what lies wholly inside,
  whichever way it is drawn, as upstream's;
- in an open sketch it takes curves, points, dimensions and constraints as far as the filters let them; on the model
  whole bodies and the regions of shown sketches, whatever the mode, as upstream; with a dialog open, what its active
  input takes, ignoring the filters as a click does. The box skips a region if it reaches only parts a body hides.
- Shift or Ctrl/Cmd at the release adds. Esc drops the box.

Existing drags still move sketch geometry, dimension text, arrows and handles, draw with a tool, orbit the model or
place an image in a dialog.

**Finished sketches and placements** (`src/ui/viewport/shownPick.ts`, `src/view/places.ts`, `src/ui/picked.ts`). The
selection holds the regions, curves and points of finished sketches the view shows, and one placement of a component:

- a click takes a sketch point, then a curve, before a body's corners and edges, unless the face in front hides them; a
  region is picked among the faces, the smallest under the pointer. While a sketch is open, another sketch's curves and
  points can be picked, its regions cannot;
- Extrude, Emboss, Engrave, Pipe, Sweep, Rib, Web and Coil start with selected regions or curves. Right-click for
  Extrude and the sketch's own commands. Delete explains that the items go with their sketch.
- Parts picks the innermost placement a body belongs to. Components picks the outermost. You can also pick a placement
  from its browser row or Select Other's component rows. Only its bodies light up. Appearance, material, mass and
  exports use those bodies. Move takes one placement alone. To mirror a placement, use its right-click menu.
  Mirror and Pattern in the toolbar refuse placements. Delete Component refuses a placement if other copies would
  also go. If the parent itself appears several times, Delete and **Move to** report that the placement was removed
  from every copy of the parent.

**Select Other** (`src/ui/viewport/selectOther.ts`). Hold the left button still for half a second or right-click ›
Select Other… to see what lies under the pointer. The open sketch's points and curves come first, then other sketches'
points and curves, then bodies nearest first, each with its corners, edges and faces. Sketch regions follow the bodies.
By default the list reaches hidden bodies, sketches and construction geometry and the far side of a solid. Turn this off
in Preferences › Sketch › Select Other reaches hidden geometry.

For one component the list is plain. Across components, rows fold by component, body and sketch (`otherTree.ts`).
If several kinds appear in a grouped list, chips at the top show one kind at a time. Hover a row to highlight its item,
click to pick it. Repeated clicks on the same spot cycle through visible items. A double click does not.

**Section Analysis** (`src/view/section.ts`). Clicks, boxes, Select Other and `view.pick` with `through` skip the parts
of bodies the section cuts away. A flat cut face picks its body and hides faces behind it. Its right-click menu puts
Select Other… above the section commands. With `through`, only cut faces of bodies the picture shows hide other faces.

**The selection mode and the filters** (`src/ui/viewport/selectMode.ts`). Open the selection menu in the navigation bar
or the SELECT panel. A click picks faces and edges by default. Switch to bodies, features, parts, components or only
sketch geometry. Every mode except Sketch geometry also picks origin planes and construction geometry. The solid filters
are Faces, Edges, Vertices and **Planes, axes and points**. Sketch filters are Geometry and profiles, Curves, Points,
Dimensions and Constraints. An open dialog decides what its input takes. The mode (`pick_mode`) is kept between visits.
The filters and the lasso last as long as the page.

**Show dimensions on click** (`src/ui/viewport/featureDims.ts`, `FeatureDimsOverlay.tsx`) is off by default. Turn it
on in the selection menu. Click a face or a feature's row to see the feature's values and its sketch dimensions over
the model. An edge shows the later of its two faces' features. A finished sketch or its row shows its dimensions.
With the setting off, choose Edit Dimensions in the menu of a face, feature, sketch, sketch curve or region.

Drag the arrowhead of an extrude's Distance or Distance 2 in whole millimetres, or hold Ctrl/Cmd or Alt for finer
steps. Other values appear where you clicked (a hole shows only its depth). Click a value to enter a number, a unit
or an expression. Each change amends the step that holds the value in one undo step. For a dimension no step holds
(a fillet radius, a rounded rectangle's radius or an AutoConstrain dimension), `sketch.toggle_driven` takes the
finished sketch by name, opens it, sets the value and finishes it in one step.

Click elsewhere, press Esc, open a dialog or sketch, or start a tool to hide the dimensions. In an assembly only the
active component's dimensions show. The header of `featureDims.ts` lists the differences from upstream.

**Selection by rule** (`src/view/selectRules.ts`, `src/ui/select.ts`). The rules work from the selection and the facts
`inspect.edges` reads from the kernel. Command search offers `select.all`, `select.clear`, `select.invert`,
`select.boundary`, `select.edge_loop`, `select.parallel_edges`, `select.sharp_edges` and `select.same_look`.
The right-click menu offers the rules that apply. An agent can also name items directly with `select.set`.

## Agents

| A person | An agent |
|---|---|
| a click, Select All, a rule | `view` with `select.*`: on the user's selection in the app, or on one the design's agents share when no app is open |
| the mode | `view` with `select.mode`, or `select.filter`, upstream's three-word form of it |
| the filters that leave kinds out, and the lasso | no command yet ("Left") |
| Show dimensions on click | `view` with `select.dimensions_on_click`; the values themselves `get_state` reads and an `amend` changes |
| Edit Dimensions | no command: it only shows the values to a person, and an agent changes them by the `amend` or `sketch.toggle_driven` with `sketch` |
| a region, a curve or point of a finished sketch, a placement | `view` with `select.set`: `{type: "profile", sketch, index}`, `{sketch, curve \| point}`, `{type: "occurrence", path}`, as `selection.get` lists them |
| construction planes, axes and points | `select.set` with the item's type and step id or name |
| Select Other | `ui.click` with `hold: true` opens it. For bodies and their parts use `view.pick` with `through: true` |
| dragging a box | `ui.drag` from an empty spot; an agent that wants the result rather than the gesture uses a rule |

`selection.get` lists the selection followed by any other picks the open dialog holds. The `under` list for each pixel
or ray in `view.pick` contains items `select.set` accepts. NuoCAD's `inspect.edges` read shows how a body's edges and
faces hang together.

## Decisions

1. **The `view` tool handles `select.*`.** Selection changes stay out of the design log. This ends the exception
   `2026-12-18-agent-views.md` made for `select.set`.
2. **A refused rule changes nothing**, and says why in upstream's words.
3. **With a dialog open, `select.set` fills the active input** as a click would. Cancel restores the original selection.

## Left

- Select Other does not open while a constraint tool or Dimension is active in a sketch. Upstream lists the picks the
  tool accepts (`tool_picks` in `select_other.rs`).
- `view.pick` names only bodies and their faces, edges and corners. For sketch regions, curves and points, placements
  or construction geometry, use `select.set`.
- A reference (driven) dimension of a finished sketch shows its value only: its sketch must be opened to make it drive.
- Named selections (`named_selection.save` and its kin) and rename (F2) are separate work.
- The filters that leave kinds out and the lasso have no agent command: upstream has none for them, and they change only
  what a person's click or drag takes, while an agent names what it selects (`select.set`, a rule).
- The rules look at whole bodies: they select edges and faces a section view cuts away too.
