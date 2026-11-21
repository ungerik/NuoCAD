# TODOS

Deferred items with context. Format per gstack `review/TODOS-format.md`.

## DONE (moved into the plan) — Pilot-port one vertical slice under the porting guide

- **What:** `sketch.create` → `sketch.rectangle.two_point` → `sketch.finish` → `solid.extrude` → `solid.fillet` → `inspect.measure` over three oracle recipes, now step 3a of `docs/plans/2026-10-18-solidcraft-port-plan.md`.
- **Context:** Deferred by the 2026-10-18 CEO review; the owner accepted both voices' challenge at the 2026-10-19 gate (uc1b), so the pilot blocks the full contract instead of following it.

## P1 — Continue the UI port (milestone 1, guide §16)

- **What:** The app shell and the pilot commands' UI landed 2026-10-20 (`src/ui`, ported from `crates/ui-egui` at `e9b1a077`), and the sketch tools the same day (lines, circles, arcs, points, constraints, dimensions, profiles). Dragging points and curves (`sketch.drag`) landed 2026-11-15. Next, in order: (1) the rest of the sketcher (snapping a dragged point on release, `drag_snap.rs` as `sketch.drag`'s `constraint`, and the material-point grab of a line, LineGrab, landed 2026-11-16; Extend for arcs, two curves and into empty space, with its preview, 2026-11-17; Break at a shared end and Trim along a path (`sketch.trim.path`), with the Trim drag, 2026-11-18): fillets and chamfers of lines that share no end, of a whole line and of arc corners (line corners, chamfers and the rounded rectangle landed 2026-11-16; the rest 2026-11-18), the rest of `profiles.rs` (splitting crossing curves into profiles, with `{point}` picks, landed 2026-11-17; the 1e-4 mm end-to-end joins and tangent joins held by point-on-curve constraints (#14256) landed 2026-11-18, and the loose-end markers the same day), the construction drawing mode and line types (Normal and Construction landed 2026-11-18; Centerline and Infinite wait for those line types), and sketch axes as constraint targets (upstream builds `x`/`y` as a linked construction line, which waited for the sketch link model; that landed 2026-11-21 with `sketch.project` (#27), so it is unblocked: "Sketch packages: what the parallel merges left" below; the overlay's `paramsSchema` for the sketch vocabulary landed 2026-11-18); (2) the extrude arrow manipulator and its canvas value box (`canvas.rs:378-587`); (3) box selection, Select Other, the selection filter, rename (F2) and the remaining context-menu items (`context_menu.rs`, `select_other.rs`); (4) perspective, visual styles and the nav-bar settings (`viewport.rs:3580-3693`); (5) saving and opening a document (the log; landed 2026-11-18 as File › New, Open, Save and Save As with the `.nuocad` project file), and Preferences that persist; (6) styled tooltips and the Ubuntu font upstream renders with.
- **Why:** The owner's order is a human-usable app before any AI workflow (uc4c); the user could not sketch by hand until (1) landed. The eight sketch packages merged 2026-11-21 and milestone 1's checks pass (guide §16); what is left of (1) is named above and in "Sketch packages: what the parallel merges left".
- **Pros:** Each step is a slice a person can test in the browser.
- **Cons:** (1) is core work as well as UI work; the porting guide's §8 governs it.
- **Context:** Specs of the upstream UI, written from the egui source with receipts, are in the session notes (`.context/solidcraft-ui/specs/`, not committed). Known differences from upstream are noted where they occur: the timeline does not roll back while a feature is edited (the preview replays the whole path instead), disabled toolbar icons are dimmed (upstream does not dim them), dimension texts cannot be dragged (`sketch.dimension_text`), glyph icons use the toolbar's colour roles rather than `glyph_text`, and values are numbers (no expressions or parameters).
- **Effort:** human XL / CC L. **Priority:** P1. **Depends on:** nothing.

## P1 — Extensions, mesh bodies and assemblies (the plan)

- **What:** `docs/plans/2026-11-18-extensions-mesh-assemblies.md`: an extension SDK with two delivery routes (a signed zip, or an embedding app), extension steps that own ordinary generated steps in the log, `MeshBody` and `MeshSurface`, assemblies, and what Wingwright Studio waits for at each step. Three steps wait for nothing: E1 (packaging), M1 (`BodyMesh` renamed `Tessellation`) and S1 (spline curves, done: see Completed).
- **Why:** Wingwright Studio moves onto NuoCAD (`docs/design.md`, phase 3), its wing builder as the first extension.
- **Pros:** One mechanism serves Studio, other tools and user scripts.
- **Cons:** Schema 2 of the log, a public SDK and a UI interface, while the UI still follows upstream.
- **Context:** The plan's "Open, with a recommendation each" lists what the owner has not decided, first of all whose app shell a Studio user sees. The companion plan is `docs/studio-on-nuocad-plan.md` in `ungerik/WingwrightStudio`.
- **Effort:** CC XL in all; per step in the plan's table. **Priority:** P1. **Depends on:** nothing; the construction-replay PR (#14) it builds on is merged.

## P1 — Sketch packages: where the merged features collide

- **What:** The eight sketch packages (legend in "Upstream changes found at 578451de" below) were built in parallel
  and merged by 2026-11-21. A review that day used them together: one sketch mixing all of them solves, replays to
  the same positions, survives undo, redo and upstream amends, extrudes and exports DXF. These combinations do not
  hold; each is a failing test first (through `PilotCadOps`, or `tests/ui*.test.ts` for the UI ones):
  - **Redefine Sketch Plane × Offset × Project (#27, #20):** a sketch on XY that projects a plate's top face and
    offsets it inward by 3, moved with `sketch.redefine` onto the plate's bottom face (or onto XY with `flip: true`),
    gets its copy outside the loop (x 3..37 becomes −3..43; the inner profile grows from 816 to 1200 mm²), status ok,
    no warning. A parallel plane or the top face keeps it inside. The offset's side seems to follow the direction the
    chain is walked, which a mirrored projection reverses (read, not proven).
  - **`sketch.inspect` and the Sketch Report × the newer geometry (#23 with #25, #21, #27, #20):**
    (a) an ellipse (`axes: false`) fixed whole (`sketch.constraint.fix` on `e1`, so its centre and major end), then
    `sketch.pattern.rectangular {entities: ["e1"], count: 2, spacing: 30}`: the measurement throws inside ("sketch
    object e2 not found"), the report says `determination: "skipped"` and the view's `determined` is gone; with a
    circle the same calls report 1 degree of freedom. With only the centre fixed the report measures, so the test must
    fix the ellipse whole.
    (b) the report carries no `link` on curves and points and no `links` (upstream `inspect.rs` has them); projected
    geometry shows only as fixed. `src/sketch/inspect.ts`'s header still says NuoCAD has no links.
    (c) an arc with an `arc_length` dimension, offset with `chain: false`: `redundant` is `["a2"]`, the copy's curve
    id, where it lists constraints.
    (d) seen once, not re-run: an offset copy of a free rectangle reads `fixed: true` and "not fully constrained" at
    once (`inspect.ts` reads the offset's hold flag as a user's Fix), and a circular pattern's copy of a projected
    edge is listed free while the degrees of freedom count it held.
  - **Select All takes projected geometry (#28 × #27):** `src/ui/selectAll.ts` selects every curve; upstream's
    `select_all` (`crates/engine/src/cmd/edit.rs`) leaves out curves and points with a link. Delete then removes the
    projection and X makes it construction.
  - **The Projected Geometries switch, off (#27 × #28):** picking and the tools' snaps skip hidden linked geometry;
    Select All, Mirror's click inside a region (`src/ui/sketch/chains.ts`), the drag's snap (`drag.ts`,
    `dragSnap.ts`), the alignment guides (`tracking.ts`) and the idle readout (`readout.ts`) still use it, so a drag
    can tie a point to geometry that is not shown. Seen in the review's probes, not re-run.
  - **A dimension AutoConstrain made cannot be edited (#23 × the click-to-edit box):** `dimensionAmend`
    (`src/ui/sketch/SketchOverlay.tsx`) knows the steps `sketch.dimension`, `sketch.offset` and
    `sketch.draw.dimensioned`; a double-click on a dimension of `sketch.auto_constrain` answers "this dimension has
    no value to change". The same for the dimensions a Trim leaves when it releases an offset and for the radius of
    `sketch.fillet` and `sketch.rectangle.rounded`. `sketch.toggle_driven` with `value` is a route the core has.
  - **Construction drawing mode × Project, Intersect, Include 3D Geometry (#28 × #27):** the three build their calls
    without `construction` (`src/ui/sketch/reference.ts`, `intersectCall` in `Dialogs.tsx`), which the core takes;
    upstream's `sketch_palette.rs` applies the line type to them (07fa5e4f1, #9945).
  - **A dimension between a circle and its own offset copy (#23 × #20):** `sketch.circle.center` on the origin,
    `sketch.offset` −3, `sketch.dimension {entities: [c1, c2]}` lands as a `circle_distance` of 3 and the sketch
    reads fully constrained; a diameter on `c1` or a drag of its rim is then refused. A line and its copy get
    "already determined… add it as a driven dimension", which this should get too.
  - **Trim and Break × clockwise arcs (#23):** `sketch.arc.center_point` with `clockwise: true`, a line across it,
    Trim on the piece at the arc's end: the arc comes back with `reversed: false`, `a1.start` at the cut and `a1.end`
    where the start was. Break's new piece and an offset's copy of a clockwise arc are not reversed either (`splitAt`
    in `src/sketch/modify.ts` builds pieces with `reversed: false`). The same fault as "Name a clockwise three-point
    arc's own points by role" below, in the pieces.
  - **Refusals that name the wrong thing:** a dimension between a line or circle and an ellipse or spline says
    "line-to-circle distances are not ported" (ported with #23), and a point with one says "a point dimensions to a
    line" (`src/ops/sketchops.ts`, the two messages of `sketch.dimension`); a chamfer of a line and an arc says
    "fillets and chamfers work on two lines" though Fillet takes the pair (`src/sketch/modify.ts`); a drag of
    projected geometry says "its constraints hold it where it is" where Move, Trim and Fillet name Break Link
    (`src/sketch/drag.ts`); Intersect of a body whose rim is already projected says "already intersected"
    (`src/ops/links.ts`), while Include 3D Geometry of that rim lays a second linked circle on the first; Polygon
    over four projected lines says it conflicts with constraints the sketch does not have; Fix on projected
    geometry lands and is reported redundant at once.
  - **Faults inside one package, found on the way:** (#23) a point held 3 mm outside a circle by a
    `point_circle_distance` (circle of diameter 10 on the origin, the point at [0, −8]) jumps to 3 mm inside when a
    `line_circle_distance` of 12 to a line at y = −30 is added, the dimension still reading 3; (#21) `sketch.move`
    of an ellipse drawn with its default axes, the ellipse alone (`center: [20, 5]`, `major: [28, 10]`,
    `minor_radius: 4`, moved by [0, 10]), leaves it deformed (radius 2.79, status ok), where `axes: false` or moving
    it with its axis lines keeps it; (older than the eight) `sketch.mirror` of an arc reports its third Symmetric
    constraint redundant, and a `sketch.move` of that arc then lands with the solve failed, so `sketch.finish`
    refuses.
- **Why:** Each package was tested alone and against main as it stood at its merge; these show only when two are
  used in one sketch, which is how a person sketches.
- **Context:** The review's probe files were scratch (`.context/probes/`, not committed); the call sequences above
  are enough to write each test. A recorded session that mixes the packages is in "what the parallel merges left".
- **Effort:** human M / CC M in all, S each. **Priority:** P1. **Depends on:** nothing.

## P2 — Sketch packages: what the parallel merges left

- **What:** Work each package left to another one, or that waited for a package that has landed:
  - **`sketch.dimension`'s `orientation` and type `offset`** (upstream `sketch.rs:3686-3692`): the acceptance
    checks (#26) rewrite them (`DIALECT` in `tests/oracle/translate.ts`, owner "package 5") and skip a test until
    package 5 takes them (`tests/oracle.test.ts`, "sketch.dimension takes upstream's orientation and offset");
    package 5 (#23) landed without them. Take the two inputs, unskip the test, drop the two `DIALECT` rows.
  - **The snap onto the crossing of two curves** (43565cd33, #4967): the core takes `"x:<a>+<b>:x,y"` since #23;
    nothing in `src/ui` sends it (`snap.ts` has no crossing case). Each of #23 and #28 named the other.
  - **The Centre Point Arc following the cursor either way** (a95f30f18, #6645): the core takes `clockwise` since
    #23; the tool sends `{center, start, end}` and previews counter-clockwise (`tools.ts`, `ToolOverlay.tsx`).
  - **Coincident with a midpoint selected without a tool:** #28 ported the selection, #23 the `{midpoint}` operand;
    `preselectionCall` (`tools.ts`) maps the selected midpoint to nothing for Coincident, though Horizontal/Vertical
    takes it. The Shift-click route also misses `shiftChanged` (Shift pressed without moving the pointer) and the
    ring on the first pick (`midTools` in `ToolOverlay.tsx`).
  - **The parked UI commits whose features landed:** "Sketch-tool UI commits triaged at 578451de" below lists them
    under "To triage again".
    - **Tangent Arc from a spline's end** (`sketch.arc.tangent`): `leavingDir` (`src/ops/sketchops.ts`) takes a line
    or an arc only, and the command's ledger row still says splines "wait for their entities", which landed with #21.
    Take a spline's end, or say in the row that it stays out.
  - **Sketch axes as constraint targets** (`x`/`y`; "Continue the UI port" (1)) and **model edges as constraint and
    dimension operands** (3bab870ae, 184d4720b, d7252f224): both waited for the link model of #27.
  - **The S box calls three ported commands not ported:** `sketch.export_dxf`, `sketch.toggle_driven` and
    `sketch.delete` are missing from `IMPLEMENTED` in `src/ui/commands.ts`; Break Link has a label there and no S box
    entry; O outside a sketch says "no sketch is being edited" where L, R, C, D, T and P open Create Sketch first.
  - **`spec/cad-api.ts`:** `SketchCreateParams` and `PlaneRef` lack `flip` and `plane: {face: {step, role}}`, which
    `sketch.create` takes since #27.
  - **A recorded session that mixes the packages:** every session in `tests/sessions/` covers one package. Record
    one sketch with a spline, an ellipse, an offset, a pattern, a projection, a polygon constraint and an
    AutoConstrain run, extruded, with an amend upstream of it.
  - **Replays** do not record the Projected Geometries switch, the construction drawing mode or the Sketch Report
    window (`track.ts`'s `display` event), and the replay bar prints a dialog's kind ("sketchPattern dialog") where
    `DIALOG_TITLES` has its title.
  - **A Dimension draft stays drawn** when Redefine Sketch Plane or Edit Feature opens a dialog without going
    through `start()` (`actions.ts` `openRedefine`), which skips `resetToolPending()`.
  - **Comments that say a landed thing has not landed:** `src/sketch/inspect.ts` (header: no links),
    `src/ui/sketch/tools.ts` ("NuoCAD selects no midpoints without a tool yet"; its unreachable `case
    "sketch.constraint.fix"` in `preselectionCall`; the hint of `sketch.intersect`, a dialog),
    `src/ui/sketch/reference.ts` (the `REFERENCE_TOOLS` entry of `sketch.intersect`), `src/ui/sketch/drag.ts` ("Sketch
    tools preview through dry runs, not the store's preview"), `tests/sketch-wider.test.ts` ("package 7 sends this
    reference").
  - **File headers of the sketcher UI package (#28):** `ATTRIBUTION.md` got its row for these files on 2026-11-21, its
    upstream files from their headers and its commit from the CHANGELOG entry of #28 (headers cite the upstream commits
    they port, none the commit the file was read at; ten of the files also match the older `src/ui/sketch/**` row at
    `e9b1a077`); `src/ui/selectAll.ts` and
    `src/ui/sketch/IdleReadout.tsx` name no upstream file in theirs (`crates/engine/src/cmd/edit.rs` select_all;
    `sketch_cursor_readout.rs`), which guide §2.2 asks for.
- **Why:** A branch that leaves work to another branch records it as waiting; once both have merged nobody owns it.
- **Context:** Found by the 2026-11-21 review of the merged sketch packages; the docs were brought in line the same
  day (CHANGELOG "the sketch docs after the eight sketch packages merged").
- **Effort:** human M / CC M in all, S each. **Priority:** P2. **Depends on:** nothing.

## P2 — Upstream's shell redesign (#2016), with its icons and palette

- **What:** Between `e9b1a077` and `e9490093` upstream replaced the shell NuoCAD ported (17 commits: a0c1a672, c2e3bdfe, 845edeba, 837dbe66, 1122cd44, 7026248e, dad56187, a5e0fe3e, f2eaead5, 57aad71b, a3e2fe25, d45fcce7, 41f5957d, 6c9ddc25, 6f521991, 6decbf40, c78095cc). Decide whether to follow it, and when:
  - **Tabs:** MODEL, SURFACE, ASSEMBLE, INSERT, INSPECT, MANAGE, VIEW, plus SKETCH and SHEET METAL. The SKETCH panels become CREATE, MODIFY, PATTERN, CONSTRAIN (a 3-column gallery), REFERENCE, CONFIGURE and FINISH SKETCH. The layout comes from `workspace.rs SECTIONS`, not the registry.
  - **Layout:** floating cards (gap 7, radius 8) and 26 px browser rows. The command line is removed, and the S box becomes a command search anchored to the ribbon.
  - **Overlays:** the rubber band is drawn in `sketch_accent`, the status chip becomes a toast, and the compass changes.
  - **Fonts and tokens:** IBM Plex fonts and new tokens.
  - **Icons:** new masters and colours, including a near-black dark ink (#1f2021) and new sketch, constraint, construction, surface and mesh accents.
  - **Since `e9490093` (the `f79cbc21` pin):** a restyled vertical history sidebar (63f210b4, #2028), a compact workspace layout with `view.layout` and `view.history_layout` (4b23bb3a, #2029), the home page redesigned as the File view (f79cbc21, #2027) and 14 more official themes (e23a5bf2).
- **Why:** The UI port follows upstream's look; the redesign also moves where each command lives. Until then NuoCAD keeps the shell, icons, palette and vendored command list of `e9b1a077` (so `sketch.trim.path`, `engine.describe`, `sketch.cancel` and `view.front` … `view.isometric` are not in the UI's command list, and Cancel Sketch has no ribbon button beside Finish Sketch: its `sketch_cancel` icon is not vendored).
- **Context:** The UI triages of the pin moves (CHANGELOG "pin moved to e9490093" and "UI changes ported from f79cbc21") list the values. Re-run `bun scripts/gen-ui-assets.ts --repo ~/Projects/solidcraft --rev <the pin then>` (2741cd9a8b0b now), then the hand-copied colours in `src/ui/icons/render.ts` and `theme.ts` (see "Generate the icon palette from upstream's TOML"). UI changes that wait for unported features: clicking a dimension inserts its name (expressions, 76b17f26), editing a sketch rolls the marker forward (`timeline.roll_to`, 83790139), and the fillet's tangent chain (e37a8fa6).
- **Effort:** human L / CC M. **Priority:** P2. **Depends on:** an owner decision.

## P2 — Reference geometry: what the 2026-11-19 port left

- **What:** `sketch.project`, `sketch.intersect`, `sketch.include_3d`, `sketch.break_link`, `sketch.redefine` and a
  sketch on a face landed 2026-11-19 (CHANGELOG). Left, each for when it is next in line or what it waits for:
  - **Ellipses and splines** (unblocked: `sketch.ellipse` and the splines landed with #21 on 2026-11-21): a circle or
    arc projected at an angle, any free-form edge, and an earlier sketch's spline or ellipse are refused with cause
    `not_ported`. Port the projection to an exact ellipse and a spline with its own knots (upstream
    tilted_circles_project_to_exact_ellipses_and_splines_stay_splines,
    a_free_form_edge_projects_as_one_spline_with_its_own_knots): link.ts's layout, follow and rebuild, and the
    solver's pin of a linked radius, then take ellipses and splines as well as lines, circles and arcs.
  - **Rebuilding a link, the rest of upstream's rule** (`link_rebuild.rs`): a link whose source changed shape is rebuilt,
    each curve keeping the id of the nearest one of its kind (ported 2026-11-19); upstream also reads which loop a curve
    was on (`link_loops.rs`, the closed-boundary identity) and marks a link `lost` when the boundary is ambiguous.
    Geometry drawn on a link keeps its side when the link moves all alike; a stretch is left to the solver (upstream's
    `keeps_orientation` check after the solve is not ported).
  - **3D curves for Include 3D Geometry:** an edge that leaves the sketch plane is refused (upstream keeps a 3D wire).
  - **Project's options dialog** (dialogs.rs SketchProject, behind upstream's `project_options_dialog` preference, off by
    default) is not ported; Intersect's dialog and the palette's Projected Geometries switch landed 2026-11-19 (the switch
    is UI state for the session, as a body's eye is: upstream saves it with the sketch's view settings).
  - **Auto-projection on a face sketch** (`sketch.auto_project`, `project_edges`): out of the package's scope; a sketch
    on a face starts empty, and Project takes the face's border in one click.
  - **Older upstream change that waited for this port:** projected curves pickable for Measure (0b91ff8a, #4337, with
    Measure between items). Picked regions expanding across projected references (16286249, #5302) landed 2026-11-19.
  - **Waiting for other units:** a sketch on a plane turned about a model edge follows the edge (e12fc1af4, #17811:
    construction planes); Coincident to a model edge's midpoint lands on the midpoint (3bab870ae, #17976: the
    constraints package (#23) landed 2026-11-21 without model edges as constraint operands, so this is unblocked; a
    projected line's `mid:` snap already works).
- **Why:** Reference geometry is how a sketch builds on a body; each gap shows where a design breaks or refuses.
- **Effort:** human M / CC M in all. **Priority:** P2. **Depends on:** as named per item.

## P2 — Upstream changes found at 2741cd9a, not ported yet

- **What:** The `2741cd9a` triage (CHANGELOG "pin moved to 2741cd9a" and "UI changes ported from 2741cd9a") ported what changed in the commands and UI NuoCAD has. These remain, each for when it is next in line or the feature it waits for lands:
  - **Upstream behaviour NuoCAD's sketch tools lack (found by the 2026-10-25 review, older than this pin):** none left open. Landed 2026-11-18: the loose-end markers on the open sketch (package 6); (package 7) the Dimension tool's live dimension, the cursor ring and coordinates for every sketch tool and with no tool, one Dimension value widget.
  - **Small UI ports of what NuoCAD has:** Ctrl/Cmd+1…7 turn the view to Front … Isometric (8cbde001, #5058; `view.front` … `view.isometric` joined the scope; browser tab shortcuts may clash); a trackpad swipe pans and Shift+swipe orbits while wheel notches and pinch zoom (be873036 #4834, 04dc68d9 #3446); a "select…"/"pick…" refusal shown as a hint, not an error (eef9a688, #6101); tooltip help for Combine, Loft, Mirror, both patterns and Sweep (f11ad0ce, #4592); the palette's Finish Sketch spanning the footer inset, its label centred (2c9d0a28, #5387). Landed 2026-11-18 (package 7): the Dimension tool's click on a dimension's text, a line's midpoint selected without a tool (its context-menu half waits for constraint entries in the sketch menu), Create Sketch first in the empty-space menu, Esc ending a nav-bar mode.
  - **With the sketcher's next units ("Continue the UI port" (1)):** a live drag frame that stops once its solves have done their share (43f21e8f, #6330): NuoCAD previews every frame from the committed sketch with the same `sketch.drag` call it commits, so a preview-only budget needs a `live` flag on `sketch.drag` that the release leaves out (measured: 225 ms a frame on a 52-curve sketch whose dragged point its constraints hold); grabbing a side link of a linkage held by redundant parallelograms (60efbe39, #4585: its free corner and its bottom side move since 2026-11-18, a side link's two-target solve still fails in planegcs); tool variants: the Create menu's family icons (98699977, #5244) with the shell redesign, a pinned tool leaving the main tool alone (d366b892, #4023) with tool families that remember their variant (9a7a75788, #4308), a tool's shortcut pressed again cycling its creation modes (5ca7c2fb, #2459) with Preferences (upstream made it a preference, off by default); Symmetry centring a line between two fixed lines and sliding a dimensioned shape onto its axis (52e496d0 #1796, a5f9ff45 #4030; done 2026-11-18, package 5: the solver retries a stalled DogLeg as FreeCAD does, and the tool takes the only construction line as the symmetry line); Offset of free-form curves keeping its source lines free (37b7b0bd, 3acb8196) moved to "Offset: what is not ported yet" below. Done: sketch fillet and chamfer at an offset's corners (46f80b76, #2874) landed with Offset on 2026-11-18, releasing the copy as upstream's later #8903 does. Landed 2026-11-18 (package 7): the tangent line's far end kept still in a drag (a2ae3ffb), the linkage's corner and bottom side (60efbe39), the Line tool's diameter snap with its tangent, parallel, perpendicular and extension snaps (43fa2545); the 2-point circle's typed diameter (d18cc0df) was already in.
  - **With features not ported yet:** the extrude dialog's automatic operation decided where the extrude starts (2e3f27f0, #467), manually picked target planes (28fe5fdb, #4974), a face, vertex or parallel plane off the profile switching to To Object (1ed394f8, #2855), a face under a picked profile extruded too (ae7176cc, #3926) and press-and-pull extrude (cf1b0d67, #4767), all with join/cut and To/From Object; picked regions expanding across projected references (16286249, #5302) landed 2026-11-19 with `sketch.project`; Measure between items: faces and edges by point (2fd7b6f0, #4099), obtuse corner angles (eec6da06, #4625), projected and intersection curves pickable (0b91ff8a, #4337) and a copy button by the distance (2cab9dc1, #4442); fillet picks on several bodies (bba19536, #6378); `sketch.create`'s `frame` (ab03aa5b, #6000) with components; Look At's tooltip naming Ctrl+8 (26c9d1c4, #2476) with `view.normal_to`; orbit about the cursor over empty space (ee3d4121, #2616) with its preference; the running tool's icon beside the pointer and reference geometry seen through bodies (b671265f #4869, b79c03d2 #2697) with the View settings; `#name = value` and a leading `=` in expressions (f7b08ab8 #2371, a9c3c8bb #4681) with parameters.
- **Why:** The ledger tracks commands only; UI commits, and changes that wait for a feature, are easy to lose between pin moves.
- **Context:** The sync at the next pin lists what moved since `2741cd9a`; upstream changes to `not_started` units are read when those units are ported, so they are not listed here.
- **Effort:** human M / CC S for the small UI ports; the rest rides on the units named. **Priority:** P2. **Depends on:** nothing for the small UI ports.

## P2 — Offset: what is not ported yet

- **What:** `sketch.offset` (2026-11-18, solidcraft `578451de`) covers lines, arcs, circles and rounded convex outlines, and what Trim, Fillet, Chamfer, Extend, Break, Delete, Move and Drag do with a copy. Not yet: offsets of free-form curves (`crates/sketch/src/freeform_offset.rs`, with 37b7b0bd and 3acb8196: the source lines stay free), refused for now though the sketch has splines and ellipses since #21; `instances` (offsets stacked one behind another) and `sketch.offset.break` (Break Offset Association, upstream's right-click item on a copy), both waiting for the owner's scope decision; `param`/`param2`, with parameters; the `offset_released` field of the Trim, Fillet and Chamfer replies.
- **Why:** Upstream offsets every curve kind; the refusals say what is missing.
- **Context:** `src/sketch/offset.ts` refuses a curve that is not a line, arc or circle with a typed error, so a spline added to the model is refused rather than offset wrongly.
- **Effort:** human M / CC M for free-form offsets. **Priority:** P2. **Depends on:** nothing (`sketch.spline.*` and `sketch.ellipse` landed with #21).

## P2 — Sketch-tool UI commits triaged at 578451de, not ported yet

- **What:** The 212 upstream commits from `ui.baseline` `2741cd9a8b0b` to `578451de9388` that touch the sketch tools (`tools.rs`, `dim_view*`, `drag_snap.rs`, `tool_modifiers.rs`, `snap_wake.rs`, `sketch_*`) were triaged on 2026-11-18 (package 7; the rest of the UI since `2741cd9a` is still untriaged and `ui.baseline` did not move). The CHANGELOG entry "Sketch tools as upstream's, from 578451de" lists what was ported. These remain:
  - **Found by the 2026-11-18 QA pass (minor):** a tool's shortcut letters go into a focused value box once a shape is started (upstream's boxes take parameter names, so this may stay); editing a placed dimension has no live redraw before Enter (only a new one has); after a value edit the text can land on its own extension line; X with a line midpoint selected switches the drawing mode, as upstream's does (a midpoint is no curve); the readout can cover a glyph or the nav bar, and the fillet box covers half the readout; after a wheel zoom the readout and a glyph's label keep their old place until the pointer moves; dimension text stays full size on a sketch zoomed far out, where the glyphs hide.
  - **Unblocked, package 5's core inputs landed 2026-11-21 (#23); not ported, see "Sketch packages: what the parallel merges left":** the snap onto the crossing of two curves, "X", sent as `x:<a>+<b>:x,y` (43565cd33, #4967; 53941c82e, #15387); the Centre Point Arc following the cursor round either way, with `clockwise` on `sketch.arc.center_point` (a95f30f18, #6645). Landed with package 5 (#23): Tangent from a line's end point (6a1fe7468's second half, #12092: the Tangent tool picks end points, which the core now takes).
  - **With Preferences (each off by default upstream, or a setting NuoCAD would need):** Shift drawing a Two-Point or Center Rectangle as a square with an Equal (502f725f9, #18146); angle labels with the Angle decimals preference (9c891e89e, #18253); dimension text size and colour (c1500382e); the quick double Esc preference (6f5894683); the line tool's tangent arc on a held key (8f259d5b8); scaling to the first dimension off (3bcd93e2c); model keys kept out of sketches (6be5be7f0); the view turned for Extrude and back (f0d47e1d2, 8ac4c0360, 94b399e98, 436ee9509); Preferences above the value boxes (18b00a419); aligning with other points while drawing (791abbd9b); press-and-drag drawing one line (a4274f9b5); dimensions as drawn (3a951bc8c); the Dimension value window (7bd66b7c0); hiding glyphs when zoomed out as a setting (8f67c7fb9); the OK/Cancel corner of the view (4a0d51972); viewport theme (ab80a410a); origin plane names (83ac98ac7).
  - **To triage again, their features landed 2026-11-21** (each package ported its feature's UI from upstream at `578451de`, which holds these commits, but none checked them off; no file names them): splines and ellipses (7e0e63504 tangent handles at every fit point; c58781c7c Trim showing the piece a click removes on a spline; 491687d4c the On snap on a spline or ellipse; 4d738cd21 D measuring an ellipse's half-axes; 80fb02f0b the Major and Minor radius boxes while drawing, not in `src/ui/sketch/dims.ts`); offset (21a1269d5, a137f2d45, b5d931ff4: Trim keeping the offset's distance; 2014e60ae `instances`, which waits for the scope decision; 1720c5684 drag arrows going negative); patterns (5bbfa5ea6 deleting a pattern keeps its geometry; 2e6e05bc9 the edit preview while dragging; 878339cac counts from parameters, with parameters); project, intersect and include (12cf0b295 a click inside a hole projects its rim; a6a55b256 construction points; ba45ae821 chain double-click and box select in the Project dialog; 9e3cf05c4 a line of another sketch; 07fa5e4f1 Project giving its curves the selected line type, not ported: see "Sketch packages: where the merged features collide"; 718d5a438, 2a410c2d7 Intersect taking sketch curves; 162b3cd4e Intersect's Faces/Bodies and Projection Link options); redefine (89fb5afb5 `flip`, ported; af9cc69b9, 10124c8cc the dialog naming the plane a sketch is on now); model edges in sketches (3bab870ae, 184d4720b, d7252f224: constraints and dimensions that take a model edge, projecting it first); Inspect Sketch's report window (bf14bf367, ported with package 5).
  - **With features NuoCAD has not ported:** conics and equation curves (a7048f41a, 5bb3b6717); text (4eaa0adb8, 420785b51, 2e22ff803, 634f0a230); the construction-line toolkit and its X-lines (81cbcef31, 682b547d9, ba341ccd7, 94663f8db, b557f22f9, e0c1b8adb); Centerline and Infinite line types (f87b657c8 keeps the dimension box focused after a line type click); the sketch Transform box (6848c7842, 7b31c0567, 5e4c52a7c); Divide Curve (a2218e8a8); 3D sketches (07b81af7c, 35601da3f, aee57875f, 2863b8057); sketch axes as references (15bf23036, b41c817b1, 1939adba6, abeb232f1, afe7dcd4e; unblocked, the link model landed with #27); snap points (0d7a0c621, 3abae284a, e68c50a21, 2fc2b6eae); a point placed on a midpoint guide held lined up with that midpoint (226a074cf), and the snap onto two guides' meeting (313d2bdb4's sketch_recent_snap, off by default upstream), with Preferences; the two-tangent circle (2cc6615c2); parameters and expressions (236c240ab, f595f38e1, c8c5c882d); design units (9d45fa6b3); the quick menu (4d92af667); tool families that remember their variant (9a7a75788); the tool's icon at the cursor (5dd881028); the docking system and the shell redesign (a30b34707, 90d9c6488, 9c7936498, 58ed90874, d8bf4c9be, 2434640f0, 8e53d5050, 67d505179, 5a477b777); per-sketch view tabs (2790650c2, #18295: cancelling a new sketch closes its view); components, assemblies and joints (31213045a, 280783a7e, 8af20b5e2, dfa9afd39, 2e3448f34); canvases and decals (18ee82f77, 3b3f406c6, 556b1aec6, c688054db, 59faca385); section view (2cc7b6664, f504c8221); construct (e063a7778).
  - **Engine changes found among them, for their command rows:** Move letting go of constraints to fixed geometry with `released` (32528d4dc), the drag's reported grab point (1cf7ae8e5), the dimension's auto orientation (278ab40a0, 2841210fb). Landed with package 5 (#23): a negative distance dimension (f35909ecb), Concentric with a point and Coincident with `{midpoint}` (24b91bd45, b99d4ddde), point-or-circle to circle dimensions (157c0d68d).
- **Why:** The UI moves on its own clock; changes that wait for a feature are easy to lose.
- **Effort:** human M / CC M for the "to port" list; the rest rides on the features named. **Priority:** P2. **Depends on:** nothing for the "to port" list.

## P2 — Upstream changes found at 22aa00d0, not ported yet

- **What:** The `22aa00d0` triage (CHANGELOG "pin moved to 22aa00d0") ported the first-dimension pivot (#11043, #11438) and the line's connect-distance refusal (#11595), and recorded a decision for every other change to a ported unit in its ledger row. These remain:
  - **The workshop-plate slice:** seven new analytic oracle cases (84–88, 94, 95) for holes, chamfer, delete and parameter edits; planned in `docs/plans/2026-11-14-workshop-plate-slice.md`.
  - **Done 2026-11-18 (package 5), wider inputs to ported sketch commands:** Concentric with a circle and a point (24b91bd45, #10487); Tangent from a line's or arc's end point (bfee9bcc1, #13356); Coincident with `{midpoint: line}` (b99d4ddde, #10311; the tool takes a Shift-clicked middle; a midpoint selected without a tool, which package 7 ported, it does not take yet: "Sketch packages: what the parallel merges left"); a point at the crossing of two curves, `"x:<a>+<b>:x,y"` (53941c82e #15387, #4967; the intersection snap that sends it is not ported: "Sketch packages: what the parallel merges left"); Dimension between a point, a line or a circle and a circle (#4064, #1803) and an arc's length from an end point (#754); a clockwise centre-point arc (`clockwise`, #6645). See CHANGELOG "constraints, dimensions and what the solver reports".
  - **Fillet picks:** a tangent join beside the pick is not a second edge (20c15af4e, #12215), and one 2° angle decides a tangent chain (e988252c1, #15445). OCCT decides chains with its own tolerance; compare when the fillet dialog takes chains.
  - **Done 2026-11-18 (package 5), first-dimension scaling:** dimension text positions scale about the pivot too.
  - **The UI triage for this pin is not done:** 1,184 commits touched `crates/ui-egui/src` (and 307 icon files changed) since `2741cd9a`; the "Upstream's shell redesign" decision above still holds the vendored assets at `e9b1a077`. Triage them in a separate pass, as for the previous pins ("UI changes ported from …" in the CHANGELOG).
  - **New in-scope ids:** `construct.axis`, `construct.plane`, `construct.plane.axis_point`, `construct.point` (the `construct.` prefix; `not_started`).
  - **Done 2026-11-16 (branch `ungerik/solidcraft-sync-fixes-v1`): the sync tool's report was noisy.** Ported units are now grouped per source file (one entry for the 22 sketch commands), and params keys follow the `key?:` / clause-start `key:` grammar (143 type-level changes at 0.42 became 118 real ones). Filtering a file's commits by the command's spec or `fn` lines was not done.
- **Why:** The ledger tracks command contracts; behaviour inside them, UI commits and new test data are easy to lose between pin moves.
- **Context:** Upstream replaced its kernel (truck) with solidcore, its Rust port of NVIDIA's SMLib (Apache-2.0), between the pins; NuoCAD is unaffected (OCCT), and solidcore's face splitting (one cylindrical face per through-hole) is closer to OCCT's than truck's was. `17-loft`'s expected value moved from FreeCAD's 35125.50 mm³ to an analytic ruled loft of 35080.73 mm³: when `solid.loft` is ported, check which ruling OCCT's loft makes before choosing the tolerance.
- **Effort:** human M / CC S per bullet, except the slice (its own plan) and the UI triage (human M / CC M). **Priority:** P2. **Depends on:** nothing.

## P2 — Upstream changes found at 122f1135, not ported yet

- **What:** The `122f1135` triage (CHANGELOG "pin moved to 122f1135") recorded a decision for every change to a ported unit. These remain:
  - **Done 2026-11-18 (package 5), negative distance dimensions (f35909ecb, #17503):** the flip is recorded in the step's decision (`flip`) and holds on replay; an amend of the value sets or clears it.
  - **The UI triage for this pin is not done:** 82 commits touched `crates/ui-egui/src` since `22aa00d0`; triage them with the `22aa00d0` window's.
- **Why:** Behaviour inside ported commands and UI commits are easy to lose between pin moves.
- **Effort:** human S / CC S per bullet, except the UI triage. **Priority:** P2. **Depends on:** nothing.

## P2 — Upstream changes found at 578451de, not ported yet

- **What:** The `578451de` triage (CHANGELOG "pin moved to 578451de") recorded a decision for every change to a ported
  unit. The sketch work that ran in parallel (eight packages, one Conductor workspace each, all reading upstream at
  `578451de`, all merged by 2026-11-21) took these. The packages, as CHANGELOG, this file, the ledger notes and test
  names call them (two test comments name curves as package 1; patterns is 3 as the one number left): 1 curves
  (splines and ellipses, #21); 2 offset (#20); 3 patterns (#25); 4 reference geometry (#27); 5 constraints, dimensions
  and the Sketch Report (#23); 6 profiles (#22); 7 sketcher UI (#28); 8 acceptance checks (#26).
  - **Done 2026-11-19, constraints package (5):** Coincident on two lines makes them collinear (935fe72f8, #18281),
    pending event cleared; upstream's four solver changes pinned with tests (`tests/solver-behaviour.test.ts`; two
    fixed, see "What planegcs moves least differs from upstream's solver" below for the one difference left).
  - **Offset package (2):** Trim on a piece of an offset copy made from several curves, and on topology offsets,
    releases the offset first (3873257a0 #17953, b7368420c #19109): landed with Offset (#20;
    `tests/sketch-offset.test.ts` names #19109). Offset of a chain with arcs goes to the side of the whole chain the
    point is on (1d09261a2, #18611, the fix for #18606): landed with Offset (#20; `tests/sketch-offset.test.ts`
    ports its test under #18606).
  - **Profiles package (6):** profile fixes in `crates/sketch/src/profiles.rs` to check against
    `src/sketch/profiles.ts`, each as a failing test first if NuoCAD has the bug at all: a chorded curve touching
    another tangentially leaves no sliver region (106d0d2ab, #18755): not checked, no test names it; lines crossing a
    circle where a spline ends split its inside into sectors (bf19b96d1, #18214): tested with lines only
    (`tests/profiles-joins.test.ts`), the case with a spline is open now that splines exist; a spline keeps its exact
    curve up to a crossing (79ad8f039, #18415): landed with the curves package (#21).
  - **Reference geometry package (4):** `sketch.redefine` gained `flip?` (89fb5afb5, #12705). Done 2026-11-19 with the
    port of `sketch.redefine` (see "Reference geometry: what the 2026-11-19 port left").
  - **Sketcher UI package (7):** the sketch-tool commits among the 1,465 UI commits since `ui.baseline`: triaged and
    ported 2026-11-18 (#28); what remains is in "Sketch-tool UI commits triaged at 578451de" above.
- **Not ported, outside the sketch work:** type-level params changes on in-scope units nobody has ported yet, read
  when each is ported: `solid.move` (`about?`, `face`), `solid.rib` and `solid.web` (`extend?`), `solid.split_body`
  (`tool_plane?`), `doc.open` (`reader?`), `file.insert_step` (`flatten?`, `reader?`, `rigid_members?`),
  `inspect.section` (`add?`, `folder`, `planes`, `remove`, `replace?`), `view.save` (`up?`); reworded docs of
  `construct.plane.at_angle` and `model.faces`.
- **The UI triage for this pin is not done:** 1,465 commits touched `crates/ui-egui/src` since `ui.baseline`
  `2741cd9a`, so `ui.baseline` stays there; triage them with the `22aa00d0` and `122f1135` windows', after the shell
  redesign decision ("Upstream's shell redesign" above). The sketch-tool commits go to package 7.
- **Upstream's roadmap moved:** `ROADMAP.md` is now the short user page; the milestone status is in
  `docs/roadmap-detail.md` (#16369). AGENTS.md, guide §13.3 and §13.4 step 1, and the `solidcraft-sync` skill's step 1
  still say to diff `ROADMAP.md`; point them at both files, or the next sync's roadmap step reads nothing.
- **Sketch names:** a duplicate name is refused at `sketch.create` from this pin on (ASCII case ignored, as upstream),
  but `sketch.edit` still finds a sketch by its name matching case exactly, and `solid.extrude` takes a step id only;
  upstream ignores ASCII case and extrudes by name too.
- **Why:** Behaviour inside ported commands, UI commits and process drift are easy to lose between pin moves.
- **Effort:** human S / CC S per bullet, except the UI triage (human M / CC M). **Priority:** P2. **Depends on:** the
  sketch packages for their bullets; nothing for the rest.

## DONE (2026-11-18, package 5) — Name a clockwise three-point arc's own points by role

- **What:** `sketch.arc.three_point` builds a clockwise arc with `addArc(m, {pos: o}, s, e, !ccw)` and `[s, e] = [b, a]`,
  so its own points are named after the stored fields: drawn from `[0,0]` through `[5,5]` to `[10,0]`, `a1.start` names
  `[10,0]`, and with a shared start `a1.start` and `a1.end` name one point. Build it with `addArcReversed`, as
  `sketch.arc.center_point` with a negative sweep does, and test that `a1.start` resolves to the point the user started at.
- **Why:** A constraint, dimension or Break that names `a1.start` of such an arc acts on the other end, silently.
- **Context:** Found by the /ship fix-check of the reversed-arc Break fix (2026-11-18); older than that branch
  (`src/ops/sketchops.ts` around line 535). Break now names a freed end by role (`curveRolePoint`).
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** nothing.

## P3 — Values a step records, computed the same in every JavaScript engine

- **What:** A recorded session is recorded by `bun` (JavaScriptCore) and re-recorded by vitest (node, V8); `Math.hypot`'s last bit differs between the two, so a value a step records that went through `Math.hypot` (a measured dimension, a mean radius) can make the re-record check fail by 1 ulp. Package 5 hit it twice and switched those spots to `Math.sqrt` (`src/sketch/polygonConstraint.ts`, `edgeDimension.ts`, `autoConstrain.ts`). `dist()` in `src/sketch/model.ts` and the crossings in `src/sketch/shape.ts` (`intersectionsWithin`) still use `Math.hypot`, and their results reach decisions (a crossing point's position, a measured length).
- **Why:** A session that records the same calls differently fails CI for no change in behaviour, and a log saved in the browser (V8) replays in a bun script with values 1 ulp apart.
- **Pros:** `Math.sqrt` is correctly rounded everywhere; the change is mechanical.
- **Cons:** `Math.hypot` avoids overflow for huge values; NuoCAD's coordinates are bounded by `MODEL_RANGE_MM`, so that does not matter here.
- **Context:** Found while recording `tests/sessions/constraints-wider` (2026-11-18).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — What planegcs moves least differs from upstream's solver

- **What:** Driving a horizontal distance between two free points, upstream's Levenberg-Marquardt shares the change between both ends (upstream 3f1b48944's test: 10 → 6 moves each end by 2); planegcs's DogLeg moves them about 3.08 and 0.92. Sides are kept either way (`tests/solver-behaviour.test.ts`). Upstream also weights some variables (points held on a curve slide first, `SLIDE_WEIGHT`; mirror axes resist, which NuoCAD emulates with a held first solve). Decide whether NuoCAD's solve should aim at upstream's least motion (a planegcs algorithm or scaling choice, or the ported LM solver of guide §8) and pin it with upstream's `least_motion_tests.rs`.
- **Why:** Where a person's drawing moves after an edit is what they see; the solvers converge to different but valid sketches.
- **Context:** Package 5's solver pins, 2026-11-18.
- **Effort:** human M / CC M. **Priority:** P3. **Depends on:** nothing; the LM port would settle it.

## P3 — The log loader's folding budget, by bytes

- **What:** `parseLog` (`src/log/file.ts`) folds the log again after a head move before checking the next amend, within `MAX_FOLD_WORK` entries in all. Count the bytes folded instead (a fold JSON-copies every op's params on the path: a crafted 246 MB log of large extrudes and 4,400 undo/amend pairs passes the entry budget and takes about 280 s), and count the path, not every entry (undone branches are not folded). Also: an unknown amend key in a refusal is not shortened as the live `brief()` does.
- **Why:** The budget should bound time; today it bounds entries, and it can refuse a long real history with about a thousand undo-then-amend moves.
- **Pros:** A local change in one function; the round-4 tests in `tests/project.test.ts` cover the behaviour around it.
- **Cons:** Byte counting adds a size walk per fold, or an estimate.
- **Context:** /ship scoped fix-check notes, 2026-11-18 (construction replay branch).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — A recording with a conflict resolution

- **What:** No recording under `tests/sessions/` contains a `resolution` entry (`UNCOVERED` in `tests/sessions.test.ts`). Record one: a fillet that names an edge by role, an amend of its extrude that removes that edge, and `resolve` rebinding or retracting it.
- **Why:** The coverage gate lists it as the one entry kind no recording replays, so the golden and invariant checks do not guard resolutions.
- **Pros:** A calls file and `bun scripts/project.ts record` are enough.
- **Cons:** Building the conflict needs a sketch whose edges change role under an amend; finding one takes some trying.
- **Context:** Left from the construction replay work, 2026-11-18 (the plan's steps 1 to 4 are built).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## DONE (2026-11-18, the container) — The project file: a zip of the log and its assets

- **What:** One file per project: a zip that holds the document's entry stream (`log.jsonl`), a small manifest with the container's own format version, and every binary the project uses as a file named by its content hash (`assets/<sha256>.<ext>`), which log entries reference by that name. It is the general container, sized for what comes later: reference images behind sketches (the next item), session recordings for replay (camera, selection, tools; one sidecar per recorded session), textures, material maps and environment images for renderings, imported STEP and mesh files, a thumbnail. Rules to settle with it: a reader keeps files it does not know when it writes the project back; identical content is stored once; the log stays readable on its own (a project without assets is still a plain entry stream, and test fixtures stay plain JSONL); the manifest version is separate from the log's schema version, so a new asset kind does not migrate the log.
- **Why:** Save and open do not exist yet (`file.save` is `not_started` in the ledger; the log lives only in the worker's memory). Three features wait on the same container, and each would otherwise invent its own.
- **Pros:** One loader and one writer for everything a project carries; binaries stay out of the log entries; one file to send or attach to a bug report.
- **Cons:** A zip is opaque to `git diff`, and it cannot be appended to cheaply: autosave writes entries to working storage (OPFS or IndexedDB in the browser) and the zip is written on save and export. The reader takes hostile input: it needs bounds on entry count and expanded size, and must refuse path traversal, duplicate names and a hash that does not match.
- **Context:** Owner decision, 2026-11-18 (zip confirmed for recordings, then widened to the whole project); built in step 1 of `docs/plans/2026-11-18-construction-replay.md`, which has the layout. `docs/design.md` "The Document Specification" already separates the entry stream from its storage, and "Log schema versioning" proposes the header entry. Upstream made the same choice: `docs/design-container.md` at `122f1135` (`.sc`: `container.json`, `document.json`, `blobs/<sha256>.<step|mesh|png|jpeg>`, at most 10,000 entries, 256 MiB per part, 512 MiB in total, ZIP64 and path traversal refused, nothing extracted to disk, plain JSON still read and written). Take its bounds and refusals; the layout differs because NuoCAD's document is a log. `src/ops/sha256.ts` already hashes.
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** "A log loader that checks what it loads" (the zip reader hands it the entry stream).
- **Landed:** `src/project/container.ts` reads and writes the zip with upstream's bounds and refusals (`E_PROJECT_*` codes), keeps files it does not know, checks asset hashes; File › New, Open, Save and Save As in the app (`src/ui/file.ts`), extension `.nuocad`. Still open: entries that reference assets (the canvases item below is the first), autosave to OPFS or IndexedDB.


## P2 — Reference image behind a sketch (upstream's canvases)

- **What:** Place a scanned or downloaded 2D image on a plane as a see-through background and sketch over it. Upstream has this as the `canvas.*` namespace (`crates/engine/src/cmd/sketch_canvas.rs`, seen at `122f1135`): `canvas.insert` (PNG or JPEG; plane, centre, width in mm, angle, opacity, flip, name), `canvas.edit` (the same keys plus visible and locked), `canvas.calibrate` (two points on the image and their true distance: scales it about the first), `canvas.straighten` (two points along a line of the image: turns it level or upright) and `canvas.delete`. First slice: those five, the image drawn in the viewport under the sketch overlay, and a Browser row to hide, lock and delete it. Not in the first slice: `canvas.decal` (an image on a body's face) and `canvas.to_sketch` (tracing the image into curves).
- **Why:** Re-sketching a shape from a drawing is a common way to start a part. The owner's case (2026-11-18): an aircraft three-view as the background for its outline sketches, one view per plane, calibrated by the wingspan.
- **Pros:** A person can start from a drawing instead of typed coordinates; each command is a small unit with no kernel or solver work.
- **Cons:** `canvas.*` is outside the ledger's scope block (no rows, no catalogue entries), so the scope grows first. The document stops being text only.
- **Context:** Owner request, 2026-11-18. The image is an asset of the project file (the item above): a file named by its content hash that the `canvas.insert` entry references, so one three-view placed on three planes is stored once and no entry carries megabytes. Upstream does the same in its container (`image_blob`) and embeds base64, at most 16 MiB, only in its plain JSON format. Canvas steps build no geometry, so replay skips them and a geometry fingerprint ignores them; a replayed session still shows the image.
- **Later, for agents (owner note, 2026-11-18):** sketching over a reference is also work an agent can do by looking at the image: read the calibrated canvas, find the outline, and draw it with the same sketch commands a person uses, each step with its intent. The MCP surface as planned (`docs/cad-api.md` §6) answers in JSON only; the one picture foreseen is upstream's `screenshot` as `view_screenshot` (guide §4), a perspective picture from the viewport's camera, which is not enough here. It needs a read tool of its own, a picture of one sketch plane: orthographic and square to the plane, drawn off screen so the person's viewport does not move, with the millimetre position of its corner and the millimetres per pixel in the reply, so a pixel converts to sketch coordinates; layers to choose from (the image alone at full opacity, the sketch alone, both, a millimetre grid, the ids of points and curves); and a region in millimetres to ask for, so the agent zooms into a wing tip instead of reading it off the whole sheet. It is 2D drawing, no 3D renderer, and it serves any sketch, with or without an image. The second half is a number to correct against: upstream's `compare_picture` (`docs/mcp.md` at `122f1135`) overlays the model's outline on a reference picture and reports the overlap and the gaps in mm at stations; the sketch form reports how far the drawn curves lie from the image's edges. Upstream's `canvas.to_sketch` is the non-AI form: it traces a clean dark-on-light drawing into lines and splines with no understanding of what the views show; an agent can tell the top view from the side view, skip dimension lines and lettering, and use symmetry. This follows the hand-usable feature (the owner's order: a human-usable app before any AI workflow).
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** the project file (the item above), and adding `canvas.*` to the ledger's scope.

## P3 — File the solidcraft inconsistencies as upstream issues

- **What:** Open issues on `bherbruck/solidcraft` for: stale `screenshot` tool description ("CPU render" vs GPU, `crates/mcp/src/tools.rs:183`); `Remote::call` retry may double-apply `engine.execute` (`crates/mcp/src/backend.rs:186-188`); `execute`/`batch` params not schema-validated; skills' "no distance limit" edge-pick note now stale (`skills/solidcraft-modeling/SKILL.md:40`); README 75/76 vs oracle.md 83/83; `NOTICE:13` lists one vendored crate while six are vendored; README licence badge links a missing `LICENSE`; repository URL disagreement (`bherbruck/` vs `tangency-labs/`); `xtask i18n --add-missing` key form (`cmd.<dotted id>` vs underscores, unconfirmed); whitespace runs in tool descriptions (`crates/mcp/src/tools.rs:186,191,193`); the MCP layer never sends `control.pending`, so the 60 s timeout path is unreachable from MCP. Receipts: `docs/solidcraft-investigation.md` §16.
- **Why:** Good citizenship toward the project whose code NuoCAD takes; fixes flow back into the vocabulary NuoCAD ports.
- **Pros:** Cheap; builds a relationship with upstream.
- **Cons:** Outward-facing; the owner decides tone and timing.
- **Context:** Found in the 2026-10-18 investigation (`docs/solidcraft-investigation.md`, section "Inconsistencies").
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** owner approval.

## P3 — Attribution checker

- **What:** A script that fails when a file under `src/` or `spec/` carries an `Adapted from solidcraft` marker (guide §2.2) without a row in `ATTRIBUTION.md`, mirroring solidcraft's `cargo xtask assets`.
- **Why:** Keeps the MIT notice obligation mechanical once code is ported.
- **Pros:** Small; prevents silent licence drift.
- **Cons:** None left to wait for: the first adapted file, `src/sketch/curves.ts` (2026-11-18), carries the marker and its `ATTRIBUTION.md` row, checked by hand.
- **Context:** Deferred by the 2026-10-18 CEO review (P5: no abstraction before the problem exists). Add it with the pilot slice.
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** the pilot slice.

## P2 — Exposure-policy eval: typed tools vs execute+catalogue

- **What:** Once a runtime exists, run ten oracle recipes under two MCP exposure policies (one tool per method; `execute` + `list_commands` + a scriptable TS SDK) and record completion rate, tool-call count, silent-error rate, latency and model cost per task.
- **Why:** Both CEO voices (2026-10-18) said the exposure default should be chosen by task success, not by the D12 token count; large tool lists degrade selection.
- **Pros:** Turns a taste decision into a measured one; the first skills are written against the winning policy.
- **Cons:** Needs the pilot slice and an MCP server; costs model tokens.
- **Context:** Plan §7 and §10 (hybrid recommended provisionally); D12 records the token floor. Clients to compare: Claude Code and Codex.
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** pilot slice, MCP server.

## DONE (2026-10-20) — Move the pin past 3b4db52c

- **What:** The pin moved to `e9b1a077` (139 commits past `f9342aa8`, `3b4db52c` included); the triage and the decisions are in `CHANGELOG.md` and the ledger rows' `notes`.

## P1 — Sandbox the upstream build in the weekly sync

- **What:** `scripts/solidcraft-sync.sh` (through `solidcraft-extract.sh`) fetches and builds a new upstream head with `cargo build` and runs the resulting `solidcraft-cli`, with the maintainer's full user rights. Build and run it in a container or sandbox with no network after the fetch, and ask before building a head that is not the pin.
- **Why:** Upstream (`bherbruck/solidcraft`) is third-party code; `build.rs`, proc-macros and new crates run at build time. The solidcraft-sync skill lets an agent trigger this weekly.
- **Pros:** Closes the one path where this repo executes code it has not reviewed.
- **Cons:** Needs a container setup on macOS (or a Linux CI job); slower sync.
- **Context:** Raised by the /ship adversarial review (2026-10-19, Step 11, Claude subagent finding 8; the owner deferred it as needing judgment). The fetch output lands in `fetch.log` only. Raised again on 2026-11-16 (Codex structured review P0, Claude adversarial finding 4), deferred by the owner as its own PR: since `ungerik/solidcraft-sync-fixes-v1` the sync prints the build inputs (`rust-version`, `build.rs` files, every crate version and source) before the build, but still starts `cargo build` right after. A cheaper first step than a sandbox: end the sync after the git-only sections when the build inputs changed, and build only on an explicit `--build` that the skill asks the user for.
- **Effort:** human M / CC S. **Priority:** P1. **Depends on:** a decision on where the sync runs (laptop vs CI).

## P2 — One document's WebAssembly trap stops every document

- **What:** The replicad adapter latches on the first `WebAssembly.RuntimeError` and refuses every later build in the process, because the OCCT heap is shared. With several documents (or agents) in one process, one trap stops them all until a restart. Decide between a process (or worker) per document and a supervisor that restarts the kernel worker and replays the logs.
- **Why:** Containment is right (a corrupt heap must not build), but the blast radius is the whole process.
- **Pros:** The decision shapes the runtime's process model, so it is cheap to make before the MCP server exists.
- **Cons:** A worker per document costs ~25 MB of WASM each.
- **Context:** /ship adversarial review 2026-10-19 (Step 11, item 14). The latch is `src/kernel/replicad.ts` `refuseIfTrapped`; `tests/replicad.test.ts` covers it.
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** the runtime / MCP server unit.

## P2 — Incremental replay

- **What:** Every mutation folds the whole log and replays the whole path; the memo keeps the kernel calls down, but the walk itself is linear per mutation, so a long session is quadratic. Replay from the first changed step instead (the log knows which step an entry touches).
- **Why:** An agent that adds hundreds of sketch entities pays for every earlier one on each call.
- **Pros:** Removes the main CPU growth path the adversarial review found.
- **Cons:** Needs a dependency index over steps; more state to keep right across undo/redo.
- **Context:** /ship adversarial review 2026-10-19 (Codex finding 3). The memo bound (`MEMO_LIMIT` in `src/ops/replay.ts`) bounds memory, not the walk.
- **Effort:** human L / CC M. **Priority:** P2. **Depends on:** the runtime / MCP server unit.

## P2 — Edit Feature keeps whole-body and whole-sketch selections

- **What:** Edit Feature opens an `{all}` fillet with no edges (OK then asks to select edges) and an extrude whose profiles are `"all"` with today's regions, which OK sends back as `{curves}` picks. Carry an `all` flag through the extrude and fillet dialogs: prefill it from the step and send `{all}`/`"all"` back (or leave the key out of the amend) unless the user changes the selection. (Since 2026-11-16 an extrude that names no profiles goes back as the default and keeps its `"nested"` rule; an older one that recorded `{curves}` regions for its default keeps them when Edit Extrude sends `profiles: null`, because the amend reads null and absent alike: re-derive the decision there too. Found by the /ship review of the sketcher port.)
- **Why:** A distance-only edit pins an "all profiles" extrude to today's regions, so a later sketch change that adds or splits a region makes it fail instead of extruding everything; an `{all}` fillet's radius cannot be changed in its dialog.
- **Pros:** Edit Feature round-trips every selection form the API accepts.
- **Cons:** Touches the dialog state, `editFeature`, `extrudeCall`/`filletCall` and the viewport's selection patching.
- **Context:** /ship re-run Red Team 2026-10-22 (D3 item 9, deferred). The dialogs have sent `{curves}` picks since the UI port.
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** nothing.

## DONE (2026-11-18) — A log loader that checks what it loads

- **What:** `parseLog` (`src/log/file.ts`) refuses a schema newer than the code, an unknown command, a record whose index, parent or revision is not what the entries before it give, a head target outside `-1 <= to < index`, a repeated operationId and malformed lines, each with a stable `E_LOG_*` code and its line; a torn last line is dropped with a warning. `DocumentLog.append` refuses a bad head target and `path()` throws on a parent that does not point backwards. Negative fixtures in `scripts/tests/run.sh` through `scripts/project.ts check`.

## P2 — get_state payload

- **What:** `get_state` returns every step's face and edge geometry (about 90% of its payload); return roles and indexes by default and geometry on request. (Its second half, redo from the log's head entries, landed 2026-11-18: `DocumentLog.redoTarget`.)
- **Why:** MCP payloads are model context.
- **Pros:** Smaller tool results.
- **Cons:** Changes `get_state`'s shape and the spec.
- **Context:** /ship review pass 2, decision D10 (deferred to the unit that owns each: runtime/MCP).
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** the runtime / MCP server unit.

## DONE (2026-10-21) — Freeze replay-derived decisions when a step lands

- **What:** Op and amend entries carry `decided` (docs/design.md, "Recorded decisions"): a sketch edit's points, curves and constraints under the ids it minted, an extrude's index picks as `{curves}`, a fillet's index picks and rebinds by index as roles. The `retargeted` guard and the dimension value pins (`scale`) are gone; amends and retracts of earlier steps land and later steps keep what they named. It also settles the P2 item "Stable sketch entity ids across retracts".

## P3 — Lazy fillet topology, cheaper topology extraction, planegcs component split

- **What:** Fillet results compute their topology eagerly though nothing references a fillet's edges yet; `extrudeTopology` matches every edge against every face's edges (O(faces × edges)); planegcs solves a whole sketch as one system instead of per connected component.
- **Why:** Each is CPU spent on every new body or solve.
- **Pros:** Faster replays once bodies get larger than a box.
- **Cons:** None of them matters at pilot sizes.
- **Context:** /ship review pass 1 (D6) and pass 2 (D10).
- **Effort:** human S / CC S each. **Priority:** P3. **Depends on:** fillet roles (lazy topology), the sketch-constraint unit (component split).

## P2 — Live count_tokens run for D12

- **What:** Run `bun scripts/count-tool-tokens.ts` with an `ANTHROPIC_API_KEY` and record the token count of the full tool list in the plan's D12 row. The dry run (no network) is in CI; the live run was dropped from the foundation PR.
- **Why:** D12 decides the MCP exposure default partly by this number.
- **Pros:** One command.
- **Cons:** Needs a key and a network.
- **Context:** /ship decision D8.1 (2026-10-19).
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** an API key.

## P2 — Sketch edits replay twice and clone the model per step

- **What:** Replay and preview work that grows with the sketch. Measured by the 2026-10-21 /ship re-run review (performance specialist):
  - **Two replays per edit:** every typed sketch edit, and every amend of one, replays the whole log twice: first the trial, which refuses an edit the sketch cannot take and records what it decided, then the real append. A preview does both inside its draft, so a one-point preview on a 100-rectangle sketch takes 76 ms (355 ms at 200). It also leaves two memo entries, each holding a full model copy, under a step id that never lands, and they push useful entries out. Fix: return the trial's draft state in preview mode, skip the alias for preview-only steps, and adopt the trial's state for a commit whose recorded decision is the trial's.
  - **A model clone per edit:** the replayer `structuredClone`s the sketch model on each edit's miss and hit, so an all-hit replay of a sketch with k edits copies it k times. 100 rectangles take 30 ms, 23 ms of it cloning; 200 take 168 ms, 121 ms of it cloning. Memory grows O(k²) as well. Fix: keep memo models frozen and copy on write: clone once before the first write on a miss, the finish solve or the drivenIfRedundant retry.
  - **Two hashes per finish:** `sketch.finish` hashes the whole serialised model twice on every replay (the memo key and the content hash): 8 of 36 ms for 8 sketches of 25 rectangles. Fix: key it on the edit chain hash (`target.hash`) and reuse `key` in `chain()` when there is no prior.
  - **Uncoalesced dry runs:** the Dimension tool's re-derivation sends a `dryRun` on every pointer move that crosses an orientation boundary. Unlike `requestPreview`, these are not coalesced, so they queue in the single worker ahead of Enter. Fix: one request in flight with the latest pending, and drop an answer whose text position no longer matches.
  - **Viewport rebuilds:** the Viewport builds a new `sketches` array on every render, so while the Extrude dialog is open its sketch re-tessellates, re-triangulates and re-uploads on every hover change, preview answer and status chip; the open sketch does the same on every hover change between curves. Fix: memoise `sketches`, and memoise geometry apart from highlighting.
  - **Standalone points per tick:** `SketchOverlay` recomputes the other sketches' standalone points on every camera tick, also in solid mode. Fix: memoise them on the snapshot and only project per tick.
- **Why:** Drawing in the browser feels it first: each click costs two replays of the path, and big sketches slow every orbit and hover.
- **Pros:** Halves the replay work per edit; less garbage per step; steady frame times with a dialog open.
- **Cons:** The trial state must be provably the state the append would build (same revision, same step id); copy-on-write needs every write site to clone first.
- **Context:** /ship pre-landing review 2026-10-20 (performance, deferred item 14), and the 2026-10-21 re-run (D1 item 12, deferred). The memo keeps solves down; the walk, the clones and the hashes remain. Related: "Incremental replay".
- **Effort:** human M / CC M. **Priority:** P2. **Depends on:** nothing.

## P2 — planegcs runs out of memory far below MAX_ENTITIES

- **What:** The vendored planegcs WASM build has a fixed heap (its `emscripten_resize_heap` stub calls `abort("OOM")`). A solve aborts at about 1,800 entities: 140 disjoint rectangles (1,681 entities) solve in 29 ms, and 150 (1,801) throw `Aborted(OOM)`. `MAX_ENTITIES` (src/sketch/model.ts) allows 10,000. Past the limit, every solve aborts:
  - constraints and dimensions are refused;
  - geometry lands unsolved;
  - `sketch.finish` fails.

  Aborts are never memoised, so each replay repeats every deterministic OOM. With 150 rectangles, 6 aborting steps make a replay take 68 ms instead of 41 ms.
- **Why:** An agent may send what `MAX_ENTITIES` allows and get a sketch that can never solve, with a solver abort as the only explanation.
- **Pros:** The cap then states what the solver can really hold.
- **Cons:** Lowering the cap (to about 1,500) changes what agents may send; rebuilding planegcs with `ALLOW_MEMORY_GROWTH` means owning a WASM build.
- **Context:** /ship re-run review 2026-10-21 (performance, D1 item 13, deferred). Options: lower `MAX_ENTITIES`; refuse an edit past a measured solver capacity with a clear error; rebuild or replace planegcs with memory growth; memoise aborts that are deterministic for the same input (an OOM) and retry only transient ones.
- **Effort:** human S / CC S (cap or check), human M / CC M (WASM rebuild). **Priority:** P2. **Depends on:** nothing.

## P3 — Fuse several profiles at once

- **What:** An extrude of several profiles fuses the pieces one after another (`src/kernel/replicad.ts`), so n profiles cost n − 1 fuses that each grow. Fuse them in one boolean (or a balanced tree).
- **Why:** A sketch with many islands extrudes slowly.
- **Pros:** Linear-ish instead of growing fuses.
- **Cons:** None at pilot sizes.
- **Context:** /ship pre-landing review 2026-10-20 (performance, deferred item 14).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P2 — Accessibility of the app shell

- **What:** Toolbar buttons carry `aria-label` (from the command registry) and `aria-disabled`, and the tool and dialog buttons `aria-pressed`; menus, dialogs and the sketch overlay carry no ARIA roles or labels beyond tooltips, a disabled row's reason and help are a native `title` only, and menus and dialogs do not trap or return focus. Add roles (`menu`, `menuitem`, `dialog`), labels and descriptions, and focus handling.
- **Why:** Screen readers and keyboard-only users cannot work the app; upstream egui has its own AccessKit tree to follow.
- **Pros:** Mostly mechanical once the registry supplies labels.
- **Cons:** The viewport itself stays pointer-first.
- **Context:** /ship pre-landing review 2026-10-20 (design/a11y, deferred item 14).
- **Effort:** human M / CC S. **Priority:** P2. **Depends on:** nothing.

## P3 — Simplifications the review advised

- **What:** Fold the duplicate point-in-polygon helpers (`profiles.ts` `inside`, `geom.ts` `insidePolygon`) into one; use `pixelSize` where `SketchOverlay.mmPerPx` repeats it; drop `Icon.tsx`'s unused `accent` and `title` props; replace the store's `fitRequest` counter (one caller, the nav bar's Fit) with a direct `fitView()` call; let `SnapInput` take curves only (its `lines` form is used by one test); drop the sketch overlay's theme subscription, which only forces re-renders; move the Extrude and Fillet dialogs' remaining shared plumbing (the preview request and dialog-error effect, the apply body) next to `useApply`.
- **Why:** Each is dead or duplicated code a later port would trip over.
- **Pros:** Less code; one place per rule.
- **Cons:** Touches many UI files for no behaviour change.
- **Context:** /ship pre-landing review 2026-10-20 (maintainability advisories, deferred item 14). The Ubuntu font is in the P1 UI item.
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P2 — Fillet hover and clicks pick against the committed bodies while a preview is drawn

- **What:** With a Fillet preview shown, the viewport draws the preview bodies but hit-tests hover and clicks against the committed bodies and meshes (`Viewport.tsx` pickInput, `clickPick`), and draws the hover index on the preview mesh, whose edges are numbered differently. Hit-test what is drawn (the preview's bodies and meshes, and the ref from the same BodyView), or light the hover by ref as `lit` does.
- **Why:** After the first pick the edge lit under the cursor is not the one a click picks (2026-10-25 Red Team, third pass).
- **Context:** Edit Fillet has the same mismatch. A browser check is needed: the unit lane has no WebGL.
- **Effort:** human S / CC S. **Priority:** P2. **Depends on:** nothing.

## P3 — A message history the status chip can open

- **What:** The viewport's status chip says "for all messages of this session" but only logs them to the developer console (`Viewport.tsx`), and a status line clears after six seconds. Port upstream's message list (or a small panel) so a person can read an earlier error.
- **Why:** An error that scrolled away is otherwise lost to anyone without developer tools.
- **Pros:** The store already keeps the last 200 messages.
- **Cons:** A new panel to place and style.
- **Context:** /ship pre-landing review pass 2, 2026-10-20 (Codex design voice, deferred by the owner).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — Allowlist the vendored icon markup

- **What:** `Icon.tsx` injects the upstream SVG masters as HTML; `renderIcon` recolours them and passes every other element and attribute through. Keep only geometry elements and paint/transform attributes (or fail `scripts/gen-ui-assets.ts` on anything else), so a future pin move cannot bring script into the app's origin.
- **Why:** Defence in depth for content copied from another repository.
- **Pros:** `tests/ui.test.ts` "render without active content" already guards today's masters.
- **Cons:** An allowlist must keep up with the masters' markup.
- **Context:** /ship pre-landing review pass 2, 2026-10-20 (security, informational; deferred by the owner).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — Generate the icon palette from upstream's TOML

- **What:** `src/ui/icons/render.ts` hand-copies `palette.toml`'s roles and accents and parses `aliases.toml` with a regex reader. Have `scripts/gen-ui-assets.ts` read both with `Bun.TOML.parse` and write JSON that `render.ts` imports.
- **Why:** The copied colours go stale silently when the pin moves; the palette calls itself the single colour authority.
- **Pros:** About 20 lines fewer.
- **Cons:** One more generated file.
- **Context:** /ship pre-landing review pass 2, 2026-10-20 (simplification advisory on older code, deferred by the owner).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — Collapse toolbar panels as upstream does in a narrow window

- **What:** In a narrow window the toolbar's panel strip scrolls sideways (wheel or trackpad). Upstream instead moves promoted buttons into each panel's dropdown, drops the Sketch > Create labels, collapses panels to a caret, and finally adds a "»" menu of the remaining panels (`toolbar.rs:770-800, 1030-1056`). Port that.
- **Why:** Scrolling hides SELECT and FINISH SKETCH without saying they are there.
- **Pros:** Upstream parity; nothing is ever off-screen.
- **Cons:** Measuring panel widths in React.
- **Context:** /ship pre-landing review pass 3, 2026-10-20 (design; owner decision: keep scrolling for now).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## P3 — One operationId per user action

- **What:** The runtime mints the idempotency key for every mutation, so a retry after an unclear failure (a `failed` answer whose mutation may have landed) is a new operation and can land twice. Let the client mint the operationId per user action, carry it in `Mutation`, and reuse it when retrying.
- **Why:** The core's retry protection (committed results by operationId) then covers the UI too.
- **Pros:** Small protocol change.
- **Cons:** The store must remember the key of an action until it settles.
- **Context:** /ship pre-landing review pass 3, 2026-10-20 (red team, informational; deferred by the owner).
- **Effort:** human S / CC S. **Priority:** P3. **Depends on:** nothing.

## Completed

### P1 — Spline curves in the sketcher

- **What:** Port `sketch.spline.fit_point` (a curve through 2 to 500 points, `periodic` closing it) and `sketch.spline.control_point` as the sketcher's next unit, ahead of the other open items of "Continue the UI port" (1): the spline as a curve of the sketch model (`src/sketch/model.ts`), in the solver seam, in the profile finder (`src/sketch/profiles.ts`), as a `ProfileSegment` the kernel extrudes, and as two drawing tools.
- **Why:** The owner's order of 2026-11-18. Aircraft outlines are free-form, and an extension that should generate sketches a person can edit, where today it can only hand over point lists, needs the curve (`docs/plans/2026-11-18-extensions-mesh-assemblies.md`, decision 18 and step S1).
- **Pros:** Also what a hand-drawn fuselage section and a loft's guide rails need.
- **Cons:** Touches every layer of the sketcher; the solver question below may limit which constraints a spline takes.
- **Context:** Wingwright Studio's sketch plan found that planegcs 1.1.7 does not solve spline curves, so it made the control points solver points and kept the curve out of constraints (`docs/2d-sketch-editor-plan.md` on Studio's branch `ungerik/2d-shape-editor`). Check that against the version pinned here before choosing what Tangent and Coincident mean on a spline.
- **Effort:** CC M. **Priority:** P1. **Depends on:** nothing.
- **Completed:** branch `ungerik/sketch-spline-ellipse` (2026-11-19), with `sketch.ellipse` and `sketch.constraint.curvature`. Open: which constraints a fit point spline's curve takes (planegcs has no natural cubic); see the PR.
