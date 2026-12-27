# The sketch solver gate (step KS0): upstream's Rust solver beside PlaneGCS

The report of step KS0 of the plan `docs/plans/2026-12-27-occt-kernel-module.md` ("KS0 in more detail"), written for the
owner's go or no-go. This first version holds only what had to be fixed before the two solvers were compared.

## Fixed before the run

Committed before the first comparison (2026-12-27). At that commit the timing set had been solved by PlaneGCS alone, to
check that it is well formed, and no sketch had been given to upstream's solver.

**The tolerance: 0.000001 mm (1e-6 mm).** It holds for both questions the plan asks with it:

- A solved sketch meets its own constraints when none of them is missed by more. Upstream's solver accepts a solution at
  the same largest residual, and NuoCAD connects two points that are this close.
- A fully constrained sketch comes out where it did when no point and no radius lies farther from PlaneGCS's.

For a sketch whose largest coordinate is past 1 m, it is that coordinate divided by 10^9. How each kind of constraint's error is measured in mm is
`scripts/kernel/sketch/constraint-error.ts`: a direction that is off counts as the angle times the length of the shorter
curve, a curvature as how far the two curves part over that length. It reads positions and radii only.

A point of a fully constrained sketch past the tolerance is listed under one of two names. *The same place, less
exactly* is up to 0.0001 mm away, which NuoCAD's golden files take for the same place. *Another place* is anything
farther. Neither is within the bar.

**What "fully constrained" means here.** PlaneGCS, the solver a design has today, solves the sketch and reports no
degree of freedom.

**The timing set.** 36 sketches built by `scripts/kernel/sketch/timing-set.ts`, the same every time, and ten solves of the
recorded sessions. Each is solved five times to warm up and then 15 times; its time is the median. The time is that of a
whole `SketchSolver.solve` call, with what the adapter does around the solver. The unknowns are two for each free point
and one for each circle's or ellipse's radius. Three of the 36 are past what PlaneGCS takes and stand outside the bar.

| Sketch | What it is | Unknowns |
|---|---|---|
| `stairs-50` | 50 level and plumb lines end to end, every length given; the first length changed by 10% | 100 |
| `stairs-150` | 150 level and plumb lines end to end, every length given; the first length changed by 10% | 300 |
| `stairs-290` | 290 level and plumb lines end to end, every length given; the first length changed by 10% | 580 |
| `stairs-150-shaken` | the same 150 lines, every point moved off by up to 1 mm | 300 |
| `wave-50` | 50 lines end to end, only their lengths given; the middle length changed by 10% | 100 |
| `wave-150` | 150 lines end to end, only their lengths given; the middle length changed by 10% | 300 |
| `wave-angles-50` | 50 lines end to end, every length and corner angle given; the middle angle changed by 5% | 100 |
| `wave-angles-150` | 150 lines end to end, every length and corner angle given; the middle angle changed by 5% | 300 |
| `rectangles-36` | 36 separate dimensioned rectangles; one width changed by 10% | 288 |
| `rectangles-225` | 225 separate dimensioned rectangles; one width changed by 10% | 1800 |
| `rectangles-60-shaken` | 60 separate dimensioned rectangles, every point moved off by up to 1 mm | 480 |
| `redundant-9` | 9 separate rectangles, each held several times over; one width changed by 10% | 72 |
| `redundant-45` | 45 separate rectangles, each held several times over; one width changed by 10% | 360 |
| `redundant-strip-5` | 5 such rectangles joined in a strip, their heights given again and again; every point moved off by up to 0.5 mm | 40 |
| `redundant-strip-20` | 20 such rectangles joined in a strip, their heights given again and again; every point moved off by up to 0.5 mm | 160 |
| `offset-16` | a comb of 16 lines and its offset; one length changed by 4 mm | 34 |
| `offset-held-16` | the same with the length given on the offset's copy | 34 |
| `offset-56` | a comb of 56 lines and its offset; one length changed by 4 mm | 114 |
| `offset-held-56` | the same with the length given on the offset's copy | 114 |
| `pattern-5x5` | a circle and a triangle patterned 5 by 5; the seed moved 2 mm | 225 |
| `pattern-10x10` | a circle and a triangle patterned 10 by 10; the seed moved 2 mm | 900 |
| `pattern-5x5-held` | the 5 by 5 pattern with a point held at a distance from its last copy; the seed moved 2 mm | 227 |
| `pattern-round-36` | 36 copies round the origin, a line tied to the last; the seed 3 mm farther out | 182 |
| `drawing-60` | an imported SVG of 60 outlines (540 lines), one line given a length | 1080 |
| `drawing-12-fixed` | an imported SVG of 12 outlines (108 lines), every point fixed | 216 |
| `meander-6` | 6 half-round arcs and 7 lines in a meander, tangent at every joint; the radius changed by 10% | 40 |
| `meander-24` | 24 half-round arcs and 25 lines in a meander, tangent at every joint; the radius changed by 10% | 148 |
| `meander-24-shaken` | the same 24 arcs, every point moved off by up to 0.3 mm | 148 |
| `freeform` | four ellipses with a tangent line each, a control point and a fit point spline tangent to lines; one ellipse's radius changed by 10% | 60 |
| `stairs-50-conflict` | the 50 lines with a distance between their ends that contradicts them (it has no solution) | 100 |
| `wave-50-dragged` | 50 lines with their lengths given, the far end dragged 5 mm | 100 |
| `rectangles-36-dragged` | 36 dimensioned rectangles, one dragged 5 mm by a corner | 288 |
| `meander-6-held` | the 6 arcs with the first line held in place; the radius changed by 10% | 40 |
| `stairs-500` | 500 level and plumb lines end to end; the first length changed by 10%. Past PlaneGCS's size limit: the Rust solver alone, outside the bar | 1000 |
| `stairs-1500` | 1500 level and plumb lines end to end; the first length changed by 10%. Past PlaneGCS's size limit: the Rust solver alone, outside the bar | 3000 |
| `rectangles-600` | 600 separate dimensioned rectangles; one width changed by 10%. Past PlaneGCS's size limit: the Rust solver alone, outside the bar | 4800 |

The ten recorded solves were picked by a rule: every recording under `tests/sessions/` and `demos/` is replayed entry by
entry on PlaneGCS, its solve with the most unknowns is taken, and the ten largest of those are in the set.

| Recording | Which of its solves | Unknowns |
|---|---|---|
| `tests/sessions/sketch-draw` | 22 | 187 |
| `demos/sketch-editing` | 33 | 162 |
| `demos/shapes-and-curves` | 16 | 132 |
| `tests/sessions/sketch-pattern` | 8 | 112 |
| `tests/sessions/constraints-wider` | 46 | 100 |
| `tests/sessions/canvas-trace` | 1 | 86 |
| `tests/sessions/dimension-edits` | 15 | 63 |
| `tests/sessions/splines` | 18 | 62 |
| `tests/sessions/sketch-offset-shared` | 26 | 52 |
| `tests/sessions/sketch-offset-modify` | 11 | 51 |

**The total over the recorded sessions** is the time of every `SketchSolver.solve` call while all 230 recordings are
replayed entry by entry (2,334 calls on PlaneGCS).
