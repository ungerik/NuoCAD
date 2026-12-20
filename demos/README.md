# Demos

One demo per feature group: a short, clean construction of a part a person recognises, scripted so it can be watched
step by step and then taken over as an editable design. The plan is "Feature demos" in
`docs/plans/2026-11-18-construction-replay.md` (steps D1 to D5). In the app, Help › Demos… lists them by group (an
empty design links there too) and plays the one picked at the demo pace; File › Watch Recording… on its `.nuocad`
plays it too. Every demo here is in the gallery: the app bundles this folder (`src/ui/demoCatalog.ts`).

Every demo is also a test. `tests/sessions.test.ts` gives each one the recorded sessions' checks (golden, file round
trip, backwards, cold, path, undo/redo, the app's Open, re-record from its calls and the same generated track) and the
demos' own: a title, a group and an order, a caption on every step, no refused call, no failed step and no open conflict
at any entry, a track made for its log, its picture drawn again with at most 0.5 % of the pixels moved, and a line in
the table below. `tests/handover.test.ts` opens each one cut at its first, middle and last step, as Take over does.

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
card (Create Sketch, Extrude, Fillet, Combine, Pipe, Sweep, Sketch Pattern, Offset, Intersect, Redefine Sketch Plane), a
click at every point a sketch command places and one at every face, edge or body a step picks in the model (a pipe's
or a sweep's path curves at their middles), so the replay shows
the pointer as it does for a recording made by hand. Recording again keeps voice notes added with
`bun scripts/project.ts audio` while the log comes out the same, and refuses (`E_AUDIO`) when it changed.

```sh
bun scripts/project.ts record demos/<name>.calls.json
```

Keep its sketches well conditioned: drawn near their final shape, fixed or dimensioned before a large change. The CLI
records under Bun and the tests record again under Node; a solve left near a borderline rank (an under-defined sketch
pulled far, constraints AutoConstrain adds on top of ones that already imply them) can land differently in the last
digits and fail the re-record check.

Every command a log can hold must be shown by some demo: the demo coverage gate in `tests/sessions.test.ts` names any
that none shows. A new command goes into the demo of its group. `DEMO_UNCOVERED` there lists the commands no demo
shows yet (the plan scans' import, canvas, emboss and engrave commands, the requirements and intended contacts, STEP
import, `file.insert_step` and `file.import_body`, `appearance.paste`, which lands the look the `appearance.copy`
read kept, and a demo holds no read, and the 13 `parameters.*` changes, whose demo is still to come; `TODOS.md`,
"Feature demos" and "Parameters: what the 2026-12-20 port (step P1) left") and may only shrink.

Watch it in the app (`bun run dev`, Help › Demos…) before committing: a demo is read by people. When a change
moves what a demo builds, the test names the first entry that moved; fix the code, or record the demo again when the
move is meant and say why in the commit.

## The demos

| Demo | Group | Shows |
|---|---|---|
| `sketch-basics` | Sketch drawing | a sketch on XY, Line, Tangent Arc, the three circle tools, Center to Center Slot, Inscribed Polygon, Finish Sketch, Extrude: a mounting plate with holes |
| `shapes-and-curves` | Sketch drawing | a sketch on XY, Midpoint Line, Center Point Arc, 3-Point Arc, Point, Circumscribed Polygon, Ellipse, the three rectangle tools, Overall Slot, Center Point Slot, Control Point Spline closed by a Line, Fit Point Spline, Finish Sketch, Extrude: a control panel tag with cut-outs |
| `constraints` | Constraints and dimensions | a sketch on XY, Line, Tangent Arc, Fix/Unfix, Sketch Dimension (radius, angle, length, diameter, a horizontal distance), Control Point Spline, Horizontal/Vertical, Collinear, Tangent, Curvature, Perpendicular, Normal/Construction, Symmetry, Toggle Driven Dimension, Drag Sketch Geometry, AutoConstrain, Polygon, Coincident, Parallel, Draw Dimensioned Sketch Geometry, Concentric, MidPoint, Equal, Finish Sketch, Extrude: a spanner-like lever with a hex socket |
| `sketch-editing` | Sketch editing | a sketch on XY, 2-Point Rectangle, Fillet, the three Chamfers, Line, Trim Along Path, Trim, Extend, Break, Delete, 3-Point Arc, Circular Pattern, Rounded Rectangle, Move/Copy, Offset, Normal/Construction, Mirror, Rectangular Pattern, Finish Sketch, Extrude: a mounting plate with a notch, a keyhole, an ear, a bolt circle, a window, mirrored slots and vents |
| `solid-modeling` | Solid modeling | a sketch on XY, Extrude as a new body, a sketch on a face, Extrude Join and Cut from one sketch, Line and Tangent Arc, Extrude Symmetric, Extrude Intersect with a side profile, Combine Join, Edit Feature, Edit Sketch, Fillet, Undo and Redo, Hole (a blind M4 tapped hole), Design Properties set and one removed: a pillow block |
| `projected-geometry` | Reference geometry | a sketch on the base's top face, Project of its border, Sketch Dimension to the projected edges, Extrude join and cut; Intersect, Include 3D Geometry, Break Link, Redefine Sketch Plane, and an Edit Feature of the base that the projected border and the features on it follow: an angle bracket with a rib |
| `surface-modeling` | Surface modeling | a sketch on an upright plane, Line, 3-Point Arc and Line as one open profile, Finish Sketch, Surface Extrude Symmetric from picked curves, Thicken as a new body, an edit of the Thicken, Extrude Cut beside the surface body, Surface Extrude of a line on an offset plane, Thicken Symmetric with Cut and a target, an edit of the Surface Extrude that the bracket, its hole and its slot follow: a bent angle bracket with a mounting hole and an adjusting slot |
| `components` | Components | Rename root component, New Component, Activate Parent, Move Features, Create Components from Bodies, Move Bodies, Activate Component, Delete Component, Copy Instance (a bolt placed again), Mirror as the same part and as the opposite hand, Part Properties, Appearance on bodies and on components, and Replace Appearance: a mounting assembly organized into components, with four bolts and a pair of hooks, its brackets numbered as one part and its pin purchased, and given its looks |
| `pipes-and-sweeps` | 3D sketches | 3D Sketch, 3D Line, 3D Arc, 3D Point, 3D Control Point Spline, 3D Spline, Pipe (hollow, joined, then solid along a spline), a sketch on YZ, Center Circle, Sweep joined along a 3D spline: a towel rail with a hook and a brace on a wall plate |
