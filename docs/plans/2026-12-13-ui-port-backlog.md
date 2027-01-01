# UI port backlog: upstream UI commits triaged at 0d753a90 (2026-12-13)

The triage of the `0d753a90` pin move (CHANGELOG "pin moved to 0d753a90", porting guide §13.3 step 8): every upstream
commit under the ledger's `ui` paths from `ui.baseline` `2741cd9a` to `0d753a90` in one bucket. PORT changes UI NuoCAD
has; WAITS concerns a feature NuoCAD lacks; IRRELEVANT is merges, tests, refactors and changes NuoCAD already has.
Nothing here is ported yet; `ui.baseline` moved past these commits, so this file is the record. Each PORT line names
the NuoCAD file and the change in measurable terms; "(verify ...)" marks a line whose NuoCAD side was not confirmed.
Written by a read-only triage pass; check a line against the upstream diff before porting it.

**Since 2026-12-21:** decision 1 of [`2026-12-21-t3-ui-stack-and-themes.md`](2026-12-21-t3-ui-stack-and-themes.md)
moved the interface's styling, colours and typography to T3 Code's stack (Tailwind CSS v4, Base UI, the theme engine);
the layout, ribbon, icons and CAD colours still follow upstream. `src/ui/styles.css` became
`src/ui/styles/{index,shell,dialogs,viewport}.css`, written in the theme's colour tokens. So a PORT line that changes
styling takes upstream's behaviour and states (what changes on hover, press, focus, active or filled) and expresses its
colours in the theme tokens instead of upstream's colour mixes; a line on layout, behaviour or CAD colours ports as
written. The four lines that named `styles.css` (6178d1a45e, c50f5364c6, 5281734a22, 9e94d47d61) now name the split file and say what is left under the new stack.

## Counts

| Bucket | Commits |
|---|---|
| PORT | 267 |
| WAITS | 4,134 |
| IRRELEVANT | 5,489 |
| **Total** | **9,890** (= the 9,890 lines of `ui-commits.txt`) |

## How it was triaged

1. Merge commits (4,117): 4,108 bring in non-merge commits that are themselves in the list → IRRELEVANT (rule R1). The other 9 (their side commits do not touch the UI paths; the merge itself resolved UI conflicts) were read like any commit: 3 are WAITS, 6 IRRELEVANT (R15).
2. IRRELEVANT by subject prefix and by test-only file lists (rules R2, R3), then WAITS by subject keywords naming a feature NuoCAD lacks, and by file names (`drawing_*`, `dialogs_sheet*`, `render_workspace*`, `agent_chat/*`, `plugin*`, `panel_runtime/*`, `hole*`, ...) where the subject names no NuoCAD area. Subjects that start with a NuoCAD area (Sketch, Extrude, Fillet, Combine, Browser, Timeline, History, Viewport, Selection, Measure, Preferences, Navigation, Dialogs, ...) were not keyword-bucketed but read. A second keyword pass put subjects that start with a shell-redesign element (Ribbon, Toasts, Home, Panels, UI kit, Command search, Navigator, Status bar, ...) into the shell stages.
3. The remaining 2,104 commits were read (`git show --stat`, then the hunks of every PORT candidate) and checked against the NuoCAD file named; then a cross-check moved keyword false positives (for example "Sweep boxes" in a 3-Point Arc commit) and follow-ups of PORT commits that had been put in WAITS.

**What NuoCAD has, corrected from the brief:** only stage 1 of the shell redesign (tokens, icons, IBM Plex) is in (`docs/plans/2026-12-07-shell-redesign.md`; since 2026-12-21 its tokens and IBM Plex are replaced by T3 Code's theme tokens and font stack, and its icons stay). NuoCAD has no toast, no start page, no new ribbon, no command search and no history sidebar: it keeps the old two-tab toolbar, the S box and command line, the 40 px timeline strip, the 6 s status chip and the 116 px click compass. So commits on those upstream elements are WAITS under the shell stage that will bring them; a change to behaviour the old shell already has is PORT to the old file. NuoCAD's Browser has no context menu, rename, keyboard navigation, search or groups, and its timeline has no movable marker (Suppress/Unsuppress Features landed in the timeline menu on 2027-01-01), so those are WAITS too.

**Already in NuoCAD:** sketch, navigation-bar, extrude-arrow and Preferences ports were read at `578451de` (2026-11-18) and the pin `54dafd85` (2026-12-01), after the baseline. Commits whose behaviour NuoCAD already has are IRRELEVANT (rule R7), each with the NuoCAD file it was checked in.

## PORT (267)

One line per commit: `<sha10> | NuoCAD file | measurable change`, in upstream order within each area. "(with <sha>)" marks a follow-up that only makes sense ported together with that commit. "(verify ...)" marks a line whose current NuoCAD behaviour was not fully confirmed. Several lines need engine (`src/ops`, `src/sketch`) work besides the UI.

### Sketch (src/ui/sketch, sketch dialogs and palette, src/sketch) (92)

- 5fbe058051 | src/ui/sketch/geom.ts | pickSketch: among curves within 6 px (+2 px active bonus), the open sketch's own (unlinked) curves rank before projected/linked ones regardless of distance (tier first, then distance), so a click on a drawn line over a projected edge takes the drawn line
- 5d17fa970b | src/ui/sketch/geom.ts + src/ui/sketch/SketchOverlay.tsx | hovering a circle's or arc's edge in the open sketch "wakes" its centre: drawn as a 5 px-radius ring plus a 4 px cross (1.5 px stroke) and pickable from 16 px instead of 8 px (yields to a curve under the pointer); hovering another curve or point, or leaving the sketch, puts it back to sleep
- 1d2674ebc4 | src/ui/sketch/geom.ts | pickSketch: construction and centre lines get +0.5 px added to their pick distance, so on a tie a regular curve lying on a construction line is hovered and picked first (a construction line clearly nearer still wins)
- d7252f2240 | src/ui/sketch/tools.ts | constraint tools take a click on a body edge or vertex when nothing of the sketch is under the pointer, sent as {edge|vertex: [x,y,z], body} (the engine already takes it: src/ops/projectedGeometry.ts; TODOS "UI half of sketch axes and model edges as operands") **Ported 2026-12-22** (CHANGELOG "constraint tools pick a body's edges and corners")
- 3a951bc8c3 | src/ui/sketch/tools.ts + src/ui/prefs.ts + src/ui/dialogs/prefsPages.ts | preferences "Dimension new shapes fully" (sketch_auto_dimensions, off) and "Place from the sketch origin" (sketch_auto_locate, off, enabled only with the first): a drawn shape gets its typed values plus every dimension that fixes it, through sketch.draw.dimensioned (Sketch page, Drawing section)
- 2841210fb2 | src/ops/sketchops.ts (autoOrientation, used by the Dimension tool's live preview) | auto orientation of a two-point/line distance dimension (verify against the pin: this commit's box rule was superseded upstream by crates/sketch/src/dims.rs linear_axis: aligned while the text is between the perpendiculars or within len/10 past them; past an end, |pull.y| >= |pull.x| from that end gives horizontal, else vertical; NuoCAD's rule has neither the margin nor the diagonals)
- afe7dcd4e1 | src/ui/sketch/tools.ts | Mirror: a click on an origin axis (X/Y/Z lying in the sketch plane) is taken as the mirror line, sent as {axis: X|Y|Z}; NuoCAD ported only the sketch x/y half in the engine (CHANGELOG 2026-11-22; TODOS "Mirror about {axis}", verify the op takes X/Y/Z)
- 791abbd9b1 | src/ui/sketch/inference.ts + src/ui/sketch/tracking.ts + src/ui/prefs.ts | preference "Line up with other sketch points" (sketch_align_points, off by default): while drawing, the pointer lines up horizontally and vertically with the nearest level/plumb sketch points at once (also with H/V held), dotted guides from those points, and the click adds a Horizontal/Vertical constraint with each in the shape's undo step
- 184d4720be | src/ui/sketch/tools.ts + src/ui/sketch/dims.ts | the Dimension tool picks a body edge or vertex when the sketch has nothing under the cursor and sends it as {edge|vertex: [x,y,z], body} in entities (engine already ported, tests/sketch-model-operands.test.ts; TODOS UI half open)
- f3ee34d372 | src/ui/sketch/tools.ts, src/ui/sketch/inference.ts, src/ui/dialogs/pattern.ts, src/ui/dialogs/Dialogs.tsx, src/ui/commands.ts | user-visible English in US spelling (upstream's base catalog; British only in an English (UK) locale): centre->center ("click the centre" tool hints, "Select the centre the pattern turns about", "Centre of mass" in Measure, revolve help "centre line"), colour->color, favourite->favorite, licence->license, cancelled->canceled; the "1 feature, 1 body" singular is upstream's About diagnostics only (no NuoCAD counterpart)
- d93b1cb282 | src/ui/sketch/geom.ts + src/ui/sketch/tools.ts | while Trim, Extend or Break is active, linked (projected) curves get +3.5 px added to their pick distance, so a drawn curve over a projected face edge is taken instead of refused as projected geometry
- 8f259d5b83 | src/ui/sketch/tools.ts + src/ui/sketch/ToolOverlay.tsx + src/ui/prefs.ts | preference "Rest on a line's last point to switch to a tangent arc" (line_hover_tangent_arc, off by default): in a Line chain, leaving the last point and resting back on it 0.35 s makes the next click a tangent arc (sketch.arc.tangent, whose end may name an existing point) and the same gesture switches back; a label at the cursor names the mode
- 7bd66b7c06 | src/ui/sketch/dims.ts + src/ui/sketch/SketchOverlay.tsx + src/ui/prefs.ts | preference "dimension_input" (View, default: the inline box; Window: a small window with step arrows) for entering a dimension's value; the wheel over the window does not reach the camera
- 4d738cd210 | src/ui/sketch/dims.ts + src/ui/sketch/tools.ts | D on an ellipse's outline measures a half-axis, chosen by the pull: text across the major axis gives the major half-axis, past an end of it the minor one, keeping the previous half-axis near the boundary (previous_axis); a double-click on an ellipse or its axes selects the ellipse with both axes (the axes themselves are already in)
- abeb232f17 | src/ops/sketchops.ts (sketch.mirror, curveOrAxisRef) | Mirror's line may be a world origin axis X/Y/Z that is not in the sketch plane (sketch on a part face): mirror about the axis's projection into the plane, kept as a linked fixed reference line; an axis perpendicular to the plane stays refused (NuoCAD takes only the sketch's own x/y today)
- 226a074cf9 | src/ui/sketch/inference.ts + src/ui/sketch/tools.ts | (with 791abbd9 'Line up with other sketch points') a hovered line's midpoint guide is one of the points to line up with; a click on it adds Horizontal or Vertical to a Midpoint point on that line, in the point's undo step
- 32528d4dcd | src/sketch/transform.ts (moveInPlace) + src/ops/sketchops.ts (sketch.move) | Move lets go of constraints that tie the moved geometry to geometry that stays and that the move breaks (each judged against its own points' scale), keeps those among the moved entities, and returns them as released [{id, kind}]; the status line names the released kinds and offers Undo (NuoCAD only drops coincidences with the origin, #5034)
- ba45ae8217 | src/ui/sketch/reference.ts + src/ui/sketch/chains.ts (curveChain) | in the Project tool a double-click on another sketch's curve projects its whole connected chain in one step; a curve already taken is not projected twice (the dialog's box/lasso half waits for a Project dialog)
- bad111b977 | src/ui/sketch/SketchOverlay.tsx | (with 5d17fa97 woken centres) the arc/circle centre goes back to sleep when the pointer leaves it
- 12cf0b295e | src/ui/sketch/reference.ts (referenceClick) | a Project click inside a hole's opening projects the hole's rim as linked geometry (needs a ray-against-hole query on the kernel); the click-on-nothing refusal is already in
- 93254f1a71 | src/ui/sketch/SketchOverlay.tsx | (with 5d17fa97) a selected arc's or circle's centre stays drawn (highlighted) while the curve is selected
- 2616c02b7b | src/ui/sketch/ToolOverlay.tsx + src/ui/dialogs/prefsPages.ts | with "Show the cursor's coordinates in a sketch" off, the running tool's x, y readout beside the pointer is hidden too (today only the idle readout is); help text becomes "Show X and Y beside the pointer in a sketch, with or without a drawing tool. Off hides this readout; dimension and coordinate entry remain available."
- eae5315372 | src/ui/sketch/SketchOverlay.tsx + src/ui/sketch/annotate.ts | with 950237b3's preference: a glyph shared by grouped constraints (two Midpoints on one point) shows when any member is failing, selected, picked or touches the selection
- 0d05cdd361 | src/sketch/modify.ts (trimCurve, breakCurve) | Trim and Break bound the piece by points held on the curve (on-curve, along, midpoint) as well as crossings; Break splits a line at the clicked point (ledger sketch.trim row: adapt, M)
- b5a18a2c93 | src/ui/sketch/splineTool.ts (closesSpline) + src/ops/sketchops.ts (drawSpline) | a control-point spline closes too: a click on the first point with degree + 1 (4) distinct points makes periodic: true, the closed uniform B-spline over the control polygon (today periodic is refused for control splines)
- a166cf7ad1 | src/ui/sketch/boxPlacement.ts + src/ui/sketch/dims.ts | Two-Point, Center and Rounded Rectangle value boxes are placed at their edge anchors (anchor screen point offset by (-34, -11) px); where a window border or panel leaves no room the box goes to the nearest free spot to that anchor, clear of the pointer and of boxes already placed (2 px), instead of being pushed toward the pointer
- e478636982 | src/ops/sketchops.ts (sketch.rectangle.two_point, .center) + src/ui/sketch/tools.ts | a 2-Point or Center Rectangle corner clicked on a curve, a midpoint or a crossing is sent as its snap ("on:", "mid:", "x:") and stays held there by the snap's constraints; a model vertex is joined by one Coincident (ledger: adapt, S)
- 2c391bd278 | src/ui/sketch/ToolOverlay.tsx | ValueBox: ArrowLeft/ArrowRight/Home/End in a box that follows the cursor (not locked, has a value) locks it, keeping the shown value and moving the caret into it, so typing appends (50.00 then -5 gives 50.00-5) instead of replacing the text
- 7b7d33f435 | src/ui/sketch/tools.ts + src/ui/sketch/dims.ts + src/ui/sketch/inference.ts | 3-Point Arc, third point: Radius and Sweep value boxes follow the arc as the Center Point Arc's do, and typed values lock the third point (sent through sketch.draw.dimensioned); when the arc starts or ends on a line or arc the third point snaps to the exactly tangent arc, with the Line tool's "T" label; a cross marks the arc's centre; plain clicks draw the same arc as before. Base of d68ba9f8, a9ad8b23, ac5dabdf, 9b44d9c7, f48cec5c
- d68ba9f862 | src/ui/sketch/tools.ts | 3-Point Arc tangent snap for the third point (base feature upstream 7b7d33f4, not in NuoCAD) is opt-in, off by default; with it on, the click takes the tangent point the hover showed (adds Tangent constraints); a typed sweep keeps the third point off the chord
- 39234aac48 | src/sketch/corners.ts + src/ui/sketch/tools.ts | Sketch Fillet on two parallel lines (now refused "the lines are parallel") joins them with a half circle tangent to both, diameter = gap, centred between them, both lines cut back to its ends; command param end ("start" default / "end"), tool option "Other end" flips it; coincident or non-overlapping lines still refused
- ac5dabdf3a | src/ui/sketch/tools.ts + src/ui/sketch/ToolOverlay.tsx | 3-Point Arc with its snaps on: the arc centre snaps onto a nearby sketch point (line end, corner, arc centre, origin) with the "Ctr" label and a Coincident on click; dashed 1 px guides (2 on / 3 off, rubber_band colour) from the centre to each end it is level or plumb with (within 3 px)
- 9b44d9c78c | src/ui/sketch/tools.ts | 3-Point Arc: its tangent and centre snaps win over an alignment snap when their point is nearer the pointer (they used to run only when no alignment snap was found)
- f48cec5cb4 | src/ui/sketch/tools.ts | 3-Point Arc: the centre snap does not overwrite a tangent snap already taken (else the click adds no Tangent constraint)
- 839ab9875d | src/ui/sketch/tools.ts | Sketch Fillet's "Other end" option row shows only when the picks are two parallel lines (hidden for ordinary corners, so the window stays short)
- 15306c6eb6 | src/ui/sketch/SketchOverlay.tsx | finished sketches' points left by Project and Intersect (linked points) are drawn like placed points (NuoCAD already draws them via standalonePoints) and now hide with the sketch's Projected Geometries off (hiddenProjected)
- ec454ccb59 | src/ui/sketch/inference.ts + src/ui/sketch/tools.ts | (with 791abbd9) a point placed where two midpoint guides cross keeps both Line up constraints
- f23a0a7e00 | src/ui/sketch/tools.ts | Mirror (and any entity input taking region clicks): a click inside a closed region adds only its outline's curves, not the curves of shapes inside it (now outline and holes, tools.ts:743); a shape inside is picked by a click inside it
- 99ea6cee8b | src/sketch/corners.ts + src/ui/sketch/tools.ts | Sketch Fillet rounds a corner where a control point spline (or conic) meets a line, arc or curve: spline cut back by knot insertion at the tangent point, keeps its id, Tangent added; refused when a moved control point is held; fit point splines refused; the Fillet tool offers these corners (engine port)
- 15108584dc | src/ui/sketch/tools.ts + src/ui/dialogs/Dialogs.tsx (SketchPalette) | (with 7b7d33f4) the Radius/Sweep boxes, the centre cross and the typed locks belong to the 3-Point Arc tangent mode (sketch_arc_tangent_snap, default off); with the mode off the tool shows only the pointer's coordinates and a typed value locks nothing; the palette label names what the mode turns on
- f805ced6bf | src/ui/sketch/SketchOverlay.tsx + src/ui/viewport/scene.tsx + src/ui/prefs.ts/dialogs/prefsPages.ts | dimension lines, arrows and fully constrained (sketch_fixed) sketch lines draw over a rim in the theme's sketch_halo colour (3 px rounded rim under dimension lines); new Sketch preference "Rim under dimensions and fixed sketch lines" (dimension_rim, default on)
- d26e29618b | src/ui/sketch/dims.ts | effective(): a line's free end turns onto horizontal/vertical (snapAxis, 2.5 deg) only while the snapped end stays within 7 screen px of the pointer; farther, it stays at the pointer; a typed Length or Angle still wins
- 8b45c726d8 | src/sketch/model.ts + src/ui/viewport/Viewport.tsx + src/ui/dialogs/Dialogs.tsx | sketch points get a construction flag (saved): Normal/Construction (X, context menu, Linetype row) also applies to selected points; the origin does not decide the switch (Hole/Point pattern skipping them waits for Hole)
- 72c85ff3c3 | src/ui/sketch/tools.ts | Horizontal/Vertical tool: with a point already picked, a click within 8 px of a line's middle (no Shift) takes that middle as the second point (aligned on the closer axis) instead of the line; with no point picked the click still takes the line
- 23ff3a75b0 | src/ui/sketch/ToolOverlay.tsx + inference.ts + tools.ts + SketchOverlay.tsx | (#17330) snap/inference previews beside the cursor as constraint icon badges (H, V, //, perpendicular, T, Ext) instead of text labels, affected curves/points highlighted; a running constraint or dimension tool shows its icon beside the cursor; a compatible partial preselection seeds the tool's picks and incompatible selection is cleared, and a tool started from a preselection ends after its one commit; a left-click outside the open dimension editor applies its value (NuoCAD's onBlur cancels)
- 2dad60fb32 | src/ui/sketch/dragSnap.ts + DragSnapOverlay.tsx | dragging: a dragged line or a resized circle/arc snaps tangent (+coincident) to a circle or arc with a preview, applied as Tangent on release; only snap candidates near the cursor activate; an Align snap on an axis an existing constraint already holds is skipped so the drag does not flicker
- e281bc877f | src/sketch/offset.ts + src/ui/dialogs/Dialogs.tsx (OffsetDialog) | with Chain on, the chain runs on through a corner where three curves meet when exactly one of them is picked; the first picks (in click order) that close a shape decide it and it is offset with every corner joined; a later pick meeting that closed shape at a corner is refused/left out; separate shapes still join one Offset; a picked construction line keeps its own offset
- 9f9a3f3366 | src/ui/sketch/SketchOverlay.tsx | remove the dof status line drawn over the view ("Sketch1 — fully constrained", the .dof div at :506); the sketch state stays in the palette's Sketch Status
- 01e6b8d46d | src/ui/sketch/tools.ts (+ engine sketch.rectangle rotatable param) | 2-Point and Center Rectangle can be drawn turnable: one horizontal, one perpendicular and two parallels instead of two horizontals and two verticals (UI moved to the tool switch by c871d862)
- c3a4891a11 | src/ui/sketch/tools.ts + src/ui/commands.ts | new tools sketch.constraint.horizontal and sketch.constraint.vertical (same picks as Horizontal/Vertical: a line, two points, a point and a line, Shift for a line midpoint; direction set by the command); while either runs a thin dashed guide runs through the cursor along its direction
- 7cca91d4ac | src/ui/sketch/dims.ts | dimensionBoxAt: editing a placed dimension opens its value box beside the text like the type-first box (EDIT_GAP 30 px below-right, then below-left/above-right/above-left, clamped) instead of over the text at (x-45, y-11); the movable dialogs/value boxes part waits (Docking and panel layout)
- ab7cbdc81e | src/ui/sketch/boxPlacement.ts | lineBoxPositions: the Line and Midpoint Line Length/Angle boxes also keep clear of the pointer (next to the preview line and the other box); with the pointer on the preview's end they stay put; where nothing clears the pointer they go where they went before
- c871d86234 | src/ui/sketch/ToolOverlay.tsx + tools.ts | 2-Point and Center Rectangle: a small segmented switch Fixed / Can turn under the Width box sets the tool's rotatable flag; the tool starts at the choice made last (no Preferences row)
- 65923fed18 | src/ui/sketch/boxPlacement.ts | polygonBoxPositions: the Radius and Sides stack takes the pointer into account and goes to the first side of the outline whose stack is clear of both the outline and the pointer; where no side clears both, as before
- 3c80f4c4c0 | src/ui/sketch/tools.ts | commitDimension: after a dimension lands with the tool still on, the status says "Dimension applied. Dimension is still on: pick the next one or two entities, or press Esc to leave it"; a dimension started from a preselection ends the tool and shows the confirmation alone
- bb1d09e762 | src/ui/sketch/tools.ts | enterBoxes: Enter with typed values places the point even when the pointer has not moved since the last click (no hover: the last point plus X stands in), and counts the boxes as focused when no other field has focus
- 35b8363312 | src/ui/sketch/dragSnap.ts + src/ui/sketch/drag.ts + src/ui/sketch/SketchOverlay.tsx | while sketch geometry or a dimension label is dragged, no hover highlight, glyph hover or dimension hover is drawn (the drag snap highlights its target alone); every point whose position changed by more than 1e-4 mm during a drag solve (constraint-coupled points NuoCAD's movingPoints does not predict) is recorded and excluded, with the curves using it, as a snap or H/V alignment target for the rest of the drag; the record clears when the drag ends (#23697)
- 0a93b33efe | src/ui/sketch/tools.ts | after Undo/Redo the Dimension tool keeps its picks whose line still exists (a mid:<line> pick stands while its line does) and drops only picks whose line Undo removed, with the midpoints snapped to it; NuoCAD's resetToolPending now clears all picks (no stale-id bug, but valid picks are lost)
- df7fc3a9a1 | src/ui/sketch/tools.ts | Dimension tool: when the first pick was a line's middle and Undo removed the second pick's line, the lone middle pick reverts to its line with the middle snapped, so placing measures the line's length (follow-up of 0a93b33e)
- 24384ec662 | src/ui/sketch/tools.ts (symmetryOperands) | Symmetry roles by kind in any pick order: two lines or two circles plus a point take the point as the centre; two circles plus a line take the line; three lines or three points keep the old rule (the one construction line/centerline/axis, else the last pick); an origin axis is accepted as any pick (engine sketch_selection.rs rule)
- 41ffd61000 | src/ui/sketch/tools.ts (preselectionCall) | a selection of two sketch points and an origin axis (Browser row) applies Symmetry at once, the axis taken as the sketch's own x or y when it lies along it (ownAxis); today axis selections are ignored and the pick tool starts empty
- 8366eb7baa | src/ui/sketch/tools.ts (squaresRectangle) + src/ui/dialogs/prefsPages.ts | Shift squares Rounded and 3-Point Rectangles too (not Edge-Center); the Equal goes in the rectangle's own undo step via the command's `equal: true` (NuoCAD adds it as a separate step); a side typed while Shift was held keeps the shape square after release; prefs help reads 'Two-Point, Center, Rounded or 3-Point Rectangle'
- 79365bf5db | src/ui/sketch/SketchOverlay.tsx + src/ui/sketch/annotate.ts (dimension drawing) | extension lines, dimension lines and leaders stop 3.5 px (half the 2 px sketch line plus the 3 px rim) short of every open-sketch curve they cross or run along, split into runs (runs under 0.5 px dropped), worked out on screen from the curves as drawn (#25124)
- d294ec32de | src/ui/sketch/tracking.ts + src/ui/sketch/tools.ts (snap) | when exactly one dashed H/V alignment guide shows, the placed point takes the guide's coordinate exactly (the other coordinate as before); Shift, the snap-suppress key and Snap off keep free placement and earlier snaps still win; NuoCAD's guides are visual only today (#25163)
- 1dc3931429 | src/ui/sketch/annotate.ts | fixed curves (lines, arcs, circles) and points fixed by their own flag show the Fix glyph beside them, placed like other glyphs; none on the origin, projected geometry or an equation curve's fit points; these glyphs are not pickable as constraints (verify how NuoCAD stores a curve's Fix)
- 1fb2114d4f | src/sketch/ends.ts + src/ui/sketch/LooseEnds.tsx | a point-on-curve, point-along or midpoint constraint holds an end only where the point lies on the curve as drawn (within END_TOL), so an end held just past another curve's end gets its open-end ring; the loose-end rings and diamonds are painted after (above) the constraint glyphs (the halo/size change was reverted by 549a9c7c: ring r 7 px 1.8 px, diamond r 7.5 px)
- 37bcb69cc7 | src/ui/sketch/patterns.ts (patternDialogClick) + src/ui/viewport/Viewport.tsx | with Direction or Direction 2 active, a click takes the straight sketch line under the cursor even when a point at its end, a nearby arc or spline, or a profile is nearer (look past the nearest hit for a line); today sketchSelAt's nearest hit wins and the click is refused with 'Direction: pick a straight sketch line'
- ca74bc8bc1 | src/ui/sketch/dims.ts | (with 7bd66b7c dimension_input Window) the dimension value window keeps its value selected, so typing replaces it
- 3a3c00670f | src/ui/sketch/tools.ts | Coincident: a click within 8 px (LINE_MIDDLE_PX) of a sketch line's middle picks {midpoint: line} instead of the line, without Shift (a point there keeps the pick); a preselected line midpoint goes as {midpoint} too (#26244)
- 284a85aedd | src/ui/sketch/dims.ts | (with 7bd66b7c) a dimension whose value names a parameter opens the value window whatever the preference says
- 2243b72a9f | src/ui/sketch/SketchOverlay.tsx + src/ui/sketch/dims.ts + src/ui/viewport/Viewport.tsx (sketch menu) | while placing a radial dimension, the right-click menu offers 'Switch to Radius' / 'Switch to Diameter' (also via sketch.toggle_diameter), updating the preview R vs Ø; the value box shows an R or Ø prefix during radial placement and edit; with one circle/arc selected that has exactly one radial dimension, the menu offers 'Toggle Radius / Diameter'; defaults unchanged (circle Ø, arc R) (#26227)
- 9a128b7529 | src/ui/sketch/SketchOverlay.tsx | (with 5d17fa97) the woken circle/arc centre (1.5 px ring r 5 px + 4 px cross) is drawn in token hover_profile_edge instead of the curve colour, and hides only when the hovered point is that same sketch's point
- dfcd44ae58 | src/ui/sketch/dims.ts | (with 2243b72a) the dimension value box takes the keyboard back when the Switch to Radius/Diameter menu closes
- b176da2143 | src/ui/sketch/tools.ts (applyCorner) | Sketch Fillet/Chamfer with 3+ picked lines: one corner at each point where exactly two picked lines end, sent as {point} when that point names the corner alone, else as the two lines {a,b}; construction curves set aside where more than two picked curves meet; a point shared by three picked lines is refused (NuoCAD now takes a line pair only when exactly 2 are picked)
- 5c36913cce | src/ui/sketch/tools.ts + src/ui/viewport/Viewport.tsx | (with 2243b72a) a right-click while drawing a circle or arc keeps the shape and offers Switch to Radius/Diameter
- bda10a4f9d | src/ui/sketch/tools.ts (Line tool) + Viewport.tsx | Line tool: press on the chain's last point (within an 8 px box) and drag draws a tangent arc that follows the pointer; release places it (sketch.arc.tangent) and the chain goes on as lines; release back on the point or Esc drops only the arc; hint becomes "Line: click points; drag from the last point for a tangent arc; right-click or Esc to finish" (the reverse/cusp arc this adds is dropped again by 8020e2f9)
- ad0e1aca87 | src/ui/sketch/tools.ts (Line drag arc, with bda10a4f) | a tangent arc the command refuses at release keeps its error message in the status line instead of it being overwritten by the Line hint
- 8020e2f97f | src/ui/sketch/tools.ts (Line drag arc, with bda10a4f) | every dragged arc leaves tangent to the previous segment (no reverse/cusp arc: a drag behind the last segment goes the long way round); the drag also starts when the press lands on the new segment's value boxes riding beside the last point
- 5055f21729 | src/ui/sketch/tools.ts + src/ui/sketch/dims.ts | a drawing tool's value box cleared to empty (whitespace only) counts as not typed: setBox no longer locks it on empty text, so it follows the cursor again, placed() keeps snapping, validateBoxes does not reject it, and it is neither kept in the box history nor sent as a dimension (sketch_dims.rs is_typed, #28157); Move/Change Parameters parts wait
- 9083c372f9 | src/ui/sketch/tools.ts (Line chain, with 8e359958) | the chain counts as closed when its last segment ends on the chain's first point by merged point id (not position), and a chain of only lines needs 3 segments, so a line back onto a one-line chain's start keeps drawing
- 8e359958dd | src/ui/sketch/tools.ts (Line chain) | a click whose segment (line or tangent arc) closes the outline on the chain's first point ends the chain as one Esc does and leaves the Line tool on and idle (next click starts a new chain); NuoCAD keeps chaining from the closing point; Line hint adds "clicking the first point closes the outline and ends the chain"
- 99c33a968d | src/sketch/offset.ts + src/ops/sketchops.ts (sketch.offset) | follow-up of ff0fabc6: a construction offset also marks its offset roles, so a corner arc a smaller distance brings back is construction too; the command is asked for construction curves (one undo step), never converted afterwards
- 237676043c | src/sketch/edgeDimension.ts + src/ui/sketch/tools.ts (Dimension tool) | the side of a circle/arc clicked picks the edge: the half facing the other pick is the near edge (as now), the half facing away the far edge; two far sides give the overall extent, a line and a far side the distance to the far edge, a slot's two caps its overall length; sketch.dimension takes `far: [ids]`
- 2620adf88c | src/ui/sketch/dims.ts | (with 2243b72a) a dimension to a centerline or axis can switch to a diameter while it is placed
- 0384914e59 | src/ui/sketch/tools.ts (trimPathTo) + Viewport.tsx (onPointerUp) | a Trim drag released outside the viewport ends the path at its last point inside the view: the outside release point is not added (NuoCAD now adds it)
- 63e7756853 | src/ui/sketch/dims.ts + src/ui/sketch/tools.ts | 3-Point Rectangle gets value boxes: stage 1 Length and Angle as a line's; stage 2 one Width box beside the cursor (2.5 offsets across the first edge), a typed Width keeps the cursor's place along the edge and fixes the distance across on the cursor's side (no Height box); stage 2 previews the whole rectangle
- 9bfa358fe2 | src/sketch/edgeDimension.ts + src/ui/sketch/tools.ts (with 23767604) | sketch.dimension refuses a `far` id that is not a circle or arc, and far edges of circles where one lies inside the other; the Dimension tool records which side a circle was clicked only on the click that adds it, so a click that places the text keeps the picked edges
- 5e52f0da4c | src/ui/dialogs/SketchReport.tsx | each row of "Not fully constrained" is clickable: selects that curve or point (row shown selected) and frames it with a box at least a fifth of the sketch's diagonal across; zoom to selection includes sketch points
- e0e562c8c2 | src/sketch/edgeDimension.ts + src/ui/sketch/tools.ts (with 23767604 and c7ffca3d) | along x or y a click on a circle picks its leftmost/rightmost (lowest/highest) point by the side of the centre clicked; with Auto, near edges that would cross or nest along the axis keep the aligned gap, an explicit Horizontal/Vertical measures the overlap
- 3680647ea1 | src/sketch/edgeDimension.ts + src/ui/sketch/tools.ts (with 23767604 and c7ffca3d) | a point-to-circle/arc dimension goes to the clicked edge, near or far, and measures aligned, horizontal or vertical by where its text is; sketch.dimension takes `far` and a horizontal/vertical `type` for it; rotating a horizontal/vertical dimension between circles turns it with the geometry
- 3cf72dd8a1 | src/sketch/edgeDimension.ts + src/sketch solver (with 3680647e) | review follow-up: a reference point-to-edge dimension whose point crossed the edge holds it there once made driving; the opening side from a point level with an arc's centre counts the arc's radius; a point held on a circle can drive its diameter from the far edge (no longer forced to a reference dimension)
- cdac71541f | src/ui/sketch/SketchOverlay.tsx (applyDimensionEdit) | an existing dimension's value box emptied and taken with Enter closes with the value unchanged and no error (NuoCAD now says "Dimension: type a length ...")

### Feature dialogs (src/ui/dialogs) (67)

- a49698ee3d | src/ui/dialogs/Dialogs.tsx, src/ui/viewport/ExtrudeArrow.tsx, src/ui/sketch/dims.ts, src/ui/prefs.ts + dialogs/prefsPages.ts | new opt-in pref step_values "Step values with the arrow keys and the wheel" (Design page, default off): in a focused value field Up/Down step a plain number by 1 in the unit it is written in ("20 mm" -> "21 mm"), Shift 10, Alt 0.1; the wheel over the focused field steps one per notch instead of scrolling; the canvas value box stays put under the pointer while wheeled and returns to the arrow tip when the pointer leaves; expressions left as typed (only PatternDialog's count steps with arrows today)
- f87b657c82 | src/ui/dialogs/Dialogs.tsx | LineTypeRow: a click on a Line Type button while a drawing tool's value box has the keyboard gives the keyboard back to that box (e.g. preventDefault on mousedown), so the typed value is not lost
- a1eb63c169 | src/ui/dialogs/calls.ts (extrudeCall) + src/ops/cadops.ts (acrossReferences) | the Extrude dialog sends exact_regions: true with its profile picks and the command keeps each pick to the region it names: a lens or crescent clicked where a face's projected outline cuts a circle extrudes that region (as the dialog highlights and counts), not the whole drawn circle; picks without the flag (scripts, agents, CLI) still widen to the drawn profile (#5302, sketch/linkRegions.ts)
- 2d629069c6 | src/ui/dialogs/Dialogs.tsx (Frame) + src/ui/prefs.ts + dialogs/prefsPages.ts | new pref "Dialog buttons" Bottom (default) / Top: Top puts OK and Cancel (and Apply) in the dialog's title row right of the title, staying there while sections fold; Cancel then replaces the close button; Enter/Esc unchanged (upstream puts the row on its Interface/Layout page; NuoCAD has neither, so pick a page)
- 02ac56d12f | src/ui/dialogs/Dialogs.tsx (ExtrudeDialog Operation) + src/ui/prefs.ts + dialogs/prefsPages.ts | Extrude chooses its Operation from what the material touches: Join when it makes one body with a body it touches, New Body when separate (contact test first, no join needed); the choice updates only while no pick was made in the Operation row (any pick there, even of the shown option, stops it for good) and OK waits for a running check; hidden bodies take no part; new pref "Choose the operation automatically" (auto_operation, Design page, default on) - off keeps the operation the dialog opens with (needs a kernel-side join-pieces/contact check)
- 6459c9fcf0 | src/ui/dialogs/Dialogs.tsx | a refusal that is the engine's Disabled refusal for the dialog's own command (NuoCAD: "<id> is not available: <precondition>", src/ops/errors.ts) is guidance, shown as the plain hint like missingPick, not as the red error row (upstream also drops its Create Issue button there; NuoCAD has none)
- c9935007e8 | src/ui/dialogs/Dialogs.tsx (SketchPalette) + src/ui/viewport/Viewport.tsx | the palette's Sketch Grid checkbox (now disabled, always checked) works: unchecked hides the open sketch's grid (per sketch, hide_grid); an open sketch shows its grid whatever the ground Grid switch says unless this is off
- da23eb1377 | src/ui/dialogs/Dialogs.tsx (SketchPalette) | (with 2d629069 'Dialog buttons' Top) the Sketch Palette's footer row (Finish Sketch and its neighbours) moves under the palette header, above the options, when the preference is Top; unchanged when Bottom
- c512c8e86a | src/ui/store.ts (snapshot update) / src/ui/dialogs/Dialogs.tsx | an Edit Feature dialog whose step no longer exists (undone, or deleted from the timeline/browser) closes at once and its preview is dropped, instead of staying open on a removed feature
- 9a44641970 | src/ui/dialogs/PatternDialog.tsx + src/ui/dialogs/Dialogs.tsx (verify: may not reproduce) | only one field looks active: a pick chip drops its 1.5 px accent border while a text field of the dialog has keyboard focus, and clicking the chip (or its clear x) takes the keyboard back
- 6178d1a45e | src/ui/dialogs/Dialogs.tsx Chip (+ src/ui/styles/dialogs.css) | a multi-pick field ("N selected": Fillet edges, Combine tools, Extrude Target Bodies, Measure) gets a disclosure arrow beside its x: open, it lists the picked items by name, each with its own remove button (removing = picking it again), in a short scroll area; hovering a row or its remove button lights that item in the view with hover shading; x still clears all and folds the list
- 08fa042039 | src/ui/dialogs/Dialogs.tsx (value rows' labels) | drag a value row's label sideways to scrub a literal value: about 1/100 of its size per px of drag, on that step's grid, Shift 10x finer, Ctrl/Cmd 10x coarser, measured from the press point; unit and decimal mark kept as typed, a size never goes negative, expressions left alone; the text changes as if typed so the preview follows and OK still makes one command
- fa2faf99e2 | src/ui/dialogs/Dialogs.tsx + src/ui/prefs.ts + dialogs/prefsPages.ts (Tools page) | new pref remember_dialog_values "Remember command dialog values" in a "Command dialogs" section on Tools, default off, help "Off by default. When on, after a command succeeds, its safe values and options are reused the next time you open the same command, until SolidCraft closes.": after a successful OK, a dialog's safe values and options are reused next time the same command opens, for this app session only
- 6b91257c02 | src/ui/dialogs/Dialogs.tsx (IntersectDialog) + src/ui/sketch/reference.ts (run) | after OK the Intersect dialog says on the status line what it added ("Intersect added N curves and M points to the sketch", a point counted only when no added curve uses it) plus that Projected Geometries is off when the sketch hides linked geometry; the click tools' message also names curves and lone points together; a repeat pick's refusal ("already intersected into this sketch") shows as a hint, not an error (the refusal itself is in src/ops/projectedGeometry.ts)
- ea7bc834c3 | src/ui/dialogs/calls.ts (filletCall) | (verify: NuoCAD's engine may already take edges of several bodies) edges picked on two or more bodies (two touching boxes, a combine's pieces) go as one solid.fillet per body, each naming its body, instead of one call the engine refuses; Edit Fillet still takes edges on one body and says so
- 89897b8e6d | src/ui/dialogs/Dialogs.tsx | (with 08fa0420 label scrubbing) a length's scrub step follows the camera zoom in 1-2-5 decade steps, angles step 1 deg (0.01 rad); transform, coordinate and offset fields may go below zero while radii, thickness and scale stay clamped at 0; the preview does not roll back while a label is being scrubbed
- 5a7190c6af | src/ui/dialogs/Dialogs.tsx (IntersectDialog, intersectCall) | Intersect dialog gains a "Construction" checkbox row after Projection Link; it defaults to the Construction drawing mode (and the project_construction preference once 3c4b3360 is ported) and sends construction: true|false instead of reading the drawing mode at OK
- 853e955feb | src/ui/dialogs/Dialogs.tsx (ExtrudeDialog) | a small "Invert" button beside the Profiles chip swaps the picked and unpicked drawn profiles of the dialog's sketch (islands inside another profile's hole left out), also with nothing picked; picks of other kinds stay
- 20a00b5756 | src/ui/dialogs/Dialogs.tsx (ExtrudeDialog) | with 853e955f's Invert: the sketch last inverted stays Invert's sketch after every profile is cleared, so a second Invert brings them back
- 067fe15c8d | src/ui/dialogs/Dialogs.tsx (ExtrudeDialog) | with 853e955f's Invert: a profile click sets Invert's sketch even when it toggles the last profile off
- 1c0ff65056 | src/ui/dialogs/Dialogs.tsx + src/ui/shell/Browser.tsx | with 853e955f's Invert and e9f1b6fb's Browser pick: a sketch picked from the Browser or Timeline becomes Invert's sketch even after its profiles are cleared
- 648ee6bf90 | src/ui/dialogs/Dialogs.tsx (ExtrudeDialog) + dialogs/calls.ts | Extrude gets a Name row (text field above Direction): a new extrude shows the suggested unique name (Extrude<N>), editing shows the feature's name; blank or unchanged is not sent (the engine names a new one, an edit keeps its name); a new name on an edit is applied as a feature rename after the amend
- 3b20c473f4 | src/ui/dialogs/Dialogs.tsx + dialogs/calls.ts | Extrude Name: a name another feature already has is refused in the dialog before the edit runs (nothing half done); an untouched suggested name is not sent, so the engine names the feature and a name taken meanwhile cannot collide
- 31ad5114b8 | src/ui/dialogs/Dialogs.tsx (Target Bodies) + dialogs/bodyPicks.ts | Target Bodies fills in live, as soon as a profile is picked, with the bodies OK stores (for Join the body the profile's sketch is on); whatever is in the box is exactly what the Join or Cut uses (no body added at OK), and left empty it takes every body it touches at each rebuild (the To Object part waits for extents)
- 468a0e168b | src/ui/dialogs/Dialogs.tsx (Target Bodies chip) | the empty Target Bodies chip reads "All" (NuoCAD: "Select"); tooltips: Join "Set to All, it joins every body the extrusion touches or intersects, even hidden bodies.", Cut "Set to All, it cuts every body the extrusion intersects, even hidden bodies."
- 846764e58b | src/ui/dialogs/Dialogs.tsx (operation === "join" or "cut" guard) + dialogs/bodyPicks.ts | Intersect shows Target Bodies too (NuoCAD shows it for Join and Cut only), tooltip "Set to All, it intersects every body, even hidden bodies: a body the extrusion misses is removed."
- 6d5d60870c | src/ui/dialogs/Dialogs.tsx (Target Bodies) | Cut and Intersect fill Target Bodies from the body the profile's sketch is on (a sketch on a shown body's face), as Join does; with the sketch on no body the box stays empty (All)
- 5f4390a3db | src/ui/dialogs/Dialogs.tsx (CreateSketchDialog) | while at least one origin plane is edge-on to the view (|camera back . normal| < 0.01, e.g. XZ and YZ in Top), a hint: "{planes} are seen edge-on from this view, so they cannot be clicked here. Pick them in the Browser's Origin folder, or choose Return to the view before in Preferences > Sketch > When a sketch ends."
- a9ad8b23b4 | src/ui/dialogs/Dialogs.tsx | SketchPalette: a "Snap tangent" checkbox under the Arc tool choices, shown only while sketch.arc.three_point runs, default off, kept for the next run (not a Preferences row)
- 3dc14b66dd | src/ui/dialogs/Dialogs.tsx (ExtrudeDialog) + dialogs/calls.ts | Extrude gets an optional "Body Name" row while Operation is New Body: empty names the body as before, a typed name is sent as body_name (needs the engine param); not sent for Join/Cut/Intersect
- aa9d68bfbc | src/ui/dialogs/calls.ts (amendShape) | Body Name on an edit goes into the amended params, and only the command that makes the body carries it (a copied name is dropped from the others)
- 519ca5bb0c | src/ui/dialogs/Dialogs.tsx | SketchPalette footer gets a "Cancel Sketch" button (secondary style) running cancelSketch(), labelled Cancel Sketch not Cancel (today the footer has only Finish Sketch)
- 312b625253 | src/ui/dialogs/Dialogs.tsx | SketchPalette footer: Cancel Sketch sits on the same row as Finish Sketch, Cancel left of it, as OK/Cancel in every dialog
- fada179a9c | src/ui/dialogs/Dialogs.tsx | the Body Name row is greyed out (disabled), not hidden, when Operation is not New Body, so the dialog does not jump and OK does not move under a click
- ed0962897f | src/ui/dialogs/Dialogs.tsx (dialogKeyAction / useApply) | Shift+Enter in a new (not edited) Extrude applies it as New Body: Operation set to New Body and Target Bodies cleared before applying; the Shift is the one the Enter keydown carried; the OK button keeps the dialog's choice
- 3139629a6e | src/ui/dialogs/Dialogs.tsx + src/ui/actions.ts | Extrude dialog: New Sketch button beside Profiles (also a click on an origin plane while Profiles is empty); the dialog waits while the sketch is drawn; Finish Sketch (or Extrude again) returns with its other settings kept, a one-profile sketch's profile picked; Cancel Sketch returns without it; OK makes sketch and extrude one undo step, Cancel leaves design and history as they were
- e58ccb51e0 | src/ui/dialogs/Dialogs.tsx + src/ui/sketch/SketchOverlay.tsx | sketchStatus/dofLine: "No geometry yet" counts only the sketch's own curves, not linked (projected) ones, so a face sketch holding only its projected outline is not "Fully constrained" (the scroll fade of cut dialog bodies is stage 4 ui-kit)
- 0ac1680c9d | src/ui/dialogs/Dialogs.tsx (SketchPalette) | (with f51d6ed6) the 'Hide design units on sketch dimensions' switch lives in the Sketch Palette instead of Preferences > Sketch
- 6354068dc7 | src/ui/dialogs/Dialogs.tsx (SketchPalette) | (with 0c04e7fc) the 'When opening an existing sketch' camera choice moves from Preferences > Sketch into the Sketch Palette
- f98ba94f7d | src/ui/dialogs/Dialogs.tsx (ExtrudeDialog) | (with 853e955f Invert) the Invert button sits inside the Profiles row
- b6b4c911a3 | src/ui/dialogs/Dialogs.tsx (SketchPalette) | (with 950237b3) 'Show constraint glyphs only for selected geometry' moves from Preferences > Sketch into the Sketch Palette
- 0a9f402996 | src/ui/dialogs/Dialogs.tsx | MeasureDialog: a 'Dual units' checkbox (off when Measure opens) adds the other unit after each value without changing design units: a metric design shows '<v> mm [<v> in]', an inch/foot design '[<v> mm]'; areas and volumes convert with the power (in2, in3), decimals from length_decimals
- 7f6e1c0664 | src/ui/dialogs/Dialogs.tsx | (with 08fa0420 label scrubbing) dragging a value's label past the window edge wraps the pointer (pointer lock) and keeps scrubbing
- 444b9add54 | src/ui/dialogs/calls.ts, src/ui/dialogs/Dialogs.tsx | upstream op_auto.rs scope_targets: an extrude Join/Cut/Intersect with no Target Bodies picked, while some bodies are hidden, sends the shown bodies as its targets (none shown: nothing to change), so hidden bodies are left alone; this commit applies it also when an edit changes a saved New Body extrude to Join/Cut/Intersect (an edit of a feature that already had an operation keeps its saved targets). NuoCAD has neither the new-feature nor the edit scoping: calls.ts sends targets only when picked
- 6056f255c7 | src/ui/dialogs/Dialogs.tsx (FilletDialog, CombineDialog) | every Edit Feature dialog gets a Name row showing the feature's name (Edit Fillet, Edit Combine; only Extrude has it when creating); a changed name is applied as a rename after the amend; a duplicate is refused before the edit runs
- 3a6e353d13 | src/ui/dialogs/Dialogs.tsx (sketch palette) + src/ui/sketch/splineTool.ts + src/ops/cadops.ts | while Control Point Spline runs the palette shows a Feature Options section with a Degree row: integer 1 to 9, default 3 (closed spline 3 to 9), sent as sketch.spline.control_point `degree` (engine param needed; NuoCAD's SPLINE_DEGREE is fixed at 3)
- 07627995f0 | src/ui/dialogs/Dialogs.tsx (palette Degree row) | a restarted Control Point Spline starts at the last valid degree (1 to 9), kept apart from the row's text: with 6 set and 12 typed, the next run starts at 6, not 3 (with 3a6e353d)
- 756a430b1e | src/ui/dialogs/PatternDialog.tsx + src/ui/dialogs/pattern.ts | Rectangular Pattern: each direction gets a Distance Type (Quantity and Spacing as now; Quantity and Extent; Spacing and Extent with Copy at the end; Quantity and a spacing list) with the fields that type takes, labels as solid.pattern.rectangular; needs the engine's sketch.pattern.rectangular distance types (pattern_row)
- c1c8b44303 | src/ui/dialogs/bodyPicks.ts | (with 47b9f76a's pick undo) undoing a profile pick in an edited Extrude that took all of a sketch's profiles restores that 'all profiles' mark, so OK keeps sending the whole sketch instead of the profiles one by one
- eccbcb69cf | src/ui/dialogs/pattern.ts | with 756a430b's distance types: spacing-list gaps sent with the design unit explicit, the extent described from the original to the last copy (its drag-arrow clamp at zero waits: NuoCAD has no pattern drag arrows)
- da31a20d0e | src/ui/dialogs/Dialogs.tsx (ExtrudeDialog) | (with 853e955f Invert) the Profiles picker keeps its full click area beside the Invert button
- 8f2fffdafc | src/ui/dialogs/Dialogs.tsx (RedefineDialog) | NuoCAD already sends flip (its 'Facing' select: Keep facing / Plane's own side / Turned about X / Turned about Y); upstream's row is 'Flip', a segmented Auto / Vertical / Horizontal / None (Vertical = flip x, Horizontal = flip y, None = false), disabled with a reason on a picked face, plus a hint line: rename and relabel to match
- 82db581559 | src/ui/dialogs/Dialogs.tsx (RedefineDialog) | the Flip row goes under the XY/XZ/YZ plane buttons on its own full-width line (NuoCAD has it above them in the label/value grid)
- de8b8b1ef1 | src/ui/dialogs/Dialogs.tsx (Chip; single-pick chips: Combine Target, Redefine plane) | hovering a filled single-pick chip shows the full picked label on its first tooltip line above the input hint, and highlights that picked item in the viewport while hovered; a list row whose label is cut with an ellipsis gets the full label as its tooltip
- 49775f3c30 | src/ui/dialogs/Dialogs.tsx (palette Sketch Status, line 556) | 'Fully constrained' is drawn in form_success (light #276b2c, dark #8fdb9a) in the bold label font instead of sketch_accent; the Finish Sketch button keeps its normal primary style (net of 676e003a, 0f89586e, 5eb1f084)
- 8a066a396d | src/ui/dialogs/Dialogs.tsx (FilletDialog) | the Name row also shows while making a new Fillet, not only on Edit, suggesting Fillet<N> (with 648ee6bf and 6056f255)
- 1f6f8964af | src/ui/dialogs/Dialogs.tsx + dialogs/calls.ts (Name row) | the Name row's duplicate check is case-insensitive; the typed name is cleared from the dialog after Apply; of several features made at once only the first takes the name
- f77c742a3d | src/ui/dialogs/Dialogs.tsx | (with a49698ee value stepping) the mouse wheel steps a drag-or-type number field while it is being edited
- 54e9ee30c5 | src/ui/dialogs/Dialogs.tsx (FilletDialog Edges) + shell/Browser.tsx (editFeature fillet) | (verify: how NuoCAD's rebind treats a lost edge ref) Edit Fillet lists saved edges that no longer exist first under Edges, in the error colour, with where each was picked and a remove button; they are never sent; OK with any left refuses with what to do and a "Drop missing edges and apply" button, instead of rounding the nearest edge or failing with "no edge at [x, y, z]"
- c7ffca3d2a | src/ui/dialogs/Dialogs.tsx (SketchPalette) + src/ui/sketch/tools.ts (autoOrientation) + src/ui/prefs.ts/dialogs/prefsPages.ts | Dimension orientation choice Auto (default, pointer decides as now) / Aligned / Horizontal / Vertical for a two-point or line Dimension: a Sketch Palette row shown while the Dimension tool runs, a new Preferences > Sketch "Dimension orientation" default; with upstream's shortcut_cycles_modes pref (NuoCAD lacks it) D in the Dimension tool cycles it; sketch.dimension takes the chosen horizontal/vertical/aligned type
- 45ba14fdcd | src/ui/dialogs/Dialogs.tsx (SketchPalette) | follow-up of c7ffca3d: the orientation choice lives only in the Sketch Palette, as a dropdown row labelled "Dimension" (Auto default), no floating chip in the view
- a8acc8f362 | src/ui/dialogs/Dialogs.tsx (SketchPalette) | follow-up of c7ffca3d: the "Dimension" orientation row sits after the Line Type row and the display check boxes, not first
- 84bab84d39 | src/ui/dialogs/Dialogs.tsx (RedefineDialog, redefineCall) + src/ops/cadops.ts (sketch.redefine params) | Redefine Sketch Plane gets an Offset field (length along the new plane's normal; empty puts the sketch on the plane itself) sent as sketch.redefine `offset`; NuoCAD's sketch.redefine takes only sketch, plane, flip
- 1a023db917 | src/ui/dialogs/PatternDialog.tsx, src/ui/dialogs/pattern.ts | sketch Circular Pattern's Total angle field gets step arrows: each arrow steps 10 deg (named "10 deg"), an empty field steps from 0 deg, a plain number keeps its unit, an expression is left as typed, and the up arrow does nothing when the result would pass 360 deg (upstream angle_step with the 927ece22 limit fix)
- ff0fabc675 | src/ui/dialogs/calls.ts (offsetCall) + src/ops/sketchops.ts (sketch.offset params) | in Construction line-type mode Offset makes construction curves: offsetCall sends ...lineTypeParams() (construction: true) and sketch.offset takes `construction`; curves stay construction when the offset is rebuilt for a new distance **Ported 2026-12-25** (abc8b3cd); `sketch.blend_curve` landed for agents on 2027-01-01 (no UI tool yet).
- bd3d1cb40d | src/ui/dialogs/Dialogs.tsx (RedefineDialog, with 84bab84d) | the Offset field opens empty with placeholder "0 mm"; empty sends no offset
- bcd35d0433 | src/ui/dialogs/Dialogs.tsx (RedefineDialog, planeDescription) + Viewport.tsx | a sketch on a body face gets the "Now on" row as "A face of Body1, offset by 10 mm" (NuoCAD: "face <role> of step <id>"), the Offset field says it is measured from the new plane, and the view lights the current face or plane until a new plane is picked

### Viewport, navigation, picking and display (src/ui/viewport) (44)

- eb37a82bc0 | src/ui/viewport/scene.tsx + src/ui/prefs.ts + src/ui/dialogs/prefsPages.ts | new preference "Halo under sketch curves" (sketch_halo, off by default, Graphics page): a finished (not the open) sketch's own curves are drawn over a halo 2 px wider than the curve (2 px curve, 1.2 px construction) in token sketch_halo (light #f0f3f7, dark #1c2028, already in generated/theme-tokens.json); projected and lost curves get none; all halos drawn before all curves
- d17b70241f | src/ui/viewport/Viewport.tsx (onMouseDown) + src/ui/dialogs/Dialogs.tsx | with a feature dialog open and no sketch tool running, a viewport press/click hands the keyboard back to the dialog's last-focused value field (else its first value field, or the canvas value box) once the pointer is idle, with the whole text selected; today the click blurs the field so a number typed after a pick goes nowhere
- 2eaa15ea04 | src/ui/viewport/Viewport.tsx openContextMenu | a right-click on a face, edge or vertex of a body that is selected (kind body) keeps the selection instead of replacing it with that face/edge (today sameSel compares by identity, so the whole-body selection is lost)
- c7f86c7309 | src/ui/viewport/Viewport.tsx openContextMenu | add "Look At" to the right-click menu of a planar face and of an origin plane: turns the view (animated) to look straight at that face/plane, as Look At does for a sketch (NavBar lookat)
- 4ced1d7bcf | src/ui/viewport/scene.tsx Grid | the ground grid fades with distance from the view's middle instead of ending in a cut: reach = halfHeight / max(slant, 0.25); fade end = min(2.2*reach, grid half-size, far-plane reach), fade start = 0.6*min(reach, end); alpha 1 inside start, linear to 0 at end; lines past start drawn in 12 pieces of decreasing alpha (NuoCAD now: "no fade", opaque blended lines)
- fb7ca86dc7 | src/ui/viewport/scene.tsx + src/ui/viewport/Viewport.tsx | a sketch selected in the Browser or the Timeline (Sel kind "sketch") draws all its curves in the selection colour (sel_edge) over the model, also while the sketch is hidden
- 9d4d7932ee | src/ui/viewport/Viewport.tsx | sketch context menu: with exactly one arc selected, add "Arc Length Dimension" next to Sketch Dimension, running sketch.dimension {entities:[arc], type:"arc_length"} (the op already supports it)
- c8c9534022 | src/ui/viewport/Viewport.tsx + src/ui/viewport/scene.tsx (Grid) | while Create Sketch waits for its plane, the grid lies on the origin plane under the pointer (or the plane row hovered in the Browser), previewing the sketch plane before the click
- 6e98bd474e | src/ui/viewport/Viewport.tsx + src/ui/viewport/scene.tsx (Grid) | with no sketch open, a plane selected in the view (or Browser) draws the grid on that plane, previewing the plane Create Sketch would use; deselecting returns the grid to the ground
- 561336aab6 | src/ui/viewport/Viewport.tsx (onContextMenu) | a right-click on an in-view text field (sketch .valuebox, .dimeditor, Extrude .canvas-value input) opens a Cut/Copy/Paste/Select All menu: let the browser's native text menu through there (the viewport's onContextMenu preventDefault currently swallows it); dialog fields already get the native menu
- 9416e975e0 | src/ui/viewport/Compass.tsx (look, Home) | a click on a compass tip computes from camera.goal() (where a running glide is going) instead of camera.get(), so a second quick click on the same tip turns to the opposite side and rapid clicks compose (upstream fix is in the view cube's navigate)
- ce3b0d4086 | src/ui/viewport/scene.tsx | the origin dot (now a depthTest=false sprite, always on top) hides when a visible body's face lies nearer than the origin along the view ray, as the axes and planes do; it stays on top while a dialog picks a plane (Create Sketch, Redefine) and in the Wireframe visual style
- 76e009ab10 | src/ui/viewport/scene.tsx Grid (+ camera.ts gridStep unchanged) | near a 1-2-5 grid step switch draw the outgoing and incoming levels together, weighted by a smoothstep over ~19% of zoom either side, each level's lines in place; a line both share drawn once with colour/width blended minor-to-major; the fine level fades out before a non-nested coarser level (2 to 5) appears; today the grid pops at each switch
- de9a2bc846 | src/ui/viewport/pick.ts + src/ui/dialogs/prefsPages.ts (Sketch page) | new preference select_hidden_edges (off by default): in the Shaded with hidden edges style, edges behind faces can be hovered and picked as ordinary edges (pick.ts skips the face-occlusion test for edges then); off keeps visible-only picking
- 2405f75c38 | src/ui/viewport/scene.tsx Body (FaceHighlight for faceSel) | a selected face's sel_face fill is drawn lit (lit=true, shaded like the hover fill) instead of flat, so a selected face keeps its shading
- 05e9020413 | src/ui/viewport/Viewport.tsx (button-2 release) + src/ui/dialogs/prefsPages.ts | new preference "Right-click confirms dialog inputs" (off by default): with a feature dialog open, a short right-click in the view (no drag) moves to the next empty selection input, and once all inputs hold something runs OK as Enter does; a required empty input stays active with a status "Select <input> first"; off/no dialog: context menu as now
- ab07e1fd28 | src/ui/viewport/Viewport.tsx onDoubleClick | outside a sketch, tool or dialog and with no modifier, a double-click on a body face opens the editor of the feature that made it (as a Browser/Timeline row double-click does, via the face's step ref); a fillet face places the arrow by the clicked face
- f4b9c16737 | src/ui/viewport/scene.tsx Body/EdgeHighlight | hovering an already selected edge keeps its selected colours and thickens the core one step, 3 px to 4 px (today the hover pass skips selected edges, so nothing shows)
- c5e612ea17 | src/ui/viewport/navMenus.ts + src/ui/viewport/scene.tsx Origin | enable the View menu's disabled "Origin axes across the whole view" row (opt-in, off by default): X/Y/Z origin axes drawn across the whole view, reach a fixed multiple of the view height and clipped to the view; the long part is picked after every surface and only in an open sketch or by a dialog input that takes axes
- 2654478f03 | src/ui/viewport/pick.ts + src/ui/viewport/hover.ts (verify: needs an OCCT query for seam-split pieces) | hovering or clicking one piece of an edge a curved surface's seam splits (a slot's arc on a ball) lights and selects every piece; Ctrl/Shift-click takes all out; a box takes it only when all pieces are inside; Measure takes and lights only the clicked piece
- fb3fd96ca6 | src/ui/viewport/scene.tsx | Body: hovering a face that is already selected now shows something (today faceHover is skipped when faceSel includes it): the selected fill stays (no hover lift on selected faces), and the hovered face's pickable edges are drawn in the hover-edge colour at 1.5 px, or in the selected-edge colour at 4 px for an edge that is itself selected
- d9db7e362c | src/ui/viewport/Viewport.tsx (bodies/tint) + viewport/scene.tsx | Combine's live preview shows what the operation does: Join draws the joined body in the selection colour, untinted; Cut draws each tool body whole as a red (preview_cut) see-through ghost with an opaque outline in the same colour, a kept tool too; Intersect draws the tool material it drops as yellow (preview_new) ghosts; ghosts are depth-tested, never drawn through bodies; a picked body under the live preview is not lit as a selection
- 8c0bbbfaaf | src/ui/viewport/Viewport.tsx | a right-click the web browser takes for itself (Firefox Shift+right-click, which never fires the page's contextmenu event) opens no NuoCAD menu under the browser's: the viewport opens its menu on pointerup of button 2 only if a contextmenu event arrived for that click, else the status line says "The browser took this right-click and opened its own menu. Right-click without Shift for NuoCAD's menu."
- e652629c59 | src/ui/viewport/scene.tsx (Origin) + src/ui/prefs.ts + dialogs/prefsPages.ts (Design page) | new pref origin_plane_scale "Origin plane size" (Design > Origin, slider 0.5-4.0 step 0.25 shown as 50 %-400 %, default 1): scales the XY/XZ/YZ squares drawn and picked; the origin axes keep their length; a stored value out of range reads as 1
- 56befc4b8d | src/ui/viewport/scene.tsx | with two or more regions of a sketch picked (Extrude Profiles), their outlines draw over the fills in the sketch's own line colour so the line between them stays visible; one picked region looks as before (verify NuoCAD's fill/outline order)
- 1b097a2f1b | src/ui/dialogs/extrudeArrow.ts | formatModelLength (free drag) writes 12 significant digits with trailing zeros dropped instead of the raw float: 2.8000000000000003 -> "2.8 mm", 0.1+0.2 -> "0.3 mm", 123456.78912 stays; 0 and -0 -> "0 mm"
- 0b33e6984a | src/ui/viewport/ExtrudeArrow.tsx + src/ui/keys.ts | (with dfd636d9 handle-drag undo) typing while the mouse button is still held on a handle forgets that drag, so Ctrl+Z never puts back the values from before the typed one (the rebound-key and spline-fillet parts wait)
- 05f94edfe1 | src/ui/viewport/scene.tsx | EdgeHighlight kind 'hover': the core of the edge under the pointer goes from 2 px to 3 px (HOVER_EDGE_W 3.0), in the theme's hover-edge colour inside its halo (NuoCAD now: black 2 px core in a 5 px halo), so it stands out from the 1.3 px model edges
- 3c60b5d424 | src/ui/viewport/camera.ts + scene.tsx (Origin) + Viewport.tsx:96 (planeSize) | in perspective, size the origin planes, axes (and their pick size) from the half height at the origin's own depth, not the target: halfHeightAt(p) = max(distance + dot(target - p, back), distance*1e-3) * tan(fov/2); orthographic unchanged; a target at the origin keeps today's 15% of half height
- a4ccd009b8 | src/ui/viewport/menus.ts + src/ui/viewport/Viewport.tsx + src/ui/shell/AppBar.tsx | on macOS (prefs.ts isMac) menu rows show shortcut keys as Cmd+Z, Cmd+Y, Cmd+N, Cmd+O ... instead of the hard-coded "Ctrl+..."; keys stay Ctrl elsewhere
- 5d61285c99 | src/ui/viewport/scene.tsx (body edges, Shaded with edges) | a body whose screen-projected bounding box is <= 2 px across (min of rect width/height, or the span normal to any projected box edge; THIN_BODY_PX = 2, the 1.3 px edges would cover it) is drawn without its edges in Shaded with edges so its face colour shows; a box crossing the eye plane keeps its edges
- 2f76001ebf | src/ui/viewport/scene.tsx (sketch profile fills, lines 465-482) | while Extrude is open, picked profile fills (rgba(26,84,167,0.55)) and the hovered one (rgba(75,129,253,0.19)) are drawn through a body that covers them (depthTest off, an x-ray pass), so a profile on a plane inside a part stays visible; NuoCAD already picks it (profileUnder), it is only hidden by depth testing (the coplanar-face and Select Other parts wait)
- 81546f1c98 | src/ui/dialogs/extrudeArrow.ts (valueBoxRect, clearOfDialog) | Extrude's value box goes past the arrow tip along the arrow instead of at tip +(14, -12): placed at tip + u*(ARROW_TIP/2 + 12) = 22 px along the arrow's screen direction u, pivot left-centre (pointing right), right-centre (left), centre-top (down) or centre-bottom (up), nudged 4 px along u (up to 16 times) until clear of the arrow's grab area grown by 12 px (ARROW_BOX_GAP); clearing the command window then takes the shortest one-axis slide that clears everything, not the first side tried (#25902)
- 2b8c22bf60 | src/ui/viewport/scene.tsx + src/ui/sketch/SketchOverlay.tsx | while a sketch is edited, the other sketches draw faded (alpha × 0.35, OUTSIDE_WORK_OPACITY); hovering another sketch's geometry highlights in sketch_projected instead of hover_profile_edge; a drawing snap onto another sketch's point shows a 4 px filled dot and a 6 px ring 2 px wide in sketch_projected, and the cursor ring in sketch_projected
- d3c1f7d1cf | src/ui/viewport/Viewport.tsx (bodies tint) + viewport/scene.tsx | a body a feature changes that loses volume (an extrude Cut or Intersect, a cut Combine's target) shows the new faces the feature cut in the cut colour (preview_cut token, already generated, unused), opaque and depth-tested, rest of the body as itself; no see-through ghost of the old shape; NuoCAD now tints the whole changed body preview_add
- 9866ee8c84 | src/ui/viewport/Viewport.tsx | Fillet (and Chamfer) previews never use the cut colour: the round is tinted as new surface (preview_add), the rest of the body as itself
- e146e91f18 | src/ui/viewport/Viewport.tsx:405 (middle-button drag kind) | Ctrl/Cmd+Shift+middle drag zooms (drag kind "zoom"); Shift+middle still orbits, plain middle pans
- af534b01cd | src/ui/viewport/scene.tsx | with 2b8c22bf's fading, a faded sketch keeps its conflict colour (and lost-projection colour, once ported) unfaded
- f9ea809a35 | src/ui/viewport/menus.ts (emptySpaceItems) | right-click on empty space adds "Measure" (icon measure, key I, runs inspect.measure) right after Fillet, before the Undo/Redo separator, as the face menu already has
- 79ff11337a | src/ui/viewport/Viewport.tsx (sketch menu) | (with 2243b72a) 'Switch to Radius/Diameter' is one row of the view's menu while placing, never the whole menu
- 68ef4f09b7 | src/ui/viewport/navMenus.ts (Display > Grid) + Viewport.tsx (Grid) + Dialogs.tsx (palette Sketch Grid) | while a sketch is open, Display > Grid reflects and toggles that sketch's own grid (per-sketch Sketch Grid option, upstream sketch.options {grid}) and leaves the global Grid switch unchanged; NuoCAD always draws the open sketch's grid and its palette Sketch Grid box is disabled
- 78ca0b34ce | src/ui/viewport/scene.tsx (with the 5d61285c thin-body edge mask) | the thin-body mask is recomputed only after the camera has rested 200 ms (REFINE_STILL_MS); while orbiting/zooming the previous mask is kept
- 25ed4baad2 | src/ui/viewport/camera.ts (anim) + gestures.ts | a pan or zoom during the glide to face a sketch no longer cancels it: the animation carries the pan offset (in the view's frame) and zoom factor and ends exactly on its direction; only an orbit stops the glide where it is (NuoCAD: any user navigation cancels)
- 2a82faca56 | src/ui/viewport/Viewport.tsx (sketch menu) | (with 9d4d7932) the Arc Length Dimension row shows no shortcut key

### Browser and timeline (src/ui/shell/Browser.tsx, Timeline.tsx) (29)

- 25ad6c7266 | src/ui/shell/Browser.tsx | Features rows built from a profile sketch get a 20 px sketch button (14 px icon) right after the name that opens that sketch for editing (Edit Profile Sketch); upstream's Browser Suppress/Unsuppress, Roll Back Here and faint rows behind the marker wait for the history marker and browser actions (`timeline.suppress` and timeline Suppress/Unsuppress landed 2027-01-01)
- 3918f23c3d | src/ui/shell/Browser.tsx | a Features-folder row whose feature made bodies that exist now (an extrude making a new body; not a fillet or a join that only changes bodies) gets an eye like a body row's; clicking it hides or shows all those bodies (rows without such bodies keep the empty eye slot)
- d0c594d311 | src/ui/shell/Timeline.tsx, src/ui/shell/Browser.tsx | the feature that made the face under the pointer or the face picked in the viewport is lit: its timeline item shows the hover fill, its Features-folder row gets the 3 px lit bar; a face resolves to its own creator feature (the cut, not the body it cut), an edge or vertex to the feature that made its body; a new face/edge pick scrolls the timeline strip to that item once (NuoCAD lights nothing from the view today)
- 83ac98ac76 | src/ui/shell/Browser.tsx, src/ui/dialogs/Dialogs.tsx, src/ui/dialogs/prefsPages.ts, src/ui/prefs.ts | new preference "Origin plane names" (segmented choice "XY / XZ / YZ" or "Top / Front / Right", default XY / XZ / YZ) on the Appearance page, with the note "Names shown in the browser, dialogs and lists. Top is XY, Front is XZ and Right is YZ, with Z up. Commands, scripts and saved designs keep XY, XZ and YZ."; the Browser's Origin plane rows and dialog selection chips (plane picks) show the chosen names; ids and commands keep XY/XZ/YZ
- 261d00fbb2 | src/ui/shell/Browser.tsx + src/ui/shell/Timeline.tsx + src/ui/prefs.ts | a sketch's icon takes its solve state's colour: token sketch while under-constrained, sketch_fixed when fully constrained, error on a conflict, default for an empty sketch; tooltip "N degrees of freedom" / "Fully constrained" / "Constraints conflict" / "No geometry yet"; preference sketch_state_icons (on by default, Sketch page)
- af9772fb3c | src/ui/shell/Browser.tsx | a body row's tooltip names its kind: "Solid body" (the mesh_body icon and "Mesh body"/"Surface body" wait for mesh import and surfaces)
- 54b07d3e0b | src/ui/shell/Browser.tsx | a Features-folder row whose feature failed shows the error icon at the row's end (a feature built with a warning the warning icon), the message as its tooltip; a closed Features folder carries the worst mark of the features in it (suppressed features none)
- 1754318df7 | src/ui/shell/Browser.tsx, src/ui/prefs.ts, src/ui/dialogs/prefsPages.ts | the eye moves from beside the fold arrow to a column at each row's right end (19 px wide, kept clear of an overlay scroll bar; the label ellipsis stops 4 px short of it; the eye's Show/Hide tooltip shows at the eye); the slot after the fold arrow shrinks from 18 px to 10 px; new preference "Eye next to the fold arrow" (browser_eye_left, off by default) restores the old place
- dfdad35d08 | src/ui/shell/Browser.tsx + src/ui/shell/Timeline.tsx | with Extrude open, a plain click on a sketch row (or a sketch chip in the Timeline) fills Profiles with every profile of that sketch (an island inside another profile's hole left out), instead of only changing the selection
- ffbaf292f0 | src/ui/shell/Browser.tsx | press an eye and drag up or down over other eyes: every eye passed takes the first eye's new state (shown or hidden), the whole drag one undo step; within 24 px of the rows' top or bottom edge the drag scrolls them 6 px a frame; a plain click unchanged; eyes under a popup or tooltip take no part
- 05f30c1674 | src/ui/shell/Browser.tsx | (with the feature-row sketch button of 25ad6c72) the button starts 8 px after the name, wider than the click slop, so a click just past the name selects the row instead of opening the sketch
- 4424506633 | src/ui/shell/Browser.tsx | (verify: mostly in; NuoCAD already gives a body row its 3 px lit bar for a selected face or edge) also for a selected vertex, and the rows leading to that body (Bodies folder, root) get the same bar while the body itself is not drawn as selected
- 709133a27a | src/ui/shell/Browser.tsx + src/ui/shell/Timeline.tsx + src/ui/viewport/hover.ts | hovering a sketch or feature row in the Browser, or a sketch's Timeline item, highlights that feature's geometry in the viewport (hover colour), cleared when the pointer leaves; today only body rows have onHover
- e9f1b6fb97 | src/ui/shell/Browser.tsx + src/ui/shell/Timeline.tsx (+ Dialogs.tsx ExtrudeDialog) | with Extrude open, a click on a sketch's Browser row or Timeline item fills Profiles with that sketch's outermost drawn profiles (not the projected face border around them; without a drawn profile, the outermost of all profiles); today the click only selects the sketch
- 43fc161f2b | src/ui/shell/Browser.tsx + src/ui/shell/Timeline.tsx | hovering a Timeline item marks that feature's or sketch's Browser row (the row's lit state), cleared when the pointer leaves
- 034381c2be | src/ui/shell/Browser.tsx (editFeature profile refill) + src/ui/dialogs/calls.ts | a region is never sent twice: refilling an Edit Extrude keeps each resolved region once when two saved picks now name the same region, and the call sends unique profiles in pick order (NuoCAD's clicks already toggle, so only refill/preselection can duplicate)
- f55661b3af | src/ui/shell/Timeline.tsx, src/ui/shell/Tooltips.tsx | a feature item's tooltip shows the whole error message in the error colour (not plain text like a warning), every line wrapping; the name line above, intent and edit hint below stay as they are (Copy Error Message still copies plain text)
- fbf2238698 | src/ui/shell/Browser.tsx, src/ui/viewport/scene.tsx, src/ui/prefs.ts | hovering an Origin row (O, X, Y, Z, XY, XZ, YZ) draws that point, axis or plane in the viewport in its hover look, also while the Origin is hidden (shown only during the hover, eye and visibility unchanged, not pickable); NuoCAD's Origin rows have no hover at all now; new preference browser_hover_shows_origin (Design page, on by default; off: only an already-drawn plane lights)
- 9873f767b2 | src/ui/shell/Timeline.tsx + src/ui/shell/Browser.tsx | hovering a feature or sketch row in the Browser highlights its Timeline item (same mark as a viewport hover's maker), cleared when the pointer leaves
- 54125d7989 | src/ui/shell/Timeline.tsx | a right-click on a feature already in the selection keeps the whole selection (NuoCAD now always replaces it); outside the selection it selects that feature alone; with several selected the menu's Delete reads "Delete N Selected Features" and retracts them all in one step
- 4b074bf69e | src/ui/shell/Timeline.tsx, src/ui/prefs.ts | with several features selected (needs 54125d7989's rule that a right-click inside the selection keeps it), the feature menu's single-feature entries (Edit Feature/Edit Sketch, Redefine Sketch Plane, Export DXF…, Rename, Roll History Marker Here) are greyed with the reason "Select a single feature to use this.", Copy Error Message is not offered, Delete acts on all; new preference "Feature menus act on the whole selection" (feature_menus_act_on_selection, on by default; off: entries act on the right-clicked feature alone)
- 87472eb9cf | src/ui/shell/Browser.tsx + src/ui/shell/Timeline.tsx | (with 25ad6c72) the feature row's sketch button tooltip reads 'Edit Profile Sketch: <sketch name>', and the menu entries show the same text on hover (their label stays 'Edit Profile Sketch')
- ce32547ac5 | src/ui/shell/Timeline.tsx | a sketch's timeline item lights (hover/selected style) while its curve, point or profile is under the pointer or picked in the view (upstream does the same already for the feature behind a hovered/picked face or edge, which NuoCAD also lacks) (#25290)
- 68192bb4fc | src/ui/shell/Timeline.tsx | a point, curve or dimension picked while a sketch is open lights that sketch's timeline item (picks of the open sketch name no sketch: they mean the open one) (#25352)
- e7c81878a8 | src/ui/shell/Timeline.tsx | picks of the open sketch's curves/points/constraints remember which sketch was open; after Finish Sketch they stay selected but light that sketch's item only while it is the open one, so opening another sketch does not light it (with 68192bb4)
- 11e0871e98 | src/ui/shell/Timeline.tsx (sketch menu) + src/ui/shell/features.ts | a sketch's right-click menu gets a 'Used by' submenu: one entry per feature built from the sketch (profiles, paths, points) in timeline order; picking one selects that feature (as Find in Timeline); disabled with a reason when no feature uses it; reads feature inputs only, no evaluation (#20405)
- a4b37024b1 | src/ui/shell/Timeline.tsx (sketch menu) | the 'Used by' submenu sits right after Edit Sketch (with 11e0871e)
- 782032a0d7 | src/ui/shell/features.ts (ICON) | an Extrude whose operation is cut shows the icon extrude_cut (a pocket sunk into a grey block, Extrude arrow turned down) in the timeline and the browser; New Body, Join and Intersect keep extrude (icon artwork comes in at the pin move)
- b570714598 | src/ui/shell/Browser.tsx + shell/Timeline.tsx + prefs.ts/dialogs/prefsPages.ts | new Preferences > Sketch check "(-) and (+) before sketch names" (off by default): under-constrained sketch names show "(-) " and conflicting ones "(+) " in the Browser and History; fully constrained and empty sketches keep the bare name; rename and search use the plain name

### Preferences, keys, styles, commands and other shell files (35)

- c50f5364c6 | src/ui/styles/dialogs.css (.chip) + src/ui/dialogs/Dialogs.tsx Chip | three selection-field looks: active = accent border (active+filled: selected fill, selected ink); filled but inactive = quiet neutral tint (control fill mixed 6% toward ink, border = control border mixed 35% toward ink, text = ink) instead of a solid fill; empty inactive = plain. Today (since 2026-12-21) every filled chip (Combine target/tools, Extrude profiles/Target Bodies, Fillet edges) has the solid `--color-primary` fill, active or not, and the active one adds only a `--color-ring` border and glow. Port the three states in the theme tokens: the quiet tint as `--color-card` mixed toward `--color-foreground`, its border as `--color-input` mixed toward `--color-foreground`, the active+filled fill from `--color-primary`
- f25a8e6abc | src/ui/tooltip.ts + src/ui/shell/Tooltips.tsx | in toolbar drop-down menus each newly hovered row waits the full 500 ms delay (no 200 ms grace carry-over from the previous row's tip), and the tip is placed beside the drop-down (right of the menu, level with the row) instead of under the pointer
- 2ae13ba9cf | src/ui/actions.ts (start: edit.undo/edit.redo) | Undo and Redo (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y, app-bar and context-menu Undo) with an Edit Feature dialog open (dialog.editing set) cancel that dialog first, then undo/redo, instead of changing the design under the open editor; while an editor is still opening they wait and the status line says so
- a985b8ee17 | src/ui/dialogs/prefsPages.ts + src/ui/viewport/viewSettings.ts | new Preferences row "Field of view" (under Perspective view): slider in degrees 15-90, typed or dragged, whole degrees, enabled only while perspective is on, default 0.6 rad (~34 deg); changing it scales the camera distance by tan(old/2)/tan(new/2) so the target keeps its size (perspectiveFov exists in viewSettings, no UI yet)
- 63923da2ca | src/ui/file.ts (open) + src/ui/viewport/Viewport.tsx fitView | an opened design comes up at the home (isometric) orientation, framed and centred, instead of fitted at the angle the previous design was left at; a fit asked before the viewport has a size waits and retries (up to ~120 frames) instead of being lost
- aedbf0b1d4 | src/ui/dialogs/prefsPages.ts (Design) + src/ui/viewport/ExtrudeArrow.tsx | new preference "Show values beside their handles in the view" (on by default); off: Extrude's canvas value box is not drawn, the dialog's Distance field takes the keyboard (text selected) when the dialog opens or after a pick; the arrow handle still drags the value
- 7228e218bf | src/ui/prefs.ts (persist) + src/ui/dialogs/prefsPages.ts (snapshot) | while the Preferences window is open, storage keeps the snapshot values (what Cancel restores), not the live unapplied ones; Apply re-baselines and writes; OK writes; settings the window cannot change keep saving live (today setPrefs persists every change at once, so closing the tab with Preferences open keeps unapplied changes) (verify: may be a deliberate web divergence, cf. onOtherTab)
- 5281734a22 | src/ui/styles/dialogs.css (.btn) | button hover/press feedback: accent buttons (.btn.ok) mix their fill 12% toward the ink colour on hover and 24% while pressed; normal buttons take the hover token on hover and the selected fill/ink while pressed (Space/Enter held counts as pressed); ink switched to the best-contrast option when below 4.5:1. Since 2026-12-21 the hover half is in (`.btn` takes `--color-accent`, `.btn.ok` drops to 92% opacity) and the theme engine's contrast repair covers the ink rule for derived colours (a theme's own explicit foreground colours are not checked); what is left is the pressed state and that check, in T3 Code's Button terms (`.btn.ok` at `--color-primary` 85% as its `active:bg-primary/85`, `.btn` at the accent fill), with Space or Enter held counting as pressed
- db3558d820 | src/ui/prefs.ts + src/ui/dialogs/prefsPages.ts | face stops are in extrudeArrow.ts (#2398); missing is the Tools preference "Extrude arrow stops at faces" (extrude_arrow_face_stops, on by default; note: "Dragging Extrude's distance arrow stops at flat faces parallel to the profile ... Off: the arrow moves in round steps only.") gating the stops in src/ui/dialogs/extrudeArrow.ts
- 3c4b336080 | src/ui/prefs.ts + src/ui/dialogs/prefsPages.ts + src/ui/sketch/reference.ts (lineTypeParams) | new Sketch preference "Project references as construction geometry" (off by default, user-level): Project, Intersect and Include 3D Geometry make construction curves (still linked) even in Normal drawing mode; sent as construction: true
- 0c0ac5faca | src/ui/keys.ts | PageUp, + and = zoom in (camera distance / 1.25), PageDown and - zoom out (x 1.25), about the target, once per press (key repeat ignored), not with Ctrl/Cmd and not while a text field has focus
- e864b3346b | src/ui/dialogs/Preferences.tsx | a setting's help text (now only a row title tooltip) gets an (i) icon that opens it in a popover on click, Enter or Space, closed by an outside click or Esc; hover tooltip stays; the icon is a button labelled with the help text
- 9e94d47d61 | src/ui/styles/dialogs.css (.prow.revealed, .prow.current) | the outline around a revealed or current Preferences search result (.prow.revealed/.current, now 2 px `--color-ring` at outline-offset -1 px, inside the row) is drawn outside the row, grown 4 px left/right and 2 px top/bottom, so it no longer touches the checkbox or the label's end (the help-icon half does not apply: NuoCAD keeps help in the row tooltip)
- cee60b2119 | src/ui/keys.ts, src/ui/shell/Browser.tsx, src/ui/prefs.ts | while the Browser has the keyboard (the last click was on one of its rows), Down/Up select the next/previous selectable row (from none: the first/last; Shift extends a range from the anchor) and scroll it into view, Left folds an open row, Right unfolds a closed one, Enter opens it (edit), and the arrows do not orbit the view; new preference browser_arrow_keys ("arrow keys move through the Browser", on by default; off: arrows always turn the view)
- 48b8ceac0b | src/ui/prefs.ts + src/ui/dialogs/prefsPages.ts (Tools page) + src/ui/actions.ts:207 | new Tools preference "New extrude distance" (extrude_start: Fixed (10) default / Last used / Custom, with a length field "10 mm" enabled only for Custom; help "The distance a new Extrude starts with: 10 in the design's unit, the distance of the last new extrude you applied, or a length you type. Editing an extrude leaves its distance as it is."); Last used remembers the distance of the last new (not edited) extrude applied; an unusable value (none yet, zero, unreadable) falls back to 10 mm
- f51d6ed642 | src/ui/prefs.ts + src/ui/dialogs/prefsPages.ts + src/ui/sketch/annotate.ts | Sketch preference "Hide design units on sketch dimensions" (dimension_hide_design_unit, off by default; note "Leave the design's length unit out of dimension labels. Input fields still show units and angle labels keep degrees."): canvas length labels drop " mm", also before a driven label's closing ")"
- 950237b39f | src/ui/prefs.ts + src/ui/dialogs/prefsPages.ts + src/ui/sketch/SketchOverlay.tsx | Sketch preference "Show constraint glyphs only for selected geometry" (constraint_glyphs_selected_only, off by default; note "Hide other constraint badges until you select a sketch point or curve. Constraints with errors stay visible."): on, a glyph shows only for a constraint on a selected curve or point (a selected point also shows those on curves through it), a selected or hovered-picked constraint, or a failing one
- 0c04e7fcf8 | src/ui/prefs.ts + src/ui/dialogs/prefsPages.ts + src/ui/viewTurns.ts | Sketch > Opening and closing gains "When opening an existing sketch": Current behaviour (default) / Last view, including Cancel / Last view from Finish only; the camera left at Finish (or Cancel) is remembered per sketch for the open design (not saved in the file); new sketches open as before
- 4c3586d219 | src/ui/viewTurns.ts | with 0c04e7fc: a remembered sketch camera is forgotten when its sketch id is reused (sketch.create), and pruned after undo, redo or delete and when the design is replaced
- fd88010042 | src/ui/actions.ts:214 (solid.fillet openDialog radius "2 mm") | after a new Fillet is applied, the next new Fillet dialog in the session opens at that radius; the first is still 2 mm; Edit Fillet unchanged; not persisted
- 8ff9f490bd | src/ui/prefs.ts, src/ui/dialogs/prefsPages.ts, src/ui/store.ts | new Design-page preference Origin: Shown (default) / Automatic / Hidden sets showOrigin for a new or opened design; Automatic shows the Origin until the design has a body; a design whose Origin eye was toggled by hand keeps that (NuoCAD has no Origin preference yet)
- 1cc54df89c | src/ui/dialogs/prefsPages.ts | (with 8ff9f490 and 95f791f6) the Origin preference is labelled 'Origin visibility'
- 8bf81ade84 | src/ui/actions.ts | finishSketch/cancelSketch close a sketch-only dialog left open (Offset, Intersect, sketch Pattern) instead of leaving it with a refused OK (verify: NuoCAD does not close it today)
- 60cbebff6c | src/ui/actions.ts | startsASketch: a SKETCH › MODIFY command's key (Trim, Extend, Break, Fillet, ...) outside a sketch no longer opens Create Sketch; Offset's still does
- 1ba4f3a0d5 | src/ui/commands.ts + engine | Horizontal and Vertical are added to the SKETCH › CONSTRAINTS drop-down only (the combined Horizontal/Vertical button, gallery and menus stay); Horizontal or Vertical on a line running the other way first turns it to that direction keeping its length (about its middle, or about a fixed end)
- dfd636d96d | src/ui/keys.ts + src/ui/viewport/ExtrudeArrow.tsx | Ctrl/Cmd+Z while the Extrude dialog is open after arrow drags puts the dialog's distance back to before the last drag (also with the keyboard in its value box) instead of running edit.undo on the design; Ctrl/Cmd+Y re-applies the drag; typing or a click that drags no handle forgets the drag history, and with none left the keys undo/redo the design as before
- 7965f34d83 | src/ui/commands.ts | S box search (searchCommands/matchScore, upstream shortcut_box.rs command_score): a query longer than 3 characters keeps a label/id/tab/panel match only when matchScore >= 500 (prefix, word prefix or substring); otherwise it scores 450 if some word of the text (split on non-alphanumerics), within 1 character of the query's length, is at Levenshtein distance exactly 1 from the query, else 0; queries over 32 characters score 0. Scattered-letter matches stop showing ("fillet" no longer finds Delete Settings Profile, "mesure" finds Measure, "ppl" still finds Press Pull). The closest() did-you-mean limit (no suggestion under 3 chars, distance <= 1 for 3-4, <= 2 above) has no NuoCAD counterpart
- 1f0450b621 | src/ui/actions.ts | Extrude started from an open sketch takes that sketch's profile (its only one), not defaultProfileSketch's later unused sketch
- 98b7adccc3 | src/ui/actions.ts | Extrude started from an open sketch keeps the profiles selected in that sketch as its Profiles after the finish (today defaultProfiles ignores the selection) (verify: whether NuoCAD lets a profile be selected while sketching)
- 47b9f76a29 | src/ui/actions.ts (edit.undo/edit.redo) + src/ui/dialogs/bodyPicks.ts + Viewport.tsx dialog clicks | while a feature dialog is open (Combine Target/Tool Bodies, Extrude profiles and Target Bodies, Fillet edges), each pick from the view or the browser is recorded: Ctrl+Z puts the picks back as before the last one and Ctrl+Y re-picks it; only with no pick left to take back do the keys undo/redo the design; typing in a field forgets the recorded picks (fixes a dialog left naming an undone body: "unknown body")
- 08f804f84e | src/ui/keys.ts + src/ui/sketch/ToolOverlay.tsx | Ctrl+Z / Ctrl+Y (Shift+Ctrl+Z) in an unlocked live dimension box of a drawing tool run edit.undo/edit.redo instead of the field's own text undo; after Undo/Redo the Line chain rejoins and the Length box gets the keyboard back (#26206)
- c3f9b47e2b | src/ui/actions.ts (finishSketch) | Finish Sketch with a spline tool holding 2+ points first adds that spline (as right-click does, finishSpline); if the command refuses it the sketch stays open with its points; fewer than 2 points are dropped; Cancel Sketch still drops it
- 95f791f69a | src/ui/prefs.ts + dialogs/prefsPages.ts (Design page) + store.ts (showOrigin) + shell/Browser.tsx | new "Origin visibility" preference Automatic / Shown / Hidden: Automatic shows the Origin until the first sketch starts (its feature exists, also while open) or the design has a body, and shows it again on cancel/undo/rollback; a Browser eye toggle in a design wins over the preference; note text "Automatic shows the Origin until the first sketch starts or the design has a body..."
- 2c5c29b226 | src/ui/prefs.ts (with 95f791f6) | Origin visibility defaults to Automatic (also for unknown saved values; a saved false stays Shown); note: "Automatic (the default) hides the Origin as soon as the first sketch starts or the design has a body, so it is not in the way while you sketch; Shown keeps it visible..."
- 2beabe2609 | src/ui/keys.ts + src/ui/actions.ts (edit.undo) | Undo (Ctrl/Cmd+Z, any key bound to edit.undo) while a spline is being placed takes back its last point via undoSplinePoint() instead of undoing a design step; NuoCAD does this only for Backspace

## WAITS (4134)

71 features NuoCAD lacks, largest first. Each group lists every commit (sha10) so the list is complete.

### Drawings (2D drawing sheets, views, PMI on sheets): 334

Examples: 919f54a23e, 5a5a98ee80, c482dab4a1, f5bfd6d1f2.

<details><summary>All 334</summary>

919f54a23e 5a5a98ee80 c482dab4a1 f5bfd6d1f2 a09c24e9bf 0952686c1b d5fd14135f 2f483a00c0 ba69e5488c 057ef5f822 08cd8d6442 ef40450c9b c86e62f852 5ae3658d7c 857e05c71c cc4875a293 96bb41c480 b3af8346cf 855ce28fda ed154a1f30 f50edc1ed0 f1153f462d bbac52e3f4 13f2c2aa71 6e4d6d0151 985f99fc54 416458942d c99ab52479 a20b0b8c62 30d31982db 3eff12a562 22b5ce8cb9 bf5283c70e 867a6b98e0 ed8c169202 b0862e371f f5b9cffa78 49899a80d4 0b76d879a0 e069e4e107 e56cb79135 89058dc11e 2d525bfd9f 232efd2051 999a25e14a 7d1176dcaf 735d7a90cb b9576f5f15 37778dfcb7 767889cdca 677e59ce81 2cc7b66641 ade6640492 90e160cc29 10ec86b541 880117e9da 9bb6559c70 646d23a7cf c8b9e38a1c f08ea92c82 9525dd52e9 42fad440a3 6986c6091c af2f9e29da f6c35f8956 a0eec70c02 f4924f07ce 06ed2752c2 f44e3edc93 4711df6a80 ba0cbf7353 707575bd20 803a79a04a dee346b036 d7f06c5c77 53e307dfef b319f214b1 9c29fed478 f95673a53c c9d9fc0bbe 86a955f6df cfae1933d4 8ceb291f19 1a2eef29c7 30f970e49e 7fa25f850e e8e9bf0e3f 895e6b8729 eac0c1e8bb 3a0ab36fd2 fa51433b22 4d10cc95ac 8fea10051a edecb62fb7 46dafacb6f be1d00ab25 359f75154a 95ed35824f 61604aea0d f933ade5c3 4da01bcc47 aa8980645d 0153b73c38 78d06f4681 41d0444eca 906b5e8648 a3dc3571d3 f5aa87b5f4 4c2809d04e 716eaef8bb fa888cf711 71c7982d6a 7184507c57 7b3f3b10ae 4a57d97886 9db03c7211 fd56dd2802 ee673a19bf 3128a35eea a52da3a4d7 bafdf6b89f 2ef4393f36 ca243c75d0 126b6b6df0 7d4b8f7a7a abff3f841c 5021eb4c32 77cc0dcd0b 5b9a0ca4f9 fb8338d114 d754b6835b 2820e5d0ed 57a229ed99 f44f29c486 ad1530cef1 9ed786d4a0 67dec6b85d e370d5eaf4 ee24c11e1c 9a19e966e3 6ce2be57a6 83bb04f5fb b166558fcc 2ed2c1538d bae2d52966 9aa2ce47e7 34f907a10e f3d3076337 a794678b35 f13a529091 e6874ab62d 1e0528818c 5427f053b8 44ecbf4e8f 2b39597c86 a6c42afff1 64570cba2d e4712506be 347eb11d8c b6ad8259d5 c070c2ddeb b3a4d98a6e 066d450a6b fb2b624f35 f53ea32002 d958469d18 0b3cd3d21e bdcfb142ff d391518460 891ec2924a 0af0c3c00e 860aac63b1 3d5c58e832 200b4c82bc bf1f30ca42 1124d4aef9 7dfd3bfdf1 ab610ef892 c93a3333d5 09ab35b7fb 7221059248 91edead06d 9ee254b2d6 8b56be1140 f18e46659a fb02f4fa84 23b7da856b 3534238a16 2f561961c5 b0799add06 898c8e781d deb2b6fefc c7ab6ec1bf e511d23e1f bbb8a4c111 4273332957 55c06436f8 de73e8df21 167b86c673 0fe397b60e 941f2e30b2 c75374befa 9a3ba201ff 201019e422 30996e0880 fe95fda1ae 763752a271 976a2fc288 8949b52f80 b57f067256 d448baa26c fc1f5ee91c 6ba7c3782b 664c812613 59b16bed43 b0bbb02bea efae6c5770 e8228588c1 9d0fd282cc 411245108e 8c5696cba6 c46ee02f76 44162ea54f 2a512d1d50 8b570e81f3 7e22b3e266 21f37b3252 38a79db9fc fb1ac39775 4c411d56a6 5230b8aea6 c7eabc5888 9cd9c87e4a ee9e55eefa b29dbb0335 b28dd41220 fe928a0752 6a3a20d719 48b2abfcec bc536f4b7e abb31718ca 8ebda2548f c7003d6cd9 eea6b03de0 6d195c40cf b942212c82 d0a4ab3a73 528b006c0a 12b4d0f3d7 96fe03812f f48020553c 236c16b9b1 50ddcfdc6f 5e08333759 e196caba5b 62e966474e 5a0760e566 34fd033f7b 36f2176d10 d7875636bb ce6cdb5be9 18abf0bd7c b63e80a0f8 a1961d779d d2e5c7ff65 efec3bb850 af26b534e1 a3b86e8d44 f7fcff78e0 e00fdcceee 21195099e6 75a8990de3 5af9d9dd17 cb629f7042 d2ffd77e0c e79d10c3ac 61ed228c87 3fdf825b82 73241a9249 b249575746 cfe4240843 1c04c66a00 7cd082bc8e 29cd5bca4c 9ad6c57c59 62514e2453 345b45cf40 000c157635 e4b582528c 3177359d52 0301822adf 6b3fe79cf5 722a8a3558 12079d2449 a7cc60e2d3 39d72eda9a ca9b978f34 5dd192f1d7 11f360a870 b43be63b4f 7a6a0c12f8 2799ae36a8 01ce9db1b3 1992eb1368 b942feec8b 83c152d3bb 1111be26aa e8f983d1ef f921e3de35 1b79a45019 925987b79e 6ea9dff97d b234dc624c fd526761c1 88165bd43a 688b219b5d 04715cdb2f 15dd4cbcfd 6ce489c5c9 d20c79a442 e01fb40796 f6cffbed65 4657f9211a c1750bc52e f44feda548 f4cfae8afd e7cfd6327a e70e9c41f4 4994daa408 3d7478a95b fd840d37bf 077e3a5b08 84cf9d39f4 cebc012948

</details>

### Components and assemblies (occurrences, insert part/design, linked designs, parts library, BOM, isolate): 334

Examples: aa8e8cf69c, 9be14db8c0, 87c9a37663, fbe778a1e8.

<details><summary>All 334</summary>

aa8e8cf69c 9be14db8c0 87c9a37663 fbe778a1e8 59cad5f0bb a3890b3bd5 ece2a8693a 262f5c61c0 e8eb7ee11a ebdc0bc07e 303fddb20e 110efa3598 30cb1238f7 dfa9afd39f bf1b09698c 8be7bb0201 a8e5bfca73 aae2c5e417 6fffd745fd 7b3d84fb33 462de5b9d2 da586bc048 3231f049d0 0dd8d9e5ec c1612e9234 89f1234f28 6f9788ccba 93d0298d25 dd6a91533d 5e0e168ae9 5a0abb8710 d6d6c7d9ee 699d730151 d05a114241 57c0121cb3 413c145c56 cdffdcbbef 4b1556d102 3c0d4e120e 0476154973 2e3448f348 e4a67d1e30 5c1aad8a09 6d83f95fba df4f9d3529 4a906699ee 7c89f7445f 13ab728d07 92af38e470 291d01f351 40ca4ce08c ef966d46a1 fe789b2669 42918fe51b 7418d72129 2f61a563ef e4f3656621 e54b379906 0e69276720 5d5e1208f5 c39966aae0 7081f99b1c 7cc64dbb3e 53a76b23f9 487a65d0ab 5f87e8ef82 cda6468a05 08060f4ebb 0f9254ec00 749e557db5 21f5b7a6c4 7c82746340 9f577118c1 9ac3158c71 69157f6be3 aea6295e84 31213045a9 49efdea291 3a0f49b09f 05ca08984b d8acc3d33c bcfb4b98ec c4c9aa1005 2f28645b92 65456619ca 858a8862ca 71bdbf7a07 6cf99fcbf4 7767ba622d 6b00edf329 646ecba48e c92ce785be 2fedba39a9 26d0bbb6b2 9757c0965c 9d0b8991f1 e5b7863681 2c9c01cd3e 7ffdd991ee 66ab91511e 505afd7ab1 cb96496a4e 9937b938f9 f9b81fea62 99d6631d79 8248458058 0cc95b291b 026e4aabc6 2a3f8ece18 73b21efe86 6621453fc8 e3f912ad32 15c08919e0 61139a450a 5b6cf1c876 a814fedace 83fef7d4ad 885e151c97 dfb8089be9 cd8be66c74 11cf48cca4 338427ddae cdfbc979af 9263691d9c db79837569 262dfd79c1 7c54fc1801 5034e5f802 1d13607419 4e80ff4606 84e2f3deb4 a863af44c3 86923bd9bf 3bab99c4a1 204afb7923 592cff913c 46ab96e6c4 7b6588f2c4 16f7ca4609 98ef67903f 05ba7ffa51 51fa7f68b3 e95dd76de8 f4fe6dd60c 8e1b1266cc f22f1668da 886590e7c9 4cd3a1fc30 fe2b00a2ce cb25210af4 a4f2ff10fb 4250898906 df850dd534 6fdc3dfee9 3fec7a48ac 7aad170e2d a555ceb01e 3f42e57dd6 100cbb95c3 2fa9237956 8e1fe6b223 9629c52e9f 55528724e6 18c7dd3342 2c882438c4 28cf54b784 211d6fb294 14465046ae 71fd9c1254 8b7094a7e3 a65547aae9 e82ea1577b 3de380a616 a74a1a772b 2f9823f5c7 52ce2fff0a ed93c5a7f5 d2b8346316 06283e8624 5c1f93bb35 5704893d2e 9e564c623c 6e71e9fa48 cec1a236a1 8a3ce5d56a 9bb99fa80c 1c1e807756 44547dd823 eac60d9b66 7c4b5126ca 3526eea569 17f3c7b18b 2d6c617dd4 238c7daff0 28a5a99a14 6010879227 a8be9d4f79 8a6208dfa3 acdc1460c3 85a6bf9e6e 3d47737832 ea34e79b2b 54d93b55a1 4899e588ec fa5a13e213 a1ecf10fdc 77d9d541a1 584d390055 073b9717bf 427b10b8db 3d1a97c55a 91c1297a6d 479c8cb39c c18b3c6835 01a50c276b 8a9e4dfb96 1117b245d1 d888c0b8b3 eae302c88e 0d84be68ab 6643a8f7ac f7a9214f3e cacf390f9a e8f514b137 c34b051ab6 321561d12f 145537e86f 3b9a340eb0 ccd329d826 2bfa01b3b5 a9ea84acac f6b6784eca a5c89e2d2a 76de9efb61 c52eaf3bc4 5749e089d1 823af591f2 3e4e18a154 811093476e 2df6418063 40ce19ab1a caa6e441fc 3ee9b66d07 19c0e4ffa4 8f91555d3d 5eba1c7b2c e85f0c2113 2d6a91a175 b80295783f defee66ed9 8146cb4966 2410acc549 8d1687b15b 8512547031 f0b6020cb0 994c4687df 393aabeb53 ee08073af0 ead725564f b31bfc7916 4e98e71e2c 5647d58a9e a42b0e5f55 26db4ef8c9 77e60c8cb5 566e898021 d8fc6e9ecc b0eebc1292 e1ee15b0bf 1e08899f61 be8afa68c0 3557275acb f94e833d4b 967f629505 b0a7c4f11f f9df7e39a1 f1a0428629 aeb7542bce 45c7b8d5f5 c26cb0b4f5 6a49dbc088 0beb8d08ed 15b53b5346 6634b6e282 67d897856b d539a9909a fa0d2de86e eadb6b576a af2e6388de 51a6b2bdc4 f60367cb47 ff52d91beb be16e712a8 534a8a8067 5931f4b8be d0f76d8d15 2e3aaeecf2 b4dc3b45f1 288db75da3 30fff5ffb8 3e51f769a2 fffeb71855 85dcfb9195 5c072512b0 9257ca9dc7 cfd9df5da6 84b38ad789 4e1a89baf5 0105794dd6 4cab41c89d 2ce90b4a9e ad77e8797b bae64ac209 3768d66198 2a4c25b92b 43c7021f09 e64119cec9 effff3b3df 00acfaaf89 08ac0cb0cf 7558a52502 1e00bcda91 99a5862734 b5d0768ae5 9307376508 17ff86773b dbe7b0cd0a 56428331f4 cd0b3cc5f9 b9dffc10c0 0ba1a9048f 00993a60e0 313b134bc0 af4013b108

</details>

### Plugins and plugin panels (panel runtime, extensions): 244

Examples: 669e14b3bf, 2167af4d63, ae346a7b24, 6f185d0053.

<details><summary>All 244</summary>

669e14b3bf 2167af4d63 ae346a7b24 6f185d0053 ade56c3b1e 655ac6091f 85a204d1cc 4d42de630b 38ab05eb08 3bb3a8ee51 31893de3f8 fc44207a02 530308020d 71e78a3dff 8fd0bf77a0 a85f0e3015 ecca296f05 f73a17902b 0ce4a77069 2b7b075c9b 40ca629618 296f12e21e 374359bede 8afe928781 f16c14b237 f90a749693 99b9878d8b 52aece6baf ef2a485560 4ef0213f9d f21cf6b3eb 099d04e1e9 cf51e29516 48547228d6 32fe59231e 2b070b47c8 e35bc3930b 5c2eb68dc0 36589483e8 fbe0eaa45c efbb462542 24c698ba10 5401db38a4 c7a3795c0d b31d57d2a0 f523fdf630 0301073f3e 4a0b6960b4 f97df37b83 898a697a28 532d3d7e86 06294ff88e 1ad099ff2f a1c6f550e5 7fa78d9592 cbf1b7a4ce c3f499cbb7 7f6a22e80c 82f65a2158 e692079f5d 87b658a03f 8d131e0155 32fafd96b4 244da88ea7 2fc5d25554 da7b6dc8e5 9431cacd41 75ffcf4e09 27e060c14c 5f5fe246e1 f82639525d 5dbfc7db5e 183290249c d1f51cbf1f 99f8af49ab aab383d180 9cf56d2c1d c291319781 ff8eaddac2 3969de2797 bad4ff6c64 d7e402765e 769bea6b0b 984b1ffcbb a1f8918c96 b7c0bf0a8a 7abd9f8efe c67d016a63 72ad500948 42751ed6ee 10240edafb 50320e69ff 00f1bdbb50 57608d5133 c60be5c7a0 72d71f9240 68fb87a1a1 407a970ea3 1c29574fa6 449c52ad66 750c3a81db 42e9df69e1 7fcc3cd916 61aea5decb 7a05e6bbe4 66744a4ff5 40ccdcdbe8 b5dd95b684 bfe89ab335 852661341c aea353ed37 1f34f0fc79 29887ba06c fe81b36c70 596074c6e6 050e90668e 29238d351d 95059114b2 05a1544945 967cea6cba c63843034a 66b761e011 1742808ef4 9701ea9986 d468d552d6 435a9ecfc6 5c3d6751aa 8d909b4976 f1131cfc5b c87d89c9be bc10e686f7 38f48d7d65 4f5647f385 6052e649c2 a6b9030e21 1833c24ae6 b5b26f0c03 c0ba4cbc61 3a83a9c2bb dfc6b4e26c 250f715a30 dba574f557 afcf85e966 5ac4bcb46c 69ac1e8bdd 6887ecd7a9 3a871b1fff 3360a91a15 5f8cf078e9 538be1051e 2ccd32c65d cdce039aa4 c2164e349f 72f2273f6d d18b4ade37 2c3f6ef685 94b6d3eaa0 de1cebeaf9 9dfaef3d84 aac212c8b8 c4c573bcc9 979d41fcf9 3996fc03e7 30719311a5 daf8c06f39 cab6c387bc 74de07a249 348dcc5643 f6a74ad88b 501654a8db 944c6c5e31 5f4c153f83 744fb788b2 377a4c46bb cbe2e94375 c961fcd50e 5fb5e4acce cc56ce1475 d9751d1f4b 4cc8d922d9 428d18a91f ec8e486a03 001aeec2cd cadda264c8 f08f7d11af c584da6112 2849b366d0 62d9c5f366 95dd0a05f1 e994fd0b9f d9e3edcd71 f09e8340a9 ff595b1246 362bca7e68 7ff963fba5 fa8d9e9f11 5058f43a25 ce6bac6d72 71eeacb42e 62eeff5f07 73960282ed 1bdcca08a6 b8e9c572f0 bb98d6dfdc 2b9cae9b30 951d62bc91 5cc3760b4d e71e348f04 3c5dbb39fe 5b8ca302f5 6623ba703b b52c3f02d6 96d3290582 52055c9e64 05433a9398 f90a29ad1d 32554a5770 e9e59ae6ac 1f7f2690ec 9d50885914 6e7360b6df d1b2223f7f a2bab406e5 b12d142cf3 1781f849bb 7f71354ef2 2a10001838 f817d901a3 ac2810befb a416af80af 8db2cf434b 5d44c90db0 442acd9f34 25e7071884 cf4d56ee3b 7fed6cfb6e 409725d0c1 57a112ac66 f1fbfd39a5 9cc1064882 162f7e5471 3e433dcd21 2d0e101733 b78a3dcbf0

</details>

### Assistant and agent chat (AI panel, ACP, voice to agent): 221

Examples: 128692da0c, 38d7ea4198, dfde1e032d, 093571cfe4.

<details><summary>All 221</summary>

128692da0c 38d7ea4198 dfde1e032d 093571cfe4 92dc6bc987 4355d117ef ffbeb42b5c b01f361edf b55f30959d 97cce94a1c 9a7b657fdc 1dba7f7f04 52f0b52b45 666356dba0 6a7275a5af ad23882080 6e67ae34b0 9fdf153054 063f481ea0 28b7ae007d 70d39bb4f3 15f74b7981 c2ea096abb b1c132bc9a 23587433e2 ffbf9836cc 98bfe1af9c d61ec60480 f1c2fc8804 0067dcab28 9b31d29443 776dfc9c18 3eb76a8b3b cb9b50b11e 6541a4e980 db7d40b5bd bace1a1228 28b47059bb 6b6bd26648 e27d17c421 d39fd6c397 06def2231d 8d6c45f640 3f98d90040 46edd8d749 5ab59e7c1b 541c63c341 4d2691e636 d92923a964 eaf8f27a7f ff6ca84915 47121d5287 b653486d10 fc3c3741ac c6ba960e47 2e0e4815f1 1449d50420 017c47a402 4647e30acf a3dcc9ca55 0e5e689f7c 91c10128e1 722b3bf40e ebf6277d08 2eab74329c f38de36dd9 078ef6eb0c f5ca4b5e53 acdd8d964c 0fea50593b fd7c1868c2 b412b6c871 d06780b306 b97e2cb214 3c5e8fa9a9 efee158b36 19b8cc73f3 7a7e3ee493 ff6a3ccefc 0f93d19fba 9a649e7a82 bd66a6e9fb 04de6cec2f af9619c9af 12429b4ce3 fec216ce09 a979e868bf 608746e88f 9197953906 0a155df543 1723480dce 15c960ffe4 8e110697b2 3b3cfb2385 fa29850061 9716badf17 288777faee 22cde5cbc2 1a8a5d2645 b280612602 d34d449bfb 5d59859f65 4ed5e9954f 9e2c58a3e8 29724fff6b fd05d0906f 0278ec76dc 25e4c4ed65 402cea7e28 e850be9d31 6679242ad2 cd4d04d942 7f16d1cdeb 5ded76dc68 e4946a38c1 64d374e166 ed4e852088 75e4d4a9cd 000d4e5f09 89eb4e6eed d266ffc74c f909c669c4 9ecb473cc8 b92e977c74 b7a925bd2a 75b5dc6c1b 1759d2ca21 46864d7b75 8a86cde4ac 5a8a3d4f1b 5bbf9e59da 368eae37c0 6f5b7cf2c5 ab56cfdcb0 acc44f8f89 aef23fe26f af28eaadc9 b4140b36db 524642ec57 2f0670fd31 81065f58f0 d23a8272e9 564713f661 d0ef277099 534261d84a 75a57397c5 1614853496 ebc2638dca 8ed9bc6adb 6ebe01b88e 5282bff0fb 6c9e71aeb6 422a93c7cc b05d5fe869 7297678c57 953ed44957 12f9b5d928 6009b3be4c 07bab9c639 6f7849f6e3 53cbb3e839 db063576b8 7e40fce35a 55b6b717d1 fba9bdba00 1a8d0f0d92 e38e524c76 aae2d71683 5f45f4f64b 325c0c4b3d f7c3cfd197 218c757c0d 62778edba2 d638a4ecb5 a0d230eff5 037b15111e 93dd039290 4ed7878eea 601d641f7f 55b9bd2905 c294516bf8 bc2ada400b 07fa84d74f f5efb786d6 9637106af1 8f478238d4 46ec63cd0f bd971e814f 631d67c4a9 4ac5013555 26e2492adc 3db37274bf 7fe0989cde c6b28c119d c61bbd5e73 31ecceea6d 3063e07c1d f873f41830 606bf257a2 e78a0344a1 d10747a15f 0ea985d033 1ab4ef56c0 f346ccf23d b6ed0a18b0 1096820615 5b3fff2895 1c469c5dc4 42f7ba7d01 898fdfa504 222731a5e5 0915fc0c87 12a82fe620 27dd7be846 cd1a13e9ad 7e8af503be 7af0d76957 c54570796c c5b92eacfa 0543782472 3e2fe490bd

</details>

### Motion study, joints and contact: 152

Examples: 348bbc1dfa, 06af6e1107, 2151bc0497, bf1886e90a.

<details><summary>All 152</summary>

348bbc1dfa 06af6e1107 2151bc0497 bf1886e90a 4ab612ea67 ddd65cc4bb afe06a1a3d 1885fa739b dadefec702 28e26209f3 3cdfec798f 5304294107 60b9e9d188 73f50d7bb4 61ada52984 a9b219bc9f 71598c0354 b2f5da6ca7 0678ec98c3 5524224222 eaf014eb54 c62e398778 f35dc6e1c5 d7ad752198 a187e8dd58 6a9318bd73 c481b24329 14a78595b2 637aa51746 24cb830e62 2fc2b6eae1 ddf81c7bce b9331082f6 182a59036b 280783a7ed 8af20b5e26 978681257f 0d444437e1 222c93cda3 08159dacc1 af90a90b03 3d45a52caf 32efab6cfc e4d28fd7af b19885b307 28ecf483a5 2e3afc80b9 a89230287e 7d544ed145 0ba6f7c794 fb1280ac4c 068e558926 18a8a4382d 5a10c14631 0717f2d93b 336c421e2d 6d03a38a2c 23c7b1008a 8433c0f604 1d7abf187f 48f95e5c2f d40124a3aa 9eed53f612 e593eff512 652289c16a 82449b8d61 c13815f5ec af94b42831 acf13be14e 7aa226af9d d9c2dd4484 b4b00457bf b1c7c073eb bcaff90b1a b9f65b2b6b dc401db43d 417ad92e00 9d2f5c4a92 c49fce5d5b 4a3d29e1cc 40c3aa6c96 015bb0fd6b 4786db4f0d 0b33ce7029 906d7a60e4 dfc44841e6 466e88892c a0cce8b334 4ba738e3e9 f0ec87ba7c 478025d531 16720d3617 10d5124cb0 4786bbbe84 6b7edb89c9 0a9e26c3ad 6b62e932c6 1eca5b73ae d5b1c6391c 41f5fad04a 37e8e8b016 360c84f8b0 03d31f67c1 1efa228997 62698c88f4 f62791b19b 57b2af869a 1228289518 81952fa6a8 b90c6175f5 082ec8ba51 90233ff12c 14a576d3bf 0b9d081c40 4a0e9b3c82 6546f309ff eb095e4cc5 3fb23382a5 e7c1e0e0a1 18f86a41a2 88742c7e4f a40d95463d 509735dc62 776a87e2d0 5bc6eb7ea4 c94ac4534c a219755fcd 3bd4b48d95 1f5c8b6787 9ec13c8920 4350ebb98b bc6899c093 137e5b1073 49b9a7bb9e a846a679f2 d02298c623 a795914eaf 2ab0ab7307 84abdd8081 36350f6700 73bc5a414f 09e0b40d1b 52847dddfc bb2995ec96 320e3949c4 fd754ba470 c67346343f 52e5a10e06 a0dbbfe182 cb77d959c5 bef14fce0b 7c252ac614

</details>

### Move/Copy, Align, Scale, Split Body, Mirror, Chamfer, Shell, Draft, Dogbone, solid patterns: 138

Examples: abdf9d79cf, 7c31631ea6, 65366ba131, 6c0fca30a7.

<details><summary>All 138</summary>

abdf9d79cf 7c31631ea6 65366ba131 6c0fca30a7 38dedcca3b bcb67cc2ec 95ba99d710 958ab867cd a735620aa8 99664a4d35 4f3ac07aec fd8ddc23b7 8251be9c06 c4538c53e1 7c013333db e64202417f bfb32cd6e1 40b1b70dec ceeff58a7f f0d305a783 7bb016e5e4 a44e3882e3 db361fa06e 7e2c0b35c1 c251fd5a9b 7d271b3252 0230074afb 961db8ac8d 9317b6fac0 b6aeff5c17 e21c78b940 de7b480dd9 3f34702ac8 a9f708f7ad 551bcca7e6 d75f43506a de099048cc 6b76656d00 ada921db0d 7f4587b15d 7ea036096e 1a5a49e936 eaaee49c2f 09a7d54b13 e7ad2366bf 8eeffb4393 f96cce1113 c71a6778f6 dcda6ae4c1 9bed62049d 44121e9468 13f4454903 6a5885b5e8 38f1a9ad9d 761f94cf60 1d66d4944b d294814c0a 270e96a7d8 2be90afe5b e5b5a918e4 c12fb6cd6e 24b6278013 77c8b27c00 8afc650b11 f02c9a2062 29e0f05352 b2b722d526 c1d1614116 a73e9f2fae e7ad15d3b8 af1f20b4eb 447703f8e4 eab2ad8216 5b417cc535 918ad4f9a4 1d8bc4b2e7 2babae3435 98061e41b5 e44818d3f3 9049612cad 71a573bd54 913a1e777c d92e36bd4b d352ea6e90 a41f047f18 974cafef38 ba10647145 365529988d ad3d77a0d1 1fb86ae753 d0fe8dd58e 7bab9cebf5 a91b6335fc 517984b83d cba831ab24 93f91b1be3 ca61c9cb21 8f4fb0f6b9 17b9209bb9 a12fa417ea 5bc0627c43 cfb02a0260 16948e8809 0991f51bb0 48e8773c65 60df04fbd3 18ea049b8a 05863a31f6 aba53117ee ae99bcc17c a0151e0781 1200d288fe 4b94339953 6fdc550707 8993ec7f4b 20454edef9 86f218cd7c f8ed5fb0e1 0669ad8550 9c8b9fe0b1 40b5b187d1 31ee7fd236 4410743387 ef08dc20b1 d779f7d0eb 94cedfc444 3dd466eb8e d74dc558a4 5522cfc410 71276b49db 842c182ef9 9b011df54d e24c1baa89 4c63fa531a 64d10a7d94 2de719f596 7932ced1b9 20b1ad0c1a

</details>

### Holes and threads: 122

Examples: face5e2d31, 52e5bc114e, 47285ccb88, 1d02a5f2d4.

<details><summary>All 122</summary>

face5e2d31 52e5bc114e 47285ccb88 1d02a5f2d4 98abb249c4 0478f7e401 1cbebe21bf ec1f78c6fa f9146cdd58 bf7979d4a7 0414de7b98 c019e2555c c9c063620a 07ef94e102 2396b6be05 92171bd79b 0debd9759f 46edecca67 0bb09d0b13 ada220bb24 005bbe6711 cbb1ab5a42 87400c80ef 32f791000d 12f5bc9252 4eca7c45f3 79452abdd1 c60cb4e7cf ecefe28846 169874efad 6050db12fa 4402b0d912 8c3ee62839 ac167c56bc aaa397f0d8 5cdcec1384 24e90b0236 97066c061b 93a4c4b246 e1dbe7acc7 a550f2e0ef 97201d3eb4 8afeb09d32 ba1999a6c8 4d264a8357 b7b4475d77 31e3bd3ac8 0f21839915 e5f5ec3ae4 a633922e11 0231acce1e 9844dd19e2 c9e0d04b4c 2f9e0886dc d69e14f80d 0e64fdf9ef 889316e95a b0fcf7986d a1f03f21f2 668b99a472 147411a184 2a96423d3c f8b4dd04b4 627f8215dc 4b4447dfd7 a1f9293d36 3da61bd088 cd77dd0ef0 51adabb1d4 4b8bac4edb eef316456d f0ea277ac3 aacdb9e3b4 c4035c2a3f b5b5617978 2f4705da0a f8f6702d77 6087450844 48c1031bf3 e126475fef 5afc887b0d d968957217 b3719cab30 3c272d349f d557489979 6b252d1339 07223cd981 de939fceb2 ce96198b5c 86b384ee6e 65884cd6f4 02484e67df cc085d0044 f2cf8556c5 b53dbe4d45 e47de9bfa0 5ccd194c12 18a932339a 492957e64a a58d2bf33f d8570eb3ad 12e5e8cb53 513eb2998d 33e7a38aff cbd528f591 f1f1061f2c 3c19ca3c22 4d9121cb8b cfc0adcb28 70c1703fb1 8e0fc7cb5e bdaf51bd82 1b7228ce35 e8720cf565 ccbb423f96 2b9248f5f4 17360d9c2e 6b4ad30fe6 338a087bbc 32e63c2e0a febf46583f cf9e87056d

</details>

### Rendering, materials and appearance: 117

Examples: adc568a715, 18ca30a311, 4907429439, 96b3ebba54.

<details><summary>All 117</summary>

adc568a715 18ca30a311 4907429439 96b3ebba54 295d04932f 1781b4d323 18fe82ab26 0b2efd60b9 6f8ee10a86 59faca3850 2897d3b22e c1dee61482 14acdc2a6d 293ed5fab7 85a60c1af6 bdce595fb3 3ddd73728b a545f32113 09bf603588 40ff251e5f c1925bb219 bd8cb4e6d6 c688054db0 d2fcab8432 3cc10acafa 9509348320 884c47496b db0c25522e 295bd0e165 43a549d967 b227924be9 6d16fae4ed 2fdcc5ae49 c4a63a1d43 8691cefbbf edb7882815 068c46cf8b 3a70b43708 a2d42fdaec 39e4100773 ed2bafe7e3 3a4f7a1a1e c3c80adf51 9d468f900f 1c59721006 acb532e16e b532aa94b6 d5a1998776 e1f8775659 9e4e983e68 122f113570 6134f73fa8 3c63f96869 18ee82f772 786ed244fc fa98718820 3a7346429b 8f246b5e97 934fead1d7 a1b9c00222 f38f61cfac 6bed6891cd d87e0e7dbc 25e0bfe56f f9fc847ca5 96a1fff89b e41eb56140 75dde91e8f 16b8c011dd c6905f825c b2376f4757 01c26b65fa e4f563451a 80c7965f32 c2150fb063 b8f5791219 e8c0632766 8ef53136a0 af450a5f4c 80bc024c1a 9ee9d996c8 f34957e1ec 3f9d3d2109 a875dd40dd 4810bce3a1 253ee3f84c 5ad9335ad7 e17810b64d 2bc8a604cd b9939036fb 3932511db7 3d06b28889 c5d012c9d1 585fc12ad9 c0586269f8 ba34a40b41 d6756b22a9 97cad4715d 598c21efb5 67c54544ff be80ba429a e39da8a75c 6b6df05231 f19f393191 a8439c26ba 5878e25c9c 4c0b406282 1cc6338937 54d14d9f42 3d4c1cac74 298b3bf28a 1ff485ff52 89daea32a6 4392ba8eca 2448676d08 04c1e235b7 5357385662

</details>

### Weldments and frames (frame, end plate, gusset, weld): 113

Examples: 56f09f3993, 44b0056d48, 840062c991, e4b3994726.

<details><summary>All 113</summary>

56f09f3993 44b0056d48 840062c991 e4b3994726 00427e0ea1 c204da00c8 11c641f04b 11684d744e f69f94a7cb 61d9f010e7 e0687759ff f269ba5b53 ce393772fe 7c7b87af0a 2b1548c231 de63de88c6 80a5008618 76a2c93a43 f685dca055 604a2f9cdf ea5f58ccf8 7d9439c8d0 7cbc3ba6d1 98e5e67887 9dfe9adf36 a4a3e82d61 d137983e99 aa6c753573 a2cb2a10d9 92ae1d0823 4777b41e21 b47a1297be e3faf91d80 fcbbd7ed87 d9de3ad06c a54b460137 60e72df731 bc3bb3950e 808501fe96 731961b106 10a01c2666 b6c6dd5520 93ec2bdd9d ada56b5ef5 4c09b48ce0 05e4bddd00 092337cac9 9da1af3a6a 0619948b99 f938008187 e57940844e 5c6b2de51b e53a16be78 317c797554 fc93a9c8f0 50e1ae4586 69edf3a6ca 85dfe4c012 0b54d8b18f e6885476ef 02ecfa6fb7 5512aea55e 6397f88247 a97d603516 c7fbc947bf 070eecbd9f 24a22e6673 0a7a32be7f 1f2d6f9d58 d554db15f4 87c95111e8 7fec153e06 62fedc066a 3b4edefe4d 95319beb29 0fb085ad7e e895c986dc bb1f0cb61d 43ef109f80 5d1a5064c7 3c1ed2a471 05de88822f 150cf50d9c d45415e950 cb3c4541e7 8cda6df436 b37f7f988c e9052f7bb3 b9a25d6599 33e24cdc6f 3fb354fe5d bcfa18cfa4 37996bd4f3 24aee2d5f0 210cb30f82 41d52a157a 20cb6cef97 a95196e785 4c803c8615 c9776c6165 032e9ed283 a99ada20a4 6f305d16db 3ee3e41e26 0512ed2fd5 b971cfd06c 41ad131ad5 8ab1a99960 a6887ac936 017301f981 7d0ed0a82e b80f24f720 8771a2b306

</details>

### Construction planes, axes and points (offset plane, plane at angle, midplane): 96

Examples: bbc3aa4301, e4f11c8df6, c8314687fc, 6e63f8bd97.

<details><summary>All 96</summary>

bbc3aa4301 e4f11c8df6 c8314687fc 6e63f8bd97 e063a7778e bd44f6f496 f90b6116d5 ce72abacf9 a33619fd2b a8bc6b2945 708d5a149d 20cac7eeda ffac6fa316 a6a55b2569 68a4399ad9 a0dbd760b4 42b7892fa6 5f46248771 95dec905cd dc911ea384 e68c50a213 f790dc45a3 c4c6a2c623 8ed7517462 682b547d9b 69aeb32136 780dc81361 236c240ab7 7c0a8b0589 a32c809035 69726029a9 7c35f30400 79fac63c55 e62b76836b 56212dcd01 e9578e6bc1 05de2b7289 863540e92b 1fa3cf6721 c57efb5821 d05ce9c366 f3936436b1 05bccf45c4 5bcb89539a 9d83a66ea5 3e2e42345d 795d0d1501 781cea0a93 39e5f7ea59 f8c29e485c c74db8f940 9956565356 5262e0ad6d 5d749271af f6762f38f8 74fb8e420c 5eb5540b4f cbcd7f8829 fdc98a3770 16080c79e8 32f1ebbc68 982b9b700f 7a56e71b46 6ec9ea29dc 907e8a6b5f 86577fa6d4 cd8bf58cb5 a22a1d0d66 873876b7e7 23c4df3f5e 425c38a111 f51142edc0 f15a6b884e 2a94d01144 ff6892a893 4c8e653af6 42647cb8d9 5fa5bbd0a5 796b5e4c2a 17d6555447 872ffdc445 6886948f36 b2f75a0cdb 06fa8169d5 dfb18f1834 789ddf608d a0261625e8 a27fd344d2 ed1feef9c7 55b559effd 542f26135e effe020571 28d66687c9 f1ee38fdf4 15ce31e5cf af801f95d7

</details>

### Loft, sweep, revolve, coil, rib and other sketch-based solids: 91

Examples: 7c2b2f1559, 39951a22ff, 835e261593, 0ad74f2577.

<details><summary>All 91</summary>

7c2b2f1559 39951a22ff 835e261593 0ad74f2577 4faf63e48a 09bb8aaaf5 9f2e117934 7ce3432667 390db99255 0f8112b74d 919d0e43df 927ece228d d5ad7ba9c4 9147e0b71a 7ac1339775 d3bad83da1 2375d6447b 58e2866fba ab8dae2dd8 b5cabb8c3c d9d3ac2870 e12dd931aa 700497e2f1 9973373678 862b0898c3 38b82a2465 27d012c5ac bd71115490 86b8f09285 ceeafb3352 7d2823e799 743c74f0b6 27e60854bd c78caaca10 bbfaa31cf9 3827a8f06d f2e05e2a26 9547c0bc84 3b7e0a1739 b1d8d525df 71f6c17ab7 8f56561ce4 109c42c2fa a14d3560f1 a5f3114946 fd4813d1ff b2a958b114 4728d7cb46 33836d56f9 7b786b7e67 39923a94fc e20ce893bf af888fb204 85a114a29e 57bc32c393 3756030f09 6051fa5fc1 555d5dc9af 6e7da93f40 39db0064d9 ceefac48b2 f3a234d77e ba31205778 66c7794746 d8133197ae 7158b04090 ae31819b06 f83a28ea5e cc7c3b0790 77796087bf 531f717fcd 0998276be1 249eaf3b97 f0dbca62b5 26ca0c9c5d 5ac11b4c38 f7bf13940e 8648da2b99 4599cd962b aa6b397fe9 32d9dc1f63 dd289e4423 9cdd3aafc7 798b91c9f0 ecc0761074 97399506fe 25582892db 8ad1111c53 379dec6841 ef6e30b958 c758b97e74

</details>

### Localization (i18n): 87

Examples: 0e916ee598, b1bbca97ef, af07f4e0e5, 9cba66c14d.

<details><summary>All 87</summary>

0e916ee598 b1bbca97ef af07f4e0e5 9cba66c14d 9030d2ff19 fed9605357 09308fceb1 d3b2c715d3 942f11169c 292177e085 f060702676 c2e69ed724 bcb5efcaa4 d68d86dae9 1fb9dadcd9 ec76068a0b cc047a29c1 730dc5f6c3 21340ba019 aff8106205 a0a52f6657 538d7fcb43 41a450be7c 35bc04847a ad230eb4a4 942e1540db 7e96aabd6d 6c2ac96a09 0f6c13a23f 201de37b96 47ef5cb5b6 14a9cf73f3 a596d12d09 af4e298594 70038f9d1d ed5a336502 6933fa7142 e0cfcbc6c3 ecb17ff510 d9e1e82c36 fbba266409 b1c7ce5d4d 523f101489 915f524286 2edc98d751 af35a862d8 cf9851d13b 75984828db 9a7a26d9e1 450f21ae53 c41880b80c 68a5be5470 efabf4711a 42c03f9bd8 0c7a6245cc ff7f6e9830 6cdbe57675 4295f82962 d3e2deae73 1426212efe d06c4fa160 781e6e15e0 8a1c805581 2a0334ff11 82da52f04c d65437458e cec8e8572f cd006e0ef7 deae1b4bb0 95cb738958 368580afcd 21ce498f52 41c7be1675 dd93cdb099 ddf36ed061 06e7550a57 c3c2b20cb0 d7ce2a19ce 3b69f7e471 52392cde4c 271916a621 11347edaf9 9d3f034df5 fd29cdfe79 68f1ce4b83 e32f06e009 c3e7ebadc6

</details>

### Configurations and parameters (parameter table, design properties): 85

Examples: aeb406188f, ff2ca2d462, 64ba396c05, 74ee047d3f.

<details><summary>All 85</summary>

aeb406188f ff2ca2d462 64ba396c05 74ee047d3f 27951f40c3 ef939b52eb 03cf8f3e90 c6c91e6f43 97550dc37e 180a725c0e 250ed2f266 0096e694dd 6a4b5c90c8 4c3d1484c5 de1db6fb8c a6c0e8a959 0e83a0e494 ca171fe920 28521d6861 ce6ba0399a 9443874587 963c983143 73ce0098a3 05e1bc9025 e4c8c5d0d1 f77206ae43 4b1a170b21 8e38f9afaf 1760ac8031 2044842d31 a6270255b6 7de72f2217 9920ba0ec4 28fbdfd5ec bf22554a3c 3bb9021d21 59c6730f1c 1d79cb91d9 892f45bc4c a99c5ffe78 a269ca3c66 69d98761f8 1fed87b1ce 55767134ed f5e7a8b40b aacc28cf94 f1efe6a281 2cb813dd7e 7b66c1994b 2f8d5cbd15 5cf8f27223 a33a6ba4b2 eaf05163d2 0816c8cbc0 be41b87782 9622a709f1 dfada8a84b e8828dcbc0 f3e4d5c67f 89b2a3605c 4deb205fdd 4f99325365 880f7946a3 0a919cc26a 945ec271d1 ec0634375d 99062b8ae9 421c5d6b95 dae22714a0 21145b9ab6 117d7f35ff aaf109d6de 19f20eabcd 34065a740c 8fcc297e27 571dfa45d7 80716b1bc7 731a05c69c 4c83ee9cf6 316ac9dc14 ddd8db8f7e 05a36e83b5 26350455df 9504f746d8 84fdca34d9

</details>

### Shell redesign stage 4 (cards and layout: floating/compact, blur, panel chrome, shared UI kit crates): 80

Examples: 9d0b509961, e413327821, 192ef78ff3, 5a477b7774.

<details><summary>All 80</summary>

9d0b509961 e413327821 192ef78ff3 5a477b7774 27772ddba1 a1a801fb31 420dff36c8 61195235d8 7366fe0ecc fbd30b0bd0 c5bc849913 9060abc83e e3f99de8af 90d9c6488a d8bf4c9bed ea4513728b 82660d4ee2 419bbcda0e e58a195c0f 14b5da363d 7e902aa473 b34a0ad748 dfa47ab18a 2874e782fe 46bb71b5e1 1f560322b8 bb70f0d901 8d840cb884 2434640f0f 52d80a8f55 4294657467 263a5f0a33 e1754954ef 66333bdbae 18dfe20b00 de62a8d724 b174e0d031 c5f47e5011 edab266696 03c4e0dfc5 8551725f28 4cfde4176c 97f94160a1 2e670c7adc 1cf70318bb e690a90da6 28e6375cde 75e6700de1 2ccf7b139c 5921596eae 35dba47503 b444e4e607 98643e019c 078a482046 8bf0bc4df7 735958c009 76c74081bc 1c5aca883e 4875155908 6235c0fff6 e5e8b2d87f 3cf53e7847 5778f33b7a 93a0056ba0 663c589341 b1d677cbb8 aa2b180201 4980c98154 3cbe43b50b 7ba9231bb6 9479943058 1c1b875f13 d42621f370 25381c3d6c 7a356a5150 faeada6864 dd108394f3 0ae4c0cee8 aa32f5e35c 49c8fac468

</details>

### Forms and subdivision (cell grid, pipe network): 79

Examples: c82b318881, afc7f2a3f5, 42034f5e5e, d4df03a92b.

<details><summary>All 79</summary>

c82b318881 afc7f2a3f5 42034f5e5e d4df03a92b eaffe30951 588f392e68 abb992938a fff3f983fc 70f0a89e74 f5315343f5 20a1e266d5 215fcd8420 3b5cd6a127 0fd0d1f2b1 3c9ca6c30a aa8578254f 272b149913 e2dd60f87b 2c08b7e959 139a6292af 92cdc4480c 2ab5370feb 49110b13d5 c21c6bdb99 2a55e8371d c0c0748550 9c2bcbf53d 94907007cc 788d49270f 9d16fdfb5b 74e00711db 06ba09b42b e304cab920 7f40779156 ea75ad665c f1cf0e5260 7d7315c62d 8016f8db91 8f4acb9f03 865bc596d5 a658ea77a3 4ddf3cc51e 5f5aa6e95d c930c8be56 da903e859e f18a20fb3c dbf48ddeda fffe6a5344 5114fa1985 20e59fc7f1 22ead28014 a914595fd1 4321e1405c f3d12fcaff 448fb7051d 1e9347ad81 e8a89ac398 4647640879 677cabbfd5 c8b3c88406 690d518f49 70de3bc861 1b6b7c8da9 cbd572381d 6d52a6503d cf1b99923a 72bedd3f01 7a139448b6 85df2b1d30 b4b88086ac 1a2a65843a f2d184c78f 1dc042d79c cf979bce6f ca7e052bd6 f6653d4604 3b2acdf32f 6a58956e2f 8160bbdeae

</details>

### Surfaces: 77

Examples: c3dd40405d, b5bab3f663, a67b3bfdf3, 38ae728538.

<details><summary>All 77</summary>

c3dd40405d b5bab3f663 a67b3bfdf3 38ae728538 cffa6e1580 06749ac464 e17eae23ed 3efdfcb87f a833316f8b 61ce8c43b0 2e9a0a63d9 56da182e15 ee09163e33 6d89dd1cfb 49c23ca9b2 bddfb87852 3be845aa8f 9e3bb7a4f2 064f53474b b3c9a911ad c22514b37e 5580b96989 94ac02fbc6 6e65b9c331 50d8a07b2d d81c6f0f0b 11c4305d64 16d03dc1c5 1342803115 a893c8af39 f0546d2eb7 f6593a3847 6b0211e40a ecafb2b578 7aa89c1d28 4ca7fe8b38 bc7d9eb789 49e468ef9c a58808bca6 be7f935e5b bf02bf6cae 33e3d4b4e8 c3cf531ca2 296ba80c86 a929c2a2e0 33cbb4d7ed 22e2a79ad4 77c14faac4 d13e23769d 12c8c5e29c 819905d795 4e01dcdd3d 3035e0723a 2466c7e118 c57354470c d8589caa0b 314d3016a9 fa5c78cd19 8d9e662200 4d773388e5 8f18ddf20c 47523ef737 557fbee2cc 4e752e8eeb 8521e0c81a 42cb5f6584 1c51cdafec d7937be716 63f1a35d78 5c42286d3c 3a4802d0d1 b752fffed1 5e270b28ab fdb8df026f 803f7c5c65 a7a8783a6a 1d778cb37b

</details>

### Mesh, point clouds, 3D printing and slicers: 76

Examples: 699f526429, ceed604498, a0f7529fd6, afd6a5c584.

<details><summary>All 76</summary>

699f526429 ceed604498 a0f7529fd6 afd6a5c584 0e4c5ae577 e6dc105134 3c40edd12a 332f96c26a 7bafc99390 c1760d4857 f1159a5d51 1589e18f2a 3900dc742c 3fb1040164 6ca597b857 fbabfca7a4 4a0ff970df 88e2c88e34 6448c933cc f9a861d374 3ee31220b4 bb9bcc1132 81907dd2cc b5ca635663 2a9e9bf7ab 71c6029885 81e7da6aa0 46639cf00a dbb1386d9b 38a10b26e1 2f2d6d581a b0a4cdbbed 8049fdf1b6 19cef3b31e 2aff64edc5 3b481b9135 fc14f9d7a8 7e25d3978b 6b2a619cfd a79f6af679 1b1338401d 9e7cb8dd6b ed5b1a2b3c d056c0d89f b566491e63 760b81529b 26a894f34a e22c4b3341 36b80b9eae 21c6bd8aa2 73bd75e151 46bf52ba20 ce3d491f65 8bbfb1fa18 c239528b28 bff5cf7ea6 1f09ad069f 54ce0016d9 c97a966370 114619156a f26b80e6d5 dd373c578e 497e86630a 05b80650bc 650f727465 3593ec7fd1 99a28947a2 c214f7026f 3c872f66b4 1089955fb7 81303d5a2b 6b6d40733b 276eebbfbd 7650157875 6e65367550 5475ec7303

</details>

### Sketch tools and options NuoCAD lacks (blocks and groups, construction-line toolkit, line types, transform box, Move/Copy window, Mirror dialog, blend/divide/merge curves, conics, spline extras, pierce, per-sketch colour, crosshairs, snap points, draw-drag, sketch clipboard, offset and pattern drag arrows, Show Dimensions): 72

Examples: 3de2f96b7f, 1720c56840, ec877315c3, d139e415e4.

<details><summary>All 72</summary>

3de2f96b7f 1720c56840 ec877315c3 d139e415e4 2cc6615c2d 9628e60ca0 b557f22f97 2014e60ae6 3fe2b3386f a4274f9b59 a7048f41ab e3c08471b6 81cbcef31c 491687d4c1 a2218e8a8d 94663f8db0 7e0e63504e 0d7a0c621d 3abae284a6 b5f15ab69e ba341ccd7b ef68d2da5c 95817e647a 317f12339f ce12781741 e28791bf3d 6e9e1166cc 2ace53806f 4908019a21 390852a41e 4d54f58146 9545f038f1 a9ffbc3f4f fba06961af 1b3771b89c bcef6c5d98 776a12ecc7 724c266134 d137dd15f6 41a7ab1909 2b9f2fe3bf 03d4d9bcaa 29c0e77505 53234aa4ad c5d58b35b2 e52324709a 69683a6609 1a83c84b7c 49a660b344 bc464accae a12768854b a0f25b47dc f3d869fd47 1b31d58f37 cc30a6a452 a3cf5f2951 64a0478a0a d3a9745d86 a30899ec1f cf36ed3b2c 2ae833a40f f3b461d62e 8e4be579b9 e004a46ba1 37b25272ce 99335554ee f93f533879 d9264764d1 c70c264791 da96de269f 3a9b8b6c56 f84b0881ca

</details>

### Pen and stylus input (pencil): 71

Examples: 757ad32d80, 74098d935f, d4a2a27cac, c3f4dcc85e.

<details><summary>All 71</summary>

757ad32d80 74098d935f d4a2a27cac c3f4dcc85e 836188c11b 3777f02f0a f6389b22db 9859777fbc 056509eccc cad0bc34a9 a895b9c1ef bba3f28779 92b4859aaa 9d1a227313 0dc34a6f13 543413a872 fc6ca283c1 11880d8afa b3c54c3af4 1b07e31ac3 2c4536329c 24ddbf35e6 ee3a8872e1 9d71682d6b 9303d1dd85 32085dde2a 8015b29730 cae36fb556 930ab4fb32 0f6db4afda bca87f4138 a7215fc0c0 468f9dfb71 41a1f4d443 dbafc39ed0 4592488ff8 c75c362c59 def5e843c7 2a41f3eb09 520851fa5e 59bee1ab99 06a60130b2 9f9d841f4b 569549f58a 6c807b5bde 1a8e098aa6 3909474885 16688af71e 0d2c49e0f9 a54959a8fe 240a6efd18 66ff5a8659 4aec175c91 856c96ffaa 33fbf518c0 d329ccd8aa 692c379994 48e031b73c fbc9ba64d0 30a5744931 960dca7a33 2bf7b464f5 179bb31e53 174e982966 dd78964321 ef785c6aae f7b64591a9 1fdcf86f65 5a3dc78702 77f4992d85 5c0d3d7385

</details>

### Kernel preference and kernel coupling (solidcore): 65

Examples: ea772a0438, 28e983e191, dc38349cbf, 381ff99f70.

<details><summary>All 65</summary>

ea772a0438 28e983e191 dc38349cbf 381ff99f70 fabeaa329a 1733c94af4 0deb096dea 5f0b9274d9 b0d0521d80 70cd93d120 d7203d2568 3467351cd1 026df67c1e ea6e5ae5ca 56228d2b7e 3b15f1eb6e cfcd82ea01 0058537afd ed755abe69 c3fc451274 e98f764340 6f42fb290d 32084c1f6f ec53bc45ac 478617da1d f3f718786c a3848f594b 65ed783e1e 59a420c12e c8087014f5 0908520850 e870189eda 0d14b68fef 216a42bb21 a3b2a10c85 4bff2341e0 572174d207 fcf3fe60eb f6f85a9b59 45f81aad8e d8b29be279 af6aedf1ad 3a6a6fd63c 6af74324f8 babc32db15 ea3247ed48 73012acc3c 97e7f328a3 82a7bdc7a6 94581c0657 87f66eb9ea add6f51eb4 377cbdb73f 2daa695147 a7d2e63c43 1fbf82cbac e4a8db7bb1 44090aebd7 e69b08f427 21c5f054ad b5d3dadceb af920eb0b1 dbf9337a16 5022c96c30 90be4dd4e4

</details>

### Navigation preferences and camera options: 60

Examples: 6e12f5954f, 7b03439dda, 8f8df03358, 5f90d06452.

<details><summary>All 60</summary>

6e12f5954f 7b03439dda 8f8df03358 5f90d06452 4fa051c9fc bda5f69c5c a5a561caae 0734616104 e55eff7c5d 375dc01602 2235389344 8a888ff0f3 b8e93270b4 55bea620c7 441d67f9ff 5b8d8416e9 ed9599d1e4 ec31745f0a d16496e057 44fe6a0f24 c18d854ef6 78a68fb0b9 cd20a1fe14 8ad013ff58 ffb7f378b2 0d7e855a39 9c18204fa2 7257d80a13 5289c54ad9 e96961c561 e34d772cb6 717d10528a d8628014ae 93b1936814 612ba21c26 1a6d8d8231 4230ad6e8a 49c7dca9b4 3cde787355 dec7955a06 91ce016a1d 374bea175d db4ec28662 eee934ea85 c4cff4608f 3798317892 4e03bf04fc c2be14a42b a47635300d 4536714b6f 5fc0d4d48a 4694725f6b 44cbadf341 6122565b9d 61ccd68d6f 748fcd9023 fcae66a703 7c860e31f5 ffdfb4ce3e 348b41cc74

</details>

### Extrude options NuoCAD lacks (extents To Object/From Object/All/Through All, Two Sides, start offset, taper, thin, automatic operation, face picks, Keep Removed Material): 60

Examples: ce296a1ad5, c7547eb3a8, 6b24775413, 9cdee588f2.

<details><summary>All 60</summary>

ce296a1ad5 c7547eb3a8 6b24775413 9cdee588f2 3bd7acc3a0 b90bbdae1d d11deea170 9f4b4466c1 ace966f83c 5f785fce82 ad3bc683c1 90af92bc5d a40f6d8c66 41e213f7a1 0d753c0109 44bbe8a418 8759fa353f c78ce8d018 3740aa7bd4 b038c41a01 43a5d40a83 3ec37b48cf 639bdc9942 28d0b7c717 9a4106f880 4edb8599a4 f7d71321c1 16d919a94c 597e148f65 c08c209839 e410d283f2 e109cd3840 fc7a364724 cd1bdcb2e8 93d06483b6 421ff10361 9c0e08c0c6 7967f3a278 e49c0ac8ee 756463d5df eeb8c8dc17 07e9e3e8af 9bc598cc0e f7e201e79a 3edfb0974c 93205ab3b4 89e24f8922 def5fb8393 4a469be3a4 2dcc8b9c4a 56a91568e0 6ef1a42c0d d0efe0323f 6931f55d3b e9cb5547ce 4779d62243 baa68cd739 06db50b624 f4364cfb4a f09e2216dc

</details>

### Browser features NuoCAD's Browser lacks (row context menus, rename, keyboard navigation, search, groups, folder eyes, expand/collapse, follow the view, panel menu, V visibility, sketch visibility, body opacity, reorder by drag): 58

Examples: 05f62b09e0, bb0b9a1d2f, 5bbfa5ea6c, 2ccca96929.

<details><summary>All 58</summary>

05f62b09e0 bb0b9a1d2f 5bbfa5ea6c 2ccca96929 7341b8f6be 4ba6a9744b a476e645b0 60d79e7ea2 d9421bf2ca 91a06a546e 30be21a224 a20d08b753 100a2eb633 821a35a8aa bd69229bfd 03cf28ee48 20ee5c6120 3740d22544 f2f3e16c68 d5126cc447 7a94d0cf35 c95c2bef4c 1dbda23f24 42181b52b2 70fec57057 966ae11082 af89c9a7ff 5a88be2596 ce9e54fdce 9324b63e4b 37a622bc74 9539a9a7ca ec1743b439 36538606aa faec055756 f955389229 a75afc9901 4987a9e886 e9d78eea15 8d2cef2c5c 09893954ae bdddf162fb 56b0402997 07651f83ed f883ef6a07 4f021f1c08 04387a59f9 25639131c1 9e425104f0 964ccbb85e 017f54804e 67282426ed c4d0af1992 26c5bab551 3786e59823 86ab0ae007 d6df825595 1b3c70f8b3

</details>

### Shell redesign stage 2 (ribbon from SECTIONS: tabs, drop-downs, split buttons, ribbon labels, customize toolbar): 56

Examples: f82e517bcb, c0a0da225a, d7111c7326, 67d5051792.

<details><summary>All 56</summary>

f82e517bcb c0a0da225a d7111c7326 67d5051792 f0095a1ae6 b470aebe80 06dfbc4000 b2d727f4b2 d95f40ac88 7e22aed739 f59f6698f1 849bb392d2 160662ffec 9d8ab72da7 9bb216a357 5562d9c6c8 5efdd52854 af5644aee6 b916f9bf33 d485d241e0 8a748c4a2b f8bd99452b f6a30deb7a 3c3730d8d3 213fd5357f b960f3eb42 6de94f06f6 b54eb4183d f01f639678 94b58bcba7 75f0ab303e 9cdba8e028 d34fc8a996 871114f94b b8ca9f96a7 c474f75bb6 fdf6aeba92 6e0369e815 a216aaddb6 2034483317 25785b44ba a99543beff 5df80bd354 8a376ae448 24c1bb89ce 006db15962 d590f0fc9a 819a9a1ffd 61980c23e1 2dd76d1970 2c3fdc1e2e 07cbe1c7d5 de545727c5 86d5b5dde2 b2b024b94e c6fbdb970c

</details>

### Simulation and analysis (section analysis, draft, zebra, curvature, interference, mass): 50

Examples: e1d99ef0ce, a277839236, 5336007c2b, c94d1e9894.

<details><summary>All 50</summary>

e1d99ef0ce a277839236 5336007c2b c94d1e9894 3b8cbc4e22 a19a32ddd7 c1a23f8f97 fa2c8cfa45 34ff474493 f2051e5a3a 2116053b00 872385495d a956e56efd 661947d9cd 814321b31d 39c6dab6e6 e87b9c881b 6e6de98031 8eb1352e25 5774242cdc 7771fb4c81 d2249acfce b1ba36a1a9 608f9d9dd7 9cc95b5c12 3343879915 a94b98dba2 7522090932 df08564b6e a9aba3f6b4 bb84c777a8 8e3dd79a9a 6534e978cc 8fee1e857c 87a6c8ab98 864542f2fa e77bbfe09a fabf39d061 4f1ba51430 c5aee76352 7d2067a102 54b8535428 027a21434c 469ed79758 af2dcc8406 8055ccd31c 3821d2bbdb 2dd5ff876d ad050950e2 b0241297df

</details>

### Bug reports and problem reports: 49

Examples: dbe7dfa4bc, 2873840572, d9ccba0134, 9b84789da0.

<details><summary>All 49</summary>

dbe7dfa4bc 2873840572 d9ccba0134 9b84789da0 05eb283242 ae3d4faf53 95515ed2bf 2346c1ae81 98b57a3588 392f4ed396 427bd730f0 0243afdc0b 8fb452b05e c4f9269409 02f276e296 731029cd87 bb90f16769 7d4445c0c0 b2e8b8f326 3908dd766d b0448fcebc e88ec29af3 7a1192b5ca 12d7d8bd16 0cdcb2a8c7 fd2be9218a e01ee34313 d70c836a17 ecb82326f8 7ce251644e 26677683e8 5083d12e3e 26c6bbf0f6 c27122d2e3 9b98bbb480 67b7f28a0d 81a7e38803 e9d2c83324 c2af1c575a 0266489ecd 278e2937b3 1841e3b34c bf5dd7b3a0 059431b558 7ae8ef6a62 2b48edb247 507babf6cb 01d4ab0ba7 a197b2f608

</details>

### Canvas images and Canvas to Sketch (reference images): 47

Examples: af1d15b5ea, 4b327bab1f, ef628d1c86, 4f687454fc.

<details><summary>All 47</summary>

af1d15b5ea 4b327bab1f ef628d1c86 4f687454fc 556b1aec6a 967b0d4401 3b3f406c6d 3273905cab b0b3069e68 f0d228d37b 4107ae91e2 610ce186bb d040f3d29c 9a3d2eb85c 94f27b4c7d d3bd0ba781 f2cfe2090f 40857700e3 80bdcaa28c 273789d45a 16fe4f68f5 dc06b934f6 367eb6302b ab22e3d21b d06ad3b3f7 f4cc1e9282 d14e6a13e7 7a08be1678 e7a621b5a8 457a5f2027 6117143f04 ae74aab4dd 2badd1a867 54c7b18c03 76540ef3c1 9473d7b7be b8e3ac8b6e 7bf7d87089 3f5b109cbf e384dfdb09 4801a564ec 36b5cdd827 9c72fe8a74 79d1a16249 845fc7c8ea 7c0cb9bd8c 48cfc5fa52

</details>

### Tab and Slot, Snap Fit, Pipe, Dome, Insert PCB and other generated features: 46

Examples: 0f77199449, ab709e6c46, 2e566e2c58, 5bb3b6717f.

<details><summary>All 46</summary>

0f77199449 ab709e6c46 2e566e2c58 5bb3b6717f 7b0ab2f23c a075cd9f49 6747ef2557 ce36bd10fd bc91dc8957 7ac4981b9d ed04fa6b08 02ef8cfc2f 1a073ca8c0 f182ed39b7 ce915dad04 8676f6cee2 7f61cb32f3 d3c9c2e98e 24a82b4dd7 bfb3820eb6 07d057cdc6 af3d73dde7 f7bc0705f1 df1f11cbcd 0d99da4247 2f352bb741 80e1cc0bc5 652ec27f97 5e488deb31 dcfcaee6f4 db57f622a9 7da5f23c20 ca05f28666 49545f732f cce594998e bcd26f3384 631ceb5adc 6ca3610679 ff6064b368 8e3f79c224 850dd9c1ce 46556314e1 99a39d7054 796e279073 c07ab2b644 84c36486c3

</details>

### Control channel (external control socket): 45

Examples: d895fef354, e1ff3fa9c0, e9b08f4af4, 5aa41703f7.

<details><summary>All 45</summary>

d895fef354 e1ff3fa9c0 e9b08f4af4 5aa41703f7 92af4a21c8 66bd64cc5e 8a61069fbb 6578d591ac 970eb715f3 746b43878e e357d9289f 6d80b31ee3 12a9a7f0f9 18928334c7 7df1139854 bf6a481ca8 123f613e38 6a5539b96a 25d4584e6d b99fb06899 367d4d04f8 b6acb620fe d273f53fde 281fe813d3 7b3556ef62 a9cd67a570 cbe5d8ed92 f299375025 41cc18ac94 b72ec3e6ad e137a51930 053466a42d 16fc693a36 1a6cf4a27a 133a055fc6 d36855acf5 804ca28aa5 2290431450 5a596f8d0f 00180b2fd1 3900360d77 bb1fbef234 7d468cec47 da18d9f6a4 b563c08d27

</details>

### Shell redesign stage 5 (history sidebar, history layouts, folders, rollback row): 44

Examples: 1530a8e247, f1cc49bcdb, 5fc23436ca, 04e4e72ea1.

<details><summary>All 44</summary>

1530a8e247 f1cc49bcdb 5fc23436ca 04e4e72ea1 42ec27cfe4 7adbe00377 9b7a6ea04d 32c8b23199 88d87729d4 9e3e403b3f ed30a59795 323defa525 a5395893aa 3cb35fe8c4 30d77e83f9 331eee07fe f910ff8247 7e0c36cf83 90a98e2cfa edadaf6dfc 5b9196089b 8b0a99f789 ee07ef2557 1c56f95292 1ccafcb7ba 362ae5d316 d044e0ac09 2b0131f1c6 9a1e198b22 5a932affef 1a2e8c42b7 e93b21a893 c36cb5f31a 7807b9bcf6 f895884f91 1665173d8f acb01cfeec dbb152df8f 1ba183d157 d404bf4d4b 5d78bae9ff 4eecda457a 9f92234dba c13d2e406c

</details>

### Design tabs (several open designs): 42

Examples: 7556e23fe7, d7ef5280c5, ba52632985, 085853315d.

<details><summary>All 42</summary>

7556e23fe7 d7ef5280c5 ba52632985 085853315d c2f66107cf ef0914ff94 4afd24d29f 48bab1a65a c63d2a136d 936f007e7c f84ef28205 55bbb3028c ab11891a19 bbeb1bbea0 0ed5efa62f 5c10970b57 e1942a196b 080f61373f 63c39e861b d43a6bb65f cbae55982d 0d4032a4bb 29deae5ca5 2395916546 07b1949ffd 18e47e5e08 bb15f079af bb8b3f8a9e 07b2c3db42 62dcbfb497 0052d8ddfc 1d2bfa9484 ddefe5f737 a471d4153a f35685e73f df6e276669 0f5d485d24 d5616fc1bf 2c42a5d148 6d40bf4a90 89a29ff949 057554c06c

</details>

### Shell redesign stage 6 (toast, status pills, new compass/navigator with Home and Turn Around chips, tooltip timing): 40

Examples: dca332201f, 9fa3c85c68, 4c4c768d57, a1e7337d3c.

<details><summary>All 40</summary>

dca332201f 9fa3c85c68 4c4c768d57 a1e7337d3c de5cee9bf1 6fdd58dec6 4cd90e6806 6255a10e80 ae998906ff 5bd5be9543 c111b5f2fb 3e70ad9876 f92e16fa25 020e3bebe3 ffe8867da9 275f20e5e6 22aa09b6cb b9d44ec4bc 67ecd4e354 0733b2fa32 2251ded75a 173641e5ca 611a20b08a 5dd1ddb01a 7f45b1d27e dd3ca02eef 13870b0548 ac151bbe4c fb0359790a 7da43e9233 2b05d05124 0977f481b9 53eca825b8 dc48978d07 43acb8513a beb631838d ca650a5a6d 9c6edd0fac 97b5efb9db 19e55f2462

</details>

### Body tools NuoCAD lacks (Transform Face, Repair Part, Midsurface, Keep Removed Material, Thickness Analysis, Plane Along Path, Show Hidden Body Under Cursor, Select Edge Loop, Freeze, Intersection Curve): 40

Examples: 718d5a4383, 4247b45e41, dfc184342e, 849a6aea56.

<details><summary>All 40</summary>

718d5a4383 4247b45e41 dfc184342e 849a6aea56 e76fc2d34d e6f8a90c51 23017a83b1 8a0b97e4a9 3c89d948d0 7bf7ae2fa5 7ed4f06f55 9c891381d1 e2c560bc8d 74dbcba4aa 016a568e86 6787331991 e0070697e6 12659627ee e1d58192ff 6d6b75fc55 0e19da5dfc 05251e5c0a c7f6974dd4 b52e98cae5 137a14e0b6 68dcd26c29 5c3ee677cf 2210d7b01e 9d39fc3dc0 697461b3d1 ffd8f2fe57 1c005e7ec9 020dfa7935 b0085b0c68 ff189cc601 1bad2195d9 367dd0bf73 40fb4dc49a 9b2fe851cf 750672cc83

</details>

### Sheet metal: 38

Examples: 0f90fb7e8d, 129364be5e, 6af571eb40, 7e968212dc.

<details><summary>All 38</summary>

0f90fb7e8d 129364be5e 6af571eb40 7e968212dc 336bb84b60 adb044b805 238ef9c989 fbedace464 5c8b06ce9d e9a8f8db37 4ce8f63cd3 1bad14ff5b 44c96740e4 ffe655ab07 44772626b7 79be14e010 5107284ac6 3674c2d5d5 dbb1e00c61 fd4f46f9fd deeecf19f3 6a043018e8 483efdccc3 070372f757 d05019660b 8dfe5c300f b02fbdf72d 7f07094f3a 8242c7353a 6f76042c2e 13f6435c9e b7ef4930b7 c5bb612718 28fddd6e4b 62ac895580 1b9581fbe2 e249812532 7d2842938d

</details>

### 3D mouse (SpaceMouse): 38

Examples: 8a28d13161, c13e516cd5, 30f951ecf9, 3cdc68aaf1.

<details><summary>All 38</summary>

8a28d13161 c13e516cd5 30f951ecf9 3cdc68aaf1 4bc5bdc791 56e752c182 a99c57ffc7 64421a2cb9 65d23a78a5 3cd75d5b52 64a994f165 f96507e9b9 7394a1c90b da880ff8a7 8f5c5349b1 bae1c478c1 69ffd58dcf f7ae3247a9 fb3d978669 2e7bf20ea5 9c846f05f1 fe791fe416 b8efaa3fa9 8022c26ed3 fcb2f507ff dcbcfccc7e c04a80e97b 36fbfcc308 45273e9160 80c7fee00e 3d7e56c24b 41cb52edd8 5c9296156a 0b70458d97 9682bf383d d2138c7049 edccf45e59 f5691fc008

</details>

### Import and export formats NuoCAD lacks (STEP/FreeCAD/Rhino import, SDF, cadmpeg): 38

Examples: e2935aff95, 1cc90036fb, 2b936bd7bf, cd5942a1f0.

<details><summary>All 38</summary>

e2935aff95 1cc90036fb 2b936bd7bf cd5942a1f0 9fc8caf837 9365418a8d 679f87c9be 7b3c9ee508 df19539b52 84418862b0 6275665100 a289bed18a 7def658dfb 45bcf08a02 7c0f565e91 afa6394bff 2f632eafb1 5b1dc25542 fab5c4a5ea 28cd464f88 003a895453 ce88badf2a 30bf616583 b698b7103c b1e8517351 cd2ac4bb5e b5b0d80c7e 07fce3f47a 81f971d10a 74a38118f3 ae585f35c9 5c1915fdbd af14c82279 3e9145f2f9 84a6d4eca3 34b74db808 382d1a9942 f286cdc402

</details>

### Model annotations and PMI in 3D (notes, GD&T): 37

Examples: 43d4f6fa7e, 6ea59f66d9, 0b7ec12c21, fdf8963376.

<details><summary>All 37</summary>

43d4f6fa7e 6ea59f66d9 0b7ec12c21 fdf8963376 5f13608b7c 1d1aa90e8f 24a537b483 7679eaaa73 a7fafc5181 983726ce4c 353fbe4c14 3e80f4e413 d4c2642dc5 ff562e5d4b ab0cc4f592 d2270587cb 99d5150111 a7bab14c1a ced9cbeff7 5dd454d1ed 2f59eccf0a 06e80cfb56 69231db60f 44a039133a 9a5ab91a8d 2493f2d656 dba02018cb d4fe9611af 1d68442ad8 2e9ca268a7 9189ae28e4 cd88ee6498 db90d99880 96c655c354 8a2f41f31e 53519fdf7d a9a390ce0c

</details>

### Selection tools NuoCAD lacks (Select Other, selection filters and modes, box and lasso selection, named selections, invert, parallel edges, quick menu): 36

Select Other, the filters and modes, box and lasso selection, invert and parallel edges are ported
(`2026-12-27-selection-tools.md`, at `0b976da3`); named selections and the quick menu are left.

Examples: beb38b44aa, f49cd33db1, 6848c78424, 93066ab60c.

<details><summary>All 36</summary>

beb38b44aa f49cd33db1 6848c78424 93066ab60c 0b90731096 e5ef3bad02 12636b67be 85197c1224 5e4c52a7cb 7b31c0567b f87dd73661 b9bf7c0ddd 4d92af6674 be5e045341 45fe8548f2 cf86cef51e ad31644734 3b10bced0e bc6f00c8d0 ad32d1b3ab 8325270d40 1e77abd834 20af277aa4 e0663ba4c7 285041098e b548a36163 9df4c39ee8 3928e1a9df e946f11212 b6bdb5ea55 fbaac44016 40910adf36 0469000e55 f2031843bf 14bf542baa c1043e0747

</details>

### Custom keyboard shortcuts and keyboard profiles: 36

Examples: 9a7a75788e, 53c84eb3a7, 5bd8387cf7, 07d692ee0d.

<details><summary>All 36</summary>

9a7a75788e 53c84eb3a7 5bd8387cf7 07d692ee0d 5bd85dded6 f08623be3c 213e05da5f f0acea0992 908fe48c0b 22f8da2689 5db0502eb7 170d53fed3 80e3c25e83 6ae5eb27ee f82e98306b 928356d596 a6ece0f76a 7c2e897935 0c705f4d04 cf3e4a6e52 d6c50170bd 2b62de768d ce4335e774 e526709665 10cc1df1f1 70efd7ad94 8a840f5b64 535bda9456 de58076314 659afe267d 91f80063f4 549651d59a 7be866d8fe 065ce8ba65 44ff2fe927 b526423eb7

</details>

### Expressions and units in value fields (expressions, units, parameters): 35

Examples: ab9d9ac50f, 9d45fa6b34, 826244bb28, 878339cac8.

<details><summary>All 35</summary>

ab9d9ac50f 9d45fa6b34 826244bb28 878339cac8 329ef29f24 c8c5c882de f595f38e1c 3ccf04d4b2 c32f6b60eb 5439bfc0b5 306b78ce16 6802e2d86a 7e8f377bd7 9d4e1ef2ff 19e6931b58 140afcdfc5 0a76f128aa 39401daab5 1f3b3f3d1e 39031df467 a895c3a92d 4f281d6596 c889fc6b6d def154b901 ce3c80d61b 441bc8e5c3 6586cc7851 d2b39aed68 5c402e5e0b 458ee90c8f cf871afce4 8df38214ed 5f1656403c bb48c2f1df 9374a0e1b0

</details>

### Touch, trackpad and gesture input (touchscreen, pinch, mouse gestures, Blender input mode): 33

Examples: 22ede1bde3, 27728b10e2, 81039a0e10, dcae86e456.

<details><summary>All 33</summary>

22ede1bde3 27728b10e2 81039a0e10 dcae86e456 46df489abc 8d47fc9f2b c1e1f33988 4ab597290b 258bc30088 9efeb66f9e 8d0df55f6b dee63889c8 1ca562e108 8c84e653a5 5217b481f8 ea9b8c7de5 c0865415e4 7df6cd0bc6 bbe12e1c05 c3ba38fe08 7b70d1cc0e 06d0ca5486 671eb10b60 4b139ad885 8490977b01 631d7f5fa3 9045acd1fa 4a3bb894ae 9bf4f0d825 baae3af643 ba3e429275 a7c40ee8b1 b554165db4

</details>

### Fillet options NuoCAD lacks (tangent chain, corner turns, overflow, face picks, setbacks, per-edge radii, continuity, types, drag arrow, colour edges): 33

Examples: f74c6605c4, fa0063d3ee, e988252c19, 0b287f2548.

<details><summary>All 33</summary>

f74c6605c4 fa0063d3ee e988252c19 0b287f2548 7832de7e75 ebc5578e3e 91069efe1d 35db435372 dcdaf6e633 3bf2ef6b3c 06c54803d4 cd1543bee9 9389d02902 95e69bd40f cd87e27cc9 d4e19a9e42 81312ef6cd 00a81b2840 b61f202dc5 9086bfdf75 7ca3d6262d e195282641 499a99cec9 be36f9dff9 af3fe2ee00 ead403070c bfb88412cd b79982bc6f ddeaa40295 6c765bdbd9 f0ca74bd0c 420668e230 3acda2ab40

</details>

### Docking and panel layout (floating panels, saved layouts): 33

Examples: 8c32875160, 58ed908743, a30b34707c, e9b26deab4.

<details><summary>All 33</summary>

8c32875160 58ed908743 a30b34707c e9b26deab4 12d06d9031 8d193fc2aa c4dbe193cf 688bdc7587 3eca9965c7 8157a59e2a 94ef08ded2 62f1d0b929 3967099a90 938fadaf1b a05292f90d 40168f79f7 a05b47528c 39555bdce4 b563dc5d12 7c699cb9b3 4800dea685 cf8688985b 772fa8bd53 0a9cafa653 e167323815 82fbfe41ce effe1acaba 24184981c8 9071b0dc09 52f50c4615 f76c3809b3 8224d04012 49c74b97ba

</details>

### Named views and saved views (restore named view, reopen views, view windows): 32

Examples: 967d6126d5, 2790650c2c, 949438af41, 4154877a10.

<details><summary>All 32</summary>

967d6126d5 2790650c2c 949438af41 4154877a10 6e3463493a eade4ff761 c220a6451b 3245b37a3c c0f457b96c 0b16f9648f b24edd705c 6484b2e8b0 ea8886b51c be56e02e21 064259492e 59f68c9d8a fe20baabd9 7ce3978ed2 3de31ad1ce fa4eac7ad6 48ca6b53c0 463f08eee7 3777269366 e6edff24b9 aa9aeef322 1b2b6789c5 c49e27068d 26bf16ea64 514b61b990 6e19d98960 00f1f393c1 2044d245de

</details>

### 3D sketch: 31

Examples: 2863b80574, aee57875f5, 35601da3f0, 07b81af7cb.

<details><summary>All 31</summary>

2863b80574 aee57875f5 35601da3f0 07b81af7cb f251961fc2 a0b928db17 0cedae829a dcea4f37b4 b68c31f39d 4bee6a136f 45105817df 2850c7c01a d2ae75c4af d256e1d422 ee792855eb a9c6308fec 35cd5646a0 394666d831 3f5b5283ef 20eec770af 46207b2d51 fbfc56007a e9c82d2958 311309642e 1fdde643e8 c40fe0482c 8c27140571 2c655afaa1 1a6c16d769 c8cee228e0 8413e4f8a9

</details>

### Policies and managed deployment: 30

Examples: efc59bc220, 630ed3d573, d2a3c3156f, e85029c135.

<details><summary>All 30</summary>

efc59bc220 630ed3d573 d2a3c3156f e85029c135 20bacb6ebf c23bc3dd96 56bc8036cc 1ac83e34a4 d94c6c08c7 f15db62870 90ac9c64e9 c1f864ca61 efedeffe64 f812098cf0 bee407d070 2ed256faf5 f77493f550 7247c2df94 c591e6ee94 9c409deb93 5cca193adf 2f3c3a0356 5c9a99abac b8cfb99aa0 38c36ae70e d58b747920 023b23015a 2801bbee34 3590965484 5edd7a8b5e

</details>

### File handling NuoCAD lacks (export formats and names, revert, file locks, signing, encryption, saved model in the file, default folders, reopen last session, view DXF export): 29

Examples: cc1e654690, b47f82d406, dcbedbd805, 1ab3a5b179.

<details><summary>All 29</summary>

cc1e654690 b47f82d406 dcbedbd805 1ab3a5b179 469488fbf3 c6988a3993 27cff25db4 c98f65e217 5a70d9faaa e46d0e7c93 676cde2fc4 d6e5eeac66 cdda69c1da abb3930a53 3195bc4bd4 99143ff253 046f1cd2b3 ed9e91162f d95bd3ee82 1b770c79a1 82c7db4e2b 20a2149a83 398752824a 40c61646ad 807528381e 56ba3f6a36 bf7d3c3ae1 fc50aab84b 170b2ed622

</details>

### Other themes (23 of upstream's 25 theme files; NuoCAD takes light and dark only, shell plan decision 3): 27

Examples: b8c496f37a, 7cea146438, 0870d6474a, ab80a410a1.

<details><summary>All 27</summary>

b8c496f37a 7cea146438 0870d6474a ab80a410a1 c391ef17cb 7895c14e3f 4766aea8d7 8372c476ab 236b5c9ebf d2f0627421 b68d42e5ec 6b523d6839 b596bfc730 d6758273be ca005237a1 d7cba9e96d 623158cc53 4594d81f7a 8068e8f4b8 e1f560480c 73e188df52 f6012a5a8d 65a6787184 782ef9afc9 d708ccdf8a 7a439aea53 6872e8e355

</details>

### Shell redesign stage 7 (file view: start page, recent designs, samples): 26

Examples: ef1a400bb3, 0c0c4db612, df18823d0a, a8d775c12a.

<details><summary>All 26</summary>

ef1a400bb3 0c0c4db612 df18823d0a a8d775c12a 9ac110c907 bcab62a358 d63ebd2ccf 60ca8de43c d43c608ed4 76a86e9a0f 3f886e460e 65905b96f5 bfdb67835e 1296cd48f9 7ea1d3d6ef 11f312736a 2e4f0e9de8 da2c959d90 fc74246dda 68784e9754 613c570eae 1be43ad5ee 99538dc95f dbd0f07443 0f2e937d1c f4bfd78082

</details>

### Projection and external references in sketches (Project dialog, link management, lost projections, constraints and Trim on projected or model geometry): 26

Examples: 162b3cd4ed, 01042ca81e, 52db529e3d, 53db4625e0.

<details><summary>All 26</summary>

162b3cd4ed 01042ca81e 52db529e3d 53db4625e0 e2b4f9859b 8bf1a9f0f2 7ff663f658 66e3539d6c f1dc9aa821 5caffb8865 2ba01ab502 68bb365fe0 d56e5817b1 54608cf193 86d1a2b9d4 ce4e6fe86c 7e1e6ea632 71691c9773 20a87d5820 aa99169817 17d80f37e6 af2fb1f631 f887576df7 3e5589ce6f 099a239edc b0450b5f84

</details>

### App updates, release notes and installers: 24

Examples: a150822d9b, 46f7d4d8dc, c7e53899af, d26de76097.

<details><summary>All 24</summary>

a150822d9b 46f7d4d8dc c7e53899af d26de76097 5d1c33fc82 f03d0a20bd 655e771455 a48a7d955c 8e9a3d6d9f 5e640f2149 200d74493e 7fcbcec16c ba2f4d797a a296c879a5 f8be918388 31886dd252 2c3f337d4e 4d5e1061ec b388f38802 2a518ab51a 68289d7e84 e07a0128d3 3adcbcad8d 2dff88d237

</details>

### MCP and agent commands (upstream's in-app agent surface): 24

Examples: 4ab6d92952, fbcd4852c1, e181015fd1, 733f0b2254.

<details><summary>All 24</summary>

4ab6d92952 fbcd4852c1 e181015fd1 733f0b2254 176ba5464f fc403974be e3d7d1ff9d 738d67680e 0d48d63644 09e049d59d f2aa374577 2df13407ab 7ab3ac53d9 a39fd66c18 50b00c4a7d e0e9a52abf 332aa74419 1fa8d829f1 a39571e794 645f59e8f1 dfc1a5dff2 c54706ea63 318d28a9ab 10d6dc5dfe

</details>

### Section/clipping views and display features NuoCAD lacks: 22

Examples: 4577dffb36, cea07cbc66, 325917f2ae, d907078434.

<details><summary>All 22</summary>

4577dffb36 cea07cbc66 325917f2ae d907078434 3b983dc550 f504c82216 3385d1c570 ef2f485e15 18b698ffa8 c7dcab172f ce38fbd39e 8b4b8af514 e624b35b12 cb8a2e5c47 3612a8e047 27d2f0a66a 1750e794df 801501a34a 1b2ad7df77 658972a1d9 4ecd0ec0fa 0ad55e7337

</details>

### Web app (wasm build, browser storage): 21

Examples: 4cd9a4f4d4, e0809b427c, 9b97e06f71, e0582668bb.

<details><summary>All 21</summary>

4cd9a4f4d4 e0809b427c 9b97e06f71 e0582668bb b7a6967ef2 425417b36a 0690ee5875 3aee35fe01 283ccd0b21 9387a1b93c 9599752771 0477bcbcc9 278000568b 0efc31d7d3 0c5c824e7b 943d8f6f05 f6adb3f183 b2ec6477a3 d5694f1259 3b0a915299 6fb73f3011

</details>

### Measure between items and quick measure readouts: 21

Examples: 8e26fe9388, f1c2f67d63, 3877ef08b9, 69f202f1c8.

<details><summary>All 21</summary>

8e26fe9388 f1c2f67d63 3877ef08b9 69f202f1c8 eeb686f164 7b3ca00054 ea3351400b 5f6bbfac16 68990faecf 24fbbdd248 99cad2de19 3b6ff8598f 0e51c122a1 e0071a64c2 7662b6a8cd b9bf1ab865 deeabc5f15 db1085b65a 81f69e6b7c 590f94a7f7 89177d09ef

</details>

### Insert SVG/DXF, import of 2D files: 19

Examples: 0344a41dc4, 5622963b91, 6ab46b6488, 1aa2136c1b.

<details><summary>All 19</summary>

0344a41dc4 5622963b91 6ab46b6488 1aa2136c1b 2286194760 8acf790517 84a1c99731 d41a052514 fd24be1895 20252fb44a 5fbd610dcf 8026f3eae4 caefb9818a 3b4093fb1d a33b3ac29d 60b18b6c70 8eebbecc49 f26941c69a b1e7d86433

</details>

### History features NuoCAD's strip lacks (marker roll and playback, suppress, dependents, remove history, feature highlighting): 19

Examples: 3c806394b0, 674ef84b53, 6ebfe91661, 82b38f5bae.

<details><summary>All 19</summary>

3c806394b0 674ef84b53 6ebfe91661 82b38f5bae 1b927421f6 24ce89e0fc b410c577e0 606e264f6d df127b45d5 3c81f9ece6 7d0d68fb56 4286945fbe 1009afae1f e0ad775dcf c404f2a4d8 58575e258f e5bc2d9c59 de3c045b6f 0ad4cf90ab

</details>

### Primitives (box, cylinder, sphere, torus, cone dialogs): 18

**Since 2026-12-23:** the Box, Cylinder, Sphere and Torus dialogs are ported as they are at `b01cd951`, which holds these
commits; the Cone dialog since 2027-01-01. Left of the 18: the wedge (of 56bcd872cb, 5902811454, 9c3569435a, 33ec01fbd2, 552f0589b8), a sketch's
point as the place (bf625dff05, 48b4857a84), and the placement marker with its snap points and preference (1df54142f7,
02afa23329); `TODOS.md`, "Basic solids: what is left".

Examples: 56bcd872cb, 8962ae10e7, e59decda95, 4a7a8f31f8.

<details><summary>All 18</summary>

56bcd872cb 8962ae10e7 e59decda95 4a7a8f31f8 bf625dff05 ad56dd6a93 2998d412b6 abea010d04 cfbd729aa8 eb02f190c0 02afa23329 1df54142f7 dd9b7290b6 5902811454 9c3569435a 33ec01fbd2 552f0589b8 48b4857a84

</details>

### Dialog and tool behaviours NuoCAD lacks (Apply and stay open, draggable dialogs, OK/Cancel in the view corner, Operations panel, tool icon at the cursor, flyout submenus): 17

Examples: a9fd4b1b05, 4a0d519727, 7d9b28e20d, 8e53d5050e.

<details><summary>All 17</summary>

a9fd4b1b05 4a0d519727 7d9b28e20d 8e53d5050e b76fcae341 b8cb6eecd6 20d8b8bd29 9ebf0e996e ce8e80c8f7 5dd8810285 1ae42e45b5 ffc2ebee5f 7257d168bd dbf3db4e5f 4905b4b49f 145161d584 c77ae19728

</details>

### Insert Gear and other generators (part size, fasteners, McMaster): 15

Examples: 197af2ba7f, 70c6e36be6, f8d3733f66, 147c5408a0.

<details><summary>All 15</summary>

197af2ba7f 70c6e36be6 f8d3733f66 147c5408a0 8407fe4ba9 dcc346db00 5ab3e23fcb 39d4f9f62a 44ad261aac 8e736bf9ed 6612c8860f c502b025d0 d66ce6c93b 546b4f485f 5a731d13f6

</details>

### Shell redesign stage 3 (command search replacing the S box and command line): 14

Examples: b43712cdb0, 3af51db557, e61fe70d44, c8d7e0efae.

<details><summary>All 14</summary>

b43712cdb0 3af51db557 e61fe70d44 c8d7e0efae dc1283571a bae2f9976c d828251dc3 6a945b9eb4 2f4b54eb60 6370dcc8e1 0fd53653da 2a2f96db17 e4f5400efc 4814de9b73

</details>

### Sketch text: 12

Examples: 420785b514, 634f0a2308, 2e22ff8035, 4eaa0adb86.

<details><summary>All 12</summary>

420785b514 634f0a2308 2e22ff8035 4eaa0adb86 139b2b3b6d 1e04a5577a 06a6985bcc 42e66cc2e9 f235d4593e 69c6c01796 202b7db713 48aa20741f

</details>

### Libraries and workshop links (part libraries, links to external files, relink source): 10

Examples: cfb3f52aec, 739e442824, c7212d8c82, 3926f8dfce.

<details><summary>All 10</summary>

cfb3f52aec 739e442824 c7212d8c82 3926f8dfce 0eab86e5d8 facf4f48dd d29569bf15 e33f7dc364 2cb2be81af 7b067228ac

</details>

### Recovery and autosave: 10

Examples: 3ac7a196c9, b85d5a665c, 693cf911f1, b8018de7da.

<details><summary>All 10</summary>

3ac7a196c9 b85d5a665c 693cf911f1 b8018de7da 5635842af0 9ade3d7a99 e2e84363a7 9bf3f504ad ef4966658a c9ed3d1a54

</details>

### Combine options NuoCAD lacks (cut clearance offset, placement by constraints): 9

Examples: cb2364b7cd, 92e8cf2012, de76f248b7, 2be05194e1.

<details><summary>All 9</summary>

cb2364b7cd 92e8cf2012 de76f248b7 2be05194e1 42a0e58e4e 3ae8d982b7 cdd14faece 5b926e8550 199466375a

</details>

### Send to App / Send to Slicer (external app hand-off): 9

Examples: 404171e60e, ae3e0ebcae, a80f4b24b6, 72c957ebbf.

<details><summary>All 9</summary>

404171e60e ae3e0ebcae a80f4b24b6 72c957ebbf 55b454c81b 00c72c18bd 906904ff57 db9f0a6e6a 60da3e5fbe

</details>

### Settings profiles (import/export of preferences): 7

Examples: f43198988d, abea79d8ab, cb34eef6aa, ee3cc32525.

<details><summary>All 7</summary>

f43198988d abea79d8ab cb34eef6aa ee3cc32525 e5b22a284e 3263f6048c 104c7165c1

</details>

### Usage statistics and telemetry: 6

Examples: 09c3f18633, 487b838f06, 6e6af55083, a544b57a88.

<details><summary>All 6</summary>

09c3f18633 487b838f06 6e6af55083 a544b57a88 be9085ed69 41f974a50c

</details>

### Review, comments and collaboration: 5

Examples: 6b39a6fde9, abb1be8dc3, aeead7925f, 7377b73392.

<details><summary>All 5</summary>

6b39a6fde9 abb1be8dc3 aeead7925f 7377b73392 ff9f421951

</details>

### Copy and paste (edit clipboard): 2

Examples: ad3b10f928, ce95d35557.

<details><summary>All 2</summary>

ad3b10f928 ce95d35557

</details>

### CAM and manufacturing: 1

Examples: 3720f3d7ab.

<details><summary>All 1</summary>

3720f3d7ab

</details>

## IRRELEVANT (5489)

| Rule | Commits |
|---|---|
| R1 merge commit whose change is also its own non-merge commit in the list | 4,108 |
| R2 subject prefix: test/tests/ci/build/chore/docs/refactor/perf/style/wip/fixup (also scoped, e.g. perf(ui), fix(ci)), or rustfmt/cargo fmt/clippy/Format in the subject | 358 |
| R3 every file it touches under the UI paths is a test (*_tests.rs, tests.rs, tests/, fixtures, snapshots) | 268 |
| R4 icon artwork, icon manifests or the icon palette only: taken by scripts/gen-ui-assets.ts at the next pin move (licence-gated) | 13 |
| R4 icon artwork, generated at the pin move | 2 |
| R5 light/dark token values only (crates/theme/src/palettes.rs): taken by scripts/gen-theme-tokens.ts at the next pin move | 1 |
| R6 subject prefix names desktop/platform plumbing (Windows, macOS, Linux, Wayland, Quit, About, GPU, Graphics, Build, window title) | 54 |
| R7 already in NuoCAD (checked in the named NuoCAD file; mostly ports read at 578451de or 54dafd85) | 193 |
| R8 superseded or reverted later in the window, or a revert whose original is in the window | 25 |
| R9 tests, test harness or fixtures (read from the diff) | 79 |
| R10 refactor, rename, move of code, comments or docs only | 98 |
| R11 perf internals (caching, threads, scheduling) | 109 |
| R12 formatting, clippy, CI, build, release plumbing | 26 |
| R13 egui, desktop or platform internals with no visible effect NuoCAD could copy | 102 |
| R14 the bug cannot happen in NuoCAD, or NuoCAD solves it differently | 40 |
| R15 merge commits whose side has no UI commit, and merge fix-ups: conflict resolution only, no new behaviour (read) | 13 |
| **Total** | **5,489** |

## Notes for the port

- **Possible NuoCAD bug (outside the triage; fixed on the booleans branch the same day):** `src/ui/shell/features.ts` lists only `sketch.create`, `solid.extrude` and `solid.fillet` in `ICON` and `KIND`, and `featureList` skips any other command, so Combine steps do not show in the timeline or the Browser's Features folder (two readers noticed it independently).
- **Bases before follow-ups:** the 3-Point Arc tangent snap (`7b7d33f435` first), label scrubbing (`08fa0420`), value stepping (`a49698ee`), dialog buttons at the top (`2d629069`), woken centres (`5d17fa97`), the dimension value window (`7bd66b7c`), Switch to Radius/Diameter (`2243b72a`, which also needs the `sketch.toggle_diameter` command, WAITS `d139e415`), Extrude Invert (`853e955f`), sketch state icons (`261d00fb`), the feature-row sketch button (`25ad6c72`), the Origin visibility preference (`8ff9f490`, `95f791f6`, `2c5c29b2`).
- **Judgement calls:** tooltip timing (`13870b0548`, 300 ms and shown while the pointer moves) is WAITS under stage 6, though it would fit `src/ui/tooltip.ts` now; the Preferences redesign 2–8/11 commits are IRRELEVANT (NuoCAD draws its own Preferences, upstream's window design is brand-licensed); `f3ee34d372` (US spelling) is PORT, it could be read as localization.

## Triaged at b01cd951 (2026-12-17)

The `b01cd951` pin move's triage: 1,043 commits under the ledger's `ui` paths from `0d753a90` to `b01cd951`. 10 PORT,
about 330 WAITS, about 703 IRRELEVANT (530 of them merge commits). The WAITS/IRRELEVANT split is by subject and
keyword, so those counts are approximate; every PORT line was read against its diff, and two (f44cc19ede,
be9ecd4d0c) were checked again by hand. `ui.baseline` moved to `b01cd951`.

**Ported 2026-12-18** (CHANGELOG "ports from b01cd951"): all 10, plus the in-plane handles of 270e96a7d8 that
7e99baf300 builds on. Left out: the construction-window half of e82b91ef5b, the red cut-face tint of 0bec5dbbc6,
saving each sketch's grid choice with the design (no `sketch.options`), and 7e99baf300's 3D manipulator (`spatial`
and `rotation`, the Z arrow and the X/Y rings), as `TODOS.md` "Upstream changes found at b01cd951" lists.

**Ported 2026-12-20** (CHANGELOG "a smooth-scrolling mouse wheel can zoom"): 0efc31d7d3 (#16464, Preferences ›
Navigation › Scroll wheel in the browser and the one-time smooth-wheel notice), from the 0d753a90 WAITS "Web app"
bucket, read at b01cd951. No agent reaches the setting yet: no preference has an MCP route (upstream's `ui.prefs`
control), as `TODOS.md` "Upstream changes found at b01cd951" says.

### PORT (10)

- **f44cc19ede** double Esc no longer finishes a sketch by default: `src/ui/prefs.ts` `escape_twice_finishes_sketch`
  default `true` → `false`, and a saved `true` is read as off once (upstream `escape_twice_migrated`), after which the
  user's choice sticks. Recorded sessions that rely on a double Esc turn the preference on first.
- **787e78ab39** Cancel restores the selection a dialog took: `src/ui/actions.ts` preselection clears the selection
  when a pick dialog opens; remember it and put it back on Cancel (`store.ts` `openDialog(null)`) only if the design
  revision and active sketch are unchanged and nothing newer was selected. Drop it after OK.
- **aff37b258d** (follow-up) no restore when Undo or Redo ran while the dialog was open.
- **e82b91ef5b** (follow-up) count successful undo/redo steps so a return to the same state cannot restore old picks;
  its construction-window half waited on construction geometry, all of it there since 2026-12-27.
- **a9de4af40e** Undo/Redo tooltips name the next action: `src/ui/shell/AppBar.tsx` titles become
  `Undo (Ctrl+Z)\n<label>`, plain text when there is none; `src/runtime/protocol.ts` must expose the labels.
- **0bec5dbbc6** Extrude Join preview keeps the joined body's colour and tints only the faces the feature adds
  (upstream `preview.rs` `tint_new`); `src/ui/viewport/Viewport.tsx` paints the whole changed body in `preview_add`.
  Target Bodies highlight only while that input is active. Needs per-face detection of new faces.
- **b6f1641750** the Dimension tool's highlight follows the typed value: draw it from the dry-run sketch
  (`LiveDimension.draft.sketch`, `src/ui/sketch/tools.ts`), not the committed one.
- **dd4a40b25c** V on a feature row hides or shows the bodies that feature made (`src/ui/keys.ts` `v` toggles only
  canvases today; Features folder in `Browser.tsx`).
- **be9ecd4d0c** the Sketch Grid choice is remembered: enable the disabled checkbox in `src/ui/dialogs/Dialogs.tsx`
  (its "ignored upstream too" title is stale), a new preference `sketch_grid_hidden` (default `false`) applied to new
  sketches inside the step that creates them, and `Viewport.tsx` stops always drawing the grid in an open sketch.
- **7e99baf300** sketch Move and Copy with 3D move/turn handles and a snapping pivot (1,314 lines upstream, a new
  `sketch_move_ui.rs`); NuoCAD's two-click tool in `src/ui/sketch/tools.ts` has no handle component yet. Largest item.

### WAITS (about 330, by feature)

Drawings 69; assemblies and moved components 51 (exploded views, joints, isolate, drag scope, interference); surfaces
20 (extend, midsurface, offset curve, rebuild, untrim, ruled, patch); parameters and expression autocomplete 18
(namespaces, groups, create variable); plugins 17; living hinge 15; parts and the fastener gallery 10; problem
reports 10; welds 7; dimensions on the 3D model 11; Browser arrow-key navigation, history marker, folder eye;
sketch text; dimension on a body's round edge (auto-project); revolve; construction planes and axes; solid
rectangular pattern total length; pattern on path; split body/face; loft; thread; extrude Two Sides with To Object;
solid Move handles; wider ribbon buttons (shell stage 2); panel layout, forms, 3D mouse, scan align, review markups,
agent chat, face → DXF export.

### IRRELEVANT (about 703)

530 merge commits (312 branch-merge noise, 218 PR merges whose commits are bucketed above); agent, control and
threading work; translations; desktop and egui rendering internals; tests, formatting and clippy. The icon redraws
(ecf84f9, 4740f1b, 4eadd92) are brand-licensed masters NuoCAD cannot vendor, but the look-alike problem they fix
(circle/circle2, slot/slot_center) is in NuoCAD's copies too: NuoCAD would draw its own.

## Triaged at 0b976da3 (2026-12-25)

The 537 merged pull requests that touch the ledger's `ui` paths between `ui.baseline` `b01cd951` and `0b976da3` (3,179
commits; every one is inside a merged pull request, so the triage went by pull request): 44 PORT, 357 WAITS, 136
IRRELEVANT. `ui.baseline` moved to `0b976da3`. NuoCAD paths are relative to `src/ui/`; those that start with `ops/` or
`mcp/` are under `src/`. Sizes S, M and L compare the items with each other. The PORT lines were checked against
NuoCAD's code by reading it, not by running it. What was ported since is in `CHANGELOG.md`.

### PORT (44 merges in 40 items)

#### Sketch

- **#34800 (ebd4b0c1fd)** | S-M | viewport/scene.tsx:539 (`depthTest: !active`)
  - Upstream: Sketch: a shown sketch is drawn through the model, as the open sketch is
  - Curves of a shown, finished sketch are drawn through the bodies in front of them (no depth test); the profile fills stay behind the bodies. A face in front still wins the click. NuoCAD draws only the open sketch without the depth test.
  - **Ported 2026-12-25** (c08ca74c).
- **#32067 (0ad4bd86ac)** | S | viewport/scene.tsx:532 (style `selected`, 3.5 px, no rim)
  - Upstream: Sketch: selected curves stand out from unconstrained lines
  - A selected curve of the open sketch gets a contrasting rim: core 3.5 px, rim 3 px wider, every rim drawn before every core. NuoCAD gives a rim only to selected edges (:462).
  - **Ported 2026-12-25** (c08ca74c).
- **#30814 (ac93d3ff7c) + #35970 (70bcd40cd1)** | M | sketch/ToolOverlay.tsx:125 + sketch/tools.ts:674 (picks held in `useTool.picks`)
  - Upstream: Sketch constraints: number the picks in order while a constraint waits (#28169)
  - Upstream: Sketch constraints: number the picks of the remaining constraint tools (#28169)
  - Numbered chips (1, 2, 3) beside the picks a constraint tool holds, from the first pick on; about 16 x 20 px, centred 16 px below the pick, else above, else right or left, never over a constraint glyph or outside the view. Not in the Dimension tool. 35970 adds Horizontal/Vertical, Curvature and Polygon, and Measure's picks. NuoCAD only highlights the picks.
- **#33123 (9d02cd9127)** | M | dialogs/Dialogs.tsx:957 (`SketchPalette`)
  - Upstream: Sketch Palette: preview the current plane and choose a new one (#31546)
  - The palette gets a Plane row that names the open sketch's plane; hovering previews the plane, a click (after a confirmation) finishes the sketch and opens Redefine Sketch Plane, which NuoCAD has (`sketch.redefine`).
- **#35070 (2a1f0b64a6)** | S-M | dialogs/Dialogs.tsx:957 (`SketchPalette`), from `sk.report.redundant` (sketch/SketchOverlay.tsx:457)
  - Upstream: Sketch: select redundant constraints together for review and deletion
  - Button "Select redundant constraints ({count})", tooltip "Select constraints already implied by others. Review the selection, then use Delete to remove it." Leaves out dimensions, driven ones, those held by a group or pattern, and shared midpoints; shown only with no tool or dialog open. NuoCAD marks redundant glyphs but offers no way to select them.
- **#35907 (0ea6d897c9)** | S | viewport/Viewport.tsx:847 (`toolClick(x, y, d.moved, ...)`) + sketch/tools.ts:674
  - Upstream: Sketch: a quick click lands where the button went down, taking the point it aimed at (#35751)
  - A drawing tool's click that drifted less than the drag threshold puts its point where the button went down. NuoCAD takes the release position.
  - **Ported 2026-12-25** (bb8430f0); a long drag that draws a whole two-point shape (upstream #1630) is not in NuoCAD and was not added.
- **#34264 (7aa93ed5f1)** | M | viewport/Viewport.tsx:1026 (`openContextMenu`, sketch menu) + sketch/tools.ts:1228 (`preselectionCall`) + ops/sketchops.ts:1189 (`points` must be exactly 2)
  - Upstream: Sketch: align three or more selected points horizontally or vertically
  - With three or more sketch points selected, the context menu shows Horizontal and Vertical, which align all of them in one step; selected constraint glyphs are ignored. NuoCAD has no such rows, its tool takes one line or two points, and its command takes exactly two, so the command needs the engine half too.
- **#29997 (d3b83066f1)** | L | sketch/annotate.ts, sketch/tools.ts, dialogs/Dialogs.tsx:957
  - Upstream: Sketch dimensions: move a value in the Dimension tool, and give a crowded new value a readable spot (#29994)
  - (1) A dimension's value can be dragged while the Dimension tool is out. (2) Palette option "Automatic placement" (off by default): each new dimension goes where it reads best (above, below or inside what it measures, clear of other values and lines, on the pointer's side). NuoCAD places a dimension only where the pointer clicks.
- **#37544 (da40d57f96)** | S-M | sketch/tools.ts:1189 (`axisBrowserPick`: `picks.length === 2 ? own : null`) + the canvas pick
  - Upstream: Sketch: Symmetry takes an origin axis you click, also in a sketch on a face away from it
  - Symmetry takes any origin axis as its mirror line, clicked in the view as well as in the Browser, also in a sketch on a face away from the axis (the axis is projected; an axis square to the sketch counts as a point). NuoCAD takes only the sketch's own x or y, as the third pick.
- **#36516 (3a049990e0)** | S | sketch/annotate.ts:310; dialogs/HoleDialog.tsx:321,330
  - Upstream: Dimensions: show the diameter sign ⌀ in sketches, measurements and drawings
  - The diameter sign is U+2300 in dimension labels, not the letter U+00D8; Hole's captions read "Counterbore" and "Countersink" with that sign, where NuoCAD has "CBore Dia" and "CSink Dia".
  - **Ported 2026-12-25** (1410c76e).
- **#33260 (786bf17117)** | S-M | dialogs/Dialogs.tsx:758 (`OffsetDialog`) + dialogs/calls.ts:631 (`offsetCall`) + ops/sketchops.ts (`sketch.offset`)
  - Upstream: Sketch: let offset endpoints meet other curves while keeping the offset distance
  - Offset gets a tick "Free endpoints" ("Let both ends of an open chain of lines and arcs slide without changing the offset distance."), sent as `free_ends: true`. Needs the command's new parameter first; nothing in NuoCAD reads it today.
- **#37265 (298dadf066)** | S | dialogs/calls.ts:631 (`offsetCall`)
  - Upstream: Sketch Offset dialog: in Construction mode, OK makes construction curves
  - Together with backlog item ff0fabc675 (Offset in Construction mode makes construction curves): OK, not only the preview, sends the construction line type.
  - **Ported 2026-12-25** (abc8b3cd), with ff0fabc675.

#### Paths, dialogs and picking

- **#33356 (e50fd00ce0)** | M | dialogs/pathPicks.ts, shell/Browser.tsx, shell/Timeline.tsx:88
  - Upstream: Pick a whole sketch or a chain of 3D lines for Sweep and Loft
  - Together with backlog items e9f1b6fb97 and dfdad35d08 (a click in the Browser fills the open window's Profiles): with Path active in Sweep or Pipe, a click on a sketch's Browser row or timeline item fills Path with that sketch's drawn curves. NuoCAD fills the path only curve by curve in the view.
- **#33426 (f19948e30f)** | S-M | dialogs/pathPicks.ts:53 (`togglePath`)
  - Upstream: Tangent chain selects smoothly connected sketch curves and stops at corners
  - Picking one sketch curve for a path also takes every curve that continues it smoothly, and stops at a corner; the picked curve stays first. Upstream does it while Tangent Chain is ticked. NuoCAD toggles one curve; `sketch/chains.ts` joins end to end without testing tangency.
- **#32606 (c8afdbdb4b)** | M | dialogs/PlaneDialogs.tsx:63,82 + dialogs/planes.ts:59,67 + ops/constructplane.ts
  - Upstream: Construction planes and axes: a Reverse tick turns one around, and everything built on it follows
  - Offset Plane and Plane at Angle get a tick "Reverse normal" (parameter `reverse`) and an arrow in the preview that shows which way the plane faces. The tick is there since 2026-12-25 for these two and 2026-12-27 for the other planes and the axes; the arrow is not.
- **#36141 (75e8c5c127)** | S | dialogs/calls.ts:137-146 (`shownScope`, `embossCall`)
  - Upstream: Cut: a cut or hole that names no bodies cuts the solid and leaves a mesh body alone
  - The bodies a new Emboss or Deboss with no Target Face names leave mesh bodies out, which it cannot change. NuoCAD names every shown body of the component.
  - **Ported 2026-12-25** (5225d11a); the dialog leaves meshes out for Emboss as well as Deboss, since the command refuses both.
- **#28521 (b274aa915a)** | S | dialogs/Dialogs.tsx:215-337 (`ExtrudeDialog`, Target Bodies)
  - Upstream: Extrude: a Join at Target Bodies "All" no longer shows and changes a hidden body unnoticed (#28150)
  - A Join with no Target Bodies picked that would also join hidden bodies says so in a warning row, "Also joins hidden bodies: {names}". NuoCAD has only the general tooltip.
  - **Ported 2026-12-25** (ca3912e8); only for a new Join, as upstream; an undo does not hide the joined body again.
- **#34434 (e5efa26614)** | S | dialogs/BodyMotionDialogs.tsx:77-88 (`MirrorBodiesDialog`)
  - Upstream: Mirror: OK applies only the operation its Operation row shows (#34433)
  - OK never applies an Operation the row did not show: when the answer changes New Body to Join (or back), the window stays open with a note and the next OK applies. NuoCAD applies the changed operation at once if OK came before the preview's answer.
  - **Ported 2026-12-25** (12d2e1d8).
- **#33675 (a0c2500a58)** | M | dialogs/BodyMotionDialogs.tsx:39 + dialogs/bodyMotion.ts:35,83 (`origin`)
  - Upstream: Move: Rotate takes a pivot point, picked or typed
  - The turn in Move/Copy gets an optional Pivot, a picked point or typed X, Y, Z: the axis keeps its direction and runs through that point; clearing it returns to the picked axis. NuoCAD keeps an `origin` it finds on an edited step but offers no field for it.
- **#38023 (75df608421)** | M | viewport/pick.ts:93,106,136,149
  - Upstream: 3D view: a part hidden behind a thin flat panel is no longer highlighted or picked through it
  - An edge or corner behind a flat front face is hidden exactly by that face's plane, so a part behind a thin panel is no longer hovered or picked through it. NuoCAD lets anything within 0.02 x the scene radius behind the front face through. Curved and mesh faces keep the slack.
  - **Ported 2026-12-25** (241659da).
- **#36237 (11483dbadd)** | M | dialogs/Dialogs.tsx:45 (`okState`) + dialogs/prefsPages.ts
  - Upstream: Preferences: keep a feature whose build fails, so the design saves with it for a report
  - Preference "Allow acceptance of failed features" (off by default): with it on, OK stays enabled when the preview fails and keeps the feature in its failed state with its error, so the design can be saved and reported. Only for OK: scripts and agents are still refused. NuoCAD disables OK on a failed preview.
- **#19180 (0442b8a655) + #36689 (ea5f0cb1cb)** | M | styles/dialogs.css:92-106 (`.dialog`: top 148px, max-height 100% - 164px); shell/toolbarFit.ts
  - Upstream: Window: resizes down to 320×240, and the bands, side panels, feature card and navigator adapt below 960×600
  - Upstream: Dialogs: a feature's fields show in the smallest window
  - Small windows, down to 320 x 240: below 960 x 600 the toolbar bands, side panels and navigator shrink or fold, and in a low window a dialog starts higher (up to just under the app bar), so at least one field shows between its title and OK. NuoCAD's dialog always starts 148 px down, and its style sheets have no rule for window size.

#### Canvases

- **#10190 (676857778d) + #27375 (b14cec90ef)** | L | dialogs/CanvasDialogs.tsx:179 (`EditCanvasDialog`) + viewport/canvasPick.ts, viewport/CanvasImages.tsx
  - Upstream: Canvas: move, scale, rotate, flip and calibrate the image in the view
  - Upstream: Edit Canvas: grab the image anywhere to move it, Esc cancels the drag; a stretched canvas traces and anchors as drawn (follow-up to #10190)
  - Edit Canvas works on the image itself: handles to scale, turn and stretch, controls for opacity and flip, a Height field with Reset (height independent of the image's aspect). NuoCAD can already drag the canvas anywhere on the image and Esc cancels that drag, but has no handles and no Height; ops/canvas.ts:158 derives the height from the width, so stretching needs a command change.
- **#33196 (d1979655ab)** | S-M | dialogs/CanvasDialogs.tsx:316 (`TraceRegionDialog`)
  - Upstream: Canvas to Sketch: optionally set tolerance per region (#33195)
  - A tick for an independent tolerance per region: the slider then sets the active region's tolerance only and its label names the region. The command already takes a tolerance per region (ops/canvasops.ts:173-180); the dialog sends one for all.

#### Parameters

- **#33215 (5b2ae7f411)** | M | dialogs/ParametersDialog.tsx:34 (`Row`), parameters.ts:116
  - Upstream: Parameters: drag user parameters by name to reorder them
  - A user parameter is dragged by its name to another place in the list (`parameters.move` with before/after); a 2 px accent line shows the gap, a drop in the same gap does nothing. NuoCAD has no reordering, in the window or as a command.
- **#34312 (48b26d0478)** | S-M | dialogs/ParametersDialog.tsx:70, parameters.ts:202
  - Upstream: Parameters: show unused parameters and delete them in one step
  - Tick "Only unused parameters" lists the user parameters whose `used_by` is empty, with a button "Delete {count} unused" that deletes the listed ones as one undo step. NuoCAD deletes one at a time.

#### View, keys, menus and preferences

- **#33061 (44443426dc)** | S | shell/Timeline.tsx:88-94 (classes `selected` and `error` only)
  - Upstream: History: the feature open for editing is marked in a stronger colour
  - The timeline marks the feature open for editing (strongly) and the last one edited (weakly).
  - **Ported 2026-12-25** (0c04f740).
- **#35337 (192f3ea701)** | S | shell/Browser.tsx:395-403 (Named Views), icons/allowlist.ts
  - Upstream: Icons for the standard views (#35323)
  - Each standard view has its own icon. NuoCAD gives Top, Front and Right the same `perspective` icon.
- **#33122 (3dc0c46c62)** | M | shell/CommandLine.tsx:44-63
  - Upstream: Status bar: show the active component and what’s selected (#31013)
  - The status bar shows "Active component" and "Selection": what is selected, counted by kind, with the body, component or sketch named when all of a kind share it. NuoCAD's line shows the last message and the requirements only.
- **#33315 (e07c7bef5a)** | S | keys.ts:68 (`keysElsewhere`)
  - Upstream: Windows and dialogs: the arrow keys stay in an open window, not turning the 3D view behind it (#33290)
  - Arrow keys stay in an open window until the next click in the view. NuoCAD blocks them only for text fields, lists, the S box and menus, so with a button of a window focused they still turn the view.
  - **Ported 2026-12-25** (5a16b136).
- **#35471 (24b44d9a48)** | S | shell/Menu.tsx:113,143,158
  - Upstream: Menus: Enter runs only a keyboard-selected row and ignores unhighlighted menus
  - Enter runs a row only when the arrow keys chose it; a row merely under the pointer is not run, and Enter with no row chosen is swallowed. NuoCAD uses one `lit` row for pointer and keys, so Enter runs the hovered row.
  - **Ported 2026-12-25** (5a16b136).
- **#36430 (ae2b9d9981) + #36946 (4935bc1e7c)** | S | viewport/menus.ts:27-28, viewport/Viewport.tsx:1077-1078, shell/AppBar.tsx:123-126,140,195,205,246
  - Upstream: Mac: tooltips and help name Cmd and Option where those are the keys
  - Upstream: Mac: Next Tab and other keys macOS takes with Cmd are shown with Control
  - On a Mac, menus and tooltips name Cmd and Option (Control only where macOS keeps Cmd for itself). NuoCAD writes "Ctrl+..." as fixed text there, though `comboLabel` in prefs.ts:487 already gives the Mac names.
  - **Ported 2026-12-25** (6e037244); of the two only #36430 changed anything: none of NuoCAD's keys is one that macOS keeps for itself.
- **#31614 (4827acea87)** | M | viewport/Viewport.tsx:496 (`orbitDragStep`), prefs.ts, dialogs/prefsPages.ts:203-220
  - Upstream: Free orbit: hold a key to keep the view level while you drag (#29141)
  - Preference "Keep level while holding" (no key by default): held during a free orbit, the key keeps the horizon level; it refuses a key that a mouse mapping, another setting or a shortcut already uses, and says which. NuoCAD has only "Free orbit while holding", read at the press.
- **#32503 (e259f8ff6a)** | S | dialogs/prefsPages.ts:92,109,110,139,188,189,206
  - Upstream: Preferences: every setting has a tooltip, and a test keeps it so (#32429)
  - Every preference has a help tooltip. In NuoCAD these rows have no `help`: Theme, Length decimals, Angle decimals, Mirror's preselected line, the two Extrude view rows and Arcball sensitivity.
  - **Ported 2026-12-25** (6e037244).
- **#29156 (12397ae10f)** | M | viewport/Compass.tsx:20, prefs.ts
  - Upstream: View navigator: choose which corner of the 3D view displays the navigator
  - The view navigator can sit in any of the four corners (right-click menu "Position" and a preference; default top right), and readouts in that corner move out of its way. NuoCAD fixes it top right.
- **Test batch without a number (3f342efa50)** | M-L | src/view/orbit.ts:336 (`gridStep`, 1-2-5 steps, major = 5 x minor), src/view/grid.ts:26, sketch/snap.ts:197-227 (`gridPoint`, `gridFree`), sketch/moveDialog.ts:39, dialogs/prefsPages.ts, src/ops/sketchPicture.ts:114
  - Upstream: Retest batch #4740 on main f9b4921c89
  - This merge has no number of its own but carries pull requests that are not in the list. Three change the UI. #32784 (nested viewport grid): each grid level is the same factor (default 10) finer or coarser than the next, so lines stay in place while zooming; major lines are always lines of the next level; minor lines fade between 4 and 2 px apart; sketch points, 3D handles and drags snap to the lines on screen, no longer to a tenth of them. New Design preferences under "Grid": "Match design unit" (on), "Grid base unit", "Grid step" (2 to 1000, default 10). NuoCAD steps 1, 2, 5 and snaps to a tenth of the minor step. Keep the 1-2-5 step for the dashes of construction lines (viewport/scene.tsx:553, sketch/ToolOverlay.tsx:199): upstream's #37269 went back to it. #32609 adds File > Export "STEP options" with named faces: waits for named selections. #33357 (Drawings): waits for drawings.

#### Export

- **#34582 (0711cd35e3)** | S | stepFile.ts:29 (`stepExportBodies`), shell/AppBar.tsx (File menu), meshExport.ts
  - Upstream: File › Export: a Visible bodies only tick that leaves hidden bodies out (#26619)
  - File menu tick "Visible bodies only", remembered: exports then leave hidden bodies out, and Save As Mesh starts with the visible ones. NuoCAD's Save As Mesh already offers Visible, but Export STEP writes the selected bodies or else all, hidden ones included.
  - **Ported 2026-12-25** (cd425d8f).

#### Agent view tools

- **#33683 (ddca7a3de2)** | S | mcp/view.ts:271-279,327-331
  - Upstream: MCP: screenshot and view.apply take a camera by the point it looks from
  - The screenshot and view tools take the camera as `eye` + `target` (and optional `up`). NuoCAD takes only target, yaw, pitch and distance.
  - **Ported 2026-12-25** (85cc0e9e).
- **#34022 (effe97c56d)** | M | mcp/view.ts (render request)
  - Upstream: Screenshots: hide, isolate or fade bodies for one picture without changing the design
  - A screenshot can show some bodies alone (`isolate`), leave some out (`hide`) or see-through (`opacity`) for that one picture, without changing the user's view. NuoCAD has none of the three.
  - **Ported 2026-12-25**.
- **#33939 (be9cce2640)** | S | mcp/view.ts (render request)
  - Upstream: Screenshot: a transparent background with transparent: true
  - `transparent: true` gives a PNG without background; refused together with labels. NuoCAD has no such option.
  - **Ported 2026-12-25**.

### WAITS (357 pull requests, 70 features)

- **Forms, T-splines and Edit Face** (34): #33306 #33352 #33376 #33224 #33845 #32486 #33964 #33225 #35006 #30732 #32523 #32327 #35051 #35166 #35137 #32562 #33480 #35973 #35123 #37906 #38358 #38225 #38703 #37996 #39166 #32745 #38282 #38353 #39123 #39088 #39379 #33993 #37565 #37852
- **Drawings** (33): #23670 #26499 #30102 #33677 #32423 #24005 #22861 #34596 #33455 #26832 #31733 #34660 #33589 #32724 #33709 #26831 #35597 #33762 #32725 #34678 #34703 #35591 #35890 #35594 #35593 #35631 #37232 #35541 #37857 #35017 #39127 #33982 #35596
- **Surface commands and dialogs** (28): #33095 #32997 #32491 #32937 #31971 #36023 #35246 #35036 #34822 #32946 #36467 #35982 #36889 #37121 #33692 #36041 #36217 #36108 #38027 #38474 #36052 #37644 #36292 #35672 #36065 #37317 #36279 #37524
- **Assemblies: joints, contact, motion, dragging parts** (22): #33524 #33828 #33245 #33682 #34072 #33177 #31710 #34255 #35093 #35131 #31754 #35988 #32644 #36129 #36134 #36472 #37958 #23983 #37065 #35222 #32042 #34262
- **Panels, ribbon stages, history list, customizing, command search** (19): #33287 #33388 #33969 #34990 #33198 #36328 #36307 #36137 #36417 #33234 #34999 #17564 #37629 #36962 #22865 #39462 #27713 #35987 #34694
- **Welds and frames** (16): #31855 #28999 #29397 #33645 #29436 #35311 #32481 #36132 #36140 #32302 #32595 #29347 #37396 #21159 #37019 #21167
- **Plugins** (14): #33185 #34096 #35877 #36204 #35819 #35855 #34446 #35959 #37537 #37309 #34512 #36999 #37340 #35832
- **Import and export formats NuoCAD lacks (Insert DXF with Keep Z, IGES and others), STEP export options** (13): #33401 #33402 #35896 #35155 #36452 #37058 #25886 #38095 #35274 #38947 #33976 #33960 #38096. 38096: Insert Mesh already takes STL, OBJ, PLY, 3MF, glTF, GLB, Blender files (`.blend`), `.zip` archives of models and formats registered by extensions, along with companion `.bin` and image files (`meshFiles` in `src/ui/meshImport.ts`); File > Open takes only NuoCAD's own files.
- **Assistant chat** (11): #34922 #34382 #35645 #28361 #36817 #28395 #33517 #35604 #34907 #37388 #38954
- **Design tabs, start page, several windows** (11): #34160 #35095 #35444 #35540 #36918 #37315 #34172 #39421 #39420 #33262 #35467
- **Company policies, app updates, problem reports** (9): #32277 #32282 #35130 #34119 #34881 #35843 #33573 #35795 #39543
- **Sheet metal** (8): #27890 #29748 #36089 #33145 #36343 #33147 #36763 #39545
- **3D sketch drawing tools** (8): #33800 #30614 #33351 #34811 #36154 #36365 #37463 #37467
- **Solid patterns** (8): #34130 #32536 #36359 #37668 #37868 #34452 #35549 #34930. #32536 is ported, and Object Type has Bodies, Features and Faces (2026-12-25, "Solid patterns (K5)" in the extensions plan).
- **Parts library and part generators** (7): #33977 #33488 #33271 #33243 #31313 #32590 #35298
- **Section and surface analysis** (6): #34915 #36406 #37502 #39459 #32714 #33131. `inspect.distance_to_body` (#33131) landed 2026-12-25, for agents. Section Analysis and its measure command (#36406) landed 2026-12-27.
- **Draft** (5): #30385 #31696 #32671 #36563 #35393
- **Loft and rib** (5): #36036 #36339 #33026 #36499 #36503. 36499 and 36503 came with `solid.rib` and `solid.web` on 2026-12-25
- **Move/Copy types and handles (Point to Point, following the bodies, several components)** (5): #35643 #35569 #32227 #37543 #34493
- **Materials and mass** (4): #25386 #34677 #27578 #34030. The namespace and its dialog came on 2026-12-27 (`CHANGELOG.md`)
- **Construction points, tangent planes (both ported 2026-12-27), align** (4): #33788 #36319 #36488 #37749
- **Dimensions and notes on the 3D model** (4): #35002 #39430 #39550 #38079
- **Navigation presets, custom navigator, Look At** (4): #35453 #37913 #38919 #33779
- **Parameters filter and views, named dimensions, export bar** (4): #28726 #34071 #33371 #35250
- **Split body or face** (3): #30697 #22836 #38585. Split Body (#30697, #38585) landed 2026-12-25.
- **Offset Face, Transform Face, Repair** (3): #38847 #33780 #34376
- **Configurations** (3): #33186 #36136 #29625
- **Sketch text** (3): #28108 #34554 #35128
- **Cable routes and named selections** (3): #35409 #35511 #33984
- **Browser folder eyes, folder menus, Expand All** (3): #33941 #36327 #33066
- **Custom shortcuts** (3): #33187 #35786 #35628. NuoCAD's keys are fixed, so its menus' fixed key texts are right except for the Mac names (PORT 36430).
- **Stepping values with keys or wheel** (3): #32261 #34753 #36484. follow-ups of backlog item a49698ee3d, still open.
- **Fillet options** (3): #36398 #36400 #34261. Full round (#36400) landed 2026-12-25.
- **Pen input** (2): #29291 #33358
- **Opening other formats with File > Open, files dropped on the window** (2): #34535 #22733. NuoCAD has no drop handler; SVG comes in through Insert SVG only.
- **Slicer hand-off** (2): #35893 #33921
- **Lattice cell grid** (2): #34877 #37570
- **Kept or rebuilt body choice** (2): #36535 #37360
- **Swap shown and hidden** (2): #33548 #36892
- **Notices (toasts)** (2): #36990 #34577
- **Thread tips and tapered threads** (2): #33146 #33199. src/ops/threadcut.ts:81 refuses taper threads.
- **Sketch fillet using up a whole line** (2): #36174 #36464
- **Whole features as operands** (2): #23780 #35016. Ported 2026-12-25 (`2026-12-25-step-bodies.md`).
- **Chamfer corners and overflow** (2): #35110 #36506
- **Agent cursor in the view** (1): #34425. NuoCAD shows an agent's marks (viewport/AgentMarks.tsx), not its pointer.
- **Revolve** (1): #33390
- **3D mouse** (1): #32045
- **Settings profiles** (1): #34090
- **Quick measure of the selection** (1): #36470
- **Cone primitive** (1): #37538
- **Scan align** (1): #33698
- **Browser search and filter** (1): #37877
- **Browser display options** (1): #28951
- **Component groups in the Browser** (1): #28302
- **Delete on a body row** (1): #39457
- **Body Name row** (1): #33665. follow-up of backlog item 3dc14b66dd (the Name field for a new body), still open.
- **Set current view as Home** (1): #35170
- **Extract a component to its own file** (1): #37381
- **Apply and keep the window open** (1): #33055
- **Cosmetic thread strokes** (1): #36121
- **Custom thread sizes** (1): #33389
- **Open a design by web link** (1): #35398
- **Show Dimension** (1): #34642
- **Helix sketch** (1): #33821
- **Automatic operation (Join or New Body)** (1): #35579. follow-up of backlog item 02ac56d12f, still open.
- **Box and lasso selection** (1): #33222
- **Markers for lost projected geometry** (1): #34724
- **Hole points picked in the view** (1): #36726. NuoCAD's Hole takes one face click or a whole sketch from a list (dialogs/HoleDialog.tsx:76); upstream's note for points of several sketches needs the pick first.
- **Converting between fillet and chamfer** (1): #33100
- **Path along a body's edges** (1): #35395

### IRRELEVANT (136)

- **Already in NuoCAD, or superseded by a later change** (22): #33191 #34406 #33416 #37137 #37269 #35358 #36902 #35364 #31143 #34545 #38936 #34420 #33278 #32249 #32987 #38497 #37919 #33532 #35245 #37803 #27125 #32584
- **Tests only** (23): #33655 #33233 #34517 #35063 #35530 #34318 #35682 #35796 #35816 #36104 #36489 #34240 #37238 #36254 #38086 #36225 #39170 #35241 #35919 #33778 #37314 #38676 #35207
- **Speed, memory, freezes and other internals of the egui app** (27): #27754 #34604 #33521 #33270 #33083 #35193 #33945 #34602 #33953 #34567 #34908 #31927 #33181 #35185 #34463 #34606 #34459 #34398 #35425 #33536 #36741 #36597 #38557 #37349 #35642 #38404 #37450
- **Refactoring, dependencies, data ids** (12): #33173 #34758 #36239 #36049 #35956 #37181 #37369 #36214 #37420 #33681 #32874 #35397
- **Desktop platforms, upstream's web storage, graphics cards, quitting the app** (11): #30911 #34548 #25608 #36680 #34531 #35174 #32992 #35473 #36354 #39633 #33738
- **Translations, fonts, colours, styling** (13): #33489 #29209 #36182 #35109 #35108 #37413 #38066 #36471 #34884 #38039 #38103 #33509 #27625
- **Reading old saved designs, kernel and command changes without a UI change (their engine half belongs to the command triage)** (27): #33574 #36476 #36876 #34388 #36911 #37973 #38214 #38850 #39133 #33216 #38311 #35632 #36536 #36106 #37505 #34715 #38500 #37854 #34369 #34035 #37373 #36206 #29831 #30621 #39021 #34727 #35430
- **Upstream's icon lint** (1): #35694

### Counts

- PORT: 44
- WAITS: 357
- IRRELEVANT: 136
- Sum: 537

## Triaged at ca999a7d (2026-12-30)

The pin move from `0b976da3` to `ca999a7d371d45aae4e5380d6d927442a1d949fd` (0.72.0 to 0.77.0). This time one triage covers
the commands and the UI together: the 1,109 merged pull requests that touch the source of a ported unit or the ledger's `ui`
paths in an area NuoCAD has. 180 PORT, 154 HAVE (NuoCAD does so already), 9 SOLVER (they arrive with the sketch solver's
crate), 498 WAITS, 268 IRRELEVANT. `ui.baseline` moved to `ca999a7d`: of its 2,657 commits since `0b976da3`, 2,111 are
inside these pull requests, and the other 546 are inside 102 pull requests on drawings, forms, plugins, the assistant,
welds, joints, rendering, PMI and tests, which NuoCAD lacks or does not need.

The lines were written from reading upstream's change and NuoCAD's code. No fault was reproduced in NuoCAD, so reproduce
one before mending it. Sizes S, M and L compare the items with each other; "value" is how much an ordinary user or agent
notices. "Changes replay" means that the port moves the result of steps saved before, so it needs a marker. NuoCAD paths
are as of `99b01fec5`: v0.19.0 moved the app to NuoCAD's own kernel module, so what a line names in `src/kernel/replicad.ts`
is to be changed in `kernel/`. What was ported since is in `CHANGELOG.md`.

| Area | PORT | HAVE | SOLVER | WAITS | IRRELEVANT |
|---|---|---|---|---|---|
| Sketch | 67 | 18 | 9 | 71 | 19 |
| Solids | 40 | 57 | 0 | 99 | 92 |
| Surfaces | 20 | 27 | 0 | 30 | 21 |
| Files, meshes, components, parameters and history | 26 | 31 | 0 | 199 | 58 |
| View, inspect, agents and the app | 27 | 21 | 0 | 99 | 78 |

### PORT at ca999a7d (180)

#### Sketch at ca999a7d (67)

- **#43338 (ef851d31f8)** | high value | M | bug | changes replay | src/sketch/offset.ts:1645 planConvex, src/sketch/offset.ts:1535 buildConvex
  - Now: An offset around a rounded outline fails the sketch as soon as the outline gets a sharp corner.
  - Change: When the source outline is no longer convex and tangent at every corner, the copy is built as an ordinary offset, keeping its curve ids where it can, instead of failing with "the offset's rounded outline is no longer convex and tangent at every corner".
  - **Ported 2026-12-30.**
- **#41863 (7483efe35b)** | high value | M | feature | src/sketch/offset.ts:958 offsetSide ("the offset collapses an arc"), src/sketch/offset.ts:525, kernel/sketch/src/solidcraft_adapter.rs:397 (left_out), kernel/api sketch request, src/sketch/kernel-solver.ts
  - Now: An offset inward by more than a small fillet's radius is refused.
  - Change: An inside fillet with a radius up to the distance is left out of the copy and its neighbours meet in a sharp corner that lies on both copies. The offset records the left-out arcs and passes them to the solver as OffsetChain.left_out (empty today). Once such an arc has room again: "an arc this offset left out has room for a copy now: delete the offset and make it again to follow the whole outline". Only new or edited offsets that were refused before change.
  - **Ported 2026-12-30.**
- **#36624 (af581eaf13)** | medium value | L | feature | src/ops/cadops.ts:1615 sketch.redefine and sketch.create, src/ops/constructplane.ts
  - Now: A sketch's or construction plane's origin and direction follow its support only.
  - Change: New parameter `attachment` on sketch.create, sketch.redefine and the construction planes: a local origin, an axis to align with, offsets and rotations on the support. With `attachment`, sketch.redefine no longer needs `plane`, and `offset`, `flip` and `frame` are refused beside it.
- **#43795 (df4a13133a)** | medium value | S | bug | changes replay | src/sketch/modify.ts:1190-1232 filletCorner, src/sketch/modify.ts:1260 chamferCorner
  - Now: A fillet or chamfer between two construction lines draws a normal curve, which can close a profile.
  - Change: When both curves of the corner are construction, the new arc or line is construction. Old steps keep a normal curve (marker), as a profile may depend on it.
- **#36952 (07801ba870)** | medium value | L | feature | src/ops/cadops.ts:1088 solid.extrude keys, src/ops/replay.ts extrude, src/ui/dialogs/Dialogs.tsx extrude
  - Now: One sketch cannot give a pin and its hole with clearance.
  - Change: New parameter `profile_offset` on solid.extrude: a signed length per side, positive outward (holes shrink accordingly). A plain 0 is refused, and so is its use with a thin wall or a surface.
- **#43364 (b30a93b42f)** | medium value | M | feature | src/sketch/autoConstrain.ts:14 MAX_AUTO_TRIALS, sketch.auto_constrain reply, src/ui
  - Now: Auto Constrain stops at its limit of solves silently and cannot be cancelled.
  - Change: Reply field `stopped`: true when the limit ended the search with freedom left and candidates untried (run it again to go on). The window shows progress and has Cancel. Upstream's limit counts solves.
- **#42745 (4120edeac7)** | medium value | M | feature | src/ops/sketchops.ts:1309, src/ops/sketchops.ts:1963 equalCurves, src/sketch/model.ts, src/sketch/constraint-error.ts, kernel/api, kernel/sketch/src/solidcraft_adapter.rs
  - Now: Equal between a line and an arc is refused (Kind::Equal in the solver adapter).
  - Change: sketch.constraint.equal takes a 2D line and a circular arc in either order (also a pair in `curves`): the line's length equals the length along the arc. Needs its own constraint kind on the way to the solver (upstream EqualLineArc {a: line, b: arc}); a full circle is refused.
- **#43289 (031c718b4a)** | medium value | S | feature | src/ops/sketchops.ts:1788 inTheWay
  - Now: The same refusal is silent about points joined to the origin or to projected geometry. Goes with #34371.
  - Change: The refusal names the constraint that joins a measured point to the sketch origin or to a projected corner or edge.
- **#42617 (922830fe41)** | medium value | S | feature | src/ops/svgops.ts, src/sketch/drawing.ts planSvgInsert, src/ui/dialogs/InsertSvgDialog.tsx
  - Now: Insert SVG cannot mirror the drawing.
  - Change: New parameters `flip_x` (left to right) and `flip_y` (top to bottom) on sketch.insert_svg, booleans, default false: mirror about the anchor before `angle` turns it; both together turn it by 180 degrees. Refused on sketch.insert_dxf: "`flip_x` is for SVG drawings; a DXF is not mirrored on insert".
- **#43115 (b3366ce7ef)** | medium value | S | feature | src/ui/viewport/Viewport.tsx:404 freePick and its hover under tools
  - Now: Faces, edges and profiles light up under sketch tools that take none of them.
  - Change: While a drawing tool runs, model edges and profiles are not highlighted.
- **#39607 (22bb9b706b)** | medium value | M | feature | src/sketch/modify.ts extendCurve, src/sketch/offset.ts:1300 releaseForTrim, src/sketch/offset.ts:1321 refuseOffsetEnds
  - Now: Extend on a curve made by Offset is refused; Trim already releases the offset first.
  - Change: sketch.extend on an offset's copy releases that offset as Trim does (each copy keeps its distance by a dimension with the offset's parameter), then extends. New reply field `offset_released`: the curve ids of the released offsets, left out when none.
- **#39703 (b1145df470)** | medium value | S | bug | changes replay | src/sketch/model.ts:1080 refreshDriven, src/sketch/model.ts:1052 (angle)
  - Now: A driven angle flips to 360 degrees less its value when an edit turns its two lines past each other. NuoCAD has the same fault: kernel-solver.ts leaves driven constraints out, so the solver's fix does not reach it, and refreshDriven measures the turn from line a to line b anew.
  - Change: A driven angle that read at most 180 degrees before the edit and would now read more has its lines a and b swapped, so it goes on reading the angle between them (20 degrees tilting to -20 reads 20, not 340). One that already read more than 180 stays as it is. Compare with the reading before the whole edit, never with one of an intermediate or discarded solve.
- **#42558 (c27443762a)** | medium value | M | bug | src/sketch/svg.ts:650 (visibility), src/sketch/svgFilter.ts
  - Now: An SVG's <style> sheet is ignored, so layers hidden by it come into the sketch.
  - Change: `display` and `visibility` from <style> rules (class, id, element selectors) apply beside attributes and `style`. The text size from a sheet waits for sketch text. Saved inserts keep their geometry, which is recorded in the step.
- **#42567 (82eb7f795e)** | medium value | S | feature | src/ui/sketch/tools.ts:925
  - Now: Snapping a line to existing points always adds constraints unless inference is off everywhere.
  - Change: The Line tool gets an option "Infer constraints": off, points still snap and join, but no horizontal, vertical, perpendicular or tangent constraint is added.
- **#40988 (a0fa29b5cf)** | medium value | M | feature | src/ops/sketchops.ts:2202 straightSlot, src/ops/sketchops.ts:2185 slotOverallCentres
  - Now: Overall Slot keeps no points at its outer ends.
  - Change: sketch.slot.overall always adds the two outer end points, held at the midpoint of each round end, and a construction centre line between them, so the overall length can be dimensioned. An end typed as an expression fixes its point. Slots in saved designs keep the form recorded in their step.
- **#42984 (d77ed0d539)** | medium value | M | bug | changes replay | src/sketch/profiles.ts:633 withoutOverlaps
  - Now: Areas on both sides of a curve drawn twice are run together. Goes with #38346.
  - Change: The two areas beside a curve drawn twice stay two profiles, each bounded by that curve once.
- **#34371 (2242ece5b2)** | medium value | S | feature | src/ops/sketchops.ts:1788 inTheWay, src/ops/sketchops.ts:1822 conflictsWith, src/ops/sketchops.ts:2536 dimension
  - Now: A dimension change refused as conflicting does not name what stands in the way.
  - Change: The refusal names the other driving dimension that already sets the size, with its value and the parameter that drives it, and suggests setting one dimension to the other only when both measure the same kind of size and were equal.
- **#34843 (b7a4bc430c)** | medium value | L | feature | src/sketch/corners.ts:12 prunePatterns, src/sketch/modify.ts filletCorner and chamferCorner, src/ops/sketchpattern.ts
  - Now: A fillet or chamfer at a corner of a pattern copy ends the pattern in NuoCAD.
  - Change: The copy keeps its place in the pattern with its own round; the round keeps its size when the original is scaled, is placed anew when the original moves, and is refused when it has no room. New copies are sharp.
- **#42488 (c4ba374cb4)** | medium value | S | bug | src/ui/sketch/tools.ts:1300
  - Now: Equal takes a selection only when it holds nothing but curves; a box also takes the lines' points.
  - Change: With a box selection Equal uses the lines (or the round curves) and passes over the points and constraints in it.
- **#40076 (afc58473c5)** | medium value | M | speed | src/sketch/autoConstrain.ts:14 and its trial loop
  - Now: Auto Constrain solves once for every candidate dimension.
  - Change: Dimensions are added and judged in groups, splitting a group only when it fails, so a sketch with many lines takes few solves (upstream: seconds in place of minutes). Saved steps keep their constraints, which are recorded in the step.
- **#41355 (f04b10b0d5)** | medium value | M | feature | src/ops/changed.ts
  - Now: An edit that leaves a later step with a new warning (a wall left floating) does not say so; only status changes are reported.
  - Change: The replies of an edit, delete, move and sketch.finish gain `warnings`: [{feature, warning}] for each later step whose warning the edit gave, changed or ended (null when it ended). Left out when empty.
- **#41588 (4d2acd8f9b)** | medium value | S | bug | changes replay | src/ops/sketchops.ts:1198 sketch.constraint.horizontal_vertical
  - Now: Horizontal or Vertical can turn the line about the wrong end and move a line that is held.
  - Change: When the line is turned level or upright before the solve, an end that lies on a fixed or fully held curve counts as held: the other end moves.
- **#41023 (b8bc106fd8)** | medium value | S | feature | src/sketch/modify.ts trimCurve, trimPath, breakCurve; reply types in src/ops
  - Now: Trim, Trim Path and Break end a sketch pattern without saying so.
  - Change: New reply field `released_patterns`: ids of the patterns the cut released, left out when none (sketch.break releases one only when it breaks a circle; a dry run lists what it would release). The app's status line says it.
- **#41699 (a3638ce8e6)** | medium value | S | feature | src/sketch/modify.ts:1198, src/sketch/modify.ts:1205
  - Now: A radius that does not fit is refused without the limit.
  - Change: The refusal names the largest radius that fits that corner, also when an existing corner's radius dimension is raised. No limit is named when the edit also moves projected geometry.
- **#41654 (43e71aab7d)** | medium value | M | feature | src/ops/commands/sketch.inspect.ts:49 profileSchema, src/sketch/inspect.ts
  - Now: sketch.inspect lists a profile's curves without order or trimmed ranges.
  - Change: Each profile gains `outer_pieces` and `hole_pieces`: pieces in order round the loop as {curve, start, end, params}, trimmed to what bounds the area.
- **#38849 (656b8f6116)** | medium value | M | feature | src/sketch/drawing.ts:198 (notes), src/ops/dxfops.ts, src/ops/svgops.ts
  - Now: A DXF or SVG whose outline comes in open by a small gap gives no hint; the user only sees that there is no profile.
  - Change: sketch.insert_dxf and insert_svg warn: "an outline in the drawing may be open: N ends touch no other curve, and two of them are G mm apart, at (x, y); a `tolerance` above that joins them". Only for a gap up to 10 mm and under 1/100 of the shorter piece, with no third end within three gaps; centre marks, dashes and hatching are passed over.
- **#40105 (648754a4d5)** | medium value | S | feature | src/ui/viewport/boxSelect.ts:52, src/ui/sketch/tools.ts:1267
  - Now: No box can be dragged while the Fix tool runs.
  - Change: A box or lasso drawn while Fix/UnFix runs fixes or releases all it takes in one step.
- **#38346 (19a14e0073)** | medium value | L | bug | changes replay | src/sketch/profiles.ts:633 withoutOverlaps, src/sketch/profiles.ts:699 settledOverlaps
  - Now: An outline drawn twice with nearly the same curve loses its large area. NuoCAD drops only twins equal within 1e-6.
  - Change: Two curves between the same ends that differ by less than the profile tolerance count as one for the areas, so the outline keeps its area and no sliver takes its place.
- **#41418 (069d5361f8)** | medium value | S | bug | changes replay | as #41091
  - Now: The exception to #41091: changing the radius of a tab's round end must not slide it along the tab.
  - Change: An arc between two parallel lines keeps its centre along the tab when its radius changes. Port with #41091.
- **#41091 (d9b4cbf5f5)** | medium value | M | feature | changes replay | src/ops/replay.ts:5995, kernel/sketch/src/solve.rs
  - Now: Changing a rounded corner's radius can move the lines beside it. Same basis as #41092.
  - Change: Before the solve the corner's arc is scaled about the corner, so the two lines beside it stay where they are. Marker needed.
- **#38030 (b37c0ebf35)** | medium value | M | bug | changes replay | src/sketch/modify.ts:280-300 recordSplit, src/ops/replay.ts callers of followSplits
  - Now: After a fillet or chamfer, a path or curve list that ran through the corner has a gap.
  - Change: Every later list of curves (path of a pipe or sweep, curves of surface.extrude) that holds both curves of the corner takes in the new arc or line between them. Fillets in saved designs keep their old meaning (marker).
- **#41092 (c4c02e623c)** | medium value | M | feature | changes replay | src/ops/replay.ts:5995 (holds of a value edit), kernel/sketch/src/solve.rs
  - Now: Changing an angle dimension may turn the first line instead of the second. Upstream builds this on an older rule NuoCAD lacks (keep_dimension_start, #6070).
  - Change: On a value edit the first line of an angle keeps its place where the constraints allow it, and the second turns. Changes what every free value edit solves to, so it needs the owner's yes and a marker.
- **#38827 (21219632d9)** | medium value | S | feature | src/ops/sketchops.ts:177, src/ops/sketchops.ts:1051 sketch.arc.center_point
  - Now: A centre-point arc keeps the radius of its start, but the reply does not say where it ends.
  - Change: Reply gains `end` ([x, y] in mm where the arc really ends; left out when `end` was a point of the sketch) and `warnings` when the given end is off the radius.
- **#39306 (dc1ca74135)** | medium value | M | feature | src/ui/sketch/tools.ts (fillet and chamfer), src/ui/viewport/Grab.tsx
  - Now: The size of a sketch fillet or chamfer can only be typed.
  - Change: An arrow at the picked corner drags the radius or distance, with a live preview.
- **#38451 (062e2389e6)** | medium value | S | feature | src/ui/viewport/Viewport.tsx:404 freePick and its hover under tools
  - Now: As #43115, for faces. Port together.
  - Change: A face under a tool that takes no face is not highlighted; its snap points still show.
- **#37690 (6d0e27cd6d)** | medium value | S | bug | src/sketch/dxfRead.ts:504, src/sketch/dxf3d.ts
  - Now: Entities a DXF hides (group 60 = 1, such as a dynamic block's unused states) are drawn into the sketch.
  - Change: Entities with group 60 = 1 are left out, inside blocks too. Sketches already inserted keep what they recorded.
  - **Ported 2026-12-30.**
- **#35901 (e180a578b5)** | medium value | S | bug | src/sketch/svg.ts (element walk)
  - Now: Every child of an SVG <switch> is drawn.
  - Change: Of a <switch>, only the first child whose conditions (requiredExtensions, requiredFeatures, systemLanguage) hold is drawn. Saved inserts keep their recorded geometry.
- **#39722 (b4ec8da73b)** | medium value | S | feature | src/ops/sketchops.ts sketch.delete, src/ops/sketchpattern.ts
  - Now: Deleting a copy ends its pattern, and fewer copies drop constraints, both without a word.
  - Change: sketch.delete replies `released_patterns` (ids). Editing sketch.pattern.circular or .rectangular replies `lost_with_copies`: [{constraint, type, sketch?}], the constraints and dimensions that were on copies no longer made. Left out when empty; the app says both.
- **#42129 (41e3d112dd)** | low value | S | feature | src/ui/sketch/reference.ts:63, src/ui/viewport/Viewport.tsx:226
  - Now: Intersect's Geometry field takes only edges, faces, sketch curves and bodies.
  - Change: The field also takes a construction plane or an axis, where sketch.intersect accepts them already; check the command for an axis (a point where it crosses the sketch plane).
- **#40649 (18cf19f484)** | low value | S | feature | src/sketch/offset.ts:1081 (pool by construction === first.construction)
  - Now: A picked construction line and the drawn curve it meets are offset as two chains.
  - Change: Picked curves that meet end to end form one chain also when one is construction and the other is not; the result does not depend on which is picked first. Curves that only `chain` finds keep today's rule.
- **#43583 (2e95c0c154)** | low value | S | feature | src/ui/viewport/scene.tsx:700-703
  - Now: A selected profile's fill does not show whether a body stands in front of it.
  - Change: Where a body covers it, the fill of a selected profile is drawn faint; elsewhere as now.
- **#43581 (759d8c5654)** | low value | S | feature | src/ui/viewport/Viewport.tsx:1369 onDoubleClick, src/ui/shell/Browser.tsx:310
  - Now: A double-click on an origin plane does nothing in NuoCAD.
  - Change: In a design without steps, components or canvases, with no tool or dialog open, a double-click on an origin plane in the view or in the Browser starts the first sketch on it.
- **#34842 (0ec012bd75)** | low value | M | feature | src/ops/cadops.ts:2097 solid.hole, src/ops/replay.ts hole
  - Now: A single hole needs its sketch point on the picked face.
  - Change: `single` holes go on a sketch point above or below the picked face: the point is projected along the hole's axis onto the face.
- **#43270 (15c02023cf)** | low value | S | bug | src/ui/viewport/boxSelect.ts:128 modelItems
  - Now: With the Sketch selection mode on and no dialog, a box still takes whole bodies. The other half (no regions when sketches are filtered off) is there (src/ui/viewport/boxSelect.ts:252).
  - Change: With no dialog and selection mode "sketch", the box takes no body, as a click takes none.
- **#40577 (ae6a4a0984)** | low value | M | feature | src/ops/projectedGeometry.ts readLink, src/sketch/link.ts
  - Now: Project and Intersect cannot follow all bodies of a feature.
  - Change: A reference `{feature: step}` stands for every live body of that feature and is resolved anew at each rebuild, so bodies the feature gains later are included.
- **#38002 (d1833fb91f)** | low value | S | bug | src/sketch/offset.ts:1535 buildConvex
  - Now: A rounded outline whose corner arc is slightly inexact cannot be offset.
  - Change: When the check of the rounded outline ("offset tangent junction no longer meets", the whole-boundary support check) fails, build the ordinary offset instead of refusing.
- **#43339 (52d5032293)** | low value | S | feature | retract in src/ops/cadops.ts, src/ui/shell/itemMenus.ts:46 deleteFeature
  - Now: Deleting a sketch that a canvas follows does not say so.
  - Change: The app asks first and names the image; the reply lists it (upstream `lost_canvases`).
- **#42837 (42493ebf9f)** | low value | M | feature | src/ops/sketchops.ts:2536 dimension, src/ui/sketch/annotate.ts:310
  - Now: A taper between two lines can only be typed as an angle.
  - Change: The value of a two-line angle also takes a diametral ratio such as `1:10` or `-1:10`: the angle is atan(1 / (2 * 10)) per side, the sign chooses the side. It stays an ordinary angle for the solver, shown as a ratio. No new solver kind.
- **#41542 (651b6376a4)** | low value | S | feature | src/sketch/modify.ts:647
  - Now: NuoCAD already works with the length the model measures now; the refusal text lacks upstream's ids.
  - Change: "solve the existing sketch constraints before extending" and its counterparts add "(conflicting: k3, k4)" with the constraint ids.
- **#41166 (1ab5383070)** | low value | S | bug | as #39306
  - Now: Placement rule of the arrow of #39306. Port together.
  - Change: The arrow stands clear of the corner on the screen, also when the view looks at the sketch at a slant.
- **#41453 (c6687f934b)** | low value | M | feature | src/view/section.ts:575 designSection
  - Now: Slice always hides the side the sketch's normal points to, so from behind the cut hides nothing useful.
  - Change: The hidden side is the one towards the viewer: it switches when the view crosses the sketch plane, and the last side is kept while the plane is seen edge-on. The state then depends on the camera, for the agent's views too.
- **#41608 (26ad7b11bb)** | low value | S | feature | src/ops/sketchops.ts:2296 tangentArc
  - Now: The tangent arc can only leave its curve straight on. The Line tool's arc mode waits (NuoCAD's Line tool draws no arcs), the command's new parameter does not.
  - Change: New parameter `direction` on sketch.arc.tangent: tangent (default), left or right. Left and right leave a line square to it, held by a Perpendicular constraint; from any other curve: "only an arc from the end of a line can leave square to it: use the tangent `direction`".
- **#41413 (d1f95e0dce)** | low value | S | bug | src/ui/sketch/annotate.ts:636 rayReach, src/ui/sketch/annotate.ts:526
  - Now: An angle dimension's extension line starts from the segment's point nearest the vertex, and a line's own angle has none.
  - Change: Each extension line starts with its gap at the end of the measured line nearest to the dimension's arc, is left out when the arc meets the line itself, and a line_angle dimension gets one for its line too.
- **#40233 (572debb8e3)** | low value | L | feature | the STEP export in src/ops/cadops.ts and src/ui/stepFile.ts:42, a new request in kernel/api
  - Now: STEP files hold no sketch curves. NuoCAD has STEP export of bodies only and no IGES.
  - Change: New parameters `sketch_curves` (true or a list of sketches) and `sketch_curves_only`: each sketch becomes one named GEOMETRIC_CURVE_SET with exact lines, arcs, circles, ellipses and splines; construction curves are left out.
- **#37649 (e7db978d85)** | low value | S | bug | src/sketch/dxfRead.ts and src/sketch/dxf3d.ts (start of the text)
  - Now: A DXF given as text with a UTF-8 byte order mark is not read whole; OBJ files and the app's file picker already strip it.
  - Change: One leading U+FEFF is dropped before the DXF is read.
- **#35513 (0b59e280ab)** | low value | S | feature | src/sketch/transform.ts:141
  - Now: Move names Break Link when it refuses projected geometry (src/ops/sketchops.ts:957); the refusal for a point does not.
  - Change: For a projected point: change the source, or use Break Link first. Today: "point p is fixed and cannot move".
- **#29316 (a4d1a22aee)** | low value | S | feature | src/ui/sketch/tools.ts:116, src/ui/sketch/tools.ts:305, src/ui/dialogs/prefsPages.ts
  - Now: The hints of sketch tools cannot be turned off.
  - Change: New preference (default on): show the hint of the running sketch tool.
- **#41041 (6a8044aeda)** | low value | S | feature | src/sketch/offset.ts:66 MAX_OFFSET_CURVES
  - Now: Offset takes at most 500 curves.
  - Change: Up to 2,000 curves in at most 500 separate chains; more is refused with both limits named.
- **#38371 (4915624251)** | low value | S | feature | src/ui/viewport/Viewport.tsx:229 (primitive pickPoint: vertex, face), src/ui/dialogs/PrimitiveDialogs.tsx
  - Now: A primitive cannot be placed on a sketch line by a click.
  - Change: Box, Sphere, Torus and Wedge take the point clicked along a shown sketch line as their place.
- **#37258 (a0a9f88f08)** | low value | S | bug | changes replay | src/ops/replay.ts:4771
  - Now: A revolve axis a hair off the sketch plane is refused.
  - Change: An axis within 1e-5 mm of the sketch plane counts as lying in it and is moved into it; today the limits are 1e-9 (direction) and 1e-6 (distance). Only steps that failed change.
- **#38540 (c76841826c)** | low value | S | feature | src/ui/sketch/tools.ts, src/ui/viewport context menu
  - Now: The right-click menu during a half-drawn circle or arc has no Cancel.
  - Change: The menu offers to cancel the shape; the tool stays on.
- **#38461 (938ea50ed0)** | low value | M | feature | src/ui/dialogs/sketchMove.ts:263
  - Now: Sketch Move/Copy takes one To point.
  - Change: With Copy on, several To points put a copy at each (one sketch.move call for each, in one undo step).
- **#37822 (3e51f1ccb6)** | low value | M | feature | src/ui/sketch/snap.ts, src/ui/keys.ts
  - Now: The snap cannot be moved to another nearby element.
  - Change: While a tool places a point, ] and [ move the snap to the next or previous curve, crossing, midpoint or point near the pointer, outward and round to the nearest again.
- **#37780 (6c3a80d3a2)** | low value | S | feature | src/sketch/offset.ts:1074, src/sketch/offset.ts:961
  - Now: The refusal of a circle or arc too small for the distance does not say how to go on.
  - Change: The refusal adds that the other side fits: turn on Flip (`side`), or use a smaller distance than the radius.
- **#38077 (a56a2b8aa4)** | low value | S | feature | src/sketch/modify.ts:513, src/sketch/modify.ts:521
  - Now: Break's refusal on a curve that nothing crosses does not say what to do.
  - Change: "nothing crosses this curve and no point is on it. Draw a curve across it or put a point on it, then break it (or give `points` to split it anywhere)", with a variant for closed curves, which need two places.
- **#38012 (e927bcba8c)** | low value | S | bug | src/sketch/dxf3d.ts
  - Now: The 3D reading of a DXF includes paper space. In NuoCAD it only decides the warning that a drawing leaves one plane.
  - Change: Entities with group 67 = 1 (paper space: border, title block) do not count in the 3D reading.
- **#37761 (48680b1b61)** | low value | S | bug | src/ui/viewport/scene.tsx:700-703
  - Now: The fill of a very small profile floats a fixed 0.01 mm above the plane and shows outside its outline.
  - Change: The lift is the smaller of 0.01 mm and 0.002 times half the height the view shows.

#### Solids at ca999a7d (40)

- **#37729 (c1399971e0)** | high value | L | bug | changes replay | src/ops/replay.ts:3942 (edge looked up by exact role); numbering src/kernel/replicad.ts:5495-5530; the record to reuse is PickedPlaces, src/ops/sources.ts:206 and src/ops/replay.ts:9470-9550
  - Now: A fillet, chamfer or other reference to a face piece or edge numbered #2, #3 by position moves to another piece when an edit adds, removes or reorders pieces; NuoCAD numbers them in numberDuplicateRoles/numberFaces and looks the edge up by the exact role.
  - Change: When a step lands with a reference whose role has a number (#n, or an edge with such a face), record where the picked piece lies (PickedPlaces, as looks, links and requirements already do). At replay take the piece at that place among the pieces of the same base role; a side of an edge that is split by a later cut keeps the half on the recorded side. If no piece or more than one fits, raise the normal conflict (rebind or retract) and never take another piece silently. Upstream instead names the piece by the neighbouring faces; that would rename every saved piece in NuoCAD. New steps only: saved steps without a record keep the number.
  - **Ported 2026-12-30.**
- **#40156 (5928646419)** | high value | S | bug | changes replay | src/ops/splitbody.ts:252 (splitGroups) and src/ops/replay.ts:7239-7417 (splitBody)
  - Now: With no keep_name_at NuoCAD gives the body name to the first group, which is the piece on the + side of the cut, however small.
  - Change: solid.split_body without `keep_name_at`: the piece of the largest volume keeps the body name, and with it its material, looks and maker; where a whole solid is the cutter, the piece inside it keeps the name as now. Ties keep the present order. Steps saved before have their pieces recorded (decided.pieces) and keep their names; a step saved without that record needs the old order.
  - **Ported 2026-12-30.**
- **#41105 (314bcf654d)** | high value | M | bug | src/sketch/profiles.ts:1292 (profileByCurves) and src/ops/replay.ts:10573 (profileDecision)
  - Now: NuoCAD finds a saved profile only by its exact set of curves, so a hole moved over the edge of the plate makes the extrude fail ("no profile is bounded by exactly ..."); upstream now cuts a notch there.
  - Change: Record with each picked profile the curves of its holes, loop by loop. When no profile has exactly the recorded curves any more, take the regions that lie inside the recorded outline and outside every recorded hole, joined into one profile. A 20 mm hole moved over a plate edge then leaves a notch. Only a step that fails today changes, so no saved shape moves.
  - **Ported 2026-12-30.**
- **#35798 (7cac75bb23)** | medium value | M | bug | changes replay | src/kernel/replicad.ts:1237-1275 (extrudeTopology), used after the merge at :1206
  - Now: A side merged from several almost straight curves is named after the curve nearest the middle of the face, so a small dimension change hands the name to another curve and later features lose it.
  - Change: When the profiles of one extrude are fused and a wall lies over more than one curve, name it after the first of those curves in sketch order and note the others (FaceInfo.also); accept the old nearest-to-middle name for steps saved before. A wall over one curve keeps its name. In PR #160 the same rule belongs in the kernel module's extrude naming.
- **#41529 (54f15b5440)** | medium value | M | bug | src/sketch/profiles.ts:1292 (profileByCurves) and src/ops/replay.ts:10573 (profileDecision)
  - Now: Same place as #41105, the other direction: a circle beside the picked area that grows into it.
  - Change: Record also the outlines that lay beside the picked profile and shared no area with it. When the recorded outline is found only in pieces, leave out the pieces inside those outlines: a circle that grows into the area leaves a notch. Build together with #41105 (one record: holes and beside).
  - **Ported 2026-12-30.**
- **#42605 (6362075cbf)** | medium value | S | bug | src/ops/replay.ts:6564-6570 (applyTool)
  - Now: applyTool warns only when no target changes; a named target that the cut misses is passed over in silence when another is cut.
  - Change: solid.extrude and every step that cuts with `targets` given: when at least one target is cut and another named one is not met or keeps its volume, the reply warning names it: "the cut removes no material from `X`". Default scope (no `targets`) says nothing.
- **#40289 (44ac314dd7)** | medium value | S | bug | src/ops/threadcut.ts:350 (planThread) and src/ops/replay.ts:7036-7095 (thread)
  - Now: planThread cuts a length longer than the wall to the whole wall in silence.
  - Change: solid.thread with `length` + `offset` longer than the round face: warning with both numbers, for example "the thread is 12 mm long, not the 20 mm asked for: the face ends there". Threads that a hole cuts have this already (thread_depth exceeds the cylindrical wall).
- **#40214 (0a2ac3a0c2)** | medium value | S | bug | src/ops/bodyPattern.ts:272-306 (the circular step)
  - Now: solid.pattern.circular lets an angle put every copy on the original and says nothing.
  - Change: Refuse at landing an `angle` that leaves 0 or whole turns between neighbours, with the words that 360 spaces the copies evenly and that a negative angle runs the other way. Where only some copies coincide, warn "N of M copies land on the original or on another copy". Saved designs still build.
- **#40648 (e49017a7ce)** | medium value | M | feature | src/ops/hole.ts:300-470 (parseHoleSpec), exprFields.ts for the expression, src/ui/dialogs/HoleDialog.tsx
  - Now: NuoCAD's hole has no print allowance and takes the bolt size only as a written size.
  - Change: New solid.hole parameter `allowance` (length or expression, may be negative, default none): added to the diameter the hole would have (given diameter, ISO 273 clearance or tap drill) and to a counterbore or countersink diameter that `head` gave; a recess diameter typed by the user stays. Refused with `modeled`. `clearance` also takes the name of a text parameter such as M4 and follows it as long as the diameter is the table's; NuoCAD has no text parameters in this place yet, so that half can follow later.
- **#37641 (baf3119962)** | medium value | M | bug | changes replay | src/sketch/profiles.ts:1023 (nestedMaterial)
  - Now: The default pick (nested material) drops the piece enclosed by holes that touch or cross in a ring.
  - Change: Extrude without `profiles`: a region inside a plate that is enclosed only between touching or crossing holes, not by any single hole, is material again. Example: four overlapping circles in a ring in a plate leave the plate's centre standing. Steps saved before keep their pick.
- **#29841 (e50c0d6f4e)** | medium value | M | feature | src/sketch/profiles.ts:177 (findProfiles)
  - Now: findProfiles leaves construction curves out, so a half section closed only by its centre line gives no profile to revolve.
  - Change: When a sketch has no closed profile, look again with each construction line whose two ends meet loose ends of the drawn curves as a closing side; projected (linked) lines never close one. A sketch that has a profile today is read as before, so no saved design changes.
- **#36500 (cbd87c794c)** | medium value | M | feature | src/ops/rib.ts, src/ops/ribWalls.ts (after the join), src/ui/dialogs/RibDialog.tsx
  - Now: Rib and Web have no root rounds.
  - Change: New parameter `fillet` on solid.rib and solid.web (length or expression, default 0, only with operation join): each edge where the sides of a wall meet the part gets a round of that radius; crossings between the ribs' own walls stay sharp; blank or 0 is no round; one that does not fit fails the step with the edge named.
- **#38957 (a6a61610f7)** | medium value | S | bug | src/ops/replay.ts:3570-3625 (solid.combine)
  - Now: solid.combine says nothing about one of several tools that lies clear of the target.
  - Change: solid.combine with operation cut or intersect and two or more tools, some but not all clear of the target: warning "1 of the 2 tools lies clear of `Base` and cuts nothing from it: `B`" (names all of them).
- **#36800 (381fabeb0a)** | medium value | S | feature | src/ops/replay.ts:3944 (conflictOf text of fillet and chamfer) and the conflict's row in the UI
  - Now: A lost edge is told by its role ("edge s1:side:l7|s3:side:c2 does not exist on step s1").
  - Change: Say the lost edge by the names of the features that made its two faces, for example "the edge where `Plate` meets `Slot 2`", and keep the role in the machine-readable part of the conflict.
- **#40524 (2dd4bc2f60)** | medium value | S | bug | src/ops/replay.ts:1883-1904 (runMirrorBody) with src/ops/replay.ts:2910 (copyCarries)
  - Now: An opposite-hand copy made by component.mirror gets the material of its source but not its look, its face looks, the colours of an imported file or its cosmetic threads: runMirrorBody never calls copyCarries, which solid.mirror and the patterns do.
  - Change: component.mirror with as: opposite_hand: every mirrored body takes the look, see-through setting, face looks, imported face colours and threads (other hand) of its source as they stand at the step, as solid.mirror does. Shapes do not change; colours of saved mirrored parts do.
- **#36368 (0118eff8e5)** | medium value | S | bug | changes replay | src/ops/replay.ts:8012-8018 (exit) with src/ops/replay.ts:11343 (holeRunOn); the entry side already works out the rise at src/ops/replay.ts:8021-8060
  - Now: The bore is run on only holeRunOn(gap) = 0.1 to 0.5 mm past an exit face, also when that face is slanted or curved, so a wedge stays across the exit.
  - Change: When a finite depth or a To Object ends on a slanted or curved exit face, run the bore on by the rise of that face across the radius (r x tan of the angle to the axis; 1.1 r on a curved face) plus the present run-on. If material of a target comes back inside that longer run, keep the present short run. Holes through square faces do not change.
- **#34798 (bf3f5423a8)** | medium value | S | bug | src/ops/replay.ts:8628-8640 (embossPieces) and :6564 (applyTool, a deboss without a face)
  - Now: embossPieces warns of separate pieces and of no change, but not of a deboss that opens the far side.
  - Change: solid.emboss with mode deboss: when the finished cut keeps no floor face of a profile (the tool's end cap is not in the result), warn "the deboss cuts right through `X`". Read it off the roles of the boolean result; no second boolean.
- **#35431 (154790c89a)** | medium value | M | bug | src/ops/replay.ts:10573 (profileDecision) and src/sketch/profiles.ts (region selection by point)
  - Now: Two regions with the same set of curves (known in TODOS.md as twin-region picks) can only be saved by a point, and profileDecision returns undefined, so a curve moved past the point hands the step the other region.
  - Change: For a point pick whose region shares its curves with another region, record on which side of each of its curves the region lies and find it again by those sides. A curve moved past the saved point keeps the picked region. Steps saved by point only are read as now.
- **#35107 (fa5c36efae)** | medium value | S | bug | src/ops/replay.ts:8010-8019 and :7914-7935 (warnings of the hole)
  - Now: A blind hole deeper than the part becomes a through hole without a word.
  - Change: solid.hole with a finite depth: when the bore leaves the last target body, the reply warning says that it goes right through, with how deep the body is there and for how many of the points. The geometry does not change. Same note in the Hole dialog.
- **#43649 (1d63b40089)** | low value | M | feature | src/ui/dialogs/HelixDialogs.tsx and src/ui/viewport/ExtrudeArrow.tsx
  - Now: The thread's length can only be typed.
  - Change: Thread dialog with a length: an arrow at the thread's end in the view, along the axis, drags `length` (as Extrude's arrow does).
- **#44250 (84172fdce6)** | low value | M | feature | changes replay | src/ops/emboss.ts:385-395 (planWrap) and src/ops/replay.ts:8518 (inferWrapTarget)
  - Now: planWrap skips a round wall whose edge the sketch plane only touches, so text over a flat face and the round beside it is raised flat in the air.
  - Change: solid.emboss (mode emboss) without `face`: profiles on both sides of the line where a flat face runs smoothly into a cylinder wall follow the wall beyond it. Where no single wall takes them, raise them flat as now and warn that a part stands off the body. A deboss does not change.
- **#42104 (3fd5996721)** | low value | M | feature | src/ui/dialogs/bodyMotion.ts:75-110 (moveBodiesCall) and BodyMotionDialogs.tsx
  - Now: Move/Copy has X, Y, Z only; the direction must be worked out by hand.
  - Change: Move/Copy dialog: a Direction row (World XYZ, or a picked straight edge, sketch line, axis, round edge or face, or flat face) with one signed distance; sent as `translate`, so solid.move does not change.
- **#42955 (2667e31537)** | low value | S | feature | src/ops/cadops.ts:6919 (mirrorMeets) and src/ui/dialogs/BodyMotionDialogs.tsx:88-127
  - Now: Mirror sets Join when an image meets its body but does not tell that a plane through the body fills a cut that is on one side.
  - Change: Tell touching from crossing: the preview answers apart, touching or crossing (the plane runs through the body). On crossing with Join, the dialog says that Join can fill a notch and offers to mirror the last cut instead (solid.mirror cannot take features in NuoCAD, so the offer waits; the note does not).
- **#39692 (228e66bdd2)** | low value | S | feature | src/ops/constructplane.ts:127 (parsePlanePoint), src/ui/dialogs/PlaneDialogs.tsx:100 and planePicks.ts
  - Now: Offset Plane's Through point and Plane at Angle's Pivot take corners, round edges, construction points, sketch points and the origin, but not the middle of a straight edge.
  - Change: Let `through` and `pivot` name the middle of a straight edge by reference, so that it follows the edge, and pick it in the view.
- **#40835 (47f7f0b92c)** | low value | S | feature | src/kernel/replicad.ts:9586 (chamfer refusal) and :8891 (fillet refusal)
  - Now: A chamfer refusal names the edge but no size that would fit.
  - Change: When a chamfer (also distance and angle) or a fillet does not fit, try about six smaller sizes by halving and name the largest that built: "largest that fits: 1.8 mm". Not for more than one failing chain, and within a time limit.
- **#43359 (be643c5b18)** | low value | M | bug | changes replay | src/ops/replay.ts:2236 (patternOfFaces)
  - Now: A circular pattern of faces made in the root about a typed axis follows the root, not the part the faces are on.
  - Change: solid.pattern.circular with `faces` of a body in another component and a typed axis: keep the axis in the component of the faces when the step lands, so the copies stay on the part when it moves. New steps only.
- **#41591 (8dfae44cc9)** | low value | S | bug | src/ops/emboss.ts:629 (layOnWall, NOT_FITTING)
  - Now: On a cylinder wall the refusal does not say which profile is off the wall; on a flat face NuoCAD names them.
  - Change: solid.emboss on a cylinder wall: check every profile, then refuse once with the numbers of those that lie off, as embossOnFace does ("profiles 2 and 5 of 6 lie off it").
- **#41425 (f20e869302)** | low value | S | feature | src/ui/dialogs/Dialogs.tsx:226-400 (ExtrudeDialog)
  - Now: The Extrude dialog explains only some of its fields.
  - Change: Tooltips on Extent Type, Direction or Reverse Direction, Taper Angle, Operation and Target Bodies that say what each does.
- **#41407 (6a217be6fe)** | low value | S | feature | src/ui/dialogs/Dialogs.tsx:226-400 (ExtrudeDialog)
  - Now: NuoCAD ported the old title-case labels.
  - Change: Extrude field labels in sentence case ("Extent type", "Taper angle", "Target bodies"), the only dialog upstream changed. UI tests that look labels up need the new text.
- **#34857 (723b2e1a0c)** | low value | S | feature | src/ops/sweeploft.ts (solid.loft params) and src/kernel/replicad.ts:3663, :3745
  - Now: NuoCAD's lofts always line circles up (CheckCompatibility(true)); the choice to keep the drawn start points is missing.
  - Change: New boolean `keep_circle_starts` on solid.loft (default false = as now): true starts each full circle where it was drawn from, so a ruled loft between circles a quarter turn apart is a hyperboloid.
- **#42293 (701e2d6749)** | low value | S | feature | src/ui/dialogs/BodyMotionDialogs.tsx (MIRROR)
  - Now: The Mirror dialog does not say that whole components can be mirrored.
  - Change: When the picked bodies are all the bodies of one or more components, show a note with a button that opens Mirror Component (component.mirror) with them. Not when a mirror is edited.
- **#41834 (af53de1e5e)** | low value | S | speed | src/ops/replay.ts:8672 (sameVolume)
  - Now: Same check as #37902, for a slot or boss in line with earlier ones, whose new faces merge into old ones.
  - Change: Do it with #37902: a tool's face noted as merged (FaceInfo.also) or a changed face area also proves the change without a volume.
- **#38261 (174166d118)** | low value | M | bug | changes replay | src/ops/replay.ts:2473 (repeated)
  - Now: Copies of a separate (operation new) rib or web are not trimmed against each other.
  - Change: Pattern of a rib or web with operation new: a copy gives up the material that the original or an earlier copy already fills, so crossing copies share no volume. A joined rib does not change.
- **#38389 (bbced2c601)** | low value | S | bug | changes replay | src/ops/replay.ts:4781 (revolveAxisIn, case "world")
  - Now: A revolve axis named X, Y or Z is read in the coordinates of the step's component, not of the world.
  - Change: solid.revolve with a world axis in a moved or turned component: turn about the world's axis as the placement stands when the step lands, recorded as {origin, dir} in the component. Steps without the record keep the component's axis.
- **#39011 (c3eeec9b37)** | low value | S | bug | src/ops/bodyPattern.ts:387-396 (featureRefusal)
  - Now: featureRefusal answers "cannot be patterned yet" for an imported body.
  - Change: solid.pattern.* with an import step in `features`: refuse with what to do instead, "`X` is an imported body: give it in `bodies`".
- **#37902 (18dc498563)** | low value | S | speed | src/ops/replay.ts:8672 (sameVolume), used at :6534, :6564, :7914, :8636
  - Now: After each cut or join NuoCAD measures the volume of the whole body before and after to see whether anything changed.
  - Change: Take a boolean whose result has a face from the tool, or lost one of the target, as changed without measuring; measure only when no such face is found. Same warnings.
- **#38725 (68d1f38f95)** | low value | S | feature | src/ops/construct.ts:719 (midplaneOf), src/ui/dialogs/PlaneDialogs.tsx
  - Now: construct.plane.midplane has no choice between the two bisectors of planes that meet.
  - Change: New boolean `other_bisector` on construct.plane.midplane (default false: halve the smaller angle, as now): true halves the larger angle. Refused with parallel planes, which have one midplane.
- **#36740 (599ebcce87)** | low value | M | bug | changes replay | src/ops/ribOutline.ts:548-580 (extended) and :349 (wallInPlane)
  - Now: A rib end drawn exactly on a round wall is in the material at the sketch plane only; extended() leaves such an end alone and without `extend` nothing is done, so a sliver of air stays at each side of the thickness.
  - Change: An open end that lies on the wall at the sketch plane but not at both faces of the rib runs on, by at most the thickness, until both faces are in the wall, inside the body the end is on and not past a gap; also with `extend` false.
- **#36814 (e42fd9c733)** | low value | S | feature | src/ops/construct.ts:487 (centreOf)
  - Now: centreOf refuses a flat face ("the face is not a sphere or torus").
  - Change: construct.point.center with a flat `face` whose outer edge is one full circle (also when it is split in arcs, also with holes) gives the centre of that circle. Other flat faces are refused with "pick the round edge instead". Points for planes and axes still refuse a flat face.
- **#36348 (6825656a52)** | low value | S | feature | src/ui/dialogs/HoleDialog.tsx:284-345
  - Now: The Hole dialog has three tooltips.
  - Change: Tooltips on Thread Type, Series, Size, Designation, Class, Depth of thread and Extents.

#### Surfaces at ca999a7d (20)

- **#36298 (eafdafa657)** | high value | M | feature | changes replay | src/ops/replay.ts:4369 (warning near 4405), src/kernel/replicad.ts:6496 matchSurfaceShapes
  - Now: surface.match gives only the rebuilt face and warns that the sheet's other faces are lost.
  - Change: New parameter keep_other_faces (boolean, default true) on surface.match. True: the sheet's other faces stay in the result and are sewn to the rebuilt face wherever it still runs along the shared edge; a warning names the faces it no longer joins or now crosses; joined faces are turned to the target's sense, with a warning; a result that closes stays a surface body. False, or a step saved before: the rebuilt face alone, as now.
  - **Ported 2026-12-30.**
- **#40388 (c865c893a1)** | medium value | M | bug | changes replay | src/kernel/replicad.ts:11843 sheetTopology, src/kernel/replicad.ts:11888 numberRepeats, src/ops/replay.ts:4902 edgeOnBody
  - Now: An extruded sheet's two end edges are named side:<curve>|end and side:<curve>|end#2 by the order of their midpoints in space, so resizing or turning the sketch can swap them, and Extend, Patch and Ruled then use the other end.
  - Change: Name the two end edges by the curve's own start and end point, not by position. After a resize or turn of the sketch, surface.extend of a picked end must lengthen the same end. Designs saved before keep the old names (marker on the extrude step).
- **#42666 (e83358f9ee)** | medium value | M | bug | src/ops/replay.ts:4902 edgeOnBody, src/ops/replay.ts:4105 surface.patch, src/ops/replay.ts:4278 surface.extend
  - Now: No warning when a picked edge with a numbered role (open:f1#2) may be a different edge after a change; faces already have such a check (replay.ts:8989).
  - Change: When a step lands, record each numbered edge's place (direction, and midpoint relative to the body's box). At replay, if the edge of that name is not the one nearest that place, warn that the picked edge may be another one and name it. The edge used does not change. NuoCAD's surface.boundary takes no body edges, so only patch and extend need it.
- **#39039 (4da94d43c4)** | medium value | S | bug | src/kernel/replicad.ts:2353 (reach in extend), src/kernel/replicad.ts:13310 reachPast
  - Now: Extend up to a face or body builds only four diagonals of the extended body plus 10 mm (reachPast from its own centre), so a farther target is reported as never met.
  - Change: The length built must cover the distance from the extended edge to the target along the direction of the extension, so a target far beyond four body diagonals, or one met at a shallow angle, is reached. 'never meets' only when the strip, built that far, really does not cross the target.
- **#41196 (68c8701d5b)** | medium value | M | bug | src/kernel/replicad.ts:6036 ruledSurface, src/ops/replay.ts:4336
  - Now: surface.ruled only checks that the shape is valid; a strip that folds over itself or runs into itself is given without a word.
  - Change: Two warnings, the strip is still built: (1) 'the strip folds over itself, so it is not 6 mm wide all along: its edge bends too tightly for that at [x, y, z]. Up to 4.166 mm fits there'; (2) the strip along an edge runs into itself, so it may not be that wide all along: try a shorter distance.
- **#40256 (3f43dec0cb)** | medium value | S | bug | src/kernel/replicad.ts:1875 offsetFaces, src/ops/replay.ts:4076; facesCross (src/kernel/replicad.ts:14060) can be reused
  - Now: surface.offset says nothing when the offsets of two faces of the picked set cross each other.
  - Change: Warning naming the two faces by position in the pick list and the point: 'the offsets of faces 1, 3 (indices 0, 2) of `P` cross each other at [x, y, z] and are not trimmed there: a shorter distance keeps them apart'. The shape does not change.
- **#42661 (db5d59bf1c)** | medium value | M | bug | changes replay | src/kernel/replicad.ts:3888 readStep (closed shells near 3950-3968)
  - Now: STEP import makes every closed shell of a SHELL_BASED_SURFACE_MODEL a solid of its own turned outward, so a hollow is counted as material.
  - Change: A closed shell that faces inward and lies inside an odd number of the same model's other closed shells becomes the hollow of the innermost one that faces outward and does not touch it: one solid, volume = outer minus hollow. The numbers of faces keep file order and the outside keeps the body's name. Imports saved before keep two solids.
- **#36280 (dc01c49820)** | medium value | M | feature | src/ops/cadops.ts:2445, src/ops/replay.ts:3822, src/kernel/replicad.ts:1690 thicken
  - Now: surface.thicken takes one number only.
  - Change: thickness may also be {sizes: [{at: [x,y,z], size}, {at: [x,y,z], size}]}: the thickness changes at a constant rate between the two points. Flat sheets only; refused when it would reach zero anywhere on the sheet.
- **#39045 (814c337a47)** | medium value | S | bug | src/ops/replay.ts:3994 surface.stitch, src/kernel/replicad.ts:1748 stitch, src/kernel/replicad.ts:12010 overlapError
  - Now: surface.stitch accepts solids and never checks whether they overlap, so the result can run through itself.
  - Change: Refuse a stitch of two solids whose common volume is more than touching: '`A` and `B` are solids that overlap, so stitching them would make a body that runs through itself: use Combine with Join instead'. Also when stitched surfaces close into overlapping solids. Solids that only touch stay allowed; a closed body kept as a surface is not a solid here. New steps are refused, saved ones keep their body with a warning (refusedAsItLands), so no shape changes.
- **#36211 (a20bb44790)** | medium value | M | bug | changes replay | src/kernel/replicad.ts:6749 faceCuts, src/kernel/replicad.ts:6800 cutAgain
  - Now: faceCuts drops, without a word, cuts that touch the kept (far) side, so a corner cut or a notch there is filled by surface.match.
  - Change: A corner cut off or a notch open to the kept side of a matched face is cut again from the rebuilt face; one that cannot be kept is named in a warning. Saved matches keep the filled shape.
- **#38648 (6f0a3642a7)** | medium value | S | feature | src/kernel/replicad.ts:10711 surfaceCornerShapes (choice near 10790), src/ops/cadops.ts:1153, src/ops/surfaceshape.ts:198, src/ops/replay.ts:4536
  - Now: surface.chamfer cannot say which of the two surfaces the first distance is measured on; the kernel chooses.
  - Change: New parameter reference: 'upward' | 'first' | 'second', default 'upward' (today's choice). 'first' measures distance on surface a, 'second' on b; flip then takes the other one; no effect when only distance is given.
- **#42575 (bde1633efa)** | low value | S | feature | src/kernel/replicad.ts:1690-1737 thicken, src/kernel/replicad.ts:12372
  - Now: The refusal of a stitched sheet whose thickened walls do not close gives no way on.
  - Change: The refusal adds: unstitch the sheet and thicken its pieces one by one. Only said when each face tried alone does thicken (upstream limits the trial to 2 s, 0.3 s in the browser).
- **#43238 (094f5e6934)** | low value | S | bug | changes replay | src/kernel/replicad.ts:1748 stitch
  - Now: Completes #41760: the same rule must hold when a separate solid is among the stitched bodies.
  - Change: With faces_one_way, adding a separate solid to the picked bodies does not change which way the sheets face. Build and test together with #41760.
- **#37048 (0214465222)** | low value | S | feature | src/ops/replay.ts:4025 surface.stitch, src/ops/replay.ts:4170-4200 mutual trim
  - Now: The warnings of surface.stitch and of surface.trim with stitch only say that edges stay open or do not meet, not that an edge already joins two other faces.
  - Change: Warning: 'N edges each lie along an edge that two other faces already share, the first near [x, y, z]: an edge joins only two faces, so the faces there are not all joined.' Same reason given by surface.trim with stitch.
- **#40389 (8339dedaa5)** | low value | S | bug | src/kernel/replicad.ts:3725 loftSheet (edge names at the end)
  - Now: Closed sections in one plane are not refused, but both rims are named ...|start and crossing or non-nested outlines are not checked. Not run: that OpenCascade makes the flat ring is an assumption.
  - Change: surface.loft through two closed sections in one plane gives the flat ring between them (area = outer minus inner), its rims named start and end after their own section; outlines that cross or are not one inside the other are refused.
- **#41760 (27dd4ad1a8)** | low value | M | bug | changes replay | src/kernel/replicad.ts:1748 stitch, src/ops/cadops.ts:2481
  - Now: Two sheets that run on into each other across a seam where a third sheet ends may be joined facing opposite ways.
  - Change: New parameter faces_one_way (boolean, default true) on surface.stitch: sheets that continue each other smoothly across such a seam are joined first and face the same way. False, or a step saved before: as now. The Midsurface half waits, NuoCAD has no Midsurface.
- **#40320 (5267d1f7c2)** | low value | M | feature | src/ops/replay.ts:4278 surface.extend
  - Now: surface.extend does not say when a side it made leaves another sheet that the side lay on before.
  - Change: Warning: '`S` no longer meets `B` along its extended side: at [x, y, z] it is N mm away. To keep them together, extend `S` before it is trimmed to `B`'. The shape does not change.
- **#36126 (9c0afec161)** | low value | L | feature | src/kernel/replicad.ts:10711 surfaceCornerShapes, src/ops/surfaceshape.ts:198, src/ops/replay.ts:4517
  - Now: surface.fillet takes only a radius.
  - Change: New parameter hold: {sketch, curves} on surface.fillet, instead of radius (radius is required unless hold is given): the round ends on the line drawn, so its radius varies. The dialog's pick field waits, NuoCAD has no window for this command.
- **#38435 (118f20a13e)** | low value | S | feature | src/kernel/replicad.ts:13949 extendFace
  - Now: The refusal exists ('the surface would run round onto itself'), without the distance that fits.
  - Change: The refusal of surface.extend on a periodic surface names the largest distance that still fits before a full turn.
- **#36124 (59915977e0)** | low value | M | feature | src/ops/cadops.ts:2422, src/ops/replay.ts:4703, src/kernel/replicad.ts:3725 loftSheet
  - Now: surface.loft cannot keep only part of its length.
  - Change: New parameter keep_between: [first, last] (section indices) on surface.loft: only the part between those two sections is kept, with the shape that all sections give it.

#### Files, meshes, components, parameters and history at ca999a7d (26)

- **#40672 (9db86e6cfd)** | high value | M | bug | changes replay | src/ops/step.ts:909 (text before the reader), src/ops/stepAssembly.ts:407 and src/ops/commands/file.insert_step.ts
  - Now: OCCT 8.0.1 does not know the complex instance LENGTH_MEASURE_WITH_UNIT + MEASURE_WITH_UNIT (RWStepAP214_ReadWriteModule::CaseStep has no such pair; STEPConstruct_UnitContext then returns "unrecognized"), so an inch file written that way comes in at 1 mm per inch, with a warning that the unit has no readable size (run 2026-12-30: a 40 × 30 × 10 inch box gives 12,000 mm³, and 196,644,768 mm³ with a plain LENGTH_MEASURE_WITH_UNIT)
  - Change: A length unit whose conversion factor is a complex instance is read with its factor (25.4 for the inch), for shapes and for placements. The insert step records that it was read so (upstream saves complex_unit_factors: true); steps without the mark keep their old size. component.update_links gets keep_units?: bool (default false: the real size; true: the size the import was saved with). Placements today go by the unit's name, so shapes and placements can disagree.
  - **Ported 2026-12-30.**
- **#43249 (9e16aab0ee)** | high value | M | bug | src/ops/step.ts:909
  - Now: NuoCAD keeps a SolidWorks feature name such as "Chamfer8" as the name of an imported body
  - Change: In a file whose header (originating system, preprocessor or description) contains "solidworks" and does not start with "SolidCraft", a solid named by one SolidWorks feature word and a number (Boss-Extrude1, Cut-Extrude12, Chamfer8, Fillet3, LPattern2; the 28 words of upstream's list in its #43249; hyphens, spaces and case ignored; optional [n]) or "Sharp Edges" counts as a placeholder, so the body takes the product's name. A word without a number or with more words is kept. Only new inserts: existing imports and links keep their names, and Update Links goes on matching by the old ones. Same rule on the assembly path (src/ops/stepAssembly.ts).
- **#39806 (6f4363d348)** | high value | M | feature | src/ops/material-params.ts:54, src/ops/materials.ts
  - Now: body.mass only takes include (counted or not); a bought part cannot be given its weight
  - Change: body.mass gets mass?: kg (number above 0, one body only; null clears it), beside or instead of include; include: false drops it. The given mass replaces volume times density in component.properties, occurrence.properties, assembly.bom, inspect.center_of_mass and inspect.measure; the centre of mass stays the shape's. It follows the body through rename, copy and paste. The inertia part waits, as NuoCAD's kernel gives no inertia. The solidcraft reader then takes body_masses.
  - **Ported 2026-12-30.**
- **#42226 (d1c847ff24)** | medium value | S | feature | src/mesh/read/threemf.ts:161
  - Now: same gap as #37656: per-triangle properties are not read
  - Change: A body takes the colour its triangles show (pid/p1 of the triangle before the object's default); where triangles differ the design either keeps them per triangle, as glTF paint does, or takes the one covering most of the surface with a warning, as upstream words it.
- **#41296 (64634e8514)** | medium value | S | bug | src/runtime/runtime.ts:590
  - Now: a body the kernel cannot mesh is drawn as nothing, silently, and the empty mesh is cached
  - Change: When the display mesh of a body fails, the view says so once by the body's name with the kernel's reason, instead of drawing nothing without a word.
- **#41825 (612fe0d76f)** | medium value | S | bug | src/ui/file.ts:578
  - Now: the browser's save picker refusing with NotAllowedError or SecurityError is thrown on, and nothing is saved
  - Change: When showSaveFilePicker is refused with NotAllowedError or SecurityError, Save, Save As and exports write the bytes as a download instead; AbortError stays a cancel, other errors are still reported.
- **#40762 (1242ccc6b0)** | medium value | M | bug | changes replay | src/ops/step.ts:445, kernel/occt/shim/exchange.cpp:156
  - Now: NuoCAD reads with OCCT's default of taking exact and tessellated shapes (kernel/occt/shim/exchange.cpp:135) and counts TESSELLATED_SOLID as a body (src/ops/step.ts:445), so by reading the code a part given both ways comes in twice; not run with a file
  - Change: A part the file gives several shapes of, all but one named as alternatives, comes in once: the exact shape before a mesh. The reply gets representations?: [{part, name?, kind: exact|tessellated, status: used|left_out}]. An exact solid and a mesh the file does not tie together both come in, with a warning that both count in the mass. Saved imports keep their bodies.
- **#40568 (8eba1e7366)** | medium value | M | bug | changes replay | src/ops/replay.ts:3570
  - Now: Split Body already hands face colours on (pieceCarries, src/ops/replay.ts:7465); a join does not: solid.combine and a joining feature leave the used-up body's face looks behind
  - Change: After solid.combine with operation join, faces of the target that came from a tool body keep that tool's own face colours (appearance.assign on faces, and colours from an imported file). The target's own looks win on faces both had. Undoing or deleting the join gives them back to the tool.
- **#42093 (16d29e554c)** | medium value | M | bug | src/mcp/files.ts:361
  - Now: nuocad-mcp file.save writes without looking whether the file changed on disk since it was opened or saved; the browser save does not look either. Only saveDirectory has the check, and file.save gives it no version
  - Change: file.save onto the open design's own file remembers its size and time (or hash) from open or last save and compares right before the rename; when they differ it refuses with Conflict and writes nothing, naming another path as the way out. The app does the same through the file handle's lastModified and asks. This is more than upstream's fix, whose base check NuoCAD lacks.
  - **In NuoCAD since 0.20.1** (2026-12-30): `file.save` looks once more right before it replaces the file.
- **#35562 (3243e01fb0)** | medium value | S | feature | src/ops/cadops.ts:1140 and 2821
  - Now: mesh.convert always replaces the mesh
  - Change: mesh.convert gets replace_source?: bool (default true: the solid takes the mesh body's place and name). false keeps the mesh and adds the solid beside it as "<mesh> Solid". The Reduce Mesh half waits, as NuoCAD has no mesh.reduce.
- **#39843 (d09ef45bbc)** | medium value | S | feature | src/ops/cadops.ts:5036
  - Now: component.delete takes one component; deleting several replays the design for each
  - Change: component.delete takes either component or components: [ids or names], deleted as one undo step with one replay; a name given twice counts once; a parent and its child together are allowed.
- **#39704 (78c458f652)** | medium value | S | feature | src/ops/commands/file.insert_step.ts, src/ui/stepFile.ts, src/mcp/tools.ts:74
  - Now: packed STEP files are not read
  - Change: file.insert_step and the app's picker take .stpZ and .step.gz/.stp.gz: gzip or a zip holding exactly one STEP file, unpacked under the size limit STEP files have now; a packed file always comes in as a copy, link: true is refused.
- **#37656 (3e93beb0da)** | medium value | M | feature | src/mesh/read/threemf.ts:161
  - Now: src/mesh/read/threemf.ts reads no colours at all: base materials and colour groups are both ignored
  - Change: A 3MF object's colour comes in as the body's look: from basematerials displaycolor and from colorgroup colours (#RRGGBB or #RRGGBBAA, alpha as opacity), by the object's pid and pindex. Together with #42226.
- **#37682 (485d3473fa)** | medium value | M | feature | src/mesh/read/obj.ts
  - Now: src/mesh/read/obj.ts ignores mtllib, usemtl and Kd
  - Change: Bodies of an OBJ file take the diffuse colour (Kd, with d or Tr as opacity) of the .mtl file beside it. The file-tool and the app must hand over the .mtl as glTF's companion files are; a missing or unreadable .mtl gives one warning and no colour.
- **#38760 (6432e594a1)** | medium value | S | bug | src/ui/stepFile.ts:104, src/ui/meshImport.ts:205, src/ui/meshPick.ts:21
  - Now: the app shows only the first warning of an inserted STEP or mesh file
  - Change: Every warning of an inserted file, a converted mesh and an updated link goes into the message list (store messages), the status line keeping the first with the number of the others.
- **#33886 (42a90e97eb)** | medium value | M | feature | src/ops/commands/file.export_step.ts:119
  - Now: file.export_step writes a flat file as soon as bodies are given
  - Change: With bodies given in a design that has components, the file is an assembly: one product for each placement, at any depth, that holds a given body, under its component's name; given bodies of the design itself go into the top product. A design without components is written flat as now.
- **#36703 (2cbdcc4f32)** | medium value | S | bug | src/ops/parameters.ts:975
  - Now: a parameter list in JSON that starts with a UTF-8 byte order mark takes the JSON branch and then fails in JSON.parse
  - Change: parameters.import strips one leading U+FEFF before it chooses JSON or CSV (CSV already does). Theme files are read with Blob.text(), which drops the mark; NuoCAD has no plugin or material library files.
- **#36525 (840dcb08fc)** | medium value | S | bug | src/ops/parameters.ts:1000
  - Now: splitCsv splits rows at line feed only, so a CSV saved with carriage returns alone is one header line and imports nothing
  - Change: A carriage return outside quotes that no line feed follows ends a row; CR LF and characters inside quotes stay as they are.
- **#43365 (bea7cb233c)** | low value | S | feature | src/ui/meshPick.ts:11, src/ui/store.ts:525
  - Now: the refusal names Convert Mesh in words only
  - Change: A tool's refusal of a mesh body carries a Convert Mesh button, in its window and in the status message, which closes the tool and starts Convert Mesh on that body. Status needs an optional action.
- **#44424 (02723bb6f3)** | low value | S | bug | src/solidcraftImport/context.ts:383
  - Now: the reader of solidcraft files freezes some formulas with bare numbers to a number when the design's unit is not mm
  - Change: Reader only: a formula with up to six bare numbers in a design in cm, m, in or ft is kept as a formula with the unit written after the fewest bare numbers that give the same value (upstream with_unit_on_bare_lengths), instead of its number. The rest of the pull request waits for design units, which NuoCAD does not have.
- **#43623 (e1ad6e733f)** | low value | S | feature | src/ops/replay.ts:10415
  - Now: solid.move with copy: true is named Move in the timeline
  - Change: A new solid.move step with copy: true is named "Copy/Move" (then numbered as others are). Names given by hand stay. As NuoCAD works names out at replay, decide whether old designs change too; upstream names new steps only.
- **#40816 (5c9c13078f)** | low value | M | feature | src/ops/appearance.ts:16
  - Now: a look has name, colour and opacity only
  - Change: appearance.assign gets emissive?: {color, strength 0 (off) to 10000}, which needs color or appearance; copied, pasted, replaced, listed and chained with the look and written to exported files that hold it. The picture may draw it or not (upstream's does not yet). The solidcraft reader drops it silently today (src/solidcraftImport/convert.ts:245).
- **#36346 (263397928f)** | low value | L | bug | src/ops/compareBodies.ts, src/mesh/compare.ts
  - Now: inspect.compare measures on display meshes (src/ops/compareBodies.ts:167), as upstream did before; whether the thin turned rod of upstream's test fails in NuoCAD was not run
  - Change: A rod 5 m long and 1 mm across and its copy turned 7.5 degrees about its axis compare identical at tolerance 0.001 mm: distances are taken to the exact faces. Run that case first; if NuoCAD's finer meshing passes it, no port.
- **#37726 (9aeddd3d04)** | low value | S | feature | src/ops/commands/file.export_step.ts:221
  - Now: no warning about very short edges
  - Change: file.export_step warns by name of each written body with edges shorter than 0.001 mm, with their number and the shortest length; bodies of components placed nowhere are not counted.
- **#39708 (1d800c22e1)** | low value | S | bug | src/ui/keys.ts:300
  - Now: the page asks before it closes only for unsaved changes and voice notes, not while an export is being computed or written
  - Change: While an export or save is running, closing the page or quitting the desktop app asks first (beforeunload), and the desktop app closes once the file is written.
- **#36342 (7e719e7db8)** | low value | M | feature | src/ops/materialCard.ts:433, src/ops/material-params.ts
  - Now: NuoCAD's material cards stop at schema 3
  - Change: material.create, material.edit, material.inspect, material.properties.validate and .directional take schema_version 4: a value's diameter, section area, temperature range, casting area and class, transverse and diagonal direction, reduction of area, Poisson's ratio alone, clad secondary moduli and repeats per thickness and method. Cards of schema 1 to 3 read as before.

#### View, inspect, agents and the app at ca999a7d (27)

- **#39831 (0d5a019f21)** | high value | S | bug | src/view/headless.ts:70, src/ui/agent/view.ts:87 (both pass the whole design's bounds to `turned`); params in src/mcp/view.ts
  - Now: A picture's fitted view frames the whole design even when `isolate` or `hide` leaves a small part of it in the picture, so the asked-for body can be tiny or off to one side.
  - Change: screenshot with a `view` (standard view or "fit") and `isolate`/`hide` frames the bounds of the bodies the picture shows, not the whole design. Upstream also takes `fit: true` beside `camera` or a standard view; NuoCAD has only view: "fit". An empty selection of bodies falls back to the design's bounds.
  - **Ported 2026-12-30.**
- **#43612 (372c489277)** | medium value | S | feature | src/ui/viewport/menus.ts:19 (empty-space menu), src/ui/store.ts (hiddenBodies)
  - Now: Bodies are hidden and shown one at a time; no command hides all of them or brings them back.
  - Change: Show/Hide All Bodies in the empty view's menu: hides every shown body; run again it shows exactly those. A body hidden before stays hidden, one made since stays shown, a renamed one is followed. Agents need the same through a view tool. Upstream has no default key for it.
- **#43296 (34cc6e5ada)** | medium value | M | feature | src/ops/commands/inspect.section.ts:51 (result) and :97 (regions)
  - Now: inspect.section.measure returns area, perimeter and centroid only; upstream now also gives the second moments, which an agent needs for bending stiffness.
  - Change: Reply gains `x_axis` and `y_axis` (the cut plane's directions the numbers use), per body `centroid` and `second_moments` {ixx_mm4, iyy_mm4, ixy_mm4}, and per region `second_moments` about that region's own centroid. No parameter changes.
- **#36693 (185a0a73a3)** | medium value | M | feature | src/ops/rib.ts:20 (RibParams, RIB_KEYS), src/ops/ribWalls.ts, src/ui/dialogs/RibDialog.tsx
  - Now: solid.rib and solid.web have one `extend` flag for both ends; upstream sets each end by itself.
  - Change: New parameters `start_mode`, `end_mode`: auto (default, follows `extend`), sketch (stop at the sketch end), distance, support (run to the nearest support along the tangent); `start_offset`, `end_offset`: a length, required with distance (positive trims, negative extends along the tangent), optional clearance with support, refused with the other modes. Saved designs without them rebuild as before.
- **#41471 (fe0e3fc277)** | medium value | S | feature | src/ops/commands/inspect.measure.ts:14 (params, result)
  - Now: inspect.measure has neither a short reply for many bodies nor a box round all of them.
  - Change: New parameter `summary: true`: per body only name, volume_mm3, bbox, faces and closed (or name and error), plus `total` {volume_mm3, bbox}. The full reply also gets `total` with `bbox`, the box round the bodies of the page (NuoCAD's reply has no `total` today).
- **#36697 (0ebb9645fa)** | medium value | L | feature | src/ops/rib.ts:28 and :69 (direction), src/ops/ribWalls.ts, src/ui/dialogs/RibDialog.tsx
  - Now: solid.rib and solid.web grow only in the sketch plane or along its normal; upstream takes any direction.
  - Change: `direction` also takes `custom`, which requires the new parameter `growth`: [x,y,z], {axis}, {edge: point} or {sketch, curve}. Straight curves only (one straight run for a rib); `extend` and `symmetric` are refused with it; `growth` without custom is refused. Saved designs rebuild as before.
- **#41171 (f85a53cb10)** | medium value | S | feature | src/ui/boot.ts:15
  - Now: When the app's code fails to download the page only says to reload; there is no button and no second try.
  - Change: A download that breaks off is tried again before giving up; the message then says why the last try failed and a "Try again" button reloads the page.
- **#40760 (5619deaaa9)** | medium value | M | bug | src/ui/viewport/materials.ts:94 and src/ui/viewport/scene.tsx:320 (visible edges)
  - Now: Faces are pushed back in depth by the same amount as upstream did (factor 1, 8 units), so from far away an edge behind a thin wall is drawn through it. Seen in the code, not reproduced on screen.
  - Change: A closed, opaque body does not draw an edge whose adjoining faces are both flat and both turned away from the eye. Edges of open or see-through bodies and edges beside curved faces are drawn as before.
- **#39773 (73f14c1df7)** | medium value | S | feature | src/ui/dialogs/Dialogs.tsx:172 (Chip)
  - Now: Pick fields of the dialogs are plain div elements: Tab skips them and only the mouse can activate or clear one.
  - Change: A pick field takes the focus with Tab/Shift+Tab and shows the focus ring; Enter or Space makes it the active field without pressing OK; its clear button works from the keyboard and leaves the focus on the emptied field. The dialog's first focus stays where it is.
- **#40173 (f1bceff9f5)** | medium value | S | bug | src/ops/cadops.ts:5450 (canvasCall) and :5311 (the canvas list of a delete)
  - Now: Two canvases can get the same name through canvas.edit, and a command naming it silently takes the first one.
  - Change: A canvas name that two or more canvases share is refused, and the refusal lists their ids; a step id still finds its canvas. Recorded steps hold the id, so replay does not change.
- **#37782 (7bd4516720)** | medium value | S | bug | src/ui/viewport/view.ts:69 (clipPlanes)
  - Now: With the eye close to or inside the model's box NuoCAD's perspective near plane goes down to 1e-3 mm or less, and WebGL's 24-bit depth then resolves only coarse steps, so hidden faces can show through. Seen in the code, not reproduced on screen.
  - Change: In perspective the near plane is never closer than about 1/1024 of the distance between eye and target; the floor is min(1e-3, distance/1000) mm today. Orthographic views do not change.
- **#38153 (baadbedd09)** | medium value | S | bug | src/mcp/tools.ts:179 (lookUp)
  - Now: An agent that sends a tool's name (screenshot, batch, get_state) as a command id is told only "no command" and perhaps an unrelated nearest id.
  - Change: An id that is the name of one of the server's own tools is refused with "<name> is a tool, not a command: call the tool <name>", in place of the nearest command id.
- **#34980 (44db67e7ea)** | medium value | M | feature | src/ops/featureBodies.ts:26 (commands with target_features), src/ops/cadops.ts:1111 (solid.hole's keys), src/ops/primitives.ts:57 (OPERATION_KEYS), their dialogs
  - Now: solid.hole, solid.box, solid.cylinder, solid.sphere and solid.torus take their target bodies by name only; the other solid commands also take the steps that made them.
  - Change: New parameter `target_features` (step ids) on these five commands: the cut or join goes to every body those steps have at each rebuild, together with `targets`. For a primitive it is refused with operation new. Upstream refuses a hole's `body` that is not among the named bodies; NuoCAD's hole has no `body`. Saved designs rebuild as before.
- **#43769 (4fcbce5b11)** | low value | S | bug | src/ui/section/SectionDialog.tsx:74 (cancelLabel)
  - Now: The Section Analysis dialog's button says Done while a new cut is being made, though it discards the unsaved cut.
  - Change: The button is labelled Cancel for a new cut as it is for an edited one.
- **#43646 (7e0056af10)** | low value | S | feature | src/ui/section/SectionDialog.tsx, src/ui/section/dialog.ts:65, src/ui/prefs.ts
  - Now: A cut always keeps the side it had; NuoCAD has no option to turn it towards the viewer.
  - Change: Option "Face the View" in Section Analysis, off by default and remembered (preference `section_faces_view`): each newly picked plane is flipped once, if needed, so that its cut face looks at the viewer.
- **#36696 (0d8ef547a7)** | low value | M | feature | src/ui/dialogs/RibDialog.tsx, src/ui/viewport/ExtrudeArrow.tsx (the arrow to reuse)
  - Now: Rib and Web have no handles in the view.
  - Change: While the Rib or Web dialog is open, arrows in the view drag thickness, depth and each end's distance; the end handles need #36693's end modes. In-plane and normal walls only, not a custom direction.
- **#43484 (7ccea04f78)** | low value | S | feature | src/ui/dialogs/extrudeArrow.ts:39 (ARROW_TIP, ARROW_STEM_REACH), src/ui/viewport/featureDims.ts:41, src/ui/prefs.ts
  - Now: The size of the drag arrows in the view is fixed.
  - Change: Preference `drag_arrow_scale`, 100 to 200 percent, default 100, typed in percent: arrows are drawn and can be grabbed that much larger. Between two handles in reach the nearer one takes the press.
- **#42073 (82bb117b33)** | low value | M | feature | src/ops/commands (new read-only command), src/ops/canvasops.ts
  - Now: NuoCAD traces canvases into dimensioned sketches but cannot check a chain of read lengths against the overall one.
  - Change: New read-only command `canvas.check_dimensions`: canvas, sketch, `chain` (2 to 256 consecutive lengths) and `overall`, each {from, to, pixel, mm, confirmed: true}. Returns the readings, `sum_mm` and `mismatch`. Changes nothing.
- **#43161 (167ad16271)** | low value | S | bug | src/view/datums.ts:33 (axisDashes), src/ui/viewport/ConstructionLines.tsx
  - Now: A construction axis across a large model gets dashes of 1/400 of its length, so in a close view it looks like a solid line.
  - Change: The axis is first cut to the view, grown by a twentieth on each side, and only that part is dashed at the usual dash size, so dashes stay visible at every zoom and few are drawn.
- **#41473 (bad5b328fb)** | low value | S | feature | src/mcp/tools.ts:486 (list_commands)
  - Now: list_commands always returns id, effects, signature and summary for each match.
  - Change: New optional parameter `fields`: the fields each entry keeps (the id always). Upstream's lower default match counts do not apply, as NuoCAD's tool filters by pattern and does not search.
- **#42080 (aea2c51c92)** | low value | S | bug | src/ops/commands/inspect.silhouette.ts:133
  - Now: inspect.silhouette rounds mm_per_px to 4 decimals, so the size computed for a part of a few micrometres to a millimetre is wrong.
  - Change: `mm_per_px` rounded to 9 decimals; box_mm stays at 4. The text reply rounds every number to 6 decimals (src/mcp/render.ts:52), so check that the value reaches the agent.
- **#42364 (bb314bc079)** | low value | S | bug | src/ui/viewport/sectionCap.ts:52 (capMesh), src/view/render.ts:428
  - Now: The cut faces of two overlapping bodies lie in one plane with the same depth offset, so their colours can flicker into patches. Seen in the code, not reproduced on screen.
  - Change: Where the cut faces of two bodies overlap, one body (the earlier) covers the whole overlap in one colour, in the view and in the headless picture. Areas and hatching do not change.
- **#39596 (b86d349819)** | low value | S | bug | src/ui/shell/Timeline.tsx:42 (tip), names in src/ui/shell/features.ts:31
  - Now: A timeline step's tooltip shows the command id, for example "Fillet1 (solid.fillet)".
  - Change: The tooltip names the feature's type in plain words, for example "Fillet1 (Fillet)", in the timeline and the Browser.
- **#40181 (fa152787e5)** | low value | M | feature | src/ui/store.ts (selection kinds), src/ui/viewport/pick.ts, src/mcp/view.ts (selection.get)
  - Now: A cut face cannot be selected in NuoCAD; view.pick reports it as section_cap only.
  - Change: A click on a cut face selects it: new selection kind `cut_face` {body, plane, point}, shown in the selection line, taken by select.set and reported by selection.get. selection.delete leaves it alone and says that it belongs to the section. The readout gives its area.
- **#40340 (74f4feaf32)** | low value | S | bug | src/ui/canvasActions.ts:250 and :252
  - Now: Two canvas menu entries are typed with three dots, where the other menus use the ellipsis sign.
  - Change: "Trace Region…" and "Vectorize with Unlimited-SVG…" with the sign …. Upstream's check that refuses typed stand-ins in texts is optional.
- **#38995 (c65e4fc6d0)** | low value | S | bug | src/ui/dialogs/canvas.ts:462 (traceTolerance), src/ui/dialogs/insertSvg.ts:178 (dpiOf)
  - Now: Trace Region's tolerance and Insert SVG's resolution in dpi read their number with Number(), so a decimal comma is refused, though length fields take it.
  - Change: Both fields take a decimal comma (0,5 reads as 0.5). A comma beside a point (1.234,5) stays refused.
- **#37712 (345ab0aadf)** | low value | L | feature | src/ui/section/picks.ts:16 (SECTION_PICKS), src/ui/section/dialog.ts
  - Now: The Section dialog takes one plane or flat face; upstream places a cut through axes and points too.
  - Change: One cut from up to three references among planes, flat faces, axes, straight edges and points, for example three points, or an axis and a point. The latest pick replaces a single plane; an invalid set keeps the previous cut in view and reports the error.

### SOLVER at ca999a7d (9)

- #43085: Exact end tangent for a spline's curvature constraint (issue #43035); replaces NuoCAD's own patch 43035. Nothing to pass or read.
- #41964: solve_after_value_edit keeps the side of a dimensioned corner (keep_corners). It measures missing old driving values on the drawn geometry itself, so NuoCAD passes nothing new. A saved value edit can solve to another (the kept) side on replay.
- #43082: Large offsets solve in one block per offset piece (issue #43036); replaces NuoCAD's own patch 43036. Nothing to pass or read.
- #39759: The solver reports smooth joints that a value edit doubled back in `folded`, which answer() in kernel/sketch/src/solve.rs already reads and refuses. The engine-side addition (a line under 0.001 mm that no longer lies level or upright counts as shrunk) has no NuoCAD counterpart: NuoCAD checks shrinking only while dragging (src/sketch/drag.ts:38).
- #40107: A line or circle tangent to a spline, conic or ellipse is exact in the solver now. Nothing to pass (the flag for designs saved before is upstream's document). Done 2027-01-01: the tangents of splines and ellipses are offered; NuoCAD still names the touching place itself (`touching` in kernel/sketch/src/solidcraft_adapter.rs), as two free-form curves are compared by polylines and a bare end on the other curve counts as a touch.
- #42612: The walk after a link move stops after a set amount of work in large sketches. Nothing to pass.
- #41572: Tangent holds when a line already ends on two equal circles. Inside the solver, nothing to pass.
- #42397: flips_from_stored now also reports level and upright lines, so a link move that turns one over is walked instead of jumped. NuoCAD's from_solved (kernel/sketch/src/solve.rs) hands solve_after_link_move the sketch from before the jump; upstream hands the one the jump left. As it is, NuoCAD always walks and may replace a good jump: pass the jump's result, with the points held by a Fix marked fixed.
- #40464: An arc saved with an arc length of 0 can be given a normal length again. Inside the solver, nothing to pass.

### HAVE at ca999a7d (154)

- #43371: A projected cylinder side or hole wall is found by its role again at each rebuild (src/sketch/link.ts:445 followLink).
- #43076: Edit Sketch with a hole selected opens the hole's sketch (src/ui/actions.ts:431 reads the step's `sketch`). NuoCAD has no Edit Profile Sketch entry in any feature's menu.
- #43847: A spline that crosses itself is split into carriers at its exact parameters (src/sketch/profiles.ts:74).
- #39145: A pattern's copies are known by their place in it (src/ops/bodyPattern.ts).
- #42983: Every changing command reports the steps whose status it changed (src/ops/changed.ts).
- #39755: The construction dialogs, the only ones that take sketch lines and points as axis or point, take them from the selection too (src/ui/dialogs/planePicks.ts:190 datumPreselection). Move, Mirror and Pattern take no sketch line as axis even by a click.
- #41940: Both regions of a spline that crosses itself are found (src/sketch/profiles.ts:104).
- #43252: Offsets of a section's lines and arcs keep their curves when a round changes size (src/sketch/link.ts:528 rebuildLink). Free-form links, which NuoCAD lacks, wait.
- #43009: A path trim records {curve, pieces: []} for a curve taken away whole (src/sketch/modify.ts:386-392), so its features miss it.
- #40540: A stitched body keeps the roles of its faces, so a sketch follows them (src/ops/replay.ts:4009).
- #41497: A button's tooltip shows the shortcut of the command it runs (src/ui/shell/Toolbar.tsx:25); NuoCAD has no split buttons.
- #38393: The offset's walk is made anew when a rebuilt link reads the other way round (src/sketch/offset.ts:1200, src/sketch/link.ts:528).
- #36822: A mirrored piece that merges into its source stays known by step and role.
- #36682: The coordinates have an opaque background (src/ui/styles/viewport.css:473).
- #38931: More than 1000 references are refused, not ignored (src/ops/projectedGeometry.ts:25, src/ops/cadops.ts:12890).
- #39466: A refused call leaves the log untouched; the checks of sketch.redefine run before anything is written (src/ops/cadops.ts:1615).
- #40326: A saved region that later falls into pieces keeps all of them (src/ops/replay.ts:6064 foundApart, touchNote).
- #37104: Resources of the templates can be subscribed to (src/mcp/server.ts:73).
- #43266: Shell openings are references to faces, not points on them.
- #41341: runMotion (src/ops/replay.ts:1983) and runPattern refuse a body listed twice. Scale is not in NuoCAD.
- #43019: Copies keep the material of their source by its maker (patternCopyCarries, addSeed in src/ops/replay.ts:2188, 2425, 2910).
- #40223: `features` of a pattern takes step ids and names.
- #42778: A renamed body keeps its maker, on which material, hiding and selection hang.
- #43596: A lost `about` edge is a conflict to rebind; NuoCAD never falls back to the old place in silence.
- #37339: inspect.compare_designs (src/ops/compareDesigns.ts).
- #43372: What stands on a plane that did not build is skipped or a conflict; it never falls back to the old frame.
- #43227: Copies take the source's looks at replay, whatever is retracted.
- #36815: The edges of all copies are rounded or chamfered in one kernel call (repeatedBlend).
- #40735: As #37855.
- #41605: A copy's name avoids bodies used up or taken back too (uniqueBodyName with ctx.consumed), and bodies are bound by maker, not by name.
- #41801: An edited move opens with its axis and angle (keptAxisName, src/ui/dialogs/bodyMotion.ts:71).
- #42538: Material and looks hang on the maker step, so a new body of an old name starts without them.
- #43172: As #37855; meshes and holes are keyed by the bodies they read.
- #39788: firstClosing (src/kernel/taperclose.ts:42) finds the first closing also of holes and slots, and the refusal gives a distance and an angle that build. To Object on slanted faces is not in NuoCAD.
- #42677: Steps keep their component's frame, and moves between components are recorded per step (feature_frames).
- #42522: A placement that would leave a Combine with a part placed twice is refused with the step named (src/ops/cadops.ts:11485-11502); component.paste_new gives the independent copy that upstream now makes by itself.
- #40272: A round edge given as `through` is its centre (src/ops/constructplane.ts:134).
- #34809: The kernel's fillet and chamfer follow tangent chains on copies too (repeatedBlend, src/ops/replay.ts:2718).
- #43080: Patterns read live relative frames (relativeFrame) for bodies of other components.
- #43362: Face looks on a copy hang on the copied face's place on that face, not on a corner (carry, src/ops/replay.ts:1960).
- #40305: Sweep and pipe paths are references, as #39724.
- #40176: The threads of bodies used up by a join go to the body left (absorbed, giveThreads in src/ops/replay.ts).
- #43340: embossCall returns "No shown body to change: show one" (src/ui/dialogs/calls.ts:135), which the dialog gives as the reason.
- #42723: Pasted steps bring their recorded pieces along (`decided`, src/ops/pastenew.ts:264), so the name stays on the same piece. Read in the code, not tried.
- #40817: A join that leaves bodies apart keeps them as separate targets with their own maker and name.
- #36819: Ribs run on into the material past the hit (ribOutline.ts:383) and `extend` is settled on the exact body; separate ribs are cut off at the exact faces (ribWalls.ts).
- #40546: As #38535; a copy's name comes from its place in the pattern (patternMaker).
- #34755: The refusal names the edge and what is in the way (src/kernel/replicad.ts:8835-8900).
- #41600: Copies by solid.move keep the body's threads (copyCarries in src/ops/replay.ts).
- #41429: layOnWall reads each wall face's own angles (wallAngles, src/ops/emboss.ts:204, 608), and planWrap refuses a wall that is not a rectangle. Not run on upstream's notched wall.
- #42964: Upstream took #37937 back; NuoCAD keeps its conflict.
- #41666: An amend is one entry of the log; undo takes back that entry only.
- #37937: A corner whose edges are gone is a conflict to rebind, not the nearest other corner.
- #41636: Editing a hole fills the dialog from the step, not from the selection.
- #40745: A piece apart is part of the same body and is copied with it.
- #40569: A piece that first appears on an edit gets the source's material and looks (pieceCarries, splitPieceBody in src/ops/replay.ts:7429-7500).
- #40064: parseHoleSpec checks that `clearance`, `thread` and the others are text that is not blank before any rule between them (src/ops/hole.ts:320).
- #40757: withCopies cuts with all copies in one boolean.
- #37855: Steps are memoised by the hash of what they read.
- #39676: As #36815: one kernel call for all copies.
- #39724: Fillet and chamfer edges are references {step, role}; an amend that sends them again changes nothing.
- #38830: On a flat face the refusal numbers the profiles that lie off it (src/ops/replay.ts:8480); sketch text, whose words upstream names, is not in NuoCAD. The cylinder wall is under #41591.
- #35806: A join of separate targets needs a contact that kernel.meets proves; an undecided one merges nothing (src/ops/replay.ts, applyTool).
- #40581: As #40757.
- #38535: Pieces of a joined copy stay in one body in NuoCAD, named by the step.
- #40972: edgeThrough (src/ops/replay.ts:2773) takes only an edge within 1e-6 of the copied place and refuses otherwise.
- #40251: To and From faces are references; a lost one is a conflict.
- #35239: Each coil refusal names its own parameter and its limit (src/ops/coil.ts:105-172).
- #38175: NuoCAD names picked edges by step and role, so a nearer edge of another body is never taken.
- #31068: Skipped copies leave the list before any tool is placed (src/ops/bodyPattern.ts:311), and a Combine's tools are kept with the step (`applied`), so they are not looked up by name.
- #40091: A primitive's point and its sizes are both in the step's component (src/ops/primitives.ts:195), so nothing is read in two frames.
- #37768: The pieces to choose from come with the preview from the core, whatever is placed (src/ui/dialogs/SplitBodyDialog.tsx:17).
- #40920: The hole's thread tool is planned from the bore's own wall, whichever recess stands over it (threadWall, planThread).
- #40603: As #40972; the case upstream broke and repaired in between.
- #34393: As #40757: one boolean takes all tools.
- #37545: surfaceCornerShapes (replicad.ts:10711) works on the sewn sheet; a hole beside the seam is no ground for refusal.
- #38430: extend trims only the grown face and refuses a target that already meets the extended face (replicad.ts:2296), so a sheet never gets shorter.
- #41796: keptPieceWith (replicad.ts:14179) keeps only the piece that holds the original face.
- #37550: A keep point keeps the connected piece it lies on (replicad.ts:2118 trim).
- #42886: patchEdges (replicad.ts:1981) refuses a fill that runs far outside its loop and says how far.
- #39037: OpenCascade's sewing joins smooth neighbours at the default tolerance, and thicken refuses a result that is open or has no volume (replicad.ts:1690, 1748).
- #42473: The rebuilt face takes the target's oriented normal at the seam, so a reversed target is followed (matchSurfaceShapes, replicad.ts:6496).
- #43430: extend cuts only the grown face, never the sheet's other faces (replicad.ts:2296, extendFace 13949).
- #41449: A closed surface stays a surface unless stays_surface is false (solidCount, reverseFaces replicad.ts:1849).
- #42619: A free-form tool face is taken only to its own surface's bounds (replicad.ts:13322 trimCutter).
- #42771: keptPieceWith (replicad.ts:14179) checks how far the kept piece reaches and refuses otherwise.
- #41785: A change of the reference surface along the seam is refused whatever the sheet's size (surfaceCornerShapes; tests/surface-shape.test.ts:828).
- #40241: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): a moved part does not change what they name.
- #38498: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): no point can land on an edge's corner.
- #42069: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): a patch follows a moved part.
- #42045: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): timeline.edit sends no saved points.
- #39786: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): a point on a seam's end cannot pick the wrong edge.
- #41601: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): offset, untrim and ruled keep their picks when the part moves.
- #40356: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): faces are not found by display triangles.
- #40788: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): a rim is named, not picked by a point.
- #38562: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): trim and extend up to a face keep to that face.
- #38991: An edge reference that cannot be read is refused by the parameter check (surfaceRefs, cadops.ts:9744), never skipped.
- #30569: Construction curves are refused by every surface command (cadops.ts:8674 curvesError, tests/surfaces.test.ts:205). Upstream leaves them out instead, with omit_construction.
- #40623: extensionMeets (replicad.ts:14033) finds it and EXTENSION_MEETS (replay.ts:10267) warns or refuses; only the place is not named.
- #38691: A body that encloses no solid has no mass (measure().closed and the bill of materials).
- #40311: References are {step, role} and bodies are named by the step that made them, resolved at replay (replay.ts:4902 edgeOnBody, 9744 surfaceRefs in cadops.ts): loft and boundary sections are sketch curves by id; NuoCAD has no window for them.
- #37428: Trim takes its pieces from the splitter's own history, so a corner face is not dropped (replicad.ts:2118).
- #43715: src/ui/actions.ts:302-305 disables both exports while there is no body
- #43631: an agent cannot start a new design in the app, and opening one in the app asks about unsaved changes first (src/ui/file.ts dropChanges); nuocad-mcp holds one design, as upstream's command line does
- #43482: exports with a path never write over the open design (src/mcp/files.ts exportTo); the other writers do not exist
- #43267: src/ops/section.ts:294 matches planes whatever point of them is named (sameCut) when a saved section is shown beside another
- #44029: src/mcp/files.ts resolves links to their real path before it checks the folder
- #43038: src/ops/commands/file.save_mesh.ts reads ascii whenever the format is STL, also from the extension
- #43138: the kernel measures exact face areas (OCCT)
- #42729: src/mcp/files.ts:227 looks at the read-only flag anew at each save
- #41851: hidden state and material follow the step that made the body (src/ui/store.ts hiddenMakers), not its name
- #42598: an agent cannot start a new design in the app, and opening one in the app asks about unsaved changes first (src/ui/file.ts dropChanges); nuocad-mcp holds one design, as upstream's command line does
- #42622: src/ui/meshExport.ts:142 and src/ui/dxfExport.ts:32 replace characters a file name cannot have; a design is named after its file
- #41687: src/mesh/read/gltf.ts reads sparse accessors, with and without a base buffer view
- #41660: src/mesh/read/stl.ts lower-cases the keywords and counts facets it cannot use
- #40170: bodies belong to their component and every occurrence shows them (src/ops/replay.ts worldBodies)
- #42497: inspect.parameter_sweep works in a copy (ReadContext.withParameters) and never touches the design
- #41947: src/mesh/read/stl.ts splits lines at CR LF, LF and CR
- #39785: a face look is found by face role and by what lies on that face (src/ops/replay.ts:8949), not by a joined name, so it stays on its piece
- #35812: bodies belong to their component and every occurrence shows them (src/ops/replay.ts worldBodies)
- #40321: F2 renames the picked saved section (src/ui/section/actions.ts:182); named selections do not exist
- #38992: src/ops/exportPath.ts:29 takes .step and .stp only, so a .stpx path is refused
- #34819: a face look is found by face role and by what lies on that face (src/ops/replay.ts:8949), not by a joined name, so it stays on its piece
- #38117: linked STEP files are read by content (asset) and frame, not by path spelling or an earlier read (src/ops/linkUpdate.ts, src/ui/linkHandles.ts)
- #38011: mass is worked out only for closed bodies (src/ops/commands/assembly.bom.ts:96), so an open mesh gives null
- #37680: component.paste_new rewrites every step id of the copied steps, the mirror source included (src/ops/cadops.ts remap)
- #38828: NuoCAD refuses pbr looks altogether (src/ops/appearance.ts:139), so nothing misleads
- #38018: linked STEP files are read by content (asset) and frame, not by path spelling or an earlier read (src/ops/linkUpdate.ts, src/ui/linkHandles.ts)
- #37658: src/mesh/read/ply.ts reads numbers with Number() and checks only positions, so nan(ind) in a normal does no harm
- #37000: src/ui/boot.ts:22 says so when the app's code does not load
- #35198: src/ops/commands/file.insert_step.ts refuses unknown keys
- #36113: roundReported (src/ops/expr.ts:455) goes through toExponential, which writes -0 as 0
- #36405: file.save names a design by its resolved path (src/mcp/files.ts), so another spelling is the same file
- #43689: A change made on an old state is refused: every change carries expected_revision and a stale one is a Conflict (src/mcp/tools.ts metaOf).
- #43634: openZip and readProject check the zip's central directory before reading any part (src/project/container.ts:208); .sc files go through the same check.
- #43672: Toolbar rows and buttons show the command's help under its name (src/ui/shell/Toolbar.tsx:23, tooltip).
- #43575: Search lists only commands the UI can start and leaves the agent-only ones out (src/ui/commands.ts:397 AGENT_ONLY, :400).
- #39311: The window says "nothing was checked: there is no pair of bodies to compare" (src/ui/dialogs/InterferenceDialog.tsx, result note).
- #40561: inspect.measure already takes `body` (src/ops/commands/inspect.measure.ts:46).
- #42471: Browser rows do not take the arrow keys, so no key acts twice; fields and menus keep theirs (src/ui/keys.ts keysElsewhere).
- #42516: The headless renderer draws the grid before everything else (src/view/render.ts:359).
- #42515: Cut faces are real geometry with depth in the headless renderer (src/view/render.ts:428).
- #42028: A refused parameter is named by its path in every BadParams refusal, amend included (src/ops/errors.ts).
- #42037: Double-clicks come from the browser's own event, which follows the system's speed.
- #41618: A batch runs inside the runtime and lands whole or not at all, so nothing of anybody else's is rolled back (src/mcp/tools.ts batch).
- #41374: Buttons keep the browser's focus outline or have a focus-visible rule (src/ui/styles/dialogs.css:25, viewport.css:763).
- #39847: view.state and the pictures' replies tell which bodies the user hid (src/mcp/view.ts:122, :261); get_state holds no view state by design.
- #40291: The scroll wheel setting and the smooth-wheel question work in the browser and in the desktop app alike (src/ui/viewport/gestures.ts, wheelHint.ts).
- #35487: The file handlers put no second copy of the path before a refusal (src/mcp/files.ts, searched).
- #39173: Every generated theme solves its error text for a contrast of 4.6:1 on the error surface (src/ui/theme/colors.ts:475).
- #39528: NuoCAD clips only the text it was given, never its own list of accepted values (src/ops/errors.ts:55).
- #22770: Swipes and wheel notches are told apart for each event, so no preset has to change (src/ui/viewport/gestures.ts:27).
- #37869: The scrollbar's whole 8 px takes the press; only its drawn part is thinner (src/ui/styles/index.css:396).
- #35194: A coordinate beyond the model range or not a number is refused (src/ops/section-params.ts, src/ops/schema.ts:140).

### WAITS at ca999a7d (498)

**Sketch**

- #34249 #43353 #36828 #40950 #37351 #40252 #37687 #37074 #39567 #40527: NuoCAD lacks sketch text and fonts
- #44430 #42874 #42588 #41289 #40268: NuoCAD lacks offsets of free-form curves
- #39734 #41850 #40183 #39146 #39305: NuoCAD lacks constraints of 3D sketches other than Coincident
- #43699 #43139 #39632 #39359: NuoCAD lacks equation curves
- #35035 #43342 #40723: NuoCAD lacks Project to Surface
- #43292 #42067 #38937: NuoCAD lacks drawings (sheets)
- #41780 #40365 #37546: NuoCAD lacks Intersection Curve
- #43755 #36917: NuoCAD lacks sheet metal
- #41442 #41854: NuoCAD lacks projected free-form curves
- #35151 #40051: NuoCAD lacks a Patch of a 3D sketch loop
- #39179 #40342: NuoCAD lacks dimension tolerances and PMI
- #43582: NuoCAD lacks Create Components from Bodies with their sketches
- #43269: NuoCAD lacks frames, edge flanges and hems
- #43465: NuoCAD lacks rounding the Line tool's last corner
- #43454: NuoCAD lacks selection.delete of sketch geometry from outside the sketch
- #39684: NuoCAD lacks body edges in a path (NuoCAD's paths take sketch curves only)
- #43268: NuoCAD lacks open offsets with free ends (`free_ends` is always false)
- #41589: NuoCAD lacks Measure of sketch curves
- #42699: NuoCAD lacks the Endplate command and its sketch
- #42553: NuoCAD lacks SVG export of a sketch
- #42501: NuoCAD lacks moving several dimension texts together
- #43541: NuoCAD lacks bodies of their own for a cut's pieces
- #43393: NuoCAD lacks a loft centerline
- #42827: NuoCAD lacks Boundary Surface
- #43427: NuoCAD lacks Finish with AutoConstrain
- #43018: NuoCAD lacks conics
- #33300: NuoCAD lacks custom frame members
- #41394: NuoCAD lacks the grid preference for visible crossings
- #41412: NuoCAD lacks names given by the caller for sketch curves
- #41181: NuoCAD lacks sketch groups
- #41658: NuoCAD lacks snaps to other sketches
- #41820: NuoCAD lacks a window for Blend Surface (NuoCAD's is a command only)
- #40690: NuoCAD lacks a window for Loft (NuoCAD's loft is a command only)
- #39962: NuoCAD lacks points of a 3D sketch placed by parameters, and Paste
- #38907: NuoCAD lacks Look At along edges and curves (view.normal_to)
- #40232: NuoCAD lacks Curvature Comb and Minimum Radius
- #39007: NuoCAD lacks Cut in a sketch (Copy, Cut, Paste)
- #38556: NuoCAD lacks Sketch Scale
- #37931: NuoCAD lacks Export Current View as DXF
- #36981: NuoCAD lacks timeline Copy and Paste (Paste New copies a whole component and rebinds every reference, src/ops/pastenew.ts)
- #37560: NuoCAD lacks hidden placements and browser folders (NuoCAD hides bodies only)

**Solids**

- #36701 #42993 #42776 #37776 #41610 #41160 #37143 #40989 #40946 #37865: Offset Face
- #43487 #39764 #41712 #40216 #40263 #41576 #38774 #40323 #37608: Joints
- #37329 #39916 #38010 #41392 #38960 #41130: Variable fillets
- #43520 #41168 #38349: Gusset
- #40449 #42937 #39204: Pattern on Path
- #43521 #42891: Scale
- #42217 #37748: Align
- #43556 #41345: Delete Face
- #41323 #36014: Guide rails of lofts
- #41695 #33860: Press Pull
- #41467 #41466: Free Move
- #42211 #41177: Offset Face and Draft
- #43901: Sheet metal and perforated bodies
- #37751: Move by position and orientation in a chosen frame; NuoCAD's Move has translate and one turn
- #44634: Move's drag arrows on bodies
- #44658: A design's own units (document.units); NuoCAD is in millimetres only
- #43380: `after` (a fillet put in at an earlier place) and edges as of an earlier step need steps inserted into the timeline, which NuoCAD has not
- #44605: Several designs in the tabs of one window; NuoCAD has one design per page (src/ui/viewTurns.ts keeps one view)
- #44484: To Object on curved faces, and revolve to an object
- #43439: To Object on a face that is not parallel to the sketch
- #43804: Transform Face
- #43190: Designs in other units, and timeline.add
- #39772: Offset of a whole solid; surface.offset works on sheets. Rule to keep: refuse a solid shrunk past its middle
- #39431: Replace Face
- #43064: Emboss on spheres, cones and tori; NuoCAD refuses these faces
- #42698: Corners of mesh bodies as picks
- #43017: Remembered dialog values
- #42835: Welded parts
- #42455: Split Face
- #39765: Split Face as a member of a pattern
- #36955: The warning of a sealed cavity after a cut; NuoCAD has no such warning at all. Upstream's rule: name the cavity, let the user accept it, drop the warning when a later step opens it
- #42584: Captured positions
- #42571: Fillet with fit: reduce
- #42495: Extrude To Next
- #42914: Offset, Transform and Replace Face. Rule to keep for that port: refuse a face move that leaves a fillet behind
- #39331: Joints and captured positions
- #42884: Copies of components by Move; occurrence.copy and component.paste_new are commands of their own
- #42265: Delete Face and picks on imports without a mesh
- #42865: As #42914, for copies in a pattern or mirror
- #41945: Fillet and chamfer that keep the edges beside them (keep_edges)
- #41586: Reference edges of a cylinder, and Cone (src/ui/dialogs/PrimitiveDialogs.tsx, "Not ported")
- #42682: As #42914
- #41025: A ground shadow that follows the bodies of a preview; NuoCAD's scene has no such shadow
- #41479: Free Move's assisted turns
- #39534: Sheet metal: splitting a bent sheet
- #42076: Print faces of a body
- #35968: Guide rails of lofts and sweeps
- #41896: Patterns of components
- #41379: Copies of picked features by Move
- #40708: Drawing cosmetic threads in the view
- #34784: Curvature fillets
- #39777: Reference edges of holes
- #37763: Move's drag handles and their steps
- #39056: Text in sketches (sketch.text)
- #39754: As #36955
- #40375: Pattern To Object
- #40165: Reference edges of holes and cylinders
- #36441: Fillet of two faces
- #38993: Designs in other units
- #39518: Several designs in tabs
- #37407: keep_edges on chamfers
- #37390: Growing a solid by an offset
- #36394: Parting Draft
- #34360: Move's gizmo
- #40736: Draft
- #37745: Corner setbacks of fillets

**Surfaces**

- #34709 #39454: Midsurface is not ported
- #41889 #37870: Edit Face is not ported
- #37648: NuoCAD's extrudes, solid and surface, have no start offset (cadops.ts:11736 'is not ported'): start_offset and from (point, plane, construction point or sketch point)
- #43481: Inset Surface is not ported
- #41773: Offset of a curve along a surface (surface.offset_curve) is not ported
- #38234: Patches with continuity g2 against a face are refused (this OpenCascade build's filling fails on G2); upstream's reply field tangent_corners goes with them
- #42688: Surface Morph is not ported
- #40629: NuoCAD has no window for the surface commands (src/ui has none): only options in windows were added
- #39219: extend: true on surface.fillet and surface.chamfer is refused as not supported yet (surfaceshape.ts:227)
- #36537: Matching a target in another component: cross-component references wait for step A2
- #42049: Extending a trimmed edge of a curved face is refused as not supported yet (replicad.ts extendFace); mode law builds a strip off any edge
- #40628: NuoCAD has no window for the surface commands (src/ui has none): Back to Bounds and Extend the target too
- #42033: surface.boundary takes sketch curves, not body edges with continuity
- #42954: mutual trim's extend, and trim with a list of sheets, are not ported: the end that stops short
- #36233: mutual trim's extend, and trim with a list of sheets, are not ported: growing both surfaces
- #41718: A loft that starts from a body's edge chain is not ported
- #41838: Rebuild Surface and Edit Face are not ported
- #42100: mutual trim's extend, and trim with a list of sheets, are not ported: parts the next sheet passes by
- #37365: Edit Face and Rebuild Surface are not ported
- #40657: mutual trim's extend, and trim with a list of sheets, are not ported: warning when an extended sheet ends on nothing
- #37918: A loft that starts from a body's edge is not ported
- #34892: New command surface.convert_to_nurbs; NuoCAD has no Convert to NURBS
- #37839: mutual trim's extend, and trim with a list of sheets, are not ported: every end of a folded sheet
- #38978: Shortening a tangent strength of 1 where the surface would fold needs surface.boundary through body edges with continuity and strength
- #40631: NuoCAD has no window for the surface commands (src/ui has none): the Fullness field
- #37867: The message belongs to upstream's Copy with a face selected, which NuoCAD does not offer
- #38160: Check Machinability is not ported
- #40496: Patch from 3D sketch loops (profiles_3d) is not ported: no such parameter in src/

**Files, meshes, components, parameters and history**

- #43735 #44281 #44285 #37923 #43122 #41131 #42496 #42832 #41581 #41580 #38271 #39791 #41477 #39828 #37795 #38854 #36744 #40424 #40077 #40408: saved results of a design and the comparison with an older version's (NuoCAD replays every design)
- #43749 #40337 #43367 #42956 #43205 #38152 #40378 #41848 #42175 #40259 #42026 #42157 #39825 #37980 #39685 #39174 #39168 #39177 #35947: joints, motion studies and dragging of assemblies
- #43477 #40104 #42460 #37342 #41331 #38706 #38612 #38971 #38912 #38246 #39748 #39465: linked designs (NuoCAD links STEP files only)
- #42901 #42171 #42556 #40798 #42680 #43262 #42949 #42881 #42646 #42743 #42167 #42018: fasteners, standard parts and gears
- #43020 #40191 #43020 #42631 #42798 #40015 #36660 #38467: drawings
- #40298 #40099 #41390 #38781 #40319 #39592: several designs open in tabs of one window
- #43729 #43301 #43396 #42653 #38939: PMI: tolerances, datums and annotations
- #43171 #42838 #43536 #43357 #39020: Extract to File
- #42294 #34086 #40602 #34083 #35433: OpenUSD import and export
- #41853 #41225 #40660 #41136 #39745: mesh.convert with method reconstruct
- #43386 #42966 #42970 #39705: STEP XML (.stpx) and the work instructions of AP242 edition 4
- #43392 #42009 #41116 #39680: sheet metal
- #43828 #43652 #43237: end plates
- #40278 #41026 #40505: FreeCAD import
- #41844 #40489 #39763: reading a newer version's design with fields it does not know
- #44043 #43077 #43358: copying and pasting features
- #42591 #41277 #37486: recovery of unsaved work, in NuoCAD since 0.20.0 with nothing of these left to port
- #38342 #40544 #36219: Repair Part and healing of imported parts
- #40696 #41472 #40095: run_script
- #38263 #39303 #38110: a bill of materials window (NuoCAD has the command assembly.bom only)
- #42246 #42274 #40215: Revert to Saved and checkpoints
- #42224 #37490 #37876: configurations
- #43940 #41648: saved selection of a STEP assembly's parts and links to STEP assemblies read lazily
- #43647 #40945: units of a design (NuoCAD designs are in mm)
- #40538 #39623: renaming a body
- #40575 #36532: wall thickness check
- #41779 #37659: VRML import
- #42272 #39521: IGES export
- #41350 #38938: Paste Bodies and named selections
- #41280 #39574: point clouds
- #38084 #36109: sending to a slicer
- #38670 #37654: Package
- #38220 #36978: a list of recent designs
- #43753: GLB export
- #43841: switching a step off (suppress), which inspect.parameter_variants would then set per variant as suppress?: {feature: bool}
- #36894: a second 3D view for picked parts
- #43722: import of .tif elevation maps
- #42448: export as OpenSCAD code
- #40089: contact sets
- #42967: a check of uncertainty names in STEP files
- #43658: URDF and SDF export
- #43593: marking the step of a picked face or edge in the timeline
- #43366: names of single instances (an occurrence is always <component>:<n>)
- #43615: folders in the timeline
- #43498: keys for fine steps in value fields
- #43506: an own list of finishes
- #42741: one STEP file per part of an assembly
- #39471: parameters behind a feature's sizes (parameters.change reaches named parameters and sketch dimensions)
- #41646: a choice of the AP242 edition (NuoCAD writes one)
- #39659: a window for a component's part properties (component.metadata.set is for agents only today)
- #42676: hiding a whole component in the browser (NuoCAD has eyes on bodies only)
- #43189: counting pattern and mirror copies of a part in the bill of materials (src/ops/bom.ts header)
- #42982: frame members
- #31874: tool panels described to agents
- #41664: using a file's own normals: NuoCAD works out the shading itself
- #40087: the greatest distance from a point to a body (inspect.distance_to_body gives the nearest only)
- #40227: moment of inertia: the kernel gives none, and about is refused (src/ops/commands/component.properties.ts:101); port axis and vertex with it
- #36949: a remembered Flat faces choice for the files saved beside the design (NuoCAD writes them with the defaults)
- #34085: friction and restitution of materials, used only by the OpenUSD physics export
- #38219: Reduce Mesh
- #37892: section planes that follow a face, edge or part (NuoCAD's saved planes are fixed)
- #38958: Paste from Another Design
- #38198: a file size limit set in Preferences
- #36379: Component Colors view
- #38727: notices of what a paste left out: only joints and motion links are left out, which NuoCAD has not
- #38681: several theme files at once: the picker takes one
- #38312: Save All
- #37790: Show in folder
- #40864: mesh.convert with repair
- #39660: circuit board import
- #37655: OBJ export
- #40488: material library files
- #36853: picking a parameter into a value field
- #36799: generators reading tables
- #36581: body groups

**View, inspect, agents and the app**

- #42628 #38424 #41752 #37397 #36389 #39538 #38952 #39702: Sheet metal
- #42953 #42210 #42302 #39205: Inspect Holes
- #42031 #43121 #39852: Joints
- #40300 #38832 #39206: Sheet metal recognition
- #42186 #42695 #40834: Frames
- #43854 #41216: Point clouds
- #43412 #39631: 3D annotations
- #43557 #33353: Drawings
- #43103 #36972: Mouse gestures
- #43127 #42022: Machinability check
- #43278 #36463: Contact sets
- #42086 #42021: Overhang analysis
- #42161 #38151: Joints in the Browser
- #40948: Kept measurements: NuoCAD's Measure measures whole bodies; it has no measuring between items and no results panel to keep them in
- #43794: Look At with a second pick: NuoCAD has no view.normal_to; it only looks at the open sketch
- #42927: Welds
- #36402: A visual style per body
- #43842: Measuring the distance between two items (inspect.measure refuses `items`)
- #43624: Standard parts
- #42159: Design tabs and the assistant's document commands
- #40433: Frames and endplate connectors
- #43181: Joint animation
- #44000: Motion studies
- #44237: Drawings and motion traces
- #43474: Timeline folders and range selection
- #36893: Swapping shown and hidden items
- #43155: Measuring between two faces (`part_offsets` needs inspect.measure with items)
- #42702: Checkpoints and several open designs in one server
- #40558: New command inspect.value_at (draft and curvature of a face at a point): NuoCAD has no draft or curvature reading. A candidate of its own, see the report
- #43253: Joints and Capture Position
- #39743: 3D annotations (tolerance frames)
- #40870: The Tab and Slot command
- #42890: The start page
- #40706: Zebra analysis
- #42297: Sections that follow a reference (#37892, in the data area's list)
- #41922: 2D history of drawings
- #41000: Undercut analysis
- #43682: Recover Design
- #40211: Personal libraries
- #43390: The number pad for touch and pen
- #43178: Assembly constraints between work axes and planes
- #41167: The analyses that take a direction (draft, overhang, accessibility)
- #43206: Reordering features by dragging in the timeline
- #41689: run_script and script trials
- #40285: Notes on the model
- #40194: Measuring between items, and selectable cut edges and corners (after #40181, selecting a cut face)
- #42889: Groups in the Browser
- #42562: A Measure panel for two items and Quick Measurement
- #41451: A FreeCAD navigation preset
- #41250: Joints and motion plots
- #40765: Saved clash checks (new commands assembly.clash_review.*): NuoCAD keeps intended contacts with a reason but no earlier check to compare with. See the report
- #42120: Thickness analysis
- #40379: Checkpoints
- #39110: run_script
- #40157: Look At a section: needs view.normal_to, which NuoCAD does not have
- #30082: Custom view navigators
- #41941: Timeline folders
- #41332: inspect.measure in NuoCAD has no "not built" answer that names a failed feature; this only widens upstream's
- #40559: New command inspect.check_body: NuoCAD has no command that checks a body's soundness. A candidate of its own, see the report
- #40549: A timeline docked at the side
- #38056: Cosmetic threads in pictures
- #34084: OpenUSD physics and joints
- #40410: The material and appearance dialogs take bodies only; steps as bodies there belong to docs/plans/2026-12-25-step-bodies.md
- #38365: Measuring selected edges (`enclosed` needs inspect.measure with items)
- #37936: A CATIA navigation preset
- #40467: Welds; labels in NuoCAD's pictures count only bodies
- #40253: Library picks
- #38946: 3D annotations (tolerances)
- #38982: Section Stack
- #39022: Draft, accessibility and overhang analyses
- #38580: Measuring one selected face (`area_moments` needs inspect.measure with items)
- #39175: Analysis cards
- #38411: NuoCAD takes no files dropped on the window
- #37934: Attachments that a face cannot keep: canvas.decal in NuoCAD has no such refusal and no fixed-plane choice

### IRRELEVANT at ca999a7d (268)

**Sketch**

- #42594 #42486 #38154: Translations
- #44012 #43714: Upstream's repair of face names on Update Links; NuoCAD's faces are named by step and role
- #37319 #40423: Convert Mesh in designs saved by older upstream versions
- #42146: Exactness of upstream's own surface intersection
- #43594: Upstream's own kernel (a narrow spline loop); NuoCAD extrudes with OCCT
- #43416: Upstream's saved section records
- #43230: A warning about upstream's face history; NuoCAD names faces by step and role and has no such history to lose
- #41340: Upstream finds a projected edge by a saved point; NuoCAD by step and role
- #42179: Ids with a colon in upstream's window
- #41998: Upstream's demo
- #39590: Upstream's own loft surface
- #41080: Upstream's own kernel cutting along a spline
- #37804: Speed of upstream's linked designs
- #40664: A test of upstream's
- #37991: Upstream's icon check on Windows

**Solids**

- #43441 #34239 #36533 #35206 #44200 #43937 #40600 #38963 #43192 #34935 #42328 #39449 #39006 #34310 #41077 #40927 #41096 #41035 #35641 #39866 #40587 #40667: Geometry of solidcore (fillet and chamfer code only, no change of a command or a rule); NuoCAD builds with OCCT
- #43251 #41957 #41042 #40528 #40700 #38170 #35858 #41145 #41701 #36781 #34151 #39351 #40851 #41047 #40730 #37596 #40533 #40072: Geometry of solidcore (shell code only, no change of a command or a rule); NuoCAD builds with OCCT
- #42474 #37838 #40662 #42693 #38744 #40383 #37266 #39428 #36376 #38819 #41039 #40517 #40852 #39227 #40853: Geometry of solidcore (boolean code only, no change of a command or a rule); NuoCAD builds with OCCT
- #44255 #42924 #41716 #42801 #41003 #40169: Names or files of older upstream versions, or upstream's numbering of pieces on a mesh; NuoCAD numbers by exact positions and has no such files
- #37440 #37245 #38783 #33226 #41565: Geometry of solidcore (solid code only, no change of a command or a rule); NuoCAD builds with OCCT
- #44456 #37323 #40093: Picks saved as points; NuoCAD saves a step and a role
- #43571 #42481 #42097: Shape of outward shell walls in solidcore; OCCT builds these walls itself
- #44217 #44089: Reads holes from another kernel's body; upstream's own kernel interface
- #41663 #37030: Streams previews while a size slider is dragged; NuoCAD's size fields have no sliders
- #42140 #39889: Upstream's own tab menu and folding ribbon on touch
- #38837 #34097: A refusal inside solidcore for a result it got wrong; NuoCAD checks OCCT's results in its own way
- #43727: The app's own Chinese fonts
- #43920: solidcore's join refused the rib; the outline NuoCAD makes is joined by OCCT
- #33688: Outward shells of bodies with a sealed void in solidcore; the rule (a sealed void stays hollow) is OCCT's offset's business in NuoCAD
- #42804: Speed of solidcore's shell
- #41675: Slivers solidcore leaves for a spline outline drawn twice; NuoCAD's profile search drops doubled curves before the kernel
- #41036: Upstream's stitching of walls that touch; prisms are OCCT's in NuoCAD
- #41782: A test corpus of upstream's names
- #34474: A known failing test of the SMLib import
- #40043: A test only
- #39073: Speed and early refusal in solidcore's chamfer
- #40582: solidcore's chamfers on unfolded sheets
- #35484: Upstream's worker counts and result checks

**Surfaces**

- #42929 #37569: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: its mitre at sweep corners; NuoCAD sweeps with OpenCascade's corner modes
- #42813: Keeps files saved with an older version of upstream's own match geometry
- #39116: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: reading back STEP files that SolidCraft itself wrote
- #40138: An example script of Convert Mesh
- #43518: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: flatness test of a bent tube's end ring
- #43072: Speed of upstream's own extension of spline walls
- #41607: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: patch filling near a round rim
- #40286: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: trim of a fillet's blend
- #38191: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: STEP cylinders and cones with a bent seam; OpenCascade reads the exact surface
- #36277: Speed of upstream's own STEP reader
- #42142: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: untrim of flat sheets with notches
- #41869: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: extending a cone that runs to its point. Not run in NuoCAD: its extend has no check for growing a cone past its point
- #39348: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: cutters that barely cross an edge
- #35005: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: thickening trimmed discs at large scales
- #40699: Refactoring and a test, no change of behaviour
- #38980: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: filling holes of five or more sides
- #40047: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: thickening patches of five or six sides
- #40923: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: a regression with crowned patches
- #40414: Geometry fix in upstream's own kernel; states no rule NuoCAD lacks: stitching a blend whose edges weave
- #38886: Speed: copies of a body while checking points; NuoCAD has no such copy

**Files, meshes, components, parameters and history**

- #43578 #43526 #44015 #43926 #42177 #41127 #42024 #43204 #43322 #41320 #36445 #38347 #39585 #38062 #37772 #37805 #36865 #39600: threads, caches or memory of upstream's engine and its egui window
- #43613 #39517 #43135 #42860 #42595 #42493 #42152 #42803 #42674 #40685 #39344 #37801 #40647 #37627: upstream's desktop window, file dialogs, updater or language files
- #42160 #43707 #43726 #43118 #43352 #41615 #41956 #35900 #40240 #38256 #37168 #39353 #39240: solidcore reading or healing of STEP geometry; NuoCAD reads STEP with OCCT
- #43433 #43431 #41508 #41029 #40118: upstream's command line and picture server
- #39794 #43045 #42132 #42162 #40407: upstream's own tests
- #37327: Windows folders without the right to delete: NuoCAD's app saves through the browser's file handle; only nuocad-mcp renames (src/mcp/files.ts:621)
- #35568: NuoCAD's log has no limit of 1e9 on reading, so no saved design fails to open for it
- #36176: upstream's OpenUSD library

**View, inspect, agents and the app**

- #42596 #42850 #42180 #42064 #35355 #39273 #40350 #39034 #39264: Translations
- #41377 #41103 #41373 #41661 #42092 #41719: Upstream's renderer
- #37466 #42572 #42626 #41942: Upstream's build
- #43229 #42013 #42079: Upstream's command-line recipes
- #43857 #43925 #43125: Upstream's own kernel interface
- #28860 #39658 #39504: Speed of upstream's file format
- #44366 #42325: Dependency audit
- #29013 #28969: Speed of upstream's kernel
- #43850: NuoCAD's screenshot returns the picture and writes no file, so it cannot overwrite a design
- #43681: Upstream's command line
- #43700: Upstream's command line (eval)
- #43314: Speed of upstream's own document code
- #43356: Upstream's text drawing on the GPU
- #43941: NuoCAD's right-click menus of a face, an edge and a body have at most about ten entries (src/ui/viewport/Viewport.tsx:1271)
- #39578: Speed of saving upstream's own solid format
- #42094: Upstream's schema code
- #43247: Flatpak installation
- #42859: egui's fixed-width labels; NuoCAD's are HTML and wrap
- #37864: Display meshes of upstream's own kernel
- #22674: egui's font metrics for Japanese
- #42449: Windows and network folders of upstream's file scope
- #40931: OCCT gives the exact distance between two faces (inspect.clearance)
- #42391: Memory of upstream's own web build
- #39620: Upstream's OpenGL ES drawing
- #40689: Upstream's picture files on Windows; NuoCAD returns the picture itself
- #42131: Upstream's build size
- #40980: Speed of upstream's edge names; NuoCAD names edges by step and role
- #42689: Exact area of conic faces in upstream's kernel; OCCT integrates them
- #42164: NuoCAD's Browser never opens or scrolls its rows to a picked body, so there is nothing to turn off
- #42332: Upstream's kernel; OCCT integrates conic faces
- #42521: Upstream's own search for nearest points; NuoCAD takes OCCT's distance, which has no unfinished search to report
- #42440: One more assistant for upstream's automatic setup; NuoCAD documents the connection for any MCP client
- #39717: Upstream's Windows updater
- #36829: Processor use of upstream's start page pictures
- #37223: Upstream's shader start in Safari
- #41491: Links to sections in designs saved by upstream before 0.69.0
- #34608: Speed of upstream's display blocks
- #40526: Preferences of upstream's built-in assistant
- #32072: Two more themes of upstream's; NuoCAD has its own set and imports themes (docs/themes.md). See the report
- #39716: egui's cut-off labels; NuoCAD's dialogs are laid out by the browser
- #39117: Recognising a torus in upstream's own spline faces; NuoCAD reports the surface type OCCT gives
- #41447: Upstream's quitting on the desktop
- #19540: Upstream's UI kit
- #39683: Refactoring without a change in behaviour
- #39508: Upstream's Python package
- #34443: Upstream's own checks
- #40712: Upstream's tests
- #41069: Upstream's build and window features
- #29026: Speed of upstream's kernel calls
- #28404: Speed of upstream's clearance index; NuoCAD measures with OCCT
- #41076: Upstream's updater
- #40537: Upstream's scripts
- #37553: Upstream's Mac App Store build
- #37177: Upstream's GPU memory handling
