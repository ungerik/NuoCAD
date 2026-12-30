# Plan: open solidcraft's design files in NuoCAD

Written 2026-12-28. **Status: SF1 (open a `.sc` file as an editable NuoCAD design) built 2026-12-28.** What it leaves is
under "Left out of SF1" and in `TODOS.md`. File formats and behaviour are
solidcraft's at `0b976da3bc24`; since 2026-12-30 it also reads what `ca999a7d` added: which piece of a split has the name,
given masses and bodies left out of the mass.

## What was asked (owner, 2026-12-28)

"Implement solidcraft file import in NuoCAD."

## What it does

File › Open… takes solidcraft's design files (`.sc` and the older `.solidcraft`). So does the agents' `doc.open` in
`nuocad-mcp`, and `nuocad-mcp design.sc`. A solidcraft document saved as bare JSON opens too, but the app's file dialog does not
offer `.json` files.

- **The history comes over, not only the shape.** Each solidcraft feature becomes the NuoCAD step or steps that do the same,
  in the file's order. Sketches keep their points, curves, constraints and dimensions, and parameters their expressions, so
  a changed parameter rebuilds the part.
- **The result is a new design.** It has no file until it is saved, so Save never writes over the `.sc`. NuoCAD does not
  write solidcraft files.
- **What is missing is said.** A feature NuoCAD cannot make is left out with the reason, and so is a later one that needs
  it. A feature that came out in another form is listed with the difference, and so is one with a setting the converter
  does not read, so that a setting solidcraft adds later cannot go missing unseen. The app shows both lists in a window with a
  Copy button. `doc.open` answers them in `converted`, at most 100 entries of each with the number not shown.
- **The open design stays** until the new one is there. A file that is refused changes nothing.

## How it works

| Part | Where |
|---|---|
| Reading the file: the zip or JSON, its limits, the design's document, cached sketch planes and body list, `.mesh` blobs | `src/solidcraftImport/file.ts` |
| Components, parameters, sketches, features in order, placements, looks, materials, metadata, canvases, the report | `src/solidcraftImport/convert.ts` |
| One converter per feature type | `src/solidcraftImport/features.ts` |
| What the converters share: steps and bodies made so far, lengths, expressions, planes, profiles | `src/solidcraftImport/context.ts` |
| Which settings of a feature were read, to report the others | `src/solidcraftImport/reads.ts` |
| Sketch geometry and constraints | `src/solidcraftImport/sketch.ts` |
| Finding the face, edge or corner a feature points at | `src/solidcraftImport/picks.ts` |
| Project wrapper, status summary, and the truncated `converted` report for agents | `src/solidcraftImport/report.ts` |
| The runtime's `design.convert` request, run beside the open design | `src/runtime/runtime.ts` |
| The report window in the app | `src/ui/importReport.ts`, `src/ui/dialogs/ImportReportWindow.tsx` |

- **Only commands build the design.** The converter calls the same registry commands a user or an agent does, so the log
  replays, and each step can be edited.
- **A command of its own for sketches.** `sketch.insert_geometry` adds many points, curves and geometric constraints in one
  step under given ids. Agents can call it too. No tool in the app draws with it.
- **Faces and edges are found by position and name.** The file holds where each picked face, edge or corner lay, and since
  format 9 also a name (`F2:side:l1|F2:top`). NuoCAD looks by position first and uses the name to break ties or when nothing
  sits at the point. If neither finds it, because the two kernels built the shape a little differently, it takes the nearest
  one within 2 % of the body's size and the report gives the distance. If the pick names a body, only that body is searched,
  and if that body is missing or nothing is near, the feature is left out.
- **Lengths keep their unit.** Plain feature values are in mm in solidcraft, while bare numbers inside an expression mean
  the design's unit. Plain parameter values in another unit have their unit written out; an expression that evaluates
  differently in mm than in the design's unit is kept where both agree and otherwise frozen to its mm number and reported.
- **Separate pieces and component scope.** A cut that parts a bar gives two bodies in solidcraft and one here. The converter
  splits such a body, names the pieces in solidcraft's order, and keeps them in the component of the whole (the pieces of a
  Combine join stay one body, as in solidcraft). Features scoped to one component (`*component:<id>`) apply to that
  component's solid bodies, including bodies the file moved into it. Components below a missing parent are left out and
  reported, and their features stand unplaced in the root design with a note.
- **Per-edge fillet radii.** A constant-radius fillet with a radius per edge works across bodies and with picked faces,
  grouping edges by radius into one step each. When rounds of different radii meet at a corner, NuoCAD runs them one after
  the other (picked faces first, then largest radius first), which shapes the corner differently and is reported.
- **Canvases.** Reference images keep their angle (radians to degrees), component, and solidcraft's plane axes, including on
  the front (`XZ`) plane and on a face that has moved along its normal. A canvas on a construction plane is placed where the
  plane is now and stands still, which the report says.
- **A sketch the solver does not take** (more than 4,000 joined unknowns, 600 until 2026-12-28; or one it crashes on) is
  drawn on fixed points without its constraints and dimensions, and the report says so.
- **The code is NuoCAD's own,** written from solidcraft's description of its container (`docs/design-container.md`) and the
  shape of its data. No code or fixture of it is copied. `bracket.sc` and `workshop.sc` in `tests/fixtures/solidcraft/` were
  made with solidcraft's command-line program from scripts written here.
- **Limits.** A part of the file may hold 256 MiB, all together 512 MiB, in at most 10,000 entries, as in solidcraft. A larger or
  damaged file is refused.
- **The design may not change meanwhile.** The conversion runs beside the open design. If that was changed before the result
  is there, the app asks again and an agent's `doc.open` is refused with `Conflict`.

## What was measured (2026-12-28)

The converter ran over the 673 design files in solidcraft's own repository. Most of these are regression cases for hard
geometry, so they say more about the limits than about ordinary designs. None crashed the converter. "Same" means the same
bodies with the same volumes as solidcraft's own program builds.

| Result | Files |
|---|---|
| everything converted, same bodies | 172 |
| something left out and reported, same bodies | 122 |
| something left out and reported, different bodies | 333 (solidcraft's program fails on 12 of them too) |
| everything converted, different bodies, the report names a difference | 30 (it fails on 2) |
| everything converted, different bodies, **the report says nothing** | 16 (it fails on 6) |

- **The 16 unreported differences** were judged to be the two kernels disagreeing (a loft through other surfaces, a round or a
  low dome computed differently, a body that touches itself) or corner cases of a single file. The converter cannot detect them:
  the file holds no volume, and its cached shapes are in solidcraft's own format, which NuoCAD does not read. It does compare
  the names and the number of the bodies with the file's list.
- **Most frequent reasons for leaving something out:** offset face, sheet metal, T-spline surfaces, split face, delete face,
  variable and curvature-continuous fillets, mirrored features, a patch over 3D curves, and fillets OpenCascade refuses.

## Left out of SF1

- **Features NuoCAD does not have:** joints, drawings, sheet metal, T-spline forms, cone, wedge, draft, offset, delete,
  split and edit face, scale, thin extrude, variable and curvature fillets, a mirror of features, a pattern along a path or of
  components, guide rails, a sweep or pipe along a body's edges. Each arrives with the port of its feature, and its converter
  belongs in that change.
- **The shapes solidcraft cached** (`cache/bodies.bin`). Reading them would let NuoCAD keep a body it cannot build as a fixed
  shape, and compare volumes. They are records of solidcraft's kernel, not STEP.
- **Which bodies and sketches were hidden** does not come over. They are shown.
- **Suppressed features and those after solidcraft's history marker** are left out and listed.
- **A turn about the middle of the bodies** (Move with that pivot) keeps the point the file's bodies have now. It does not
  follow when a parameter changes them.
- **Moving bodies between components** that are placed differently: NuoCAD's command refuses it, so it is left out. A body
  that a Move to Component feature took out of a component placed elsewhere stays where its feature made it, which the
  report says.
- **Offsets of imported assembly parts (`body_offsets`).** solidcraft stores an offset for a part of an imported assembly
  whose component is placed elsewhere, which NuoCAD does not read. If the offset does not cancel out the component's
  placement (the component was put back at its parent's origin after the import), the body stands at the wrong place
  without a note; conversely, a part moved out of its placed component can be reported as placed elsewhere although it
  stands right.
- **solidcraft's part and assembly files** (`.scprt`, `.scasm`) are not in the app's file dialog.
- **Double-clicking a `.sc` file.** The desktop app is not registered for it. Open it from the File menu.
- **Storage services.** GitHub, Dropbox, Google Drive, OneDrive and S3 list and open NuoCAD designs only. Open a `.sc` from this
  computer.
- **Agents in the open app** have no `doc.open` for any file: only the person can pick a file in the browser. `nuocad-mcp`
  converts a `.sc` file, and the design it saves opens in the app.
- **Comparing designs** (`inspect.compare_designs`, Compare Designs…) reads no `.sc` file. Open it and save it first.
- **Time.** Every step checks all steps before it, so the time grows with the square of the number of features: about 13 s for
  400 features measured, and by that the better part of an hour for 5,000. The app shows how far it is; it cannot be stopped. *Incremental
  replay* in `TODOS.md` is the remedy.

## When solidcraft's format changes

`SOLIDCRAFT_FORMAT` in `src/solidcraftImport/file.ts` is the newest document format the converter was written for. A move of the
ledger pin that raises it reads what the new format changed. Until then a newer file still opens, and the report says that
the format is newer.
